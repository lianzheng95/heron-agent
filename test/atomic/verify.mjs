import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,json,read} from '../lib/business-plan.mjs';
import {main,hash} from './suite.mjs';
import {auditEvidence,checkSnapshot,firstAttempts,aggregate,digest} from './audit.mjs';

const history=path.join(root,'test/reports/atomic'),vault=path.join(root,'test/.private/atomic');
const same=(dir,entry)=>assert.equal(digest(path.join(dir,entry[0])),entry[1],entry[0]);
const validId=k=>/^\d{8}T\d+Z-[a-f0-9]+$/.test(k);
export function verify(key,withTrace=true){
 assert(validId(key));
 const dir=path.join(history,key),m=json(path.join(dir,'manifest.json'));
 assert.equal(key,m.key);
 for(const pair of Object.entries(m.artifacts))same(dir,pair);
 const suite=json(path.join(dir,'suite.json')),data=json(path.join(dir,'results.json')),tasks=read(path.join(dir,'TASKS.md'));
 const {suiteHash,...bundle}=suite;
 assert.equal(hash(bundle),suiteHash);assert.equal(suiteHash,m.suiteHash);
 assert.equal(m.versionKey,data.versionKey);
 for(const {taskHash,...t} of suite.tasks){
  assert.equal(hash(t),taskHash);
  assert(tasks.includes('### '+t.id+'　')&&tasks.includes(t.criteria[0]),t.id);
 }
 const first=firstAttempts(data.attempts);
 const principal=suite.tasks.filter(t=>t.scope==='atomic');
 assert.deepEqual(data.metrics,aggregate(principal,first));
 assert.deepEqual(data.first,Object.fromEntries(first));
 for(const r of data.rows)assert.deepEqual(r.metrics,aggregate(principal.filter(t=>t.plugin===r.id),first));
 assert.equal(data.rows.reduce((n,r)=>n+r.metrics.total,0),principal.length);
 const reports=read(path.join(dir,'RESULTS.md'));
 for(const match of reports.matchAll(/\(TASKS\.md#p(\w+)\)/g))assert(tasks.includes('## P'+match[1].toUpperCase()+'\n'));
 if(withTrace){
  checkSnapshot(path.join(vault,'reports',key),m);
  for(const probe of data.probes){
   assert(validId(probe.key)&&/^\d+[A-Z]?$/.test(probe.id));
   same(path.join(vault,'probes',probe.key,probe.id),['trace.jsonl',probe.traceHash]);
  }
  for(const run of data.runs){
   assert(validId(run.runId));
   const base=path.join(vault,'runs',run.runId);
   same(base,['manifest.json',run.manifestHash]);
   const header=json(path.join(base,'manifest.json')),frozen=checkSnapshot(base,header);
   for(const x of [...data.preps,...data.attempts].filter(x=>x.runId===run.runId&&x.evidenceHash)){
    const t=frozen.tasks.find(t=>t.id===x.id);
    const folder=path.join(base,t.id);
    const verified=auditEvidence(folder,t,header);
    assert.equal(verified.evidenceHash,x.evidenceHash);
    assert.equal(verified.resultHash,x.resultHash);
    if(x.judgeHash)assert.equal(verified.judgeHash,x.judgeHash);
   }
  }
 }
 return {key,versionKey:data.versionKey,metrics:data.metrics,preps:data.preps.length,probeEvents:data.probes.length,withTrace};
}
if(main(import.meta.url)){
 const keys=process.argv.slice(2).filter(v=>v!=='--public');
 for(const k of keys.length?keys:fs.readdirSync(history).filter(validId).sort())console.log(JSON.stringify(verify(k,!process.argv.includes('--public'))));
}
