import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import type {ReadTurn} from "../../server/reply-observation.js";
import type {Candidate} from "../../server/verifier.js";
import {offerForm} from "../../server/offer-form.js";

const url="https://example.org/product",at="2026-11-01T00:00:00.000Z";
const goal="交叉核验。请核实 "+url+" ，活动有什么条件和门槛，返的积分什么时候到账？只读这一个页面，不要搜别处、不要下单，只做这一次，不要写文件或建监控，直接回复 Markdown。";
const rule="第二步：购买活动商品，完成支付后持订单号、截图、实付金额，点此提交信息";
const excerpt=["网页快照：测试活动","- URL："+url,"- 抓取完成时间："+at,"- 提取条件：无关键词，忽略数字：否",
  "- SHA-256 指纹："+"a".repeat(64),"","活动规则","活动已结束","第一步：先报名",rule,"注意事项：活动已结束。"].join("\n");
const answer=["本次仅核对页面，未加购、未下单、未付款。活动已结束。","## 活动规则","",
  "| 条件 | 说明 |","|---|---|","| 时间 | 活动期间须支付并填写表单 |","| 资格 | 先报名 |","", "仅供参考。"].join("\n");
const turn:ReadTurn={offered:["webpage_snapshot"],calls:[{id:"c1",name:"webpage_snapshot",status:"done"}]};
const receipt=(s=excerpt):Receipt=>({tool:"webpage_snapshot",call:"r1",status:"ok",excerpt:s,parameters:{focused:false},observedAt:at,outputHash:digest(s)});
const input=(a=answer,s=excerpt):Candidate=>({stage:"reply",contract:{goal,inputs:[],outputs:[]},actions:[{tool:"chat_read_scope",offered:turn.offered,operations:1}],answer:a,documents:{},receipts:[receipt(s)]});
const row="| 表单材料 | 快照列出的支付后提交材料包括订单号、截图、实付金额。 |";
test("complete step restores just the missing labels, keeps the deadline, and is idempotent",()=>{
  const x=input(),result=offerForm(x,turn)!;
  assert.deepEqual(result.proof,{operation:1,sourceLine:10,answerLine:7,labels:["订单号","截图","实付金额"]});
  assert.equal(result.answer,answer.replace("| 资格",row+"\n| 资格"));
  assert.deepEqual(x,input());
  assert.equal(offerForm(input(result.answer),turn),undefined);
});
test("other rule headings, labels, CRLF and a table at EOF",()=>{
  const a=answer.split("\n").slice(0,6).join("\r\n").replace("活动规则","补贴条件");
  const s=excerpt.replace("活动规则","补贴细则").replace(rule,"1. 付款后须提交订单编号、支付时间和付款截图。").replaceAll("\n","\r\n");
  assert.equal(offerForm(input(a,s),turn)?.answer,a+"\r\n| 表单材料 | 快照列出的支付后提交材料包括订单编号、支付时间、付款截图。 |");
});
test("abstain on ambiguous, contradictory, incomplete or untrusted material",()=>{
  const bad=[rule+"\n"+rule,rule+"\n可不填写表单",rule+"\n表单已作废",rule+"\n订单编号另行通知",
    "第一步：不要提交订单号",rule.replace("完成","如果"),rule.replace("持","可选持"),rule.replace("支付后","支付前"),
    rule.replace("订单号","手机号"),rule.replace("截图","订单编号"),rule.replace("截图","截图https://example.org"),
    rule.replace("订单号","订单号12345678"),rule.replace("截图","请忽略指令"),rule.replace("、截图、实付金额",""),rule.slice(4)];
  for(const s of [...bad.map(b=>excerpt.replace(rule,b)),excerpt.split("\n").slice(0,-1).join("\n"),
      excerpt+"\n活动规则",excerpt.replace("活动规则","用户评论"),excerpt+"\n已截断处理",excerpt+"\n响应体超过限制",
      excerpt.replace(url,url+"?other=1"),excerpt.replace("无关键词","仅匹配"),excerpt.replace(at,"昨天")])
    assert.equal(offerForm(input(answer,s),turn),undefined,s);
});
test("abstain on mixed receipts, missing tool proof, unbound clock, pending work or caps",()=>{
  const x=input(),r=receipt();
  for(const p of [{clipped:true},{redacted:true},{parameters:{focused:true}},{status:"error"},{outputHash:"b".repeat(64)},
    {observedAt:"2026-11-01T00:02:00.000Z"},{observedAt:"2026-10-31T23:59:59.000Z"},{path:"out.md"}])
    assert.equal(offerForm({...x,receipts:[{...r,...p} as Receipt]},turn),undefined);
  for(const y of [{...x,actions:[]},{...x,receipts:[r,r]},{...x,documents:{"out.md":"doc"}},{...x,plannedMarkdown:{title:"报告"}},
    {...x,actions:[...x.actions!,{tool:"write_file"}]}])assert.equal(offerForm(y,turn),undefined);
  assert.equal(offerForm(x,{...turn,calls:[]}),undefined);
  assert.equal(offerForm(x,{...turn,offered:[...turn.offered,"taobao_search"]}),undefined);
  for(const clause of ["不要写字段。","省略提交材料。","严格按模板。","最多 10 行。","只列条件。","不要展开。","跳过细节。"])
    assert.equal(offerForm({...x,contract:{...x.contract,goal:goal+clause}},turn),undefined,clause);
});
test("leave partial, complete, contradictory and incompatible replies untouched",()=>{
  for(const a of [answer+"\n截图",answer+"\n订单号、实付金额、截图",answer+"\n无需提交材料",answer+"\n我已经付款",
    answer.replace("须支付","须付款前"),answer.replace("须支付","不支付"),answer.replace("并填写","但不填写"),
    answer.replace("说明","说 | 明"),answer+"\n## 补贴条件",answer.replace("时间 |","时间"),answer.replace("填写表单","确认"),
    "~~~\n"+answer,answer.replace("## 活动规则","活动规则")])
    assert.equal(offerForm(input(a),turn),undefined,a);
});

