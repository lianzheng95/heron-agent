import { XMLParser } from "fast-xml-parser";
import { SafeFetchError, safeFetchText, stripHtml, type SafeFetchOptions } from "../../net.js";
import type { SourceItem } from "../../types.js";
import type { PluginManifest } from "../types.js";
import { normalizeStringList } from "../source-config.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

/**
 * Feeds are legitimately large: the OpenAI news feed is ~890KB, which the old
 * 512KB read cap used to cut in half (the parser then reported "Closing Tag is
 * not closed."). Allow 8MB so real feeds fit, while still failing loudly
 * instead of parsing a truncated document.
 */
export const RSS_MAX_BYTES = 8 * 1024 * 1024;
const MAX_FEED_CANDIDATES = 6;

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function extractXmlText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map(extractXmlText).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    if (obj["#text"] !== undefined) parts.push(extractXmlText(obj["#text"]));
    if (obj["#cdata"] !== undefined) parts.push(extractXmlText(obj["#cdata"]));
    for (const [key, nested] of Object.entries(obj)) {
      if (key === "#text" || key === "#cdata" || key.startsWith("@_")) continue;
      const piece = extractXmlText(nested);
      if (piece) parts.push(piece);
    }
    return parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  return "";
}

function extractRssLink(item: any): string {
  const links = asArray(item?.link);
  const preferred =
    links.find((entry: any) => typeof entry === "object" && entry !== null && (!entry["@_rel"] || entry["@_rel"] === "alternate") && typeof entry["@_href"] === "string") ??
    links.find((entry: any) => typeof entry === "object" && entry !== null && typeof entry["@_href"] === "string") ??
    links.find((entry: any) => typeof entry === "string" && entry.trim());
  if (typeof preferred === "string") return preferred.trim();
  if (preferred && typeof preferred === "object" && typeof preferred["@_href"] === "string") {
    return preferred["@_href"].trim();
  }
  return extractXmlText(item?.guid).trim();
}

export function parseRssItems(text: string, maxItems = 4): SourceItem[] {
  const max = Number.isFinite(maxItems) ? Math.max(1, Math.min(20, Math.floor(maxItems))) : 4;
  return feedItems(text,max);
}

function feedItems(text:string,max:number):SourceItem[]{
  const parsed = parser.parse(text) as any;
  const rawItems = asArray(parsed?.rss?.channel?.item ?? parsed?.feed?.entry ?? parsed?.["rdf:RDF"]?.item);
  return rawItems
    .slice(0, max)
    .map((item: any): SourceItem | undefined => {
      const link = extractRssLink(item);
      const safeUrl = /^https?:\/\//i.test(link) ? link : "";
      const title = stripHtml(extractXmlText(item?.title) || "Untitled");
      const description = stripHtml(
        extractXmlText(item?.["content:encoded"]) ||
          extractXmlText(item?.description) ||
          extractXmlText(item?.summary) ||
          extractXmlText(item?.content),
      );
      const guid = extractXmlText(item?.guid).trim() || extractXmlText(item?.id).trim();
      if (!safeUrl && !guid) return undefined;
      const published = extractXmlText(item?.pubDate) || extractXmlText(item?.published) || extractXmlText(item?.updated);
      return {
        externalId: guid || safeUrl,
        title,
        url: safeUrl,
        abstract: description.slice(0, 4000) || undefined,
        publishedAt: published || undefined,
      };
    })
    .filter((item): item is SourceItem => Boolean(item));
}

// A direct page read must not strip the CDATA wrapper *with* its title.
// Keep original fields together. This function never follows item links,
// polls a source, creates inbox events or increases the page text budget.
export function feedPreview(text:string):string|undefined{
  if(!/^\s*(?:<\?xml[^>]*>\s*)?<(?:rss|feed|rdf:RDF)\b/i.test(text)||/<!DOCTYPE|<!ENTITY/i.test(text))return;
  let items:SourceItem[];
  try{items=feedItems(text,60);}catch{return;}
  if(!items.length)return;
  const heading="订阅源条目预览，可能未展示全部内容。仅据下列字段核对，未访问条目链接。";
  const clip=(value:string,n:number)=>value.length>n?value.slice(0,n-1)+"…":value;
  const records=items.map((item,i)=>{
    const title=clip(item.title==="Untitled"?"标题未提供":item.title,240);
    const link=item.url&&item.url.length<=600&&!/[\s<>]/.test(item.url)?item.url:"链接未展示";
    const date=item.publishedAt?clip(item.publishedAt,64):"";
    return {main:[(i+1)+". "+title,date,link].filter(Boolean).join(" | "),extra:item.abstract??""};
  });
  const room=8000-heading.length-records.reduce((n,r)=>n+r.main.length+1,0);
  const perItem=Math.min(320,Math.floor(room/records.length)-3);
  let result=heading;
  for(const {main,extra} of records){
    const row="\n"+main+(perItem>=24&&extra?" | "+clip(extra,perItem):"");
    if(result.length+row.length>8000)break;
    result+=row;
  }
  return result;
}

/**
 * Raw `source.config` shape the RSS plugin accepts. Values come back from
 * SQLite untyped, so each field is normalised before use.
 */
