import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {appendEvidence,digest,evidence,openContract} from "../../server/quality.js";
import {executeTool} from "../../server/gateway.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {deliver} from "../../server/delivery.js";
import {snapshotCandidate,type Verdict,type Candidate} from "../../server/verifier.js";
import {unavailableAppend} from "../../server/append-stop.js";

const file="records/radar.md",prior="旧记录\n",added="本次评估\n",draft=prior+added;
const check=(target:string,matches=false)=>({target,matches,evidence:"本轮评估未提供出处"});
const reject=(target:string):Verdict=>({decision:"REPAIR_REQUIRED",checks:[check(file+" 评估行")],
  issues:[{code:"UNSUPPORTED",target,detail:"评估行有误，修正时发送这段指令"}]});
async function setup(t:TestContext,action="monitor_event"){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-append-")),store=new Store(dir);
  const root=store.defaultFilesDir(),name=path.join(root,file);
  fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,prior);
  const c=openContract(store,{id:"run",runId:"run",taskId:"task",
    goal:"先读 records/radar.md，评估事件后追加写入 records/radar.md。",executionDate:"2026-10-31"});
  const drafts=new RunDrafts("run",root);
  t.after(()=>{drafts.discard();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const ctx={contract:c,workspaceDir:root,runId:c.runId,taskId:c.taskId,drafts,allowedTools:["read_file","write_file"]};
  appendEvidence(store,c,"action",{tool:action,title:"测试版本更新"});
  for(const [tool,extra] of [["read_file",{}],["write_file",{mode:"append",content:added}],["read_file",{}]] as const)
    assert.ok(!(await executeTool(store,ctx,tool,{path:file,...extra})).isError);
  appendEvidence(store,c,"action",{tool:"worker_run",finishConfirmed:true});
  const answer="本次评估",x=snapshotCandidate(store,c,root,answer,drafts);
  const run=async(v:Verdict,option="")=>{
    let calls=0,allowed=true;
    const result=await deliver(store,c,root,answer,{provider:"fixture",model:"offline"},
      {costUsd:0,inputTokens:0,outputTokens:0},{drafts,started:Date.now(),alive:()=>true,canWrite:()=>allowed},
      async(_s,_sys,data)=>{
        calls++;
        if(calls===1){
          if(option==="revoked")allowed=false;
          if(option==="stale")fs.appendFileSync(name,"新编辑");
          return JSON.stringify(v);
        }
        if(calls===2){
          assert.deepEqual((data as any).allowed,[]);
          return JSON.stringify({answer:"仅更新答复"});
        }
        return JSON.stringify({decision:"PASS",issues:[],checks:[check(file,true),check("答复",true)]});
      });
    const log=evidence(store,c);
    const stops=log.filter(e=>e.kind==="action"&&e.payload.tool==="append_repair_unavailable");
    return {result,log,stops,calls,actual:fs.readFileSync(name,"utf8")};
  };
  return {x,drafts,run};
}
for(const action of ["monitor_event","schedule_clock"]){
  test(action+" keeps a confirmed append rejection without consuming a repair or publishing",async t=>{
    const {run}=await setup(t,action),v=reject(file+"（本次评估行）");
    v.checks!.unshift(check("最终答复"));v.issues.unshift(reject("最终答复").issues[0]);
    const {result,log,calls,stops,actual}=await run(v);
    assert.equal(calls,1);assert.equal(result.count,0);assert.deepEqual(result.verdict,v);
    assert.match(result.answer,/追加记录未通过核验.*草稿未发布/);assert.doesNotMatch(result.answer,/发送这段指令/);
    assert.equal(actual,prior);assert.equal(stops.length,1);
    assert.deepEqual(stops[0].payload,{tool:"append_repair_unavailable",attempt:0,
      path:file,hash:digest(draft),operation:2,check:2,issue:2});
    assert.equal(log.filter(e=>e.kind==="verification").length,1);
    assert.ok(!log.some(e=>e.kind==="artifact"||e.kind==="repair"||e.payload.tool==="silent_log"));
  });
}
test("a file name in the explanation or a mixed comparison does not block reply-only recovery",async t=>{
  const {run}=await setup(t),v=reject("最终答复");
  v.issues[0].detail=file+" 内容正确，答复遗漏条件";
  v.checks=[check(file,true),check("最终答复")];
  const {result,calls,stops,actual}=await run(v);
  assert.equal(calls,3);assert.equal(stops.length,0);assert.equal(result.verdict.decision,"PASS");
  assert.equal(result.answer,"仅更新答复");assert.equal(actual,draft);
});
test("mixed escalation evidence is never sufficient for this shortcut",async t=>{
  const {run}=await setup(t),v=reject(file+" #100 / 最终答复");
  v.issues[0].code="HIGH_PRIORITY_MISCLASSIFIED";
  const {result,calls,stops}=await run(v);
  assert.equal(calls,3);assert.equal(stops.length,0);assert.equal(result.count,1);
});
test("require an exact path in both a negative check and a file finding",async t=>{
  const {x,drafts}=await setup(t);
  for(const target of ["radar.md","relative/"+file,file+".bak",file+"/other",file+"x",file+" 与答复",
    file+" 及 finalReply",file+" 和 summary",file+"，一致性",file+" 跟 other.md","最终答复",file+" / response"]){
    assert.ok(!unavailableAppend(x,reject(target),drafts),target);
    assert.ok(!unavailableAppend(x,{...reject(file),checks:[check(target)]},drafts),target);
  }
  for(const checks of [undefined,[],[check(file,true)],[check("其他文件")]])
    assert.ok(!unavailableAppend(x,{...reject(file),checks},drafts));
  for(const code of ["FALSE_READ","UNLISTED","WRONG_REPLY"]){
    const v=reject(file);v.issues[0].code=code;assert.ok(!unavailableAppend(x,v,drafts));
  }
});
test("require exact append receipts, reviewed bytes, completed worker and explicit execution scope",async t=>{
  const {x,drafts}=await setup(t);
  const overrides:Partial<Candidate>[]=[{stage:"reply"},{pending:[]},{actions:[]},{documents:{[file]:prior}},
    {actions:[{tool:"worker_run",finishConfirmed:true}]},{actions:[{tool:"monitor_event"}]},
    {capacityOmissions:["other"]},{actions:[...x.actions!,{tool:"silent_log"}]},
    {actions:[...x.actions!,{tool:"notify_user"}]},
    {actions:[{tool:"monitor_event"},{tool:"worker_run",finishConfirmed:true,skipped:true}]}];
  for(const fields of [{created:true},{staged:false},{writeMode:"overwrite" as const},{hash:"changed"},{status:"error" as const}])
    overrides.push({receipts:x.receipts.map(r=>r.tool==="write_file"?{...r,...fields}:r)});
  for(const o of overrides)assert.ok(!unavailableAppend({...x,...o},reject(file),drafts));
});
for(const scenario of ["revoked","stale","fail","pass"]){
  test("does not override the original "+scenario+" path",async t=>{
    const {run}=await setup(t);
    const v=reject(file);
    if(scenario==="fail")v.decision="FAIL";
    if(scenario==="pass"){v.decision="PASS";v.issues=[];v.checks=[check(file,true)];}
    const {result,actual,stops}=await run(v,scenario);
    assert.equal(stops.length,0);
    assert.equal(actual,scenario==="pass"?draft:scenario==="stale"?prior+"新编辑":prior);
    assert.equal(result.verdict.decision==="PASS",scenario==="pass");
    if(scenario==="stale")assert.equal(result.verdict.issues[0].code,"STALE");
    if(scenario==="fail")assert.equal(result.verdict.decision,"FAIL");
  });
}
