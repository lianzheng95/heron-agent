import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {openContract,evidence,digest} from "../../server/quality.js";
import {inspect,reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {currentScheduledReads,scheduledReads} from "../../server/workbench/scheduled-reads.js";
import {RunBudget,guardTools} from "../../server/budget.js";
import {formatToolResultForTrace} from "../../server/task-worker.js";
import {executeTool} from "../../server/gateway.js";

const day="2026-11-30",files=["data/input.jsonl","rules.md"],output=["daily/"+day+"-log.md","daily/"+day+"-items.csv"];
const goal="生成日报，最多 8 步。\n1) 读 data/input.jsonl 与 rules.md，核对。\n2) 写 daily/<YYYY-MM-DD>-log.md。\n3) 写 daily/<YYYY-MM-DD>-items.csv。保留历史版本。";
async function fixture(t:TestContext,rule=goal){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-read-set-"));
  const store=new Store(dir),root=store.defaultFilesDir();
  const rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()}) as any;
  t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const put=(f:string,text:string)=>{const file=path.join(root,f);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);};
  put(files[0],"");put(files[1],"规则");
  const tools=["read_file","write_file","list_files"];
  const session=store.createChatSession().id;
  const sch=store.addSchedule({instruction:rule,tools,frequency:"daily",timeOfDay:"11:00",originChatSessionId:session,workspaceDir:root});
  const task=store.createManualTask({instruction:rule,triggerKind:"schedule",scheduleId:sch.id,originChatSessionId:session});
  const id="run_"+task.id;
  const active=store.updateTask(task.id,{status:"running",runId:id})!;
  const c=openContract(store,{id,runId:id,taskId:task.id,goal:rule,parentId:sch.id,sessionId:session,executionDate:day});
  const drafts=new RunDrafts(id,root);
  let launch:any[];
  rt.spawnWorker=async(...args:any[])=>{launch=args;return {status:"failed",error:"offline"};};
  await rt.runWorker(active,id,undefined,drafts);
  const [p,,,,wb,scope]=launch!;
  const run=async(name:string,args:Record<string,unknown>)=>{
    let reply:any;
    await rt.handleToolRequest({connected:true,send:(r:unknown)=>{reply=r;}},active,id,
      {requestId:"offline",name,args},p.allowedTools,drafts,wb,scope);
    return reply;
  };
  const receipts=()=>evidence(store,c).filter(e=>e.kind==="operation").map(e=>e.payload);
  const candidate=()=>snapshotCandidate(store,c,root,"结果",drafts);
  return {store,root,sch,task,c,drafts,run,put,p,receipts,candidate};
}

test("the schedule chooses immutable input groups, not arbitrary paths or examples",()=>{
  const rule=(s:string)=>scheduledReads({goal:s,executionDate:day,outputs:output});
  assert.deepEqual(rule(goal),{inputs:files,previous:output});
  assert.deepEqual(rule(goal.replace("保留历史版本","")),{inputs:files});
  assert.deepEqual(rule(goal.replace("1) 读","① 读取").replace(" 与 ","、"))?.inputs,files);
  for(const bad of ["示例\n"+goal,goal.replace("8 步","八项"),goal.replace("1) 读","1) 不要读"),
    goal.replace("1) 读","1) 若文件存在读"),goal.replace("rules.md","../pass.md"),
    goal.replace("rules.md","D:/pass.md"),goal.replace("rules.md","data/input.jsonl"),
    goal.replace("rules.md","rules.md/.."),goal.replace("rules.md","rules.*"),
    goal.replace("rules.md","a.md、b.md、c.md、d.md"),goal.replace("rules.md",".ssh/id.md"),
    goal.replace("rules.md","rules.md 或 other.md"),goal+"请逐个读取。"])assert.equal(rule(bad),undefined,bad);
});

