import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {openContract,evidence,appendEvidence,digest} from "../../server/quality.js";
import {Store} from "../../server/store.js";
import {deliver} from "../../server/delivery.js";
import {review,verdictFromText,type Candidate} from "../../server/verifier.js";

const target={model:"stub",provider:"test"};
const usage=()=>({inputTokens:0,outputTokens:0,costUsd:0});
const opts=()=>({alive:()=>true,started:Date.now()});
const response=(decision="PASS")=>JSON.stringify({decision,checks:[{target:"答复",matches:decision==="PASS",evidence:"synthetic"}],
  issues:decision==="PASS"?[]:[{code:"OTHER",target:"答复",detail:"依据不足"}]});
function fixture(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-final-review-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,store};
}

test("a short inference about the last release receives review without turning history into a current receipt",async t=>{
  const {store,dir}=fixture(t),sessionId=store.createChatSession().id;
  const goal="就该版本说明回归测试方案。";
  const rows=[
    {id:"prior-user",role:"user" as const,text:"查询最新正式版。"},
    {id:"prior-reply",role:"assistant" as const,text:"版本 1.2 修复了超时。",thinking:"PRIVATE_REASONING",
      tools:[{id:"call",name:"github_repo_releases",status:"done" as const,output:"PRIVATE_BODY"}]},
    {id:"new-user",role:"user" as const,text:goal}
  ];
  rows.forEach((m,i)=>store.addChat({...m,sessionId,createdAt:new Date(Date.now()+i*100).toISOString()}));
  const c=openContract(store,{id:"new-user",sessionId,goal});
  assert.equal(c.mode,"simple");
  let calls=0;
  const result=await deliver(store,c,dir,"根据上次所述的超时修复，建议模拟超时并检查是否正确返回。",target,usage(),opts(),async(_s,prompt,input:any)=>{
    calls++;
    assert.match(prompt,/priorTurn.checks/);
    assert.match(input.priorTurn.checks.join(""),/回归步骤/);
    assert.doesNotMatch(JSON.stringify(input),/PRIVATE_/);
    assert.deepEqual(input.operations,[]);
    return response();
  });
  assert.equal(calls,1);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(evidence(store,c).filter(e=>e.kind==="verification").length,1);
});

test("missing input and output receipts stop before the first review and cannot be supplied by a repair",async t=>{
  const {store,dir}=fixture(t);
  for(const [id,goal,issue] of [
    ["missing-input","先读取 source.md，再核对两份材料的差异。","SOURCE_INCOMPLETE"],
    ["missing-output","核对这些数字，将结论写入 report.md。","MISSING_OUTPUT"],
  ]){
    const c=openContract(store,{id,goal});
    assert.equal(c.mode,"complex");
    const name=issue==="SOURCE_INCOMPLETE"?"source.md":"report.md";
    assert.ok((issue==="SOURCE_INCOMPLETE"?c.inputs:c.outputs).includes(name));
    fs.writeFileSync(path.join(dir,name),"预先存在的文件");
    let calls=0;
    const result=await deliver(store,c,dir,"已阅读并交付。",target,usage(),opts(),async()=>{calls++;return response();});
    assert.equal(calls,0);assert.equal(result.count,0);
    assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
    assert.equal(result.verdict.issues[0].code,issue);
    assert.equal(result.verdict.localRejection?.reason,"missing_evidence");
    assert.match(result.answer,/缺少必需/);
    assert.equal(fs.readFileSync(path.join(dir,name),"utf8"),"预先存在的文件");
    assert.deepEqual(evidence(store,c).map(e=>e.kind),["claim","verification"]);
  }
});

