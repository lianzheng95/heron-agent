import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {deliver,parsePatch} from "../../server/delivery.js";
import {repairReceipts,repairRequest} from "../../server/repair-input.js";
import {appendEvidence,evidence,openContract,type Receipt} from "../../server/quality.js";
import {Store} from "../../server/store.js";
import type {Candidate} from "../../server/verifier.js";

const op:Receipt={tool:"read_file",call:"tool_12ab45cd6789ef01",outputHash:"1".repeat(64),status:"ok",
  path:"source.md",hash:"2".repeat(64),excerpt:"第一行\n第二行",queryDigest:"3".repeat(64),
  observedAt:"2026-12-22",bytes:19,complete:true,
  exported:{docId:"a",revision:4,path:"table.xlsx",hash:"4".repeat(64),bytes:12,textExtracted:false},
  billTotals:{month:"2026-02",expense:{count:3,cents:12},income:{count:0,cents:0},neutral:{count:0,cents:0},netCents:-12}};
const sample:Candidate={contract:{goal:"请给出建议，我会保存为 Markdown。",inputs:[],outputs:[]},
  stage:"reply",answer:"原文",documents:{"source.md":"原文件"},receipts:[op]};
const issues=[{code:"SUGGESTION",target:"答复",detail:"建议需要核实"}];

test("the actual write grant determines the repair format across every stage",()=>{
  for(const stage of ["reply","setup","execution",undefined] as const){
    const req=repairRequest({...sample,stage},[],issues);
    assert.match(req.prompt,/本次只改 answer/);
    assert.doesNotMatch(req.prompt,/"path":|"files":|pending|程序计数/);
    assert.equal(req.prompt.includes("不能用路径替代正文"),stage==="reply");
    assert.match(req.prompt,/unverified/);
    assert.deepEqual(req.input.allowed,[]);
    assert.deepEqual(req.input.documents,sample.documents);
  }
});
test("pending and length reminders survive independently of file permissions",()=>{
  for(const paths of [[],["source.md"]]){
    const req=repairRequest({...sample,pending:[{path:"source.md",previous:"初稿"}]},paths,issues,"\n程序计数 123");
    assert.deepEqual(req.input.allowed,paths);
    assert.match(req.prompt,/pending/);
    assert.match(req.prompt,/程序计数 123$/);
    assert.equal(req.prompt.includes('"files":[{'),!!paths.length);
    assert.equal(req.prompt.includes("本次只改 answer"),!paths.length);
  }
});
test("only internal identifiers may be omitted and typed fields stay intact",()=>{
  const saved=structuredClone(sample);
  const {call,outputHash,...visible}=op;
  const request=repairRequest(sample,[],issues);
  assert.deepEqual(request.input.receipts,[visible]);
  assert.deepEqual(sample,saved);
  assert.deepEqual(request.input.issues,issues);
});
test("keep requested hashes, cited prefixes, suffixes and references across receipts",()=>{
  for(const goal of ["审计调用记录","核对 SHA-256","列出工具回执","include outputHash","trace ID"]){
    assert.deepEqual(repairReceipts({...sample,contract:{...sample.contract,goal}},[]),[op]);
    assert.deepEqual(repairReceipts(sample,[{...issues[0],detail:goal}]),[op]);
  }
  for(const ref of [op.call,op.call.slice(-8).toUpperCase(),op.call.slice(0,13),op.outputHash.slice(0,8)]){
    assert.deepEqual(repairReceipts({...sample,answer:ref},[]),[op]);
    assert.deepEqual(repairReceipts({...sample,documents:{x:ref}},[]),[op]);
    const second={...op,call:"tool_0123456789abcdef",excerpt:ref};
    assert.deepEqual(repairReceipts({...sample,receipts:[op,second]},[])[0],op);
  }
});
test("nonstandard or ambiguous operation identifiers fail closed",()=>{
  for(const receipts of [[op,op],[{...op,call:"task:7"}],[{...op,outputHash:"missing"}],[{...op,outputHash:op.hash!}]]){
    assert.deepEqual(repairReceipts({...sample,receipts},[]),receipts);
  }
});
test("valid reply-only and prior empty files forms decode exactly once",()=>{
  const answer='原文 "files" \\n\n结尾\\';
  for(const record of [{answer},{answer,files:[]},{files:[],answer}]){
    const raw=JSON.stringify(record,null,2);
    assert.deepEqual(parsePatch(raw,[]),{answer,files:[]});
    assert.deepEqual(parsePatch("```json\n"+raw+"\n```",[]),{answer,files:[]});
  }
});
test("normalize literal whitespace only inside a complete answer string",()=>{
  const answer='中文 "引号" \\n\r\n表格\t值\n结尾\\';
  for(const suffix of ['}',',"files":[]}']){
    const raw='{"answer":'+JSON.stringify(answer).replace("\\r\\n","\r\n").replace("\\t","\t")+suffix;
    assert.deepEqual(parsePatch(raw,[]),{answer,files:[],normalized:true});
    assert.throws(()=>parsePatch(raw,["x.md"]));
  }
});
test("no salvage of disallowed writes, duplicate fields, unverified replies or truncated JSON",()=>{
  for(const raw of ['{"answer":"a\nb","files":[{"path":"x","text":"y"}]}',
    '{"answer":"ok","files":[{"path":"x","text":"y"}],"files":[]}',
    '{"files":[],"answer":"a","files":[]}','{"answer":"a","answer":"b","files":[]}',
    '{"answer":"a","answer":"b"},"files":[]}', '{"answer":"a","other":0,"files":[]}',
    '{"answer":"a","unverified":true,"files":[]}', '{"answer":"a\nb","unverified":true}',
    '{"answer":"x\\\ny"}','{"answer":"x\ny"','{"answer":"x\\q"}','{"answer":"x\0y"}',
    '{"answer":"x"} trailing','{"answer":"\n"}','{"answer":"x"\n,"files":null}'])
    assert.throws(()=>parsePatch(raw,[]));
});
test("a writer still needs a complete explicit files array and valid original JSON",()=>{
  const allowed=["x.md"];
  assert.throws(()=>parsePatch('{"answer":"x"}',allowed));
  assert.throws(()=>parsePatch('{"answer":"x","files":[{"path":"x.md","text":"a\nb"}]}',allowed));
  const patch={answer:"x",files:[{path:"x.md",text:"a\nb"}]};
  assert.deepEqual(parsePatch(JSON.stringify(patch),allowed),patch);
});

