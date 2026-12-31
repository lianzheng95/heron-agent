import type {ChatToolTrace} from "./types.js";
import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";
import {sourceScope} from "./workbench/source-scope.js";

export type ReadTurn = {
  offered:readonly string[];
  calls:readonly Pick<ChatToolTrace,"id"|"name"|"status">[];
};

const canonical=(name:string)=>name==="fetch_url"?"web_fetch":name;

// Tool call IDs in the chat and the gateway are separate namespaces.
// Reconcile both sequences in this contract, never an earlier message.
export function confirmedReads(x:Candidate,turn:ReadTurn,readers:ReadonlySet<string>){
  const offered=turn.offered.map(canonical);
  const calls=turn.calls;
  if(!offered.length||!offered.every(name=>readers.has(name))||!calls.length||calls.length!==x.receipts.length||
    new Set(calls.map(c=>c.id)).size!==calls.length||new Set(x.receipts.map(r=>r.call)).size!==calls.length)return;
  for(const [i,c] of calls.entries()){
    const op=x.receipts[i];
    if(!c.id||c.status!=="done"||!offered.includes(canonical(c.name))||op.tool!==canonical(c.name)||
      op.status!=="ok"||!op.call||!/^[a-f0-9]{64}$/.test(op.outputHash)||op.exported||op.officeWrite||op.path)return;
  }
  return offered;
}

const queryLabel=/(?:检索|查询|抓取|爬取|读取|采集|查阅|接收|获取|访问|核验|查看|搜索)(?:结果)?(?:完成|返回|接收)?(?:的)?(?:时间|日期|时刻|于)|(?:检索|查询|抓取|采集|读取)[：: ]+\d{4}|(?:retrieved|accessed|fetched|queried|observed)(?:_?at| at| on)/i;
const locked=[
  /(?:另外|再|同时|然后|顺便|也)(?:帮我)?(?:用|查|搜索|检索|读取|抓取|打开)|跨源|多来源|其他来源|其它来源/,
  /(?:不要|不用|请勿|无需|不必|不得|不需要|不能|禁止|不允许)(?:再|另外|附加|任何)?(?:写(?!文件)|加(?!购)|给出|标|提|列|附|说明|补充|额外|时间|显示|记录|注明|包括|包含|输出)|省略|不加说明|不含来源/,
  /(?:只|仅)(?:需|写|给|列|要|提供|返回|输出|回复|展示|限)|严格(?:按照|按)|逐字|原样|固定格式|限定格式|模板|最后一行|以.{1,20}结尾/,
  /(?:最多|不超过|限定).{0,7}(?:字|行|段)|(?:字|行|段)以内|[≤<]\s*\d+|(?:JSON|CSV|XML|UTC|GMT)\b|时区|当地时间|时间戳|示例|样例|翻译|译文/i,
];
const links=(s:string)=>s.match(/https:\/\/[^\s，。；<>）)\]]+/g)??[];
const longDate=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",dateStyle:"short",timeStyle:"medium",hourCycle:"h23"});

// Only the control plane timestamp is trusted. Even a plausible time in a
// title or page is source data, never the time Heron received the response.
export function replyObservation(x:Candidate,turn:ReadTurn|undefined){
  if(!turn||x.stage!=="reply"||x.plannedMarkdown||x.pending?.length||x.officeItems?.length||
     x.contract.inputs.length||x.contract.outputs.length||Object.keys(x.documents).length||
     x.actions?.some(a=>a.tool!=="chat_read_scope")||!x.receipts.length||x.receipts.length>2)return;
  const {goal}=x.contract,body=x.answer;
  if(!/(?:直接回复|直接回答|直接输出)(?:一份)?\s*Markdown\b/i.test(goal)||!/一次性|只做这一次/.test(goal)||
     locked.some(re=>re.test(goal))||/^\s*[\[{<]|\x60{3}|~~~|<!--|任务未完成|^(?:抱歉|对不起)|(?:无法|未能|未成功|未实际|没有)(?:获取|读取|抓取|完成|检索|访问)/.test(body)||
     !/^#{1,6}\s+\S/m.test(body)||queryLabel.test(body.replace(/[*_\x60]/g,"")))return;
  const scope=sourceScope(goal,true);
  if(!scope||!confirmedReads(x,turn,new Set(scope.tools)))return;
  const r=x.receipts.at(-1)!;
  if(!r.excerpt||r.redacted||r.clipped||digest(r.excerpt)!==r.outputHash||!r.observedAt||
     !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.observedAt))return;
  const date=new Date(r.observedAt);
  if(!Number.isFinite(date.getTime())||date.toISOString()!==r.observedAt)return;
  let label:string;
  if(scope.jobRanking&&r.tool==="jobs_resume_match"){
    if(x.receipts.length===2&&x.receipts[0].tool!=="resume_status")return;
    const cited=links(body),returned=new Set(links(r.excerpt));
    if(!cited.length||!cited.every(link=>returned.has(link)))return;
    label="职位检索";
  }else if(scope.url&&x.receipts.length===1&&/^(?:web_fetch|webpage_snapshot)$/.test(r.tool)){
    const lines=r.excerpt.split(/\r?\n/,2);
    if(r.tool==="web_fetch"?lines[0]!=="URL: "+scope.url:
       !lines[0].startsWith("网页快照：")||lines[1]!=="- URL："+scope.url)return;
    label="网页抓取";
  }else return;
  const stamp="本次"+label+"结果的接收时间为 "+longDate.format(date)+"（北京时间）。";
  return {answer:body+"\n\n"+stamp,operation:x.receipts.length,observedAt:r.observedAt};
}
