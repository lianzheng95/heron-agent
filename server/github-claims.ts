import {digest,type Contract,type Evidence,type Receipt} from "./quality.js";
import {dedupeLedgers,singleSkipLine} from "./monitor-ledger.js";
import type {Candidate} from "./verifier.js";

type Source={sourceType?:unknown;title?:unknown;url?:unknown;excerpt?:unknown};
function openPull(e:Source){
  if(e.sourceType!=="github"||typeof e.title!=="string"||typeof e.url!=="string"||
     typeof e.excerpt!=="string"||!/^状态: open(?: \(draft\))? · 作者: /.test(e.excerpt))return;
  const parts=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)$/.exec(e.url);
  if(!parts||!e.title.startsWith("[PR #"+parts[2]+"] "+parts[1]+": "))return;
  return {repo:parts[1],id:"#"+parts[2],url:e.url};
}

// Never include a source's free text in system instructions.
export function releaseHint(goal:string,e?:Source){
  if(!/未说明/.test(goal)||!/不要猜|不得编造/.test(goal))return "";
  if(!e)return /上游/.test(goal)&&/简报/.test(goal)&&/发布/.test(goal)&&/\bPR\b/i.test(goal)
    ?"\n旧台账的 PR 状态不能证明版本收录。没有发行证据时写未说明，不沿用历史推断。":"";
  if(!/高优先级|P0\/P1/.test(goal)||!/升级|回归/.test(goal))return "";
  if(openPull(e))return "\nPR 开放或未合并只说明该请求的状态。无发行证据时，台账和结论写收录版本未说明，勿推断所有版本均未包含改动。";
  if(e.sourceType==="github"&&typeof e.title==="string"&&e.title.startsWith("[Release] ")&&
    typeof e.excerpt==="string"&&/崩溃|默认行为/.test(goal)&&
    /\bfixed a crash\b|\bnow (?:return|report|raise)s? an error\b|\bbreaking change\b|修复.{0,20}崩溃/i.test(e.excerpt.slice(0,8000)))
    return "\n区分修复前的故障和发布后的行为。按原文核对触发环境、错误返回及兼容性，结合用户范围决定是否告警，未说明的部署条件保留未知。";
  return "";
}

