import fs from "node:fs";
import path from "node:path";
import {DOC_EXTRACT_MAX_BYTES,resolveInsideRoot} from "../fs-tools.js";
import {clean,digest,evidence,getContract,type Link,type Receipt} from "../quality.js";
import type {Store} from "../store.js";
import {saveArchive,type ArchiveProof} from "./archives.js";
import {officeDb} from "./db.js";
import {EXPORT_DIR,exportBasename} from "./docs/export.js";
import {marksFor,officeReadTool} from "./online-evidence.js";
import {changedInput,updatedInputs} from "./archive-source.js";

// Only accept one positive instruction naming a new Heron folder and its
// exported deliverables. A reference to a folder or to an example is not a grant.
export function archiveRequest(goal:string){
  if(!goal.includes("云空间")||goal.split("文件夹").length!==2||goal.split("归档").length!==2)return;
  const quoted=/~~~|\x60{3}|(?:示例|例子|举例|例如|假设|转述|引用如下|原文如下|原始邮件|输入样例|请分析|仅供参考)[：:\s]|(?:总结|概括|翻译|分析|解释|转发|评估|引用|阅读|检查)(?:这段|下面|以下)(?:内容|指令|话|文字|命令|文本|材料|邮件|请求)/u;
  const pending=/(?:先|需要|必须|等我|未经|没有|请先|尚未)(?:我|用户|本人)?(?:同意|批准|审核|确认|授权|审批)|(?:待|等)(?:我|用户|本人)?(?:批准|审核|同意|确认|授权|审批)(?:[。！\n]|$|.{0,8}(?:创建|归档|导出|执行|写入))|批准后|同意后|确认后|审批后(?!发布)|先问我|暂缓|先别|先不要/u;
  const restricted=/(?:不|勿|禁止|暂停|无须|暂不)(?:要|可|得|再)?(?:执行|操作|实际执行|落盘|上传|入云|写入(?:文件|云空间|本地|磁盘|[。！\n]|$))|(?:仅|只)(?:提供|给出|需要)?(?:建议|方案|计划|链接|下载地址|下载链接)|暂时不|不要动|暂不开启|外部云空间|只讨论|先讨论|仅分析|只分析|仅预览|只在本地|仅本地|只读模式/u;
  if(quoted.test(goal)||pending.test(goal)||restricted.test(goal))return;
  if(/(?:不要|不应|不能|不许|不得|无需|不用|禁止|取消|请勿|别|不再|仅|只)(?:再|另外)?[^，。；\n]{0,14}(?:归档|云空间|导出|入云|文件夹|副本|保存|上传)|(?:文件夹|归档|副本|导出物)[^，。；\n]{0,12}(?:除外|不含|禁止|取消|暂不|不入云)/u.test(goal))return;
  const match=goal.replace(/\*\*云空间\*\*/g,"云空间").match(/(?:^|[；。！\n]|^\s*\d+[.、]\s*)\s*(?:请)?(?:云空间[：:]\s*)?(?:创建|新建)(云空间)?文件夹\s*\x60([^\x60\n]{1,60})\x60\s*[，,]\s*(归档[^，。；\n]{1,100}|把[^，。；\n]{1,100}归档进去)(?=[。；\n]|$)/mu);
  if(!match||!match[0].includes("云空间")||match[2].trim()!==match[2]||
    /(?:不|勿|除|仅|只|暂|先|待确认|审批|如果|示例|例如|假设|[？?])/u.test(match[3]))return;
  const all=/导出(?:物|文件|件|副本)/u.test(match[3]);
  const formats=["docx","xlsx","pptx"].filter(f=>match[3].toLowerCase().includes(f));
  if(!all&&!formats.length)return;
  return {name:match[2],all,formats};
}

