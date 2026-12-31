// Only narrow the capabilities already available to the current turn.
// File excerpts, examples and quotations cannot request a new assignment.
const extended=[
  /^\s*>|\x60{3}|上一(?:轮|次|份)|刚才|上次|同上|沿用|继续之前|工具列表|能力目录|示例(?:指令|任务)|例如[：:]/im,
  /顺便|另外|(?:同时|还需|再|并)(?:帮我)?(?:用|读取|查|搜|看|找|核对|对照)|交叉验证|其他平台|不限于|其他插件|跨源|补查/,
  /记住|更新画像|定时|后台|常驻|订阅|轮询|提醒我|持续跟踪|每(?:天|周|日|月|隔)|自动化|(?:创建|新建|安排|分配|建立|后续|启动|执行)(?:一个|多个)?任务/,
  /日历|收件箱|邮件|邮箱|私信记录|联系人|微信|电报|云盘|附件|网盘|知识库|资料库|笔记|阅读记录|浏览记录|数据源|添加来源/,
  /github|arxiv|pubmed|openreview|youtube|知乎|微博|播客|reddit|v2ex|论文库|摘要库|天气|汇率|行情(?!况)|价格源|地图|公众号|淘宝|京东|脉脉/i,
  /上传|下载|保存到|另存|写入|发给|转发到|发布到|推送到|通知我|通知群|后续跟踪|建个任务|审批后|发消息|发到|创建计划|创建提醒/,
];
const other=(text:string)=>extended.some(pattern=>pattern.test(text));

