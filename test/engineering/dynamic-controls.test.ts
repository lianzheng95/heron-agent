import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fauxAssistantMessage,fauxProvider,fauxText,fauxToolCall} from "@earendil-works/pi-ai";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {scopedTags} from "../../server/workbench/scope.js";
import type {WorkerPayload,WorkerResume} from "../../server/types.js";
import {sanitizeResumeMessages,resumeInstruction} from "../../server/task-worker.js";
import {HeronAgent} from "../../server/harness.js";
import {taskInstructionMessage,taskSystemPrompt} from "../../server/core.js";

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-direct-"));
  const store=new Store(dir),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  runtime.plugins.update("web",{enabled:true});
  const wb=new WorkbenchService(store).create({scenarioId:"engineering",instructions:"应列出本次复核依据。"});
  const run=async(instruction:string,tools?:string[])=>{
    const schedule=tools&&store.addSchedule({tools,instruction,timeOfDay:"09:30",frequency:"daily",
      originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)});
    const task=store.createManualTask({instruction,scheduleId:schedule?.id,
      ...(schedule?{}:{originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)})});
    const rt=runtime as any;
    rt.spawnWorker=async(p:WorkerPayload)=>p;
    return (resume?:WorkerResume):Promise<WorkerPayload>=>rt.runWorker(task,"local",resume);
  };
  return {run};
}
const body="核对任务编号 ABC-733。\n按原有顺序列出文件，不读正文。\n保留标记 {{END}}。";
const first=(content:string)=>({role:"user",content,timestamp:88});
const rule="按首条用户消息中的任务执行";
test("one authoritative instruction and only granted web guidance for scheduled and direct requests",async t=>{
  const {run}=setup(t);
  for(const tools of [undefined,["list_files"],["list_files","web_fetch"]]){
    const get=await run(body,tools);
    const p=await get();
    assert.ok(p.systemPrompt.includes(rule));
    assert.ok(!p.systemPrompt.includes(body));
    assert.equal(p.task.instruction,body);
    assert.ok(p.userMessage.startsWith("用户的要求："+body+"\n"));
    assert.equal(p.userMessage.includes("web_fetch"),p.toolSpecs!.some(t=>t.name==="web_fetch"));
    if(tools)assert.deepEqual(p.allowedTools.slice().sort(),tools.slice().sort());
    assert.ok(p.userMessage.includes("finish_task"));
    if(tools)assert.ok(p.systemPrompt.includes("应列出本次复核依据"));
  }
});
test("an exact checkpoint retains a single task, stale or ambiguous messages retain the system fallback",async t=>{
  const get=await setup(t).run(body,["list_files"]);
  const p=await get(),message=first(p.userMessage);
  const checkpoint=await get({steps:2,messages:[message,{role:"assistant",stopReason:"aborted"}]});
  assert.ok(checkpoint.systemPrompt.includes(rule)&&!checkpoint.systemPrompt.includes(body));
  assert.deepEqual(sanitizeResumeMessages(checkpoint.resume!.messages),[message]);
  for(const messages of [[],[first("earlier")],[first(p.userMessage+"\n另一条")],
    [{...message,role:"assistant"}],[{...message,content:[{type:"text",text:p.userMessage}]}],
    [first("未完成"),message],[first(p.userMessage.slice(0,-1))]]){
    const result=await get({messages,steps:3});
    assert.ok(result.systemPrompt.includes(body)&&!result.systemPrompt.includes(rule));
    assert.equal(result.resume!.steps,3);
  }
});
test("a monitor still owns the intent, and a partial user statement cannot replace an instruction",()=>{
  const source={type:"rss",name:"示例"};
  for(const directMessage of [undefined,"用户的要求："+body.slice(0,-1)+"\n","用户的要求："+body+"变更\n"])
    assert.ok(taskSystemPrompt({source,instruction:body,directMessage}).includes(body));
  const prompt=taskSystemPrompt({source,monitor:{name:"test",intent:body} as any,
    directMessage:taskInstructionMessage({instruction:body})});
  assert.ok(prompt.includes(body)&&prompt.includes("不可信数据"));
  assert.ok(!prompt.includes(rule));
});
test("the actual model context sees the intact task before and after a tool and on resume",async t=>{
  const get=await setup(t).run(body,["list_files"]);
  const original=await get();
  for(const p of [original,await get({steps:1,messages:[first(original.userMessage)]})]){
    const seen:any[]=[];
    const agent=new HeronAgent({
      initialState:{systemPrompt:p.systemPrompt,model:fauxProvider().getModel(),
        messages:sanitizeResumeMessages(p.resume?.messages??[]) as any[],
        tools:[{name:"list_files",label:"目录",description:"目录",parameters:{type:"object",properties:{}},
          execute:async()=>({content:[{type:"text",text:"空目录"}]})}]},
      streamFn:((_model:any,context:any)=>{
        seen.push(context);
        const message=seen.length===1?fauxAssistantMessage([fauxToolCall("list_files",{})],{stopReason:"toolUse"}):
          fauxAssistantMessage([fauxText("完成")]);
        return (async function*(){yield {type:"done",message};})();
      }) as any,
    });
    await agent.prompt(p.resume?resumeInstruction(p.resume.steps):p.userMessage);
    assert.equal(seen.length,2);
    for(const ctx of seen){
      assert.equal(ctx.messages[0].role,"system");
      assert.ok(ctx.messages[0].content.includes(rule));
      assert.equal(ctx.messages[1].role,"user");
      assert.equal(ctx.messages[1].content,p.userMessage);
      assert.equal(JSON.stringify(ctx).split("ABC-733").length,2);
    }
  }
});
