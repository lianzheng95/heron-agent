import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {deliver,repairSet} from "../../server/delivery.js";
import {executeTool} from "../../server/gateway.js";
import {digest,evidence,fileState,openContract} from "../../server/quality.js";
import {inspect,reviewInput,snapshotCandidate,repairBase} from "../../server/verifier.js";
import {outputVersions,versionPolicy} from "../../server/output-versions.js";

const day="2026-01-14",old="out/"+day+"-report.md",second=old.replace(".md","-2.md");
const dated="每天写入 out/<YYYY-MM-DD>-report.md。";
const rule="保留历史版本，不覆盖既有文件，若同日已存在则文件名加 -2 等后缀。";
const commute="保留历史版本。同日重复执行不覆盖旧稿。";
const collision="每天写入 out/<YYYY-MM-DD>-report.md（YYYY-MM-DD 为本地当天日期，文件已存在时另起当日新文件，不覆盖、不删除历史版本）。";

function testRun(t:TestContext,goal=dated+rule){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-evidence-"));
  const store=new Store(path.join(dir,"store"));
  const root=path.join(dir,"workspace");
  fs.mkdirSync(path.join(root,"out"),{recursive:true});
  t.after(()=>{store.close();fs.rmSync(dir,{force:true,recursive:true});});
  const c=openContract(store,{id:"run",runId:"run",taskId:"task",goal,executionDate:day});
  const drafts=new RunDrafts(c.id,root);
  const ctx={contract:c,runId:c.id,taskId:c.taskId,drafts,workspaceDir:root,allowedTools:["read_file","write_file","list_files"]};
  const call=(name:string,file:string,content?:string,mode?:string)=>executeTool(store,ctx,name,{path:file,content,mode});
  const write=(file:string,text="候选")=>call("write_file",file,text);
  const read=(file:string)=>call("read_file",file);
  const disk=(name:string)=>path.join(root,name);
  const seed=(name:string,text:string)=>fs.writeFileSync(disk(name),text);
  const list=()=>call("list_files","out");
  const candidate=(answer="本次完成")=>snapshotCandidate(store,c,root,answer,drafts);
  const reviewed=async(check:(input:any)=>void=()=>{})=>deliver(store,c,root,"本次完成",{model:"test",provider:"test"},
    {inputTokens:0,outputTokens:0,costUsd:0},{drafts,alive:()=>true,canWrite:()=>true,started:Date.now()},
    async (_store,_prompt,input)=>{
      check(input);
      return JSON.stringify({checks:[{target:"交付",matches:true,evidence:"文件"}],decision:"PASS",issues:[]});
    });
  return {store,c,ctx,drafts,call,read,write,seed,list,candidate,disk,reviewed};
}
test("a dated file with an explicit new-file collision rule requires a real prior listing and preserves the original",async t=>{
  const {list,seed,write,candidate,disk,reviewed}=testRun(t,collision);
  seed(old,"原文");
  await list();
  await write(second,"下一版");
  const x=candidate(second);
  assert.deepEqual(reviewInput(x).versionedOutputs,[{original:old,actual:second,listingIndex:1,writeIndex:2,version:2}]);
  assert.ok(inspect({...x,receipts:x.receipts.slice(1)}).issues.some(i=>i.code==="MISSING_OUTPUT"));
  assert.equal((await reviewed()).verdict.decision,"PASS");
  assert.equal(fs.readFileSync(disk(old),"utf8"),"原文");
  assert.equal(fs.readFileSync(disk(second),"utf8"),"下一版");
});

test("the rule cannot change another deliverable, a fixed name, a skip request or a prescribed suffix",()=>{
  const c={goal:collision,executionDate:day,inputs:[],outputs:[old]};
  assert.equal(versionPolicy(c),"number-or-v");
  assert.equal(versionPolicy({...c,goal:c.goal.replace("文件已存在时另起当日","如同名文件已存在则另建当天")}),"number-or-v");
  assert.equal(versionPolicy({...c,outputs:[old,"daily.md"]}),undefined);
  assert.equal(versionPolicy({...c,inputs:[old]}),undefined);
  for(const goal of [collision+"文件名固定。",collision+"禁止另起。",collision+"同日已存在就跳过。",
    collision+"使用指定后缀。",collision.replace("另起当日新文件，",""),collision.replace("不删除历史版本","删除历史版本"),
    dated+"示例文件已存在时另起当日新文件，不覆盖、不删除历史版本。",
    collision.replace("文件已存在时","输入 input.md 文件已存在时"),"示例："+collision,
    collision.replace("文件已存在时","输入文件已存在时"),collision.replace("文件已存在时","并非文件已存在时")]){
    assert.equal(versionPolicy({...c,goal}),undefined,goal);
  }
});

