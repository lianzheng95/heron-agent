import type { PluginToolRisk } from "./plugins/types.js";

// Never treat a source's own payload (including fields named observedAt)
// as the control plane clock. Only format a canonical Store timestamp.
export function localISO(value?:string) {
  if(!value||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))return;
  const date=new Date(value);
  if(!Number.isFinite(date.getTime())||date.toISOString()!==value)return;
  const offset=-date.getTimezoneOffset();
  const pad=(n:number)=>String(n).padStart(2,"0");
  const clock=new Date(date.getTime()+offset*60000).toISOString().slice(0,-1);
  return clock+(offset<0?"-":"+")+pad(Math.floor(Math.abs(offset)/60))+":"+pad(Math.abs(offset)%60);
}

function requested(goal:string){
  return /\b(?:observed|fetched|checked)_at\b|(?:采集|查询|观测|抓取|发现|接收)(?:时间|时刻)/i.test(goal);
}

export function eventClock(goal:string,receivedAt?:string){
  if(!requested(goal))return;
  const time=localISO(receivedAt);
  if(time)return "本条监控事件入队 receivedAt="+time+"。发布时间看来源，后续查询按各自回执时间记录。";
}

export function queryClock(goal:string,tool:string,risk:PluginToolRisk|undefined,observedAt?:string){
  if(risk!=="read"||!requested(goal)||/^(?:read_file|list_files)$|^(?:docs|sheets|slides)_|_search_links$/.test(tool))return;
  const time=localISO(observedAt);
  if(time)return "网关收到本次结果 observedAt="+time+"。源数据采集时间以结果内标注为准。";
}
