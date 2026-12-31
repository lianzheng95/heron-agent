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
import {officeLimit} from "../../server/workbench/office-scope.js";
import {scopedTags} from "../../server/workbench/scope.js";



const sheet="请创建在线表格《对照》，写入项目和金额，并导出 XLSX。";
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-new-books-")),store=new Store(dir);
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
const get=(store:Store,id:string)=>officeDb(store).get("SELECT * FROM office_sheets WHERE id=?",id);

test("distinguish requested new workbooks from existing tables, examples, recurring and mixed changes",()=>{
  for(const s of [sheet,"创建一份在线表格并导出 XLSX。","请交付：① 在线表格《清单》并导出 XLSX。","把对比做成在线表格。"])
    assert.equal(officeLimit(s)?.newWorkbooksOnly,true,s);
  for(const s of ["如何创建在线表格？","为工作簿创建工作表并导出 XLSX。","帮我做个方案，示例指令：创建在线表格。",
    "请创建在线文档，引用“创建在线表格”这句话。","生成在线文档。\n> 创建在线表格。","不要创建在线表格，导出已有工作簿。",
    "交付：修改在线表格《稿》，并导出 XLSX。",...["还要修改旧表。","每周更新。","请删除多余工作表。","同时备份原表。",
      "在现有表中添加一列。","需要恢复版本。","更新另一张表。","在工作簿中追加行。"].map(s=>sheet+s)])
    assert.ok(!officeLimit(s)?.newWorkbooksOnly,s);
});

test("a self-contained export bundle omits delegation without blocking requested follow-ups",t=>{
  const {names}=setup(t);
  const bundle=sheet+"另生成在线文档并导出 DOCX。";
  const old=names("查看全部可用工具。");
  const after=names(bundle);
  for(const n of ["create_monitor","create_task","schedule_task","update_monitor"]){
    assert.ok(old.includes(n),n);assert.ok(!after.includes(n),n);
  }
  for(const n of ["sheets_write_range","sheets_export","docs_create","docs_export"])assert.ok(after.includes(n));
  assert.ok(names(bundle+"另安排每周一上午定时更新。").includes("schedule_task"));
  assert.ok(names(bundle+"并创建任务在明天跟进。").includes("create_task"));
});

