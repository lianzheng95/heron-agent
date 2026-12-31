import {cellKey,parseCellRef,type WorkbookContent} from "./model.js";
import {createEvaluator} from "./formula.js";
import {budgetChecks,budgetDetail,type BudgetCheck} from "./budget-checks.js";

type Sum = {kind:"sum";ref:string;stated:string;sum:string;difference:string;terms:number};
type Direction = {kind:"direction";ref:string;other:string;impact:"increase"|"decrease"};
type Check=Sum|Direction;
export type SheetCheck=(Check|BudgetCheck) & {sheet:number};

// Integer hundredths. With at most 12 terms of <10^12 units, even the
// difference fits exactly in Number.MAX_SAFE_INTEGER. No inferred signs.
const amount=String.raw`(?:0|[1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,3})(?:\.\d{1,2})?`;
const literal=new RegExp("^([+-]?)("+amount+")(元?)$");
function parse(s:string){
  const m=literal.exec(s);
  if(!m)return;
  const [whole,fraction=""]=m[2].replaceAll(",","").split(".");
  return {value:(m[1]==="-"?-1:1)*(Number(whole)*100+Number(fraction.padEnd(2,"0"))),unit:m[3]};
}
function format(n:number){
  const fraction=String(Math.abs(n)%100).padStart(2,"0");
  return (n<0?"-":"")+Math.floor(Math.abs(n)/100)+(fraction==="00"?"":"."+fraction);
}
function mismatch(ref:string,total:string,terms:string[]):Sum|undefined{
  const stated=parse(total);
  if(!stated||terms.length<2||terms.length>12)return;
  let sum=0;
  for(const term of terms){
    const num=parse(term);
    if(!num||num.unit!==stated.unit)return;
    sum+=num.value;
  }
  if(sum!==stated.value)return {kind:"sum",ref,terms:terms.length,stated:format(stated.value),
    sum:format(sum),difference:format(Math.abs(stated.value-sum))};
}

const component=/^[\u4e00-\u9fff]{1,32}(?:\/[\u4e00-\u9fff]{1,32})* *([+-]) *([\d,.]+元?)$/;
export function checkArithmetic(ref:string,input:string):Sum|undefined{
  if(input.length>400||!/[=＝]|，由/.test(input))return;
  const text=input.trim().replace(/[−－]/g,"-").replaceAll("＋","+").replaceAll("＝","=").replace(/。$/,"");
  // Only complete equations, with spaces around operators to avoid dates,
  // item codes and ranges. Never execute formulas or evaluate expressions.
  const pure=/^([+-]?[\d,.]+元?(?: +[+-] +[\d,.]+元?)+) *= *([+-]?[\d,.]+元?)$/.exec(text);
  if(pure)return mismatch(ref,pure[2],pure[1].replace(/ +([+-]) +/g," $1").split(" "));
  if(!/，由/.test(text)||/(约|估|近似|示例|假设|错误|反例|原文|其中|含|舍入|四舍五入|取整|截断|折算|换算|分别|百分|万元|亿元)/.test(text))return;
  // A stated total with an exhaustive list of signed contributions.
  const breakdown=/^(.+)，由(.+)(?:构成|组成)$/.exec(text);
  if(!breakdown)return;
  const head=breakdown[1].trim();
  const total=/^(?:合计|总额|差额|净额|金额) *[为=:：]? *([+-]?[\d,.]+元?)$/.exec(head)
    ??/^[\u4e00-\u9fff:： ]{1,48}[\d,.]+元? +[+-] +[\u4e00-\u9fff ]{0,48}[\d,.]+元? *= *([+-]?[\d,.]+元?)$/.exec(head);
  if(!total)return;
  const terms=[];
  for(const part of breakdown[2].split("、")){
    const match=component.exec(part.trim());
    if(!match)return;
    terms.push(match[1]+match[2]);
  }
  return mismatch(ref,total[1],terms);
}