export function directLookup(raw:string,text:string,url:string|undefined,noFiles:boolean){
  if(other(raw.replace(/(?:不要|请勿|禁止|不得|不)创建任务(?:或监控)?/g,""))||/工作区|读取文件|列表文件|导出|在线(?:文档|演示|表格)|附件|\.(?:docx?|xlsx?|pptx?|md|csv|pdf|txt)\b|\b[a-z]+_[a-z_]+|[^\s]任务[，。]?再|执行计划|按计划|后续再|现有监控|监控历史|跟进任务|独立任务|后续任务|本地文件|辅助工具|参考材料|举例|指令如下|原文如下|原文要求|如何使用|帮我配置|多平台|(?:别|不(?:用|要|能|允许)|不要再|请勿|禁止|不得)(?:用|使用|读|调用|检查|查|访问|探测|巡检|搜|投|检索|打开)/i.test(raw))return;
  // This platform only prepares a handoff. No third-party message, profile
  // mutation, live application or new automation is part of that handoff.
  if(!url&&/\bBOSS(?:直聘)?/i.test(text)&&/简历/.test(text)&&/自动投|代投|批量投|群发投/.test(text)&&
     /(?:不能|不支持|没法|无法)(?:自动|代为|批量)?投/.test(text)&&/自己投|自行投|本人投|手动投/.test(text)&&
     /打招呼|话术/.test(text)&&!/定向链接|职位链接|同时|对比|拉勾|猎聘|投递记录|补充简历|保存|修改简历|重写|编辑简历|简历诊断|飞书|其他渠道|设置|监控|搜网页|公开网络|网页搜索|查找文件|任务|排期/.test(text)){
    return {tools:["boss_search","boss_resume_match","boss_apply_handoff"],jobPlatform:"boss" as const,brief:{kind:"handoff" as const}};
  }
  if(!noFiles||!/(?:不要|禁止|不得|不)写文件/.test(text)||!/(?:不要|禁止|不得|不)创建(?:任务或)?监控/.test(text)||
     !/(?:输出|回复)(?:一份)?\s*Markdown\b/i.test(text)||/还要|另做|另查|顺带|持续运行|跟踪|创建定时|计划任务|提供原文全文|查阅原文|提取正文|使用其他|结合其他/.test(raw))return;
  const hn=/Hacker\s*News|\bHN\b/i.test(text);
  const web=/(?:从|在)(?:公开网络|公开网页|公开互联网)(?:上)?(?:搜索|检索)/.test(text);
  if(url){
    if(hn||web||!/https?:\/\//i.test(text)||!/一次(?:性)?(?:即时)?(?:可用性|网站|站点)?(?:巡检|检查)/.test(text)||
       !/HTTP\s*状态码/i.test(text)||!/延迟/.test(text)||!/证书/.test(text)||
       /搜索|检索|查看网页|查看页面|读正文|快照|其他网址|其他站点|第二个|分别|对比|比较|另一|监控记录|获取原文|原文链接|打开链接|读消息|群聊|查群|查日志|发(?:一条|送)|开发票|\/\//.test(text.replace(/https?:\/\/[^\s，。；]+/ig,"")))return;
    return {tools:["uptime_check"],url,brief:{kind:"probe" as const}};
  }
  if(hn===web||!/只输出|仅输出|仅回复|只回复/.test(text)||/飞书|原文核查|阅读评论|爬取|评论正文|抓取网页|评论区原文|评论内容|核实原文|打开原文|对照原文|网页快照|站点巡检|简历|获取更多来源/.test(text))return;
  if(hn&&/(?:搜索|检索)\s*(?:HN\b|Hacker\s*News)/i.test(text)&&/只引用检索结果|仅依据检索结果/.test(text)&&
     /帖子|讨论/.test(text)&&!/榜单|热门榜|首页|头条|Top\s*Stories|网页|全网|其他网站|打开链接|原文全文/i.test(text))
    return {tools:["hn_search"],brief:{kind:"discussion" as const}};
  if(web&&/简报|动态|公开信息/.test(text)&&/链接/.test(text)&&/来源/.test(text)&&!/专用|特定平台|社交媒体|数据接口|指定插件/.test(text))
    return {tools:["web_fetch"],brief:{kind:"publicWeb" as const}};
}

// The inputs are local tables and the only products are new Office files.
// Use the existing per-application permissions, including export and readback.
// When in doubt keep the ordinary cross-source and multi-output workflow.
export function localOfficeRequest(raw:string,text:string){
  if(other(raw)||/https?:\/\/|公开|联网|网站|外网|数据接口|调用|另(?:交|附|用|外)|其他来源|材料另|读取其他|(?:在线|已有|现有|更新|改动|修改)(?:原有|已有|现有)?(?:的)?(?:原表|原稿|模板)|云空间|文件夹|工作台产物|工作台能力|另行|跨应用|监控|每逢|查看历史|审批|外部数据|实际联系|发通知|监测|提醒|截图|检索|搜索|飞书|日程|公开课|发至|钉钉|RSS|看板|采集|抓取|微信|支付宝|数据连接|查询|导入到已有|追加到|添加到已有|已有(?:的)?在线|工作区外|更新原|\.pdf\b|模板|汇报给|输出到|本地副本|复制到|另写|写到|附送|外部文件|另做|转存|转交|放到|Markdown|\.html?\b|\.jsonl?\b|\b(?:read_file|write_file|office_\w+|docs_\w+|sheets_\w+|slides_\w+)\b/i.test(raw))return false;
  if(!/(?:数据|文件)在工作区|(?:基于|用|使用)工作区(?:的)?(?:数据|文件)|工作区(?:里|中)有/.test(text)||
    !/[\p{L}\d_-]\.csv\b/iu.test(text)||!/在线表格/.test(text)||!/导出/.test(text)||!/\bXLSX\b/i.test(text)||
    !/(?:不要|不得|禁止|不)(?:改|修改|覆盖)(?:任何)?原始/.test(text))return false;
  const intent=text.replace(/(?:禁止|不要|不得|不)(?:对外发送|外发|发送|实际过账|修改原始(?:数据|文件)|改原始\s*CSV)/gi," ");
  return !/保存|发送|外发|投递|联系客户|修改源|建群|补充来源|上网|搜索|上传|抄送|交给|安排|配置|发布|同步|分发|备份|源代码|单独(?:生成|提供|输出|保存)|写(?:文件|一份)|(?:生成|导出|给出|附加|新建|交付)[^，。；\n]{0,30}(?:CSV|TXT|\.md\b|\.tsv\b)|现有文件|新增文件|现有表格|只读分析|不要(?:创建|新建|导出|制作)/i.test(intent);
}