type Edit={from:string;to:string};
export type PullClaim={taskId:string;url:string;requestedHash:string;appendedHash:string;addedBytes:number;edits:Edit[]};
const phrase=/(?:未合并且|[，；、。])(?:也|尚)?未(?:进入?|合入)\s*(?:(v?\d+(?:\.\d+){1,2})\s*或\s*)?任何发布版本(?=[，；。、（）]|$)/gu;
function narrow(text:string){
  const hits=[...text.matchAll(phrase)];
  if(hits.length!==1)return;
  const [m]=hits,from=m[0];
  const left=text.slice(0,m.index),right=text.slice(m.index!+from.length);
  // Avoid quotes, conditions, examples and statements attributed to others.
  if(/[“‘「『《"'\x60]/u.test(left.replace(/“[^”]*”|‘[^’]*’|\x60[^\x60]*\x60/g,""))||
    /引用|原话|示例|假设|若|如果|据称|据发布|原文称|作者称|作者表示|发布说明称|说明中写|引用自|另一|其他 PR|历史记录|此前|上次|旧台账|假如|并非|不能说|不能断言/.test(left.split(/[。；]/).at(-1)!)||
    /^[”’」』》"'\x60]/.test(right))return;
  const to=(from.startsWith("未合并且")?"未合并，":from[0])+
    (m[1]?"是否收入 "+m[1]+" 或其他发布版本未核实":"收录版本未说明（本次未核实）");
  return {from,to};
}

// Restrict to the judgment section of a single event in an explicit
// append-only monitor. The receipt retains the exact reversible edits.
// This never infers priority or changes a direct write, prior row or quote.
export function scopePull(c:Contract,events:Evidence[],path:string,raw:string,monitorId:string,taskUrl:string,
    prior:()=>{text:string;truncated:boolean}){
  if(!path.endsWith(".md")||!c.taskId||!c.runId||c.runId!==c.id||!monitorId||!c.executionDate||
    !c.inputs.includes(path)||!dedupeLedgers(c.goal).includes(path)||!singleSkipLine(c.goal)||
    !/追加/.test(c.goal)||/原样|逐字|照录|转录|原封|不得改|禁止修改|保留原文/.test(c.goal)||
    Buffer.byteLength(raw)>12000||/\r(?!\n)|[\u2028\u2029\u0085]/u.test(raw))return;
  const actions=events.filter(v=>v.kind==="action"&&v.payload.tool!=="automation_history").map(v=>v.payload);
  const e=actions[0];
  if(actions.length!==1||e.tool!=="monitor_event"||e.taskId!==c.taskId||!e.sourceId||
    e.monitorId!==monitorId||e.url!==taskUrl||typeof e.publishedAt!=="string"||
    !Number.isFinite(Date.parse(e.publishedAt))||new Date(e.publishedAt).toISOString()!==e.publishedAt)return;
  const pull=openPull(e);
  if(!pull||!releaseHint(c.goal,e)||/已被收录|未被收录|未进入任何发布版本|(?:shipped|included|backported) in (?:any |v?\d)/i.test(e.excerpt))return;
  const ops:Receipt[]=events.filter(v=>v.kind==="operation").map(v=>v.payload);
  const reads=ops.filter(r=>r.tool==="read_file");
  if(reads.length!==1||ops.some(r=>r.status!=="ok"||!(r.tool==="list_files"||
    r.tool==="read_file"&&r.complete&&!r.staged&&r.path===path||
    r.tool==="web_fetch"&&r.excerpt?.startsWith("URL: "+taskUrl+"\n"))))return;
  const lines=raw.split(/(?<=\n)/);
  const targets=lines.filter(l=>l.includes(taskUrl));
  const key=pull.repo+" "+pull.id,day="- "+c.executionDate;
  if(targets.length!==1||lines.some(l=>l.trim()&&l!==targets[0]&&!/^## (?:处理日志|已评估、未达告警级别)（续）$/.test(l.trim())&&
    !(l.startsWith(day+" ")&&l.split("|")[1]?.trim()===key&&l.split("|")[2]?.trim().startsWith("先读 "+path+" 去重")&&!/https?:/.test(l))))return;
  const row=targets[0],fields=row.trimEnd().split(" | ");
  if(fields.length!==5||fields[0]!==day||fields[1]!==key||fields[3]!==taskUrl||fields[4]!==e.publishedAt||
    /https?:/.test(fields[2])||!/\bopen\b/.test(fields[2])||fields[2].split("判定：").length!==2)return;
  const judgment=fields[2].split("判定：")[1];
  const edit=narrow(judgment);
  if(!edit||row.split(edit.from).length!==2||row.includes(edit.to)||/#\d+/.test(judgment.split(edit.from)[0]))return;
  const old=prior();
  if(old.truncated||!old.text||reads[0].bytes!==Buffer.byteLength(old.text)||reads[0].hash!==digest(old.text)||
     old.text.includes(taskUrl)||old.text.includes(pull.id))return;
  const edits:Edit[]=[edit];
  // A stale cut-off statement can be removed only for this exact receipt,
  // byte count, deduplication key and a fully read, unchanged ledger.
  const marker="先读 "+path+" 去重：本次读取的台账内容（"+reads[0].bytes+" 字节，末尾被截断）中无该 PR 记录，去重键 "+
    pull.repo+pull.id+"；是否出现在被截断的尾部未核实。";
  if(row.split(marker).length===2&&row.includes("。"+marker))
    edits.push({from:marker,to:"已完整读取 "+path+"（"+reads[0].bytes+" 字节），未检出 "+pull.id+" 或该 PR 链接。"});
  lines[lines.indexOf(row)]=edits.reduce((s,fix)=>s.replace(fix.from,()=>fix.to),row);
  const content=lines.join("");
  const proof:PullClaim={taskId:c.taskId,url:pull.url,requestedHash:digest(raw),appendedHash:digest(content),addedBytes:Buffer.byteLength(content),edits};
  return {content,proof};
}

// A changed reason must refer to the same PR and match the exact staged
// append. An additional source, another PR, or invalidated edit fails closed.
export function alignPull(x:Candidate){
  if(x.stage!=="execution"||x.pending?.length||!x.actions?.some(a=>a.tool==="silent_log")||
     !x.answer.includes("发布版本")||/[\r\n]|https?:/.test(x.answer))return;
  const events=x.actions.filter(a=>a.tool==="monitor_event");
  const item=events.length===1&&openPull(events[0]);
  const writes=x.receipts.filter(r=>r.tool==="write_file"),w=writes[0],p=w?.pullClaim;
  if(!item||writes.length!==1||!p||events[0].taskId!==p.taskId||p.url!==item.url||
    w.status!=="ok"||!w.staged||w.writeMode!=="append"||!w.path||!Number.isSafeInteger(p.addedBytes)||p.addedBytes<=0||
    x.receipts.slice(x.receipts.indexOf(w)+1).some(r=>r.tool!=="read_file"||r.path!==w.path||r.hash!==w.hash))return;
  const doc=x.documents[w.path];
  if(!doc||digest(doc)!==w.hash||p.addedBytes>Buffer.byteLength(doc))return;
  const delta=Buffer.from(doc).subarray(-p.addedBytes);
  if(digest(delta)!==p.appendedHash)return;
  let original=delta.toString();
  for(const {from,to} of p.edits){
    if(original.split(to).length!==2)return;
    original=original.replace(to,()=>from);
  }
  if(digest(original)!==p.requestedHash)return;
  const ids=x.answer.match(/#\d+/g),fix=narrow(x.answer);
  const beforeId=x.answer.split(item.id)[0].trimEnd().replace(/\bPR$/,"").trimEnd();
  const repository=/([\w.-]+\/[\w.-]+)$/.exec(beforeId);
  if(repository&&repository[1]!==item.repo)return;
  if(ids?.length!==1||ids[0]!==item.id||!fix||!x.answer.split(fix.from)[0].includes(item.id)||
    !p.edits.some(e=>e.to.slice(1)===fix.to.slice(1)))return;
  return x.answer.replace(fix.from,()=>fix.to);
}
