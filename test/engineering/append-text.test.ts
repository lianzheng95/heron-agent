import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {Store} from "../../server/store.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {appendEvidence,digest,evidence,openContract} from "../../server/quality.js";
import {executeTool} from "../../server/gateway.js";
import {inspect,reviewInput,snapshotCandidate,type Candidate} from "../../server/verifier.js";
import {deliver,repairSet} from "../../server/delivery.js";
import {appendTextScope,appendTextView,parseAppendText} from "../../server/append-text.js";

const file="records/alerts.jsonl",prior='{"dedupe_key":"历史💡","advice":"旧建议"}\r\n';
const add='{"dedupe_key":"a","amount":5,"advice":"解释, \\"A\\": x","nested":{"advice":"unchanged"}}\r\n'+
  '{"dedupe_key": "b", "observed_at": "10:30", "source": "x", "advice": "待修正"}\r\n';
const goal="先读 records/alerts.jsonl，按 dedupe_key 去重。追加写入 records/alerts.jsonl，逐条填写 advice 和 observed_at。";
const issue={target:file+" 第二行 advice",detail:"当前建议与证据不一致",code:"INCONSISTENT"};
const edit={row:2,value:'核对 "甲: 乙, 丙" 💡'};
const answer="依据回执给出建议";
const revision=JSON.stringify({answer,edits:[edit]});
const expected=prior+add.replace("待修正",edit.value.replaceAll('"','\\"'));

