import fs from "node:fs";
import path from "node:path";
import {clean,digest,evidence,getContract,type Link,type Receipt} from "../quality.js";
import {DOC_EXTRACT_MAX_BYTES,resolveInsideRoot} from "../fs-tools.js";
import type {Store} from "../store.js";
import {officeDb} from "./db.js";
import {EXPORT_DIR,exportBasename,writeExportFile} from "./docs/export.js";
import {marksFor,officeReadTool} from "./online-evidence.js";
import {archiveRequest} from "./archive-request.js";

const formats=[
  {table:"office_docs",kind:"文档",format:"docx",key:"docId"},
  {table:"office_sheets",kind:"表格",format:"xlsx",key:"id"},
  {table:"office_slides",kind:"演示",format:"pptx",key:"deckId"},
] as const;

// A standalone export list may follow several titled items. Require the app
// kind again and a single matching title. A chart option belongs to the
// current sheet only. Never derive a filename from the title or file contents.
function explicitExport(goal:string,section:string,kind:string,format:string){
  if(/(?:原文|邮件|正文|网页|模板|引用|样例|附件|转发|摘录|日志|消息|范例)(?:内容|中|里)?(?:写着|说|如下|要求)?\s*[：:]|(?:仅|只)(?:解释|说明|讨论|预览)|不执行|等我批准|审批通过后|先不要做|如何导出|假设|请翻译|演示操作/.test(goal))return;
  const list=[...goal.matchAll(/^\s*(?:(?:[A-Z]|\d+)[.、)）]\s*|[-*]\s+)?(?:请)?导出在线(文档|表格|演示)(?:文稿)?\s*(DOCX|XLSX|PPTX)\s*[（(]\s*\x60([^\x60\r\n]+)\x60\s*[）)](?=\s*(?:[。；\n]|与在线|和在线|$))/gimu)];
  const directive=list.find(m=>m[1]===kind&&m[2].toLowerCase()===format);
  const optional=/(?:如需|若需|如果|仅当|可选|视情况|可以不|按需|可不|待批准|等我|需确认|确认后|暂不|先别|请勿|可暂缓|暂缓|根据情况|尚未|仅供|不要执行|暂时不用)/;
  if(goal.split(/[。；\n]/).some(line=>optional.test(line)&&/导出|保存|文件名|副本|另存/.test(line))||
    /(?:待批准|等我|请先确认|先别|暂缓|先讨论|尚未批准|请勿执行|不要执行|暂不执行|下列为引用|仅供参考|以下是原文)/.test(goal)||
    /(?:如需|如果|可选|按需|暂不|确认后|先不)[^\n。；]*[：:]\s*[\r\n]/.test(goal))return;
  if(directive)return directive[3];
  if(kind==="表格"){
    const chart=section.match(/^\s*可(?:添)?加图表(?:（[^（）\n。；]{1,80}）)?并导出\s*XLSX\s*[（(]\s*\x60([^\x60\r\n]+)\x60\s*[）)]\s*[。.]?\s*$/imu);
    if(chart&&!/(?:导出|保存|审批|确认|取消|可选|暂缓|原件|文件名|不做|不用|无需|不要|禁止)/.test(chart[0].split("并导出")[0]))return chart[1];
  }
}

