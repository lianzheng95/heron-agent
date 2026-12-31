import {readTextFile} from "./fs-tools.js";
import type {RunDrafts} from "./run-drafts.js";
import {originalsPresent,outputVersions} from "./output-versions.js";
import {executeTool,matchesExport} from "./gateway.js";
import {appendEvidence,clean,digest,fileState,getContract,type Contract} from "./quality.js";
import {inspect,isolatedCall,markdownBudget,markdownFindings,missingEvidence,review,sheetMismatch,outdatedExport,snapshotCandidate,type Candidate,type Target,type Usage,type Verdict} from "./verifier.js";
import type { Store } from "./store.js";
import {budgetFromEnv,MODEL_REQUEST_TIMEOUT_MS} from "./budget.js";
import {redactSystemPromptLeak} from "./redact.js";
import {WorkbenchService} from "./workbench/service.js";
import type {MarkdownDelivery} from "./workbench/reply-request.js";
import {needsNotificationNotice,NO_OUTBOUND_NOTIFICATION_NOTICE} from "./notifications.js";
import {officeCurrent} from "./apps/online-evidence.js";
import {officePair,proposePair,publishPair,chatCitations,type Proposal} from "./apps/paired-repair.js";
import {searchEdits,type SearchEdit} from "./arxiv-evidence.js";
import {paperFindings} from "./paper-summary.js";
import {purchaseObservation,disclosePurchaseBoundary,type ReadTurn} from "./purchase-observation.js";
import {replyObservation} from "./reply-observation.js";
import {offerForm} from "./offer-form.js";
import {scopePageClaims} from "./page-claims.js";
import {jobHighlights} from "./job-highlights.js";
import {narrowJobClaims} from "./job-window.js";
import {healthCoverage} from "./health-coverage.js";
import {answerCorrection} from "./answer-evidence.js";
import {summaryIssue,weatherSummaryPatch} from "./weather-summary.js";
import {weatherPatch} from "./weather-evidence.js";
import {billDisplay,billPatch} from "./bill-review.js";
import {alignPull} from "./github-claims.js";
import {scopeReleaseAnswer} from "./release-count.js";
import {alignSnapshot} from "./append-clock.js";
import {alignHub} from "./plugins/hub-comparison.js";
import {chatTimeline} from "./chat-timeline.js";
import {calendarLayout} from "./calendar-layout.js";
import {podcastLayout} from "./podcast-layout.js";
import {appendTextScope,appendTextView,parseAppendText,type AppendText} from "./append-text.js";
import {selectSilentRow,silentView} from "./silent-record.js";
import {repairRequest,replyEnvelope} from "./repair-input.js";
import {parseDeliveryJson} from "./delivery-json.js";
import {fitNamedLines} from "./repair-lines.js";
import {fitStudyCards} from "./card-layout.js";
import {noteCitations} from "./note-citations.js";
import {unavailableAppend} from "./append-stop.js";
import {mailTriage} from "./mail-triage.js";
import {mailOrder} from "./mail-order.js";
import {fxTable} from "./fx-table.js";
import {translationRevision} from "./translation-revision.js";
import {expandFragments,fragmentScope,type FragmentScope} from "./repair-fragments.js";

export function repairSet(x:Candidate, verdict:Verdict) {
  const hashes=new Map(Object.entries(x.documents).map(([p,text])=>[p,digest(text)]));
  return matchingOutputHashes(x.contract,x.receipts,hashes,verdict);
}

// A narrow local rejection before the first independent review avoids
// reviewing a known bad draft. There is no local approval path. Discard
// the proposal on mixed findings, ambiguous edits or changed permissions.
function paperCorrection(x:Candidate){
  const edits=paperFindings(x);
  if(!edits.length||edits.some(e=>!e.after))return;
  const verdict=inspect(x);
  if(verdict.decision!=="REPAIR_REQUIRED"||verdict.issues.length!==edits.length||
    verdict.issues.some(i=>!["ARXIV_QUALIFIER","ARXIV_EXCLUSION"].includes(i.code)))return;
  const path=edits[0].issue.target;
  if(!repairSet(x,verdict).includes(path))return;
  const lines=x.documents[path].split(/(?<=\n)/);
  const changes=[];
  for(const {line,before,after,op,sourceHash} of edits){
    const s=lines[line-1];
    if(!after||s.replace(/\r?\n$/,"")!==before)return;
    lines[line-1]=after+s.slice(before.length);
    changes.push({line,op,sourceHash,before:digest(before),after:digest(after)});
  }
  return {verdict,changes,patch:{answer:x.answer,files:[{path,text:lines.join("")}]}};
}

