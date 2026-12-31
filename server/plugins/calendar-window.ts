// A bounded read of a calendar, not a change to how notifications are polled.
// Only bind unambiguous date ranges with an explicit local time convention.
import type {CalendarEvent} from "./builtin/calendar.js";

export interface CalendarWindow {from:string;to:string;holidays?:true}
const day=86_400_000,offset=8*3_600_000;
const midnight=(date:string)=>Date.parse(date+"T00:00:00+08:00");
function local(at:number){return new Date(at+offset).toISOString().slice(0,16).replace("T"," ");}

export function requestedCalendar(text:string):CalendarWindow|undefined{
  if(!/(?:只|仅)(?:根据|依据|基于|看|查)(?:我的|这个|该|测试)?日历/.test(text)||
     !/北京时间|中国标准时间|Asia\/Shanghai/i.test(text)||
     /UTC|时区转换|夏令时|纽约|东京|伦敦|加州|同时|修改安排|日历之外|另查|不含|排除|之前的|之后的|其他日历|多个日历|所有日历|分别查|CalDAV|样例|示例|假如|如何|再查|还要|并查|邮件|微信|消息|另外|联网|其他来源|结合|修改日程|新建日程/i.test(text))return;
  const ranges=[...text.matchAll(/(\d{4}-\d\d-\d\d)\s*(?:到|至|~|—)\s*(\d{4}-\d\d-\d\d)(?![\dT]|\s+\d\d?:\d\d)/g)];
  if(ranges.length!==1||(text.match(/\d{4}-\d\d-\d\d/g)??[]).length!==2)return;
  const [,from,to]=ranges[0];
  if(![from,to].every(s=>Number.isFinite(midnight(s))&&local(midnight(s)).startsWith(s)))return;
  if(to<from||midnight(to)-midnight(from)>=31*day)return;
  return {from,to};
}

// A named year's public holidays follow civil dates, even when the
// subscription publishes all-day events without a year in their titles.
export function holidayYear(text:string):CalendarWindow|undefined{
  const single=/(?:只|仅)(?:用|使用|查|查询|根据|依据|基于)(?:我(?:的|配置的)|这个|该|已配置的)?(?:中国|法定)?(?:节假日|假期)日历/;
  if(!single.test(text)||!/北京时间|中国标准时间|Asia\/Shanghai/i.test(text)||
     !/放假|调休|补班/.test(text)||!/全年|年度|年\s*(?:\d+\s*个)?(?:法定)?节假日(?:安排|值班|列表|清单|和|与|及)/.test(text))return;
  const rest=text.replace(single,"");
  if(/(?:\d|[一二三四五六七八九十])\s*月|上旬|中旬|下旬|月初|月底|本周|本月|季度|半年|未来|过去|截至|截止|起算|去年|明年|今年|上一年|下一年|跨年查询|前\s*\d+\s*天/.test(rest)||
     /只要|仅需|仅查|只查|单独查|另查|同时|其他日历|多个日历|另一个|结合|对比|示例|假设|样例|邮件|会议|个人日程|时区转换|UTC|CalDAV|纽约|伦敦|东京|夏令时|写入|保存|工作区|附件|文件|排除|除了|仅限|仅列|只列|仅看|只看|不要只|不(?:要|得)?(?:使用|查|读)/i.test(rest))return;
  const years=new Set(text.match(/\d{4}/g));
  if(years.size!==1||/\d{4}[-/.]\d/.test(text))return;
  const year=/(?:^|\D)(20\d\d)\s*年/.exec(text)?.[1];
  if(!year)return;
  return {from:year+"-01-01",to:year+"-12-31",holidays:true};
}

export function calendarSpec(window:CalendarWindow,search:boolean){
  return {
    description:window.holidays?
      window.from.slice(0,4)+"年节假日和补班（北京时间）。"+(search?"按关键词筛选，年份查全年。":"无参数列全年。"):
      window.from+" 至 "+window.to+" 北京时间，含首尾两日和已结束日程。"+
      (search?"在同一批日程内筛选标题、说明或地点。":"先省略参数，按时间列出该范围内的安排、重叠时段与起始日计数。"),
    parameters:{type:"object",properties:{
      ...(search?{query:{type:"string",minLength:1}}:{}),
      limit:{type:"integer",minimum:1,...(window.holidays?{}:{maximum:50})},
      offset:{type:"integer",minimum:0},
      ...(window.holidays?{days:{type:"number",description:"不影响年份"}}:{}),
    },...(search?{required:["query"]}:{}),additionalProperties:false},
  };
}

export interface CalendarSnapshot {events:CalendarEvent[];partial:boolean;holidayTitle?:string}
const windows=new WeakMap<CalendarWindow,{url:string;pending:Promise<CalendarSnapshot>}>();