test("first write provenance and repair content are checked independently",async t=>{
  const {write,candidate,seed}=testRun(t,dated);
  await write(old,"初稿");await write(old,"中间版");
  seed(second,"上轮保留");await write(second,"本轮替换");
  const x=candidate();
  const input=reviewInput({...x,pending:[{path:old,previous:"中间版"},{path:second,previous:"本轮替换"}]});
  assert.deepEqual(input.pending?.map(({origin,firstWriteIndex,baseWriteIndex,createdByFirstWrite})=>
    [origin,firstWriteIndex,baseWriteIndex,createdByFirstWrite]),[["staged",1,2,true],["staged",3,3,false]]);
  assert.equal(repairBase(x.receipts,old,"初稿").origin,"unknown");
  assert.equal(repairBase(x.receipts,"another.md","中间版").origin,"unknown");
  const mixed=x.receipts.map((r,i)=>i===0?{...r,staged:false}:r);
  assert.equal(repairBase(mixed,old,"中间版").origin,"unknown");
});

test("a directory observed before creating the next version resolves the dated output only for review",async t=>{
  const {seed,list,write,disk,candidate,reviewed}=testRun(t);
  seed(old,"原文");
  await list();
  await write(second);
  await write(second,"二稿");
  const x=candidate();
  assert.equal(inspect(x).decision,"PASS");
  assert.deepEqual(x.contract.outputs,[old]);
  assert.deepEqual(reviewInput(x).versionedOutputs,[{original:old,actual:second,listingIndex:1,writeIndex:2,version:2}]);
  assert.deepEqual(repairSet(x,{decision:"REPAIR_REQUIRED",issues:[{code:"wrong",target:second,detail:"修正"}]}),[]);
  const out=await reviewed(input=>{
    assert.equal(input.artifacts[second],"二稿");
    assert.equal(input.versionedOutputs[0].original,old);
    assert.ok(!fs.existsSync(disk(second)));
  });
  assert.equal(out.verdict.decision,"PASS");
  assert.equal(fs.readFileSync(disk(second),"utf8"),"二稿");
  assert.equal(fs.readFileSync(disk(old),"utf8"),"原文");
});

test("when the naming style is open, the observed v series must be consecutive",async t=>{
  const {seed,list,write,candidate}=testRun(t,dated+commute);
  seed(old,"one");seed(old.replace(".md","-v2.md"),"two");
  await list();
  await write(old.replace(".md","-v3.md"));
  assert.equal(reviewInput(candidate()).versionedOutputs?.[0].version,3);
  assert.equal(inspect(candidate()).decision,"PASS");
});

for(const failure of ["late","forged","wrongDir","gap","wrongDate","otherStyle","conflict","forbidden","noRule","two","append","chat","untouched"]){
  test("literal obligation stays active on "+failure,async t=>{
    const {seed,list,write,call,candidate}=testRun(t,dated+(failure==="noRule"?"保留历史版本。":rule)+
      (failure==="conflict"?"固定文件名。":failure==="forbidden"?"禁止另存。":""));
    seed(old,"旧版");
    if(failure!=="late")await list();
    const actual=failure==="wrongDir"?second.slice(4):failure==="gap"?second.replace("-2.md","-3.md"):
      failure==="otherStyle"?second.replace("-2.md","-v2.md"):failure==="wrongDate"?second.replace(day,"2026-01-13"):second;
    if(failure==="append")await call("write_file",actual,"new","append");
    else if(failure!=="untouched")await write(actual);
    if(failure==="late")await list();
    if(failure==="two")await write(second.replace("-2.md","-3.md"));
    const x=candidate();
    if(failure==="forged"){
      assert.match(x.receipts[0].excerpt??"",/report\.md/);
      delete x.receipts[0].listedPathHashes;
    }
    if(failure==="chat")x.stage="reply";
    assert.deepEqual(outputVersions(x.contract,x.receipts,x.stage).resolved,[]);
    assert.ok(inspect(x).issues.some(i=>i.code==="MISSING_OUTPUT"));
  });
}

test("skip instructions supersede general versioning, and gaps in higher numbers are not backfilled",async t=>{
  const skipped=testRun(t,dated+rule+"同日已存在就直接跳过。");
  const gap=testRun(t);
  for(const run of [skipped,gap]){
    run.seed(old,"第一版");
    if(run===gap)run.seed(second.replace("-2.md","-3.md"),"第三版");
    await run.list();await run.write(second);
    assert.ok(inspect(run.candidate()).issues.some(i=>i.code==="MISSING_OUTPUT"));
  }
});

