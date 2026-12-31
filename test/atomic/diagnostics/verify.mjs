import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {hash,main} from '../suite.mjs';
import {root,json} from '../../lib/business-plan.mjs';
import {digest,lines,workerReceipts} from '../audit.mjs';

const dir=path.join(root,'test/.private/atomic/diagnostics');
const reports=path.join(root,'test/reports/atomic');
const batches=path.join(root,'test/.private/rounds');
const same=(a,b)=>assert.equal(digest(a),b,a);
function checkId(k){assert(/^\d{8}T\d+Z-[a-f0-9]+$/.test(k))}
function validateLocal(key,report){
 checkId(key);checkId(report);
 const d=path.join(dir,key),results=json(path.join(d,'index.json')),base=path.join(reports,report);
 const manifest=json(path.join(base,'manifest.json')),suite=json(path.join(base,'suite.json'));
 assert.equal(results.appHash,manifest.appHash);
 assert.equal(results.suiteHash,manifest.suiteHash);
 same(path.join(d,'diagnostic.mjs'),results.scriptHash);
 assert.equal(results.outbound,0);assert.equal(results.modelRequests,0);
 const expected=suite.tasks.filter(t=>['11','15','17','27A','27B','28','37','40A'].includes(t.plugin));
 assert.deepEqual(results.rows.map(r=>r.id),expected.map(t=>t.id));
 for(const [i,row] of results.rows.entries()){
  const t=expected[i],file=path.join(d,row.id,'trace.jsonl');
  assert.equal(row.taskHash,t.taskHash);
  same(file,row.traceHash);
  const trace=lines(file),markers=trace[0].data.markers;
  assert(trace.every((e,j)=>e.seq===j+1));
  assert.equal(trace[0].data.taskHash,t.taskHash);
  assert.equal(trace.at(-1).kind,'end');
  const {traceHash,...data}=row;
  assert.deepEqual(trace.at(-1).data,data);
  const calls=trace.filter(e=>e.kind==='gateway').map(e=>e.data);
  assert.equal(calls.length,row.calls);assert(calls.every(c=>!c.res.isError));
  assert.deepEqual([...new Set(calls.map(c=>c.name))].sort(),[...t.required].sort());
  const text=calls.map(c=>c.res.content.map(x=>x.text).join('\n')).join('\n');
  assert.deepEqual(markers.filter(m=>!text.includes(m)),row.missing);
  if(t.id==='AT-28-02'&&suite.version==='1.0.1'){
   const amount=label=>Number(text.match(new RegExp(label+'：¥([0-9.]+)'))?.[1]);
   assert.equal(amount('收入')-amount('支出'),480);
  }
 }
 return {key,version:suite.version,index:digest(path.join(d,'index.json')),traces:results.rows.length,
  calls:results.rows.reduce((n,r)=>n+r.calls,0),missingMarkers:results.rows.filter(r=>r.missing.length).map(r=>r.id),
  sameHarness:results.harnessHash===manifest.harnessHash};
}
function validateReplay(key){
 checkId(key);
 const d=path.join(dir,key),input=json(path.join(d,'index.json')),header=json(path.join(d,'summary.json'));
 assert.equal(hash(input),header.indexHash);
 function base(row){
  checkId(row.campaign);assert(/^S\d+-[SC]\d+$/.test(row.id));
  return path.join(batches,row.campaign,row.id);
 }
 for(const r of input.rows){
  assert(/^run_[\w-]+\.json$/.test(r.n));
  const f=path.join(base(r),'workers',r.n);same(f,r.sha256);
  const w=json(f).trace;
  assert.equal(w.result.status,r.status);
  assert.equal(workerReceipts(w.messages).size,r.accepted);
  assert.equal(r.accepted+r.errored+r.incomplete,r.calls);
 }
 for(const r of input.chat)same(path.join(base(r),'trace.jsonl'),r.sha256);
 assert.equal(header.workers,input.rows.length);
 assert.equal(header.accepted,input.rows.reduce((n,r)=>n+r.accepted,0));
 return header;
}
if(main(import.meta.url)){
 const [oldRun,newRun,replay,oldReport,newReport]=process.argv.slice(2);
 const before=validateLocal(oldRun,oldReport),after=validateLocal(newRun,newReport),archive=validateReplay(replay);
 const suite=id=>json(path.join(reports,id,'suite.json')).tasks.filter(t=>t.scope==='atomic');
 const a=suite(oldReport),b=suite(newReport);
 assert.equal(a.length,b.length);
 const changed=[];
 for(const t of b){
  const prior=a.find(x=>x.id===t.id);
  assert.deepEqual(t.prompts,prior.prompts);
  if(t.taskHash!==prior.taskHash)changed.push(t.id);
 }
 assert(after.sameHarness);
 console.log(JSON.stringify({before,after,archive,changed,common:b.length-changed.length},null,2));
}
