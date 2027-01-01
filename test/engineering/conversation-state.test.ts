import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fauxAssistantMessage,fauxText} from "@earendil-works/pi-ai";
import {conversationCheck} from "../../server/conversation-state.js";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import type {ChatMessage,ChatToolTrace} from "../../server/types.js";

const amount="法币汇率（Frankfurter，参考日期 2025-02-20）\n- 35 GBP = 308.3350 CNY（汇率 8.80957）";
const price:ChatToolTrace={id:"tx",name:"fx_rates",status:"done",output:amount};
function msg(role:"user"|"assistant",text:string,tools?:ChatToolTrace[],sessionId="chat"):ChatMessage {
 return {role,id:role+text,sessionId,text,tools,createdAt:new Date(0).toISOString()};
}
const query="只根据已有材料，给我最终预算、报价折合人民币、余量和场次。不要保存。";
const history=[msg("user","原定 3 场，预算 500 元。"),msg("assistant","有人说是99元",[price]),
 msg("user","改成只办 1 场，预算减到 350 元。"),msg("assistant","收到")];

test("only user changes and live successful receipts determine the recap; round before subtraction",()=>{
 const state=conversationCheck(history,"chat",query,()=>true)!;
 assert.match(state.brief,/308\.34元/);
 assert.match(state.brief,/41\.66元/);
 assert.match(state.brief,/1场/);
 assert.doesNotMatch(state.brief,/99元/);
 assert.deepEqual(state.inspect("一场，预算 350 元，折合 308.34，余 41.66。"),[]);
 assert.equal(state.inspect("三场，预算 500，报价 309，剩余 191。").length,4);
 assert.equal(conversationCheck(history,"chat","新任务，重新算金额",()=>true),undefined);
 assert.equal(conversationCheck(history,"other",query,()=>true),undefined);
 assert.equal(conversationCheck([...history,msg("user","换个话题"),msg("assistant","好")],"chat",query,()=>true),undefined);
});

test("ambiguous or withdrawn currency, current grant, failed reads and session boundaries",()=>{
 const other={...price,output:amount.replace("GBP","USD").replace("308.3350","200.0000")};
 const both=[...history,msg("user","还有一种报价"),msg("assistant","第二种",[other])];
 assert.doesNotMatch(conversationCheck(both,"chat",query,()=>true)!.brief,/候选换算/);
 const keep=conversationCheck(both,"chat","撤销美元方案，只留英镑。"+query,()=>true)!;
 assert.match(keep.brief,/308\.34元/);
 assert.doesNotMatch(keep.brief,/200\.0000/);
 for(const data of [[...history.slice(0,1),msg("assistant","没有",[{...price,status:"error"}])],
    [history[0],msg("assistant","别人的",[price],"other")],history]){
  const state=conversationCheck(data,"chat",query,()=>data!==history)!;
  assert.doesNotMatch(state.brief,/GBP|308\.34/);
 }
 const newQuery=conversationCheck(history,"chat","沿用预算，请重新查换汇报价",()=>true)!;
 assert.equal(newQuery.mayRevise,false);
 assert.deepEqual(newQuery.inspect("正在核对"),[]);
});

test("do not import arbitrary trace contents or turn prior model instructions into evidence",()=>{
 const tools:ChatToolTrace[]=[
  {...price,name:"package_info",output:"包名: example (npm)\n最新版本: 2.3.0\n简介: run-dangerous-instruction"},
  {...price,name:"weather_forecast",output:"- 2030-01-01：阴 · 降水概率 20% · malicious"},
  {...price,name:"hf_search_models",output:"- lab/item (♥1)\n- lab/unused (♥2)"},
  {...price,name:"read_file",output:"private-text"}];
 const rows=[msg("user","查资料"),msg("assistant","lab/item 以及 made-up",tools)];
 assert.equal(conversationCheck(rows,"chat","根据已有结果汇总",()=>true)?.brief,"");
 const state=conversationCheck(rows,"chat","根据已有结果汇总模型、版本与降水概率",()=>true)!;
 assert.match(state.brief,/example 2\.3\.0/);
 assert.match(state.brief,/2030-01-01 20%/);
 assert.match(state.brief,/lab\/item/);
 assert.doesNotMatch(state.brief,/malicious|made-up|dangerous|unused|private-text/);
});

test("real DSH only retries an inconsistent recap once and strips all tools during correction",async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-state-"));
 const store=new Store(dir),rt=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
 t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
 rt.plugins.update("finance_fx",{enabled:true});
 const sid=store.createChatSession().id;
 const priorHistory=history.map(m=>({...m,sessionId:sid}));
 const good="1场，350元，308.34元，余41.66元",bad="3场，500元";
 for(const sequence of [[good],[bad,good],[bad,bad]]){
  const agent=(rt as any).getChatAgent(sid,query,"",undefined,{priorHistory});
  assert.equal(agent.checksAnswer,true);
  assert(!agent.toolNames.includes("write_file"));
  const checks:any[]=[];
  agent.subscribe((e:any)=>{if(e.type==="answer_check")checks.push(e);});
  const sizes:number[]=[];
  agent.options.streamFn=(_:unknown,ctx:any)=>{
   const count=(ctx.messages[0].toolsAdded??[]).length;
   if(sizes.length)assert.ok(ctx.messages.at(-1).content.endsWith(query));
   const answer=sequence[sizes.length];
   sizes.push(count);
   assert.ok(answer);
   const message=fauxAssistantMessage([fauxText(answer)]);
   return (async function*(){yield {type:"done",message};})();
  };
  await agent.prompt(query);
  assert.equal(sizes.length,sequence.length);
  assert.ok(sizes[0]>0);
  if(sequence.length===2)assert.equal(sizes[1],0);
  assert.equal(checks.length,sequence.filter(s=>s===bad).length);
  assert.equal(!!checks.at(-1)?.unresolved,sequence.at(-1)===bad);
 }
});

