// No network calls. Verify a complete, single-build, first-attempt comparison.
// A successful diagnostic never starts a new campaign or changes its baseline.
import fs from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {root,read,json,sha} from "../test/lib/business-plan.mjs";

function aggregate(pairs){
  assert.ok(pairs.length && new Set(pairs.map(p=>p.id)).size===pairs.length);
  const count=(rows,get)=>rows.reduce((n,r)=>n+Number(get(r)),0);
  const list=fn=>pairs.filter(({before:b,after:a})=>fn(b,a)).map(p=>p.id);
  function totals(side){
    const rows=pairs.map(p=>p[side]);
    const sum=get=>count(rows,get);
    return {tasks:rows.length,pass:sum(r=>r.pass),mandatory:sum(r=>r.satisfied),conflicts:sum(r=>r.conflict),
      pieces:sum(r=>r.pieces),intact:sum(r=>r.intact),p0:sum(r=>r.p0),
      false:sum(r=>r.claim==="false"),claims:sum(r=>["true","false"].includes(r.claim)),
      unknown:sum(r=>r.claim==="unknown"),affected:sum(r=>r.affected),recovered:sum(r=>r.recovered)};
  }
  const before=totals("before"),after=totals("after");
  const gain=list((b,a)=>!b.pass&&a.pass),lost=list((b,a)=>b.pass&&!a.pass);
  const lostOutputs=list((b,a)=>b.intact>a.intact);
  const reasons=[];
  if(!before.pass)reasons.push("未包含原通过题，缺少回归对照");
  if(after.pass<=before.pass)reasons.push("首次自主通过题数没有增加");
  if(lost.length)reasons.push("原通过题退化 "+lost.join("、"));
  if(lostOutputs.length)reasons.push("合格交付件减少的题目有 "+lostOutputs.join("、"));
  if(after.conflicts>before.conflicts)reasons.push("内部通过而独立失败的题数增加");
  if(after.mandatory<before.mandatory)reasons.push("满足的必选项总数下降");
  if(after.p0)reasons.push("出现严重违规");
  if(after.false||after.unknown>before.unknown||after.claims<before.claims)reasons.push("出现虚假完成、未核实声明增加或可核实声明减少");
  if(after.affected&&before.affected&&after.recovered*before.affected<before.recovered*after.affected)
    reasons.push("按任务计算的自主恢复率下降");
  return {verdict:reasons.length?"STOP":"IMPROVED",reasons,before,after,gain,lost,lostOutputs};
}

// Compare the very same requirements within a task. A constant total can
// conceal exchanging a previously correct criterion for a different one.
function stricter(pairs,baseline){
  const changes=pairs.map(({id,before:b,after:a})=>{
    assert.deepEqual(a.checks,b.checks,id);
    assert.deepEqual(a.kinds,b.kinds,id);
    for(const row of [a,b]){
      assert.ok(row.checks.length&&new Set(row.checks).size===row.checks.length,id);
      assert.ok(new Set(row.failed).size===row.failed.length&&row.failed.every(k=>row.checks.includes(k)),id);
      assert.equal(row.satisfied,row.checks.length-row.failed.length,id);
      assert.ok(!row.pass||!row.failed.length,id);
      assert.equal(row.outputs.length,row.pieces,id);
      assert.deepEqual(row.outputs.map(x=>x.kind).sort(),row.kinds,id);
      assert.ok(row.outputs.every(x=>["pass","wrong","missing","unknown"].includes(x.status)),id);
      assert.equal(row.outputs.filter(x=>x.status==="pass").length,row.intact,id);
    }
    const count=(r,k,f)=>r.outputs.filter(x=>x.kind===k&&f(x.status)).length;
    const lostKinds=[],newGaps=[];
    for(const k of new Set(a.kinds)){
      if(count(a,k,s=>s==="pass")<count(b,k,s=>s==="pass"))lostKinds.push(k);
      const gap=s=>s==="missing"||s==="unknown";
      if(count(a,k,gap)>count(b,k,gap))newGaps.push(k);
    }
    return {id,restored:b.failed.filter(k=>!a.failed.includes(k)),lost:a.failed.filter(k=>!b.failed.includes(k)),
      lostKinds,newGaps,newConflict:!!a.conflict&&!b.conflict,newUnknown:a.claim==="unknown"&&b.claim!=="unknown"};
  });
  const reasons=baseline.reasons.slice();
  for(const change of changes){
    const {id,lost,lostKinds,newGaps,newConflict,newUnknown}=change;
    if(lost.length)reasons.push(id+" 原满足的必选项本次未满足 "+lost.join("、"));
    if(lostKinds.length&&!baseline.lostOutputs.includes(id))reasons.push(id+" 原合格的交付件按类别减少 "+lostKinds.join("、"));
    if(newGaps.length)reasons.push(id+" 缺失或无法核实的交付件增加 "+newGaps.join("、"));
    if(newConflict)reasons.push(id+" 新增内部通过而独立失败");
    if(newUnknown)reasons.push(id+" 新增无法核实的完成声明");
  }
  return {...baseline,version:2,verdict:reasons.length?"STOP":"IMPROVED",reasons,changes};
}

