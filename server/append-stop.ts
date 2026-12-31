import type {Candidate,Verdict} from "./verifier.js";
import type {RunDrafts} from "./run-drafts.js";
import {digest} from "./quality.js";

// A failed comparison or an answer about a file can still be resolved by
// changing the reply. Require two explicit references to the staged file,
// from a negative check and a finding, before dispensing with that attempt.
function fileTarget(target:string,path:string){
  const text=target.trim();
  if(!text.startsWith(path))return false;
  const suffix=text.slice(path.length);
  return (!suffix||/^[ \t（(，：:]/u.test(suffix))&&
    !/答复|回答|回复|回信|回执|对照|比对结果|比较|一致性|不一致|口径差|final[\s_-]*reply|answer|reply|response|summary|mismatch|compar|vs\b|[\r\n]|[.](?:jsonl?|md)\b/iu.test(suffix);
}

export function unavailableAppend(x:Candidate,v:Verdict,drafts:RunDrafts){
  const actions=x.actions??[];
  if(x.stage!=="execution"||x.pending||x.appendText||x.silentRow||x.plannedMarkdown||x.officeItems||
     x.capacityOmissions?.length||v.decision!=="REPAIR_REQUIRED"||!v.checks?.length||
     !actions.some(a=>a.tool==="worker_run"&&a.finishConfirmed===true&&!a.skipped)||
     !actions.some(a=>a.tool==="monitor_event"||a.tool==="schedule_clock")||
     actions.some(a=>a.tool==="silent_log"||a.tool==="notify_user"))return;
  const last=new Map<string,number>();
  for(const [i,r] of x.receipts.entries()){
    if(r.tool!=="write_file")continue;
    if(r.status!=="ok"||!r.path||!r.staged||r.writeMode!=="append"||r.created!==false||!r.hash)return;
    last.set(r.path,i);
  }
  if(last.size!==drafts.size)return;
  for(const [path,i] of last){
    const doc=x.documents[path];
    if(!doc||!drafts.staged(path)||digest(doc)!==x.receipts[i].hash)return;
  }
  for(const [path,i] of last){
    const check=v.checks.findIndex(c=>!c.matches&&fileTarget(c.target,path));
    if(check<0)continue;
    const issue=v.issues.findIndex(f=>fileTarget(f.target,path)&&
      !/FALSE_READ|UNLISTED|REPLY|ANSWER|RESPONSE|答复|回复|回答/i.test(f.code));
    if(issue>=0)return {path,hash:x.receipts[i].hash,operation:i+1,check:check+1,issue:issue+1};
  }
}
