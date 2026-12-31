import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {deliver} from "../../server/delivery.js";
import {executeTool} from "../../server/gateway.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {appendEvidence,digest,evidence,getContract,openContract} from "../../server/quality.js";
import {workerReceipt} from "../../server/worker-receipt.js";

function fixture(t:TestContext,goal="核对金额，写入 a.md。"){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-worker-draft-"));
  const store=new Store(path.join(dir,"db"));
  const root=path.join(dir,"ws");
  fs.mkdirSync(root);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const c=openContract(store,{id:"trial",runId:"trial",taskId:"one",goal});
  const drafts=new RunDrafts(c.id,root);
  const ctx={contract:c,runId:c.id,workspaceDir:root,allowedTools:["write_file","list_files","read_file"],drafts};
  const call=(tool:string,name:string,content?:string,mode?:string)=>executeTool(store,ctx,tool,{path:name,content,mode});
  const records=()=>evidence(store,c);
  const write=(text:string,file="a.md")=>call("write_file",file,text);
  const disk=(name="a.md")=>path.join(root,name);
  const read=(name="a.md")=>fs.readFileSync(disk(name),"utf8");
  const seed=(text:string,name="a.md")=>fs.writeFileSync(disk(name),text);
  const run=(sequence:((input:any)=>any)[],overrides={})=>deliver(store,c,root,"核对结果见文件。",{model:"test",provider:"test"},
    {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:Date.now(),canWrite:()=>true,drafts,...overrides},
    async (_store,_prompt,input)=>JSON.stringify(sequence.shift()!(input)));
  return {dir,store,root,c,drafts,ctx,call,write,read,seed,disk,records,run};
}
const checks=[{target:"金额",matches:true,evidence:"数据与合计"}];
const pass=()=>({checks,decision:"PASS",issues:[]});
const refuse=()=>({checks,decision:"UNVERIFIED",issues:[{code:"NO_PROOF",target:"a.md",detail:"凭据不足"}]});

test("nested drafts are listable and readable only within the same run, without creating parents",async t=>{
  const {store,root,ctx,drafts,call,write}=fixture(t);
  const result=await write("草稿","new/sub/a.md");
  assert.equal(result.isError,false);
  assert.equal(result.fileEvidence?.staged,true);
  assert.match((await call("list_files",".")).content[0].text,/new/);
  assert.match((await call("list_files","new")).content[0].text,/new\/sub/);
  assert.match((await call("list_files","new/sub")).content[0].text,/6B.*new\/sub\/a.md/);
  assert.equal((await call("read_file","new/sub/a.md")).fileEvidence?.hash,digest("草稿"));
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.equal((await executeTool(store,{...ctx,drafts:undefined},"read_file",{path:"new/sub/a.md"})).isError,true);
  assert.equal((await executeTool(store,{...ctx,runId:"wrong"},"write_file",{path:"b.md",content:"x"})).isError,true);
  drafts.discard();
  assert.equal((await write("迟到")).isError,true);
  assert.deepEqual(fs.readdirSync(root),[]);
});

test("two appends share a staged version, preserve the original input and publish once after review",async t=>{
  const {call,run,read,seed,records,drafts}=fixture(t);
  seed("原有\n");
  await call("read_file","a.md");
  for(const n of [1,2])assert.equal((await call("write_file","a.md",n+"\n","append")).isError,false);
  const full="原有\n1\n2\n";
  assert.equal((await call("read_file","a.md")).fileEvidence?.hash,digest(full));
  const result=await run([input=>{
    assert.equal(read(),"原有\n");
    assert.equal(input.artifacts["a.md"],full);
    assert.equal(input.operations[0].excerpt,"原有\n");
    assert.equal(input.operations[1].staged,true);
    return pass();
  }]);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(read(),full);
  assert.equal(drafts.discard(),false);
  assert.deepEqual(records().filter(e=>e.kind==="artifact").map(e=>e.payload.files[0].hash),[digest(full)]);
});

test("rejected initial drafts never replace old text or create new files",async t=>{
  const {seed,read,write,disk,records,run}=fixture(t);
  seed("上一版");
  await write("无依据");
  await write("旁稿","out/b.md");
  const result=await run([refuse]);
  assert.notEqual(result.verdict.decision,"PASS");
  assert.equal(read(),"上一版");
  assert.ok(!fs.existsSync(disk("out")));
  assert.ok(!records().some(e=>e.kind==="artifact"&&e.payload.status==="published"));
});