// A filename alone may be an input, an example or a path outside the export
// directory. Require a single item and an explicit export.
export function officeNames(goal:string){
  const found:{table:typeof formats[number]["table"];title:string;filename:string}[]=[];
  const quoted=/~~~|\x60\x60\x60|^\s*>|示例|举例|例如|原文如下|引用如下|仅供参考|假设如下|转述|转发如下|以下是邮件|仅做分析|只分析/mu;
  const restricted=/(?:不|勿|禁止|无需|取消|避免|仅|只|别|暂缓)[^。；，\n]{0,16}(?:下载|保存|落盘|写入本地|导出|副本|备份)|(?:只|仅)[^。；，\n]{0,8}(?:链接|网址)|(?:确认|批准|审批|同意)后[^。；，\n]{0,12}(?:导出|保存)/u;
  const pending=/只读|仅预览|仅在线|不要执行|先不执行|无需执行|仅供下载|下载即可|暂不执行|先讨论|待确认后|确认前|不写入|不写文件|请先确认|仅讨论|别执行|先别做|请先问我/u;
  const destination=/(?:保存|导出|另存|放|写入)(?:到|于|至)|导出目录|保存路径|指定目录|存放位置|工作区根目录/u;
  if(quoted.test(goal)||restricted.test(goal)||pending.test(goal)||destination.test(goal))return found;
  const items=[...goal.matchAll(/在线(表格|文档|演示)(?:文稿)?\s*《([^《》\r\n]{1,120})》/gu)];
  for(const {kind,format,table} of formats){
    const matches=items.filter(m=>m[1]===kind);
    if(matches.length!==1||goal.match(new RegExp("\\."+format+"\\b","gi"))?.length!==1)continue;
    const item=matches[0],pos=item.index!;
    const start=Math.max(goal.lastIndexOf("\n",pos),goal.lastIndexOf("；",pos));
    const prefix=goal.slice(start+1,pos);
    if(!/^\s*(?:(?:[A-Z]|\d+)[.、)）]\s*|[-*]\s+)?(?:输出[：:]\s*)?(?:请)?(?:创建|新建|生成)?\s*$/iu.test(prefix))continue;
    const section=goal.slice(pos+item[0].length,items[items.indexOf(item)+1]?.index);
    const m=section.match(/(?:^|[。；，\n])\s*(?:并)?导出(?:为)?\s*(XLSX|DOCX|PPTX)\s*(?:[，,]\s*文件名(?:为|[：:])?|[（(]\s*(?:文件名(?:为|[：:])?)?)\s*\x60([^\x60\r\n]+)\x60(?=$|[）)（(，,。；\s])/iu);
    const declared=m&&m[1].toLowerCase()===format?m[2]:explicitExport(goal,section,kind,format);
    if(!declared)continue;
    try{
      const filename=exportBasename(declared,format);
      if(filename&&!filename.includes(".."))found.push({table,title:item[2],filename});
    }catch{/* Keep invalid names out of the automatic path. */}
  }
  return found;
}

export type SaveRequestedCopy=(id:string,revision:number,bytes:Buffer)=>{relativePath:string;buffer:Buffer;reused:boolean;versioned:boolean};

// Sheets and slides normally return only a download URL. When a direct
// request explicitly requires an archive, bind an omitted basename to one
// declared deliverable. Never copy an existing input or infer a different path.
function archiveTarget(goal:string,spec:typeof formats[number],args:Record<string,unknown>){
  const request=archiveRequest(goal);
  if(!request||spec.format==="docx"||!request.all&&!request.formats.includes(spec.format)||
    /文件名|另存|命名为|路径|保存为|导出到|导出至|\.xlsx|\.pptx|本地|工作区|链接即可|仅下载|仅供下载|只需下载|下载即可|只读|预览即可|不要写|禁止写|无需写|勿写|不保存|不写文件|仅在线/iu.test(goal))return;
  const instructions=goal.split(/\r?\n/).filter(line=>!line.trimStart().startsWith(">")).join("\n");
  if(!new RegExp("\\b"+spec.format+"\\b","i").test(instructions)||!instructions.includes("导出"))return;
  const lines=goal.replace(/\*\*(在线表格|在线演示)\*\*/gu,"$1").split(/\r?\n/);
  const titled=lines.map(line=>line.match(/^\s*(?:(?:\d+[.、)）]|[-*])\s*)?(?:请)?(?:创建|新建|生成)?在线(表格|演示)(?:文稿)?《([^《》\r\n]+)》/u))
    .filter(m=>m&&m[1]===spec.kind);
  if(titled.length!==1)return;
  const title=titled[0]![2];
  const suffix=(args.includeAnimations===false?"-无动画":"")+(args.includeSections===false?"-无分节":"");
  try{
    const filename=exportBasename(title+suffix+"."+spec.format,spec.format);
    if(filename&&!filename.includes(".."))return {title,filename,folder:request.name};
  }catch{/* Preserve the normal download behaviour for an unsafe title. */}
}

