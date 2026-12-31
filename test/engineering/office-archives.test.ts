import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {once} from "node:events";
import express from "express";
import {Store} from "../../server/store.js";
import {PluginService} from "../../server/plugins/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import {executeTool,type ToolContext} from "../../server/gateway.js";
import {openContract,evidence,type Receipt} from "../../server/quality.js";
import {inspect,snapshotCandidate} from "../../server/verifier.js";
import {deliver} from "../../server/delivery.js";
import {archiveRequest} from "../../server/apps/archive-request.js";
import {listArchives,readArchive} from "../../server/apps/archives.js";
import {officeCurrent} from "../../server/apps/online-evidence.js";
import {officeDb,closeOfficeDb,OfficeDb} from "../../server/apps/db.js";
import {createFolder,deleteFolder} from "../../server/apps/folders.js";
import {registerOfficeRoutes} from "../../server/apps/registry.js";
import {checkDriveCopies} from "../lib/office-archive-proof.mjs";

const goal="新建在线文档、演示和表格，导出 DOCX、PPTX 和 XLSX。\n创建云空间文件夹 "+String.fromCharCode(96)+"季度回顾"+String.fromCharCode(96)+"，归档在线原件及导出物。";
const apps=[
  ["docs","docId","docx",{markdown:"初稿"}],
  ["sheets","id","xlsx",{sheets:[{name:"清单"}]}],
  ["slides","deckId","pptx",{slides:[{layout:"title",title:"工作进度"}]}]
] as const;
const allowedTools=["office_create_folder","office_move_to_folder","docs_read","slides_get_deck","sheets_read_range","docs_replace_content",
  ...apps.flatMap(([app])=>[app+"_create",app+"_export"])];
function setup(t:TestContext,prompt=goal){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-archive-"));
  const store=new Store(root),plugins=new PluginService(store,BUILTIN_PLUGINS);
  const db=officeDb(store),sessionId=store.createChatSession().id;
  const contract=openContract(store,{id:"round",sessionId,goal:prompt});
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(root,{recursive:true,force:true});});
  const call=async(name:string,args:Record<string,unknown>,patch:Partial<ToolContext>={})=>{
    const out=await executeTool(store,{contract,directOfficeSession:sessionId,allowedTools,plugins,...patch},name,args);
    assert.equal(out.isError,false,out.content[0].text);
    return evidence(store,patch.contract??contract).at(-1)!.payload as Receipt;
  };
  const folder=async(name="季度回顾")=>(await call("office_create_folder",{name})).createdFolderId!;
  const doc=async(folderId?:string)=>(await call("docs_create",{title:"报告",markdown:"第一版",folderId})).officeWrite!.id;
  const save=(docId:string,patch:Partial<ToolContext>={})=>call("docs_export",{docId,format:"docx",filename:"报告.docx"},patch);
  const move=(itemId:string,folderId:string)=>call("office_move_to_folder",{app:"docs",itemId,folderId});
  const snapshot=()=>snapshotCandidate(store,contract,root,"全部归档。");
  return {root,store,db,plugins,contract,call,folder,doc,save,move,snapshot};
}

test("an unambiguous new Drive folder and an explicit export clause are required",()=>{
  assert.equal(archiveRequest(goal)?.name,"季度回顾");
  assert.deepEqual(archiveRequest(goal.replace("导出物","DOCX/XLSX"))?.formats,["docx","xlsx"]);
  for(const invalid of [goal+goal,goal+"仅本地保存。",goal+"不要上传。","示例：\n"+goal,"先讨论。\n"+goal,
    "请解释以下指令。\n"+goal,goal+"等我授权。",goal+"必须批准。",goal+"暂不操作。",goal+"仅提供方案。",
    "确认后再办。\n"+goal,goal.replace("创建","不要创建"),goal.replace("创建","> 创建"),
    goal.replace("云空间","外部"),goal.replace("归档","先不归档"),goal.replace("导出物","下载链接"),
    goal.replace("导出物","导出物除外"),goal+"先不要执行。",goal+"不要将副本放进云空间。"])
    assert.equal(archiveRequest(invalid),undefined,invalid);
});

