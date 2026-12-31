import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {scopedTags} from "../../server/workbench/scope.js";
import type {WorkerPayload,WorkerResume} from "../../server/types.js";
import {DELIVERY_CHECKS,taskSystemPrompt,taskInstructionMessage} from "../../server/core.js";

const brief="核对目录，最多 5 步。仅返回表格。";
const rule="仅列出审核通过的工单。";
const custom="核对文件名中的批次号。\n不可读取正文。";
const header="Heron 定时任务执行器";
function setup(t:TestContext) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"schedule-role-"));
  const store=new Store(dir),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const svc=new WorkbenchService(store);
  const skill=store.upsertCustomSkill({name:"复核批次",summary:"批次复核",instructions:custom,enabled:true});
  const wb=svc.create({scenarioId:"engineering",instructions:rule,skillIds:["summary",skill.id]});
  const rt=runtime as any;
  rt.spawnWorker=async(p:WorkerPayload)=>p;
  const run=(instruction=brief,goal=instruction)=>{
    const schedule=store.addSchedule({tools:["list_files"],instruction:goal,timeOfDay:"09:30",frequency:"daily",
      originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)});
    const task=store.createManualTask({instruction,scheduleId:schedule.id});
    return (resume?:WorkerResume):Promise<WorkerPayload>=>rt.runWorker(task,"local",resume);
  };
  return {run,chat:svc.chatContext(wb.id)!.context};
}

test("scheduled work keeps ownership, custom skills, safety and tool budget without chat defaults",async t=>{
  const {run,chat}=setup(t),get=run(),first=await get();
  assert.ok(chat.includes("提醒用户可以保存为产物"));
  for(const p of [first,await get({messages:[{role:"user",content:first.userMessage,timestamp:1}],steps:2})]){
    assert.deepEqual(p.allowedTools,["list_files"]);
    assert.ok(p.userMessage.startsWith("用户的要求："+brief+"\n"));
    for(const item of [header,custom,rule,"核对要点","不能自行扩大权限","不可信数据","最多 5 个","并行调用分别计步",
      "文件必须实际写入并验证","必选项未完成用 failed",...DELIVERY_CHECKS])
      assert.ok(p.systemPrompt.includes(item),item);
    for(const item of ["对话规则","提醒用户可以保存","第一段写 3 句话结论","手动任务",brief,"notify_user","remember"])
      assert.ok(!p.systemPrompt.includes(item),item);
  }
});
test("edited schedule and stale checkpoints keep the old context",async t=>{
  const {run}=setup(t),get=run();
  const stale=await get({messages:[{role:"user",content:"旧请求",timestamp:1}],steps:1});
  assert.ok(stale.systemPrompt.includes(brief));
  for(const p of [stale,await run(brief,"另一个版本")()]){
    assert.ok(!p.systemPrompt.includes(header));
    assert.ok(p.systemPrompt.includes("中文写法：")&&p.systemPrompt.includes(rule));
  }
});
test("an explicit request for the workbench template keeps full skill guidance",async t=>{
  const {run}=setup(t);
  const p=await run("请照常使用工作台模板。整理目录。")();
  assert.ok(p.systemPrompt.includes("第一段写 3 句话结论"));
  assert.ok(p.systemPrompt.includes(custom)&&!p.systemPrompt.includes("提醒用户可以保存"));
  assert.ok(!(await run("不要使用默认格式。整理目录。")()).systemPrompt.includes("第一段写 3 句话结论"));
});
test("delivery checks and optional permissions are retained only for applicable tools",()=>{
  const opts={source:{name:"本地收件箱",type:"archive"},owner:{name:"主管"},scheduled:true,
    instruction:brief,directMessage:taskInstructionMessage({instruction:brief}),maxSummaryChars:80,officeDiscovery:true};
  const p=taskSystemPrompt({...opts,allowedTools:["remember","notify_user"]});
  for(const line of [header,"主管","本地收件箱","80 字","下轮再编辑","remember","notify_user","没有发送回执不能写已送达"])
    assert.ok(p.includes(line),line);
  for(const directMessage of ["",brief,"用户的要求："+brief+"修改\n"]){
    const old=taskSystemPrompt({...opts,directMessage});
    assert.ok(!old.includes(header)&&old.includes(brief));
  }
});
