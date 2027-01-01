import {requestedWorkspaceText} from "./workbench/workspace-text.js";
import { createHash, randomUUID } from "node:crypto";
import type { Store } from "./store.js";
import type { Monitor } from "./types.js";
import { redactSecrets, secretsFromConfig } from "./redact.js";
import {automationIntent} from "./workbench/automation-intent.js";
import {dedupeLedgers} from "./monitor-ledger.js";
import {currentScheduledReads} from "./workbench/scheduled-reads.js";

export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export type Link = {id:string; revision:number};
export type Contract = Link & {
  parentId?: string; sessionId?: string; taskId?: string; runId?: string;
  goal: string; requirements: {id:string; text:string; required:boolean}[];
  pastedMaterial?: string;
  inputs:string[]; outputs:string[]; listedOutputs?:string[]; constraints:string[];
  mode:"simple"|"complex"|"resident"; maxRepairs?:number;
  executionDate?:string;
};
export type Receipt = {
  pageLimits?:import("./page-limits.js").PageLimit[];
  readGroup?:{name:"inputs"|"previous";index:number;count:number;missing?:boolean};
  tool:string; call:string; status:"ok"|"denied"|"error"; path?:string;
  hash?:string; bytes?:number; complete?:boolean; outputHash:string; excerpt?:string; observedAt?:string; clipped?:boolean;
  parameters?:Record<string,string|number|boolean>; redacted?:boolean;
  // Only compare an agent's displayed search expression to the actual call.
  queryDigest?:string;
  // For an arXiv page exceeding the gateway limit, bind the retained
  // prefix to this call. Entry offsets are transient, before review clipping.
  paperPrefix?:string;
  paperEntries?:{offset:number;length:number;hash:string}[];
  created?:boolean; writeMode?:"overwrite"|"append"; readBeforeWrite?:boolean; staged?:boolean;
  officeWrite?:import("./apps/revision.js").OfficeWrite;
  officeSource?:import("./apps/archive-source.js").ArchiveSource;
  officeMove?:{id:string;folderId:string};
  archiveTurn?:true;
  officeDownload?:{docId:string;revision:number;format:"xlsx"|"pptx";hash:string;bytes:number};
  createdFolderId?:string;
  archive?:import("./apps/archives.js").ArchiveProof;
  requestedCopy?:"created"|"reused";
  wechatPage?:import("./plugins/builtin/wechat.js").WechatPage;
  mailWindow?:number[];
  jobSelection?:import("./plugins/job-selection.js").JobSelection;
  healthRead?:import("./plugins/health-request.js").HealthRead;
  billTotals?:import("./plugins/bill-evidence.js").BillTotals;
  billTables?:import("./plugins/bill-evidence.js").BillTables;
  hubAudit?:import("./plugins/hub-comparison.js").HubAudit;
  hubBase?:string; hubRowBytes?:number;
  appendClock?:import("./append-clock.js").AppendClock;
  pullClaim?:import("./github-claims.js").PullClaim;
  countEdit?:import("./release-count.js").CountEdit;
  routeBinding?:string;
  displayedChars?:number; displayedFrom?:number; previouslyReturned?:boolean; listedPathHashes?:string[];
  // Populated only in the bounded reviewer input, never as new operations.
  passages?:{offset:number;text:string}[];
  exported?:{docId:string;revision:number;path:string;hash:string;bytes:number;textExtracted:boolean;formulaMismatches?:number};
};
export type Evidence = {
  id:string; seq:number; kind:"operation"|"artifact"|"verification"|"repair"|"interaction"|"claim"|"result"|"action"|"usage";
  payload:any; created_at:string;
};
export function clean(store:Store, text:string){
  return redactSecrets(text, secretsFromConfig(store.config))
    // .NET assembly descriptions in feeds contain the literal PublicKeyToken=null.
    // Consume only that empty field. Still scan everything after it for secrets.
    .replace(/(PublicKeyToken=null(?=[\s,;"'<>]|$))|(?:cookie|authorization|password|api[_ -]?key|token|密钥|密码|验证码)\s*[:=：]\s*[^，。\n]+/gi,
      (_,emptyField)=>emptyField??"[redacted]");
}

// Only a persisted monitor in the originating chat supplies its rule. Keep
// credentials, potentially signed links and destination configuration out.
export function monitorRuleEvidence(store: Store, monitor: Monitor) {
  const safe = clean(store,monitor.intent).replace(/https?:\/\/[^\s<>"'，。；]+/giu, raw=>{
    try {
      const u=new URL(raw);
      if(!u.search&&!u.hash&&!u.username&&!u.password &&
         !/\/hooks?\/|webhook|private-|secret|token|credential|signature/i.test(u.pathname))return raw;
    } catch { /* drop malformed URLs as well */ }
    return "[链接已隐藏]";
  });
  return {
    instruction:safe.slice(0,4000),
    sourceIds:monitor.sourceIds.slice(0,40),
    // A list obtained before the write cannot prove (or disprove) a new binding.
    // Read only the bound rows. Config can contain secrets and signed URLs.
    boundSources:monitor.sourceIds.slice(0,40).map(id=>{
      const s=store.getSource(id);
      if(!s)return {id,exists:false};
      const symbols=s.type==="ashare"&&typeof s.config.symbols==="string"
        ?s.config.symbols.split(/[,，、\s]+/).filter(Boolean):[];
      return {id,exists:true,type:s.type,health:s.health,
        name:clean(store,s.name).replace(/https?:\/\/\S+/gi,"[链接已隐藏]").slice(0,80),
        ...(symbols.length?{symbolCount:symbols.length}:{})};
    }),
    maxSummaryChars:monitor.maxSummaryChars,
    ...(safe!==monitor.intent?{redacted:true}:{}),
    ...(safe.length>4000||monitor.sourceIds.length>40?{clipped:true}:{}),
  };
}

// Resolve only a single prior, explicit read. A named root file, parent
// traversal, another directory, or a later source all make this ambiguous.
function syncedInput(goal:string,file:string){
  const refs=new Set<string>();
  let read=false,sync=false;
  for(const match of goal.matchAll(/(?:^|[\s\x60"'，、：])([\p{L}\d_./-]+\.(?:md|txt|csv|json|html|docx|xlsx|pptx))\b/giu)){
    const path=match[1],prefix=goal.slice(0,match.index).trimEnd();
    if(path===file){
      if(!read)return;
      if(prefix.endsWith("并同步"))sync=true;
      else if(!sync||!/^、/.test(match[0])||!/只[^。；\n]{0,12}更新[^。；\n]{0,12}$/.test(prefix)||prefix.endsWith("根目录"))return;
    }else if(path.endsWith("/"+file)){
      if(path.startsWith("/")||path.startsWith("./")||path.includes(".."))return;
      refs.add(path);
      if(/(?:先读|读取|读入|打开)[^。；\n]{0,140}$/.test(prefix))read=true;
    }
  }
  return sync&&refs.size===1?[...refs][0]:undefined;
}

// Retain explicit clauses. Unknown intent never grants permissions.
export function parseContract(goal:string, executionDate?:string, delegated=false):
    Pick<Contract,"goal"|"listedOutputs"|"requirements"|"inputs"|"outputs"|"constraints"|"mode"|"maxRepairs"> {
  const parts=goal.split("\n").flatMap(line=>line.split(/[。！？；]+/u).map(s=>s.trim())
    .filter(Boolean).map((clause,index)=>({clause,lineHead:index===0})));
  const clauses=parts.map(part=>part.clause);
  const inputs = new Set<string>(delegated?[]:dedupeLedgers(goal)), outputs = new Set<string>();
  const listed=new Set<string>(),explicit=new Set<string>();
  let inventory=false;
  let fileList:Set<string>|undefined;
  let deliverables=false;
  for(const {clause,lineHead} of parts) {
    if(/^(?:#{1,6}\s*)?(?:[\d一二三四五六七八九十]+[.)、]\s*)?【?(?:[一二三四五六七八九十\d]+份)?交付物】?[：:]?$/.test(clause)){
      deliverables=true; fileList=undefined; continue;
    }
    if(/^(?:【|#{1,6}\s|(?:\d+[.)、]\s*)?(?:输入|参考|素材|限制|要求|硬性要求|示例)[：:])/.test(clause))deliverables=false;
    // Resolve templates against the date of this execution, never the date
    // on which a recurring instruction was originally written.
    const conditional=/(?:每(?:逢)?|仅(?:在|限)?|(?:若|如(?:果)?|当)(?:(?:本次)?(?:运行|执行)(?:当天|日)|今天|当日|当天)?(?:恰逢|为|是|在)?|(?:运行日|执行日|当日|今天|当天)(?:是|为|恰逢))\s*(?:周|星期)([日天一二三四五六])(?!\s*(?:至|到|、|或|和|及|[-~]))/;
    const recurrence=/(每天|每日|每次(?:运行|执行|触发)|每隔|每周|每星期|以后定时|届时)/;
    const heading=/^(?:#{1,6}\s*)?(?:[一二三四五六七八九十\d]+[、.)]\s*)?(输出文件|交付文件|输入文件|输出|生成当日输出|本次输出|每日输出)(?:[（(][^）)]*[）)])?[：:]?$/.exec(clause);
    if(heading&&lineHead){
      inventory=/^(输出|生成当日输出|本次输出|每日输出)$/.test(heading[1]);
      fileList=inventory&&delegated?undefined:heading[1]==="输入文件"?inputs:outputs;
      continue;
    }
    const fileItem=lineHead&&/^(?:[-*]|\d+[.)、])\s*[\x60"']?(?:[\p{L}\d_./-]|<run_date>)+\.(?:md|txt|csv|json|html|docx|xlsx|pptx)\b/iu.test(clause);
    if((lineHead&&!fileItem)||/^(?:示例|限制|仅供参考|参考|输入|禁止|不要)/.test(clause))fileList=undefined;
    let target:Set<string>|undefined=fileItem&&!/(?:仅供参考|示例|不要(?:写|改)|只读|禁止(?:写|改)|勿改|不修改|不得(?:写|改))/.test(clause)?fileList:undefined;
    let fromList=!!target;
    let deferred=false,skipWeekly=false;
    // Name only the requested file, never path examples later in the same
    // sentence, directory globs, or files mentioned in negative instructions.
    const request=clause.replace(/(?:保存到\s*(?:工作区(?:文件)?)?|^(?:[A-Za-z]|\d+)[.)、]\s*工作区(?:文件)?)\s*[\x60"'“]?([\p{L}\d_./-]+\.(?:md|txt|csv|json|html|docx|xlsx|pptx))\b/gu,
      (all:string,file:string,index:number)=>{
        const prefix=clause.slice(0,index).split(/[，,]/).at(-1)??"";
        if((!all.startsWith("保存到") && !deliverables) || /不要|不必|无需|不得|不允许|禁止|请勿|严禁|不能|不$/.test(prefix))return all;
        return " 写到 "+file+" ";
      });
    const normalized=request
      .replace(/(?:<([^<>]{0,30})>|\{([^{}]{0,30})\}|【([^【】]{0,30})】)/g,(original,a,b,c)=>{
        const value=(a??b??c).trim();
        if(executionDate&&!delegated){
          if(/^(?:run_date|运行日|执行日|(?:本次)?(?:运行|执行)当天日期(?:\s*[:：]?\s*YYYY-MM-DD)?)$/i.test(value))return "YYYY-MM-DD";
          // Do not bind an arbitrary variable to today. It must be defined
          // as the date of this run, including an unambiguous format.
          if(/^[A-Za-z]$/.test(value)&&new RegExp("(?:本次)?(?:执行|运行)日期\\s*"+value+"\\s*[（(]YYYY-MM-DD[）)]").test(goal))return "YYYY-MM-DD";
        }
        return /^(?:(?:本次)?(?:运行日|执行日|日期|当天)(?:期)?\s*[:：]?\s*)?YYYY-MM-DD$/i.test(value)?"YYYY-MM-DD":original;
      })
      .replace(/写入(?:之)?前(?=\s*(?:先|需|检查|读取|核对|确认))/g,"事前")
      .replace(/^(?:输出|交付)(?:两|2)(?:份|个)文件[：:](?=\s*[\x60“]?[\p{L}\d_/-]+\.(?:md|csv|txt)\b)/iu,
        delegated?"$&":"写入 ")
      .replace(/^(\d+[.)、]\s*)输出\s+(?=[\x60"']?[\p{L}\d_./-]+\.(?:md|txt|csv|json|html|docx|xlsx|pptx)\b)/iu,delegated?"$&":"$1写入 ")
      // A standalone directive may also name the dated report without a step number.
      .replace(/^输出\s+(?=[\x60"']?[\p{L}\d_./-]*YYYY-MM-DD[\p{L}\d_./-]*\.(?:md|txt|csv)[\x60"']?\s*$)/iu,
        delegated||!executionDate||!lineHead||/示例|举例|不要\s*$|仅供参考|禁止\s*$|^\s*>|\x60{3}/m.test(goal)?"$&":"写入 ")
      .replace(/(?:输出文件|生成文件|写出文件)\s*[:：]/g,"写入 ")
      .replace(/(?:^|(?<=[，,：:\s]))(?:同时|并|另外|另行|再)写(?=\s+[\x60"']?[\p{L}\d_./-])/gu,delegated?"$&":"写入")
      .replace(/(?:^|(?<=[\s，、：:]))写(?=\s+[\x60"']?[\p{L}\d_./-])/gu,"写入");
    const marked = normalized.replace(/(读取|读入|打开|参考|\bread\b|写进|写入|另写|写到|保存为|生成|输出到|导出为|\bwrite\b)/gi," $1 ");
    for(const m of marked.matchAll(/(读取|读入|打开|参考|read\b|写进|写入|另写|写到|保存为|生成|输出到|导出为|write\b)|([\p{L}\d_./-]+?\.(?:md|txt|csv|json|html|docx|xlsx|pptx))\b/giu)){
      if(m[1]) {
        const prefix=marked.slice(0,m.index);
        fromList=false;
        if(/(?:不(?:要|必|允许|得|可|能|再)?|无需|禁止|请勿|严禁|切勿)(?:直接|再|自行|尝试|在此处)?\s*$/u.test(prefix)){
          target=undefined;continue;
        }
        const immediate=Math.max(...["现在","立即","本次先","同时先","立刻"].map(w=>prefix.lastIndexOf(w)));
        const period=Array.from(prefix.matchAll(new RegExp(recurrence,"g"))).at(-1)?.index??-1;
        deferred=delegated && period>immediate;
        const relevant=prefix.slice(Math.max(0,immediate,period));
        const weekday=relevant.match(conditional)?.[1] ?? relevant.match(/^(?:[-*]|\d+[.、)])?\s*(?:周|星期)([日天一二三四五六])(?=\s*(?:[（(，,：:]|额外|另行|才|必须|追加))/)?.[1];
        skipWeekly=!!(executionDate && weekday && "日一二三四五六"[new Date(executionDate+"T12:00:00Z").getUTCDay()] !== weekday.replace("天","日"));
        target=/^(读取|读入|打开|参考|read)/i.test(m[1])?inputs:outputs;
      }
      if(m[2] && target && !m[2].startsWith("/") && !m[2].includes("..")) {
        // Never invent a root-level output from a suffix of an unresolved
        // path template, e.g. reports/<region>-daily.md.
        if(/[>】}]/.test(marked[m.index-1]??""))continue;
        let file=m[2].replace(/^(和|及|、)/,"");
        if (deferred || skipWeekly) continue;
        // A named state file read earlier can be abbreviated after "同步".
        // It remains an input, never a candidate for automatic replacement.
        if(target===outputs&&!file.includes("/")&&marked.slice(0,m.index).trimEnd().endsWith("并同步")){
          const path=syncedInput(goal,file);
          if(path){file=path;inputs.add(file);}
        }
        // A shorthand like “读取现有 alerts.csv” can refer to an explicitly
        // listed subdirectory file. Never resolve a collision by guessing.
        if(target===inputs && !file.includes("/") && /(?:现有|历史)$/.test(marked.slice(0,m.index).trimEnd())){
          const paths=new Set([...goal.matchAll(/[\w.-]+(?:\/[\w.-]+)+/g)].map(m=>m[0]).filter(p=>p.endsWith("/"+file)&&!p.includes("..")));
          if(paths.size===1&&!outputs.has(file))file=[...paths][0];
        }
        if (/YYYY-MM-DD/i.test(file)) {
          if (executionDate) file=file.replace(/YYYY-MM-DD/gi,executionDate);
        }
        if(!file.startsWith("/")&&!file.includes("..")&&!file.startsWith("./")){
          target.add(file);
          if(target===outputs){
            if(fromList&&inventory)listed.add(file);
            else explicit.add(file);
          }
        }
        // A list entry declares the leading path only. Descriptive text
        // can cite paths, examples or source material in the same clause.
        if(fromList)target=undefined;
      }
    }
  }
  if(!delegated&&!outputs.size&&inputs.size<=1){
    const path=requestedWorkspaceText(goal);
    if(path){
      const [prior]=inputs;
      if(prior&&/^(?:当前)?工作区(?:里|中|下)?的?/.test(prior)&&prior.endsWith(path))inputs.delete(prior);
      inputs.add(path);
    }
  }
  const {needsReview,recurring}=automationIntent(goal);
  const numbered=goal.match(/[①②③④⑤⑥⑦⑧⑨⑩]|(?:^|\n)\s*\d{1,2}[.、)）]\s*(?!\d)/gu)??[];
  const detailed=(goal.length>=180 && /每(?:条|封|篇|项|行|个)|快照|表格|必须|逐(?:条|项)|不得编造|不得估算/.test(goal)) ||
    (goal.length>=120&&numbered.length>=3) || /(?:输出|要求)[^。；\n]{0,18}Markdown[，,\s]*(?:总长\s*)?(?:≤|最多|不超过)\s*\d+\s*字/i.test(goal);
  const mode = recurring ? "resident" :
    needsReview || detailed || inputs.size>1 || outputs.size>1 || /跨源|交叉核验|对账|差异|多来源|核对|分析报告/.test(goal) ? "complex" : "simple";
  const listedOutputs=[...listed].filter(file=>!explicit.has(file)&&!inputs.has(file));
  return {goal,...(listedOutputs.length?{listedOutputs}:{}),requirements:clauses.map((text,i)=>({id:"R"+(i+1),text,required:!/^可选/.test(text)})),
    inputs:[...inputs],outputs:[...outputs],constraints:clauses.filter(s=>/不得|禁止|仅|只|不许|不要|不能|不允许/.test(s)),
    mode:mode as Contract["mode"]};
}
export function openContract(store:Store, input:{id:string; goal:string; pastedMaterial?:string; parentId?:string;sessionId?:string;taskId?:string;runId?:string;executionDate?:string}):Contract {
  const spec=parseContract(clean(store,input.goal),input.executionDate);
  const pastedMaterial = input.pastedMaterial === undefined ? undefined : clean(store,input.pastedMaterial);
  return store.db.transaction(()=>{
    const last=getContract(store,input.id);
    if(last && last.goal===spec.goal && last.pastedMaterial===pastedMaterial && last.executionDate===input.executionDate && last.runId===input.runId && last.sessionId===input.sessionId && last.taskId===input.taskId) return last;
    const c={...input,...spec,...(pastedMaterial!==undefined?{pastedMaterial}:{}),revision:(last?.revision??0)+1};
    // Bare 读 and JSONL are not general output markers. Bind only the
    // unambiguous first read of this saved schedule, never its setup turn.
    if(c.runId&&c.taskId&&c.parentId&&!/不存在|缺失|读不到|若无|缺少|为空|无文件|跳过读取|无法读取|可选|读取失败/.test(c.goal)){
      const task=store.getTask(c.taskId);
      const schedule=task?.scheduleId?store.getSchedule(task.scheduleId):undefined;
      const groups=task&&schedule&&currentScheduledReads(c,task,schedule);
      if(groups)c.inputs=[...new Set([...c.inputs,...groups.inputs])];
    }
    store.db.run("INSERT INTO task_contracts VALUES(?,?,?,?,?,?,?,?)",c.id,c.revision,c.parentId??null,c.sessionId??null,c.taskId??null,c.runId??null,JSON.stringify(c),new Date().toISOString());
    if(last)store.db.run("UPDATE interaction_requests SET state='superseded',resolved_at=? WHERE contract_id=? AND state='pending'",new Date().toISOString(),c.id);
    return c;
  });
}
export function getContract(store:Store,id:string): Contract|undefined {
  const r=store.db.get<{spec:string}>("SELECT spec FROM task_contracts WHERE id=? ORDER BY revision DESC LIMIT 1",id);
  return r && JSON.parse(r.spec);
}
// A receipt hash cannot establish what a log said before an in-place update.
// Hold only complete, already delivered text, in this store and turn. Keep
// content out of the SQLite evidence ledger and discard it on finalization.
type ReadVersion=Link & {path:string;hash:string;text:string};
const readVersions=new WeakMap<Store,Map<string,ReadVersion>>();
const readKey=(ref:Link,path:string,hash:string)=>JSON.stringify([ref.id,ref.revision,path,hash]);
export function retainRead(store:Store,ref:Link,path:string,text:string) {
  if(text.length>30000||clean(store,text)!==text)return;
  const hash=digest(text);
  const versions=readVersions.get(store)??new Map<string,ReadVersion>();
  versions.set(readKey(ref,path,hash),{id:ref.id,revision:ref.revision,path,hash,text});
  if(versions.size>64)versions.delete(versions.keys().next().value!);
  readVersions.set(store,versions);
}

export function retainedPrefixLength(store:Store,ref:Link,path:string,hash:string,current:string){
  const prior=readVersions.get(store)?.get(readKey(ref,path,hash));
  if(prior?.text&&current.startsWith(prior.text)&&current.length>prior.text.length)return prior.text.length;
}

// A short repeat does not invalidate a complete read of the same bytes.
// Never propagate completeness across a write or to another version.
function strongestRead(previous:Receipt|undefined,current:Receipt):Receipt {
  return current.previouslyReturned&&!current.complete&&!current.staged&&previous?.complete&&!previous.staged&&
    previous.path===current.path&&previous.hash&&previous.hash===current.hash&&previous.bytes===current.bytes
    ?previous:current;
}

export function attachPriorReads(store:Store,ref:Link,receipts:Receipt[]){
  const versions=readVersions.get(store);
  if(!versions)return;
  const prior=new Map<string,Receipt>();
  const written=new Set<string>();
  for(const op of receipts){
    if(op.status!=="ok"||!op.path||written.has(op.path))continue;
    if(op.tool==="read_file")prior.set(op.path,strongestRead(prior.get(op.path),op));
    if(op.tool!=="write_file")continue;
    written.add(op.path);
    const before=prior.get(op.path);
    if(!before?.complete||!before.hash)continue;
    const version=versions.get(readKey(ref,op.path,before.hash));
    if(!version||digest(version.text)!==before.hash)continue;
    before.readBeforeWrite=true;
    before.excerpt=version.text;
    before.clipped=false;
  }
}

export function appendEvidence(store:Store, ref:Link, kind:Evidence["kind"], payload:unknown) {
  if(kind==="result"){
    const versions=readVersions.get(store);
    if(versions)for(const [key,v] of versions)if(v.id===ref.id&&v.revision===ref.revision)versions.delete(key);
  }
  const id=randomUUID();
  if(kind==="operation" && payload && typeof payload==="object" && "excerpt" in payload && typeof payload.excerpt==="string"){
    const excerpt=clean(store,payload.excerpt);
    if(excerpt!==payload.excerpt)payload={...payload,excerpt,redacted:true};
  }
  const value=JSON.stringify(payload,(k,v)=> /^(apiKey|secret|token|password|cookie|authorization|thinking|reasoning)$/i.test(k)?undefined:
    typeof v==="string" && !/^[a-f0-9]{64}$/.test(v) ? clean(store,v):v);
  store.db.run("INSERT INTO task_evidence (id,contract_id,revision,kind,payload,created_at) VALUES(?,?,?,?,?,?)",id,ref.id,ref.revision,kind,value,new Date().toISOString());
  return id;
}
export function evidence(store:Store, ref:Link):Evidence[]{
  return store.db.all<Evidence>("SELECT * FROM task_evidence WHERE contract_id=? AND revision=? ORDER BY seq",ref.id,ref.revision)
    .map(e=>({...e,payload:JSON.parse(e.payload)}));
}
export function fileState(events:Pick<Evidence,"kind"|"payload">[]) {
  const state = new Map<string,{write?:Receipt;read?:Receipt;verifiedRead:boolean}>();
  for (const {kind,payload:r} of events) {
    if(kind!=="operation" || !r.path || r.status!=="ok")continue;
    const row=state.get(r.path)??{verifiedRead:false};
    if(r.tool==="write_file") {row.write=r;row.read=undefined;row.verifiedRead=false;}
    if(r.tool==="read_file"){
      const read=strongestRead(row.read,r);
      row.read=read;
      row.verifiedRead=!!read.complete && !!read.hash && read.hash===row.write?.hash;
    }
    state.set(r.path,row);
  }
  return state;
}
