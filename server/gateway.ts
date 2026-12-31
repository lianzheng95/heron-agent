import { appendEvidence, digest, evidence, getContract, retainRead, retainedPrefixLength, type Link, type Receipt } from "./quality.js";
import {lengthFeedback} from "./markdown-length.js";
import {UnsupportedMailFile} from "./fs-tools.js";
import {priorMail,rememberMail} from "./plugins/mail-reference.js";
import {needsWorkbook,type OfficeApp} from "./workbench/workbook-stage.js";
import {withinLedger,type LedgerOffice} from "./workbench/ledger-office.js";
import { currentMonitorNotice } from "./workbench/monitor-notice.js";
import {scopePull} from "./github-claims.js";
import {hasReleaseClaim,scopeReleaseWrite} from "./release-count.js";
import {hubAudit,hubHint} from "./plugins/hub-comparison.js";
import {appendObservation,routeBinding} from "./append-clock.js";
import {bindCodeRepository,releaseRequest,type ReleaseSample} from "./github-evidence.js";
import {billArguments} from "./plugins/bill-evidence.js";
import {dedupeLedgers} from "./monitor-ledger.js";
import {sourceArguments,type SourceScope} from "./workbench/source-scope.js";
import {bindShow,boundVault} from "./workbench/reading-scope.js";
import {sameArchive} from "./workbench/archive-scope.js";
import {meetingCurrent} from "./workbench/meeting-monitor.js";
import {currentScheduledReads,currentScheduledTask} from "./workbench/scheduled-reads.js";
import {grantedApps} from "./workbench/office-scope.js";
import {matchesHealthExport,resolveToolHealthPath} from "./plugins/builtin/apple-health.js";
import type { RunDrafts } from "./run-drafts.js";
import {nextOutputPair,versionPolicy} from "./output-versions.js";
import fs from "node:fs";
import path from "node:path";
import {extractDocumentTextFromBuffer} from "./resume.js";
import { nowIso, uid } from "./clock.js";
import { assertPublicUrlSyntax, DirectHttpError, safeFetchText, stripHtml } from "./net.js";
import {releaseFailure} from "./release-sources.js";
import {articleSource} from "./article-source.js";
import {linkCut,linkHeading,textCut,type PageLimit} from "./page-limits.js";
import { DOC_EXTRACT_MAX_BYTES, listFiles, readTextFile, writeTextFile, resolveInsideRoot, resolveWorkspaceRoot, stripRedundantRootPrefix, FileAccessError } from "./fs-tools.js";
import { appendProfileEntryDetailed } from "./memory.js";
import { recordMemoryItem, syncProfileDiffToMemoryRsi } from "./memory-rsi.js";
import { notifyNow } from "./outbox.js";
import {feishuReadDefaults, runFeishuTool} from "./feishu-tools.js";
import type { FeishuService } from "./feishu-service.js";
import type { ProfileDimension } from "./memory.js";
import type { Store } from "./store.js";
import { BUILTIN_PLUGINS } from "./plugins/registry.js";
import {officeDb} from "./apps/db.js";
import {observeOfficeWrites,type OfficeWrite} from "./apps/revision.js";
import {officeReadTool,checklistFeedback} from "./apps/online-evidence.js";
import {requestedCopy} from "./apps/requested-copy.js";
import {archiveExport,archiveRequest} from "./apps/archive-request.js";
import {captureSource} from "./apps/archive-source.js";
import { PluginService } from "./plugins/service.js";
import {feedPreview} from "./plugins/builtin/rss.js";
import type { PluginManifest, PluginToolContext, ToolExecutionResult } from "./plugins/types.js";
import { paperDiagnostic } from "./scholar-requests.js";
import { paperQuery } from "./plugins/builtin/arxiv-search.js";
export { normalizeArxivId, buildArxivSearchQuery, formatArxivSearchXml, paperCooldown } from "./plugins/builtin/arxiv-search.js";
import {paperPrefix} from "./paper-pages.js";
import {exportFacts} from "./apps/export-proof.js";

/**
 * Every tool any built-in plugin exposes. A Monitor's CapabilityBundle is a
 * subset of this list (validated on write), so adding a plugin is what makes its
 * tools selectable, auditable and budget-guarded. Tools implemented inside this
 * gateway (core tools) declare metadata in their plugin manifests; plugin-owned
 * tools are dispatched to the plugin implementation.
 */
export const GATEWAY_TOOLS: readonly string[] = BUILTIN_PLUGINS.flatMap((plugin) =>
  plugin.tools.map((tool) => tool.name),
);

export type GatewayToolName = string;

/** Read-only, network-only subset. Kept for callers that want a narrow bundle. */
export const DEFAULT_TOOLS = ["web_fetch", "github_search_code"] as const;

/**
 * The bundle a task gets when it does not restrict itself. A Monitor that never
 * picked tools receives the full set of enabled plugin tools; the runtime then
 * removes tools whose plugin the user switched off.
 */
export const ALL_TOOLS: readonly string[] = GATEWAY_TOOLS;

/** The bundle for a task: its Monitor's list, or the full set when unset. */
export function resolveAllowedTools(monitor?: { tools?: string[] }): string[] {
  return monitor?.tools?.length ? [...monitor.tools] : [...ALL_TOOLS];
}

export interface ToolContext {
  onStructuredRead?:import("./structured-reads.js").CaptureRead;
  onObservation?:import("./observation-delta.js").Collect;
  railObservation?:boolean;
  paperLive?:()=>boolean;
  directOfficeSession?:string;
  limitedOffice?:boolean;
  /** Parent-owned IDs for one creation-only request. Never serialized to the model. */
  newWorkbooks?:Set<string>;
  officeTargets?:Set<OfficeApp>;
  ledgerOffice?:LedgerOffice;
  sharedFormatting?:boolean;
  /** Captured by the parent, never from tool arguments. */
  sourceScope?:SourceScope;
  drafts?: RunDrafts;
  contract?: Link;
  taskId?: string;
  runId?: string;
  monitorId?: string;
  taskUrl?: string;
  workspaceDir?: string;
  allowedTools: string[];
  /** Feishu capability, owned by the control plane. Absent when not configured. */
  feishu?: FeishuService;
  /** Optional shared PluginService (includes loaded dynamic user plugins). */
  plugins?: PluginService;
}

export interface ToolExecution {
  billTotals?:Receipt["billTotals"];
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
  /** Successful operation timestamp assigned by the gateway after evidence is recorded. */
  observedAt?: string;
  /** Resolved relative path from a successful workspace operation. */
  workspacePath?: string;
  fileEvidence?: Pick<Receipt,"hash"|"bytes"|"complete"|"created"|"writeMode"|"staged"|"displayedChars"|"displayedFrom"|"previouslyReturned"|"listedPathHashes"|"appendClock"|"hubAudit"|"hubBase"|"hubRowBytes"|"pullClaim">;
}