type Cell={ref:string;input:unknown};
export function checkText(cells:Iterable<Cell>,safe:(value:string)=>boolean):Check[]{
  const sums:Sum[]=[],directions:Direction[]=[];
  const headers=new Map<number,{impact:number[];action:number[]}>();
  const rows=new Map<number,Map<number,string>>();
  for(const {ref,input} of cells){
    if(typeof input!=="string"||!input||input.length>400||input.startsWith("="))continue;
    const sum=sums.length<3?checkArithmetic(ref,input):undefined;
    const value=input.trim();
    const impact=/^对?账面(?:（\d{1,8}）)?影响$/.test(value),action=value==="处理方式";
    if(!sum&&!impact&&!action&&!/^(?:调[增减]账面$|(?:不调账|无需调账)(?:$|[，。；、]))/.test(value))continue;
    const loc=parseCellRef(ref);
    if(!loc||cellKey(loc.row,loc.col)!==ref||!safe(input))continue;
    if(sum){sums.push(sum);continue;}
    const {row,col}=loc;
    if(impact||action){
      const h=headers.get(row)??{impact:[],action:[]};
      (impact?h.impact:h.action).push(col);
      headers.set(row,h);
    }else{
      const r=rows.get(row)??new Map<number,string>();
      r.set(col,value);
      rows.set(row,r);
    }
  }
  // The impact may be historical. Ask for review only, never infer a journal entry.
  if(headers.size===1){
    const [[start,h]]=headers;
    if(h.impact.length===1&&h.action.length===1){
      const [a]=h.impact,[b]=h.action;
      for(const [row,r] of rows){
        if(row<=start)continue;
        const impact=r.get(a);
        if((impact==="调增账面"||impact==="调减账面")&&/^(不调账|无需调账)/.test(r.get(b)??"")){
          directions.push({kind:"direction",ref:cellKey(row,a),other:cellKey(row,b),impact:impact==="调增账面"?"increase":"decrease"});
          if(directions.length===3)break;
        }
      }
    }
  }
  return [...sums,...directions];
}

export function workbookChecks(workbook:WorkbookContent,safe:(s:string)=>boolean){
  const sums:SheetCheck[]=[],directions:SheetCheck[]=[],budgets:SheetCheck[]=[];
  let evaluator:ReturnType<typeof createEvaluator>|undefined;
  for(const [index,tab] of workbook.sheets.entries()){
    const cells=Object.entries(tab.cells).map(([ref,cell])=>({ref,input:cell.input}));
    for(const check of checkText(cells,safe)){
      const group=check.kind==="sum"?sums:directions;
      if(group.length<3)group.push({sheet:index+1,...check});
    }
    // The saved revision, not an old write response or cached export, is
    // authoritative. A malformed formula cannot suppress other diagnostics.
    if(budgets.length<3)try{
      const checks=budgetChecks(cells,ref=>{
        evaluator??=createEvaluator(workbook);
        return evaluator.describeCell(tab,ref).value;
      },safe);
      for(const check of checks.slice(0,3-budgets.length))budgets.push({sheet:index+1,...check});
    }catch{ /* No budget conclusion without a computed value. */ }
    if(sums.length===3&&directions.length===3&&budgets.length===3)break;
  }
  return [...sums,...directions,...budgets];
}

export function sumDetail(check:Sum){
  return check.ref+" 文本列出 "+check.terms+" 项，按所写正负号合计 "+check.sum+"，与标注的 "+check.stated+" 相差 "+check.difference;
}

// The tool's standard summary only shows the first few computed cells.
// Match persisted values to the writer's literal inputs, excluding formulas.
export function writeFeedback(result:{range:string;cells:{ref:string;value:unknown}[]},values:unknown,safe:(s:string)=>boolean){
  const start=parseCellRef(result.range.split(":")[0]);
  if(!start||!Array.isArray(values))return "";
  const inputs=result.cells.map(({ref})=>{
    const at=parseCellRef(ref);
    const input=at&&values[at.row-start.row]?.[at.col-start.col];
    return {ref,input};
  });
  const computed=new Map(result.cells.map(c=>[c.ref,c.value]));
  const literals=inputs.filter(c=>c.input===computed.get(c.ref));
  const checks=[...checkText(literals,safe),...budgetChecks(inputs,ref=>computed.get(ref),safe)];
  if(!checks.length)return "";
  return "请核对原始依据。"+checks.map(c=>c.kind==="budget"?budgetDetail(c)+"。":c.kind==="sum"?sumDetail(c)+"，请检查分项和符号。":
    c.ref+" 写调"+(c.impact==="increase"?"增":"减")+"账面，"+c.other+" 写不调账，请区分已记影响和本期处理。").join("")+"如需修订，请在导出前修正并回读。";
}
