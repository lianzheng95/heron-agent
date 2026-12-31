import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {closeOfficeDb} from "../../server/apps/db.js";

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"monitor-source-"));
  const store=new Store(dir),r:any=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{r.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const signals:string[]=[];
  r.wake=(ids:string[])=>signals.push("wake "+ids.length);
  r.events.emit=(name:string,data:any)=>{
    if(name==="bootstrap_dirty"&&data.reason==="source_added"){
      signals.push("source "+store.listMonitors().filter(m=>m.sourceIds.includes(data.sourceId)).length);
    }
  };
  const enable=(id:string,enabled:boolean)=>r.plugins.update(id,{enabled});
  for(const id of ["rss","calendar","webhook","feishu"])enable(id,true);
  const turn=()=>{
    const {tools,systemPrompt}=r.getChatAgent("default","请帮我管理信息源和监控。","",undefined,
      {workspaceDir:store.defaultFilesDir(),priorHistory:[]}).options.initialState;
    const select=(name:string)=>tools.find((t:any)=>t.name===name);
    return {select,systemPrompt,call:(name:string,args:any={})=>select(name).execute("test",args)};
  };
  return {store,signals,enable,turn};
}
const url="https://example.invalid/feed",source={type:"rss",url};
const base={name:"trial",intent:"记录更新"};

test("source controls recheck held handles, hide disabled identifiers and keep the pause action",async t=>{
  const {store,enable,turn}=setup(t);
  const src=store.addSource({type:"calendar",name:"private feed",config:{url}});
  const m=store.addMonitor({...base,sourceIds:[src.id]});
  const held=turn();
  enable("calendar",false);
  const current=turn();
  assert.ok(!current.select("add_calendar_source"));
  assert.ok(!current.select("create_monitor").parameters.properties.sources.items.properties.type.enum.includes("calendar"));
  for(const x of [held,current]){
    for(const tool of ["list_sources","list_monitors","update_monitor"]){
      const text=JSON.stringify((await x.call(tool,{id:"missing"})).content);
      assert.ok(!text.includes(src.id)&&!text.includes(m.id));
    }
    assert.ok((await x.call("create_monitor",{...base,sourceIds:[src.id]})).isError);
    assert.ok((await x.call("update_source",{id:src.id,name:"edit"})).isError);
    assert.ok((await x.call("remove_source",{id:src.id})).isError);
  }
  assert.ok(!current.systemPrompt.includes(src.id)&&!current.systemPrompt.includes(m.id));
  assert.ok((await held.call("add_calendar_source",{name:"test",url})).isError);
  const pause=await held.call("update_monitor",{id:m.id,enabled:false});
  assert.ok(!pause.isError&&!JSON.stringify(pause.content).includes(src.name));
  assert.ok((await held.call("update_monitor",{id:m.id,enabled:true})).isError);
  assert.equal(store.getMonitor(m.id)?.enabled,false);
  enable("calendar",true);
  assert.ok((await current.call("create_monitor",{...base,sourceIds:[src.id]})).isError);
  assert.ok(!(await turn().call("update_monitor",{id:m.id,enabled:true})).isError);
  assert.equal(store.getMonitor(m.id)?.enabled,true);
});
test("Webhook formats follow their owning plugins without silently redirecting unsupported platforms",async t=>{
  const {enable,turn,store}=setup(t);
  enable("feishu",false);
  const generic=turn();
  const platforms=(x:typeof generic)=>x.select("add_webhook_source").parameters.properties.platform.enum;
  assert.deepEqual(platforms(generic),["webhook","slack","email","wecom","dingtalk","ruliu"]);
  const add=(x:typeof generic,platform?:string)=>x.call("add_webhook_source",{name:"sample",platform});
  assert.ok(!(await add(generic,"slack")).isError);
  assert.ok(store.listSources().some(s=>s.type==="slack"));
  for(const type of ["feishu","unknown",""])assert.ok((await add(generic,type)).isError);
  enable("webhook",false);
  enable("feishu",true);
  assert.ok((await add(generic,"slack")).isError);
  assert.ok((await add(generic,"feishu")).isError);
  const one=turn();
  assert.deepEqual(platforms(one),["feishu"]);
  assert.ok((await add(one)).isError);
  assert.ok(!(await add(one,"feishu")).isError);
});
test("invalid batches and failed worker grants leave no sources, monitors, notifications or wakes",async t=>{
  const {store,turn,signals,enable}=setup(t);
  const {call}=turn();
  const create=(args:any)=>call("create_monitor",{...base,...args});
  enable("calendar",false);
  const counts=()=>[store.listSources().length,store.listMonitors().length,signals.length];
  const initial=counts();
  for(const args of [{sources:[source,{type:"calendar",url}]},{sources:[source,{...source,url:"broken"}]},
      {source,sources:[null]},{source,sourceIds:["missing"]},{source,sourceIds:[null]},
      {source,sources:{}},{source,output:{channel:"webhook"}}]){
    assert.ok((await create(args)).isError);
    assert.deepEqual(counts(),initial);
  }
  store.db.run("CREATE TEMP TRIGGER abort_grant BEFORE INSERT ON delegated_tools BEGIN SELECT RAISE(ABORT, 'grant rejected'); END");
  await assert.rejects(create({sources:[source,source]}),/grant rejected/);
  assert.deepEqual(counts(),initial);
  store.db.run("DROP TRIGGER abort_grant");
  assert.ok(!(await create({sources:[source,source]})).isError);
  assert.deepEqual(signals,["source 1","source 1","wake 2"]);
  assert.deepEqual(counts(),[initial[0]+2,initial[1]+1,3]);
});