function inSourceScope(store:Store,ctx:ToolContext,plugins:PluginService,name:string,args:Record<string,unknown>){
  const scope=ctx.sourceScope;
  if(!scope)return true;
  if(!sourceArguments(scope,name,args))return false;
  if(scope.meeting&&(!ctx.drafts||!ctx.runId||ctx.contract?.id!==ctx.runId||
    ctx.taskId!==scope.meeting.taskId||ctx.monitorId!==scope.meeting.monitorId||
    !meetingCurrent(store,plugins,scope.meeting)))return false;
  if(scope.report){
    if(!scope.report.tools.some(n=>plugins.isToolAvailable(n)))return false;
    if(scope.report.subscription){
      const live=bindShow(scope.report.subscription,store.listSources());
      if(!scope.podcast||!live||scope.podcast.sourceId!==live.sourceId||scope.podcast.feed!==live.feed)return false;
    }
  }
  if(scope.archive)return sameArchive(plugins,scope.archive,name);
  if(scope.podcast&&!scope.report){
    const live=bindShow(scope.podcast,store.listSources());
    return live?.sourceId===scope.podcast.sourceId&&live.feed===scope.podcast.feed;
  }
  if(scope.vault)return name.startsWith("notes_")&&boundVault(plugins)===scope.vault;
  const file=name==="list_files"||name==="read_file"||name==="write_file";
  if(!file&&!scope.bill&&!scope.health)return true;
  try{
    const root=fs.realpathSync(resolveWorkspaceRoot(store,ctx.workspaceDir));
    if(scope.health)return plugins.isToolAvailable("health_metrics")&&
      matchesHealthExport(root,scope.health,resolveToolHealthPath(plugins.toolContext("apple_health")));
    if(scope.bill){
      const {directory,id}=scope.bill;
      const current=plugins.matchBillDirectory({root,message:directory+"/"},true);
      if(current?.directory!==directory||current.id!==id)return false;
      if(file&&(!plugins.isToolAvailable(current.prefix+"_summary")||
        !plugins.isToolAvailable(current.prefix+"_transactions")))return false;
      if(!fs.statSync(path.join(root,directory)).isDirectory())return false;
    }
    const raw=file?String(args.path??"").trim().replaceAll("\\","/").replace(/^(\.\/)+/,""):scope.bill!.directory;
    const listing=name==="list_files"&&(scope.workspaceInput??(scope.report&&scope.output));
    if(scope.bill){
      if(raw!==scope.bill.directory&&!raw.startsWith(scope.bill.directory+"/"))return false;
    }else if(scope.brief?.resumeFiles){
      if(name!=="read_file"||!scope.brief.resumeFiles.includes(raw))return false;
    }else if(listing){
      const dir=scope.workspaceInput&&!raw?".":raw.replace(/\/$/,"");
      if(dir!=="."&&!listing.startsWith(dir+"/"))return false;
    }else if(scope.workspaceInput){
      if(name!=="read_file"||raw!==scope.workspaceInput)return false;
    }else if(raw!==scope.output)return false;
    const target=listing||raw;
    const parts=target.replace(/\/$/,"").split("/");
    let cursor=root;
    for(const part of parts){
      if(!part||part==="."||part===".."||/[\\:\0]/.test(part)||(process.platform==="win32"&&/[. ]$/.test(part)))return false;
      cursor=path.join(cursor,part);
      if(fs.lstatSync(cursor,{throwIfNoEntry:false})?.isSymbolicLink())return false;
    }
    return path.resolve(root,stripRedundantRootPrefix(root,target))===cursor;
  }catch{return false;}
}

function text(body: string, isError = false): ToolExecution {
  return { content: [{ type: "text", text: body }], isError };
}

function pluginService(store: Store): PluginService {
  return new PluginService(store, BUILTIN_PLUGINS);
}

/** Core tools are implemented in this gateway; plugins supply the rest. */
const CORE_TOOL_NAMES = new Set([
  "read_file",
  "list_files",
  "write_file",
  "remember",
  "notify_user",
  "web_fetch",
  "feishu_list_chats",
  "feishu_read_messages",
  "feishu_send_message",
  "feishu_doc",
  "feishu_bitable",
  "feishu_sheet",
]);

// Workers load fresh contract objects per request, but share one draft
// workspace per attempt. Never pass the draft or the contract to a plugin.
const routeBatches=new WeakMap<object,object>();
function routeBatch(ctx:ToolContext){
  const anchor=ctx.runId?ctx.drafts:ctx.contract;
  if(!anchor||ctx.runId&&ctx.drafts?.runId!==ctx.runId)return;
  let token=routeBatches.get(anchor);
  if(!token){token={};routeBatches.set(anchor,token);}
  return token;
}

function pluginToolContext(
  store: Store,
  context: ToolContext,
  plugin: PluginManifest,
  service: PluginService,
): PluginToolContext {
  return service.toolContext(plugin.id, {
    routeBatch:plugin.id==="amap"||plugin.id==="rail12306"?routeBatch(context):undefined,
    railObservation:plugin.id==="rail12306"&&context.railObservation,
    expenseRows:context.sourceScope?.bill?.id===plugin.id?context.sourceScope.bill.expenses:undefined,
    healthRequest:plugin.id==="apple_health"?context.sourceScope?.health:undefined,
    podcastRequest:plugin.id==="podcast"?context.sourceScope?.podcast:undefined,
    calendarWindow:plugin.id==="calendar"?context.sourceScope?.calendar:undefined,
    monitorCalendarId:plugin.id==="calendar"?context.sourceScope?.meeting?.calendarId:undefined,
    jobRanking:plugin.id==="jobs_feed"?context.sourceScope?.jobRanking:undefined,
    resumeArchiveOnly:plugin.id==="jobs_feed"&&context.sourceScope?.brief?.kind==="resume",
    savedResumeStatus:plugin.id==="jobs_feed"&&context.sourceScope?.savedResumeStatus,
    archiveBinding:context.sourceScope?.archive?.plugin===plugin.id?context.sourceScope.archive:undefined,
    taskId: context.taskId,
    runId: context.runId,
    monitorId: context.monitorId,
    taskUrl: context.taskUrl,
    services: { feishu: context.feishu },
  });
}

const SENSITIVE_ARG_KEY = /(secret|token|password|passwd|api[-_]?key|cookie|auth|credential|private[-_]?key)/i;
const SENSITIVE_URL_QUERY = /([?&](?:token|api_key|apikey|secret|key|access_token)=)[^&#\s]+/gi;

/** Recursively mask credential-like tool argument keys and URL token query params before writing to SQLite audit logs. */
export function redactToolArgs(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.replace(SENSITIVE_URL_QUERY, "$1[REDACTED]");
  }
  if (depth > 6 || value === null || value === undefined || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactToolArgs(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_ARG_KEY.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactToolArgs(val, depth + 1);
    }
  }
  return out;
}

// Include only the read options the reviewer needs to interpret coverage.
// Never copy request bodies, paths, URLs, search terms or credentials wholesale.
export function evidenceParameters(name:string,args:Record<string,unknown>){
  const fields:Record<string,string|number|boolean>={};
  if(/^(?:finance|alipay)_(?:summary|transactions)$/.test(name)){
    if(name==="finance_transactions"&&typeof args.query==="string"&&args.query.trim())fields.queryFiltered=true;
    if(typeof args.month==="string"&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(args.month))fields.month=args.month;
    for(const k of ["from","to"]){
      const day=args[k];
      if(typeof day==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&
        new Date(day).toISOString().slice(0,10)===day)fields[k]=day;
    }
    if(typeof args.minAmount==="number"&&Number.isFinite(args.minAmount)&&args.minAmount>=0)fields.minAmount=args.minAmount;
  }
  if(name==="github_repo_releases"){
    if(typeof args.limit==="number"&&Number.isFinite(args.limit))fields.limit=args.limit;
    if(typeof args.includePrereleases==="boolean")fields.includePrereleases=args.includePrereleases;
    return Object.keys(fields).length?fields:undefined;
  }
  if(name==="weather_forecast")fields.provider="Open-Meteo";
  // Publish the effective sort for the search endpoint. ID lookups have no ordering.
  if(name==="arxiv_search"){
    const request=paperQuery(args);
    if(request&&!request.exact){
      fields.sortBy="submittedDate";
      fields.sortOrder="descending";
      fields.offset=0;
      fields.pageSize=request.limit;
      const category=/^cat:([a-z][\w-]*\.[a-z]{2})$/i.exec(request.query);
      if(category)fields.category=category[1];
    }
  }
  if(name==="hf_daily_papers"){
    const day=typeof args.date==="string"?args.date.trim():"";
    if(!day)fields.currentFeed=true;
    else if(/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day)fields.date=day;
    fields.sortedBy="upvotes_desc";
  }
  if(name==="steam_app_details"&&typeof args.countryCode==="string"&&/^[a-z]{2}$/i.test(args.countryCode.trim()))
    fields.countryCode=args.countryCode.trim().toLowerCase();
  if(name==="podcast_search"&&typeof args.country==="string"&&/^[a-z]{2}$/i.test(args.country.trim()))
    fields.country=args.country.trim().toLowerCase();
  if(name==="fx_rates"){
    if(typeof args.base==="string"&&/^[a-z]{3}$/i.test(args.base))fields.base=args.base.toUpperCase();
    if(typeof args.symbols==="string"&&/^[a-z]{3}(?:,\s*[a-z]{3}){0,19}$/i.test(args.symbols))
      fields.symbols=args.symbols.toUpperCase().replace(/\s/g,"");
    if(typeof args.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(args.date))fields.date=args.date;
  }
  for(const k of ["limit","offset","page","take","maxResults","days","minPoints","minScore","maxItems","count","ignoreNumbers","certWarnDays","maxLatencyMs","expectedStatus"]){
    const value=args[k];
    if(typeof value==="boolean" || (typeof value==="number" && Number.isFinite(value)))fields[k]=value;
  }
  const publicSelectors:Record<string,string[]>={
    hn_search:["sortBy"], v2ex_topics:["node","feed"],
    steam_news:["appId","appid","feeds"],
  };
  if(name==="hn_top_stories"&&typeof args.feed==="string"&&["front_page","show_hn","ask_hn","latest"].includes(args.feed)){
    fields.feed=args.feed;
    if(args.feed==="ask_hn"&&args.questionTitlesOnly===true)fields.questionTitlesOnly=true;
  }
  for(const key of publicSelectors[name]??[]){
    const v=args[key];
    if(typeof v==="number" && Number.isSafeInteger(v))fields[key]=v;
    if(typeof v==="string" && /^@?[a-z0-9_.-]{1,80}$/i.test(v) && !SENSITIVE_ARG_KEY.test(v))fields[key]=v;
  }
  if(name==="webpage_snapshot"){
    const keyword=typeof args.focusKeyword==="string"?args.focusKeyword.trim():"";
    fields.focused=!!keyword;
    if(keyword && keyword.length<=80 && !SENSITIVE_ARG_KEY.test(keyword) && !/[:=@/\\?\r\n]/.test(keyword))fields.focusKeyword=keyword;
  }
  if(name==="mail_recent" || name==="mail_search"){
    fields.senderFiltered=typeof args.sender==="string" && !!args.sender.trim();
    fields.queryFiltered=typeof args.query==="string" && !!args.query.trim();
  }
  return Object.keys(fields).length?fields:undefined;
}

