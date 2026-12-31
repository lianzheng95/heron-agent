import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {workerReceipt} from "../../server/worker-receipt.js";
import {appendEvidence,evidence,getContract,openContract} from "../../server/quality.js";
import {alertReceipt,conflictingAlert,monitorFinishError,monitorFinishPath,monitorFinishTool} from "../../server/monitor-finish.js";
import {executeTool} from "../../server/gateway.js";
import {completeTask} from "../../server/queue.js";
import {deliver} from "../../server/delivery.js";
import {createMemoryNotifier,listOutbox,recordTaskResult} from "../../server/outbox.js";
import type {WorkerResult} from "../../server/types.js";

const file="logs/events.md",tools=["read_file","write_file","list_files"];
const goal="每次触发先读 "+file+" 去重。文档/示例无需通知。高优先级才发应用内告警，每次追加写入 "+file+"。低优先级事件只在台账记一行，不发告警。";
const lower="## 已评估、未达告警级别（续）\n- 未达 P0/P1，不告警\n",main="只涉及文档，不达告警级别。";
function fixture(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-monitor-finish-"));
  const store=new Store(dir),root=store.defaultFilesDir(),name=path.join(root,file);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false}) as any;
  fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,lower);
  const source=store.addSource({name:"fixture",type:"rss",url:"https://example.org/items",config:{}});
  const monitor=store.addMonitor({name:"本地监控",intent:goal,sourceIds:[source.id],workspaceDir:root,
    tools,output:{channel:"local",notify:"always"}});
  const task=store.insertTask({title:"本次更新",sourceId:source.id,monitorId:monitor.id,eventId:"evt",
    sourceName:source.name,url:"",externalId:"item",workspaceDir:root})!;
  const current=store.updateTask(task.id,{status:"running",runId:"run"})!;
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {runtime,store,task:current,root,name,monitor};
}
async function end(taskId:string,p:Record<string,string>){
  let result:WorkerResult|undefined;
  const tool=monitorFinishTool("最多 80 字",80,r=>{result=r;});
  const response=await tool.execute("finish",p);
  assert.ok(response.terminate&&!response.isError&&result);
  const call={id:"c",name:"finish_task",args:JSON.stringify(p),result:response.content[0].text,isError:false};
  const trace={taskId,runId:"run",result:{...result},messages:[{role:"tool",toolCalls:[call]}]} as any;
  return {result:{...result,trace},call};
}