const accepted=JSON.stringify({decision:"PASS",checks:[{target:"答复",matches:true,evidence:"逐字核对"}],issues:[]});
const rejected=JSON.stringify({decision:"REPAIR_REQUIRED",checks:[{target:"答复",matches:false,evidence:"依据不足"}],issues});
function setup(t:TestContext,goal="核对两份材料并给出建议"){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-repair-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const c=openContract(store,{id:"demo",goal});
  const run=(initial:string,invoke:Parameters<typeof deliver>[7])=>
    deliver(store,c,dir,initial,{model:"stub",provider:"test"},{inputTokens:0,outputTokens:0,costUsd:0},
      {alive:()=>true,started:Date.now()},invoke);
  return {store,c,dir,run,events:()=>evidence(store,c)};
}

test("a recovered draft needs fresh independent approval and the gateway keeps the original receipt",async t=>{
  const {store,c,run,events}=setup(t);
  const operation:Receipt={tool:"list_files",status:"ok",call:op.call,outputHash:op.outputHash,excerpt:"清单"};
  appendEvidence(store,c,"operation",operation);
  const seen:string[]=[];
  const result=await run("原文",async(_s,prompt,data:any)=>{
    if(prompt.includes("本次只改 answer")){
      assert.deepEqual(data.receipts,[{tool:"list_files",status:"ok",excerpt:"清单"}]);
      return '{"answer":"修正\n保留","files":[]}';
    }
    seen.push(data.finalReply);
    return seen.length===1?rejected:accepted;
  });
  assert.deepEqual(seen,["原文","修正\n保留"]);
  assert.equal(result.answer,seen[1]);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(result.count,1);
  assert.equal(events().find(x=>x.kind==="repair")?.payload.normalized,true);
  assert.deepEqual(events().find(x=>x.kind==="operation")?.payload,operation);
});
test("an answer-only proposal cannot bypass a second rejection",async t=>{
  const {run,events}=setup(t);
  const result=await run("初稿",async(_s,prompt)=>prompt.includes("本次只改 answer")?'{"answer":"修正稿"}':rejected);
  assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
  assert.doesNotMatch(result.answer,/修正稿/);
  assert.equal(events().filter(x=>x.kind==="verification").length,2);
  assert.deepEqual(events().filter(x=>x.kind==="repair").map(x=>x.payload.status),["proposed","stalled"]);
});
test("a rejected unchanged answer stops before another review",async t=>{
  const {run,events}=setup(t);
  let calls=0;
  const result=await run("相同",async(_s,prompt)=>{
    calls++;
    return prompt.includes("本次只改 answer")?'{"answer":"相同"}':rejected;
  });
  assert.equal(result.count,1);
  assert.equal(calls,2);
  assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
  assert.equal(events().find(x=>x.kind==="repair")?.payload.status,"unchanged");
});
test("file requests with no grant never reach the filesystem",async t=>{
  const {dir,run,events}=setup(t);
  const result=await run("初稿",async(_s,prompt)=>prompt.includes("本次只改 answer")?
    '{"answer":"新稿","files":[{"path":"x.md","text":"未获授权"}]}':rejected);
  assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
  assert.equal(events().find(x=>x.kind==="repair")?.payload.error,"修正范围超出授权");
  assert.equal(fs.existsSync(path.join(dir,"x.md")),false);
});
test("even a simple task cannot publish a corrected table after a semantic veto",async t=>{
  const {run,c}=setup(t,"列一个表格");
  assert.equal(c.mode,"simple");
  let reviews=0;
  const result=await run("|甲|乙|\n|---|---|---|\n|一|二|",async(_s,prompt,data:any)=>{
    assert.doesNotMatch(prompt,/修正候选交付物/);
    assert.equal(data.finalReply,"|甲|乙|\n|---|---|\n|一|二|");
    reviews++;
    return rejected;
  });
  assert.equal(reviews,1);
  assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
});