// Keep only fixed provider labels and numeric status codes. Error bodies can
// include credentials, user content, signed URLs and third-party instructions.
export function toolDiagnostic(status:string,name:string,output:string){
  if(status!=="error")return;
  if(name==="arxiv_search")return paperDiagnostic(status,name,output);
  if(name.startsWith("github_"))return /^GitHub HTTP [45]\d{2}\b/.exec(output)?.[0];
  if(name.startsWith("amap_")){
    const code=/^高德地图 API (?:返回错误|请求过于频繁)（(\d{5})[：）]/.exec(output)?.[1];
    if(code)return "高德地图 API "+code+(code==="10021"&&output.includes("CUQPS_HAS_EXCEEDED_THE_LIMIT")?"（QPS 超限）":"");
  }
  if(name.startsWith("openreview_")&&output.startsWith("OpenReview 触发限流（HTTP 429）"))return "OpenReview HTTP 429（限流）";
  // Never copy the response snippet, URL or credential hint.
  // Only retain the provider's HTTP status from a known adapter prefix.
  if(name==="openreview_papers"||name==="pubmed_search"){
    const service=name==="openreview_papers"?"OpenReview":"PubMed";
    const match=/^(OpenReview|PubMed) (?:拒绝访问|凭据无效或已过期|触发限流|找不到目标资源|请求失败)（HTTP ([45]\d\d)）/.exec(output);
    if(match?.[1]===service)return service+" HTTP "+match[2];
  }
  if(name==="travel_price_feed_status"&&output.startsWith("尚未配置自建价格接口 priceApiUrl"))return "尚未配置自建价格接口，仅支持查价提醒和搜索链接";
  if(name==="rail_train_search"&&output.startsWith("12306 返回了非 JSON 响应"))return "12306 返回非 JSON，具体原因未确认";
}

export function matchesExport(store:Store,proof:NonNullable<Receipt["exported"]>){
  try{
    const filename=resolveInsideRoot(store.defaultFilesDir(),proof.path);
    const stat=fs.statSync(filename);
    return stat.isFile()&&stat.size===proof.bytes&&stat.size<=DOC_EXTRACT_MAX_BYTES&&digest(fs.readFileSync(filename))===proof.hash;
  }catch{return false;}
}

/**
 * The Tool Gateway runs in the control plane, never in the worker process:
 * credentials and network egress stay here. Workers receive a capability
 * list and get results over IPC. Plugin permission checks happen here too.
 */
