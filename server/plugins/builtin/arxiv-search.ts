import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { stripHtml } from "../../net.js";
import { PaperQueue, paperPageNotice, submittedRange } from "../../scholar-requests.js";
import { USER_AGENT } from "../../version.js";
import { fetchWithSafeRedirects, readBoundedResponseText } from "../http-kit.js";
import type { PluginToolContext, ToolExecutionResult } from "../types.js";

function text(body:string, isError=false):ToolExecutionResult {
  return {content:[{type:"text",text:body}],isError};
}

export function normalizeArxivId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^[0-9]{4}\.[0-9]{4,5}(v\d+)?$/i.test(trimmed)) return trimmed;
  return trimmed.match(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/i)?.[1];
}

function xmlText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(xmlText).filter(Boolean).join(" ");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof record["#text"] === "string") parts.push(record["#text"]);
    if (typeof record["#cdata"] === "string") parts.push(record["#cdata"]);
    for (const [key, nested] of Object.entries(record)) {
      if (key === "#text" || key === "#cdata" || key.startsWith("@_")) continue;
      const textPart = xmlText(nested);
      if (textPart) parts.push(textPart);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }
  return "";
}

export function buildArxivSearchQuery(query: string): string {
  const clean = query.trim();
  if (/(?:^|[\s(])(?:all|ti|au|abs|co|jr|cat|rn|id|submittedDate):/i.test(clean)) return clean;
  return `all:${clean}`;
}

const requestedPaper=(query:string)=>/^(?:(?:arxiv|id):\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(query)?.[1]?.toLowerCase();

export function formatArxivSearchXml(xml: string,query="",cache?:(id:string,abstract:string)=>void,requestedLimit?:number): string {
  const parser = new XMLParser({ ignoreAttributes: false, trimValues: true, parseTagValue: false });
  const parsed = parser.parse(xml) as { feed?: { entry?: unknown } };
  const raw = parsed?.feed?.entry;
  const feed = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Array<Record<string, unknown>>;
  if (!feed.length) return "没有找到相关论文。";
  const exact=requestedPaper(query);
  if(exact){
    const found=normalizeArxivId(xmlText(feed[0].id))?.toLowerCase();
    if(feed.length!==1||!found||(exact!==found&&exact!==found.replace(/v\d+$/,"")))
      throw Error("arXiv 返回编号与请求不符，未使用该条记录");
  }
  const includes=submittedRange(query);
  const entries=includes?feed.filter(entry=>includes(xmlText(entry.published))):feed;
  if(!entries.length)return "当页没有符合提交日期范围的论文。来源返回的 "+feed.length+" 条记录均越界或缺少日期，不能作为入选证据。";
  const lines = entries.map((entry) => {
    const rawAuthors = Array.isArray(entry.author) ? entry.author : entry.author ? [entry.author] : [];
    const authors = rawAuthors
      .map((item) => xmlText((item as Record<string, unknown>)?.name).trim())
      .filter(Boolean)
      .slice(0, 4)
      .join(", ");
    const title = stripHtml(xmlText(entry.title)).replace(/\s+/g, " ").trim();
    const id = xmlText(entry.id).trim();
    const published = xmlText(entry.published).trim();
    const full = stripHtml(xmlText(entry.summary)).replace(/\s+/g, " ").trim();
    const limit=Math.min(6000,Math.max(280,Math.floor(9000/entries.length)-70));
    const abstract=(n:number)=>full.length>n?full.slice(0,n)+"… [摘要截断]":full;
    const categories=(Array.isArray(entry.category)?entry.category:[entry.category])
      .map(c=>(c as Record<string,unknown>|undefined)?.["@_term"]).filter(c=>typeof c==="string");
    const render=(n:number)=>[
      title,
      id,
      published ? `published ${published.slice(0, 10)}` : "",
      authors ? "authors "+authors+(rawAuthors.length>4?" 等（仅列前四位）":"") : "",
      categories.length?"categories "+categories.join(", "):"",
      abstract(n),
    ]
      .filter(Boolean)
      .join("\n");
    // The full public entry is already in the fetched Atom document. An
    // explicit version lookup must never read another revision's abstract.
    const paper=/^https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5})(v\d+)?$/i.exec(id);
    if(cache&&paper&&title&&full){
      const body=render(6000);
      if(paper[2])cache(paper[1]+paper[2],body);
      if(!exact?.includes("v"))cache(paper[1],body);
    }
    return render(limit);
  });
  const notice=exact?undefined:paperPageNotice(query,feed.map(r=>xmlText(r.published).trim()),requestedLimit);
  return (notice?notice+"\n\n":"")+lines.join("\n\n---\n\n");
}

