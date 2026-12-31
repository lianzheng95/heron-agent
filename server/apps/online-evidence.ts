// Only items born in this contract supply their content automatically.
// Explicitly revised inputs provide archive metadata, never additional text.
import type {Store} from "../store.js";
import {clean,digest,type Receipt} from "../quality.js";
import {PluginService} from "../plugins/service.js";
import {BUILTIN_PLUGINS} from "../plugins/registry.js";
import {officeDb} from "./db.js";
import {archiveCurrent,type ArchiveProof} from "./archives.js";
import {changedInput,updatedInputs,type UpdateMark} from "./archive-source.js";
import type {OfficeWrite,OfficeTable} from "./revision.js";
import {contentToMarkdown} from "./docs/markdown.js";
import {parseCellRef,cellKey,type WorkbookContent} from "./sheets/model.js";
import {workbookChecks,type SheetCheck} from "./sheets/text-checks.js";
import {budgetSummary,type BudgetSummary} from "./budget-summary.js";
import {checklistNote,type ChecklistNote} from "./checklist.js";
import {slideText,type DeckContent} from "./slides/model.js";

export function officeReadTool(id:string){
  if(id==="office_docs")return "docs_read";
  if(id==="office_sheets")return "sheets_read_range";
  if(id==="office_slides")return "slides_get_deck";
}

type Mark=OfficeWrite&{first:number;last:number;prior?:UpdateMark["prior"]};
export type OfficeEvidence=Mark&{
  state:"observed"|"changed"|"unavailable"|"omitted";
  sha256?:string; content?:unknown; redacted?:boolean;
  archive?:ArchiveProof;
  sheetChecks?:SheetCheck[];
  budgetSummary?:BudgetSummary;
  checklistNote?:ChecklistNote;
};
export type ItemRow={title:string;folder_id:string|null;content_json:string;revision:number};
const identity=(row:ItemRow)=>digest(JSON.stringify([row.revision,row.title,row.folder_id,row.content_json]));

export function marksFor(receipts:Receipt[]){
  const marks=new Map<string,Mark>(),gaps=new Set<string>();
  receipts.forEach(({status,tool,officeWrite:w},i)=>{
    if(status!=="ok"||!w||!officeReadTool(w.table)||!Number.isSafeInteger(w.revision)||w.revision<1)return;
    const app=w.table.slice(7);
    const prefix=app==="docs"?"doc":app==="sheets"?"shtdoc":"sld";
    if(!tool.startsWith(app+"_")||!w.id.startsWith(prefix+"_")||!/^[a-z]+_[a-f0-9]{16}$/.test(w.id))return;
    const prev=marks.get(w.id);
    if(!prev){
      if(tool===app+"_create"&&w.revision===1)marks.set(w.id,{...w,first:i+1,last:i+1});
      return;
    }
    if(prev.revision+1!==w.revision||prev.table!==w.table){gaps.add(w.id);return;}
    marks.set(w.id,{...w,first:prev.first,last:i+1});
  });
  return {marks:[...marks.values()],gaps};
}

function project(table:OfficeTable,row:ItemRow){
  const raw=JSON.parse(row.content_json);
  if(table==="office_docs")return {markdown:contentToMarkdown(raw)};
  if(table==="office_slides"){
    const pages=(raw as DeckContent).slides.map((s,i)=>({page:i+1,hidden:s.hidden===true,
      text:slideText(s),notes:s.notes}));
    return {pages};
  }
  const sheets=(raw as WorkbookContent).sheets.map(sheet=>{
    const cells:{ref:string;row:number;col:number;value:string|number|boolean}[]=[];
    for(const [ref,cell] of Object.entries(sheet.cells)){
      const loc=parseCellRef(ref);
      if(!loc||cellKey(loc.row,loc.col)!==ref)throw Error("invalid office cell");
      if(cell.input!==null&&cell.input!==undefined&&cell.input!=="")
        cells.push({ref,row:loc.row,col:loc.col,value:cell.input});
    }
    // Store contiguous inputs as horizontal runs. Gaps always start a
    // new run, so blank cells, sparse columns and large row indices are safe.
    cells.sort((a,b)=>a.row-b.row||a.col-b.col);
    const rows:(string|number|boolean)[][]=[];
    for(const [i,cell] of cells.entries()){
      const prev=cells[i-1];
      if(!prev||prev.row!==cell.row||prev.col+1!==cell.col)rows.push([cell.ref]);
      rows[rows.length-1].push(cell.value);
    }
    return {name:sheet.name,rows};
  });
  return {sheets};
}

