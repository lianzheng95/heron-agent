import {hasFollowUpCue} from "./automation-intent.js";

// A concrete file export can be independent of account administration.
// Keep source discovery, user preferences and every domain reader/editor.
const controls = [
  "add_source","add_webhook_source","add_calendar_source","update_source","remove_source",
  "list_pending_messages","decide_message","list_activities","daily_digest","weekly_digest","usage_report",
  "get_task","list_tasks","list_inbox","route_inbox_item","list_monitors","list_schedules",
  "create_task","create_monitor","schedule_task","cancel_schedule","update_monitor",
] as const;

// Ambiguous language can only prevent a reduction. Check the whole
// request, including examples and quoted content, for independent work.
const mixed = [
  /近期做过|最近做过|历史活动|之前的操作|我用过|近几天做|上次操作|最近的活动|待处理的消息|发出草稿|通过审核|定个计划|已有计划|当前计划|过几天|过两天|过一小时|半小时后|到时候|跟踪变化|盯住|盯一下|同步到日历/,
  /之前做过|我做了什么|最近做|修改历史|操作明细|历史操作|活动情况|活动数据|最近编辑|最近使用|最近打开|近期修改|上次打开|待确认消息|发件箱|待发送|批准发送|消息队列|待审|积压消息|消息草稿|外发队列|授权发送|待办|分发|并发送|并发给|并转发|安排执行|改时间|改频率|撤销计划|列出计划|查计划|删掉计划|执行一次|下一次运行|日更|周更/,
  /工具清单|工具列表|全部工具|可用工具|能力目录|示例|举例|如何(?:导出|使用|制作)|接着做|沿用之前|刚才|上一轮/,
  /收件箱|待发|审批|批准|分派|路由|消息中心|消息列表|待处理消息|插件管理|连接器|调用记录|运行记录|运行明细|交付历史|操作记录|操作历史|足迹|最近操作|我的操作|活动(?:记录|日志|汇总|明细)|(?:近期|最近)活动|日报|周报|用量|使用情况|调用统计|费用(?:统计|报告)/,
  /(?:加到|加入|添加|调整|更新|编辑|移除|删除|配置|接入|注册|导入|新建|创建|建立|修改|设置|启用|停用|关联|取消|管理|维护|查看|核对|列出已有).{0,12}(?:来源|数据源|源站|日历|计划)/,
  /(?:来源|数据源|日历)[^。；，\n]{0,8}(?:加到|加入|移除|删除|修改|更新|添加|停用|启用)|来源列表|创建源|添加源|建个源/,
  /日程|改期|后台|异步|任务|常驻|监控|监测|巡检|盯盘|盯守|告警|推送|订阅|提醒|通知我|发给我|自动|周期性|轮询|监听|触发后|重复执行|择日|复跑|稍等|过一会/,
  /\b(?:webhook|inbox|calendar|rss|ics|digest|automation|send|queue|pending|approve|usage|reminders?|activity|activities|sources?|feeds?|outbox)\b/i,
];

export function excludedExportControls(text:string, preferences=""){
  const direct=text.replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ").replace(/[*\x60]/g,"");
  if(!/导出/.test(direct)||!/(?:在线(?:文档|表格|演示)|\b(?:docx|xlsx|pptx|Excel|Word|PowerPoint)\b)/i.test(direct)||
    !/交付|产出|输出|完成|生成|创建|制作|撰写|整理成|做一份|做成|提供/.test(direct))return;
  const lower=(text+"\n"+preferences).toLowerCase();
  if(controls.some(n=>lower.includes(n)))return;
  // Ignore only a closed prohibition. A second action in the same request
  // still wins, even if it addresses a different type of automation.
  const actions=text.replace(/(?:不要|禁止|不得|不需要|不用|无需|请勿|不)(?:新建|创建|建立|建)(?:任何)?(?:常驻)?监控(?:或计划|\/计划|\/定时)?(?=[。，；、！\s/]|$)/g," ");
  // Exclude data attributes from timing detection, never an entire clause.
  const schedule=actions.replace(/(?:不确|指)定点|按时间戳|实时(?:价格|报价|行情|库存|数据|工具)|(?:不要|不得|禁止)反复重试/g," ");
  if(hasFollowUpCue(schedule)||hasFollowUpCue(preferences)||
     mixed.some(re=>re.test(actions)||re.test(preferences)))return;
  return controls;
}
