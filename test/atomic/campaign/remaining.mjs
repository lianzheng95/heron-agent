// Retest archived failures plus the populated DingTalk watch, once each. Each run has a new store.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {root,json} from '../../lib/business-plan.mjs';
import {account,base,file,runs,snapshot,totals} from './meter.mjs';
import {compile,currentSuite,buildIdentity,now,writeNew,main} from '../suite.mjs';
import {readiness,allowed} from '../connections.mjs';
import {digest,checkSnapshot} from '../audit.mjs';
import {SpendLedger,cnyPolicy,requestPolicy} from '../../../server/test-spend.ts';

export const sources=["18C","19A","35A","36A","38A","39A"];
export const archives=['bound01','bound02','ding01','recheck01'].map(name=>path.join(root,'test/reports/atomic/atomic-hour-'+name+'/evidence.json'));
const previous=archives.at(-1),all=archives.map(json);
export const earlier={...all[0],rows:[...new Map(all.flatMap(a=>a.rows.map(r=>[r.id,r]))).values()]};
const failed=earlier.rows.filter(r=>r.verdict==='FAIL');
const control='AT-19A-05';
const watches=[control,...failed.filter(r=>r.id.endsWith('-05')).map(r=>r.id)];
export const ids=[...watches,...failed.filter(r=>!r.id.endsWith('-05')).map(r=>r.id).sort((a,b)=>Number(a.startsWith('AT-38A'))-Number(b.startsWith('AT-38A')))];
assert(earlier.rows.length===40&&failed.length===9&&new Set(ids).size===10&&watches.length===3);
assert.equal(earlier.rows.find(r=>r.id===control)?.verdict,'PASS');
assert.deepEqual([...ids].sort(),['18C-01','19A-05','35A-05','36A-03','38A-01','38A-02','38A-03','38A-04','38A-05','39A-03'].map(s=>'AT-'+s));
function checkIdentity(a,b){
 for(const k of ['appHash','harnessHash','suiteHash','suiteVersion','provider','model'])assert.equal(a[k],b[k],k);
}
async function launch(){
 assert.equal(account,'atomic-hour-final10');
 assert(!fs.existsSync(file)&&!fs.existsSync(path.join(base,'plan.json')));
 const suite=compile(currentSuite),build=buildIdentity(suite);
 const prep=path.join(runs,'20261229T141028997Z-31e16492');
 const manifest=json(path.join(prep,'manifest.json'));
 checkIdentity(manifest,build);
 checkSnapshot(prep,manifest);
 assert.equal(earlier.suiteHash,build.suiteHash);
 for(const id of ids){
  const task=suite.tasks.find(t=>t.id===id),row=suite.catalog.find(r=>r.id===task.plugin);
  assert(!readiness(suite,row)&&task.required.length&&task.required.every(n=>allowed(row).includes(n)));
  assert.equal(task.taskHash,earlier.rows.find(r=>r.id===id).taskHash);
  assert.equal(json(path.join(prep,'AT-'+row.id+'-01/result.json')).status,'prepared');
 }
 const start=await snapshot('start');
 assert(start.available&&start.units>0);
 assert.equal(requestPolicy().maxOutput,32768);
 new SpendLedger(file,'meter-only').close();
 writeNew(path.join(base,'plan.json'),{...build,mode:'retest',ids,previous:digest(previous),history:archives.map(p=>digest(p)),account,at:now(),start,budget:0,units:cnyPolicy.units,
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
 const resident=[],startTime=Date.now();
 for(const id of watches){
  if(stopped())break;
  resident.push(run(id));
  await delay(12000);
 }
 const pending=ids.slice(watches.length);
 async function foreground(){
  while(pending.length&&!stopped()){
   const id=pending[0];
   // Keep the four separate BOSS questions between the background reads.
   if(id.startsWith('AT-38A-')){
    const due=startTime+(5+(Number(id.at(-1))-1)*9)*60000;
    while(Date.now()<due&&!stopped())await delay(Math.min(10000,due-Date.now()));
   }
   if(!stopped())await run(pending.shift());
  }
 }
 await Promise.all([...resident,foreground()]);
 writeNew(path.join(base,'closed.json'),{at:now(),cancel:stop,launched:ids.length-pending.length-watches.length+resident.length,state:totals()});
 console.log('end',now(),stop);
}
if(main(import.meta.url))await launch();
