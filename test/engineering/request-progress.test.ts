import assert from "node:assert/strict";
import test from "node:test";
import {channel} from "node:diagnostics_channel";
import {setTimeout as delay} from "node:timers/promises";
import {fauxAssistantMessage, fauxText, fauxProvider} from "@earendil-works/pi-ai";
import {RunBudget, budgetFromEnv} from "../../server/budget.js";
import {HeronAgent} from "../../server/harness.js";
import {Admission, admissionPolicy} from "../../server/model-admission.js";
import {withToolProgress} from "../../server/tool-progress.js";

test("waiting for busy model slots survives 100 seconds and leaves a full request window", async t=>{
  let now=1000;
  t.mock.method(Date,"now",()=>now);
  const queue=new Admission(":memory:");
  t.after(()=>queue.close());
  const slots=Array.from({length:admissionPolicy.maxActive},(_,n)=>String(n));
  for(const id of slots)assert.ok(queue.take(id));
  const budget=new RunBudget(budgetFromEnv({}));
  const lease=await queue.acquire(undefined,undefined,undefined,()=>{
    now+=45_000;
    budget.progress();
    for(const id of slots)assert.ok(queue.renew(id));
    if(now>120_000)queue.release(slots[0]);
  });
  try{
    assert.equal(lease.waitMs,135_000);
    assert.equal(budget.remainingMs(),budget.limits.maxRuntimeMs);
  }finally{lease.release();}
});

test("separate gateway requests keep only their own worker active, with no whole-tool deadline", async t=>{
  let now=1;
  t.mock.method(Date,"now",()=>now);
  const busy=new RunBudget(budgetFromEnv({}));
  const stalled=new RunBudget(budgetFromEnv({}));
  const capped=new RunBudget(budgetFromEnv({RUN_MAX_RUNTIME_MS:"30000"}));
  const request=channel("undici:request:create");
  await withToolProgress(()=>stalled.progress(),()=>withToolProgress(()=>{
    busy.progress();
    capped.progress();
  },async()=>{
    for(let n=0;n<12;n++){
      now+=14_000;
      await Promise.resolve();
      request.publish({});
    }
  }));
  assert.equal(busy.exhausted,null);
  assert.equal(stalled.exhausted,"time");
  assert.equal(capped.exhausted,"time");
  now+=busy.limits.maxRuntimeMs;
  assert.equal(busy.exhausted,"time");
});

test("model callbacks report real stream deltas while each provider request still times out",async()=>{
  for(const stall of [false,true]){
    let progress=0,expired=false;
    const agent=new HeronAgent({
      initialState:{systemPrompt:"fixture",model:fauxProvider().getModel(),tools:[]},
      requestTimeoutMs:stall?10:5000,onModelProgress:()=>progress++,
      streamFn:((_:unknown,_ctx:unknown,options:{signal:AbortSignal})=>(async function*(){
        yield {type:"thinking_delta",delta:"working"};
        yield {type:"text_delta",delta:""};
        yield {type:"toolcall_delta",delta:"{}"};
        yield {type:"text_delta",delta:"answer"};
        if(stall){
          await delay(30);
          expired=options.signal.aborted;
        }
        yield {type:"done",message:fauxAssistantMessage([fauxText("answer")])};
      })()) as any,
    });
    if(stall)await assert.rejects(agent.prompt("go"));
    else await agent.prompt("go");
    assert.equal(expired,stall);
    assert.equal(progress,4);
  }
});