// Do not truncate JSON or return a misleading prefix of a sheet. Omit
// entire projections if the source is too large for the remaining space.
export function projectOfficeItem(mark:Mark,row:ItemRow,scrub:(s:string)=>string):OfficeEvidence{
  if(mark.revision!==row.revision)return {...mark,state:"changed"};
  const sha256=identity(row);
  try{
    let redacted=false;
    const text=JSON.stringify({title:row.title,folderId:row.folder_id,...project(mark.table,row)},(_key,value)=>{
      if(typeof value!=="string")return value;
      const safe=scrub(value.replace(/data:[^,\s]{1,80};base64,[A-Za-z0-9+/=]+/gi,"[binary]"));
      if(safe!==value)redacted=true;
      return safe;
    });
    return {...mark,state:"observed",sha256,content:JSON.parse(text),...(redacted?{redacted}: {})};
  }catch{
    return {...mark,state:"unavailable",sha256};
  }
}

// Bind the query to both the item and the version BEFORE reading any
// content. A collaborator's later edit must not enter the review prompt.
function currentRow(store:Store,service:PluginService,mark:Mark){
  const read=officeReadTool(mark.table);
  if(!read||!service.isToolAvailable(read))return;
  return officeDb(store).get<ItemRow>(
    "SELECT title,folder_id,revision,CASE WHEN length(CAST(content_json AS BLOB))<=2097152 THEN content_json ELSE '' END AS content_json FROM "+mark.table+
    " WHERE id=? AND revision=? AND trashed=0",
    mark.id,mark.revision);
}
// Immediately after a new document or the checklist header is written.
// Only inspect contiguous, locally authored revisions with both read grants.
export function checklistFeedback(store:Store,receipts:Receipt[],write:OfficeWrite){
  const {marks,gaps}=marksFor(receipts);
  const doc=marks.find(m=>m.table==="office_docs"),book=marks.find(m=>m.table==="office_sheets");
  if(!doc||!book||gaps.size||marks.length!==2||!marks.some(m=>m.id===write.id&&m.revision===write.revision)||
     receipts.some(r=>r.exported))return;
  const service=new PluginService(store,BUILTIN_PLUGINS);
  const d=currentRow(store,service,doc);
  if(!d?.content_json.includes("清单"))return;
  const b=currentRow(store,service,book);
  if(!b?.content_json)return;
  const note=checklistNote(JSON.parse(b.content_json),contentToMarkdown(JSON.parse(d.content_json)),s=>clean(store,s)===s);
  if(!note)return;
  return "导出前请核对。文档第 "+note.line+" 行要求清单的 "+note.priority+" 项通过，工作簿第 "+note.sheet+
    " 张表的输入中未见该标识。请核对是否有等价定义，按依据标明对应行或调整文档条件，摘要与导出件也需一致。不要自行指定优先级。";
}
export function collectOfficeEvidence(store:Store,receipts:Receipt[]){
  if(!receipts.some(r=>r.officeWrite))return;
  const {marks,gaps}=marksFor(receipts);
  const updated=updatedInputs(receipts);
  for(const mark of updated.marks){
    if(!receipts.some(r=>r.status==="ok"&&r.exported?.docId===mark.id))continue;
    marks.push(mark);
    if(updated.gaps.has(mark.id))gaps.add(mark.id);
  }
  if(!marks.length)return;
  const service=new PluginService(store,BUILTIN_PLUGINS);
  const used=receipts.reduce((n,r)=>n+(r.excerpt?.length??0)+(r.passages??[]).reduce((m,p)=>m+p.text.length,0),0);
  let capacity=Math.max(0,Math.min(16000,60000-used));
  const result:OfficeEvidence[]=[];
  for(const mark of marks){
    if(gaps.has(mark.id)){
      result.push({...mark,state:"changed"});
      continue;
    }
    try{
      const row=currentRow(store,service,mark);
      if(!row){result.push({...mark,state:"unavailable"});continue;}
      if(mark.prior){
        const valid=changedInput(officeDb(store),mark as UpdateMark,name=>service.isToolAvailable(name));
        result.push({...mark,state:valid?"omitted":"changed",sha256:identity(row)});
        continue;
      }
      // Recompute on the current authored revision, independent of tool
      // previews and the model's remaining space for whole documents.
      const checks=mark.table==="office_sheets"&&row.content_json?
        workbookChecks(JSON.parse(row.content_json),s=>clean(store,s)===s):[];
      const diagnostics=checks.length?{sheetChecks:checks}:{};
      if(capacity<100||!row.content_json){
        result.push({...mark,state:"omitted",sha256:identity(row),...diagnostics});
        continue;
      }
      const proof=projectOfficeItem(mark,row,s=>clean(store,s));
      const size=JSON.stringify(proof).length;
      if(size<=capacity){result.push({...proof,...diagnostics});capacity-=size;}
      else result.push({...mark,state:"omitted",sha256:proof.sha256,...diagnostics});
    }catch{result.push({...mark,state:"unavailable"});}
  }
  for(const item of result){
    const proof=[...receipts].reverse().find(r=>r.status==="ok"&&r.archive?.docId===item.id&&
      r.archive.revision===item.revision)?.archive;
    if(!proof)continue;
    try{
      if(verifiedArchive(store,service,item,proof))item.archive=proof;
      else item.state="changed";
    }catch{item.state="unavailable";}
  }
  // Cross-check only a single pair created in this turn. The document
  // and workbook must both still match their independently observed hashes.
  const docs=result.filter(i=>i.table==="office_docs"),books=result.filter(i=>i.table==="office_sheets");
  if(docs.length===1&&books.length===1&&[docs[0],books[0]].every(i=>!i.prior&&!i.redacted&&
    i.sha256&&(i.state==="observed"||i.state==="omitted")))try{
    const doc=currentRow(store,service,docs[0]);
    if(doc?.content_json&&/部门合计|清单/.test(doc.content_json)&&identity(doc)===docs[0].sha256){
      const book=currentRow(store,service,books[0]);
      if(book?.content_json&&identity(book)===books[0].sha256){
        const raw=JSON.parse(book.content_json),md=contentToMarkdown(JSON.parse(doc.content_json));
        const check=budgetSummary(raw,md,s=>clean(store,s)===s);
        if(check)docs[0].budgetSummary=check;
        const note=checklistNote(raw,md,s=>clean(store,s)===s);
        if(note)docs[0].checklistNote=note;
      }
    }
  }catch{ /* No conclusion from partial or unparseable evidence. */ }
  return result;
}
function verifiedArchive(store:Store,service:PluginService,item:Mark,proof:ArchiveProof){
  return proof.docId===item.id&&"office_"+proof.app===item.table&&proof.revision===item.revision&&
    ["office_create_folder","office_move_to_folder",proof.app+"_export"].every(name=>service.isToolAvailable(name))&&
    archiveCurrent(officeDb(store),proof);
}
export function officeCurrent(store:Store,observed?:OfficeEvidence[]){
  if(!observed?.length)return true;
  try{
    const service=new PluginService(store,BUILTIN_PLUGINS);
    return observed.every(mark=>{
      if(mark.state==="changed"||mark.state==="unavailable"||!mark.sha256)return false;
      const row=currentRow(store,service,mark);
      if(mark.prior&&!changedInput(officeDb(store),mark as UpdateMark,name=>service.isToolAvailable(name)))return false;
      return !!row&&identity(row)===mark.sha256&&(!mark.archive||verifiedArchive(store,service,mark,mark.archive));
    });
  }catch{return false;}
}
