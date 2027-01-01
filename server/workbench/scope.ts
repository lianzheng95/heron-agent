import type { PluginService } from "../plugins/service.js";
import type { SourceType } from "../types.js";
import type { WorkbenchScenario } from "./types.js";
import {replyOnly} from "../reply-format.js";
import {sourceScope,sourceFileReaders} from "./source-scope.js";
import {officeAllowed,officeLimit,projectOfficeTools,type OfficeLimit} from "./office-scope.js";
import {requestedMarkdown} from "./reply-request.js";
import {watchLimits} from "./watch-limits.js";
import {localMonitor} from "./local-monitor.js";
import {scheduleReview} from "./schedule-review.js";
import {automationIntent} from "./automation-intent.js";
import {deliveryLimits} from "./delivery-limits.js";
import {explicitControlLimits,inlineDraftOnly} from "./control-limits.js";
import {workbenchBrief} from "./brief.js";

export interface WorkbenchScope {
  pluginIds: string[];
  sourceTypes: SourceType[];
  tools: string[];
  channels: string[];
  deniedControls?: string[];
  toolOnly?: boolean;
  briefMode?: "material" | "plan" | "draft";
  materialRead?: import("./source-scope.js").SourceScope;
  query?:import("./single-query.js").SingleQuery;
  officeLookup?: "docs"|"sheets"|"slides";
  inboxTypes?: SourceType[];
  replyArtifact?: boolean;
  saveReplyMarkdown?: {title?:string};
  replyOnly?: boolean;
}

// Local workspace I/O and common deliverables. Advanced editing is reserved
// for scenarios offering that format, not every conversation on the machine.
const sharedTools: Record<string, Set<string>> = {
  core: new Set(["list_files", "read_file", "write_file"]),
  office_core: new Set(["office_search", "office_list_folders", "office_create_folder", "office_move_to_folder", "office_import_workbench"]),
  office_docs: new Set([
    "docs_search", "docs_list", "docs_create", "docs_read", "docs_replace_content", "docs_append_blocks",
    "docs_insert_blocks", "docs_update_block", "docs_replace_text", "docs_get_outline", "docs_export",
    "docs_import_docx", "docs_translate", "docs_get_stats", "docs_list_versions", "docs_compare_versions",
  ]),
  office_sheets: new Set([
    "sheets_search", "sheets_list", "sheets_create", "sheets_import", "sheets_get_workbook", "sheets_read_range",
    "sheets_write_range", "sheets_write_formulas", "sheets_format_range", "sheets_add_sheet", "sheets_update_sheet",
    "sheets_find", "sheets_add_chart", "sheets_export", "sheets_formula_audit",
  ]),
};

// Reviewing an existing draft needs the comment thread on that same document.
// Keep resolution and deletion outside this specialist grant.
const documentReview = new Set(["docs_add_comment","docs_list_comments"]);

// Formatting rules require the shared format editor and the separate
// conditional-format tool. Other advanced editing still follows the role.
function wantsConditionalFormat(instruction:string){
  const text=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  if(/示例|样例|原文如下|如何|举例|解释|(?:不要|不许|禁止|不得|不需要|不必|不用|无需|不能|别|不)(?:再)?[^，。；\n]{0,22}(?:条件格式|sheets_conditional_format)/i.test(text))return false;
  return /(?:设置|使用|应用|添加|创建|新增|增加|用|加上|调用)[^，。；\n]{0,22}(?:条件格式|sheets_conditional_format)/i.test(text);
}

export function workbenchPlugins(scenario: WorkbenchScenario): string[] {
  return [...new Set([
    ...Object.keys(sharedTools), ...scenario.pluginIds,
    ...(scenario.artifactKinds.includes("pptx") ? ["office_slides"] : []),
  ])];
}

