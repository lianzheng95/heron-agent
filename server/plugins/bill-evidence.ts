import {createHash} from "node:crypto";

// A monthly summary may include itemized expenses only for the month,
// inclusive CNY threshold and fields actually requested in this turn.
export interface ExpenseRows {
  month:string;
  minCents:number;
  paymentMethod:boolean;
}

export type BillRead={tool:"finance_summary"|"alipay_summary";month:string};

export function billArguments(bill:{id:string;expenses?:ExpenseRows}|undefined,name:string,args:Record<string,unknown>){
  const month=bill?.expenses?.month;
  if(!bill||!month||!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month))return args;
  if(bill.id==="alipay"&&name==="alipay_transactions"&&(args.from===undefined||args.to===undefined)){
    const last=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).getUTCDate();
    for(const date of [args.from,args.to]){
      if(date!==undefined&&(typeof date!=="string"||!date.startsWith(month+"-")||
        !/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
        new Date(date).toISOString().slice(0,10)!==date))return args;
    }
    return {...args,from:args.from??month+"-01",to:args.to??month+"-"+last};
  }
  if(args.month===undefined&&(bill.id==="alipay"&&name==="alipay_summary"||
    bill.id==="personal_finance"&&(name==="finance_summary"||name==="finance_transactions")))return {...args,month};
  return args;
}

type Subtotal={cents:number;count:number};
export type BillTotals={month:string;expense:Subtotal;income:Subtotal;neutral:Subtotal;netCents:number};
// Derive typed observations from the parsed records, never from merchant
// text. At the file limit we cannot establish that discovery was complete.
export function billTotals(rule:ExpenseRows|undefined,month:string|undefined,
  rows:readonly {time:string;direction:string;amount:number;currency?:string}[],
  load:{skippedFiles:number;filesRead:number;incomplete?:boolean},limit:number):BillTotals|undefined{
  if(!month||month!==rule?.month||!rows.length||load.incomplete||load.skippedFiles!==0||load.filesRead<1||load.filesRead>=limit)return;
  const expense={cents:0,count:0},income={cents:0,count:0},neutral={cents:0,count:0};
  for(const row of rows){
    const {direction:d,amount,currency}=row;
    const group=d==="expense"||d==="支出"?expense:d==="income"||d==="收入"?income:d==="neutral"||d==="不计收支"?neutral:undefined;
    if(!group||!row.time.startsWith(month+"-")||!Number.isFinite(amount))return;
    if(/[a-z]/.test(d)?currency!=="CNY"||amount<0:currency!=null&&currency!=="CNY")return;
    const cents=Math.abs(amount)*100;
    if(Math.abs(cents-Math.round(cents))>0.000001)return;
    group.cents+=Math.round(cents);
    group.count++;
    if(!Number.isSafeInteger(group.cents))return;
  }
  return {month,expense,income,neutral,netCents:income.cents-expense.cents};
}

// A single requested directory and inclusive expense list are already
// resolved by the current turn's source scope. Summary intent must also
// be explicit. Never expand a request to read a single file or sample.
export function boundBillRead(raw:string,bill:{id:string;directory:string;expenses?:ExpenseRows}|undefined,names:string[]):BillRead|undefined{
  if(!bill?.expenses||!names.includes("read_file"))return;
  const tool=bill.id==="personal_finance"?"finance_summary":bill.id==="alipay"?"alipay_summary":undefined;
  if(!tool||!names.includes(tool))return;
  const direct=raw.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  const request=expenseRows(direct);
  if(!bill.directory||!direct.includes(bill.directory)||!request||request.month!==bill.expenses.month||request.minCents!==bill.expenses.minCents||
    request.paymentMethod!==bill.expenses.paymentMethod||!/只读分析/.test(direct)||
    !/总支出/.test(direct)||!/总收入/.test(direct)||!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(request.month))return;
  if(/先别|暂不|暂时不|不准|不想|别用|勿用|勿调|禁用|不调用|不使用|只通过|仅通过|插件|工具|无需|等我|模拟|转述|例如|示例|举例|样例|假如|如果|假设|如何|复述|翻译|审查指令|先讨论|不要执行|先等|暂停|未经|批准后|确认后|授权后/.test(raw))return;
  if(/只读原|只读文件|原始文件为准|仅看原|(?:只|仅|只能|仅可)(?:用|使用|调用|允许|查看|读取|列|看)|禁止|不得|不许|不允许|请勿|不要(?:再)?(?:加载|用|使用|查|调用|计算|分析|读取|访问|处理|汇总|统计)/.test(raw))return;
  if(/排除|例外|忽略|跨月|对比|另一个|另查|还要|上月|下月|read_file|list_files|(?:alipay|finance)_(?:transactions|summary)|\.(?:csv|xlsx?|bean(?:count)?)\b/i.test(raw))return;
  return {tool,month:request.month};
}

