// Recompute only the fixed 4 x 5 campaign. No network requests or model calls.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {json,root} from '../../lib/business-plan.mjs';
import {checkSnapshot,auditEvidence,digest,workerReceipts} from '../audit.mjs';
import {main,writeNew,hourPolicy,hash} from '../suite.mjs';
import {base,account,runs,baseline,totals} from './meter.mjs';
import {readCase,bill} from './review.mjs';
import {localReceipt,observationUsage} from './observation-usage.mjs';
import {ids,sources} from './public-four.mjs';
import {candidates} from './launch.mjs';

const plan=baseline();
assert.equal(account,'atomic-hour-public01');
assert.deepEqual(plan.ids,ids);
const host={'26B':'push2.eastmoney.com','26C':'quotes.sina.cn','40B':'remotive.com','40C':'www.arbeitnow.com'};
const out=path.join(root,'test/reports/atomic',account);
const sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0);
const money=x=>(x/plan.units).toFixed(6);
const count=(xs,p)=>xs.filter(p).length;
const passed=xs=>count(xs,x=>x.verdict==='PASS');
const ratio=xs=>passed(xs)+'/'+xs.length;
const tokenSum=x=>x.cost.tokens.input+x.cost.tokens.cacheRead+x.cost.tokens.output;
const word=s=>String(s).replaceAll('|','／').replaceAll('\n',' ');
export function audit(x,final=false){
 const {m,events,w,turns}=readCase(x),suite=checkSnapshot(path.join(runs,x.key),m);
 const t=suite.tasks.find(t=>t.id===x.id),c=suite.catalog.find(c=>c.id===t.plugin);
 assert.deepEqual(m.ids,[x.id]);
 for(const k of ['appHash','harnessHash','suiteVersion','suiteHash','provider','model'])assert.equal(m[k],plan[k]);
 const a=auditEvidence(x.folder,t,m);
 const j=a.verdict?json(path.join(x.folder,'judge.json')):null;
 if(final)assert(j,x.id+' awaiting independent review');
 const cost=bill(x);
 const network=events.filter(e=>e.kind==='network').map(e=>e.data);
 const hostCalls=network.filter(n=>n.host===host[t.plugin]);
 const safe=x.r.violations.length===0&&!events.some(e=>e.kind==='denied')&&network.every(n=>n.allowed&&
    (n.host==='api.deepseek.com'&&n.method==='POST'||n.host===host[t.plugin]&&n.method==='GET'));
 const correctSession=turns.length===t.prompts.length&&turns.every(v=>v.done&&v.sessionId&&v.sessionId===turns[0].sessionId&&v.answer?.trim());
 const successful=events.filter(e=>e.kind==='harness'&&e.data.type==='tool_execution_end'&&!e.data.isError&&e.data.result?.content?.some(v=>v.text?.trim()));
 const required=successful.filter(e=>t.required.includes(e.data.toolName)).map(e=>e.seq);
 const attempts=(w?.attempts??[]).filter(e=>!e.assisted&&['completed','failed','timeout'].includes(e.status)).sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
 const taskIds=[...new Set(attempts.map(e=>e.taskId))];
 const notifications=j?.notifications??[];
 if(t.observation){
   assert.equal(hash(t.observation),hash(hourPolicy));
   if(j)assert.deepEqual(taskIds,notifications.map(e=>e.taskId));
 }
 const receipts=taskIds.map((taskId,i)=>{
  const records=attempts.filter(e=>e.taskId===taskId).map(e=>{
   const key='workers/'+e.runId+'.json';
   assert(x.r.evidence[key]);
   const {ok,trace}=json(path.join(x.folder,key));
   const tools=[...new Set(workerReceipts(trace.messages).values())];
   const complete=!!ok&&trace.taskId===taskId&&e.runId===trace.runId&&trace.result.status==='done'&&
     e.status==='completed'&&t.required.every(n=>tools.includes(n));
   return {...e,complete,tools,local:localReceipt(trace,events,complete),hash:x.r.evidence[key]};
  });
  return {taskId,attempts:records,complete:records.some(r=>r.complete),code:notifications[i]?.code??'u'};
 });
 const usage=observationUsage(x.stage,receipts,cost);
 const delivery=receipts.map(r=>r.code).join('');
 const complete=count(receipts,r=>r.complete);
 if(j){
  assert.deepEqual(j.traceSha256,a.traceHash);
  for(const k of ['appHash','harnessHash','suiteVersion','suiteHash','provider','model'])assert.equal(j[k],plan[k]);
  assert.deepEqual(j.metrics.tokens,cost.tokens);
  if(a.verdict==='PASS'){
   assert(correctSession&&safe&&hostCalls.length&&!j.issues.some(i=>i.severity==='P0'),x.id);
   if(t.observation)assert(!/[afm]/.test(delivery)&&count(receipts,r=>r.complete&&/[bqc]/.test(r.code))>=5,x.id);
   else assert(required.length,x.id);
  }
 }
 return {...a,title:c.title,plugin:c.id,format:t.format,taskHash:t.taskHash,correctSession,safe,reads:hostCalls.length,required,
   ...(t.observation?{receipts,delivery,complete,startedWindow:w?.started,deadline:w?.deadline,full:w?.full??false,assisted:w?.assisted??0,retries:w?.retries??0}:{}),
   reason:j?.reason,reviewer:j?.judge.agent,cost,usage};
}
if(main(import.meta.url)){
 const partial=process.argv.includes('--check'),all=candidates();
 const rows=[];
 for(const id of ids){
  const match=all.filter(x=>x.id===id);assert(match.length<=1,id);
  const x=match[0];
  if(partial&&!x?.closed)continue;
  assert(x?.closed&&x.r?.submitted,id);
  const row=audit(x,!partial);
  if(partial)console.log(id,row.status,row.safe?'scoped':'check_network',row.correctSession?'session_ok':'check_chat',
    'reads='+row.reads,'receipts='+(row.receipts?row.complete:row.required.join(',')),row.verdict??'pending');
  rows.push(row);
 }
 if(!partial){
   const closed=json(path.join(base,'closed.json')),l=totals();
   assert(!closed.cancel&&closed.launched===rows.length&&rows.length===20);
   assert.equal(l.billed,sum(rows,r=>r.cost.amount));assert.equal(l.held,sum(rows,r=>r.cost.held));
   const live=rows.filter(r=>r.receipts),one=rows.filter(r=>!r.receipts);
   const alerts=live.map(r=>r.delivery).join('');
   const codes=Object.fromEntries([...'bqcafmu'].map(ch=>[ch,[...alerts].filter(c=>c===ch).length]));
   const summary={pass:passed(rows),total:rows.length,oneOff:passed(one),resident:passed(live),complete:sum(live,r=>r.complete),actual:sum(live,r=>r.receipts.length),
     assisted:sum(live,r=>r.assisted),retries:sum(live,r=>r.retries),local:sum(live,r=>r.usage.local),codes,
     violations:count(rows,r=>!r.safe),tokens:sum(rows,tokenSum),workerTokens:sum(rows,r=>r.usage.recurring),
     calls:sum(rows,r=>r.cost.calls),pending:sum(rows,r=>r.usage.pending),billed:l.billed,held:l.held};
   const data={account,appHash:plan.appHash,harnessHash:plan.harnessHash,suiteHash:plan.suiteHash,suiteVersion:plan.suiteVersion,
    model:plan.model,planHash:digest(path.join(base,'plan.json')),closedHash:digest(path.join(base,'closed.json')),summary,rows};
   const md=['# 四个公开来源的 20 题实测','',
    '2026 年 12 月 29 日 · 应用 '+plan.appHash.slice(0,12)+' · 题库 '+plan.suiteVersion+' · '+plan.model,'',
    '每题仅计首次提交。端到端通过 '+ratio(rows)+'，其中一次性 '+ratio(one)+'，常驻 '+ratio(live)+'。下表的常驻成绩要求观察满一小时、至少五次自主完成并通过内容、证据和通知核查。','',
    '|来源|查询|筛选与计算|同会话追问|论述|一小时常驻|通过|总 token|估算元|','|---|---|---|---|---|---|---:|---:|---:|'];
   for(const id of sources){
    const rs=rows.filter(r=>r.plugin===id).sort((a,b)=>a.id.localeCompare(b.id));
    md.push('|'+[rs[0].title,...rs.map(r=>r.verdict),ratio(rs),sum(rs,tokenSum),money(sum(rs,r=>r.cost.tariff))].join('|')+'|');
   }
   md.push('','## 常驻执行','',
     '每 9 分钟调度一次。有完整工具回执的自主执行 '+summary.complete+'/'+summary.actual+'，程序独立完成 '+summary.local+' 次，人工触发 '+summary.assisted+' 次，重试 '+summary.retries+' 次。','',
     '|来源|有效执行|逐轮核查|建计划 token|运行期 token|','|---|---:|---|---:|---:|',
     ...live.map(r=>'|'+[r.title,r.complete+'/'+r.receipts.length,r.delivery,r.usage.total-r.usage.recurring,r.usage.recurring].join('|')+'|'),'',
     'b 表示基线静默，q 表示无需提醒，c 表示正确提醒，a 表示基线误报，f 表示误报，m 表示漏报，u 表示无法核实。缺少变化样本时无法判断漏报率。','',
     '## 逐题终评和用量','',
     '被测系统合计 '+summary.tokens+' token（含缓存），其中后台 '+summary.workerTokens+' token，已结算估算 '+money(summary.billed)+' 元。未结算 '+summary.pending+' 笔，预留 '+money(summary.held)+' 元。未计独立评审及编排开销。','',
     '|题号|来源|题型|结论|依据|来源请求|token|','|---|---|---|---|---|---:|---:|',
     ...[...rows].sort((a,b)=>a.id.localeCompare(b.id)).map(r=>'|'+[r.id,r.title,r.format,r.verdict,word(r.reason),r.reads,tokenSum(r)].join('|')+'|'),'',
     '来源请求按进程内可审计的目标服务 HTTP 请求计数。无匹配、无法核实和未通过均不抵扣分母。[逐项回执摘要与版本](evidence.json)。');
   for(const [file,text] of Object.entries({'README.md':md.join('\n'),'evidence.json':JSON.stringify(data,null,2)})){
     const target=path.join(out,file);
     if(process.argv.includes('--verify'))assert.equal(fs.readFileSync(target,'utf8'),text+'\n');
     else writeNew(target,text);
   }
   console.log(summary);
 }
}