test("a real Office download for each format survives loss of the local export and respects the current user",async t=>{
  const {call,folder,db,store,snapshot}=setup(t);
  const folderId=await folder();
  const other=setup(t);
  const router=express();
  for(const [route,user] of [["/mine",store],["/other",other.store]] as const){
    const r=express.Router();
    registerOfficeRoutes(r,{store:user,fail:(res,status,code)=>{res.status(status).json({code});}});
    router.use(route,r);
  }
  const http=router.listen(0,"127.0.0.1");
  t.after(()=>{http.closeAllConnections();http.close();});
  await once(http,"listening");
  const a=http.address();assert.ok(a&&typeof a!=="string");
  const base="http://127.0.0.1:"+a.port;
  const url="/mine/api/office/archives";
  for(const [app,key,format,params] of apps){
    const p=await call(app+"_create",{...params,title:"进度",folderId});
    const r=await call(app+"_export",{[key]:p.officeWrite!.id,format,filename:"进度."+format});
    assert.ok(r.archive,r.excerpt?.slice(0,220));
    assert.equal(r.archive.hash,r.exported!.hash);
    const full=path.join(store.defaultFilesDir(),r.exported!.path);
    const bytes=fs.readFileSync(full);
    fs.unlinkSync(full);
    const file=url+"/"+r.archive.id;
    const response=await fetch(base+file);
    assert.equal(response.status,200);
    assert.match(response.headers.get("content-disposition")!,/attachment.*filename\*/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    assert.equal((await fetch(base+file.replace("/mine/","/other/"))).status,404);
  }
  const listing=await (await fetch(base+url+"?folderId="+folderId)).json() as any;
  assert.equal(listing.files.length,3);
  assert.ok(listing.files.every((x:any)=>!x.body&&x.folderId===folderId&&x.revision===x.currentRevision));
  assert.equal(listArchives(db,"not-this-folder").length,0);
  assert.equal(snapshot().officeItems?.filter(i=>i.archive).length,3);
});

test("export first, move later binds verified bytes only once, retains old versions and follows trash",async t=>{
  const {store,db,call,doc,save,folder,move,snapshot}=setup(t);
  const docId=await doc(),p=await save(docId);
  assert.ok(p.exported&&!p.archive);
  assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING");
  const id=await folder();
  const a=(await move(docId,id)).archive!;
  assert.equal(a.hash,p.exported.hash);
  assert.deepEqual((await move(docId,id)).archive,a);
  assert.equal(listArchives(db).length,1);
  const before=snapshot();
  assert.ok(officeCurrent(store,before.officeItems));
  await call("docs_replace_content",{docId,markdown:"第二版"});
  assert.equal(officeCurrent(store,before.officeItems),false);
  assert.equal(inspect(snapshot()).issues[0].code,"ARCHIVE_MISSING");
  const next=(await save(docId)).archive!;
  assert.notEqual(a.id,next.id);assert.notEqual(a.hash,next.hash);
  assert.equal(listArchives(db,id).length,2);
  assert.equal(snapshot().officeItems![0].archive?.revision,2);
  deleteFolder(db,id);
  assert.equal(listArchives(db,id).length,0);
  assert.equal(listArchives(db).length,2);
  assert.equal(snapshot().officeItems![0].state,"changed");
  db.run("UPDATE office_docs SET trashed=1 WHERE id=?",docId);
  assert.equal(listArchives(db).length,0);
  assert.equal(readArchive(db,a.id),undefined);
  db.run("UPDATE office_docs SET trashed=0 WHERE id=?",docId);
  assert.equal(readArchive(db,a.id)?.row.hash,a.hash);
  db.run("DELETE FROM office_docs WHERE id=?",docId);
  assert.equal(db.count("office_archives"),0);
});

test("a past object, a mismatched or ambiguous folder, denied grants and untrusted contexts cannot create attachments",async t=>{
  for(const mode of ["wrong","same","no request","foreign","no grant","no read","other session","worker","pre-existing folder","specific format"]){
    const {store,db,call,doc,save,folder}=setup(t,mode==="no request"?"导出 DOCX":mode==="specific format"?goal.replace("导出物","XLSX"):goal);
    let folderId:string;
    if(mode==="pre-existing folder"){
      const made=createFolder(db,{name:"季度回顾"});
      assert.ok(made.ok);folderId=made.folder.id;
    }else folderId=await folder(mode==="wrong"?"季度总结":undefined);
    if(mode==="same")await folder();
    let id:string;
    if(mode==="foreign"){
      const sessionId=store.createChatSession().id;
      const contract=openContract(store,{id:"other",sessionId,goal});
      id=(await call("docs_create",{title:"报告",markdown:"外部",folderId},{contract,directOfficeSession:sessionId})).officeWrite!.id;
    }else id=await doc(folderId);
    const patch=mode==="no grant"||mode==="no read"?{allowedTools:allowedTools.filter(x=>x!==(mode==="no read"?"docs_read":"office_move_to_folder"))}:
      mode==="other session"?{directOfficeSession:"different"}:mode==="worker"?{directOfficeSession:undefined}:{};
    const result=await save(id,patch);
    assert.ok(result.exported,mode);assert.equal(result.archive,undefined,mode);
    assert.equal(db.count("office_archives"),0,mode);
  }
});

test("tampered files and modified online revisions are not imported on a later move",async t=>{
  for(const mode of ["changed","missing","edit","permission"]){
    const {store,db,plugins,call,doc,save,folder,move}=setup(t);
    const id=await doc(),p=await save(id),f=path.join(store.defaultFilesDir(),p.exported!.path);
    if(mode==="changed")fs.writeFileSync(f,Buffer.alloc(p.exported!.bytes));
    if(mode==="missing")fs.unlinkSync(f);
    if(mode==="edit")await call("docs_replace_content",{docId:id,markdown:"其他内容"});
    if(mode==="permission")plugins.update("office_docs",{tools:{docs_export:false}});
    assert.equal((await move(id,await folder())).archive,undefined,mode);
    assert.equal(db.count("office_archives"),0);
  }
});

test("a stale or revoked archive during review blocks delivery even if the reviewer would accept",async t=>{
  for(const mode of ["bytes","folder","permission","delete","move"]){
    const {store,root,db,plugins,contract,doc,save,folder}=setup(t);
    const docId=await doc(await folder()),p=await save(docId);
    assert.ok(p.archive,mode);
    let reviews=0;
    const result=await deliver(store,{...contract,mode:"complex"},root,"原件及附件已经归档。",{model:"stub",provider:"stub"},
      {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),alive:()=>true},async(_,system,input:any)=>{
        reviews++;
        assert.match(system,/archive 来自云空间独立回读/);
        assert.deepEqual(input.officeItems[0].archive,p.archive);
        if(mode==="bytes")db.run("UPDATE office_archives SET body=zeroblob(length(body))");
        if(mode==="folder")db.run("UPDATE office_folders SET name='已改名'");
        if(mode==="permission")plugins.update("office_docs",{tools:{docs_export:false}});
        if(mode==="delete")db.run("DELETE FROM office_archives");
        if(mode==="move")db.run("UPDATE office_docs SET folder_id=NULL");
        return JSON.stringify({decision:"PASS",issues:[],checks:[{target:"副本",evidence:"测试",matches:true}]});
      });
    assert.equal(reviews,1,mode);
    assert.equal(result.verdict.decision,"UNVERIFIED",mode);
    assert.equal(result.verdict.issues[0].code,"OFFICE_CHANGED");
    if(mode==="bytes")assert.equal(readArchive(db,p.archive.id),undefined);
  }
});

