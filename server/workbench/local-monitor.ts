import type {Source,SourceType} from "../types.js";

// A closed, local monitor based on existing sources. These are upper
// bounds only. All tools still need a live plugin and workbench grant.
const readers = {
  ashare:["ashare_quote","ashare_quant_analyze","ashare_screen"],
  finance_fx:["fx_rates","crypto_quote"],
  personal_finance:["finance_transactions","finance_summary"],
  alipay:["alipay_transactions","alipay_summary"],
  jobs_feed:["jobs_public_search","jobs_resume_match"],
  boss:["boss_search","boss_resume_match"],
  maimai:["maimai_search","maimai_resume_match"],
} satisfies Partial<Record<SourceType,string[]>>;
type Feed = keyof typeof readers;
export interface LocalMonitor {
  types:SourceType[];
  names:string[];
  readers:string[];
  tools:string[];
  foreground:string[];
  checkSchedule:boolean;
}

function sourceNames(text:string){
  const listed=text.match(/(?:来源|职位源)\s*(?:——([^—。\n]+)——|[（(]([^()（）\n]+)[）)]|「([^」\n]+)」)/);
  const value=listed?.[1]??listed?.[2]??listed?.[3];
  if(!value||(!listed?.[3]&&!/[、,，]/.test(value)))return [];
  return (listed?.[3]?[value]:value.split(/[、,，]/)).map(n=>n.trim()).filter(Boolean);
}

export function localMonitor(instruction:string):LocalMonitor|undefined {
  const raw=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|"[^"\n]*"|‘[^’\n]*’|'[^'\n]*'/gm," ");
  const text=raw.replace(/「[^」\n]*」/g," ");
  if(!/(?:创建|新建|建立|开启|开)(?:一?个)?常驻|创建(?:一个)?(?:监控|关注任务)/.test(text)||
    !/(?:已[经]?[^。；\n]{0,14}(?:配好|配成|建好|预置|配置)|现有来源|已有来源|预置来源)/.test(text)||
    !/(?:只|仅)(?:允许使用|使用|开|允许|用)[^，。；\n]{0,30}(?:和|与|、|及)站内(?:通知|提醒)/.test(text))return;
  // Leave multi-purpose turns and examples on their normal permission path.
  const example=/示例|举例|例如[：:]|原文如下|(?:如何|怎么)[^。；，\n]{0,24}(?:创建|开启|设置)/;
  const negated=/(?:不要|不必|不用|不需要|禁止|别|不)(?:再)?(?:创建|开启|开|新建|建立)(?:一个)?(?:监控|常驻|关注任务)/;
  const mixed=/另建|顺便|另外帮|还要查|其他来源|同时查|全网|审批后|批准后|确认后发送|发给|发到|飞书|Webhook|邮件|日历|RSS|淘宝|京东|在线(?:表格|文档|演示)/i;
  const manage=/(?:创建|添加|新建|新增|修改|更新)(?:一个|新的?)?来源|(?:创建|新建|安排|修改|取消|暂停)[^，。；\n]{0,16}(?:计划|定时)/;
  const backgroundWrite=/(?:监控|后台|每次)[^，。；\n]{0,16}(?:写入|落盘|另存|保存到)/;
  if([example,negated,mixed,manage,backgroundWrite].some(re=>re.test(text)))return;
  const stocks=/A\s*股/i.test(text);
  const fx=/汇率|外汇|加密行情/.test(text);
  const bills=/账单/.test(text);
  const jobs=/职位|岗位|盯岗/.test(text);
  if([stocks,fx,bills,jobs].filter(Boolean).length!==1)return;
  const types:Feed[]=[];
  const foreground:string[]=[];
  const extra:string[]=["notify_user"];
  const files=["list_files","read_file"];
  const checkSchedule=/核验|核对|检查|查看/.test(text)&&/计划/.test(text);
  if(/计划|定时/.test(text)&&(!checkSchedule||!jobs))return;
  if(jobs){
    if(!/(?:只|仅)(?:允许使用|使用|用|允许)[^，。；\n]{0,24}匹配[^，。；\n]{0,12}站内/.test(text))return;
    if(/公开(?:职位|岗位|源)/.test(text))types.push("jobs_feed");
    if(/BOSS/i.test(text))types.push("boss");
    if(/脉脉/.test(text))types.push("maimai");
    extra.push("resume_status");
    if(/(?:读取|解析|导入)[^，。；\n]{0,12}简历/.test(text))foreground.push(...files);
    if(/(?:保存到|录入|更新|存入)(?:我的)?简历(?:档案)?/.test(text))foreground.push("resume_save");
    if(/(?:写|生成|保存|初始化)[^，。；\n]{0,32}(?:简报|文件|\.md\b|\.json\b)/i.test(text)&&
       /\.(?:md|txt|json|csv)\b/i.test(text))foreground.push(...files,"write_file");
  }else{
    if(!/只读[^，。；\n]{0,24}站内/.test(text)||/写入到|保存到|导出|生成文件|另存为/.test(text))return;
    if(stocks)types.push("ashare");
    if(fx)types.push("finance_fx");
    if(bills){
      if(/微信支付|微信账单/.test(text))types.push("personal_finance");
      if(/支付宝/.test(text))types.push("alipay");
      if(/工作区|账单目录/.test(text))extra.push(...files);
    }
  }
  if(!types.length)return;
  const queries=types.flatMap(type=>readers[type]);
  return {types,names:sourceNames(raw),readers:queries,tools:[...queries,...extra],foreground:[...new Set(foreground)],checkSchedule};
}

export function monitorSourceAllowed(plan:LocalMonitor,source:Source){
  return plan.types.includes(source.type)&&(!plan.names.length||plan.names.includes(source.name.trim()));
}

export function monitorReaders(plan:LocalMonitor,sources:Source[]){
  return sources.map(s=>readers[s.type as Feed].filter(name=>plan.readers.includes(name)));
}