export async function executeTool(
  store: Store,
  context: ToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
  const started = Date.now();
  const id = uid("tool");
  // Bind omitted parameters to this turn, never to a different account default.
  const boundRepo=name==="github_search_code"&&context.contract
    ?bindCodeRepository(getContract(store,context.contract.id)?.goal??"",String(args.query??"")):undefined;
  if(boundRepo?.query)args={...args,query:boundRepo.query};
  if(name==="write_file"&&context.sourceScope?.meeting&&args.mode===undefined)args={...args,mode:"append"};
  const fx=context.sourceScope?.fx;
  const handoff=context.sourceScope?.handoff;
  if(name==="jd_purchase_handoff"&&handoff)args={...args,
    skuId:args.skuId===undefined?handoff.skuId:args.skuId,
    quantity:args.quantity===undefined?handoff.quantity:args.quantity};
  if(name==="fx_rates"&&fx)args={...args,
    base:args.base===undefined?fx.base:args.base,symbols:args.symbols===undefined?fx.target:args.symbols};
  args=billArguments(context.sourceScope?.bill,name,args);
  if(name==="list_files"&&args.path===undefined&&context.sourceScope?.bill?.month)
    args={...args,path:context.sourceScope.bill.directory};
  const safeArgs = redactToolArgs(args) as Record<string, unknown>;
  let billTotals:Receipt["billTotals"];
  let billTables:Receipt["billTables"];
  let exported:Receipt["exported"],exportText="";
  let requested:Receipt["requestedCopy"];
  let versionedCopy=false;
  let officeWrite:OfficeWrite|undefined;
  let createdFolderId:string|undefined,archive:Receipt["archive"];
  let officeSource:Receipt["officeSource"],officeMove:Receipt["officeMove"];
  let archiveTurn=false;
  let officeDownload:Receipt["officeDownload"];
  let wechatPage:Receipt["wechatPage"];
  let mailWindow:Receipt["mailWindow"];
  let mailSources:{target:string;line:number}[]|undefined;
  let pageLimits:PageLimit[]|undefined;
  let versionError:string|undefined;
  let jobSelection:Receipt["jobSelection"];
  let healthRead:Receipt["healthRead"];
  let releaseSample:ReleaseSample|undefined;
  let qualified:ReturnType<typeof scopeReleaseWrite>;
  let groupRead:ReturnType<typeof readScheduledGroup>;
  const record = (status: "ok" | "error" | "denied", result: ToolExecution, error?: string) => {
    if(context.contract) {
      const edited=status==="ok"&&qualified&&(name!=="write_file"||result.fileEvidence?.created)?qualified.proof:undefined;
      if(edited)result.content=[...result.content,{type:"text",text:"\n已按第 "+edited.source+" 次操作的发版样本限定 "+edited.changes+" 处统计口径，数量未改。单页样本的窗口总数未核实，后续材料和答复请保持一致。"}];
      const output=result.content.map(b=>b.text).join("\n");
      const receipt:Receipt={tool:name,call:id,status,path:result.workspacePath,...result.fileEvidence,outputHash:digest(output)};
      if(edited)receipt.countEdit=edited;
      receipt.observedAt=nowIso();
      if(name==="amap_route"&&status!=="denied"&&context.drafts&&context.contract.id===context.runId){
        const contract=getContract(store,context.contract.id);
        if(contract&&contract.revision===context.contract.revision&&contract.taskId===context.taskId&&contract.runId===context.runId)
          receipt.routeBinding=routeBinding(contract.goal,args);
      }
      const diagnostic=versionError??toolDiagnostic(status,name,output);
      if(diagnostic){
        receipt.excerpt=diagnostic;
        receipt.parameters=evidenceParameters(name,safeArgs);
      }
      if(!groupRead && !receipt.path && status==="ok" && !/secret|credentials|login|token|password|config|cookie/i.test(name)){
        receipt.parameters=evidenceParameters(name,safeArgs);
        if(releaseSample)receipt.parameters={...receipt.parameters,...releaseSample};
        if((name==="pubmed_search"||name==="arxiv_search")&&typeof safeArgs.query==="string"&&
          safeArgs.query===args.query&&safeArgs.query.trim().length>=4&&safeArgs.query.length<=512){
          receipt.queryDigest=digest(safeArgs.query.trim());
        }
        const material=exportText?output+"\n\n导出字节核对\n"+exportText:output;
        if(exported)receipt.exported=exported;
        if(exported&&requested)receipt.requestedCopy=requested;
        if(officeWrite)receipt.officeWrite=officeWrite;
        if(officeSource&&output.length<=12000)receipt.officeSource=officeSource;
        if(officeMove)receipt.officeMove=officeMove;
        if(officeDownload)receipt.officeDownload=officeDownload;
        if(archiveTurn&&(officeWrite||officeSource||officeMove||exported||officeDownload||createdFolderId))receipt.archiveTurn=true;
        if(createdFolderId)receipt.createdFolderId=createdFolderId;
        if(archive)receipt.archive=archive;
        if(wechatPage)receipt.wechatPage=wechatPage;
        if(mailWindow)receipt.mailWindow=mailWindow;
        if(pageLimits?.length)receipt.pageLimits=pageLimits;
        if(healthRead)receipt.healthRead=healthRead;
        if(billTotals)result.billTotals=receipt.billTotals=billTotals;
        receipt.excerpt=material.slice(0,12000);
        receipt.clipped=material.length>12000;
        if(name==="arxiv_search"&&receipt.clipped)receipt.paperPrefix=paperPrefix(receipt,output);
        if(jobSelection&&!receipt.clipped)receipt.jobSelection=jobSelection;
        if(billTables&&!receipt.clipped)receipt.billTables=billTables;
      }
      if(groupRead&&status==="ok"){
        const {group,rows}=groupRead,ref=context.contract;
        store.db.transaction(()=>{
          rows.forEach((row,index)=>{
            const missing=row.text===undefined;
            appendEvidence(store,ref,"operation",{
              ...receipt,path:row.name,hash:row.hash,bytes:row.bytes,displayedChars:row.text?.length,
              status:missing?"error":"ok",complete:!missing,
              readGroup:{name:group,index:index+1,count:rows.length,...(missing?{missing:true}:{})},
            } satisfies Receipt);
          });
        });
        for(const row of rows)if(row.text!==undefined)retainRead(store,ref,row.name,row.text);
      }else appendEvidence(store,context.contract,"operation",receipt);
      if(status==="ok")result.observedAt=receipt.observedAt;
    }
    store.recordToolCall({
      id,
      runId: context.runId,
      taskId: context.taskId,
      monitorId: context.monitorId,
      name,
      args: safeArgs,
      status,
      error,
      outputChars: result.content.reduce((sum, block) => sum + block.text.length, 0),
      durationMs: Date.now() - started,
      createdAt: nowIso(),
    });
    if(status==="ok"&&mailSources&&context.contract){
      const anchor=routeBatch(context);
      if(anchor)rememberMail(anchor,context.contract,name,id,mailSources);
    }
    // Advance only after a real result has both a contract receipt and a
    // gateway audit entry. A failed call or an empty snapshot proves nothing.
    if(status==="ok"&&result.observedAt&&context.sourceScope?.order&&
      result.content.some(block=>block.text.trim())&&
      !(name==="webpage_snapshot"&&result.content[0].text.endsWith("（未提取到正文内容）")))
      context.sourceScope.order.observe(name,context.contract);
  };

  if (!context.allowedTools.includes(name)) {
    const result = text(`工具 ${name} 不在当前 Monitor 的 CapabilityBundle 中，调用被拒绝。`, true);
    record("denied", result, "not_in_capability_bundle");
    return result;
  }

  const service = context.plugins ?? pluginService(store);
  if(boundRepo&&!boundRepo.query){
    const result=text("搜索条件超出指定仓库或范围不明确。仅使用指定仓库和简单检索词。",true);
    record("denied",result,"repository_scope");
    return result;
  }
  if(context.sharedFormatting&&name==="sheets_conditional_format"&&
    (!service.isToolAvailable("sheets_format_range")||args.action!=="add"&&args.action!=="list")){
    const result=text("本工作台只允许在表格格式权限有效时添加和查看条件格式。",true);
    record("denied",result,"outside_shared_formatting");
    return result;
  }
  if(!inSourceScope(store,context,service,name,args)){
    const result=text("该调用超出本轮指定的来源或文件范围。请核对原始要求和当前插件配置。",true);
    record("denied",result,"outside_requested_source");
    return result;
  }
  if(context.sourceScope?.order&&(name==="write_file"||name==="read_file")&&
     (!context.contract||!context.sourceScope.order.available(name,context.contract,context.allowedTools))){
    const result=text("本轮没有可用的指定来源读取回执。请先成功读取该来源，再操作目标文件。",true);
    record("denied",result,"source_read_required");
    return result;
  }
  const owner = service.toolOwner(name);
  if(context.ledgerOffice&&!withinLedger(context.ledgerOffice,owner?.id,name,args)){
    const result=text("定时台账只允许操作指定文档和工作簿，不能强制解锁。请核对任务中的文件 ID。",true);
    record("denied",result,"outside_scheduled_ledger");
    return result;
  }
  if(context.newWorkbooks){
    const writing=needsWorkbook(owner?.id,name,service.findTool(name)?.tool.risk);
    const moving=name==="office_move_to_folder"&&args.app!=="docs"&&args.app!=="slides";
    const target=moving?args.itemId:args.id;
    if((writing||moving)&&(typeof target!=="string"||!context.newWorkbooks.has(target))){
      const result=text("此任务只能编辑、移动或导出本轮新建或导入的工作簿。请核对创建回执中的表格 id。",true);
      record("denied",result,"outside_new_workbooks");
      return result;
    }
  }
  if (owner && !service.enabled(owner.id)) {
    const result = text(`插件「${owner.name}」已停用，工具 ${name} 不可用。`, true);
    record("denied", result, "plugin_disabled");
    return result;
  }
  if (owner && !service.toolEnabled(owner.id, name)) {
    const result = text(`工具 ${name} 已在「${owner.name}」插件权限里关闭。`, true);
    record("denied", result, "tool_disabled");
    return result;
  }

  try {
    let result: ToolExecution;
    if(context.contract&&context.directOfficeSession&&!context.runId&&!context.taskId&&!context.monitorId&&
       !context.sourceScope&&!context.drafts&&owner&&BUILTIN_PLUGINS.includes(owner)&&hasReleaseClaim(name,args)){
      const c=getContract(store,context.contract.id);
      const read=officeReadTool(owner.id);
      if(c&&c.revision===context.contract.revision&&c.sessionId===context.directOfficeSession&&
         (name==="write_file"||read&&context.allowedTools.includes(read)&&service.isToolAvailable(read))){
        const ops=evidence(store,c).filter(e=>e.kind==="operation").map(e=>e.payload);
        const ledger:Receipt|undefined=ops.find(o=>o.countEdit&&o.tool==="write_file");
        let current=name==="write_file";
        if(!current&&ledger?.path&&context.allowedTools.includes("read_file")&&service.isToolAvailable("read_file")){
          try{
            const copy=readTextFile(resolveWorkspaceRoot(store,context.workspaceDir),ledger.path);
            current=!copy.truncated&&digest(copy.text)===ledger.hash;
          }catch{ /* No cross-artifact change without a matching current file. */ }
        }
        if(current)qualified=scopeReleaseWrite(c,ops,name,args);
        if(qualified&&name!=="write_file")args=qualified.args;
      }
    }
    if (!CORE_TOOL_NAMES.has(name)) {
      if (!owner) {
        result = text(`未知工具：${name}`, true);
      } else {
        const pluginContext=pluginToolContext(store,context,owner,service);
        if(name==="arxiv_search") pluginContext.isLive=context.paperLive;
        if(name==="github_search_code") pluginContext.codeRepository=boundRepo?.repo;
        if(name==="dingtalk_todos"&&BUILTIN_PLUGINS.includes(owner)&&context.contract){
          const c=getContract(store,context.contract.id);
          pluginContext.needTodoOwners=!!c&&c.revision===context.contract.revision&&
            /按(?:负责人|执行人)|依(?:据)?执行人|列出(?:负责人|执行人)/.test(c.goal)&&!/不要(?:查|读)|不查详情/.test(c.goal);
        }
        if(context.onStructuredRead&&BUILTIN_PLUGINS.includes(owner))pluginContext.onStructuredRead=context.onStructuredRead;
        if(context.onObservation&&BUILTIN_PLUGINS.includes(owner))pluginContext.onObservation=context.onObservation;
        if(name==="ashare_quote"&&context.contract){
          const current=getContract(store,context.contract.id);
          if(current?.revision===context.contract.revision&&/腾讯|tencent/i.test(current.goal)&&
            /仅(?:限|使用|用)|只(?:能|使用|用)|(?:禁止|不要|不允许|不得|不可).{0,12}(?:切换|转用|备用|备选|备源|回退)/.test(current.goal))
            pluginContext.tencentOnly=true;
        }
        if(context.ledgerOffice && owner.id==="office_docs" && name==="docs_search")
          pluginContext.searchDocumentId=context.ledgerOffice.docId;
        // A title, a response string or an ID supplied by a worker cannot
        // establish ownership. Bind only a successful built-in creation.
        let createdWorkbook:string|undefined;
        if(context.newWorkbooks&&BUILTIN_PLUGINS.includes(owner)&&
          (name==="sheets_create"||name==="sheets_import"||name==="office_import_workbench"))
          pluginContext.onWorkbookCreated=id=>{createdWorkbook=id;};
        if(name==="webpage_snapshot"&&BUILTIN_PLUGINS.includes(owner))
          pluginContext.onPageLimits=limits=>{pageLimits=limits;};
        const directOffice=context.contract&&context.directOfficeSession&&!context.runId&&!context.taskId&&
          !context.monitorId&&!context.sourceScope&&!context.drafts&&owner.id.startsWith("office_")&&
          BUILTIN_PLUGINS.includes(owner);
        // Only built-in results can signal a target. In particular, a title,
        // an echoed query or error text containing an ID is not a hit.
        const workerOffice=context.taskId&&context.runId&&!context.monitorId&&!context.sourceScope&&
          owner.id.startsWith("office_")&&BUILTIN_PLUGINS.includes(owner);
        const found=(directOffice||workerOffice)&&context.officeTargets?new Set<OfficeApp>():undefined;
        if(found)pluginContext.onOfficeTarget=app=>{found.add(app);};
        if(directOffice&&context.contract){
          const c=getContract(store,context.contract.id);
          if(c&&c.revision===context.contract.revision&&c.sessionId===context.directOfficeSession&&!c.runId&&
             !c.taskId&&!c.parentId&&c.mode!=="resident"){
            if(name==="office_create_folder")pluginContext.onFolderCreated=folderId=>{createdFolderId=folderId;};
            archiveTurn=!!archiveRequest(c.goal);
            if(archiveTurn&&(name==="docs_read"||name==="sheets_read_range"))pluginContext.onOfficeInput=read=>{
              try{
                officeSource=captureSource(store,c.goal,name==="docs_read"?"office_docs":"office_sheets",read);
              }catch{ /* No optional archive evidence on an unreadable source. */ }
            };
          }
        }
        if(context.contract&&context.directOfficeSession&&!context.runId&&!context.taskId&&!context.monitorId&&
          !context.sourceScope&&owner.id.startsWith("office_")&&name.endsWith("_export")&&BUILTIN_PLUGINS.includes(owner)){
          const save=requestedCopy(store,context.contract,context.directOfficeSession,name,args,
            tool=>context.allowedTools.includes(tool)&&service.isToolAvailable(tool),archiveTurn);
          if(save)pluginContext.saveRequestedCopy=(item,revision,bytes)=>{
            const copy=save(item,revision,bytes);
            requested=copy.reused?"reused":"created";
            versionedCopy=copy.versioned;
            return copy;
          };
        }
        const bill=context.sourceScope?.bill;
        if(context.contract&&bill?.id===owner.id&&bill.expenses&&args.month===bill.expenses.month&&
          name===bill.prefix+"_summary"&&BUILTIN_PLUGINS.includes(owner))
          pluginContext.onBillTotals=(totals,tables)=>{billTotals=totals;billTables=tables;};
        if(context.limitedOffice&&owner.id==="office_core"){
          const current=context.allowedTools.filter(n=>service.isToolAvailable(n));
          pluginContext.officeApps=grantedApps(current);
          pluginContext.officeImports=pluginContext.officeApps.filter(a=>a!=="slides"&&current.includes(a+"_create"));
        }
        if(context.contract&&owner.id==="wechat"&&name==="wechat_recent")
          pluginContext.onWechatPage=page=>{wechatPage=page;};
        if(context.contract&&owner.id==="calendar"&&(name==="calendar_search"||name==="calendar_upcoming")){
          const c=getContract(store,context.contract.id);
          if(c?.revision===context.contract.revision)
            pluginContext.calendarNameMatch=name=>c.goal.normalize("NFC").includes(name);
        }
        if(context.contract&&owner.id==="mail_archive"&&name==="mail_recent")
          pluginContext.onMailWindow=rows=>{mailWindow=rows;};
        if(context.contract&&!context.sourceScope&&owner.id==="mail_archive"&&BUILTIN_PLUGINS.includes(owner)&&
          (name==="mail_recent"||name==="mail_search")&&context.allowedTools.includes("read_file"))
          pluginContext.onMailSources=rows=>{mailSources=rows;};
        if(context.contract&&owner.id==="jobs_feed"&&name==="jobs_resume_match"&&
          pluginContext.jobRanking&&BUILTIN_PLUGINS.includes(owner))
          pluginContext.onJobSelection=selection=>{jobSelection=selection;};
        if(context.contract&&owner.id==="apple_health"&&name==="health_metrics"&&
          pluginContext.healthRequest&&BUILTIN_PLUGINS.includes(owner))
          pluginContext.onHealthRead=info=>{healthRead=info;};
        if(context.contract&&owner.id==="github"&&name==="github_repo_releases"){
          const c=getContract(store,context.contract.id);
          if(c?.revision===context.contract.revision){
            pluginContext.githubReleases=releaseRequest(c.goal);
            pluginContext.releaseMetadataOnly=!!context.onObservation&&/最新.{0,6}正式/.test(c.goal)&&
              /tag|标签/i.test(c.goal)&&/发布时间/.test(c.goal)&&/链接/.test(c.goal)&&
              !/变更|更新内容|发布说明|详情|摘要|解读|亮点|要点|改进|修复|性能|功能|changelog|release notes/i.test(c.goal);
            pluginContext.onReleaseSample=sample=>{releaseSample=sample;};
          }
        }
        if(context.contract&&((owner.id==="office_sheets"&&name==="sheets_export")||(owner.id==="office_slides"&&name==="slides_export"))){
          pluginContext.onOfficeExport=(docId,revision,format,buffer,file)=>{
            if(file)exported={docId,revision,path:file,hash:digest(buffer),bytes:buffer.length,textExtracted:false};
            else if(archiveTurn)officeDownload={docId,revision,format,hash:digest(buffer),bytes:buffer.length};
            const read=format==="xlsx"?"sheets_read_range":"slides_get_deck";
            if(!context.allowedTools.includes(read)||!service.isToolAvailable(read)||buffer.length>DOC_EXTRACT_MAX_BYTES||
               (exported&&!matchesExport(store,exported)))return;
            try{
              const facts=exportFacts(format,buffer);
              exportText=JSON.stringify({docId,revision,format,hash:digest(buffer),bytes:buffer.length,
                scope:file?"已保存副本":"本次生成的下载内容，未保存本地副本",...facts});
              if(exported&&"sheets" in facts){
                const count=facts.sheets.reduce((sum,s)=>sum+(s.mismatches??0),0);
                if(count)exported.formulaMismatches=count;
              }
              if(exported)exported.textExtracted=true;
            }catch{ /* Never substitute the requested values for an unreadable export. */ }
          };
        }
        if(context.contract&&owner.id==="office_docs"&&name==="docs_export"){
          pluginContext.onDocumentExport=(docId,revision,file,buffer)=>{
            exported={docId,revision,path:file,hash:digest(buffer),bytes:buffer.length,textExtracted:false};
            if(!context.allowedTools.includes("docs_read")||!service.isToolAvailable("docs_read")||!matchesExport(store,exported))return;
            try{
              exportText=extractDocumentTextFromBuffer(buffer,path.extname(file));
              exported.textExtracted=!!exportText;
            }catch{ /* The binary receipt is still valid. Do not infer document content. */ }
          };
        }
        const execute=()=>service.executeTool(name,pluginContext,args);
        const read=context.contract&&!context.sourceScope&&BUILTIN_PLUGINS.includes(owner)
          ?officeReadTool(owner.id):undefined;
        const writes:OfficeWrite[]=[];
        const executed: ToolExecutionResult = read&&context.allowedTools.includes(read)&&service.isToolAvailable(read)
          ?await observeOfficeWrites((db,entry)=>{
            if(entry.table===owner.id&&db===officeDb(store))writes.push(entry);
          },execute)
          :await execute();
        if(createdWorkbook&&!executed.isError)context.newWorkbooks?.add(createdWorkbook);
        if(found&&!executed.isError){
          if(["docs_create","docs_import_docx","docs_read"].includes(name))found.add("docs");
          if(["sheets_create","sheets_import","sheets_get_workbook","sheets_read_range"].includes(name))found.add("sheets");
          if(["slides_create","slides_import_pptx","slides_get_deck"].includes(name))found.add("slides");
          for(const app of found)context.officeTargets?.add(app);
        }
        if(read&&writes.length===1&&!executed.isError&&service.isToolAvailable(read))officeWrite=writes[0];
        result = { content: executed.content, isError: Boolean(executed.isError) };
        if(directOffice&&context.contract&&officeWrite&&!result.isError&&
           (name==="docs_create"||name==="sheets_write_range"&&Array.isArray(args.values)&&
            Array.isArray(args.values[0])&&args.values[0].some((v:unknown)=>typeof v==="string"&&/^(检查项|检查项目|核对项|验收项)$/.test(v)))&&
           ["docs_read","sheets_read_range"].every(n=>context.allowedTools.includes(n)&&service.isToolAvailable(n))){
          try{
            const c=getContract(store,context.contract.id);
            if(c&&c.revision===context.contract.revision&&c.sessionId===context.directOfficeSession&&
               !c.parentId&&!c.runId&&!c.taskId&&c.mode==="complex"&&/清单/.test(c.goal)&&/导出/.test(c.goal)){
              const prior=evidence(store,c).filter(e=>e.kind==="operation").map(e=>e.payload as Receipt);
              const note=checklistFeedback(store,[...prior,{tool:name,call:id,status:"ok",officeWrite,outputHash:""}],officeWrite);
              if(note)result.content=[...result.content,{type:"text",text:"\n"+note}];
            }
          }catch{ /* An optional diagnostic must not turn a committed operation into an error. */ }
        }
        if(!result.isError&&archiveTurn&&context.contract&&context.directOfficeSession&&
          (exported||name==="office_move_to_folder")){
          if(name==="office_move_to_folder"&&typeof args.itemId==="string"&&typeof args.folderId==="string"&&
            /^(?:doc|shtdoc)_[a-f0-9]{16}$/.test(args.itemId)&&/^fld_[a-f0-9]{16}$/.test(args.folderId))
            officeMove={id:args.itemId,folderId:args.folderId};
          try{
            const saved=archiveExport(store,context.contract,context.directOfficeSession,name,args,exported,
              tool=>context.allowedTools.includes(tool)&&service.isToolAvailable(tool));
            if(saved){
              archive=saved.proof;
              result.content=[...result.content,{type:"text",text:"\n"+saved.notice}];
            }
          }catch{
            // The primary tool has already committed. Retrying it could create a duplicate.
            result.content=[...result.content,{type:"text",text:"\n云空间导出副本未能核实，请单独检查，勿重复创建原件。"}];
          }
        }
        if(!result.isError&&exported&&(versionedCopy||
          typeof args.filename==="string"&&path.basename(exported.path)!==args.filename)){
          result.content=[...result.content,{type:"text",text:"\n同名文件已保留。本次导出版本 "+exported.revision+"，请使用实际路径 "+exported.path+"，不要把旧文件当作最新版。"}];
        }
      }
      record(result.isError ? "error" : "ok", result, result.isError ? "tool_error" : undefined);
      return result;
    }

    switch (name) {
      case "web_fetch":
        result = await runWebFetch(args,context.contract?getContract(store,context.contract.id)?.goal:undefined,
          limits=>{pageLimits=limits;});
        break;
      case "read_file":
        if(Object.hasOwn(args,"group")){
          groupRead=readScheduledGroup(store,context,args);
          if(!groupRead){
            const denied=text("本次任务没有授权该文件组。请核对任务、路径和计划权限。",true);
            record("denied",denied,"outside_scheduled_reads");
            return denied;
          }
          result=groupRead.result;
        }else result = runReadFile(store, context, args, service);
        break;
      case "list_files":
        result = runListFiles(store, context, args);
        break;
      case "write_file":
        result = runWriteFile(store, context, args,qualified?.args.content as string|undefined);
        break;
      case "remember":
        result = runRemember(store, context, args);
        break;
      case "notify_user":
        result = runNotify(store, context, args);
        break;
      case "feishu_list_chats":
      case "feishu_read_messages":
      case "feishu_send_message":
      case "feishu_doc":
      case "feishu_bitable":
      case "feishu_sheet":
        result = await runFeishuTool(context.feishu, name, feishuReadDefaults(name,args,service.config("feishu")), context.onObservation,context.onStructuredRead);
        break;
      default:
        result = text(`未知工具：${name}`, true);
        break;
    }
    record(result.isError ? "error" : "ok", result, result.isError ? "tool_error" : undefined);
    return result;
  } catch (error) {
    // Native fs errors include the absolute host path. FileAccessError
    // messages for expected failures have already been handled below.
    if(error instanceof DirectHttpError&&name==="web_fetch"&&context.contract&&
       typeof args.url==="string"&&args.url===safeArgs.url){
      const c=getContract(store,context.contract.id);
      if(c&&c.revision===context.contract.revision)versionError=releaseFailure(c.goal,args.url,error.status);
    }
    const message =
      ["read_file", "list_files", "write_file"].includes(name)
      ? `工作区文件操作失败（${(error as NodeJS.ErrnoException)?.code ?? "IO"}）`
      : error instanceof Error ? error.message : String(error);
    const result = text(`工具执行失败：${message}`, true);
    record("error", result, message);
    return result;
  }
}

