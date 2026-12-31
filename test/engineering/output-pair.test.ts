import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {openContract,parseContract} from "../../server/quality.js";
import {inspect,reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {deliver} from "../../server/delivery.js";
import {versionPolicy} from "../../server/output-versions.js";

const day="2026-11-17",names=["out/"+day+"-digest.md","out/"+day+"-data.csv"];
const goal="输出两份文件：out/<YYYY-MM-DD>-digest.md 与 out/<YYYY-MM-DD>-data.csv。已有同名文件保留，不覆盖、不删除历史版本。完成后汇报两份文件路径。";
const next=(n:number)=>names.map(s=>s.replace(/\.(md|csv)$/,"-"+n+".$1"));
const tools=["list_files","write_file","read_file"];
async function fixture(t:TestContext,rule=goal){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-schedule-pair-"));
  const store=new Store(dir),root=store.defaultFilesDir();
  const rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()}) as any;
  t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const session=store.createChatSession().id;
  const sch=store.addSchedule({instruction:rule,tools,frequency:"daily",timeOfDay:"10:00",originChatSessionId:session,workspaceDir:root});
  const queued=store.createManualTask({instruction:rule,triggerKind:"schedule",scheduleId:sch.id,originChatSessionId:session});
  const id="run_"+queued.id;
  const active=store.updateTask(queued.id,{status:"running",runId:id})!;
  const c=openContract(store,{id,runId:id,taskId:queued.id,goal:rule,parentId:sch.id,sessionId:session,executionDate:day});
  const drafts=new RunDrafts(id,root);
  let launch:any[];
  rt.spawnWorker=async(...args:any[])=>{launch=args;return {status:"failed",error:"offline"};};
  await rt.runWorker(active,id,undefined,drafts);
  const [p,,,,wb,scope]=launch!;
  const send=async(name:string,args:Record<string,unknown>)=>{
    let reply:any;
    await rt.handleToolRequest({connected:true,send:(r:unknown)=>{reply=r;}},active,id,
      {requestId:"offline",name,args},p.allowedTools,drafts,wb,scope);
    return reply;
  };
  const list=async(folder="out")=>(await send("list_files",{path:folder})).content.map((b:any)=>b.text).join("\n");
  const write=(file:string,mode="overwrite")=>send("write_file",{path:file,content:file.endsWith(".csv")?"item,n\na,1":"任务报告",mode});
  const disk=(file:string)=>path.join(root,file);
  const seed=(files=names)=>{fs.mkdirSync(disk("out"),{recursive:true});for(const f of files)fs.writeFileSync(disk(f),"历史");};
  const candidate=(files=names)=>snapshotCandidate(store,c,root,files.join("、"),drafts);
  const spec=p.toolSpecs.find((s:any)=>s.name==="write_file");
  return {store,sch,disk,seed,candidate,c,drafts,list,write,spec,root};
}

test("only two explicitly declared daily outputs with same-name preservation allow matching successors",()=>{
  const rule=(s:string,outputs=names,inputs:string[]=[])=>versionPolicy({goal:s,executionDate:day,outputs,inputs});
  assert.equal(rule(goal),"pair");
  assert.deepEqual(parseContract(goal,day).outputs,names);
  assert.deepEqual(parseContract(goal,day,true).outputs,[]);
  assert.deepEqual(parseContract("示例："+goal,day).outputs,[]);
  assert.deepEqual(parseContract("不要"+goal,day).outputs,[]);
  for(const bad of [goal+"禁止另起文件。",goal+"文件名必须固定。",goal+"同名时跳过。",goal+"只允许写入原路径。",
    goal+"后缀为 -copy。",goal.replace("已有同名文件保留","保留历史版本"),goal.replace("已有同名文件保留","已有输入文件保留"),
    "示例："+goal,goal.replace("不覆盖","允许覆盖"),goal.replace("不删除","删除"),goal+"当天重新执行可以覆盖。"])
    assert.equal(rule(bad),undefined,bad);
  assert.equal(rule(goal,names,[names[1]]),undefined);
  assert.equal(rule(goal,names.slice(0,1)),undefined);
  assert.equal(rule(goal,[...names,"other.md"]),undefined);
});

test("first delivery keeps exact names and an in-run edit cannot replace an existing file",async t=>{
  const {spec,write,drafts,candidate,disk}=await fixture(t);
  assert.deepEqual(spec.parameters.properties.mode.enum,["overwrite"]);
  assert.ok((await write(next(2)[0])).isError);
  assert.ok(!(await write(names[0])).isError);
  assert.ok(!(await write(names[0])).isError);
  assert.throws(()=>drafts.commit(candidate().documents,()=>true,()=>{}));
  assert.ok(!(await write(names[1])).isError);
  assert.equal(inspect(candidate()).decision,"PASS");
  drafts.commit(candidate().documents,()=>true,()=>{});
  assert.ok(names.every(f=>fs.existsSync(disk(f))));
});

