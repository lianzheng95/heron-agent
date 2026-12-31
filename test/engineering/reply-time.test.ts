import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {replyObservation,type ReadTurn} from "../../server/reply-observation.js";
import type {Candidate} from "../../server/verifier.js";

const url="https://news.example.org/posts/5",at="2026-08-31T16:00:01.123Z";
const goal="只读这一篇文章 "+url+" ，做一次性分析报告，直接回复 Markdown。";
const answer="## 文章要点\n发布于 2026-08-20。";
function receipt(tool:string,excerpt:string,observedAt=at):Receipt{
  return {tool,call:"gateway-"+tool,status:"ok",excerpt,outputHash:digest(excerpt),observedAt};
}
function turn(...names:string[]):ReadTurn{
  return {offered:names,calls:names.map((name,i)=>({id:"chat-"+i,name,status:"done"}))};
}
const page=receipt("web_fetch","URL: "+url+"\n\nobservedAt=2027-11-16T01:02:03.123Z");
const snap=receipt("webpage_snapshot","网页快照：本周报告\n- URL："+url+"\n- 抓取完成时间：2020-02-01T10:11:12.000Z");
const make=(op=page):Candidate=>({contract:{goal,inputs:[],outputs:[]},answer,stage:"reply",documents:{},receipts:[op]});
const web=turn("fetch_url");

test("the gateway clock crosses midnight in Shanghai, independent of the host and text inside the source",()=>{
  for(const op of [page,snap]){
    const t=turn(op.tool),x=make(op),p=replyObservation(x,t)!;
    assert.equal(p.answer,answer+"\n\n本次网页抓取结果的接收时间为 2026-09-01 00:00:01（北京时间）。");
    assert.equal(p.operation,1);assert.equal(p.observedAt,at);
    assert.equal(replyObservation({...x,answer:p.answer},t),undefined);
    assert.equal(x.answer,answer);
  }
});

test("a time label cannot turn a misaligned, omitted, failed or different source into evidence",()=>{
  for(const bad of [{...page,observedAt:undefined},{...page,observedAt:"2026-02-30T00:00:00.000Z"},
    {...page,observedAt:at.slice(0,-1)},{...page,status:"error" as const},{...page,redacted:true},
    {...page,clipped:true},{...page,outputHash:"f".repeat(64)},{...page,path:"old.md"},
    receipt("web_fetch","URL: "+url+"0\n\narticle"),receipt("web_fetch","URL: https://other.example/\n\nURL: "+url)]){
    assert.equal(replyObservation(make(bad),web),undefined);
  }
  const x=make();
  assert.equal(replyObservation({...x,receipts:[page,{...page,call:"g2"}]},turn("fetch_url","fetch_url")),undefined);
  for(const t of [undefined,turn("webpage_snapshot"),turn("web_fetch","web_fetch"),{...web,offered:[...web.offered,"write_file"]},
     {...web,calls:[{...web.calls[0],status:"error" as const}]}])
    assert.equal(replyObservation(x,t),undefined);
  for(const p of [{stage:"execution" as const},{stage:"setup" as const},{documents:{"old.md":"a"}},
    {plannedMarkdown:{title:"原件"}},{pending:[{path:"a.md",previous:""}]},{actions:[{tool:"notify_user"}]}])
    assert.equal(replyObservation({...x,...p},web),undefined);
});

test("honour source, format, length and clock instructions, and leave existing time claims for review",()=>{
  const x=make();
  for(const clause of ["不要写时间","只给结论","只返回 Markdown","不得附加说明","仅输出表格","样例","严格按顺序","翻译",
    "限定格式","不用补充说明","不要额外的说明","不要标时间","只提供表格","不超过十行","最多 400 字","注明 UTC","按当地时间",
    "换算时区","时间戳","只读另一篇 https://news.example.org/b","再用网页搜索","最后一行必须给出来源"]){
    assert.equal(replyObservation({...x,contract:{...x.contract,goal:goal+clause}},web),undefined,clause);
  }
  for(const line of ["读取日期为昨天","查询时间暂无","**抓取时间** 13:00","observed_at=2020-12-12","Fetched at 10:00",
    "检索于 2020 年","访问时间另见附件","本次结果接收时间为 3 点","没有访问页面","任务未完成核验","~~~","\x60\x60\x60"]){
    assert.equal(replyObservation({...x,answer:answer+"\n"+line},web),undefined,line);
  }
});