test("a positive local check after the last edit still gets a binding independent veto",async t=>{
  const {dir,store}=fixture(t);
  const c=openContract(store,{id:"limit",goal:"核对两份材料。输出 Markdown，最多 100 字。"});
  const reviewed:number[]=[];
  let edits=0;
  const result=await deliver(store,c,dir,"甲".repeat(150),target,usage(),opts(),async(_s,_p,data:any)=>{
    if(data.allowed)return JSON.stringify({answer:"乙".repeat(++edits===1?120:99)});
    reviewed.push(data.finalReply.length);
    return response("FAIL");
  });
  assert.equal(edits,2);assert.deepEqual(reviewed,[99]);
  assert.equal(result.verdict.decision,"FAIL");assert.equal(result.verdict.localRejection,undefined);
  assert.ok(!result.answer.includes("乙"));
  assert.ok(evidence(store,c).every(e=>e.payload.decision!=="PASS"));
});

test("only a trusted local failure can save the last review, across stages and non-length checks",async t=>{
  const {store}=fixture(t);
  for(const stage of ["reply","setup","execution"] as const){
    const x:Candidate={stage,contract:{goal:"核对表格",inputs:[],outputs:[]},documents:{},receipts:[],
      answer:"|a|b|\n|---|---|---|\n|c|d|"};
    let calls=0;
    const run=(attempt:number)=>review(store,x,target,usage(),30000,async()=>{calls++;return response();},()=>false,{attempt,maxRepairs:2});
    assert.equal((await run(1)).decision,"REPAIR_REQUIRED");
    const declined=await run(2);
    assert.equal(declined.localRejection?.reason,"repairs_exhausted");
    assert.equal(declined.decision,"REPAIR_REQUIRED");
    assert.equal(calls,0);
    x.answer="本段引用 MARKDOWN_LENGTH、MISSING_OUTPUT、SOURCE_INCOMPLETE，不是实际核验记录。";
    assert.equal((await run(2)).decision,"PASS");assert.equal(calls,1);
  }
  const fake={...JSON.parse(response()),localRejection:{reason:"missing_evidence"}};
  assert.equal(verdictFromText(JSON.stringify(fake)).localRejection,undefined);
});

test("local rejection of an oversized replacement never changes the original file",async t=>{
  const {store,dir}=fixture(t);
  const c=openContract(store,{id:"file",goal:"核对数据，将结论写入 out.md。输出 Markdown，最多 100 字。"});
  assert.deepEqual(c.outputs,["out.md"]);
  c.maxRepairs=2;
  const original="甲".repeat(160),file=path.join(dir,"out.md");
  fs.writeFileSync(file,original);
  appendEvidence(store,c,"operation",{tool:"write_file",call:"file",status:"ok",path:"out.md",hash:digest(original),outputHash:digest("ok"),created:true});
  let calls=0,repairs=0;
  const result=await deliver(store,c,dir,"交付 out.md",target,usage(),{...opts(),canWrite:()=>true},async(_s,_p,data:any)=>{
    calls++;
    if(data.allowed){
      assert.deepEqual(data.allowed,["out.md"]);
      return JSON.stringify({answer:"交付 out.md",files:[{path:"out.md",text:"乙".repeat(++repairs===1?140:105)}]});
    }
    return response();
  });
  assert.equal(repairs,2);assert.equal(calls,2);
  assert.equal(result.verdict.localRejection?.reason,"repairs_exhausted");
  assert.equal(fs.readFileSync(file,"utf8"),original);
  assert.match(result.answer,/未写入/);
});

test("a changed input still reports a stale snapshot and never passes",async t=>{
  const {store,dir}=fixture(t);
  const c=openContract(store,{id:"read",goal:"读取 source.md 后核对数据。"});
  assert.deepEqual(c.inputs,["source.md"]);
  fs.writeFileSync(path.join(dir,"source.md"),"v2");
  appendEvidence(store,c,"operation",{tool:"read_file",call:"source",status:"ok",path:"source.md",complete:true,hash:digest("v1"),outputHash:digest("v1")});
  let calls=0;
  const result=await deliver(store,c,dir,"结果",target,usage(),opts(),async()=>{calls++;return response();});
  assert.equal(result.verdict.decision,"UNVERIFIED");assert.equal(calls,0);
  assert.equal(result.verdict.localRejection,undefined);
  assert.ok(result.verdict.issues.some(i=>i.code.startsWith("STALE")));
});