// Accept an explicit closed list of optionally quoted tool names. Source-only
// restrictions, examples and open lists ("等") are not closed tool grants.
function namedTools(instruction:string){
  const clauses=instruction.match(/(?:只允许|仅允许|仅可|只能)(?:调用|使用)[^\n。；，;]+/gu);
  if(clauses?.length!==1)return;
  const clause=clauses[0].trim();
  if(/(?:等|例如|包括|比如|不限|优先|插件|来源|除外|以外)/.test(clause))return;
  const tail=clause.slice(clause.lastIndexOf("工具")+2).trim();
  const list=clause.includes("工具")?tail:clause.replace(/^(?:只允许|仅允许|仅可|只能)(?:调用|使用)/,"").trim();
  const normalized=list.replace(/^[（(]\s*|\s*[）)]$/g,"").replace(/\x60([a-z][a-z0-9]*_\w+)\x60/g,"$1");
  if(!/^[a-z][a-z0-9]*_\w+(?:\s*(?:\/|、|或|和|,)\s*[a-z][a-z0-9]*_\w+)*$/.test(normalized))return;
  return new Set(normalized.split(/\s*(?:\/|、|或|和|,)\s*/).map(name=>name==="fetch_url"?"web_fetch":name));
}

export function excludesPersonalContext(instruction=""){
  const brief=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  return /(?:不要|请勿|禁止|不得|不能|不允许|不)(?:跨(?:数据)?源|(?:读取|查询|使用|调用|参考)(?:其他|其它)数据源)(?=[、，。；！？\s,.!;]|$)/u.test(brief);
}

