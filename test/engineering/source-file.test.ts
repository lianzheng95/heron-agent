import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {openContract} from "../../server/quality.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {workbenchScope,scopedTags} from "../../server/workbench/scope.js";
import {sourceFileReaders,sourceScope} from "../../server/workbench/source-scope.js";
import {SECURITY_PROMPT_LINES} from "../../server/redact.js";

const goal="请把 https://example.invalid/guide 翻译成简体中文。只读这一篇文章。只输出一份 Markdown，写入工作区 guide.md。";
function fixture(t:TestContext){
  const workspaceDir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-guide-"));
  const store=new Store(workspaceDir),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(workspaceDir,{recursive:true,force:true});});
  const svc=new WorkbenchService(store);
  const wb=svc.create({scenarioId:"translation",workspaceDir,instructions:"统一沿用团队译名"});
  const {sessionId,scenario,context}=svc.chatContext(wb.id,goal)!;
  let serial=0;
  function view(q=goal,extra:object={}){
    const contract=openContract(store,{sessionId,id:"r"+(++serial),goal:q});
    const a=(runtime as any).getChatAgent(sessionId,q,"UNRELATED",context,{workspaceDir,contract,priorHistory:[],...extra});
    const {tools,systemPrompt}=a.options.initialState;
    const names=tools.map((s:{name:string})=>s.name).sort();
    const run=(name:string,args:object)=>tools.find((s:{name:string})=>s.name===name).execute("test",args);
    return {names,run,systemPrompt};
  }
  return {view,store,runtime,wb,scenario,workspaceDir,plugins:runtime.plugins};
}
test("a standalone translation keeps custom instructions, safety and the exact document boundary",async t=>{
  const {view,workspaceDir}=fixture(t);
  const {systemPrompt,names,run}=view();
  assert.deepEqual(names,["fetch_url","read_file","write_file"]);
  for(const line of SECURITY_PROMPT_LINES)assert.ok(systemPrompt.includes(line));
  assert.match(systemPrompt,/统一沿用团队译名/);
  assert.match(systemPrompt,/署名前后的导语/);
  assert.match(systemPrompt,/先用 fetch_url/);
  assert.doesNotMatch(systemPrompt,/UNRELATED|增量更新未提及|合并多份材料|另建文件/);
  assert.ok((await run("fetch_url",{url:"https://example.invalid/other"})).isError);
  assert.ok((await run("write_file",{path:"other.md",content:"wrong"})).isError);
  assert.ok(!fs.existsSync(path.join(workspaceDir,"other.md")));
});
test("other contexts retain the general prompt and never inherit a specialist instruction",t=>{
  const {view}=fixture(t);
  const old=[{role:"user",text:"之前的任务",createdAt:new Date().toISOString()}];
  for(const opts of [{contract:undefined},{priorHistory:old},{securityNote:"injection"},{referenceContext:"context"}])
    assert.match(view(goal,opts).systemPrompt,/增量更新未提及/);
  for(const q of [goal+"另写 other.md。",goal+"对比 https://example.invalid/b 。",goal+"每天发送。"])
    assert.match(view(q).systemPrompt,/增量更新未提及/);
  const both={output:"a.md",tools:["web_fetch","webpage_snapshot","read_file","write_file"]};
  assert.equal(sourceFileReaders(both),undefined);
  assert.deepEqual(sourceFileReaders({...both,url:"https://example.invalid/"}),["web_fetch","webpage_snapshot"]);
  assert.equal(sourceFileReaders({output:"a.md",tools:["unrelated","read_file","write_file"]}),undefined);
});
test("withdrawing the only reader removes the file grant including captured calls and explicit subsets",async t=>{
  const {plugins,scenario,view,workspaceDir}=fixture(t);
  const f=path.join(workspaceDir,"guide.md"),args={path:"guide.md"};
  fs.writeFileSync(f,"unchanged");
  const held=view();
  assert.deepEqual(workbenchScope(scenario,plugins,["write_file","read_file"],goal).tools,[]);
  plugins.update("web",{tools:{web_fetch:false}});
  const off=view();
  assert.deepEqual(off.names,[]);
  assert.match(off.systemPrompt,/指定来源未启用/);
  assert.doesNotMatch(off.systemPrompt,/fetch_url|write_file/);
  assert.ok((await held.run("write_file",{...args,content:"changed"})).isError);
  assert.ok((await held.run("read_file",args)).isError);
  assert.equal(fs.readFileSync(f,"utf8"),"unchanged");
  plugins.update("web",{tools:{web_fetch:true}});
  assert.deepEqual(view().names,held.names);
  plugins.update("core",{tools:{write_file:false}});
  const readOnly=view();
  assert.deepEqual(readOnly.names,["fetch_url","read_file"]);
  assert.match(readOnly.systemPrompt,/没有文件写入权限/);
  assert.doesNotMatch(readOnly.systemPrompt,/只向指定相对路径写入/);
});
test("the worker rechecks reader availability on an existing dispatch",async t=>{
  const {runtime,store,wb,workspaceDir,plugins}=fixture(t);
  const source=sourceScope(goal,false,plugins,workspaceDir)!;
  const schedule=store.addSchedule({name:"guide",instruction:goal,tools:source.tools,frequency:"daily",
    timeOfDay:"09:00",originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)});
  const task=store.createManualTask({instruction:goal,scheduleId:schedule.id});
  const file=path.join(workspaceDir,"guide.md");
  fs.writeFileSync(file,"test-marker");
  const read=async()=>{
    let result:any;
    await (runtime as any).handleToolRequest({connected:true,send:(m:any)=>result=m},{...task,workspaceDir},undefined,
      {requestId:"probe",name:"read_file",args:{path:"guide.md"}},source.tools,undefined,wb.id,source);
    return result;
  };
  assert.match(JSON.stringify(await read()),/test-marker/);
  plugins.update("web",{enabled:false});
  const denied=await read();
  assert.ok(denied.isError);
  assert.match(JSON.stringify(denied),/CapabilityBundle/);
  assert.doesNotMatch(JSON.stringify(denied),/test-marker/);
});
