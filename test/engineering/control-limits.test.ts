import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {instructionLimits} from "../../server/workbench/scope.js";
import {explicitControlLimits} from "../../server/workbench/control-limits.js";
import {closeOfficeDb} from "../../server/apps/db.js";

const sources=["add_source","add_calendar_source","add_webhook_source"];
const monitor=["create_monitor","update_monitor"];
const update=["update_source","remove_source"];
const docs=["docs_create","docs_import_docx","docs_translate","docs_duplicate"];
const sheets=["sheets_create","sheets_import","sheets_duplicate"];
function limits(text:string){
  const denied=new Set<string>();
  explicitControlLimits(text,denied);
  return denied;
}
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-restrictions-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  (rt as any).wake=()=>{};
  (rt as any).spawnWorker=async (payload:unknown)=>payload;
  t.after(()=>{rt.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  for(const id of ["rss","office_core","office_docs","office_sheets"])rt.plugins.update(id,{enabled:true});
  const session=store.createChatSession().id;
  const wb=new WorkbenchService(store).create({scenarioId:"ai-frontier",workspaceDir:dir});
  function tools(sid:string,text:string){
    const state=(rt as any).getChatAgent(sid,text,"","",{workspaceDir:dir}).options.initialState;
    return new Map<string,any>(state.tools.map((x:any)=>[x.name,x]));
  }
  return {store,rt,tools,session,workbench:wb.chatSessionId!};
}

test("a single-source boundary also excludes automatic memory and profile controls",t=>{
  const {session,rt,tools}=setup(t);
  const prompt="检查这个简历。只用这一份数据，不要跨源、外发或修改业务数据。";
  const view=(rt as any).getChatAgent(session,prompt,"UNRELATED_RSI_SECRET","",{}).options.initialState;
  assert.ok(!view.systemPrompt.includes("UNRELATED_RSI_SECRET"));
  for(const name of ["read_profile","recall_memory","update_profile","remember"]){
    assert.ok(!view.tools.some((x:any)=>x.name===name),name);
    assert.ok(instructionLimits("仅分析这份数据，不得跨数据源。").denied.has(name));
  }
  assert.ok(view.tools.some((x:any)=>x.name==="schedule_task"));
  for(const text of ["结合我的画像进行分析。","翻译这句话“不要跨源”。","不要跨源代码目录改文件。"]){
    assert.ok(tools(session,text).has("read_profile"),text);
    assert.ok(tools(session,text).has("recall_memory"),text);
  }
});

test("a coordinated ban covers each source and monitor operation but no unrelated controls",()=>{
  for(const q of ["不要新建或修改我现有的监控/来源。","请勿新增、改动既有数据源与事件监控。",
    "不要修改和新建来源以及监控","禁止新建/修改我的关注任务、数据来源！"]){
    assert.deepEqual(limits(q),new Set([...sources,...monitor,...update]),q);
    const {denied}=instructionLimits(q);
    for(const name of ["list_sources","list_monitors","list_schedules","create_task","schedule_task","docs_create"])
      assert.ok(!denied.has(name),q+" "+name);
  }
  assert.deepEqual(limits("不要修改来源"),new Set(update));
  assert.deepEqual(limits("不要创建监控、不要修改来源"),new Set(["create_monitor",...update]));
  assert.deepEqual(limits("不要移除来源"),new Set(["remove_source"]));
  assert.deepEqual(limits("请勿添加新的数据源"),new Set(sources));
  assert.deepEqual(limits("不要改动我已有的来源/文档/表格"),new Set(update));
});

test("an example, a quote, other objects and exceptions cannot disable requested configuration",()=>{
  for(const q of ["示例：不要修改来源","“不要新建或修改监控/来源”","「不要改动现有来源」",
    "> 不要修改来源","~~~\n不要修改来源\n~~~","\x60\x60\x60text\n不要修改来源\n\x60\x60\x60","\x60不要修改来源\x60",
    "不要修改来源链接","不要修改监控报告","不要改动其他监控","只建一个，不要另建其他监控",
    "不要新建在线文档模板或监控面板","不要新建活动或监控","不是说不要修改来源","请修改已有来源"]){
    assert.deepEqual([...limits(q)],[],q);
  }
});

test("only an unambiguous online creation ban removes copy-producing actions",()=>{
  assert.deepEqual(limits("请不要另建在线文档/表格或监控。"),new Set([...docs,...sheets,"create_monitor"]));
  assert.deepEqual(limits("不得新建在线表格"),new Set(sheets));
  assert.deepEqual(limits("不需要创建在线文档。"),new Set(docs));
  assert.deepEqual([...limits("不要新建表格/文档")],[]);
});

test("current-turn restrictions cannot leak into a later grant or block ordinary Office exports",t=>{
  const {tools,session,workbench}=setup(t);
  const goal="列出已有监控与来源，把处置报告导出 Word 和 Excel。不要新建或修改我现有的监控/来源。";
  for(const sid of [session,workbench]){
    const prior=tools(sid,"创建一个监控，关注公开动态。");
    assert.ok(prior.has("create_monitor"));
    const view=tools(sid,goal);
    for(const n of [...sources,...update,...monitor])assert.ok(!view.has(n),n);
    for(const n of ["list_sources","list_monitors","docs_create","docs_export","sheets_create","sheets_export"])
      assert.ok(view.has(n),n);
    assert.deepEqual([...tools(sid,"创建一个监控，关注公开动态。").keys()],[...prior.keys()]);
  }
});

test("forbidden online copies do not block the requested HTML file or reading existing work",t=>{
  const {tools,session,workbench}=setup(t);
  for(const sid of [session,workbench]){
    const view=tools(sid,"读取已有在线文档，用 write_file 写入 report.html。请不要另建在线文档/表格或监控。");
    for(const n of [...docs,...sheets,"office_import_workbench","create_monitor"])assert.ok(!view.has(n),n);
    for(const n of ["write_file","docs_read","sheets_read_range"])assert.ok(view.has(n),n);
    const selective=tools(sid,"使用现有监控。不要新建在线文档。请新建在线表格。");
    assert.ok(!selective.has("docs_create"));
    assert.ok(selective.has("sheets_create"));
    assert.ok(selective.has("office_import_workbench"));
  }
});

test("a ban on new sources rejects hidden inline creation but accepts an existing source",async t=>{
  const {store,tools,session,workbench}=setup(t);
  const feed=store.addSource({name:"示例源",type:"rss",config:{url:"https://example.invalid/index.xml"}});
  const source={name:"测试",type:"rss",url:"https://example.invalid/feed.xml"};
  for(const sid of [session,workbench]){
    const view=tools(sid,"创建常驻监控，跟踪已有来源。不要新增来源。");
    const create=view.get("create_monitor");
    assert.ok(create);
    for(const n of sources)assert.ok(!view.has(n),n);
    for(const prop of ["source","sources"])assert.ok(!(prop in create.parameters.properties));
    const args={name:"更新"+sid,intent:"分析新内容",sourceIds:[feed.id],tools:["read_file"]};
    const counts=()=>[store.state.sources.length,store.state.monitors.length];
    const [s,m]=counts();
    for(const extra of [{source},{sources:[source]}]){
      const result=await create.execute("offline",{...args,...extra});
      assert.ok(result.isError);
      assert.match(result.content[0].text,/只可使用已有来源/);
      assert.deepEqual(counts(),[s,m]);
    }
    const saved=await create.execute("offline",args);
    assert.ok(!saved.isError,saved.content[0].text);
    assert.deepEqual(counts(),[s,m+1]);
    assert.deepEqual(store.state.monitors.find(r=>r.name===args.name)?.sourceIds,[feed.id]);
  }
});

const carts=["jd_rush_cart","taobao_rush_cart","jd_purchase_handoff","taobao_purchase_handoff"];
test("cart prohibition differs from duplicate prevention, quoted examples and add-on pricing",()=>{
  for(const text of ["不要实际加购/下单/付款","不要加购或下单","请勿下单、加购","禁止自动帮我加入购物车","只做查价，别加购"]){
    assert.deepEqual(limits(text),new Set(carts),text);
  }
  for(const text of ["不要重复加购","只加购一次，不要结算或付款","加购知识库包的报价","「不要加购」",
    "每次只加购一件，不要重复提醒或重复加购","示例：请勿加入购物车"]){
    assert.deepEqual([...limits(text)],[],text);
  }
});

test("cart restrictions reach scheduled and immediate workers even with no explicit tools supplied",async t=>{
  const {store,rt,tools,session}=setup(t);
  for(const id of ["jd","taobao"])rt.plugins.update(id,{enabled:true});
  const full=tools(session,"搜索商品。");
  const view=tools(session,"建一个后台任务和一个定时计划，只查价，不要实际加购。");
  for(const id of ["jd","taobao"]){
    for(const action of ["_rush_cart","_purchase_handoff"])
      assert.ok(full.has(id+action)&&!view.has(id+action),id+action);
    assert.ok(view.has(id+"_search"));
  }
  const call=(name:string,args:object)=>view.get(name).execute("offline",args);
  const schedule={name:"价格表",time:"09:23",frequency:"daily",instruction:"查询价格"};
  for(const name of carts){
    assert.ok((await call("schedule_task",{...schedule,tools:[name]})).isError);
  }
  assert.equal(store.listSchedules().length,0);
  const response=await call("schedule_task",schedule);
  assert.ok(!response.isError,response.content[0].text);
  const [s]=store.listSchedules();
  assert.ok(s.tools?.length&&!s.tools.some(n=>carts.includes(n))&&s.tools.includes("jd_search"));
  const created=await call("create_task",{title:"比价",instruction:"查看京东和淘宝商品价格"});
  assert.ok(!created.isError,created.content[0].text);
  const task=store.state.tasks.find(x=>x.title==="比价");
  assert.ok(task);
  const payload=await (rt as any).runWorker(task,"test");
  assert.ok(payload.allowedTools.includes("jd_search")&&payload.allowedTools.includes("taobao_search"));
  assert.ok(!payload.allowedTools.some((n:string)=>carts.includes(n)));
  assert.ok(tools(session,"搜索商品。").has("jd_rush_cart"));
});

test("an unsafe rush source cannot be created, attached, re-enabled or woken by source updates",async t=>{
  const {store,rt,tools,session}=setup(t);
  const config={mode:"rush",keyword:"synthetic",shopName:"synthetic",quantity:1,maxPrice:50,pollSeconds:60};
  for(const type of ["jd","taobao"]){
    rt.plugins.update(type,{enabled:true});
    const view=tools(session,"帮我建监控，只要到货提醒，禁止加购。");
    const call=(name:string,args:object)=>view.get(name).execute("offline",args);
    const unsafe=store.addSource({name:"旧"+type,type,config});
    const safe={type,name:"新"+type,config:{...config,autoAddToCart:false}};
    const raw={name:"观察"+type,intent:"只记录库存"};
    const start=store.listSources().length,previous=store.listMonitors().length;
    for(const extra of [{sourceIds:[unsafe.id]},{source:{type,config}},
      {source:{type,config:{...config,autoAddToCart:true}}},
      {sources:[safe,{type,config}]},{source:safe,tools:[type+"_rush_cart"]}]){
      const failed=await call("create_monitor",{...raw,...extra});
      assert.ok(failed.isError,failed.content[0].text);
      assert.equal(store.listSources().length,start);
      assert.equal(store.listMonitors().length,previous);
    }
    const done=await call("create_monitor",{...raw,source:safe});
    assert.ok(!done.isError,done.content[0].text);
    const m=store.listMonitors().find(m=>m.name===raw.name)!;
    assert.ok(m.tools?.length&&!m.tools.some(n=>carts.includes(n)));
    const id=m.sourceIds[0];
    assert.ok((await call("update_source",{id,config:{autoAddToCart:true}})).isError);
    assert.equal(store.getSource(id)!.config.autoAddToCart,false);
    assert.ok((await call("update_monitor",{id:m.id,sourceIds:[unsafe.id]})).isError);
    assert.deepEqual(store.getMonitor(m.id)!.sourceIds,[id]);
    store.updateMonitor(m.id,{enabled:false,sourceIds:[unsafe.id]});
    assert.ok((await call("update_monitor",{id:m.id,enabled:true})).isError);
    assert.equal(store.getMonitor(m.id)!.enabled,false);
  }
});