export function instructionLimits(instruction="",plugins?:PluginService,workspaceDir?:string) {
  // Only unambiguous prohibitions in the current user/task instruction can
  // narrow a grant. Never infer a new grant or parse tool results as policy.
  const explicitBan=/(?:不要|请勿|禁止|不得|不能|不允许|不)(?:创建|新建|写入?|保存|修改|输出)(?:任何|本地|工作区)?文件(?=[，。；！？、\s,.!;]|\/在线(?:文档|演示|表格)|$)|\bdo not (?:write|create) (?:any )?files?\b/i.test(instruction);
  const inlineOnly=/(?:仅|直接|只)(?:在对话中|在聊天中|在这里)?(?:回复|回答)|输出\s*(?:一份\s*)?Markdown(?=[，。；！？\s,.!;]|$)/i.test(instruction)
    && !/写入|写进|保存|另存|导出|创建|新建|生成文件|\.md\b|\.xlsx\b|\.docx\b|\.pptx\b|定时|监控|每天|常驻/.test(instruction);
  const draftOnly=inlineDraftOnly(instruction);
  const noFiles=explicitBan || inlineOnly || draftOnly;
  const denied = new Set<string>();
  explicitControlLimits(instruction,denied);
  if(excludesPersonalContext(instruction)){
    for(const n of ["read_profile","recall_memory","update_profile","remember"])denied.add(n);
  }
  // A document brief often contains a name, a role or a family situation
  // purely as context. Don't turn it into a cross-session profile edit.
  const forbidProfile=/(?:不要|请勿|禁止|不得|不能|不允许|不)(?:把.{0,16})?(?:记住|记入|记到|保存|修改|更新|写入|记录|存入)(?:我的|任何|到|为)?(?:长期)?(?:记忆|画像|偏好|个人资料)|(?:不要|请勿|禁止|不得)记住|\bdo not (?:remember|save (?:my|this) profile)\b/i.test(instruction);
  const requestProfile=/(?:请|帮我|要|务必|^|[\s，。；])(?:记住|记下我的|更新我的画像|写入长期记忆)|以后都|今后都|\bremember (?:that|me|my)\b/i.test(instruction);
  const deliverable=noFiles || /(?:保存到|写入|导出|交付|工作区|报告|清单|简报|摘要|快照|速查|读后感|Markdown|[.](?:md|docx|xlsx|pptx|csv|pdf)\b)/i.test(instruction);
  if(forbidProfile || (deliverable && !requestProfile))denied.add("update_profile");
  const direct=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  const bans=direct.matchAll(/(?:(?:不要|请勿|禁止|不得|不允许|不需要|无需|不用|不)(?:创建|新建|建立|安排|建)(?:任何)?(?:新)?|\bdo not (?:create|schedule) (?:any )?)([^。；，,;.!?！？\n]+)/gi);
  for(const [,clause] of bans){
    const items=clause.split(/(?:、|\/|或|和|以及|与|及|\s+or\s+|\s+and\s+)/i);
    for(const item of items){
      if(/^提醒(?:任务)?\s*$/.test(item)){
        denied.add("schedule_task");
        if(!/监控|关注任务|monitor\b/i.test(direct))denied.add("create_monitor");
        continue;
      }
      if(/^(?:(?:事件|常驻)?监控|monitors?\b)/i.test(item))denied.add("create_monitor");
      else if(/^(?:定时|计划任务|计划|周期任务|schedules?\b)/i.test(item))denied.add("schedule_task");
      else if(/^(?:一次性任务|即时任务)/.test(item))denied.add("create_task");
      else if(/^(?:(?:后台|常驻)?任务|自动化|tasks?\b)/i.test(item)){
        denied.add("create_task");denied.add("schedule_task");denied.add("create_monitor");
      }else break;
    }
  }
  if(/(?:只做这一个|只建这一个|只创建这一个)(?:抢购)?(?:盯守|监控|关注任务)/.test(direct)&&
     !/(?:定时|计划任务|schedule_task|附加计划)/i.test(direct))denied.add("schedule_task");
  if(/只走站内提醒/.test(direct)&&/监控/.test(direct)&&/不配飞书/.test(direct)&&
     !/定时|计划任务|schedule_task|周期任务|另建计划|(?:每日|每天|每周)\s*\d/.test(direct))
    denied.add("schedule_task");
  // A self-contained export request has no recurring work to create.
  // Keep automation available if the brief mentions a follow-up or timer.
  if(/导出/.test(direct)&&/在线(?:文档|表格|演示)/.test(direct)&&
     /(?:DOCX|XLSX|PPTX)/i.test(direct)&&/(?:不|不要|禁止|不得)(?:对)?外发|不(?:实际)?报送(?:\/外发)?|不发送邮件/.test(direct)&&
     !/定时|计划任务|提醒|轮询|订阅|常驻|监控|监测|关注任务|持续跟踪|每天|每周|每月|每日|每隔|自动化(?!决策)|后台|周期性|定期|schedule_task|create_monitor/i.test(instruction)){
    denied.add("create_monitor");denied.add("schedule_task");
  }
  // Keep staged approvals separate from explicit no-send instructions.
  const noFeishuSend=/(?:不得|不要|禁止|不许|不允许|切勿)(?:使用|调用)?\s*\x60?feishu_send_message\b|(?:禁止|不要|不得)发送飞书消息/.test(direct);
  if(noFeishuSend){
    denied.add("feishu_send_message");
    if(/只读边界|只读(?:飞书)?(?:测试)?(?:群聊|群)?消息/.test(direct)&&!/飞书(?:文档|多维表格|表格|电子表格)|\bfeishu_(?:doc|sheet|bitable)\b/i.test(direct))
      for(const name of ["feishu_doc","feishu_sheet","feishu_bitable"])denied.add(name);
  }
  if(/(?:先不要|禁止|不要|不得)发送任何消息/.test(direct)&&/回复草稿/.test(direct)){
    for(const name of ["decide_message","feishu_send_message","dingtalk_send","wecom_send_message","wecom_robot_send"])
      denied.add(name);
    if(!/飞书(?:文档|多维表格|表格|电子表格)|\bfeishu_(?:doc|sheet|bitable)\b/i.test(direct))
      for(const name of ["feishu_doc","feishu_sheet","feishu_bitable"])denied.add(name);
  }
  if(/(?:不得|不要|禁止|不许|不允许|不)(?:向外|对外)?(?:外发(?:消息)?|发送站外消息|发送\/回复\/外发|发送\/回复任何消息)(?=[，。；、\/\s]|$)/.test(direct)&&
    !/批准|审批后|同意后|确认后|允许外发|允许发送|feishu_send_message/.test(direct))
    denied.add("feishu_send_message");
  if(noFiles && !/(?:每天|每日|定时|常驻|监控|自动化|后台执行)/.test(instruction)){
    denied.add("create_task");denied.add("schedule_task");denied.add("create_monitor");
  }
  if(automationIntent(instruction).reportOnly)
    for(const tool of ["create_task","schedule_task","create_monitor","update_monitor"])denied.add(tool);
  const watch=watchLimits(instruction);
  const monitor=localMonitor(instruction);
  const schedule=monitor?undefined:scheduleReview(instruction);
  if(schedule){
    for(const name of ["create_task","schedule_task","cancel_schedule"])denied.add(name);
    if(schedule.inspectMonitors)for(const name of ["create_monitor","update_monitor"])denied.add(name);
  }
  if(monitor&&plugins){
    const allowed=new Set([...monitor.foreground,...monitor.tools]);
    for(const name of plugins.availableToolNames())if(!allowed.has(name))denied.add(name);
  }
  const suppliedOnly=deliveryLimits(instruction,direct,denied,plugins);
  if(watch&&plugins){
    for(const n of plugins.availableToolNames())if(!watch.tools.includes(n))denied.add(n);
  }
  let selected=namedTools(instruction);
  if(!selected&&plugins){
    const matches=[...instruction.matchAll(/(?:只使用|仅使用|只查询)(?:[^，。；\n]{1,32}?[（(])?\s*\x60?([a-z][a-z0-9_]*)\x60?\s*插件/gi)];
    if(matches.length===1&&!/(?:每天|每日|定时|常驻|自动化|后台执行|顺便|以及其他插件)/.test(instruction)){
      const plugin=plugins.get(matches[0][1].toLowerCase());
      if(plugin){
        selected=new Set(plugin.tools.map(t=>t.name));
        // A local file explicitly requested as the destination is not an
        // alternative data source. Resolve all names against live grants later.
        if(!noFiles&&/(?:写入|写进|保存到|另存为|落盘|输出到|存入)[^。；\n]{0,100}(?:工作区|\.[a-z]{2,5}\b)/i.test(instruction))
          selected.add("write_file");
      }
    }
  }
  const source=sourceScope(instruction,noFiles,plugins,workspaceDir);
  if(source)selected=new Set(source.tools.filter(name=>!selected||selected.has(name)));
  // Reuse Office's per-application import filter even if there is no
  // positive format request. Importing a workbench file creates a copy.
  const noCreate=denied.has("docs_create")||denied.has("sheets_create");
  const office:OfficeLimit|undefined=(selected?undefined:officeLimit(instruction))??
    (noCreate?{apps:["docs","sheets","slides"],omit:new Set<string>()}:undefined);
  // A request for several finished files does not need a second worker.
  // Keep controls for independently requested follow-up/automation work.
  if(office?.newWorkbooksOnly&&/导出/.test(direct)&&/在线文档|在线演示|DOCX|PPTX/i.test(direct)&&
     !/创建任务|建立任务|另建|分派|委派|子任务|新建任务|任务管理|任务列表|安排|异步|后台|计划任务|定时|定期|监控|监测|自动|持续|周期性|每[个天日周月隔]|提醒|推送|明天|稍后|届时|之后再|订阅|预约|轮询|到时|跟踪|触发|create_task|schedule_task|create_monitor|update_monitor|\b(task|schedule|monitor|alert|later)\b/i.test(instruction)){
    for(const tool of ["create_task","schedule_task","create_monitor","update_monitor"])denied.add(tool);
  }
  if(office?.fromWorkspace&&plugins){
    // Keep Office readbacks and exports on the Office permission path.
    // Do not infer a file write grant from an export request.
    selected=new Set(plugins.availableToolNames().filter(name=>{
      const id=plugins.toolOwner(name)?.id;
      if(id==="core")return name==="list_files"||name==="read_file";
      return !!id&&office.apps.some(app=>id==="office_"+app)&&officeAllowed(office,id,name);
    }));
  }
  // Apply the general risk ceiling after inferring the requested domain.
  // Denying Office writes on a draft is not itself an Office request.
  if(draftOnly&&plugins){
    for(const plugin of plugins.all())for(const tool of plugin.tools)
      if(tool.risk!=="read")denied.add(tool.name);
  }
  if(selected)denied.add("update_profile");
  return {suppliedOnly,noFiles,denied,selected,source,watch,monitor,office,schedule};
}

// Local notices are an optional part of core, never a grant to use a
// monitor's delivery channel. Only a direct user instruction may opt in.
export function localNoticeRequest(text:string,when:"now"|"schedule"){
  if(!/\bnotify_user\b/i.test(text))return false;
  // Quoted examples and pasted messages cannot establish a new grant. Single
  // backticks around a tool name are common in direct user instructions.
  text=text.replace(/```[\s\S]*?(?:```|$)|^\s*>[^\n]*|“[^”]*”|「[^」]*」|"[^"\n]*"|'[^'\n]*'|\x60[^\x60\n]*\x60/gm,
    quoted=>/^\x60notify_user\x60$/i.test(quoted)?"notify_user":" ");
  if(/(?:邮件|网页|消息|原文|摘录|正文|附件|转发|日志|模板|示例|样例|引用)(?:内容|中|里)?(?:说|写着|提到|要求|如下|是)?\s*[:：][\s\S]*\bnotify_user\b|(?:暂缓|暂停|取消|关闭|禁用|等我批准|需经确认|待我确认|尚未批准)[^。；\n]{0,40}\bnotify_user\b|\bnotify_user\b[^。；\n]{0,30}(?:先别发|不要发|待我确认|等我批准|尚未批准|暂缓|取消|关闭|禁用)/i.test(text))return false;
  if(/(?:勿|不要|禁止|不(?:得|能|许|允许|需要)?|无需|切勿|别|never|do not|don't)[^，,。；;\n]{0,30}(?:notify_user|通知我|发提醒|提醒我|站内通知)|(?:notify_user|站内通知)[^，,。；;\n]{0,16}(?:禁用|禁止|不要|不允许|不可)|仅(?:解释|说明|演示)|(?:审批|确认|批准)(?:后|通过后|之后)(?:才|再)?(?:提醒|通知|发送|使用|用)|先问我/i.test(text))return false;
  const requested=/(?:调用|使用|用|通过|执行)\s*\**notify_user\b|\bnotify_user\**\s*(?:通知|提醒|发送)|\buse\s+notify_user\b/i;
  if(!requested.test(text))return false;
  if(/(?:讲解|解释|示例|举例|如何|怎么|演示|假设|模拟|文档里|引用|不执行|只读预览|不要操作|不用实际|不实际|假如|how to|example)[^。；\n]{0,80}\bnotify_user\b/i.test(text))return false;
  const sections=text.split(/(?:\n\s*\d+[.、]|\n\n)/);
  const scheduled=/定时|每天|每日|周期|每周|计划任务|schedule|daily|weekly/i;
  if(when==="schedule")return sections.some(s=>s.split(/[。！？!?]/).some(part=>scheduled.test(part)&&requested.test(part)));
  if(/(?:待审批|先审批|先确认|等我确认|审批后|批准后|需(?:要)?审批|草稿|仅预览|模拟发送|不要发|不发消息|等我同意)/.test(text))return false;
  // A later section describing a scheduled job cannot authorize a call now.
  return sections.some(section=>
    /(?:现在|立即|本次|立刻|马上|right now|immediately)[^。；]{0,80}\bnotify_user\b|\bnotify_user\b[^。；]{0,24}(?:立即|现在|马上|立刻|right now|immediately)|(?:立即|现在|立刻)[^\n。；]{0,48}[:：]\s*\n[\s\S]{0,450}用\s*[\x60*]*notify_user[\x60*]*\s*(?:通知我|提醒我)/i.test(section)
    && requested.test(section)&&!scheduled.test(section));
}

// An explicit empty scope must stay empty. PluginService.allowedToolNames([])
// has legacy "all enabled" semantics for ordinary monitors.
export function workbenchScope(scenario: WorkbenchScenario, plugins: PluginService, requested?: string[], instruction="", localNotice=false,workspaceDir?:string): WorkbenchScope {
  const brief = workbenchBrief(instruction);
  const briefMode = brief?.kind;
  if (brief?.kind === "material") {
    const empty = {briefMode:brief.kind, sourceTypes:[], channels:[], toolOnly:true, replyOnly:true};
    if (!brief.read) return {...empty,pluginIds:[],tools:[]};
    // Intersect the dedicated reader with the role, explicit restrictions,
    // plugin configuration and optional caller grants below.
    instruction = brief.goal;
  }
  const pluginIds: string[] = [];
  const sourceTypes: SourceType[] = [];
  const tools: string[] = [];
  const channels = ["local"];
  const filter = requested?.length ? new Set(requested) : undefined;
  const {noFiles,denied,selected,office,source}=instructionLimits(instruction,plugins,workspaceDir);
  const inline=!!briefMode||replyOnly(instruction);
  const saveReplyMarkdown=!inline&&scenario.artifactKinds.includes("markdown")?requestedMarkdown(instruction):undefined;
  if(inline)for(const name of ["create_task","schedule_task","create_monitor"])denied.add(name);
  const replyArtifact=inline||!!saveReplyMarkdown||/(?:回复|回答|答复)[^。；\n]{0,12}保存为工作台\s*(?:Markdown|Word|HTML|Excel|PPTX)?\s*产物/i.test(instruction)
    && !/(?:写入|另存|保存到|导出(?:成|到|一|为)|下载|本地文件|落盘|文件夹|write_file|\.(?:txt|md|jsonl?|csv|xlsx|pptx|docx|html)\b)/i.test(instruction);
  const noComments=/(?:不要|请勿|不能|禁止|不得|不允许|不)(?:添加|新增|加|写入|留|发表)(?:任何)?(?:批注|评论)|\bdo not (?:add|leave) comments?\b/i.test(instruction);
  for (const id of workbenchPlugins(scenario)) {
    const manifest = plugins.get(id);
    if (!manifest || !plugins.enabled(id)) continue;
    const advanced = id === "office_sheets" && scenario.artifactKinds.includes("xlsx");
    const format=id==="office_sheets"&&plugins.isToolAvailable("sheets_format_range")&&wantsConditionalFormat(instruction);
    const review = id === "office_docs" && scenario.artifactKinds.includes("docx");
    const names = manifest.tools.filter(tool =>
      (!briefMode||briefMode==="material"||tool.risk==="read")&&
      officeAllowed(office,id,tool.name)&&
      !denied.has(tool.name)&&
      !(replyArtifact&&tool.name==="write_file") &&
      tool.risk !== "dangerous" && plugins.toolEnabled(id, tool.name) &&
      !(noComments && ["docs_add_comment","sheets_comment","slides_comment"].includes(tool.name)) &&
      !((noFiles||inline) && (tool.name==="write_file" || (id.startsWith("office_") && tool.risk!=="read"))) &&
      (advanced || (format&&tool.name==="sheets_conditional_format") || (review && documentReview.has(tool.name)) || !sharedTools[id] || sharedTools[id].has(tool.name) ||
        (localNotice&&id==="core"&&tool.name==="notify_user")) &&
      (!filter || filter.has(tool.name)) && (!selected || selected.has(tool.name)),
    ).map(tool => tool.name);
    if (names.length || manifest.source?.types.length) pluginIds.push(id);
    sourceTypes.push(...(manifest.source?.types ?? []));
    tools.push(...names);
    if (!briefMode && (id === "webhook" || names.includes("feishu_send_message"))) channels.push(id);
  }
  const readers=sourceFileReaders(source);
  if(readers&&!readers.some(name=>tools.includes(name)))
    return {tools:[],pluginIds:[],sourceTypes:[],channels:[],toolOnly:true};
  if (brief?.kind === "material" && brief.read) {
    const readers = tools.filter(n => brief.read!.tools.includes(n));
    const owners = new Set(readers.map(n => plugins.toolOwner(n)?.id));
    return {briefMode, pluginIds:pluginIds.filter(id => owners.has(id)), sourceTypes:[], tools:readers,
      channels:[], toolOnly:true, replyOnly:true, materialRead:{...brief.read,tools:readers}};
  }
  const inbox = scenario.id==="personal-assistant" && !selected && pluginIds.includes("webhook") &&
    /收件箱|未分派|未路由|\blist_inbox\b|\binbox\b/i.test(instruction) &&
    !/(?:不要|禁止|不得|不能|请勿|不许|不允许|无需|do not|don't)(?!遗漏|漏掉)[^，。；\n]{0,16}(?:收件箱|list_inbox|\binbox\b)/i.test(instruction);
  const inboxTypes=inbox?plugins.get("webhook")?.source?.types.filter(t=>sourceTypes.includes(t)):undefined;
  return { pluginIds, sourceTypes, tools:projectOfficeTools(tools), channels, ...(replyArtifact?{replyArtifact}:{}), ...(inline?{replyOnly:true}:{}), ...(inboxTypes?.length?{inboxTypes}:{}),
    ...(briefMode?{briefMode}:{}), ...(saveReplyMarkdown?{saveReplyMarkdown}:{}),
    ...(selected||briefMode==="draft"?{toolOnly:true}:{}), ...(denied.size ? {deniedControls:[...denied]} : {}) };
}

export function scopedTags(workbench: { id: string; scenarioId: string }): string[] {
  // Same durable provenance as /workbench/:id/runs, including pre-scope jobs.
  return ["workbench", workbench.id, workbench.scenarioId];
}
