import type {Store} from "./store.js";
import {appendEvidence, clean, digest, evidence, fileState, getContract, type Contract, type Link, type Receipt} from "./quality.js";
import {readTextFile} from "./fs-tools.js";

// Native chat reads bypass the plugin gateway. Only these public result shapes
// have a text receipt. Never mirror credentials, memory, profiles or raw tool args.
export const nativeReads = new Set(["list_connectors","usage_report","get_task","daily_digest","weekly_digest"]);
export function recordNativeRead(store:Store, ref:Link, tool:string, call:string, text:string, failed:boolean) {
  if(!nativeReads.has(tool)) return;
  const safe=clean(store,text).replace(/https?:\/\/[^\s<>"'，。；)]+/giu, raw=>{
    try {
      const u=new URL(raw);
      if(!u.search&&!u.hash&&!u.username&&!u.password&&!/hook|private-|secret|token|credential|signature/i.test(u.pathname))return raw;
    } catch { /* withhold malformed links */ }
    return "[链接已隐藏]";
  });
  const receipt:Receipt={tool,call,status:failed?"error":"ok",observedAt:new Date().toISOString(),
    outputHash:digest(text),excerpt:safe.slice(0,12000),clipped:safe.length>12000,redacted:safe!==text};
  appendEvidence(store,ref,"operation",receipt);
}

// Preserve only typed, aggregate fields from a report that was actually
// generated. Never echo an unverified draft, activity title or document body.
export function reportSnapshot(store:Store, ref:Link|undefined,
  report:{date:string;done:number;cancelled:number;activityCount:number;markdown:string}|
    {start:string;end:string;done:number;cancelled:number;activityCount:number;markdown:string}){
  if(ref)appendEvidence(store,ref,"action",{tool:"report_snapshot",
    period:"date" in report?report.date:report.start+" 至 "+report.end,
    source:"date" in report?"daily_digest":"weekly_digest",outputHash:digest(report.markdown),
    done:report.done,cancelled:report.cancelled,activities:report.activityCount});
  return report.markdown;
}

// Independent of the rejected narrative. Re-read the current chat's own writes
// and report only their existence/state. Never treat them as a passing verdict.
export function confirmedChanges(store:Store, c:Contract, root:string){
  const current=getContract(store,c.id);
  if(!c.sessionId||c.runId||c.taskId||c.parentId||current?.revision!==c.revision||current.sessionId!==c.sessionId||
     !store.getChatSession(c.sessionId))return "";
  const events=evidence(store,c);
  const updates=new Map<string,string>();
  for(const {kind,payload:a} of events){
    if(kind!=="action"||typeof a.id!=="string")continue;
    const monitor=a.tool==="create_monitor"||a.tool==="update_monitor";
    const row=monitor?store.getMonitor(a.id):a.tool==="schedule_task"?store.getSchedule(a.id):undefined;
    if(row&&row.originChatSessionId===c.sessionId){
      const action=a.tool==="update_monitor"?"已更新":"已创建";
      const type=monitor?"关注任务":"定时计划";
      updates.set(a.id,action+type+"，目前"+(row.enabled?"已启用":"已暂停")+"。请先在任务列表核对配置，避免重复创建。");
    }
    if(a.tool==="create_task"&&store.getTask(a.id)?.originChatSessionId===c.sessionId)
      updates.set(a.id,"已创建一次性任务，请在任务列表查看执行状态。");
  }
  const files:string[]=[];
  for(const [path,{write}] of fileState(events)){
    if(!write?.hash||write.staged||write.status!=="ok"||files.length>=5||path.length>160||
       !/^[\p{L}\p{N} ._()（）/-]+$/u.test(path)||clean(store,path)!==path)continue;
    try{
      const copy=readTextFile(root,path);
      if(!copy.truncated&&digest(copy.text)===write.hash)files.push("「"+path+"」");
    }catch{/* unavailable or moved outside the authorized root */}
  }
  const lines=[...updates.values()];
  const reports=new Map<string,string>();
  if(/日报|周报|简报|工作足迹|活动记录/.test(c.goal)){
    for(const {kind,payload:r} of events){
      if(kind!=="action"||r.tool!=="report_snapshot"||!/^\d{4}-\d{2}-\d{2}(?: 至 \d{4}-\d{2}-\d{2})?$/.test(r.period)||
         ![r.done,r.cancelled,r.activities].every(n=>Number.isSafeInteger(n)&&n>=0))continue;
      if(!events.some(e=>e.kind==="operation"&&e.payload.tool===r.source&&e.payload.status==="ok"&&e.payload.outputHash===r.outputHash))continue;
      reports.set(r.period,r.period+" 记录了 "+r.activities+" 条工作足迹，完成 "+r.done+" 条，跳过 "+r.cancelled+" 条。");
    }
  }
  if(reports.size)lines.push(...[...reports.values()].slice(-3),
    "统计仅覆盖 Heron 已记录的活动。其他应用如有遗漏，请补充相关材料，或指定要汇总的工作区。");
  if(files.length)lines.push("工作区已写入"+files.join("、")+"，内容仍待核实。");
  return lines.join("\n");
}
