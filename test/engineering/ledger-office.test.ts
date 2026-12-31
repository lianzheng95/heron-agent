import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {scopedTags} from "../../server/workbench/scope.js";
import {ledgerOffice,withinLedger} from "../../server/workbench/ledger-office.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import type {WorkerPayload,ToolResponse} from "../../server/types.js";

const doc="doc_aaaaaaaaaaaaaaaa",book="shtdoc_bbbbbbbbbbbbbbbb";
const taskText=(d=doc,b=book)=>"每日核对库存台账，读取在线表格 "+b+" 和记录文档 "+d+"，只更新数量并追加盘点结论。";
const tools=["docs_read","docs_search","docs_append_blocks","docs_create","docs_replace_content",
  "sheets_read_range","sheets_create","sheets_write_range","sheets_trash","sheets_add_chart","office_search","list_files"];

test("only a declared pair qualifies, even when workbook and document share an id suffix",()=>{
  const scope={docId:doc,workbookId:book};
  assert.deepEqual(ledgerOffice(taskText()),scope);
  assert.deepEqual(ledgerOffice(taskText(doc,"sht"+doc)),{docId:doc,workbookId:"sht"+doc});
  for(const s of [taskText("",book),taskText(doc,""),taskText("“"+doc+"”"),taskText(doc+"1"),taskText("https://example.invalid/"+doc),
    taskText().replace("追加","核实"),taskText().replace("台账","数据"),"> "+taskText(),"\x60\x60\x60\n"+taskText()+"\n\x60\x60\x60",
    ...["例如","再更新另一份记录","生成图表","创建工作表","用 sheets_merge_cells","导出 PDF",
      "另有工作簿 shtdoc_ffffffffffffffff","查对文档 doc_ffffffffffffffff","请翻译附件"].map(s=>taskText()+s)])
    assert.equal(ledgerOffice(s),undefined,s);
  assert.ok(!withinLedger(scope,"office_docs","docs_replace_content",{docId:doc}));
  assert.ok(!withinLedger(scope,"office_sheets","sheets_trash",{id:book}));
});

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ledger-office-"));
  const store=new Store(dir),rt:any=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{rt.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  rt.wake=()=>{};
  for(const id of ["office_docs","office_sheets","office_core"])rt.plugins.update(id,{enabled:true});
  const wb=new WorkbenchService(store).create({scenarioId:"admin"});
  const origin={originChatSessionId:wb.chatSessionId,provenanceTags:scopedTags(wb)};
  async function start(instruction:string,grants?:string[],resume=false){
    const schedule=grants&&store.addSchedule({...origin,instruction,tools:grants,timeOfDay:"09:00",frequency:"daily"});
    const task=store.createManualTask({...origin,instruction,scheduleId:schedule?.id});
    let p!:WorkerPayload,params:any[]=[];
    rt.spawnWorker=async(payload:WorkerPayload,_task:any,_connection:any,...rest:any[])=>{p=payload;params=rest;return {status:"done"};};
    await rt.runWorker(task,"attempt-"+task.id,resume?{messages:[],steps:2}:undefined);
    const [drafts,wbId,source,limited,ids,office,ledger]=params;
    const call=async(name:string,args:object={})=>{
      let r!:ToolResponse;
      await rt.handleToolRequest({connected:true,send:(v:ToolResponse)=>{r=v;}},task,p.runId,
        {name,args,requestId:"case",ledgerOffice:args},p.allowedTools,drafts,wbId,source,limited,ids,undefined,office,ledger);
      return r;
    };
    return {p,call,schedule,ledger};
  }
  return {store,rt,start};
}
function ok(r:ToolResponse){
  assert.ok(!r.isError,r.content[0].text);
  return r.content[0].text;
}

