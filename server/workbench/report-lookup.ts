import type {SourceType,Source} from "../types.js";
import type {PluginService} from "../plugins/service.js";
import type {SourceScope} from "./source-scope.js";
import {bindShow,showKey,type ShowRequest} from "./reading-scope.js";

// A report sourced from one explicitly requested service may still need
// that service's own subscription or reminder settings. Never turn those
// status reads into authority to edit the source or the recurring job.
export interface ReportLookup {
  type: SourceType;
  tools: string[];
  reminder?: boolean;
  subscription?: ShowRequest;
}

const lookups:[SourceType,string[],RegExp][]=[
  ["weather",["weather_forecast"],/天气工具|天气插件|weather_forecast/i],
  ["rail12306",["rail_train_search"],/12306\s*(?:余票|查询)(?:工具|插件|接口)|rail_train_search/i],
  ["amap",["amap_geocode","amap_route","amap_search_poi"],/用高德(?:地图|插件)|以高德返回为准|amap_(?:route|search_poi)/i],
  ["flight_hotel",["travel_search_links","travel_price_feed_status"],/机票插件|旅行插件|travel_search_links/i],
  ["dianping",["dianping_search_links"],/大众点评插件|dianping_search_links/i],
  ["arxiv",["arxiv_search"],/(?:请|只|仅|帮我)?(?:用|使用)\s*arXiv\b|\barxiv_search\b/i],
  ["hackernews",["hn_search","hn_top_stories"],/(?:用|使用)\s*(?:HN|Hacker News)\s*(?:搜索|检索)|\bhn_search\b/i],
  ["podcast",["podcast_episodes"],/用播客订阅数据|用播客插件/],
];

export function reportLookup(text:string,positive:string,plugins?:PluginService):SourceScope|undefined{
  if(!plugins||/多来源|跨源|其他来源|其它来源|额外|另外|并且用|另用|也用|再用|结合(?:高德|天气|地图|铁路|机票|新闻|播客|论文)|同时(?:还|用)|还需|借助|分别用|多平台|交叉核|对比其他|对照其他|联网|附上原文全文|补查|另查|再查|并查|顺便|还要|同时查|结合其他|邮件|日历|微信|附件|知识库|本地文件|原始数据|继续上次|继续刚才|网页版|外部资料|网页搜索|还有(?:别的|其他|其它)(?:数据|来源|插件)|示例[：:]|举例[：:]|如何使用|如何调用|引用[：:]|转发内容|从工作区|读取文件|只允许调用|仅允许调用|工具仅限|https?:\/\/|web_fetch|fetch_url/i.test(positive))return;
  if(/(?:(?:只允许|仅允许|仅可|只能)(?:调用|使用)|原文如下|样例|以下是示例|假设[^。；\n]{0,10}使用|不限于|不要只|不只用|并非只|不要用[^。；\n]{0,10}插件)/.test(text))return;
  const paths=[...positive.matchAll(/(?:保存到|保存至|写入|输出到)\s*工作区(?:文件)?\s*([\p{L}\d_./-]+\.md)\b/giu)];
  if(paths.length!==1||(positive.match(/\.(?:md|txt|csv|docx|xlsx|pptx|json|pdf|html)\b/gi)??[]).length!==1)return;
  const output=paths[0][1];
  if(output.split("/").some(p=>!p||p.startsWith(".")||p.endsWith(".")))return;
  // Describing an existing timer is a read. A request to start, adjust
  // or cancel a timer still needs the normal control plane.
  const timer=/已(?:经)?(?:在[^。；\n]{0,16})?配(?:置|好)?了/.test(positive)&&/提醒/.test(positive);
  if(/监控|常驻|持续跟|后台|定期|外发|发送|发给|提醒我|通知我|提醒一次|定时|自动化|推送|任务列表|取消提醒|(?:建|设|改|开|停|添加|新增|安排|调整)[^。；，\n]{0,12}提醒|在线(?:文档|表格|演示)|创建文件夹|导出|另存|记住我的|至少两个来源/.test(positive)||
    (!timer&&/每天|每日|每周|每隔|每月/.test(positive)))return;
  const candidates=lookups.filter(([, ,re])=>re.test(positive));
  if(candidates.length!==1)return;
  const [type,tools]=candidates[0];
  if(/(?:再|并|另外|也|请|还|和|及|同时|然后|分别|帮我)(?:用|查|看|查询|使用|检索|搜索|找)[^，。；\n]{0,16}(?:天气预报|高铁票|地图路线|机票价格|GitHub|Reddit|PubMed|Google|OpenReview|维基百科|新闻网站)/i.test(positive))return;
  if(!tools.some(n=>plugins.findTool(n)))return;
  if(type==="arxiv"&&(!/摘要/.test(positive)||/全文|PDF|引用次数|GitHub|OpenReview|Semantic Scholar|PubMed|附录/i.test(positive)))return;
  if(type==="hackernews"&&(!/HN|Hacker News/i.test(positive)||/抓取原文|查看原文|打开外链|获取评论/.test(positive)))return;
  if(type==="flight_hotel"&&!/查询链接|搜索链接|链接入口/.test(positive))return;
  if(type==="dianping"&&!/搜索入口|搜索直达链接|搜索链接/.test(positive))return;
  const report:ReportLookup={type,tools,reminder:timer};
  let podcast;
  if(type==="podcast"){
    const spec=/订阅了\s*([^，。；\n]{2,80}?)\s*的播客/.exec(positive);
    const count=Number(/(?:最近|最新)\s*(\d{1,2})\s*集/.exec(positive)?.[1]);
    if(!spec||!count||count>30||!/shownotes|节目笔记/i.test(positive)||/另一|多档|两档/.test(positive))return;
    report.subscription={title:showKey(spec[1]),count,allowLabel:true};
    podcast=bindShow(report.subscription,plugins.store.listSources());
  }
  return {report,output,podcast,tools:[...tools,"read_file","list_files","write_file"],
    ...(report.subscription&&!podcast?{unavailable:["不能确定唯一订阅。请先确认节目名称与来源，无法读取时停止生成报告。"]}:{})};
}

export function reportSource(report:ReportLookup,source:Source,plugins:PluginService){
  if(source.type!==report.type||!plugins.sourceEnabled(source.type))return false;
  if(!report.tools.some(n=>plugins.isToolAvailable(n)))return false;
  if(report.subscription)return bindShow(report.subscription,plugins.store.listSources())?.sourceId===source.id;
  return true;
}
