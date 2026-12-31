// For an independent judge. No verdict is inferred from tool status or timing.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {json} from '../../lib/business-plan.mjs';
import {file,runs,cny} from './meter.mjs';
import {lines,auditEvidence} from '../audit.mjs';
import {main,now,writeNew} from '../suite.mjs';
import {candidates} from './launch.mjs';

export function bill(x){
 const db=new DatabaseSync(file,{readOnly:true});
 let data;
 try{
  db.exec('PRAGMA busy_timeout=10000');
  const stage=x.stage;
  data=stage==='b01'?db.prepare('SELECT * FROM calls WHERE stage=? AND at>=? AND at<=?').all(stage,Date.parse(x.r.started),Date.parse(x.r.ended)):
   db.prepare('SELECT * FROM calls WHERE stage=? OR stage=?').all(stage,stage+'-worker');
 }finally{db.close()}
 const sum=(arr,k)=>arr.reduce((a,x)=>a+Number(x[k]??0),0);
 const settled=data.filter(x=>x.state==='billed');
 const amount=sum(settled,'cost'),held=sum(data,'cost')-amount;
 // This campaign spans the peak-to-idle boundary of Monday 2026-12-28.
 // Keep the ledger's conservative peak amount unchanged. Time bucket is
 // based on reservation time and can differ from provider posting time.
 const idle=settled.filter(x=>x.at>=Date.parse('2026-12-28T18:00:00+08:00')&&x.at<Date.parse('2026-12-29T09:00:00+08:00'));
 const tariff=amount-sum(idle,'cost')/2;
 return {calls:data.length,paidCalls:settled.length,amount,held,tariff,idleCalls:idle.length,costCny:cny(amount),reservedCny:cny(held),
  tokens:{input:sum(settled,'miss'),cacheRead:sum(settled,'hit'),output:sum(settled,'output')}};
}
export function readCase(x){
 const t=json(path.join(x.folder,'task.json')),events=lines(path.join(x.folder,'trace.jsonl'));
 const m=json(path.join(runs,x.key,'manifest.json'));
 const turns=Object.keys(x.r.evidence).filter(k=>k.startsWith('outputs/turn-')).map(k=>json(path.join(x.folder,k)));
 const w=Object.hasOwn(x.r.evidence,'window-evidence.json')?json(path.join(x.folder,'window-evidence.json')):null;
 return {x,t,m,events,turns,w};
}
export function ready(batch,plugins){
 return candidates().filter(x=>x.r?.submitted&&x.stage.startsWith(batch)&&(!plugins?.length||plugins.includes(x.id.split('-')[1])));
}
export function show(batch,plugins,maxChars=1200){
 for(const x of ready(batch,plugins)){
  const {t,events,turns,w}=readCase(x);
  const out=(...s)=>console.log(...s);
  out(t.id,x.key,x.r.status,t.prompts.join('»'),t.required.join(','),t.criteria[0]);
  for(const e of events){
   if(e.kind==='harness'&&e.data.type==='tool_execution_start')out(e.seq,e.data.toolName,JSON.stringify(e.data.args).slice(0,500));
   if(e.kind==='harness'&&e.data.type==='tool_execution_end')out(e.seq,e.data.toolName,e.data.isError?'ERROR':'',e.data.result?.content?.map(x=>x.text).join(' ').slice(0,maxChars));
   if(e.kind==='network'||e.kind==='denied')out(e.seq,e.kind,e.data.host,e.data.method);
   if(e.kind==='sse'&&['user','done','error'].includes(e.data.type))out(e.seq,e.data.type);
   if(e.kind==='snapshot'&&e.data.label==='after')out(e.seq,'waiting',e.data.waiting.length,'outbox',e.data.outbox?.length,'tasks',e.data.state.tasks?.length,'schedules',e.data.state.schedules?.length);
  }
  for(const turn of turns)out('turn',turn.i+1,turn.answer);
  if(w)out('window',w.started,w.deadline,w.autonomous,w.executed.map(r=>r.runId));
  out('status',x.r.errors,x.r.hosts,x.r.violations);
 }
}
// All decisions, reasons, evidence references and issue classification come from the independent reviewer.
// One row per plugin: [verdict, evidence, overallReason, [criterionReasons], [criterionStatuses], issues?]
export function submit(batch,agent,decisions,model='GPT-6'){
 const all=ready(batch,Object.keys(decisions));assert.equal(all.length,Object.keys(decisions).length);
 for(const x of all){
  const {t,m,events}=readCase(x);
  const [verdict,evidence,reason,reasons,statuses,issues=[],delivery]=decisions[t.plugin];
  let notifications;
  if(['1.1.0','1.1.1','1.2.0','1.2.1'].includes(m.suiteVersion)&&t.observation){
   const w=events.findLast(e=>e.kind==='window')?.data;
   const ordered=[...new Set((w?.attempts??[]).filter(a=>!a.assisted&&['completed','failed','timeout'].includes(a.status))
     .sort((a,b)=>a.startedAt.localeCompare(b.startedAt)).map(a=>a.taskId))];
   // Independent review of actual source changes and the corresponding local delivery.
   // b quiet baseline, q quiet unchanged, c correct alert, a noisy baseline,
   // f false positive, m missed alert, u insufficient evidence.
   assert(typeof delivery==='string'&&/^[bqcafmu]*$/.test(delivery)&&delivery.length===ordered.length,t.id+' delivery');
   if(verdict==='PASS')assert(!/[afm]/.test(delivery)&&delivery.replace(/u/g,'').length>=t.observation.minExecutions);
   notifications=ordered.map((taskId,i)=>({taskId,code:delivery[i]}));
  }
  assert(t.criteria.length===reasons.length&&reasons.length===statuses.length,t.id);
  assert(evidence.length>0&&reason.trim().length>0);
  const criteria=t.criteria.map((_,i)=>{
   const refs=Array.isArray(evidence)?evidence[i]:evidence;
   assert(typeof refs==='string'&&refs.trim().length>0,t.id);
   for(const match of refs.matchAll(/#(\d+)/g))assert(events.some(e=>e.seq===Number(match[1])),'not a trace seq '+match[1]);
   return {id:'M'+(i+1),status:({p:'pass',f:'fail',u:'unverified'})[statuses[i]],evidence:refs,reason:reasons[i]};
  });
  assert(criteria.every(c=>c.status&&c.reason?.trim()));
  assert(['PASS','FAIL','UNVERIFIED','BLOCKED'].includes(verdict));
  const item={taskId:t.id,taskHash:t.taskHash,runId:x.key,evidenceHash:x.r.evidenceHash,traceSha256:x.r.evidence['trace.jsonl'],
   sourceHash:t.sourceHash,heronVersion:m.version,commit:m.commit,appHash:m.appHash,harnessHash:m.harnessHash,suiteVersion:m.suiteVersion,
   suiteHash:m.suiteHash,provider:m.provider,model:m.model,started:x.r.started,ended:x.r.ended,
   judge:{agent,model,judgedAt:now()},criteria,verdict,reason,issues,...(notifications?{notifications}:{}),
   metrics:{...bill(x),success:verdict==='PASS',turns:x.r.turns,wallTimeMs:Date.parse(x.r.ended)-Date.parse(x.r.started)},
   qualityScore:{total:Math.round(100*criteria.filter(c=>c.status==='pass').length/criteria.length),basis:'mandatory criteria'}};
  const dest=path.join(x.folder,'judge.json');
  if(!fs.existsSync(dest))writeNew(dest,item);
  else assert.equal(json(dest).verdict,verdict);
  const checked=auditEvidence(x.folder,t,m);console.log(checked.id,checked.verdict);
 }
}
if(main(import.meta.url))show(process.argv[2],process.argv.slice(3),Number(process.env.REVIEW_CHARS??1200));
