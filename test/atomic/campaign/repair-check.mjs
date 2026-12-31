// Offline defect reproduction. No model, scheduler, network or judge writes.
// Pass an immutable portfolio directory to bind this check to specific attempts.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,json} from '../../lib/business-plan.mjs';
import {buildIdentity,compile,writeNew,stamp,now} from '../suite.mjs';
import {lines,digest} from '../audit.mjs';
import {scrubber,connection,allowed} from '../connections.mjs';
import {webFetchProofs} from '../chat-receipts.mjs';
import {Store} from '../../../server/store.ts';
import {Runtime} from '../../../server/runtime.ts';
import {openContract} from '../../../server/quality.ts';
import {createMemoryNotifier} from '../../../server/outbox.ts';
import {checkReviewWindow,admissionPolicy} from '../../../server/model-admission.ts';
import {reviewInput,snapshotCandidate} from '../../../server/verifier.ts';
import {PluginService} from '../../../server/plugins/service.ts';
import {BUILTIN_PLUGINS} from '../../../server/plugins/registry.ts';
import {executeTool,toolDiagnostic} from '../../../server/gateway.ts';
import {bindCodeRepository} from '../../../server/github-evidence.ts';
import {isHnQuestionTitle} from '../../../server/plugins/builtin/hackernews.ts';
import {priorTurn} from '../../../server/prior-turn.ts';
import {instructionLimits} from '../../../server/workbench/scope.ts';
import {requestsObservation,isLocalObservation,observationConfirmation,dailyObservationBrief} from '../../../server/scheduled-observation.ts';

import {activeResults} from './current-scope.mjs';

