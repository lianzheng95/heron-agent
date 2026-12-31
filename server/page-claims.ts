import {digest} from "./quality.js";
import {pageLimits} from "./page-limits.js";
import {confirmedReads,type ReadTurn} from "./reply-observation.js";
import {sourceScope} from "./workbench/source-scope.js";
import type {Candidate} from "./verifier.js";

// An omission in the visible text cannot establish absence on the page.
// Only narrow the subject of a plain assertion. Do not infer what is
// missing, import any source wording, or rewrite instructions or quotations.
const reader=new Set(["webpage_snapshot","web_fetch"]);
const subject=/(^|[。；，！][ \t]*(?:但|但是|不过)?|^(?:[-*]|\d{1,2}\.) +)(?:页面|网页)(?:本身)?(?=(?:也)?(?:未|没(?:有)?)(?:明确)?(?:写(?!入|好|完)|说明|注明|标明|提及|列出|给出))/g;
const locked=/示例|举例|模板|样例|引用|原样|逐字|照抄|原文|改写|校对|转述|翻译|严格|固定格式|[字行段]以内|最多|上限|不超过|字数|[≤<]\s*\d|只列|只写|仅列|仅写|(?:JSON|CSV|XML)\b/i;

export function scopePageClaims(x:Candidate,turn:ReadTurn){
  const {goal,inputs,outputs}=x.contract;
  if(x.stage!=="reply"||inputs.length||outputs.length||x.pending||x.officeItems||x.plannedMarkdown||
    x.capacityOmissions?.length||Object.keys(x.documents).length||x.receipts.length!==1||
    x.actions?.some(a=>!["chat_read_scope","offer_form","reply_observation"].includes(String(a.tool)))||
    !/(?:直接回复|直接输出|直接回答)(?:一份)?\s*Markdown\b/i.test(goal)||locked.test(goal)||
    !confirmedReads(x,turn,reader))return;
  const r=x.receipts[0],s=r.excerpt;
  if(!s||s.length>12000||r.clipped||r.redacted||r.outputHash!==digest(s)||
    !pageLimits(r)?.some(l=>l==="text"||l==="response"))return;
  const scope=sourceScope(goal,true);
  if(!scope?.url||!scope.tools.includes(r.tool))return;
  if(r.tool==="webpage_snapshot"){
    const lines=s.split(/\r?\n/,4);
    if(r.parameters?.focused!==false||!lines[0].startsWith("网页快照：")||
      lines[1]!=="- URL："+scope.url||lines[3]!=="- 提取条件：无关键词，忽略数字：否")return;
  }else if(!s.startsWith("URL: "+scope.url+"\n\n"))return;
  if(x.answer.length>20000||/~~~|\x60{3}|<!--|<\/?[a-z]|^[ \t]*>|^ {4}|^\t|[「」『』"‘’]/im.test(x.answer))return;
  const rows=x.answer.split("\n"),lines:number[]=[];
  let changes=0;
  for(const [i,row] of rows.entries()){
    if(/[“”]/.test(row.replace(/“[^“”]*”/g,"")))return;
    if(/^[#|]|[|\x60\[\]<>?？]|https?:|引用|原话|原文|假如|如果|假设|即使|除非|^若|[，。；]若[^，；]*$/.test(row))continue;
    const visible=row.replace(/“[^“”]*”/g,m=>"#".repeat(m.length));
    const matches=Array.from(visible.matchAll(subject));
    if(!matches.length)continue;
    lines.push(i+1);
    changes+=matches.length;
    if(changes>12)return;
    for(const m of matches.reverse()){
      const at=m.index!+m[1].length;
      rows[i]=rows[i].slice(0,at)+"本次摘录"+rows[i].slice(m.index!+m[0].length);
    }
  }
  if(changes)return {answer:rows.join("\n"),lines,changes};
}