export interface RssSourceConfigInput {
  url?: unknown;
  mirrors?: unknown;
  maxItems?: unknown;
}

/** Injectable text fetcher, so address fallback can be tested without network I/O. */
export type RssTextFetcher = (url: string, options?: SafeFetchOptions) => Promise<{ text: string }>;

/** Feed addresses in attempt order: the primary `url` first, then `mirrors`. */
export function rssFeedUrls(config: RssSourceConfigInput): string[] {
  const primary = typeof config.url === "string" ? config.url.trim() : "";
  const candidates = [primary, ...normalizeStringList(config.mirrors, MAX_FEED_CANDIDATES)];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || !/^https?:\/\//i.test(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    urls.push(candidate);
  }
  return urls;
}

/** One short reason for a failed feed address, shown in the source health panel. */
export function describeFeedFetchFailure(error: unknown): string {
  if (error instanceof SafeFetchError) return error.message;
  if (error instanceof Error) {
    const codes = new Set(
      [(error as { cause?: { code?: unknown } }).cause?.code, (error as { code?: unknown }).code].filter(
        (code): code is string => typeof code === "string",
      ),
    );
    const has = (code: string) => codes.has(code);
    if (
      error.name === "TimeoutError" ||
      error.name === "AbortError" ||
      has("UND_ERR_CONNECT_TIMEOUT") ||
      has("ETIMEDOUT") ||
      has("UND_ERR_HEADERS_TIMEOUT") ||
      has("UND_ERR_BODY_TIMEOUT")
    ) {
      return "连接超时";
    }
    if (has("ENOTFOUND") || has("EAI_AGAIN")) return "域名解析失败";
    if (has("ECONNREFUSED")) return "连接被拒绝";
    if (has("ECONNRESET") || has("EPIPE") || has("UND_ERR_SOCKET")) return "连接中断";
    const message = error.message.trim();
    return message ? `连接失败：${message}` : "连接失败";
  }
  return String(error);
}

function maxItemsOf(value: unknown): number {
  return typeof value === "number" ? value : 4;
}

/**
 * Fetch a feed by trying `url`, then each entry of `mirrors` in order. Every
 * address that fails contributes a short reason to the final error, so the
 * health panel can tell an "HTTP 404" from a "连接超时" instead of surfacing a
 * bare "fetch failed". Parsing itself is unchanged and runs on the first
 * address that returns a document.
 */
export async function fetchRssItems(
  config: RssSourceConfigInput,
  fetcher: RssTextFetcher = safeFetchText,
): Promise<SourceItem[]> {
  const urls = rssFeedUrls(config);
  if (!urls.length) {
    const primary = typeof config.url === "string" ? config.url.trim() : "";
    if (primary) {
      // The primary URL exists but is not a usable http(s) address. Let the safe
      // fetch layer explain exactly why (SSRF refusal / bad protocol) instead of
      // hiding it behind a generic "no feed address" message.
      try {
        await fetcher(primary, { maxBytes: RSS_MAX_BYTES });
      } catch (error) {
        throw new Error(`RSS 地址不可用：${primary}（${describeFeedFetchFailure(error)}）`);
      }
    }
    throw new Error("RSS 信息源缺少可用的 Feed 地址");
  }
  const failures: string[] = [];
  for (const url of urls) {
    let text: string;
    try {
      ({ text } = await fetcher(url, { maxBytes: RSS_MAX_BYTES }));
    } catch (error) {
      failures.push(`${url}（${describeFeedFetchFailure(error)}）`);
      continue;
    }
    try {
      return parseRssItems(text, maxItemsOf(config.maxItems));
    } catch (error) {
      failures.push(`${url}（解析失败：${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  throw new Error(`RSS 地址全部不可用：${failures.join("；")}`);
}

export const rssPlugin: PluginManifest = {
  id: "rss",
  name: "RSS / Atom",
  description: "订阅任意公开 RSS/Atom 信息源：博客、新闻、播客、更新日志。",
  icon: "📡",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "把你常看的站点变成一条统一的信息流。",
  fields: [],
  source: {
    types: ["rss"],
    label: "RSS / Atom",
    description: "每个博客或站点通常就是一个 RSS 来源实例。",
    observe: "poll",
    sourceFields: [
      {
        key: "url",
        label: "Feed URL",
        type: "url",
        placeholder: "https://example.com/feed.xml",
        required: true,
      },
      { key: "maxItems", label: "每轮最多条数", type: "number", default: 4, min: 1, max: 20 },
      {
        key: "mirrors",
        label: "备用 Feed 地址",
        type: "string-list",
        placeholder: "https://example.com/feed-mirror.xml",
        hint: "官方地址不可达时按顺序尝试，每行一个（可选）",
      },
    ],
    fetch: ({ source }) => fetchRssItems(source.config),
  },
  tools: [],
  workerInstructions:
    "这个任务处理的是 RSS/Atom 订阅里的一条内容：按用户的判断标准决定取舍，需要原文细节时用 web_fetch 打开链接，不要复述摘要。",
  chatHint: "可以按 RSS 地址订阅任何站点。",
};
