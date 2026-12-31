import {replyOnly} from "../reply-format.js";
import {localOfficeRequest} from "./directed-request.js";

// The output format can narrow Office capabilities without changing any
// research, source, memory, file or automation grants. No persisted state.
const apps=["docs","sheets","slides"] as const;
type App=typeof apps[number];
export type OfficeLimit={apps:App[];omit:Set<string>;fromWorkspace?:boolean;newWorkbooksOnly?:boolean};

// A new worksheet in an old file is not a new workbook. Ignore examples
// and quoted source text, and leave mixed editing assignments alone.
function wantsNewWorkbook(raw:string){
  const q=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ")
    .replace(/[*\x60]/g,"");
  if(/原文如下|示例指令|如何(?:创建|制作)|上次|上一|原有|刚才|之前|继续|沿用|旧表|旧版|已有|现有|当前表|原表(?!述)|原工作|原来的|原先|这[个张份]表|该表格|历史版本|版本记录|恢复版本|手动存版|回收站|副本|另存|复制表|备份|shtdoc_/.test(q))return false;
  if(/删除|删去|删掉|去掉|移除|清空|清除|裁剪|删行|删列|sheets_(?:delete|restore|trash|history|duplicate)|\b(?:delete|remove|restore|existing|prior)\b/i.test(q))return false;
  if(/持续监控|创建监控|每[天日周月]|常驻|定时|后台任务|持续跟踪/.test(q))return false;
  if(/(?:不用|不需要|不要|不得|请勿|禁止|无需|别)(?:再|另外)?(?:做成|创建|生成|制作|新建|交付|另建)(?!监控|提醒|定时|计划|任务)/.test(q))return false;
  if(q.split(/[，。；\n]/).some(part=>/表|工作簿|Excel|xlsx/i.test(part)&&
    /更新|维护|修改|修订|编辑|追加|替换|覆盖|回填|写回|同步到|移动|迁移|改写|调整|改动|改旧|改原|改这|转移|重命名|改名|加一列|导出这|导出那/.test(part)))return false;
  if(/(?:创建|新建|生成|制作|做成|制成|建个|新做|另建)\s*(?:[一两二三四\d][个张份套])?\s*(?:新的?)?(?:在线表格|工作簿|Excel\s*(?:表格|工作簿|文件))|在线表格(?:工具)?(?:创建|新建|生成|制作)/i.test(q))return true;
  // Deliverable lists need a separate creation cue and an export.
  return /(?:交付|做成|制成|制作|生成|产出)(?:物|一套|三件套|如下|三类产物)?\s*[：:]/.test(q)&&
    /(?:^|[：:；;，,、\n①-⑳])\s*(?:[A-Z\d]+[.、）)]\s*)?(?:在线表格\s*[《（(]|Excel\s+[\w\u4e00-\u9fff])/im.test(q)&&/导出|xlsx/i.test(q);
}

const optional: [RegExp,string[]][]=[
  [/恢复|回收站|撤销|回退|还原|历史版本|版本记录|还原点|删除|清空|丢弃|移除|归档旧|trash|restore|undo|revert/i,
    ["docs_trash","docs_restore","docs_restore_version","sheets_trash","sheets_restore","slides_trash","slides_restore","sheets_history"]],
  [/翻译|译文|译成|双语|多语|中英文|中文化|外语|translate/i,["docs_translate"]],
  [/图片|插图|配图|图像|照片|截图|水印|图标|二维码|Logo|图文|图示|image|photo/i,["docs_upload_image","sheets_image"]],
  [/批注|评论|注释|标注|留言|审阅|审校|修订|反馈|备注|comment/i,
    ["docs_add_comment","docs_list_comments","docs_delete_comment","docs_resolve_comment","sheets_cell_note","sheets_comment","slides_comment"]],
  [/动画|渐变|淡入|转场|放映|逐项显示|逐个显示|依次出现|animate|transition/i,["slides_set_animation"]],
  [/编组|组合|分组|拆组|元素|图形|可编辑|布局|排版|group/i,["slides_group_elements","slides_ungroup_elements"]],
  [/保护|锁定|权限|只读|限制编辑|可编辑|防误|编辑区|protect|lock/i,["sheets_protect"]],
  [/迷你图|微型图|单元格内|单元格图|趋势|折线|走势|sparkline/i,["sheets_sparkline"]],
  [/筛选|过滤|视图|排序|切片|filter/i,["sheets_filter_view"]],
  [/转换|清洗|清理|规范|格式化|整形|整理|去重|拆分|缺失|异常|合并|原始|导入|transform|format|clean/i,
    ["sheets_transform","sheets_clean","sheets_ai_format"]],
  [/复制|复用|备份|副本|拷贝|套用|模版|模板|原表|原文件|源文件|原稿|保留原|copy|duplicate/i,
    ["sheets_duplicate","docs_duplicate","slides_duplicate","sheets_sheet_copy"]],
];

