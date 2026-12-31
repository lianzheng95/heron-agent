import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import {Store} from "../../server/store.js";
import {PluginService} from "../../server/plugins/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import {openContract,evidence,type Receipt} from "../../server/quality.js";
import {executeTool,type ToolContext} from "../../server/gateway.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {createDoc} from "../../server/apps/docs/service.js";
import {createSheet,getSheetRow,loadWorkbook,writeValues} from "../../server/apps/sheets/service.js";
import {officeCurrent,marksFor} from "../../server/apps/online-evidence.js";
import {updateRequested,updatedInputs} from "../../server/apps/archive-source.js";
import {listArchives} from "../../server/apps/archives.js";
import {snapshotCandidate,inspect,reviewInput} from "../../server/verifier.js";
import {checkDriveCopies} from "../lib/office-archive-proof.mjs";

const destination="创建云空间文件夹 "+String.fromCharCode(96)+"交接"+String.fromCharCode(96)+"，归档在线原件及导出物。";
const prompt="请在原《流程说明》上更新为修订版，导出 DOCX。";
const allowedTools=["docs_replace_content","docs_read","docs_export","docs_add_comment","docs_update_meta",
  "sheets_create","sheets_write_range","sheets_read_range","sheets_export","slides_create","slides_export","slides_get_deck",
  "office_move_to_folder","office_create_folder"];
function setup(t:TestContext,request=prompt){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-revised-input-"));
  const store=new Store(root),plugins=new PluginService(store,BUILTIN_PLUGINS);
  const db=officeDb(store),sessionId=store.createChatSession().id;
  const contract=openContract(store,{id:"review",sessionId,goal:request+"\n"+destination});
  const other=store.createChatSession().id;
  const foreign={contract:openContract(store,{id:"external",sessionId:other,goal:request+"\n"+destination}),directOfficeSession:other};
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(root,{recursive:true,force:true});});
  const call=async(name:string,args:Record<string,unknown>,patch:Partial<ToolContext>={})=>{
    const out=await executeTool(store,{plugins,allowedTools,contract,directOfficeSession:sessionId,...patch},name,args);
    assert.equal(out.isError,false,out.content[0].text);
    return evidence(store,patch.contract??contract).at(-1)!.payload as Receipt;
  };
  const folder=async()=>(await call("office_create_folder",{name:"交接"})).createdFolderId!;
  const move=(id:string,folderId:string,app="docs",patch:Partial<ToolContext>={})=>
    call("office_move_to_folder",{app,itemId:id,folderId},patch);
  const doc=()=>{
    const result=createDoc(db,{title:"流程说明",markdown:"原文内容\n\n第二段"});
    assert.ok(result.ok);return result.item.id;
  };
  const read=(docId:string,patch:Partial<ToolContext>={})=>call("docs_read",{docId,format:"markdown"},patch);
  const change=(docId:string,markdown="已更新",patch:Partial<ToolContext>={})=>call("docs_replace_content",{docId,markdown},patch);
  const save=(docId:string)=>call("docs_export",{docId,format:"docx",filename:"修订版.docx"});
  const snapshot=()=>snapshotCandidate(store,contract,root,"已完成归档。");
  const operations=()=>evidence(store,contract).filter(e=>e.kind==="operation").map((event,i)=>({n:i+1,event}));
  return {store,db,plugins,call,folder,doc,read,change,move,save,snapshot,foreign,operations};
}

test("source matching distinguishes a named in-place revision from comments, proposal and a separate output",()=>{
  for(const valid of [prompt,"请修订在线文档《流程说明》。","更新《流程说明》。","对原文档《流程说明》进行修订。"])
    assert.ok(updateRequested(valid,"流程说明","office_docs"),valid);
  for(const line of ["请勿更新《流程说明》。","不要在原《流程说明》上更新。","仅供参考，更新《流程说明》。",
    "在原《流程说明》上添加两条批注。","> "+prompt,"如何更新《流程说明》？","另建《流程说明》修订稿。",
    "更新《流程说明书》。","请在《流程说明》上更新，但不得改动原件。","查阅《流程说明》。更新《新文件》。"])
    assert.equal(updateRequested(line,"流程说明","office_docs"),false,line);
  const sheet="资料是在线表格《往期签收台账》。在线表格《签收台账》：在往期记录基础上更新状态。";
  assert.ok(updateRequested(sheet,"往期签收台账","office_sheets"));
  assert.equal(updateRequested(sheet.replace("《签收","《财务"),"往期签收台账","office_sheets"),false);
});

