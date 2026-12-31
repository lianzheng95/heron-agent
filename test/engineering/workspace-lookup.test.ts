import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {openContract,parseContract} from "../../server/quality.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {workspaceLookup} from "../../server/workbench/lookup-tools.js";
import {scopedTags,workbenchScope} from "../../server/workbench/scope.js";
import {encodeRouteHash,parseRouteHash} from "../../web/src/shared/useHashRoute.js";

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-local-lookup-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{rt.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const service=new WorkbenchService(store);
  const workspaceDir=store.defaultFilesDir();
  fs.mkdirSync(workspaceDir,{recursive:true});
  fs.writeFileSync(path.join(workspaceDir,"agenda.txt"),"local-test-content");
  let seq=0;
  function view(goal:string,extra:object={},scenarioId="consulting"){
    const wb=service.create({scenarioId,workspaceDir});
    const {scenario,context,sessionId}=service.chatContext(wb.id,goal)!;
    const contract=openContract(store,{id:"query"+(++seq),sessionId,goal});
    const agent=(rt as any).getChatAgent(sessionId,goal,"",context,{workspaceDir,contract,...extra});
    const {tools,systemPrompt}=agent.options.initialState;
    const names:string[]=tools.map((t:any)=>t.name).sort();
    const call=async(name:string,args:object={})=>{
      const tool=tools.find((t:any)=>t.name===name);assert.ok(tool,name);
      const r=await tool.execute("q"+(++seq),args);
      return {body:r.content.map((c:any)=>c.text).join("\n"),failed:!!r.isError};
    };
    return {names,call,systemPrompt,base:workbenchScope(scenario,rt.plugins,undefined,goal)};
  }
  return {view,rt,store,service};
}

test("ordinary workbench chat and scheduled IPC restrict shared search and moves to the allowed apps",async t=>{
  const {view,rt,store,service}=setup(t);
  const seed=view("准备项目材料"),query="季度材料";
  for(const name of ["docs_create","sheets_create","slides_create"])
    assert.equal((await seed.call(name,{title:query})).failed,false);
  const all=(await seed.call("office_search",{query})).body;
  const slideId=all.match(/\[slides\] 季度材料（([^，]+)，/)?.[1];
  assert.ok(slideId,all);
  const admin=view("准备项目材料",{},"admin");
  assert.ok(!admin.names.includes("slides_search"));
  const available=(await admin.call("office_search",{query})).body;
  assert.match(available,/\[docs\]/);assert.match(available,/\[sheets\]/);
  assert.doesNotMatch(available,/\[slides\]/);
  assert.ok((await admin.call("office_move_to_folder",{app:"slides",itemId:slideId})).failed);
  const wb=service.create({scenarioId:"consulting"});
  const schedule=store.addSchedule({instruction:"准备项目材料",name:"local",timeOfDay:"09:00",frequency:"daily",
    originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb),
    tools:["office_search","office_move_to_folder","docs_search"]});
  const task=store.createManualTask({instruction:schedule.instruction,scheduleId:schedule.id});
  const r=rt as any;
  r.spawnWorker=async(payload:any,_task:any,_conn:any,drafts:any,wbId:string,source:any,limited:boolean)=>
    ({payload,drafts,wbId,source,limited});
  const {payload,drafts,wbId,source,limited}=await r.runWorker(task,"bound-test");
  assert.equal(wbId,wb.id);
  assert.deepEqual(payload.toolSpecs.find((s:any)=>s.name==="office_move_to_folder").parameters.properties.app.enum,["docs"]);
  async function call(name:string,args:object){
    let response:any;
    await r.handleToolRequest({connected:true,send:(m:any)=>response=m},task,payload.runId,
      {requestId:"q"+name,name,args},payload.allowedTools,drafts,wbId,source,limited);
    return response;
  }
  const found=(await call("office_search",{query})).content[0].text;
  assert.match(found,/\[docs\]/);assert.doesNotMatch(found,/\[sheets\]|\[slides\]/);
  assert.ok((await call("office_move_to_folder",{app:"slides",itemId:slideId})).isError);
  rt.plugins.update("office_docs",{enabled:false});
  assert.ok((await call("office_search",{query})).isError);
});

test("the contract binds the same relative path for workspace reads with and without whitespace",()=>{
  for(const [goal,path] of [
    ["打开工作区下的素材/介绍.md，把全文译成英文","素材/介绍.md"],
    ["读取当前工作区里的文书/通知.txt，概括内容","文书/通知.txt"],
    ["请看工作区里的 brief.md，提炼三种视觉方向。","brief.md"],
    ["读工作区下的项目/一览.csv","项目/一览.csv"],
  ])assert.deepEqual(parseContract(goal).inputs,[path]);
  assert.deepEqual(parseContract("打开工作区里的 a.md 和 b.txt").inputs,["a.md","b.txt"]);
  assert.deepEqual(parseContract("不要打开工作区里的 x.md").inputs,[]);
  assert.deepEqual(parseContract("读取工作区下雨.md").inputs,["工作区下雨.md"]);
  assert.deepEqual(parseContract("打开工作区里的 a.md，另写 b.md").outputs,["b.md"]);
});

