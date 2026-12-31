import type {Candidate,Finding,Verdict} from "./verifier.js";
import {billTableChecks} from "./bill-tables.js";
import {digest} from "./quality.js";
import {expenseRows,billTotals,type BillTotals} from "./plugins/bill-evidence.js";
import {parseAlipayCsv} from "./plugins/builtin/alipay.js";

// Negative checks only. A match here never certifies the answer, source
// completeness, advice or the interpretation of refunds.
function observed(x:Candidate):BillTotals|undefined{
  if(x.stage!=="reply")return;
  const goal=x.contract.goal;
  const month=expenseRows(goal)?.month;
  if(!month||/支付宝/.test(goal)===/微信支付/.test(goal))return;
  const name=goal.includes("支付宝")?"alipay_summary":"finance_summary";
  let seen:BillTotals|undefined;
  for(const r of x.receipts){
    if(r.tool!==name||r.status!=="ok")continue;
    const b=r.billTotals;
    if(!b||b.month!==month||r.parameters?.month!==month||r.redacted||r.clipped||!r.excerpt||
      r.outputHash!==digest(r.excerpt))return;
    const parts=[b.expense,b.income,b.neutral];
    if(parts.some(g=>!g||!Number.isSafeInteger(g.count)||g.count<0||!Number.isSafeInteger(g.cents)||
      g.cents<0||(!g.count&&g.cents))||!parts.some(g=>g.count)||b.netCents!==b.income.cents-b.expense.cents)return;
    if(seen&&JSON.stringify(seen)!==JSON.stringify(b))return;
    seen=b;
  }
  return seen;
}

const labels=new Map<string,"expense"|"income"|"net"|"neutral">([["总支出","expense"],["总收入","income"],["总收入（含退款）","income"],
  ["不计收支","neutral"],["不计收支金额","neutral"],["净收支","net"]] as const);
const cells=(s:string)=>s.trim().slice(1,-1).split("|").map(v=>v.trim().replace(/\*\*([^*]+)\*\*/g,"$1").trim());
function cents(cell:string){
  const m=/^([+\-−]?)[￥¥]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*元?(（净支出）)?$/u.exec(cell);
  if(!m)return;
  const negative=m[1]==="-"||m[1]==="−";
  if(m[3]&&!negative)return;
  const n=Math.round(Number(m[2].replaceAll(",",""))*100);
  if(Number.isSafeInteger(n))return negative?-n:n;
}