export function officeLimit(instruction:string):OfficeLimit|undefined{
  const text=instruction.replace(/`{3}[\s\S]*?(?:`{3}|$)|^\s*>[^\n]*/gm," ").replace(/[*`]/g,"");
  // A structured reply plus another deliverable can require the full
  // editing workflow. A format mentioned in the reply is not exclusive.
  if(/(?:严格|务必)按(?:以下|下面|如下)?\s*[二三四五六七八九2-9]\s*部分输出|我会(?:把.{0,6})?保存为\s*Markdown/i.test(text)
     &&!replyOnly(instruction))return;
  if(!text||/工作台能力|全部工具|可用工具|工具列表|能力目录|所有应用|跨应用|套件|示例(?:任务|指令|请求)|(?:例如|示范)[：:]|如何(?:创建|生成|制作|导出)|上(?:一|个)(?:次|版|份|轮)|沿用之前|按之前|接着做|继续刚才|同上|office_capabilities/i.test(text))return;
  // Do not project this turn's outputs onto a separate ongoing assignment.
  const positive=text.replace(/“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/g," ")
    .replace(/(?:无需|不用|不需要|不要|不得|请勿|禁止|不许|不能|不)(?:再|另外)?(?:建|新建|创建|设|开启|安排|添加)[^，。；\n]*/gu,"");
  if(/常驻|每天|每周|每日|每月|定时|自动化|提醒我|关注任务|持续监控|创建监控|计划任务|后台任务|monitor\b|schedule_task/i.test(positive))return;
  const declared=/(?:在线(?:文档|表格|演示)|\b(?:DOCX|XLSX|PPTX?|Excel|Word|PowerPoint)\b)/i.test(positive)&&
    /输出|制作|创建|新建|交付|生成|导出|产出|撰写|写入|整理成|做成|产物|做一|制成|另存|提供/.test(positive);
  const local=/\.(?:md|txt|csv|html?)\b/i.test(positive)&&/保存到|保存为|保存至|工作区|写入|写到|交付|落盘/.test(positive);
  const inline=/(?:只|直接|仅)(?:在对话中)?(?:回复|回答|输出)(?:一份)?[^，。；\n]{0,12}Markdown|输出(?:一份)?\s*Markdown/i.test(positive);
  if(!declared&&local&&/\.(?:csv|tsv)\b/i.test(text)&&/图表|表格|分组|汇总|聚合|透视|排序|筛选|计算|可视化/i.test(text))return;
  if(!declared){
    // A Markdown table alone needs no Office session. Preserve ambiguous
    // requests that may refer to existing material in any Office app.
    if(!(inline||local)||/文档|工作簿|工作表|表单|在线表|数据表|幻灯|演示|课件|投影片|简报材料|文件夹|云空间|云盘|附件|原表|原件|已有|上一|上面|之前|刚才|(?:查|搜|看|读|从|用|据|审阅|改|资料|来源|现有|参考)[^。；\n，]{0,10}表格|(?:docs|office|slides|sheets)_|\b(?:docx?|xlsx?|pptx?|Word|PowerPoint|Excel)\b/i.test(text))return;
    return {apps:[],omit:new Set()};
  }
  // A cross-format bundle may use other formats as intermediates or sources.
  const fromWorkspace=localOfficeRequest(instruction,text);
  const formats:App[]=!fromWorkspace&&(local||/云空间|工作台产物|混合格式|所有格式|其他格式|原件|上文|已有材料/.test(text))?[...apps]:[];
  if(!formats.length){
    if(/文档|文稿|文书|\.doc\b|Word|docx|docs_/i.test(text))formats.push("docs");
    if(/表格|工作表|工作簿|Excel|xlsx?|数据表|sheets_|公式|原表|明细表/i.test(text))formats.push("sheets");
    if(/幻灯|演示|PPT|PowerPoint|课件|投影片|slides_|路演稿/i.test(text))formats.push("slides");
  }
  if(!formats.length)return;
  const omit=new Set(["office_capabilities"]);
  for(const [cue,names] of optional)if(!cue.test(text))for(const name of names)if(!text.includes(name))omit.add(name);
  const newWorkbooksOnly=formats.includes("sheets")&&wantsNewWorkbook(instruction);
  if(newWorkbooksOnly){
    // Clearing a scratch range and correcting a formula on a new sheet
    // remain available. The gateway also checks the target workbook.
    for(const name of ["sheets_delete_sheet","sheets_delete_rows","sheets_delete_cols",
      "sheets_trash","sheets_restore","sheets_history","sheets_duplicate"])omit.add(name);
  }
  return {apps:formats,omit,...(fromWorkspace?{fromWorkspace}: {}),...(newWorkbooksOnly?{newWorkbooksOnly}: {})};
}

export function officeAllowed(limit:OfficeLimit|undefined,plugin:string,name:string){
  if(!limit||!plugin.startsWith("office_"))return true;
  if(!limit.apps.length||limit.omit.has(name))return false;
  if(plugin==="office_core"){
    if(name==="office_import_workbench")return limit.apps.some(a=>a!=="slides");
    return true;
  }
  return limit.apps.some(a=>plugin==="office_"+a);
}

// A shared Office tool cannot see applications missing from the effective
// grant. Check the live ACL again where this projection is consumed.
export function grantedApps(tools:readonly string[]){
  return apps.filter(a=>tools.some(n=>n.startsWith(a+"_")));
}

export function projectOfficeTools(names:string[]){
  const granted=grantedApps(names);
  return names.filter(n=>{
    if(n==="office_move_to_folder"||n==="office_search")return granted.length>0;
    if(n==="office_import_workbench")return granted.some(a=>a!=="slides"&&names.includes(a+"_create"));
    return true;
  });
}

export function officeSpec(names:string[],name:string){
  const granted=grantedApps(names);
  if(name==="office_search")return {description:"在本轮可用的在线应用中搜索关键词，返回标题、类型、片段与更新时间。"};
  if(name==="office_move_to_folder")return {
    description:"将本轮可用应用的内容移到云空间文件夹。folderId 为空字符串时移到根目录。",
    parameters:{type:"object",properties:{app:{type:"string",enum:granted},itemId:{type:"string"},folderId:{type:"string"}},required:["app","itemId"]},
  };
  if(name==="office_import_workbench")return {description:"列出或导入本轮可创建对应在线文件的工作台产物。"};
  return {};
}
