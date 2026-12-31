import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../../server/store.js";
import { Runtime } from "../../server/runtime.js";
import { claimNextTask } from "../../server/queue.js";
import { createMemoryNotifier } from "../../server/outbox.js";
import { evidence, monitorRuleEvidence, openContract } from "../../server/quality.js";
import { review, snapshotCandidate } from "../../server/verifier.js";

function setup(t:TestContext){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-initialization-"));
  const store=new Store(root);
  store.updateSettings({demoMode:false,paused:false});
  store.hasApiKey=()=>true;
  store.hasApiKeyForConnection=()=>true;
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(root,{force:true,recursive:true});});
  const feed=store.addSource({type:"rss",name:"fixture",config:{url:"https://example.org/feed"}});
  return {store,runtime,feed};
}
test("a monitor receipt carries verified rule text and source references, excluding secrets and channel configuration",async t=>{
  const {store,runtime,feed}=setup(t);
  const session=store.createChatSession("automation");
  const contract=openContract(store,{id:"msg_setup",goal:"建立一个常驻监控",sessionId:session.id});
  const intent="超过 40 分钟时才提醒。先去重再追加 records.jsonl。";
  const r=runtime as any;
  r.wake=()=>{};
  const agent=r.getChatAgent(session.id,contract.goal,"","",{contract});
  const add=agent.options.initialState.tools.find((x:any)=>x.name==="create_monitor");
  const result=await add.execute("c1",{name:"仅异常",intent,sourceIds:[feed.id],tools:["write_file"]});
  assert.ok(!result.isError);
  const receipt=evidence(store,contract).find(e=>e.payload.tool==="create_monitor")!.payload;
  const current=store.getMonitor(receipt.id)!;
  assert.equal(receipt.instruction,current.intent);
  assert.equal(receipt.instruction,intent);
  assert.deepEqual(receipt.sourceIds,[feed.id]);
  const x=snapshotCandidate(store,contract,store.dir,"已按要求创建");
  let seen="";
  await review(store,x,{provider:"deepseek",model:"deepseek-flash"},{inputTokens:0,outputTokens:0,costUsd:0},3000,
    async (_store,system,input)=>{seen=system+" "+JSON.stringify(input);return "{}";},()=>false);
  assert.match(seen,/create_monitor.instruction/);
  assert.match(seen,/超过 40 分钟/);
  const safe=monitorRuleEvidence(store,{...current,intent:"https://x.example/in?signature=HIDDEN 密码：HIDDEN。"+"乙".repeat(5000),
    output:{channel:"webhook",webhookUrl:"https://example.org/HIDDEN",notify:"approval"}});
  assert.ok(safe.clipped&&safe.redacted&&safe.instruction.length===4000);
  assert.doesNotMatch(JSON.stringify(safe),/HIDDEN|webhookUrl|example.org/);
});

test("a held backlog does not starve later work or consume attempts",t=>{
  const {store,feed}=setup(t);
  const m=store.addMonitor({name:"first",intent:"append",sourceIds:[feed.id]});
  const s=store.addSchedule({instruction:"append",timeOfDay:"06:00",frequency:"daily"});
  const ids=new Set([m.id,s.id]);
  const rows=Array.from({length:55},(_,i)=>store.insertTask({sourceId:feed.id,sourceName:"fixture",
    monitorId:m.id,title:"sample",url:"",externalId:"id"+i,priority:90})!);
  const next=store.createManualTask({instruction:"append",scheduleId:s.id,priority:99});
  const free=store.createManualTask({instruction:"other",priority:1});
  assert.equal(claimNextTask(store,"one",{initializing:ids})?.id,free.id);
  assert.equal(claimNextTask(store,"one",{initializing:ids}),undefined);
  for(const row of [...rows,next]){
    const task=store.getTask(row.id)!;
    assert.equal(task.status,"queued");
    assert.equal(task.attempts,0);
    assert.equal(task.runId,undefined);
  }
  assert.equal(claimNextTask(store,"two")?.id,next.id);
  assert.equal(claimNextTask(store,"two")?.monitorId,m.id);
});

for(const fail of [false,true])test("new writers wait until chat exits, including interruption="+fail,async t=>{
  const {runtime,store,feed}=setup(t);
  const r=runtime as any;
  const get=r.getChatAgent.bind(runtime);
  const session=store.createChatSession("fixture");
  const issued:string[]=[],visible:string[]=[];
  let during:string[]|undefined,held:string[]|undefined;
  r.wake=()=>{};
  r.ensureFreshActivities=async()=>{};
  r.maybeAskProfileQuestion=async()=>{};
  r.getChatAgent=(...args:any[])=>{
    const agent=get(...args);
    const call=(name:string,input:object)=>agent.options.initialState.tools.find((q:any)=>q.name===name).execute(name,input);
    agent.prompt=async ()=>{
      await call("create_monitor",{name:"writer",intent:"更新 records.jsonl",sourceIds:[feed.id],tools:["read_file","write_file"]});
      const monitor=store.listMonitors().find(m=>m.name==="writer")!;
      issued.push(store.insertTask({sourceId:feed.id,sourceName:"fixture",monitorId:monitor.id,
        externalId:"new",title:"new",url:""})!.id);
      for(const [name,tools] of [["scheduled",["write_file"]],["readonly",["read_file"]]] as const){
        await call("schedule_task",{name,time:"09:00",frequency:"daily",instruction:"核对 records.jsonl",tools});
        const schedule=store.listSchedules().find(s=>s.name===name)!;
        issued.push(store.createManualTask({instruction:"核对 records.jsonl",scheduleId:schedule.id}).id);
      }
      held=[...r.initializingAutomations];
      for(let i=0;i<3;i++){
        const row=claimNextTask(store,"runner",{initializing:r.initializingAutomations});
        if(row)visible.push(row.id);
      }
      during=issued.map(id=>store.getTask(id)!.status);
      if(fail)throw Error("synthetic interruption");
    };
    return agent;
  };
  await runtime.chat("请建立一个监控和两个计划，先初始化 records.jsonl 文件。",()=>{},session.id);
  assert.equal(issued.length,3);
  assert.equal(held?.length,2);
  assert.deepEqual(during,["queued","queued","running"]);
  assert.deepEqual(visible,[issued[2]]);
  assert.equal(r.initializingAutomations.size,0);
  const after=[claimNextTask(store,"runner",{initializing:r.initializingAutomations})?.id,
    claimNextTask(store,"runner",{initializing:r.initializingAutomations})?.id];
  assert.deepEqual(new Set(after),new Set(issued.slice(0,2)));
  assert.equal(claimNextTask(store,"runner"),undefined);
});