test("one budgeted request gives distinct file receipts and verifies every mandatory input",async t=>{
  const {c,p,store,put,run,receipts,candidate}=await fixture(t);
  assert.deepEqual(c.inputs,files);
  assert.deepEqual(p.toolSpecs.find((s:any)=>s.name==="read_file").parameters.properties.group.enum,["inputs","previous"]);
  assert.equal(inspect(candidate()).issues.filter(i=>i.code==="SOURCE_INCOMPLETE").length,2);
  const budget=new RunBudget({maxSteps:1,maxCostUsd:1,maxRuntimeMs:30000});
  const [read]=guardTools([{name:"read_file",execute:(_:string,args:any)=>run("read_file",args)}],budget);
  const input='{"value":"A"}\n'.repeat(365);
  put(files[0],input);
  const result=await read.execute("first",{group:"inputs"});
  assert.equal(result.isError,false);
  const text=result.content.map((b:{text:string})=>b.text).join("\n");
  assert.equal(formatToolResultForTrace(result,17_000),text);
  assert.deepEqual(result.content.map((b:{text:string})=>b.text),
    ["文件 "+files[0]+"（"+Buffer.byteLength(input)+"B）\n"+input,"文件 rules.md（6B）\n规则"]);
  assert.equal(budget.steps,1);
  const rs=receipts();
  assert.equal(rs.length,2);
  assert.deepEqual(rs.map(x=>x.path),files);
  assert.equal(rs[0].hash,digest(input));
  assert.ok(rs.every(r=>r.complete&&r.call===rs[0].call&&r.outputHash===digest(text)));
  assert.equal(store.listToolCalls().length,1);
  assert.ok(reviewInput(candidate(),store).operations.every(r=>r.readGroup?.call===rs[0].call));
  assert.ok(!inspect(candidate()).issues.some(i=>i.code==="SOURCE_INCOMPLETE"));
  const blocked=await read.execute("next",{group:"previous"});
  assert.ok(blocked.isError);
  assert.equal(store.listToolCalls().length,1);
  put(files[0],"external");
  assert.ok(inspect(candidate()).issues.some(i=>i.code==="STALE_SOURCE"));
});

test("no group is available to chat, unrelated scopes, disabled tools, edited plans or stale attempts",async t=>{
  const {store,root,sch,run,task,c,drafts}=await fixture(t);
  assert.equal(currentScheduledReads({...c,sessionId:undefined},{...task,originChatSessionId:undefined},
    {...sch,originChatSessionId:undefined}),undefined);
  const context={workspaceDir:root,allowedTools:["read_file"],taskId:task.id,runId:c.id,drafts,contract:c};
  for(const patch of [{contract:undefined},{drafts:undefined},{sourceScope:{tools:["read_file"]}},{runId:"other"},{allowedTools:[]}]){
    assert.ok((await executeTool(store,{...context,...patch},"read_file",{group:"inputs"})).isError);
  }
  for(const args of [{path:"wrong",group:"inputs"},{group:"extra"},{group:["inputs"]},{group:"inputs",paths:files}])
    assert.equal((await run("read_file",args)).isError,true);
  store.updateSchedule(sch.id,{tools:["write_file"]});
  assert.equal((await run("read_file",{group:"inputs"})).isError,true);
  store.updateSchedule(sch.id,{tools:["read_file"],instruction:goal+"改变"});
  assert.equal((await run("read_file",{group:"inputs"})).isError,true);
  store.updateSchedule(sch.id,{instruction:goal});
  store.updateTask(task.id,{runId:"another"});
  assert.equal((await run("read_file",{group:"inputs"})).isError,true);
});

