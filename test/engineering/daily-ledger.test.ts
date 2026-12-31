import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {executeTool} from "../../server/gateway.js";
import {openContract,parseContract} from "../../server/quality.js";
import {inspect,reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {dailyLedger} from "../../server/daily-ledger.js";
import {deliver} from "../../server/delivery.js";

const date="2026-12-28",csv="logs/issues.csv",log="logs/records.csv",report="logs/brief-"+date+".md";
const schema="run_date,data_date,code,level,kpi,trigger_value,threshold,direction,status,note";
const goal="每天执行。告警去重：键为「运行日|代码」，写入 "+csv+"（列："+schema+"）；同一天同一代码只记录一次。"+
  "\n输出 logs/brief-<运行日>.md。\n追加 "+log+"（每运行日 1 行）与 "+csv+"。";
const summary="run_date,data_date,orders,profit,alerts_p1,alerts_p2\n"+date+",2026-12-27,1200,-30,1,1\n";
const entries=schema+"\n"+date+',2026-12-27,P1-12,P1,orders,1200,1000,above,新增,"含逗号,说明"\n'+
  date+",2026-12-27,P2-08,P2,profit,-30,-20,below,持续,旧记录\n";
const body="运行日 "+date+"，数据日 2026-12-27。未重复追加。\n"+
  "|代码|级别|指标|触发值|阈值|方向|状态|\n|---|---|---|---|---|---|---|\n"+
  "|P1-12|P1|订单|1,200 单|≥ 1,000 单|高于|新增|\n|P2-08|P2|利润|−30元|< −20元|低于|持续|\n";
const approval=date+" 逐项对照原始值与阈值，P1-12、P2-08 已在台账中，沿用旧记录。";

test("a separate dated output line is not a permission to follow examples or write during setup",()=>{
  const line="输出 logs/brief-<运行日>.md。";
  assert.deepEqual(parseContract(line,date).outputs,[report]);
  assert.deepEqual(parseContract(line,date,true).outputs,[]);
  assert.deepEqual(parseContract(line).outputs,[]);
  for(const prefix of ["不要\n","仅供参考\n","示例：\n","禁止","举例：","\x60\x60\x60\n"])
    assert.deepEqual(parseContract(prefix+line,date).outputs,[]);
});

async function fixture(t:TestContext,alerts=entries,kpis=summary,content=body){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-reuse-"));
  const store=new Store(path.join(dir,"store")),root=path.join(dir,"files");
  const file=(name:string)=>path.join(root,name);
  fs.mkdirSync(file("logs"),{recursive:true});
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true})});
  fs.writeFileSync(file(csv),alerts);
  fs.writeFileSync(file(log),kpis);
  const c=openContract(store,{id:"run",runId:"run",taskId:"task",goal,executionDate:date});
  assert.deepEqual(c.outputs,[csv,report]);
  const drafts=new RunDrafts(c.id,root);
  const ctx={contract:c,runId:c.id,taskId:c.taskId,workspaceDir:root,drafts,allowedTools:["read_file","write_file"]};
  for(const name of [csv,log])assert.equal((await executeTool(store,ctx,"read_file",{path:name})).isError,false);
  assert.equal((await executeTool(store,ctx,"write_file",{path:report,content})).isError,false);
  const candidate=snapshotCandidate(store,c,root,"核对结果见日报。",drafts);
  let calls=0;
  const run=(evidence=approval,change=()=>{},reject=false)=>deliver(store,c,root,candidate.answer,
    {model:"fake",provider:"local"},{costUsd:0,inputTokens:0,outputTokens:0},
    {drafts,alive:()=>true,canWrite:()=>true,started:Date.now()},
    async(_,prompt,input:any)=>{
      calls++;
      assert.match(prompt,/dailyLedger/);
      assert.deepEqual(input.retainedOutputs,[csv]);
      assert.equal(input.sources[csv],entries);
      assert.equal(input.sources[log],summary);
      assert.deepEqual(Object.keys(input.artifacts),[report]);
      change();
      return JSON.stringify({checks:[{target:csv,evidence,matches:!reject}],decision:reject?"FAIL":"PASS",
        issues:reject?[{code:"DATA",target:csv,detail:"有遗漏"}]:[]});
    });
  return {candidate,run,file,calls:()=>calls};
}
test("a confirmed replay publishes only the new brief and keeps both ledgers byte-identical",async t=>{
  const {candidate:x,run,file,calls}=await fixture(t);
  const prior=fs.statSync(file(csv),{bigint:true});
  const before=JSON.stringify(x);
  assert.deepEqual(reviewInput(x).dailyLedger?.entries,[{code:"P1-12",line:4,row:2},{code:"P2-08",line:5,row:3}]);
  assert.equal(inspect(x).decision,"PASS");
  assert.equal(JSON.stringify(x),before);
  assert.equal((await run()).verdict.decision,"PASS");
  assert.equal(calls(),1);
  assert.equal(fs.readFileSync(file(report),"utf8"),body);
  assert.equal(fs.readFileSync(file(csv),"utf8"),entries);
  assert.equal(fs.readFileSync(file(log),"utf8"),summary);
  assert.equal(fs.statSync(file(csv),{bigint:true}).mtimeNs,prior.mtimeNs);
});
test("no inferred carry-over on a partial read, different run, fabricated write or unsupported instruction",async t=>{
  const {candidate:x}=await fixture(t);
  for(const input of [
    {...x,stage:"reply" as const},{...x,stage:"setup" as const},{...x,capacityOmissions:[csv]},
    {...x,answer:"本轮已成功追加告警台账。"},
    {...x,receipts:x.receipts.slice(1)},
    {...x,receipts:x.receipts.map(r=>r.path===log?{...r,complete:false}:r)},
    {...x,receipts:x.receipts.map(r=>r.path===csv?{...r,hash:"changed"}:r)},
    {...x,receipts:x.receipts.map(r=>r.path===csv?{...r,staged:true}:r)},
    {...x,receipts:x.receipts.map(r=>r.path===report?{...r,staged:false}:r)},
    {...x,receipts:[...x.receipts,{...x.receipts[0],tool:"write_file",status:"error" as const}]},
    ...[goal+"本次必须追加。",goal.replace("只记录一次","可以多次记录"),goal.replace("运行日|代码","数据日|代码")].map(g=>({...x,contract:{...x.contract,goal:g}}))
  ]){
    assert.equal(dailyLedger(input),undefined);
    assert.ok(inspect(input).issues.some(i=>i.code==="MISSING_OUTPUT"&&i.target===csv));
    assert.equal(reviewInput(input).dailyLedger,undefined);
  }
});
test("a repeated key, ambiguous CSV or mismatched values fail before independent review",async t=>{
  for(const [r,k,b] of [
    [entries+entries.split("\n")[1]+"\n"],[entries.replace("旧记录",'"unfinished')],[entries.replace("P1-12","P1-13")],
    [entries.replace("1200","1201")],[entries.replace("1000","999")],[entries.replace("above","below")],
    [entries.replace("2026-12-27","2026-12-26")],[entries,summary.replace(",1,1",",1,0")],
    [entries,summary.replace("1200","1201")],[entries,summary+summary.split("\n")[1]],
    [entries,summary,body.replace("−30","−20")],[entries,summary,body.replace("新增","持续")],
    [entries,summary,body.replace("P2-08","P2-09")],[entries,summary,body.replace("未重复追加","")],
  ]){
    const {run,file,calls}=await fixture(t,r,k,b);
    assert.equal((await run()).verdict.localRejection?.reason,"missing_evidence");
    assert.equal(calls(),0);
    assert.ok(!fs.existsSync(file(report)));
  }
});
test("a shallow or negative review never authorizes publishing",async t=>{
  for(const text of ["沿用",approval.replace("P1-12","P1-123"),approval.replace(date,"昨日"),approval.replace("沿用","不能沿用"),"拒绝"]){
    const {run,file,calls}=await fixture(t);
    const out=await run(text,undefined,text==="拒绝");
    assert.equal(out.verdict.decision,text==="拒绝"?"FAIL":"UNVERIFIED");
    assert.equal(calls(),1);
    assert.ok(!fs.existsSync(file(report)));
  }
});
test("a concurrent ledger edit survives and prevents publication",async t=>{
  for(const name of [log,csv]){
    const {run,file}=await fixture(t);
    const r=await run(approval,()=>fs.writeFileSync(file(name),"另一个进程的版本"));
    assert.notEqual(r.verdict.decision,"PASS");
    assert.equal(fs.readFileSync(file(name),"utf8"),"另一个进程的版本");
    assert.ok(!fs.existsSync(file(report)));
  }
});
