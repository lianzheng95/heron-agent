import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {createMemoryNotifier,listOutbox,recordTaskResult} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import type {MonitorOutput} from "../../server/types.js";

const local:MonitorOutput={channel:"local",notify:"always"};
const remote:MonitorOutput={channel:"webhook",webhookUrl:"https://example.invalid/old",notify:"always"};
const review:MonitorOutput={channel:"local",notify:"approval"};
const base="请用现有来源创建一个常驻监控，工具仅限：read_file、write_file；输出只到本地，不外发。";
function fixture(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-edits-"));
  const open=()=>{
    const store=new Store(dir),r:any=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
    r.wake=()=>{};
    for(const id of ["rss","web","webhook","calendar","feishu"])r.plugins.update(id,{enabled:true});
    const chat=(text:string,sid=store.createChatSession().id)=>{
      const all=r.getChatAgent(sid,text,"","",{workspaceDir:dir}).options.initialState.tools;
      return (name:string,args:object)=>all.find((s:any)=>s.name===name).execute("call",args);
    };
    return {store,r,chat,close(){r.stop();closeOfficeDb(store);store.close();}};
  };
  let f=open();
  const src=f.store.addSource({type:"rss",name:"合成来源",config:{url:"https://example.invalid/news"}});
  const input={name:"整理",intent:"检查更新",sourceIds:[src.id]};
  const start=(output:MonitorOutput)=>{
    const m=f.store.addMonitor({...input,output,tools:["notify_user"]});
    const a=f.store.insertTask({title:"本地测试",sourceId:src.id,monitorId:m.id,sourceName:src.name,url:"",externalId:m.id})!;
    return f.store.updateTask(a.id,{status:"running",runId:"run_"+a.id})!;
  };
  t.after(()=>{f.close();fs.rmSync(dir,{force:true,recursive:true});});
  return {...f,input,start,dir,reopen(){f.close();return f=open();}};
}
test("restart and a fresh chat cannot advertise an impossible edit or widen a local route",async t=>{
  const f=fixture(t);
  assert.ok(!(await f.chat(base)("create_monitor",f.input)).isError);
  const m=f.store.listMonitors()[0];
  const {chat,store}=f.reopen();
  const edit=(patch:object)=>chat("请修改已有监控。")("update_monitor",{id:m.id,...patch});
  for(const patch of [{tools:["list_files"]},{tools:[]},{output:remote},{output:{channel:"feishu",chatId:"fake"}}]){
    assert.ok((await edit(patch)).isError);
    assert.deepEqual(store.getMonitor(m.id),m);
  }
  assert.ok(!(await edit({tools:["read_file"]})).isError);
  assert.ok(!(await edit({tools:["write_file"],output:review})).isError);
  assert.deepEqual(store.getMonitor(m.id)?.tools,["write_file"]);
  store.db.run("DELETE FROM delegated_tools WHERE monitor_id=?",m.id);
  assert.ok((await edit({tools:["read_file"]})).isError);
  assert.ok(!(await edit({enabled:false})).isError);
  assert.ok((await edit({enabled:true})).isError);
  assert.equal(store.getMonitor(m.id)?.enabled,false);
});
test("a non-listed workspace policy also persists, and a normal monitor can opt into approval",async t=>{
  const {chat,input,store}=fixture(t);
  const call=chat("创建关注任务，工具仅限读取工作区文件。本地通知。");
  assert.ok(!(await call("create_monitor",input)).isError);
  const [m]=store.listMonitors();
  const edit=chat("调整已有监控");
  assert.ok((await edit("update_monitor",{id:m.id,tools:["write_file"]})).isError);
  const manual=store.addMonitor(input);
  assert.ok(!(await edit("update_monitor",{id:manual.id,output:remote})).isError);
  assert.equal(store.getMonitor(manual.id)?.output?.notify,"approval");
});
test("a standing approval rule survives unrelated chats",async t=>{
  const {input,chat,store}=fixture(t);
  const call=chat("请创建监控，结果提交本地待审批队列，不要直接发送。");
  assert.ok(!(await call("create_monitor",{...input,tools:["read_file"]})).isError);
  const m=store.listMonitors()[0];
  assert.deepEqual(m.output,review);
  assert.ok((await chat("修改监控")("update_monitor",{id:m.id,output:local})).isError);
  assert.deepEqual(store.getMonitor(m.id)?.output,review);
});
test("original role and notice binding survive edits from general chat",async t=>{
  const {store,input,chat,dir}=fixture(t);
  const sid=new WorkbenchService(store).create({scenarioId:"media",workspaceDir:dir}).chatSessionId!;
  const call=chat('请创建常驻监控「周刊」：sources：已有 1 个；tools=["web_fetch","notify_user"]；output：local / always。',sid);
  const ok=await call("create_monitor",{...input,name:"周刊",tools:["web_fetch","notify_user"]});
  assert.ok(!ok.isError,JSON.stringify(ok.content));
  const [m]=store.listMonitors();
  const edit=(patch:object)=>chat("修改已有关注任务")("update_monitor",{id:m.id,...patch});
  assert.ok((await edit({name:"新标题"})).isError);
  assert.ok(!(await edit({enabled:false})).isError);
  assert.ok(!(await edit({enabled:true})).isError);
  assert.ok(!(await edit({tools:["web_fetch"]})).isError);
  const another=store.addSource({name:"其他来源",type:"calendar",config:{url:"https://example.invalid/x"}});
  assert.ok((await edit({sourceIds:[another.id]})).isError);
  assert.deepEqual(store.getMonitor(m.id)?.sourceIds,m.sourceIds);
});
test("running monitor cannot redirect an immediate notice to a new destination or drop approval",async t=>{
  const {r,store,start}=fixture(t);
  for(const [before,after] of [[local,remote],[remote,{...remote,webhookUrl:"https://example.invalid/new"}],[review,local],[local,review]]){
    const task=start(before);
    store.updateMonitor(task.monitorId!,{output:after});
    let reply:any;
    await r.handleToolRequest({connected:true,send:(v:any)=>{reply=v;}},task,task.runId,
      {name:"notify_user",requestId:"x",args:{title:"模拟即时提醒",body:"本地数据"}},["notify_user"],undefined,undefined,undefined,false,undefined,before);
    assert.equal(!!reply.isError,after!==review);
  }
  const rows=listOutbox(store);
  assert.deepEqual(rows.map(r=>[r.channel,r.status]),[["local","pending_approval"]]);
});
test("a runtime result stays local when the target changes during execution",async t=>{
  const {r,store,start}=fixture(t);
  const task=start(local);
  r.runDemoTask=async()=>{
    store.updateMonitor(task.monitorId!,{output:remote});
    return {status:"done",summary:"演示结果",demo:true,steps:1,costUsd:0};
  };
  await r.runTask(task,true);
  const [row]=listOutbox(store);
  assert.equal(row.channel,"local");assert.equal(row.target,undefined);
  assert.match(row.body,/本地待审/);assert.equal(row.status,"pending_approval");
});
test("late target and approval changes are checked inside the outbox transaction",t=>{
  const {store,start}=fixture(t);
  const route=(before:MonitorOutput,after:MonitorOutput)=>{
    const task=start(before);
    store.updateMonitor(task.monitorId!,{output:after});
    return recordTaskResult(store,{...task,status:"done",summary:"合成记录"},{startedOutput:before})!;
  };
  for(const before of [remote,{channel:"feishu",chatId:"a",notify:"always"},{channel:"dingtalk_app",target:"a",notify:"always"}] as MonitorOutput[]){
    const after={...before,webhookUrl:"https://example.invalid/new",chatId:"b",target:"b"};
    const row=route(before,after);
    assert.equal(row.channel,"local");assert.equal(row.status,"pending_approval");
    assert.equal(row.target,undefined);assert.equal(row.replyTo,undefined);
  }
  assert.equal(route(review,local).status,"pending_approval");
  assert.equal(route(local,review).status,"pending_approval");
  assert.equal(route(remote,local).channel,"local");
  assert.equal(route(remote,remote).target,remote.webhookUrl);
  const s=store.addSchedule({name:"计划",instruction:"周报",frequency:"daily",timeOfDay:"09:00",output:remote});
  const task=store.createManualTask({instruction:s.instruction,scheduleId:s.id});
  const row=recordTaskResult(store,{...task,status:"done",summary:"计划结果"},{startedOutput:local})!;
  assert.equal(row.channel,"local");assert.equal(row.status,"pending_approval");
});