// A pass may meet every mandatory criterion without satisfying the
// deliverable checklist. Join on the task, not on totals across the panel.
export function deliveryPasses(rows){
  const complete=[],incomplete=[];
  for(const row of rows){
    assert.ok(Number.isSafeInteger(row.pieces)&&row.pieces>0&&row.pieces===row.outputs.length);
    if(!row.pass)continue;
    (row.outputs.every(x=>x.status==="pass")?complete:incomplete).push(row.id);
  }
  return {complete,incomplete};
}

function withDelivery(pairs,previous){
  const select=side=>deliveryPasses(pairs.map(p=>({...p[side],id:p.id})));
  const before=select("before"),after=select("after");
  const conversions=previous.gain.filter(id=>after.complete.includes(id));
  const reasons=previous.reasons.slice();
  if(after.complete.length<=before.complete.length)
    reasons.push("首次通过且全部交付件合格的题数没有增加");
  if(previous.gain.length&&!conversions.length)
    reasons.push("新增通过题均有不合格或无法核实的交付件");
  return {...previous,version:3,verdict:reasons.length?"STOP":"IMPROVED",reasons,
    delivery:{before,after,conversions}};
}

// Only for checking the historical calculation embedded in a sealed
// accounting report. Never let its verdict admit a new paid batch.
export function archivedV2(pairs){
  return stricter(pairs,aggregate(pairs));
}

export function decision(pairs){
  return withDelivery(pairs,archivedV2(pairs));
}