test("a local text lookup keeps the missing-file fallback and a directory listing cannot read contents",async t=>{
  const {view}=setup(t);
  const read=view("请读一下工作区的 agenda.txt，概括要点。");
  assert.deepEqual(read.names,["list_files","read_file"]);
  assert.match((await read.call("read_file",{path:"agenda.txt"})).body,/local-test-content/);
  assert.ok((await read.call("read_file",{path:"absent.txt"})).failed);
  assert.match((await read.call("list_files")).body,/agenda.txt/);
  const listing=view("帮我列出工作区里的文件名");
  assert.deepEqual(listing.names,["list_files"]);
  assert.doesNotMatch((await listing.call("list_files")).body,/local-test-content/);
  assert.doesNotMatch(listing.systemPrompt,/\bread_file\b/);
});

test("shared search in a title lookup sees only the selected app, and loses it when disabled",async t=>{
  const {view,rt}=setup(t);
  const title="项目蓝图";
  const seed=view("准备提案所需材料");
  const apps=["docs","sheets","slides"] as const;
  for(const app of apps){
    const result=await seed.call(app+"_create",{title});
    assert.ok(!result.failed,result.body);
  }
  const results=(await seed.call("office_search",{query:title})).body;
  for(const a of apps)assert.ok(results.includes("["+a+"]"),results);
  for(const [i,app] of apps.entries()){
    const kind=["在线文档","在线表格","在线演示"][i];
    const v=view("在"+kind+"中查找《"+title+"》，只返回链接。");
    assert.deepEqual(v.names,["office_search",app+"_list",app+"_search"].sort());
    assert.ok(v.systemPrompt.includes("#/office/"+app+"/"));
    assert.match((await v.call(app+"_search",{query:title})).body,/项目蓝图/);
    const search=async(query=title)=>v.call("office_search",{query});
    const missing=await search("不存在的项目名称");
    assert.ok(!missing.failed&&missing.body.includes("没有在办公套件里找到"));
    const text=(await search()).body;
    for(const a of apps)assert.equal(text.includes("["+a+"]"),a===app,text);
    const id=text.match(/项目蓝图（([^，]+)，更新于/)?.[1];assert.ok(id,text);
    const hash=encodeRouteHash({view:"office",officeApp:app,officeItemId:id});
    assert.equal(hash,"#/office/"+app+"/"+id);
    assert.equal(parseRouteHash(hash)?.officeItemId,id);
    const empty=await v.call(app+"_list",{trashed:true});
    assert.doesNotMatch(empty.body,/_create/);
    rt.plugins.update("office_"+app,{enabled:false});
    const denied=await search();
    assert.ok(denied.failed&&denied.body.includes("权限已失效"),denied.body);
    assert.doesNotMatch(denied.body,/项目蓝图/);
    assert.ok((await v.call(app+"_search",{query:title})).failed);
    rt.plugins.update("office_"+app,{enabled:true});
  }
});

test("partial and mixed instructions cannot cut off subsequent tools",t=>{
  const {view,rt}=setup(t);
  const base=view("策划活动").base;
  const lookup=(s:string,inputs:string[]=[])=>workspaceLookup(base,rt.plugins,s,inputs);
  for(const q of ["请看工作区中的 a.txt，再给出天气","打开工作区里的 a.md，保存为 b.md","查看工作区里的文件并发给我",
    "读工作区 ../private.txt","读工作区 a.txt 和 b.txt","列出工作区文件并打印内容","读取工作区的 x.pdf",
    "在在线表格中查找《名单》，接着放入在线文档","请删除在线表格里叫《名字》的工作簿","查找在线文档中名为《片段》的草稿，改写结尾",
    "查找在线文档中名为《财务》的草稿并发给我","找出在线文档里名为财务的草稿并导出","检索所有应用里的《资料》",
    "在在线文档里查找《项目》的工作簿","每天在在线文档里查找《晨报》","在在线表格里查找《日报》然后找《周报》","查找在线演示《年报》\n请导出"]){
    assert.equal(lookup(q),base,q);
  }
  const q="打开工作区 a.md";
  assert.equal(lookup(q,["b.md"]),base);
  assert.equal(lookup(q,["a.md","b.md"]),base);
  const title="查找在线文档《日程》";
  for(const extra of [{contract:undefined},{priorHistory:[{role:"user",text:"之前",createdAt:new Date().toISOString()}]},
    {securityNote:"caution"},{referenceContext:"another turn"}])assert.ok(view(title,extra).names.includes("write_file"));
  rt.plugins.update("office_docs",{tools:{docs_search:false}});
  const limited=view(title);
  assert.deepEqual(limited.names,["docs_list"]);
  const unavailable=view("查找在线演示《日程》",{},"admin");
  assert.deepEqual(unavailable.names,[]);
  assert.match(unavailable.systemPrompt,/指定应用的搜索在本工作台不可用/);
});