test("upgrading a populated v2 Office store preserves the owner and creates a backup",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"office-v2-")),file=path.join(dir,"office.db");
  const db=new OfficeDb(file);
  createFolder(db,{name:"旧档案"});
  db.exec("DROP TRIGGER office_docs_purge_archives; DROP TRIGGER office_sheets_purge_archives; DROP TRIGGER office_slides_purge_archives; DROP VIEW office_archive_owners; DROP TABLE office_archives; PRAGMA user_version=2");
  db.close();
  const upgraded=new OfficeDb(file);
  t.after(()=>{upgraded.close();fs.rmSync(dir,{recursive:true,force:true});});
  assert.equal(upgraded.count("office_folders","name=?","旧档案"),1);
  assert.equal(upgraded.get("PRAGMA user_version")?.user_version,3);
  assert.equal(listArchives(upgraded).length,0);
  assert.equal(fs.readdirSync(path.join(dir,"backups")).length,1);
});

test("independent readback requires creation and export evidence, exact bytes and a live matching folder",async t=>{
  const {db,call,store,doc,save,folder,move,contract}=setup(t);
  const id=await doc(),file=await save(id),folderId=await folder();
  await move(id,folderId);await move(id,folderId);
  const history=evidence(store,contract).map((event,i)=>({n:i+1,event}));
  const check=(rows=history)=>checkDriveCopies(db.handle,rows);
  const results=check();
  assert.equal(results.length,1);
  assert.equal(results[0].current,true);
  assert.equal(results[0].exportEvent,2);
  assert.equal(results[0].sha256,file.exported!.hash);
  for(const missing of ["docs_export","office_create_folder"])
    assert.equal(check(history.filter(e=>e.event.payload.tool!==missing))[0].ok,false);
  await call("docs_replace_content",{docId:id,markdown:"有更新"});
  assert.equal(check()[0].current,false);
  db.run("UPDATE office_archives SET body=zeroblob(length(body))");
  assert.equal(check()[0].ok,false);
  assert.equal(check()[0].body,undefined);
});