// Include link destinations only for tasks that need to preserve them. Never
// fetch an embedded link, or pass through local, signed or login URLs.
export function publicPageLinks(html:string,page:string){
  const body=html.replace(/<!--[\s\S]*?-->|<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi," ");
  const content=body.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2]??body;
  const lines=new Set<string>();
  let remaining=3400;
  for(const match of content.matchAll(/<a\b([^>]{1,2500})>([\s\S]{1,1000}?)<\/a\s*>/gi)){
    const attr=match[1].match(/(?:^|\s)href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>]+))/i);
    if(!attr)continue;
    const href=(attr[1]??attr[2]??attr[3]).replace(/&amp;/gi,"&").trim();
    if(!href||href.startsWith("#")||href.length>750||/[\u0000-\u0020]/.test(href))continue;
    try{
      const url=assertPublicUrlSyntax(new URL(href,page).href);
      if(url.username||url.password||url.hash||/login|signin|oauth|password|private-|token|signature|credential/i.test(url.pathname))continue;
      if([...url.searchParams.keys()].some(k=>!/^(?:id|v|lang|hl|page|ref|utm_(?:source|medium|campaign))$/i.test(k)))continue;
      const title=stripHtml(match[2]).slice(0,140);
      if(!title)continue;
      const line=title+" → "+url.href;
      if(lines.has(line))continue;
      if(line.length+1>remaining||lines.size>=30){lines.add(linkCut);break;}
      lines.add(line);remaining-=line.length+1;
    }catch{ /* Unusable URL. */ }
  }
  return [...lines].join("\n");
}

