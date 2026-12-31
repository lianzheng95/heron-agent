import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../../server/store.js";
import { openContract, appendEvidence, evidence, fileState, getContract, parseContract,attachPriorReads } from "../../server/quality.js";
import { boundReceipts, inspect, snapshotCandidate, reviewInput } from "../../server/verifier.js";
import { executeTool,evidenceParameters } from "../../server/gateway.js";
import { immediateProbe } from "../../server/plugins/builtin/uptime.js";
import { parseEmlMessage, formatEmailLine } from "../../server/plugins/builtin/mail-archive.js";
import {readProbeConfig,writeProbeConfig} from "../../server/profile-probe.js";
test("current profile cadence defaults to eight, honors five explicitly, and invalid values restore the default",t=>{
  const {store}=setup(t);
  assert.equal(readProbeConfig(store).everyK,8);
  assert.equal(writeProbeConfig(store,{everyK:5}).everyK,5);
  assert.equal(readProbeConfig(store).everyK,5);
  assert.equal(writeProbeConfig(store,{everyK:"" as unknown as number}).everyK,8);
});
import { needsNotificationNotice } from "../../server/notifications.js";

test("mail lines preserve the sender's numeric zone across date boundaries and identify file-time fallback",()=>{
  const mail=(date:string)=>parseEmlMessage("Subject: sample\nDate: "+date+"\n\nnote","test.eml",Date.UTC(2026,11,16,12))!;
  const local=mail("Wed, 16 Dec 2026 15:10:00 +0800");
  assert.equal(local.date,"2026-12-16T07:10:00.000Z");
  assert.match(formatEmailLine(local),/2026-12-16 15:10:00 \+08:00/);
  const west=mail("Wed, 16 Dec 2026 23:59:01 -0330 (NST)");
  assert.equal(west.date,"2026-12-17T03:29:01.000Z");
  assert.match(formatEmailLine(west),/2026-12-16 23:59:01 -03:30/);
  assert.match(formatEmailLine(mail("Wed, 16 Dec 2026 07:10:00 GMT")),/07:10:00 UTC/);
  assert.match(formatEmailLine(mail("bad")),/文件修改时间 2026-12-16 12:00:00 UTC/);
});
test("requests for analysis of notices or written advice do not imply a request for outbound notification",()=>{
  assert.equal(needsNotificationNotice("页面上的变更通知，给销售 3 条提醒，不要通知我。","已列出"),false);
  assert.equal(needsNotificationNotice("一旦有变化，就通知我。","已安排"),true);
  assert.equal(needsNotificationNotice("定时提醒我，写进应用内任务列表","默认发到应用内任务列表"),false);
});
test("read receipts retain coverage options but discard request bodies, search text and sensitive fields",()=>{
  assert.deepEqual(evidenceParameters("mail_recent",{limit:30,sender:"",query:"",body:"hidden",apiKey:"secret"}),{limit:30,senderFiltered:false,queryFiltered:false});
  assert.deepEqual(evidenceParameters("mail_search",{limit:5,sender:"a@b",query:"private"}),{limit:5,senderFiltered:true,queryFiltered:true});
  assert.deepEqual(evidenceParameters("webpage_snapshot",{url:"https://example.org/?secret=abc",focusKeyword:"FAQ"}),{focused:true,focusKeyword:"FAQ"});
  assert.deepEqual(evidenceParameters("webpage_snapshot",{focusKeyword:"api_key=secret"}),{focused:true});
  assert.deepEqual(evidenceParameters("webpage_snapshot",{}),{focused:false});
  assert.deepEqual(evidenceParameters("hn_search",{limit:20,sortBy:"date",minPoints:15,query:"not public"}),{limit:20,sortBy:"date",minPoints:15});
  assert.deepEqual(evidenceParameters("v2ex_topics",{node:"programmer"}),{node:"programmer"});
});