// Matching a reviewed output is only one prerequisite. The runtime must
// still check live permissions, current bytes, budget and proposed changes.
export function matchingOutputHashes(contract:Candidate["contract"],receipts:Candidate["receipts"],hashes:Map<string,string>,verdict:Verdict) {
  const state=fileState(receipts.map(payload=>({kind:"operation",payload} as const)));
  const paths=new Set([...contract.inputs,...contract.outputs,...state.keys()]);
  const targets=new Set(verdict.issues.flatMap(i=>
    [...i.target.matchAll(/[\p{L}\d_./\\-]+\.(?:md|txt|csv|json|html|docx|xlsx|pptx)(?![\w./\\-])/giu)].map(m=>m[0])));
  return contract.outputs.filter(path=>{
    const item=state.get(path);
    const name=path.split("/").at(-1)!;
    const exact=targets.has(path);
    const unique=targets.has(name)&&[...paths].filter(p=>p.split("/").at(-1)===name).length===1;
    // Never convert an append into permission to replace historical rows.
    return !contract.inputs.includes(path)&&item?.write?.hash &&
      !receipts.some(r=>r.path===path&&r.tool==="write_file"&&r.status==="ok"&&r.writeMode==="append") &&
      hashes.get(path)===item.write.hash && (exact||unique);
  });
}
// A separator contains only formatting. Adjust its neutral trailing cells
// when every data row agrees with the header. Never infer missing data.
export function fixTableSeparators(body:string){
  if(!markdownFindings("table",body).length)return;
  const lines=body.split(/(?<=\n)/);
  const cells=(row:string)=>{
    const s=row.trim();
    if(!/^\|.*\|$/.test(s)||/^(?: {4}|\t)/.test(row)||/[\x60\\]/.test(s))return;
    return s.slice(1,-1).split("|");
  };
  const divider=(parts:string[])=>parts.every(p=>/^:?-+:?$/.test(p.trim()));
  let fence="",changed=false;
  for(let i=0;i<lines.length;i++){
    const s=lines[i].trim(),token=/^(\x60{3,}|~{3,})/.exec(s)?.[1];
    if(token){
      if(!fence)fence=token;
      else if(s.startsWith(fence)&&/^(?:\x60+|~+)$/.test(s))fence="";
      continue;
    }
    if(fence||!i||!s.startsWith("|")||lines[i-2]?.trim().startsWith("|"))continue;
    const sep=cells(lines[i]),head=cells(lines[i-1]);
    if(!head||!sep||head.length<2||sep.length<2||!divider(sep)||divider(head)||head.length===sep.length)continue;
    let j=i+1;
    while(j<lines.length&&lines[j].trim().startsWith("|")){
      const row=cells(lines[j]);
      if(!row||row.length!==head.length||divider(row))return;
      j++;
    }
    if(j===i+1||sep.slice(head.length).some(x=>x.includes(":")))return;
    const fixed=sep.slice(0,head.length);
    while(fixed.length<head.length)fixed.push("---");
    lines[i]=lines[i].replace(s,()=>"|"+fixed.join("|")+"|");
    changed=true;
  }
  const result=lines.join("");
  if(changed&&!markdownFindings("table",result).length)return result;
}
function formattingPatch(x:Candidate,verdict:Verdict,allowed:string[]):ReturnType<typeof parsePatch>|undefined{
  if(!verdict.issues.length||verdict.issues.some(i=>i.code!=="TABLE_WIDTH")||
    /原样|逐字|一字不改|不可改动格式|verbatim/i.test(x.contract.goal))return;
  let answer=x.answer;
  const files=[];
  for(const target of new Set(verdict.issues.map(i=>i.target))){
    if(target==="答复"){
      const fixed=fixTableSeparators(answer);
      if(!fixed)return;
      answer=fixed;
    }else{
      if(!allowed.includes(target)||!target.endsWith(".md")||!x.documents[target])return;
      const text=fixTableSeparators(x.documents[target]);
      if(!text)return;
      files.push({path:target,text});
    }
  }
  return {answer,files};
}
function applySearchEdits(x:Candidate,edits:SearchEdit[],patch:ReturnType<typeof parsePatch>){
  const applied=[];
  for(const edit of edits){
    const file=patch.files.find(f=>f.path===edit.target);
    const body=file?.text??x.documents[edit.target];
    const lines=body.split(/(?<=\n)/);
    const old=lines[edit.line-1];
    if(!old||old.replace(/\r?\n$/,"")!==edit.before)continue;
    lines[edit.line-1]=edit.after+old.slice(edit.before.length);
    const text=lines.join("");
    if(file)file.text=text;
    else patch.files.push({path:edit.target,text});
    applied.push({path:edit.target,line:edit.line,before:digest(edit.before),after:digest(edit.after)});
  }
  return applied;
}
export function parsePatch(raw:string,allowed:string[],scope?:FragmentScope){
  const source=raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"");
  if(!allowed.length){
    const reply=replyEnvelope(source);
    if(reply)return reply;
  }
  let patch,normalized=false;
  try{patch=parseDeliveryJson(source);}
  catch(error){
    // A model can close the answer object just before a redundant empty
    // files list. Accept that exact form only when no writes are granted.
    const end=/,\s*"files"\s*:\s*\[\s*\]\s*\}$/.exec(source);
    if(allowed.length || !end)throw error;
    const prefix=parseDeliveryJson(source.slice(0,end.index));
    if(!prefix || Object.keys(prefix).join()!=="answer" || typeof prefix.answer!=="string"||!replyEnvelope(source.slice(0,end.index)))throw error;
    patch={answer:prefix.answer,files:[]};
    normalized=true;
  }
  if(patch&&Object.hasOwn(patch,"replacements"))return expandFragments(source,patch,scope,allowed);
  const seen=new Set<string>();
  if(!Array.isArray(patch?.files)||typeof patch.answer!=="string"||!patch.answer.trim()||patch.unverified)throw Error("修正依据不足");
  if(!allowed.length&&!normalized)throw Error("修正范围超出授权");
  const files=patch.files.map((f:any)=>{
    if(!allowed.includes(f.path)||typeof f.text!=="string"||!f.text.trim()||seen.has(f.path))throw Error("修正范围超出授权");
    seen.add(f.path);
    return {path:String(f.path),text:String(f.text)};
  }) as {path:string;text:string}[];
  return {answer:String(patch.answer),files,...(normalized?{normalized:true}:{})};
}
export function checkVersions(root:string,x:Candidate,drafts?:RunDrafts) {
  if(drafts&&!drafts.unchanged())return false;
  if(!originalsPresent(root,outputVersions(x.contract,x.receipts,x.stage).resolved))return false;
  return Object.entries(x.documents).every(([file,expected])=>{
    try { const now=drafts?.read(root,file)??readTextFile(root,file);return !now.truncated&&digest(now.text)===digest(expected); }
    catch {return false;}
  });
}
// Preserve the candidate before a slow or interrupted review. Never treat this
// local evidence as a verified reply, notification, or outbound delivery.
export function preserveCandidate(store: Store, c: Contract, x: Candidate, attempt: number) {
  const safe = redactSystemPromptLeak(clean(store, x.answer));
  return appendEvidence(store, c, "claim", {
    attempt, answerHash: digest(x.answer), draft: safe.leaked ? undefined : safe.text,
    documents: Object.entries(x.documents).map(([path, text]) => ({path, hash:x.appendText?.path===path?x.appendText.after:digest(text)})),
    ...(x.officeItems?{officeItems:x.officeItems.map(({content,...meta})=>meta)}:{}),
    ...(x.pendingOffice?{pendingOffice:digest(JSON.stringify(x.pendingOffice))}:{}),
    status: "unverified",pending:x.pending?.map(f=>f.path),
  });
}

export function reviewAllowance(remainingMs: number) {
  return Math.max(0, Math.min(MODEL_REQUEST_TIMEOUT_MS, remainingMs));
}

type DeliveryOptions={alive:()=>boolean;started:number;steps?:number;observation?:boolean;canWrite?:()=>boolean;canRevisePair?:()=>boolean;onProgress?:(text:string)=>void;drafts?:RunDrafts;markdown?:MarkdownDelivery;readTurn?:ReadTurn};

function propose(store:Store,base:Candidate,prior:Candidate,patch:ReturnType<typeof parsePatch>):Candidate{
  const documents={...prior.documents};
  for(const {path,text} of patch.files){
    if(clean(store,text)!==text||redactSystemPromptLeak(text).leaked)throw Error("修正含敏感字段");
    documents[path]=text;
  }
  if(redactSystemPromptLeak(patch.answer).leaked)throw Error("修正答复含敏感字段");
  const pending=Object.entries(base.documents).filter(([path,text])=>documents[path]!==text).map(([path,previous])=>({path,previous}));
  if(Object.values(documents).reduce((n,text)=>n+text.length,0)>36000)throw Error("修正超出可完整复核的范围");
  return {...base,answer:clean(store,patch.answer),documents,pending:pending.length?pending:undefined};
}

