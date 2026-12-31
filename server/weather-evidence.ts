import {digest,type Receipt} from "./quality.js";
import type {Candidate,Finding,Verdict} from "./verifier.js";

type Metric="probability"|"rain"|"wind";
type Day={date:string;low?:number;high?:number;probability?:number;rain?:number;wind?:number};
const metrics:Record<Metric,{name:string;unit:string}>={
  probability:{name:"降水概率",unit:"%"},rain:{name:"降水量",unit:"mm"},wind:{name:"最大风速",unit:"km/h"}
};

// Use only what the agent actually received. Older tool versions omitted
// absent columns. A current observation and an alert are not daily records.
export function forecastDays(receipts:Receipt[]):Day[]|undefined{
  let output:string|undefined,days:Day[]|undefined;
  for(const op of receipts){
    if(op.tool!=="weather_forecast"||op.status!=="ok")continue;
    if(!op.excerpt||op.clipped||op.redacted||op.outputHash!==digest(op.excerpt)||
       output&&output!==op.excerpt)return;
    output=op.excerpt;
    const parts=output.split("\n\n未来预报：\n");
    if(parts.length!==2||!/^[^\n]+ 当前：/.test(parts[0]))return;
    const expected=op.parameters?.days??3;
    const lines=parts[1].split("\n");
    if(!Number.isInteger(expected)||lines.length!==expected||lines.length>7)return;
    days=[];
    for(const raw of lines){
      // Earlier reports placed the probability in parentheses after mm.
      const line=raw.replace(/( · 降水 \d+\.\dmm) \((\d{1,3})%\)$/,"$1 · 降水概率 $2%");
      const m=/^- (\d{4}-\d\d-\d\d)：(?:[\u4e00-\u9fff]{1,16}|气象码 \d{1,3})(?: · (-?\d+)~(-?\d+)°C)?(?: · (?:降水 (\d+\.\d)mm|降水量未返回))?(?: · (?:降水概率 (\d{1,3})%|降水概率未返回))?(?: · (?:最大风速 (\d+\.\d) km\/h|最大风速未返回))?$/.exec(line);
      if(!m)return;
      const date=m[1],ms=Date.parse(date);
      if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==date||
         days.length&&ms-Date.parse(days.at(-1)!.date)!==86400000)return;
      const value=(index:number)=>m[index]===undefined?undefined:Number(m[index]);
      const d={date,low:value(2),high:value(3),rain:value(4),probability:value(5),wind:value(6)};
      if((d.probability??0)>100||d.low!=null&&d.high!=null&&d.low>d.high||
         Object.values(d).some(n=>typeof n==="number"&&!Number.isFinite(n)))return;
      days.push(d);
    }
  }
  return days;
}

const rawCells=(line:string)=>line.trim().slice(1,-1).split("|");
const trim=(s:string)=>s.trim().replace(/^\*\*([^*]+)\*\*$/,"$1");
const plain=(s:string)=>trim(s).replaceAll("−","-").replace(/\s/g,"");
const dateOf=(s:string)=>{
  const m=/^(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})日?(?:[（(]?周[一二三四五六日天][）)]?)?$/.exec(plain(s));
  return m&&(m[1]?m[1]+"-":"")+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
};

// Bind only a single contiguous table whose entire date column agrees
// with the tool's ordered dates. Match headings rather than column indices.
function weatherTable(lines:string[],days:Day[]){
  const tables=[];
  for(let i=0;i+days.length+1<lines.length;i++){
    if(!/^\|.*\|$/.test(lines[i].trim()))continue;
    const head=rawCells(lines[i]).map(plain);
    const date=head.indexOf("日期");
    if(date<0||!head.some(h=>/^(?:白天)?天气(?:状况)?$/.test(h))||new Set(head).size!==head.length||
      head.some(h=>/城市|地点|地区|来源|历史|往年|对照|站点/.test(h)))continue;
    const block=lines.slice(i,i+2+days.length);
    if(!block.every(s=>/^\|.*\|$/.test(s.trim())&&!/[\\\x60]/.test(s)&&rawCells(s).length===head.length)||
      !rawCells(block[1]).every(s=>/^:?-+:?$/.test(s.trim()))||lines[i+2+days.length]?.trim().startsWith("|"))continue;
    if(!days.every((d,k)=>{
      const label=dateOf(rawCells(block[k+2])[date]);
      return label===d.date||label===d.date.slice(5);
    }))continue;
    tables.push({head,start:i+2});
  }
  if(tables.length===1)return tables[0];
}

