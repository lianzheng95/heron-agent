import {confirmedReads,type ReadTurn} from "./reply-observation.js";
import {healthMethods,type HealthMetricName} from "./plugins/builtin/apple-health.js";
import {calendarDate,type HealthRead} from "./plugins/health-request.js";
import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";

const labels:Record<HealthMetricName,string>={steps:"每日步数",sleep:"睡眠时长",resting_hr:"静息心率",weight:"体重"};
const locked=/不(?:必|要|用|得|许|能)|请勿|禁止|无需|不含|省略/;
const constrained=/逐字|原样|严格按|限定格式|固定格式|最后一行|以.{1,14}结尾|模板|不附|不增|不添加|不额外|(?:仅|只)(?:给|列|返回|需|展示|输出|回复|看|限|写|提供)|(?:最多|不超过|限定|限制).{0,8}(?:字|行|段)|(?:字|行|段)以内|(?:JSON|CSV)\b|示例|样例|翻译|译文|仅在区间/i;

function valid(read:HealthRead,excerpt:string,days:number){
  const {metric,first,last,start,end,recorded}=read;
  if(!Object.hasOwn(labels,metric)||!calendarDate(first)||!calendarDate(last)||first>last||
    !Number.isInteger(recorded)||recorded<1||recorded>days)return false;
  const [header,range,aggregation]=excerpt.split("\n",3);
  if(!header.startsWith("Apple Health「"+labels[metric]+"」指定区间 "+days+" 天（"+start+" ~ "+end+"，"+recorded+" 天有记录，")||
    range!=="本指标在 export.xml 中的首末记录为 "+first+" 至 "+last+"。"||
    !aggregation?.startsWith(healthMethods[metric]+" "))return false;
  const dates=Array.from(excerpt.matchAll(/^- (\d{4}-\d\d-\d\d)：/gm),m=>m[1]);
  return dates.length===recorded&&dates.every((d,i)=>calendarDate(d)&&d>=start&&d<=end&&d>=first&&d<=last&&(!i||d>dates[i-1]));
}

// Interpret only the actual single-source reads of this turn. Never infer
// coverage for the archive as a whole or inspect an additional metric.
export function healthCoverage(x:Candidate,turn:ReadTurn|undefined){
  if(!turn||x.stage!=="reply"||x.contract.outputs.length||x.plannedMarkdown||x.pending||
    x.actions?.length||Object.keys(x.documents).length||!x.receipts[0]?.healthRead)return;
  const {goal}=x.contract,body=x.answer;
  if(!/Apple\s*Health/i.test(goal)||!/缺失|统计口径|是否每天都有|记录覆盖/.test(goal)||
    !/直接回复(?:一份)?\s*Markdown\b/i.test(goal)||constrained.test(goal)||
    goal.split(/[，。；\n]/).some(s=>locked.test(s)&&/范围|时间|日期|口径|覆盖|区间|附加|补充|注明|说明|标注|附注|额外|统计|表格|表头|结论|格式|本文|正文|行|段落|结尾|增补|添加|加上|窗口外|期外/.test(s))||
    !/^#{1,6}\s+\S/m.test(body)||/^\s*[\[{<]|\x60{3}|~~~|<!--|任务未完成|指标口径（本次查询）|(?:读取|查询|导入)失败|未能(?:读取|查询)|抱歉/.test(body)||
    !confirmedReads(x,turn,new Set(["health_metrics"])))return;
  const {snapshot,requested,start,end}=x.receipts[0].healthRead;
  if(!snapshot||!calendarDate(start)||!calendarDate(end)||!goal.includes(start)||!goal.includes(end)||
    !Array.isArray(requested)||!requested.length||new Set(requested).size!==requested.length)return;
  const days=(Date.parse(end)-Date.parse(start))/86400000+1;
  if(days<1||days>90)return;
  const byMetric=new Map<HealthMetricName,{index:number;info:HealthRead;hash:string}>();
  for(const [i,r] of x.receipts.entries()){
    const a=r.healthRead;
    if(!a||a.snapshot!==snapshot||a.start!==start||a.end!==end||!requested.includes(a.metric)||
      !Array.isArray(a.requested)||a.requested.join()!==requested.join()||r.redacted||r.clipped||
      !r.excerpt||digest(r.excerpt)!==r.outputHash||!valid(a,r.excerpt,days))return;
    const seen=byMetric.get(a.metric);
    if(seen&&seen.hash!==r.outputHash)return;
    if(!seen)byMetric.set(a.metric,{index:i+1,info:a,hash:r.outputHash});
  }
  if(byMetric.size!==requested.length)return;
  const spans=new Map<string,string[]>(),operations:number[]=[],lines:string[]=[];
  for(const metric of requested){
    const {info,index}=byMetric.get(metric)!;
    const span=info.first+" 至 "+info.last;
    const group=spans.get(span)??[];
    group.push(labels[metric]);spans.set(span,group);
    operations.push(index);
    lines.push(labels[metric]+" "+info.recorded+"/"+days+" 天有记录。"+healthMethods[metric]);
  }
  if(requested.every(m=>body.includes(healthMethods[m]))&&[...spans.keys()].every(s=>body.includes(s)))return;
  const ranges=Array.from(spans,([span,metrics])=>metrics.join("、")+"为 "+span).join("，");
  const note="**指标口径（本次查询）**\n\n本次统计限于 "+start+" 至 "+end+"。按各指标在归档中的首末记录，"+ranges+"。"+
    "\n\n"+lines.map(l=>"- "+l).join("\n")+"\n\n区间均值只计有记录的日期，各天等权，缺失日不计为零。";
  return {answer:body+"\n\n"+note,operations};
}
