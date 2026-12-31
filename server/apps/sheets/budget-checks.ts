import {cellKey,parseCellRef} from "./model.js";

export type BudgetCheck={
  kind:"budget";ref:string;actual:string;budget:string;variance:string;rate:string;
  direction:"over"|"under";
};
type Entry={ref:string;input:unknown};
type Columns={actual:string;budget:string;variance:string;rate:string;ref:string};

// A materiality threshold may change the severity, but cannot make an
// expense greater than its budget a saving. Do not apply this to revenue,
// signed credits, a different accounting period or an inverse variance.
export const actualHeader=/^(?:\d{1,2}(?:[–—至~-]\d{1,2})?月|本期|本月|累计|全年|年度)?实际(?:额|金额|费用|支出)?$/;
function columns(row:Map<string,string>):Columns|undefined{
  if(![...row.values()].some(s=>/^(部门|费用项目|费用科目|支出项目|成本中心)$/.test(s)))return;
  const find=(re:RegExp)=>{
    const matches=[...row].filter(([,v])=>re.test(v));
    return matches.length===1?matches[0][0]:undefined;
  };
  const actual=find(actualHeader);
  const budget=find(/预算(?:额|金额|费用|支出)?$/);
  const variance=find(/^(差异额|差额|偏差额)$/),rate=find(/^(差异率|偏差率)$/),ref=find(/^(状态|预算状态|执行状态)$/);
  if(!actual||!budget||!variance||!rate||!ref)return;
  if(row.get(actual)!.replace("实际","")!==row.get(budget)!.replace("预算",""))return;
  return {actual,budget,variance,rate,ref};
}
function cents(n:unknown){
  if(typeof n!=="number"||!Number.isFinite(n)||Math.abs(n)>=1e12)return;
  const value=Math.round(n*100);
  if(Math.abs(n*100-value)<=0.00001)return value;
}

// Use only labels produced by an explicit IF over the same row. A manual
// category, notes and special statuses (e.g. within tolerance) are not proof.
export function budgetChecks(cells:Entry[],value:(ref:string)=>unknown,safe:(s:string)=>boolean){
  const results:BudgetCheck[]=[];
  if(!cells.some(c=>c.input==="差异率"||c.input==="偏差率"))return results;
  const rows=new Map<number,Map<string,string>>();
  for(const {ref,input} of cells){
    if(typeof input!=="string"||input.length>300||!input)continue;
    const at=parseCellRef(ref);
    if(!at||cellKey(at.row,at.col)!==ref)continue;
    const row=rows.get(at.row)??new Map<string,string>();
    row.set(ref.replace(/\d+$/,""),input);
    rows.set(at.row,row);
  }
  let head:Columns|undefined,attempts=0;
  for(const [r,row] of [...rows].sort(([a],[b])=>a-b)){
    if([...row.values()].some(s=>/^(差异率|偏差率|状态|预算状态|执行状态)$/.test(s))){
      head=columns(row);
      if(head&&!Object.values(head).every(k=>safe(row.get(k)!)))head=undefined;
      continue;
    }
    if(!head)continue;
    const expr=row.get(head.ref);
    if(!expr||!/^=IF\(/i.test(expr)||!/"(?:重大)?(?:超预算|超支)"/.test(expr)||!/"(?:重大)?结余"/.test(expr))continue;
    const actual=head.actual+(r+1),budget=head.budget+(r+1),variance=head.variance+(r+1),rate=head.rate+(r+1),ref=head.ref+(r+1);
    const formula=expr.replace(/[\s$]/g,"").toUpperCase();
    if(!formula.startsWith("=IF("+rate+">")&&!formula.startsWith("=IF("+rate+"<"))continue;
    if(row.get(head.rate)?.replace(/[\s$]/g,"").toUpperCase()!=="="+variance+"/"+budget||!safe(expr))continue;
    if(++attempts>256)break;
    const label=value(ref);
    if(typeof label!=="string"||!/^(重大)?(超预算|超支|结余)$/.test(label))continue;
    const a=cents(value(actual)),b=cents(value(budget)),delta=cents(value(variance)),ratio=value(rate);
    if(a===undefined||a<0||!b||b<0||!delta||a-b!==delta||typeof ratio!=="number"||
      !Number.isFinite(ratio)||Math.abs(ratio-delta/b)>1e-9||Math.sign(ratio)!==Math.sign(delta))continue;
    if((delta>0)===label.endsWith("结余")){
      results.push({kind:"budget",ref,actual,budget,variance,rate,direction:delta>0?"over":"under"});
      if(results.length===3)break;
    }
  }
  return results;
}

export function budgetDetail(c:BudgetCheck){
  const over=c.direction==="over";
  return c.actual+" 实际"+(over?"高于 ":"低于 ")+c.budget+" 预算，"+c.variance+" 差异额和 "+c.rate+" 差异率均为"+
    (over?"正":"负")+"，但 "+c.ref+" 判为"+(over?"结余":"超支")+"。请按正负判定方向，另用阈值区分程度，并核对汇总说明";
}
