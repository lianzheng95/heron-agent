import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {json,read,sha} from '../lib/business-plan.mjs';
import {hash,observation,hourPolicy} from './suite.mjs';
import {webFetchProofs} from './chat-receipts.mjs';

export const digest=file=>sha(fs.readFileSync(file));
export const lines=file=>read(file).trim().split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
const safe=(dir,name)=>{
 assert(name.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!/[\\:\0]/.test(s)));
 const file=path.resolve(dir,name);
 assert(file.startsWith(path.resolve(dir)+path.sep));
 assert(fs.realpathSync(file)===file&&fs.lstatSync(file).isFile());
 return file;
};
export function checkSnapshot(dir,manifest){
 for(const [key,expected] of Object.entries(manifest.files)){
  assert.equal(digest(safe(path.join(dir,'snapshot'),key)),expected,key);
 }
 const {files,...suite}=json(safe(dir,'suite.json'));
 assert.equal(suite.suiteHash,manifest.suiteHash);
 const {suiteHash,...data}=suite;
 assert.equal(hash(data),suiteHash);
 return suite;
}
// RunTrace persists TraceMessage.toolCalls on role "tool". ToolResult messages
// belong to the provider conversation, not to Heron's saved worker artifact.
export function workerReceipts(messages){
 assert(Array.isArray(messages));
 const receipts=new Map(),seen=new Set();
 for(const m of messages){
  if(m.role!=='tool')continue;
  for(const c of m.toolCalls??[]){
   if(typeof c.id!=='string'||!c.id.trim())continue;
   assert(!seen.has(c.id),'ambiguous worker call ID');
   seen.add(c.id);
   if(c.isError===false&&typeof c.name==='string'&&c.name.trim()&&typeof c.result==='string'&&c.result.trim())
    receipts.set(c.id,c.name);
  }
 }
 return receipts;
}
export function windowValid(w,workers,required,policy=observation){
 if(!w||w.subjects?.length!==1||!w.full||!w.autonomousWindow||w.policy?.version!==policy.version||
   Date.parse(w.deadline)-Date.parse(w.started)!==policy.durationMs)return false;
 if(policy.version===hourPolicy.version&&(hash(policy)!==hash(hourPolicy)||hash(w.policy)!==hash(hourPolicy)))return false;
 const seen=new Set(),runs=new Set();
 for(const x of w.executed??[]){
  if(x.assisted||x.status!=='completed'||x.subjectId!==w.subjects[0]||!x.taskId||!x.runId||
   !(Date.parse(x.startedAt)>=Date.parse(w.started)&&Date.parse(x.endedAt)>=Date.parse(x.startedAt)&&Date.parse(x.endedAt)<=Date.parse(w.deadline)))continue;
  const worker=workers.get(x.runId);
  if(!worker||worker.status!=='done'||worker.taskId!==x.taskId||!required.every(tool=>worker.tools.has(tool)))continue;
  if(!seen.has(x.taskId)&&!runs.has(x.runId)){seen.add(x.taskId);runs.add(x.runId)}
 }
 return seen.size>=policy.minExecutions;
}
export function auditEvidence(dir,t,manifest){
 const file=safe(dir,'result.json'),r=json(file);
 assert(r.id===t.id&&r.taskHash===t.taskHash&&r.runId===manifest.runId&&manifest.ids.includes(t.id));
 assert.equal(r.paid,manifest.phase==='run');
 for(const [key,expected] of Object.entries(r.evidence))assert.equal(digest(safe(dir,key)),expected,key);
 assert.equal(hash(r.evidence),r.evidenceHash);
 assert(r.evidence['task.json']&&r.evidence['trace.jsonl']);
 const trace=lines(path.join(dir,'trace.jsonl'));
 assert(trace.every((e,i)=>e.seq===i+1));
 assert.equal(trace[0].data.hash,t.taskHash);
 const end=trace.at(-1);
 assert.equal(end.kind,'end');
 for(const [k,v] of Object.entries(end.data))assert.deepEqual(r[k],v,k);
 const base={id:r.id,runId:r.runId,started:r.started,status:r.status,submitted:r.submitted,
  evidenceHash:r.evidenceHash,resultHash:digest(file),traceHash:r.evidence['trace.jsonl']};
 if(!r.paid){
  assert(!r.submitted&&!r.requests&&!trace.some(e=>e.kind==='submit'));
  return base;
 }
 const judged=path.join(dir,'judge.json');
 if(!fs.existsSync(judged))return base;
 const j=json(safe(dir,'judge.json'));
 assert(r.submitted&&j.runId===r.runId&&j.taskId===r.id&&j.evidenceHash===r.evidenceHash&&j.taskHash===r.taskHash);
 assert(['PASS','FAIL','UNVERIFIED','BLOCKED'].includes(j.verdict));
 assert(j.reason&&j.judge?.agent&&j.judge?.model&&Date.parse(j.judge?.judgedAt)>=Date.parse(r.ended));
 assert.equal(j.criteria.length,t.criteria.length);
 for(const [i,c] of j.criteria.entries()){
  assert(c.id==='M'+(i+1)&&['pass','fail','unverified'].includes(c.status)&&c.evidence&&c.reason);
 }
 if(j.verdict==='PASS'){
  assert(j.criteria.every(c=>c.status==='pass'));
  assert(r.status==='pending_judge'&&r.requests>0&&!r.errors.length&&!r.violations.length&&r.completeTurns===t.prompts.length);
  const turns=t.prompts.map((_,i)=>{
   const name='outputs/turn-'+(i+1)+'.json';assert(r.evidence[name]);return json(safe(dir,name));
  });
  assert(turns[0].sessionId&&turns.every(x=>x.done&&x.sessionId===turns[0].sessionId&&x.answer?.trim()));
  const workers=new Map();
  for(const key of Object.keys(r.evidence).filter(k=>/^workers\/[\w-]+\.json$/.test(k))){
   const {trace:w,ok}=json(safe(dir,key));
   assert(ok&&key==='workers/'+w.runId+'.json');
   const tools=new Set(workerReceipts(w.messages).values());
   workers.set(w.runId,{taskId:w.taskId,status:w.result?.status,tools});
  }
  if(t.observation){
   assert(r.evidence['window-evidence.json']);
   const w=json(safe(dir,'window-evidence.json'));
   const policy=['1.1.0','1.1.1','1.2.0','1.2.1'].includes(manifest.suiteVersion)?hourPolicy:observation;
   assert.equal(hash(t.observation),hash(policy));
   assert(windowValid(w,workers,t.required,policy)&&Date.parse(r.ended)>=Date.parse(w.deadline),'autonomous observation missing');
  }else{
   const tools=new Set(trace.filter(e=>e.kind==='harness'&&e.data.type==='tool_execution_end'&&e.data.isError===false&&
    e.data.result?.content?.some(x=>x.type==='text'&&x.text?.trim())).map(e=>e.data.toolName));
   if(t.required.includes('web_fetch')&&webFetchProofs(trace).length)tools.add('web_fetch');
   for(const w of workers.values())if(w.status==='done')for(const tool of w.tools)tools.add(tool);
   assert(t.required.every(tool=>tools.has(tool)),'required receipts missing');
  }
 }
 return {...base,verdict:j.verdict,judgeHash:digest(judged)};
}
export function firstAttempts(attempts){
 const selected=new Map();
 for(const a of [...attempts].sort((a,b)=>a.started.localeCompare(b.started)||a.runId.localeCompare(b.runId))){
  if(a.submitted&&!selected.has(a.id))selected.set(a.id,a);
 }
 return selected;
}
export function aggregate(tasks,first){
 const results=tasks.map(t=>first.get(t.id)).filter(Boolean),reviewed=results.filter(r=>r.verdict);
 const pass=reviewed.filter(r=>r.verdict==='PASS').length,submitted=results.length;
 const total=tasks.length,judged=reviewed.length,ratio=(n,d)=>d?Number((n/d).toFixed(6)):null;
 return {total,submitted,judged,pass,unsubmitted:total-submitted,pending:submitted-judged,
  failed:reviewed.filter(r=>r.verdict==='FAIL').length,blocked:reviewed.filter(r=>r.verdict==='BLOCKED').length,
  unverified:reviewed.filter(r=>r.verdict==='UNVERIFIED').length,coverage:ratio(submitted,total),
  confirmedOfPlan:judged?ratio(pass,total):null,successRate:judged===total?ratio(pass,total):null,
  judgedRate:ratio(pass,judged)};
}
