import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {openContract,evidence} from "../../server/quality.js";
import {reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {resolveCalendarUrl} from "../../server/plugins/builtin/calendar.js";
import {meetingBinding} from "../../server/workbench/meeting-monitor.js";
import type {Task} from "../../server/types.js";

const goal="只盯会议变更：对照「行政日历」与「邮件事件」「群通知」，按最新版本核对改期。追加写入工作区 logs/changes.md。";
const tools=["calendar_search","calendar_upcoming","read_file","list_files","write_file","mail_search","mail_recent"];
function setup(t:TestContext,rule=goal){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-notices-"));
  const store=new Store(dir),root=store.defaultFilesDir();
  const rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()}) as any;
  t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  store.addSource({type:"calendar",name:"other",config:{url:"https://example.invalid/private.ics"}});
  const cal=store.addSource({type:"calendar",name:"行政日历",config:{url:"https://example.invalid/chosen.ics"}});
  const mail=store.addSource({type:"email",name:"邮件事件",config:{}});
  const group=store.addSource({type:"wecom",name:"群通知",config:{}});
  const session=store.createChatSession().id;
  const m=store.addMonitor({name:"会议",intent:rule,sourceIds:[cal.id,mail.id,group.id],tools,
    workspaceDir:root,originChatSessionId:session,output:{channel:"local",notify:"approval"}});
  let i=0;
  const add=(title:string,patch:Partial<Task>={})=>store.insertTask({monitorId:m.id,sourceId:mail.id,
    sourceName:mail.name,eventId:"evt_"+(++i),externalId:"item"+i,url:"",title,...patch})!;
  const current=()=>add("会议改期",{sourceId:group.id,sourceName:group.name,publishedAt:"2026-12-21T11:00:00Z"});
  async function capture(task:Task,resume?:{messages:unknown[];steps:number;fromRunId:string}){
    const id="run_"+task.id;
    const contract=openContract(store,{id,runId:id,taskId:task.id,parentId:m.id,goal:rule});
    const drafts=new RunDrafts(id,root);
    let launch:any[];
    rt.spawnWorker=async(...args:any[])=>{launch=args;return {status:"failed",error:"offline"};};
    await rt.runWorker(task,id,resume,drafts);
    const [worker,,,,wb,scope]=launch!;
    const input=reviewInput(snapshotCandidate(store,contract,root,"",drafts),store);
    const notices=input.actions?.find(a=>a.tool==="meeting_notices") as any;
    assert.ok(notices&&worker.userMessage.includes(JSON.stringify(notices)));
    const run=async(name:string,args:any)=>{
      let reply:any;
      await rt.handleToolRequest({connected:true,send:(r:unknown)=>{reply=r;}},task,id,{requestId:"request",name,args},
        worker.allowedTools,drafts,wb,scope);
      return reply;
    };
    return {worker,scope,notices,run,drafts,contract};
  }
  return {rt,store,root,m,group,cal,mail,current,add,capture};
}

test("only the earlier inbound events survive, regardless of the assistant's status",async t=>{
  const {m,add,mail,current,capture,store,root}=setup(t,goal+"按以往投递回执去重。");
  const old=add("earlier",{status:"failed",abstract:"body",publishedAt:"2026-12-21T01:30:00Z"});
  store.updateTask(old.id,{summary:"do not trust this"});
  const skipped=add("confirmation",{status:"cancelled"});
  const other=store.addMonitor({name:"other",sourceIds:[mail.id],intent:"ignore"});
  for(const patch of [{workspaceDir:path.join(root,"other")},{originChatSessionId:"other"},{demo:true},
    {instruction:"other"},{monitorId:other.id},{triggerKind:"manual" as const},{scheduleId:"different"},
    {sourceName:"previous-name"},{eventId:undefined}])add("foreign",patch);
  const task=current();
  add("not yet received",{publishedAt:"2026-12-01T01:30:00Z"});
  const {worker,notices}=await capture(task);
  assert.equal(notices.monitorId,m.id);
  assert.deepEqual(notices.streams[0].rows.map((r:any)=>r.taskId),[skipped.id,old.id]);
  assert.equal(notices.streams[0].rows[1].excerpt,"body");
  assert.equal(notices.streams[0].rows[0].publishedAt,null);
  assert.equal(notices.streams[1].rows.length,0);
  assert.doesNotMatch(JSON.stringify(notices),/foreign|not yet|do not trust|chosen\.ics/);
  assert.doesNotMatch(worker.userMessage,/not yet|foreign/);
  assert.match(worker.userMessage,/automation_history/);
});

test("bounded channels, redaction and an explicit partial flag",async t=>{
  const {add,current,capture}=setup(t);
  for(let i=0;i<5;i++)add("event"+i,{abstract:"token: sensitive\nhttps://example.invalid/secret\n"+"a".repeat(510)});
  const {notices}=await capture(current());
  const [a,b]=notices.streams;
  assert.ok(a.clipped&&!b.clipped&&a.rows.every((r:any)=>r.partial));
  assert.equal(a.rows.length,4);
  assert.doesNotMatch(JSON.stringify(notices),/sensitive|secret|event0/);
});

