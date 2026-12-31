import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {localMonitor} from "../../server/workbench/local-monitor.js";

const stock="用已有来源「甲」创建常驻监控，只允许使用只读的 A 股行情工具和站内通知。";
const report="用已有来源创建常驻监控，只使用公开职位匹配和站内提醒。核验每日简报计划。写一份基线简报到今日.md。";
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"local-monitor-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  (rt as any).wake=()=>{};
  t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  for(const id of ["ashare","finance_fx","jobs_feed","maimai","boss"])rt.plugins.update(id,{enabled:true});
  rt.plugins.update("jobs_feed",{config:{resumeSummary:"合成简历\n求职意向：软件工程师\n目标城市：北京\n工作年限：3年"}});
  const session=store.createChatSession().id;
  const turn=(text:string,sid=session)=>{
    const state=(rt as any).getChatAgent(sid,text,"","",{workspaceDir:dir}).options.initialState;
    const tools=new Map<string,any>(state.tools.map((x:any)=>[x.name,x]));
    const exec=(name:string,args={})=>tools.get(name).execute("offline",args);
    return {tools,exec,monitor:tools.get("create_monitor")?.parameters.properties};
  };
  return {store,rt,turn,dir};
}

test("only a direct creation with closed local scope uses the existing-feed policy",()=>{
  assert.deepEqual(localMonitor(stock)?.names,["甲"]);
  for(const message of ["“"+stock+"”","> "+stock,"示例："+stock,"如何"+stock,
    stock.replace("创建","不要创建"),stock.replace("已有来源","未配置的来源"),
    stock+"另外帮我查汇率。",stock+"再创建一个定时报告。",stock+"同时查看公开岗位。",
    stock+"审批后发到飞书。",stock+"监控写入本地文件。",stock.replace("只读的","")])
    assert.equal(localMonitor(message),undefined,message);
  const bills=localMonitor("使用现有来源创建监控，只允许使用只读的支付宝账单工具与站内通知。")!;
  assert.deepEqual(bills.types,["alipay"]);
  assert.ok(!bills.tools.includes("read_file")&&!bills.tools.includes("finance_summary"));
  assert.ok(!localMonitor(report.replace("写一份基线简报到今日.md。",""))!.foreground.includes("write_file"));
});

test("named source and current account permissions constrain the schema, listing and stored grants",async t=>{
  const {store,rt,turn}=setup(t);
  const id=store.addSource({type:"ashare",name:"甲",config:{url:"private-target"}}).id;
  const other=store.addSource({type:"ashare",name:"乙",config:{}}).id;
  const fx=store.addSource({type:"finance_fx",name:"甲",config:{}}).id;
  const {monitor,tools,exec}=turn(stock);
  assert.deepEqual([...tools.keys()].sort(),["ashare_quant_analyze","ashare_quote","ashare_screen","create_monitor","list_monitors","list_sources"]);
  assert.deepEqual(monitor.output.properties.channel.enum,["local"]);
  assert.ok(!monitor.source&&!monitor.sources);
  const list=(await exec("list_sources")).content[0].text;
  assert.ok(list.includes(id)&&![other,fx,"private-target"].some(s=>list.includes(s)));
  const request={name:"watch",intent:"读行情",sourceIds:[id]};
  for(const patch of [{sourceIds:[]},{sourceIds:[other]},{sourceIds:[id,id]},{sourceIds:[fx]},
    {sourceIds:[id,"bogus"]},{source:{}},{sources:[]},{tools:[]},{tools:["notify_user"]},
    {tools:["ashare_quote","write_file"]},{tools:["ashare_quote","read_file"]},
    {tools:["fx_rates"]},{output:{channel:"webhook"}},{output:{channel:"local",chatId:"x"}},
    {output:{channel:"local",webhookUrl:"https://example.invalid"}}]){
    assert.equal((await exec("create_monitor",{...request,...patch})).isError,true,JSON.stringify(patch));
    assert.equal(store.listMonitors().length,0);
  }
  assert.ok(!(await exec("create_monitor",request)).isError);
  assert.deepEqual(store.listMonitors()[0].tools,monitor.tools.items.enum);
  assert.equal((await exec("create_monitor",request)).isError,true);
  rt.plugins.update("ashare",{tools:{ashare_quote:false}});
  assert.equal((await exec("create_monitor",{...request,name:"stale",tools:["ashare_quote"]})).isError,true);
  rt.plugins.update("ashare",{enabled:false});
  assert.equal((await exec("create_monitor",{...request,name:"disabled",tools:["ashare_screen"]})).isError,true);
  assert.ok(!(await exec("list_sources")).content[0].text.includes(id));
  assert.ok(!turn(stock).monitor);
  assert.equal(store.listMonitors().length,1);
});

