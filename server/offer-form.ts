import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";
import {claimsPurchase} from "./purchase-observation.js";
import {confirmedReads,type ReadTurn} from "./reply-observation.js";
import {sourceScope} from "./workbench/source-scope.js";

// Copy only known field names. Never carry a value, link, untrusted
// instruction or a free-text command from a promotion into the answer.
const fields = new Map([
  ["订单号","order"],["订单编号","order"],["下单时间","ordered"],
  ["支付时间","paid"],["付款时间","paid"],["实付金额","amount"],
  ["截图","image"],["订单截图","image"],["支付截图","image"],["付款截图","image"],
  ["商品编号","sku"],["商品名称","product"],
]);
const material = /订单号|订单编号|交易号|订单ID|截图|截屏|实付金额|支付凭证|付款凭证/i;
const ambiguous = /示例|样例|举例|例如|可选|任选|选填|或|仅需|只需|如需|无需|不|禁止|勿|免填|取消|更正|改为|另行|以.+为准|假设|若|如果|除非|仅限|非必填|跳过|省略|忽略|指令/;
const conflicts = /(?:无需|免于|禁止|取消|免除|省略|跳过|未要求|请勿|未明确|未提及|免填|不).{0,12}(?:提交|填表|填写|表单|上传|截图|订单号)|(?:表单|材料).{0,10}(?:可选|选填|免填|作废|有误|取消|非必填)/;

function formFields(source: string[]) {
  const sections = source.flatMap((s,i) => /^(?:活动|优惠|返现|补贴)(?:规则|细则|说明)[：:]?$/.test(s.trim())?[i]:[]);
  if (sections.length!==1) return;
  const start = sections[0];
  const matches: {line:number; labels:string[]}[] = [];
  for (const [i,raw] of source.entries()) {
    const line = raw.trim();
    if (line.length>600 && /提交|填写|订单号|截图/.test(line)) return;
    if (conflicts.test(line)) return;
    if (!/提交|填写|上传|提供/.test(line) || !material.test(line)) continue;
    // A complete, positive, numbered instruction inside one rules section.
    // The capture must end on this line, never at the preview boundary.
    if (i<=start || i>start+40 || i===source.length-1 || ambiguous.test(line) ||
        !/^(?:第[一二三四五六七八九十\d]+步[：:]|\d+[.、])/.test(line)) return;
    const m = /(?:完成)?(?:支付|付款)后[，, ]*(?:持([^，,。；;]{2,70})[，,]\s*(?:点此|点击)?提交(?:信息|表单)(?:\s*[（(][^（）()]{1,30}名额[）)])?|(?:需|须|需要)(?:提交|填写|提供)[：: ]?([^，,。；;]{2,70}))[。.]?$/.exec(line);
    if (!m || (line.match(/(?:支付|付款)后/g)??[]).length!==1) return;
    const labels = (m[1]??m[2]).split(/\s*(?:、|和|及|与)\s*/).map(l=>l.trim());
    const kinds = new Set(labels.map(s=>fields.get(s)));
    if (labels.length<2 || kinds.has(undefined) || kinds.size!==labels.length || !kinds.has("order")) return;
    matches.push({line:i+1,labels});
  }
  if (matches.length!==1) return;
  const hit = matches[0];
  if (source.some((s,i)=>i!==hit.line-1 && /订单号|订单编号|截图|截屏|表单材料|提交材料/.test(s))) return;
  return hit;
}

