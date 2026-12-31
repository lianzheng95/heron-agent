// A named input may also be a deliverable. Keep its provenance separate
// from newly created items: it never grants permission to read other rows.
import {clean,digest,type Receipt} from "../quality.js";
import type {Store} from "../store.js";
import {officeDb,type OfficeDb} from "./db.js";
import type {WorkbookContent} from "./sheets/model.js";

type SourceTable="office_docs"|"office_sheets";
export type InputRead={id:string;revision:number;sheet?:{id:string;cells:string[]}};
export type ArchiveSource={table:SourceTable;id:string;revision:number;titleHash:string;contentHash:string};
export type UpdateMark={table:SourceTable;id:string;revision:number;first:number;last:number;
  prior:{read:number;revision:number;titleHash:string;contentHash:string;edits:string[]}};

export function updateRequested(goal:string,title:string,table:SourceTable){
  if(!title||/[《》\n]/.test(title))return false;
  const text=goal.split(/\r?\n/).filter(line=>!line.trimStart().startsWith(">")).join("\n").replace(/\*\*/g,"");
  const quoted="《"+title+"》";
  if(!text.includes(quoted))return false;
  const clauses=text.split(/[；。\n]/u);
  const original=table==="office_sheets"?/原表|原始表格|原件|源文件|原始台账/:/原文档|原件|原稿|原始文档|源文件/;
  if(clauses.some(line=>(line.includes(quoted)||original.test(line))&&
    /只读|只供|仅供|仅作|参考用|勿改|禁止|不(?:可|应|要|得|能)?(?:在原|修改|改动|变更|更新|移动|归档|覆盖|编辑|写入)|另建|新建副本|保留原样|复制后|只加批注|仅加评论/u.test(line)))return false;
  for(const line of clauses){
    if(!line.includes(quoted)||/否|如何|比如|示例|如果|假如|可能|[?？]/u.test(line))continue;
    const [before,after]=line.split(quoted);
    if(/(?:请|^|[：:，,、\s])(?:直接)?(?:更新|修订|修改|更正)(?:原有|现有|原始|原)?(?:在线)?(?:文档|表格|工作簿)?$/u.test(before)||
      /(?:在|对)(?:原有|现有|原始|原)?(?:在线)?(?:文档|表格|工作簿)?$/u.test(before)&&
      /^(?:上|中|的?基础上)?(?:进行|直接)?(?:更新|修订|修改|更正)/u.test(after))return true;
  }
  // "在往期 ... 基础上更新" may name the output without the period
  // qualifier. Match the entire title on both sides, never just a shared noun.
  const marker=table==="office_sheets"?/往期|上期|历史/:/（初稿）|（送审稿）|（草稿）/;
  const part=title.match(marker)?.[0];
  if(!part)return false;
  const base=title.replace(part,"").trim();
  if(base.length<3)return false;
  return clauses.some(line=>{
    if(/(?:新建|另存|只读|不要|不改|示例|禁止|仅供|另建|复制|不同|[?？])/u.test(line))return false;
    const out=line.match(/^.{0,12}在线(文档|表格)《([^《》]+)》[：:]\s*在([^，；。]{1,30})基础上(?:更新|修订|修改)/u);
    if(!out||!out[3].includes(part.replace(/[（）]/g,"")))return false;
    return table==="office_sheets"?out[1]==="表格"&&out[2]===base:
      out[1]==="文档"&&out[2].replace(/（[^（）]{1,8}稿）$/u,"")===base;
  });
}

function unique(db:OfficeDb,table:SourceTable,title:string){
  return db.count(table,"title=? AND trashed=0",title)===1;
}

// Called only from successful, trusted service reads. A partial range, search
// hit, quoted tool text or a prior contract cannot stand in for this read.
export function captureSource(store:Store,goal:string,table:SourceTable,read:InputRead):ArchiveSource|undefined{
  const db=officeDb(store);
  const row=db.get<{title:string;content_json:string}>("SELECT title,content_json FROM "+table+
    " WHERE id=? AND revision=? AND trashed=0 AND length(CAST(content_json AS BLOB))<=2097152",read.id,read.revision);
  if(!row||clean(store,row.title)!==row.title||!updateRequested(goal,row.title,table)||!unique(db,table,row.title))return;
  if(table==="office_sheets"){
    if(!read.sheet)return;
    const {sheets}=JSON.parse(row.content_json) as WorkbookContent;
    if(sheets.length!==1||sheets[0].id!==read.sheet.id)return;
    const shown=new Set(read.sheet.cells);
    if(!shown.size||Object.keys(sheets[0].cells).some(ref=>!shown.has(ref)))return;
  }
  return {table,id:read.id,revision:read.revision,titleHash:digest(row.title),contentHash:digest(row.content_json)};
}

const bodyEdit=/^(?:docs_(?:replace_content|replace_text|append_blocks|insert_blocks|update_block|delete_blocks)|sheets_(?:write_range|write_formulas|clear_range))$/;

// Do not reset the first read after a gap. An edit that predates it cannot
// be retroactively authorized by reading back the edited item.
export function updatedInputs(ops:Receipt[]){
  const inputs=new Map<string,{source:ArchiveSource;read:number}>(),seen=new Set<string>(),gaps=new Set<string>();
  const marks=new Map<string,UpdateMark>();
  ops.forEach((r,index)=>{
    if(r.status!=="ok")return;
    const a=r.officeSource,w=r.officeWrite;
    if(a&&r.archiveTurn&&!seen.has(a.id)&&!inputs.has(a.id)&&Number.isSafeInteger(a.revision)&&a.revision>0&&
      (a.table==="office_docs"&&r.tool==="docs_read"&&/^doc_[a-f0-9]{16}$/.test(a.id)||
       a.table==="office_sheets"&&r.tool==="sheets_read_range"&&/^shtdoc_[a-f0-9]{16}$/.test(a.id)))
      inputs.set(a.id,{source:a,read:index+1});
    if(!w)return;
    seen.add(w.id);
    const input=inputs.get(w.id);
    if(!input)return;
    const {source,read}=input;
    const last=marks.get(w.id);
    if(!r.archiveTurn||w.table!==source.table||!r.tool.startsWith(w.table.slice(7)+"_")||
        w.revision!==(last?.revision??source.revision)+1){gaps.add(w.id);return;}
    const edits=last?.prior.edits??[];
    if(!edits.includes(r.tool))edits.push(r.tool);
    marks.set(w.id,{table:source.table,id:w.id,revision:w.revision,first:last?.first??index+1,last:index+1,
      prior:{read,revision:source.revision,titleHash:source.titleHash,contentHash:source.contentHash,edits}});
  });
  return {marks:[...marks.values()].filter(m=>m.prior.edits.some(tool=>bodyEdit.test(tool))),gaps};
}

export function changedInput(db:OfficeDb,mark:UpdateMark,allowed:(name:string)=>boolean){
  if(!mark.prior.edits.every(allowed))return false;
  const row=db.get<{title:string;content_json:string}>("SELECT title,content_json FROM "+mark.table+
    " WHERE id=? AND revision=? AND trashed=0 AND length(CAST(content_json AS BLOB))<=2097152",mark.id,mark.revision);
  return !!row&&unique(db,mark.table,row.title)&&digest(row.title)===mark.prior.titleHash&&digest(row.content_json)!==mark.prior.contentHash;
}
