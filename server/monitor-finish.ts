import {validateSummary} from "./core.js";
import {dedupeLedgers,singleSkipLine} from "./monitor-ledger.js";
import type {Monitor,Task,WorkerResult} from "./types.js";
import type {RunDrafts} from "./run-drafts.js";

// Pick the finish protocol before the worker sees any source content. A
// manual instruction, schedule or foreign destination never opts into it.
export function monitorFinishPath(task:Task,monitor:Monitor|undefined,tools:string[]){
  if(!monitor?.enabled||task.demo||task.triggerKind!=="monitor"||task.instruction||task.scheduleId||
     !task.eventId||task.monitorId!==monitor.id||!monitor.sourceIds.includes(task.sourceId)||
     monitor.output?.channel!=="local"||monitor.output.notify!=="always"||
     !tools.includes("read_file")||!tools.includes("write_file")||tools.includes("notify_user"))return;
  const goal=monitor.intent,paths=dedupeLedgers(goal);
  if(paths.length!==1||!singleSkipLine(goal)||
     !/(?:^|[。；\n])\s*高优先级才发(?:送)?(?:应用内)?(?:告警|通知|提醒)(?=$|[，。；\n,])/u.test(goal)||
     !/追加/.test(goal)||/例如|示例指令|以下示例|假设|逐字|处理日志|必须通知所有|每次都(?:通知|告警)/u.test(goal))return;
  return paths[0];
}

export const alertReceipt="已申请核验告警。",recordReceipt="已申请核验静默记录。";

// This can only veto publication. Check the new event, never keywords
// in old history. A disputed alert stays visible as a verification failure.
export function conflictingAlert(addition:string,answer:string){
  const lines=addition.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(lines[0]!=="## 已评估、未达告警级别（续）"||!lines[1]?.startsWith("- ")||
     !(lines.length===2||lines.length===4&&lines[2]==="## 处理日志（续）"&&lines[3].startsWith("- ")))return false;
  return /(?:未达|不达|非)\s*P0\/P1|不发告警|不告警/u.test(lines[1])&&
    /[不未]达(?:高优先级|告警级别)|[不未]发告警|不告警/u.test(answer);
}

// Keep the old queue states. The model chooses an explicit disposition,
// never inferred from a title, a markdown heading, or words in the summary.
export function monitorFinishTool(limitLabel:string,maxChars:number,complete:(result:WorkerResult)=>void){
  return {
    name:"finish_task",label:"Finish monitor event",
    description:"alert 提交应投递的高优先级告警。record_only 仅核验本次台账追加，不通知。未完成用 failed。",
    parameters:{type:"object",properties:{
      status:{type:"string",enum:["alert","record_only","failed"]},
      summary:{type:"string",description:"仅 alert 必填，告警正文（"+limitLabel+"）"},
      reason:{type:"string",description:"仅 record_only 或 failed 必填，简述依据或缺项"},
    },required:["status"],additionalProperties:false},
    async execute(_id:string,p:Record<string,unknown>){
      const reply=(text:string,ok=false)=>({content:[{type:"text" as const,text}],details:{},isError:!ok,terminate:ok});
      if(p.status==="alert"){
        if(p.reason!==undefined||typeof p.summary!=="string")return reply("alert 只填告警正文 summary。");
        const checked=validateSummary(p.summary,maxChars);
        if(!checked.ok)return reply(checked.error);
        complete({status:"done",summary:checked.summary});
        return reply(alertReceipt,true);
      }
      if(p.status!=="failed"&&p.status!=="record_only")return reply("请选择 alert、record_only 或 failed。");
      if(p.summary!==undefined||typeof p.reason!=="string"||!p.reason.trim()||p.reason.trim()==="user_cancelled")
        return reply("请只用 reason 说明本事件的判断依据或未完成原因。");
      if(p.status==="failed"){
        complete({status:"failed",error:p.reason.trim()});
        return reply("已记录未完成原因。",true);
      }
      complete({status:"cancelled",reason:p.reason.trim()});
      return reply(recordReceipt,true);
    },
  };
}

// A queue cancellation would otherwise count as an ordinary skip even
// with a missing or unverifiable draft. Such a request must fail visibly.
export function monitorFinishError(path:string,result:WorkerResult,confirmed:boolean|undefined,
    drafts?:RunDrafts,log?:ReturnType<RunDrafts["silentLog"]>){
  if(result.status!=="cancelled"&&result.status!=="done")return;
  if(!confirmed)return "未确认本次监控的告警或记账选择，未交付。";
  if(result.status==="cancelled"){
    // silentLog is issued only for a single append-only draft. A new
    // file has no prior read hash. Commit still claims that path exclusively.
    const first=log?.priorBytes===0&&drafts?.manifest().some(f=>f.path===path&&f.created);
    if(!log||log.path!==path||!drafts?.unchanged()||(!first&&!drafts.appendBase(path)))
      return "无法核对指定台账的写前版本和本次追加，未完成静默记账。";
  }
}