test("missing, empty and present are distinct, and the group cannot overwrite a file created in between",async t=>{
  const {run,put,drafts,receipts}=await fixture(t);
  put(output[0],"");
  const r=await run("read_file",{group:"previous"});
  assert.deepEqual(r.content.map((b:{text:string})=>b.text),["文件 "+output[0]+"（0B）\n","文件 "+output[1]+"（不存在）"]);
  const rows=receipts();
  assert.equal(rows[1].status,"error");
  assert.ok(!rows[1].complete&&!rows[1].hash&&rows[1].readGroup.missing);
  put(output[1],"other task");
  assert.ok(!drafts.unchanged());
  assert.ok((await run("write_file",{path:output[1],content:"replacement"})).isError);
  assert.ok(!(await run("read_file",{group:"previous"})).isError);
  assert.ok(drafts.unchanged());
  assert.ok(!(await run("write_file",{path:output[1],content:"replacement"})).isError);
  assert.ok((await run("read_file",{group:"previous"})).isError);
  assert.ok((await run("read_file",{group:"inputs"})).isError);
  assert.ok(!(await run("read_file",{path:output[1]})).isError);
});

test("review rejects a changed group member even with the same file length and modification time",async t=>{
  const {root,run,put,drafts}=await fixture(t);
  const reset=()=>fs.utimesSync(path.join(root,files[1]),1700000000,1700000000);
  reset();
  assert.equal((await run("read_file",{group:"inputs"})).isError,false);
  assert.ok(drafts.unchanged());
  put(files[1],"改动");
  reset();
  assert.ok(!drafts.unchanged());
});

test("long, binary and aliased members cannot expose a partial set or leave successful receipts",async t=>{
  const {root,run,put,receipts}=await fixture(t);
  put(files[0],"first member");
  for(const v of ["L".repeat(12001),"binary\u0000input"]){
    put(files[1],v);
    const result=await run("read_file",{group:"inputs"});
    assert.ok(result.isError);
    assert.doesNotMatch(result.content[0].text,/first member/);
  }
  fs.linkSync(path.join(root,files[1]),path.join(root,"alias.md"));
  assert.ok((await run("read_file",{group:"inputs"})).isError);
  assert.ok(receipts().every(r=>r.status==="error"&&!r.hash));
  assert.ok(!(await run("read_file",{path:files[0]})).isError);
});

test("a complete group can cross the single-file limit without truncating, splitting or forging file receipts",async t=>{
  const {run,put,receipts}=await fixture(t);
  const first="文件 rules.md（3B）\nabc\n".padEnd(12000,"报");
  put(files[0],first);
  put(files[1],"A".repeat(4001));
  assert.ok((await run("read_file",{group:"inputs"})).isError);
  assert.ok(receipts().every(r=>!r.hash));
  put(files[1],"A".repeat(4000));
  const result=await run("read_file",{group:"inputs"});
  assert.equal(result.isError,false);
  assert.equal(result.content.length,2);
  assert.equal(formatToolResultForTrace(result,17_000),result.content.map((b:{text:string})=>b.text).join("\n"));
  assert.deepEqual(receipts().filter(r=>r.complete).map(r=>r.hash),[digest(first),digest("A".repeat(4000))]);
});

test("a named previous group cannot be counted as a readback, and stale source prevents publication",async t=>{
  const {c,run,put,drafts,candidate}=await fixture(t);
  for(const file of output)put(file,"old");
  await run("read_file",{group:"inputs"});
  await run("read_file",{group:"previous"});
  for(const file of output)await run("write_file",{path:file,content:"new"});
  const view=candidate();
  assert.equal(view.receipts.filter(r=>r.readBeforeWrite).length,2);
  assert.ok(inspect({...view,answer:"所有文件均已回读"}).issues.some(i=>i.code==="FALSE_READ"));
  assert.equal(c.inputs.length,2);
  put(files[1],"external change");
  assert.ok(!drafts.unchanged());
  assert.throws(()=>drafts.commit(view.documents,()=>true,()=>{}));
});

test("a schedule with a missing-input fallback does not invent a mandatory read or a new history requirement",async t=>{
  const {c,run}=await fixture(t,goal.replace("保留历史版本","若文件不存在则说明"));
  assert.equal(c.inputs.length,0);
  assert.ok((await run("read_file",{group:"previous"})).isError);
  assert.ok(!(await run("read_file",{group:"inputs"})).isError);
});
