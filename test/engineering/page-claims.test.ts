import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {PluginService} from "../../server/plugins/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import type {ReadTurn} from "../../server/reply-observation.js";
import type {Candidate} from "../../server/verifier.js";
import {scopePageClaims} from "../../server/page-claims.js";
import {offerForm} from "../../server/offer-form.js";

const url="https://93.184.216.34/example";
const goal="交叉核验。请核实 "+url+" ，活动有什么条件和门槛？只读这一个页面，不要搜别处、不要下单，只做这一次，不要写文件或建监控，直接回复 Markdown。";
const stamp="2026-11-01T00:00:00.000Z";
const excerpt=["网页快照：测试活动","- URL："+url,"- 抓取完成时间："+stamp,"- 提取条件：无关键词，忽略数字：否",
  "- SHA-256 指纹："+"a".repeat(64),"- Dedupe ID：abc","- 仅展示提取文本的前 2000 字，不能据此断言整页没有某项内容。",
  "活动规则","第二步：完成支付后持订单号、截图、实付金额，点此提交信息","活动已结束。"].join("\n");
const receipt:Receipt={tool:"webpage_snapshot",call:"r1",status:"ok",excerpt,parameters:{focused:false},observedAt:stamp,outputHash:digest(excerpt)};
const turn:ReadTurn={offered:["webpage_snapshot"],calls:[{id:"c1",name:"webpage_snapshot",status:"done"}]};
const body="活动已经结束，但页面未说明券是否仍有效。\n页面也没写面料成分。\n本次未下单、未付款。";
const narrowed=body.replaceAll("页面","本次摘录");
const input=(answer=body,r=receipt):Candidate=>({stage:"reply",contract:{goal,inputs:[],outputs:[]},documents:{},answer,receipts:[r]});

test("a single clipped preview narrows the subject, not the items, conditions, numbers or quotes",()=>{
  const quote="按“网页未说明，页面未标明”的原句执行。";
  const rows=[body,quote,"- 页面本身没有提及时间，网页未标明 15 元的用途。","所给快照没写，不能说页面没写。"].join("\n").replaceAll("\n","\r\n");
  const x=input(rows),y=scopePageClaims(x,turn)!;
  assert.equal(y.answer,[narrowed,quote,"- 本次摘录没有提及时间，本次摘录未标明 15 元的用途。","所给快照没写，不能说页面没写。"].join("\n").replaceAll("\n","\r\n"));
  assert.deepEqual(y.lines,[1,2,5]);assert.equal(y.changes,4);
  assert.equal(scopePageClaims(input(y.answer),turn),undefined);
  assert.equal(x.answer,rows);
});

test("unbound, mixed, storage-clipped, complete and link-only receipts cannot trigger a rewrite",()=>{
  const x=input(),s=excerpt.replace(url,url+"/other");
  for(const diff of [{redacted:true},{clipped:true},{parameters:{focused:true}},{pageLimits:[]},{pageLimits:["links"]},
     {outputHash:"b".repeat(64)},{excerpt:s,outputHash:digest(s)},{status:"error"}]){
    assert.equal(scopePageClaims(input(body,{...receipt,...diff} as Receipt),turn),undefined);
  }
  assert.equal(scopePageClaims(x,{...turn,calls:[]}),undefined);
  assert.equal(scopePageClaims({...x,receipts:[receipt,receipt]},turn),undefined);
  assert.equal(scopePageClaims({...x,documents:{"report.md":"example"}},turn),undefined);
  for(const clause of ["逐字转述。","原文照抄。","最多 30 字。","只列结论。"])
    assert.equal(scopePageClaims({...x,contract:{...x.contract,goal:goal+clause}},turn),undefined);
});

test("quoted, conditional, technical, tabular and interrogative statements are untouched",()=>{
  for(const text of ["页面未写入数据库。","页面未提供退款服务。","“原句，页面未注明。”","页面未注明吗？","如果找不到，网页未说明也没关系。",
    "假设页面没写日期。","| 页面未说明 | 详情 |","> 页面未说明。","~~~\n网页没写\n~~~","页面未标明[价格](https://example.org)。",
    "页面未说明。\n".repeat(13),"摘录未说明。"])
    assert.equal(scopePageClaims(input(text),turn),undefined,text);
});

