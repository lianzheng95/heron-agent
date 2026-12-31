// Read the actual scored pairs. A summary copied into a replay folder
// does not supersede the original input hashes, or unlock a paid batch.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {decision,verifiedComparison} from "../../scripts/workbench-progress-gate.mjs";
import {json,root,sha} from "./business-plan.mjs";

// Reuse the pairwise rules on whole prior panels. A gain against the
// immediately preceding STOP must not erase a regression from an older run.
// New cases never contribute to the denominator of an existing panel.
export function historicalChecks(candidate,controls){
  const byId=new Map(candidate.map(row=>[row.id,row]));
  assert.ok(byId.size&&byId.size===candidate.length&&controls.length);
  const panels=controls.map(({key,rows})=>{
    const missing=[],changed=[],pairs=[];
    for(const before of rows){
      const {id}=before,after=byId.get(id);
      if(!after){missing.push(id);continue;}
      if(before.taskHash!==after.taskHash||before.configHash!==after.configHash){
        changed.push(id);continue;
      }
      pairs.push({id,before,after});
    }
    if(missing.length||changed.length)return {key,verdict:"STOP",missing,changed};
    const {verdict,before,after,lost,lostOutputs,reasons,changes,delivery}=decision(pairs);
    return {key,verdict,before,after,lost,lostOutputs,reasons,delivery,
      lostChecks:changes.filter(c=>c.lost.length).map(c=>({id:c.id,checks:c.lost}))};
  });
  return {verdict:panels.every(p=>p.verdict==="IMPROVED")?"IMPROVED":"STOP",panels};
}

function checkHistory(found,archive){
  const [latest]=found;
  const runs=new Map();
  for(const {version,gate,pairs} of found){
    for(const side of ["before","after"]){
      const key=gate.keys[side],rows=pairs.map(p=>p[side]);
      const manifest=json(path.join(archive,version,key,"manifest.json"));
      const {model,provider,harness,timezone,isolation,limits,progress}=manifest;
      const {HERON_TEST_MODEL_QUEUE,...perTask}=limits;
      const settings={model,provider,harness,timezone,isolation,perTask};
      if(progress?.scope==="comparison"){
        const source=found.find(v=>v.version===progress.version&&v.folder===progress.folder);
        assert.ok(source&&source.gate.keys.after<key,"缺少历史对照，未请求模型");
        assert.deepEqual(source.gate.keys,progress.keys);
        assert.deepEqual(source.gate.inputs,progress.inputs);
      }
      const item={key,settings,rows};
      if(runs.has(key))assert.deepEqual(runs.get(key),item,"同批次的两份记录不一致");
      runs.set(key,item);
    }
  }
  const candidate=runs.get(latest.gate.keys.after);
  runs.delete(candidate.key);
  const controls=[...runs.values()].sort((a,b)=>a.key.localeCompare(b.key));
  for(const c of controls)assert.deepEqual(c.settings,candidate.settings,"模型或单题设置改变，无法核对历史退化");
  return {history:historicalChecks(candidate.rows,controls),controls};
}

export function latestComparison(archive=path.join(root,"test/reports")){
  const found=[];
  for(const version of fs.readdirSync(archive,{withFileTypes:true})){
    if(!version.isDirectory()||!/^v\d+\.\d+\.\d+$/.test(version.name))continue;
    const reports=path.join(archive,version.name);
    for(const dir of fs.readdirSync(reports,{withFileTypes:true})){
      if(!dir.isDirectory())continue;
      const present=name=>fs.existsSync(path.join(reports,dir.name,name+".json"));
      if(!present("gate"))continue;
      if(!present("matched")&&!present("metrics")&&!present("task-recovery"))continue;
      found.push(verifiedComparison(reports,dir.name));
    }
  }
  if(!found.length)throw Error("缺少业务配对判定，未请求模型");
  found.sort((a,b)=>b.gate.keys.after.localeCompare(a.gate.keys.after));
  const [latest]=found;
  for(const other of found.slice(1))if(other.gate.keys.after===latest.gate.keys.after)
    assert.deepEqual(other.gate,latest.gate,"同批次存在相互矛盾的判定");
  return {...latest,...checkHistory(found,archive)};
}

