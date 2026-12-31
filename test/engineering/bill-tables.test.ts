import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {billFindings,billPatch} from "../../server/bill-review.js";
import {billTables,expenseRows} from "../../server/plugins/bill-evidence.js";
import {repairRequest} from "../../server/repair-input.js";
import {deliver} from "../../server/delivery.js";
import {Store} from "../../server/store.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {inspect,reviewInput,type Candidate} from "../../server/verifier.js";

const goal="请只读分析 2025 年 3 月支付宝账单，核对总收入、总支出、支出 Top 5 交易对方与分类，单笔 ≥100 元的大额支出清单（日期、交易对方、商品说明、金额、支付方式）。";
const rule=expenseRows(goal)!;
const tx={amount:100,time:"2025-03-04 12:30:10",counterparty:"店甲",description:"货品",paymentMethod:"余额"};
const tx2={...tx,time:"2025-03-09 10:00:00",amount:1200.5,counterparty:"店乙"};
const data=[tx,tx2,{...tx,amount:0.05}];
const groups=[{name:"店乙",total:1200.5,count:1},{name:"店甲",total:100.05,count:2}];
const tables=billTables(rule,data,[{name:"其他",total:1300.55,count:3}],groups)!;
const month="2025-03",empty={count:0,cents:0};
const receipt:Receipt={tool:"alipay_summary",call:"tool_12567890abcdef01",status:"ok",parameters:{month},
  excerpt:"本地汇总文本",outputHash:digest("本地汇总文本"),billTables:tables,
  billTotals:{month,income:empty,neutral:empty,expense:{count:3,cents:130055},netCents:-130055}};
const title="## 单笔 ≥ 100 元的大额支出";
const header="|日期|交易对方|商品说明|金额|收/付款方式|\r\n|---|---|---|---:|---|";
const row="|03-04 12:30|店甲|货品|¥100.00|余额|";
const row2="|2025-03-09|店乙|货品| ￥1,200.50 |余额|";
const details=[title,header,row2,row].join("\r\n");
const ranking=["## 支出 Top 5 交易对方","|排名|交易对方|金额|笔数|","|---|---|---|---|",
  "|1|店乙|1200.50|1|","|2|店甲|100.05|2|","|3–5|未提供（无其他类型）|—|—|"].join("\n");
const wrong=details.replace("1,200.50","1,200.51");
function make(answer:string,receipts=[receipt]):Candidate{
  return {contract:{goal,inputs:[],outputs:[]},documents:{},stage:"reply",receipts,answer};
}
const codes=(x:Candidate)=>billFindings(x).map(i=>i.code);
const fix=(x:Candidate)=>billPatch(x,inspect(x));

test("the comparison index is local only and exactly the threshold is included",()=>{
  assert.equal(tables.items?.length,2);
  assert.doesNotMatch(JSON.stringify(tables),/店甲|店乙|余额|货品/);
  assert.deepEqual(codes(make(details)),[]);
  for(const q of [reviewInput(make(details)),repairRequest(make(details),[],[]).input]){
    assert.ok(!JSON.stringify(q).includes(tables.items![0].key));
    assert.ok(JSON.stringify(q).includes(receipt.excerpt!));
  }
});
test("do not generate a row key for hidden, missing or incompletely displayed fields",()=>{
  for(const description of ["", "/", "未提供","号码 13312345678","含|分隔符"]){
    assert.equal(billTables(rule,[{...tx,description}],[],[])?.items,undefined);
  }
  assert.equal(billTables(rule,Array(21).fill(tx),[],[])?.items,undefined);
  assert.equal(billTables({...rule,paymentMethod:false},data,[],[]),undefined);
  assert.equal(billTables(rule,[{...tx,time:"2026-03-05"}],[],[]),undefined);
});
test("a single amount cell can be restored without rewriting the report or its CRLFs",()=>{
  const candidate=make(wrong);
  assert.deepEqual(codes(candidate),["BILL_ITEM_AMOUNT"]);
  assert.deepEqual(fix(candidate),{answer:details,files:[]});
  const v=inspect(candidate);
  assert.equal(billPatch(candidate,{...v,issues:[...v.issues,...v.issues]}),undefined);
  assert.equal(billPatch(candidate,{...v,issues:[{...v.issues[0],detail:"盲改"}]}),undefined);
  assert.equal(billPatch(candidate,{...v,decision:"PASS"}),undefined);
  assert.equal(fix(make(wrong.replace("1,200.51","1,201"))),undefined);
});
test("swaps, substitutions, omissions and duplication are detected without inventing text",()=>{
  for(const [from,to] of [["店乙","店甲"],["03-04","03-06"],["货品","其他"],["余额","现金"],[row2,row]]){
    const c=make(details.replace(from,to));
    assert.deepEqual(codes(c),["BILL_ITEM"]);
    assert.equal(fix(c),undefined);
  }
  assert.deepEqual(codes(make(details.replace(row,""))),["BILL_ROWS"]);
  assert.deepEqual(codes(make(details+"\r\n"+row)),["BILL_ROWS"]);
  assert.deepEqual(codes(make([title,header,row,row2].join("\n"))),[]);
});
test("identical purchases count independently and ambiguous identifiers cannot be patched",()=>{
  const items=[tables.items![0],tables.items![0]];
  const r={...receipt,billTables:{...tables,items}};
  const duplicate=details.replace(row2,row);
  assert.deepEqual(codes(make(duplicate,[r])),[]);
  const altered=make(duplicate.replace("100.00","100.01"),[r]);
  assert.deepEqual(codes(altered),["BILL_ITEM_AMOUNT"]);
  assert.equal(fix(altered),undefined);
});