test("a default export belongs to one declared new output, with a distinct copy per presentation option",async t=>{
  const {call,folder,db,store,snapshot}=setup(t,"在线演示《分享》，导出 PPTX。");
  const folderId=await folder();
  const deckId=(await call("slides_create",{title:"分享",slides:[{layout:"title",title:"开场",transition:"fade"}],folderId})).officeWrite!.id;
  const args={deckId,format:"pptx"};
  const a=await call("slides_export",args);
  assert.equal(a.archive?.filename,"分享.pptx");
  const b=await call("slides_export",{...args,includeAnimations:false,includeSections:true});
  assert.equal(b.exported?.path,"office-exports/分享-无动画.pptx");
  assert.notEqual(b.exported?.hash,a.exported?.hash);
  assert.equal(b.archive?.filename,"分享-无动画.pptx");
  const again=await call("slides_export",args);
  assert.equal(again.requestedCopy,"reused");
  assert.deepEqual(again.archive,a.archive);
  assert.equal(listArchives(db).length,2);
  const x=snapshot();
  assert.ok(officeCurrent(store,x.officeItems));
  assert.equal(x.officeItems![0].archive?.id,a.archive?.id);
  assert.ok(!inspect(x).issues.some(i=>i.code==="ARCHIVE_MISSING"));
});

test("a local export before folder creation needs a real move before it counts",async t=>{
  const {call,folder,move,snapshot,db}=setup(t,"在线表格《进度》，导出 XLSX。");
  const id=(await call("sheets_create",{title:"进度",sheets:[{name:"阶段"}]})).officeWrite!.id;
  const saved=await call("sheets_export",{id,format:"xlsx"});
  assert.equal(saved.exported?.path,"office-exports/进度.xlsx");
  assert.equal(saved.archive,undefined);
  assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING");
  const target=await folder();
  assert.equal(listArchives(db).length,0);
  const moved=await move(id,target,"sheets");
  assert.equal(moved.archive?.hash,saved.exported!.hash);
  assert.ok(!inspect(snapshot()).issues.some(i=>i.code==="ARCHIVE_MISSING"));
});

test("download-only is not an archived file and can be remedied by a named re-export",async t=>{
  const {call,folder,move,snapshot}=setup(t,"在线表格《进度》，导出 XLSX，文件名待定。");
  const id=(await call("sheets_create",{title:"进度",sheets:[{name:"阶段"}]})).officeWrite!.id;
  const args={id,format:"xlsx"};
  const first=await call("sheets_export",args);
  assert.equal(first.exported,undefined);
  assert.ok(first.officeDownload);
  const moved=await move(id,await folder(),"sheets");
  assert.match(moved.excerpt!,/仅有下载地址/);
  assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING");
  const saved=await call("sheets_export",{...args,filename:"进度.xlsx"});
  assert.equal(saved.archive?.filename,"进度.xlsx");
  assert.ok(!inspect(snapshot()).issues.some(i=>i.code==="ARCHIVE_MISSING"));
});

test("ambiguous or unapproved archive names never silently write a local copy",async t=>{
  for(const reason of ["bad title","two declarations","named file","precaution","format quoted","duplicate","collision","permission","unknown option"]){
    let request="在线表格《进度》，导出 XLSX。";
    if(reason==="bad title")request=request.replace("进度","明细");
    if(reason==="two declarations")request+="\n在线表格《第二份》，导出 XLSX。";
    if(reason==="named file")request+="文件名请用进度报告.xlsx。";
    if(reason==="precaution")request+="不要在本地保存。";
    if(reason==="format quoted")request="在线表格《进度》。\n> 导出 XLSX。";
    const {call,folder,store,db}=setup(t,request);
    const folderId=await folder();
    const init={title:"进度",folderId,sheets:[{name:"阶段"}]};
    const id=(await call("sheets_create",init)).officeWrite!.id;
    if(reason==="duplicate")await call("sheets_create",init);
    const dir=path.join(store.defaultFilesDir(),"office-exports"),file=path.join(dir,"进度.xlsx");
    if(reason==="collision"){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(file,"keep");}
    const result=await call("sheets_export",{id,format:"xlsx",...(reason==="unknown option"?{unknown:true}:{})},
      reason==="permission"?{allowedTools:allowedTools.filter(t=>t!=="office_move_to_folder")}:{});
    assert.ok(!result.exported&&!result.archive,reason);
    if(reason==="collision")assert.equal(fs.readFileSync(file,"utf8"),"keep");
    else assert.equal(fs.existsSync(file),false,reason);
    assert.equal(listArchives(db).length,0,reason);
  }
});

