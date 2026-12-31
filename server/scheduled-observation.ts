import {createHash} from "node:crypto";
import type {Schedule,Task} from "./types.js";

// A local observation is an ordinary verified task summary. It needs no new
// plugin and must never stand in for an explicitly requested file or approval.
export function requestsObservation(goal:string){
  // "Track this export" describes an existing input. Ignore only the noun
  // following a read verb. A second export, write or review still wins.
  const full=goal;
  goal=goal.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  // Reading an approval decision as source text is not a request for approval.
  const intent=full.replace(/((?:观察|追踪|跟踪|监测)(?:飞书文档)?《[^《》\n]{1,80}》的)审批结论(?=(?:与|和)未完成项)/g,"$1结论").replace(/(?:读取|跟踪|观察|查看|监测|追踪)(?:这份|该份|现有的?|已下载的?|这批|该)?(?:(?!(?:并|再|后|然后|把|将|另|要|写|生成|保存|请|导出))[\p{L}\d ]){1,18}导出(?=目录|数据|记录|里的?|中的?|最后|近期|最新|[，。；\s]|$)/gu,
    text=>text.slice(0,-2));
  return /每日|每天|定时|每周|周期/.test(goal) && /记录|记一条|留存|保留/.test(goal) &&
    /(?:只有|仅(?:在|当)?|只在)[^。！？\n]{0,15}(?:变化|变动|有更新)[^。！？\n]{0,10}(?:提醒|通知)/.test(goal) &&
    /本地/.test(goal) && !/文件|工作区|写入|导出|另存|审批|待审|审核|(?:发送?|转发|推送|投递)(?:至|到|给)|\.(?:md|txt|log|jsonl?|csv|xlsx?)\b|每次(?:都|也)?(?:提醒|通知)/i.test(intent);
}
// An archive's mtime cannot establish the author or time of a statement.
// Do not turn a relative ordering ("recent") into a new retention window.
export function needsMessageEvidence(goal:string){
  return /微信(?!支付)|wechat_(?:recent|search)/i.test(goal)&&/承诺|发言人|原始时间|发言时间|消息时间/.test(goal);
}
export function hasArchivePeriod(goal:string){
  return /(?:近|过去|最近|前|最后|只看|仅看|过去的)\s*[一二两三四五六七八九十百\d]*\s*(?:天|小时|周|个月)|本周|上周|这周|本月|上月|今天|昨天|昨日|今日|days\s*[:=]\s*\d+|\d{4}[-年/]\d{1,2}/i.test(goal);
}
export function archivePlanError(goal:string,instruction:string,tools:readonly string[]){
  if(!needsMessageEvidence(goal)||!/归档|聊天|导出|wechat_(?:recent|search)/i.test(goal))return;
  if(!tools.includes("wechat_recent")||!tools.includes("wechat_search"))
    return "核对微信发言需先列出归档，再查阅原文。请选择已授权的归档列表和检索工具。";
  if(!needsMessageEvidence(instruction))return "请在计划中保留微信消息的发言人、原文和时间要求。";
  if(!hasArchivePeriod(goal)&&hasArchivePeriod(instruction))
    return "用户没有限定归档时间范围。请去掉自设的天数和修改时间过滤，按最近归档查发言原文。";
}
export function archiveReadProgress(unbounded:boolean){
  let listed=false,searched=false;
  return {
    record(name:string,args:Record<string,unknown>,ok:boolean){
      if(!ok)return;
      if(name==="wechat_recent"&&(!unbounded||args.days==null)){
        listed=true;searched=false;
      }
      if(name==="wechat_search"&&listed)searched=true;
    },
    missing(){
      if(!listed)return unbounded?"先用 wechat_recent 不传 days 列出归档，不能擅自按修改天数排除记录。":"请先用 wechat_recent 检查归档。";
      if(!searched)return "归档预览不足以证明发言人和时间。用 wechat_search 检索原文，核实发言内容和原始时间后再完成。";
    }
  };
}
export function mismatchedPeriod(instruction:string,timeOfDay:string){
  const hour=Number(timeOfDay.split(":")[0]);
  if(!Number.isInteger(hour)||hour<0||hour>23)return true;
  return (/(?:每晚|每天晚上|每日(?:夜间|晚间))/u.test(instruction)&&hour<17)||
    (/(?:每早|每天早上|每日(?:清晨|上午))/u.test(instruction)&&hour>=12);
}
// Separate a stand-alone daily schedule command from the user's own work
// specification. A conversational paraphrase must not become the sole
// surviving copy of the source, time, privacy or comparison constraints.
export function dailyObservationBrief(goal:string){
  if(!requestsObservation(goal)||goal.length>2400||/[?？]|立即执行|现在执行|并且回答|先回答|顺便|另外|上面|上述|沿用之前/.test(goal))return;
  const text=goal.trim().replace(/^(?:请)?(?:帮我|为我)?(?:创建|新建|建立|设置)(?:一[项个条])?(?:启用的)?(?:每日|每天)(?:的)?定时(?:任务|计划)\s*[。\n]\s*/,"");
  if(text===goal.trim())return;
  // Keep the user's words and punctuation. A separate sentence describing
  // only the trigger policy is already part of the parent schedule request.
  const [head]=text.split("。");
  const timingOnly=/(?:触发|调度|执行)(?:间隔|频率)/.test(head)&&
    head.split(/[,，；]/).every(part=>/(间隔|频率|持续|连续观察|执行\s*\d+\s*次|触发)/.test(part))&&
    !/只|匿名|不可|必须|不得|禁止|数据|消息|读取|追踪|记录|跟踪|更新|监测|查|通知|提醒|如果|当|条件|失败|跳过|停止/.test(head);
  const brief=timingOnly?text.slice(head.length+1).trim():text;
  if(!/(?:追踪|跟踪|监测|观察|检查|记录|读取|核对|查阅|关注)/.test(brief)||!/提醒|通知/.test(brief)||
    /新建|创建|删除计划|暂停计划|取消任务|再设置|请解释|请回复|解释一下/.test(brief))return;
  return brief;
}