async function runWebFetch(args:Record<string,unknown>,goal="",onLimits?:(limits:PageLimit[])=>void):Promise<ToolExecution>{
  const url = String(args.url ?? "").trim();
  if (!url) return text("缺少 url", true);
  const { text: body, finalUrl } = await safeFetchText(url);
  const feed=/\b(?:RSS|Atom)\b|订阅源/i.test(goal)?feedPreview(body):undefined;
  if(feed)return text("URL: "+finalUrl+"\n\n"+feed);
  const page = stripHtml(body,/翻译|译文|页首|文档号|元数据|文档状态|页面开头/.test(goal));
  if (!page) return text("(empty page)", true);
  const links=/(?:保留|提取|列出|还原)[^\n；。]{0,26}(?:原网址|链接|URL)/i.test(goal)?publicPageLinks(body,finalUrl):"";
  const plain=articleSource(body,page,goal,links)??page;
  const readable=plain.slice(0,8000);
  const limits:PageLimit[]=[];
  // A scoped main region still omits page text. Keep the same coverage
  // warning for the reviewer and repairer even when its last line fits.
  if(page.length>8000)limits.push("text");
  if(links.endsWith(linkCut))limits.push("links");
  onLimits?.(limits);
  return text("URL: "+finalUrl+"\n\n"+readable+(plain.length>8000?"\n"+textCut:"")+
    (links?"\n"+linkHeading+"\n"+links:""));
}