test("recover against the current notifications without seeding stale mailbox contents or clearing spent steps",async t=>{
  const {current,capture,add}=setup(t);
  add("first notice",{status:"failed",abstract:"original update",publishedAt:"2026-12-19T01:03:00Z"});
  const {worker}=await capture(current(),{steps:3,fromRunId:"prior",
    messages:[{role:"user",content:"obsolete input"},{role:"assistant",content:"old mailbox"}]});
  assert.equal(worker.resume.steps,3);
  assert.equal(worker.resume.fromRunId,"prior");
  assert.equal(worker.resume.messages.length,1);
  assert.equal(worker.resume.messages[0].content,worker.userMessage);
  assert.match(worker.userMessage,/original update/);
  assert.doesNotMatch(JSON.stringify(worker.resume),/obsolete input|old mailbox/);
});

test("worker and gateway restrict tools to the chosen feed and append-only log",async t=>{
  const {store,cal,current,capture,root}=setup(t);
  const {worker,scope,run,drafts,contract}=await capture(current());
  const file="logs/changes.md";
  assert.deepEqual(worker.allowedTools.slice().sort(),["calendar_search","calendar_upcoming","read_file","write_file"]);
  assert.equal(worker.toolSpecs.length,4);
  const params=worker.toolSpecs.find((s:any)=>s.name==="write_file").parameters;
  assert.deepEqual(params.properties.mode.enum,["append"]);
  assert.deepEqual(params.properties.path.enum,[file]);
  assert.doesNotMatch(JSON.stringify(worker.toolSpecs),/\.ics|mail_recent/);
  assert.equal(resolveCalendarUrl({store,config:{icsUrl:"https://example.invalid/other"},monitorCalendarId:scope.meeting.calendarId}),cal.config.url);
  assert.equal(resolveCalendarUrl({store,config:{icsUrl:"https://example.invalid/other"},monitorCalendarId:"missing"}),"");
  assert.equal(resolveCalendarUrl({store,config:{icsUrl:"default"}}),"default");
  for(const [name,args] of [["mail_search",{}],["list_files",{}],["read_file",{path:"separate.txt"}],
    ["write_file",{path:file,content:"overwrite",mode:"overwrite"}],["write_file",{path:"other.md",mode:"append",content:"out"}]] as const)
    assert.equal((await run(name,args)).isError,true);
  assert.equal(evidence(store,contract).filter(e=>e.kind==="operation"&&e.payload.status==="denied").length,5);
  assert.equal(drafts.size,0);
  assert.equal((await run("write_file",{path:file,content:"valid",mode:"append"})).isError,false);
  assert.equal((await run("write_file",{path:file,content:" more"})).isError,false);
  assert.equal(drafts.read(root,file).text,"valid more");
  assert.equal((await run("read_file",{path:file})).isError,false);
  assert.ok(!fs.existsSync(path.join(root,file)));
  store.updateSource(cal.id,{config:{url:"https://example.invalid/substituted.ics"}});
  assert.equal((await run("read_file",{path:file})).isError,true);
  assert.equal((await run("calendar_search",{query:"meeting"})).isError,true);
});

test("revoke access without substituting the mailbox or another calendar",async t=>{
  const {rt,current,capture,store,m,cal}=setup(t);
  const task=current(),{run}=await capture(task);
  store.updateMonitor(m.id,{tools:["read_file"]});
  assert.equal((await run("write_file",{path:"logs/changes.md",mode:"append",content:"denied"})).isError,true);
  store.updateMonitor(m.id,{sourceIds:[cal.id]});
  assert.equal((await run("read_file",{path:"logs/changes.md"})).isError,true);
  assert.throws(()=>meetingBinding(store,rt.plugins,task,store.getMonitor(m.id)!));
  assert.throws(()=>meetingBinding(store,rt.plugins,task,m,["calendar"]));
});

test("unrelated, quoted and archive requests keep their own source selection",t=>{
  const {rt,current,store,m}=setup(t),task=current();
  assert.ok(meetingBinding(store,rt.plugins,task,m));
  for(const intent of ["例如"+goal,goal+"用 mail_search 读取归档。",goal+"还要结合本地邮件。",goal+"还要写入 second.md。",
    goal.replace("追加写入","不得追加写入"),goal.replace("只盯","不要只盯"),goal.replace("追加写入","覆盖")])
    assert.equal(meetingBinding(store,rt.plugins,task,{...m,intent}),undefined);
  for(const change of [{demo:true},{instruction:goal},{scheduleId:"scheduled"},{eventId:undefined}])
    assert.equal(meetingBinding(store,rt.plugins,{...task,...change},m),undefined);
});