test("immediate uptime checks inherit only a unique matching policy and report explicit overrides",()=>{
  const url="https://status.example.org";
  const source={type:"uptime" as const,config:{url,certWarnDays:30,maxLatencyMs:900,expectedStatus:0}};
  const active=immediateProbe({url:url+"/"},[source],14);
  assert.equal(active.certWarnDays,30);
  assert.equal(active.expectedStatus,0);
  assert.equal(active.maxLatencyMs,900);
  assert.equal(immediateProbe({url,certWarnDays:3},[source],14).certWarnDays,3);
  assert.equal(immediateProbe({url:url+"/other"},[source],14).certWarnDays,14);
  assert.equal(immediateProbe({url},[source,source],14).certWarnDays,14);
});

export function setup(t:any) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-quality-"));
  const store=new Store(path.join(dir,"db"));
  const workspaceDir=path.join(dir,"files");
  fs.mkdirSync(workspaceDir);
  t.after(()=>store.close());
  const contract=openContract(store,{id:"turn",goal:"请读取记录.md和更新.md。把汇总写进结果.md。另写变更.md。不要联网。",sessionId:"thread"});
  const call=(name:string,file:string,content?:string)=>executeTool(store,{contract,workspaceDir,allowedTools:["read_file","write_file"]},name,{path:file,content});
  return {store,workspaceDir,contract,call};
}
test("review keeps writes and required inputs before optional reads, with a fixed total budget",async t=>{
  const {store,workspaceDir,contract,call}=setup(t);
  for(const file of ["extra.md",...contract.inputs]){
    fs.writeFileSync(path.join(workspaceDir,file),"x".repeat(9000));
    await call("read_file",file);
  }
  for(const file of contract.outputs)await call("write_file",file,"y".repeat(8000));
  const candidate=snapshotCandidate(store,contract,workspaceDir,"已整理");
  assert.deepEqual(candidate.capacityOmissions,["extra.md"]);
  assert.equal(Object.values(candidate.documents).join("").length,34000);
  assert.equal(inspect(candidate).decision,"PASS");
  assert.deepEqual(reviewInput(candidate).capacityOmissions,["extra.md"]);
});
test("a valid version outside the capacity is unverified, and a changed input stays stale",async t=>{
  const {store,workspaceDir,contract,call}=setup(t);
  for(const file of contract.inputs){
    fs.writeFileSync(path.join(workspaceDir,file),"x".repeat(9500));
    await call("read_file",file);
  }
  for(const file of contract.outputs)await call("write_file",file,"y".repeat(9000));
  const check=()=>inspect(snapshotCandidate(store,contract,workspaceDir,"已整理"));
  assert.equal(check().decision,"UNVERIFIED");
  assert.equal(check().issues[0].code,"REVIEW_CAPACITY");
  fs.writeFileSync(path.join(workspaceDir,contract.inputs[1]),"z".repeat(9500));
  assert.equal(check().issues[0].code,"STALE_SOURCE");
});
test("assembly metadata keeps subsequent feed entries and redaction is distinct from clipping",t=>{
  const {store,contract,workspaceDir}=setup(t);
  const base="Culture=neutral, PublicKeyToken=null subsequent entries";
  for(const excerpt of [base,base+" token=do-not-publish", "PublicKeyToken=real-private-token", "token=null-secret"]){
    appendEvidence(store,contract,"operation",{tool:"rss",status:"ok",excerpt,clipped:false});
  }
  const ops=reviewInput(snapshotCandidate(store,contract,workspaceDir,"")).operations;
  assert.equal(ops[0].excerpt,base);
  assert.ok(!ops[0].redacted);
  for(const row of ops.slice(1)){
    assert.ok(row.redacted && !row.clipped);
    assert.doesNotMatch(row.excerpt!,/do-not-publish|real-private|null-secret/);
  }
});
test("workspace deliverables, directory references and opt-outs stay distinct",()=>{
  assert.deepEqual(parseContract("交付物：\n1) 在线表格\nC) 工作区 out/script.md：保留原意。").outputs,["out/script.md"]);
  assert.deepEqual(parseContract("保存到工作区文件 'reports/brief.md'，另写 out.md").outputs,["reports/brief.md","out.md"]);
  assert.deepEqual(parseContract("把报告保存到工作区 output.md").outputs,["output.md"]);
  for(const goal of ["不要保存到工作区 input.md","不要把摘要保存到 input.md","保存到工作区 files/ 下，例如 files/*.md",
      "输入：\n1) 工作区 src/input.md","交付物：\n1) 在线文档\n输入：\n1) 工作区 data.md"]){
    assert.deepEqual(parseContract(goal).outputs,[],goal);
  }
});
test("only an observed pre-write version is used for in-place updates and it expires on completion",async t=>{
  const {store,contract,workspaceDir,call}=setup(t);
  const file="history.json";
  fs.writeFileSync(path.join(workspaceDir,file),'["original"]');
  await call("read_file",file);
  await call("write_file",file,'["original","new"]');
  await call("read_file",file);
  const inspectVersions=()=>reviewInput(snapshotCandidate(store,contract,workspaceDir,"ok"));
  const review=inspectVersions();
  assert.equal(review.operations[0].readBeforeWrite,true);
  assert.equal(review.operations[0].excerpt,'["original"]');
  assert.equal(review.operations[2].readBeforeWrite,undefined);
  assert.equal(review.artifacts[file],'["original","new"]');
  assert.ok(!(file in review.sources));
  const stored=evidence(store,contract).map(event=>event.payload);
  assert.ok(!JSON.stringify(stored).includes("original"));
  attachPriorReads(store,{id:contract.id,revision:contract.revision+1},stored);
  assert.equal(stored[0].excerpt,undefined);
  appendEvidence(store,contract,"result",{status:"done"});
  assert.equal(inspectVersions().operations[0].excerpt,undefined);
});
test("private, partial and post-write reads do not populate pre-write excerpts",async t=>{
  const {store,contract,workspaceDir,call}=setup(t);
  for(const [file,text] of [["s.md","password: remove-me"],["long.md","x".repeat(12001)],["new.md",""]]){
    if(text){
      fs.writeFileSync(path.join(workspaceDir,file),text);
      await call("read_file",file);
    }
    await call("write_file",file,"updated");
    await call("read_file",file);
    await call("write_file",file,"final");
  }
  const review=reviewInput(snapshotCandidate(store,contract,workspaceDir,"ok"));
  assert.ok(review.operations.every(o=>o.readBeforeWrite===undefined&&o.excerpt===undefined));
  assert.doesNotMatch(JSON.stringify(review),/remove-me/);
});
test("explicit report lists bind the leading path without inventing write access to cited or future files",()=>{
  const day="2026-12-21";
  const list="7) 输出（文件名用运行日 YYYY-MM-DD）：\n- daily/brief-YYYY-MM-DD.md：正文结合 data/base.csv；分部门列出。\n- "+String.fromCharCode(96)+"daily/drafts-<run_date>.md"+String.fromCharCode(96)+"：草稿\n- 每周六额外生成 daily/weekly-<run_date>.md";
  assert.deepEqual(parseContract(list,day).outputs,["daily/brief-2026-12-21.md","daily/drafts-2026-12-21.md"]);
  assert.deepEqual(parseContract(list,day,true).outputs,[]);
  assert.deepEqual(parseContract("6) 生成当日输出：\n- ar/today-YYYY-MM-DD.md：列表\n- ar/alerts.csv：原因",day).outputs,["ar/today-2026-12-21.md","ar/alerts.csv"]);
  assert.deepEqual(parseContract("生成/更新：support/daily-<run_date>.md（汇总）；同时写 阅读/日志/YYYY-MM-DD.md",day).outputs,
    ["support/daily-2026-12-21.md","阅读/日志/2026-12-21.md"]);
  for(const prompt of ["输出：\n- data/only.csv：只读","输出：\n- /outside.md","输出：\n- ../outside.md",
    "禁止生成 foo.md","请勿写入 x.md","不要保存为 input.md","输出：\n示例：\n- never.md"]){
    assert.deepEqual(parseContract(prompt,day).outputs,[],prompt);
  }
});
test("runtime date and conditional reports follow the individual execution, including after midnight",()=>{
  const goal="每天生成 cs/daily-YYYY-MM-DD.md。若运行日是周六，额外生成 cs/weekly-YYYY-MM-DD.md。";
  assert.deepEqual(parseContract(goal,"2026-12-19").outputs,["cs/daily-2026-12-19.md","cs/weekly-2026-12-19.md"]);
  assert.deepEqual(parseContract(goal,"2026-12-20").outputs,["cs/daily-2026-12-20.md"]);
  assert.deepEqual(parseContract("写 reports/daily-<运行日YYYY-MM-DD>.md。输出文件：当日简报 ar/sum-{日期: YYYY-MM-DD}.md。","2026-12-20").outputs,
    ["reports/daily-2026-12-20.md","ar/sum-2026-12-20.md"]);
  assert.deepEqual(parseContract("不要改写 input.md。","2026-12-20").outputs,[]);
  assert.deepEqual(parseContract("- 周六（run_date 为星期六）额外生成 reports/weekly-YYYY-MM-DD.md","2026-12-20").outputs,[]);
  assert.deepEqual(parseContract("- 周六（run_date 为星期六）额外生成 reports/weekly-YYYY-MM-DD.md","2026-12-19").outputs,["reports/weekly-2026-12-19.md"]);
  const list=parseContract("写入 ar/alerts.csv。先读取现有 alerts.csv。\n四、输出文件（文件名用运行日）\n1. ar/daily-YYYY-MM-DD.md：摘要\n2. ar/drafts.md：提醒","2026-12-21");
  assert.deepEqual(list.inputs,["ar/alerts.csv"]);
  assert.deepEqual(list.outputs,["ar/alerts.csv","ar/daily-2026-12-21.md","ar/drafts.md"]);
  assert.deepEqual(parseContract("有 x/log.csv、y/log.csv。读取现有 log.csv。").inputs,["log.csv"]);
  for(const conditional of ["若运行日为周六","如果执行日是星期六","仅在周六","本次执行日恰逢周六","当日为周六"]){
    const instruction=conditional+"，额外生成 weekly-YYYY-MM-DD.md。";
    assert.deepEqual(parseContract(instruction,"2026-12-20").outputs,[],conditional);
    assert.deepEqual(parseContract(instruction,"2026-12-19").outputs,["weekly-2026-12-19.md"],conditional);
  }
  assert.deepEqual(parseContract("每周一至周五生成 daily.md","2026-12-22").outputs,["daily.md"]);
  assert.equal(parseContract("不要创建定时任务，仅回复总数").mode,"simple");
});
test("only confirmed delegation defers future files, keeping immediate files and original user goal",t=>{
  const {store,workspaceDir}=setup(t);
  const goal="立即写入 now.md，每天读取 data.csv 并生成 report-YYYY-MM-DD.md，同时立即生成 receipt.md";
  const contract=openContract(store,{goal,id:"setup",executionDate:"2026-12-20"});
  const view=()=>snapshotCandidate(store,contract,workspaceDir,"完成");
  assert.deepEqual(view().contract.outputs,["now.md","report-2026-12-20.md","receipt.md"]);
  appendEvidence(store,contract,"action",{tool:"schedule_task",enabled:false});
  assert.equal(view().stage,"reply");
  appendEvidence(store,contract,"action",{tool:"schedule_task",enabled:true,token:"NEVER",instruction:"每天生成 report-YYYY-MM-DD.md"});
  const x=view();
  assert.equal(x.stage,"setup");
  assert.equal(x.contract.goal,goal);
  assert.equal(x.actions?.length,2);
  assert.ok(!JSON.stringify(x.actions).includes("NEVER"));
  assert.deepEqual(x.contract.inputs,[]);
  assert.deepEqual(inspect(x).issues.map(i=>i.target),["now.md","receipt.md"]);
});
test("bounded review keeps evidence of the first operation even after large follow-up responses",t=>{
  const {store,workspaceDir,contract}=setup(t);
  for(let i=0;i<8;i++)appendEvidence(store,contract,"operation",{tool:"public_read",status:"ok",call:String(i),excerpt:"header-"+i+" "+("x".repeat(11500)),outputHash:String(i)});
  const receipts=snapshotCandidate(store,contract,workspaceDir,"").receipts;
  assert.equal(receipts.length,8);
  assert.ok(receipts.every((r,i)=>r.clipped && r.excerpt?.startsWith("header-"+i)));
  assert.equal(receipts.reduce((sum,r)=>sum+(r.excerpt?.length??0),0),60000);
});
test("bounded source excerpts preserve real quotation offsets and prioritize the last Office read",()=>{
  const quote="公开征求意见截止到十二月二十日";
  const raw=Array.from({length:12},(_,i)=>({tool:i===11?"docs_read":"web_fetch",call:String(i),status:"ok" as const,
    outputHash:String(i),excerpt:"来源"+i+"甲".repeat(9300)+(i===3?quote:"无对应引文")+"乙".repeat(1000)}));
  const receipts:import("../../server/quality.js").Receipt[]=structuredClone(raw);
  boundReceipts(receipts,"待核：“"+quote+"”。另一条「没有出现过的额外事实」。");
  assert.equal(receipts[11].excerpt,raw[11].excerpt);
  assert.equal(receipts.filter(r=>r.passages).length,1);
  let size=0;
  for(const [i,r] of receipts.entries()){
    assert.ok(r.excerpt!.startsWith("来源"+i));
    size+=r.excerpt!.length;
    for(const p of r.passages??[]){
      assert.equal(p.text,raw[i].excerpt.slice(p.offset,p.offset+p.text.length));
      assert.ok(p.text.includes(quote));
      size+=p.text.length;
    }
  }
  assert.equal(size,60000);
});
test("contract clauses and immutable revision history",t=>{
  const {store,contract:c}=setup(t);
  assert.deepEqual(c.inputs,["记录.md","更新.md"]);
  assert.deepEqual(c.outputs,["结果.md","变更.md"]);
  assert.equal(c.mode,"complex");
  assert.deepEqual(c.constraints,["不要联网"]);
  appendEvidence(store,c,"claim",{text:"a"});
  const next=openContract(store,{id:c.id,goal:"改为只写摘要。",sessionId:c.sessionId});
  assert.equal(next.revision,2);
  assert.equal(evidence(store,next).length,0);
  assert.equal(evidence(store,c).length,1);
  assert.deepEqual(getContract(store,c.id),next);
});
test("a genuine read only covers the last successful write of the same version",async t=>{
  const {store,call,contract}=setup(t);
  const checked=()=>fileState(evidence(store,contract)).get("报告.md")?.verifiedRead;
  await call("write_file","报告.md","v1");
  await call("read_file","报告.md");
  assert.equal(checked(),true);
  await call("write_file","报告.md","v2");
  assert.equal(checked(),false);
  const writes=evidence(store,contract).filter(e=>e.payload.tool==="write_file");
  assert.deepEqual(writes.map(e=>[e.payload.created,e.payload.writeMode]),[[true,"overwrite"],[false,"overwrite"]]);
  await call("write_file","报告.md","x".repeat(13000));
  await call("read_file","报告.md");
  assert.equal(checked(),false);
  await call("read_file","../no");
  await call("unknown","no");
  assert.deepEqual(evidence(store,contract).slice(-2).map(e=>e.payload.status),["error","denied"]);
});
test("no credentials in contract and receipt records",async t=>{
  const {store,call,contract}=setup(t);
  const key="sk-"+"k".repeat(32);
  const next=openContract(store,{id:"key",goal:"key "+key});
  assert.ok(!next.goal.includes(key));
  appendEvidence(store,contract,"claim",{password:"private",body:key});
  await call("write_file","s.md",key);
  assert.doesNotMatch(JSON.stringify(evidence(store,contract)),/private|sk-kkk/);
});
test("parent and child remain isolated on a worker retry",t=>{
  const {store}=setup(t);
  const p=openContract(store,{id:"monitor",goal:"每天汇总"});
  for(const runId of ["a","b"]) {
    const c=openContract(store,{id:runId,goal:p.goal,runId,parentId:p.id,taskId:"task"});
    appendEvidence(store,c,"result",{runId});
    assert.equal(evidence(store,c).length,1);
  }
  assert.equal(evidence(store,p).length,0);
});