// A verifier's PASS applies to the proposed bytes only. Publish it after the
// gateway has recorded the actual writes and the committed snapshot matches.
async function publish(store:Store,c:Contract,root:string,base:Candidate,x:Candidate,canCommit:()=>boolean,attempt:number,drafts?:RunDrafts){
  const applied:string[]=[];
  const versions={...base,documents:{...base.documents}};
  const write=(path:string,content:string)=>executeTool(store,{contract:c,allowedTools:["write_file"],workspaceDir:root,
    ...(drafts?{drafts,runId:c.runId,taskId:c.taskId}:{})},
    "write_file",{path,content});
  const unchanged=()=>canCommit()&&checkVersions(root,versions,drafts)&&base.receipts.every(r=>!r.exported||matchesExport(store,r.exported));
  try{
    for(const {path} of x.pending??[]){
      if(!unchanged())throw Error("任务、权限、预算或文件版本已改变");
      const result=await write(path,x.documents[path]);
      if(result.isError)throw Error("文件写入失败");
      applied.push(path);
      versions.documents[path]=x.documents[path];
      if(result.workspacePath!==path||result.fileEvidence?.hash!==digest(x.documents[path]))throw Error("写入凭据不符");
    }
    const saved=snapshotCandidate(store,c,root,x.answer,drafts);
    if(x.silentRow)saved.silentRow=x.silentRow;
    if(x.appendText){
      if(!drafts||x.silentRow||x.pending)return false;
      saved.appendText=x.appendText;
    }
    if(!unchanged()||inspect(saved).decision!=="PASS"||
        Object.entries(x.documents).some(([path,body])=>saved.documents[path]!==body))
      throw Error("写入后版本核验失败");
    if(drafts){
      let files=drafts.manifest();
      const writes=fileState(saved.receipts.map(payload=>({kind:"operation",payload} as const)));
      if(files.some(f=>{
        const op=writes.get(f.path)?.write;
        return !op?.staged||op.hash!==f.hash;
      }))throw Error("暂存凭据不完整");
      let approved=x;
      if(x.appendText){
        const text=appendTextView(saved);
        if(!text||!unchanged())throw Error("追加修正稿已过期");
        drafts.keepReviewedText(x.appendText,text);
        approved={...x,documents:{...x.documents,[x.appendText.path]:text}};
        files=drafts.manifest();
        if(files.length!==1||files[0].hash!==x.appendText.after)throw Error("追加内容与核验稿不符");
      }
      if(x.silentRow){
        const view=silentView(saved);
        if(!view||x.silentRow.taskId!==c.taskId||!unchanged())throw Error("静默记录已改变");
        drafts.keepReviewedLine(x.silentRow);
        approved={...x,documents:{...x.documents,[view.path]:view.proposed}};
        files=drafts.manifest();
        if(files.length!==1||files[0].hash!==x.silentRow.after)throw Error("静默记录未通过版本校验");
      }
      drafts.commit(approved.documents,canCommit,()=>{
        if(!checkVersions(root,approved)||!base.receipts.every(r=>!r.exported||matchesExport(store,r.exported)))
          throw Error("正式版本与核验内容不一致");
        store.db.transaction(()=>{
          appendEvidence(store,c,"artifact",{attempt,status:"published",files,...(x.silentRow?{selectedLog:x.silentRow}:{}),
            ...(x.appendText?{appendText:x.appendText.after}:{})});
          if(applied.length)appendEvidence(store,c,"repair",{attempt,status:"committed",files:applied});
        });
      });
    }else if(applied.length)appendEvidence(store,c,"repair",{attempt,status:"committed",files:applied});
    return true;
  }catch{
    const restored:string[]=[];
    for(const path of drafts?[]:applied.slice().reverse()){
      try{
        // Never overwrite a collaborator's later edit or use revoked rights.
        if(!canCommit()||!checkVersions(root,{...x,documents:{[path]:x.documents[path]}}))continue;
        const result=await write(path,base.documents[path]);
        if(!result.isError&&result.fileEvidence?.hash===digest(base.documents[path]))restored.push(path);
      }catch{ /* The partial commit remains explicit in the evidence. */ }
    }
    if(x.pending)appendEvidence(store,c,"repair",{attempt,status:"commit_failed",files:applied,restored});
    return false;
  }
}