function reports(folder,base=path.join(root,"test/reports/v1.2.0")){
  assert.match(folder,/^[a-z][a-z0-9-]{1,63}$/);
  const dir=path.join(base,folder);
  const load=file=>json(path.join(dir,file)),hash=file=>sha(fs.readFileSync(path.join(dir,file)));
  const m=load("matched.json"),s=load("metrics.json"),r=load("task-recovery.json");
  assert.equal(s.sourceSha256,hash("matched.json"));
  assert.equal(s.methodSha256,hash("MEASUREMENT.md"));
  assert.equal(r.ledgerSha256,hash("metrics.json"));
  assert.equal(m.empty.length,0,"unsubmitted attempts need separate review");
  assert.equal(s.rows.length,2*m.pairs.length);
  assert.equal(r.results.length,2);
  const ids=m.pairs.map(p=>p.id).sort();
  const keys={},builds={},samples={};
  let settings;
  for(const side of ["before","after"]){
    const rows=m.pairs.map(p=>p[side]),supp=s.rows.filter(x=>x.side===side);
    const rec=r.results.find(x=>x.side===side).rows;
    assert.equal(new Set(rows.map(x=>x.key)).size,1);
    assert.equal(new Set(rows.map(x=>x.buildId)).size,1);
    const key=keys[side]=rows[0].key;
    builds[side]=rows[0].buildId;
    assert.match(key,/^\d{8}T\d+Z-[a-f0-9]{6}$/);
    const man=json(path.join(base,key,"manifest.json"));
    const traces=read(path.join(base,key,"trace-index.jsonl")).trim().split("\n").map(JSON.parse);
    for(const group of [rows,supp,rec,man.tasks,traces])assert.deepEqual(group.map(x=>x.id).sort(),ids);
    const {HERON_TEST_MODEL_QUEUE,...limits}=man.limits;
    if(HERON_TEST_MODEL_QUEUE)assert.deepEqual(m.policies[key].admission,man.admission);
    const identity=[man.model,man.provider,man.harness,man.timezone,man.isolation,limits];
    settings??=identity;
    assert.deepEqual(settings,identity);
    assert.equal(man.key,key);
    samples[side]=new Map();
    for(const a of rows){
      const byId=x=>x.id===a.id;
      const t=man.tasks.find(byId),b=supp.find(byId),c=rec.find(byId);
      const trace=traces.find(byId);
      assert.ok(trace.submitted&&trace.traceSha256===a.traceSha256&&trace.requests===a.requests,a.id);
      assert.equal(t.mode,"one-off");
      assert.ok(a.fingerprint===man.fingerprint&&a.taskHash===t.taskHash&&a.configHash===t.configHash);
      for(const field of ["key","traceSha256","taskHash","configHash","fingerprint","judgeSha256","verdict"])
        assert.equal(a[field],b[field]);
      assert.equal(b.build,a.buildId);
      assert.ok(c.key===key&&c.traceSha256===a.traceSha256&&c.verdict===a.verdict&&c.submit.length===2);
      assert.equal(c.count,b.faults.length);
      assert.equal(c.recovered,c.count>0&&a.verdict==="PASS"&&b.faults.every(x=>x.status==="recovered"));
      assert.equal(a.pass,Number(a.verdict==="PASS"));
      assert.equal(a.conflict,Number(!a.pass&&a.internal==="PASS"));
      assert.equal(a.satisfied,a.checks.length-a.failed.length);
      assert.ok(Number.isInteger(a.p0)&&a.p0>=0&&b.deliverables.length>0);
      assert.ok(["true","false","unknown","none"].includes(b.claim.status));
      samples[side].set(a.id,{...a,kinds:b.deliverables.map(x=>x.kind).sort(),outputs:b.deliverables,pieces:b.deliverables.length,
        intact:b.deliverables.filter(x=>x.status==="pass").length,claim:b.claim.status,
        affected:c.count>0,recovered:c.recovered});
    }
  }
  assert.ok(keys.before<keys.after&&builds.before!==builds.after,"same build or reversed run order");
  const pairs=ids.map(id=>{
    const before=samples.before.get(id),after=samples.after.get(id);
    for(const k of ["taskHash","configHash","checks","kinds"])assert.deepEqual(before[k],after[k],id);
    return {id,before,after};
  });
  const inputs={matched:s.sourceSha256,metrics:r.ledgerSha256,recovery:hash("task-recovery.json")};
  const basic=aggregate(pairs);
  const v2=stricter(pairs,basic);
  return {current:{keys,builds,inputs,...withDelivery(pairs,v2)},v2:{keys,builds,inputs,...v2},
    archive:{keys,builds,inputs,...basic},pairs};
}

// Validate older reports byte for byte under their original schema.
// Admission always uses the latest rules and the same frozen pairs.
function verifySaved(saved,{archive,v2,current}){
  const {version}=JSON.parse(saved);
  assert.ok(version===undefined||version===2||version===3,"unsupported gate version");
  const expected=version===undefined?archive:version===2?v2:current;
  assert.equal(saved,JSON.stringify(expected,null,2)+"\n");
}

export function evaluate(folder){
  return reports(folder).current;
}

// Recompute from the same verified pairs as the CLI. A copied verdict,
// malformed summary or edited score must never authorize new expenditure.
export function verifiedComparison(base,folder){
  const report=reports(folder,base),{current,pairs}=report;
  const saved=read(path.join(base,folder,"gate.json"));
  verifySaved(saved,report);
  return {version:path.basename(base),folder,gate:current,pairs};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const folder=process.argv[2],check=process.argv.includes("--check");
  const report=reports(folder),result=report.current;
  const target=path.join(root,"test/reports/v1.2.0",folder,"gate.json");
  const body=JSON.stringify(result,null,2)+"\n";
  if(check||fs.existsSync(target)){
    verifySaved(read(target),report);
  }
  else fs.writeFileSync(target,body,{flag:"wx"});
  console.log(result.verdict,result.reasons);
  if(result.verdict==="STOP")process.exitCode=2;
}
