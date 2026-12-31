import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {deliver} from "../../server/delivery.js";
import {executeTool} from "../../server/gateway.js";
import {digest,evidence,openContract} from "../../server/quality.js";
import {csvFindings,inspect,type Candidate} from "../../server/verifier.js";

async function fixture(t:TestContext,first="原稿"){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-staged-"));
  const store=new Store(path.join(dir,"db"));
  const root=path.join(dir,"ws");
  fs.mkdirSync(root);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const c=openContract(store,{id:"turn",goal:"核对金额。写入 a.md。另写 b.md。"});
  assert.deepEqual(c.outputs,["a.md","b.md"]);
  for(const file of c.outputs){
    const result=await executeTool(store,{contract:c,workspaceDir:root,allowedTools:["write_file"]},"write_file",{path:file,content:file==="a.md"?first:"原稿"});
    assert.equal(result.isError,false);
  }
  const read=()=>c.outputs.map(f=>fs.readFileSync(path.join(root,f),"utf8"));
  const records=()=>evidence(store,c);
  let writable=true;
  const run=(sequence:((input:any)=>any)[])=>deliver(store,c,root,"原答复",{model:"deepseek-flash",provider:"deepseek"},
    {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:Date.now(),canWrite:()=>writable},
    async (_store,_prompt,input)=>JSON.stringify(sequence.shift()!(input)));
  return {store,read,root,records,run,revoke:()=>{writable=false;}};
}
const checks=[{target:"金额",matches:true,evidence:"原始凭证"}];
const pass=()=>({checks,decision:"PASS",issues:[]});
const fail=()=>({checks,decision:"REPAIR_REQUIRED",issues:[{code:"AMOUNT",target:"a.md 和 b.md",detail:"请撤回款项"}]});
const patch=()=>({answer:"更正答复",files:["a.md","b.md"].map(path=>({path,text:"更正稿"}))});

for(const approved of [true,false])test("an isolated table separator edit needs semantic approval before file commit: "+approved,async t=>{
  const table="|项目|金额|\n|---|---|---|\n|案例|200|";
  const fixed=table.replace("---|---|---","---|---");
  const {read,records,run}=await fixture(t,table);
  let reviewed=false;
  const result=await run([({artifacts})=>{
    assert.deepEqual(read(),[table,"原稿"]);
    assert.equal(artifacts["a.md"],fixed);
    reviewed=true;
    return approved?pass():{checks,decision:"UNVERIFIED",issues:[{code:"UNKNOWN",target:"a.md",detail:"数值存疑"}]};
  }]);
  assert.ok(reviewed);
  assert.equal(records().find(e=>e.kind==="repair")?.payload.method,"table_separator");
  assert.equal(result.verdict.decision==="PASS",approved);
  assert.deepEqual(read(),[approved?fixed:table,"原稿"]);
});

test("a missing matches field never becomes a pass without fresh independent checks",async t=>{
  const {run,records}=await fixture(t);
  const incomplete=()=>({checks:[{target:"答复",evidence:"不可沿用的旧结论"}],decision:"PASS",issues:[]});
  const result=await run([incomplete,input=>{
    assert.doesNotMatch(JSON.stringify(input),/不可沿用的旧结论/);
    return pass();
  }]);
  assert.equal(result.verdict.formatRetry,true);
  assert.equal(result.verdict.decision,"PASS");
  assert.equal(result.verdict.checks?.[0].evidence,"原始凭证");
  assert.equal(records().filter(r=>r.kind==="verification").length,1);
  const invalid=await run([incomplete,incomplete,pass]);
  assert.equal(invalid.verdict.decision,"UNVERIFIED");
  assert.equal(invalid.verdict.formatRetry,true);
});
test("mail archive paging exposes recipients and a long notice without leaving the granted archive",async t=>{
  const {store,root}=await fixture(t);
  const {PluginService}=await import("../../server/plugins/service.js");
  const {BUILTIN_PLUGINS}=await import("../../server/plugins/registry.js");
  const service=new PluginService(store,BUILTIN_PLUGINS);
  service.update("mail_archive",{enabled:true});
  const dir=path.join(root,"emails");
  fs.mkdirSync(dir);
  for(let i=1;i<=3;i++){
    const raw=["Subject: Finance "+i,"From: test@example.org","To: user@example.org","Cc: copy@example.org",
      "Bcc: private@example.org","Date: 1"+i+" Dec 2026 10:00:00 +0800","", "x".repeat(3300)+" Deadline "+i].join("\r\n");
    fs.writeFileSync(path.join(dir,"message-"+i+".eml"),raw);
  }
  store.addSource({name:"合成邮件",type:"mail_archive",config:{path:dir}});
  const ctx={plugins:service,allowedTools:["mail_recent","mail_search"]};
  const all=await executeTool(store,ctx,"mail_recent",{limit:3});
  assert.match(all.content[0].text,/正文预览截断/);
  const msg=await executeTool(store,ctx,"mail_search",{query:"Finance",offset:1,limit:1});
  assert.equal(msg.isError,false);
  const content=msg.content[0].text;
  assert.match(content,/收件人：user@example.org，抄送：copy@example.org/);
  assert.match(content,/Deadline 2/);
  assert.doesNotMatch(content,/private@example|Deadline [13]|正文预览截断/);
  assert.match(content,/offset=2/);
});