export async function deliver(store:Store,c:Contract,workspaceDir:string,initial:string,target:Target,usage:Usage,
    opts:DeliveryOptions,invoke=isolatedCall) {
  let count=0, retries=0;
  // The caller may opt into a hard cap. Ordinarily stop on a repeated draft
  // or a repeated defect without a measurable improvement, even across A/B cycles.
  const repairLimit=c.maxRepairs??Infinity;
  const draftsSeen=new Set<string>();
  const defects=new Map<string,number>();
  let appendBlocked=false;
  const budget=budgetFromEnv();
  // Chat has no turn deadline. An explicit RUN_MAX_RUNTIME_MS applies to
  // worker runs only. Each new review and repair gets its own allowance.
  const rolling=!c.runId||budget.idleTimeout;
  const runDeadline=rolling?undefined:opts.started+budget.maxRuntimeMs;
  const remaining=()=>reviewAllowance(runDeadline===undefined?MODEL_REQUEST_TIMEOUT_MS:runDeadline-Date.now());
  const current=()=>opts.alive()&&getContract(store,c.id)?.revision===c.revision;
  const withinBudget=()=>remaining()>0 && usage.costUsd<budget.maxCostUsd;
  const available=()=>current()&&withinBudget()&&(opts.steps??0)+count+retries<budget.maxSteps;
  const canCommit=()=>current()&&withinBudget()&&opts.canWrite?.()!==false;
  const drafts=opts.drafts?.size?opts.drafts:undefined;
  const base=snapshotCandidate(store,c,workspaceDir,initial,drafts);
  if(drafts&&current()&&drafts.unchanged()){
    const aligned=alignSnapshot(base);
    const reason=alignPull(base);
    if(reason){
      appendEvidence(store,c,"action",{tool:"pull_scope",before:digest(base.answer),after:digest(reason)});
      base.answer=reason;
    }
    if(aligned){
      appendEvidence(store,c,"action",{tool:"snapshot_clock",before:digest(base.answer),after:digest(aligned)});
      base.answer=aligned;
    }
    const hub=alignHub(base);
    if(hub){
      appendEvidence(store,c,"action",{tool:"hub_comparison",before:digest(base.answer),after:digest(hub)});
      base.answer=hub;
    }
  }
  if(opts.markdown)base.plannedMarkdown={title:opts.markdown.title};
  const observation=c.sessionId&&!c.runId&&current()&&purchaseObservation(base,opts.readTurn);
  if(observation){
    appendEvidence(store,c,"action",observation);
    base.actions=[...(base.actions??[]),observation];
  }
  let candidate=base;
  let pairProposal:Proposal|undefined;
  const pairLive=()=>current()&&withinBudget()&&opts.canRevisePair?.()===true;
  // A repair can drop a previously restored row. Never repeat a rejected
  // version, or put back materials disputed by the independent review.
  const reviewedForms=observation&&base.receipts.length===1&&base.receipts[0].tool==="webpage_snapshot"
    ? new Set<string>() : undefined;
  let formDisputed=false;
  const pageReviews=opts.readTurn&&base.receipts.length===1&&
    ["webpage_snapshot","web_fetch"].includes(base.receipts[0].tool)?new Set<string>():undefined;
  let pageDisputed=false;
  if(drafts&&c.taskId&&!opts.markdown&&base.actions?.some(a=>a.tool==="silent_log")&&
     current()&&withinBudget()&&drafts.unchanged()&&opts.canWrite?.()!==false){
    const row=selectSilentRow(base,c.taskId);
    if(row){
      candidate={...base,silentRow:row};
      appendEvidence(store,c,"action",{tool:"silent_selection",...row});
    }
  }
  // Limit protection to corrections actually made in this delivery.
  const previousTerms=new Map<string,SearchEdit>();
  let verdict:Verdict={decision:"UNVERIFIED",issues:[]};
  const unresolved=(code:string,detail:string):Verdict=>({decision:"UNVERIFIED",issues:[{code,target:"核验",detail}]});
  if(!drafts&&base.receipts.some(r=>r.tool==="write_file"&&r.status==="ok"&&r.staged)){
    verdict=unresolved("STALE","上次暂存的文件已失效");
    appendEvidence(store,c,"verification",verdict);
    return {answer:"本次没有可发布的草稿，请重新核对正式文件。",verdict,count};
  }
  const checkedTimelines=base.receipts.some(r=>r.wechatPage?.range)?new Set<string>():undefined;
  const mailReviews=!drafts&&!opts.markdown&&c.sessionId&&!c.runId&&base.receipts.some(r=>r.mailWindow)
    ?new Set<string>():undefined;
  let orderDisputed=false;
  const checkedAnswers=!drafts&&!opts.markdown&&c.sessionId&&!c.runId&&!c.inputs.length&&!c.outputs.length&&
    base.receipts.some(r=>r.healthRead||r.wechatPage?.range||r.billTotals)
    ?new Set<string>():undefined;
  while(current()){
    if(observation)candidate.answer=disclosePurchaseBoundary(candidate.answer);
    if(opts.markdown){
      candidate.answer=candidate.answer.trim();
      if(candidate.answer&&needsNotificationNotice(c.goal,candidate.answer))
        candidate.answer+=NO_OUTBOUND_NOTIFICATION_NOTICE;
    }
    opts.onProgress?.(count?"正在复核修正后的结果…":"正在核对交付物和依据…");
    // Recheck after compression, too. Never repair an outgoing draft or
    // approve by local inference. The reviewer gets the exact new answer.
    const timeline=checkedTimelines&&!drafts&&available()?chatTimeline(candidate):undefined;
    if(timeline&&checkedTimelines){
      const revised={...candidate,answer:timeline.answer};
      const limit=markdownBudget(revised);
      if(limit&&!limit.bodyOnly&&limit.target==="答复"&&limit.actual<=limit.limit){
        const after=digest(revised.answer);
        preserveCandidate(store,c,candidate,count);
        if(checkedTimelines.has(after)){
          appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",method:"chat_timeline",answerHash:after});
          break;
        }
        appendEvidence(store,c,"action",{tool:"chat_timeline",attempt:count,references:timeline.references,
          before:digest(candidate.answer),after});
        candidate=revised;
      }
    }
    const correction=checkedAnswers&&available()?answerCorrection(candidate):undefined;
    if(correction&&checkedAnswers){
      const {answer,issue,...locations}=correction;
      const revised={...candidate,answer};
      const limit=markdownBudget(revised);
      if((!limit||!limit.bodyOnly&&limit.target==="答复"&&limit.actual<=limit.limit)&&
        clean(store,answer)===answer&&!redactSystemPromptLeak(answer).leaked){
        const after=digest(answer);
        preserveCandidate(store,c,candidate,count);
        appendEvidence(store,c,"action",{tool:"answer_evidence",attempt:count,code:issue.code,...locations,
          before:digest(candidate.answer),after});
        candidate=revised;
      }
    }
    checkedTimelines?.add(digest(candidate.answer));
    // A formatting or repair proposal can reintroduce unsupported claims.
    // Retain the original, and always review the precise text to be sent.
    const independent=!!timeline||!!correction||count>0||!!opts.markdown||c.mode!=="simple"||
      !!candidate.priorTurn?.checks||!!drafts||!!candidate.pending||!!(c.runId&&c.listedOutputs?.length);
    // Expand source labels once, before the first independent review.
    // Never restore a label rejected or replaced during revision.
    if(!count&&independent&&!drafts&&!opts.markdown&&c.sessionId&&!c.runId&&available()&&
       candidate.receipts.some(r=>r.tool==="notes_read")){
      const labelled=noteCitations(candidate);
      if(labelled){
        const revised={...candidate,answer:labelled.answer};
        const limit=markdownBudget(revised);
        if((limit?limit.actual<=limit.limit:!/(?:字|行|字符)(?:以内|以下)|(?:不超过|最多|≤|限)\s*\d+/.test(c.goal))&&
          clean(store,labelled.answer)===labelled.answer&&!redactSystemPromptLeak(labelled.answer).leaked){
          preserveCandidate(store,c,candidate,count);
          appendEvidence(store,c,"action",{tool:"note_citations",edits:labelled.edits,
            before:digest(candidate.answer),after:digest(labelled.answer)});
          candidate=revised;
        }
      }
    }
    const display=independent&&checkedAnswers&&candidate.receipts.some(r=>r.billTotals)&&
      available()&&!markdownBudget(candidate)?billDisplay(candidate):undefined;
    if(display){
      preserveCandidate(store,c,candidate,count);
      appendEvidence(store,c,"action",{tool:"bill_display",attempt:count,lines:display.lines,amounts:display.amounts,
        before:digest(candidate.answer),after:digest(display.answer)});
      candidate={...candidate,answer:display.answer};
    }
    let jobEdited=false;
    let scopedLines:number[]|undefined;
    if(independent&&c.sessionId&&!c.runId&&!opts.markdown&&!drafts&&opts.readTurn&&available()){
      const coverage=healthCoverage(candidate,opts.readTurn);
      if(coverage&&!markdownBudget(candidate)){
        const action={tool:"health_coverage",attempt:count,operations:coverage.operations,
          before:digest(candidate.answer),after:digest(coverage.answer)};
        appendEvidence(store,c,"action",action);
        candidate={...candidate,answer:coverage.answer,actions:[action]};
      }
      const clock=replyObservation(candidate,opts.readTurn);
      if(clock&&!markdownBudget(candidate)){
        const action={tool:"reply_observation",attempt:count,operation:clock.operation,observedAt:clock.observedAt,
          before:digest(candidate.answer),after:digest(clock.answer)};
        appendEvidence(store,c,"action",action);
        candidate={...candidate,answer:clock.answer,actions:[...(candidate.actions??[]),action]};
      }
      if(reviewedForms&&!formDisputed&&!markdownBudget(candidate)){
        const form=offerForm(candidate,opts.readTurn);
        if(form){
          const before=digest(candidate.answer),after=digest(form.answer);
          preserveCandidate(store,c,candidate,count);
          if(reviewedForms.has(after)){
            appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",method:"offer_form",answerHash:after});
            break;
          }
          const action={tool:"offer_form",attempt:count,...form.proof,before,after};
          appendEvidence(store,c,"action",action);
          candidate={...candidate,answer:form.answer,actions:[...(candidate.actions??[]),action]};
        }
      }
      if(pageReviews&&!pageDisputed&&!markdownBudget(candidate)){
        const narrowed=scopePageClaims(candidate,opts.readTurn);
        if(narrowed){
          preserveCandidate(store,c,candidate,count);
          scopedLines=narrowed.lines;
          appendEvidence(store,c,"action",{tool:"page_claims",attempt:count,operation:1,lines:scopedLines,
            changes:narrowed.changes,before:digest(candidate.answer),after:digest(narrowed.answer)});
          candidate={...candidate,answer:narrowed.answer};
        }
      }
      if(pageReviews?.has(digest(candidate.answer))){
        appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",method:"page_claims",answerHash:digest(candidate.answer)});
        break;
      }
      if(candidate.receipts.at(-1)?.jobSelection&&!markdownBudget(candidate)){
        const edited=jobHighlights(candidate,opts.readTurn);
        if(edited){
          preserveCandidate(store,c,candidate,count);
          const action={tool:"job_highlights",attempt:count,operation:edited.operation,changes:edited.changes,
            before:digest(candidate.answer),after:digest(edited.answer)};
          appendEvidence(store,c,"action",action);
          // The reviewer and repairer receive the exact reply and tool result.
          // The edit coordinates and draft hashes are local audit records.
          candidate={...candidate,answer:edited.answer};
          jobEdited=true;
        }
        const scoped=narrowJobClaims(candidate,opts.readTurn);
        if(scoped){
          preserveCandidate(store,c,candidate,count);
          const {answer,...proof}=scoped;
          appendEvidence(store,c,"action",{tool:"job_window",attempt:count,...proof,
            before:digest(candidate.answer),after:digest(answer)});
          candidate={...candidate,answer};
          jobEdited=true;
        }
      }
    }
    if(independent&&!drafts&&!opts.markdown&&c.sessionId&&candidate.receipts.some(r=>r.countEdit)&&available()){
      const scoped=scopeReleaseAnswer(candidate);
      if(scoped){
        preserveCandidate(store,c,candidate,count);
        const action={tool:"release_count",attempt:count,...scoped.proof};
        appendEvidence(store,c,"action",action);
        candidate={...candidate,answer:scoped.answer,actions:[...(candidate.actions??[]),action]};
      }
    }
    const triage=independent&&!drafts&&!opts.markdown&&candidate.receipts.some(r=>r.mailWindow)&&available()
      ?mailTriage(candidate):undefined;
    if(triage){
      const revised={...candidate,answer:triage.answer};
      const limit=markdownBudget(revised);
      if(!limit||limit.actual<=limit.limit){
        preserveCandidate(store,c,candidate,count);
        const action={tool:"mail_triage",attempt:count,operation:triage.operation,source:triage.source,edits:triage.edits,
          before:digest(candidate.answer),after:digest(triage.answer)};
        appendEvidence(store,c,"action",action);
        candidate={...revised,actions:[...(candidate.actions??[]),action]};
      }
    }
    // Only annotate this exact proposal. Never attach an earlier ranking
    // to a model's subsequent revision, or overrule an independent veto.
    let unrankedQuote:string|undefined;
    if(independent&&mailReviews&&available()){
      if(candidate.actions?.some(a=>a.tool==="mail_order"))
        candidate={...candidate,actions:candidate.actions.filter(a=>a.tool!=="mail_order")};
      const ranked=!orderDisputed&&mailOrder(candidate);
      if(ranked){
        const {answer,unrankedHash,...proof}=ranked;
        const revised={...candidate,answer};
        const limit=markdownBudget(revised);
        if((!limit||limit.target==="答复"&&!limit.bodyOnly&&limit.actual<=limit.limit)&&
          clean(store,answer)===answer&&!redactSystemPromptLeak(answer).leaked){
          const after=digest(answer);
          preserveCandidate(store,c,candidate,count);
          if(mailReviews.has(after))break;
          unrankedQuote=unrankedHash;
          const action={tool:"mail_order",attempt:count,...proof,before:digest(candidate.answer),after};
          appendEvidence(store,c,"action",action);
          candidate={...revised,actions:[...(candidate.actions??[]),action]};
        }
      }
    }
    const quote=independent&&c.sessionId&&!c.runId&&!drafts&&!opts.markdown&&
      candidate.receipts.some(r=>r.tool==="fx_rates")&&available()?fxTable(candidate):undefined;
    if(quote){
      const revised={...candidate,answer:quote.answer};
      const limit=markdownBudget(revised);
      if(!limit||limit.actual<=limit.limit){
        preserveCandidate(store,c,candidate,count);
        appendEvidence(store,c,"action",{tool:"fx_table",attempt:count,operation:quote.operation,source:quote.source,
          edits:quote.edits,before:digest(candidate.answer),after:digest(quote.answer)});
        candidate=revised;
      }
    }
    // Compare with the exact reviewed version, including any appended
    // source coverage. Never resubmit a rejected answer on a no-op repair.
    preserveCandidate(store,c,candidate,count);
    if(checkedAnswers){
      const hash=digest(candidate.answer);
      if((correction||display)&&checkedAnswers.has(hash)){
        appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",method:"answer_evidence",answerHash:hash});
        break;
      }
      checkedAnswers.add(hash);
    }

    const fingerprint=digest(JSON.stringify([candidate.answer,candidate.documents,candidate.pendingOffice,candidate.appendText]));
    if(draftsSeen.has(fingerprint)){
      appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",method:"repeated_draft",fingerprint});
      break;
    }
    draftsSeen.add(fingerprint);

    const paper=!count&&!opts.markdown&&repairLimit>0&&available()&&
      (opts.steps??0)+1<budget.maxSteps&&candidate.receipts.some(r=>r.tool==="arxiv_search")&&
      opts.canWrite?.()===true&&checkVersions(workspaceDir,base,drafts)?paperCorrection(candidate):undefined;
    // Allow a layout change only when a fresh independent check can follow.
    const canLayout=!drafts&&!opts.markdown&&independent&&count<repairLimit&&
      (opts.steps??0)+count+retries+1<budget.maxSteps&&available();
    const agenda=canLayout?calendarLayout(candidate):undefined;
    const episodes=canLayout&&!count&&!c.runId&&c.sessionId&&opts.readTurn&&
      candidate.receipts[0]?.tool==="podcast_episodes"?podcastLayout(candidate,opts.readTurn):undefined;
    const local=paper??agenda??episodes;
    if(local){
      verdict=local.verdict;
    }else if(independent&&!available()){
      verdict=unresolved("REVIEW_BUDGET","本轮预算已用尽，候选结果已在本地留存");
    }else{
      verdict=independent?await review(store,candidate,target,usage,remaining(),invoke,
        ()=>available()&&(opts.steps??0)+count+retries+1<budget.maxSteps&&checkVersions(workspaceDir,base,drafts),
        {attempt:count,maxRepairs:c.maxRepairs},remaining,runDeadline):inspect(candidate);
      if(verdict.formatRetry)retries++;
      if(!officeCurrent(store,candidate.officeItems))
        verdict=unresolved("OFFICE_CHANGED","在线原件版本或读取权限发生变化，无法确认当前交付。");
      else if(!current()||!checkVersions(workspaceDir,base,drafts)||!base.receipts.every(r=>!r.exported||matchesExport(store,r.exported)))
        verdict=unresolved("STALE","核对期间任务或材料已改变");
      else if(pairProposal&&verdict.decision==="PASS"&&
        (!independent||candidate.pendingOffice!==pairProposal.pair||
          !publishPair(store,c,base.officeItems!,pairProposal,verdict,pairLive)))
        verdict=unresolved("COMMIT_FAILED","在线文档和表格未能一起通过复核并保存，请核对原件版本和权限");
      else if(!opts.markdown&&verdict.decision==="PASS"&&(candidate.pending||drafts)&&
        !(await publish(store,c,workspaceDir,base,candidate,canCommit,count,drafts)))
        verdict=unresolved("COMMIT_FAILED",drafts?.unresolved.length?"部分文件未能安全回退，请检查工作区版本":"交付物未能完整保存，请核对文件版本和写入权限");
    }
    if(verdict.decision==="PASS"&&opts.markdown){
      try{
        if(!current()||!withinBudget()||drafts||candidate.pending)throw Error("stale reply");
        const artifact=new WorkbenchService(store).saveReviewedMarkdown(c,opts.markdown,candidate.answer,
          ()=>appendEvidence(store,c,"verification",verdict));
        return {answer:candidate.answer,verdict,count,artifact};
      }catch{
        verdict=unresolved("COMMIT_FAILED","工作台 Markdown 未能保存并回读，请核对会话和产物目录");
      }
    }
    appendEvidence(store,c,"verification",verdict);
    if(verdict.decision==="PASS")return {answer:candidate.answer,verdict,count};
    // Never turn a rejected online proposal into a text-only retry.
    if(pairProposal)break;
    if(scopedLines&&pageReviews){
      pageReviews.add(digest(candidate.answer));
      const lines=scopedLines;
      if(verdict.issues.some(i=>/本次摘录|page_claims|截断范围|撤销限定/.test(i.code+i.target+i.detail)||
        lines.some(n=>(i.target+i.detail).replace(/\s/g,"").includes("第"+n+"行"))))pageDisputed=true;
    }
    if(mailReviews&&candidate.actions?.some(a=>a.tool==="mail_order")){
      mailReviews.add(digest(candidate.answer));
      if(verdict.issues.some(i=>/排序|优先|紧急|入选|未列|到账|核账|付款争议|账单核对|名单|排名|MAIL_ORDER/i.test(i.code+i.target+i.detail))||
        candidate.actions.some(a=>a.tool==="mail_order"&&a.quote)&&
          verdict.issues.some(i=>/引[号语文]|引用|原话|承诺|原句|保证|转述|quote/i.test(i.code+i.target+i.detail)))
        orderDisputed=true;
    }
    const formAction=reviewedForms&&candidate.actions?.find(a=>a.tool==="offer_form");
    if(reviewedForms&&formAction){
      reviewedForms.add(digest(candidate.answer));
      if(verdict.issues.some(i=>/订单号|订单编号|截图|表单|提交材料|实付金额|offer_form|撤销补充/.test(i.code+i.target+i.detail)||
        (i.target+i.detail).replace(/\s/g,"").includes("第"+formAction.answerLine+"行")))
        formDisputed=true;
    }
    if(candidate.appendText||base.actions?.some(a=>a.tool==="silent_log"))break;
    if(verdict.decision!=="REPAIR_REQUIRED"||!available()||count>=repairLimit||!verdict.issues.length)break;
    if((opts.steps??0)+count+retries+1>=budget.maxSteps)break; // no room for a mandatory recheck
    const length=markdownBudget(candidate);
    const excess=length&&length.actual>length.limit&&verdict.issues.some(i=>i.code==="MARKDOWN_LENGTH")?length:undefined;
    const key=JSON.stringify(verdict.issues.map(i=>[i.code.trim().toUpperCase(),i.target.trim()]).sort());
    const over=excess?excess.actual-excess.limit:0;
    const best=defects.get(key);
    if(best!==undefined&&over>=best){
      appendEvidence(store,c,"repair",{attempt:count,status:"stalled",method:"repeated_findings",over});
      break;
    }
    defects.set(key,over);
    const allowed=opts.canWrite?.()===false?[]:repairSet(base,verdict);
    if(missingEvidence(verdict.issues))break;
    if(verdict.issues.length&&verdict.issues.every(i=>i.code==="ARXIV_SEARCH_DECLARATION"&&!allowed.includes(i.target)))break;
    if(verdict.issues.length&&verdict.issues.every(i=>i.code==="ARXIV_QUALIFIER"&&!allowed.includes(i.target)))break;
    if(verdict.issues.length&&verdict.issues.every(i=>
      (i.code==="WEATHER_VALUE"||summaryIssue(i))&&i.target!=="答复"&&!allowed.includes(i.target)))break;
    const append=!allowed.length&&drafts&&c.runId===drafts.runId&&c.taskId&&
      opts.canWrite?.()===true&&drafts.unchanged()?drafts:undefined;
    const possible=append?.size===1?appendTextScope(candidate,verdict.issues):undefined;
    const scope=possible&&append?.appendBase(possible.path)===possible.prior?possible:undefined;
    // No local or model approval here. Keep the independent rejection, and
    // avoid asking for a reply-only edit to fix an uneditable ledger entry.
    if(append&&!count&&!scope&&!opts.markdown){
      const blocked=unavailableAppend(candidate,verdict,append);
      if(blocked){
        appendEvidence(store,c,"action",{tool:"append_repair_unavailable",attempt:count,...blocked});
        appendBlocked=true;
        break;
      }
    }
    opts.onProgress?.("正在修正有依据的问题…");
    count++;
    try{
      const lengthHint=excess?"\n程序计数 "+excess.actual+"，上限 "+excess.limit+"，至少再减 "+(excess.actual-excess.limit)+
        " 字。合并重复的表头和单位，缩短引言、套话与重复句，给排版留出余量。严禁删去必需字段、日期、来源、数值或限定条件。":
        length&&length.target==="答复"&&!length.bodyOnly&&length.actual<=length.limit&&candidate.stage==="reply"&&!allowed.length?
          "\n答复去空白含链接 "+length.actual+" 字符，上限 "+length.limit+"，最多增加 "+(length.limit-length.actual)+" 字符。只修改有误处，保留其余字段原文。":
        length&&length.target!=="答复"&&allowed.includes(length.target)&&length.actual<=length.limit?
          "\n当前 Markdown 文件去空白含链接 "+length.actual+" 字符，上限 "+length.limit+"，仅剩 "+(length.limit-length.actual)+" 字符。修正后仍须满足上限，保留字段、链接和限定条件。":"";
      const formatting=formattingPatch(candidate,verdict,allowed);
      const weather=independent?weatherPatch(candidate,verdict,allowed):undefined;
      // A local-only first inspection can propose a factual correction.
      // count > 0 forces independent review before any such edit commits.
      let summary=verdict.issues.every(summaryIssue)
        ?weatherSummaryPatch(candidate,candidate,verdict,allowed):undefined;
      const bill=independent?billPatch(candidate,verdict):undefined;
      const keywordIssues=verdict.issues.filter(i=>i.code==="ARXIV_SEARCH_DECLARATION");
      const edits=keywordIssues.length?searchEdits(store,candidate).filter(e=>allowed.includes(e.target)&&
        keywordIssues.some(i=>i.target===e.target&&i.detail===e.issue.detail)):[];
      const localOnly=edits.length>0&&edits.length===verdict.issues.length;
      let patch:ReturnType<typeof parsePatch>;
      let revision:AppendText|undefined;
      if(local)patch=local.patch;
      else if(localOnly)patch={answer:candidate.answer,files:[]};
      else if(formatting||weather||bill||summary)patch=(formatting??weather??bill??summary)!;
      else{
        const fragment=independent&&!scope&&!drafts&&!opts.markdown&&c.sessionId&&!c.runId&&
          opts.canWrite?.()===true?fragmentScope(candidate,allowed):undefined;
        const editable=fragment&&clean(store,fragment.text)===fragment.text?fragment:undefined;
        const pair=independent&&count===1&&!drafts&&!opts.markdown&&!allowed.length&&opts.canRevisePair&&
          opts.readTurn&&available()?officePair(store,c,candidate,verdict.issues,opts.readTurn.offered,pairLive):undefined;
        const citations=pair?chatCitations(candidate,pair):[];
        if(citations.length)appendEvidence(store,c,"action",{tool:"chat_citations",cells:citations.map(i=>i.target)});
        const request=repairRequest(candidate,allowed,citations.length?[...verdict.issues,...citations]:verdict.issues,lengthHint,
          scope?{path:scope.path,rows:scope.rows,field:scope.field}:undefined,!!editable,pair);
        const raw=await invoke(store,request.prompt,request.input,target,usage,remaining(),undefined,
          runDeadline);
        if(pair){
          const {answer,proposal}=proposePair(store,pair,raw);
          if(!pairLive()||!officeCurrent(store,base.officeItems)||!checkVersions(workspaceDir,base))
            throw Error("在线修订期间权限、预算或版本发生变化");
          const remainingCitations=chatCitations(base,proposal.pair);
          if(remainingCitations.length){
            appendEvidence(store,c,"repair",{attempt:count,status:"rejected",method:"office_pair",
              reason:"chat_citations",cells:remainingCitations.map(i=>i.target)});
            verdict={decision:"UNVERIFIED",issues:remainingCitations};
            appendEvidence(store,c,"verification",verdict);
            break;
          }
          pairProposal=proposal;
          candidate={...base,answer,pendingOffice:proposal.pair};
          appendEvidence(store,c,"repair",{attempt:count,status:"proposed",method:"office_pair",
            proof:digest(JSON.stringify(proposal.pair)),changes:proposal.edits.length,answerHash:digest(answer)});
          continue;
        }
        if(scope&&!replyEnvelope(raw.trim())){
          const p=parseAppendText(raw,candidate,scope);
          if(clean(store,p.proposed)!==p.proposed||redactSystemPromptLeak(p.proposed).leaked||
            !opts.canWrite?.())throw Error("不能安全修改追加草稿");
          revision=p.proof;
          patch={answer:p.answer,files:[]};
        }else patch=parsePatch(raw,allowed,editable);
      }
      if(!current()||!checkVersions(workspaceDir,base,drafts)||!withinBudget()||!officeCurrent(store,candidate.officeItems)){
        verdict=unresolved("STALE","修正期间任务、预算或材料已改变");
        appendEvidence(store,c,"verification",verdict);
        break;
      }
      // A model patch may have changed the context, for example by moving
      // a claim into an example. Re-evaluate against that exact proposal.
      const protectedLines=[...previousTerms.values()].filter(e=>allowed.includes(e.target)&&
        patch.files.some(f=>f.path===e.target)&&candidate.documents[e.target]?.split(/\r?\n/)[e.line-1]===e.after);
      const expected=[...edits,...protectedLines];
      const valid=expected.length&&!localOnly?searchEdits(store,propose(store,base,candidate,patch)):edits;
      const checked=expected.filter(e=>valid.some(v=>v.target===e.target&&v.line===e.line&&
        v.before===e.before&&v.after===e.after));
      const corrected=applySearchEdits(candidate,checked,patch);
      let proposal=propose(store,base,candidate,patch);
      // Only annotate an actual model replacement. This creates no new
      // repair attempt and never turns a rejection into an approval.
      const file=patch.files.length===1?patch.files[0]:undefined;
      const translation=independent&&!drafts&&!opts.markdown&&!revision&&c.sessionId&&!c.runId&&
        file&&file.text!==candidate.documents[file.path]&&allowed.includes(file.path)&&opts.canWrite?.()===true&&
        c.goal.includes("术语表")&&!markdownBudget(proposal)?translationRevision(base,file.path,file.text):undefined;
      if(translation&&file){
        file.text=translation.text;
        // A stock "all other conditions unchanged" would now be inaccurate.
        if(translation.proof.edits.some(e=>e.kind==="platform"))
          patch.answer=patch.answer.replace(/(^|[。；\n])其余(?:[\p{Script=Han}、]{1,36})?资格条件[\p{Script=Han}、]{0,32}保持不变。/u,
            "$1适用平台按原文表述，不额外排除其他平台。");
        proposal=propose(store,base,candidate,patch);
        proposal.actions=[...(proposal.actions??[]),{tool:"translation_revision",path:file.path,
          operation:translation.proof.operation,edits:translation.proof.edits}];
      }
      const replyLimit=length?.target==="答复"&&!length.bodyOnly&&independent&&c.sessionId&&!c.runId&&
        !drafts&&!opts.markdown&&!revision&&!allowed.length&&!patch.files.length&&proposal.answer===patch.answer?
        length.limit:undefined;
      const fitted=replyLimit!==undefined?fitNamedLines(candidate,proposal.answer,verdict.issues,replyLimit):undefined;
      if(fitted)proposal=propose(store,base,candidate,{...patch,answer:fitted.answer});
      const cards=!fitted&&replyLimit!==undefined&&available()&&
        c.goal.includes("复习卡")&&proposal.answer!==candidate.answer&&clean(store,candidate.answer)===candidate.answer?
        fitStudyCards(candidate,proposal.answer,verdict.issues,replyLimit):undefined;
      if(cards){
        const compact=propose(store,base,candidate,{...patch,answer:cards.answer});
        if(compact.answer!==cards.answer)throw Error("复习卡排版后含敏感字段");
        proposal=compact;
      }
      if(revision)proposal.appendText=revision;
      if(!summary&&verdict.issues.some(summaryIssue)){
        summary=weatherSummaryPatch(candidate,proposal,verdict,allowed);
        if(summary){
          patch.answer=summary.answer;
          patch.files=[...patch.files.filter(f=>!summary!.files.some(s=>s.path===f.path)),...summary.files];
          proposal=propose(store,base,candidate,patch);
        }
      }
      // A valid rejection with a byte-identical proposal is different
      // from retrying an invalid review format. Do not pay to ask again.
      // Removing only a receipt note will reconstruct the same rejected
      // answer on the next pass. Don't pay for a second identical review.
      let replay:{answer:string}|undefined;
      if(!patch.files.length&&candidate.actions?.some(a=>a.tool==="reply_observation"))
        replay=replyObservation({...proposal,answer:observation?disclosePurchaseBoundary(proposal.answer):proposal.answer},opts.readTurn);
      if(!patch.files.length&&candidate.actions?.some(a=>a.tool==="health_coverage"))
        replay=healthCoverage(proposal,opts.readTurn);
      // If the only rejection is a misquote, merely undoing the ranking
      // leaves the rejected wording intact. Compare only; never reapply
      // the vetoed edit or publish either version without a new review.
      if(!patch.files.length&&unrankedQuote&&digest(proposal.answer)===unrankedQuote&&
        verdict.issues.length===1&&/^(?:引用不准确|引文不准确|引语错误|QUOTE_INACCURATE|MISQUOTE)$/i.test(verdict.issues[0].code)&&
        !/排序|优先|紧急|入选|未列|核账|付款争议|账单核对|名单|排名|顺序|rank|order/i.test(verdict.issues[0].target+verdict.issues[0].detail)){
        appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",method:"mail_quote",
          answerHash:digest(candidate.answer),proposed:unrankedQuote});
        break;
      }
      if(!patch.files.length&&jobEdited&&!markdownBudget(proposal)){
        replay=jobHighlights({...proposal,answer:replay?.answer??proposal.answer},opts.readTurn)??replay;
        replay=narrowJobClaims({...proposal,answer:replay?.answer??proposal.answer},opts.readTurn)??replay;
      }
      if(!revision&&(proposal.answer===candidate.answer||replay?.answer===candidate.answer)&&patch.files.every(f=>candidate.documents[f.path]===f.text)){
        appendEvidence(store,c,"repair",{attempt:count,status:"unchanged",answerHash:digest(candidate.answer),
          files:patch.files.map(f=>f.path),normalized:patch.normalized});
        break;
      }
      candidate=proposal;
      for(const edit of checked)if(corrected.some(change=>change.path===edit.target))
        previousTerms.set(edit.target,edit);
      appendEvidence(store,c,"repair",{attempt:count,status:"proposed",files:patch.files.map(f=>f.path),
        ...("fragments" in patch?{fragments:patch.fragments}:{}),
        ...(translation?{method:"translation_revision",translation:translation.proof}:{}),
        ...(fitted?{method:"named_lines",scope:fitted.proof}:{}),
        ...(cards?{method:"card_layout",scope:cards.proof}:{}),
        ...(corrected.length?{method:localOnly?"arxiv_terms":"combined",corrected}:{}),
        normalized:patch.normalized,...(formatting?{method:"table_separator"}:{}),...(weather?{method:"weather_cells"}:{}),
        ...(summary?{method:"weather_summary",weatherChanges:summary.changes}:{}),
        ...(paper?{method:"paper_qualifiers",paperChanges:paper.changes}:{}),
        ...(agenda?{method:"calendar_layout",layout:agenda.layout}:{}),
        ...(episodes?{method:"podcast_layout",layout:episodes.layout}:{}),
        ...(revision?{method:"append_text",path:revision.path,field:revision.field,rows:revision.edits.map(e=>e.row),
          before:revision.before,after:revision.after,prior:revision.prior}:{}),
        ...(bill?{method:"bill_amount"}:{}),answerHash:digest(candidate.answer)});
    }catch(err){
      appendEvidence(store,c,"repair",{attempt:count,error:err instanceof Error?err.message:"修正失败"});
      break;
    }
  }
  const issue=verdict.issues[0];
  // Do not turn a disputed reviewer's recommendation into user instructions.
  const label=base.contract.outputs.find(path=>issue?.target.includes(path));
  const sheetIssue=issue&&["SHEET_TEXT_SUM","SHEET_BUDGET_DIRECTION","BUDGET_SUMMARY"].includes(issue.code)&&
    officeCurrent(store,candidate.officeItems)?sheetMismatch(candidate):undefined;
  const oldCopy=issue?.code==="OUTDATED_EXPORT"&&officeCurrent(store,candidate.officeItems)&&
    candidate.receipts.every(r=>!r.exported||matchesExport(store,r.exported))?outdatedExport(candidate):undefined;
  const length=markdownBudget(candidate);
  const detail=issue&&["REVIEW_BUDGET","STALE","COMMIT_FAILED"].includes(issue.code)?issue.detail:
    sheetIssue?sheetIssue.detail:
    oldCopy?clean(store,oldCopy.detail):
    appendBlocked?"追加记录未通过核验，本轮没有可修改的字段，草稿未发布":
    issue?.code==="ALERT_CONFLICT"?"告警申请与台账及答复冲突，请核对事件优先级，本次草稿未发布":
    verdict.localRejection?.reason==="missing_evidence"?
      (verdict.issues.some(i=>i.code==="SOURCE_INCOMPLETE")?"缺少必需原件的完整读取记录":"缺少必需交付件的写入记录"):
    issue?.code==="MARKDOWN_LENGTH"&&length&&length.actual>length.limit?
      "候选稿仍超出字数上限，计数 "+length.actual+"，要求最多 "+length.limit+" 字":
    issue?.code==="REVIEW_ERROR"?"独立核验未能完成":label?label+" 仍有内容待核实":"当前证据不足以确认全部要求已满足";
  const retained=(candidate.pending||pairProposal)&&issue?.code!=="COMMIT_FAILED"?"本轮修正稿未写入。":"";
  return {answer:"任务未完成核验，"+detail+"。"+retained,verdict,count};
}
