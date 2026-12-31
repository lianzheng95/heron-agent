import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {feishuSettings} from "../../server/workbench/feishu-settings.js";

function setup(t:TestContext){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"settings-turn-"));
  const store=new Store(temp),r:any=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  let starts=0;
  r.wake=()=>{};
  r.feishu.start=()=>{starts++};
  const close=()=>{r.stop();closeOfficeDb(store);store.close()};
  t.after(()=>{close();fs.rmSync(temp,{recursive:true,force:true});});
  for(const id of ["rss","feishu"])r.plugins.update(id,{enabled:true});
  const turn=(q:string,session="default")=>new Map<string,any>(
    r.getChatAgent(session,q,"",undefined,{workspaceDir:store.defaultFilesDir(),priorHistory:[]})
      .options.initialState.tools.map((x:any)=>[x.name,x]));
  return {r,store,turn,starts:()=>starts};
}
const configure="请把飞书监听方式改为轮询";
const monitor="创建一个测试周报监控，关注订阅更新，投递到飞书群。";
const output={channel:"feishu",chatId:"oc_test",notify:"approval"};
const sample={name:"sample",intent:"只记录新条目",source:{type:"rss",url:"https://example.invalid/sample"}};

test("channel settings require a setup request, not a quote, delivery brief or status request",()=>{
  for(const q of ["请配置飞书应用","帮我接飞书","帮我接入飞书吧","请绑定 Feishu",configure,"关闭飞书消息监听",
    "把飞书默认接收群改为 oc_test","Switch Lark to poll mode","Please configure Feishu"]){
    assert.deepEqual(feishuSettings(q),{status:true,configure:true},q);
  }
  for(const q of [monitor,"飞书状态如何？","查看飞书应用配置","请说明如何配置飞书","配置飞书群里的提醒",
    "请不要配置飞书","请勿接入飞书","飞书，帮我关闭别的应用的监听","只读飞书群消息，更新我的日报","请分析“接入飞书”",
    "> 请接入飞书","请示范设置飞书轮询","关闭邮箱监听；汇总飞书待办","How to configure Feishu?","Do not configure Lark"])
    assert.equal(feishuSettings(q).configure,false,q);
});
test("only the preceding user setup can supply the subject of a follow-up",()=>{
  const user={role:"user",text:configure},assistant={role:"assistant",text:"我来设置飞书"};
  const follow="改成长连接";
  assert.ok(feishuSettings(follow,[user,assistant]).configure);
  assert.ok(feishuSettings("App ID 是 cli_test",[user]).configure);
  for(const q of ["改成监听其它邮箱","查看当前轮询方式","请勿改成长连接","写报告"])
    assert.ok(!feishuSettings(q,[user]).configure);
  assert.ok(!feishuSettings(follow,[assistant]).configure);
  assert.ok(!feishuSettings(follow,[user,{role:"user",text:"查天气"},assistant]).configure);
});

test("unrelated turns lose both controls, read-only turns keep status, and a role cannot gain either",t=>{
  const {store,turn}=setup(t);
  const names=(tools:Map<string,any>)=>["feishu_status","feishu_configure"].filter(n=>tools.has(n));
  assert.deepEqual(names(turn("整理健康记录并导出一份报告")),[]);
  assert.deepEqual(names(turn("飞书是否已接入？")),["feishu_status"]);
  assert.deepEqual(names(turn(configure)),["feishu_status","feishu_configure"]);
  const wb=new WorkbenchService(store).create({scenarioId:"engineering",workspaceDir:store.defaultFilesDir()});
  assert.deepEqual(names(turn(configure,wb.chatSessionId)),[]);
});

test("chat changes update the plugin, survive reconciliation and retain secret and local poll interval",async t=>{
  const {r,turn,store}=setup(t);
  r.applyFeishuConfig({appId:"cli_test",appSecret:"test-only",watchEnabled:false,pollMs:12345});
  const result=await turn(configure).get("feishu_configure").execute("c",{mode:"poll",appSecret:"not accepted"});
  assert.ok(!result.isError);
  assert.doesNotMatch(JSON.stringify(result),/test-only|not accepted/);
  assert.equal(r.plugins.config("feishu").mode,"poll");
  await r.reconcilePlugin("feishu");
  assert.equal(store.config.feishu?.mode,"poll");
  assert.equal(store.config.feishu?.appSecret,"test-only");
  assert.equal(store.config.feishu?.watchEnabled,false);
  assert.equal(store.config.feishu?.pollMs,12345);
  const saved=JSON.parse(fs.readFileSync(store.configPath,"utf8"));
  assert.equal(saved.plugins.feishu.config.mode,"poll");
  assert.equal(saved.feishu.mode,"poll");
});

test("revocation prevents both stale setup writes and disclosure of the previous default chat",async t=>{
  const {r,turn,store,starts}=setup(t);
  r.applyFeishuConfig({appId:"cli_test",appSecret:"local-test",watchEnabled:false,defaultChatId:"oc_hidden"});
  const tools=turn(configure);
  r.plugins.update("feishu",{enabled:false});
  await r.reconcilePlugin("feishu");
  const before=JSON.stringify(store.config),baseline=starts();
  assert.ok(!turn(configure).has("feishu_configure"));
  assert.ok((await tools.get("feishu_configure").execute("c",{watchEnabled:true})).isError);
  const status=await tools.get("feishu_status").execute("s",{});
  assert.match(status.content[0].text,/停用/);
  assert.doesNotMatch(JSON.stringify(status),/oc_hidden|cli_test/);
  assert.equal(starts(),baseline);
  assert.ok(before===JSON.stringify(store.config));
});

for(const revoke of ["plugin","send"])test("monitor delivery checks "+revoke+" revocation before creating sources or reactivating an existing monitor",async t=>{
  const {r,turn,store}=setup(t);
  const tools=turn(monitor),create=tools.get("create_monitor"),edit=tools.get("update_monitor");
  assert.ok(create&&edit);
  assert.ok(create.parameters.properties.output.properties.channel.enum.includes("feishu"));
  const ok=await create.execute("c",{...sample,output});
  assert.ok(!ok.isError,ok.content[0].text);
  const item=store.listMonitors()[0];
  assert.equal(item.output?.channel,"feishu");
  assert.equal(item.output?.notify,"approval");
  r.plugins.update("feishu",revoke==="plugin"?{enabled:false}:{tools:{feishu_send_message:false}});
  const next=turn(monitor);
  for(const op of ["create_monitor","update_monitor"]){
    const p=next.get(op).parameters.properties.output.properties;
    assert.ok(!p.channel.enum.includes("feishu")&&!p.chatId);
  }
  const n=store.state.sources.length;
  for(const op of [create,next.get("create_monitor")]){
    assert.ok((await op.execute("c2",{...sample,name:"second",output})).isError);
    assert.equal(store.state.sources.length,n);
    assert.equal(store.listMonitors().length,1);
  }
  const update=(patch:object)=>edit.execute("u",{id:item.id,...patch});
  assert.ok(!(await update({enabled:false})).isError);
  assert.ok((await update({enabled:true})).isError);
  assert.ok((await update({output})).isError);
  assert.equal(store.getMonitor(item.id)?.enabled,false);
  assert.ok(!(await update({output:{channel:"local",notify:"approval"}})).isError);
  assert.ok(!(await update({enabled:true})).isError);
  assert.equal(store.getMonitor(item.id)?.output?.channel,"local");
  assert.equal(store.getMonitor(item.id)?.enabled,true);
});
