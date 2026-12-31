import {requestedCalendar,type CalendarWindow} from "./plugins/calendar-window.js";
import {digest,type Receipt} from "./quality.js";
import {inspect,markdownBudget,type Candidate} from "./verifier.js";

// Require all printed intervals to match a single calendar result. This is
// only a consistency check. A search result cannot prove complete coverage.
function intervals(r:Receipt,w:CalendarWindow){
  const s=r.excerpt;
  if(!s||r.status!=="ok"||r.clipped||r.redacted||digest(s)!==r.outputHash)return;
  const entries:string[]=[];
  if(r.tool==="calendar_upcoming"&&s.startsWith(w.from+" 至 "+w.to+" 北京时间")){
    const n=s.match(/窗口内(\d+) 项，本页 \1 项。/);
    if(!n||/未覆盖|未解析|截断|下一页/.test(s))return;
    for(const [,date,start,to,end] of s.matchAll(/^#\d+ (\d{4}-\d\d-\d\d) (\d\d:\d\d) → (\d{4}-\d\d-\d\d) (\d\d:\d\d) /gm)){
      if(to!==date)return;
      entries.push(date+" "+start+" "+end);
    }
    if(entries.length!==Number(n[1]))return;
  }else if(r.tool==="calendar_search"){
    const n=s.match(/^找到 (\d+) 项相关日程：\n/);
    if(!n)return;
    const matches=[...s.matchAll(/^- (\d{4}-\d\d-\d\d) (\d\d:\d\d):00Z → (\d\d:\d\d) /gm)];
    if(matches.length!==Number(n[1]))return;
    for(const [,date,start,end] of matches){
      if(start>=end)return; // Incomplete or ambiguous day boundary.
      const times=[start,end].map(t=>Date.parse(date+"T"+t+":00Z")+8*3600000);
      if(!times.every(Number.isFinite))return;
      const [a,b]=times.map(t=>new Date(t).toISOString());
      const day=a.slice(0,10);
      if(day!==b.slice(0,10))return;
      if(day>=w.from&&day<=w.to)entries.push(day+" "+a.slice(11,16)+" "+b.slice(11,16));
    }
  }
  return entries;
}

// Preserve the range, every weekday, exact event text and the entire notes
// section. Only uniform day groups are eligible. Never shorten partial prose.
export function calendarLayout(x:Candidate){
  const {goal,inputs,outputs}=x.contract;
  if(x.stage!=="reply"||inputs.length||outputs.length||x.pending||x.silentRow||x.plannedMarkdown||
     x.officeItems||x.actions?.length||Object.keys(x.documents).length||!x.receipts.length||
     x.receipts.some(r=>!/^calendar_(upcoming|search)$/.test(r.tool))||
     !/按天|逐日|按日/.test(goal)||/格式|模板|原样|逐字|保留|加粗|标题|列表|项目符号|表格|完整日期|月日|每行|逐行|不许改|不要改写|不得改写|YYYY|MM\/DD/i.test(goal))return;
  const w=requestedCalendar(goal);
  if(!w||w.from.slice(0,7)!==w.to.slice(0,7)||w.from===w.to)return;
  const limit=markdownBudget(x);
  if(!limit||limit.target!=="答复"||limit.bodyOnly||limit.actual<=limit.limit)return;
  const sep=x.answer.includes("\r\n")?"\r\n":"\n";
  const lines=x.answer.split(sep);
  if(/[\x60~<>\\]|\r(?!\n)/.test(x.answer))return;
  const title=lines[0].match(/^(#{1,3} )(\d{1,2})\/(\d{1,2})[–—-](?:(\d{1,2})\/)?(\d{1,2})(\s*(?:安排|日程|日程安排)?（北京时间）)$/);
  const month=Number(w.from.slice(5,7)),from=Number(w.from.slice(8)),to=Number(w.to.slice(8));
  if(!title||Number(title[2])!==month||Number(title[3])!==from||
     (title[4]&&Number(title[4])!==month)||Number(title[5])!==to)return;
  const days=new Map<number,string>(),events=new Set<number>(),slots:string[]=[];
  let i=1;
  for(let day=from;day<=to;day++){
    if(lines[i++]!=="")return;
    const m=lines[i]?.match(/^\*\*(\d{1,2})\/(\d{1,2}) (周[一二三四五六日天])\*\*(：无(?:安排|日程|事项))?$/);
    const date=w.from.slice(0,8)+String(day).padStart(2,"0");
    if(!m||Number(m[1])!==month||Number(m[2])!==day||
       m[3].replace("天","日")!=="周"+"日一二三四五六"[new Date(date).getUTCDay()])return;
    days.set(i++,day+"日 "+m[3]+(m[4]??""));
    const first=i;
    while(lines[i]?.startsWith("- ")){
      const item=lines[i].match(/^- ((?:[01]\d|2[0-3]):[0-5]\d)[–—-]((?:[01]\d|2[0-3]):[0-5]\d) \S/);
      if(m[4]||!item||item[1]>=item[2])return;
      slots.push(date+" "+item[1]+" "+item[2]);
      events.add(i++);
    }
    if(i===first&&!m[4])return;
  }
  if(!slots.length||(lines[i]!==undefined&&lines[i]!=="")||
    lines.slice(i).some(s=>/^(?:\*\*|#{1,6} )?\d{1,2}[月/]|^- \d\d:\d\d/.test(s)))return;
  const receipt=x.receipts.findIndex(r=>{
    const rows=intervals(r,w);
    return rows?.length===slots.length&&rows.every((v,j)=>v===slots[j]);
  });
  if(receipt<0)return;
  // Prefer keeping the list. If needed, give each time range a separate
  // Markdown paragraph so renderers cannot join two appointments.
  const revised=lines.map((s,j)=>days.get(j)??s);
  revised[0]=title[1]+month+"月"+from+"–"+to+"日"+title[6];
  for(const paragraphs of [false,true]){
    const answer=revised.map((s,j)=>paragraphs&&events.has(j)?sep+s.slice(2):s).join(sep);
    const next=markdownBudget({...x,answer});
    if(!next||next.actual>limit.limit)continue;
    const verdict=inspect(x);
    if(verdict.decision!=="REPAIR_REQUIRED"||verdict.issues.length!==1||verdict.issues[0].code!=="MARKDOWN_LENGTH")return;
    return {verdict,patch:{answer,files:[]},layout:{operation:receipt+1,days:days.size,events:events.size,
      paragraphs,original:limit.actual,revised:next.actual,limit:limit.limit,before:digest(x.answer)}};
  }
}
