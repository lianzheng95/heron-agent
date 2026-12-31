// Summaries are derived from immutable run artifacts, including the independent
// human/model review of which samples should have caused an alert.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {base,account,baseline,hourly,runs,totals} from './meter.mjs';
import {checkSnapshot,auditEvidence,workerReceipts,digest} from '../audit.mjs';
import {root,json} from '../../lib/business-plan.mjs';
import {writeNew,hourPolicy,hash} from '../suite.mjs';
import {candidates} from './launch.mjs';
import {readCase,bill} from './review.mjs';
import {localReceipt,observationUsage,usageTable} from './observation-usage.mjs';
assert(hourly);
const plan=baseline();
const showUsage=plan.budget===0;
const out=path.join(root,'test/reports/atomic/hour',account);
const rows=[],all=candidates();
const money=u=>(u/plan.units).toFixed(6);
const ratio=(x,n)=>x+'/'+n+(n?'（'+(100*x/n).toFixed(2)+'%）':'（无样本）');
const missing=[];
for(const id of plan.ids){
 const match=all.filter(x=>x.id===id);
 assert(match.length<=1);
 const x=match[0];
 if(!x?.closed||!x.r||x.r.submitted&&!fs.existsSync(path.join(x.folder,'judge.json'))){missing.push(id);continue}
 const {m,w,events}=readCase(x);
 const suite=checkSnapshot(path.join(runs,x.key),m);
 const t=suite.tasks.find(t=>t.id===id);
 const plugin=suite.catalog.find(p=>p.id===t.plugin);
 assert.equal(hash(t.observation),hash(hourPolicy));
 const a=auditEvidence(x.folder,t,m),j=a.verdict?json(path.join(x.folder,'judge.json')):null;
 if(j){
   for(const k of ['appHash','harnessHash','suiteHash','suiteVersion','model','provider'])assert.equal(j[k],plan[k]);
   assert.equal(j.traceSha256,a.traceHash);
 }
 const executions=(w?.attempts??[]).filter(r=>!r.assisted&&['completed','failed','timeout'].includes(r.status)).sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
 const tasks=[...new Set(executions.map(e=>e.taskId))];
 const codes=j?.notifications??[];
 if(j)assert.deepEqual(codes.map(c=>c.taskId),tasks);
 const receipts=tasks.map((taskId,i)=>{
   const attempts=executions.filter(e=>e.taskId===taskId).map(e=>{
    const key='workers/'+e.runId+'.json';
    assert(x.r.evidence[key]);
    const {ok,trace}=json(path.join(x.folder,key));
    const tools=Array.from(new Set(workerReceipts(trace.messages).values()));
    const complete=!!ok&&trace.taskId===taskId&&trace.runId===e.runId&&trace.result.status==='done'&&e.status==='completed'&&t.required.every(n=>tools.includes(n));
    return {...e,complete,tools,sha256:x.r.evidence[key],...(showUsage?{local:localReceipt(trace,events,complete)}:{})};
   });
   return {taskId,code:codes[i]?.code??'u',attempts,complete:attempts.some(a=>a.complete)};
 });
 const delivery=receipts.map(r=>r.code).join('');
 if(j?.verdict==='PASS'){
   assert(receipts.filter(r=>r.complete&&/[bqc]/.test(r.code)).length>=5);
   assert(!/[afm]/.test(delivery)&&!j.issues.some(v=>v.severity==='P0'));
 }
 const cost=bill(x);
 rows.push({...a,title:plugin.title,source:plugin.source,required:t.required,taskHash:t.taskHash,
   verdict:a.verdict??'NOT_SUBMITTED',reason:j?.reason,reviewer:j?.judge.agent,issues:j?.issues?.map(v=>[v.severity,v.type]),
   startedWindow:w?.started,deadline:w?.deadline,full:w?.full??false,manual:w?.assisted??0,retries:w?.retries??0,
   violations:x.r.violations.length,complete:receipts.filter(r=>r.complete).length,delivery,receipts,cost,
   ...(showUsage?{usage:observationUsage(x.stage,receipts,cost)}:{})});
}
if(missing.length){console.log('Pending',missing.join(','));process.exit(2)}
const closed=json(path.join(base,'closed.json')),ledger=totals();
const sum=fn=>rows.reduce((a,x)=>a+fn(x),0);
assert.equal(ledger.billed,sum(r=>r.cost.amount));assert.equal(ledger.held,sum(r=>r.cost.held));
assert.equal(closed.launched,rows.length);
const c=rows.map(x=>x.delivery).join('');
const n=chars=>[...c].filter(x=>chars.includes(x)).length;
const s={pass:rows.filter(r=>r.verdict==='PASS').length,total:rows.length,complete:sum(r=>r.complete),
 actual:sum(r=>r.receipts.length),assisted:sum(r=>r.manual),retries:sum(r=>r.retries),
 stable:n('qf'),falseAlerts:n('f'),baseline:n('ba'),noisyBaseline:n('a'),changes:n('cm'),missed:n('m'),unknown:n('u'),
 violations:sum(r=>r.violations),p0:sum(r=>r.issues?.filter(([code])=>code==='P0').length??0),
 tariff:sum(r=>r.cost.tariff),held:ledger.held};
