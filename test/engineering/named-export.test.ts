import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {executeTool,matchesExport,type ToolContext} from "../../server/gateway.js";
import {openContract,evidence,type Receipt} from "../../server/quality.js";
import {officeNames,requestedCopy} from "../../server/apps/requested-copy.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {openXlsxZip} from "../../server/apps/sheets/xlsx-zip.js";
import {createWorkbookFromSheets} from "../../server/apps/sheets/service.js";

const goal="创建在线表格《零件》并导出 XLSX，文件名 `备件 1.xlsx`。";
const doc="请新建在线文档《手册》并导出 DOCX，文件名 `说明书.docx`。";
const deck="A. 在线演示《培训》，设计一页。导出 PPTX（`培训.pptx`）。";
const label="office-exports/备件 1.xlsx";
const options={format:"xlsx"};
function setup(t:TestContext,prompt=goal){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"heron-export-turn-"));
  const store=new Store(tmp);
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const sessionId=store.createChatSession().id;
  const contract=openContract(store,{id:"control",goal:prompt,sessionId});
  const ctx:ToolContext={directOfficeSession:sessionId,contract,allowedTools:[
    "docs_read","docs_create","docs_export","slides_get_deck","slides_create","slides_export",
    "sheets_read_range","sheets_create","sheets_write_range","sheets_export"]};
  const run=async(name:string,args:Record<string,unknown>,override:Partial<ToolContext>={})=>{
    const result=await executeTool(store,{...ctx,...override},name,args);
    const p=evidence(store,override.contract??contract).at(-1)!.payload as Receipt;
    assert.equal(p.tool,name);assert.equal(result.isError,p.status!=="ok");
    return {text:result.content.map(b=>b.text).join("\n"),p};
  };
  const sheet=async(title="零件")=>{
    const {p,text}=await run("sheets_create",{title,sheets:[{name:"清单"}]});
    assert.ok(p.officeWrite,text);
    return {id:p.officeWrite.id,sheetId:text.match(/sht_[a-f0-9]{16}/)![0]};
  };
  const root=store.defaultFilesDir(),out=path.join(root,"office-exports");
  const file=path.join(root,label);
  return {store,ctx,contract,sessionId,root,out,file,run,sheet};
}

test("only a single explicit basename belongs to each titled export",()=>{
  assert.deepEqual(officeNames([goal,doc,deck].join("\n")).map(d=>[d.title,d.filename]),[
    ["手册","说明书.docx"],["零件","备件 1.xlsx"],["培训","培训.pptx"]]);
  for(const invalid of [
    goal+"只给我下载链接",goal+"不要保存副本",goal+"禁止落盘",goal+"先讨论",goal+"确认后保存",goal+"保存到 reports/。",goal+"请先问我",
    "示例\n"+goal,"> "+goal,"~~~\n"+goal+"\n~~~","请分析这段话："+goal,
    "不要"+goal,goal.replace("并导出","无需导出"),goal.replace("并导出","不导出"),
    goal+"\n"+goal.replace("备件","其他"),goal+"\n在线表格《另一份》",goal+"另给 `副本.xlsx`",
    goal.replace("《零件》",""),goal.replace("XLSX","DOCX"),goal.replace("XLSX，文件名",""),
    ...[".xlsx",".a.xlsx","../a.xlsx","data/b.xlsx","x\\a.xlsx","NUL.xlsx","A:dir.xlsx","例.docx","x\u202e.xlsx","a".repeat(201)+".xlsx"].map(n=>goal.replace("备件 1.xlsx",n)),
  ])assert.deepEqual(officeNames(invalid),[],invalid);
});

test("same turn DOCX and PPTX use actual binary text and preserve explicit overrides",async t=>{
  const {run,store,root}=setup(t,doc+"\n"+deck);
  for(const [app,title,key,format,filename,part] of [
    ["docs","手册","docId","docx","说明书.docx","word/document.xml"],
    ["slides","培训","deckId","pptx","培训.pptx","ppt/slides/slide1.xml"],
  ] as const){
    const init=app==="docs"?{title,markdown:"合计 756"}:{title,slides:[{layout:"title",title:"合计 756"}]};
    const {p:created,text}=await run(app+"_create",init);
    assert.ok(created.officeWrite,text);
    const args={[key]:created.officeWrite.id,format};
    const a=await run(app+"_export",args);
    assert.equal(a.p.requestedCopy,"created",a.text);
    assert.equal(a.p.exported?.path,"office-exports/"+filename);
    assert.ok(a.p.exported?.textExtracted&&matchesExport(store,a.p.exported));
    assert.match(openXlsxZip(fs.readFileSync(path.join(root,a.p.exported.path))).text(part)!,/756/);
    const b=await run(app+"_export",args);
    assert.deepEqual(b.p.exported,a.p.exported);assert.match(b.text,/复用同版/);
    const c=await run(app+"_export",{...args,filename:"alternative."+format});
    assert.equal(c.p.requestedCopy,undefined);
    assert.equal(c.p.exported?.path,"office-exports/alternative."+format);
  }
});

