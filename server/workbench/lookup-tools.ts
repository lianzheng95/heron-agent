import type {PluginService} from "../plugins/service.js";
import type {WorkbenchScope} from "./scope.js";
import {requestedWorkspaceText} from "./workspace-text.js";
import {singleQuery} from "./single-query.js";

// Read alternatives for one provider. Never promote an arbitrary plugin
// tool (including future writes) on the strength of a provider name.
type Lookup = { source:RegExp; intent?:RegExp; tools:string[] };
const lookups: Lookup[] = [
  {source:/\bhugging\s*face\b/i,intent:/论文|模型|papers?|models?/i,tools:["hf_daily_papers","hf_search_models"]},
  {source:/\barxiv\b/i,tools:["arxiv_search"]},
  {source:/\bpubmed\b/i,tools:["pubmed_search"]},
  {source:/\bopenreview\b/i,tools:["openreview_papers"]},
  {source:/\bhacker\s*news\b/i,tools:["hn_top_stories","hn_search"]},
  {source:/\bv2ex\b/i,tools:["v2ex_topics"]},
  {source:/播客|\bpodcasts?\b/i,tools:["podcast_search","podcast_episodes"]},
  {source:/\bgithub\b/i,intent:/issues?|releases?|发布|发版|问题单|未解决问题/i,tools:["github_repo_issues","github_repo_releases"]},
  {source:/\b(?:npm|pypi)\b/i,intent:/包|版本|依赖|漏洞|项目|库/,tools:["package_info","package_vulns"]},
  {source:/\bsteam\b/i,intent:/游戏|公告|更新|资讯/,tools:["steam_app_details","steam_news"]},
  {source:/日历/,tools:["calendar_upcoming","calendar_search"]},
  {source:/天气|气温|降雨概率/,tools:["weather_forecast"]},
  {source:/高铁|火车|动车|12306/,intent:/车次|班次|时刻|几点|余票/,tools:["rail_train_search"]},
  {source:/汇率/,tools:["fx_rates"]},
  {source:/A股|股票|股价|盘口|\b[036]\d{5}\b/i,intent:/股价|报价|行情|涨跌幅|现价/,tools:["ashare_quote"]},
];

