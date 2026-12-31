import type {PluginService} from "../plugins/service.js";
import {briefQuery,type BriefQuery} from "./brief-query.js";
import {directLookup} from "./directed-request.js";
import {reportLookup,type ReportLookup} from "./report-lookup.js";
import {holidayYear,requestedCalendar,type CalendarWindow} from "../plugins/calendar-window.js";
import {fxArguments,fxRequest,type FxRequest} from "../plugins/quote-request.js";
import {archiveArgs,archiveReadScope,type ArchiveBinding} from "./archive-scope.js";
import {jobReading,type JobReading} from "../plugins/job-request.js";
import {bindShow,boundVault,feedAddress,requestedShow,type BoundShow} from "./reading-scope.js";
import {expenseRows} from "../plugins/bill-evidence.js";
import {analysisMonth,withinBillMonth,type BillScope} from "./bill-scope.js";
import {healthRequest,type HealthRequest} from "../plugins/health-request.js";
import {matchesHealthExport,resolveToolHealthPath} from "../plugins/builtin/apple-health.js";

// A source restriction can remove capabilities, never supply them. Only
// direct requests belong here, never page contents, tool results or titles.
export interface SourceScope {
  tools:string[];
  order?:ReturnType<typeof import("./source-order.js").sourceOrder>;
  hn?:{query:string;sortBy?:"relevance"|"date";minPoints?:number;limit?:number};
  workspaceInput?:string;
  savedResumeStatus?:boolean;
  meeting?:import("./meeting-monitor.js").MeetingBinding;
  brief?:BriefQuery;
  calendar?:CalendarWindow;
  report?:ReportLookup;
  fx?:FxRequest;
  handoff?:{skuId:string;quantity:number};
  archive?:ArchiveBinding;
  jobPlatform?:JobReading["jobPlatform"];
  jobRanking?:JobReading["jobRanking"];
  url?:string;
  output?:string;
  repo?:string;
  node?:string;
  bill?:BillScope;
  health?:HealthRequest;
  podcast?:BoundShow;
  vault?:string;
  unavailable?:string[];
}

// File access for a single public source depends on a live reader. A URL
// may have two alternatives when the preferred reader isn't installed.
export function sourceFileReaders(scope?:SourceScope){
  if(!scope?.output||!/\.md$/i.test(scope.output)||scope.report||
    !scope.tools.includes("read_file")||!scope.tools.includes("write_file"))return;
  const readers=scope.tools.filter(n=>n!=="read_file"&&n!=="write_file");
  if(readers.length===1&&["v2ex_topics","hn_search","web_fetch","webpage_snapshot"].includes(readers[0]))return readers;
  if(scope.url&&readers.length===2&&readers.includes("web_fetch")&&readers.includes("webpage_snapshot"))return readers;
}

