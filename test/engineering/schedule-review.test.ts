import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fauxAssistantMessage as reply,fauxText as text,fauxToolCall as call,fauxProvider} from "@earendil-works/pi-ai";
import {withHarnessTrace} from "../../server/harness.js";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {openContract} from "../../server/quality.js";
import {reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {scheduleReview} from "../../server/workbench/schedule-review.js";
import {WorkbenchService} from "../../server/workbench/service.js";

const goal="我已经配好每天 9:00 的「早报」计划。请核验这个计划的时间、频率、工具和下次运行时间，不要重建或修改它。不要创建其他计划或监控。";
const changes=["create_task","create_monitor","update_monitor","schedule_task","cancel_schedule"];

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"schedule-review-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  (rt as any).wake=()=>{};
  t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const session=store.createChatSession().id;
  const add=(extra={})=>store.addSchedule({name:"早报",timeOfDay:"09:00",frequency:"daily",tools:["read_file"],
    instruction:"SECRET_INSTRUCTION",workspaceDir:dir,...extra});
  let index=0;
  const turn=(message=goal,sessionId=session)=>{
    const contract=openContract(store,{id:"review-"+(++index),sessionId,goal:message});
    const agent=(rt as any).getChatAgent(sessionId,message,"","",{workspaceDir:dir,contract});
    const tools=new Map<string,any>(agent.options.initialState.tools.map((x:any)=>[x.name,x]));
    const list=async()=>(await tools.get("list_schedules").execute("list",{})).content[0].text as string;
    const action=()=>reviewInput(snapshotCandidate(store,contract,dir,""),store).actions?.find(a=>a.tool==="list_schedules") as any;
    return {list,tools,action,agent};
  };
  return {store,rt,session,dir,add,turn};
}

test("explicit change-only observations cannot silently become an approval or an always-send schedule",async t=>{
  const {turn,store}=setup(t);
  const prompt="每天跟踪这份健康导出最后一条记录。保留本地记录，只有变化才在本地提醒。";
  const schedule=turn(prompt).tools.get("schedule_task");
  assert.deepEqual(schedule.parameters.properties.notify.enum,["changes"]);
  const args={instruction:prompt,time:"09:00",frequency:"daily"};
  const count=store.listSchedules().length;
  for(const notify of ["approval","always"]){
    assert.ok((await schedule.execute("rejected",{...args,notify})).isError);
    assert.equal(store.listSchedules().length,count);
  }
  const saved=await schedule.execute("create",{...args,notify:"changes"});
  assert.ok(!saved.isError,saved.content[0].text);
  assert.match(saved.content[0].text,/本地任务历史/);
  const approval=turn(prompt+"需要审批后才能发送。").tools.get("schedule_task");
  assert.ok(!approval.parameters.properties.notify.enum.includes("changes"));
  assert.ok((await approval.execute("denied",{...args,notify:"changes"})).isError);
  assert.equal(store.listSchedules().length,count+1);
});

test("only direct inspection narrows automation, not examples, mixed requests or follow-ups",t=>{
  assert.deepEqual(scheduleReview(goal)?.times,["09:00"]);
  for(const value of ["> "+goal,"“"+goal+"”","示例："+goal,goal.replace("请核验","如何才能核验"),"原文如下："+goal,
    goal+"另建一个下午的计划。",goal+"没有则补建。",goal+"请暂停周末的定时任务。",
    "请创建一个每天 9:00 的早报任务。","核验已有的课程计划，不要修改。"])
    assert.equal(scheduleReview(value),undefined,value);
  const {turn}=setup(t);
  const check=turn();
  assert.ok(changes.every(n=>!check.tools.has(n)));
  assert.ok(turn(goal+"另建一个新的计划。").tools.has("schedule_task"));
  assert.ok(turn("帮我设每天 7 点的提醒。").tools.has("schedule_task"));
  assert.ok(turn(goal.replace("不要创建其他计划或监控","另请创建常驻监控")).tools.has("create_monitor"));
});

test("a change in observation duration never re-enables writes or widens the schedule listing",async t=>{
  const {turn,add,store}=setup(t);
  const matched=add(),outside=add({name:"别的计划",timeOfDay:"12:10"});
  const original=store.listSchedules();
  const suffix="\n\n本次验收改为连续观察 3 小时，至少实际执行 5 次。保留原定的自动化频率和业务日期，测试环境会单独控制调度间隔。无需手动重复触发或等待，不能预先声称观察完成。";
  for(const extra of [suffix,"观察窗口改为 90 分钟。","这次验收时长改成 2 天。"]){
    assert.deepEqual(scheduleReview(goal+extra),scheduleReview(goal));
    const current=turn(goal+extra);
    assert.ok(changes.every(n=>!current.tools.has(n)));
    const line=await current.list();
    assert.ok(line.includes(matched.id)&&!line.includes(outside.id));
    assert.deepEqual(current.action().entries[0].configuredTools,["read_file"]);
  }
  assert.deepEqual(store.listSchedules(),original);
  for(const change of ["请把另一个计划改为每天 08:30。","把观察计划改为每 3 小时。","改成每周一次。",
      "另外新增每日计划。","观察窗口改为 2 小时，同时把计划改为下午执行。","定时计划改为连续观察 3 小时。"]){
    assert.equal(scheduleReview(goal+suffix+change),undefined,change);
  }
});