function formRow(answer:string) {
  // Only add a missing row to an existing two-column conditions table.
  // Leave partial statements and disputed conditions to independent review.
  if (answer.length>20000 || claimsPurchase(answer) || material.test(answer) || conflicts.test(answer) ||
      /~~~|\x60{3}|<!--|^ {4}|^\t|<table|<details|无需填|不用填|不用提交|未说明.{0,8}(?:表单|材料)|表单材料|已提交|提交成功/m.test(answer)) return;
  const lines=answer.split(/\r?\n/);
  const headers=lines.flatMap((l,i)=>/^#{1,5}\s+(?:[①-⑳一二三四五六七八九十\d]+[、.）)]?\s*)?(?:活动|优惠|补贴|返现)(?:规则|门槛|条件|细则)\s*$/.test(l)?[i]:[]);
  if (headers.length!==1) return;
  let row=headers[0]+1;
  while (row<lines.length&&!lines[row].trim()) row++;
  if (!/^\|\s*(?:项目|事项|环节|条件)\s*\|\s*(?:页面原文要点|内容|说明|规则|要求|详情|要点)\s*\|\s*$/.test(lines[row]??"") ||
      !/^\|\s*:?-+:?\s*\|\s*:?-+:?\s*\|\s*$/.test(lines[row+1]??"")) return;
  let at=-1;
  for (row+=2; row<lines.length && lines[row].trim(); row++) {
    const pair=/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/.exec(lines[row]);
    if (!pair || !pair[1].trim() || !pair[2].trim()) return;
    if (!/填写表单|填表|提交表单/.test(pair[2])) continue;
    if (ambiguous.test(pair[2]) || /支付前|付款前|下单前/.test(pair[2])) return;
    if (!/支付|付款|下单/.test(pair[2])) continue;
    if (at!==-1) return;
    at=row+1;
  }
  if (at<0) return;
  return at;
}

export function offerForm(x:Candidate,turn:ReadTurn) {
  const {goal,inputs,outputs}=x.contract;
  if (x.stage!=="reply" || inputs.length || outputs.length || x.pending || x.plannedMarkdown || x.officeItems ||
      x.capacityOmissions?.length || Object.keys(x.documents).length || x.receipts.length!==1 ||
      x.actions?.some(a=>a.tool!=="chat_read_scope"&&a.tool!=="reply_observation") ||
      !x.actions?.some(a=>a.tool==="chat_read_scope") ||
      !confirmedReads(x,turn,new Set(["webpage_snapshot"]))) return;
  if (!/(?:活动|补贴|优惠|返现)[^。\n]{0,18}(?:条件|门槛|要求|规则|流程|材料)/.test(goal) ||
      !/只读这一个页面|仅此页|只看这一个页面|仅核对这一页|仅查看此页/.test(goal) ||
      !/(?:回复|输出)(?:一份)?\s*Markdown/i.test(goal) ||
      /严格|固定|逐字|原样|模板|样例|示例|翻译|转述|只列|只要|仅列|只写|限定|字数|最多|不超过|省略|跳过|别提|别写|别列|不提|不写|不列|无需|不得|不必|不展示|不展开|禁止|不要(?:说明|给|提|列|补充|加|附|展示|展开|写(?!文件))|不包括|排除|勿|表单|订单号|截图|JSON|CSV|[≤<]\s*\d/i.test(goal)) return;
  const r=x.receipts[0];
  const scope=sourceScope(goal,true);
  if (!scope?.url || !scope.tools.includes("webpage_snapshot") || !r.excerpt || r.excerpt.length>20000 || r.clipped || r.redacted ||
      r.pageLimits?.includes("response") || r.parameters?.focused!==false || digest(r.excerpt)!==r.outputHash || !r.observedAt) return;
  const source=r.excerpt.split(/\r?\n/);
  if (!source[0].startsWith("网页快照：") || source[1]!=="- URL："+scope.url ||
      source[3]!=="- 提取条件：无关键词，忽略数字：否" || !/^- SHA-256 指纹：[a-f0-9]{64}$/.test(source[4]) ||
      source.some(s=>s.includes("响应体超过")||s.includes("已截断处理"))) return;
  const stamp=/^- 抓取完成时间：(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/.exec(source[2]);
  if (!stamp) return;
  const lag=Date.parse(r.observedAt)-Date.parse(stamp[1]);
  if (!Number.isFinite(lag) || lag<0 || lag>60_000) return;
  const rule=formFields(source);
  const row=rule&&formRow(x.answer);
  if (!rule || !row) return;
  const lines=x.answer.split(/(?<=\n)/);
  const eol=x.answer.includes("\r\n")?"\r\n":"\n";
  const value="| 表单材料 | 快照列出的支付后提交材料包括"+rule.labels.join("、")+"。 |";
  lines.splice(row,0,(lines[row-1].endsWith("\n")?"":eol)+value+(row<lines.length?eol:""));
  return {answer:lines.join(""),proof:{operation:1,sourceLine:rule.line,answerLine:row+1,labels:rule.labels}};
}