test("only apply to a matched local monitor with both file permissions and both user rules",t=>{
  const {task,monitor}=fixture(t);
  assert.equal(monitorFinishPath(task,monitor,tools),file);
  for(const patch of [{eventId:undefined},{demo:true},{sourceId:"foreign"},{instruction:goal},{monitorId:"other"},
    {triggerKind:"manual" as const},{scheduleId:"other"}])
    assert.equal(monitorFinishPath({...task,...patch},monitor,tools),undefined);
  for(const intent of [goal.replace("一行","两行"),goal.replace("高优先级才","每次都"),goal.replace("高优先级才","假设高优先级才"),
    goal+"每次触发先读 logs/b.md 去重。",goal+"另附处理日志。"])
    assert.equal(monitorFinishPath(task,{...monitor,intent},tools),undefined);
  for(const names of [[],["read_file"],["write_file"],[...tools,"notify_user"]])
    assert.equal(monitorFinishPath(task,monitor,names),undefined);
  for(const output of [{channel:"webhook",notify:"always"},{channel:"local",notify:"approval"}] as const)
    assert.equal(monitorFinishPath(task,{...monitor,output},tools),undefined);
});
test("runtime binds the same protocol to the trusted parent, the tool and system instructions",async t=>{
  const {task,runtime}=fixture(t);
  runtime.spawnWorker=async (payload:any)=>payload;
  const bound:any={};
  const p=await runtime.runWorker(task,"run",undefined,undefined,bound);
  assert.equal(bound.ledger,file);assert.equal(p.ledgerFinish,true);
  assert.match(p.systemPrompt,/record_only/);assert.match(p.systemPrompt,/alert 和 summary/);
  assert.doesNotMatch(p.systemPrompt,/用 done|用 cancelled|status='cancelled'/);
  const normal=await runtime.runWorker({...task,instruction:"读取文件"},"direct");
  assert.ok(!normal.ledgerFinish);assert.match(normal.systemPrompt,/用 done/);
  assert.doesNotMatch(normal.systemPrompt,/record_only/);
});
test("ambiguous, missing and obsolete selections never finish an explicit monitor",async()=>{
  const tool=monitorFinishTool("限制",5,()=>assert.fail("unexpected completion"));
  assert.deepEqual(tool.parameters.properties.status.enum,["alert","record_only","failed"]);
  for(const p of [{status:"done",summary:"已处理"},{status:"cancelled",reason:"跳过"},{status:"alert"},
    {status:"alert",summary:"很长很长的告警"},{status:"alert",summary:"告警",reason:"忽略"},
    {status:"record_only",reason:"user_cancelled"},{status:"record_only",reason:"忽略",summary:"告警"},
    {status:"record_only"},{status:"failed",reason:"   "}]){
    const r=await tool.execute("f",p);assert.ok(r.isError&&!r.terminate);
  }
  const {result}=await end("t",{status:"failed",reason:"缺来源"});assert.equal(result.status,"failed");
});
test("require a single terminal receipt bound to the same choice, result text and task",async()=>{
  const {result,call}=await end("t",{status:"record_only",reason:"低相关"});
  const proof=()=>workerReceipt(result,"run","t",0,file);
  assert.ok(proof()?.skipped&&proof()?.finishConfirmed);
  assert.ok(!workerReceipt(result,"run","t")?.finishConfirmed);
  assert.ok(!workerReceipt(result,"run","other",0,file));
  const original=call.args;
  call.args='{"status":"record_only","reason":"另一个原因"}';assert.ok(!proof()?.finishConfirmed);
  call.args=original;call.isError=true;assert.ok(!proof()?.finishConfirmed);
  call.isError=false;result.trace.messages[0].toolCalls.push({...call});assert.ok(!proof()?.finishConfirmed);
  result.trace.messages[0].toolCalls[1].name="write_file";assert.ok(!proof()?.finishConfirmed);
  result.trace.messages[0].toolCalls.pop();call.result=alertReceipt;assert.ok(!proof()?.finishConfirmed);
});
test("a record-only request with no draft fails visibly before model review and never reaches the outbox",async t=>{
  const {runtime,task,store}=fixture(t);
  runtime.spawnWorker=async (payload:any)=>{
    assert.ok(payload.ledgerFinish);
    return (await end(task.id,{status:"record_only",reason:"仅文档"})).result;
  };
  await runtime.runTask(task,false);
  assert.equal(store.getTask(task.id)?.status,"failed");assert.equal(listOutbox(store).length,0);
  const events=evidence(store,getContract(store,"run")!);
  assert.ok(events.some(e=>e.kind==="verification"&&e.payload.issues[0].code==="MONITOR_FINISH"));
});
test("a stale, missing or unrelated append cannot silently count as a skip",async t=>{
  const {root,name}=fixture(t);
  const drafts=new RunDrafts("run",root);
  drafts.read(root,file);drafts.write(root,file,"新行\n","append");
  const log=drafts.silentLog(goal)!;
  const result={status:"cancelled" as const,reason:"仅文档"};
  assert.equal(monitorFinishError(file,result,true,drafts,log),undefined);
  assert.ok(monitorFinishError(file,result,false,drafts,log));
  assert.ok(monitorFinishError("else.md",result,true,drafts,log));
  fs.appendFileSync(name,"同事修改");
  assert.ok(monitorFinishError(file,result,true,drafts,log));drafts.discard();
});
test("a low-priority phrase alone cannot choose or veto an alert",()=>{
  assert.ok(conflictingAlert(lower,main));
  assert.ok(!conflictingAlert(lower,"此前只改文档，这次发生崩溃，请处理。"));
  assert.ok(!conflictingAlert("### [P1] 回归\n- 先前未达 P0/P1",main));
  assert.ok(!conflictingAlert(lower+"\n### [P0] 新风险\n",main));
});
test("a new ledger requires append mode and must stay absent until publication",t=>{
  const {root}=fixture(t);
  const result={status:"cancelled" as const,reason:"仅示例"};
  for(const mode of ["overwrite","append"] as const){
    const first="logs/first.md",drafts=new RunDrafts("new",root);
    drafts.write(root,first,"新记录\n",mode);
    const log=drafts.silentLog(goal.replaceAll(file,first));
    assert.equal(!!monitorFinishError(first,result,true,drafts,log),mode==="overwrite");
    if(mode==="append"){
      fs.writeFileSync(path.join(root,first),"新建的正式台账",{flag:"wx"});
      assert.ok(monitorFinishError(first,result,true,drafts,log));
    }
    drafts.discard();
  }
});
for(const kind of ["alert","alert_veto","record_only","record_veto","record_revoke","conflict"]){
  test("independent review, exact publication and local outbox routing for "+kind,async t=>{
    const {store,task,root,name}=fixture(t);
    const c=openContract(store,{id:"run",runId:"run",taskId:task.id,goal,executionDate:"2026-11-07"});
    const drafts=new RunDrafts("run",root);
    t.after(()=>drafts.discard());
    const ctx={contract:c,runId:"run",workspaceDir:root,taskId:task.id,monitorId:task.monitorId,drafts,allowedTools:tools};
    const record=kind.startsWith("record"),veto=kind.endsWith("veto"),conflict=kind==="conflict";
    const line=conflict?lower:record?"本次是示例文档更新，低相关。\n":"### [P1] 服务崩溃\n";
    appendEvidence(store,c,"action",{tool:"monitor_event",monitorId:task.monitorId,sourceId:task.sourceId,taskId:task.id});
    assert.ok(!(await executeTool(store,ctx,"read_file",{path:file})).isError);
    assert.ok(!(await executeTool(store,ctx,"write_file",{path:file,mode:"append",content:line})).isError);
    const {result}=await end(task.id,record?{status:"record_only",reason:main}:
      {status:"alert",summary:conflict?main:"服务崩溃，请处理。"});
    const proof=workerReceipt(result,"run",task.id,0,file)!;
    const log=record?drafts.silentLog(goal):undefined;
    assert.equal(monitorFinishError(file,result,proof.finishConfirmed,drafts,log),undefined);
    appendEvidence(store,c,"action",proof);
    if(log)appendEvidence(store,c,"action",log);
    let calls=0,permitted=true;
    const reviewed=await deliver(store,c,root,(result.summary??result.reason)!,{provider:"test",model:"fixture"},
      {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),drafts,alive:()=>true,canWrite:()=>permitted},
      async(_s,_sys,input:any)=>{
        calls++;
        assert.equal(input.artifacts[file],lower+line);
        if(kind==="record_revoke")permitted=false;
        return JSON.stringify({decision:veto?"FAIL":"PASS",issues:veto?[{code:"VETO",target:file,detail:"不同意"}]:[],
          checks:[{target:file,matches:!veto,evidence:"模拟独立核对"}]});
      });
    assert.equal(calls,1);
    const ok=kind==="alert"||kind==="record_only";
    assert.equal(reviewed.verdict.decision==="PASS",ok);
    if(conflict)assert.equal(reviewed.verdict.issues[0].code,"ALERT_CONFLICT");
    const final=completeTask(store,task.id,ok?result:{status:"failed",error:reviewed.answer})!;
    recordTaskResult(store,final);
    assert.equal(listOutbox(store).length,kind==="alert"?1:0);
    assert.equal(fs.readFileSync(name,"utf8"),ok?lower+line:lower);
  });
}
