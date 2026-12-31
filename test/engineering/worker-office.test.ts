import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {scopedTags} from "../../server/workbench/scope.js";
import {visibleTools} from "../../server/workbench/workbook-stage.js";
import {workerOfficeView,type WorkerOffice} from "../../server/workbench/worker-office.js";
import type {WorkerPayload,ToolResponse} from "../../server/types.js";

const suite="制作在线文档、在线表格和在线演示，并导出 DOCX、XLSX、PPTX。";
const book={title:"已有数据",sheets:[{name:"数据"}]};
const write=(id:string)=>({id,sheetId:"数据",range:"A1",values:[[2]]});
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"worker-office-"));
  const store=new Store(dir),rt:any=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{rt.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  rt.wake=()=>{};
  for(const id of ["office_docs","office_sheets","office_slides","office_core"])rt.plugins.update(id,{enabled:true});
  const svc=new WorkbenchService(store),wb=svc.create({scenarioId:"consulting"});
  const origin={originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)};
  async function start(instruction=suite,tools?:string[],resume=false){
    const schedule=tools&&store.addSchedule({...origin,instruction,tools,timeOfDay:"11:20",frequency:"daily"});
    const task=store.createManualTask({...origin,instruction,scheduleId:schedule?.id});
    let p!:WorkerPayload,params:any[]=[];
    rt.spawnWorker=async(payload:WorkerPayload,_t:any,_c:any,...rest:any[])=>{
      p=payload;params=rest;return {status:"done"};
    };
    await rt.runWorker(task,"attempt-"+task.id,resume?{messages:[],steps:2}:undefined);
    const [drafts,wbId,scope,limited,ids,state]=params;
    const view=p.stageOffice&&workerOfficeView(p.toolSpecs!,p.stageOffice);
    const names=()=>visibleTools(p.toolSpecs!,view?.stage).map(s=>s.name);
    const call=async(name:string,args:object={})=>{
      let response!:ToolResponse;
      await rt.handleToolRequest({connected:true,send:(r:ToolResponse)=>{response=r;}},task,p.runId,
        {name,args,requestId:"check",officeVisible:p.allowedTools,stageOffice:[]},p.allowedTools,drafts,wbId,scope,limited,ids,undefined,state);
      view?.refresh(response.officeVisible);
      return response;
    };
    return {p,names,call,schedule,state:state as WorkerOffice|undefined};
  }
  return {store,rt,svc,wb,start};
}
function ok(r:ToolResponse){
  assert.ok(!r.isError,r.content[0].text);
  return r.content[0].text;
}
test("parent blocks forged early edits and opens only the application established by successful built-in results",async t=>{
  const {start,store}=setup(t),a=await start();
  const original=a.names();
  assert.ok(a.p.stageOffice?.includes("docs_export"));
  assert.ok(a.p.stageOffice.includes("slides_export"));
  assert.ok(!original.includes("docs_export")&&original.includes("docs_read"));
  assert.ok((await a.call("docs_export",{docId:"doc_aaaaaaaaaaaaaaaa",format:"docx"})).isError);
  assert.equal(store.db.get<any>("SELECT status FROM tool_calls WHERE name='docs_export'").status,"denied");
  ok(await a.call("docs_search",{query:"doc_aaaaaaaaaaaaaaaa"}));
  assert.ok((await a.call("docs_read",{docId:"doc_aaaaaaaaaaaaaaaa"})).isError);
  assert.deepEqual(a.names(),original);
  ok(await a.call("slides_create",{title:"测试"}));
  const slides=a.names();
  assert.ok(slides.includes("slides_export")&&!slides.includes("docs_export"));
  assert.deepEqual(slides.slice(0,original.length),original);
  const created=ok(await a.call("docs_create",{title:"新文件",markdown:"正文"}));
  assert.deepEqual(a.names().slice(0,slides.length),slides);
  assert.ok(a.names().includes("docs_export"));
  const docId=created.match(/doc_[a-f0-9]{16}/)![0];
  const b=await start("修改已有在线文档，导出 DOCX。");
  assert.ok(!b.names().includes("docs_export"));
  ok(await b.call("docs_read",{docId}));
  assert.ok(b.names().includes("docs_export"));
});
test("workbook discovery and document creation cannot grant editing of an earlier workbook",async t=>{
  const {start}=setup(t);
  const old=ok(await (await start()).call("sheets_create",book)).match(/shtdoc_[a-f0-9]{16}/)![0];
  const a=await start("创建在线表格《对照》和在线文档《计划》，导出 XLSX 与 DOCX。");
  assert.ok(a.p.stageWorkbookWrites&&a.p.stageOffice);
  ok(await a.call("sheets_search",{query:book.title}));
  ok(await a.call("docs_create",{title:"文档"}));
  assert.ok(!a.names().includes("sheets_write_range"));
  const id=ok(await a.call("sheets_create",book)).match(/shtdoc_[a-f0-9]{16}/)![0];
  assert.ok(a.names().includes("sheets_write_range"));
  assert.ok((await a.call("sheets_write_range",write(old))).isError);
  ok(await a.call("sheets_write_range",write(id)));
});
test("a schedule never gains a new permission, loses a revoked export, and stops on deletion",async t=>{
  const {start,rt,store}=setup(t);
  const a=await start("编辑现有在线文档并导出 DOCX。",["docs_list","docs_create","docs_export"]);
  assert.ok(a.state);
  assert.ok(!a.names().includes("docs_export"));
  ok(await a.call("docs_create",{title:"会议记录"}));
  assert.ok(a.names().includes("docs_export")&&!a.names().includes("docs_append_blocks"));
  rt.plugins.update("office_docs",{tools:{docs_export:false}});
  ok(await a.call("docs_list"));
  assert.ok(!a.names().includes("docs_export"));
  assert.ok((await a.call("docs_export")).isError);
  store.removeSchedule(a.schedule!.id);
  assert.ok((await a.call("docs_list")).isError);
  assert.deepEqual(a.names(),[]);
});
test("known IDs, input-only queries, resume and a grant without discovery keep the original surface",async t=>{
  const {start}=setup(t);
  for(const b of [await start(suite+" 原稿 doc_1234567890abcdef"),await start("列出可用的工具列表"),
    await start(suite,undefined,true),await start("导出在线文档 DOCX。",["docs_export"])]){
    assert.equal(b.p.stageOffice,undefined);
    assert.equal(b.state,undefined);
  }
});
