import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fauxAssistantMessage as reply,fauxText as text,fauxToolCall as call,fauxProvider} from "@earendil-works/pi-ai";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {digest,openContract} from "../../server/quality.js";
import {withHarnessTrace} from "../../server/harness.js";
import {evidenceParameters} from "../../server/gateway.js";
import {billArguments,billTotals,expenseRows,boundBillRead} from "../../server/plugins/bill-evidence.js";
import {billFindings} from "../../server/bill-review.js";
import {review,snapshotCandidate,type Candidate} from "../../server/verifier.js";

const goal="我的支付宝账单在工作区的 "+String.fromCharCode(96)+"bills/demo/"+String.fromCharCode(96)+" 目录。请只读分析 2024 年 2 月：总支出、总收入，单笔 ≥500 元的大额支出清单（日期、交易对方、商品、金额、支付方式）。以账单为准，不要写文件，直接回复一份 Markdown。";
const month="2024-02",expenses=expenseRows(goal)!,directory="bills/demo",id="alipay";
const scope={directory,id,expenses},available=["alipay_summary","read_file"];
const answer=["|项目|笔数|金额（元）|","|---|---|---|","|总支出|1|¥1,001.05|","|总收入（含退款）|1|￥5|","|不计收支|1|500|","|净收支|—|**-¥996.05**（净支出）|"].join("\n");

test("only direct monthly analysis with one directory and both grants may use a local follow-up",()=>{
  assert.deepEqual(boundBillRead(goal,scope,available),{tool:"alipay_summary",month});
  for(const message of ["例如"+goal,"“"+goal+"”","> "+goal,goal+"不要读取。",goal+"仅调用文件工具。",goal+"只看原表",goal+"不准用插件",goal+"先等确认",goal+"统计 2025-01 月",goal.replace("500","200"),goal.replace("总收入",""),goal.replace("bills/demo","another")])
    assert.equal(boundBillRead(message,scope,available),undefined,message);
  for(const grant of [["read_file"],["alipay_summary","list_files"],["finance_summary","read_file"]])
    assert.equal(boundBillRead(goal,scope,grant),undefined);
});
test("omitted bill arguments use the requested calendar interval, preserving explicit arguments and unrelated scopes",()=>{
  const finance={...scope,id:"personal_finance"};
  assert.deepEqual(billArguments(scope,"alipay_summary",{}),{month});
  assert.deepEqual(billArguments(scope,"alipay_transactions",{}),{from:month+"-01",to:month+"-29"});
  assert.deepEqual(billArguments(scope,"alipay_transactions",{from:month+"-23"}),{from:month+"-23",to:month+"-29"});
  for(const arg of [{from:"2025-01-07"},{from:"2024-02-30"},{to:"yesterday"},{from:"2024-01-01",to:"2024-03-01"}])
    assert.equal(billArguments(scope,"alipay_transactions",arg),arg);
  for(const name of ["finance_transactions","finance_summary"]){
    assert.deepEqual(billArguments(finance,name,{}),{month});
    assert.deepEqual(billArguments(finance,name,{month:"2025-10"}),{month:"2025-10"});
    for(const s of [undefined,scope,{id:finance.id}])assert.deepEqual(billArguments(s,name,{}),{});
  }
  assert.deepEqual(evidenceParameters("alipay_transactions",{keyword:"secret",from:"2024-02-30",to:"2024-02-20"}),{to:"2024-02-20"});
});
test("unsafe files, directions, currency, cent values and date scopes supply no numerical check",()=>{
  const tx={time:"2024-02-25",direction:"expense",amount:0.29,currency:"CNY"};
  const ok={skippedFiles:0,filesRead:2};
  const totals=billTotals(expenses,month,[tx,{...tx,amount:0.01}],ok,30)!;
  assert.equal(totals.expense.cents,30);
  for(const load of [{...ok,incomplete:true},{...ok,skippedFiles:1},{...ok,filesRead:30},{...ok,filesRead:0}])
    assert.equal(billTotals(expenses,month,[tx],load,30),undefined);
  for(const delta of [{direction:""},{amount:0.123},{amount:-0.2},{amount:NaN},{currency:"USD"},{currency:undefined},{time:"2024-01-25"}])
    assert.equal(billTotals(expenses,month,[tx,{...tx,...delta}],ok,30),undefined);
});