// A payment instrument on a transaction is not a statement of debt. Only
// withdraw a definite repayment claim when the same number is demonstrably
// gross spending on that instrument in the requested month. No new reads.
export function grossPayment(x:Candidate){
  const {goal}=x.contract;
  if(!/还清|需要还|应还|必须还/.test(x.answer)||!goal.includes("支付宝")||
     /还款|应还|分期|到期|欠款|结清|负债|贷款/.test(goal)||x.actions?.length||
     !/只读分析/.test(goal)||!/建议/.test(goal)||!x.receipts.some(r=>r.billTotals))return;
  const b=observed(x);
  if(!b||x.receipts.some(r=>r.status!=="ok"||r.clipped||r.redacted||
    !["list_files","read_file","alipay_summary"].includes(r.tool)))return;
  const reads=x.receipts.filter(r=>r.tool==="read_file");
  if(!reads.length||new Set(reads.map(r=>r.path)).size!==reads.length||Object.keys(x.documents).length!==reads.length)return;
  const rows:ReturnType<typeof parseAlipayCsv>=[];
  const operations:number[]=[];
  for(const r of reads){
    const doc=r.path&&x.documents[r.path];
    if(!r.complete||!doc||!r.path?.endsWith(".csv")||digest(doc)!==r.hash||
       !/交易时间,交易分类,交易对方,[^\n]*收\/支,金额,收\/付款方式,/.test(doc)||
       /到期|还款|欠款|分期|应还|已还|待还|最低还|逾期|结清|负债/.test(doc))return;
    const items=parseAlipayCsv(doc).filter(v=>v.time.startsWith(b.month+"-"));
    if(items.length){operations.push(x.receipts.indexOf(r)+1);rows.push(...items);}
  }
  const summary=billTotals(expenseRows(goal),b.month,rows,{filesRead:reads.length,skippedFiles:0},100);
  if(!summary||!(["expense","income","neutral"] as const).every(k=>
    summary[k].count===b[k].count&&summary[k].cents===b[k].cents))return;
  const lines=x.answer.split("\n"),changed:number[]=[];
  for(const [i,line] of lines.entries()){
    if(!/^(?:\d{1,2}[.、]|[-*])\s+\S/.test(line)||/[\x60|<>“”‘’「」"？?]|举例|例如|假设|假如|如果|若|原话|声称|未必|不能|不应|不是|无法|并非|可能|不等于|不代表/.test(line))continue;
    const suffix=/(?<=。)(?:[^。，；：！\r\n\d]{1,26}，但到还款日(?:还是)?(?:得|必须|需要)一次还清。)?(?:按(?:当月|本月)(?:实际)?(?:金额|支出|流水)，)?(花呗|信用卡|白条)(?:本月|单月|下月)?(?:最多|至少)?(?:需要还|应还|必须还)\s*([¥￥]\s*[\d,.]+|[\d,.]+\s*元)(?:，(?:下个?月)?(?:做预算时)?(?:要|应该|必须)?按(?:这个数|此金额|该金额)(?:留钱|预留|准备还款))?。(?=\r?$)/.exec(line);
    if(!suffix||!suffix.index)continue;
    const [,method,raw]=suffix,amount=cents(raw);
    const paid=rows.filter(v=>v.direction==="支出"&&v.paymentMethod===method);
    if(!amount||paid.reduce((sum,v)=>sum+Math.round(Math.abs(v.amount)*100),0)!==amount)continue;
    const prior=line.slice(0,suffix.index);
    const totals=[...prior.matchAll(/(?:合计|总计|共)\s*([¥￥]\s*[\d,.]+|[\d,.]+\s*元)/g)];
    if(!prior.includes(method)||!prior.includes("支出")||totals.length!==1||cents(totals[0][1])!==amount||
      /[「」“”]|示例|引文|引用|假设|比如|假如|原文|反例/.test(lines[i-1]??"")||
      /[¥￥\d]/.test(suffix[0].slice(0,suffix[0].indexOf(raw)))||
      /还款|应还|还清|必须还|需要还/.test(prior)||suffix[0].includes("，但")&&!suffix[0].startsWith(method))continue;
    lines[i]=prior+"这笔合计只反映该支付方式的当月支出。安排预算前请另核对还款账单，不能据此确定应还金额或还款期限。"+(line.endsWith("\r")?"\r":"");
    changed.push(i+1);
  }
  if(changed.length===1)return {answer:lines.join("\n"),lines:changed,operations};
}
// Match the precision of a report's CNY totals in prose. This is typography
// only, never a reason to fail a task. Unmarked numbers must form an exact
// sum to the explicitly marked amount before any trailing zeros are added.
export function billDisplay(x:Candidate){
  const {goal,outputs}=x.contract;
  if(x.stage!=="reply"||outputs.length||x.actions?.length||x.officeItems?.length||x.plannedMarkdown||x.pending||
     !x.receipts.some(r=>r.billTotals)||!observed(x)||!/(?:直接回复|直接输出)(?:一份)?\s*Markdown/i.test(goal)||
     /精度|小数|整数|不含|保留原|原样|照抄|逐字|模板|举例|示例|四舍五入|取整|不改动|字以内/.test(goal)||
     /\x60{3}|~~~|<!--/.test(x.answer)||!/[¥￥][\d,]+\.\d\d/.test(x.answer)||
     x.receipts.some(r=>r.status!=="ok"||r.redacted||r.clipped||r.staged||r.officeWrite||r.exported||
       !/^(?:read_file|list_files|(?:alipay|finance)_(?:summary|transactions))$/.test(r.tool)))return;
  const rows=x.answer.split("\n"),lines:number[]=[];
  let amounts=0;
  const pad=(raw:string)=>{
    if(cents(raw)===undefined||/\.\d\d$/.test(raw))return raw;
    amounts++;return raw+(raw.includes(".")?"0":".00");
  };
  for(const [i,row] of rows.entries()){
    if(/^(?:\s|>|#|\|)|[|\x60<>]|原文|按原|示例|模板|编号|单价约/.test(row))continue;
    const neutral=row.replace(/“[^”]*”|「[^」]*」|"[^"]*"/g,s=>"#".repeat(s.length));
    if(/[“”「」"]/.test(neutral))continue;
    const insertions:{at:number;size:number;value:string}[]=[];
    const add=(s:string,at:number)=>{
      const value=pad(s);
      if(value!==s)insertions.push({at,size:s.length,value});
    };
    for(const m of neutral.matchAll(/(?:净额|净收支|净支出|总支出|总收入|合计)(?:为|是)?\s*[¥￥]\s*([\d,.]+)(?=[。，；、）\r]|$)/g)){
      add(m[1],m.index!+m[0].length-m[1].length);
    }
    for(const m of neutral.matchAll(/[¥￥]\s*([\d,]+\.\d\d)(?:\s*来自 *(\d[\d,、. ]{1,150}) *[二两三四五六七八九十\d]{1,2} *笔|（([^（）\r\n]{1,180})）|，其中[^#，。\d]{1,24}[¥￥]([\d,]+\.\d\d)[^#，。]{0,20}，剩下的(?:都)?是 *(\d[\d,、. ]{1,150}) *(?=这种|这类|两笔))/g)){
      const group=m[2]??m[3]??m[5];
      if(!group)continue;
      const parts=group.split(m[3]?" + ":"、");
      if(parts.length<2||parts.length>12||parts.some(p=>!/^ *(?:\p{Script=Han}{1,15} +)?[\d,.]+ *$/u.test(p)))continue;
      const numbers=parts.map(p=>p.trim().split(/ +/).at(-1)!);
      const total=cents(m[1]),base=m[4]?cents(m[4]):0;
      if(!total||base===undefined||numbers.reduce((a,v)=>a+(cents(v)??NaN),base)!==total)continue;
      const start=m.index!+m[0].lastIndexOf(group);
      for(const n of group.matchAll(/[\d,.]+/g))add(n[0],start+n.index!);
    }
    if(!insertions.length)continue;
    lines.push(i+1);
    for(const {at,size,value} of insertions.sort((a,b)=>b.at-a.at))rows[i]=rows[i].slice(0,at)+value+rows[i].slice(at+size);
  }
  if(lines.length)return {answer:rows.join("\n"),lines,amounts};
}

export function billFindings(x:Candidate):Finding[]{
  if(!x.receipts.some(r=>r.billTotals))return [];
  const b=observed(x);
  if(!b)return [];
  return [...totalFindings(x,b),...billTableChecks(x,b).map(c=>c.issue)];
}
function totalFindings(x:Candidate,b:BillTotals){
  // Only a single, unambiguous Markdown totals table. Ignore examples,
  // forecasts and alternate denominators, including 万元 and percentages.
  const body=x.answer.replace(/^(?:\x60{3}|~{3})[\s\S]*?(?:^(?:\x60{3}|~{3})[^\n]*|(?![\s\S]))/gm,"");
  const intro=body.split(/^\s*\|\s*项目\s*\|/m,1)[0];
  if(/假设|预测|预算表|示例|模拟情景|上月汇总|上月收支|下月汇总|下月收支/.test(intro))return [];
  for(const m of intro.matchAll(/^#{1,6}\s+[^\n]*?(\d{4})\s*(?:年|-)\s*(1[0-2]|0?[1-9])(?:\s*月|(?=\D|$))/gm)){
    if(m[1]+"-"+m[2].padStart(2,"0")!==b.month)return [];
  }
  const tables=body.split(/\r?\n(?![ \t]*\|)/).map(t=>t.trim().split(/\r?\n/).filter(l=>/^\s*\|.*\|\s*$/.test(l)).map(cells))
    .filter(t=>t.length>=4&&/^项目\|(?:金额(?:（元）)?(?:\|笔数)?|笔数\|金额(?:（元）)?)(?:\|说明)?$/.test(t[0].join("|"))&&
      t[1].every(v=>/^:?-{2,}:?$/.test(v))&&t.every(row=>row.length===t[0].length)&&
      t.some(([k])=>k==="总支出")&&t.some(([k])=>/^总收入(?:（含退款）)?$/.test(k)));
  if(tables.length!==1)return [];
  const [header,,...rows]=tables[0],count=header.indexOf("笔数"),amount=header.findIndex(k=>k.startsWith("金额"));
  const issues:Finding[]=[],seen=new Set<string>();
  for(const row of rows){
    const label=row[0],key=labels.get(label);
    if(!key)continue;
    if(seen.has(key))return [];
    seen.add(key);
    const actual=cents(row[amount]),expected=key==="net"?b.netCents:b[key].cents;
    if(actual!==undefined&&actual!==expected&&(key==="net"||actual>=0))
      issues.push({target:"答复",code:"BILL_TOTAL",detail:b.month+" "+label+"与账单汇总不符，应为 "+(expected/100).toFixed(2)+" 元。请同时核对原表。"});
    if(count!==-1&&key!=="net"&&/^\d+\s*笔?(?:（[^（）\d]{1,40}）)?$/.test(row[count])&&parseInt(row[count],10)!==b[key].count)
      issues.push({target:"答复",code:"BILL_COUNT",detail:b.month+" "+label+"与账单汇总不符，应为 "+b[key].count+" 笔。请同时核对原表。"});
  }
  return issues;
}

// The proposal touches a single numeric cell and still needs a new review.
// It cannot copy text from an untrusted merchant, or replace any file.
export function billPatch(x:Candidate,v:Verdict){
  if(v.decision!=="REPAIR_REQUIRED"||v.issues.length!==1||v.issues[0].code!=="BILL_ITEM_AMOUNT")return;
  const totals=observed(x);
  if(!totals||totalFindings(x,totals).length)return;
  const checks=billTableChecks(x,totals);
  if(checks.length!==1)return;
  const {line,after,issue}=checks[0];
  if(line===undefined||!after||issue.code!==v.issues[0].code||
    issue.detail!==v.issues[0].detail||issue.target!==v.issues[0].target)return;
  const lines=x.answer.split(/(?<=\n)/);
  lines[line]=after;
  const answer=lines.join("");
  if(answer!==x.answer&&!billFindings({...x,answer}).length)return {answer,files:[]};
}
