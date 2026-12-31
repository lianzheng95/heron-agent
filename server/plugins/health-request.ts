import type {HealthMetricName} from "./builtin/apple-health.js";

// This describes a user's local export request. Model-supplied tool arguments
// can narrow its time range but cannot change the file, metrics or end date.
export interface HealthRequest {
  directory:string;
  metrics:HealthMetricName[];
  start:string;
  end:string;
  days:number;
  compareDays?:number;
  includeMeasurements:boolean;
}

// Only emitted for a successful full-window query on the bound archive.
// Do not attach a file path, identifiers from XML, or unrequested values.
export interface HealthRead {
  snapshot:string;
  requested:HealthMetricName[];
  metric:HealthMetricName;
  start:string;
  end:string;
  first:string;
  last:string;
  recorded:number;
}

const indicators: [HealthMetricName,RegExp][]=[
  ["steps",/步数/],
  ["sleep",/睡眠/],
  ["resting_hr",/静息心率/],
  ["weight",/体重/],
];

export function calendarDate(day:string){
  const ms=Date.parse(day+"T00:00:00Z");
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===day;
}

// Only match a single explicit workspace archive, an inclusive range and
// a request for named daily data. Mixed-source reports keep their own tools.
export function healthRequest(text:string,instruction=text):HealthRequest|undefined{
  if(!/Apple\s*Health/i.test(text)||!/(?:只用|仅用|只依据|仅依据|只使用|仅使用)\s*(?:这份数据|Apple\s*Health)/i.test(text)||
     !/export\.xml\b/i.test(text)||!/逐日|趋势|每日|明细|复盘/.test(text)||
     /另[外一]|结合|还要|参考|文献|体检报告|网页|其他|其它|引文|示例|对照文件|原始文件|原始内容|血压|血氧|血糖|运动时长|心率变异|身高|卡路里|热量|其他指标|全部指标/i.test(text))return;
  const folders=[...text.matchAll(/工作区\s*([\p{L}\d_-]+(?:\/[\p{L}\d_-]+)*\/)(?:export\.xml)?(?=[\s，。；（(]|$)/gu)];
  if(folders.length!==1||[...text.matchAll(/[\p{L}\d_.-]+\/(?:export\.xml)?(?=[\s，。；（(]|$)/gu)].length!==1||
    [...text.matchAll(/\.xml\b/gi)].length!==1)return;
  const dates=[...text.matchAll(/(\d{4}-\d\d-\d\d)\s*(?:至|到|~|～|—)\s*(\d{4}-\d\d-\d\d)/g)];
  if(dates.length!==1)return;
  const [,start,end]=dates[0];
  const days=(Date.parse(end)-Date.parse(start))/86400000+1;
  if(!calendarDate(start)||!calendarDate(end)||days<1||days>90)return;
  const exclusions=instruction.match(/(?:不看|不含|不展示|排除|忽略|无需|不需要|请勿|不要|不得|禁止|不能|不许)[^，。；\n]*/g)??[];
  const metrics=indicators.filter(([,re])=>re.test(text)&&!exclusions.some(value=>re.test(value))).map(([key])=>key);
  if(!metrics.length)return;
  const pairs=[...text.matchAll(/近\s*(\d{1,2})\s*天[^。；\n]{0,45}?前\s*\1\s*天/g)];
  const pair=pairs.length===1?Number(pairs[0][1]):0;
  const includeMeasurements=metrics.includes("weight")&&/(?:所有|每条|全部|逐笔|原始)(?:体重|记录|单位)|\blbs?\b/i.test(text);
  return {directory:folders[0][1].slice(0,-1),metrics,start,end,days,includeMeasurements,
    ...(pair>0&&2*pair<=days?{compareDays:pair}:{})};
}

export function healthSpec(q:HealthRequest){
  return {
    description:"从用户指定的 Apple Health 归档逐项查询 "+q.start+" 至 "+q.end+
      " 的日值。每项调用一次，说明实际覆盖、统计口径与缺口。仅整理数据，不下诊断。",
    parameters:{type:"object",properties:{
      metric:{type:"string",enum:[...q.metrics]},
      days:{type:"integer",minimum:1,maximum:q.days,description:"截至指定结束日的天数，默认 "+q.days+" 天"},
    },required:["metric"],additionalProperties:false},
  };
}
