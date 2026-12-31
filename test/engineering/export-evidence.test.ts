import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {closeOfficeDb,officeDb} from "../../server/apps/db.js";
import {createDoc,exportView} from "../../server/apps/docs/service.js";
import {exportDoc,writeExportFile,exportBasename} from "../../server/apps/docs/export.js";
import {createWorkbookFromSheets} from "../../server/apps/sheets/service.js";
import {createDeck} from "../../server/apps/slides/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import {executeTool,matchesExport} from "../../server/gateway.js";
import {openContract,evidence,digest} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {snapshotCandidate,reviewInput} from "../../server/verifier.js";

function fixture(t:TestContext){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"heron-export-proof-"));
  const store=new Store(tmp);
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const root=store.defaultFilesDir();
  fs.mkdirSync(root,{recursive:true});
  const db=officeDb(store);
  const created=createDoc(db,{title:"归档测试",markdown:"第四季度共三份合同。\n\npassword: confidential-fixture"});
  assert.ok(created.ok);
  const docId=created.item.id;
  const contract=openContract(store,{id:"doc",goal:"请核对并导出在线文档"});
  const run=(read:boolean)=>executeTool(store,{contract,allowedTools:read?["docs_read","docs_export"]:["docs_export"]},"docs_export",{docId,format:"docx"});
  return {root,contract,docId,store,run,db};
}
test("optional named exports preserve the Office tool counts and spec budgets",()=>{
  for(const [app,count,cap] of [["docs",30,23000],["sheets",43,32200],["slides",27,26600]] as const){
    const tools=BUILTIN_PLUGINS.find(p=>p.id==="office_"+app)!.tools;
    assert.equal(tools.length,count);
    const size=tools.reduce((n,{name,description,parameters})=>n+JSON.stringify({name,description,parameters}).length,0);
    assert.ok(size<=cap,app+" spec size "+size);
    const spec=tools.find(t=>t.name===app+"_export")!.parameters as {properties:Record<string,{type:string}>;required:string[]};
    assert.equal(spec.properties.filename.type,"string");
    assert.equal(spec.required.includes("filename"),false);
    const doc=fs.readFileSync(path.resolve("docs/office-suite",app+".md"),"utf8");
    assert.ok(doc.replace(/(\d),(?=\d{3})/g,"$1").includes(String(size)),app+" needs a current spec measurement");
  }
});
test("named binary exports are confined to the usual folder and keep collisions distinct",async t=>{
  for(const name of ["..\\test.docx","../test.docx","C:abc.docx","NUL.docx","lpt2.docx","~:file.docx","file.xlsx",".docx","link.docx.exe","a\n.docx"])
    assert.throws(()=>exportBasename(name,"docx"));
  assert.throws(()=>exportBasename("sample.html","html"));
  const {store,docId,contract,root}=fixture(t);
  const run=()=>executeTool(store,{contract,allowedTools:["docs_export"]},"docs_export",{docId,format:"docx",filename:"检查表.docx"});
  const a=await run(),b=await run();
  assert.match(a.content[0].text,/office-exports\/检查表\.docx/);
  assert.match(b.content[0].text,/office-exports\/检查表-2\.docx/);
  assert.equal(fs.readdirSync(path.join(root,"office-exports")).length,2);
});
test("PPTX notes and XLSX formulas come from real binary output and require independent read grants",async t=>{
  const {store,contract,db}=fixture(t);
  const {id}=createWorkbookFromSheets(db,{title:"明细"},[{name:"明细",cells:{A1:{input:"1"},B1:{input:"=A1+1"}}}]);
  const {id:deckId}=createDeck(db,{title:"演示",slides:[{title:"第一页",notes:"真实备注"},{title:"第二页"}]});
  const tool=async(name:string,args:Record<string,unknown>,read?:string)=>{
    const result=await executeTool(store,{contract,allowedTools:read?[name,read]:[name]},name,args);
    assert.equal(result.isError,false,result.content[0].text);
    return evidence(store,contract).filter(e=>e.kind==="operation").at(-1)!.payload;
  };
  const sheet=await tool("sheets_export",{id,format:"xlsx",filename:"表格.xlsx"},"sheets_read_range");
  assert.ok(matchesExport(store,sheet.exported));
  assert.equal(sheet.exported.path,"office-exports/表格.xlsx");
  assert.match(sheet.excerpt,/"formulas":1/);
  assert.match(sheet.excerpt,/"refs":\["B1"\]/);
  const download=await tool("sheets_export",{id,format:"xlsx"},"sheets_read_range");
  assert.equal(download.exported,undefined);
  assert.match(download.excerpt,/未保存本地副本/);
  const slide=await tool("slides_export",{deckId,format:"pptx",filename:"例子.pptx"},"slides_get_deck");
  assert.ok(matchesExport(store,slide.exported));
  assert.match(slide.excerpt,/"pages":2,"withNotes":1/);
  for(const op of [await tool("slides_export",{deckId,filename:"演示.pptx"}),await tool("sheets_export",{id,format:"xlsx",filename:"测试.xlsx"})]){
    assert.equal(op.exported.textExtracted,false);
    assert.doesNotMatch(op.excerpt,/withNotes|formulas|真实备注/);
  }
});
test("export evidence corresponds to actual DOCX bytes, stays out of model output and rejects a later edit",async t=>{
  const {root,contract,docId,store,run}=fixture(t);
  const result=await run(true);
  assert.equal(result.isError,false);
  assert.doesNotMatch(JSON.stringify(result),/三份合同|confidential-fixture/);
  const op=reviewInput(snapshotCandidate(store,contract,root,"")).operations.at(-1)!;
  const proof=op.exported!;
  assert.equal(proof.docId,docId);
  assert.equal(proof.textExtracted,true);
  assert.ok(matchesExport(store,proof));
  assert.match(op.excerpt!,/三份合同/);
  assert.doesNotMatch(JSON.stringify(evidence(store,contract)),/confidential-fixture/);
  const file=path.join(root,proof.path);
  assert.equal(proof.hash,digest(fs.readFileSync(file)));
  const res=await deliver(store,contract,root,"文档已导出",{provider:"test",model:"test"},
    {costUsd:0,inputTokens:0,outputTokens:0},{alive:()=>true,started:Date.now()},async()=>{
      fs.writeFileSync(file,Buffer.alloc(proof.bytes));
      return JSON.stringify({checks:[{target:"正文",matches:true,evidence:"三份合同"}],decision:"PASS",issues:[]});
    });
  assert.equal(matchesExport(store,proof),false);
  assert.equal(res.verdict.decision,"UNVERIFIED");
  assert.equal(res.verdict.issues[0].code,"STALE");
  assert.ok(!evidence(store,contract).some(e=>e.kind==="verification"&&e.payload.decision==="PASS"));
});
test("export without a read grant can bind a file but cannot expose the body",async t=>{
  const {store,contract,run}=fixture(t);
  assert.equal((await run(false)).isError,false);
  const op=evidence(store,contract).find(e=>e.kind==="operation")!.payload;
  assert.equal(op.exported.textExtracted,false);
  assert.doesNotMatch(JSON.stringify(op),/三份合同|confidential-fixture/);
});
test("download remains available on disk failure while the agent never claims delivery",async t=>{
  const {store,contract,root,run,db,docId}=fixture(t);
  fs.writeFileSync(path.join(root,"office-exports"),"blocked");
  const view=exportView(db,docId);
  assert.ok(view.ok);
  const download=await exportDoc(store,view.row,view.content,"docx");
  assert.ok(download.ok);
  assert.equal(download.saved,false);
  assert.equal(download.file.relativePath,"");
  assert.ok(download.file.buffer.length>100);
  const result=await run(true);
  assert.equal(result.isError,true);
  assert.doesNotMatch(JSON.stringify(result),/office-exports/);
  assert.equal(evidence(store,contract)[0].payload.status,"error");
});
test("same-minute output names cannot replace prior deliverables",t=>{
  const {store}=fixture(t);
  const first=writeExportFile(store,"same.md",Buffer.from("first"));
  const next=writeExportFile(store,"same.md",Buffer.from("second"));
  assert.notEqual(first.relativePath,next.relativePath);
  assert.equal(fs.readFileSync(first.absolutePath,"utf8"),"first");
  assert.equal(fs.readFileSync(next.absolutePath,"utf8"),"second");
  assert.throws(()=>writeExportFile(store,"../escape.md",Buffer.from("bad")));
});