function readScheduledGroup(store:Store,context:ToolContext,args:Record<string,unknown>):{
  group:"inputs"|"previous";rows:ReturnType<RunDrafts["readGroup"]>;result:ToolExecution
}|undefined{
  const group=args.group;
  if((group!=="inputs"&&group!=="previous")||Object.keys(args).length!==1||context.sourceScope||
     !context.drafts||context.monitorId||!context.taskId||!context.runId||context.contract?.id!==context.runId)return;
  const contract=getContract(store,context.runId);
  const task=store.getTask(context.taskId);
  const schedule=task?.scheduleId?store.getSchedule(task.scheduleId):undefined;
  if(!contract||contract.revision!==context.contract.revision||!task||!schedule||
    task.runId!==context.runId||task.status!=="running")return;
  const paths=currentScheduledReads(contract,task,schedule)?.[group];
  if(!paths)return;
  const root=resolveWorkspaceRoot(store,context.workspaceDir);
  if(root!==resolveWorkspaceRoot(store,task.workspaceDir))return;
  context.drafts.assertOwner(root,context.runId);
  try{
    const rows=context.drafts.readGroup(root,paths);
    // One block per file keeps the original body intact. Headers come from
    // the server. Evidence uses the rows above, never a parse of these blocks.
    const result:ToolExecution={isError:false,content:rows.map(row=>({
      type:"text",text:"文件 "+row.name+(row.text===undefined?"（不存在）":"（"+row.bytes+"B）\n"+row.text),
    }))};
    return {group,rows,result};
  }catch(error){
    if(error instanceof FileAccessError)return {group,rows:[],
      result:text("无法整组读取："+error.message,true)};
    throw error;
  }
}

function runReadFile(store: Store, context: ToolContext, args: Record<string, unknown>,service:PluginService): ToolExecution {
  try {
    const root = resolveWorkspaceRoot(store, context.workspaceDir);
    context.drafts?.assertOwner(root,context.runId);
    const file = context.drafts?.read(root,String(args.path??"")) ?? readTextFile(root, String(args.path ?? ""));
    const hash=digest(file.text);
    const contract=context.drafts&&context.contract&&context.contract.id===context.runId&&
      !file.truncated&&file.text.length>12_000&&!/\.(?:docx|pdf)$/i.test(file.path)
      ?getContract(store,context.contract.id):undefined;
    const required=contract&&contract.runId===context.runId&&contract.revision===context.contract?.revision&&
      contract.inputs.includes(file.path);
    const extension=required?context.drafts?.extendInput(file.path,hash,file.text.length):undefined;
    const ledger=required&&dedupeLedgers(contract.goal).includes(file.path);
    const prior=ledger?context.drafts?.appendBase(file.path):undefined;
    const offset=prior&&contract?retainedPrefixLength(store,contract,file.path,prior,file.text):undefined;
    // After a complete read of an identical version, show the newest rows
    // instead of the same first page. Keep the UTF-16 boundary intact.
    const tail=file.text.length-1024;
    const repeat=ledger&&extension==="repeat";
    const displayedFrom=repeat?tail+(/[\uDC00-\uDFFF]/.test(file.text.charAt(tail))?1:0):
      offset&&file.text.length-offset<=12_000?offset:undefined;
    const shown=displayedFrom?file.text.slice(displayedFrom):extension==="full"?file.text:file.text.slice(0,12_000);
    const complete=!file.truncated&&shown.length===file.text.length;
    if(context.contract&&complete)retainRead(store,context.contract,file.path,file.text);
    const body=repeat?"（本次只显示末尾。该版本此前已完整返回，内容未改变。）\n"+shown:
      displayedFrom?"（仅回读本轮追加部分。原文与先前完整读取的版本逐字一致，未再次显示。）\n"+shown:
      shown.length===file.text.length?shown:shown+(extension==="repeat"?
      "\n…（本次已截断。该版本此前已完整返回，请对照之前的全文。）":"\n…（已截断）");
    return {
      ...text(`工作区文件：${file.path}（${file.bytes} 字节${file.truncated ? "，已按大小截断" : ""}）\n\n${body}`),
      workspacePath: file.path,
      fileEvidence:{bytes:file.bytes,hash,complete,displayedChars:shown.length,
        ...(displayedFrom?{displayedFrom}:{}),
        ...(extension==="repeat"?{previouslyReturned:true}:{}),
        ...("staged" in file&&file.staged?{staged:true}:{})},
    };
  } catch (error) {
    if(error instanceof UnsupportedMailFile&&context.contract&&!context.sourceScope){
      const anchor=routeBatch(context);
      const hint=anchor&&priorMail(store,anchor,context.contract,service,context.allowedTools,error.target);
      if(hint)return text(hint,true);
    }
    if (error instanceof FileAccessError) return text(`无法读取：${error.message}`, true);
    throw error;
  }
}

function checkPairGrant(store:Store,ctx:ToolContext,c:NonNullable<ReturnType<typeof getContract>>,root:string,listing=false){
  const task=ctx.taskId?store.getTask(ctx.taskId):undefined;
  const schedule=task?.scheduleId?store.getSchedule(task.scheduleId):undefined;
  if(ctx.sourceScope||ctx.monitorId||!task||!schedule||task.status!=="running"||task.runId!==ctx.runId||
    c.runId!==ctx.runId||c.revision!==ctx.contract?.revision||root!==resolveWorkspaceRoot(store,task.workspaceDir)||
    !currentScheduledTask(c,task,schedule,"write_file")||!ctx.allowedTools.includes("write_file")||
    listing&&!currentScheduledTask(c,task,schedule,"list_files"))
    throw new FileAccessError("本次成对交付的工作区或授权已改变，请重新核对。");
}

