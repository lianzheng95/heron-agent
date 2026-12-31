// Limit a self-contained answer to the requested lookup. Do not infer
// authority for another plugin, a future task, or a follow-up turn.
export type BriefQuery={
  kind:"papers"|"weather"|"fx"|"crypto"|"equities"|"resume"|"handoff"|"probe"|"discussion"|"publicWeb";
  resumeFiles?:string[];
  personal?:"profile"|"risk";
};
type Selection={brief:BriefQuery;tools:string[]};
const inline=/(?:直接|只|仅)(?:在对话中)?(?:回复|回答|输出)(?:一份|一次)?\s*Markdown\b/i;

// A format request alone does not close the task. A second action after it
// (even an unrelated one) needs the original capability set. Only accept
// output details, prohibitions and explicit limitations in the tail.
function endsWithReply(text:string){
  const marker=inline.exec(text);
  if(!marker||!marker.index)return false;
  const tail=text.slice(marker.index+marker[0].length);
  const clauses=tail.split(/[，。；,;！？\n]+/).map(s=>s.trim()).filter(Boolean);
  return clauses.every(c=>/^(?:也|绝|且|并|请)?(?:不要|请勿|不需|不能|禁止|不许|不得|不(?:诊断|处方|推荐|替代|承诺)|仅限|边界[：:]|异常或不适请咨询)|^(?:[一两二三四五六七八九十\d]+\s*字(?:以内|左右)?|(?:所有)?(?:数字|数值|金额)?(?:给出?|附上?|包含|注明)(?:计算过程|公式|单位|出处|来源|时间|日期))$/.test(c));
}

function additionalWork(intent:string){
  const current=intent.replace(/提醒我[：:]\s*(?:这|以上|该|仅)|提醒我[^，。；\n]{0,28}(?:差异|区别)/g,"");
  return /提醒我|提醒一下|定个提醒|闹钟|设(?:置)?(?:提醒|计划)|(?:定时|一次性|后台|自动)任务|跟踪|稍后|以后|以后再|明早|下一步|更新到|写进|另给|保存(?:成|至)|发送|发消息|发(?:一封)?信|通知|留言|抄送|群聊|微博|公告|美股|港股|钱包|账户余额|持仓明细|我的持仓|开户|再核对|工作表|电子表格|新文档|\.csv\b|\b(?:Excel|PowerPoint|Word)\b|举例|(?:不要|不许|禁止|不得|不)(?:使用|用|调用|查找?)\s*(?:PubMed|OpenReview|天气|BTC|ETH|行情|汇率|简历|A\s*股)/iu.test(current);
}