test("same workbook revision reuses verified bytes, newer revision preserves both receipts",async t=>{
  const {run,store,root,sheet,out}=setup(t);
  const {id,sheetId}=await sheet();
  const a=await run("sheets_export",{id,...options});
  assert.equal(a.p.exported?.path,label,a.text);
  assert.ok(a.p.exported?.textExtracted);
  const b=await run("sheets_export",{id,...options});
  assert.deepEqual(b.p.exported,a.p.exported);
  assert.equal(b.p.requestedCopy,"reused");assert.match(b.text,/复用同版/);
  assert.equal(fs.readdirSync(out).length,1);
  await run("sheets_write_range",{id,sheetId,range:"A1",values:[[819]]});
  const c=await run("sheets_export",{id,...options});
  assert.match(c.text,/实际路径/);assert.equal(c.p.exported?.revision,2);
  assert.equal(c.p.exported?.path,"office-exports/备件 1-v2.xlsx");
  assert.ok(matchesExport(store,c.p.exported)&&matchesExport(store,a.p.exported));
  assert.match(openXlsxZip(fs.readFileSync(path.join(root,c.p.exported.path))).text("xl/worksheets/sheet1.xml")!,/819/);
  const d=await run("sheets_export",{id,...options});
  assert.deepEqual(d.p.exported,c.p.exported);assert.equal(fs.readdirSync(out).length,2);
});

test("no new write for unbound, delegated, mismatched, stale or unreadable contexts",async t=>{
  const {store,ctx,sessionId,contract,sheet,out,run}=setup(t);
  const {id}=await sheet();
  const args={id,...options};
  for(const override of [
    {directOfficeSession:undefined},{directOfficeSession:"different"},{taskId:"worker"},{runId:"other"},{monitorId:"monitor"},
    {allowedTools:["sheets_export"]},
  ]){
    const r=await run("sheets_export",args,override);
    assert.equal(r.p.status,"ok",r.text);assert.equal(r.p.exported,undefined);
  }
  const denied=await run("sheets_export",args,{allowedTools:["sheets_read_range"]});
  assert.equal(denied.p.status,"denied");
  const prior=createWorkbookFromSheets(officeDb(store),{title:"零件"},[{name:"prior",cells:{}}]);
  assert.equal((await run("sheets_export",{id:prior.id,...options})).p.exported,undefined);
  const save=requestedCopy(store,contract,sessionId,"sheets_export",args,n=>ctx.allowedTools.includes(n));
  assert.ok(save);
  ctx.allowedTools=["sheets_export"];
  assert.throws(()=>save(id,1,Buffer.from("fixture")),/权限/);
  ctx.allowedTools.push("sheets_read_range");
  openContract(store,{id:contract.id,sessionId,goal:"取消保存副本"});
  assert.throws(()=>save(id,1,Buffer.from("fixture")),/请求/);
  assert.equal((await run("sheets_export",args)).p.exported,undefined);
  assert.ok(!fs.existsSync(out));
});

test("intervening changes, unobserved revisions and custom options disable automatic persistence",async t=>{
  const {store,sheet,out,run,contract,sessionId}=setup(t);
  const {id,sheetId}=await sheet();
  const args={id,...options};
  assert.equal((await run("sheets_export",{...args,sheetId})).p.exported,undefined);
  const save=requestedCopy(store,contract,sessionId,"sheets_export",args,()=>true);
  assert.ok(save);
  officeDb(store).run("UPDATE office_sheets SET revision=revision+1 WHERE id=?",id);
  assert.throws(()=>save(id,1,Buffer.from("fixture")),/内容/);
  await run("sheets_write_range",{id,sheetId,range:"A1",values:[[819]]});
  assert.equal((await run("sheets_export",args)).p.exported,undefined);
  assert.ok(!fs.existsSync(out));
});

test("collisions and the export limit do not overwrite, prune, or create false receipts",async t=>{
  const {sheet,run,file,out}=setup(t);
  const {id}=await sheet();
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(file,"other");
  const r=await run("sheets_export",{id,...options});
  assert.equal(r.p.status,"error");assert.equal(r.p.exported,undefined);
  assert.equal(fs.readFileSync(file,"utf8"),"other");assert.equal(fs.readdirSync(out).length,1);
  fs.renameSync(file,path.join(out,"old"));
  for(let i=1;i<200;i++)fs.writeFileSync(path.join(out,String(i)),"keep");
  const full=await run("sheets_export",{id,...options});
  assert.equal(full.p.status,"error");assert.equal(full.p.exported,undefined);
  assert.equal(fs.readdirSync(out).length,200);assert.ok(!fs.existsSync(file));
});

test("tampered bytes of the same size invalidate retries",async t=>{
  const {run,file,sheet,out}=setup(t);
  const {id}=await sheet();
  const a=await run("sheets_export",{id,...options});
  assert.ok(a.p.exported);
  const modified=Buffer.alloc(a.p.exported.bytes,42);
  fs.writeFileSync(file,modified);
  const b=await run("sheets_export",{id,...options});
  assert.equal(b.p.status,"error");assert.equal(b.p.exported,undefined);
  assert.deepEqual(fs.readFileSync(file),modified);assert.equal(fs.readdirSync(out).length,1);
});

test("a different title or two candidate workbooks never supplies the missing filename",async t=>{
  const {sheet,run,out}=setup(t);
  const other=await sheet("标题不同");
  assert.equal((await run("sheets_export",{id:other.id,...options})).p.exported,undefined);
  const second=await sheet();
  assert.equal((await run("sheets_export",{id:second.id,...options})).p.exported,undefined);
  assert.ok(!fs.existsSync(out));
});
