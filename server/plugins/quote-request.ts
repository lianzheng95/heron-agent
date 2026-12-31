import type {Receipt} from "../quality.js";
import {decimalProduct,quoteScenarios} from "./quote-numbers.js";

export type FxRequest={base:string;target:string};
const currencies:Record<string,string>={美元:"USD",欧元:"EUR",人民币:"CNY",港币:"HKD",港元:"HKD",日元:"JPY",英镑:"GBP",澳元:"AUD",加元:"CAD",瑞郎:"CHF"};

// Narrow only a single named fiat pair in a self-contained conversion.
// Requests for a bank price, profile, account records, extra sources or a
// recurring observation need a broader tool set.
export function fxRequest(text:string):FxRequest|undefined {
  if(!/(?:只|仅|直接)(?:输出|回复)(?:一份)?(?:简洁的?)?\s*Markdown/i.test(text)||
    !/汇率/.test(text)||!/敏感性|换汇窗口|换算|折合|折算/.test(text)||
    !/当前|最新|实时/.test(text)||
    /行情|股票|基金|加密资产|比特币|交易记录|账单|账本|对账|发票|文件|工作区|附件|我的账户|风险承受|个人资料|画像|上次|之前|接着|继续|基于上|邮件|日历|新闻|搜索|网页|网站|交叉验证|查询银行|(?:查询?|获取|根据|对比|结合|比较|按)[^，。；\n]{0,8}(?:银行|牌价)|提醒|监控|关注任务|另存|安排|导出|发送|链接|独立来源|另一个|其他币种|多币种|顺便|另外|额外|结合|再查|一并|示例|举例说明|^\s*>/m.test(text))return;
  const pairs=[...new Set([...text.matchAll(/\b([a-z]{3})\s*\/\s*([a-z]{3})\b/ig)].map(m=>m[1].toUpperCase()+"/"+m[2].toUpperCase()))];
  if(pairs.length!==1)return;
  const [base,target]=pairs[0].split("/");
  if(base===target||![base,target].every(c=>Object.values(currencies).includes(c)))return;
  if(Object.entries(currencies).some(([unit,c])=>text.includes(unit)&&c!==base&&c!==target))return;
  for(const m of text.matchAll(/\b[A-Z]{3}\b/g))if(m[0]!==base&&m[0]!==target)return;
  return {base,target};
}

export function currencyName(code:string){
  return Object.keys(currencies).find(name=>currencies[name]===code);
}

export function fxSpec({base,target}:FxRequest){
  return {
    description:"查询 "+base+"/"+target+" 参考汇率，1 "+base+" 兑换若干 "+target+"。参考日与抓取时间分列。按未舍入的报价换算，敏感性表沿用该报价方向。另算倒数报价的变动时单独说明口径。",
    parameters:{type:"object",properties:{
      base:{type:"string",enum:[base]},symbols:{type:"string",enum:[target]},
      amount:{type:"number",description:base+" 金额，默认 1"},
      date:{type:"string",description:"最新报价省略，指定日期用 YYYY-MM-DD"},
    },additionalProperties:false},
  };
}

export function fxArguments(req:FxRequest,args:Record<string,unknown>){
  const match=(field:unknown,code:string)=>field===undefined||typeof field==="string"&&field.trim().toUpperCase()===code;
  return match(args.base,req.base)&&match(args.symbols,req.target);
}

// Only use the stated principal in the base currency. The tool's amount can
// simply be 1 or one instalment. Never infer a principal from the answer.
function sensitivity(goal:string){
  const text=goal.replace(/[*\x60]/g,"");
  if(!/敏感性/.test(text)||/举例|示例|原文如下|按倒数|采用倒数|反向报价|^>/m.test(text))return;
  const req=fxRequest(text.replace(/(?:不要|请勿|禁止|不得|无需|不)(?:写|建|创建)[^，。；\n]*/gu,""));
  if(!req)return;
  const amounts=[...text.matchAll(/(?:合同金额|本金|订单金额|合同总额|订单总额)\s*[为是共：:]?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*(美元|欧元|人民币|港币|港元|日元|英镑|澳元|加元|瑞郎|[A-Z]{3})/g)];
  if(amounts.length!==1)return;
  const [,whole,fraction,unit]=amounts[0];
  if((currencies[unit]??unit)!==req.base)return;
  const amount=Number(whole.replaceAll(",","")+(fraction??""));
  if(!(amount>0&&amount<=1e12))return;
  const steps=[...new Set([...text.matchAll(/±\s*(\d{1,2}(?:\.\d{1,4})?)\s*[%％]/g)].map(m=>Number(m[1])))];
  if(!steps.length||steps.length>6||steps.some(s=>s<=0))return;
  return {...req,amount,steps};
}

// Derive a second calculation solely from successful, complete gateway
// receipts. Keep each date separate even when a later quote is different.
export function fxComparison(goal:string,receipts:Receipt[]){
  if(!receipts.some(r=>r.tool==="fx_rates"&&r.status==="ok"))return;
  const req=sensitivity(goal);
  if(!req)return;
  const {base,target,amount,steps}=req,observations=[];
  for(const [i,r] of receipts.entries()){
    if(r.tool!=="fx_rates"||r.status!=="ok"||r.clipped||r.redacted||!r.excerpt)continue;
    const lines=r.excerpt.split("\n");
    const ref=/^法币汇率（(?:欧洲央行|Frankfurter，|自定义汇率接口，)参考日期 (\d{4}-\d\d-\d\d)）[：:]?$/.exec(lines[0]);
    if(!ref||new Date(ref[1]+"T00:00:00Z").toJSON()?.slice(0,10)!==ref[1])continue;
    const matches=lines.slice(1).map(s=>/^- [\d,.e+-]+ ([A-Z]{3}) = [\d,.e+-]+ ([A-Z]{3})（汇率 ([\d.e+-]+)）$/.exec(s))
      .filter(m=>m?.[1]===base&&m[2]===target);
    if(matches.length!==1)continue;
    const rate=Number(matches[0]![3]);
    if(!(rate>0&&rate<1e12))continue;
    observations.push({operation:i+1,requestedDate:r.parameters?.date,referenceDate:ref[1],observedAt:r.observedAt,rate,
      total:decimalProduct(amount,rate),changes:steps.map(p=>quoteScenarios(amount,rate,p))});
  }
  if(observations.length&&observations.length<=3)return {base,target,amount,observations};
}