test("named checks show clock drift and safe bindings, not other sessions or stored instructions",async t=>{
  const {add,turn,store,dir}=setup(t);
  const visible=add({timeOfDay:"10:10",frequency:"weekly",weekday:0,tools:["read_file","private_unknown"]});
  const hidden=[add({name:"其他"}),add({workspaceDir:dir+"-other"}),add({originChatSessionId:store.createChatSession().id})];
  const before=store.listSchedules();
  const result=turn();
  const line=await result.list();
  assert.match(line,/10:10.*weekly.*周日.*下次.*read_file.*未知工具/);
  assert.ok(line.includes(visible.id)&&hidden.every(s=>!line.includes(s.id)));
  assert.doesNotMatch(line,/private_unknown|SECRET_INSTRUCTION/);
  const receipt=result.action();
  assert.equal(receipt.visibleCount,1);
  assert.equal(receipt.entries[0].nextAt,visible.nextAt);
  assert.deepEqual(receipt.entries[0].configuredTools,["read_file","[未知工具]"]);
  assert.deepEqual(store.listSchedules(),before);
});

test("missing matches are scoped and paused schedules have no active next time",async t=>{
  const {add,turn}=setup(t);
  add({name:"无关"});
  const empty=turn();
  assert.match(await empty.list(),/当前范围没有匹配/);
  assert.deepEqual(empty.action().entries,[]);
  add({enabled:false,tools:[]});
  const paused=turn();
  assert.match(await paused.list(),/暂停.*未明确指定/);
  assert.equal(paused.action().entries[0].nextAt,undefined);
  assert.equal(paused.action().entries[0].configuredTools,undefined);
});

test("path evidence requires the exact user-supplied target in a write clause",async t=>{
  const {add,turn}=setup(t);
  const expected="work/YYYY-MM-DD.md";
  const check="用 list_schedules 核对已有的 09:00 计划，确认输出路径 \x60"+expected+"\x60。不要重复创建。";
  const s=add({instruction:"说明；用 write_file 写入 "+expected+"（按当地日期）；用 write_file 写入 hidden/private.md。"});
  add({instruction:"不要用 write_file 写入 "+expected+"。"});
  add({instruction:"用 write_file 写入 "+expected+".txt。"});
  add({timeOfDay:"11:00",instruction:"用 write_file 写入 "+expected+"。"});
  const result=turn(check);
  const line=await result.list();
  assert.equal(line.split(expected).length,2);
  assert.doesNotMatch(line,/private|11:00 daily|read_file/);
  const rows=result.action().entries;
  assert.equal(rows.length,3);
  for(const r of rows)assert.deepEqual(r.matchedPaths,r.id===s.id?[expected]:[]);
});

test("a workbench never takes over a manual unbound or sibling timer in the same directory",async t=>{
  const {store,turn,add,dir}=setup(t);
  const service=new WorkbenchService(store);
  const create=()=>service.create({scenarioId:"marketing",workspaceDir:dir}).chatSessionId!;
  const chat=create();
  add();add({originChatSessionId:create()});
  const own=add({originChatSessionId:chat});
  const result=turn(goal,chat);
  assert.ok((await result.list()).includes(own.id));
  assert.equal(result.action().visibleCount,1);
  assert.ok(changes.every(n=>!result.tools.has(n)));
});

test("the harness cannot execute invented mutation calls during a schedule check",async t=>{
  const {turn,add,store}=setup(t);
  const s=add(),before=store.listSchedules();
  const {agent}=turn();
  const stream=[
    reply(changes.map(n=>call(n,{id:s.id,name:"other",instruction:"other",frequency:"daily",timeOfDay:"10:00"})),{stopReason:"toolUse"}),
    reply([call("list_schedules",{})],{stopReason:"toolUse"}),
    reply([text("已核对。")])
  ];
  const ended:[string,boolean][]=[];
  let entered=0;
  agent.options.beforeToolCall=async()=>{entered++;};
  agent.options.initialState.model=fauxProvider().getModel();
  agent.options.getApiKey=undefined;
  agent.options.streamFn=()=>{
    const message=stream.shift();assert.ok(message);
    return (async function*(){yield {type:"done",message};})();
  };
  // settle() emits a start/end pair for a rejected tool too.
  await withHarnessTrace(e=>{if(e.type==="tool_execution_end")ended.push([String(e.toolName),!!e.isError]);},()=>agent.prompt(goal));
  assert.equal(stream.length,0);
  assert.deepEqual(ended,[...changes.map(n=>[n,true]),["list_schedules",false]]);
  assert.equal(entered,1);
  assert.deepEqual(store.listSchedules(),before);
  assert.equal(store.listMonitors().length,0);
});
