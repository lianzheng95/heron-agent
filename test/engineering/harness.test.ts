// Deterministic protocol/worker regressions ONLY. No acceptance verdicts.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fauxAssistantMessage as reply, fauxText as text, fauxToolCall as call, fauxProvider } from "@earendil-works/pi-ai";
import { HeronAgent, withHarnessTrace, rejectedStatus, requestClock, type AgentTool } from "../../server/harness.js";
import { Admission,admissionPolicy } from "../../server/model-admission.js";
import { workerEnv } from "../../server/worker-env.js";
import { taskSystemPrompt } from "../../server/core.js";
import { buildDeadlineResult } from "../../server/task-worker.js";
import { createDefaultState, Store } from "../../server/store.js";
import { chatSystemPrompt } from "../../server/pi.js";
import { Runtime, workerTimeoutFromEnv } from "../../server/runtime.js";

const tool = (execute: AgentTool["execute"], name = "read_note"): AgentTool => ({
  name, description:"Read one note", label:"Note", parameters:{type:"object", properties:{key:{type:"string"}}, required:["key"], additionalProperties:false}, execute,
});
const result = (value: string) => ({content:[{type:"text" as const,text:value}]});
const use = (name = "read_note", key = "a") => reply([call(name,{key})],{stopReason:"toolUse"});
function scripted(messages: ReturnType<typeof reply>[], tools: AgentTool[] = [], requireFinishTask=false,deepseek=false, repeatableReads?:ReadonlySet<string>) {
  const seen: any[] = [];
  const model=fauxProvider().getModel();
  const agent = new HeronAgent({
    requireFinishTask,
    repeatableReads,
    initialState:{systemPrompt:"Test a single step.",model:deepseek?{...model,provider:"deepseek"}:model,tools},
    streamFn: ((_model:any, context:any) => {
      seen.push(context);
      const message = messages.shift();
      if (!message) throw Error("unexpected extra model request");
      return (async function* () {
        for (const block of message.content) if (block.type === "text") yield {type:"text_delta",delta:block.text};
        yield {type:"done", message};
      })();
    }) as any,
  });
  return {agent,seen};
}
const refusal=(code=429)=>({...reply([]),stopReason:"error" as const,errorMessage:code+": rejected"});
test("request clock distinguishes silence from an active stream without retaining content",()=>{
  const clock=requestClock(100);
  clock.tick("start",200);
  assert.deepEqual(clock.read(30100),{elapsedMs:30000,openedMs:100,firstEventMs:null,idleMs:30000});
  clock.tick("thinking_delta",30110);
  clock.tick("toolcall_delta",36000);
  clock.tick("done",37100);
  assert.deepEqual(clock.read(37600),{elapsedMs:37500,openedMs:100,firstEventMs:30010,idleMs:1600});
});
test("a billed empty completion is traceable and does not replay a request or a tool",async()=>{
  const blank=reply([]);
  const {agent,seen}=scripted([{...blank,usage:{...blank.usage,output:1,totalTokens:1}}],[],false,true);
  const events:any[]=[];
  await assert.rejects(withHarnessTrace(e=>events.push(e),()=>agent.prompt("go")),/未给出最终答复/);
  assert.equal(seen.length,1);
  const timing=events.find(e=>e.type==="model_timing");
  assert.ok(timing.requestId);
  assert.equal(timing.requestId,events.find(e=>e.type==="model_request").requestId);
  assert.equal(timing.empty,true);
  assert.equal(timing.firstEventMs,null);
  assert.equal(timing.stop,"stop");
  assert.equal(events.filter(e=>e.type==="message_end").length,1);
});
test("empty 429 retries only the rejected request, never an earlier tool",async()=>{
  let writes=0;
  const {agent,seen}=scripted([use(),refusal(),reply([text("answer")])],[tool(()=>{writes++;return result("saved")})],false,true);
  const events:any[]=[];
  await withHarnessTrace(e=>events.push(e),()=>agent.prompt("go"));
  assert.equal(writes,1);
  assert.equal(seen.length,3);
  assert.deepEqual(seen[1],seen[2]);
  assert.deepEqual(events.filter(e=>e.type==="model_request").map(e=>e.step),[1,2,3]);
  assert.equal(events.filter(e=>e.type==="model_retry").length,1);
  assert.equal(agent.state.messages.length,4);
});
test("402, partial output, usage, non-DeepSeek failures and cancellation cannot trigger replay",async()=>{
  const empty=refusal();
  assert.equal(rejectedStatus(empty,true),undefined);
  assert.equal(rejectedStatus({...empty,content:[text("partial")]},false),undefined);
  assert.equal(rejectedStatus({...empty,usage:{...empty.usage,input:3}},false),undefined);
  assert.equal(rejectedStatus({...empty,errorMessage:"429: Retry-After: 10"},false),undefined);
  for(const [code,deepseek] of [[402,true],[401,true],[429,false]] as const){
    const {agent,seen}=scripted([refusal(code)],[],false,deepseek);
    await assert.rejects(agent.prompt("go"),new RegExp(String(code)));
    assert.equal(seen.length,1);
  }
  const {agent,seen}=scripted([empty],[],false,true);
  agent.subscribe(e=>{if(e.type==="model_retry")agent.abort()});
  await assert.rejects(agent.prompt("go"));
  assert.equal(seen.length,1);
});
test("two runner connections share slots, cooldown, crash expiry and cancellation with no credential sharing",async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),"heron-queue-")),file=path.join(dir,"queue.db");
  const a=new Admission(file),b=new Admission(file);
  t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true})});
  const now=Date.now();
  const ids=Array.from({length:admissionPolicy.maxActive},(_,i)=>String(i));
  ids.forEach(id=>assert.ok(a.take(id,now)));
  assert.equal(b.take("next",now),false);
  const stop=new AbortController();
  const waiting=b.acquire(stop.signal);
  stop.abort();
  await assert.rejects(waiting,{name:"AbortError"});
  a.release("0");
  assert.ok(b.take("next",now));
  const next=now+admissionPolicy.leaseMs;
  assert.ok(a.renew("1",next-1));
  assert.equal(b.renew("next",next),false);
  b.report(429,next);
  assert.equal(a.take("new",next),false);
  const reduced=next+admissionPolicy.throttleMs;
  assert.equal(b.take("new",reduced),false);
  a.release("1");
  assert.ok(b.take("new",reduced));
  assert.equal(a.take("another",reduced),false);
  a.report(402,reduced);
  assert.ok(b.unavailable(reduced));
  assert.throws(()=>b.take("later",reduced),/402/);
  assert.ok(a.take("later",reduced+admissionPolicy.unavailableMs));
  const env={HERON_TEST_MODEL_QUEUE:"1",GITHUB_TOKEN:"unrelated"};
  assert.equal(workerEnv("deepseek",env).HERON_TEST_MODEL_QUEUE,"1");
  assert.equal(workerEnv("deepseek",env).GITHUB_TOKEN,undefined);
  assert.equal(workerEnv("deepseek",{HERON_TEST_MODEL_QUEUE:"arbitrary"}).HERON_TEST_MODEL_QUEUE,undefined);
  assert.equal(workerEnv("openai",env).HERON_TEST_MODEL_QUEUE,undefined);
});
test("DSH completes a tool turn, hands back the result once and preserves checkpoints", async () => {
  const {agent,seen} = scripted([use(),reply([text("answer")])],[tool(()=>result("42"))]);
  const events:string[] = [];
  await withHarnessTrace(e=>events.push(e.type),()=>agent.prompt("read"));
  assert.deepEqual(agent.state.messages.map(m=>m.role),["user","assistant","toolResult","assistant"]);
  assert.equal(seen.length,2);
  assert.equal(seen[1].messages.at(-1).content[0].text,"42");
  assert.equal(events.filter(e=>e==="turn_end").length,1);
  assert.equal(events.at(-1),"complete");
});
test("finish_task terminates without an extra provider call or later side effects", async () => {
  let late = 0;
  const {agent,seen} = scripted([reply([call("finish_task",{key:"ok"}),call("write",{key:"bad"})],{stopReason:"toolUse"})],
    [tool(()=>({...result("done"),terminate:true}),"finish_task"),tool(()=>{late++;return result("bad")},"write")]);
  await agent.prompt("finish");
  assert.equal(seen.length,1);
  assert.equal(late,0);
});
test("unavailable and invalid tools cannot call the underlying handler", async () => {
  let runs = 0;
  const {agent} = scripted([use("unavailable"),reply([call("read_note",{})],{stopReason:"toolUse"}),reply([text("handled")])],
    [tool(()=>{runs++;return result("bad")})]);
  await agent.prompt("check");
  assert.equal(runs,0);
  assert.equal(agent.state.messages.filter(m=>m.role==="toolResult" && m.isError).length,2);
});
test("the second identical task poll warns before the repeat limit without changing task status",async()=>{
  const {agent,seen}=scripted([use("list_tasks"),use("list_tasks"),reply([text("still running")])],
    [{...tool(()=>result("pending")),name:"list_tasks"}]);
  await agent.prompt("go");
  const polls=seen.at(-1).messages.filter((m:any)=>m.role==="toolResult");
  assert.equal(polls.length,2);
  assert.equal(polls[0].content.length,1);
  assert.equal(polls[1].content[0].text,"pending");
  assert.match(polls[1].content[1].text,/不要反复轮询/);
});
test("identical chat calls without a read grant retain replay protection", async () => {
  let runs = 0;
  const {agent} = scripted(Array.from({length:5},()=>use()),[tool(()=>{runs++;return result("empty")})]);
  await assert.rejects(agent.prompt("read"),/重复/);
  assert.equal(runs,3);
});
test("an explicitly registered read may be repeated in chat without restarting the turn",async()=>{
  let reads=0;
  const {agent}=scripted([...Array.from({length:10},()=>use()),reply([text("finished")])],
    [tool(()=>{reads++;return result("sample")})],false,false,new Set(["read_note"]));
  await agent.prompt("read");
  assert.equal(reads,10);
});
test("worker permits repeated successful observations, failures reset after a successful read",async()=>{
  let reads=0;
  const {agent}=scripted([...Array.from({length:16},()=>use()),use("finish_task")],[
    tool(()=>({...result("sample"),isError:[1,2,5,6].includes(++reads)})),
    tool(()=>({...result("finished"),terminate:true}),"finish_task")],true);
  await agent.prompt("observe");
  assert.equal(reads,16);
});
test("after three consecutive worker failures the remaining reads are not dispatched",async()=>{
  let reads=0;
  const {agent}=scripted(Array.from({length:6},()=>use()),[
    tool(()=>{reads++;return {...result("failed"),isError:true}})],true);
  await assert.rejects(agent.prompt("observe"),/连续三次/);
  assert.equal(reads,3);
});
test("toolUse without calls cannot turn progress into an answer",async()=>{
  const {agent}=scripted([reply([text("working")],{stopReason:"toolUse"})]);
  await assert.rejects(agent.prompt("go"),/工具/);
});
test("a truncated answer fails even if the stream already contained text",async()=>{
  const {agent}=scripted([reply([text("partial")],{stopReason:"length"})]);
  await assert.rejects(agent.prompt("go"),/长度/);
});
test("pre-cancelled prompt never reaches the transport",async()=>{
  const {agent,seen}=scripted([]);
  agent.abort();
  await assert.rejects(agent.prompt("go"),{name:"AbortError"});
  assert.equal(seen.length,0);
});
test("partial output at the worker deadline is evidence, never a completed delivery",()=>{
  const r=buildDeadlineResult("only part of a report",200,{steps:3,costUsd:0.4,inputTokens:10,outputTokens:4});
  assert.equal(r.status,"failed");
  assert.equal(r.summary,undefined);
  assert.equal(r.inputTokens,10);
});
test("worker receives the task execution date for relative time windows",()=>{
  const prompt=taskSystemPrompt({source:{name:"Notes",type:"local"},instruction:"上周",
    now:new Date(2026,11,16,8,15)});
  assert.match(prompt,/2026-12-16 08:15/);
});
test("chat, workbench and worker prompts distinguish carry-forward from source confirmation and respect scope",()=>{
  const state = createDefaultState();
  const prompts = [
    chatSystemPrompt(state),
    chatSystemPrompt(state, {workbenchContext:"核对资料"}),
    taskSystemPrompt({source:{name:"Notes",type:"local"}, instruction:"比较两个版本"}),
  ];
  for (const prompt of prompts) {
    assert.match(prompt,/增量更新未提及.*不可声称更新再次确认/);
    assert.match(prompt,/完整替换/);
    assert.match(prompt,/只保留指定对象和字段/);
  }
});
async function chat(messages:ReturnType<typeof reply>[]) {
  const store=new Store(mkdtempSync(path.join(tmpdir(),"heron-chat-test-")));
  store.updateSettings({demoMode:false});
  store.hasApiKeyForConnection=()=>true;
  store.hasApiKey=()=>true;
  const runtime=new Runtime(store,{autoBackup:false});
  const {agent}=scripted(messages,[tool(()=>result("42"))]);
  Object.assign(runtime,{getChatAgent:()=>agent});
  const events:any[]=[];
  try {
    await runtime.chat("read",e=>events.push(e));
    return {events,last:store.listChat(3).at(-1)};
  } finally {
    runtime.stop();
    store.close();
  }
}
const progress=()=>reply([text("working"),call("read_note",{key:"a"})],{stopReason:"toolUse"});
test("chat persists the final answer without intermediate progress",async()=>{
  const {events,last}=await chat([progress(),reply([text("final")])]);
  assert.equal(last?.text,"final");
  assert.equal(events.at(-1).type,"done");
  assert.equal(events.find(e=>e.type==="replace")?.text,"final");
});
test("chat corrects streamed partial text and retains tools on failure",async()=>{
  const {events,last}=await chat([progress(),reply([text("partial")],{stopReason:"length"})]);
  assert.equal(events.some(e=>e.type==="done"),false);
  assert.equal(events.at(-1).type,"error");
  assert.equal(events.find(e=>e.type==="replace")?.text,last?.text);
  assert.match(last!.text,/未完成/);
  assert.equal(last?.tools?.length,1);
});

test("worker watchdog gives the worker time to flush a long run",()=>{
  assert.equal(workerTimeoutFromEnv({RUN_MAX_RUNTIME_MS:"900000"}),910000);
  assert.equal(workerTimeoutFromEnv({RUN_MAX_RUNTIME_MS:"900000",WORKER_TIMEOUT_MS:"30000"}),30000);
});
test("worker recovers once after a missing finish_task",async()=>{
  const {agent,seen}=scripted([reply([text("draft")]),use("finish_task")],
    [tool(()=>({...result("done"),terminate:true}),"finish_task")],true);
  await agent.prompt("submit");
  assert.equal(seen.length,2);
  assert.match(seen[1].messages.at(-1).content,/finish_task/);
});
test("worker with no terminal submission fails after the reminder",async()=>{
  const {agent,seen}=scripted([reply([text("draft")]),reply([text("draft2")])],[],true);
  await assert.rejects(agent.prompt("submit"),/finish_task/);
  assert.equal(seen.length,2);
});
