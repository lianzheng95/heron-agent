import {digest,type Receipt} from "./quality.js";
import {calendarDate} from "./plugins/health-request.js";
import type {Candidate,Finding} from "./verifier.js";

const fields=[
  {label:"每日步数",unit:"步",rule:/步数\s*(?:≥|>=)\s*(\d{1,3}(?:,\d{3})+|\d+)\s*步/g},
  {label:"睡眠时长",unit:"小时",rule:/睡眠(?:时长)?\s*(?:≥|>=)\s*(\d+(?:\.\d+)?)\s*小时/g},
  {label:"静息心率",unit:"bpm",rule:/静息心率\s*(?:≤|<=)\s*(\d+(?:\.\d+)?)\s*bpm/gi},
];

// Do not fill gaps, infer personal targets from plugin defaults, or combine
// conflicting observations. A partial or unrecognised claim goes to review.
function observations(receipts:Receipt[],dates:string[],field:typeof fields[number]){
  const values=new Map<string,number>();
  for(const r of receipts){
    if(r.tool!=="health_metrics"||r.status!=="ok"||!r.excerpt?.startsWith("Apple Health「"+field.label+"」"))continue;
    if(r.clipped||r.redacted||digest(r.excerpt)!==r.outputHash)return;
    for(const [,day,raw,unit] of r.excerpt.matchAll(/^- (\d{4}-\d\d-\d\d)：(\d+(?:\.\d+)?) (步|小时|bpm)$/gm)){
      if(!dates.includes(day))continue;
      const n=Number(raw);
      if(!Number.isFinite(n)||unit!==field.unit||values.has(day)&&values.get(day)!==n)return;
      values.set(day,n);
    }
  }
  if(values.size===dates.length)return values;
}

export function healthFindings(x:Candidate):Finding[]{
  const goal=x.contract.goal;
  if(x.stage!=="reply"||x.contract.outputs.length||!/Apple\s*Health/i.test(goal)||
     !/只用这份数据|只依据\s*Apple\s*Health/i.test(goal)||!/逐日对照目标/.test(goal)||
     !/三项(?:同时|均|都)/.test(x.answer))return [];
  const range=[...goal.matchAll(/(\d{4}-\d\d-\d\d)\s*(?:至|到|～|~)\s*(\d{4}-\d\d-\d\d)/g)];
  if(range.length!==1)return [];
  const [,a,b]=range[0],days=(Date.parse(b)-Date.parse(a))/86400000+1;
  if(!calendarDate(a)||!calendarDate(b)||days<1||days>90)return [];
  const dates=Array.from({length:days},(_,i)=>new Date(Date.parse(a)+i*86400000).toISOString().slice(0,10));
  const matched:number[][]=[];
  for(const field of fields){
    const limits=[...goal.matchAll(field.rule)];
    if(limits.length!==1)return [];
    const threshold=Number(limits[0][1].replaceAll(",",""));
    const series=observations(x.receipts,dates,field);
    if(!Number.isFinite(threshold)||!series)return [];
    matched.push(dates.map(d=>Number(field.unit==="bpm"?series.get(d)!<=threshold:series.get(d)!>=threshold)));
  }
  const issues:Finding[]=[];
  const text=x.answer.replaceAll("**","");
  // Match complete, standalone lists only. In particular, "未全部达标"
  // is the complement of all passing, not the intersection of failures.
  const list=/(?:^|[；;])[ \t]*(?:[-*][ \t]+)?三项(?:同时|均|都)(未)?达标(?:的日期)?(?:[（(](\d+)\s*天[）)])?[ \t]*[：:][ \t]*(无|(?:\d{4}-)?\d\d-\d\d(?:[、，, \t]+(?:\d{4}-)?\d\d-\d\d)*)[ \t]*(?=。?$|[；;])/gm;
  for(const [,failed,count,raw] of text.matchAll(list)){
    const listed=raw==="无"?[]:raw.split(/[、，, \t]+/).map(v=>dates.find(d=>d===v||d.slice(5)===v));
    if(listed.some(d=>!d))continue;
    const expected=dates.filter((_,i)=>matched.every(row=>row[i]===(failed?0:1)));
    if((count===undefined||Number(count)===expected.length)&&listed.length===expected.length&&expected.every(d=>listed.includes(d)))continue;
    const label="三项同时"+(failed?"未":"")+"达标";
    issues.push({code:"HEALTH_DATE_INTERSECTION",target:"答复",
      detail:label+"的清单与逐日记录不符。按用户给出的三项目标取日期交集应为 "+expected.length+" 天（"+(expected.join("、")||"无")+"）。请核对清单及相关描述。"});
    if(issues.length>=2)break;
  }
  return issues;
}