test("response clipping alone blocks form expansion even if the text warning is absent",()=>{
  const answer="## 活动规则\n| 条件 | 说明 |\n|---|---|\n| 时间 | 活动期间须支付并填写表单 |";
  const x={...input(answer),actions:[{tool:"chat_read_scope",operations:1,offered:turn.offered}]};
  assert.ok(offerForm(x,turn));
  assert.equal(offerForm({...x,receipts:[{...receipt,pageLimits:["response"]}]},turn),undefined);
});

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-preview-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,store};
}
test("both gateway readers retain true clipping metadata through independent review",async t=>{
  const {dir,store}=setup(t),plugins=new PluginService(store,BUILTIN_PLUGINS);
  const old=globalThis.fetch;t.after(()=>{globalThis.fetch=old;});
  globalThis.fetch=async()=>new Response("<p>"+"合成展示文字。".repeat(2000)+"</p><p>券的有效期为一天。</p>");
  for(const tool of ["web_fetch","webpage_snapshot"]){
    plugins.update(plugins.toolOwner(tool)!.id,{enabled:true});
    const c=openContract(store,{id:tool,sessionId:store.createChatSession().id,goal});
    const result=await executeTool(store,{contract:c,allowedTools:[tool],plugins,workspaceDir:dir},tool,{url});
    assert.equal(result.isError,false);
    const row=evidence(store,c).find(e=>e.kind==="operation")!.payload as Receipt;
    assert.deepEqual(row.pageLimits,["text"]);assert.equal(row.clipped,false);
    assert.ok(!row.excerpt!.includes("有效期为一天"));
    const readTurn={offered:[tool],calls:[{id:"c",name:tool,status:"done" as const}]};
    const inputs:any[]=[];
    const out=await deliver(store,c,dir,body,{model:"stub",provider:"local"},{inputTokens:0,outputTokens:0,costUsd:0},
      {started:Date.now(),alive:()=>true,readTurn},async(_s,_p,data:any)=>{
        inputs.push(data);
        return JSON.stringify({decision:"PASS",issues:[],checks:[{target:"答复",matches:true,evidence:"模拟验收"}]});
      });
    assert.equal(inputs.length,1);assert.equal(inputs[0].operations[0].clipped,true);
    assert.equal(inputs[0].operations[0].excerpt,row.excerpt);
    assert.equal(out.answer,narrowed,tool);
    assert.equal(inputs[0].finalReply,out.answer);
    const actions=evidence(store,c).filter(e=>e.kind==="action"&&e.payload.tool==="page_claims");
    assert.equal(actions.length,1);assert.equal(actions[0].payload.after,digest(out.answer));
  }
});

test("a veto or a repair restoring the same rejected proposal cannot publish it or spend another review",async t=>{
  const {dir,store}=setup(t);
  for(const repair of [false,true]){
    const c=openContract(store,{id:"test-"+repair,sessionId:store.createChatSession().id,goal});
    appendEvidence(store,c,"operation",receipt);
    let reviews=0,repairs=0;
    const output=await deliver(store,c,dir,body,{model:"stub",provider:"local"},{inputTokens:0,outputTokens:0,costUsd:0},
      {started:Date.now(),alive:()=>true,readTurn:turn},async(_s,p,data:any)=>{
        if(p.startsWith("你只修正候选交付物")){repairs++;return JSON.stringify({answer:body});}
        reviews++;assert.equal(data.finalReply,narrowed);
        return JSON.stringify({decision:repair?"REPAIR_REQUIRED":"UNVERIFIED",issues:[{target:"答复",code:"DETAIL",detail:"需核对价格"}],
          checks:[{target:"答复",matches:false,evidence:"缺少依据"}]});
      });
    assert.notEqual(output.verdict.decision,"PASS");assert.ok(!output.answer.includes("本次摘录"));
    assert.equal(reviews,1);assert.equal(repairs,+repair);
  }
});
