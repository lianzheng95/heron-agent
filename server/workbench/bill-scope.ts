import type {ExpenseRows} from "../plugins/bill-evidence.js";

export type BillScope={
  id:string;directory:string;prefix:string;expenses?:ExpenseRows;month?:string;
};

// An export can span many months. Only bind the analysis period if the
// actual request, after the export description, identifies one month.
export function analysisMonth(text:string,expenses?:ExpenseRows){
  if(!expenses)return;
  const i=text.indexOf("只读分析");
  if(i<0||/跨月|环比|同比|分月|逐月|每月分别|按月统计|上月|下月|另一个月|去年|同期/.test(text))return;
  const m=/^只读分析\s*(20\d\d)\s*(?:年\s*|-)(1[0-2]|0?[1-9])\s*(?:月|(?=[，。；：:\s]|$))/.exec(text.slice(i));
  if(!m||expenses.month!==m[1]+"-"+m[2].padStart(2,"0"))return;
  if(/^\s*(?:至|到|[-~—～–])|\d+\s*月|20\d\d\s*[-/年]/.test(text.slice(i+m[0].length)))return;
  return expenses.month;
}

export function withinBillMonth(bill:BillScope,name:string,args:Record<string,unknown>){
  const month=bill.month;
  if(!month)return true;
  if(name==="read_file"||name==="list_files")return true;
  const summary=name===bill.prefix+"_summary";
  if(!summary&&name!==bill.prefix+"_transactions")return false;
  if(summary||bill.id==="personal_finance")
    return (args.month===undefined||args.month===month)&&args.from===undefined&&args.to===undefined;
  if(bill.id!=="alipay"||args.month!==undefined)return false;
  const day=(d:unknown)=>d===undefined||typeof d==="string"&&d.startsWith(month+"-")&&
    /^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
  return day(args.from)&&day(args.to)&&
    (args.from===undefined||args.to===undefined||String(args.from)<=String(args.to));
}

// These descriptions replace generic defaults, which would otherwise
// advertise the current month, all history or the whole workspace.
export function billSpec(bill:BillScope,name:string){
  const month=bill.month;
  if(!month)return {};
  const bound={type:"string",enum:[month]};
  if(name===bill.prefix+"_summary")return {
    description:month+" 月账单首选。汇总收支、分类和商户前五及指定大额支出。省略月份即查该月。",
    parameters:{type:"object",properties:{month:bound},additionalProperties:false},
  };
  if(name===bill.prefix+"_transactions"){
    const date={type:"string",description:"月内 YYYY-MM-DD"};
    const keyword={type:"string"},limit={type:"number",minimum:1,maximum:100};
    const properties=bill.id==="alipay"?{from:date,to:date,keyword,limit}:
      {month:bound,query:keyword,minAmount:{type:"number"},limit};
    return {description:"仅查 "+month+" 明细，默认整月，展示前20笔，可用关键词筛选。",
      parameters:{type:"object",properties,additionalProperties:false}};
  }
  if(name==="read_file"||name==="list_files"){
    const read=name==="read_file";
    return {description:read?"仅按工作区相对路径核对指定目录中的原表。":"需核对原表时列出指定账单目录，可省略路径。",
      parameters:{type:"object",properties:{path:{type:"string"}},...(read?{required:["path"]}:{}),additionalProperties:false}};
  }
  return {};
}