const SCHOLAR_CACHE_TTL_MS = 10 * 60_000;
const SCHOLAR_CACHE_MAX = 128;
const scholarCache = new Map<string, { expiresAt: number; text: string }>();

function getCachedScholar(key: string): string | undefined {
  const hit = scholarCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    scholarCache.delete(key);
    return undefined;
  }
  return hit.text;
}

function setCachedScholar(key: string, value: string): void {
  if (scholarCache.size >= SCHOLAR_CACHE_MAX) {
    const oldest = scholarCache.keys().next().value;
    if (oldest) scholarCache.delete(oldest);
  }
  scholarCache.set(key, { expiresAt: Date.now() + SCHOLAR_CACHE_TTL_MS, text: value });
}

/**
 * Structured arXiv search: the difference between "watch a query" and "answer a
 * question right now" without creating a Monitor.
 */
const paperQueue=new PaperQueue();
export function paperQuery(args:Record<string,unknown>){
  const query = String(args.query ?? "").trim();
  if (!query) return;
  const exact=requestedPaper(query);
  const limit = exact?1:Math.max(1, Math.min(20, Math.floor(Number(args.limit) || 5)));
  const builtQuery = buildArxivSearchQuery(query);
  const cacheKey = exact?"arxiv-id:"+exact:"arxiv:"+builtQuery.toLowerCase()+":"+limit;
  return {query,exact,limit,builtQuery,cacheKey};
}
export function paperCooldown(args:Record<string,unknown>){
  if(!paperQueue.cooldownMs())return 0;
  const item=paperQuery(args);
  return item&&!getCachedScholar(item.cacheKey)?paperQueue.cooldownMs():0;
}
export async function runArxivSearch({isLive:live,onObservation:observe}:PluginToolContext, args:Record<string,unknown>) {
  const item=paperQuery(args);
  if(!item)return text("缺少 query",true);
  const {query,exact,limit,builtQuery,cacheKey}=item;
  const url = exact?"https://export.arxiv.org/api/query?id_list="+encodeURIComponent(exact):
    "https://export.arxiv.org/api/query?search_query=" +
    encodeURIComponent(builtQuery) +
    `&start=0&max_results=${limit}&sortBy=submittedDate&sortOrder=descending`;
  const allowed=()=>{if(live&&!live())throw Error("论文检索授权或本轮时限已失效");};
  allowed();
  const result=await paperQueue.run(cacheKey,async()=>{
    const {response}=await fetchWithSafeRedirects(url,{timeoutMs:25_000,providerLabel:"arXiv",headers:{"user-agent":USER_AGENT},
      fetchImpl:(request,init)=>{allowed();return fetch(request,init);}});
    if(!response.ok){
      if(response.status===429)paperQueue.throttle(response.headers.get("retry-after"));
      await response.body?.cancel?.().catch(()=>undefined);
      return {body:"arXiv HTTP "+response.status+(response.status===429?"，已暂停进一步检索":""),error:true};
    }
    const { text: xml } = await readBoundedResponseText(response, 4_000_000);
    const formatted = formatArxivSearchXml(xml,query,(id,value)=>setCachedScholar("arxiv-id:"+id,value),limit);
    setCachedScholar(cacheKey, formatted);
    return {body:formatted};
  },()=>observe?undefined:getCachedScholar(cacheKey));
  allowed();
  if(observe&&!result.error){
    const items=Array.from(result.body.matchAll(/^https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5})(v\d+)\r?$/gm),
      m=>({key:m[1],value:m[2]}));
    if(items.length===limit)observe({kind:"version",scope:createHash("sha256").update(cacheKey).digest("hex"),items});
  }
  return text(result.body,result.error);
}