// Only the chat parent supplies this capability. It is not a model parameter.
// Create no extra document, never replace a file or prune unrelated exports.
export function requestedCopy(store:Store,ref:Link,sessionId:string,tool:string,
  args:Record<string,unknown>,allowed:(name:string)=>boolean,archiveTurn=false):SaveRequestedCopy|undefined{
  const spec=formats.find(f=>f.table.slice(7)+"_export"===tool&&args.format===f.format);
  if(!spec)return;
  const extra=Object.keys(args).filter(k=>k!==spec.key&&k!=="format");
  if(extra.some(k=>!archiveTurn||spec.format!=="pptx"||!["includeAnimations","includeSections"].includes(k)||typeof args[k]!=="boolean"))return;
  const id=args[spec.key],read=officeReadTool(spec.table);
  if(typeof id!=="string"||!read||!allowed(read))return;
  const c=getContract(store,ref.id);
  if(!c||c.revision!==ref.revision||c.sessionId!==sessionId||c.runId||c.taskId||c.parentId||c.mode==="resident")return;
  const inferred=archiveTurn?archiveTarget(c.goal,spec,args):undefined;
  if(extra.length&&!inferred)return;
  const target=inferred??officeNames(c.goal).find(n=>n.table===spec.table);
  if(!target||clean(store,target.filename)!==target.filename)return;
  const receipts:Receipt[]=evidence(store,ref).filter(e=>e.kind==="operation").map(e=>e.payload);
  const {marks,gaps}=marksFor(receipts);
  const mark=marks.find(m=>m.id===id&&m.table===spec.table);
  if(!mark||gaps.has(id)||marks.some(w=>w.table===spec.table&&w.id!==id))return;
  const current=()=>{
    const db=officeDb(store);
    const row=db.get<{title:string;folder_id:string|null}>(
      "SELECT title,folder_id FROM "+spec.table+" WHERE id=? AND revision=? AND trashed=0",id,mark.revision);
    if(row?.title!==target.title)return false;
    if(!inferred)return true;
    if(!allowed("office_create_folder")||!allowed("office_move_to_folder")||
      receipts.some(r=>r.officeWrite?.id===id&&!r.archiveTurn)||
      db.count(spec.table,"title=? AND trashed=0",row.title)!==1)return false;
    const folders=db.all<{id:string}>("SELECT id FROM office_folders WHERE name=? AND parent_id IS NULL",inferred.folder);
    // The user requested both export and filing. An export may precede
    // folder creation. It is still local only until a verified move.
    if(!folders.length)return !row.folder_id&&!receipts.some(r=>r.tool==="office_create_folder");
    return folders.length===1&&(!row.folder_id||row.folder_id===folders[0].id)&&
      receipts.some(r=>r.archiveTurn&&r.status==="ok"&&r.tool==="office_create_folder"&&r.createdFolderId===folders[0].id);
  };
  if(!current())return;
  const previous=receipts.reverse().find(r=>r.tool===tool&&r.status==="ok"&&r.requestedCopy&&
    (!inferred||r.archiveTurn&&(r.exported?.path===EXPORT_DIR+"/"+target.filename||
      r.exported?.path===EXPORT_DIR+"/"+path.parse(target.filename).name+"-v"+r.exported?.revision+"."+spec.format))&&
    r.exported?.docId===id&&r.exported.revision<=mark.revision)?.exported;
  if(inferred&&!previous){
    const dir=path.join(store.defaultFilesDir(),EXPORT_DIR);
    if(fs.existsSync(dir)&&(fs.lstatSync(dir).isSymbolicLink()||fs.existsSync(path.join(dir,target.filename))))return;
  }
  return (itemId,revision,bytes)=>{
    if(itemId!==id||revision!==mark.revision||getContract(store,c.id)?.revision!==c.revision||
      !allowed(tool)||!allowed(read)||!current())throw Error("导出期间权限、请求或内容有变，请重新核对");
    let filename=target.filename;
    if(previous){
      const relativePath=previous.path;
      let file:string;
      try{file=resolveInsideRoot(store.defaultFilesDir(),relativePath);}
      catch{throw Error("先前的导出文件已不可用，请重新核对");}
      if(fs.lstatSync(path.join(store.defaultFilesDir(),EXPORT_DIR)).isSymbolicLink()||
        fs.lstatSync(path.join(store.defaultFilesDir(),relativePath)).isSymbolicLink())throw Error("不能复用链接");
      const stat=fs.statSync(file);
      if(!stat.isFile()||stat.size!==previous.bytes||stat.size>DOC_EXTRACT_MAX_BYTES)
        throw Error("先前的导出文件无法核对");
      const buffer=fs.readFileSync(file);
      if(digest(buffer)!==previous.hash)throw Error("先前的导出文件已变化，无法复用");
      if(previous.revision===revision)return {relativePath,buffer,reused:true,versioned:relativePath!==EXPORT_DIR+"/"+target.filename};
      // The file still belongs to this request, but the online item changed.
      // Keep its old proof valid, and save the new bytes separately.
      const {name,ext}=path.parse(target.filename);
      filename=exportBasename(name+"-v"+revision+ext,spec.format)!;
    }
    const {relativePath}=writeExportFile(store,filename,bytes,"exact");
    return {relativePath,buffer:bytes,reused:false,versioned:filename!==target.filename};
  };
}