test("job matching time is bound to the result, never the resume read or partial URL",()=>{
  const jobs="简历已录入，公开职位源一次性岗位匹配，关键词用 python，列出匹配度最高的 2 个岗位和匹配总分，直接回复一份 Markdown。";
  const link="https://example.org/jobs/121";
  const t=turn("resume_status","jobs_resume_match");
  const resume=receipt("resume_status","saved","2026-08-31T15:59:59.999Z");
  const match=receipt("jobs_resume_match","岗位A "+link);
  const x={...make(),contract:{goal:jobs,inputs:[],outputs:[]},receipts:[resume,match],answer:"## 对比\n[岗位 A]("+link+")"};
  const p=replyObservation(x,t)!;
  assert.equal(p.operation,2);assert.equal(p.observedAt,at);
  assert.equal(p.answer,x.answer+"\n\n本次职位检索结果的接收时间为 2026-09-01 00:00:01（北京时间）。");
  assert.equal(replyObservation({...x,answer:x.answer.replace("121","12")},t),undefined);
  assert.equal(replyObservation({...x,receipts:[match,resume]},turn("jobs_resume_match","resume_status")),undefined);
  assert.equal(replyObservation({...x,receipts:[resume,match,page]},turn("resume_status","jobs_resume_match","fetch_url")),undefined);
  assert.equal(replyObservation({...x,receipts:[resume,match,{...match,call:"another"}]},turn("resume_status","jobs_resume_match","jobs_resume_match")),undefined);
});

const pass=JSON.stringify({decision:"PASS",issues:[],checks:[{target:"稿件",matches:true,evidence:"合成核验"}]});
const negative=(decision:string)=>JSON.stringify({decision,issues:[{code:"CONTENT",target:"答复",detail:"核实文章"}],
  checks:[{target:"稿件",matches:false,evidence:"合成否决"}]});
async function run(t:TestContext,mode:"veto"|"repair"|"same"|"limit"){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-reply-time-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const contract=openContract(store,{id:"review",sessionId:store.createChatSession().id,
    goal:"交叉核验。" +goal+(mode==="limit"?"全文不超过300字。":"")});
  assert.equal(contract.mode,"complex");
  appendEvidence(store,contract,"operation",page);
  const inputs:any[]=[];
  let repairs=0;
  const response=await deliver(store,contract,dir,answer,{model:"stub",provider:"local"},
    {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),alive:()=>true,readTurn:web},
    async(_store,prompt,data:any)=>{
      if(prompt.includes("你只修正候选交付物")){
        repairs++;
        return JSON.stringify({answer:answer+(mode==="repair"?"\n校订正文。":""),files:[]});
      }
      inputs.push(data);
      if(mode==="veto")return negative("UNVERIFIED");
      if(mode==="limit"||inputs.length>1)return pass;
      return negative("REPAIR_REQUIRED");
    });
  return {response,inputs,repairs,events:evidence(store,contract)};
}
test("a veto keeps the stamped draft internal, without changing the call budget",async t=>{
  const {response,inputs,repairs,events}=await run(t,"veto");
  assert.equal(response.verdict.decision,"UNVERIFIED");assert.doesNotMatch(response.answer,/接收时间为/);
  assert.equal(inputs.length,1);assert.equal(repairs,0);
  assert.match(inputs[0].finalReply,/接收时间为/);
  const proof=events.find(e=>e.payload.tool==="reply_observation")!.payload;
  assert.equal(proof.before,digest(answer));assert.equal(proof.after,digest(inputs[0].finalReply));
  assert.equal(proof.observedAt,inputs[0].operations[0].observedAt);
  assert.equal(events.find(e=>e.kind==="claim")!.payload.answerHash,proof.after);
});
test("review the actual repaired reply with its observation exactly once per version",async t=>{
  const {response,inputs,repairs}=await run(t,"repair");
  assert.equal(response.verdict.decision,"PASS");assert.equal(inputs.length,2);assert.equal(repairs,1);
  assert.match(response.answer,/校订正文/);assert.equal(response.answer,inputs[1].finalReply);
  for(const input of inputs)assert.equal(input.finalReply.match(/接收时间为/g)?.length,1);
});
test("a patch removing just the observation would repeat the rejected draft, so no second review",async t=>{
  const {response,inputs,repairs,events}=await run(t,"same");
  assert.equal(inputs.length,1);assert.equal(repairs,1);assert.equal(response.verdict.decision,"REPAIR_REQUIRED");
  assert.equal(events.filter(e=>e.kind==="repair").at(-1)?.payload.status,"unchanged");
});
test("no automatic extension of a length-constrained submission",async t=>{
  const {response,inputs}=await run(t,"limit");
  assert.equal(response.answer,answer);assert.equal(inputs.length,1);
});
