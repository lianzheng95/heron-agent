import assert from 'node:assert/strict';
import path from 'node:path';
import {lines,digest} from '../audit.mjs';
import {json} from '../../lib/business-plan.mjs';
import {compareSample} from '../../../server/observation-delta.ts';

export function historical(portfolio,local){
 const totals={done:0,budget:0,storage:0,review:0,provider:0},evidence=[];
 let increments;
 for(const short of '01 02 03A 03B 04 05A 05B 05C 06 07 08 10 11 48A 47B 09 17 18A'.split(' ')){
  const id='AT-'+short+'-05',a=portfolio.rows.find(x=>x.id===id).attempts.findLast(t=>t.submitted);
  const p=path.join(local,'runs',a.runId,id),result=json(path.join(p,'result.json'));
  const f=path.join(p,'trace.jsonl');
  assert.equal(digest(f),a.traceHash);
  assert.equal(a.traceHash,result.evidence['trace.jsonl']);
  const ev=lines(f),snap=ev.findLast(e=>e.kind==='snapshot')?.data;
  const workers=[];
  for(const file of Object.keys(result.evidence).filter(file=>/^workers\/[^/]+\.json$/.test(file))){
   const target=path.join(p,file);
   assert.equal(digest(target),result.evidence[file]);
   const w=json(target).trace,task=snap.state.tasks.find(t=>t.id===w.taskId);
   const err=task.error||w.result.error||'';
   const category=task.status==='done'?'done':/人民币/.test(err)?'budget':/文件|write_file|read_file|读写|本地日志/.test(err)?'storage':/核验/.test(err)?'review':/HTTP 429|HTTP 432/.test(err)?'provider':null;
   assert(category,id);
   totals[category]++;
   workers.push({file,sha256:result.evidence[file],category});
  }
  assert.equal(workers.length,short==='09'?0:5);
  evidence.push({id,runId:a.runId,traceHash:a.traceHash,workers});
  if(short==='08'){
   const samples=ev.filter(e=>e.kind==='control'&&e.data.kind==='operation'&&e.data.payload.tool==='hn_top_stories')
    .map(e=>({kind:'score',scope:'front',items:[...e.data.payload.excerpt.matchAll(/^- \[(\d+)分[^\n]*\n[^\n]*news\.ycombinator\.com\/item\?id=(\d+)/gm)].map(([,score,key])=>({key,value:Number(score)}))}));
   const d=compareSample(samples[1],samples[0]);
   increments=d.changes.map(r=>r.delta);
   assert.deepEqual(increments,[23,84,3,4,1]);
   assert.deepEqual(d.leaders,[samples[0].items[1].key]);
   assert.equal(compareSample(samples[1],samples[1]).status,'unchanged');
  }
 }
 assert.deepEqual(totals,{done:5,budget:47,storage:25,review:4,provider:4});
 return {totals,evidence,increments,replayed:evidence.reduce((s,x)=>s+x.workers.length,0)};
}