export function requestUrl(value:unknown){
  if(typeof value!=="string"||!/^\s*https?:\/\//i.test(value))return;
  try{
    const u=new URL(value);
    if(u.username||u.password)return;
    u.hash="";
    return u.href;
  }catch{return;}
}

// GitHub owner and repository names
// are case independent. A missing argument must not select a different
// default from the account's configuration.
export function sourceArguments(scope:SourceScope,name:string,args:Record<string,unknown>){
  if(!scope.tools.includes(name))return false;
  if(scope.bill&&!withinBillMonth(scope.bill,name,args))return false;
  if(scope.meeting){
    if(name==="read_file"||name==="write_file")return args.path===scope.meeting.output&&
      (name==="read_file"||args.mode==="append");
    return name==="calendar_search"||name==="calendar_upcoming";
  }
  if(scope.fx)return name==="fx_rates"&&fxArguments(scope.fx,args);
  if(scope.handoff)return name==="jd_purchase_handoff"&&
    (args.skuId===undefined||args.skuId===scope.handoff.skuId)&&
    (args.quantity===undefined||args.quantity===scope.handoff.quantity);
  if(scope.archive)return archiveArgs(scope.archive,name,args);
  if(scope.jobRanking&&name==="jobs_resume_match")
    return typeof args.keyword==="string"&&args.keyword.trim()===scope.jobRanking.keyword;
  if(scope.jobPlatform==="boss"&&name==="boss_apply_handoff")return args.jobUrl===undefined||args.jobUrl==="";
  if(scope.report?.subscription&&name==="podcast_episodes"&&!scope.podcast)return false;
  if(scope.podcast&&(!scope.report||name==="podcast_episodes"))return name==="podcast_episodes"&&
    (args.feedUrl===undefined||args.feedUrl===""||feedAddress(args.feedUrl)===scope.podcast.feed)&&
    (args.query===undefined||typeof args.query==="string")&&
    (args.limit===undefined||typeof args.limit==="number"&&Number.isInteger(args.limit)&&args.limit>0);
  if(scope.health)return name==="health_metrics"&&scope.health.metrics.some(metric=>args.metric===metric)&&
    (args.days===undefined||typeof args.days==="number"&&Number.isInteger(args.days)&&args.days>0);
  if(scope.url&&(name==="web_fetch"||name==="webpage_snapshot"||name==="uptime_check"))return requestUrl(args.url)===scope.url;
  if(scope.repo&&name==="github_repo_releases"){
    const repo=String(args.repo??"").trim().replace(/^https:\/\/github\.com\//i,"").replace(/\/$/,"");
    return repo.toLowerCase()===scope.repo.toLowerCase();
  }
  if(scope.hn&&name==="hn_search"){
    const {query,sortBy,minPoints,limit}=scope.hn;
    return typeof args.query==="string"&&args.query.trim()===query&&
      (sortBy===undefined||(args.sortBy??"relevance")===sortBy)&&
      (minPoints===undefined||(args.minPoints??0)===minPoints)&&(limit===undefined||(args.limit??10)===limit);
  }
  if(scope.node&&name==="v2ex_topics")
    return (args.feed===undefined||args.feed==="node")&&args.node===scope.node;
  return true;
}

// Bind a single, complete inline search specification. Never mix settings
// from different examples, quoted pages or separate searches.
function hnSettings(raw:string):SourceScope["hn"]{
  const calls=[...raw.matchAll(/(?:（|\()\s*hn_search\s*[：:]\s*([^()（）\n]{1,256})[）)]/g)];
  if(calls.length!==1||/示例|样例|例如|假设|可选|参考参数|[\x60“”「」]|^\s*>/m.test(raw.slice(0,calls[0].index!+calls[0][0].length)))return;
  const fields=new Map<string,string>();
  for(const part of calls[0][1].split(/[，,]/)){
    const pair=/^\s*(query|sortBy|minPoints|limit)\s*=\s*(?:"([^"]+)"|([A-Za-z0-9_-]+))\s*$/.exec(part);
    if(!pair||fields.has(pair[1]))return;
    fields.set(pair[1],(pair[2]??pair[3]).trim());
  }
  const query=fields.get("query"),sortBy=fields.get("sortBy");
  if(!query||sortBy!==undefined&&sortBy!=="date"&&sortBy!=="relevance")return;
  const result:NonNullable<SourceScope["hn"]>={query,sortBy};
  for(const key of ["minPoints","limit"] as const){
    const rawValue=fields.get(key);
    if(rawValue===undefined)continue;
    if(!/^\d{1,4}$/.test(rawValue))return;
    const n=Number(rawValue);
    if(key==="limit"?n<1||n>20:n>5000)return;
    result[key]=n;
  }
  return result;
}

export function sourceScope(raw:string,noFiles:boolean,plugins?:PluginService,root?:string):SourceScope|undefined {
  if(!raw)return;
  const text=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”]*”|「[^」]*」|"[^"\n]*"/gm," ").replace(/[*\x60]/g,"");
  // Decline to infer a single source from setup instructions, examples or
  // competing requests. Negative creation clauses do not ask for automation.
  const positive=text.replace(/(?:无需|不需要|请勿|不要|不得|禁止|不能|不许|不)(?:再|另外)?(?:创建|新建|建|开启|安排|发|发送|使用|用|调用|访问|写入?|改写|保存|查|搜索)[^，。；\n]*/gu,"");
  // A question about sampling frequency does not schedule a daily task.
  const scheduling=/Apple\s*Health/i.test(positive)?positive.replace(/是否每天都有/g,""):positive;
  if(noFiles||/(?:只|仅)回复(?:一份|一次)?\s*Markdown/i.test(text)){
    const brief=briefQuery(raw,text);
    if(brief)return brief;
  }
  if(!noFiles&&!/\bhn_search\b.*\bhn_search\b/is.test(positive)){
    const report=reportLookup(text,positive,plugins);
    if(report)return report;
  }
  if(/(?:(?:^|[\s，。：:])(?:示例|样例|假设)(?:指令|请求|任务|中)?[：:，,]|假设[^。\n]{0,25}只|引文[：:]|原文如下|转发内容|如下指令|例如[：:]|如何使用(?!(?:这些|上述|以上)(?:结果|匹配结果|检索结果))|演示如何|并非只|不是只|不只|不要只|不限于|除外|也可使用|还(?:要|可|需)用|同时(?:还|用|查)|另(?:用|查)|分别用|交叉核对|结合其他|另外再|并且用|对比其他|多来源|多数据源)/u.test(text)||
     /定时(?:任务|运行|执行|调度|巡检|查询|报告|发送|监控)|(?:建|做|开|设|请|按)定时|每(?:隔|天|周|日运行)|常驻|创建监控|监控任务|后台执行|通知我|提醒我|发给|另存为|导出为|创建(?:文档|表格|演示)|生成(?:文档|表格|演示)|在线(?:文档|表格|演示)|\.docx\b|\.xlsx\b|\.pptx\b/.test(scheduling))return;
  const urls=[...new Set([...raw.matchAll(/https?:\/\/[^\s，。；、（）()<>“”"'\x60]+/gi)].map(m=>requestUrl(m[0])))];
  if(urls.length>1||urls.includes(undefined))return;
  const url=urls[0];
  const lookup=directLookup(raw,text,url,noFiles);
  if(lookup)return lookup;
  const outputs=[...positive.matchAll(/(?:保存到|写入|写进|输出到)\s*(?:工作区(?:文件)?)?\s*([\p{L}\d_./-]+\.(?:md|txt|csv))\b/giu)].map(m=>m[1]);
  if(outputs.length>1||outputs.some(f=>f.startsWith("/")||f.startsWith("./")||f.includes(".."))||
    (!outputs.length&&/写入|写进|保存到|输出到|工作区文件/.test(positive)))return;
  const output=noFiles?undefined:outputs[0];
  // A handoff builds links locally. Never expose a browser, live cart or
  // unrelated tools to a request for an unsupported automatic checkout.
  const sku=url&&/^https:\/\/item\.jd\.com\/(\d{6,20})\.html$/.exec(url)?.[1];
  if(sku&&!outputs.length&&/京东/.test(positive)&&/下单/.test(positive)&&/直接付款|替我付|自动付款/.test(positive)&&
    /办不了|不能|做不到|不支持|无法/.test(positive)&&!/查价|查询|搜索|库存|加购|监控|同时|比较|对比|比价|扫码|登录|别的商品/.test(positive)){
    const amounts=[...positive.matchAll(/(?:买|购买|数量为?)\s*(\d{1,3})\s*(?:件|个|罐|箱|袋|台|盒|包|瓶|份|套)/g)];
    const ids=[...positive.matchAll(/\bSKU\s*[：:]?\s*(\d+)/gi)];
    if(amounts.length===1&&ids.every(m=>m[1]===sku)){
      const quantity=Number(amounts[0][1]);
      if(quantity>=1&&quantity<=20)return {tools:["jd_purchase_handoff"],handoff:{skuId:sku,quantity}};
    }
  }
  if(!url&&!outputs.length){
    const calendar=(noFiles?requestedCalendar(positive):undefined)??
      (/不(?:要|得)?(?:只|仅)(?:查|用|根据|使用)|(?:不要|请勿|禁止)(?:查|用|使用|读取)[^，。；\n]{0,12}日历/.test(text)?undefined:holidayYear(positive));
    if(calendar)return {calendar,tools:["calendar_upcoming","calendar_search"]};
    if(/只(?:做这一次|查|看)/.test(positive)&&/(?:直接|仅|只)回复(?:一份)?\s*Markdown/i.test(positive)&&
        /(?:不要|禁止|不许|不)(?:自动)?(?:加购|加入购物车)(?:或|、|和)?下单/.test(text)&&
        !/扫码|登录|个人资料|订单记录|比价|不同平台|其他平台|读取|工作区|附件/.test(positive.replace(/(?:搜索)?被登录(?:\/风控)?(?:拦住|限制|阻止)/g,""))){
      const shop=/(?:只查|只看|仅查|仅看)(淘宝|天猫|京东)/.exec(positive)?.[1];
      if(shop==="京东"&&/用京东搜索/.test(positive)&&!/淘宝|天猫/.test(positive))return {tools:["jd_search"]};
      if(shop&&shop!=="京东"&&/用(?:淘宝|天猫)搜索/.test(positive)&&!/京东/.test(positive))return {tools:["taobao_search"]};
    }
    const fx=fxRequest(positive);
    if(fx)return {tools:["fx_rates"],fx};
    const jobs=jobReading(positive);
    if(jobs)return jobs;
    const archive=plugins&&archiveReadScope(positive,plugins);
    if(archive)return archive;
  }
  if(!url&&noFiles&&root&&plugins&&/Apple\s*Health/i.test(positive)){
    const health=healthRequest(positive,text);
    if(health){
      const configured=plugins.isToolAvailable("health_metrics")&&resolveToolHealthPath(plugins.toolContext("apple_health"));
      return configured&&matchesHealthExport(root,health,configured)?{health,tools:["health_metrics"]}:
        {tools:[],unavailable:["未匹配到可用的 Apple Health 导出。请核对插件状态与导出位置，不要改查其他文件。"]};
    }
  }
  if(output&&[...raw.matchAll(/[\p{L}\d_./-]+\.(?:md|txt|csv)\b/giu)].some(m=>m[0]!==output))return;
  const candidates:string[][]=[];
  // A closed feed-only brief must use the specified result set. Preserve
  // local verification and any requested output path.
  if(!url&&output&&/\bhn_search\b/i.test(positive)&&
    /(?:必须)?(?:全部|均|只)(?:来自|使用|取自|依据)(?:本次)?\s*hn_search/i.test(positive)&&
    /(?:不要|禁止|不得)(?:打开|访问)原文/.test(text)&&
    !/评论区原文|还需|另外|同时|再查|补查|后台|跟踪|定时|推送|订阅|hn_top_stories|list_files/.test(positive))
    candidates.push(["hn_search"]);
  // A read-only source restriction applies to the requested answer, never
  // to another assignment merely quoting a title or an example request.
  if(!url&&!outputs.length&&/(?:输出|回复|回答)(?:一份)?\s*Markdown\b/i.test(positive)&&
      !/另存|上传|附件|汇总到|落盘|导出|下载|改写文件|其他(?:网站|平台)|顺便|再查|另查|补查|同时搜索|同步到|交叉验证|跨库|多库/.test(positive)){
    const papers=/(?:只|仅)(?:使用|用|依据)\s*arXiv\s*来源/i.test(positive);
    const medicine=/(?:只|仅)(?:使用|用|依据)\s*PubMed\s*来源/i.test(positive);
    const notes=/(?:只|仅)(?:依据|基于)(?:本地)?知识库/.test(positive)&&/本地|Obsidian/i.test(positive);
    const show=requestedShow(raw,positive);
    if([papers,medicine,notes,show].filter(Boolean).length===1){
      if(papers&&/arXiv\s*检索/i.test(positive)&&!/全文|PDF|引用网络|参考文献列表/i.test(positive))candidates.push(["arxiv_search"]);
      if(medicine&&/PubMed\s*检索/i.test(positive)&&!/全文|PDF|MeSH|参考文献列表/i.test(positive))candidates.push(["pubmed_search"]);
      if(notes&&plugins&&!/第二个知识库|其它知识库|其他知识库|文档库|在线知识库|Notion|共享盘/i.test(positive)){
        const vault=boundVault(plugins);
        return vault?{tools:["notes_recent","notes_search","notes_read"],vault}:
          {tools:[],unavailable:["未能确定唯一的本地知识库。请用户在插件设置中确认可读取的目录，不要用其他资料补全。"]};
      }
      if(show&&plugins){
        const podcast=bindShow(show,plugins.store.listSources());
        return podcast?{tools:["podcast_episodes"],podcast}:
          {tools:[],unavailable:["未能匹配唯一的已配置播客。请用户确认订阅名称或先在来源中配置订阅，不要猜测订阅地址。"]};
      }
    }
  }
  if(!url&&/(?:只看|只用|仅用|仅使用|只使用|只从|仅从)\s*(?:HF|Hugging\s*Face)\s*Daily Papers\b/i.test(positive))
    candidates.push(["hf_daily_papers"]);
  const report=output&&/Markdown\s*报告/i.test(positive)&&!/附带文件|另写|基于附件|本地文件|另存|跨平台|其他来源|补充来源|联网|全网|GitLab|网页搜索/.test(positive);
  const releases=report&&/依据\s*release notes|根据\s*release notes/i.test(positive)
    ?positive.match(/用\s*GitHub\s*仓库\s*([\w.-]+\/[\w.-]+)\s*最近的?\s*\d+\s*个\s*Releases?\b/i)?.[1]:undefined;
  const repo=positive.match(/(?:只查看|只使用|仅查看|只查)\s*GitHub\s*仓库\s*([\w.-]+\/[\w.-]+)\s*的?\s*Releases?\b/i)?.[1]??releases;
  if(!url&&report&&/OpenReview/i.test(positive)&&/已接收/.test(positive)&&/检索词/.test(positive)&&
      !/arXiv|PubMed|Semantic Scholar|GitHub|Hugging Face|全文|PDF|查引用|外部|跨库/i.test(positive))
    candidates.push(["openreview_papers"]);
  if(!url&&repo&&
     !/\b(?:issues?|PRs?|pulls?)\b/i.test(positive))candidates.push(["github_repo_releases"]);
  if(!url&&/只使用\s*V2EX\b/i.test(positive)&&/\bv2ex_topics\b/.test(positive))candidates.push(["v2ex_topics"]);
  if(url){
    const snapshot=/(?:只使用|只允许用|仅使用|仅用)\s*(?:网页快照工具|webpage_snapshot\b)/i.test(positive)||
      /(?:请)?用网页快照工具抓取/.test(positive)&&/只基于页面正文/.test(positive);
    const fetch=/(?:只使用这个\s*URL\s*的内容[（(]用\s*fetch_url|只读这一个\s*RSS\s*地址)/i.test(positive);
    if(snapshot)candidates.push(["webpage_snapshot"]);
    if(fetch)candidates.push(["web_fetch"]);
    if(!snapshot&&!fetch&&/只读(?:这一个页面|这一篇文章)/.test(positive)){
      const both=plugins?.isToolAvailable("web_fetch")&&plugins.isToolAvailable("webpage_snapshot");
      const explicit=/web_fetch|fetch_url|webpage_snapshot|两种方式|互相核对|交叉验证/i.test(text);
      candidates.push(both&&!explicit?[/只读这一篇文章/.test(positive)?"web_fetch":"webpage_snapshot"]:["web_fetch","webpage_snapshot"]);
    }
  }
  if(candidates.length===1){
    const tools=candidates[0];
    if(output)tools.push("write_file","read_file");
    const nodes=[...new Set([...positive.matchAll(/\bnode\s*=\s*([\w-]+)/gi)].map(m=>m[1]))];
    const hn=output&&tools[0]==="hn_search"?hnSettings(raw):undefined;
    return {tools,url,output,repo,node:nodes.length===1?nodes[0]:undefined,...(hn?{hn}:{})};
  }
  if(!url&&noFiles&&root&&plugins&&/只读分析/.test(positive)&&/以账单为准/.test(positive)&&
     !/其他|其它|另一个|合并|交叉|对账|对比|再用|再查|其他来源|并用|[.]csv\b|[.]xlsx\b/i.test(positive)){
    const bill=plugins.matchBillDirectory({message:raw,root},true);
    if(bill&&!(/支付宝/.test(positive)&&bill.id!=="alipay")&&!(/微信支付/.test(positive)&&bill.id!=="personal_finance")){
      const expenses=expenseRows(positive),month=analysisMonth(positive,expenses);
      // Don't reintroduce disabled detail or summary access via raw files.
      const tools=[bill.prefix+"_summary",bill.prefix+"_transactions"].filter(n=>plugins.isToolAvailable(n));
      if(tools.length===2)tools.push("read_file","list_files");
      return {bill:{...bill,expenses,...(month?{month}:{})},tools};
    }
    // A missing binding must not silently restore unrelated tools, other
    // accounts, or access to the rest of the workspace.
    if(/支付宝|微信支付/.test(positive)&&/目录|文件夹/.test(positive))
      return {tools:[],unavailable:["未匹配到唯一可用的账单目录。请核对账单插件、查询工具和目录配置，不要改查其他来源。"]};
  }
}
