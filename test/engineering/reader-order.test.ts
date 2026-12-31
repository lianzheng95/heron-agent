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
import {scopedTags} from "../../server/workbench/scope.js";
import {sourceFileReaders,sourceScope} from "../../server/workbench/source-scope.js";


import {RunDrafts} from "../../server/run-drafts.js";
import {fauxAssistantMessage as reply,fauxProvider,fauxText,fauxToolCall as tool} from "@earendil-works/pi-ai";

const q='请用 Hacker News 检索接口（hn_search：query="AI"，sortBy="date"，minPoints=50，limit=10）拉取最近的新闻。全部来自本次 hn_search，无法确认写「未核实」，不要打开原文。只输出一份 Markdown，写入工作区 outputs/brief.md。';
const search={query:"AI",sortBy:"date",minPoints:50,limit:10};
const write={path:"outputs/brief.md",content:"checked"};
const first=["hn_search"],all=[...first,"write_file","read_file"];
function setup(t:TestContext){
  const workspaceDir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-order-"));
  const store=new Store(workspaceDir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{rt.stop();store.close();fs.rmSync(workspaceDir,{recursive:true,force:true});});
  fs.mkdirSync(path.join(workspaceDir,"outputs"));
  const file=path.join(workspaceDir,write.path);
  fs.writeFileSync(file,"original");
  const svc=new WorkbenchService(store),wb=svc.create({scenarioId:"media",workspaceDir});
  const {sessionId,context}=svc.chatContext(wb.id,q)!;
  let serial=0;
  const source={text:"source",fail:false,count:0};
  t.mock.method(rt.plugins,"executeTool",async(name:string)=>{
    assert.equal(name,"hn_search");source.count++;
    return {content:[{type:"text",text:source.text}],isError:source.fail};
  });
  function view(){
    const id="order"+(++serial);
    const contract=openContract(store,{id,sessionId,goal:q});
    const agent=(rt as any).getChatAgent(sessionId,q,"",context,{workspaceDir,contract,priorHistory:[]});
    const names=()=>agent.modelTools.map((t:any)=>t.name);
    const call=(name:string,args:object)=>agent.options.initialState.tools.find((t:any)=>t.name===name).execute("t",args);
    return {agent,names,call,id};
  }
  return {view,store,rt,wb,workspaceDir,sessionId,source,contents:()=>fs.readFileSync(file,"utf8")};
}
test("the exact HN request survives quoted formatting instructions and rejects examples",()=>{
  assert.deepEqual(sourceScope(q,false)?.hn,search);
  for(const raw of [q.replace("请用","示例参数，请用"),q.replace("query=","limit=9，query="),q.replace("10）","21）"),q.replace("检索接口","检索接口（hn_search：query=AI）")])
    assert.equal(sourceScope(raw,false)?.hn,undefined);
});
test("wrong target, missing parameters, errors and empty results do not grant file access",async t=>{
  const {view,contents,source}=setup(t);
  const {call,names}=view();
  assert.deepEqual(names(),first);
  for(const delta of [{query:"other"},{sortBy:"relevance"},{minPoints:0},{limit:4},{sortBy:undefined}]){
    assert.ok((await call("hn_search",{...search,...delta})).isError);
    assert.deepEqual(names(),first);
  }
  assert.equal(source.count,0);
  for(const step of [{fail:true,text:"failed"},{fail:false,text:"   "}]){
    Object.assign(source,step);
    await call("hn_search",search);
    assert.deepEqual(names(),first);
    assert.ok((await call("read_file",{path:write.path})).isError);
    assert.ok((await call("write_file",write)).isError);
    assert.equal(contents(),"original");
  }
  source.text="source";
  assert.ok(!(await call("hn_search",search)).isError);
  assert.deepEqual(names(),all);
  assert.ok((await call("write_file",{...write,path:"other.md"})).isError);
  assert.ok(!(await call("write_file",write)).isError);
  assert.equal(contents(),write.content);
  assert.deepEqual(view().names(),first);
});
test("a stale revision or disabled reader removes offers and rejects captured file tools",async t=>{
  const {view,rt,store,sessionId,contents}=setup(t);
  const {call,names,id}=view();
  await call("hn_search",search);
  assert.deepEqual(names(),all);
  const plugin=rt.plugins.toolOwner("hn_search")!.id;
  rt.plugins.update(plugin,{enabled:false});
  assert.deepEqual(names(),[]);
  assert.ok((await call("write_file",write)).isError);
  rt.plugins.update(plugin,{enabled:true});
  openContract(store,{id,sessionId,goal:q+"限今天。"});
  assert.deepEqual(names(),[]);
  assert.ok((await call("write_file",write)).isError);
  assert.equal(contents(),"original");
});
test("an unoffered call in the same response cannot spend a receipt obtained within that batch",async t=>{
  const {view,contents}=setup(t);
  const {agent}=view();
  const messages=[reply([tool("hn_search",search),tool("write_file",{...write,content:"premature"})],{stopReason:"toolUse"}),
    reply([tool("write_file",write)],{stopReason:"toolUse"}),reply([fauxText("done")])];
  const seen:any[]=[];
  agent.options.initialState.model=fauxProvider().getModel();
  agent.options.getApiKey=async()=>undefined;
  agent.options.streamFn=(_model:any,ctx:any)=>{
    seen.push([contents(),ctx.messages[0].toolsAdded.map((t:any)=>t.name)]);
    const message=messages.shift();
    return (async function*(){yield {type:"done",message};})();
  };
  await agent.prompt(q);
  assert.deepEqual(seen,[["original",first],["original",all],[write.content,all]]);
});
test("the worker parent keeps receipts out of model control and protects the live file",async t=>{
  const {store,rt,wb,workspaceDir,contents}=setup(t);
  const schedule=store.addSchedule({name:"brief",instruction:q,tools:sourceScope(q,false)!.tools,frequency:"daily",
    timeOfDay:"09:00",originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)});
  const task={...store.createManualTask({instruction:q,scheduleId:schedule.id}),workspaceDir};
  const id="dispatch";
  openContract(store,{id,taskId:task.id,runId:id,goal:q});
  const r=rt as any;
  r.spawnWorker=async(payload:any,_task:any,_conn:any,drafts:any,wbId:string,source:any,limited:boolean)=>
    ({payload,drafts,wbId,source,limited});
  const {payload,drafts,wbId,source,limited}=await r.runWorker(task,id,undefined,new RunDrafts(id,workspaceDir));
  assert.equal(payload.stageSourceFiles,true);
  async function call(name:string,args:object){
    let response:any;
    await r.handleToolRequest({connected:true,send:(m:any)=>response=m},task,id,
      {requestId:"q"+name,name,args,sourceFiles:all},payload.allowedTools,drafts,wbId,source,limited);
    return response;
  }
  assert.ok((await call("write_file",write)).isError);
  assert.deepEqual((await call("hn_search",search)).sourceFiles.sort(),["read_file","write_file"]);
  assert.ok(!(await call("write_file",write)).isError);
  rt.plugins.update(rt.plugins.toolOwner("hn_search")!.id,{enabled:false});
  assert.ok((await call("read_file",{path:write.path})).isError);
  assert.equal(contents(),"original");
});
