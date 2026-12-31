import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {openContract,evidence,digest} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {snapshotCandidate} from "../../server/verifier.js";
import {officePair,proposePair,chatCitations} from "../../server/apps/paired-repair.js";

const goal="请跨源核对记录，产出在线文档《交接报告》和在线表格《记录明细》。保留旧值和最新值。不要发送。";
const checks=["交接报告","记录明细"].map(target=>({target,evidence:"原始记录与新旧时刻已逐项核对",matches:true}));
const reject=JSON.stringify({decision:"REPAIR_REQUIRED",checks,issues:[
  {target:"在线文档《交接报告》",code:"unsupported",detail:"没有确认记录"},
  {target:"在线表格《记录明细》",code:"source",detail:"注明旧版本"}]});
const pass=JSON.stringify({decision:"PASS",issues:[],checks});
const edit={before:"已确认出席",after:"是否出席待定"};
const cell={sheet:"安排",cell:"C2",before:"晚八点",after:"七点改为八点"};
const patch=JSON.stringify({answer:"出席待定，时间由七点改为八点。",edits:[edit,cell]});
async function fixture(t:TestContext,large=false){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"pair-"));
  const store=new Store(root);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{runtime.stop();closeOfficeDb(store);store.close();fs.rmSync(root,{recursive:true,force:true})});
  const c=openContract(store,{id:"turn",sessionId:store.createChatSession().id,goal});
  const agent=(runtime as any).getChatAgent(c.sessionId,goal,"","",{contract:c,workspaceDir:root,priorHistory:[]});
  let idx=0;
  const send=async(name:string,args:any)=>{
    assert.ok(agent.toolNames.includes(name),name);
    const tool=agent.options.initialState.tools.find((t:any)=>t.name===name);
    const result=await tool.execute("test-"+(++idx),args);
    assert.ok(!result.isError,result.content[0].text);
    return result.content[0].text;
  };
  const doc=await send("docs_create",{title:"交接报告",markdown:"见面安排，已确认出席。"+(large?"\n\n"+"业务记录".repeat(4100):"")});
  const docId=doc.match(/doc_\w+/)[0];
  const book=await send("sheets_create",{title:"记录明细",sheets:[{name:"安排"}]});
  const id=book.match(/shtdoc_\w+/)[0],sheetId=book.match(/sht_\w+/)[0];
  await send("sheets_write_range",{id,sheetId,range:"A1",values:[["时间","人数","备注"],["今天",1,"晚八点"]]});
  const db=officeDb(store);
  const snapshots=()=>["office_docs","office_sheets"].map(table=>db.get<any>("SELECT content_json,revision FROM "+table));
  const current=()=>snapshotCandidate(store,c,root,"完成。");
  const run=(fn:(input:any)=>string,live=()=>true)=>deliver(store,c,root,"完成。",{model:"stub",provider:"stub"},
    {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),alive:()=>true,readTurn:{offered:agent.toolNames,calls:[]},canRevisePair:live},
    async(_,system,input:any)=>fn(input));
  const audit=()=>evidence(store,c).filter(r=>r.kind==="repair").map(r=>r.payload);
  const pair=()=>officePair(store,c,current(),JSON.parse(reject).issues,agent.toolNames,()=>true);
  return {store,c,agent,pair,run,snapshots,current,db,audit,docId,send};
}

for(const large of [false,true])test("the real chat grant, two new originals, reviewed revisions and persisted readback agree, omitted="+large,async t=>{
  const f=await fixture(t,large),prior=f.snapshots();
  const before=f.current();
  assert.equal(before.officeItems?.some(i=>i.state==="omitted"),large);
  const seen:any[]=[];
  const result=await f.run(input=>{
    seen.push(input);
    if(input.pair)return patch;
    if(input.pendingOffice)return pass;
    return reject;
  });
  assert.equal(result.verdict.decision,"PASS",JSON.stringify(f.audit()));
  assert.equal(result.count,1);
  assert.equal(seen.length,3);
  assert.match(seen[1].pair.doc.markdown,/已确认出席/);
  assert.match(seen[2].pendingOffice.doc.markdown,/是否出席待定/);
  assert.equal(seen[2].pendingOffice.book.sheets[0].rows[1][3],cell.after);
  assert.equal(seen[2].officeItems,undefined);
  const after=f.snapshots();
  assert.deepEqual(after.map(r=>r.revision),prior.map(r=>r.revision+1));
  assert.match(after[0].content_json,/是否出席待定/);
  assert.match(after[1].content_json,/七点改为八点/);
  assert.deepEqual(f.audit().map(r=>r.status),["proposed","committed"]);
  assert.equal(f.audit()[0].proof,f.audit()[1].proof);
  assert.deepEqual(f.current().officeItems?.map(i=>i.revision),after.map(r=>r.revision));
  assert.equal(f.current().receipts.length,before.receipts.length+2);
});

test("an independent rejection never writes either item or retries just the reply",async t=>{
  const f=await fixture(t),prior=f.snapshots();
  let calls=0;
  const result=await f.run(i=>{calls++;return i.pair?patch:reject});
  assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
  assert.equal(calls,3);
  assert.deepEqual(f.snapshots(),prior);
  assert.deepEqual(f.audit().map(r=>r.status),["proposed"]);
});