// Reuse only within the same object issued for one turn. Never share feeds by
// date alone. A failed load may retry, a changed connection needs a new turn.
export async function calendarPage(window:CalendarWindow,url:string,load:()=>Promise<CalendarSnapshot>,
  args:Record<string,unknown>,search:boolean){
  const fail=(text:string)=>({content:[{type:"text" as const,text}],isError:true});
  if(!url)return fail("无法确定唯一的目标日历，请先确认订阅。");
  const previous=windows.get(window);
  if(previous&&previous.url!==url)return fail("日历连接发生变化，请重新查询。");
  const query=search?String(args.query??"").trim().toLowerCase():"";
  if(search&&!query)return fail("请提供关键词，列出全部日程请用 calendar_upcoming。");
  const start=Number(args.offset??0),requested=Number(args.limit??50);
  if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(requested)||requested<1||!window.holidays&&requested>50)
    return fail("offset 需为非负整数，limit 为 1 至 50。");
  const limit=Math.min(requested,50);
  if(Object.keys(args).some(name=>!["days","limit","offset",...(search?["query"]:[])].includes(name)))
    return fail("只可查询本轮日期范围，请使用列出的参数。");
  const current=previous??{url,pending:Promise.resolve().then(load)};
  windows.set(window,current);
  let snapshot:CalendarSnapshot;
  try{snapshot=await current.pending;}
  catch{
    if(windows.get(window)===current)windows.delete(window);
    return fail("指定日历读取失败，请核对订阅和网络。");
  }
  const lo=midnight(window.from),hi=midnight(window.to)+day;
  let partial=snapshot.partial;
  const year=window.from.slice(0,4);
  const byYear=window.holidays&&new RegExp("^"+year+"年?(?:\\s*(?:法定)?节假日)?$").test(query);
  const rows=snapshot.events.flatMap(event=>{
    const at=Date.parse(event.start??""),end=event.end?Date.parse(event.end):at;
    if(!Number.isFinite(at)||!Number.isFinite(end)||end<at){partial=true;return [];}
    if(at>=hi||(end===at?at<lo:end<=lo))return [];
    if(window.holidays&&!/(?:节假日|假期|补班|放假|调休|上班日|法定假日|法定节日)|^(?:元旦|春节|清明|劳动节|端午|中秋|国庆)节?$/.test(event.title)){
      partial=true;return [];
    }
    if(query&&!byYear&&!(event.title+" "+event.location+" "+event.description).toLowerCase().includes(query))return [];
    return [{event,at,end}];
  }).sort((a,b)=>a.at-b.at||a.end-b.end);
  const items=rows.slice(start,start+limit);
  const lines=[window.from+" 至 "+window.to+" 北京时间（含首尾两日），"+(search&&!byYear?"关键词匹配":"窗口内")+
    rows.length+" 项，本页 "+items.length+" 项。"+(start+items.length<rows.length?"下一页 offset="+(start+items.length)+"。":"")];
  if(partial)lines.push(window.holidays?"部分记录未列出或无法完全解析，无法确认完整覆盖。":"订阅存在未解析、重复规则或截断的日程，仅列出可核实的记录，无法确认完整覆盖。");
  if(window.holidays){
    lines.push("仅列标题标明假期或调班的记录，按指定年，结束时刻不含。说明引自 ICS，未访问链接。");
    if(requested>limit)lines.push("每页最多 "+limit+" 项。");
    if(snapshot.holidayTitle)lines.push("日历名："+snapshot.holidayTitle);
    const descriptions=new Map<string,number>();
    const stamp=(t:number)=>local(t).slice(0,10)+" 周"+"日一二三四五六"[new Date(t+offset).getUTCDay()];
    for(const [i,{event,at,end}] of items.entries()){
      const n=start+i+1;
      const detail=event.description.replace(/\s+/g," ").trim();
      const first=descriptions.get(detail);
      const span=!event.end?local(at).slice(10)+" 结束时间未给出":
        at%day===day-offset&&end===at+day?" 全天":
        local(at).slice(10)+" → "+(local(at).slice(0,10)===local(end).slice(0,10)?local(end).slice(11):local(end));
      lines.push("#"+n+" "+stamp(at)+span+" "+event.title.replace(/\s+/g," ")+
        (event.location?" @ "+event.location.replace(/\s+/g," "):"")+
        (!detail?"":first?" 说明同#"+first:"\n  "+detail.slice(0,300)+(detail.length>300?"（截断）":"")));
      if(detail&&!first)descriptions.set(detail,n);
    }
    return {content:[{type:"text" as const,text:lines.join("\n")}]};
  }
  if(args.days!==undefined)lines.push("本轮采用指定的日期范围，未按滚动天数筛选。");
  const counts=new Map<string,number>();
  let overlaps=0;
  for(const [i,{event,at,end}] of items.entries()){
    const date=local(at).slice(0,10);
    if(at>=lo)counts.set(date,(counts.get(date)??0)+1);
    const clean=(s:string)=>s.replace(/\s+/g," ").trim();
    const excerpt=clean(event.description);
    lines.push("#"+(start+i+1)+" "+local(at)+(event.end?" → "+local(end):" 结束时间未给出")+" "+clean(event.title)+
      (event.location?" @ "+clean(event.location):"")+(excerpt?"\n  "+excerpt.slice(0,300)+(excerpt.length>300?"（截断）":""):""));
    for(let j=0;j<i&&at<end;j++){
      const other=items[j];
      if(other.end<=at)continue; // Endpoints are exclusive, including adjacent meetings.
      if(++overlaps<=40)lines.push("本页重叠 #"+(start+j+1)+" 与 #"+(start+i+1)+" "+
        local(Math.max(at,lo))+" 至 "+local(Math.min(end,other.end,hi)));
    }
  }
  if(overlaps>40)lines.push("本页共有 "+overlaps+" 对重叠，已列前 40 对。");
  if(start||items.length<rows.length)lines.push("本页未覆盖整个结果集，跨页重叠需另核对。");
  else if(!search&&counts.size)lines.push("按北京时间起始日计数（不含窗口前开始） "+[...counts].map(([date,n])=>date+" "+n+" 项").join("，"));
  return {content:[{type:"text" as const,text:lines.join("\n")}]};
}