test("publish a new nested file only when its reviewed version is still current",async t=>{
  const {write,read,disk,run,root}=fixture(t,"写入 out/a.md。");
  await write("新版本","out/a.md");
  const result=await run([()=>{assert.deepEqual(fs.readdirSync(root),[]);return pass();}]);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(read("out/a.md"),"新版本");
  assert.deepEqual(fs.readdirSync(disk("out")),["a.md"]);
});
test("a second run cannot replace the first verified commit from the same initial bytes",async t=>{
  const {root,seed,write,run,read}=fixture(t);
  seed("起点");
  await write("晚发布");
  const other=new RunDrafts("other",root);
  other.write(root,"a.md","先发布","overwrite");
  const result=await run([()=>{
    other.commit({"a.md":"先发布"},()=>true,()=>{});
    return pass();
  }]);
  assert.equal(result.verdict.issues[0].code,"STALE");
  assert.equal(read(),"先发布");
});
test("an interrupted run cannot turn a lost draft into a published receipt using equal disk bytes",async t=>{
  const {seed,write,drafts,run}=fixture(t);
  seed("相同内容");
  await write("相同内容");
  drafts.discard();
  const result=await run([pass],{drafts:undefined});
  assert.equal(result.verdict.issues[0].code,"STALE");
});
test("reviewed repairs replace only the draft and save the final version",async t=>{
  const {seed,read,write,run,records}=fixture(t);
  seed("上一版");
  await write("错误");
  const result=await run([
    ()=>({checks,decision:"REPAIR_REQUIRED",issues:[{code:"AMOUNT",target:"a.md",detail:"合计有误"}]}),
    ()=>({answer:"已修正",files:[{path:"a.md",text:"更正后"}]}),
    input=>{assert.equal(read(),"上一版");assert.equal(input.artifacts["a.md"],"更正后");return pass();},
  ]);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(read(),"更正后");
  assert.equal(records().find(e=>e.kind==="artifact")?.payload.files[0].hash,digest("更正后"));
});

for(const kind of ["edit","create","cancel","revoke","budget","source"])test("refuse publish after "+kind,async t=>{
  if(kind==="budget"){
    const previous=process.env.RUN_MAX_RUNTIME_MS;
    process.env.RUN_MAX_RUNTIME_MS="60000";
    t.after(()=>{if(previous===undefined)delete process.env.RUN_MAX_RUNTIME_MS;else process.env.RUN_MAX_RUNTIME_MS=previous;});
  }
  const {call,write,seed,read,run}=fixture(t);
  if(kind!=="create")seed("初始");
  if(kind==="source"){seed("输入","in.txt");await call("read_file","in.txt");}
  await write("候选");
  let alive=true,writable=true;
  const result=await run([()=>{
    if(kind==="edit"||kind==="create")seed("他人版本");
    if(kind==="source")seed("新版输入","in.txt");
    if(kind==="cancel")alive=false;
    if(kind==="revoke")writable=false;
    return pass();
  }],{alive:()=>alive,canWrite:()=>writable,...(kind==="budget"?{started:0}:{})});
  assert.notEqual(result.verdict.decision,"PASS");
  assert.equal(read(),kind==="edit"||kind==="create"?"他人版本":"初始");
});

test("a changed source between reading and staging cannot be silently adopted as the baseline",async t=>{
  const {seed,read,write,call}=fixture(t);
  seed("旧版");
  await call("read_file","a.md");
  seed("改动");
  assert.equal((await write("过期")).isError,true);
  assert.equal(read(),"改动");
});

test("drafts cannot bypass path, file type, link, or ownership controls",async t=>{
  const {dir,root,ctx,store,write,disk,seed,read}=fixture(t);
  seed("protected");
  fs.linkSync(disk(),disk("alias.md"));
  fs.symlinkSync(path.join(dir,"db"),disk("escape"),"junction");
  for(const name of ["../a.md",".git/a.md",".env.txt","secrets.json","no.exe","escape/a.md","alias.md","a.md","x\0y.md"]){
    assert.equal((await write("bad",name)).isError,true,name);
  }
  for(const patch of [{allowedTools:[]},{workspaceDir:dir},{contract:undefined}]){
    assert.equal((await executeTool(store,{...ctx,...patch},"write_file",{path:"b.md",content:"bad"})).isError,true);
  }
  assert.equal(read(),"protected");
  assert.ok(!fs.existsSync(path.join(root,"b.md")));
});

test("publish revalidates parent links and paths after staging",async t=>{
  const {dir,disk,write,seed,read,run}=fixture(t);
  seed("before");
  await write("after");
  await write("other","out/b.md");
  const result=await run([()=>{fs.symlinkSync(path.join(dir,"db"),disk("out"),"junction");return pass();}]);
  assert.notEqual(result.verdict.decision,"PASS");
  assert.equal(read(),"before");
  assert.ok(!fs.existsSync(path.join(dir,"db","b.md")));
});