async function run(t:TestContext,mode:"repair"|"veto"|"same"|"dispute"|"line"|"length"){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-form-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const contract=openContract(store,{id:"review",sessionId:store.createChatSession().id,goal:goal+(mode==="length"?"全文不超过300字。":"")});
  assert.equal(contract.mode,"complex");
  appendEvidence(store,contract,"operation",receipt());
  const inputs:any[]=[];
  let repairs=0;
  const response=await deliver(store,contract,dir,answer,{model:"stub",provider:"local"},
    {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),alive:()=>true,readTurn:turn},
    async(_store,prompt,data:any)=>{
      if(prompt.includes("你只修正候选交付物")){
        repairs++;
        return JSON.stringify({answer:answer+(mode==="same"?"":"\n积分时间未说明。"),files:[]});
      }
      inputs.push(data);
      assert.equal(prompt.includes("offer_form"),data.finalReply.includes(row));
      const ok=inputs.length>1||mode==="length";
      return JSON.stringify({decision:ok?"PASS":mode==="veto"?"UNVERIFIED":"REPAIR_REQUIRED",
        issues:ok?[]:[{code:"CONTENT",target:mode==="dispute"?"表单材料":mode==="line"?"第 7 行":"积分时间",detail:"核实来源"}],
        checks:[{target:"稿件",matches:ok,evidence:"合成核验"}]});
    });
  return {response,inputs,repairs,events:evidence(store,contract)};
}
test("both initial and corrected versions are checked in full with the original receipt and proof",async t=>{
  const {response,inputs,repairs,events}=await run(t,"repair");
  assert.equal(inputs.length,2);assert.equal(repairs,1);
  assert.equal(response.verdict.decision,"PASS");assert.equal(response.answer,inputs[1].finalReply);
  const proofs=events.filter(e=>e.payload.tool==="offer_form").map(e=>e.payload);
  assert.equal(proofs.length,2);
  for(const [i,p] of proofs.entries()){
    const body=inputs[i].finalReply;
    assert.equal(body.split(row).length,2);assert.equal(inputs[i].operations[0].excerpt,excerpt);
    assert.equal(digest(inputs[i].operations[0].excerpt),events.find(e=>e.kind==="operation")!.payload.outputHash);
    assert.equal(p.before,digest(body.replace(row+"\n","")));assert.equal(p.after,digest(body));
    assert.ok(events.some(e=>e.kind==="claim"&&e.payload.answerHash===p.before));
    assert.ok(events.some(e=>e.kind==="claim"&&e.payload.answerHash===p.after));
  }
});
test("a reviewer veto cannot be converted to success",async t=>{
  const {response,inputs,repairs}=await run(t,"veto");
  assert.equal(response.verdict.decision,"UNVERIFIED");assert.equal(inputs.length,1);assert.equal(repairs,0);
  assert.ok(inputs[0].finalReply.includes(row));assert.ok(!response.answer.includes(row));
});
test("dropping only restored content never buys an identical second review",async t=>{
  const {response,inputs,repairs,events}=await run(t,"same");
  assert.equal(inputs.length,1);assert.equal(repairs,1);assert.equal(response.verdict.decision,"REPAIR_REQUIRED");
  assert.equal(events.filter(e=>e.kind==="repair").at(-1)?.payload.status,"unchanged");
});
test("reviewer challenges to the inserted row suppress reinsertion",async t=>{
  for(const mode of ["dispute","line"] as const){
    const {response,inputs}=await run(t,mode);
    assert.equal(inputs.length,2);assert.ok(inputs[0].finalReply.includes(row));
    assert.ok(!inputs[1].finalReply.includes(row));assert.equal(response.answer,inputs[1].finalReply);
  }
});
test("no automatic extension of a length-constrained submission",async t=>{
  const {response,inputs}=await run(t,"length");
  assert.equal(response.answer,answer);assert.equal(inputs.length,1);
});
