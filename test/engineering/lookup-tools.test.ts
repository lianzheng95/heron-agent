import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {openContract} from "../../server/quality.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {workbenchScope} from "../../server/workbench/scope.js";
import {lookupScope} from "../../server/workbench/lookup-tools.js";

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-lookup-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{rt.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const service=new WorkbenchService(store);
  let serial=0;
  function view(scenarioId:string,goal:string,extra:object={}){
    const wb=service.create({scenarioId,workspaceDir:dir});
    const {scenario,context,sessionId}=service.chatContext(wb.id,goal)!;
    const contract=openContract(store,{id:"test"+(++serial),sessionId,goal});
    const {tools,systemPrompt}=(rt as any).getChatAgent(sessionId,goal,"",context,{workspaceDir:dir,contract,...extra}).options.initialState;
    return {names:tools.map((t:any)=>t.name).sort(),tools,systemPrompt,base:workbenchScope(scenario,rt.plugins,undefined,goal)};
  }
  return {view,plugins:rt.plugins,dir};
}

test("new standalone wording selects read alternatives without scheduling or files",t=>{
  const {view}=setup(t);
  for(const [role,q,expected] of [
    ["admin","看看深圳周末气温","weather_forecast"],
    ["accounting","帮我查英镑兑欧元汇率","fx_rates"],
    ["product","查一下 GitHub 上 foo/bar 的 issues","github_repo_issues github_repo_releases"],
    ["student","搜索 arXiv 的天文学论文","arxiv_search"],
    ["hr","看看周一日历上有哪些约谈","calendar_search calendar_upcoming"],
    ["coding","找 npm 上 typescript 的版本","package_info package_vulns"],
    ["travel-planning","查南京到苏州的动车余票","rail_train_search"],
  ]){
    const {base,names}=view(role,q);
    assert.ok(base.tools.includes("write_file"));
    assert.deepEqual(names,expected.split(" "),role);
  }
});

test("mixed sources, writes, automation, unsupported and indirect requests leave scope alone",t=>{
  const {view,plugins}=setup(t);
  const {base}=view("admin","查今天的天气");
  for(const q of [
    "查天气和今天的会议","查完天气发给我","查天气再写成报告","查天气，保存到本地","天气查询结果导出到在线表格",
    "每天查天气","查天气，有雨提醒我","查天气，创建监控","每隔半小时查天气","查天气然后预约活动",
    "查日历、天气","看看天气，找附近酒店","查天气，参考工作区材料","查台湾天气\n记住我的习惯",
    "查天气，附上网页链接","不要查天气","如何查天气","上次查的天气","查天气，另外告诉我空气质量",
    "查 Reddit 里讨论的 GitHub issues","在 arXiv 找天气预测文章","查 CalDAV 日历","查 GitHub 的代码",
    "查明天的情况","看看天气 "+ "长".repeat(100),"“查天气”",
  ])assert.equal(lookupScope(base,plugins,q),base,q);
  for(const item of [{...base,toolOnly:true},{...base,inboxTypes:base.sourceTypes},{...base,replyArtifact:true}])
    assert.equal(lookupScope(item,plugins,"查天气"),item);
});

test("history, references and security notes bypass lookup projection",t=>{
  const {view}=setup(t);
  for(const extra of [{priorHistory:[{role:"user",text:"先查上海的情况",createdAt:new Date().toISOString()}]},
    {referenceContext:"其他任务的结果"},{securityNote:"review"}]){
    const {names}=view("admin","查上海明天的天气",extra);
    assert.ok(names.includes("write_file")&&names.includes("weather_forecast"));
  }
});

test("a missing alternative does not force a different provider operation",t=>{
  const {view,plugins}=setup(t);
  plugins.update("calendar",{tools:{calendar_search:false}});
  const {names,systemPrompt}=view("hr","在日历查标题含培训的活动");
  assert.deepEqual(names,["calendar_upcoming"]);
  assert.match(systemPrompt,/不得用其他查询代替/);
  assert.deepEqual(view("hr","查 GitHub 上的 issues").names,[]);
});

test("revocation after projection still stops the captured tool at the gateway",async t=>{
  const {view,plugins}=setup(t);
  const {tools,names}=view("admin","查福州天气");
  assert.deepEqual(names,["weather_forecast"]);
  plugins.update("weather",{enabled:false});
  const reply=await tools[0].execute("offline",{city:"福州"});
  assert.match(JSON.stringify(reply),/不在|未授权|禁用|权限|不允许|不可用|未启用|not allowed|denied/i);
  const next=view("admin","查福州天气");
  assert.deepEqual(next.names,[]);
  assert.match(next.systemPrompt,/本轮指定查询未启用/);
  plugins.update("weather",{enabled:true});
  assert.deepEqual(view("admin","查福州天气").names,names);
});

test("a stale grant or an explicit subset never expands after a reader is lost",t=>{
  const {view,plugins}=setup(t);
  const q="查看周五日历";
  const {base}=view("hr",q);
  const narrow=lookupScope({...base,tools:["calendar_search","write_file"]},plugins,q);
  assert.deepEqual(narrow.tools,["calendar_search"]);
  assert.deepEqual(narrow.sourceTypes,[]);
  plugins.update("calendar",{enabled:false});
  const off=lookupScope(base,plugins,q);
  assert.ok(off.toolOnly);
  assert.deepEqual(off.pluginIds,[]);
  assert.deepEqual(off.tools,[]);
  assert.deepEqual(off.query?.tools,[]);
  assert.ok(off.channels.every(c=>c==="local"));
});

test("a named input remains readable without listing but adjacent files stay out of scope",async t=>{
  const {view,plugins,dir}=setup(t);
  fs.mkdirSync(path.join(dir,"input"));
  fs.writeFileSync(path.join(dir,"input","locale.md"),"requested-text");
  fs.writeFileSync(path.join(dir,"input","private.md"),"other-text");
  const role="translation",q="打开工作区 input/locale.md";
  async function checkRead(listing:boolean){
    const {names,tools}=view(role,q);
    assert.deepEqual(names,listing?["list_files","read_file"]:["read_file"]);
    const call=(name:string,file:string)=>tools.find((t:any)=>t.name===name).execute("probe",{path:file});
    assert.match(JSON.stringify(await call("read_file","input/locale.md")),/requested-text/);
    for(const p of ["input/private.md","input/../input/private.md","input/locale.md.bak"]){
      const r=await call("read_file",p);
      assert.ok(r.isError);
      assert.doesNotMatch(JSON.stringify(r),/other-text/);
    }
    if(listing){
      const result=JSON.stringify(await call("list_files","input"));
      assert.match(result,/locale\.md/);
      assert.doesNotMatch(result,/private\.md/);
      assert.ok((await call("list_files","other")).isError);
    }
  }
  await checkRead(true);
  const id=plugins.toolOwner("list_files")!.id;
  plugins.update(id,{tools:{list_files:false}});
  await checkRead(false);
  assert.deepEqual(view(role,"查看工作区文件").names,[]);
  plugins.update(plugins.toolOwner("read_file")!.id,{tools:{read_file:false}});
  assert.deepEqual(view(role,q).names,[]);
  plugins.update(id,{tools:{list_files:true}});
  const partial=view(role,q);
  assert.deepEqual(partial.names,["list_files"]);
  const listing=JSON.stringify(await partial.tools[0].execute("list",{path:"input"}));
  assert.match(listing,/locale\.md/);
  assert.doesNotMatch(listing,/private\.md|requested-text/);
});