test("only separate foreground work can be stripped, never infer a reader or delivery permission",async t=>{
  const {store,turn}=setup(t);
  const id=store.addSource({type:"jobs_feed",name:"jobs",config:{}}).id;
  const {exec,monitor,tools}=turn(report);
  assert.ok(tools.has("write_file")&&tools.has("list_schedules"));
  assert.ok(!tools.has("resume_save")&&!tools.has("cancel_schedule")&&!tools.has("schedule_task"));
  assert.ok(!monitor.tools.items.enum.includes("write_file"));
  const create=(tools:string[])=>exec("create_monitor",{name:"watch",intent:"collect",sourceIds:[id],tools});
  for(const list of [["write_file"],["read_file","resume_status"],["jobs_public_search","resume_save"],
    ["jobs_resume_match","boss_apply_handoff"],["jobs_resume_match","web_fetch"],["jobs_resume_match","unknown"]])
    assert.equal((await create(list)).isError,true);
  assert.equal(store.listMonitors().length,0);
  const result=await create(["jobs_resume_match","notify_user","read_file","write_file"]);
  assert.ok(!result.isError);
  assert.match(result.content[0].text,/未授予后台.*read_file.*write_file/);
  assert.deepEqual(store.listMonitors()[0].tools,["jobs_resume_match","notify_user"]);
  assert.ok(turn("请帮我创建一个普通的监控。").tools.has("add_source"));
});

test("schedule inspection excludes foreign sessions, workspaces and unrelated readers",async t=>{
  const {store,turn,dir,rt}=setup(t);
  const schedule={frequency:"daily" as const,instruction:"private-instruction",workspaceDir:dir,tools:["jobs_resume_match","write_file"]};
  store.addSchedule({...schedule,timeOfDay:"09:00",output:{channel:"local",notify:"always"}});
  store.addSchedule({...schedule,timeOfDay:"07:00",originChatSessionId:store.createChatSession().id});
  store.addSchedule({...schedule,timeOfDay:"06:00",workspaceDir:path.join(dir,"other")});
  store.addSchedule({...schedule,timeOfDay:"05:00",tools:["write_file"]});
  const {exec}=turn(report);
  const result=(await exec("list_schedules")).content[0].text;
  assert.match(result,/09:00.*daily.*jobs_resume_match.*write_file.*local/);
  assert.doesNotMatch(result,/private-instruction|07:00|06:00|05:00/);
  rt.plugins.update("jobs_feed",{tools:{jobs_resume_match:false}});
  assert.doesNotMatch((await exec("list_schedules")).content[0].text,/09:00/);
});

test("delegated queries track selected sources, including the omitted-list default",async t=>{
  const {store,turn}=setup(t);
  const a=store.addSource({type:"jobs_feed",name:"public",config:{}}).id;
  const b=store.addSource({type:"boss",name:"boss",config:{}}).id;
  const {exec}=turn("用现有来源创建一个常驻监控，只允许使用公开职位和 BOSS 岗位匹配工具与站内通知。");
  const create=(sourceIds:string[],tools?:string[])=>exec("create_monitor",{name:"jobs",intent:"collect",sourceIds,tools});
  assert.equal((await create([a,b],["jobs_resume_match"])).isError,true);
  assert.equal((await create([a],["jobs_resume_match","boss_search"])).isError,true);
  assert.ok(!(await create([a])).isError);
  assert.deepEqual(store.listMonitors()[0].tools?.sort(),["jobs_public_search","jobs_resume_match","notify_user","resume_status"]);
});