test("all prior versions must survive publication",async t=>{
  const {seed,list,write,reviewed,disk}=testRun(t);
  seed(old,"第一版");seed(second,"第二版");await list();
  const third=second.replace("-2.md","-3.md");
  await write(third);
  const result=await reviewed(()=>fs.unlinkSync(disk(second)));
  assert.equal(result.verdict.issues[0].code,"STALE");
  assert.ok(!fs.existsSync(disk(third)));
});

test("a version still needs content, correct reply and a stable original",async t=>{
  const {seed,list,write,candidate,reviewed,disk}=testRun(t,dated+rule+"回复中列出交付文件。");
  seed(old,"旧稿");await list();await write(second," ");
  const x=inspect(candidate(old));
  assert.ok(x.issues.some(i=>i.code==="UNLISTED"));
  assert.ok(x.issues.some(i=>i.code==="EMPTY"));
  await write(second);
  assert.equal(inspect(candidate(second)).decision,"PASS");
  fs.unlinkSync(disk(old));
  const v=await reviewed();
  assert.notEqual(v.verdict.decision,"PASS");
  assert.ok(!fs.existsSync(disk(second)));
});

for(const target of [old,second])test("never publish over preserved content: "+target,async t=>{
  const {seed,list,write,candidate,reviewed,disk}=testRun(t);
  seed(old,"原文");seed(second,"原文");await list();await write(target);
  assert.equal(inspect(candidate()).issues[0]?.code,"HISTORY_OVERWRITE");
  assert.notEqual((await reviewed()).verdict.decision,"PASS");
  assert.equal(fs.readFileSync(disk(target),"utf8"),"原文");
});

const required="每天读取 records.md，写入 daily.md。";
test("required text fits a bounded extension and a repeated short read cannot erase full evidence",async t=>{
  const {read,write,candidate,seed,store,c}=testRun(t,required);
  const body="字".repeat(25_850)+"末尾凭据";
  seed("records.md",body);
  const first=await read("records.md"),repeat=await read("records.md");
  assert.equal(first.fileEvidence?.complete,true);
  assert.equal(first.fileEvidence?.displayedChars,body.length);
  assert.ok(first.content[0].text.endsWith("末尾凭据"));
  assert.equal(repeat.fileEvidence?.complete,false);
  assert.equal(repeat.fileEvidence?.previouslyReturned,true);
  assert.equal(repeat.fileEvidence?.displayedChars,12000);
  assert.doesNotMatch(repeat.content[0].text,/末尾凭据/);
  await write("daily.md","更新");
  const x=candidate();
  assert.equal(inspect(x).decision,"PASS");
  assert.equal(reviewInput(x).sources["records.md"],body);
  const state=fileState(evidence(store,c)).get("records.md")!;
  assert.equal(state.read?.hash,digest(body));
  assert.equal(state.read?.complete,true);
  const repeatOnly=fileState([{kind:"operation",payload:x.receipts[1]}]);
  assert.equal(repeatOnly.get("records.md")?.read?.complete,false);
  seed("records.md","变"+body.slice(1));
  assert.ok(inspect(candidate()).issues.some(i=>i.code==="STALE_SOURCE"));
  const changed=await read("records.md");
  assert.equal(changed.fileEvidence?.complete,false);
  assert.ok(inspect(candidate()).issues.some(i=>i.code==="SOURCE_INCOMPLETE"));
});

test("only a declared, complete background input can use the extra 18k per-run allowance",async t=>{
  const {read,seed,store,ctx,candidate}=testRun(t,"每天读取 records.md、extra.csv、huge.md。");
  seed("records.md","r".repeat(30_000));
  seed("extra.csv","e".repeat(12_001));
  seed("huge.md","h".repeat(30_001));
  seed("optional.md","n".repeat(16_000));
  for(const file of ["optional.md","huge.md"]){
    assert.equal((await read(file)).fileEvidence?.displayedChars,12_000);
  }
  const chat=await executeTool(store,{...ctx,drafts:undefined},"read_file",{path:"records.md"});
  assert.equal(chat.fileEvidence?.complete,false);
  assert.equal((await read("records.md")).fileEvidence?.displayedChars,30_000);
  assert.equal((await read("extra.csv")).fileEvidence?.complete,false);
  assert.notEqual(inspect(candidate()).decision,"PASS");
});

test("a write interrupts read history even when its bytes match",async t=>{
  const {read,write,seed,candidate}=testRun(t,required);
  const text="x".repeat(17_000);
  seed("records.md",text);
  assert.equal((await read("records.md")).fileEvidence?.complete,true);
  await write("records.md",text);
  const after=await read("records.md");
  assert.equal(after.fileEvidence?.complete,false);
  assert.equal(after.fileEvidence?.previouslyReturned,undefined);
  assert.ok(inspect(candidate("全部已回读")).issues.some(i=>i.code==="FALSE_READ"));
});
