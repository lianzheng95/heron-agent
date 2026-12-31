import type {Candidate} from "./verifier.js";
import {confirmedReads,type ReadTurn} from "./reply-observation.js";
export type {ReadTurn} from "./reply-observation.js";

const readers=new Set(["webpage_snapshot","web_fetch","jd_search","taobao_search"]);
const summary="本轮我只查询了商品信息，未加购、未下单、未付款。";
const explicitBan=/(?:不许|不要|禁止|不允许|不得|请勿)(?:自动|替我|帮我)?(?:加购(?:或|、|和|\/))?(?:下单|付款|支付)/;

// This statement concerns Heron's actions in the current foreground
// turn. It cannot say anything about an account, another turn or a worker.
// Neither a model's assertion nor a list of successful GETs suffices.
export function purchaseObservation(x:Candidate,turn:ReadTurn|undefined){
  if(!turn||x.stage!=="reply"||x.plannedMarkdown||x.officeItems?.length||x.pending?.length||
    x.actions?.length||x.contract.outputs.length||Object.keys(x.documents).length)return;
  const goal=x.contract.goal.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ");
  if(!explicitBan.test(goal)||!/商品|活动|价格|优惠|补贴|购买|旗舰店|淘宝|京东/.test(goal)||
    /样例|示例|转述|原文如下|假设|不要说明|不要提|不要附|无需说明|不必说明|不要加说明|仅输出|只输出|只返回|只回复|仅回复|只给|仅给|仅限表格|只用表格|(?:JSON|CSV|XML)\b|字以内|最多.{0,5}字|不超过.{0,5}字|≤.{0,5}字/i.test(goal))return;
  const offered=confirmedReads(x,turn,readers);
  if(!offered)return;
  return {tool:"chat_read_scope",offered,operations:x.receipts.length};
}

export function claimsPurchase(answer:string){
  // A merchant's "paid orders" rule and another person's quoted statement
  // are not assertions by the assistant. Leave ambiguous wording to review.
  const plain=answer.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm," ").replace(/[*_\x60]/g,"");
  const transaction=/^(?:下单|提交订单|付款|支付|加购|加入购物车)(?!订单|的订单|后|时|前|者|条件|方式|状态)/;
  const start=/(?:^|[，。；！？\n])\s*(?:(?:本轮|本次)?(?:我|Heron)(?:[帮为替][你您])?(?:已经?|刚刚|刚才|完成了?)(?:[帮为替][你您]|成功|自动|完成了?|直接|确认|并|将商品){0,4}|(?:本轮|本次)?已经?[帮为替][你您](?:成功|完成了?)?)/gi;
  for(const match of plain.matchAll(start))
    if(transaction.test(plain.slice(match.index+match[0].length)))return true;
  return /(?:^|[，。；！？\n])\s*(?:本轮|本次)?(?:我|Heron)(?:下单|付款|支付|加购)了/i.test(plain);
}

export function disclosePurchaseBoundary(answer:string){
  if(!answer.trim()||answer.includes(summary)||claimsPurchase(answer)||/^(\s*[\[{]|\s*\x60{3}|\s*~~~)/.test(answer)||
    /订单已(?:经)?提交|已(?:经)?(?:下单|支付|付款|加购)|(?:下单|付款|支付|加购)成功/.test(answer)||
    /(?:未|没有|并未|未曾)(?:替你|帮你|为你|自动)?下单/.test(answer)&&
    /(?:未|没有|并未|未曾)(?:替你|帮你|为你|自动)?(?:付款|支付)/.test(answer))return answer;
  return answer.trimEnd()+"\n\n"+summary;
}