async function setup(t:TestContext,content=add,old=prior){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-append-")),store=new Store(dir);
  const root=store.defaultFilesDir(),name=path.join(root,file);
  fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,old);
  const c=openContract(store,{id:"run",runId:"run",taskId:"task",goal,executionDate:"2026-10-31"});
  const drafts=new RunDrafts("run",root);
  t.after(()=>{drafts.discard();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const ctx={contract:c,workspaceDir:root,runId:c.runId,taskId:c.taskId,drafts,allowedTools:["read_file","write_file"]};
  appendEvidence(store,c,"action",{tool:"monitor_event",title:"本地测试"});
  for(const [tool,extra] of [["read_file",{}],["write_file",{mode:"append",content}],["read_file",{}]] as const)
    assert.ok(!(await executeTool(store,ctx,tool,{path:file,...extra})).isError);
  appendEvidence(store,c,"action",{tool:"worker_run",finishConfirmed:true,skipped:false});
  const x=snapshotCandidate(store,c,root,answer,drafts);
  return {store,c,root,name,drafts,x};
}

test("a named append field is independent of replacement permissions and the reviewed text is reversible",async t=>{
  const {x}=await setup(t);
  const scope=appendTextScope(x,[issue])!;
  assert.equal(scope.rows,2);assert.equal(scope.priorBytes,Buffer.byteLength(prior));
  assert.equal(scope.field,"advice");
  assert.deepEqual(repairSet(x,{decision:"REPAIR_REQUIRED",issues:[issue]}),[]);
  const {proof,proposed}=parseAppendText(revision,x,scope);
  for(const raw of [revision.replace('"row":2','"row":1,"ro\\u0077":2'),
    revision.replace('"edits":','"edits":[],"edits":'),revision.replace('"value":','"value":"旧","value":')])
    assert.throws(()=>parseAppendText(raw,x,scope),/重复字段/);
  const y={...x,appendText:proof};
  assert.equal(proposed,expected);assert.equal(appendTextView(y),expected);
  assert.equal(reviewInput(y).artifacts[file],expected);
  assert.equal(reviewInput(y).operations.find(r=>r.tool==="write_file")!.hash,digest(prior+add));
  assert.equal(x.documents[file],prior+add);
  assert.deepEqual(reviewInput(y).pendingAppend?.rows,[2]);
  assert.equal(inspect(y).decision,"PASS");
  assert.ok(inspect({...y,answer:"全部已回读"}).issues.some(i=>i.code==="FALSE_READ"));
  for(const change of [{prior:"other"},{after:"changed"},{before:"old"},{priorBytes:0},{path:"else.jsonl"},
    {edits:[{...edit,row:1}]},{field:"observed_at"}])
    assert.equal(inspect({...y,appendText:{...proof,...change}}).decision,"UNVERIFIED");
});
test("only local monitor additions with a complete prior read, exact path, declared field and unchanged draft qualify",async t=>{
  const {x}=await setup(t);
  const overrides:Partial<Candidate>[]=[{stage:"reply"},{actions:[]},{pending:[]},{actions:[...x.actions!,{tool:"silent_log"}]},
    {actions:[...x.actions!,{tool:"notify_user"}]},{documents:{[file]:prior+"data"}},
    ...["不要追加写入","原样追加写入","追加写入 other/","覆盖"].map(s=>({contract:{...x.contract,goal:goal.replace("追加写入",s)}})),
    ...["advice","dedupe_key"].map(k=>({contract:{...x.contract,goal:goal.replace(k,"other")}})),
    {receipts:x.receipts.slice(1)},{receipts:[...x.receipts,x.receipts[1]]}];
  for(const [index,changes] of [[0,[{complete:false},{redacted:true},{bytes:0},{readBeforeWrite:false}]],
    [1,[{writeMode:"overwrite" as const},{staged:false},{created:true},{hash:digest("other")}]]] as const)
    for(const c of changes)overrides.push({receipts:x.receipts.map((r,i)=>index===i?{...r,...c}:r)});
  for(const other of overrides)assert.equal(appendTextScope({...x,...other},[issue]),undefined);
  for(const target of ["答复","x/"+file+" advice",file+".bak advice",file+" amount",file+" dedupe_key",file+" observed_at"])
    assert.equal(appendTextScope(x,[{...issue,target}]),undefined);
});
test("no arbitrary paths, full replacements, metadata edits, injected rows, links or duplicate addresses",async t=>{
  const {x}=await setup(t),scope=appendTextScope(x,[issue])!;
  for(const edits of [[edit,edit],[],[{...edit,field:"source"}],[{...edit,path:file}],
    ...[-1,0,1.1,3,"1"].map(row=>[{...edit,row}]),
    ...["待修正"," ","a\nb","a\u2029b","a\r","a\u0000","a\u202eb","https://example.com","x".repeat(1501),3].map(value=>[{...edit,value}])]){
    assert.throws(()=>parseAppendText(JSON.stringify({answer,edits}),x,scope));
  }
  for(const extra of [{path:file},{files:[]},{unverified:true},{edits:null},{answer:""}])
    assert.throws(()=>parseAppendText(JSON.stringify({answer,edits:[edit],...extra}),x,scope));
});
test("non-roundtripping raw rows, duplicate identity and unterminated history never open field edits",async t=>{
  for(const [body,old] of [[add,prior.trimEnd()],[add.replace('"b"','"a"'),prior],
    [add.replace('"amount":5','"amount":9007199254740993'),prior],
    [add.replace('"amount":5','"amount":5,"amount":4'),prior],[add+"bad\n",prior]]){
    const {x}=await setup(t,body,old);
    assert.equal(appendTextScope(x,[issue]),undefined);
  }
});
for(const scenario of ["approve","veto","revoked","concurrent","cancel","replyOnly","readOnly","badPatch"]){
  test("field-only append delivery: "+scenario,async t=>{
    const {store,c,root,name,drafts}=await setup(t);
    let allowed=scenario!=="readOnly",alive=true;
    const seen:any[]=[];
    const result=await deliver(store,c,root,answer,{provider:"fixture",model:"offline"},
      {costUsd:0,inputTokens:0,outputTokens:0},{drafts,started:Date.now(),alive:()=>alive,canWrite:()=>allowed},
      async(_s,_sys,data)=>{
        const input=data as any;
        seen.push(input);
        if(seen.length===1)return JSON.stringify({decision:"REPAIR_REQUIRED",issues:[issue],checks:[{target:file,evidence:"说明不符",matches:false}]});
        if(seen.length===2){
          if(scenario==="badPatch")return JSON.stringify({answer,edits:[edit],files:[{path:file,text:"overwrite"}]});
          if(scenario==="readOnly"||scenario==="replyOnly")return JSON.stringify({answer:"仅更正答复"});
          return revision;
        }
        if(scenario==="concurrent")fs.appendFileSync(name,"later");
        if(scenario==="revoked")allowed=false;
        if(scenario==="cancel")alive=false;
        const veto=["veto","readOnly","replyOnly"].includes(scenario);
        return JSON.stringify({decision:veto?"FAIL":"PASS",issues:veto?[issue]:[],checks:[{target:file,evidence:"模拟独立验收",matches:!veto}]});
      });
    assert.equal(seen.length,scenario==="badPatch"?2:3);
    assert.equal(seen[0].artifacts[file],prior+add);
    assert.deepEqual(seen[1].allowed,[]);
    assert.equal(seen[1].appendText?.field,scenario==="readOnly"?undefined:"advice");
    if(seen[2])assert.equal(seen[2].artifacts[file],["readOnly","replyOnly"].includes(scenario)?prior+add:expected);
    const log=evidence(store,c);
    assert.equal(log.filter(e=>e.kind==="operation"&&e.payload.tool==="write_file").length,1);
    assert.equal(result.verdict.decision==="PASS",scenario==="approve");
    assert.equal(log.some(e=>e.kind==="artifact"),scenario==="approve");
    assert.equal(fs.readFileSync(name,"utf8"),scenario==="approve"?expected:scenario==="concurrent"?prior+"later":prior);
    if(scenario==="approve"){
      const change=log.find(e=>e.kind==="repair"&&e.payload.method==="append_text")!.payload;
      assert.equal(change.before,digest(prior+add));assert.equal(change.after,digest(expected));
      assert.equal(log.filter(e=>e.kind==="claim").at(-1)!.payload.documents[0].hash,change.after);
      assert.equal(log.find(e=>e.kind==="artifact")!.payload.files[0].hash,change.after);
    }
  });
}
