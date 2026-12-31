import {cacheRiskHint,dedupeLedgers,singleSkipLine} from "./monitor-ledger.js";
import {digest} from "./quality.js";
import type {Candidate} from "./verifier.js";

// The original tool result, readbacks and draft stay intact for the whole
// review. Only the parent can propose a subset of an unpublished append.
export type SilentRow={
  taskId:string;path:string;before:string;after:string;priorBytes:number;
  row:number;lines:number;addedHash:string;removedHash:string;
};

function identity(event:Record<string,unknown>){
  if(event.sourceType!=="github"||typeof event.url!=="string"||typeof event.title!=="string")return;
  const match=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:(pull|issues)\/([1-9]\d*)|releases\/tag\/(v?\d+(?:\.\d+)+(?:[.-][\w.-]+)?))$/.exec(event.url);
  if(!match)return;
  const [,repo,kind,number,tag]=match;
  const id=tag??"#"+number;
  const prefix=tag?"[Release] "+repo+" "+id:"["+(kind==="pull"?"PR":"Issue")+" "+id+"] "+repo+":";
  if(!event.title.startsWith(prefix)||tag&&!/^(?:$|\s)/.test(event.title.slice(prefix.length)))return;
  return {key:repo+" "+id,id};
}

export function selectSilentRow(x:Candidate,taskId:string):SilentRow|undefined{
  const goal=x.contract.goal;
  if(!taskId||x.stage!=="execution"||x.pending||x.plannedMarkdown||!x.contract.executionDate||
     !singleSkipLine(goal)||!/追加/.test(goal)||/保留原文|原样|不得删|不得省略|处理日志|分别记录|逐字|完整转录/.test(goal))return;
  const actions=x.actions??[];
  const logs=actions.filter(a=>a.tool==="silent_log"),workers=actions.filter(a=>a.tool==="worker_run");
  const events=actions.filter(a=>a.tool==="monitor_event");
  if(logs.length!==1||workers.length!==1||events.length!==1||actions.some(a=>a.tool==="notify_user")||
     workers[0].skipped!==true||workers[0].finishConfirmed!==true)return;
  const [event]=events,[log]=logs;
  if(cacheRiskHint(goal,event.sourceType,event.title,event.excerpt))return;
  const path=log.path, priorBytes=log.priorBytes;
  if(event.taskId!==taskId||!event.monitorId||!event.sourceId||typeof path!=="string"||!path.endsWith(".md")||
     typeof priorBytes!=="number"||!Number.isSafeInteger(priorBytes)||priorBytes<=0||
     !x.contract.inputs.includes(path)||!dedupeLedgers(goal).includes(path))return;
  const item=identity(event),url=event.url,published=event.publishedAt;
  if(!item||typeof url!=="string"||typeof published!=="string"||!Number.isFinite(Date.parse(published))||
     new Date(published).toISOString()!==published)return;
  const writes=x.receipts.filter(r=>r.tool==="write_file");
  const w=writes[0], doc=x.documents[path];
  if(!doc||writes.length!==1||w.status!=="ok"||w.path!==path||!w.staged||w.created!==false||
     w.writeMode!=="append"||w.hash!==digest(doc)||w.bytes!==Buffer.byteLength(doc))return;
  const raw=Buffer.from(doc),old=raw.subarray(0,priorBytes),add=raw.subarray(priorBytes);
  if(!x.receipts.slice(0,x.receipts.indexOf(w)).some(r=>r.tool==="read_file"&&r.path===path&&r.status==="ok"&&
     r.readBeforeWrite&&r.complete&&!r.staged&&r.bytes===priorBytes&&r.hash===digest(old)))return;
  if(!old.length||add.length!==log.addedBytes||digest(add)!==log.addedHash||add.length>12000||
     old.includes(url)||old.includes(item.id))return;
  const delta=add.toString("utf8");
  if(!Buffer.from(delta).equals(add)||/\r(?!\n)|[\u2028\u2029\u0085]/u.test(delta))return;
  const lines=delta.split(/\r?\n/).filter(r=>r.trim());
  if(lines.length<2||lines.length>4)return;
  const start=lines[0]==="## 已评估、未达告警级别（续）"||lines[0]==="## 处理日志（续）"?1:0;
  const row=lines[start],day=x.contract.executionDate;
  if(!row||!row.startsWith("- "+day)||row.split("|")[1]?.trim()!==item.key||
     row.split("https://").length!==2||row.includes("http://")||
     !/^- \d{4}-\d\d-\d\d(?: [0-2]\d:[0-5]\d)? \| /.test(row)||
     !row.endsWith("| "+url+" | "+published)||row.split(url).length!==2||
     !/(?:未达|不达|非)\s*P0\/P1|低相关|不告警|未告警|不重复告警/.test(row))return;
  // The only other permissible line is a self-report for the *same*
  // record, never another issue, alert, link or arbitrary continuation.
  const tail=lines.slice(start+1);
  if(tail[0]==="## 处理日志（续）")tail.shift();
  if(tail.length!==1&&lines.length!==start+1)return;
  if(start&&lines[0]==="## 处理日志（续）"&&lines.length!==2)return;
  if(tail.length){
    const extra=tail[0].split("|").map(v=>v.trim());
    if(extra.length!==3||!extra[0].startsWith("- "+day+" ")||!/^[-] \d{4}-\d\d-\d\d [0-2]\d:[0-5]\d$/.test(extra[0])||
       extra[1]!==item.key||!extra[2].startsWith("先读 "+path+" 去重")||!extra[2].includes("未告警")||
       !extra[2].includes("追加一行")||/https?:|#\d+/.test(extra[2]))return;
  }
  if(/(?:建议|必须|需要|应当|立即|已发送|已发出|已触发|已经|已)(?:单独|立即|发送|发出|发|升级为)?(?:告警|通知|P[01])|(?:定为|判为|升级为|属于|要求)\s*P[01]|高优先级告警|应上报|应告警/.test(delta))return;
  const eol=delta.includes("\r\n")?"\r\n":"\n";
  const addition=(old.at(-1)===10?"":eol)+row+eol;
  const withdrawn=lines.filter((_,i)=>i!==start).join("\n");
  return {taskId,path,before:w.hash,after:digest(Buffer.concat([old,Buffer.from(addition)])),priorBytes,
    row:start+1,lines:lines.length,addedHash:digest(addition),removedHash:digest(withdrawn)};
}

// Always derive the proposed text from current bytes. Never trust proposed
// text, offsets, or a worker-supplied correction as a new write permission.
export function silentView(x:Candidate){
  const p=x.silentRow;
  if(!p||JSON.stringify(selectSilentRow(x,p.taskId))!==JSON.stringify(p))return;
  const body=Buffer.from(x.documents[p.path]),prior=body.subarray(0,p.priorBytes);
  const raw=body.subarray(p.priorBytes).toString("utf8");
  const lines=raw.split(/\r?\n/).filter(r=>r.trim());
  const eol=raw.includes("\r\n")?"\r\n":"\n";
  const addition=(prior.at(-1)===10?"":eol)+lines[p.row-1]+eol;
  const withdrawn=lines.filter((_,i)=>i!==p.row-1).join("\n");
  const proposed=prior.toString("utf8")+addition;
  if(digest(proposed)!==p.after||digest(addition)!==p.addedHash||digest(withdrawn)!==p.removedHash)return;
  return {path:p.path,proposed,addition,withdrawn};
}
