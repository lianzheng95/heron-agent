import type {Sample} from "./observation-delta.js";
import type {RailTicket} from "./plugins/builtin/life/kit.js";

type Route={date:string;from:string;to:string;seatType:string};

// Only a fixed date, exact stations, one class and a route-wide transition.
// Leave train-specific conditions, seat minima and flexible dates to the agent.
export function railPlan(text:string): Route|undefined {
  const m=/^(?:观察|监测|跟踪|追踪|查询)(\d{4}-\d\d-\d\d)([\p{Script=Han}A-Z]{2,12}?)(?:到|至|→)([\p{Script=Han}A-Z]{2,12}?)(?:的)?(二等座|一等座|商务座|硬座|软卧|硬卧)余票[，,。]?(?:只有|仅)(?:在)?从无票变为可买(?:时)?才(?:提示|提醒|通知)(?:[，。]|$)/u.exec(text);
  if(!m||/仅看|某次列车|指定车次|出发时段|直达|数量门槛|候补|指定时间|换乘|经停|[GCDKZT]\d+/i.test(text))return;
  const [,date,from,to,seatType]=m;
  const day=Date.parse(date+"T00:00:00Z");
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==date||from===to)return;
  return {date,from,to,seatType};
}

export function railScope(r:Record<string,unknown>){
  return JSON.stringify(["12306",r.date,r.from,r.to,r.seatType]);
}

export function seatAvailable(value:string,minimum:number){
  const text=value.trim();
  return text==="有"||(/^\d+$/.test(text)&&Number(text)>=minimum);
}

export const railStates=["无票","可买","有余票但不可买"];
export function railSample(route:Route,tickets:RailTicket[],at=new Date().toISOString()){
  const seen=new Set<string>(),lines:string[]=[],examples:string[]=[];
  let yes=0,no=0,blocked=0,unknown=0;
  for(const t of tickets){
    if(!/^[A-Z0-9]{1,12}$/i.test(t.trainCode)||!/^\d\d:\d\d$/.test(t.departTime))return;
    const key=t.trainCode+" "+t.departTime;
    if(seen.has(key))return;
    seen.add(key);
    const seat=t.seats[route.seatType]?.trim()??"";
    const stock=seatAvailable(seat,1);
    if(stock&&t.canBuy){
      yes++;
      if(examples.length<3)examples.push(key+" 余票 "+seat+"，可买");
    }else if(stock)blocked++;
    else if(seat==="无"||/^0+$/.test(seat))no++;
    else unknown++;
    if(!/^(?:有|无|\d{1,6}|候补|--?|\*|)$/u.test(seat))return;
    lines.push(key+" 余票 "+(seat||"未提供")+"，购票标志 "+(t.canBuy?"Y":"N"));
  }
  // A partial result can prove availability, but cannot establish "sold out".
  if(!lines.length||(!yes&&unknown))return;
  const state=yes?"可买":blocked?"有余票但不可买":"无票";
  const sample:Sample={kind:"status",scope:railScope(route),items:[
    {key:"状态",value:state,stamp:at},{key:"精确站对车次",value:lines.length},
    {key:"可买车次",value:yes},{key:"有余票但不可买车次",value:blocked},
    {key:"无票车次",value:no},{key:"票数未明确车次",value:unknown},
    {key:"可买示例",value:examples.join("；")||"无"}
  ]};
  return {sample,detail:lines.join("\n")};
}
