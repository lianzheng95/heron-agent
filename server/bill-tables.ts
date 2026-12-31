import {billKey,expenseRows,type BillTables,type BillTotals} from "./plugins/bill-evidence.js";
import type {Candidate,Finding} from "./verifier.js";

type Check={issue:Finding;line?:number;after?:string};
type Table={at:number;header:string[];heading:string;rows:string[][]};
const cells=(l:string)=>l.trim().slice(1,-1).split("|").map(s=>s.trim());
const numeric=/^([¥￥]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(元?)$/u;
const money=(s:string)=>{
  const m=numeric.exec(s);
  if(!m)return;
  const value=Number(m[2].replaceAll(",",""))*100+Number((m[3]??"").padEnd(2,"0"));
  if(Number.isSafeInteger(value))return value;
};
const issue=(code:string,detail:string):Check=>({issue:{code,target:"答复",detail}});

function tables(lines:string[],month:string){
  const result:Table[]=[];
  let heading="",section="";
  for(let i=0;i<lines.length;i++){
    const line=lines[i].trim();
    if(/^#{1,6}\s/.test(line)){
      section=line;
      heading="";
      for(const date of section.matchAll(/(\d{4})\s*(?:年|-)\s*(1[0-2]|0?[1-9])(?:\s*月|(?=\D|$))/g)){
        if(date[1]+"-"+date[2].padStart(2,"0")!==month)return [];
      }
    }
    if(/^\*\*[^*]+\*\*/.test(line))heading=line;
    if(!/^\|.*\|$/.test(line)||!lines[i+1]||!/^\|.*\|$/.test(lines[i+1].trim()))continue;
    const header=cells(line),divider=cells(lines[i+1]);
    if(header.length!==divider.length||!divider.every(c=>/^:?-{2,}:?$/.test(c)))continue;
    const at=i+2,rows:string[][]=[];
    i++;
    while(i+1<lines.length&&/^\|.*\|$/.test(lines[i+1].trim()))rows.push(cells(lines[++i]));
    if(new Set(header).size===header.length&&rows.every(r=>r.length===header.length))
      result.push({heading:section+" "+heading,at,header,rows});
  }
  return result;
}

// Match day + counterparty + description + method first, then amount.
// Repeated purchases are a multiset, not a map from merchant to last row.
function checkItems(table:Table,observed:BillTables,lines:string[]):Check[]{
  const {items,month}=observed;
  if(!items?.length)return [];
  const {at,rows,header}=table;
  const remaining=items.slice(),unmatched:{line:number;key:string}[]=[];
  const amount=header.indexOf("金额"),date=header.indexOf("日期"),party=header.indexOf("交易对方"),
    item=header.findIndex(h=>/^商品(?:说明)?$/.test(h)),payment=header.findIndex(h=>/^(?:收\/?)?付款方式$|^支付方式$/.test(h));
  if([amount,date,party,item,payment].includes(-1))return [];
  for(const [i,row] of rows.entries()){
    const d=/^(?:(\d{4})-)?(\d\d-\d\d)(?:\s+\d\d:\d\d(?::\d\d)?)?$/.exec(row[date]);
    const value=money(row[amount]);
    if(!d||value===undefined||[party,item,payment].some(j=>!row[j]||/[*~\x60\[\]\\]|脱敏|未提供|…/.test(row[j])))return [];
    const day=(d[1]??month.slice(0,4))+"-"+d[2];
    const key=billKey(day,row[party],row[item],row[payment]);
    const j=remaining.findIndex(r=>r.key===key&&r.cents===value);
    if(j>=0)remaining.splice(j,1);
    else unmatched.push({line:at+i,key});
  }
  if(!unmatched.length&&!remaining.length)return [];
  if(rows.length!==items.length)return [issue("BILL_ROWS",month+" 大额支出明细行数与已解析账单不符，须逐笔核对门槛、重复和漏项。")];
  if(unmatched.length!==1||remaining.length!==1||unmatched[0].key!==remaining[0].key)
    return [issue("BILL_ITEM",month+" 大额支出无法逐笔对应，请按原账单核对日期、交易对方、商品、金额和支付方式。")];
  const {line,key}=unmatched[0],cost=remaining[0].cents;
  const fix=issue("BILL_ITEM_AMOUNT",month+" 大额支出表第 "+(line-at+1)+" 行金额与账单不符，请核对 "+(cost/100).toFixed(2)+" 元。");
  // An unambiguous identity and unchanged column shape are required.
  // A second transaction with that key disqualifies automatic repair.
  if(items.filter(r=>r.key===key).length!==1)return [fix];
  const parts=lines[line].split("|"),cell=parts[amount+1],match=numeric.exec(cell.trim())!;
  if(match[3]?.length!==2||cost>Number.MAX_SAFE_INTEGER/100)return [fix];
  const value=(cost/100).toFixed(2);
  const display=match[2].includes(",")?value.replace(/\B(?=(\d{3})+\.)/g,","):value;
  parts[amount+1]=cell.replace(cell.trim(),match[1]+display+match[4]);
  return [{...fix,line,after:parts.join("|")}];
}

// Only compare a ranking with the very same groups selected by the
// plugin. Alternate labels, groups tied at the cutoff and regroupings
// are left to the independent reviewer.
function checkRanking(table:Table,groups:BillTables["categories"],label:string):Check[]{
  const {header}=table;
  const rows=table.rows.slice();
  const tail=rows.at(-1);
  if(tail&&/^\d+\s*[-–—至]\s*\d+$/.test(tail[0])&&/^未提供(?:（[^）]*）)?$/.test(tail[1])&&
    tail.slice(2).every(s=>/^[-—]$/.test(s)))rows.pop();
  if(!groups?.length||rows.length!==groups.length||new Set(groups.map(g=>g.key)).size!==groups.length)return [];
  const amount=header.findIndex(s=>/^(?:支出)?金额$/.test(s)),count=header.indexOf("笔数");
  if(amount===-1||header.filter(h=>h.endsWith("金额")).length!==1||
    header.some(h=>!/^(?:排名|分类|交易分类|交易类型|交易对方|金额|支出金额|笔数|占比|占支出比(?:例)?|占支出|备注)$/.test(h)))return [];
  const keys=rows.map(r=>billKey(r[1]));
  if(new Set(keys).size!==rows.length||groups.some(g=>!keys.includes(g.key)))return [];
  const checks:Check[]=[];
  for(const [i,row] of rows.entries()){
    const g=groups.find(g=>g.key===keys[i])!,cents=money(row[amount]);
    const title=label+"排名表第 "+(i+1)+" 行";
    if(cents!==undefined&&cents!==g.cents)checks.push(issue("BILL_GROUP_AMOUNT",title+"金额与当月支出分组汇总不符。"));
    if(count!==-1&&/^\d+笔?$/.test(row[count])&&parseInt(row[count],10)!==g.count)
      checks.push(issue("BILL_GROUP_COUNT",title+"笔数与当月支出分组汇总不符。"));
    const tied=groups.some((other,j)=>i!==j&&other.cents===groups[i].cents);
    if(/^\d+$/.test(row[0])&&((!tied&&Number(row[0])!==i+1)||g.cents!==groups[i].cents))
      checks.push(issue("BILL_GROUP_RANK",title+"名次与支出金额降序不符，请核对并列项。"));
  }
  return checks;
}

export function billTableChecks(x:Candidate,totals:BillTotals):Check[]{
  const rule=expenseRows(x.contract.goal);
  if(!rule?.paymentMethod||x.contract.outputs.length||x.pending?.length||!x.receipts.some(r=>r.billTables))return [];
  const tool=x.contract.goal.includes("支付宝")?"alipay_summary":"finance_summary";
  const receipts=x.receipts.filter(r=>r.tool===tool&&r.status==="ok");
  const proof=receipts[0]?.billTables;
  if(!proof||proof.month!==totals.month||proof.minCents!==rule.minCents||
    receipts.some(r=>JSON.stringify(r.billTables)!==JSON.stringify(proof)))return [];
  for(const group of [proof.items,proof.categories,proof.merchants]){
    if(!group)continue;
    if(!Array.isArray(group)||group.length>20||group.some(r=>!r||!/^[0-9a-f]{64}$/.test(r.key)||
      !Number.isSafeInteger(r.cents)||r.cents<0)||group.reduce((sum,r)=>sum+r.cents,0)>totals.expense.cents)return [];
  }
  if(proof.items?.some(r=>r.cents<rule.minCents)||(proof.items?.length??0)>totals.expense.count)return [];
  for(const list of [proof.categories,proof.merchants]){
    if(list&&(list.length>5||list.some((g,i)=>!Number.isSafeInteger(g.count)||g.count<1||i>0&&list[i-1].cents<g.cents)||
      list.reduce((sum,g)=>sum+g.count,0)>totals.expense.count))return [];
  }
  if(/^[ \t]*(?:\x60{3}|~{3}|>.*\|)|^(?: {4}|\t)\|/m.test(x.answer)||
    /假设|示例|模拟情景|预算表|仅列举|省略部分|部分展示|金额单位.{0,4}万元/.test(x.answer))return [];
  const lines=x.answer.split(/(?<=\n)/),all=tables(lines,proof.month),checks:Check[]=[];
  const eligible=all.filter(t=>!/上月|下月|冲减后|净支出|扣除|按笔数|频次|升序|抽样|部分|前\s*\d+\s*笔|其他月份|剔除|不含|排除|截至|仅含|只列|节选/.test(t.heading));
  const expenses=eligible.filter(t=>t.header.includes("日期")&&t.header.includes("交易对方")&&
    t.header.every(h=>/^(?:日期|交易对方|商品(?:说明)?|金额|支付方式|收\/?付款方式|(?:当前|交易)?状态|交易分类)$/.test(h))&&
    t.header.filter(h=>/商品/.test(h)).length===1&&t.header.filter(h=>/方式/.test(h)).length===1&&
    t.heading.includes("支出")&&[...t.heading.matchAll(/单笔(?:金额)?\s*(?:≥|>=|至少|不少于)\s*([\d,.]+)\s*元/g)]
      .some(m=>money(m[1])===rule.minCents));
  if(expenses.length===1)checks.push(...checkItems(expenses[0],proof,lines));
  if(/(?:Top\s*5|前\s*5)/i.test(x.contract.goal)){
    const ranks=eligible.filter(t=>t.header[0]==="排名"&&/支出/.test(t.heading)&&!/收入|退款|跨月/.test(t.heading));
    for(const kind of ["categories","merchants"] as const){
      const candidates=ranks.filter(t=>kind==="categories"?/^(交易)?分类$|^交易类型$/.test(t.header[1]):t.header[1]==="交易对方");
      if(candidates.length===1)checks.push(...checkRanking(candidates[0],proof[kind],kind==="categories"?"分类":"交易对方"));
    }
  }
  return checks.slice(0,8);
}