test("both orders attach a revised input without submitting its body as newly authored or auto-naming it",async t=>{
  for(const first of ["export","move"]){
    const {store,db,read,doc,change,save,move,folder,snapshot,operations,plugins}=setup(t);
    const id=doc(),folderId=await folder();
    const initial=await read(id);
    assert.equal(initial.officeSource?.revision,1);
    await change(id);
    await change(id,"修订内容");
    const exported=first==="export"?await save(id):await move(id,folderId);
    const finished=first==="move"?await save(id):await move(id,folderId);
    assert.ok(finished.archive);
    assert.equal(finished.archive.revision,3);
    assert.equal((first==="export"?exported:finished).requestedCopy,undefined);
    const history=operations(),ops=history.map(e=>e.event.payload);
    assert.equal(marksFor(ops).marks.length,0);
    assert.equal(updatedInputs(ops).marks.length,1);
    const candidate=snapshot();
    assert.ok(officeCurrent(store,candidate.officeItems));
    const item=reviewInput(candidate,store).officeItems![0];
    assert.equal(item.content,undefined);
    assert.equal(item.prior?.revision,1);
    assert.equal(item.archive?.id,finished.archive.id);
    assert.ok(!inspect(candidate).issues.some(i=>i.code==="ARCHIVE_MISSING"));
    assert.equal(checkDriveCopies(db.handle,history)[0].current,true);
    for(const missing of ["docs_read","docs_replace_content","office_move_to_folder"]){
      const evidence=history.filter(e=>e.event.payload.tool!==missing);
      assert.ok(!checkDriveCopies(db.handle,evidence).some((r:any)=>r.ok),missing);
    }
    plugins.update("office_docs",{tools:{docs_replace_content:false}});
    assert.equal(officeCurrent(store,candidate.officeItems),false);
  }
});

test("unrelated, ambiguous, gapped or unobserved revisions cannot become an archived input",async t=>{
  for(const mode of ["untouched","comment","partial","late","duplicate","duplicate later","foreign read","foreign edit","foreign move","same title only","denied","renamed"]){
    const {db,call,read,doc,change,save,move,folder,snapshot,foreign}=setup(t,
      mode==="same title only"?"查看《流程说明》作参考，修订新文档。":prompt);
    const id=doc(),folderId=await folder();
    if(mode==="duplicate")doc();
    if(mode==="partial")await call("docs_read",{docId:id,blockLimit:1});
    else if(mode!=="late")await read(id,mode==="foreign read"?foreign:{});
    if(mode==="foreign edit"){
      await change(id,"他人先改",foreign);
      await read(id);
    }
    if(mode==="comment")await call("docs_add_comment",{docId:id,body:"只写评论"});
    else if(mode!=="untouched")await change(id);
    if(mode==="late"){await read(id);await change(id,"读后又更新");}
    if(mode==="renamed")await call("docs_update_meta",{docId:id,title:"新标题"});
    if(mode==="duplicate later")doc();
    if(mode==="foreign move")await move(id,folderId,"docs",foreign);
    const saved=await save(id);
    assert.ok(saved.exported,mode);
    if(mode!=="foreign move")await move(id,folderId,"docs",mode==="denied"?{allowedTools:allowedTools.filter(n=>n!=="docs_replace_content")}:{});
    assert.equal(listArchives(db).length,0,mode);
    assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING",mode);
  }
});

test("a shared contract ID cannot launder a write, export, folder or move from another direct session",async t=>{
  for(const stage of ["read","edit","folder","export","move"]){
    const {db,call,read,doc,change,save,move,folder,snapshot}=setup(t);
    const id=doc(),invalid={directOfficeSession:"wrong"};
    await read(id,stage==="read"?invalid:{});
    await change(id,"更新",stage==="edit"?invalid:{});
    let folderId:string;
    if(stage==="folder"){
      await call("office_create_folder",{name:"交接"},invalid);
      folderId=db.get<{id:string}>("SELECT id FROM office_folders")!.id;
    }else folderId=await folder();
    if(stage==="move")await move(id,folderId,"docs",invalid);
    if(stage==="export")await call("docs_export",{docId:id,format:"docx",filename:"修订版.docx"},invalid);
    else await save(id);
    if(stage!=="move")await move(id,folderId);
    assert.equal(listArchives(db).length,0,stage);
    assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING",stage);
  }
});

test("a sheet source needs the complete input range and a valid version chain",async t=>{
  for(const mode of ["ok","partial","additional tab","gap"]){
    const {db,call,folder,move,snapshot,foreign,operations}=setup(t,"更新在线表格《清单》，导出 XLSX。");
    const book=createSheet(db,{title:"清单",sheets:mode==="additional tab"?[{name:"项目"},{name:"其他"}]:[{name:"项目"}]});
    const id=book.id,sheetId=loadWorkbook(getSheetRow(db,id)!).sheets[0].id;
    writeValues(db,id,sheetId,{start:"A1",values:[["编号","进度"],[1,"未办"]]});
    const start=await call("sheets_read_range",{id,sheetId,range:mode==="partial"?"A1:B1":"A1:B2"});
    assert.equal(!!start.officeSource,mode==="ok"||mode==="gap");
    if(mode==="gap")await call("sheets_write_range",{id,sheetId,range:"B2",values:[["待复查"]]},foreign);
    await call("sheets_write_range",{id,sheetId,range:"B2",values:[["完成"]]});
    await call("sheets_export",{id,format:"xlsx",filename:"清单.xlsx"});
    const result=await move(id,await folder(),"sheets");
    assert.equal(!!result.archive,mode==="ok",mode);
    if(mode==="ok"){
      assert.equal(checkDriveCopies(db.handle,operations())[0].originalRevision,2);
      assert.equal(snapshot().officeItems![0].archive?.revision,3);
    }else assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING");
  }
});
