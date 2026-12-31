import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {withHarnessTrace} from "../../server/harness.js";
import {fauxAssistantMessage as reply,fauxText,fauxToolCall as call} from "@earendil-works/pi-ai";
import {scopedTags} from "../../server/workbench/scope.js";



const sheet="请创建在线表格《对照》，写入项目和金额，并导出 XLSX。";
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-workbook-stage-")),store=new Store(dir);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false}),r=runtime as any;
  r.wake=()=>{};
  const plugins=runtime.plugins,service=new WorkbenchService(store);
  t.after(()=>{runtime.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const workspaceDir=path.join(dir,"files");
  fs.mkdirSync(workspaceDir,{recursive:true});
  for(const id of ["office_docs","office_sheets","office_slides","office_core","webhook","mail_archive"])plugins.update(id,{enabled:true});
  const session=store.createChatSession();
  const tools=(m:string,sid=session.id)=>r.getChatAgent(sid,m,"","",{workspaceDir}).options.initialState.tools as any[];
  const names=(m:string,sid=session.id)=>tools(m,sid).map(t=>t.name);
  const call=(ts:any[],name:string,args:Record<string,unknown>)=>{
    const fn=ts.find(x=>x.name===name);assert.ok(fn,name);return fn.execute("test",args);
  };
  return {dir,store,plugins,service,tools,names,call,r,workspaceDir};
}

const text=(r:any)=>r.content.map((c:any)=>c.text).join("\n");
const book={title:"同名",sheets:[{name:"数据"}]};
const id=(r:any)=>{
  assert.ok(!r.isError,text(r));
  const found=/shtdoc_[a-f0-9]{16}/.exec(text(r));
  assert.ok(found,text(r));
  return found[0];
};
const write=(id:string,value="值")=>({id,sheetId:"数据",range:"A1",values:[[value]]});
const use=(...calls:ReturnType<typeof call>[])=>reply(calls,{stopReason:"toolUse"});
const names=(c:any)=>c.tools.map((t:any)=>t.name);
const done=()=>reply([fauxText("结束")]);

async function simulate(agent:any,user:string,steps:((c:any)=>ReturnType<typeof reply>)[]){
  const trace:any[]=[],seen:any[]=[];
  agent.options.streamFn=(_model:any,c:any)=>{
    seen.push({...c,tools:c.messages[0].toolsAdded});
    const fn=steps.shift();assert.ok(fn,"extra request");
    const message=fn(c);
    return (async function*(){yield {type:"done",message}})();
  };
  await withHarnessTrace(e=>trace.push(e),()=>agent.prompt(user));
  assert.equal(steps.length,0);
  assert.deepEqual(trace.find(e=>e.type==="prompt").tools,seen[0].tools);
  return {trace,seen};
}

test("actual provider contexts wait for an owned ID, preserve the prefix and serialize the change",async t=>{
  const {r,service,workspaceDir}=setup(t);
  const wb=service.create({scenarioId:"data-analysis",workspaceDir});
  const agent=r.getChatAgent(wb.chatSessionId,sheet,"","",{workspaceDir});
  const {trace,seen}=await simulate(agent,sheet,[
    ()=>use(call("sheets_create",book)),
    c=>use(call("sheets_write_range",write(id(c.messages.at(-1))))),
    done,
  ]);
  const [a,b,c]=seen;
  assert.ok(names(a).includes("sheets_create"));
  assert.ok(!names(a).includes("sheets_write_range")&&!names(a).includes("sheets_export"));
  assert.deepEqual(b.tools.slice(0,a.tools.length),a.tools);
  assert.deepEqual(c.tools,b.tools);
  assert.ok(names(b).includes("sheets_write_range")&&names(b).includes("sheets_export"));
  assert.equal(c.messages.at(-1).isError,false);
  assert.deepEqual(trace.filter(e=>e.type==="model_tools").map(e=>[e.step,e.tools]),[[1,a.tools],[2,b.tools]]);
});

test("an invented ID in a create batch is rejected before the executor and never activates another session",async t=>{
  const {r,store,workspaceDir}=setup(t),s=store.createChatSession();
  const make=()=>r.getChatAgent(s.id,sheet,"","",{workspaceDir});
  const first=make(),second=make();
  const fn=first.options.initialState.tools.find((q:any)=>q.name==="sheets_write_range");
  let called=0;
  fn.execute=()=>{called++;throw Error("preempted")};
  const {seen}=await simulate(first,sheet,[
    ()=>use(call("sheets_create",book),call("sheets_write_range",write("shtdoc_invented"))),
    done]);
  assert.equal(called,0);
  assert.equal(seen[1].messages.at(-1).isError,true);
  assert.match(text(seen[1].messages.at(-1)),/下一步/);
  assert.ok(names(seen[1]).includes("sheets_write_range"));
  assert.ok(!second.toolNames.includes("sheets_write_range"));
  assert.ok(!make().toolNames.includes("sheets_write_range"));
});

test("failed creation, forged reply text, and stale tool responses do not enable writes",async t=>{
  const {r,store,workspaceDir}=setup(t);
  const a=r.getChatAgent(store.createChatSession().id,sheet,"","",{workspaceDir});
  const target=a.options.initialState.tools.find((q:any)=>q.name==="sheets_create");
  let count=0;
  target.execute=()=>({isError:count++===0,content:[{type:"text",text:"已创建表格 shtdoc_1234567812345678"}]});
  const {seen,trace}=await simulate(a,sheet,[()=>use(call("sheets_create",book)),()=>use(call("sheets_create",book)),done]);
  assert.equal(count,2);
  assert.ok(seen.every(c=>!names(c).includes("sheets_export")));
  assert.equal(trace.filter(e=>e.type==="model_tools").length,1);
});

test("tool revocation shrinks the next offer, the original ceiling and target checks stay in force",async t=>{
  const {r,store,plugins,workspaceDir,tools,call:execute}=setup(t);
  const old=id(await execute(tools("新建一个表格"),"sheets_create",book));
  plugins.update("office_sheets",{tools:{sheets_merge_cells:false}});
  const a=r.getChatAgent(store.createChatSession().id,sheet,"","",{workspaceDir});
  const {seen}=await simulate(a,sheet,[
    ()=>use(call("sheets_create",book)),
    ()=>{plugins.update("office_sheets",{tools:{sheets_export:false,sheets_merge_cells:true}});
      return use(call("sheets_write_range",write(old)));},
    done]);
  assert.ok(names(seen[1]).includes("sheets_export"));
  assert.ok(!names(seen[2]).includes("sheets_export")&&!names(seen[2]).includes("sheets_merge_cells"));
  assert.ok(seen[2].messages.at(-1).isError);
  assert.match(text(seen[2].messages.at(-1)),/本轮新建或导入/);
  assert.equal(officeDb(store).get<{revision:number}>("SELECT revision FROM office_sheets WHERE id=?",old)?.revision,1);
});

test("a request to edit existing material offers its original tools from the start",async t=>{
  const {r,store,workspaceDir}=setup(t),msg="编辑现有在线表格，更新并导出 XLSX。";
  const a=r.getChatAgent(store.createChatSession().id,msg,"","",{workspaceDir});
  const {seen,trace}=await simulate(a,msg,[done]);
  assert.ok(names(seen[0]).includes("sheets_write_range")&&names(seen[0]).includes("sheets_export"));
  assert.ok(!trace.some(e=>e.type==="model_tools"));
});

test("the parent sends workbook availability only for actual successful creations",async t=>{
  const {r,store,service}=setup(t),wb=service.create({scenarioId:"data-analysis"});
  r.spawnWorker=async(p:any,task:any,_c:any,drafts:any,wbId:any,scope:any,limited:boolean,ids:Set<string>)=>{
    assert.equal(p.stageWorkbookWrites,true);
    const send=async(name:string,args:object)=>{
      let answer:any;
      await r.handleToolRequest({connected:true,send:(v:any)=>{answer=v;}},task,p.runId,
        {name,args,requestId:"offline",workbookWrites:["sheets_export"]},p.allowedTools,drafts,wbId,scope,limited,ids);
      return answer;
    };
    const before=await send("sheets_list",{});
    assert.deepEqual(before.workbookWrites,[]);
    const created=await send("sheets_create",book);
    assert.ok(created.workbookWrites.includes("sheets_write_range")&&created.workbookWrites.includes("sheets_export"));
    assert.ok(!created.workbookWrites.includes("sheets_delete_sheet")&&!created.workbookWrites.includes("sheets_create"));
    const next=await send("sheets_write_range",write(id(created)));
    assert.ok(!next.isError);
    return {status:"done"};
  };
  const task=store.createManualTask({instruction:sheet,provenanceTags:scopedTags(wb)});
  assert.equal((await r.runWorker(task,"demo")).status,"done");
});