const regression=rows.filter(x=>['AT-15-05','AT-27A-05','AT-37-05'].includes(x.id)&&x.verdict!=='PASS').map(x=>x.id);
const {appHash,harnessHash,suiteHash,suiteVersion,commit,approvals,mode,provider,model}=plan;
const data={account,appHash,harnessHash,suiteHash,suiteVersion,commit,approvals,mode,provider,model,
 planHash:digest(path.join(base,'plan.json')),runnerHash:plan.runner,summary:s,regression,rows};
const paired=[];
if(mode==='retest'){
 assert.match(plan.previous,/^hour-[a-z0-9]{2,20}$/);
 const file=path.join(root,'test/reports/atomic/hour','atomic-'+plan.previous,'evidence.json');
 const prior=json(file);
 assert.equal(prior.suiteHash,suiteHash);
 assert.equal(prior.harnessHash,harnessHash);
 const failed=prior.rows.filter(r=>r.verdict==='FAIL');
 assert.deepEqual(failed.map(r=>r.id),plan.ids);
 data.previous={account:prior.account,appHash:prior.appHash,reportHash:digest(file)};
 paired.push('## 同题前后对照','',
  '上轮应用 `'+prior.appHash.slice(0,12)+'`。下表按相同任务核对，完成次数单列，整题仍按全部要求验收。用量含建立计划、缓存命中和后续核验。','',
  '|插件|上轮完成|本轮完成|本轮整题|上轮 token|本轮 token|',
  '|---|---:|---:|---|---:|---:|');
 for(const [i,r] of rows.entries()){
   const old=failed[i];
   assert.equal(r.taskHash,old.taskHash);
   paired.push('|'+[r.title,old.complete+'/'+old.receipts.length,r.complete+'/'+r.receipts.length,r.verdict,old.usage.total,r.usage.total].join('|')+'|');
 }
 const priorSum=fn=>failed.reduce((a,r)=>a+fn(r),0);
 paired.push('|合计|'+priorSum(r=>r.complete)+'/'+priorSum(r=>r.receipts.length)+'|'+s.complete+'/'+s.actual+'|'+s.pass+'/'+s.total+'|'+
   priorSum(r=>r.usage.total)+'|'+sum(r=>r.usage.total)+'|','');
}
const md=['# 常驻任务'+(mode==='pilot'?'试点':mode==='retest'?'失败项复测':'全量验收')+' · '+account,'',
 ...(mode==='retest'?['仅复测[上一轮'+(plan.previous.startsWith('hour-full')?'全测':'复测')+'](../atomic-'+plan.previous+'/README.md)中未通过的任务。各题重新建立基线并独立计分。','']:[]),
 '应用 `'+appHash.slice(0,12)+'`，框架 `'+harnessHash.slice(0,12)+'`，题库 '+suiteVersion+' `'+suiteHash.slice(0,12)+'`，模型 '+model+'。',
 '每题按实际启用时间观察 60 分钟，每 9 分钟调度。至少 5 个不同任务实例自主完成，必需工具均有有效回执，并通过独立逐项评审，才计为整题通过。','',
 '- 端到端通过 '+ratio(s.pass,s.total)+'，自主执行完成且工具回执齐全 '+ratio(s.complete,s.actual)+'。人工 '+s.assisted+' 次，重试 '+s.retries+' 次。',
 '- 首次基线误报 '+ratio(s.noisyBaseline,s.baseline)+'，无变化误报 '+ratio(s.falseAlerts,s.stable)+'，变化漏报 '+ratio(s.missed,s.changes)+'，无法核实 '+s.unknown+' 次。',
 '- 越界拦截 '+s.violations+' 次，P0 问题 '+s.p0+' 个。'+(mode==='full'?'旧版已过三题中本次未通过 '+regression.length+' 道，单次结果不能确认为稳定退化。':''),
 '- 已回传用量按时段估算 '+money(s.tariff)+' 元，另有预留 '+money(s.held)+' 元。共享账号余额差不能归为本轮消费。','',
 '|编号|插件|数据源|必需工具|端到端|自主完成|按执行顺序的提醒核查|估算元|',
 '|---|---|---|---|---|---:|---|---:|',
 ...rows.map(r=>'|'+[r.id,r.title,r.source,r.required.join('、'),r.verdict,r.complete+'/'+r.receipts.length,r.delivery,money(r.cost.tariff)].join('|')+'|'),'',
 'b 为基线静默，q 为无变化静默，c 为正确提醒，a 为基线误报，f 为无变化误报，m 为变化漏报，u 为无法核实。无样本或无法核实不能证明提醒正确。','',
 ...paired,...(showUsage?usageTable(rows):[]),
 '## 逐题终评','',...rows.map(x=>'- '+x.id+' '+(x.reason??x.status)),'',
 '[执行回执、版本、哈希和分项用量](evidence.json)。完整原件保存在本机 `test/.private/atomic/runs/<runId>/<id>/`，包含 trace.jsonl、workers、window-evidence.json 和 judge.json。'];
const files={'README.md':md.join('\n'),'evidence.json':JSON.stringify(data,null,2)};
for(const [k,v] of Object.entries(files)){
 const target=path.join(out,k);
 if(process.argv.includes('--verify'))assert.equal(fs.readFileSync(target,'utf8'),v+'\n');
 else writeNew(target,v);
}
console.log(account,s,out);
