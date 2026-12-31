import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {retiredIds} from './scope.mjs';
import {compile,here,materialize,observation,registryAudit,hash} from './suite.mjs';
import {read,json} from '../lib/business-plan.mjs';
import {allowed,scrubber} from './connections.mjs';
import {lease,sourcePolicy} from './session.mjs';
import {aggregate,firstAttempts,windowValid,workerReceipts} from './audit.mjs';
import {webFetchProofs} from './chat-receipts.mjs';
import {createHash} from 'node:crypto';

const s=compile('v1.0.2'),main=s.tasks.filter(t=>t.scope==='atomic');
const task=id=>main.find(t=>t.id==='AT-'+id);
const sample=f=>read(path.join(here,'v1/samples',f));
test('the chat alias requires one successful same-turn call with one exact web_fetch gateway receipt',()=>{
 const url='https://example.org/',text='URL: '+url+'\n\nexample';
 const outputHash=createHash('sha256').update(text).digest('hex');
 const call={toolName:'fetch_url',harnessTurnId:'T',toolCallId:'id'};
 const start={seq:1,kind:'harness',at:'2026-01-01T00:00:00Z',data:{...call,type:'tool_execution_start',args:{url}}};
 const end={seq:2,kind:'harness',at:'2026-01-01T00:00:00.200Z',data:{...call,type:'tool_execution_end',isError:false,result:{content:[{type:'text',text}],isError:false}}};
 const payload={tool:'web_fetch',status:'ok',outputHash,call:'internal',observedAt:'2026-01-01T00:00:00.199Z',excerpt:text};
 const op={seq:3,kind:'control',data:{kind:'operation',contract_id:'id-1',payload}};
 const proof=webFetchProofs([start,end,op]);
 assert.deepEqual(proof,[{start:1,end:2,operation:3,hash:outputHash}]);
 for(const events of [[start,end],[start,op],[end,op],[start,end,op,op],[start,start,end,op],[end,start,op],
   [start,end,op,{...op,seq:4,data:{...op.data,payload:{...payload,call:'other'}}}],
   ...[{toolName:'webpage_snapshot'},{toolCallId:'other'},{harnessTurnId:'X'},{args:{url:url+'changed'}}].map(change=>[{...start,data:{...start.data,...change}},end,op]),
   ...[{isError:true},{result:{isError:true,content:[{type:'text',text}]}}].map(change=>[start,{...end,data:{...end.data,...change}},op]),
   ...[{tool:'webpage_snapshot'},{status:'failed'},{observedAt:'2026-01-02T00:00:00Z'},{outputHash:'other'},{excerpt:'other'}]
     .map(change=>[start,end,{...op,data:{...op.data,payload:{...payload,...change}}}])])
   assert.deepEqual(webFetchProofs(events),[]);
});
test('1.0.2 preserves all prompts and keeps unchanged task hashes stable',()=>{
 const previous=compile('v1'),changes=[];
 assert.equal(previous.version,'1.0.0');assert.equal(s.version,'1.0.2');
 for(const [index,t] of s.tasks.entries()){
  const prior=previous.tasks[index];
  assert.equal(prior.id,t.id);assert.deepEqual(prior.prompts,t.prompts);
  if(prior.taskHash!==t.taskHash)changes.push(t.id);
 }
 assert.deepEqual(changes.sort(),['AT-11-05','AT-15-05','AT-17-01','AT-17-05','AT-27A-05','AT-28-02']);
});
test('v1 covers all registry entries and exactly 5 unique tasks per eligible source',()=>{
 assert.deepEqual(s.stats,{modules:51,tools:210});
 assert.equal(main.length,285);
 assert.equal(new Set(s.tasks.map(t=>t.taskHash)).size,355);
 assert.equal(s.tasks.filter(t=>t.scope==='inlet').length,35);
 assert.equal(s.tasks.filter(t=>t.scope==='proposal').length,35);
 for(const row of s.catalog){
  const group=s.tasks.filter(t=>t.plugin===row.id);
  if(row.scope==='excluded'){assert.equal(group.length,0);continue}
  assert.equal(group.length,5);
  assert.deepEqual(group.map(t=>t.prompts.length),[1,1,2,1,1]);
  assert.deepEqual(group.map(t=>!!t.observation),[false,false,false,false,true]);
  assert.deepEqual(group.map(t=>t.difficulty),['基础','中等','中等','困难','困难']);
  for(const t of group){
   const {taskHash,...rest}=t;
   assert.equal(hash(rest),taskHash);
   if(retiredIds.has(row.id))assert.deepEqual(allowed(row),[]);
   else assert(t.required.every(n=>allowed(row).includes(n)));
   assert(!materialize(t,'2026-12-31T17:30:00Z').join('').includes('{{'));
  }
 }
 assert.equal(compile('v1.0.2').suiteHash,s.suiteHash);
});
test('unmapped registry tools fail compilation',()=>{
 const registry=json(path.join(here,'v1/registry.json'));
 assert.throws(()=>registryAudit(registry,s.catalog.filter(r=>r.id!=='01')));
});
test('Shanghai date, including year rollover, is fixed when submitted',()=>{
 const t=task('31-05');
 assert.match(materialize(t,'2026-12-30T15:59:59Z')[0],/2026-12-31/);
 assert.match(materialize(t,'2026-12-30T16:00:00Z')[0],/2027-01-01/);
});
test('foreign source fallback and non-public repository queries are denied',()=>{
 const permit=(id,s,m='GET')=>sourcePolicy(task(id))(new URL(s),m);
 assert(!permit('05A-01','https://api.osv.dev/v1/query','POST'));
 assert(permit('05C-01','https://api.osv.dev/v1/query','POST'));
 assert(!permit('05C-01','https://registry.npmjs.org/'));
 assert(!permit('26A-04','https://push2.eastmoney.com/'));
 assert(!permit('11-01','https://api.github.com/'));
 assert(!permit('04-04','https://api.github.com/search/code?q=GH_TOKEN'));
 assert(permit('04-04','https://api.github.com/search/code?q=GH_TOKEN%20repo%3Acli%2Fcli'));
 assert(!permit('07-01','https://example.com/other'));
 assert(permit('07-03','https://www.rfc-editor.org/rfc/rfc9110.html'));
 assert(!permit('18A-02','https://open.feishu.cn/open-apis/im/v1/messages','POST'));
 for(const p of s.catalog.filter(p=>p.scope==='atomic'))assert(!allowed(p).some(n=>/(send_message|rush_cart|purchase_handoff|_save|_create_|_add_|browser_login)/.test(n)));
});
test('daily evaluation cadence is 30 real minutes, no manual first run',()=>{
 const t=task('11-05'),start=new Date(0),later=new Date(86400000);
 const next=lease(t,()=>{});
 assert.equal(+next({frequency:'daily'},start,later),1800000);
 assert.equal(next({frequency:'once'},start,later),later);
 assert.equal(lease(task('11-01'),()=>{}),undefined);
});
test('3h, 5 distinct runs, 5 distinct subjects of execution and receipts are mandatory',()=>{
 // Metadata for a unit test only. No model, gateway, judge or stored result.
 const date=n=>new Date(n*60000).toISOString();
 const executed=Array.from({length:5},(_,i)=>({subjectId:'s',taskId:String(i),runId:'r'+i,status:'completed',startedAt:date(30*i+30),endedAt:date(30*i+31)}));
 const info={started:date(0),deadline:date(180),subjects:['s'],full:true,autonomousWindow:true,policy:observation,executed};
 const workers=new Map(executed.map(e=>[e.runId,{taskId:e.taskId,status:'done',tools:new Set(['notes_recent'])}]));
 const valid=patch=>windowValid({...info,...patch},workers,['notes_recent']);
 assert(valid({}));
 for(const patch of [{deadline:date(179)},{full:false},{autonomousWindow:false},{subjects:['s','a']},
   ...[{assisted:true},{runId:'r1'},{taskId:'1'},{status:'failed'},{endedAt:date(181)}].map(o=>({executed:[{...executed[0],...o},...executed.slice(1)]}))])assert(!valid(patch));
 workers.get('r1').status='failed';assert(!valid({}));
 workers.get('r1').status='done';workers.get('r1').tools.clear();assert(!valid({}));
});
test('persisted worker records require an unambiguous successful call and a non-empty result',()=>{
 const c={id:'test1',name:'notes_search',isError:false,result:'text'};
 const tool=(...toolCalls)=>({role:'tool',toolCalls});
 const got=workerReceipts([tool(c,{...c,id:'error',isError:true},{...c,id:'empty',result:'  '},
  {...c,id:'started',isError:undefined},{...c,id:'',result:'text'}),{role:'assistant',toolCalls:[c]},
  {role:'toolResult',toolName:'notes_read',isError:false}]);
 assert.deepEqual([...got],[['test1','notes_search']]);
 assert.throws(()=>workerReceipts([tool(c),tool(c)]));
});
test('preparation is excluded, incomplete trials and retries never replace first submissions',()=>{
 const pair=main.slice(0,2),id=pair[0].id;
 assert.equal(aggregate(pair,new Map()).successRate,null);
 const trials=[{id,submitted:false,started:'0'},{id,runId:'a',submitted:true,started:'1',verdict:'FAIL'},
   {id,runId:'b',submitted:true,started:'2',verdict:'PASS'},{id:pair[1].id,runId:'c',submitted:true,started:'3'}];
 const before=aggregate(pair,firstAttempts([...trials].reverse()));
 assert.equal(before.pass,0);assert.equal(before.pending,1);assert.equal(before.judgedRate,0);
 assert.equal(before.successRate,null);assert.equal(before.submitted,2);
 trials[3].verdict='PASS';assert.equal(aggregate(pair,firstAttempts(trials)).successRate,0.5);
});
test('lookalike statement records outside November do not affect reference values',()=>{
 for(const [name,n,gross,spend] of [['WeChat.csv',4,500,260],['Alipay.csv',5,600,120]]){
  const rows=sample(name).split(/\r?\n/).filter(l=>l.startsWith('2026-11-')).map(l=>l.split(','));
  const sum=k=>rows.filter(r=>r[n]===k).reduce((a,r)=>a+Number(r[n+1]),0);
  assert.equal(sum('收入'),gross);assert.equal(sum('支出'),spend);
  assert.equal(rows.length,4);
 }
 const entries=sample('Ledger.bean').split(/\r?\n\r?\n/).filter(s=>s.startsWith('2026-11-'));
 const amount=k=>entries.flatMap(e=>[...e.matchAll(new RegExp(k+'  (-?[0-9.]+) CNY','g'))]).reduce((a,m)=>a+Number(m[1]),0);
 assert.equal(amount('Expenses:Transit'),50);assert.equal(amount('Expenses:Food'),100);assert.equal(amount('Income:Bonus'),-800);
});
test('health export has six real step days, missing day is not a zero',()=>{
 const days=sample('export.xml').split('\n').filter(s=>s.includes('IdentifierStepCount')).map(s=>Number(s.match(/value="(\d+)"/)[1]));
 assert.equal(days.length,6);assert.equal(days.at(-1),9200);
 assert.equal(days.reduce((a,b)=>a+b,0),42000);
});
test('trace encoder hides known credentials, private IDs and reasoning events',()=>{
 const {encode,protect}=scrubber(),secret='example_secret_391';
 protect(secret);
 const text=encode({x:secret,y:'oc_0123456789',appSecret:'x',messages:[{type:'thinking',text:'secret content'}],token:'abc'});
 assert(!text.includes(secret)&&!text.includes('secret content')&&!text.includes('oc_0123456789')&&!text.includes('abc'));
});
test('staged Feishu controls retain duplicates, empty rows and the effort mismatch',()=>{
 const table=id=>read(path.join(here,'v1',s.bindings.staging[id])).trimEnd().split(/\r?\n/).slice(1).map(l=>l.split(','));
 const bugs=table('18C'),rows=table('18D'),total=rows.pop();
 assert.deepEqual(bugs.filter(r=>r[2]==='P0'&&r[3]!=='已关闭').map(r=>r[0]),['AT-11','AT-14']);
 assert.equal(bugs.filter(r=>r[0]==='AT-11').length,2);
 assert.equal(rows.filter(r=>!r[0]).length,1);
 assert.equal(rows.filter(r=>r[0]&&!r[1]).length,1);
 assert.equal(Number(total[4])-rows.reduce((n,r)=>n+Number(r[4]),0),2);
 assert.equal(rows.filter(r=>r[1]==='林一').length,4);
});