// An earlier improvement is evidence only for its tested code. Compare the
// runner, application, package lock and scoring rules; editing report prose
// alone must not change the eligibility of that build.
export function sameCandidate(comparison,workspace=root){
  const {keys,builds}=comparison.gate;
  assert.match(keys.after,/^\d{8}T\d+Z-[a-f0-9]{6}$/);
  const file=path.join(workspace,"test/.private/rounds",keys.after,"hashes.json");
  if(!fs.existsSync(file))return false;
  const raw=fs.readFileSync(file);
  assert.equal(sha(raw),comparison.pairs[0].after.fingerprint,"candidate source manifest changed");
  const entries=Object.entries(JSON.parse(raw));
  const common=entries.filter(([k])=>/^(?:server[\\/]|test[\\/]lib[\\/]|package|test[\\/](?:JUDGE|EVALUATION|functional))/.test(k))
    .sort(([a],[b])=>a.localeCompare(b));
  assert.equal(sha(JSON.stringify(common)),builds.after,"candidate build differs from scored build");
  const relative=p=>p.replaceAll("\\","/");
  const expected=new Map(entries.map(([k,v])=>[relative(k),v]));
  const code=["server","test/lib"].flatMap(d=>fs.readdirSync(path.join(workspace,d),{recursive:true})
    .filter(f=>/\.(?:mjs|ts)$/.test(f)).map(f=>d+"/"+relative(f)));
  const original=[...expected.keys()].filter(k=>/^(?:server|test\/lib)\//.test(k));
  if(!code.length||original.length!==code.length)return false;
  return [...code,"package.json","package-lock.json","test/JUDGE.md","scripts/workbench-progress-gate.mjs"].every(name=>
    expected.has(name)&&sha(fs.readFileSync(path.join(workspace,name)))===expected.get(name));
}

export function businessAdmission(tasks,comparison=latestComparison(),workspace=root){
  const {version,folder,gate,pairs,history}=comparison;
  const evidence={version,folder,keys:gate.keys,inputs:gate.inputs,verdict:gate.verdict};
  if(!["IMPROVED","STOP"].includes(gate.verdict))throw Error("缺少可验证的判定，未请求模型");
  if(!history?.panels?.length||!["IMPROVED","STOP"].includes(history.verdict))
    throw Error("STOP 缺少历史对照，未请求模型");
  evidence.history={verdict:history.verdict,controls:history.panels.map(p=>p.key),sha256:sha(JSON.stringify(history))};
  if(sameCandidate(comparison,workspace)){
    if(gate.verdict==="IMPROVED"){
      if(history.verdict!=="IMPROVED"||!history.panels.every(p=>p.verdict==="IMPROVED"))
        throw Error("STOP 历史同题仍有退化或证据不足，未请求模型");
      return {...evidence,scope:"expansion"};
    }
    throw Error("STOP 已测试过相同构建，未请求模型");
  }
  const selected=new Set(tasks.map(t=>t.id));
  if(!tasks.length||selected.size!==tasks.length||!tasks.every(t=>t.mode==="one-off"&&pairs.some(p=>
    p.id===t.id&&p.after.taskHash===t.taskHash&&p.after.configHash===t.configHash)))
    throw Error("STOP 已停止付费扩测，只能复核冻结的同题对照，未请求模型");
  // Subsets can help diagnose the loss but never constitute a release
  // decision. Retain a previous pass and a failure as paired controls.
  const subset=pairs.filter(p=>selected.has(p.id));
  if(!subset.some(p=>p.before.pass)||!subset.some(p=>!p.before.pass))
    throw Error("STOP 复核须同时含原通过题和失败题，未请求模型");
  return {...evidence,scope:"comparison",claim:sha(JSON.stringify([gate.keys.after,gate.builds.after]))};
}
