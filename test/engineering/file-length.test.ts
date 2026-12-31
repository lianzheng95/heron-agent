import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {openContract,evidence,digest} from "../../server/quality.js";
import {markdownBudget} from "../../server/verifier.js";
import {deliver} from "../../server/delivery.js";
import {namedLength,textLength,lengthFeedback} from "../../server/markdown-length.js";

const file="notes/brief.md";
const instruction="请完成一份分析报告。\n1) 写入 "+file+"：≤100 字简报，须有链接。";
const spec=(goal=instruction)=>({goal,inputs:[] as string[],outputs:[file]});
test("bind a single absolute cap to one named workspace output, count code points including URLs",()=>{
  for(const line of ["工作区 "+file+"：≤100 字一页执行摘要，含结论。",
   "C) 工作区 "+file+"：≤100 字的修正版口播稿。","写入 \x60"+file+"\x60: 总长最多 100 字。",
   "- 保存到工作区 "+file+"：全文不超过100字；保留链接。"]){
    assert.equal(namedLength(spec(line)),100,line);
  }
  assert.equal(textLength("📌 你\n\u3000好 https://a.b/"),15);
  const goal=spec();
  const x={contract:goal,stage:"reply" as const,receipts:[],documents:{[file]:"甲".repeat(99)+" 📌\n"},answer:"很长".repeat(1000)};
  assert.deepEqual(markdownBudget(x),{target:file,limit:100,actual:100});
  for(const stage of ["execution","setup"] as const)assert.equal(markdownBudget({...x,stage}),undefined);
  assert.equal(markdownBudget({...x,documents:{}}),undefined);
});
test("no transfer of excerpt, row, source, example or reply limits to the full artifact",()=>{
  for(const g of ["> 写入 "+file+"：≤100 字。","示例\n"+instruction,"请参考“\n"+instruction+"\n”",
    "请解释\n\x60\x60\x60md\n"+instruction+"\n\x60\x60\x60","读取 "+file+"：≤100 字。",
    "不要写入 "+file+"：≤100 字。","写入 other/"+file+"：≤100 字。",
    "写入 "+file+"：≤100 字的摘要片段，另附原文。","写入 "+file+"：≤100 字/行。",
    "写入 "+file+"：每段≤100 字。","写入 "+file+"，答复不超过 100 字。",
    instruction+"不含链接。",instruction+"另有标题最多 20 字。",instruction+"工作区 "+file+"：总长≤200 字。",
    instruction+"字数不限。",instruction+"只计中文。"]){
    assert.equal(namedLength(spec(g)),undefined,g);
    assert.equal(lengthFeedback(spec(g),file,"超".repeat(200)),"",g);
  }
  assert.equal(namedLength({...spec(),inputs:[file]}),undefined);
  assert.equal(namedLength({...spec(),outputs:[file,"x.md"]}),undefined);
  assert.equal(lengthFeedback(spec(),"other.md","a"),"");
});
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-file-length-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const workspaceDir=store.defaultFilesDir(),c=openContract(store,{id:"draft",goal:instruction,sessionId:"here"});
  assert.deepEqual(c.outputs,[file]);assert.equal(c.maxRepairs,undefined);
  const write=(content:string,mode="overwrite",target=file)=>executeTool(store,
    {contract:c,allowedTools:["write_file"],workspaceDir},"write_file",{path:target,content,mode});
  const body=()=>fs.readFileSync(path.join(workspaceDir,file),"utf8");
  return {store,c,write,body,workspaceDir};
}
test("feedback only on a direct full-file write under the current revision, never truncates",async t=>{
  const {store,c,write,body}=setup(t);
  const large="甲".repeat(102)+" \n";
  const first=await write(large);
  assert.equal(first.fileEvidence?.hash,digest(large));assert.equal(body(),large);
  assert.match(first.content[0].text,/102 字符，上限 100，超出 2/);
  assert.doesNotMatch((await write("追加","append")).content[0].text,/上限 100/);
  assert.doesNotMatch((await write(large,"overwrite","notes/other.md")).content[0].text,/上限 100/);
  assert.match((await write("乙".repeat(100))).content[0].text,/剩余 0 字符/);
  openContract(store,{id:c.id,goal:"新任务",sessionId:"here"});
  assert.doesNotMatch((await write(large)).content[0].text,/上限 100/);
});
const verdict=(pass:boolean)=>JSON.stringify({decision:pass?"PASS":"REPAIR_REQUIRED",
 checks:[{target:file,matches:pass,evidence:"合成核对"}],
 issues:pass?[]:[{code:"CONTENT",target:file,detail:"核对结论"}]});
for(const branch of ["regress","approve","reject","revoke"]){
 test("exact review, second repair and publication control "+branch,async t=>{
  const {store,c,write,body,workspaceDir}=setup(t);
  const initial="初".repeat(108),second="次".repeat(96),third="终".repeat(branch==="regress"?101:100);
  await write(initial);
  if(branch==="regress")c.maxRepairs=2;
  let calls=0,allowed=true;
  const result=await deliver(store,c,workspaceDir,"原稿",{model:"local",provider:"offline"},{inputTokens:0,outputTokens:0,costUsd:0},
    {alive:()=>true,started:Date.now(),canWrite:()=>allowed},async (_s,p,object)=>{
      const i=++calls,input=object as any;
      assert.equal(body(),initial);
      if(i%2===0){
        const expected=[initial,second,third][i/2];
        assert.deepEqual(input.lengthCheck,{target:file,actual:expected.length,limit:100});
        assert.equal(input.artifacts[file],expected);
        if(i===4&&branch==="revoke")allowed=false;
        return verdict(i===4&&branch!=="reject");
      }
      assert.deepEqual(input.allowed,[file]);
      if(i===1)assert.match(p,/至少再减 8 字/);
      else assert.match(p,/96 字符，上限 100，仅剩 4 字符/);
      return JSON.stringify({answer:"第"+i+"稿",files:[{path:file,text:i===1?second:third}]});
    });
  assert.equal(result.count,2);
  assert.equal(calls,branch==="regress"?3:4);
  assert.equal(result.verdict.decision==="PASS",branch==="approve");
  assert.equal(body(),branch==="approve"?third:initial);
  if(branch==="regress"){
    assert.equal(result.verdict.localRejection?.reason,"repairs_exhausted");
    assert.match(result.answer,/101/);
  }
  assert.deepEqual(evidence(store,c).filter(e=>e.kind==="claim").map(e=>e.payload.documents[0].hash),
    [initial,second,third].map(s=>digest(s)));
 });
}
