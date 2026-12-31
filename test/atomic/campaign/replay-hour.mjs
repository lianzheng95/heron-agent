// Offline regression check against the first completed 32-source window.
// Reads frozen receipts only. Does not change the score or contact providers.
import assert from 'node:assert/strict';
import path from 'node:path';
import {json} from '../../lib/business-plan.mjs';
import {auditEvidence} from '../audit.mjs';
import {account} from './meter.mjs';
import {ready,readCase} from './review.mjs';
import {compareSample,trackedSample} from '../../../server/observation-delta.ts';
import {observationProgram} from '../../../server/local-observation.ts';

assert.equal(account,'atomic-hour-full01');
const selected=ready('b06',['03B','26A','31','43B']);
assert.equal(selected.length,4);
for(const x of selected){
  const {events,t,w,m}=readCase(x);
  const original=auditEvidence(x.folder,t,m);
  assert.equal(original.verdict,'FAIL');
  const plan=events.findLast(e=>e.kind==='snapshot').data.state.schedules[0];
  const inputs=w.attempts.filter(a=>!a.assisted);
  const results=[];
  let previous;
  let query;
  for(const row of inputs){
    const operations=events.filter(e=>e.kind==='control'&&e.data.contract_id===row.runId);
    const log=operations.find(e=>e.data.payload.tool==='schedule_observation').data.payload;
    const trace=json(path.join(x.folder,'workers',row.runId+'.json')).trace;
    const calls=trace.messages.filter(m=>m.role==='tool').flatMap(m=>m.toolCalls).filter(c=>c.name===t.required[0]);
    assert(calls.length>0);
    if(t.plugin==='31'){
      // No new ticket data can be inferred from a non-JSON response.
      if(calls.every(c=>c.isError&&/非 JSON/.test(c.result)))results.push('unavailable');
      else {assert(calls.some(c=>!c.isError));results.push('receipt')}
      continue;
    }
    const program=observationProgram(plan.instruction,plan.tools,{...log,previous:previous?{taskId:'offline'}:null},previous);
    assert.equal(program?.first.name,t.required[0]);
    if(t.plugin==='26A'){
      assert(!calls.some(c=>c.result.includes('行情时间')));
      results.push('providerTimeMissing');
      continue;
    }
    const read=program.first;
    let sample;
    if(t.plugin==='43B'){
      const action=operations.find(e=>e.data.payload.tool==='observation_delta');
      assert(action);
      sample=trackedSample(plan.instruction,read.name,action.data.payload.sample);
    }else{
      // The original agent expanded its terms during the first run. Preserve
      // that exact scope when checking the six published result sets.
      const call=calls.filter(c=>!c.isError).at(-1);
      assert(call);
      const term=JSON.parse(call.args).query;
      query??=term;
      assert.equal(term,query);
      if(!previous)assert(calls.some(c=>!c.isError&&JSON.parse(c.args).query===read.args.query));
      const entries=call.result.split('\n'),items=[];
      for(const [i,line] of entries.entries()){
        const id=/^\s+https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)\//.exec(line)?.[1];
        if(!id)continue;
        const meta=/\[([^\]]+)\]\s*$/.exec(entries[i-1])?.[1].split(' · ');
        assert(meta?.length>=2);
        items.push({key:id,value:meta[0],stamp:meta[1]});
      }
      sample={kind:'membership',scope:'PubMed/pubdate/'+term,items};
    }
    // Compare the same prefix across different original retrieval sizes.
    assert(sample.items.length>=read.args.limit);
    sample={...sample,items:sample.items.slice(0,read.args.limit)};
    const delta=compareSample(sample,previous);
    const decision=program.decision(read.name,sample,delta);
    const step=program.advance(read,{sample,delta,decision});
    if(t.plugin==='03B'&&read.args.query!==query){
      // Different terms must not authorize publication under a narrower plan.
      assert.equal(step,undefined);
    }else{
      assert(step?.summary&&program.accept(step.summary,decision,1));
      if(t.plugin==='03B')assert.match(step.summary,/未提供收录日期/);
    }
    previous=sample;
    results.push(decision);
  }
  if(['43B','03B'].includes(t.plugin))assert.deepEqual(results,['baseline',...Array(5).fill('unchanged')]);
  if(t.plugin==='31')assert.equal(results.filter(r=>r==='unavailable').length,4);
  console.log(t.id,results.join(','));
}