for(const reason of ["timeout","repeat","stale","revoked","sensitive","pass"]){
  test("stage two files and verify the exact bytes before publication: "+reason,async t=>{
    const {read,root,records,run,revoke}=await fixture(t);
    let observed=false;
    const result=await run([fail,({allowed})=>{
      assert.deepEqual(allowed,["a.md","b.md"]);
      const proposal=patch();
      if(reason==="sensitive")proposal.files[1].text="password: hidden_value";
      return proposal;
    },input=>{
      assert.deepEqual(read(),["原稿","原稿"]);
      assert.deepEqual(input.pending.map((f:any)=>f.previous),["原稿","原稿"]);
      assert.deepEqual(input.pending.map((f:any)=>[f.origin,f.createdByFirstWrite]),[["workspace",true],["workspace",true]]);
      assert.deepEqual(Object.values(input.artifacts),["更正稿","更正稿"]);
      assert.deepEqual(input.operations.map((op:any)=>op.hash),[digest("原稿"),digest("原稿")]);
      observed=true;
      if(reason==="timeout")throw Error("复核超时");
      if(reason==="repeat")return fail();
      if(reason==="stale")fs.writeFileSync(path.join(root,"b.md"),"用户改写");
      if(reason==="revoked")revoke();
      return pass();
    }]);
    assert.equal(observed,reason!=="sensitive");
    const success=reason==="pass";
    assert.equal(result.verdict.decision==="PASS",success);
    assert.equal(records().some(r=>r.kind==="verification"&&r.payload.decision==="PASS"),success);
    assert.equal(records().filter(r=>r.kind==="operation").length,success?4:2);
    assert.deepEqual(read(),success?["更正稿","更正稿"]:["原稿",reason==="stale"?"用户改写":"原稿"]);
    assert.doesNotMatch(result.answer,/撤回款项/);
    assert.doesNotMatch(JSON.stringify(records()),/hidden_value/);
    if(success)assert.equal(result.answer,"更正答复");
  });
}
test("second proposal builds on the first, retaining both edits with a single publication",async t=>{
  const {run,records,read}=await fixture(t);
  const result=await run([fail,()=>({answer:"初改",files:[patch().files[0]]}),
    ()=>({checks,decision:"REPAIR_REQUIRED",issues:[{code:"DATE",target:"b.md",detail:"日期"}]}),
    ()=>({answer:"复改",files:[patch().files[1]]}),pass]);
  assert.equal(result.verdict.decision,"PASS");
  assert.deepEqual(read(),["更正稿","更正稿"]);
  assert.equal(records().filter(r=>r.kind==="operation").length,4);
});
test("a proposal cannot borrow readback from an earlier revision",()=>{
  const x:Candidate={contract:{goal:"",inputs:[],outputs:["r.md"]},answer:"两份都已回读",documents:{"r.md":"now"},
    pending:[{path:"r.md",previous:"then"}],receipts:["write_file","read_file"].map(tool=>({
      tool,path:"r.md",call:tool,complete:true,hash:digest("then"),outputHash:"x",status:"ok"}))};
  assert.equal(inspect(x).issues[0].code,"FALSE_READ");
  x.pending![0].previous="unknown";
  assert.equal(inspect(x).decision,"UNVERIFIED");
});
test("CSV validation distinguishes quoted amounts and notes from extra columns",()=>{
  assert.deepEqual(csvFindings("x.csv",'\uFEFF姓名,金额,备注\r\n甲,"1,000","含""引号""\r\n和换行"\r\n'),[]);
  const issues=csvFindings("x.csv","姓名,金额,备注\n甲,1,000,备注\n乙,0,\n丁,2");
  assert.deepEqual(issues.map(i=>i.code),["CSV_WIDTH","CSV_WIDTH"]);
  assert.match(issues[0].detail,/第 2 .*4 列.*3 列/);
  assert.deepEqual(csvFindings("x.csv","附录\n姓名,金额,备注\n甲,1,000,备注"),[]);
});
