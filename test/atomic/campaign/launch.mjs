import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {root,json,sha} from '../../lib/business-plan.mjs';
import {compile,buildIdentity,now,writeNew,stamp,main} from '../suite.mjs';
import {account,base,runs,baseline,totals,cny,snapshot,variant,history,stagePrefix,repaired} from './meter.mjs';
import {cnyPolicy,requestPolicy} from '../../../server/test-spend.ts';
export const plan=baseline();
export const initialInterruptions=new Map(variant?[]:[
 ['AT-01-05','20261228T060906740Z-bed89a87'],
 ['AT-02-05','20261228T060921789Z-85892c33'],
 ['AT-03A-05','20261228T060939456Z-40118c05']
]);
export function idsFor(batch){
 const first=['AT-11-01','AT-27A-01','AT-28-01'];
 if(batch==='b01')return first;
 assert(/^b0[2-6]$/.test(batch));
 return plan.ids.filter(id=>id.endsWith('-0'+(Number(batch.slice(-1))-1))&&!first.includes(id));
}
export function candidates(){
 const out=[];
 for(const key of fs.readdirSync(runs)){
  const dir=path.join(runs,key),file=path.join(dir,'manifest.json');
  if(!fs.existsSync(file))continue;
  const head=json(file);
  if(head.phase!=='run'||head.ledger!==account)continue;
  if((head.stage.match(/^b0[1-6]-(h\d+-)/)?.[1]??'')!==stagePrefix)continue;
  assert(head.runId===key);
  for(const k of ['appHash','harnessHash','suiteHash'])assert.equal(head[k],plan[k],k);
  for(const id of head.ids){
   const folder=path.join(dir,id),file=path.join(folder,'result.json');
   const r=fs.existsSync(file)?json(file):null;
   const started=fs.existsSync(path.join(folder,'task.json'));
   const closed=fs.existsSync(path.join(dir,'closed.json'));
   if(r||started||!closed)out.push({key,id,folder,stage:head.stage,closed,r});
  }
 }
 return out;
}
async function launch(batch,limit,selected){
 assert(!account.startsWith('atomic-hour-'),'Use hour.mjs');
 const all=idsFor(batch);assert(variant||batch!=='b01');
 const resident=batch==='b06',existing=candidates();
 if(repaired)assert(selected.length>0&&(resident?selected.length<=3:limit===1),'targeted retests only');
 const policy=requestPolicy();
 if(repaired)assert(policy.maxOutput===32768&&plan.maxOutput===policy.maxOutput&&plan.hold===policy.hold);
 else assert.equal(policy.hold,cnyPolicy.hold);
 const recovery=id=>initialInterruptions.has(id)&&fs.existsSync(path.join(base,'interruptions',id+'.json'));
 // A process may fail its admission check before creating a run. Preserve
 // the original claim and allow one explicit, independently guarded launch.
 const cold=new Set();
 for(const id of all.filter(x=>selected.includes(x)&&!recovery(x))){
  const claim=path.join(base,'claims',id+'.json');
  if(!fs.existsSync(claim)||existing.some(x=>x.id===id))continue;
  const prior=json(claim),dir=path.join(base,batch,prior.key);
  if(prior.batch!==batch||prior.id!==id||!fs.existsSync(path.join(dir,'closed.json')))continue;
  const events=fs.readFileSync(path.join(dir,'events.jsonl'),'utf8').trim().split(/\r?\n/).map(l=>JSON.parse(l));
  const stage=batch+'-'+stagePrefix+id.toLowerCase();
  if(events.some(x=>x.id===id&&x.type==='complete'&&x.status==='runner_error'&&!x.runId&&x.code!==0&&!x.paid&&!x.held)
    &&!totals().summary.some(x=>x.stage===stage||x.stage===stage+'-worker'))cold.add(id);
 }
 const claimName=id=>id+(recovery(id)?'-r1':cold.has(id)?'-admission-retry':'')+'.json';
 const ids=all.filter(id=>!existing.some(x=>x.id===id&&(!recovery(id)||initialInterruptions.get(id)!==x.key))&&!fs.existsSync(path.join(base,'claims',claimName(id)))&&(!selected.length||selected.includes(id)));
 assert(!selected.some(x=>!all.includes(x)));
 assert(ids.length,'no pending selections');
 const build=buildIdentity(compile('v1.0.2'));
 for(const k of ['appHash','harnessHash','suiteHash'])assert.equal(build[k],plan[k]);
 const check=await snapshot(batch+'-before');
 assert(check.available&&check.units>=policy.hold);
 const key=stamp(),d=path.join(base,batch,key);
 const runtimeMs=history&&batch==='b05'?210000:undefined;
 writeNew(path.join(d,'launch.json'),{batch,key,at:now(),ids,limit,runtimeMs,policy,script:sha(fs.readFileSync(import.meta.filename))});
 const record=entry=>fs.appendFileSync(path.join(d,'events.jsonl'),JSON.stringify({at:now(),...entry})+'\n');
 let index=0,halt='',last=0,completed=0,previous;
 const release=async()=>{
  while(!halt){
   if(index>=ids.length)return;
   if(resident&&Date.now()-last<(history?55000:variant?42000:35000)){await delay(1250);continue}
   if(resident&&history&&previous){
    const prev=candidates().find(x=>x.id===previous);
    const p=prev&&path.join(prev.folder,'trace.jsonl');
    if(!prev?.r&&(!p||!fs.existsSync(p)||!fs.readFileSync(p,'utf8').includes('"kind":"window"'))){await delay(3000);continue}
   }
   if(fs.existsSync(path.join(base,'STOP'))){halt='manual_stop';return}
   let bill;
   try{bill=totals()}catch(e){if([5,6].includes(e.errcode)){await delay(2500);continue}throw e}
   const {committed,billed}=bill;
   const protectedUnits=bill.summary.filter(x=>x.state==='held'&&['b06-at-01-05','b06-at-02-05','b06-at-01-05-r1-worker','b03-at-01-02','b05-h2-at-03a-04','b06-h2-at-26a-05'].includes(x.stage)).reduce((s,x)=>s+x.cost,0);
   if(repaired&&bill.held>protectedUnits){halt='other_calls_in_progress';return}
   if(billed+protectedUnits>(plan.budget*plan.units-policy.hold)){halt='insufficient';return}
   if(!resident&&billed+protectedUnits+0.50*plan.units>plan.budget*plan.units-policy.hold){halt='in_progress_window';return}
   if(!resident&&billed+protectedUnits>plan.budget*plan.units-2*policy.hold){
    const minute=(new Date().getMinutes()+30)%30;
    if(minute>=12&&minute<18){await delay(15000);continue}
   }
   if(!resident&&!variant&&committed>plan.budget*plan.units-2*cnyPolicy.hold&&billed+protectedUnits<=plan.budget*plan.units-2*cnyPolicy.hold){await delay(2000);continue}
   if(committed>plan.budget*plan.units-policy.hold||os.freemem()<2.6*1024**3){await delay(5000);continue}
   last=Date.now();return;
  }
 };
 const worker=async()=>{
  while(index<ids.length&&!halt){
   await release();
   if(index>=ids.length||halt)return;
   const id=ids[index++],stage=batch+'-'+stagePrefix+id.toLowerCase()+(recovery(id)?'-r1':'');
   previous=id;
   const claim=path.join(base,'claims',claimName(id));
   writeNew(claim,{at:now(),key,batch,id});
   const env={...process.env,...(runtimeMs?{RUN_MAX_RUNTIME_MS:String(runtimeMs)}:{}),HERON_TEST_CNY_LEDGER:account,HERON_TEST_CNY_STAGE:stage,HERON_TEST_MODEL_QUEUE:'1',HERON_ATOMIC_SUITE:'v'+plan.version};
   const child=spawn(process.execPath,['--no-warnings','--import','tsx','test/atomic/run.mjs','run',id],{cwd:root,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
   record({id,type:'launch',pid:child.pid,stage});
   let log='',stderr='';
   child.stdout.on('data',x=>{log+=x.toString().slice(0,1800)});
   child.stderr.on('data',x=>{stderr+=x.toString().slice(0,2000)});
   const [code,signal]=await once(child,'close');
   const runId=log.match(/(?:^|\n)(\d{8}T\d+Z-[\da-f]{8}) 1/)?.[1];
   const f=runId&&path.join(runs,runId,id,'result.json');
   const result=f&&fs.existsSync(f)?json(f):undefined;
   const status=result?.status??'runner_error';
   const bill=totals(),rows=bill.summary.filter(x=>x.stage===stage||x.stage===stage+'-worker');
   const paid=cny(rows.filter(x=>x.state==='billed').reduce((a,b)=>a+b.cost,0));
   const held=cny(rows.filter(x=>x.state==='held').reduce((a,b)=>a+b.cost,0));
   record({type:'complete',id,runId,code,signal,status,paid,held,stderrHash:sha(stderr)});
   console.log(batch,++completed,id,runId??'-',status,paid,'held',held);
   if(code||!result?.submitted||held||['out_of_scope','waiting_user','execution_error'].includes(status)||result.errors?.some(e=>/不足|余额|费用上限|unauthorized|api key|401|402/i.test(e)))halt='check_'+id;
  }
 };
 console.log(batch,key,ids.length);
 await Promise.all(Array.from({length:Math.min(ids.length,limit)},()=>worker().catch(e=>{
  halt='controller_error';
  record({type:halt,code:e.code??e.name,error:sha(String(e.message))});
  console.log(batch,halt,e.code??e.name);
 })));
 const close={at:now(),completed,halt};
 writeNew(path.join(d,'closed.json'),close);
 let delta;
 try{const seen=await snapshot(batch+'-end');delta=cny(plan.start.units-seen.units)}catch{record({type:'balance_pending'})}
 console.log(batch,'end',completed,halt||'ok',cny(totals().billed),'balanceDelta',delta??'pending');
}
if(main(import.meta.url)){
 const [batch,...selected]=process.argv.slice(2);
 await launch(batch,batch==='b06'?plan.plugins.length:Math.max(1,Math.min(variant?4:2,Number(process.env.ATOMIC_LANES??1))),selected);
}
