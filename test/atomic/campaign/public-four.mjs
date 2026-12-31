// A single mixed run. The four hourly jobs share only the accounting ledger
// with the sixteen foreground questions. Every question uses a new store.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {root,json} from '../../lib/business-plan.mjs';
import {account,base,file,runs,snapshot,totals} from './meter.mjs';
import {compile,extendedSuite,buildIdentity,now,writeNew,main} from '../suite.mjs';
import {readiness,allowed} from '../connections.mjs';
import {digest,lines,checkSnapshot} from '../audit.mjs';
import {SpendLedger,cnyPolicy,requestPolicy} from '../../../server/test-spend.ts';

export const sources=['26B','26C','40B','40C'];
export const ids=[5,1,2,3,4].flatMap(i=>sources.map(id=>'AT-'+id+'-0'+i));
function checkIdentity(a,b){
 for(const k of ['appHash','harnessHash','suiteHash','suiteVersion','provider','model'])assert.equal(a[k],b[k],k);
}
async function launch(){
 assert.equal(account,'atomic-hour-public01');
 assert(!fs.existsSync(file)&&!fs.existsSync(path.join(base,'plan.json')));
 const suite=compile(extendedSuite),build=buildIdentity(suite);
 const prep=path.join(runs,'20261229T064934963Z-b25c41c7');
 const probe=path.join(root,'test/.private/atomic/probes/20261229T064917182Z-b62613');
 for(const folder of [prep,probe])checkIdentity(json(path.join(folder,'manifest.json')),build);
 checkSnapshot(prep,json(path.join(prep,'manifest.json')));
 const checked=lines(path.join(probe,'index.jsonl'));
 for(const id of ids){
  const task=suite.tasks.find(t=>t.id===id),row=suite.catalog.find(r=>r.id===task.plugin);
  assert(!readiness(suite,row)&&task.required.length&&task.required.every(n=>allowed(row).includes(n)));
  const receipt=checked.find(r=>r.id===row.id);
  assert(receipt.status==='receipt'&&receipt.traceSha256===digest(path.join(probe,row.id,'trace.jsonl')));
  assert.equal(json(path.join(prep,'AT-'+row.id+'-01/result.json')).status,'prepared');
 }
 const start=await snapshot('start');
 assert(start.available&&start.units>0);
 assert.equal(requestPolicy().maxOutput,32768);
 new SpendLedger(file,'meter-only').close();
 writeNew(path.join(base,'plan.json'),{...build,mode:'public',ids,account,at:now(),start,budget:0,units:cnyPolicy.units,
   runner:digest(import.meta.filename),policy:requestPolicy(),runtimeMs:null,timeout:'idle'});
 console.log(account,now(),ids.length);
 let stop=false;
 const events=e=>fs.appendFileSync(path.join(base,'events.jsonl'),JSON.stringify({at:now(),...e})+'\n');
 const stopped=()=>stop||fs.existsSync(path.join(base,'STOP'));
 async function run(id){
  checkIdentity(buildIdentity(suite),build);
  const stage=(id.endsWith('-05')?'b06':'b0'+(Number(id.at(-1))+1))+'-'+id.toLowerCase();
  const env={...process.env,HERON_TEST_CNY_LEDGER:account,HERON_TEST_CNY_STAGE:stage,HERON_TEST_MODEL_QUEUE:'1',
   HERON_ATOMIC_SUITE:extendedSuite,RUN_MAX_STEPS:'',RUN_MAX_COST_USD:'',RUN_MAX_RUNTIME_MS:'',WORKER_TIMEOUT_MS:''};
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
  if(!r||r.violations.length||r.errors.some(e=>/余额|402|费用上限/.test(e)))stop=true;
 }
 const resident=[];
 for(const id of ids.slice(0,4)){
  if(stopped())break;
  resident.push(run(id));
  await delay(12000);
 }
 const pending=ids.slice(4);
 async function foreground(){while(pending.length&&!stopped())await run(pending.shift())}
 await Promise.all([...resident,foreground(),foreground()]);
 writeNew(path.join(base,'closed.json'),{at:now(),cancel:stop,launched:ids.length-pending.length-4+resident.length,state:totals()});
 console.log('end',now(),stop);
}
if(main(import.meta.url))await launch();
