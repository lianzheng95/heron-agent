// Offline only. No budget initialization, model, worker or credential access.
// Use --json for reproducible evidence. A STOP decision returns exit code 2.
import assert from "node:assert/strict";
import {historicalChecks,latestComparison} from "../test/lib/paid-batch.mjs";
import {deliveryPasses} from "./workbench-progress-gate.mjs";
import {sha} from "../test/lib/business-plan.mjs";

const args=process.argv.slice(2);
assert.ok(!args.length||args.length===1&&args[0]==="--json");
const {version,folder,gate,history,controls,pairs}=latestComparison();
const current={key:gate.keys.after,rows:pairs.map(p=>p.after)};
assert.deepEqual(historicalChecks(current.rows,controls),history);
const panels=[...controls,current];

// Counterexamples only. Replace a single score record, never write a
// new judgment or merge best-of runs into the observed results.
const cases=[];
for(const source of controls){
  for(const prior of source.rows){
    const same=current.rows.find(r=>r.id===prior.id);
    if(!same||prior.taskHash!==same.taskHash||prior.configHash!==same.configHash)continue;
    const hypothetical=current.rows.map(row=>row.id===prior.id?prior:row);
    const trial=historicalChecks(hypothetical,panels);
    const last=trial.panels.at(-1);
    cases.push({from:source.key,id:prior.id,pass:last.after.pass,againstLatest:last.verdict,
      againstHistory:trial.verdict,lost:[...new Set(trial.panels.flatMap(p=>p.lost??[]))]});
  }
}

const verdict=gate.verdict==="IMPROVED"&&history.verdict==="IMPROVED"?"IMPROVED":"STOP";
const output={
  version,folder,keys:gate.keys,inputs:gate.inputs,pairVerdict:gate.verdict,verdict,
  evidence:panels.map(({key,rows})=>({key,digest:sha(JSON.stringify(rows)),tasks:rows.length,
    passed:rows.filter(r=>r.pass).map(r=>r.id),delivery:deliveryPasses(rows),
    intact:rows.reduce((s,r)=>s+r.intact,0),mandatory:rows.reduce((s,r)=>s+r.satisfied,0)})),
  history,simulatedSingleSubstitutions:{
    count:cases.length,acceptedAgainstLatest:cases.filter(t=>t.againstLatest==="IMPROVED").length,
    acceptedAgainstHistory:cases.filter(t=>t.againstHistory==="IMPROVED").length,cases,
  },
};
if(args.length)console.log(JSON.stringify(output,null,2));
else {
  console.log(verdict,version,folder);
  for(const r of output.evidence){
    console.log(r.key,"首次通过且交付完整",r.delivery.complete.length+"/"+r.tasks,
      "通过但交付未全合格",r.delivery.incomplete.join("、")||"无");
  }
  for(const p of history.panels){
    console.log(p.key,p.verdict,p.before?[p.before.pass,p.after.pass]:[p.missing,p.changed]);
    for(const reason of p.reasons??[])console.log("  "+reason);
  }
  console.log("仅用于检验规则的单题替换次数",cases.length);
}
if(verdict==="STOP")process.exitCode=2;