export function expenseRows(message:string):ExpenseRows|undefined{
  const months=[...message.matchAll(/(?:只读分析|请分析|汇总|核对|统计)\s*(\d{4})\s*(?:年\s*|-)(1[0-2]|0?[1-9])\s*(?:月|(?=[，。；：:\s]|$))/g)];
  const requests=[...message.matchAll(/单笔\s*(?:≥|>=|不少于|至少)\s*(\d{1,9}(?:\.\d{1,2})?)\s*元(?:的)?(?:大额)?支出(?:清单|明细|列表)(?:[（(]([^）)\n]{1,90})[）)])?/gu)];
  if(months.length!==1||requests.length!==1||/示例|假设|不用|仅(?:要|需)汇总|(?:不|不要|禁止|不必|无需|不得|请勿|避免)[^。；，\n]{0,15}(?:明细|单笔|清单|列出|展示|支付方式|付款方式)/u.test(message))return;
  const [,year,month]=months[0], [,amount,fields=""]=requests[0];
  const minCents=Math.round(Number(amount)*100);
  if(!minCents||!/(?:商户|交易对方)/u.test(fields)||!/(?:商品|说明)/u.test(fields))return;
  return {month:year+"-"+month.padStart(2,"0"),minCents,paymentMethod:/支付方式|付款方式/.test(fields)};
}

interface Expense {time:string;counterparty:string;description:string;amount:number;paymentMethod:string}
type Group={name:string;total:number;count:number};
type Item={key:string;cents:number};
export type BillTables={
  month:string;minCents:number;
  items?:Item[];
  categories?:(Item&{count:number})[];
  merchants?:(Item&{count:number})[];
};

// Local comparison keys only. Never copy free-form bill text into repair
// instructions or reconstruct a second set of transaction descriptions.
export function billKey(...fields:string[]){
  return createHash("sha256").update(JSON.stringify(fields.map(s=>s.trim().replace(/\s+/gu," ")))).digest("hex");
}
export function billTables(rule:ExpenseRows|undefined,expenses:Expense[],categories:Group[],merchants:Group[]):BillTables|undefined{
  if(!rule?.paymentMethod||!expenses.length||expenses.some(e=>!e.time.startsWith(rule.month+"-")||e.amount<0))return;
  const explicit=(field:string)=>!!field.trim()&&!/^(?:\/|未提供|未分类|对方未知|未知商户)$|(?:\d[ -]?){10,}\d|[\r\n|]/u.test(field.trim());
  const project=(groups:Group[])=>groups.length&&groups.length<=5&&groups.every(g=>explicit(g.name))?
    groups.map(g=>({key:billKey(g.name),cents:Math.round(g.total*100),count:g.count})):undefined;
  const large=expenses.filter(e=>Math.round(e.amount*100)>=rule.minCents);
  // Bound by the same limit as expenseEvidence. A preview is never proof
  // that a row is missing. Skip masked or otherwise ambiguous fields.
  const items=large.length&&large.length<=20&&large.every(e=>
    [e.counterparty,e.description,e.paymentMethod].every(explicit)&&/^\d{4}-\d\d-\d\d\b/.test(e.time))?
    large.map(e=>({key:billKey(e.time.slice(0,10),e.counterparty,e.description,e.paymentMethod),cents:Math.round(e.amount*100)})):undefined;
  return {month:rule.month,minCents:rule.minCents,items,categories:project(categories),merchants:project(merchants)};
}

export function expenseEvidence(rule:ExpenseRows|undefined,month:string|undefined,expenses:Expense[]){
  if(!rule||rule.month!==month)return [];
  const items=expenses.filter(e=>e.time.startsWith(month+"-")&&Math.round(e.amount*100)>=rule.minCents);
  const clean=(s:string)=>s.trim().replace(/\s+/g," ").replace(/(?:\d[ -]?){10,}\d/g,"[号码已隐藏]").replace(/^\/$/,"")||"未提供";
  const rows=["单笔支出 ≥ "+(rule.minCents/100).toFixed(2)+" 元，共 "+items.length+" 笔"+(items.length>20?"，仅展示前 20 笔，剩余需查明细":"")];
  for(const e of items.slice(0,20)){
    const parts=[e.time.slice(0,10),clean(e.counterparty),clean(e.description),"¥"+e.amount.toFixed(2)];
    if(rule.paymentMethod)parts.push("支付方式 "+clean(e.paymentMethod));
    rows.push("- "+parts.join(" · "));
  }
  return rows;
}
