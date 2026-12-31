import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {workspaceMonitorGrant} from "../../server/pi.js";
import {openContract,evidence} from "../../server/quality.js";

const goal="用现有来源创建关注任务，只给读取与写工作区记录所需的工具，结果本地通知即可。不要修改来源。把结果填入在线表格。";
function setup(t:TestContext,request=goal){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-workspace-grant-"));
  const store=new Store(dir);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  const r=runtime as any;
  r.wake=()=>{};
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const source=store.addSource({name:"合成",type:"email",config:{}});
  const s=store.createChatSession();
  const c=openContract(store,{id:"msg_grant",goal:request,sessionId:s.id});
  const tools=()=>r.getChatAgent(s.id,request,"","",{contract:c}).options.initialState.tools;
  const tool=(name:string)=>tools().find((x:any)=>x.name===name);
  const call=(name:string,args:object)=>tool(name).execute("test",args);
  const input={name:"合成分诊",intent:"分类",sourceIds:[source.id]};
  return {store,runtime,r,c,input,source,tool,call};
}
test("workspace-only grants narrow monitor schemas, not the parent's artifact tools",async t=>{
  const {store,tool,input,call,c}=setup(t);
  const workspace=["list_files","read_file","write_file"];
  assert.ok(tool("sheets_write_range")&&tool("list_sources"));
  for(const name of ["add_source","update_source","remove_source"])assert.equal(tool(name),undefined);
  for(const name of ["create_monitor","update_monitor"]){
    const {properties:p}=tool(name).parameters;
    assert.deepEqual([...p.tools.items.enum].sort(),workspace);
    assert.deepEqual(p.output.properties.channel.enum,["local"]);
    assert.ok(!p.source&&!p.sources&&!p.output.properties.webhookUrl&&!p.output.properties.chatId);
  }
  const count=store.listSources().length;
  for(const p of [{tools:["read_file","notify_user"]},{tools:[]},{tools:["web_fetch"]},{tools:["sheets_write_range"]},
      {output:{channel:"webhook"}},{output:{channel:"local",webhookUrl:"https://example.org"}},
      {source:{type:"email"}},{sources:[{type:"slack"}]}]){
    assert.ok((await call("create_monitor",{...input,...p})).isError);
    assert.equal(store.listMonitors().length,0);
    assert.equal(store.listSources().length,count);
  }
  assert.ok(!(await call("create_monitor",{...input,output:{channel:"local",notify:"always"}})).isError);
  const [m]=store.listMonitors();
  assert.deepEqual([...m.tools!].sort(),workspace);
  assert.equal(m.output?.channel,"local");
  assert.equal(m.output?.notify,"always");
  const action=evidence(store,c).find(x=>x.payload.tool==="create_monitor")!.payload;
  assert.deepEqual([...action.tools].sort(),workspace);
  for(const patch of [{tools:[]},{tools:["notify_user"]},{output:{channel:"webhook",webhookUrl:"https://example.org/api"}},
      {tools:["web_fetch"],enabled:false}])
    assert.ok((await call("update_monitor",{id:m.id,...patch})).isError);
  assert.deepEqual([...store.getMonitor(m.id)!.tools!].sort(),workspace);
  assert.ok(!(await call("update_monitor",{id:m.id,tools:["read_file"]})).isError);
  assert.deepEqual(store.getMonitor(m.id)!.tools,["read_file"]);
});

test("read-only worker inherits the saved minimum; attempts to grant a write or notify are denied",async t=>{
  const {r,store,source,input,tool,call}=setup(t,"创建关注任务，工具仅限读取工作区文件。");
  assert.deepEqual([...tool("create_monitor").parameters.properties.tools.items.enum].sort(),["list_files","read_file"]);
  assert.ok((await call("create_monitor",{...input,tools:["write_file"]})).isError);
  assert.ok(!(await call("create_monitor",{...input,tools:["read_file"]})).isError);
  const [m]=store.listMonitors();
  const task=store.insertTask({monitorId:m.id,sourceId:source.id,sourceName:source.name,externalId:"e",title:"test",url:""})!;
  r.spawnWorker=async(payload:unknown)=>payload;
  const payload=await r.runWorker(task,"run_grant");
  assert.deepEqual(payload.allowedTools,["read_file"]);
  for(const name of ["write_file","notify_user","web_fetch"]){
    let reply:any;
    await r.handleToolRequest({connected:true,send:(p:any)=>{reply=p;}},task,"run_grant",{name,requestId:"fake",args:{}},[name]);
    assert.ok(reply.isError);
  }
});

test("a general monitor request never gains an implicit file-only restriction",()=>{
  for(const task of ["把表格写进工作区","创建关注任务，写入工作区并在本地通知","监控网站只允许使用 web_fetch","监控来源只给我看摘要"])
    assert.equal(workspaceMonitorGrant(task),undefined);
  assert.deepEqual(workspaceMonitorGrant("创建关注任务，仅开放读写工作区权限。禁止写入工作区。")?.tools,["list_files","read_file"]);
});