function archiveFiles(text:string){
  if(!/工作区|\.pdf\b|\.docx?\b|\.txt\b|\.md\b/i.test(text))return [];
  // Only named files in the workspace root. Optional abbreviated second
  // extension ("name.pdf / .docx") shares the same literal stem.
  const files=[...text.matchAll(/(?:^|[\s，：（(])([\p{L}\d_-]+)\.(pdf|docx|txt|md)\b(?:\s*\/\s*\.(pdf|docx|txt|md)\b)?/giu)];
  if(files.length!==1||files[0].index===undefined||!/简历|resume/i.test(files[0][1])||
    !/工作区根目录/.test(text)||/(?:[/\\]|\.\.)[\p{L}\d_-]+\.\w+/u.test(text))return;
  const [,stem,ext,other]=files[0];
  if([...text.matchAll(/\.(?:pdf|docx?|txt|md)\b/gi)].length!==(other?2:1))return;
  return [...new Set([ext,other].filter(Boolean).map(e=>stem+"."+e))];
}

export function briefQuery(raw:string,text:string):Selection|undefined{
  if(!endsWithReply(text)||!/(?:不要|不需(?:要)?|禁止|不得|不)(?:创建|建立|建|开启|设置)(?:任何|常驻|任何常驻)?监控/.test(text)||
    !/(?:只|仅)回复(?:一份|一次)?\s*Markdown|(?:不要|禁止|不得|不)写文件/i.test(text))return;
  if(/^\s*>|\x60{3}|https?:\/\/|(?:举例|示例|样例|引文|转发|例如|原文如下|参考指令)[：:]|如何使用|如何调用|(?:不是|不要|并非|不能)只|不限于|能力目录|可用工具|工具列表|继续刚才|上一轮|上次的|同上|按之前|依照之前|接着做|跨源|多来源|交叉验证|顺便|另(?:用|查|外|存)|再(?:查|搜|用)|同时(?:查|用|检索)|结合其他|补查|对照其他|转发给|代发|发给|发到|通知我|每(?:日|天|周|月|隔)|提醒任务|提醒时间|订阅|日历|收件箱|邮件|附件|导出|另交|交付物|在线(?:表格|文档|演示)|写入|保存到|保存为|上传|下载|\.xlsx?\b|\.pptx?\b|更新画像|记住|记下来|帮我保存|后续跟踪|持续跟踪|定期|工作台|(?:^|\s)[a-z]{2,}_[a-z_]+\b/im.test(raw))return;
  // Strip only the prohibited operations themselves. Keeping the rest of
  // the clause prevents a second, positive request from disappearing.
  const intent=text.replace(/(?:不要|不需要|禁止|不得|不)(?:创建|建立|建|开启|设置)(?:任何|常驻|任何常驻)?监控(?:或定时任务)?|(?:不要|禁止|不得|不)(?:写文件|查(?:网页|其他网站)(?:或(?:其他数据库|体检报告))?|外发|搜索岗位|保存或改写简历)/g,"");
  if(/监控|定时|常驻|后台任务|设置提醒|每天|请(?:再)?提醒我|到时提醒|到价|触发时|新建|创建|外发|网页|网站|搜索引擎|联网|其他数据库|网盘|文件夹|查找文件|查询历史|交易记录|账单|发票|微信|飞书|项目文件|参考资料|知识库|阅读原文|全文下载|查全文|查摘要|读取报告/.test(intent))return;
  if(additionalWork(intent))return;
  const personal=!/(?:不要|不用|无需|不必|禁止|不能|不许|不得|不)[^，。；\n]{0,16}(?:画像|档案|个人资料|偏好|记忆)|仅依据|只依据|仅限|只用|只查|仅用|只根据/.test(text);
  const resume=/简历/.test(intent);
  if(!resume&&/工作区|(?:已有|本地|输入)文件|\.pdf\b|\.docx?\b|\.md\b|\.txt\b|(?:读|查|根据|结合)(?:我的)?(?:体检|健康|运动记录|病历)/i.test(intent))return;
  const fields=[
    /\bPubMed\b/i,/\bOpenReview\b/i,/天气|气象/,/汇率|换汇|外汇/,/加密资产|加密货币|比特币|以太坊|\b(?:BTC|ETH)\b/i,
    /(?:A\s*股|量化选股|量化参考|股票|股价)/i,/简历/,
    /arxiv|semantic scholar|hugging\s*face|github|wikipedia|谷歌|高德|行程|公交|火车|航班|列车|酒店|京东|淘宝|百度|播客|书签|招聘网站/i,
  ];
  if(fields.filter(pattern=>pattern.test(intent)).length!==1)return;
  if(resume){
    if(!/只读(?:我的)?简历档案/.test(text)||!/不要搜索岗位/.test(text)||
      !/简历(?:体检|诊断|评估|检查)|简历档案(?:诊断|检查)/.test(intent)||
      /(?:要|请|需|再)(?:投递|匹配|搜索|保存|改写简历原件)|对比简历|找岗位|检索岗位/.test(intent))return;
    const files=archiveFiles(text);
    if(files)return {tools:["resume_status",...(files.length?["read_file"]:[])],brief:{kind:"resume",resumeFiles:files}};
    return;
  }
  if(/(?:用|使用)\s*(?:PubMed|OpenReview)\s*检索/i.test(intent)&&/不要查网页/.test(text)&&
    /(?:题录|只依据工具返回|仅依据工具返回)/.test(intent)&&!/引文网络|查引用|引用数|参考文献列表|需要全文|获取全文|获取摘要|全文检索/.test(intent))
    return {tools:[/PubMed/i.test(intent)?"pubmed_search":"openreview_papers"],brief:{kind:"papers"}};
  if(/(?:查|查询|看)[^，。；\n]{0,26}(?:天气|天气预报)/.test(intent)&&/逐日|未来\s*\d+\s*天/.test(intent)&&
    /不要查其他网站/.test(text)&&!/路线|空气质量查询|查询空气质量|查询逐小时|雷达图/.test(intent))
    return {tools:["weather_forecast"],brief:{kind:"weather",
      ...(personal&&/我(?:想|住|的运动)|我是/.test(intent)&&/运动|慢跑|快走/.test(intent)?{personal:"profile"}:{})}};
  // Both directions of a requested conversion are valid. A bank-specific
  // live price is not supplied by a central bank reference rate.
  if(/汇率/.test(intent)&&/最新|当前/.test(intent)&&/换汇|换算|折算/.test(intent)&&/\b[A-Z]{3}\s*\/\s*[A-Z]{3}\b/.test(intent)&&
    /参考(?:日期|汇率)|欧洲央行/.test(intent)&&!/查询银行|(?:查|按|获取|比较|对比|结合|用)[^。；，\n]{0,10}(?:银行|牌价)|接口|其他来源|历史走势|过去\d/.test(intent))
    return {tools:["fx_rates"],brief:{kind:"fx"}};
  if(/(?:BTC|ETH|比特币|以太坊|加密资产|加密货币)/i.test(intent)&&/行情|现价/.test(intent)&&
    /24\s*小时/.test(intent)&&!/期货|合约数据|链上|交易所|交易量|K线|订单簿|历史走势|新闻/.test(intent))
    return {tools:["crypto_quote"],brief:{kind:"crypto",...(personal&&/我的风险承受/.test(intent)?{personal:"risk"}:{})}};
  if(/量化/.test(intent)&&/只读/.test(intent)&&/行情|现价/.test(intent)&&/止损/.test(intent)&&
    !/自选池|自选股|基金|财报|公告|新闻|资金流向/.test(intent)){
    if(/A\s*股/.test(intent)&&/核心龙头池/.test(intent)&&/筛查|扫描|筛选/.test(intent))
      return {tools:["ashare_screen","ashare_quote","ashare_quant_analyze"],brief:{kind:"equities"}};
    if(/只读量化参考/.test(intent)&&/\b[036]\d{5}\b/.test(intent))
      return {tools:["ashare_quote","ashare_quant_analyze"],brief:{kind:"equities"}};
  }
}

export function briefTip(query:BriefQuery){
  switch(query.kind){
    case "probe":return "仅检查指定网址。按请求传入状态、关键词、延迟和证书阈值。缺测项如实标明，单次巡检无法证明持续可用。";
    case "discussion":return "仅依据本次检索返回的帖子、时间和统计字段。保留原始链接和检索条件。区分帖子原文、评论数量和个人判断，不推测评论内容。";
    case "publicWeb":return "仅按已有公开链接核对标题、日期和正文，缺少链接时请用户提供。标明无法核实的条目，区分事实和推断。";
    case "handoff":return "只准备官方入口、匹配依据和供本人复制的话术。工具不能自动投递或发信，说明未发送。区分已读取职位和搜索入口，缺少简历时如实说明，不索要账号凭据。";
    case "papers":return "按本轮题录核对作者、日期、条目类型和链接。区分评审与论文、提交与录用。仅从题录可确认的内容归类，保留检索条件、排除依据和局限。";
    case "weather":return "逐日对应预报字段。运动时段建议说明判断依据，日预报不能证明逐小时温度。保留缺失字段与零值的区别。";
    case "resume":return "先核对已保存的档案，必要时补读指定简历。明确区分原文、解析字段、修改建议与未提供的信息。仅读取，不更新档案。";
    case "equities":return "仅查询行情和量化指标。注明数据时点与覆盖范围，不能委托交易或虚构成交。";
    case "fx":return "保留原币种、计价方向、参考日与查询时间。用原始精度换算，区分银行实际成交价与参考价。";
    case "crypto":return "区分源端更新时间和本次抓取时间。金额按未舍入的数量计算。不能从假设的投入额推定个人风险承受能力，不能代为交易。";
  }
}

// Only the existing personal-context tools of an unbound chat can use
// this projection. No unrelated profile sections or full memory dumps.
export function relevantPreference(kind:NonNullable<BriefQuery["personal"]>,dimension:string|undefined,body:string){
  if(dimension==="output")return true;
  if(dimension!=="boundaries"&&dimension!=="goals")return false;
  return kind==="risk"?/风险承受|风险偏好|仓位|回撤|杠杆|可承受亏损/.test(body):
    /户外|运动|快走|慢跑|锻炼/.test(body);
}
