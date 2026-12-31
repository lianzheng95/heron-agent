import assert from "node:assert/strict";
import test from "node:test";
import {PaperQueue,PaperTurn} from "../../server/scholar-requests.js";

import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {openContract,evidence} from "../../server/quality.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const denied="arXiv HTTP 429，已暂停进一步检索";
const miss=()=>undefined;
test("a follow-up after first-page throttling waits for the queue, without adding a call",async()=>{
  let now=0;
  const calls:number[]=[],waits:number[]=[];
  const queue=new PaperQueue(()=>now,async ms=>{now+=ms;});
  const turn=new PaperTurn(()=>115_000-now,()=>true,async ms=>{waits.push(ms);now+=ms;});
  const signal=new AbortController().signal;
  const read=async()=>{
    calls.push(now);
    if(calls.length===1){queue.throttle(null);return {body:denied,error:true};}
    return {body:"paper"};
  };
  const first=await queue.run("q",read,miss);
  turn.observe(!!first.error,first.body);
  assert.deepEqual(calls,[0]);
  now+=2100;
  await turn.defer(queue.cooldownMs(),signal);
  const next=await queue.run("q2",read,miss);
  assert.equal(next.body,"paper");
  assert.deepEqual(calls,[0,60_000]);
  assert.deepEqual(waits,[57_900]);
  queue.throttle(null);
  turn.observe(true,denied);
  await turn.defer(queue.cooldownMs(),signal);
  assert.match((await queue.run("q3",read,miss)).body,/本次未联网/);
  assert.equal(calls.length,2);
});

test("a change in provider cooldown never permits an early connection",async()=>{
  let now=0;
  const queue=new PaperQueue(()=>now,async ms=>{now+=ms;});
  queue.throttle(null);
  const turn=new PaperTurn(()=>110_000,()=>true,async ms=>{now+=ms;queue.throttle("90");});
  turn.observe(true,denied);
  await turn.defer(queue.cooldownMs(),new AbortController().signal);
  const skipped=await queue.run("q",async()=>assert.fail("unexpected request"),miss);
  assert.match(skipped.body,/90 秒，本次未联网/);
});

test("do not stall unrelated chats, cache hits, previously successful searches or short budgets",async()=>{
  const skip=async()=>assert.fail("unexpected wait"),signal=new AbortController().signal;
  const a=new PaperTurn(()=>120_000,()=>true,skip);
  await a.defer(60000,signal);
  a.observe(true,"arXiv HTTP 503");
  await a.defer(60000,signal);
  a.observe(true,denied);
  await a.defer(0,signal);
  await a.defer(60001,signal);
  a.observe(false,"paper");
  await a.defer(60000,signal);
  const b=new PaperTurn(()=>84999,()=>true,skip);
  b.observe(true,denied);
  await b.defer(60000,signal);
});

test("cancellation, permission revocation and exhausted time during cooldown prevent a follow-up",async()=>{
  for(const phase of ["before","during","access","expired"]){
    const c=new AbortController();
    let active=true,remaining=115_000,waits=0;
    if(phase==="before")c.abort();
    const turn=new PaperTurn(()=>remaining,()=>active,async()=>{
      waits++;
      if(phase==="during")c.abort();
      if(phase==="access")active=false;
      if(phase==="expired")remaining=12;
    });
    turn.observe(true,denied);
    await assert.rejects(turn.defer(60000,c.signal),/aborted|未联网/);
    assert.equal(waits,phase==="before"?0:1);
  }
});

test("chat tool respects cooldown and cancellation before returning through the authorized paper gateway",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"paper-recovery-"));
  const store=new Store(root),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{rt.stop();store.close();fs.rmSync(root,{recursive:true,force:true});});
  rt.plugins.update("arxiv",{enabled:true});
  const service=new WorkbenchService(store);
  const sessionId=service.create({scenarioId:"teaching"}).chatSessionId;
  const goal="请检索 arXiv 论文，输出 Markdown";
  const make=(id:string)=>{
    const contract=openContract(store,{id,sessionId,goal});
    const agent=(rt as any).getChatAgent(sessionId,goal,"",undefined,{contract,workspaceDir:root});
    const tool=agent.options.initialState.tools.find((x:any)=>x.name==="arxiv_search");
    assert.ok(tool);
    return {contract,read:(signal:AbortSignal)=>tool.execute(id,{query:"all:test-"+id},signal)};
  };
  const xml="<feed><entry><id>https://arxiv.org/abs/2601.00001v1</id><title>Testing cooldown</title>"+
    "<published>2026-01-01T10:00:00Z</published><summary>Evidence.</summary></entry></feed>";
  const requests:number[]=[];
  const statuses=[429,200,429,429];
  t.mock.method(globalThis,"fetch",async(url:string)=>{
    assert.equal(new URL(url).hostname,"export.arxiv.org");
    requests.push(Date.now());
    const status=statuses.shift();
    assert.ok(status);
    return new Response(status===200?xml:null,{status,headers:{"Retry-After":"60"}});
  });
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  const signal=new AbortController().signal;
  const turn=make("recover");
  const first=await turn.read(signal);
  assert.match(first.content[0].text,/HTTP 429/);
  const pending=turn.read(signal);
  t.mock.timers.tick(59_999);
  assert.equal(requests.length,1);
  t.mock.timers.tick(1);
  const second=await pending;
  assert.match(second.content[0].text,/Testing cooldown/);
  assert.equal(requests[1]-requests[0],60000);
  assert.deepEqual(evidence(store,turn.contract).filter(e=>e.kind==="operation").map(e=>e.payload.status),["error","ok"]);
  t.mock.timers.tick(4000);
  const cancelled=make("cancel");
  const controller=new AbortController();
  assert.match((await cancelled.read(controller.signal)).content[0].text,/HTTP 429/);
  const attempt=cancelled.read(controller.signal);
  controller.abort();
  t.mock.timers.tick(60_000);
  await assert.rejects(attempt,/aborted/);
  assert.equal(requests.length,3);
  const revoked=make("revoked");
  assert.match((await revoked.read(signal)).content[0].text,/HTTP 429/);
  const blocked=revoked.read(signal);
  rt.plugins.update("arxiv",{enabled:false});
  t.mock.timers.tick(60_000);
  await assert.rejects(blocked,/失效/);
  assert.equal(requests.length,4);
});