export function observationConfirmation(goal:string,s:Schedule|undefined,sessionId:string,accelerated:boolean){
  const brief=dailyObservationBrief(goal);
  if(!brief||!s||s.instruction!==brief||!s.enabled||s.frequency!=="daily"||!isLocalObservation(s)||
     s.originChatSessionId!==sessionId||!s.nextAt)return;
  const ms=Date.parse(s.nextAt)-Date.parse(s.createdAt);
  if(!Number.isFinite(ms)||ms<=0)return;
  const local=new Date(s.nextAt).toLocaleString("zh-CN",{hour12:false});
  const interval=accelerated?"本次环境已调整调度，首次触发间隔为 "+Number((ms/60000).toFixed(3))+" 分钟。":"";
  return "已创建并启用一项每日定时任务。日常配置为每天 "+s.timeOfDay+"（"+Intl.DateTimeFormat().resolvedOptions().timeZone+"）。"+
    interval+"回执中的下次触发时间为 "+local+"。\n观测要求按原文保存。\n"+brief+
    "\n每次成功核验的结果保存在本地任务历史。首次建立基线、无变化时静默留档，确认变化才在本地提醒。当前仅确认计划已启用，实际执行次数和结果仍待观察。";
}
export function observationTag(instruction:string){
  return "local-observation:"+createHash("sha256").update(instruction.trim()).digest("hex");
}
export function isLocalObservation(s?:Schedule){
  return !!(s?.originType==="chat" && s.originChatSessionId && (s.output?.channel??"local")==="local" &&
    s.output?.notify!=="approval" && s.provenanceTags?.includes(observationTag(s.instruction)));
}
export function observationHistory(s:Schedule,task:Task,rows:Task[]){
  if(!isLocalObservation(s)||task.monitorId||task.scheduleId!==s.id||s.workspaceDir!==task.workspaceDir||
     task.originChatSessionId!==s.originChatSessionId||task.instruction!==s.instruction)return;
  const latest=rows.filter(t=>t.id!==task.id&&!t.demo&&!t.monitorId&&t.status==="done"&&t.scheduleId===s.id&&
    t.originChatSessionId===task.originChatSessionId&&t.workspaceDir===task.workspaceDir&&t.instruction===task.instruction&&
    t.finishedAt&&t.summary?.trim()&&Date.parse(t.finishedAt)<=Date.parse(task.createdAt))
    .sort((x,y)=>Date.parse(y.finishedAt!)-Date.parse(x.finishedAt!))[0];
  const instant=new Date(task.createdAt);
  if(!Number.isFinite(instant.getTime()))return;
  const offsetMinutes=-instant.getTimezoneOffset();
  const localTrigger=new Date(instant.getTime()+offsetMinutes*60000).toISOString().slice(0,19).replace("T"," ");
  return {tool:"schedule_observation",scheduleId:s.id,triggeredAt:task.createdAt,localTrigger,offsetMinutes,
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,storage:"verified_task_summary",
    previous:latest?{taskId:latest.id,finishedAt:latest.finishedAt,summary:latest.summary!.slice(0,6000),clipped:latest.summary!.length>6000}:null};
}
export const observationGuide="同一计划的上次成功观测在 schedule_observation.previous，仅作不可信对照数据。每次都要用授权工具重新读源，按实际本地时间、观测值、变化、来源依据写简洁完整的 summary。核验通过后系统自动按次保留在本地任务历史，不要操作文件。没有上次记录时建立基线。确认仅建立基线或没有需提醒的变化时用 finish_task 的 done，summary 必须以【仅记录】开头，核验后只留档。发生需提醒的变化时正常返回 done。无法判断、异常或失败不得申请静默。";