test("a verified complete pair can be delivered under a new version without touching any previous one",async t=>{
  const {list,seed,disk,write,drafts,candidate,c,store,root}=await fixture(t);
  const previous=[...names,...next(2)],targets=next(3);
  seed(previous);
  assert.ok((await write(names[0])).isError);
  assert.ok((await write(targets[0])).isError);
  const hint=await list();
  for(const f of targets)assert.ok(hint.includes(f));
  for(const bad of [...previous,...next(4),"other.md","out/../"+targets[0]])assert.ok((await write(bad)).isError);
  assert.ok((await write(targets[0],"append")).isError);
  assert.ok(!(await write(targets[0])).isError);
  assert.equal(inspect(candidate(targets)).decision,"UNVERIFIED");
  await list();
  assert.ok(!(await write(targets[1])).isError);
  assert.ok(inspect(candidate()).issues.some(i=>i.code==="UNLISTED"));
  const x=candidate(targets);
  assert.equal(inspect(x).decision,"PASS");
  assert.equal(inspect({...x,receipts:x.receipts.filter(r=>r.tool!=="list_files")}).decision,"UNVERIFIED");
  assert.deepEqual(reviewInput(x).versionedOutputs?.map(v=>v.actual),targets);
  const published=await deliver(store,c,root,x.answer,{model:"local",provider:"local"},
    {inputTokens:0,outputTokens:0,costUsd:0},{drafts,alive:()=>true,canWrite:()=>true,started:Date.now()},
    async(_store,_prompt,input)=>{
      assert.equal((input as any).versionedOutputs.length,2);
      return JSON.stringify({decision:"PASS",checks:[{target:"文件",matches:true,evidence:"两份"}],issues:[]});
    });
  assert.equal(published.verdict.decision,"PASS");
  for(const f of previous)assert.equal(fs.readFileSync(disk(f),"utf8"),"历史");
  for(const f of targets)assert.equal(fs.readFileSync(disk(f),"utf8"),x.documents[f]);
});

test("one-sided, skipped, mixed and truncated histories cannot advertise or stage a new pair",async t=>{
  for(const prior of [[names[0]],next(2),[...names,...next(3)],[...names,next(2)[0]],[...names,names[0].replace(".md","-v3.md")],
    [...names,...Array.from({length:60},(_,i)=>"out/other-"+i+".txt")]]){
    const {seed,write,list,drafts}=await fixture(t);
    seed(prior);
    assert.doesNotMatch(await list(),/本次请分别新建/);
    for(const f of [...names,...next(2)])assert.ok((await write(f)).isError);
    assert.equal(drafts.size,0);
  }
});

test("authorization, originals and destination occupancy remain live after listing",async t=>{
  for(const kind of ["revoked","new-plan","removed","occupied","hardlink"]){
    const {list,seed,disk,write,sch,store}=await fixture(t);
    seed();
    await list();
    if(kind==="revoked")store.updateSchedule(sch.id,{tools:["list_files","read_file"]});
    if(kind==="new-plan")store.updateSchedule(sch.id,{instruction:goal+"已变更"});
    if(kind==="removed")fs.unlinkSync(disk(names[1]));
    if(kind==="occupied")seed([next(2)[1]]);
    if(kind==="hardlink")fs.linkSync(disk(names[0]),disk("out/alias.md"));
    assert.ok((await write(next(2)[0])).isError,kind);
  }
});

test("a competing creation during publication restores the first draft and preserves the other writer",async t=>{
  const {list,seed,disk,write,candidate,drafts}=await fixture(t);
  seed();
  await list();
  const files=next(2);
  for(const f of files)assert.ok(!(await write(f)).isError);
  const x=candidate(files);
  let calls=0;
  assert.throws(()=>drafts.commit(x.documents,()=>{
    if(++calls===3)fs.writeFileSync(disk(files[1]),"外来版本",{flag:"wx"});
    return true;
  },()=>{}));
  assert.equal(fs.existsSync(disk(files[0])),false);
  assert.equal(fs.readFileSync(disk(files[1]),"utf8"),"外来版本");
  assert.ok(names.every(f=>fs.readFileSync(disk(f),"utf8")==="历史"));
});

test("keeping earlier days does not change ordinary tooling or permit a new suffix",async t=>{
  const {list,seed,spec,candidate,c}=await fixture(t,goal.replace("已有同名文件保留","保留往期文件"));
  seed();
  assert.equal(versionPolicy(c),undefined);
  assert.deepEqual(spec.parameters.properties.mode.enum,["overwrite","append"]);
  assert.doesNotMatch(await list(),/本次请分别新建/);
  assert.equal(inspect(candidate()).issues.filter(i=>i.code==="MISSING_OUTPUT").length,2);
});