// Only project an existing grant for the first standalone chat request.
// Ambiguous, multi-source and action requests keep their original scope.
export function lookupScope(scope:WorkbenchScope, plugins:PluginService, input:string):WorkbenchScope {
  if(scope.toolOnly||scope.replyArtifact||scope.inboxTypes||!input||input.length>100)return scope;
  const text=input.trim().replace(/[。！？!?]$/u,"");
  if(!/查|搜|找|看|列出|核对|换算|折算/.test(text))return scope;
  const ambiguous=[
    /[\r\n。；;！!？?：:<>“”「」"'\x60_]|[.][a-z]|不要|禁止|不得|不用|不许|别用|无需|只用|仅用|除了|如果|否则|示例|解释|如何|怎么|刚才|上次|继续|之前|上面|这些|那些|这个|那个/i,
    /和|还有|同时|另外|以及|顺便|再|然后|结合|对照|交叉|分别|并|也查|还要|跟进|待办|任务|每(?:天|周|月|年|隔|小时|分钟)|每日(?!论文)|定期|定时|自动|监控|监测|盯|提醒|持续|常驻|长期|订阅|稍后|通知|推送|后台|跟踪|重复|轮询/,
    /添加|新增|安排到|加入|建个|预约|同步|取消|改期|邀请|下单|开通|转账|上传|发送|发给|转发|分享|修改|编辑|更新到|创建|写|新建|发布到|记录|记住|下载|购买|订票|支付|加购|登录|删除|保存|导出|存到|生成|报告/,
    /工作区|文件|文档|表格|图表|演示|链接|原文|全文|网页|网站|新闻|资料库|代码|插件|工具|收件箱|邮件|飞书|微信|地图|路线|导航|空气质量|限行|美股|港股|黄金|基金|航班|酒店|加密货币|比特币|选股|量化|历史走势/,
    /\b(?:rss|caldav|web|google|bing|youtube|reddit|tavily|semantic\s*scholar|wiki|notion|obsidian|pdf|markdown|btc|eth|send|save|schedule|monitor)\b/i,
  ];
  if(ambiguous.some(re=>re.test(text)))return scope;
  const matches=lookups.filter(row=>row.source.test(text));
  if(matches.length!==1)return scope;
  const {intent,tools}=matches[0];
  if(intent&&!intent.test(text))return scope;
  return readProjection(scope,plugins,tools);
}

// Closed requests have an explicit source. If it is unavailable do not
// reopen the full workbench or quietly switch providers.
export function singleRead(scope:WorkbenchScope,plugins:PluginService,input:string){
  if(scope.toolOnly||scope.inboxTypes||scope.replyArtifact)return scope;
  const query=singleQuery(input);
  if(!query)return scope;
  const projected=readProjection(scope,plugins,query.tools);
  return {...projected,query:{...query,tools:projected.tools}};
}

function readProjection(scope:WorkbenchScope,plugins:PluginService,tools:string[]):WorkbenchScope {
  // A recognized lookup stays closed even when its last reader is revoked.
  // Recheck the live switch as the caller may hold an earlier role grant.
  const names=scope.tools.filter(name=>tools.includes(name)&&plugins.isToolAvailable(name)&&
    plugins.toolOwner(name)?.tools.some(t=>t.name===name&&t.risk==="read"));
  const ids=new Set(names.map(name=>plugins.toolOwner(name)?.id));
  return {...scope,pluginIds:scope.pluginIds.filter(id=>ids.has(id)),sourceTypes:[],
    tools:names,channels:scope.channels.filter(c=>c==="local"),toolOnly:true,
    ...(names.length===tools.length?{}:{query:{tools:names,
      hint:"只能使用本轮可用的查询。若无法完成指定操作，说明限制，不得用其他查询代替或推断没有数据。"}})};
}

// Match the entire request. An unrecognised follow-up, another file or a
// request to publish something must retain the original workbench workflow.
export function workspaceLookup(scope:WorkbenchScope,plugins:PluginService,input:string,inputs:string[]):WorkbenchScope {
  if(scope.toolOnly||scope.inboxTypes||scope.replyArtifact||input.length>120||/[\r\n]/.test(input))return scope;
  const q=input.trim().replace(/[。！？!?]$/u,"").replace(/^(?:请|麻烦)?(?:你)?(?:帮我)?(?:先)?/u,"").trim();
  if(!q.includes("工作区"))return inputs.length?scope:officeTitle(scope,plugins,q);
  if(!inputs.length&&/^(?:看(?:看|下|一下)?|列出|查看|显示)(?:当前)?工作区(?:里|下|中)?(?:有什么|的|有哪些)?(?:素材|全部|所有)?(?:目录|文件|文件名|文件列表)(?:[，,]\s*(?:只|仅)(?:列出|显示|看)(?:目录)?(?:第一层|顶层|根目录))?$/u.test(q))
    return readProjection(scope,plugins,["list_files"]);
  const path=requestedWorkspaceText(input);
  if(!path||inputs.length>1||inputs.length&&inputs[0]!==path)return scope;
  const projected=readProjection(scope,plugins,["read_file","list_files"]);
  return {...projected,materialRead:{tools:projected.tools,workspaceInput:path}};
}

function officeTitle(scope:WorkbenchScope,plugins:PluginService,q:string):WorkbenchScope{
  const kinds=[["docs","在线文档"],["sheets","在线表格"],["slides","在线演示"]] as const;
  const matches=kinds.filter(([,kind])=>q.includes(kind));
  if(matches.length!==1)return scope;
  const [app,kind]=matches[0];
  if((app!=="docs"&&/文档/.test(q))||(app!=="sheets"&&/工作簿|表格/.test(q))||
     (app!=="slides"&&/演示|幻灯片/.test(q)))return scope;
  const [request,detail,...extra]=q.split(/[，,]/u).map(s=>s.trim());
  if(extra.length||/[。；;?!！？]/.test(q))return scope;
  // Only accept one bounded title. Unquoted titles must end at the
  // named object, so an edit cannot get swallowed by an open-ended match.
  const named=request.replace(/(?:名为|叫做?|标题为)([\p{L}\d -]{1,32})的(草稿|文档|工作簿|表格|演示文稿|幻灯片)$/u,
    "名为《$1》的$2");
  const title=named.match(/(?:《[^《》]{1,40}》|“[^“”]{1,40}”)/u);
  if(!title||/和|以及|同时|分别|并|发给|然后|改为|修改|添加|删除|发布|新建|转发|导出|保存|汇总|比对|分析/.test(title[0]))return scope;
  const form=named.replace(title[0],"《》").replace(kind,"在线应用");
  const simple=form.replace(/找(?:到|出|一下)?|搜(?:索)?|查找|查询|定位/gu,"查");
  if(!/^(?:在|从)?查?(?:我的)?在线应用(?:文稿)?(?:中|里|下)?(?:有一[个份张本])?查?(?:名为|叫做?|标题为)?《》(?:的?(?:草稿|文档|工作簿|表格|演示文稿|幻灯片))?$/u.test(simple))return scope;
  if(detail!==undefined&&!/^(?:帮我|请)?(?:先|只|仅)?(?:按(?:名称|标题))?(?:找(?:到|出)它|定位它|(?:给我|返回|列出)(?:文档|表格|演示|工作簿|它的)?(?:链接|名称|标题|ID))$/iu.test(detail))return scope;
  if(!simple.includes("查")&&!/找|定位/.test(detail??""))return scope;
  // A missing app must not fall back to searching other applications.
  const native=[app+"_search",app+"_list"].filter(name=>scope.tools.includes(name)&&plugins.isToolAvailable(name));
  if(native.includes(app+"_search")&&scope.tools.includes("office_search"))native.push("office_search");
  const narrowed=readProjection(scope,plugins,native);
  return {...narrowed,officeLookup:app};
}
