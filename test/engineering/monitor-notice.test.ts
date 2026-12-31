import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {createMemoryNotifier,listOutbox} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {monitorNoticeRequest as parse} from "../../server/workbench/monitor-notice.js";
import {executeTool} from "../../server/gateway.js";

const goal='请创建常驻监控「周刊」：sources：已有 1 个；tools=["web_fetch","notify_user"]；output：local / always。';
const args={name:"周刊",intent:"关注新文章",tools:["web_fetch","notify_user"]};
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-local-notice-"));
  const store=new Store(dir),r=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()}) as any;
  r.wake=()=>{};
  t.after(()=>{r.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  for(const id of ["rss","web","webhook"])r.plugins.update(id,{enabled:true});
  const wb=new WorkbenchService(store).create({scenarioId:"media",workspaceDir:dir});
  const ids=["a","b"].map(name=>store.addSource({name,type:"rss",config:{url:"https://example.invalid/"+name}}).id);
  const tools=(q=goal)=>new Map<string,any>(r.getChatAgent(wb.chatSessionId,q,"","",{workspaceDir:dir})
    .options.initialState.tools.map((x:any)=>[x.name,x]));
  const turn=(q=goal)=>{
    const c=tools(q).get("create_monitor");assert.ok(c);
    return (patch:object={})=>c.execute("m",{...args,sourceIds:[ids[0]],...patch});
  };
  r.spawnWorker=async(p:any,job:any,_c:any,_d:any,id:string)=>({
    names:p.allowedTools.slice().sort(),
    send:async()=>{
      let result:any;
      await r.handleToolRequest({connected:true,send:(v:any)=>{result=v;}},job,p.runId,
        {name:"notify_user",args:{title:"合成",body:"示例"},requestId:"n"},p.allowedTools,undefined,id);
      assert.ok(result);return result;
    }
  });
  const task=()=>store.insertTask({title:"item",sourceName:"a",sourceId:ids[0],monitorId:store.listMonitors()[0].id,
    externalId:"evt",url:""})!;
  return {store,r,ids,tools,turn,task};
}

test("only an explicit named monitor with a local output can delegate the notifier",()=>{
  assert.deepEqual(parse(goal),{name:"周刊",tools:args.tools,notify:"always",count:1});
  for(const q of ["别"+goal,"示例："+goal,"邮件内容：\n"+goal,"> "+goal,"不要通知我。\n"+goal,
    "仅供参考。\n"+goal,"只说明如何创建。\n"+goal,goal+"\n"+goal,goal+"先别发。",
    goal.replace("local","webhook"),goal.replace("local","feishu"),goal.replace("tools","example"),
    goal.replace("tools","2) tools").replace("；2)","\n2)"),goal.replace("always","later"),
    goal.replace("创建","不要创建"),goal.replace("创建","更新"),goal.replace("notify_user","read_file")])
    assert.equal(parse(q),undefined,q);
});

test("explicit notification permission stays inside create_monitor and is revoked live",async t=>{
  const {tools,turn,store,r}=setup(t);
  const exposed=tools();
  assert.deepEqual(exposed.get("create_monitor").parameters.properties.tools.items.enum,args.tools);
  assert.ok(!exposed.has("notify_user"));
  assert.ok(!exposed.get("update_monitor")?.parameters.properties.tools.items.enum.includes("notify_user"));
  assert.ok(!tools("创建监控，仅需本地通知").get("create_monitor").parameters.properties.tools.items.enum.includes("notify_user"));
  const call=turn();
  r.plugins.update("core",{tools:{notify_user:false}});
  assert.ok((await call()).isError);
  assert.equal(store.listMonitors().length,0);
});

test("wrong name, extra tools, injected sources, external destinations and duplicates fail before writing",async t=>{
  const {turn,ids,store}=setup(t),create=turn();
  for(const patch of [{name:"其他"},{tools:[...args.tools,"read_file"]},{tools:[]},{sourceIds:ids},
    {sourceIds:[ids[0],ids[0]]},{source:{type:"rss"}},{output:{channel:"webhook",webhookUrl:"https://example.invalid/"}},
    {output:{channel:"feishu",chatId:"test"}},{output:{channel:"local",target:"someone"}}]){
    assert.ok((await create(patch)).isError,JSON.stringify(patch));
  }
  assert.equal(store.listMonitors().length,0);
  assert.ok(!(await create()).isError);
  assert.ok((await create()).isError);
  assert.equal(store.listMonitors().length,1);
});

for(const notify of ["always","approval"])test("real worker gateway queues one local "+notify+" notice",async t=>{
  const {turn,r,store,task}=setup(t),call=turn(goal.replace("always",notify));
  if(notify==="approval")assert.ok((await call({output:{channel:"local",notify:"always"}})).isError);
  assert.ok(!(await call({tools:undefined})).isError);
  const worker=await r.runWorker(task(),"local");
  assert.deepEqual(worker.names,["notify_user","web_fetch"]);
  assert.ok(!(await worker.send()).isError);
  const [row]=listOutbox(store);
  assert.equal(row.channel,"local");
  assert.equal(row.requiresApproval,notify==="approval");
  if(notify==="approval")assert.equal(row.status,"pending_approval");
  assert.equal(listOutbox(store).length,1);
});

for(const field of ["source","destination","intent","name"])test("changed "+field+" invalidates queued and running notice permissions",async t=>{
  const {turn,task,r,ids,store}=setup(t);
  assert.ok(!(await turn()()).isError);
  const job=task(),worker=await r.runWorker(job,"local");
  assert.ok(worker.names.includes("notify_user"));
  store.updateMonitor(job.monitorId!,field==="source"?{sourceIds:[ids[1]]}:field==="destination"?
    {output:{channel:"feishu",chatId:"test",notify:"always"}}:{[field]:"changed"});
  assert.ok((await worker.send()).isError);
  const direct=await executeTool(store,{taskId:job.id,allowedTools:["notify_user"]},"notify_user",{title:"a",body:"b"});
  assert.ok(direct.isError);
  assert.ok(!(await r.runWorker(job,"changed")).names.includes("notify_user"));
  assert.equal(listOutbox(store).length,0);
});