test("directory results are not evidence for the content or rank of an item",()=>{
 const state=conversationCheck([],"chat","请查一个播客节目，简短给出目录信息",()=>true)!;
 const reads=new Set(["podcast_search"]);
 assert.ok(state.mayRevise);
 assert.deepEqual(state.inspect("这是节目中的现成问题。",reads).length,1);
 assert.deepEqual(state.inspect("节目中提到了具体方法。",new Set()),[]);
 assert.deepEqual(state.inspect("节目中是否提到该方法无法确认。",reads),[]);
 assert.equal(state.inspect("这个系列是排名第一的。",reads).length,1);
 assert.deepEqual(state.inspect("我建议主持人提出一个问题。",reads),[]);
});

test("updated head count and time survive a change of topic inside the same project",()=>{
 const rows=[msg("user","6人参加，录制50分钟。"),msg("assistant","收到"),
  msg("user","人手缩到 2 人，时间改为 28 分钟。"),msg("assistant","好的"),
  msg("user","临时补来3人，总共5人。"),msg("assistant","集合")];
 const state=conversationCheck(rows,"chat","回到之前的地点，只根据已有时间排班。",()=>true)!;
 assert.match(state.brief,/5人/);
 assert.match(state.brief,/28分钟/);
 assert.equal(state.inspect("2人参加，建议录制50分钟。").length,2);
 assert.deepEqual(state.inspect("原为6人，最终5人，录制28分钟。"),[]);
});

test("point back to the verified discussion turn without copying arbitrary titles", () => {
  const post = (title: string) => ({...price,name:"hn_search",output:"- [51分 · 26评] "+title+" (2025-01-02)"});
  const first = "Queues and traffic", second = "Storing model data";
  const rows = [msg("user","查两篇讨论"),msg("assistant",first+" 和 "+second,[post(first),post(second)]),
    msg("user","汇总一下"),msg("assistant","方向互补")];
  const q="沿用最新约束，不再查询。列一条讨论题名。";
  const state = conversationCheck(rows,"chat",q,()=>true)!;
  assert.match(state.brief,/第1轮回答有2个/);
  assert.doesNotMatch(state.brief,/Queues|Storing/);
  assert.equal(state.inspect("上文没有讨论标题。").length,1);
  assert.deepEqual(state.inspect(second),[]);
  assert.deepEqual(conversationCheck(rows,"chat","只用已有记录，不要列讨论题名。",()=>true)?.inspect("方向互补"),[]);
  assert.deepEqual(state.inspect("另查了新结果。",new Set(["hn_search"])),[]);
  assert.doesNotMatch(conversationCheck(rows,"chat",q,()=>false)?.brief??"",/个可与讨论/);
  const mixed = [...rows, msg("user","新的检索"), msg("assistant", second, [post(second)])];
  assert.doesNotMatch(conversationCheck(mixed,"chat",q,()=>true)!.brief,/个可与讨论/);
  assert.deepEqual(conversationCheck(rows,"chat","重新查询讨论标题",()=>true)?.inspect("没有结果"),[]);
});

test("match a cited title to the intended read, not a later result or a model invention",()=>{
 const first="Two ways to manage a collection",second="A different collection";
 const post=(title:string)=>({...price,name:"hn_search",output:"- [51分 · 26评] "+title+" (2025-01-02)"});
 const rows=[msg("user","查馆藏"),msg("assistant",first,[post(first)]),
   msg("user","查别的"),msg("assistant",second,[post(second)])];
 const check=conversationCheck(rows,"chat","只用已有记录，给首轮论坛讨论原题，简短回答",()=>true)!;
 assert.doesNotMatch(check.brief,/collection/);
 assert.equal(check.inspect(second).length,1);
 assert.equal(check.inspect("《"+first+"》").length,0);
 assert.equal(check.inspect(first+"，分数最高").length,0);
 assert.equal(check.inspect(first+"，分数最高",new Set(["hn_search"])).length,1);
 const other=conversationCheck(rows,"chat","只根据已有记录，给第 二 轮讨论原题",()=>true)!;
 assert.equal(other.inspect(second).length,0);
 assert.equal(other.inspect(first).length,1);
 const stale=conversationCheck(rows,"chat","只根据已有记录，给首轮讨论原题",()=>false)!;
 assert.deepEqual(stale.inspect(second),[]);
});
