import {singlePaperIssue} from "./single-query.js";

// Scheduling intent controls the contract's review level. A separate,
// more conservative test limits automation tools on immediate reports.
// Neither classification can create a task or expand an existing grant.
const cadence=/每天|每日|每周|每隔|持续监控|常驻|定时/;
const action=/(?:每天|每日|每周|每隔|每月|工作日|交易日|定时|定期)[^，。；、\n]{0,20}(?:\d{1,2}[：:]\d{2}|定时|执行|运行|自动|触发|检查|查询|读取|跟踪|推荐|收集|发给|汇编|推送|发送|汇总|提醒|通知|整理|发布|生成|更新|写入|给我|汇报|监控|巡检)/;
const automation=/常驻|持续(?:跟踪|监控|追踪|关注|盯)|长期跟踪|定时(?:计划|任务)|(?:建立|安排|开启|创建|设置|新建)[^，。；\n]{0,16}(?:定时|监控|周期任务|日[报更]计划|每天|每日|每周|每月|每隔)|\b(?:schedule_task|create_monitor)\b/i;
const operations=/create_task|schedule_task|create_monitor|update_monitor|预约|后台|异步|日程|周期|日更|自动|任务|计划任务|常驻|监控|监测|巡检|订阅|提醒|通知|关注任务|盯盘|盯守|警报|监听|告警|轮询|推送|有新|计划[^，。\n]{0,12}(?:时间|频率|执行|运行)|(?:开启|启动|创建|建立|安排|设置|新增|修改|更新|暂停|删除|停用|恢复|调整|重建)[^，。\n]{0,12}(?:计划|日报|周报|早报)/i;
const later=/稍后|稍晚|之后|到时|到点|届时|明[天早晚]|后天|下次|(?:分|分钟|小时|天)后|每[天日周月年隔晚早]|逐日|工作日|交易日|定期|定时|夜间运行|持续|长期|实时|一直|一旦|后续|到期|以后|定点|\d{1,2}[:：]\d{2}|反复|再查|再跑|接下来|随后|推迟|未来|按时|跟进|日后|每逢|下(?:一?个)?[周月]|隔周|每(?:个|[一二两三四五六七八九十\d]+)(?:星期|周|月|年|天|工作日|小时|分钟)|按[天周月]|订好|定个|盯着|一有|每当/;
const timing=/(?:早上|清晨|中午|下午|晚上|今晚|凌晨|周[一二三四五六日末]|星期|节假日|按周|下班|放假|闹钟|隔天|每次|完成后再|复查|后日|\d{1,2}\s*点(?:整|半|钟|[前后])|[秒时]后|延时)/;
const english=/\b(?:monitors?|schedule[ds]?|tasks?|daily|weekly|monthly|alerts?|notify|remind|watch|recurring|background|tomorrow|later|every|reminder|repeat)\b/i;

export function hasFollowUpCue(instruction:string){
  return later.test(instruction)||timing.test(instruction)||english.test(instruction);
}

export function automationIntent(instruction:string){
  // Retain independent verification for any task previously subject to it,
  // even when a time phrase describes the subject rather than a schedule.
  const needsReview=cadence.test(instruction.replace(/(?:不要|不必|无需|不得|不允许|禁止|请勿|严禁)[^，。！？；\n]*/gu,""));
  const direct=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  const text=direct
    .replace(/(?:不要|不必|不需要|无需|不得|不允许|禁止|请勿|严禁|不用|不建|不创建|不新建|不代表)[^，。！？；\n]*/gu,"")
    .replace(/(?:认|规|评|确|制|决|界|判|锁|稳|选|指|敲)定时/g,"");
  const checkPlan=/(?:核对|核验|检查|确认)[^，。\n]{0,16}计划/.test(text)&&
    /下次(?:运行|执行|触发)时间/.test(text)&&/工作日|交易日|每日|每天|每周/.test(text);
  const explicitReport=/(?:报告|清单|简报|摘要|速查|备忘录|评估|汇报|方案|Markdown|[.](?:md|docx|xlsx|pptx|csv|pdf)\b)/i.test(direct);
  const report=(explicitReport||/表格|在线文档|在线演示/.test(direct))&&
    /(?:输出|完成|给我|交付|导出|列出|生成|保存|写入|整理|只回复|直接回复|只做|做一份|做一次|[①②③])/i.test(direct);
  const describingProduct=/产品(?:想法|介绍|定位|名称|背景|简述|能力|与\s*brief)/i.test(direct)&&
    /(?:写一|做一|输出|评估|导出)/.test(direct)&&!/监控任务|定时任务|请[^。；\n]{0,20}常驻|(?:创建|建立|新增)[^。；\n]{0,16}(?:常驻|监控|定时)/.test(text);
  const explanation=/说明|核对/.test(text)&&/已经[^。；\n]{0,24}(?:配|设)/.test(text)&&
    /不需要(?:新)?建[^。；\n]{0,14}(?:定时|提醒)/.test(direct)&&!/创建|开启|调整|启动|新增|常驻/.test(text);
  // "每天编辑现有在线文档" is an action on a schedule even if a later
  // clause also asks for an export. A document about daily edits is not.
  const editSchedule=/(?:^|[，。；\n])\s*(?:请|麻烦)?(?:帮我)?(?:每天|每日|每周|每月|每个工作日)(?:定时|自动)?(?:编辑|修订|修改)(?:现有|已有|指定|我的)?(?:在线文档|在线表格|在线演示|工作簿)/u.test(text);
  // A quantity in the plan's field list describes the study load. It is
  // not a timer. Preserve the review level and any separate scheduled action.
  const actions=/(?:复习|备考|学习|训练)(?:计划|方案)/.test(text)
    ? text.replace(/([：:、，,])\s*(?:每天|每日|每周)(?:复习|学习|练习|阅读|训练)量(?=[、，,。；;\n]|$)/gu,"$1")
    : text;
  const recurring=checkPlan||!explanation&&!singlePaperIssue(instruction)&&(editSchedule||action.test(actions)||!describingProduct&&
    (automation.test(actions)||cadence.test(actions)&&!report));
  // The report is the only requested action. Check even quoted material
  // for follow-ups before removing tools, to keep ambiguous requests usable.
  // Selecting an Office app alone is not a request to narrow unrelated tools.
  const reportOnly=explicitReport&&report&&!recurring&&!operations.test(instruction)&&!hasFollowUpCue(instruction);
  return {needsReview,recurring,reportOnly};
}