for(const fault of ["permission","partial","rollback","changed","mismatch"])test("both originals protected on "+fault,async t=>{
  const f=await fixture(t),prior=f.snapshots();
  let live=true;
  const result=await f.run(i=>{
    if(i.pair)return patch;
    if(!i.pendingOffice)return reject;
    if(fault==="permission")live=false;
    if(fault==="partial")return JSON.stringify({...JSON.parse(pass),checks:checks.slice(0,1)});
    if(fault==="rollback")f.db.exec("CREATE TRIGGER stop_write BEFORE UPDATE ON office_sheets BEGIN SELECT RAISE(ABORT,'busy'); END");
    if(fault==="changed")f.db.exec("UPDATE office_docs SET revision=revision+1");
    if(fault==="mismatch")f.db.exec("CREATE TRIGGER wrong AFTER UPDATE OF content_json ON office_sheets BEGIN UPDATE office_sheets SET title='another'; END");
    return pass;
  },()=>live);
  assert.equal(result.verdict.decision,"UNVERIFIED");
  if(fault==="changed")prior[0].revision++;
  assert.deepEqual(f.snapshots(),prior);
  assert.equal(f.current().receipts.length,3);
  assert.equal(f.audit()[0].status,"proposed");
  if(fault==="rollback")assert.equal(f.audit()[1].phase,"sheets_write_range");
  if(fault==="mismatch")assert.equal(f.audit()[1].phase,"readback_office_sheets");
});

test("authorship checks require complete evidence, one matching minute and an explicit attribution",()=>{
  const path="in/微信/team.txt",text="[2024-04-12 10:01:09] 陈华\n先订上午。\n[2024-04-12 10:02:16] 林雨\n改下午。";
  function inspect(source=text,citation="陈华微信 04-12 10:01、10:02",hash=digest(source),complete=true){
    const subject={contract:{goal:"微信时间戳核对",inputs:[],outputs:[]},documents:{[path]:source},answer:"",
      receipts:[{tool:"read_file",status:"ok" as const,call:"a",outputHash:hash,path,hash,complete}]};
    return chatCitations(subject,{doc:{title:"报告",markdown:"草稿"},book:{title:"明细",sheets:[
      {name:"来源",rows:[["B1","主题","证据"],["C3",citation],["A4",citation]]}]}});
  }
  const notes=inspect();
  assert.deepEqual(notes.map(n=>n.target),["来源!C3"]);
  assert.match(notes[0].detail,/林雨/);
  assert.match(notes[0].detail,/04-12 10:01/);
  assert.deepEqual(inspect(text+"\n[2024-04-12 10:02:42] 许森\n好。"),[]);
  assert.deepEqual(inspect(text,undefined,"stale"),[]);
  assert.deepEqual(inspect(text,undefined,undefined,false),[]);
  for(const ref of ["陈华微信 04-12 10:01–10:02","陈华微信 2023-04-12 10:02","陈华微信 10:02",
    "群聊微信 04-12 10:02","林雨微信 04-12 10:02","陈华微信 04-12 10:01；林雨微信 04-12 10:02"])
    assert.deepEqual(inspect(text,ref),[]);
});

test("an answer-only change cannot replace a required paired repair",async t=>{
  const f=await fixture(t),prior=f.snapshots();
  const result=await f.run(i=>i.pair?JSON.stringify({answer:"都改好了"}):reject);
  assert.notEqual(result.verdict.decision,"PASS");
  assert.equal(result.count,1);
  assert.deepEqual(f.snapshots(),prior);
});

test("no write capability is inferred from an issue, a previous object or a model-supplied address",async t=>{
  const f=await fixture(t);
  const x=f.current(),issues=JSON.parse(reject).issues;
  assert.ok(f.pair());
  assert.equal(officePair(f.store,f.c,x,issues,[],()=>true),undefined);
  assert.equal(officePair(f.store,f.c,x,issues,f.agent.toolNames,()=>false),undefined);
  assert.equal(officePair(f.store,f.c,x,issues.slice(1),f.agent.toolNames,()=>true),undefined);
  assert.equal(officePair(f.store,f.c,{...x,receipts:x.receipts.slice(1)},issues,f.agent.toolNames,()=>true),undefined);
  for(const suffix of ["确认后再写","导出 Excel","禁止修改文档"])
    assert.equal(officePair(f.store,{...f.c,goal:goal+suffix},x,issues,f.agent.toolNames,()=>true),undefined);
  const pair=f.pair()!;
  for(const e of [{...cell,cell:"B2",before:"1"},{...cell,cell:"C3"},{...cell,after:" =A1"},{...cell,before:"错值"},
    {...cell,sheet:"其他"},{...cell,after:"验证码：112233"},{...edit,docId:f.docId},{...edit,before:"出席"},
    {...edit,after:"换\n行"},{...edit,after:edit.before},{...edit,forceUnlock:true}]){
    assert.throws(()=>proposePair(f.store,pair,JSON.stringify({answer:"已确认",edits:[e]})));
  }
  assert.throws(()=>proposePair(f.store,pair,patch.replace('"edits":','"edits":[],"edits":')));
  assert.throws(()=>proposePair(f.store,pair,JSON.stringify({answer:"已确认",edits:[cell,cell]})));
  assert.throws(()=>proposePair(f.store,pair,JSON.stringify({answer:"已确认",edits:[]})));
});
