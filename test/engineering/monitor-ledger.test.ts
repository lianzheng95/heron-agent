import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {deliver,repairSet} from "../../server/delivery.js";
import {executeTool} from "../../server/gateway.js";
import {appendEvidence,digest,evidence,openContract,parseContract} from "../../server/quality.js";
import {inspect,reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {dedupeLedgers,monitorLedgerHint,singleSkipLine} from "../../server/monitor-ledger.js";

const file="ops/history.md";
const intent="每次触发先读 "+file+" 去重，再判断级别。所有记录追加写入 "+file+"，不覆盖历史。不属于高优先级的只在台账记一行，不发告警。";
const prior="原记录🧾\r\n".repeat(3000)+"唯一末条\n";
const delta="- 低相关的一条观察\n";

function fixture(t:TestContext,initial:string|undefined,goal=intent){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-monitor-"));
  const store=new Store(path.join(dir,"store")),root=path.join(dir,"files");
  const name=path.join(root,file);
  fs.mkdirSync(path.dirname(name),{recursive:true});
  if(initial!==undefined)fs.writeFileSync(name,initial);
  const contract=openContract(store,{id:"job",runId:"job",taskId:"event",goal});
  const drafts=new RunDrafts(contract.id,root);
  t.after(()=>{drafts.discard();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const ctx={contract,runId:contract.id,taskId:contract.taskId,drafts,workspaceDir:root,allowedTools:["read_file","write_file"]};
  const read=()=>executeTool(store,ctx,"read_file",{path:file});
  const write=(content:string,mode="append")=>executeTool(store,ctx,"write_file",{path:file,content,mode});
  const action=(a:unknown)=>appendEvidence(store,contract,"action",a);
  action({tool:"monitor_event",taskId:contract.taskId,title:"本次事件"});
  const skip=()=>{
    action({tool:"worker_run",skipped:true,finishConfirmed:true});
    const log=drafts.silentLog(goal);
    assert.ok(log);
    action(log);
  };
  const snapshot=()=>snapshotCandidate(store,contract,root,"跳过原因",drafts);
  let calls=0;
  const run=async()=> {
    const result=await deliver(store,contract,root,"跳过原因",{model:"test",provider:"test"},
      {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),drafts,canWrite:()=>true,alive:()=>true},
      async(_s,_prompt,input:any)=>{
        calls++;
        assert.equal(input.logAddition,delta);
        return JSON.stringify({decision:"PASS",checks:[{target:file,matches:true,evidence:"合成样本"}],issues:[]});
      });
    return {calls,verdict:result.verdict,disk:fs.readFileSync(name,"utf8")};
  };
  return {read,write,skip,snapshot,run,drafts,store,contract,name};
}

test("a deduplication request binds the named input only during execution",()=>{
  assert.deepEqual(parseContract(intent).inputs,[file]);
  assert.deepEqual(parseContract(intent).outputs,[file]);
  assert.deepEqual(parseContract(intent,undefined,true).inputs,[]);
  assert.deepEqual(parseContract("先读工作区 “ops/history.md” 去重，再处理").outputs,[]);
  for(const g of ["先读工作区 “ops/history.md” 去重，再处理","【去重与追加】处理前先读 ops/history.md。","先读 "+file+"，按 dedupe_key 去重"]){
    assert.deepEqual(dedupeLedgers(g),[file]);
  }
  assert.deepEqual(dedupeLedgers("1) 先读 records/items.jsonl 去重。"),["records/items.jsonl"]);
  for(const g of ["示例：先读 x.md 去重","禁止先读 x.md 去重","先读 /tmp/x.md 去重","先读 ../x.md 去重","先读台账去重，参考在线表格","若有必要，先读 x.md 去重","先读 x.md，再写 y.md"]){
    assert.deepEqual(dedupeLedgers(g),[],g);
    assert.equal(monitorLedgerHint(g),"");
  }
  assert.match(monitorLedgerHint(intent),/cancelled/);
  assert.equal(singleSkipLine("高优先级事件写多行，其他条目每条一行。"),false);
});

test("a complete original is presented once and only the verified appended suffix is displayed on a long readback",async t=>{
  const {read,write,snapshot,store,contract}=fixture(t,prior);
  assert.equal((await read()).fileEvidence?.complete,true);
  const repeat=await read();
  assert.equal(repeat.fileEvidence?.previouslyReturned,true);
  assert.equal(repeat.fileEvidence?.complete,false);
  assert.ok(repeat.fileEvidence!.displayedChars!<=1024);
  assert.ok(repeat.content[0].text.endsWith(prior.slice(repeat.fileEvidence?.displayedFrom)));
  assert.match(repeat.content[0].text,/唯一末条/);
  await write(delta);await write("补充\n");
  const after=await read();
  assert.equal(after.fileEvidence?.complete,false);
  assert.equal(after.fileEvidence?.displayedChars,delta.length+3);
  assert.equal(after.fileEvidence?.displayedFrom,prior.length);
  assert.match(after.content[0].text,/仅回读本轮追加部分/);
  assert.ok(after.content[0].text.endsWith(delta+"补充\n"));
  const x=snapshot(),input=reviewInput(x);
  assert.equal(inspect(x).decision,"PASS");
  assert.equal(input.operations[0].priorPrefixChars,prior.length);
  assert.equal(input.operations[0].excerpt,undefined);
  assert.equal(input.operations.at(-1)?.displayedFrom,prior.length);
  assert.equal(input.artifacts[file],prior+delta+"补充\n");
  assert.equal(JSON.stringify(input).split("唯一末条").length,2);
  assert.ok(!JSON.stringify(evidence(store,contract)).includes("唯一末条"));
  assert.ok(inspect({...x,answer:"全部已回读"}).issues.some(i=>i.code==="FALSE_READ"));
  assert.deepEqual(repairSet(x,{decision:"REPAIR_REQUIRED",issues:[{target:file,code:"wrong",detail:"错"}]}),[]);
});

test("a repeated ledger tail never splits an emoji and a changed version gets no repeat claim",async t=>{
  const text="x".repeat(15000)+"🧾"+"y".repeat(1023);
  const {read,name}=fixture(t,text);
  await read();
  const repeat=await read();
  assert.equal(repeat.fileEvidence?.displayedFrom,15002);
  assert.equal(repeat.fileEvidence?.displayedChars,1023);
  fs.writeFileSync(name,text+"不同");
  const changed=await read();
  assert.equal(changed.fileEvidence?.complete,true);
  assert.equal(changed.fileEvidence?.displayedFrom,undefined);
  assert.equal(changed.fileEvidence?.previouslyReturned,undefined);
});

test("correct skip requires independent review and preserves the historical bytes",async t=>{
  const {read,write,skip,run}=fixture(t,prior);
  await read();await write(delta);skip();
  const result=await run();
  assert.equal(result.calls,1);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(result.disk,prior+delta);
});

test("multiple skip lines stop before review, but a normal alert remains reviewable",async t=>{
  const {read,write,skip,run,snapshot}=fixture(t,prior);
  await read();await write("\n## 标题\r\n"+delta);
  assert.equal(inspect(snapshot()).decision,"PASS");
  skip();
  assert.equal(inspect(snapshot()).issues[0].code,"SILENT_LOG_LINES");
  const result=await run();
  assert.equal(result.calls,0);
  assert.equal(result.verdict.decision,"UNVERIFIED");
  assert.equal(result.disk,prior);
});

test("the current write or a later full read cannot substitute for the original",async t=>{
  for(const data of ["没读\n","长".repeat(30_001),"password: hidden\n"]){
    const {read,write,snapshot}=fixture(t,data);
    if(data!=="没读\n")await read();
    await write(delta);
    assert.equal((await read()).fileEvidence?.displayedFrom,undefined);
    const x=snapshot();
    assert.equal(inspect(x).issues[0].code,"LEDGER_HISTORY");
    assert.ok(reviewInput(x).operations.every(op=>op.priorPrefixChars===undefined));
  }
});

test("invalid intermediate receipts, changed content, and overwrite prevent a prefix claim",async t=>{
  const {read,write,snapshot}=fixture(t,prior);
  await read();await write(delta);await write("尾\n");
  const x=snapshot();
  for(const broken of [{...x,documents:{[file]:prior+delta+"篡改\n"}},
    {...x,receipts:x.receipts.map((r,i)=>i===1?{...r,hash:digest("替换")}:r)},
    {...x,receipts:x.receipts.map((r,i)=>i===0?{...r,bytes:r.bytes!-1}:r)}]){
    assert.equal(inspect(broken).issues[0].code,"LEDGER_HISTORY");
    assert.ok(reviewInput(broken).operations.every(op=>op.priorPrefixChars===undefined));
  }
  await write(prior+delta,"overwrite");
  assert.equal((await read()).fileEvidence?.displayedFrom,undefined);
  assert.equal(inspect(snapshot()).issues[0].code,"LEDGER_HISTORY");
});

test("a first creation does not invent a read, and an unrelated contract keeps the normal readback",async t=>{
  const first=fixture(t,undefined);
  assert.equal((await first.read()).isError,true);
  await first.write(delta);
  assert.equal(inspect(first.snapshot()).decision,"PASS");
  assert.ok(reviewInput(first.snapshot()).operations.every(r=>!r.readBeforeWrite));
  const other=fixture(t,prior,"读取 "+file+"，追加写入 "+file+"。");
  await other.read();await other.write(delta);
  const result=await other.read();
  assert.equal(result.fileEvidence?.displayedFrom,undefined);
  assert.equal(result.fileEvidence?.displayedChars,12000);
  assert.equal(reviewInput(other.snapshot()).operations[0].excerpt,prior);
});
