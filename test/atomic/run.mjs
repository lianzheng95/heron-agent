import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {root,sha} from '../lib/business-plan.mjs';
import {compile,currentSuite,buildIdentity,writeNew,stamp,main,now} from './suite.mjs';
import {execute,paidAdmission} from './session.mjs';
import {readiness,allowed} from './connections.mjs';

export const archive=path.join(root,'test/.private/atomic');
export function freeze(suite,dir,details){
 const identity=buildIdentity(suite);
 for(const [key,digest] of Object.entries(identity.files)){
  const target=path.join(dir,'snapshot',key);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(path.join(root,key),target,fs.constants.COPYFILE_EXCL);
  assert.equal(sha(fs.readFileSync(target)),digest);
 }
 writeNew(path.join(dir,'manifest.json'),{...details,...identity});
 writeNew(path.join(dir,'suite.json'),{...suite,files:Object.keys(identity.files)});
 return identity;
}
export function plan(suite){
 return suite.catalog.filter(x=>x.scope==='atomic').map(row=>{
  const tasks=suite.tasks.filter(t=>t.plugin===row.id);
  const missing=tasks.flatMap(t=>t.required.filter(n=>!allowed(row).includes(n)));
  return {id:row.id,reason:readiness(suite,row)??(missing.length?'disabled_tool':null),taskIds:tasks.map(t=>t.id)};
 });
}
if(main(import.meta.url)){
 const [phase,...args]=process.argv.slice(2),suite=compile(process.env.HERON_ATOMIC_SUITE??currentSuite);
 const paid=phase==='run';
 assert(paid||phase==='prepare'||phase==='plan','plan | prepare [plugin IDs] | run <explicit task IDs>');
 const inventory=plan(suite);
 if(phase==='plan'){
  for(const row of inventory)console.log(row.id,row.reason??'ready');
 }else{
  if(paid){
   paidAdmission();
   assert(args.length,'select task IDs');
   assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone,'Asia/Shanghai');
  }
  const ready=inventory.filter(x=>!x.reason);
  const ids=paid?args:ready.filter(x=>!args.length||args.includes(x.id)).map(x=>x.taskIds[0]);
  assert(ids.length&&new Set(ids).size===ids.length&&ids.every(id=>ready.some(x=>x.taskIds.includes(id))),'invalid selection');
  if(!paid)assert(args.every(id=>ready.some(x=>x.id===id)),'plugin unavailable');
  const runId=stamp()+'-'+randomUUID().slice(0,8),dir=path.join(archive,'runs',runId);
  const details={runId,phase,started:now(),ids,ledger:paid?process.env.HERON_TEST_CNY_LEDGER:null,
   stage:paid?process.env.HERON_TEST_CNY_STAGE??'main':null,timezoneLocal:Intl.DateTimeFormat().resolvedOptions().timeZone};
  const identity=freeze(suite,dir,details);
  const workerSnapshotDir=path.join(dir,'snapshot','server');
  console.log(runId,ids.length);
  for(const id of ids){
   if(paid){
    paidAdmission();
    for(const [key,digest] of Object.entries(identity.files))assert.equal(sha(fs.readFileSync(path.join(root,key))),digest,'source changed mid-batch');
   }
   const t=suite.tasks.find(t=>t.id===id);
   const result=await execute({suite,t,runId,dir:path.join(dir,id),workerSnapshotDir,paid});
   fs.appendFileSync(path.join(dir,'index.jsonl'),JSON.stringify({id,status:result.status,submitted:result.submitted,evidenceHash:result.evidenceHash})+'\n');
   console.log(id,result.status,result.requests,result.hosts.length);
   if(paid&&['setup_error','execution_error','waiting_user','out_of_scope'].includes(result.status))break;
  }
  writeNew(path.join(dir,'closed.json'),{ended:now()});
 }
}