const hour=process.argv.includes('--hour');
const key=stamp(),suite=compile(hour?'v1.1.1':undefined),build=buildIdentity(suite);
const input=path.resolve(process.argv[2]);
assert.equal(digest(path.join(input,'evidence.json')),json(path.join(input,'sha256.json'))['evidence.json']);
const portfolio=json(path.join(input,'evidence.json'));
const activeRows=activeResults(portfolio);
const local=path.join(root,'test/.private/atomic');
const privateDir=path.join(local,'repairs',key);
const reportDir=path.join(root,'test/reports/atomic/repairs',key);
const attempts=[],checks=[],{encode}=scrubber();
function record(test,actual,expected,ref){
  assert.deepEqual(actual,expected,test);
  checks.push({test,actual,expected,ref});
}
function trace(short,version){
  const id='AT-'+short;
  const a=portfolio.rows.find(x=>x.id===id).attempts.findLast(t=>t.submitted&&t.version===version);
  assert(a,id+' '+version+' missing in portfolio');
  assert.match(a.runId,/^\d{8}T\d{9}Z-[0-9a-f]{8}$/);
  const folder=path.join(local,'runs',a.runId,id),file=path.join(folder,'trace.jsonl');
  assert.equal(a.traceHash,digest(file));
  const events=lines(file);
  attempts.push({id,version,runId:a.runId,traceHash:a.traceHash});
  return events;
}
const resident=suite.tasks.filter(t=>t.observation&&portfolio.rows.some(x=>x.id===t.id));
record('常驻题意图匹配',resident.filter(t=>requestsObservation(t.prompts[0])).length,32,'32 题原始请求');
// Exercise the same chat plan tool with frozen prompts. No model, service
// credentials, worker start, fake triggers or outbound notices in this check.
const setupChecks=[];
const pausedDir=path.join(privateDir,'plans');
fs.mkdirSync(pausedDir,{recursive:true});
const db=new Store(pausedDir);
db.updateSettings({demoMode:false,paused:true});
const rt=new Runtime(db,{autoBackup:false,notifier:createMemoryNotifier()});
try{
  for(const task of resident){
    const row=suite.catalog.find(c=>c.id===task.plugin);
    const rights=allowed(row);
    for(const p of rt.plugins.listViews()){
      const active=row.modules.includes(p.id)||p.locked;
      if(active||p.enabled)rt.plugins.update(p.id,{enabled:active,tools:Object.fromEntries(p.tools.map(t=>[t.name,rights.includes(t.name)]))});
    }
    const goal=task.prompts[0],sessionId=db.createChatSession().id;
    const workspaceDir=db.defaultFilesDir();
    const contract=openContract(db,{id:task.id,sessionId,goal});
    const priorHistory=hour?[{role:'assistant',id:'welcome',text:'欢迎',createdAt:now(),sessionId}]:[];
    const agent=rt.getChatAgent(sessionId,goal,"","",{workspaceDir,contract,priorHistory});
    const tool=agent.options.initialState.tools.find(t=>t.name==='schedule_task');
    assert.deepEqual(tool?.parameters.properties.notify.enum,['changes'],task.id);
    const args={instruction:hour?'只观察，不外发。':goal,frequency:'daily',time:'09:00',tools:task.required};
    const old=db.listSchedules().length;
    const denied=await tool.execute('denied-'+task.id,{...args,notify:'always'});
    assert(denied.isError&&db.listSchedules().length===old,task.id);
    const result=await tool.execute('plan-'+task.id,{...args,notify:'changes'});
    assert(!result.isError,task.id+' '+result.content[0].text);
    const plans=db.listSchedules().filter(s=>s.originChatSessionId===sessionId);
    assert.equal(plans.length,1,task.id);
    const s=plans[0];
    assert(s.enabled&&isLocalObservation(s)&&s.frequency==='daily',task.id);
    assert.deepEqual(s.tools,task.required,task.id);
    if(hour){
      assert.equal(s.instruction,dailyObservationBrief(goal),task.id);
      assert(s.instruction.startsWith(goal.split("。")[2])&&goal.endsWith(s.instruction),task.id);
      const nextAt=new Date(Date.parse(s.createdAt)+task.observation.scheduleIntervalMs).toISOString();
      const answer=observationConfirmation(goal,{...s,nextAt},sessionId,true);
      assert(answer?.includes("9 分钟")&&answer.includes(s.instruction),task.id);
      assert(!observationConfirmation(goal,{...s,enabled:false},sessionId,true));
    }
    const action=reviewInput(snapshotCandidate(db,contract,workspaceDir,''),db).actions?.find(a=>a.tool==='schedule_task');
    assert(action?.notify==='changes_only'&&action.storage==='verified_task_summary'&&action.id===s.id,task.id);
    setupChecks.push({id:task.id,taskHash:task.taskHash,tools:s.tools,notify:action.notify,storage:action.storage});
  }
  assert.equal(db.listTasks().length,0);
}finally{rt.stop();db.close()}
record('原题计划落库及核验回执',setupChecks.length,resident.length,'隔离计划工具，未执行计划');
// Reconstruct a conservative starting margin using the client submission
// instant and measured request duration. Never treat this estimate as a bill.
const windows=[];
for(const row of activeRows.filter(r=>r.batch!=='b06')){
  for(const a of row.attempts.filter(t=>t.submitted&&t.traceHash)){
    const version=portfolio.versions.find(v=>v.label===a.version);
    const name=version.account+(['A','B'].includes(a.version)?'':'-'+version.cohort);
    const campaign=path.join(local,'campaigns',name);
    const file=path.join(local,'runs',a.runId,row.id,'trace.jsonl');
    assert.equal(digest(file),a.traceHash);
    let max=115000;
    if(row.batch==='b05'){
      const claim=json(path.join(campaign,'claims',row.id+'.json'));
      const launch=json(path.join(campaign,row.batch,claim.key,'launch.json'));
      assert(launch.ids.includes(row.id)&&claim.key<a.runId);
      max=launch.runtimeMs??max;
    }
    let submitted;
    const turns=new Set();
    for(const e of lines(file)){
      if(e.kind==='submit')submitted=Date.parse(e.at);
      if(e.kind!=='harness')continue;
      const d=e.data;
      if(d.type==='prompt'&&!d.tools?.length&&d.systemPrompt.startsWith('你是独立交付验收员'))turns.add(d.harnessTurnId);
      if(d.type!=='model_timing'||!turns.has(d.harnessTurnId))continue;
      const remaining=max+submitted-Date.parse(e.at)+d.elapsedMs;
      assert(Number.isFinite(remaining));
      let deferred=false;
      try{checkReviewWindow(remaining,0)}catch{deferred=true}
      windows.push({id:row.id,runId:a.runId,version:a.version,seq:e.seq,remaining,elapsed:d.elapsedMs,stop:d.stop,deferred});
    }
  }
}
const deferred=windows.filter(w=>w.deferred),stopped=windows.filter(w=>w.stop==='aborted');
record('已完成的独立核验被拦截次数',deferred.filter(w=>w.stop==='stop').length,0,windows.length+' 次一次性任务核验');
record('中断前触发时间保护',stopped.filter(w=>w.deferred).length,stopped.length,stopped.map(w=>w.id+' #'+w.seq).join('、'));
const followUps=[];
for(const row of activeRows.filter(r=>r.batch==='b04')){
  const a=row.attempts.findLast(t=>t.submitted);
  const file=path.join(local,'runs',a.runId,row.id,'trace.jsonl');
  assert.equal(digest(file),a.traceHash);
  const events=lines(file),snap=events.findLast(e=>e.kind==='snapshot');
  const chat=snap.data.state.chat;
  const second=chat.filter(m=>m.role==='user').at(1);
  assert(second,row.id);
  const messages=chat.slice(0,chat.indexOf(second)+1);
  const ref=priorTurn(messages,second.id,second.sessionId,s=>s);
  const verified=events.some(e=>e.kind==='control'&&e.data.contract_id===second.id&&e.data.kind==='verification');
  const selected=!!ref?.checks;
  const other=priorTurn(messages,second.id,'other-session',s=>s);
  assert(!other);
  followUps.push({id:row.id,runId:a.runId,seq:snap.seq,verified,selected,verdict:a.verdict});
}
const extra=followUps.filter(x=>x.selected&&!x.verified);
record('两轮对话按原会话逐条核对',followUps.length,32,'聊天记录与控制事件');
record('跨会话无上下文传递',followUps.length,32,'切换会话后逐条拒绝');
if(portfolio.versions.some(v=>v.label==='G')){
  const events=trace('08-03','G').filter(e=>e.kind==='harness'&&e.data.type==='tool_execution_end'&&e.data.toolName==='hn_top_stories'&&!e.data.isError);
  const titles=e=>e.data.result.content[0].text.split('\n').filter(s=>s.startsWith('- ['));
  assert.equal(events.length,2);
  const first=titles(events[0]),more=titles(events[1]);
  record('Ask HN 已读两条中的标题问句',first.filter(isHnQuestionTitle).length,0,'原首轮 #'+events[0].seq);
  record('同源后续查询筛选出的前两条问句位置',more.filter(isHnQuestionTitle).slice(0,2).map(s=>more.indexOf(s)+1),[3,4],'原追问 #'+events[1].seq+'，只筛选已存标题');
}
for(const [id,version,expected] of [['07-01','A',0],['07-01','B',1],['07-03','C',0],['07-04','C',1]]){
  const proofs=webFetchProofs(trace(id,version));
  record('网页网关配对 '+id+' '+version,proofs.length,expected,proofs.map(p=>'#'+p.start+'/#'+p.end+'/#'+p.operation).join(' ')||'仅有快照');
}
for(const [id,version,code] of [['03A-03','B','OpenReview HTTP 403']]){
  const events=trace(id,version);
  const rows=events.filter(x=>x.kind==='harness'&&x.data.type==='tool_execution_end'&&x.data.isError);
  assert(rows.length>0);
  record('错误码保留 '+id,rows.some(({data:d})=>toolDiagnostic('error',d.toolName,d.result.content[0].text)===code),true,
    code+' '+rows.map(x=>'#'+x.seq).join(' '));
}
const gh=trace('04-04','C').filter(e=>e.kind==='harness'&&e.data.type==='tool_execution_start'&&e.data.toolName==='github_search_code');
const prompt=id=>suite.tasks.find(t=>t.id==='AT-'+id).prompts[0];
const narrowed=gh.map(e=>bindCodeRepository(prompt('04-04'),e.data.args.query));
assert(narrowed.length===2&&narrowed.every(x=>!!x?.repo&&x?.query));
record('GitHub 重试保持原仓库',narrowed[1].query===narrowed[0].query&&narrowed[1].query===gh[0].data.args.query,true,gh.map(x=>'#'+x.seq).join(' '));
const cold=trace('40A-04','D').filter(x=>x.kind==='harness'&&x.data.type==='tool_execution_start'&&['recall_memory','read_profile'].includes(x.data.toolName));
assert.equal(cold.length,2);
record('限制跨源时关闭画像及记忆工具',cold.filter(x=>instructionLimits(prompt('40A-04')).denied.has(x.data.toolName)).length,2,cold.map(x=>'#'+x.seq).join(' '));
const output=[];
for(const [id,name,args] of [['15','mail_recent',{limit:5}],['27A','finance_transactions',{month:'2026-11',minAmount:200}],['28','alipay_summary',{month:'2026-11'}],...(hour?[['17','wechat_recent',{}]]:[])]){
  const row=suite.catalog.find(x=>x.id===id),d=path.join(privateDir,id);
  fs.mkdirSync(d,{recursive:true});
  const store=new Store(path.join(d,'store'));
  const file=path.join(d,'trace.jsonl');
  const log=(kind,data)=>fs.appendFileSync(file,encode({at:now(),kind,data})+'\n');
  try{
    store.updateSettings({demoMode:false,paused:true});
    const plugins=new PluginService(store,BUILTIN_PLUGINS);
    const {tools,patches}=await connection(suite,row,store.dir,log);
    for(const p of plugins.listViews()){
      const opt=patches.find(x=>x.key===p.id);
      if(opt||p.enabled)plugins.update(p.id,{enabled:!!opt,config:opt?.config,
        tools:Object.fromEntries(p.tools.map(t=>[t.name,tools.includes(t.name)]))});
    }
    assert(tools.includes(name));
    const run=async params=>{
      log('call',{name,params});
      const result=await executeTool(store,{allowedTools:tools,plugins,workspaceDir:path.join(d,'files')},name,params);
      log('receipt',result);
      assert(!result.isError);
      return result.content.map(x=>x.text).join('\n');
    };
    const a=await run(args),b=await run(args);
    if(id==='17'){
      const {compareSample,observationDecision}=await import('../../../server/observation-delta.ts');
      const files=fs.readdirSync(path.join(store.dir,'input')).filter(f=>f.endsWith('.txt'));
      assert(files.length===2&&files.every(f=>a.includes(f)&&b.includes(f)));
      const samples=[];
      const scan=async(messageFiles,limit=50,scoped=true)=>{
        const params={query:'*',messageFiles,limit};
        log('call',{name:'wechat_search',params});
        const result=await executeTool(store,{allowedTools:tools,plugins,workspaceDir:path.join(d,'files'),
          ...(scoped?{onObservation:s=>samples.push(s)}:{})},'wechat_search',params);
        log('receipt',result);
        return result;
      };
      assert((await scan(files,50,false)).isError);
      assert((await scan(['../bad.txt'])).isError);
      assert((await scan([files[0],files[0]])).isError);
      assert(!(await scan(files,1)).isError);
      assert.equal(samples.length,0);
      const one=await scan(files);
      assert(!one.isError&&!(await scan([...files].reverse())).isError);
      assert.equal(samples.length,2);
      record('两份归档按消息原文去重',samples[0].items.length,31,id);
      const diff=compareSample(samples[1],samples[0]);
      record('文件顺序不同、原文一致时不提醒',observationDecision('新承诺','wechat_search',samples[1],diff),'unchanged',id);
      const changed={...samples[1],items:samples[1].items.slice(1)};
      assert.equal(observationDecision('新承诺','wechat_search',changed,compareSample(changed,samples[0])),undefined);
      record('截断、越界或未授权读取不建立基线',samples.length,2,id);
    }else if(id==='28'){
      record('账单餐饮分类与整月支出占比', [a,b].every(s=>/餐饮：¥40\.00.*33\.33%/.test(s)&&/支出：¥120\.00/.test(s)),true,id);
    }else{
    const refs=txt=>Array.from(txt.matchAll(id==='15'?/^Message-ID: <[^>\r\n]+>$/gm:/交易标识\(单号摘要\): wx_[a-f0-9]{20}/g)).map(x=>x[0]);
    record('两次读取标识相同 '+name,JSON.stringify(refs(a))===JSON.stringify(refs(b)),true,id);
    record('可去重条数 '+name,new Set(refs(a)).size,id==='15'?5:2,id);
    if(id==='27A'){
      record('未披露交易单号',/WX00\d/.test(a),false,id);
      const z=await run({month:'2026-11',query:'no-such-transaction-456789'});
      record('空查询保留筛选范围',/筛选条件.*未命中/.test(z),true,id);
    }
    }
  }finally{store.close()}
  output.push({id,traceHash:digest(file)});
}
const out={key,at:now(),scope:'offline_only',portfolio:path.basename(input),appHash:build.appHash,harnessHash:build.harnessHash,suiteHash:suite.suiteHash,script:digest(import.meta.filename),attempts,output,checks,setupChecks,windows,followUps};
writeNew(path.join(privateDir,'manifest.json'),{...out,files:build.files});
writeNew(path.join(reportDir,'checks.json'),out);
const md=['# 修复后的离线复核','',
  '仅验证原失败链路中的特定行为。没有调用模型或改写历史评分，不折算端到端通过率。','',
  '应用 '+out.appHash.slice(0,12)+'，框架 '+out.harnessHash.slice(0,12)+'，题库 '+out.suiteHash.slice(0,12)+'。','',
  '|复核项|实际|预期|依据|','|---|---|---|---|',
  ...checks.map(c=>'|'+[c.test,c.actual,c.expected,c.ref].join('|')+'|'),'',
  '付费独立核验的试验门槛为 '+admissionPolicy.meteredReviewMinMs/1000+' 秒。从每轮提交时间和所属批次时限估算发请求时的剩余时间，已扣除排队。仅回看一次性题，不推算常驻成功率及可节省的费用。阈值使用了本轮数据，仍需在新样本上验证。','',
  '常驻计划检查在暂停调度的隔离库内逐条调用计划工具。指定原题所需工具，验证越权的提醒模式被拒绝，再核对有效计划的授权、频率、同会话关联和落库回执。未测试模型能否选对参数或工作进程能否交付。','',
  '32 个追问中的第二轮原有核验事件 '+followUps.filter(x=>x.verified).length+' 个。按相邻会话和已完成读取筛选，新增需核验 '+extra.length+' 个，包括原通过 '+extra.filter(x=>x.verdict==='PASS').length+' 个。这个数量仅用于预估影响范围，新增核验的实际效果和费用仍需实测。','',
  '|追问|原判|原有核验|新规则命中|快照序号|','|---|---|---|---|---|',
  ...followUps.map(x=>'|'+[x.id,x.verdict,x.verified?'是':'否',x.selected?'是':'否','#'+x.seq].join('|')+'|'),'',
  '网页配对要求同一轮同一调用的开始和结束事件、URL、正文哈希与网关观测时间一致。快照不能替代正文。单号摘要用于跨次比对。金额门槛筛出两条，收支方向仍须按题意另行核查。','',
  '[原始指纹与回放索引](checks.json)。本机复核回执位于 test/.private/atomic/repairs/'+key+'/<插件编号>/trace.jsonl。'];
writeNew(path.join(reportDir,'README.md'),md.join('\n'));
if(hour){
 const {historical}=await import('./historical.mjs');
 const proof=historical(portfolio,local);
 const validate={...build,valid:true,plans:setupChecks.length,report:key,...proof};
 writeNew(path.join(reportDir,'history.json'),validate);
 const file=path.join(local,'hourly','validated-'+build.appHash+'-'+build.harnessHash+'.json');
 if(!fs.existsSync(file))writeNew(file,validate);
}
console.log(reportDir,checks.length,output.length);