function runListFiles(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  try {
    const root = resolveWorkspaceRoot(store, context.workspaceDir);
    context.drafts?.assertOwner(root,context.runId);
    const listing = context.drafts?.list(root,String(args.path??".")) ?? listFiles(root, String(args.path ?? "."));
    const output=context.sourceScope?.workspaceInput??(context.sourceScope?.report&&context.sourceScope.output);
    if(output){
      const match=listing.entries.find(e=>e.isDir?output.startsWith(e.path+"/"):e.path===output);
      return text(match?"仅展示目标路径 "+match.path:"仅核对目标路径，当前目录列表未显示匹配项。");
    }
    if (!listing.entries.length) return text(`工作区目录 ${listing.dir} 当前为空。`);
    const lines = listing.entries.map(
      (entry) => `${entry.isDir ? "[目录]" : `${entry.bytes}B`}\t${entry.path}`,
    );
    const result=text(`工作区目录：${listing.dir}\n\n${lines.join("\n")}${listing.truncated ? "\n（只显示前 60 项）" : ""}`);
    const contract=context.drafts&&context.contract&&context.contract.id===context.runId?
      getContract(store,context.contract.id):undefined;
    const policy=contract&&versionPolicy(contract);
    if(context.drafts&&contract&&contract.runId===context.runId&&contract.revision===context.contract?.revision&&policy){
      if(policy==="pair"){
        if(context.drafts.size||listing.dir!==contract.outputs[0].slice(0,contract.outputs[0].lastIndexOf("/")))return result;
        context.drafts.invalidateOutputPair();
        checkPairGrant(store,context,contract,root,true);
        const pair=nextOutputPair(contract,listing);
        if(pair){
          context.drafts.pinOutputPair(root,pair.paths,pair.prior);
          result.content.push({type:"text",text:"本次请分别新建并汇报 "+pair.paths.join("、")+"。旧稿保留，不可代交。"});
        }else{
          result.content.push({type:"text",text:"目录不完整、同名历史版本不成对或编号不明确，请保留原件并说明冲突。"});
          return result;
        }
      }
      if(!listing.truncated)result.fileEvidence={listedPathHashes:listing.entries
        .filter(e=>!e.isDir&&!context.drafts!.staged(e.path)).map(e=>digest(e.path))};
    }
    return result;
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法列出：${error.message}`, true);
    throw error;
  }
}

function runWriteFile(store: Store, context: ToolContext, args: Record<string, unknown>,firstDraft?:string): ToolExecution {
  try {
    const root = resolveWorkspaceRoot(store, context.workspaceDir);
    const mode = args.mode === "append" ? "append" : "overwrite";
    if(context.drafts){
      context.drafts.assertOwner(root,context.runId);
      if(!context.contract || context.contract.id!==context.runId)throw new FileAccessError("缺少对应的任务契约");
      const path=String(args.path??""),requested=String(args.content??"");
      const active=getContract(store,context.contract.id);
      if(active&&versionPolicy(active)==="pair"){
        checkPairGrant(store,context,active,root);
        context.drafts.requireOutputPair(root,active.outputs,path,mode);
      }
      const pr=mode==="append"&&context.monitorId&&context.taskUrl&&path.endsWith(".md")&&requested.includes("任何发布版本");
      const contract=pr||mode==="append"&&path.endsWith(".jsonl")&&/"(?:observed|fetched)_at"/.test(requested)
        ?active:undefined;
      const valid=contract&&contract.revision===context.contract.revision&&contract.taskId===context.taskId&&
        contract.runId===context.runId&&context.drafts.unchanged()
        ?evidence(store,contract):undefined;
      const hub=valid&&contract&&!pr&&!context.monitorId&&contract.goal.includes("hf_search_models");
      const audit=hub?hubAudit(contract,valid,root,context.drafts,path,requested):undefined;
      const timing=valid&&contract&&!pr?appendObservation(contract,valid,path,audit?.content??requested,context.monitorId):undefined;
      const scoped=valid&&contract&&pr?scopePull(contract,valid,path,requested,context.monitorId!,context.taskUrl!,
        ()=>readTextFile(root,path)):undefined;
      const content=timing?.content??audit?.content??scoped?.content??requested;
      const file=context.drafts.write(root,path,content,mode);
      const snapshot=hub?hubHint(contract,valid,root,context.drafts,file):undefined;
      const hint=audit?.hint??snapshot?.text;
      return {
        ...text(`已暂存${mode==="append"?"追加后的":""}草稿 ${file.path}（共 ${file.bytes} 字节）。核验通过后才发布。请勿重复写入。`+(timing?"\n"+timing.hint:scoped?"\n已按本次证据调整台账判定，请核对暂存内容。PR 状态不能证明收录版本。":"")+(hint?"\n"+hint:"")),
        workspacePath:file.path,
        fileEvidence:{staged:true,bytes:file.bytes,hash:file.hash,complete:true,created:file.created,writeMode:mode,
          ...(audit?{hubAudit:audit.proof}:{}),
          ...(snapshot?{hubBase:snapshot.priorHash}:hub?{hubRowBytes:Buffer.byteLength(content)}:{}),
          ...(timing?{appendClock:timing.proof}:scoped?{pullClaim:scoped.proof}:{})},
      };
    }
    const contract=mode==="overwrite"&&context.contract&&!context.runId&&/\.md$/i.test(String(args.path??""))
      ?getContract(store,context.contract.id):undefined;
    const written = writeTextFile(root, String(args.path ?? ""), String(args.content ?? ""), mode,firstDraft);
    const actual=written.created&&firstDraft!==undefined?firstDraft:String(args.content??"");
    const feedback=contract&&!contract.runId&&contract.revision===context.contract?.revision
      ?lengthFeedback(contract,written.path,actual):"";
    let hash: string|undefined;
    if(mode==="overwrite")hash=digest(actual);
    else {
      try { const latest=readTextFile(root,written.path); if(!latest.truncated) hash=digest(latest.text); }
      catch { /* A completed append without a readable version cannot prove its content. */ }
    }
    return {
      ...text(`已${mode === "append" ? "追加写入" : "写入"}工作区文件：${written.path}（当前 ${written.bytes} 字节）`+feedback),
      workspacePath: written.path,
      fileEvidence:{bytes:written.bytes,hash,complete:!!hash,created:written.created,writeMode:written.mode},
    };
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法写入：${error.message}`, true);
    throw error;
  }
}

const PROFILE_DIMENSIONS = new Set(["identity", "goals", "interests", "output", "boundaries"]);

/**
 * Let an unattended run persist a durable fact. Without this the memory layer
 * only learns while the user is chatting; a week of background work taught it
 * nothing.
 */
function runRemember(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  const dimension = String(args.dimension ?? "").trim();
  const content = String(args.content ?? "").trim();
  if (!PROFILE_DIMENSIONS.has(dimension)) {
    return text("dimension 必须是 identity / goals / interests / output / boundaries。", true);
  }
  if (!content) return text("缺少 content", true);
  if (content.length > 300) {
    return text("一条记忆最多 300 字，请精简后再写入。", true);
  }
  const dim = dimension as ProfileDimension;
  const result = appendProfileEntryDetailed(store, dim, content);
  try {
    if (result.outcome === "superseded" && result.matched?.text) {
      syncProfileDiffToMemoryRsi(
        store,
        [{ dimension: dim, text: result.matched.text }],
        [],
      );
    }
    recordMemoryItem(store, {
      content,
      dimension: dim,
      layer: "semantic",
      monitorId: context.monitorId,
      taskId: context.taskId,
      provenanceTags: ["origin:worker_remember"],
      sourceKind: result.outcome === "superseded" ? "user_correction" : "observation",
      contradicts: result.outcome === "superseded",
      confidence: result.outcome === "superseded" ? 0.9 : 0.78,
    });
  } catch {
    // Keep USER.md write authoritative even if RSI auxiliary store rejects edge input
  }
  if (result.outcome === "duplicate") {
    return text(`画像里已有接近的记录（${result.matched?.text ?? ""}），没有重复写入。`);
  }
  if (result.outcome === "superseded") {
    return text(`已用新说法替换旧记录（原记录：${result.matched?.text ?? ""}）。`);
  }
  return text(`已记入「${dimension}」。`);
}

function runNotify(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  const title = String(args.title ?? "").trim().slice(0, 200);
  const body = String(args.body ?? "").trim().slice(0, 4_000);
  if (!title || !body) return text("需要 title 和 body", true);
  const task=context.taskId?store.getTask(context.taskId):undefined;
  const monitorId=task?.monitorId??context.monitorId;
  const monitor=monitorId?store.getMonitor(monitorId):undefined;
  const schedule=task?.scheduleId?store.getSchedule(task.scheduleId):undefined;
  if((task?.monitorId&&!monitor)||(task?.scheduleId&&!schedule))return text("原自动化已不存在，通知未排队",true);
  if(monitor?.provenanceTags?.some(t=>t.startsWith("local-notice:"))&&!currentMonitorNotice(monitor))
    return text("监控配置已变更，本地通知未排队",true);
  // This tool can only notify locally for a schedule. Inherit approval without
  // adding any remote destinations. recordTaskResult owns scheduled delivery.
  const output = monitor?.output;
  const channel = output?.channel ?? "local";
  const target =
    channel === "feishu" ? output?.chatId : channel === "webhook" ? output?.webhookUrl : undefined;
  const requiresApproval = output?.notify === "approval" || schedule?.output?.notify==="approval";
  const record = notifyNow(store, {
    title,
    body,
    taskId: context.taskId,
    monitorId,
    channel,
    target,
    requiresApproval,
  });
  if(context.contract)appendEvidence(store,context.contract,"action",{
    tool:"notify_user",id:record.id,title:record.title,body:record.body,channel:record.channel,
    ...(!context.taskId&&!context.runId&&!monitorId&&context.workspaceDir&&record.channel==="local"&&
      !store.getSettings().demoMode?{chatWorkspace:digest(context.workspaceDir)}:{}),
    status:record.status,requiresApproval:record.requiresApproval,
    clipped:record.title!==String(args.title).trim()||record.body!==String(args.body).trim(),
  });
  return text(
    requiresApproval
      ? `已排入通知队列（${record.id}），等待人工审批后发送给用户。`
      : `已排入通知队列（${record.id}），下次投递会发给用户。`,
  );
}