test("an old workbook with the same title stays readable and unchanged when creating a new one",async t=>{
  const {store,tools,call}=setup(t),previous=tools("随便聊聊");
  const old=id(await call(previous,"sheets_create",book));
  assert.ok(!(await call(previous,"sheets_write_range",write(old,"保留"))).isError);
  const before=get(store,old);
  const ts=tools(sheet),result=await call(ts,"sheets_create",book),fresh=id(result);
  assert.notEqual(old,fresh);
  for(const n of ["sheets_delete_sheet","sheets_delete_rows","sheets_delete_cols","sheets_trash","sheets_history"])
    assert.ok(!ts.some(t=>t.name===n),n);
  assert.match(text(await call(ts,"sheets_read_range",{id:old,sheetId:"数据",range:"A1"})),/保留/);
  for(const [op,args] of [["sheets_write_range",{...write(old),newWorkbooks:[old]}],
    ["sheets_clear_range",{id:old,sheetId:"数据",range:"A1"}],
    ["sheets_update_sheet",{id:old,sheetId:"数据",name:"新名"}],
    ["sheets_export",{id:old,format:"xlsx"}],
    ["office_move_to_folder",{app:"sheets",itemId:old,folderId:""}],
    ["office_move_to_folder",{app:" sheets ",itemId:old,folderId:""}]] as const){
    const r=await call(ts,op,args);
    assert.ok(r.isError,op);assert.match(text(r),/本轮新建或导入/);
  }
  assert.deepEqual(get(store,old),before);
  for(const [op,args] of [["sheets_write_range",write(fresh,"临时")],["sheets_clear_range",{id:fresh,sheetId:"数据",range:"A1"}],
    ["sheets_write_range",write(fresh,"最终")],["sheets_export",{id:fresh,format:"xlsx"}],
    ["office_move_to_folder",{app:"sheets",itemId:fresh,folderId:""}]] as const){
    const r=await call(ts,op,args);
    assert.ok(!r.isError,text(r));
  }
  assert.match(text(await call(ts,"sheets_read_range",{id:fresh,sheetId:"数据",range:"A1"})),/最终/);
  assert.deepEqual(get(store,old),before);
});
test("an ID is private to its originating turn even across overlapping chats and later calls",async t=>{
  const {store,tools,call,plugins}=setup(t);
  const a=tools(sheet),b=tools(sheet,store.createChatSession().id);
  const [left,right]=await Promise.all([a,b].map(async ts=>id(await call(ts,"sheets_create",book))));
  assert.ok((await call(a,"sheets_write_range",write(right))).isError);
  assert.ok((await call(b,"sheets_write_range",write(left))).isError);
  assert.ok(!(await call(a,"sheets_write_range",write(left))).isError);
  assert.ok(!(await call(b,"sheets_write_range",write(right))).isError);
  assert.ok((await call(tools(sheet),"sheets_write_range",write(left))).isError);
  assert.ok(!(await call(tools("更新已有工作簿。"),"sheets_write_range",write(left))).isError);
  plugins.update("office_sheets",{tools:{sheets_write_range:false}});
  assert.ok((await call(a,"sheets_write_range",write(left))).isError);
});
test("CSV import and workbench artifact import each authorize only the returned workbook",async t=>{
  const {tools,store,service,call}=setup(t),wb=service.create({scenarioId:"data-analysis"});
  const dir=path.join(store.dir,"workbench-files",wb.id);
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"data.csv"),csv="项目,值\n数量,2";
  fs.writeFileSync(file,csv);
  store.db.run("INSERT INTO workbench_artifacts (id,workbench_id,run_id,task_id,name,kind,mime,size,path,source,created_at) VALUES (?,?,NULL,NULL,?,?,'text/plain',?,?,'manual',?)",
    "wba_data",wb.id,"data.csv","csv",Buffer.byteLength(csv),path.relative(store.dir,file).split(path.sep).join("/"),new Date().toISOString());
  const ts=tools(sheet,wb.chatSessionId),other=tools(sheet,wb.chatSessionId);
  assert.ok((await call(ts,"sheets_import",{title:"错误"})).isError);
  const fromCsv=id(await call(ts,"sheets_import",{csv,sheetName:"数据"}));
  assert.ok(!(await call(ts,"sheets_write_range",write(fromCsv))).isError);
  const artifact=id(await call(ts,"office_import_workbench",{action:"import",artifactId:"wba_data"}));
  for(const itemId of [fromCsv,artifact]){
    const args={itemId,app:"sheets",folderId:""};
    assert.ok(!(await call(ts,"office_move_to_folder",args)).isError);
    assert.ok((await call(other,"office_move_to_folder",args)).isError);
  }
});
test("a scoped worker enforces the parent's grant on every request without trusting child state",async t=>{
  const {r,store,service,tools,call}=setup(t),wb=service.create({scenarioId:"data-analysis"});
  const original=id(await call(tools(sheet),"sheets_create",book));
  const before=get(store,original);
  r.spawnWorker=async(p:any,task:any,_c:any,drafts:any,wbId:any,scope:any,limited:boolean,ids:Set<string>)=>{
    assert.ok(limited&&ids instanceof Set);assert.equal(ids.size,0);assert.ok(!("newWorkbooks" in p));
    assert.ok(!p.allowedTools.includes("sheets_delete_sheet"));
    assert.match(p.toolSpecs.find((s:any)=>s.name==="sheets_create").description,/本轮新建/);
    const tool=async(name:string,args:any)=>{
      let response:any;
      const child={connected:true,send:(value:any)=>{response=value;}};
      await r.handleToolRequest(child,task,p.runId,{name,args,newWorkbooks:[original],requestId:"x"},
        p.allowedTools,drafts,wbId,scope,limited,ids);
      return response;
    };
    const fresh=id(await tool("sheets_create",book));
    assert.deepEqual([...ids],[fresh]);
    assert.ok((await tool("sheets_write_range",write(original))).isError);
    assert.ok(!(await tool("sheets_write_range",write(fresh))).isError);
    return {status:"done"};
  };
  const task=store.createManualTask({instruction:sheet,provenanceTags:scopedTags(wb)});
  assert.equal((await r.runWorker(task,"demo")).status,"done");
  assert.deepEqual(get(store,original),before);
});