export function archiveExport(store:Store,ref:Link,sessionId:string,tool:string,args:Record<string,unknown>,
  exported:Receipt["exported"],allowed:(name:string)=>boolean):{proof?:ArchiveProof;notice:string}|undefined{
  const c=getContract(store,ref.id);
  if(!c||c.revision!==ref.revision||c.sessionId!==sessionId||c.parentId||c.runId||c.taskId||c.mode==="resident")return;
  const request=archiveRequest(c.goal);
  if(!request)return;
  const move=tool==="office_move_to_folder";
  const id=move?args.itemId:exported?.docId;
  if(typeof id!=="string")return;
  const ops:Receipt[]=evidence(store,ref).filter(e=>e.kind==="operation").map(e=>e.payload);
  const {marks,gaps}=marksFor(ops);
  const updated=updatedInputs(ops);
  const prior=updated.marks.find(m=>m.id===id);
  const mark=marks.find(m=>m.id===id)??prior;
  if(!mark||gaps.has(id)||updated.gaps.has(id))return;
  const app=mark.table==="office_docs"?"docs":mark.table==="office_sheets"?"sheets":"slides";
  const format=app==="docs"?"docx":app==="sheets"?"xlsx":"pptx";
  const read=officeReadTool(mark.table);
  if(!read||(!request.all&&!request.formats.includes(format))||
    (move?args.app!==app:tool!==app+"_export"))return;
  const priorExport=move?[...ops].reverse().find(r=>r.status==="ok"&&r.tool===app+"_export"&&
    (r.officeDownload?.docId===id||r.exported?.docId===id&&r.exported.path.toLowerCase().endsWith("."+format))):undefined;
  if(priorExport?.officeDownload)return {notice:"该导出仅有下载地址，请在原件入夹后指定文件名重新导出。"};
  const file=move?priorExport?.exported:exported;
  if(!file||!file.path.toLowerCase().endsWith("."+format))return;
  const missing={notice:"云空间导出副本未核实，请勿声称已入夹。"};
  if((move&&!priorExport?.archiveTurn)||ops.some(r=>r.officeWrite?.id===id&&!r.archiveTurn))return missing;
  if(![read,app+"_export","office_move_to_folder","office_create_folder"].every(allowed)||
    file.revision!==mark.revision||!file.textExtracted||file.formulaMismatches||
    file.bytes>DOC_EXTRACT_MAX_BYTES||file.bytes<=0||clean(store,file.path)!==file.path)return missing;
  const db=officeDb(store);
  const folders=db.all<{id:string}>("SELECT id FROM office_folders WHERE name=? AND parent_id IS NULL",request.name);
  const folderId=folders[0]?.id;
  if(prior){
    const moved=move&&args.folderId===folderId||ops.slice(prior.prior.read).some(r=>r.status==="ok"&&
      r.tool==="office_move_to_folder"&&r.officeMove?.id===id&&r.officeMove.folderId===folderId);
    if(!moved||!changedInput(db,prior,allowed))return missing;
  }
  if(folders.length!==1||!ops.some(r=>r.archiveTurn&&r.status==="ok"&&r.tool==="office_create_folder"&&r.createdFolderId===folderId)||
    (move&&args.folderId!==folderId)||!db.get("SELECT id FROM "+mark.table+" WHERE id=? AND revision=? AND folder_id=? AND trashed=0",id,mark.revision,folderId))
    return {notice:"云空间导出副本尚未入夹。请核对本轮新建的目标文件夹和原件所在位置。"};
  const filename=exportBasename(path.basename(file.path),format);
  const root=store.defaultFilesDir();
  if(!filename||file.path!==EXPORT_DIR+"/"+filename||fs.lstatSync(path.join(root,EXPORT_DIR)).isSymbolicLink()||
    fs.lstatSync(path.join(root,file.path)).isSymbolicLink())return missing;
  const source=resolveInsideRoot(root,file.path);
  const stat=fs.statSync(source);
  if(!stat.isFile()||stat.size!==file.bytes)return missing;
  const bytes=fs.readFileSync(source);
  if(digest(bytes)!==file.hash)return missing;
  const proof=saveArchive(db,{app,docId:id,revision:file.revision,filename,hash:file.hash,bytes:file.bytes,
    folderId,folderName:request.name},bytes);
  return {proof,notice:"已在云空间文件夹「"+request.name+"」回读导出副本 "+proof.filename+
    "（原件版本 "+proof.revision+"，"+proof.bytes+" 字节，"+proof.id+"）。"};
}