function overclaim(lines:string[],days:Day[],target:string):Finding|undefined{
  const observed=days.filter(d=>d.probability!==undefined);
  if(days.length<2||observed.length===days.length)return;
  const numbers="零一二三四五六七";
  let section:Day|undefined;
  for(const [i,raw] of lines.entries()){
    if(!raw||raw.trim().startsWith("|")){section=undefined;continue;}
    const label=dateOf(trim(raw).replace(/^#{1,6}\s+/,""));
    if(label){
      section=days.find(d=>d.date===label||d.date.slice(5)===label);
      continue;
    }
    if(!/^\s*[-*] /.test(raw)||/\d{1,2}[-/月]\d{1,2}|昨日|明天|相比|对比|其余|另一天/.test(raw))section=undefined;
    const line=raw.replaceAll("**","").replace(/\s+/g,"");
    for(const s of line.split(/[。！；;]/)){
      if(!s.includes("降水概率")||/已返回|有值|有数值|有数据的|给出的|仅限|例[子如]|举例|假如|假设|若|如果|不是|不能|不可|不等于|并非|无法|不代表|不应|未必|没有依据|没有说|有误|错误|误称|不宜|不能说|是否|“|”|「|」|["\x60？?]/.test(s))continue;
      if(section&&section.probability===undefined&&/(?:^|[-,，：:])降水概率(?:为|是|很|偏|较|非常)?(?:低|高|零|不高|很小|\d{1,3}%)(?:$|[，,])/.test(s))
        return {code:"WEATHER_COVERAGE",target,detail:"第 "+(i+1)+" 行判断了 "+section.date+" 的降水概率，逐日预报未提供该值。请说明缺口并核对建议。"};
      const rank=days.length===7&&/(?:全周|本周|整周|[七7]天)(?:的)?降水概率(?:为|是)?最[高低]|降水概率(?:为)?\d{1,3}%(?:，|,)?(?:是|为)?(?:全周|本周|整周|[七7]天)最[高低]/.test(s);
      const count=/(?:^|[，,：:])(?:连续|这|未来|周末)?([2-7二两三四五六七])天(?:的)?降水概率(?:都|均|全部|全都)(?:为|是|偏|很|较|非常)?(?:低|高|零|不高|很小|\d{1,3}%)/.exec(s);
      const n=count?Number(count[1])||numbers.indexOf(count[1].replace("两","二")):0;
      if(!rank&&(!n||n<=observed.length||n>days.length))continue;
      return {code:"WEATHER_COVERAGE",target,detail:"第 "+(i+1)+" 行超出了可核实的降水概率范围。"+
        days.length+" 天只有 "+observed.length+" 天给出概率"+(observed.length?"（"+observed.map(d=>d.date+" "+d.probability+"%").join("、")+"）":"")+
        "。限于有值日期作比较，缺值不能当成高低概率。请同时核对相关建议。"};
    }
  }
}

type Correction={target:string;body:string;fixed:string;issues:Finding[]};
function checkTable(lines:string[],table:{head:string[];start:number},days:Day[],target:string){
  const issues:Finding[]=[];
  const {head,start}=table;
  for(const [index,d] of days.entries()){
    const row=start+index,parts=lines[row].split("|");
    const problem=(column:string,value:string)=>issues.push({target,code:"WEATHER_VALUE",
      detail:d.date+" "+column+"与逐日预报不符，回执为"+value+"。请一并核对相关建议。"});
    for(const [col,h] of head.entries()){
      const original=parts[col+1],v=plain(original);
      const key:Metric|undefined=h==="降水概率"?"probability":h==="降水量"?"rain":h==="最大风速"?"wind":undefined;
      if(key){
        const {name,unit}=metrics[key],expected=d[key];
        const missing=/^(?:工具)?未返回$/.test(v);
        const number=v.endsWith(unit)?v.slice(0,-unit.length):"";
        if(!missing&&!/^\d{1,5}(?:\.\d{1,2})?$/.test(number))continue;
        if(missing?expected===undefined:expected===Number(number))continue;
        const value=expected===undefined?"未返回":(key==="probability"?String(expected):expected.toFixed(1))+(key==="wind"?" ":"")+unit;
        problem(name,value);
        parts[col+1]=original.replace(trim(original),value);
      }else if(h==="降水"){
        const rain=/^(\d{1,5}(?:\.\d+)?)mm[，,](?:降水)?概率(\d{1,3})%$/.exec(v);
        if(!rain)continue;
        if(d.rain!==+rain[1]||d.probability!==+rain[2]){
          const value=(d.rain===undefined?"降水量未返回":d.rain.toFixed(1)+"mm")+"，概率"+(d.probability===undefined?"未返回":" "+d.probability+"%");
          problem("降水",value);
          parts[col+1]=original.replace(trim(original),value);
        }
      }else if(d.low!=null&&d.high!=null){
        const both=/^最低(?:气温|温)?\/最高(?:气温|温)?$/.test(h);
        const expected=both?[d.low,d.high]:/^最低(?:气温|温)$/.test(h)?[d.low]:/^最高(?:气温|温)$/.test(h)?[d.high]:[];
        const numbers=v.replace(/°C|℃/g,"").split(/[~～/]/);
        if(!expected.length||!/(?:°C|℃)$/.test(v)||expected.length!==numbers.length||!numbers.every(s=>/^-?\d{1,3}(?:\.\d)?$/.test(s)))continue;
        if(expected.some((n,j)=>Math.abs(n-Number(numbers[j]))>0.5)){
          const value=expected.join(" / ")+"°C";
          problem(h,value);
          parts[col+1]=original.replace(trim(original),value);
        }
      }
    }
    lines[row]=parts.join("|");
  }
  return issues;
}

export function weatherReports(x:Candidate){
  if(!x.receipts.some(r=>r.tool==="weather_forecast")||!(x.stage==="reply"||x.stage==="execution")||
    !/天气|气温|降水|气象|weather_forecast/.test(x.contract.goal)||
    /模拟天气|假设天气|多地|两地|对比城市|历史同期|原样|逐字|一字不改|verbatim/i.test(x.contract.goal))return [];
  const days=forecastDays(x.receipts);
  if(!days)return [];
  const targets=new Set(["答复",...x.receipts.flatMap(r=>r.tool==="write_file"&&r.status==="ok"&&r.path?.endsWith(".md")?[r.path]:[])]);
  const reports=[];
  for(const target of targets){
    const body=target==="答复"?x.answer:x.documents[target];
    if(!body||!body.includes("日期")||/^[ \t]*(?:\x60{3}|~{3}|>.*\|)/m.test(body)||/示例表|模拟数据|虚构数据|历史对照|对照表|假设天气|多城市预报/.test(body))continue;
    const original=body.split(/(?<=\n)/);
    const lines=original.map(l=>/^(?: {4}|\t|[ \t]*>)/.test(l)?"":l.trimEnd());
    const table=weatherTable(lines,days);
    if(!table)continue;
    reports.push({target,body,days,lines,original,table});
  }
  return reports;
}

function corrections(x:Candidate):Correction[]{
  const checks:Correction[]=[];
  for(const {target,body,days,lines,original,table} of weatherReports(x)){
    const gap=overclaim(lines,days,target);
    const prior=lines.slice();
    const issues=checkTable(lines,table,days,target);
    if(gap)issues.push(gap);
    if(!issues.length)continue;
    const fixed=original.map((l,i)=>prior[i]===lines[i]?l:lines[i]+l.slice(prior[i].length)).join("");
    checks.push({target,body,fixed,issues});
  }
  return checks;
}

export function weatherFindings(x:Candidate){
  return corrections(x).flatMap(c=>c.issues).slice(0,8);
}

// Only cell values with a unique observation can be repaired mechanically.
// Advice, unsupported comparisons and mixed findings require semantic repair.
// As with other proposals, publication requires a new independent review.
export function weatherPatch(x:Candidate,v:Verdict,allowed:string[]){
  if(v.decision!=="REPAIR_REQUIRED"||!v.issues.length||v.issues.some(i=>i.code!=="WEATHER_VALUE"))return;
  const changes=corrections(x);
  const expected=changes.flatMap(c=>c.issues);
  if(!expected.length||expected.length!==v.issues.length||expected.some((e,i)=>
    e.code!==v.issues[i].code||e.target!==v.issues[i].target||e.detail!==v.issues[i].detail))return;
  let answer=x.answer;
  const files=[];
  for(const c of changes){
    if(c.fixed===c.body)return;
    if(c.target==="答复")answer=c.fixed;
    else if(allowed.includes(c.target))files.push({path:c.target,text:c.fixed});
    else return;
  }
  return {answer,files};
}
