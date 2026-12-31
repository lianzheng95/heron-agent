import {digest} from "./quality.js";
import type {Candidate,Finding,Verdict} from "./verifier.js";
import {weatherFindings,weatherReports} from "./weather-evidence.js";

type Report=ReturnType<typeof weatherReports>[number];
type Edit={row:number;from:string;to:string;code:"WEATHER_SPREAD"|"WEATHER_COVERAGE"|"WEATHER_PERIOD"|"WEATHER_OUTLOOK"};
const cells=(s:string)=>s.trim().slice(1,-1).split("|").map(c=>c.trim());
const unsafe=/[“”「」『』"\x60?？]|假设|假如|如果|若|举例|例如|示例|据说|引用|旧稿|原文|错误|有误|不应|不是|不能|并非|是否|相比|对比|昨日|历史/;

// A spread is max minus min for each day, then min and max of those
// differences. Don't infer it from the extrema across different dates.
// Require the displayed integer temperatures, not a finer precision alert.
function spread(r:Report){
  const {table:{head,start},days,lines}=r;
  const col=head.findIndex(h=>/^最低(?:气温|温)?\/最高(?:气温|温)?$/.test(h));
  if(col<0||days.length<2)return;
  const values:number[]=[];
  for(const [i,d] of days.entries()){
    const v=cells(lines[start+i])[col].replace(/\s/g,"").replaceAll("−","-");
    const m=/^(-?\d{1,3})(?:°C|℃)?[~～/](-?\d{1,3})(?:°C|℃)$/.exec(v);
    if(!m||Number(m[1])!==d.low||Number(m[2])!==d.high)return;
    values.push(Number(m[2])-Number(m[1]));
  }
  const low=Math.min(...values),high=Math.max(...values);
  const edits:Edit[]=[];
  for(const [row,from] of lines.entries()){
    if(row<start+days.length||!from.includes("温差")||unsafe.test(from)||from.startsWith("|")||
      /周末|周[一二三四五六日天]|今天|明天|后天|今晚|当天|其中|部分|多数|通常|可能|预计|大多|一般|夜间温差|体感|时段|范围外|[日月号]|[0-9一二两三四五六七]天/.test(from.replaceAll("逐日","").replaceAll("各日",""))||
      !/^(?:- |\* )?(?:\*\*[^*]{1,10}\*\*[：:])?[^。；]{0,16}(?:昼夜温差|白天最高.{0,4}夜间最低差|逐日最高温与最低温差)/.test(from))continue;
    const matches=[...from.matchAll(/(?:昼夜温差|白天最高(?:温)?(?:和|与)夜间最低(?:温)?差|逐日最高温与最低温差)(?:为|约为?|在)?\s*(\d{1,2})\s*[~～–—至-]\s*(\d{1,2})(?:°C|℃)(?=[，。,；;）\s]|$)/g)];
    if(matches.length!==1)continue;
    const [m]=matches;
    const prefix=from.slice(0,m.index);
    const section=lines.slice(start+days.length,row).reverse().find(l=>/^#{1,6}\s/.test(l));
    if(/\d|若|会有|可达|可能|正常|典型|通常|上限|下限|建议|警戒|需要|需注意|阈值|以往|室内/.test(prefix)||
      section&&/周末|周[一二三四五六日天]|今天|明天|时段|[0-9][月日号\-\/]/.test(section)||
      Number(m[1])===low&&Number(m[2])===high)continue;
    const to=from.replace(m[0],"按逐日表计算的昼夜温差为 "+(low===high?low:low+"–"+high)+"°C");
    edits.push({code:"WEATHER_SPREAD",row,from,to});
  }
  if(edits.length!==1)return;
  const [edit]=edits;
  const issue:Finding={target:r.target,code:edit.code,detail:"第 "+(edit.row+1)+" 行的温差范围与逐日表不符。逐日最高减最低依次为 "+
    values.join("、")+"°C，最小 "+low+"°C，最大 "+high+"°C。请核对计算范围和相关建议。"};
  return {edit,issue};
}

export function spreadFindings(x:Candidate,fields?:Finding[]){
  if(!x.answer.includes("温差")&&!Object.values(x.documents).some(v=>v.includes("温差")))return [];
  // Reconcile direct observations before relying on any derived range
  // from that table. The corrected table is always checked again.
  const invalid=new Set((fields??weatherFindings(x)).filter(f=>f.code==="WEATHER_VALUE").map(f=>f.target));
  return weatherReports(x).flatMap(r=>invalid.has(r.target)?[]:spread(r)?.issue??[]);
}

// A count alone doesn't identify a date range. Bind the immediately
// preceding advice table to a consecutive subset of the validated forecast.
function advicePeriod(r:Report,row:number,n:number){
  let end=row-1;
  // Only allow sibling advice in the same section. Never cross a section
  // heading, another date, or a location comparison to locate the table.
  while(end>0&&!r.lines[end].startsWith("|")){
    const s=r.original[end].trim();
    if(row-end>8||s&&(!/^\*\*(?:穿衣|保暖|衣着|装备|服装)(?:（[^）]*）)?\*\*[：:]/.test(s)||
      /周[一二三四五六日末]|\d[月日/\-]|[今明后]天|降水|[城地]市/.test(s)))return;
    end--;
  }
  const head=end-n-1;
  if(head<r.table.start+r.days.length)return;
  const block=r.lines.slice(head,end+1);
  if(!block.every(l=>/^\|[^\\\x60]+\|$/.test(l.trim())))return;
  const header=cells(block[0]);
  if(header[0]!=="日期"||!header.includes("天气")||!header.some(h=>/^(结论|建议|出行建议)$/.test(h))||
     !cells(block[1]).every(v=>/^:?-+:?$/.test(v))||block.some(l=>cells(l).length!==header.length))return;
  const subset:Report["days"]=[];
  for(const line of block.slice(2)){
    const m=/^(?:(\d{4})[-/])?(\d\d)[-/](\d\d)(?:\s*[（(]?周([一二三四五六日天])[）)]?)?$/.exec(cells(line)[0]);
    if(!m)return;
    const index=r.days.findIndex(d=>d.date.endsWith((m[1]?m[1]+"-":"")+m[2]+"-"+m[3]));
    const d=r.days[index];
    if(!d||subset.length&&r.days[index-1]!==subset.at(-1)||
      m[4]&&"日一二三四五六"[new Date(d.date).getUTCDay()]!==m[4].replace("天","日"))return;
    const p=/降水概率\s*(\d+)%/.exec(cells(line)[header.indexOf("天气")]);
    if(p&&d.probability!==Number(p[1]))return;
    subset.push(d);
  }
  return subset;
}

function probabilityEdits(r:Report){
  const edits:Edit[]=[];
  const available=r.days.flatMap(d=>d.probability??[]);
  if(!available.length||available.length===r.days.length)return [];
  for(const [row,from] of r.lines.entries()){
    if(row<r.table.start+r.days.length||!from.includes("降水概率")||unsafe.test(from)||from.startsWith("|"))continue;
    const advice=/^((?:- )?(?:\*\*)?(?:带伞|雨具|带伞建议)(?:\*\*)?[：:]\s*)([2-7二两三四五六七])天(?:的)?降水概率(?:都|均|全都)(?:很|较|偏)?低(?:（(\d{1,3})%\s*或(?:没数据|未返回)）)?，(?:\*\*)?(?:不用|无需|不必)带雨?伞(?:\*\*)?。((?:可以|建议|也可)带[^。！？]{0,32}伞[^。！？]{0,32}。)?$/.exec(from);
    if(advice){
      const n=Number(advice[2])||"零一二三四五六七".indexOf(advice[2].replace("两","二"));
      const subset=advicePeriod(r,row,n);
      if(!subset||!subset.some(d=>d.probability===undefined)||
         advice[3]&&!subset.some(d=>d.probability===Number(advice[3])))continue;
      const dates=subset.map(d=>d.date.slice(5)+" "+(d.probability==null?"未返回":d.probability+"%"));
      const to=advice[1]+"降水概率分别为 "+dates.join("、")+"。出门前请再查当天预报。"+(advice[4]??"");
      edits.push({row,from,to,code:"WEATHER_COVERAGE"});
      continue;
    }
    if(r.days.length!==7||available.length<2||!from.startsWith("- ")||from.split("降水概率").length!==2)continue;
    const m=/(?:降水概率\s*(\d{1,3})%\s*(?:，|是|为)?(?:全周|本周|整周)最([高低])|(?:全周|本周|整周)降水概率最([高低])（(\d{1,3})%）)(?=[，。；]|$)/.exec(from);
    if(!m)continue;
    const percent=Number(m[1]??m[4]),extreme=m[2]??m[3];
    if(percent!==(extreme==="高"?Math.max(...available):Math.min(...available)))continue;
    const dates=[...from.matchAll(/(?<!\d)(\d{2})[-/](\d{2})(?!\d)/g)];
    if(dates.length>1||dates.some(d=>!r.days.some(day=>day.date.endsWith(d[0].replace("/","-"))&&day.probability===percent)))continue;
    const to=from.replace(m[0],"降水概率 "+percent+"%，在有数据的 "+available.length+" 天中最"+extreme);
    edits.push({row,from,to,code:"WEATHER_COVERAGE"});
  }
  return edits;
}

const same=(a:Finding,b:Finding)=>a.code===b.code&&a.target===b.target&&a.detail===b.detail;

// Daily ranges give no temperature for a particular part of that day.
// A time suggestion by itself, or advice conditional on a threshold, is fine.
const subday=/(凌晨|清晨|早晨|早上|上午|中午|午间|下午|傍晚|晚上|夜里)(?:的)?(?:气温|温度)?(?:最高|最低)?(?:是|为|约为?|大约|在)?\s*[−+-]?\d{1,3}(?:\.\d+)?\s*(?:°C|℃)(?:\s*(?:左右|上下))?/g;
const ignoreTime=/[「」『』“”"\x60<>?？]|若|如果|当.*时[，,]|示例|假设|例如|预案|估算|估计|举例|猜测|推测|推算|假定|条件|并非|不是|无法|不能|未提供|没有提供|假如|室内温度|昨天|昨日|实测|当前|体感温度|时段预报|逐小时|小时级|历史/;
function periodEdits(r:Report){
  const edits:Edit[]=[];
  for(const [row,from] of r.lines.entries()){
    if(row<r.table.start+r.days.length||!from.startsWith("|")||!from.endsWith("|")||from.includes("\\")||from.includes("\x60"))continue;
    let head=row-1;
    while(head>r.table.start+r.days.length&&r.lines[head].startsWith("|")&&row-head<=r.days.length+1)head--;
    const header=cells(r.lines[head+1]??"");
    if(header[0]!=="日期"||header.length!==cells(from).length||row-head<3||
      !header.some(h=>/建议|穿衣|出门|出行|带伞|户外|保暖/.test(h))||
      header.some(h=>/历史|地区|地点|城市|实测|记录|对比|条件|假设|室内温度/.test(h))||
      !cells(r.lines[head+2]).every(s=>/^:?-+:?$/.test(s)))continue;
    const parts=from.split("|");
    const date=/^(?:(\d{4})[-/])?(\d\d)[-/](\d\d)(?:\s*[（(]?周([一二三四五六日天])[）)]?)?$/.exec(parts[1].trim());
    if(!date)continue;
    const day=r.days.find(d=>d.date.endsWith((date[1]?date[1]+"-":"")+date[2]+"-"+date[3]));
    if(!day||day.low==null||day.high==null||date[4]&&"日一二三四五六"[new Date(day.date).getUTCDay()]!==date[4].replace("天","日"))continue;
    let changes=0;
    for(let i=2;i<parts.length-1;i++){
      if(ignoreTime.test(parts[i]))continue;
      parts[i]=parts[i].replace(subday,(raw,period:string,at:number,s:string)=>{
        const prefix=s.slice(0,at),suffix=s.slice(at+raw.length);
        if(!/(?:^|[。；，：])\s*$/.test(prefix)||!/^([，。；、]|[ \t]*$|也(?:别|不|要|应|需|建议))/.test(suffix))return raw;
        changes++;
        return period+"气温未单独提供"+(suffix.startsWith("也")?"，":"");
      });
    }
    if(changes)edits.push({code:"WEATHER_PERIOD",row,from,to:parts.join("|")});
  }
  return edits;
}

// Zero forecast millimetres are not a guarantee. Retain the probability,
// measured amount and advice, changing only the categorical statement.
function outlookEdits(r:Report){
  const {days,lines,table}=r;
  if(days.length!==7||!days.every(d=>d.rain===0&&d.probability!==undefined)||!days.some(d=>(d.probability??0)>0))return [];
  const weekend=days.filter(d=>[5,6,0].includes(new Date(d.date).getUTCDay()));
  const nearby=Date.parse(weekend.at(-1)!.date)-Date.parse(weekend[0].date)===2*86400000&&weekend.some(d=>(d.probability??0)>0);
  const fullWeek=new Date(days[0].date).getUTCDay()===1;
  const edits:Edit[]=[];
  for(const [row,from] of lines.entries()){
    if(row<table.start+days.length||/^[\s|#>]|[|<>“”「」"\x60?？]|若|假如|如果|只要|例如|示例|历史|上周|下周|实况|实测|昨天|原文|并非|未必|不能|保证|假设|就算|引用/.test(from))continue;
    const to=from.replace(/(^|[，。；：]\s*|[：:]\*\* *)(这个周末|周末三天|本周末|未来七天|未来7天|本周|全周|降水量均为 *0\.0 *mm，)(?:都|均)?没有(雨雪|降水)(?=，|。|；|$)/g,
      (raw,prefix:string,scope:string,what:string)=>scope.includes("周末")&&!nearby||/^(本周|全周)$/.test(scope)&&!fullWeek?
        raw:prefix+scope+"预计无明显"+what);
    if(from!==to)edits.push({row,from,to,code:"WEATHER_OUTLOOK"});
  }
  return edits;
}

export function periodFindings(x:Candidate):Finding[]{
  if(!x.receipts.some(r=>r.tool==="weather_forecast")||x.receipts.some(r=>
    r.tool!=="weather_forecast"&&r.tool!=="write_file"||r.status!=="ok")||
    x.contract.inputs.length||/模拟|假设|逐字|原样|小时|分时|实测|多地|两地|历史同期/.test(x.contract.goal)||
    !/天气工具|天气预报|weather_forecast/.test(x.contract.goal))return [];
  const reports=weatherReports(x);
  if(!reports.length)return [];
  const out:Finding[]=[];
  const finding=(target:string,line:number):Finding=>({target,code:"WEATHER_PERIOD",
    detail:"第 "+line+" 行给出了特定时段的气温。回执只有当前观测和逐日预报，不能把全天极值或估计值当作分时预报。请保留逐日数据，核对相关建议。"});
  for(const r of reports){
    for(const edit of periodEdits(r))out.push(finding(r.target,edit.row+1));
    if(/不确定|确定事实|绝对/.test(x.contract.goal))for(const e of outlookEdits(r)){
      out.push({target:r.target,code:e.code,detail:"第 "+(e.row+1)+" 行断言没有降水。预报量为 0.0 mm，但该期间仍有非零降水概率。保留数值并注明预报的不确定性。"});
    }
  }
  if(!reports.some(r=>r.target==="答复")&&!/~~~|\x60{3}/.test(x.answer)){
    for(const [i,line] of x.answer.split("\n").entries()){
      if(!/^(?:[-*] |\d+[.、] )/.test(line)||ignoreTime.test(line))continue;
      const earlier=line.matchAll(subday);
      for(const match of earlier){
        if(!/(?:^|[，。；：])\s*$/.test(line.slice(0,match.index))||!/^([，。；、]|\s*$)/.test(line.slice(match.index!+match[0].length)))continue;
        if(reports[0].days.some(d=>line.includes(d.date.slice(5)))){out.push(finding("答复",i+1));break;}
      }
    }
  }
  return out.slice(0,6);
}

export const summaryIssue=(i:Finding)=>i.code==="WEATHER_SPREAD"||i.code==="WEATHER_COVERAGE"||i.code==="WEATHER_PERIOD"||i.code==="WEATHER_OUTLOOK";

// Only change a previously flagged line still present in the proposal.
// Any other reviewer objection must have its own repair attempt. Preserve
// the staged workspace and the actual first claim until approval.
export function weatherSummaryPatch(before:Candidate,next:Candidate,v:Verdict,allowed:string[]){
  if(v.decision!=="REPAIR_REQUIRED"||!v.issues.some(summaryIssue))return;
  const original=[...weatherFindings(before),...spreadFindings(before),...periodFindings(before)];
  if(v.issues.some(i=>summaryIssue(i)&&!original.some(o=>same(i,o))))return;
  const issues=[...weatherFindings(next),...spreadFindings(next),...periodFindings(next)];
  if(!issues.length||issues.some(i=>!summaryIssue(i)||!original.some(j=>same(i,j))||!v.issues.some(j=>same(i,j))))return;
  const targets=new Set(issues.map(i=>i.target));
  if(targets.size!==1)return;
  const [target]=targets;
  if(target!=="答复"&&(!allowed.includes(target)||!next.contract.outputs.includes(target)||
    next.contract.inputs.includes(target)||next.receipts.some(r=>r.path===target&&r.writeMode==="append")))return;
  const r=weatherReports(next).find(r=>r.target===target);
  if(!r)return;
  const old=target==="答复"?before.answer:before.documents[target];
  const edits:Edit[]=[];
  if(issues.some(i=>i.code==="WEATHER_COVERAGE"))edits.push(...probabilityEdits(r));
  if(issues.some(i=>i.code==="WEATHER_PERIOD")){
    const periods=periodEdits(r);
    if(periods.length!==issues.filter(i=>i.code==="WEATHER_PERIOD").length)return;
    edits.push(...periods);
  }
  if(issues.some(i=>i.code==="WEATHER_OUTLOOK")){
    const outlook=outlookEdits(r);
    if(outlook.length!==issues.filter(i=>i.code==="WEATHER_OUTLOOK").length)return;
    edits.push(...outlook);
  }
  const temp=spread(r);
  if(temp)edits.push(temp.edit);
  if(!edits.length||new Set(edits.map(e=>e.row)).size!==edits.length)return;
  const prior=old?.split(/\r?\n/);
  for(const edit of edits){
    const originalLine=prior?.[edit.row]?.trimEnd();
    if(originalLine!==edit.from){
      // A revision elsewhere on the line can coexist with the exact
      // original first sentence. Never apply an edit in the changed suffix.
      const end=edit.from.indexOf("。");
      if(edit.code!=="WEATHER_OUTLOOK"||end<0||!originalLine?.startsWith(edit.from.slice(0,end+1))||
        edit.to.slice(edit.to.indexOf("。"))!==edit.from.slice(end))return;
    }
    r.original[edit.row]=edit.to+r.original[edit.row].slice(edit.from.length);
  }
  const text=r.original.join("");
  let answer=next.answer;
  if(target==="答复")answer=text;
  else{
    if(edits.some(e=>e.code==="WEATHER_OUTLOOK")&&/没有雨雪|没有降水|不会下雨/.test(answer))return;
    if(edits.some(e=>e.code==="WEATHER_PERIOD")){
      if(/中午|午间|分时|逐时|时段/.test(answer))return;
      if(/^已核对并修正一处/.test(answer)&&/。报告其余(?:日期|量值|来源|说明|不确定性|和|、|与){1,14}不变。$/.test(answer)){
        answer=answer.replace(/^已核对并修正一处/,"已核对并修正").replace(/。报告其余[^。]+不变。$/,"。报告也注明了逐日预报没有提供分时气温。");
      }
      if(/一处|一项|只修改|仅调整|仅修正|无其他/.test(answer))return;
    }
    if(edits.some(e=>e.code==="WEATHER_COVERAGE")){
      if(/降水概率|不必带|不用带|带伞不是|无需带/.test(answer))return;
      answer=answer.replace(/(?<=。)其余(?:天气|数据|日期|说明|和|、|与|出行|建议|内容){1,12}(?:保持不变|未改动)。$/,"另按逐日预报修正了降水概率的判断范围。");
    }
    if(/(?:不变|未改动|未修改|没有改动|仅修改|只改了)/.test(answer)||
       edits.some(e=>e.code==="WEATHER_SPREAD")&&answer.includes("温差"))return;
  }
  const documents=target==="答复"?next.documents:{...next.documents,[target]:text};
  const final={...next,documents,answer};
  if(weatherFindings(final).length||spreadFindings(final).length||periodFindings(final).length)return;
  return {answer,files:target==="答复"?[]:[{path:target,text}],
    changes:edits.map(e=>({target,line:e.row+1,code:e.code,before:digest(e.from),after:digest(e.to)}))};
}
