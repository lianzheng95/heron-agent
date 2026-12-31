import type {WorkerToolSpec} from "../types.js";

// A recurring reconciliation updates an existing pair. No inference from
// object titles, events, model output or the contents of a previous report.
export type LedgerOffice = Readonly<{docId:string; workbookId:string}>;

const operations = new Set([
  "docs_read","docs_get_outline","docs_search","docs_append_blocks","docs_insert_blocks","docs_update_block",
  "sheets_get_workbook","sheets_read_range","sheets_find","sheets_write_range","sheets_write_formulas","sheets_formula_audit",
]);

export function ledgerOffice(instruction:string):LedgerOffice|undefined {
  // Leave mixed deliverables, tool inventories and quoted object examples
  // on the general path. A workbook token contains the substring "doc_".
  if(!instruction.includes("shtdoc_"))return;
  const text=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g," ")
    .replace(/^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  if(!/台账|台帐|登记簿/.test(text)||!/读|复核|核对|核查/.test(text)||!text.includes("追加"))return;
  if(/示例|样例|举例|例如|假设|原文如下|工具清单|工具列表|可用工具|所有工具|全部工具|#\/office\//i.test(instruction))return;
  if(/sld_|演示|幻灯|pptx?|xlsx?|docx|导出|导入|备份|另存|复制|新建|创建|副本|文件夹|移动|改名|解锁|清空|重建|替换|恢复|撤销|回收站/i.test(instruction))return;
  if(/翻译|评论|批注|图表|透视|筛选|排序|格式|着色|高亮|插图|图片|合并单元格|版本|其他(?:表|文件|文档)|另[一外][张份]|增删列|(?:新增|增加|删除|插入)(?:一[个张]?)?(?:工作表|列|行)/.test(instruction))return;
  for(const [name] of instruction.matchAll(/(?:docs|sheets|slides|office)_\w+/gi))
    if(!operations.has(name))return;

  const token=/\b(?:shtdoc|doc)_[a-f0-9]{16}\b/g;
  if(new Set(instruction.match(token)).size!==2)return;
  let docId:string|undefined,workbookId:string|undefined;
  for(const line of text.replace(/https?:\/\/\S+/gi," ").split(/[。；\n]/)){
    let from=0;
    for(const match of line.matchAll(token)){
      const id=match[0],label=line.slice(Math.max(from,match.index-70),match.index);
      if(id.startsWith("doc_")&&/文档|记录|登记簿/.test(label))docId=id;
      if(id.startsWith("shtdoc_")&&/表格|工作簿|台账|台帐/.test(label))workbookId=id;
      from=match.index+id.length;
    }
  }
  if(!docId||!workbookId)return;
  return {docId,workbookId};
}

export function ledgerTool(name:string,plugin?:string){
  return !plugin?.startsWith("office_")||operations.has(name);
}

// Schema constraints steer the model. The parent checks the same target
// independently before any built-in read, write or search is executed.
export function ledgerSpec(scope:LedgerOffice,tool:WorkerToolSpec){
  if(!tool.pluginId?.startsWith("office_"))return tool;
  if(tool.name==="docs_search")return {...tool,description:"仅在指定记录文档的标题和正文中查找，核对是否已有记录。"};
  const doc=tool.pluginId==="office_docs";
  const key=doc?"docId":"id";
  const properties:Record<string,unknown>={...(tool.parameters.properties??{}),[key]:{type:"string",enum:[doc?scope.docId:scope.workbookId]}};
  delete properties.forceUnlock;
  return {...tool,parameters:{...tool.parameters,properties}};
}

export function withinLedger(scope:LedgerOffice,plugin:string|undefined,name:string,args:Record<string,unknown>){
  if(!plugin?.startsWith("office_"))return true;
  if(!operations.has(name)||args.forceUnlock)return false;
  if(plugin==="office_docs")return name==="docs_search"||args.docId===scope.docId;
  return plugin==="office_sheets"&&args.id===scope.workbookId;
}
