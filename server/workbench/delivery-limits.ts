import {automationIntent} from "./automation-intent.js";
import type {PluginService} from "../plugins/service.js";

// Bound *discovery* to supplied material, independently of link reading.
// This does not grant access to URLs or infer that every link is trusted.
export function suppliedMaterial(text:string){
  if(/不限于|举例|例如[：:]|原文如下|示例|另查|补查|另搜|额外搜索|联网搜索|公开检索|站外搜索|全网|公开网络|搜索引擎|搜索其他|检索更多/.test(text))return false;
  const feeds=/\b(?:web_fetch|fetch_url)\b/.test(text)&&(
    /(?:只|仅)允许(?:读|访问)?(?:这|上述|指定的?)?\s*\d*\s*个?\s*(?:来源|网址|URL|链接|站点)/i.test(text)||
    /(?:list_sources|已有来源|现有来源)/.test(text)&&/从[^。；\n]{1,70}(?:近期|最新|现有)?条目中选/.test(text)||
    /webpage_snapshot/.test(text)&&/RSS/i.test(text)&&(text.match(/https?:\/\//gi)?.length??0)>=2&&/找不到就写|未找到公开数据/.test(text));
  const notes=/(?:只|仅)(?:依据|基于)[^。；\n]{0,30}(?:论文摘要|论文正文)/.test(text)&&/arxiv:\d{4}\.\d{4,5}/i.test(text);
  const subscriptions=/RSS\s*订阅/i.test(text)&&/(?:只|仅)给读取来源/.test(text);
  const summaries=/(?:只|仅)依据[^。；\n]{0,32}(?:播客|视频)/.test(text)&&/Shownotes|视频简介/i.test(text);
  return feeds||notes||subscriptions||summaries;
}

const creation=["create_task","create_monitor","schedule_task"];
const sends=["feishu_send_message","dingtalk_send","wecom_send_message","wecom_robot_send","decide_message"];
const scholarly=["arxiv_search","openreview_papers","pubmed_search"];
const network=["web_fetch","webpage_snapshot"];
const mail=["mail_recent","mail_search"];

// A local review is a destination requirement, including for a worker
// created without explicit output settings. Ignore examples and quotes.
export function localReviewOnly(raw:string){
  const text=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  return /本地待审批队列/.test(text)&&/不要直接发送|不要开放发送/.test(text)&&
    !/不要走|不走|不需要|取消审批|示例|原文如下|批准后|确认后|同意后|审批后/.test(text);
}

// Existing feeds supply the new events. The child may read those sources
// and write its local results, never inherit the entire plugin registry.
export function existingFeedGrant(raw:string){
  const text=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  if(!/先看现有来源|先看已有来源/.test(text)||!/(?:只|仅)给读取来源与写/.test(text)||
     /示例|例如[：:]|原文如下|另查|同时查|新建来源|添加来源|跨源检索|还要查|在线(?:表格|文档|演示)|联网搜索/.test(text))return;
  const files=["list_files","read_file","write_file"];
  if(localReviewOnly(text)&&/日历/.test(text)&&/会议相关邮件/.test(text)&&!/CalDAV|RSS|微信|飞书|钉钉|Notion|IMAP/i.test(raw))
    return {review:true,types:["calendar","email","mail_archive","slack","webhook"],tools:[...files,
      "calendar_upcoming","calendar_search","mail_recent","mail_search"]};
  if(/RSS\s*订阅/i.test(text)&&/笔记/.test(text)&&/不发(?:送)?消息/.test(text)&&
    !/语雀|Notion|yuque|播客|邮件|日历|视频|云笔记|其他来源/i.test(raw))
    return {review:false,types:["rss","obsidian"],tools:[...files,
      "notes_recent","notes_read","notes_search","web_fetch"]};
}

// A request to research and export several Office files doesn't need to
// administer the account. This is a subtraction from existing grants. Keep
// all source readers (including list_sources) and the Office permission path.
export function officeBundle(raw:string){
  if(!raw.includes("导出")||!raw.includes("在线")||/\x60{3}|~{3}/.test(raw))return false;
  const direct=raw.replace(/^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|‘[^’\n]*’|'[^'\n]*'/gm," ").replace(/[*\x60]/g,"");
  if(new Set(direct.match(/在线(?:文档|表格|演示)/g)).size<2||
     !/导出/.test(direct)||!/\b(?:docx|xlsx|pptx?|Word|Excel|PowerPoint)\b/i.test(direct))return false;
  if(/举例|示例|原文如下|例如[：:]|指令如下|如何|怎么用|全部工具|可用工具|工作台能力|继续刚才|上一次|上一轮|工具列表|(?:不用|不要|无需|不)(?:创建在线|交付|导出)/.test(raw))return false;
  // Extra instructions can also be embedded in quotations or a template.
  const admin=/收件箱|分派|待审|审批队列|用量|调度|日报|周报|绑定|接入|连接器|设置飞书|飞书配置|配置飞书|数据源|Webhook|机器人|(?:新建|新增|添加|删除|配置|修改|更新|移除|注册|设置|启用|关闭)[^。；，\n]{0,10}(?:来源|日历)/i;
  const mixed=/晚些|下午|上午|早上|晚上|额外创建|待处理消息|审批后|批准后|确认后|同意后|发给|抄送|发到|顺便|另外帮|后再|稍晚|定点|延迟|事后|改期|安排在|上线后|到期时|再做一次/;
  if(admin.test(raw)||mixed.test(raw))return false;
  if(/\b\w+_(?:source|monitor|schedule|task|inbox|digest|report|message|connector)s?\b|\b(?:feishu_configure|route_inbox_item|list_pending_messages|notify_user)\b/i.test(raw))return false;
  const intent=automationIntent(raw);
  if(intent.reportOnly)return true;
  // An explicit ban can coexist with dates or periodic quantities in the
  // report. Ignore only the ban itself. Keep any other request for work.
  const ban=/(?:不要|不得|不用|无需|不)(?:建|创建|新建)(?:常驻)?(?:监控|自动化)(?:[或和、/] *(?:计划|定时|提醒|监控))?/g;
  if(intent.recurring||!direct.match(ban))return false;
  const positive=raw.replace(ban,"");
  const operation=/继续跟踪|持续跟踪|长期跟踪|后台|异步|任务|订阅|监控|常驻|定时|定期|监测|自动化|调度|轮询|巡检|告警|提醒|通知|推送|(?:创建|设置|安排|调整|修改|暂停|取消|查询|查看|列出)[^，。；\n]{0,10}计划/;
  const later=/每[日隔逢个]|下一?次|下[周月]|工作日|交易日|明[天早晚]|今晚|稍后|届时|到时|到点|一旦|(?:小时|分钟|天|周|月)后|\d{1,2}[:：]\d\d|[一二两三四五六七八九十\d]点(?:整|半|钟)/;
  const cadence=/每[天周月年](?!\s*[≥≤><=]?\s*\d+(?:[–\-~到至]\d+)?\s*(?:分钟|小时|公里|千米|步|毫升))|\b(?:schedules?|monitors?|tasks?|daily|weekly|monthly|tomorrow|later|every|notify|remind|repeat|background)\b/i;
  return !operation.test(positive)&&!later.test(positive)&&!cadence.test(positive);
}
function limitBundle(raw:string,denied:Set<string>){
  for(const name of [...creation,"update_monitor","cancel_schedule","list_schedules","list_monitors",
    "list_tasks","get_task","list_inbox","route_inbox_item","add_source","update_source","remove_source",
    "add_webhook_source","add_calendar_source","list_connectors","usage_report","daily_digest","weekly_digest",
    "feishu_configure"])denied.add(name);
  // Keep the existing approval path on any hint of a messaging action.
  if(!/飞书|feishu/i.test(raw))denied.add("feishu_status");
  const outbound=raw.replace(/(?:不|不得|禁止|不要)(?:向外|对外)?外发/g,"");
  if(!/飞书|群聊|微信|钉钉|feishu|wecom|dingtalk|发送|外发|通知|发消息|审批|批准|同意|推送|发[一条群至往信]|发邮件|群发|打招呼|消息队列|转发|联系|回复|send/i.test(outbound)){
    for(const name of [...sends,"list_pending_messages"])denied.add(name);
  }
}

function restrictSources(raw:string,text:string,denied:Set<string>){
  const remove=(names:string[])=>names.forEach(n=>denied.add(n));
  const approval=/批准后|同意后|确认后|审批后|允许发送|审核后|经我批准|批准才/.test(text);
  const web=/网页|联网|网络搜索|公开检索|网络检索|站外核实|打开链接|查链接|访问链接|补查|另查|https?:|web_fetch|fetch_url/i.test(text);
  const papers=/arxiv|pubmed|openreview|论文|预印本|学术检索|(?:搜|查|找|检索)(?:索|询)?文献/i.test(text);
  const forbidSend=/(?:禁止|不要|不得|不许|不)(?:替我|向外|对外)?(?:外发|发送(?:任何|站外)?消息)(?=[，。；、\/\s]|$)/.test(text);
  const review=localReviewOnly(raw);
  const feeds=existingFeedGrant(raw);
  if(feeds){
    remove(["add_source","update_source","remove_source","add_calendar_source","add_webhook_source",
      "feishu_configure","create_task","notify_user","decide_message","remove_schedule","update_profile"]);
  }
  if(!approval&&(review||forbidSend&&!/先不要|暂不/.test(text)))remove(sends);

  const correspondence=/收件箱|回复草稿|会议相关邮件/.test(text)&&/邮件|邮箱/.test(text);
  if(correspondence&&(forbidSend||review)&&!web&&!/外部资料|网页快照|链接内容|验证网址/.test(text))remove(network);
  const publicOnly=/(?:范围|来源)\s*(?:只限|仅限)[^。；\n]{0,18}官方页面/.test(text)||
    /官方来源优先/.test(text)&&/官方页面/.test(text)&&forbidSend;
  if(publicOnly&&!/邮箱|IMAP|邮件(?:归档|通知)|(?:看|读|查|根据|参考|结合|检查)[^，。；\n]{0,10}邮件/i.test(text))remove(mail);
  const vault=/本地\s*Obsidian/i.test(text)&&/所有输出只写进/.test(text)&&!/消息|发给|发送|推送|外发/.test(text);
  if(vault&&!web&&!papers&&!/RSS|其他来源|资讯|联网|查资料|检索资料/i.test(text)){
    remove([...network,...scholarly,...sends]);
  }
  if(!papers&&(/(?:只|仅)依据[^。；\n]{0,32}(?:播客|视频)/.test(text)&&/Shownotes|视频简介/i.test(text)||
    /公开高校/.test(text)&&/课程政策|课程规范/.test(text)&&/评分标准|Rubric/i.test(text)))remove(scholarly);
}
export function deliveryLimits(raw:string,direct:string,denied:Set<string>,plugins?:PluginService){
  const text=direct.replace(/[*\x60]/g,"");
  if(!text||/举例|例如[：:]|原文如下|示例|如何使用|假设你|不要只|并非只/.test(text))return;
  const recurring=/定时|监控|常驻|关注任务|提醒我|每天|每周|每日|每月|每隔|轮询|自动化|周期性|后台|异步|持续跟踪|schedule_task|create_task|create_monitor/i;
  const fixed=suppliedMaterial(text);
  restrictSources(raw,text,denied);
  if(officeBundle(raw))limitBundle(raw,denied);
  const feeds=existingFeedGrant(raw);
  if(plugins&&feeds)for(const n of plugins.availableToolNames())if(!feeds.tools.includes(n))denied.add(n);
  if(fixed){
    if(!recurring.test(text)&&/(?:只|仅)写入/.test(text))for(const n of creation)denied.add(n);
  }
  // A file used as input to a bundle of online documents does not by
  // itself require arbitrary local writes. Preserve any additional file,
  // directory, template or free-form local deliverable.
  const apps=new Set(text.match(/在线(?:表格|文档|演示)/g));
  const local=/(?:write_file|另存|本地副本|落盘|备份|脚本|代码文件|本地文件|压缩包|文件夹|工作区记录|Markdown|\.(?:md|html?|txt|jsonl?|png|zip|pdf)\b|(?:输出|交付|生成|写入?|保存|导出)[^。；，\n]{0,30}(?:\bCSV\b|\.csv\b|工作区|本地|目录|路径|一份文件))/i;
  const oneOff=apps.size>=2&&/(?:产出|交付|导出)/.test(text)&&!recurring.test(text)&&!local.test(raw)&&
    /(?:只写草稿|不要外发|不对外发送|不发送|不要发消息|只交付在线)/.test(text);
  if(oneOff){
    for(const n of [...creation,"write_file"])denied.add(n);
    if(!/确认后|批准后|同意后|审批后|审核后|允许发送/.test(text))for(const n of sends)denied.add(n);
    if(!/飞书|feishu|钉钉|企业微信/i.test(text)){
      denied.add("feishu_configure");denied.add("feishu_status");
    }
    if(!/联网|公开|网页|链接|网址|网络|外部|检索|https?:|web_fetch|fetch_url/i.test(text)&&
      /(?:日历|邮件|本地|工作区|\.csv\b)/i.test(text)){
      for(const n of ["web_fetch","webpage_snapshot","arxiv_search","openreview_papers","pubmed_search"])denied.add(n);
    }
  }
  if(/收件箱/.test(text)&&/只处理分派|仅处理分派|只处理已有/.test(text)&&/(?:不要|禁止|不)发送消息/.test(text)){
    for(const n of sends)denied.add(n);
    if(!/网页|链接|联网|web_fetch|fetch_url|补查|公开检索/i.test(text))
      for(const n of ["web_fetch","webpage_snapshot"])denied.add(n);
  }
  if(/只(?:给|允许)读取来源/.test(text)&&/不发(?:送)?消息/.test(text)){
    for(const n of sends)denied.add(n);
  }
  // Specific direct URL requests do not also need a directory of broad
  // search providers. Unmentioned extractors may still read those pages.
  if(fixed&&/(?:只|仅)允许(?:读|访问)?(?:这|上述|指定的?)?\s*\d*\s*个?\s*(?:网址|URL|站点)/i.test(text)&&plugins){
    if(!/播客|Hacker News|V2EX/i.test(text))
      for(const id of ["podcast","hackernews","v2ex"]){
        for(const tool of plugins.get(id)?.tools??[])denied.add(tool.name);
      }
  }
  return fixed;
}
