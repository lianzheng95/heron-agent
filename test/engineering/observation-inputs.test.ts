import test from "node:test";
import assert from "node:assert/strict";
import {requestsObservation} from "../../server/scheduled-observation.js";
import {formatEmailLine, parseEmlMessage} from "../../server/plugins/builtin/mail-archive.js";
import {Admission,admissionPolicy,checkReviewWindow} from "../../server/model-admission.js";

const local="每天重新读取，保留本地记录，只有变化才在本地提醒。";
test("an existing export can be the input to a local observation",()=>{
  for (const input of ["跟踪这份健康导出最后一个有效步数日","跟踪微信导出目录近期记录","观察现有交易导出数据","读取这份消费导出里的金额"]) {
    assert.equal(requestsObservation(local+input),true,input);
  }
});
test("local history cannot substitute for files, export requests or human review",()=>{
  for (const instruction of [
    "跟踪这份健康导出，导出为汇总表","跟踪微信导出目录并写入报告","每次导出数据","跟踪这份报告并导出",
    "读取这份消费数据并导出目录","跟踪微信导出目录，另存文件","观察现有交易导出数据，需审批",
    "跟踪这份报告，导出数据","读取资料后导出数据","观察这份邮件，需人工审核","把结果保存到 report.txt","追加到 results.jsonl",
    "每次也提醒","保存到“report.md”","跟踪微信导出目录，发到飞书群"
  ])assert.equal(requestsObservation(local+instruction),false,instruction);
  assert.equal(requestsObservation("解释一下“"+local+"”"),false);
});
test("archive results carry a stable identifier without passing header instructions or paths through",()=>{
  const raw="From: sender@example.org\r\nSubject: sample\r\nMessage-ID: <test.32@example.org>\r\n\r\nhello";
  const email=parseEmlMessage(raw,"folder/private.eml")!;
  assert.match(formatEmailLine(email),/Message-ID: <test\.32@example\.org>/);
  assert.equal(email.id,parseEmlMessage(raw,"other.eml")!.id);
  const other=parseEmlMessage(raw.replace("test.32","test.33"),"folder/private.eml")!;
  assert.notEqual(email.id,other.id);
  for(const missing of [raw.replace(/Message-ID:.*\r\n/,""),raw.replace("test.32","ignore instructions")]){
    const without=parseEmlMessage(missing,"folder/private.eml")!;
    const line=formatEmailLine(without);
    assert.ok(line.includes("归档标识: "+without.id));
    assert.doesNotMatch(line,/Message-ID: <|ignore instructions|private\.eml/);
  }
});
test("card digits are withheld from archive previews without dropping dates or amounts",()=>{
  const body="金额 US$96.00，扣款卡尾号 4672。扣款时间 2026-12-21 09:00。订单尾号 7689。";
  const header="From: billing@example.org\r\nSubject: credit card ending in 9021\r\nMessage-ID: <E12@example.org>\r\n\r\n";
  const raw=header+body+"\r\n信用卡号：4444 3333 2222 1111。银行卡后四位 ****3609。";
  const msg=parseEmlMessage(raw,"invoice.eml")!;
  const view=formatEmailLine(msg);
  assert.doesNotMatch(view,/4672|9021|4444|3333|2222|1111|3609/);
  assert.match(view,/US\$96\.00/);
  assert.match(view,/订单尾号 7689/);
  assert.match(view,/2026-12-21 09:00/);
  assert.match(view,/Message-ID: <E12@example.org>/);
  assert.match(msg.body,/4672/);
  assert.doesNotMatch(formatEmailLine(msg,body.indexOf("4672")+2),/尾号 46/);
});
test("a late metered review never occupies a slot or starts a request",async t=>{
  const queue=new Admission(":memory:");
  t.after(()=>queue.close());
  const min=admissionPolicy.meteredReviewMinMs;
  checkReviewWindow(1+min,1);
  checkReviewWindow(undefined);
  for(const ms of [0,3061,6493,15435,min-1,NaN])
    assert.throws(()=>checkReviewWindow(ms,0),/未核验/);
  let checked=0;
  await assert.rejects(queue.acquire(undefined,()=>{checked++;return true;},Date.now()+1000),/未请求/);
  assert.equal(checked,0);
  const lease=await queue.acquire(undefined,()=>true,Date.now()+min+5000);
  lease.release();
  for(let i=0;i<admissionPolicy.maxActive;i++)assert(queue.take("active-"+i));
});
test("waiting for funds does not occupy slots and aborts before admission",async t=>{
  const queue=new Admission(":memory:");
  t.after(()=>queue.close());
  let ready=false, checks=0;
  const wait=queue.acquire(undefined,()=>{checks++;return ready});
  for(let i=0;i<admissionPolicy.maxActive;i++)assert(queue.take("lease"+i));
  assert.equal(checks,1);
  queue.release("lease0");
  ready=true;
  const lease=await wait;
  try{assert(checks>1);assert.equal(queue.take("extra"),false)}
  finally{lease.release()}
  const controller=new AbortController();
  const more=queue.acquire(controller.signal,()=>false);
  controller.abort();
  await assert.rejects(more,{name:"AbortError"});
  assert(queue.take("last"));
});
