import type {WorkerToolSpec} from "../types.js";
import type {ToolStage} from "../tool-stage.js";
import type {OfficeApp} from "../plugins/bindings.js";
export {visibleTools, type ToolStage} from "../tool-stage.js";
export type {OfficeApp};

// Same target requirement at the provider boundary and at execution.
// Import and create are producers of a workbook ID, not consumers.
export function needsWorkbook(plugin:string|undefined,name:string,risk:string|undefined){
  return plugin==="office_sheets"&&risk!=="read"&&name!=="sheets_create"&&name!=="sheets_import";
}

export type WorkbookStage=ToolStage;

export function sourceFileStage(available:ToolStage["available"],live?:ToolStage["live"]):ToolStage{
  return {deferred:new Set(["read_file","write_file"]),available,live,
    denial:"本次请求未提供文件工具。先成功读取指定来源，再按下一步提供的工具操作。"};
}

export function workbookStage(specs:readonly WorkerToolSpec[],available:WorkbookStage["available"]){
  const deferred=new Set(specs.filter(t=>needsWorkbook(t.pluginId,t.name,t.risk)).map(t=>t.name));
  return deferred.size?{deferred,available}:undefined;
}

export type OfficeTurn={found:Set<OfficeApp>;active:()=>boolean;live:(name:string)=>boolean;auxiliary?:boolean};

// Do not guess a target from the name of a deliverable. Only fresh Office
// requests without an explicit identifier can use progressive disclosure.
const explicitOffice=/在线(?:文档|表格|演示)|工作簿|幻灯片|\b(?:docx|xlsx|pptx?|Word|Excel|PowerPoint)\b/i;
const knownTarget=/(?:doc|shtdoc|sld)_[a-f0-9]{16}|#\/office\/|(?:doc|deck|workbook)Id\b|(?:工具|字段|参数)(?:清单|列表)|列出.{0,12}工具/i;
export function officeRequest(input:string){
  return explicitOffice.test(input)&&
    /创建|生成|交付|导出|制作|新建|做成|写入|修订|编辑|产出|整理成|更新|修改/.test(input)&&!knownTarget.test(input);
}

// A local report can have optional Office tools through the role or the
// plugin catalog. Keep discovery, without suggesting an extra online file.
export function auxiliaryOffice(input:string){
  return /\.(?:md|csv|tsv|jsonl?|html?)\b/i.test(input)&&
    /产出|写入|写到|写进|保存|生成|创建|交付|输出|维护|追加|更新/.test(input)&&
    !explicitOffice.test(input)&&!knownTarget.test(input)&&
    !/\b(?:docs|sheets|slides|office)_\w+|工具目录|可用工具|全部工具|现有表格|当前文档|刚才的|上次的|继续编辑/i.test(input);
}

const targetKeys={docs:"docId",sheets:"id",slides:"deckId"} as const;
// These full reads can validate an ID supplied by an earlier tool (for
// example a workbook link in a local brief). Never hide the lookup path.
const primaryReads=new Set(["docs_read","docs_get_outline","sheets_get_workbook","sheets_read_range","slides_get_deck"]);
// Wait for a real target in that application, not for an arbitrary first
// call. This only schedules definitions; it never grants a tool or object.
export function officeStage(specs:readonly WorkerToolSpec[],writes:WorkbookStage["available"]|undefined,turn?:OfficeTurn):WorkbookStage|undefined{
  const workbooks=writes&&workbookStage(specs,writes);
  if(!turn)return workbooks;
  const apps=new Map<string,OfficeApp>();
  for(const app of Object.keys(targetKeys) as OfficeApp[]){
    const owned=specs.filter(t=>t.pluginId==="office_"+app);
    if(!owned.some(t=>[app+"_create",app+"_list",app+"_search"].includes(t.name)))continue;
    for(const t of owned){
      if(!Array.isArray(t.parameters.required)||!t.parameters.required.includes(targetKeys[app]))continue;
      // A new-workbook-only grant controls writes even after finding an old
      // workbook. Its secondary reads can still use the discovered target.
      if(app==="sheets"&&writes&&t.risk!=="read")continue;
      if(t.risk==="write"||t.risk==="read"&&!primaryReads.has(t.name))apps.set(t.name,app);
    }
  }
  if(!apps.size)return workbooks;
  const deferred=new Set([...(workbooks?.deferred??[]),...apps.keys()]);
  // Keep already offered definitions in the same order as more apps open.
  const rank=new Map<string,number>();
  const office=new Set(specs.filter(s=>s.pluginId?.startsWith("office_")).map(s=>s.name));
  return {deferred,active:turn.active,live:name=>!office.has(name)||turn.live(name),available(name){
    const app=apps.get(name);
    const ok=app?turn.found.has(app):workbooks?.available(name)===true;
    if(ok&&!rank.has(name))rank.set(name,rank.size);
    return ok;
  },order:name=>rank.get(name)??Infinity};
}