for(const collaborate of [false,true])test("late commit failure reverses only owned versions, collaborator="+collaborate,async t=>{
  const {write,seed,read,drafts,disk,root}=fixture(t);
  seed("原始");
  await write("替换");
  await write("新增","b.md");
  assert.throws(()=>drafts.commit({"a.md":"替换","b.md":"新增"},()=>true,()=>{
    if(collaborate)seed("外部编辑");
    throw Error("record failed");
  }),/record failed/);
  assert.equal(read(),collaborate?"外部编辑":"原始");
  assert.ok(!fs.existsSync(disk("b.md")));
  assert.deepEqual(fs.readdirSync(root),["a.md"]);
  assert.deepEqual(drafts.unresolved,collaborate?["a.md"]:[]);
});

const monitorIntent="低相关事件只在台账 a.md 中记一行，不发告警。";
for(const outcome of ["pass","refuse","userCancel","alreadyNotified","noProof"]){
  test("a skipped item may keep a verified, silent log only: "+outcome,async t=>{
    const {c,drafts,seed,read,records,run,store,call}=fixture(t,monitorIntent);
    seed("旧内容\n");
    await call("write_file","a.md","不相关\n","append");
    const trace={runId:c.id,taskId:"one",systemPrompt:"",userMessage:"",startedAt:new Date().toISOString(),
      result:{status:"cancelled",reason:"无需告警"},
      messages:[{role:"tool",toolCalls:[{name:"finish_task",args:'{"status":"cancelled"}',result:"已取消该任务。",isError:false}]}]};
    const proof=workerReceipt({status:"cancelled",reason:"无需告警",trace},c.id,"one");
    assert.ok(proof?.skipped&&proof.finishConfirmed);
    assert.equal(workerReceipt({status:"cancelled",reason:"user_cancelled",trace},c.id,"one"),undefined);
    const log=drafts.silentLog(monitorIntent);
    assert.ok(log);
    if(outcome!=="noProof")appendEvidence(store,c,"action",proof);
    if(outcome==="alreadyNotified")appendEvidence(store,c,"action",{tool:"notify_user"});
    appendEvidence(store,c,"action",log);
    const result=await run([input=>{
      assert.equal(input.logAddition,"不相关\n");
      return outcome==="refuse"?refuse():pass();
    }],{alive:()=>outcome!=="userCancel"});
    assert.equal(result.verdict.decision==="PASS",outcome==="pass");
    assert.equal(read(),outcome==="pass"?"旧内容\n不相关\n":"旧内容\n");
    assert.equal(records().some(e=>e.kind==="repair"),false);
  });
}
test("skip permission never covers unspecified, overwritten, or multiple files",async t=>{
  const {call,drafts,write}=fixture(t);
  await call("write_file","a.md","data","append");
  assert.ok(drafts.silentLog(monitorIntent));
  assert.equal(drafts.silentLog("低相关事件只记录 data.md"),undefined);
  assert.equal(drafts.silentLog("追加 a.md"),undefined);
  await write("overwrite");
  await call("write_file","a.md","再追加","append");
  assert.equal(drafts.silentLog(monitorIntent),undefined);
  await write("other","b.md");
  assert.equal(drafts.silentLog(monitorIntent),undefined);
});

test("runtime passes the parent-owned drafts through IPC and records discard on worker failure",async t=>{
  const {store,root,read,seed}=fixture(t);
  seed("历史");
  const runtime=new Runtime(store,{autoBackup:false}) as any;
  const task=store.createManualTask({instruction:"写入 a.md。",workspaceDir:root});
  const current=store.updateTask(task.id,{status:"running",runId:"runtime"});
  let reply:any;
  runtime.spawnWorker=async (payload:any,row:any,_connection:any,drafts:RunDrafts)=>{
    await runtime.handleToolRequest({connected:true,send:(r:any)=>{reply=r;}},row,payload.runId,
      {name:"write_file",requestId:"w",args:{path:"a.md",content:"应丢弃"}},payload.allowedTools,drafts);
    return {status:"failed",error:"interrupted"};
  };
  try{
    await runtime.runTask(current,false);
    assert.equal(reply?.isError,false,JSON.stringify(reply));
    assert.equal(read(),"历史");
    assert.equal(store.getTask(task.id)?.status,"failed");
    const operations=evidence(store,getContract(store,"runtime")!);
    assert.ok(operations.some(e=>e.kind==="artifact"&&e.payload.status==="discarded"));
    assert.doesNotMatch(JSON.stringify(operations.filter(e=>e.kind==="artifact")),/应丢弃/);
  }finally{runtime.stop();}
});
