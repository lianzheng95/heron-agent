import {createEvaluator} from "./sheets/formula.js";
import {actualHeader} from "./sheets/budget-checks.js";
import {cellKey,parseCellRef,type WorkbookContent} from "./sheets/model.js";

export type BudgetSummary={sheet:number;line:number;refs:string[];amountMismatch:boolean;rateMismatch:boolean};

const money=String.raw`(?:[1-9]\d{0,10}|[1-9]\d{0,2}(?:,\d{3}){1,3})(?:\.\d{1,2})?`;
const subtotal=new RegExp("部门合计(结余|超支|超预算)\\s*("+money+")[（(]([+−-]?)(\\d{1,3}(?:\\.\\d{1,2})?)%[）)][：:]([^。；\\n]{1,450})(?:。|$)","g");
const term=new RegExp("^([\\u4e00-\\u9fff]{2,20})\\s*([+−-])("+money+")$");
const cents=(s:string)=>Math.round(Number(s.replaceAll(",",""))*100);
function amount(v:unknown){
  if(typeof v!=="number"||v<0||v>=1e11||!Number.isFinite(v))return;
  const n=Math.round(v*100);
  return Math.abs(n-v*100)<1e-5?n:undefined;
}

// Compare an explicit, exhaustive signed breakdown with one matching table.
// Never infer departments from their order or use the overall budget as the
// denominator of a subset. Only coordinates and mismatch flags leave here.
export function budgetSummary(book:WorkbookContent,markdown:string,safe:(s:string)=>boolean):BudgetSummary|undefined{
  if(markdown.length>100000||!markdown.includes("部门合计"))return;
  const evaluator=createEvaluator(book);
  let attempts=0;
  for(const [index,line] of markdown.split("\n").entries()){
    if(!line.includes("部门合计")||line.length>1500||/示例|假设|原文|大约|估计|近似|取整|四舍五入|占比|占总|百分点|反例|口径不同/.test(line)||!safe(line))continue;
    for(const match of line.matchAll(subtotal)){
      if(++attempts>4)return;
      const [,label,total,sign,percent,parts]=match;
      const dir=label==="结余"?-1:1;
      if((sign==="+"&&dir<0)||(sign&&sign!=="+"&&dir>0))continue;
      const items=parts.split("、").map(s=>term.exec(s.trim()));
      if(items.length<2||items.length>10||items.some(t=>!t||(t[2]==="+"?1:-1)!==dir)||
         new Set(items.map(t=>t![1])).size!==items.length)continue;
      const matches:{sheet:number;refs:string[];sum:number;budget:number}[]=[];
      for(const [i,tab] of book.sheets.entries()){
        const at=(r:number,c:number)=>tab.cells[cellKey(r,c)]?.input;
        const val=(r:number,c:number)=>amount(evaluator.describeCell(tab,cellKey(r,c)).value);
        for(const [ref,cell] of Object.entries(tab.cells)){
          if(cell.input!=="部门")continue;
          const h=parseCellRef(ref);
          if(!h||ref!==cellKey(h.row,h.col))continue;
          const {row,col}=h;
          const head=String(at(row,col+1));
          if(!actualHeader.test(head)||
             head.replace("实际","预算")!==at(row,col+2)||at(row,col+3)!=="差异额"||!safe(head))continue;
          let sum=0,budget=0;
          const refs:string[]=[],seen=new Set<string>();
          for(let r=row+1;r<=row+100;r++){
            const name=at(r,col);
            if(typeof name!=="string"||!name||/合计|总计|小计|^部门$/.test(name))break;
            const item=items.find(t=>t![1]===name);
            if(!item)continue;
            if(seen.has(name)){refs.length=0;break;}
            seen.add(name);
            const actual=val(r,col+1),plan=val(r,col+2);
            if(actual===undefined||!plan||actual-plan!==dir*cents(item[3])){refs.length=0;break;}
            refs.push(cellKey(r,col+1)+":"+cellKey(r,col+2));
            sum+=Math.abs(actual-plan);budget+=plan;
          }
          if(refs.length===items.length)matches.push({sheet:i+1,refs,sum,budget});
        }
      }
      if(matches.length!==1)continue;
      const {sheet,refs,sum,budget}=matches[0];
      const precision=percent.split(".")[1]?.length??0;
      const rateMismatch=Math.abs(sum*100/budget-Number(percent))>0.5*10**(-precision)+1e-9;
      if(rateMismatch||sum!==cents(total))return {sheet,line:index+1,refs,amountMismatch:sum!==cents(total),rateMismatch};
    }
  }
}