test("a grouped ranking needs matching labels, order by expense, cents and counts",()=>{
  assert.deepEqual(codes(make(ranking)),[]);
  for(const [from,to,code] of [["|2|店甲","|4|店甲","BILL_GROUP_RANK"],["|2|\n|3","|1|\n|3","BILL_GROUP_COUNT"],
    ["100.05","100.01","BILL_GROUP_AMOUNT"]]){
    const c=make(ranking.replace(from,to));
    assert.deepEqual(codes(c),[code]);
    assert.equal(fix(c),undefined);
  }
  const renamed=ranking.replace("店甲","简称").replace("100.05","100.01");
  assert.deepEqual(codes(make(renamed)),[]);
  assert.deepEqual(codes(make(ranking.replace("交易对方","按笔数交易对方").replace("100.05","101.05"))),[]);
});
test("do not hard-check examples, different scopes or noncanonical amount formats",()=>{
  for(const a of ["~~~\n"+wrong+"\n~~~","示例\n"+wrong,wrong+"\n\n"+wrong,
    wrong.replace("≥ 100","> 100"),wrong.replace("≥ 100","≥ 200"),wrong.replace("金额","金额（万元）"),
    wrong.replace("1,200.51","1,20.51"),"## 2024 年 3 月\n"+wrong,wrong.replace("店甲","未提供"),
    wrong.replace("大额支出","大额支出（排除退款订单）"),wrong.replace("大额支出","大额支出节选")]){
    assert.deepEqual(codes(make(a)),[],a);
    assert.equal(fix(make(a)),undefined);
  }
});
test("tied spending is insensitive to tie order and shared rank numbers",()=>{
  const same=groups.map(g=>({...g,total:100}));
  const tied={...receipt,billTables:billTables(rule,data,[],same)};
  const body=ranking.replace("1200.50","100.00").replace("100.05","100.00").replace("|2|店甲","|1|店甲");
  assert.deepEqual(codes(make(body,[tied])),[]);
  assert.deepEqual(codes(make(body.replace("|1|店乙|100.00|1|\n|1|店甲|100.00|2|","|1|店甲|100.00|2|\n|2|店乙|100.00|1|"),[tied])),[]);
});
test("a separate table complaint keeps a numeric correction from becoming the whole repair",()=>{
  const x=make(wrong+"\n\n|甲|乙|\n|---|---|---|\n|1|2|");
  assert.deepEqual(inspect(x).issues.map(i=>i.code).sort(),["BILL_ITEM_AMOUNT","TABLE_WIDTH"]);
  assert.equal(fix(x),undefined);
});
test("bad, partial or inconsistent receipts never provide a repair",()=>{
  for(const update of [{status:"error" as const},{clipped:true},{redacted:true},{excerpt:"后改"},{billTables:undefined},
    {billTables:{...tables,minCents:30000}},{billTables:{...tables,month:"2025-02"}},
    {billTables:{...tables,items:[{key:"x",cents:100}]}}]){
    assert.deepEqual(codes(make(wrong,[{...receipt,...update}])),[]);
  }
  const other={...receipt,billTables:{...tables,items:tables.items!.slice(1)}};
  assert.deepEqual(codes(make(wrong,[receipt,other])),[]);
  assert.equal(fix({...make(wrong),stage:"execution"}),undefined);
  assert.equal(fix({...make(wrong),pending:[{path:"x",previous:"x"}]}),undefined);
});
test("do not carry billed items across months, output files or merchants with similar names",()=>{
  assert.deepEqual(codes({...make(wrong),contract:{goal:goal.replace("3 月","2 月"),inputs:[],outputs:[]}}),[]);
  assert.deepEqual(codes({...make(wrong),contract:{goal,inputs:[],outputs:["x.md"]}}),[]);
  const switched=make(details.replace("店乙","店乙分店"));
  assert.equal(fix(switched),undefined);
  assert.doesNotMatch(JSON.stringify(billFindings(switched)),/店乙分店|店乙|货品|余额/);
});
for(const ok of [true,false])test("delivery requires independent recheck of exact corrected bytes, approved="+ok,async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-bill-cells-"));
  const store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const contract=openContract(store,{id:"billing",goal,sessionId:store.createChatSession().id});
  appendEvidence(store,contract,"operation",receipt);
  const seen:string[]=[];
  const result=await deliver(store,contract,dir,wrong,{model:"stub",provider:"test"},{inputTokens:0,outputTokens:0,costUsd:0},
    {alive:()=>true,started:Date.now()},async(_s,prompt,data:any)=>{
      assert.doesNotMatch(prompt,/修正候选交付物/);
      seen.push(data.finalReply);
      assert.ok(!("billTables" in data.operations[0]));
      const good=ok||seen.length===1;
      return JSON.stringify({decision:good?"PASS":"UNVERIFIED",
        issues:good?[]:[{code:"CHECK",target:"答复",detail:"需确认"}],checks:[{target:"答复",matches:good,evidence:"原表"}]});
    });
  assert.deepEqual(seen,[wrong,details]);
  assert.equal(result.verdict.decision,ok?"PASS":"UNVERIFIED");
  assert.equal(result.answer===details,ok);
  assert.equal(result.count,1);
  assert.equal(evidence(store,contract).find(e=>e.kind==="repair")?.payload.method,"bill_amount");
});
