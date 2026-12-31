// Retest only archived failures, once each. Each run has a new store.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {root,json} from '../../lib/business-plan.mjs';
import {account,base,file,runs,snapshot,totals} from './meter.mjs';
import {compile,currentSuite,buildIdentity,now,writeNew,main} from '../suite.mjs';
import {readiness,allowed} from '../connections.mjs';
import {digest,checkSnapshot} from '../audit.mjs';
import {SpendLedger,cnyPolicy,requestPolicy} from '../../../server/test-spend.ts';

export const sources=['18D','19A','35A'];
const previous=path.join(root,'test/reports/atomic/atomic-hour-bound01/evidence.json');
export const earlier=json(previous);
export const ids=['AT-18D-02','AT-19A-01','AT-35A-02'];
const failed=earlier.rows.filter(r=>r.verdict==='FAIL'&&ids.includes(r.id));
for(const id of ids){
 const batch=id==='AT-19A-01'?'atomic-hour-ding01':'atomic-hour-bound02';
 const latest=json(path.join(root,'test/reports/atomic',batch,'evidence.json')).rows.find(r=>r.id===id);
 assert.equal(latest.verdict,'FAIL');
}
function checkIdentity(a,b){
 for(const k of ['appHash','harnessHash','suiteHash','suiteVersion','provider','model'])assert.equal(a[k],b[k],k);
}
async function launch(){
 assert.equal(account,'atomic-hour-recheck01');
 assert(!fs.existsSync(file)&&!fs.existsSync(path.join(base,'plan.json')));
 const suite=compile(currentSuite),build=buildIdentity(suite);
 const prep=path.join(runs,'20261229T133943809Z-128876ca');
 const manifest=json(path.join(prep,'manifest.json'));
 checkIdentity(manifest,build);
 checkSnapshot(prep,manifest);
 assert.equal(earlier.suiteHash,build.suiteHash);
 for(const id of ids){
  const task=suite.tasks.find(t=>t.id===id),row=suite.catalog.find(r=>r.id===task.plugin);
  assert(!readiness(suite,row)&&task.required.length&&task.required.every(n=>allowed(row).includes(n)));
  assert.equal(task.taskHash,failed.find(r=>r.id===id).taskHash);
  assert.equal(json(path.join(prep,'AT-'+row.id+'-01/result.json')).status,'prepared');
 }
 const start=await snapshot('start');
 assert(start.available&&start.units>0);
 assert.equal(requestPolicy().maxOutput,32768);
 new SpendLedger(file,'meter-only').close();
 writeNew(path.join(base,'plan.json'),{...build,mode:'retest',ids,previous:digest(previous),account,at:now(),start,budget:0,units:cnyPolicy.units,
   runner:digest(import.meta.filename),policy:requestPolicy(),runtimeMs:null,timeout:'idle'});
 console.log(account,now(),ids.length);
 let stop=false;
 const events=e=>fs.appendFileSync(path.join(base,'events.jsonl'),JSON.stringify({at:now(),...e})+'\n');
 const stopped=()=>stop||fs.existsSync(path.join(base,'STOP'));
 async function run(id){
  checkIdentity(buildIdentity(suite),build);
  const stage=(id.endsWith('-05')?'b06':'b0'+(Number(id.at(-1))+1))+'-'+id.toLowerCase();
  const env={...process.env,HERON_TEST_CNY_LEDGER:account,HERON_TEST_CNY_STAGE:stage,HERON_TEST_MODEL_QUEUE:'1',HERON_BOSS_INTERACTIVE:'0',
   HERON_ATOMIC_SUITE:currentSuite,RUN_MAX_STEPS:'',RUN_MAX_COST_USD:'',RUN_MAX_RUNTIME_MS:'',WORKER_TIMEOUT_MS:''};
  const child=spawn(process.execPath,['--no-warnings','--import','tsx','test/atomic/run.mjs','run',id],
    {cwd:root,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  events({id,type:'started',pid:child.pid});
  let out='',err='';
  child.stdout.on('data',b=>{if(out.length<6000)out+=b.toString()});
  child.stderr.on('data',b=>{if(err.length<3000)err+=b.toString()});
  const [code]=await once(child,'close');
  const runId=out.match(/(?:^|\n)(\d{8}T\d+Z-[\da-f]{8}) 1/)?.[1];
  const result=runId&&path.join(runs,runId,id,'result.json');
  const r=result&&fs.existsSync(result)?json(result):null;
  const entry={id,stage,runId,code,status:r?.status??'runner_error',ended:now()};
  if(err)fs.writeFileSync(path.join(base,id+'.err'),err);
  writeNew(path.join(base,id+'.json'),entry);events(entry);
  console.log(id,runId,entry.status);
  if(!r||r.errors.some(e=>/余额|\b402\b|费用上限/.test(e)))stop=true;
 }
 let launched=0;
 for(const id of ids){
   if(stopped())break;
   await run(id);
   launched++;
 }
 writeNew(path.join(base,'closed.json'),{at:now(),cancel:stop,launched,state:totals()});
 console.log('end',now(),stop);
}
if(main(import.meta.url))await launch();
