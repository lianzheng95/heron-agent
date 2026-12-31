import type { WorkerResult } from "./types.js";
import {alertReceipt,recordReceipt} from "./monitor-finish.js";

// Only an unambiguous per-run budget is binding. A daily limit, minimum,
// physical step count, recommended value or a range is not such a budget.
export function stepCeiling(goal:string) {
  const caps = new Set<number>();
  for (const part of goal.split(/[。！？；，,\n]/)){
    // A recurring time may precede an explicit run budget in parentheses.
    const segment=part.split(/[（(](?=步骤预算|单次预算|工具调用预算)/).at(-1)!;
    if(/每天|每日|总计|累计|建议|尽量|例如|比如|至少|步数|步行|走路|跑步|运动|[万千]步/.test(segment))continue;
    const cap=segment.match(/(?:最多|至多|不超过|不能超过|不得超过|只有|全程只用|≤|<=|控制在|限制在)\s*([1-9]\d?)\s*步(?!行|数|骤|\/)/)
      ??segment.match(/(?:^|任务|单次|每次|工具调用|预算|同样)\s*([1-9]\d?)\s*步(?:以内|内完成|上限|封顶)/);
    if(cap)caps.add(Number(cap[1]));
  }
  if(caps.size===1)return [...caps][0];
}

export function workerReceipt(result:WorkerResult,runId:string,taskId:string,priorSteps=0,ledger?:string){
  const trace=result.trace;
  if(!trace||trace.runId!==runId||trace.taskId!==taskId||trace.result?.status!==result.status)return;
  const skipped=result.status==="cancelled";
  if(skipped ? !result.reason||trace.result.reason!==result.reason||result.reason==="user_cancelled" :
    result.status!=="done"||!result.summary||trace.result.summary!==result.summary)return;
  const calls=trace.messages.filter(m=>m.role==="tool").flatMap(m=>m.toolCalls??[]);
  const successes=calls.filter(c=>c.name==="finish_task"&&c.isError===false);
  const finished=ledger?successes.length===1&&successes[0]===calls.at(-1)&&successes.some(c=>{
    if(c.result!==(skipped?recordReceipt:alertReceipt))return false;
    try{
      const p=JSON.parse(c.args??"");
      return skipped?p.status==="record_only"&&p.summary===undefined&&p.reason.trim()===result.reason:
        p.status==="alert"&&p.reason===undefined&&p.summary.trim()===result.summary;
    }catch{return false;}
  }):calls.some(c=>{
    if(c.name!=="finish_task"||c.isError!==false||c.result!==(skipped?"已取消该任务。":"已完成。"))return false;
    try{return JSON.parse(c.args??"").status===result.status;}catch{return false;}
  });
  const steps=result.steps;
  const ms=Date.parse(trace.endedAt??"")-Date.parse(trace.startedAt);
  return {tool:"worker_run",finishConfirmed:finished,attemptToolCalls:calls.length,
    ...(ledger&&finished?{disposition:skipped?"record_only":"alert",ledger}:{}),
    ...(skipped?{skipped:true}:{}),
    ...(Number.isSafeInteger(steps)&&steps!>=0&&Number.isSafeInteger(priorSteps)&&priorSteps>=0
      ?{steps:steps!+priorSteps,priorSteps}:{}),...(ms>=0?{workerMs:ms}:{})};
}
