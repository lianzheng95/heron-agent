import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {cnyPolicy as price, peakCost, SpendLedger, ledgerFile, metered,requestPolicy,limitCompletion} from "../../server/test-spend.js";
import {workerEnv} from "../../server/worker-env.js";
import {getModels,resolveModel} from "../../server/pi.js";
import {streamSimple} from "@earendil-works/pi-ai/api/openai-completions";
const sample={input:20000,cacheRead:16000,cacheWrite:1000,output:3000,totalTokens:40000};
test("bounded mode enforces one completion at the wire and never discounts existing holds",async()=>{
  const env=process.env,old=env.HERON_TEST_OUTPUT_LIMIT,original=globalThis.fetch;
  const ledger=new SpendLedger(":memory:",8);
  try{
    delete env.HERON_TEST_OUTPUT_LIMIT;
    assert.equal(requestPolicy().hold,price.hold);
    ledger.reserve("old");
    env.HERON_TEST_OUTPUT_LIMIT="1";
    assert.throws(()=>requestPolicy());
    env.HERON_TEST_OUTPUT_LIMIT="32768";
    const p=requestPolicy();
    assert.equal(p.hold,240000000);
    assert(p.hold>=1048576*price.miss+32768*price.output);
    const bind=(data:object)=>JSON.parse(limitCompletion(JSON.stringify({model:price.model,...data})));
    assert.equal(bind({}).max_tokens,32768);
    assert.equal(bind({max_tokens:70000,max_completion_tokens:20}).max_tokens,20);
    assert.equal(bind({max_tokens:70000}).max_tokens,32768);
    for(const data of [{n:2},{max_tokens:0},{max_tokens:2.5},{model:"other"},{tools:[{type:"web_search"}]}])assert.throws(()=>bind(data));
    const worker={HERON_TEST_CNY_LEDGER:"test-budget",HERON_TEST_OUTPUT_LIMIT:"32768"};
    assert.equal(workerEnv("deepseek",worker).HERON_TEST_OUTPUT_LIMIT,"32768");
    assert.equal(workerEnv("openai",worker).HERON_TEST_OUTPUT_LIMIT,undefined);
    assert.throws(()=>ledger.reserve("unbounded"),/预算/);
    const model=resolveModel(getModels(),"deepseek","deepseek-flash") as any;
    let wire:any;
    globalThis.fetch=async(_url,init)=>{wire=JSON.parse(String(init?.body));throw Error("interrupted")};
    const send=metered(streamSimple,ledger,"test");
    const call=()=>send(model,{messages:[{role:"user",content:"test",timestamp:0}]},{apiKey:"fixture",maxTokens:100000}).result();
    assert.equal((await call()).stopReason,"error");
    assert.equal(wire.max_tokens,32768);
    assert.equal(wire.max_completion_tokens,undefined);
    assert.equal(ledger.summary().all!.held,2);
    assert.equal(ledger.summary().all!.committed,price.hold+p.hold);
    assert.throws(()=>call(),/预算/);
  }finally{
    if(old===undefined)delete env.HERON_TEST_OUTPUT_LIMIT;else env.HERON_TEST_OUTPUT_LIMIT=old;
    globalThis.fetch=original;ledger.close();
  }
});
test("peak price includes cache misses, writes, hits and completion tokens",()=>{
  assert.equal(peakCost(sample),6664000);
  assert.equal(peakCost({...sample,totalTokens:39999}),undefined);
  assert.equal(peakCost({...sample,input:-1}),undefined);
  assert.equal(peakCost({...sample,cacheRead:NaN}),undefined);
  assert.ok(price.hold>1024*1024*price.miss+384*1024*price.output);
  assert.throws(()=>ledgerFile("../wallet"));
});
test("reservations span processes and restarts, unknown charges never silently free budget",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-spend-"));
  const file=path.join(dir,"b.db");
  const first=new SpendLedger(file,11),second=new SpendLedger(file);
  try{
    const a=first.reserve("entry"),b=second.reserve("worker");
    assert.throws(()=>second.reserve("review"),/预算/);
    assert.equal(first.settle(a,200,sample),true);
    assert.equal(first.settle(a,200,sample),false);
    assert.equal(second.settle(b,200),false);
    assert.equal(second.settle(b,undefined),false);
    const c=first.reserve("review");
    assert.equal(second.settle(c,429),true);
    assert.equal(second.settle(b,200,{...sample,output:0}),false);
    assert.throws(()=>new SpendLedger(file,95));
  }finally{first.close();second.close();}
  const again=new SpendLedger(file);
  try{
    assert.equal(again.summary().all!.committed,price.hold+peakCost(sample)!);
    again.reserve("next");
    assert.throws(()=>again.reserve("entry"),/预算/);
  }finally{again.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test("freeze expansion across open workers and restarts without losing usage or reopening closed stages",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-freeze-"));
  const file=path.join(dir,"b.db");
  const owner=new SpendLedger(file,40),worker=new SpendLedger(file);
  try{
    owner.assertNewBatch();
    const pending=worker.reserve("resident-worker");
    const ended=owner.reserve("pilot");
    assert.throws(()=>owner.finishOnly(["unplanned"]),/仅可保留/);
    owner.finishOnly(["resident-worker"]);
    assert.throws(()=>worker.assertNewBatch(),/收尾/);
    assert.throws(()=>worker.reserve("pilot"),/停止新增/);
    assert.throws(()=>owner.reserve("other"),/停止新增/);
    assert.equal(worker.settle(ended,200,sample),true);
    const last=worker.reserve("resident-worker");
    assert.throws(()=>owner.finishOnly(["pilot"]),/仅可保留/);
    assert.deepEqual(owner.finishStages(),["resident-worker"]);
    owner.finishOnly([]);
    const restarted=new SpendLedger(file);
    try {
      assert.throws(()=>restarted.assertNewBatch(),/收尾/);
      assert.throws(()=>worker.reserve("resident-worker"),/停止新增/);
      assert.throws(()=>restarted.finishOnly(["resident-worker"]),/仅可保留/);
      assert.equal(worker.settle(pending,200,sample),true);
      assert.equal(worker.settle(last,200,sample),true);
      assert.equal(restarted.summary().all!.measured,3*peakCost(sample)!);
      assert.equal(restarted.summary().all!.requests,3);
    }finally{restarted.close();}
  }finally{owner.close();worker.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test("only the target worker inherits the shared ledger and unsupported models fail closed",()=>{
  const env={HERON_TEST_CNY_LEDGER:"test-budget",HERON_TEST_CNY_STAGE:"check"};
  assert.equal(workerEnv("deepseek",env).HERON_TEST_CNY_STAGE,"check-worker");
  assert.equal(workerEnv("openai",env).HERON_TEST_CNY_LEDGER,undefined);
  const l=new SpendLedger(":memory:",5);
  try{
    const send=metered(streamSimple,l,"test");
    const model=resolveModel(getModels(),"deepseek","deepseek-flash") as any;
    assert.throws(()=>send({...model,id:"deepseek-v4-pro"},{messages:[]}),/模型/);
    assert.throws(()=>send(model,{messages:[]}),/预算/);
    assert.equal(l.summary().all!.requests,0);
  }finally{l.close();}
});
test("the real streaming adapter uses the metered transport once per call and settles on completed usage",async t=>{
  const l=new SpendLedger(":memory:",11);
  const model=resolveModel(getModels(),"deepseek","deepseek-flash") as any;
  const original=globalThis.fetch;
  let count=0;
  try {
    globalThis.fetch=async (_input,init)=>{
      assert.equal(init?.redirect,"error");
      count++;
      if(count===2)return new Response("{}",{status:429});
      const chunk={id:"fixture",model:model.id,object:"chat.completion.chunk",created:0,
        choices:[{index:0,delta:{role:"assistant",content:"ok"},finish_reason:"stop"}],
        usage:{prompt_tokens:20,prompt_cache_hit_tokens:8,completion_tokens:2,total_tokens:22}};
      return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
    };
    const send=metered(streamSimple,l,"test");
    const call=()=>send(model,{messages:[{role:"user",content:"test",timestamp:0}]},{apiKey:"fixture"}).result();
    assert.equal((await call()).stopReason,"stop");
    assert.equal(l.summary().all!.measured,12*200+8*4+2*800);
    assert.equal((await call()).stopReason,"error");
    assert.equal(count,2);
    assert.equal(l.summary().all!.rejected,1);
    assert.equal(l.summary().all!.held,0);
  } finally { globalThis.fetch=original;l.close(); }
});
