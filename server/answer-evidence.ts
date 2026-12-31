import {mixedDirections} from "./health-evidence.js";
import {grossPayment} from "./bill-review.js";
import {chatArrival} from "./chat-timeline.js";
import type {Candidate,Finding} from "./verifier.js";

// Only a candidate reply, never an artifact or external write. The raw
// answer, proposal hash and receipt coordinates stay in the local ledger.
export function answerCorrection(x:Candidate){
  const {goal,inputs,outputs}=x.contract;
  if(x.stage!=="reply"||x.pending||x.officeItems?.length||x.plannedMarkdown||x.capacityOmissions?.length||
    inputs.length||outputs.length||!x.answer||x.answer.length>72000||
    !x.receipts.some(r=>r.healthRead||r.billTotals||r.wechatPage?.range)||
    /原样|严格格式|固定格式|逐字|模板|保留原文|翻译|复述|示例|样例|引用原文|不改动|不要改|不许改|禁止改|不可改|不允许改/.test(goal)||
    /\x60{3}|~~~|<!--|<pre\b|<code\b|\u202e|^\s*任务未完成/im.test(x.answer)||
    x.receipts.some(r=>r.officeWrite||r.exported||r.staged))return;
  let edit,issue:Finding|undefined;
  if(x.receipts.some(r=>r.healthRead)){
    if(Object.keys(x.documents).length)return;
    edit=mixedDirections(x);
    issue={code:"HEALTH_DIRECTION",target:"答复",detail:"分段日均值有升有降，不能把三项数值概括为同向。核对前后两段的逐日数据，保留不能推断因果的说明。"};
  }else if(x.receipts.some(r=>r.billTotals)){
    edit=grossPayment(x);
    issue={code:"BILL_REPAYMENT",target:"答复",detail:"支付方式名下的交易支出合计不足以证明单月应还金额或还款期限。保留原表金额，仅按已有证据表述。"};
  }else if(x.receipts.some(r=>r.wechatPage?.range)){
    if(Object.keys(x.documents).length)return;
    edit=chatArrival(x);
    issue={code:"CHAT_ARRIVAL",target:"答复",detail:"正文漏列了参与人另说的到达时间。保留原话，区分到达和集合，不改写群回复草稿。"};
  }
  if(edit&&issue)return {...edit,issue};
}
