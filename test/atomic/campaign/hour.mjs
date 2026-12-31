import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {base,account,hourly,file,totals,snapshot,runs,baseline} from './meter.mjs';
import {compile,buildIdentity,now,writeNew,main} from '../suite.mjs';
import {auditEvidence,checkSnapshot,digest} from '../audit.mjs';
import {root,json} from '../../lib/business-plan.mjs';
import {readiness} from '../connections.mjs';
import {SpendLedger,cnyPolicy,requestPolicy} from '../../../server/test-spend.ts';

import {selected} from './current-scope.mjs';

export const pilot=['01','04','08','11','17','18A'];
export {selected};
const key=id=>'AT-'+id+'-05';
export const suite=compile('v1.1.1');
const fingerprint=buildIdentity(suite);
const versions=['appHash','suiteHash','harnessHash'];
function gate(previous){
 assert(/^hour-[a-z0-9]{2,20}$/.test(previous));
 const folder=path.join(path.dirname(base),'atomic-'+previous);
 const approved=json(path.join(folder,'plan.json'));
 assert.equal(approved.mode,'pilot');
 assert.deepEqual(approved.ids,pilot.map(key));
 assert(fs.existsSync(path.join(folder,'closed.json')),'pilot still running');
 const closed=json(path.join(folder,'closed.json'));
 assert(!closed.cancel&&closed.launched===pilot.length,'pilot interrupted');
 for(const k of versions)assert.equal(approved[k],fingerprint[k],k+' different, repeat pilot');
 const results=[];
 for(const id of approved.ids){
  const item=json(path.join(folder,id+'.json'));
  assert.match(item.runId,/^\d{8}T\d{9}Z-[0-9a-f]{8}$/);
  const dir=path.join(runs,item.runId),m=json(path.join(dir,'manifest.json'));
  assert(m.ledger==='atomic-'+previous&&m.stage==='b06-'+id.toLowerCase());
  for(const k of versions)assert.equal(m[k],approved[k]);
  checkSnapshot(dir,m);
  const task=suite.tasks.find(t=>t.id===id);
  const a=auditEvidence(path.join(dir,id),task,m);
  assert.equal(a.verdict,'PASS',id);
  const j=json(path.join(dir,id,'judge.json'));
  for(const k of [...versions,'provider','model','suiteVersion'])assert.equal(j[k],m[k]);
  assert.equal(j.traceSha256,a.traceHash);
  assert(!j.issues.some(x=>x.severity==='P0'));
  const w=json(path.join(dir,id,'window-evidence.json'));
  const actual=new Set(w.executed.filter(e=>!e.assisted&&e.status==='completed').map(e=>e.taskId));
  assert(!j.notifications.some(e=>!['b','q','c','u'].includes(e.code)));
  assert(new Set(j.notifications.filter(e=>actual.has(e.taskId)&&e.code!=='u').map(e=>e.taskId)).size>=task.observation.minExecutions);
  results.push(a);
 }
 return results;
}
// Follow the archived selection back to a full run. Every narrowed run must
// cover exactly the failures in its parent, with the same tasks and scoring.
export function retestCases(previous,seen=new Set()){
 assert(/^hour-[a-z0-9]{2,20}$/.test(previous));
 assert(!seen.has(previous));
 seen.add(previous);
 const account='atomic-'+previous;
 const folder=path.join(path.dirname(base),account);
 const original=json(path.join(folder,'plan.json'));
 const closed=json(path.join(folder,'closed.json'));
 const report=json(path.join(root,'test/reports/atomic/hour',account,'evidence.json'));
 assert(['full','retest'].includes(original.mode)&&!closed.cancel&&closed.launched===original.ids.length);
 const expected=original.mode==='full'?selected:retestCases(original.previous,seen);
 assert.deepEqual([...original.ids].sort(),expected.map(key).sort());
 assert.equal(report.planHash,digest(path.join(folder,'plan.json')));
 assert.deepEqual(report.rows.map(r=>r.id),original.ids);
 for(const k of ['suiteHash','harnessHash','suiteVersion','provider','model'])assert.equal(original[k],fingerprint[k]);
 const failed=report.rows.filter(r=>r.verdict==='FAIL');
 assert(failed.length>0&&failed.length<selected.length);
 return failed.map(row=>{
   const old=json(path.join(folder,row.id+'.json'));
   assert.match(old.runId,/^\d{8}T\d{9}Z-[0-9a-f]{8}$/);
   const dir=path.join(runs,old.runId),m=json(path.join(dir,'manifest.json'));
   assert.equal(m.ledger,account);
   for(const k of versions)assert.equal(m[k],original[k]);
   checkSnapshot(dir,m);
   const t=suite.tasks.find(t=>t.id===row.id);
   assert(t.observation&&t.taskHash===row.taskHash);
   const proof=auditEvidence(path.join(dir,row.id),t,m);
   assert.equal(proof.verdict,'FAIL');
   assert.equal(proof.traceHash,row.traceHash);
   return t.plugin;
 });
}
async function launch(mode,previous){
 assert(hourly&&!fs.existsSync(file)&&!fs.existsSync(path.join(base,'plan.json')));
 assert(['pilot','full','retest'].includes(mode));
 const approvals=mode==='full'?gate(previous):[];
 const order=mode==='retest'?retestCases(previous):mode==='pilot'?pilot:[...selected];
 if(mode==='full'){
   // Keep the two longest review paths apart. Use the full cadence to
   // stagger the 32 schedules without changing any task's own interval.
   assert.equal(new Set(order).size,32);
   const index=order.indexOf('18A');
   [order[0],order[index]]=[order[index],order[0]];
 }
 const ids=order.map(key);
 for(const id of ids){
   const t=suite.tasks.find(t=>t.id===id);
   assert(t.observation);
   assert(!readiness(suite,suite.catalog.find(c=>c.id===t.plugin)),id);
 }
 const offline=json(path.join(root,'test/.private/atomic/hourly/validated-'+fingerprint.appHash+'-'+fingerprint.harnessHash+'.json'));
 for(const k of versions)assert.equal(offline[k],fingerprint[k]);
 assert(offline.valid&&offline.replayed===85&&offline.plans===selected.length);
 assert.equal(requestPolicy().maxOutput,32768);
 const start=await snapshot('start');
 assert(start.available&&start.units>0,'balance unavailable');
 // Track actual usage and unresolved calls, without a per-cohort ceiling.
 const budget=0;
 const store=new SpendLedger(file,"meter-only");store.close();
 const plan={...fingerprint,mode,ids,account,approvals,...(mode==='retest'?{previous}:{}),at:now(),start,budget,units:cnyPolicy.units,
  policy:requestPolicy(),runner:digest(import.meta.filename),runtimeMs:null,timeout:'idle'};
 writeNew(path.join(base,'plan.json'),plan);
 console.log('start',account,mode,ids.length,plan.appHash.slice(0,12),start.units/cnyPolicy.units);
 let cancel=false;
 const events=entry=>fs.appendFileSync(path.join(base,'events.jsonl'),JSON.stringify({at:now(),...entry})+'\n');
 async function run(id){
  const stage='b06-'+id.toLowerCase();
  const env={...process.env,HERON_TEST_CNY_LEDGER:account,HERON_TEST_CNY_STAGE:stage,HERON_TEST_MODEL_QUEUE:'1',
    HERON_ATOMIC_SUITE:'v1.1.1',RUN_MAX_STEPS:'',RUN_MAX_COST_USD:'',RUN_MAX_RUNTIME_MS:'',WORKER_TIMEOUT_MS:''};
  const child=spawn(process.execPath,['--no-warnings','--import','tsx','test/atomic/run.mjs','run',id],{cwd:root,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  events({id,type:'started',pid:child.pid});
  let log='',err='';
  child.stdout.on('data',x=>{log+=x.toString().slice(0,1500)});
  child.stderr.on('data',x=>{err+=x.toString().slice(0,800)});
  const [code]=await once(child,'close');
  const runId=log.match(/(?:^|\n)(\d{8}T\d+Z-[\da-f]{8}) 1/)?.[1];
  const target=runId&&path.join(runs,runId,id,'result.json');
  const res=target&&fs.existsSync(target)?json(target):null;
  const status=res?.status??'runner_error';
  const entry={id,stage,runId,code,status,ended:now()};
  writeNew(path.join(base,id+'.json'),entry);
  events(entry);
  if(err)fs.writeFileSync(path.join(base,id+'.err'),err);
  console.log(id,runId,status,code);
  if(!res||res.violations.length||res.errors.some(e=>/余额|402|费用上限/.test(e)))cancel=true;
 }
 const jobs=[];
 for(const id of ids){
   while(!cancel&&!fs.existsSync(path.join(base,'STOP'))&&os.freemem()<2200*1024*1024)await delay(8000);
   if(cancel||fs.existsSync(path.join(base,'STOP')))break;
   const current=buildIdentity(suite);
   for(const k of versions)assert.equal(current[k],plan[k]);
   jobs.push(run(id).catch(e=>{cancel=true;events({id,code:e.code??e.name,failed:true})}));
   await delay(mode!=='full'?22000:Math.max(0,suite.tasks.find(t=>t.id===id).observation.scheduleIntervalMs/ids.length-350));
 }
 await Promise.all(jobs);
 const state=totals();
 writeNew(path.join(base,'closed.json'),{at:now(),cancel,launched:jobs.length,state});
 console.log('end',jobs.length,'peak',state.billed/cnyPolicy.units,'held',state.held/cnyPolicy.units);
 try{await snapshot('end')}catch{events({balance:'unavailable'})}
}
if(main(import.meta.url)){
 assert(hourly);
 const [mode,other]=process.argv.slice(2);
 if(mode==='gate')console.log(gate(other).length);
 else if(mode==='status'){
   const plan=baseline(),l=totals();
   console.log(now(),plan.mode,plan.appHash.slice(0,12),l.billed/1e8,l.held/1e8);
   for(const name of fs.readdirSync(runs)){
     const dir=path.join(runs,name),file=path.join(dir,'manifest.json');
     if(!fs.existsSync(file))continue;
     const m=json(file);if(m.ledger!==account)continue;
     const id=m.ids[0],p=path.join(dir,id),f=path.join(p,'trace.jsonl');
     if(!fs.existsSync(f))continue;
     const logs=fs.readFileSync(f,'utf8').split('\n').slice(0,-1).map(JSON.parse);
     const last=logs.findLast(e=>e.kind==='window')?.data;
     const verdict=['judge.json','result.json'].find(k=>fs.existsSync(path.join(p,k)));
     const out=verdict?json(path.join(p,verdict)):{};
     const sc=logs.find(e=>e.kind==='control'&&e.data.payload.tool==='schedule_task');
     console.log(id,name,sc?.data.payload.notify??'-',last?.deadline??'-',last?.autonomous??0,last?.failedExecutions??0,out.verdict??out.status??logs.at(-1)?.kind);
   }
 }else await launch(mode,other);
}
