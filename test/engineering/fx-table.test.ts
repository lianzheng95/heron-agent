import assert from "node:assert/strict";
import {test} from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {type Candidate} from "../../server/verifier.js";
import {appendEvidence,digest,evidence,openContract,parseContract,type Receipt} from "../../server/quality.js";
import {quoteDisplay,quoteCents} from "../../server/plugins/quote-numbers.js";
import {fxTable} from "../../server/fx-table.js";
import {deliver} from "../../server/delivery.js";

const goal="合同金额 24,000 欧元，请按当前 EUR/CNY 汇率折算，做 ±4% 敏感性分析，若人民币升值 4% 会减少多少？只回复 Markdown。";
const receiptText="法币汇率（Frankfurter，参考日期 2025-04-01）\n- 1 EUR = 7.123 CNY（汇率 7.123）";
function op(excerpt=receiptText):Receipt{
  return {tool:"fx_rates",status:"ok",call:"fixture",excerpt,outputHash:digest(excerpt),
    parameters:{base:"EUR",symbols:"CNY"},observedAt:"2025-04-01T10:22:33.000Z"};
}
// 7.123 x 1.04 = 7.40792, 7.123 x .96 = 6.83808.
// Both rates are rounded to three places and drift by 1.92 at 24,000.
const table=[
  "| 汇率变化 | EUR/CNY | 人民币总额（元） | 较基准变动额 | 变化幅度 |",
  "|---|---:|---:|---:|---:|",
  "| +4% | 7.408 | 177,790.08 | +6,838.08 | +4% |",
  "| 基准 | 7.123 | 170,952.00 | 0.00 | 0.00% |",
  "| −4% | 6.838 | 164,113.92 | −6,838.08 | −4% |",
].join("\n");
const rounding="按表中显示汇率回算会产生几分钱差异。";
const explanation="## 人民币升值 4% 的影响\n人民币升值 4% 时，按 7.123 / 1.04 计算。总额 164,376.92 元，减少 6,575.08 元（3.85%）。";
const candidate=(body=rounding):Candidate=>({stage:"reply",answer:table+"\n\n"+body,contract:parseContract(goal),receipts:[op()],documents:{}});
test("integer rounding handles exact half cents, fractional moves, signed rates and very small units",()=>{
  assert.equal(quoteCents(100.50,0.01),101n);
  assert.equal(quoteCents(1e-7,1e6),10n);
  assert.equal(quoteCents(7.123,24000),17095200n);
  assert.equal(quoteDisplay(1,0.5,2).rate,"1.01");
  assert.equal(quoteDisplay(0.000001,2.5,9).rate,"0.000001025");
  assert.deepEqual(quoteDisplay(7.123,-4,4),{rate:"6.8381",divisor:"1.04",inverseRate:"6.8490",inverseChange:"3.85"});
  assert.equal(quoteDisplay(100,10,3).divisor,"1.1");
  for(const places of [-1,2.5,13])assert.throws(()=>quoteDisplay(1,2,places));
});
test("only an independently reproduced whole-unit discrepancy can replace a cents assertion",()=>{
  const a=candidate(),p=fxTable(a);
  assert.ok(p);assert.deepEqual(p.edits,[{line:7,kind:"rounding"}]);
  assert.equal(p.source,a.receipts[0].outputHash);assert.equal(p.operation,1);
  assert.ok(p.answer.startsWith(table+"\n\n"));
  assert.match(p.answer,/1\.92 元/);
  assert.equal(fxTable({...a,answer:p.answer}),undefined);
  const precise=a.answer.replace("7.408","7.40792").replace("6.838","6.83808");
  assert.equal(fxTable({...a,answer:precise}),undefined);
  assert.equal(fxTable({...a,answer:a.answer.replace("7.408","7.40792")}),undefined);
  const crlf=fxTable({...a,answer:a.answer.replaceAll("\n","\r\n")});
  assert.equal(crlf?.answer,p.answer.replaceAll("\n","\r\n"));
});
test("both directions are conditional, an inverse explanation and all original values survive",()=>{
  const a=candidate(explanation);
  const patch=fxTable(a);
  assert.ok(patch);assert.deepEqual(patch.edits,[{kind:"separate_quotes",line:8}]);
  assert.match(patch.answer,/EUR\/CNY 下调 4%.*164,113\.92 元.*6,838\.08 元.*CNY\/EUR 上涨 4%/);
  assert.ok(patch.answer.endsWith(explanation.split("\n")[1]));
  assert.equal(fxTable({...a,answer:patch.answer}),undefined);
  assert.equal(fxTable(candidate(explanation.replace("1.04","1.05"))),undefined);
  assert.equal(fxTable(candidate(explanation.replace("6,575.08","16,575.08"))),undefined);
  assert.equal(fxTable(candidate(explanation+"\n另一种口径减少 6,838.08 元。")),undefined);
});
test("a different base, target and move work without using a CNY label or a USD amount",()=>{
  const goal="合同金额 800 英镑，请按当前 GBP/JPY 汇率折算，做 ±10% 敏感性分析，若日元升值 10% 会减少多少？只回复 Markdown。";
  const r=op("法币汇率（自定义汇率接口，参考日期 2025-01-01）\n- 1 GBP = 150 JPY（汇率 150）");
  r.parameters={base:"GBP",symbols:"JPY"};
  const a:Candidate={...candidate(),contract:parseContract(goal),receipts:[r],answer:[
    "|汇率变动|GBP/JPY|日元总额|变动额|变动率|","|---|---|---|---|---|",
    "|-10%|135|108000.00|-12000.00|-10%|","|+10%|165|132000.00|+12000.00|+10%|",
    "## 日元升值 10%","日元升值 10% 时，报价为 150 ÷ 1.1，总额 109090.91 JPY，减少 10909.09 JPY（9.09%）。"].join("\n")};
  const patch=fxTable(a);
  assert.ok(patch);
  assert.match(patch.answer,/GBP\/JPY 下调 10%.*108,000\.00 JPY.*12,000\.00 JPY.*JPY\/GBP 上涨 10%/);
});
test("changes in the reciprocal premise or loss need the corresponding direction, divisor and amounts",()=>{
  const intro="EUR/CNY 下降 4%，减少 6,838.08 元。";
  const label="如果把人民币升值理解为每欧元可兑换的人民币金额减少 4%，则 EUR/CNY = 7.123 ÷ 1.04 ≈ 6.8490，总额 164,376.92 元，收入减少 6,575.08 元。";
  const p=fxTable(candidate(intro+"\n"+label));
  assert.ok(p);
  assert.match(p.answer,/理解为 CNY\/EUR 上涨 4%/);
  const loss="若按人民币对欧元升值 4%，EUR/CNY 为 7.123 ÷ 1.04 ≈ 6.8490，收入减少约 6,100 元（4.5%）。";
  const fixed=fxTable(candidate(intro+"\n"+loss));
  assert.ok(fixed);assert.match(fixed.answer,/164,376\.92 元，减少 6,575\.08 元（3.85%）/);
  for(const other of [loss.replace("1.04","1.05"),loss.replace("6.8490","7.4080"),loss.replace("人民币对欧元","欧元对人民币"),
      label.replace("6,575.08","200"),"错误示范："+label,"不能"+label,"> "+loss]){
    assert.equal(fxTable(candidate(intro+"\n"+other)),undefined,other);
  }
});
test("incomplete, inconsistent, duplicate, mixed or forged evidence cannot drive text changes",()=>{
  const a=candidate();
  for(const patch of [{redacted:true},{clipped:true},{status:"denied" as const},{tool:"other"},{outputHash:"different"},
     {observedAt:undefined},{parameters:{base:"CNY"}},{parameters:{symbols:"GBP"}}]){
    assert.equal(fxTable({...a,receipts:[{...op(),...patch}]}),undefined);
  }
  for(const receipts of [[],[op(),op()],[op(),op("unrecognized")],[op(receiptText+"\nextra")],[op(receiptText.replace("7.123）","7.124）"))]]){
    assert.equal(fxTable({...a,receipts}),undefined);
  }
  const dated={...op(),parameters:{date:"2025-04-01"}};
  const another=op(receiptText.replace("04-01","04-02").replaceAll("7.123","7.131"));
  const b={...a,receipts:[another,dated]};
  assert.equal(fxTable(b),undefined);
  assert.equal(fxTable({...b,contract:parseContract(goal+" 今天 2025-04-02。")}),undefined);
  assert.equal(fxTable({...b,contract:parseContract(goal+" 今天 2025-04-01。")})?.operation,2);
});
test("refuse inconsistent signed rows, ambiguous intent, files, quoting and truncated instructions",()=>{
  const a=candidate();
  for(const [src,dest] of [["177,790.08","177,790.09"],["7.408","7.409"],["+6,838","−6,838"],["−4%","+4%"],
      ["较基准变动额","较基准变动额（欧元）"],["EUR/CNY","CNY/EUR"],["7.123","7.122"],["按表","不会按表"],["按表","> 按表"]]){
    assert.equal(fxTable({...a,answer:a.answer.replace(src,dest)}),undefined,src);
  }
  for(const extra of ["另有合同金额 800 欧元","请保留原文","手续费另算","请按倒数报价","表中还要给出 ±3%","举例","另作 USD/CNY 分析"]){
    assert.equal(fxTable({...a,contract:parseContract(goal+extra)}),undefined,extra);
  }
  for(const patch of [{stage:"execution" as const},{pending:[]},{capacityOmissions:["source"]},{plannedMarkdown:{title:"report"}},
    {documents:{"other.md":"other"}},{answer:table+"\n"+a.answer},{answer:"~~~\n"+a.answer+"\n~~~"}]){
    assert.equal(fxTable({...a,...patch}),undefined);
  }
});
test("delivery retains both versions and sends exactly the revised text to the independent reviewer",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-quote-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const a=candidate(),model={model:"local",provider:"fixture"},usage={inputTokens:0,outputTokens:0,costUsd:0};
  for(const mode of ["pass","reject","revise","stale"]){
    const c=openContract(store,{id:mode,sessionId:"session",goal:goal+"请核对表格的各行金额。"});
    assert.equal(c.mode,"complex");
    appendEvidence(store,c,"operation",a.receipts[0]);
    const submitted:string[]=[];
    const outcome=await deliver(store,c,dir,a.answer,model,usage,{alive:()=>true,started:Date.now()},async(_s,_p,input:any)=>{
      if(!("finalReply" in input)){
        assert.equal(mode,"revise");return JSON.stringify({answer:candidate(explanation).answer});
      }
      submitted.push(input.finalReply);
      const repair=mode==="revise"&&submitted.length===1;
      const decision=repair?"REPAIR_REQUIRED":mode==="reject"?"FAIL":"PASS";
      if(mode==="stale")openContract(store,{id:mode,sessionId:"session",goal:"已取消"});
      return JSON.stringify({decision,checks:[{target:"答复",evidence:"合成测试",matches:decision==="PASS"}],
        issues:decision==="PASS"?[]:[{code:"FIXTURE",target:"答复",detail:"合成检查"}]});
    });
    assert.deepEqual(submitted,mode==="revise"?[fxTable(a)!.answer,fxTable(candidate(explanation))!.answer]:[fxTable(a)!.answer]);
    const events=evidence(store,c);
    const actions=events.filter(e=>e.kind==="action"&&e.payload.tool==="fx_table");
    assert.equal(actions.length,submitted.length);
    assert.deepEqual(actions.map(e=>e.payload.after),submitted.map(digest));
    if(mode==="pass"||mode==="revise")assert.equal(outcome.answer,submitted.at(-1));
    else assert.ok(!outcome.answer.includes("170,952"));
  }
});
