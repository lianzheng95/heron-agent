// Independent, read-only check against the backed-up DB. Never call a product
// exporter to create a file which was not there when the run ended.
import {createHash} from "node:crypto";
const formats=new Map([["docs","docx"],["sheets","xlsx"],["slides","pptx"]]);
const fingerprint=s=>createHash("sha256").update(s).digest("hex");

// Reconstruct the chain from the sealed operations without importing the
// gateway's tracker. A later read must not hide an intervening revision.
function lineage(history,copy,exportEvent){
  const app=copy.app,id=copy.docId,table="office_"+app;
  const writes=history.filter(r=>r.payload.officeWrite?.id===id&&r.n<exportEvent);
  const first=writes[0];
  if(!first)return;
  const created=first.payload.tool===app+"_create"&&first.payload.officeWrite.revision===1;
  const read=history.find(r=>r.n<first.n&&r.payload.officeSource?.id===id&&
    r.payload.officeSource.table===table&&r.payload.tool===(app==="docs"?"docs_read":"sheets_read_range"));
  const start=created?0:read?.payload.officeSource.revision;
  if(!Number.isSafeInteger(start)||start+writes.length!==copy.revision||
    writes.some((r,i)=>r.payload.officeWrite.table!==table||!r.payload.tool.startsWith(app+"_")||
      r.payload.officeWrite.revision!==start+i+1))return;
  if(created)return {created:true};
  if(!read?.payload.archiveTurn||writes.some(r=>!r.payload.archiveTurn)||
    !history.some(r=>r.n===exportEvent&&r.payload.archiveTurn)||
    !history.some(r=>r.payload.archiveTurn&&r.payload.createdFolderId===copy.folderId)||
    !history.some(r=>r.n>read.n&&r.payload.archiveTurn&&r.payload.tool==="office_move_to_folder"&&
    r.payload.officeMove?.id===id&&r.payload.officeMove.folderId===copy.folderId))return;
  if(!writes.some(r=>/^(?:docs_(?:replace_content|replace_text|append_blocks|insert_blocks|update_block|delete_blocks)|sheets_(?:write_range|write_formulas|clear_range))$/.test(r.payload.tool)))return;
  return {created:false,source:read.payload.officeSource,readEvent:read.n};
}
export function checkDriveCopies(db,operations){
  const results=[],folders=new Set(),exports=[],seen=new Set();
  const history=[];
  for(const {n,event:{payload:p}} of operations){
    if(!p||p.status!=="ok")continue;
    history.push({n,payload:p});
    if(p.tool==="office_create_folder"&&p.createdFolderId)folders.add(p.createdFolderId);
    if(p.exported)exports.push({event:n,tool:p.tool,...p.exported});
    const a=p.archive;
    if(!a||seen.has(a.id))continue;
    seen.add(a.id);
    const missing={ok:false,event:n,kind:"drive",reason:"missing-or-inconsistent"};
    const format=formats.get(a.app);
    if(!format||!/^arc_[a-f\d]{16}$/.test(a.id)||!folders.has(a.folderId)||
      ![a.app+"_export","office_move_to_folder"].includes(p.tool)){
      results.push(missing);continue;
    }
    const exported=exports.find(e=>e.tool===a.app+"_export"&&e.docId===a.docId&&e.revision===a.revision&&
      e.hash===a.hash&&e.bytes===a.bytes&&e.path==="office-exports/"+a.filename);
    if(!exported||!a.filename.toLowerCase().endsWith("."+format)){
      results.push(missing);continue;
    }
    const origin=lineage(history,a,exported.event);
    if(!origin){results.push(missing);continue;}
    const row=db.prepare("SELECT a.body,o.title,o.content_json,o.revision AS currentRevision FROM office_archives a "+
      "JOIN office_"+a.app+" o ON o.id=a.item_id JOIN office_folders f ON f.id=o.folder_id "+
      "WHERE a.id=? AND a.app=? AND a.item_id=? AND o.trashed=0 AND a.revision=? AND "+
      "a.filename=? AND f.id=? AND f.name=? AND f.parent_id IS NULL AND a.sha256=? "+
      "AND length(a.body)=? AND length(a.body) BETWEEN 1 AND 10485760")
      .get(a.id,a.app,a.docId,a.revision,a.filename,a.folderId,a.folderName,a.hash,a.bytes);
    if(!row||row.body[0]!==80||row.body[1]!==75||fingerprint(row.body)!==a.hash||
        (origin.source&&row.currentRevision===a.revision&&(fingerprint(row.title)!==origin.source.titleHash||
         fingerprint(row.content_json)===origin.source.contentHash))){
      results.push(missing);continue;
    }
    results.push({event:n,exportEvent:exported.event,kind:"drive",ok:true,dest:a.id+"."+format,sha256:a.hash,
      bytes:a.bytes,revision:a.revision,currentRevision:row.currentRevision,current:row.currentRevision===a.revision,
      folderId:a.folderId,docId:a.docId,sourceRead:origin.readEvent,originalRevision:origin.source?.revision,body:row.body});
  }
  return results;
}