function setup(t:TestContext){
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),"heron-bills-"));
  const store=new Store(scratch),runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(scratch,{recursive:true,force:true});});
  const workspaceDir=path.join(scratch,"files"),dir=path.join(workspaceDir,directory);
  fs.mkdirSync(dir,{recursive:true});
  const file=directory+"/export.csv";
  const csv=["交易时间,交易分类,交易对方,商品说明,收/支,金额,收付款方式,交易状态,交易订单号",
    "2024-02-01 12:00:00,支出,测试,月票,支出,1001.05,余额,交易成功,aa",
    "2024-02-02 12:00:00,退款,测试,退回,收入,5,余额,交易成功,ab",
    "2024-02-29 12:00:00,转账,测试,转入,不计收支,500,余额,交易成功,ac",
    "2024-03-01 12:00:00,支出,测试,另月,支出,333,余额,交易成功,ad"].join("\n");
  fs.writeFileSync(path.join(workspaceDir,file),csv);
  runtime.plugins.update(id,{enabled:true,config:{billsDir:dir}});
  const contract=openContract(store,{id:"demo",goal,sessionId:"default"});
  const chat=(overrides={})=>(runtime as any).getChatAgent("default",goal,"",undefined,{workspaceDir,contract,...overrides});
  const run=async(groups:string[][],onRead?:()=>void)=>{
    const agent=chat(),o=agent.options;
    assert.equal(o.billRead?.month,month);
    const messages=groups.map(names=>reply(names.map(name=>call(name,name==="read_file"?{path:file}:name==="list_files"?{path:directory}:{})),{stopReason:"toolUse"}));
    messages.push(reply([text(answer)]));
    const events:any[]=[],seen:string[]=[];
    o.initialState.model=fauxProvider().getModel();o.getApiKey=undefined;
    o.streamFn=(_:unknown,ctx:any)=>{
      seen.push(JSON.stringify(ctx.messages));
      const message=messages.shift();assert.ok(message);
      return (async function*(){yield {type:"done",message};})();
    };
    await withHarnessTrace(e=>{
      events.push(e);
      if(e.type==="tool_execution_end"&&e.toolName==="read_file")onRead?.();
    },()=>agent.prompt(goal));
    assert.equal(messages.length,0);
    return {c:snapshotCandidate(store,contract,workspaceDir,answer),seen,events};
  };
  return {store,runtime,chat,run,dir,workspaceDir,file};
}