test("the ledger cannot widen a grant, change a manual task or override a mixed export",async t=>{
  const {start}=setup(t);
  for(const a of [await start(taskText()),await start(taskText()+"导出 xlsx。",tools)]){
    assert.equal(a.ledger,undefined);
    assert.ok(a.p.allowedTools.includes("docs_create"));
    assert.ok(!a.p.systemPrompt.includes("办公工具仅限指定"));
  }
  for(const a of [await start(taskText(),["docs_read","sheets_read_range"]),await start(taskText(),tools,true)]){
    assert.deepEqual(a.ledger,{docId:doc,workbookId:book});
    assert.ok(a.p.systemPrompt.includes("办公工具仅限指定"));
    assert.ok(!a.p.allowedTools.includes("docs_create"));
    if(!a.p.resume)assert.deepEqual(a.p.allowedTools.sort(),["docs_read","sheets_read_range"]);
    else assert.ok(a.p.allowedTools.includes("docs_append_blocks"));
  }
});
test("real document search filters before limit, reads and writes cannot escape the pair",async t=>{
  const {start,store}=setup(t);
  const seed=await start("准备测试");
  const create=async(title:string)=>ok(await seed.call("docs_create",{title,markdown:"共享文本"})).match(/doc_[a-f0-9]{16}/)![0];
  const make=async()=>ok(await seed.call("sheets_create",{title:"测试",sheets:[{name:"库存"}]})).match(/shtdoc_[a-f0-9]{16}/)![0];
  const d=await create("记录"),other=await create("其他"),b=await make(),extra=await make();
  const a=await start(taskText(d,b),tools);
  const write=(id:string)=>({id,sheetId:"库存",range:"A2",values:[[35]]});
  const read=(id:string)=>({id,sheetId:"库存",range:"A2"});
  assert.deepEqual(a.p.allowedTools.slice().sort(),["docs_read","docs_search","docs_append_blocks","sheets_read_range","sheets_write_range","list_files"].sort());
  assert.equal(a.p.stageOffice,undefined);
  for(const {name,parameters} of a.p.toolSpecs!){
    const fields=parameters.properties as Record<string,any>;
    if(name==="docs_append_blocks"||name==="docs_read"){
      assert.deepEqual(fields.docId.enum,[d]);
      assert.ok(!("forceUnlock" in fields));
    }
    if(name.startsWith("sheets_"))assert.deepEqual(fields.id.enum,[b]);
  }
  const hit=ok(await a.call("docs_search",{query:"共享文本",limit:1,docId:other}));
  assert.ok(hit.includes(d)&&!hit.includes(other));
  assert.ok(!ok(await a.call("docs_search",{query:"其他"})).includes(other));
  assert.ok(ok(await seed.call("docs_search",{query:"共享文本"})).includes(other));
  for(const [name,args] of [
    ["docs_read",{docId:other}],["docs_append_blocks",{docId:other,markdown:"越界"}],
    ["docs_append_blocks",{docId:d,forceUnlock:true,markdown:"越界"}],
    ["docs_append_blocks",{docId:[d],markdown:"越界"}],
    ["sheets_write_range",write(extra)],["sheets_read_range",read(extra)],
    ["docs_replace_content",{docId:d,markdown:"越界"}],["sheets_trash",{id:b}],
  ] as const)assert.ok((await a.call(name,args)).isError,name);
  assert.equal(store.db.get<any>("SELECT count(*) n FROM tool_calls WHERE status='denied'").n,8);
  ok(await a.call("docs_append_blocks",{docId:d,markdown:"已核实"}));
  ok(await a.call("sheets_write_range",write(b)));
  const after=ok(await a.call("docs_read",{docId:d}));
  assert.ok(after.includes("已核实")&&!after.includes("越界"));
  assert.ok(!ok(await seed.call("docs_read",{docId:other})).includes("越界"));
  assert.ok(ok(await a.call("sheets_read_range",read(b))).includes("35"));
  assert.ok(!ok(await seed.call("sheets_read_range",read(extra))).includes("35"));
});
test("revocation and a changed schedule both take precedence over a captured target",async t=>{
  const {start,store}=setup(t);
  const seed=await start("准备测试");
  const d=ok(await seed.call("docs_create",{title:"记录",markdown:"园区"})).match(/doc_[a-f0-9]{16}/)![0];
  const a=await start(taskText(d),tools);
  ok(await a.call("docs_read",{docId:d}));
  store.updateSchedule(a.schedule!.id,{tools:["docs_read"]});
  assert.ok((await a.call("docs_append_blocks",{docId:d,markdown:"越界"})).isError);
  store.updateSchedule(a.schedule!.id,{instruction:taskText(),tools});
  assert.ok((await a.call("docs_read",{docId:d})).isError);
  assert.ok((await a.call("docs_append_blocks",{docId:d,markdown:"越界"})).isError);
  assert.ok(!ok(await seed.call("docs_read",{docId:d})).includes("越界"));
});