// Compare raw directions only. Movement towards a goal, health outcomes,
// correlations, missing days and mixed snapshots cannot be inferred here.
export function mixedDirections(x:Candidate){
  const {goal}=x.contract;
  if(!/三项(?:指标)?(?:同向|方向一致|变化方向一致)/.test(x.answer)||
    !/Apple\s*Health/i.test(goal)||!/只用这份数据|只依据\s*Apple\s*Health/i.test(goal)||
    !/均值|平均|日均/.test(goal)||!/趋势|变化/.test(goal)||
    x.receipts.length!==3||x.actions?.some(a=>a.tool!=="health_coverage"))return;
  const windows=[...goal.matchAll(/(\d{4}-\d\d-\d\d)\s*(?:到|至|~|～)\s*(\d{4}-\d\d-\d\d)/g)];
  const periods=[...goal.matchAll(/近\s*(\d{1,2})\s*天[^。；\n]{0,45}?前\s*\1\s*天/g)];
  if(windows.length!==1||periods.length!==1)return;
  const [,start,end]=windows[0],n=Number(periods[0][1]);
  if(!calendarDate(start)||!calendarDate(end)||n<2||n>45||Date.parse(end)-Date.parse(start)!==(n*2-1)*86400000)return;
  const days=Array.from({length:n*2},(_,i)=>new Date(Date.parse(start)+i*86400000).toISOString().slice(0,10));
  const short=[...goal.matchAll(/(?<![\d-])(\d\d-\d\d)\s*(?:到|至|~|～)\s*(\d\d-\d\d)/g)];
  if(short.length&&(short.length!==2||short.some(([,a,b],i)=>a!==days[i?0:n].slice(5)||b!==days[i?n-1:2*n-1].slice(5))))return;
  const snapshot=x.receipts[0].healthRead?.snapshot;
  if(!snapshot)return;
  const metrics=["steps","sleep","resting_hr"],directions:number[]=[],operations:number[]=[];
  for(const [i,field] of fields.entries()){
    const index=x.receipts.findIndex(r=>r.healthRead?.metric===metrics[i]);
    const r=x.receipts[index],s=r?.healthRead;
    if(!s||s.snapshot!==snapshot||s.start!==start||s.end!==end||s.recorded!==days.length||
      !Array.isArray(s.requested)||s.requested.length!==3||!metrics.every(m=>s.requested.some(k=>k===m))||
      r.excerpt?.match(/^- \d{4}-\d\d-\d\d：/gm)?.length!==days.length)return;
    const values=observations([r],days,field);
    if(!values)return;
    const series=days.map(d=>values.get(d)!);
    const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
    const delta=sum(series.slice(n))-sum(series.slice(0,n));
    if(!Number.isFinite(delta)||Math.abs(delta)<0.01*n)return;
    operations.push(index+1);directions.push(Math.sign(delta));
  }
  if(new Set(directions).size!==2)return;
  const lines=x.answer.split("\n"),changed:number[]=[];
  for(const [i,line] of lines.entries()){
    if(/^(?:\s|#|>)|[|\x60<>]|(?:例子|例句|示例|转述|假设|原文|引文|引用|比如|例如|误以为|不能说(?!明)|并非|反例|如果|有人说)/.test(line)||
      /^\s*>|示例|转述|引用|原文|假设/.test(lines[i-1]??""))continue;
    lines[i]=line.replace(/[^。！？\r\n]+(?:。|$)/g,s=>{
      if(!/步数/.test(s)||!/睡眠/.test(s)||!/静息心率/.test(s)||
        /[“”‘’"「」『』]|举例|原话|误称|错误|曾说|不能|不是|不应|未必|目标|风险|改善|恶化|好转|相关|评分|有利|不利|可能|若|是否|假如|去年|上月|去年同期|单日|逐日|同一天|日内|相邻|三天|周末|昨日|今天|昨天|过去一年/.test(s))return s;
      const next=s.replace(/(^|[，,；：]|\s)(?:三项(?:指标)?(?:同向(?:移动|变化)?|(?:变化)?方向一致))(?=[:：。；，]|$)/g,
        "$1三项数值的变化方向并不相同");
      if(s!==next)changed.push(i+1);
      return next;
    });
  }
  if(changed.length)return {answer:lines.join("\n"),lines:[...new Set(changed)],operations};
}