test("a raw read has one attributable local child, original evidence and compact output, with no extra model step",async t=>{
  const {chat,run}=setup(t);
  assert.equal(chat({securityNote:"guard"}).options.billRead,undefined);
  assert.equal(chat({contract:undefined}).options.billRead,undefined);
  const {c,events,seen}=await run([["list_files"],["read_file"],["read_file"]]);
  assert.equal(seen.length,4);assert.doesNotMatch(seen[1],/系统按本轮请求附查/);
  assert.match(seen[2],/附查 alipay_summary.*支出1001\.05元\/1笔/);
  assert.doesNotMatch(seen[2],/单笔支出 ≥ 500.00 元，共/);
  const starts=events.filter(e=>e.type==="tool_execution_start");
  assert.deepEqual(starts.map(e=>e.toolName),["list_files","read_file","alipay_summary","read_file"]);
  assert.equal(starts[2].origin,"bound_local_read");
  assert.equal(starts[2].parentToolCallId,starts[1].toolCallId);
  assert.deepEqual(c.receipts.map(r=>r.tool),starts.map(e=>e.toolName));
  assert.equal(c.receipts[2].billTotals?.netCents,-99605);
  assert.match(c.receipts[2].excerpt!,/单笔支出 ≥ 500.00 元，共 1 笔/);
  assert.equal(c.receipts[2].outputHash,digest(c.receipts[2].excerpt!));
});
test("an explicit summary in the same batch uses the requested month and suppresses the child",async t=>{
  const {run}=setup(t);
  const {c,events}=await run([["read_file","alipay_summary"],["read_file"]]);
  assert.ok(events.every(e=>!e.origin));
  assert.equal(c.receipts[1].parameters?.month,month);
  assert.equal(c.receipts[1].billTotals?.income.cents,500);
});
for(const change of ["revoked","moved","failed read","truncated"]){
  test("no trusted monthly result after "+change,async t=>{
    const {run,runtime,workspaceDir,file,dir}=setup(t);
    if(change==="failed read")fs.renameSync(path.join(workspaceDir,file),path.join(dir,"other.csv"));
    if(change==="truncated")fs.appendFileSync(path.join(workspaceDir,file),"\n"+"a".repeat(2*1024*1024));
    const {c,seen,events}=await run([["read_file"]],()=>{
      if(change==="revoked")runtime.plugins.update(id,{enabled:false});
      if(change==="moved")runtime.plugins.update(id,{config:{billsDir:workspaceDir}});
    });
    assert.ok(c.receipts.every(r=>!r.billTotals));
    assert.doesNotMatch(seen[1],/已解析记录：/);
    if(change==="failed read")assert.ok(events.every(e=>!e.origin));
    if(change==="revoked"||change==="moved")assert.equal(c.receipts.at(-1)?.status,"denied");
  });
}
test("a semantic pass cannot override a one-cent contradiction or wrong counts",async t=>{
  const {store,run}=setup(t);
  const {c}=await run([["read_file"]]);
  assert.deepEqual(billFindings(c),[]);
  const bad={...c,answer:answer.replace("1,001.05","1,001.04").replace("含退款）|1","含退款）|2")};
  const verdict=await review(store,bad,{provider:"fake",model:"test"},{inputTokens:0,outputTokens:0,costUsd:0},1000,
    async(_s,sys,input:any)=>{
      assert.match(sys,/billTotals/);assert.equal(input.operations[1].billTotals.expense.cents,100105);
      return JSON.stringify({decision:"PASS",issues:[],checks:[{target:"总览",evidence:"test",matches:true}]});
    });
  assert.equal(verdict.decision,"REPAIR_REQUIRED");
  assert.deepEqual(verdict.issues.map(i=>i.code),["BILL_TOTAL","BILL_COUNT"]);
  const r=c.receipts[1],b=r.billTotals!;
  for(const delta of [{redacted:true},{clipped:true},{status:"error" as const},{excerpt:"tampered"},{parameters:{}},
    {billTotals:{...b,netCents:0}},{billTotals:{...b,month:"2024-03"}}])
    assert.deepEqual(billFindings({...bad,receipts:[{...r,...delta}]}),[]);
  const conflict={...b,income:{...b.income,count:3}};
  assert.deepEqual(billFindings({...bad,receipts:[r,{...r,billTotals:conflict}]}),[]);
  for(const alternative of [bad.answer.replace("金额（元）","金额（万元）"),bad.answer+"\n\n"+answer,answer.replace("1,001.05","12,01.9"),
    answer.replace("-¥996.05","¥996.05"),"~~~\n"+bad.answer+"\n~~~","# 2024 年 3 月\n"+bad.answer,"## 预算表\n"+bad.answer])
    assert.deepEqual(billFindings({...bad,answer:alternative}),[]);
  const worker:Candidate={...bad,stage:"execution"};
  assert.deepEqual(billFindings(worker),[]);
});
