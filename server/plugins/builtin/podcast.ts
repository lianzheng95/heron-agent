/**
 * 播客订阅 (Podcast) source plugin.
 *
 * Uses Apple Podcasts Search API (keyless) to discover shows and parses standard
 * Podcast RSS XML feeds (with iTunes extensions and enclosures) to track new episodes.
 */
import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {feedAddress,type BoundShow} from "../bindings.js";
import {lessonLines,showKey} from "../../podcast-brief.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  pluginRequestText,
  safeHttpUrl,
  str,
  stripHtmlTags,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_ITUNES_API_BASE = "https://itunes.apple.com";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

export interface PodcastFetchOptions {
  itunesApiBase?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface PodcastShow {
  title: string;
  author: string;
  feedUrl: string;
  genre: string;
  episodeCount?: number;
  collectionUrl: string;
}

export interface PodcastEpisode {
  guid: string;
  title: string;
  channelTitle: string;
  author: string;
  link: string;
  audioUrl: string;
  audioType: string;
  duration: string;
  shownotes: string;
  publishedAt?: string;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function extractXmlText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map(extractXmlText).filter(Boolean).join(" ").trim();
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    if (obj["#text"] !== undefined) parts.push(extractXmlText(obj["#text"]));
    if (obj["#cdata"] !== undefined) parts.push(extractXmlText(obj["#cdata"]));
    for (const [key, nested] of Object.entries(obj)) {
      if (key === "#text" || key === "#cdata" || key.startsWith("@_")) continue;
      const text = extractXmlText(nested);
      if (text) parts.push(text);
    }
    return parts.filter(Boolean).join(" ").trim();
  }
  return "";
}

/** Validate a podcast RSS feed URL (must be http/https). */
export function parsePodcastFeedUrl(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text || !/^https?:\/\//i.test(text)) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Format iTunes duration (raw seconds like "3665" or "01:01:05") for human display. */
export function formatPodcastDuration(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const total = Math.floor(Number(trimmed));
    if (!Number.isFinite(total) || total <= 0) return "";
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n: number): string => String(n).padStart(2, "0");
    return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
  }
  return trimmed;
}

/** Stable dedupe key `podcast:<hash>` derived from guid or audioUrl fallback. */
export function podcastEpisodeExternalId(
  episode: Pick<PodcastEpisode, "guid" | "audioUrl" | "title" | "publishedAt">,
): string {
  const key =
    episode.guid.trim() ||
    episode.audioUrl.trim() ||
    `${episode.title.trim()}|${episode.publishedAt ?? ""}`;
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 24);
  return `podcast:${hash}`;
}

/** Normalize Apple Podcasts Search API response into clean PodcastShow entries. */
export function normalizeItunesPodcastResults(payload: unknown, limit = 10): PodcastShow[] {
  const record = asRecord(payload);
  const results = Array.isArray(record?.results) ? record.results : [];
  const cap = clampInt(limit, 10, 1, 30);
  const shows: PodcastShow[] = [];
  const seenFeeds = new Set<string>();

  for (const entry of results) {
    const item = asRecord(entry);
    if (!item) continue;
    const title = str(item.collectionName) || str(item.trackName);
    const feedUrl = parsePodcastFeedUrl(item.feedUrl) ?? "";
    if (!title || !feedUrl || seenFeeds.has(feedUrl)) continue;
    seenFeeds.add(feedUrl);

    const trackCount = finiteNum(item.trackCount);
    shows.push({
      title,
      author: str(item.artistName),
      feedUrl,
      genre: str(item.primaryGenreName),
      episodeCount: trackCount !== undefined && trackCount >= 0 ? Math.floor(trackCount) : undefined,
      collectionUrl: safeHttpUrl(item.collectionViewUrl, feedUrl),
    });
    if (shows.length >= cap) break;
  }

  return shows;
}

/** Search Apple Podcasts directory (keyless). */
export async function searchPodcasts(
  term: string,
  params: { limit?: number; country?: string } = {},
  options: PodcastFetchOptions = {},
): Promise<PodcastShow[]> {
  const query = str(term);
  if (!query) {
    throw new PluginHttpError("搜索播客需要提供关键词（query）。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const country = str(params.country).toLowerCase();
  const base = normalizeBaseUrl(options.itunesApiBase, DEFAULT_ITUNES_API_BASE);
  const searchParams = new URLSearchParams({
    media: "podcast",
    entity: "podcast",
    term: query,
    limit: String(limit),
  });
  if (/^[a-z]{2}$/.test(country)) {
    searchParams.set("country", country);
  }

  const data = await pluginRequestJson<unknown>(`${base}/search?${searchParams.toString()}`, {
    providerLabel: "Apple Podcasts",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  return normalizeItunesPodcastResults(data, limit);
}

/** Parse a Podcast RSS 2.0 XML document into normalized episodes. */
export function parsePodcastRssFeed(
  xml: string,
  options: { query?: string; limit?: number; fallbackFeedUrl?: string; latestOnly?:boolean } = {},
): { channelTitle: string; channelLink: string; episodes: PodcastEpisode[] } {
  let parsed: unknown;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    throw new PluginHttpError("播客 RSS XML 解析失败。");
  }

  const root = asRecord(parsed);
  const rss = asRecord(root?.rss);
  const channel = asRecord(rss?.channel) ?? asRecord(root?.channel);
  if (!channel) {
    throw new PluginHttpError("返回的内容不是有效的播客 RSS Feed。");
  }

  const channelTitle = stripHtmlTags(extractXmlText(channel.title));
  const channelAuthor = stripHtmlTags(
    extractXmlText(channel["itunes:author"]) || extractXmlText(channel.author),
  );
  const channelLink = safeHttpUrl(extractXmlText(channel.link), options.fallbackFeedUrl ?? "");
  const rawItems = asArray(channel.item);
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 10, 1, 30);

  const episodes: PodcastEpisode[] = [];
  const seenKeys = new Set<string>();

  for (const rawItem of rawItems) {
    const item = asRecord(rawItem);
    if (!item) continue;

    const title = stripHtmlTags(extractXmlText(item.title));
    if (!title) continue;

    const guid = extractXmlText(item.guid).trim();
    const enclosure = asArray(item.enclosure).map(asRecord).find((e) => e && str(e["@_url"]));
    const audioUrl = safeHttpUrl(enclosure?.["@_url"], "");
    const audioType = str(enclosure?.["@_type"]);
    const rawLink = extractXmlText(item.link).trim();
    const link = safeHttpUrl(rawLink, options.latestOnly?"":audioUrl || channelLink);

    const rawPubDate = extractXmlText(item.pubDate).trim();
    const pubMs = rawPubDate ? Date.parse(rawPubDate) : Number.NaN;
    const publishedAt = Number.isFinite(pubMs) ? new Date(pubMs).toISOString() : undefined;

    const rawShownotes =
      extractXmlText(item["itunes:summary"]) ||
      extractXmlText(item["content:encoded"]) ||
      extractXmlText(item.description) ||
      extractXmlText(item["itunes:subtitle"]);
    const shownotes = stripHtmlTags(rawShownotes).slice(0, 3_000);
    const duration = formatPodcastDuration(extractXmlText(item["itunes:duration"]));
    const author =
      stripHtmlTags(extractXmlText(item["itunes:author"]) || extractXmlText(item.author)) ||
      channelAuthor ||
      channelTitle;

    const dedupeId = podcastEpisodeExternalId({ guid, audioUrl, title, publishedAt });
    if (seenKeys.has(dedupeId)) continue;

    if (query&&!options.latestOnly) {
      const haystack = `${title}\n${shownotes}\n${channelTitle}\n${author}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    seenKeys.add(dedupeId);
    episodes.push({
      guid,
      title,
      channelTitle,
      author,
      link,
      audioUrl,
      audioType,
      duration,
      shownotes,
      publishedAt,
    });
    if (!options.latestOnly&&episodes.length >= limit) break;
  }

  if(options.latestOnly){
    if(episodes.every(e=>e.publishedAt))episodes.sort((a,b)=>b.publishedAt!.localeCompare(a.publishedAt!));
    episodes.splice(limit);
  }
  return { channelTitle, channelLink, episodes };
}

export async function fetchPodcastEpisodes(
  rawFeedUrl: string,
  params: { query?: string; limit?: number; latestOnly?:boolean } = {},
  options: PodcastFetchOptions = {},
): Promise<{ channelTitle: string; channelLink: string; episodes: PodcastEpisode[] }> {
  const feedUrl = parsePodcastFeedUrl(rawFeedUrl);
  if (!feedUrl) {
    throw new PluginHttpError("播客 RSS 地址无效：请提供以 http:// 或 https:// 开头的 Feed URL。");
  }

  const { text } = await pluginRequestText(feedUrl, {
    providerLabel: "播客 RSS",
    maxRedirects:params.latestOnly?0:undefined,
    headers: {
      accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5",
    },
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  return parsePodcastRssFeed(text, {
    query: params.query,
    limit: params.limit,
    fallbackFeedUrl: feedUrl,
    latestOnly:params.latestOnly,
  });
}

export async function fetchPodcastSourceItems(
  source: Pick<Source, "config">,
  _pluginConfig: Record<string, unknown> = {},
  options: PodcastFetchOptions = {},
): Promise<SourceItem[]> {
  const rawFeedUrl = str(source.config.feedUrl) || str(source.config.url);
  if (!rawFeedUrl) {
    throw new PluginHttpError("播客来源缺少 feedUrl（RSS 订阅地址）。");
  }
  const { channelTitle, episodes } = await fetchPodcastEpisodes(
    rawFeedUrl,
    {
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 10, 1, 30),
    },
    options,
  );

  return episodes.map((episode) => {
    const meta = [
      channelTitle ? `节目: ${channelTitle}` : "",
      episode.author && episode.author !== channelTitle ? `主播: ${episode.author}` : "",
      episode.duration ? `时长: ${episode.duration}` : "",
      episode.audioUrl ? `音频: ${episode.audioUrl}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    return {
      externalId: podcastEpisodeExternalId(episode),
      title: `[播客] ${episode.title}`.slice(0, 200),
      url: episode.link || episode.audioUrl || rawFeedUrl,
      abstract: [meta, episode.shownotes].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
      publishedAt: episode.publishedAt,
    };
  });
}

function firstPodcastFeedUrl(context: Pick<PluginToolContext, "store">): string {
  for (const source of context.store.listSources()) {
    if (source.type !== "podcast") continue;
    const candidate = str(source.config.feedUrl) || str(source.config.url);
    if (candidate) return candidate;
  }
  return "";
}

export async function testPodcastConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: PodcastFetchOptions = {},
): Promise<PluginTestResult> {
  const feedUrl = firstPodcastFeedUrl(context);
  const itunesApiBase = normalizeBaseUrl(context.config.itunesApiBase, DEFAULT_ITUNES_API_BASE);
  try {
    if (feedUrl) {
      const { channelTitle, episodes } = await fetchPodcastEpisodes(
        feedUrl,
        { limit: 3 },
        { ...options, itunesApiBase },
      );
      return {
        ok: true,
        message: episodes.length
          ? `播客 RSS 连接正常（${channelTitle || feedUrl}），最新单集：${episodes[0].title.slice(0, 60)}`
          : `播客 RSS 连接正常（${channelTitle || feedUrl}），当前暂无单集。`,
        detail: { feedUrl, channelTitle, count: episodes.length },
      };
    }

    const shows = await searchPodcasts("technology", { limit: 1 }, { ...options, itunesApiBase });
    return {
      ok: true,
      message: shows.length
        ? `Apple Podcasts 搜索接口正常，示例节目：${shows[0].title.slice(0, 60)}`
        : "Apple Podcasts 搜索接口连接正常。",
      detail: { itunesApiBase, count: shows.length },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatShowLine(show: PodcastShow): string {
  const meta = [
    show.author ? `主播: ${show.author}` : "",
    show.genre ? `分类: ${show.genre}` : "",
    show.episodeCount !== undefined ? `${show.episodeCount} 集` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [`- ${show.title}${meta ? `（${meta}）` : ""}`, `  RSS: ${show.feedUrl}`].join("\n");
}

// Keep the first successful window for this parent-created turn only.
// Concurrent follow-ups share the request. An error must remain retryable.
type ShowWindow=Awaited<ReturnType<typeof fetchPodcastEpisodes>>;
const windows=new WeakMap<BoundShow,Promise<ShowWindow>>();

export async function readSubscribedShow(show:BoundShow,args:Record<string,unknown>,options:PodcastFetchOptions={}){
  if(args.feedUrl!==undefined&&args.feedUrl!==""&&feedAddress(args.feedUrl)!==show.feed)return toolFail("订阅地址超出本轮指定范围。");
  let pending=windows.get(show);
  if(!pending){
    pending=fetchPodcastEpisodes(show.feed,{limit:show.count,latestOnly:true},options).then(result=>{
      const title=showKey(result.channelTitle);
      if(title!==show.title&&!(show.allowLabel&&title.startsWith(show.title)&&/^\s*[:：—|]/.test(title.slice(show.title.length))))
        throw new Error("订阅名称不一致");
      return result;
    });
    windows.set(show,pending);
  }
  try{
    const {episodes,channelTitle}=await pending;
    const query=str(args.query).toLowerCase();
    const rows=episodes.filter(e=>!query||(e.title+"\n"+e.shownotes).toLowerCase().includes(query))
      .slice(0,clampInt(args.limit,show.count,1,show.count));
    const order=episodes.some(e=>!e.publishedAt)?"部分日期缺失，沿用订阅顺序":"按发布时间倒序";
    const lines=["播客「"+channelTitle+"」本轮固定 "+episodes.length+" 集（"+order+"），本次返回 "+rows.length+" 集。",
      "只读取订阅题录与 Shownotes 片段，未收听音频或打开节目页。片段不足时说明信息有限。"];
    const width=query?700:320;
    let allTruncated=true;
    for(const item of rows){
      const meta=[item.publishedAt?.slice(0,10),item.duration?"时长 "+item.duration:""].filter(Boolean).join(" · ");
      const notes=item.shownotes.replace(/\s+/g," ").trim();
      const truncated=notes.length>width;
      if(!truncated)allTruncated=false;
      const snippet=truncated?notes.slice(0,width).replace(/[\ud800-\udbff]$/,"")+"…":notes;
      lines.push("- "+item.title+(meta?" ["+meta+"]":""),
        "  "+(item.link||"订阅未提供节目页链接"),
        "  Shownotes "+(snippet||"信息有限"));
    }
    // A literal trailing ellipsis may be part of an uncut episode note.
    const result=!query&&show.lessonLimit&&allTruncated
      ?lessonLines(lines,show.title,show.count,show.lessonLimit):lines;
    return toolOk(result.join("\n"));
  }catch{
    if(windows.get(show)===pending)windows.delete(show);
    return toolFail("指定播客订阅读取失败或节目名不符。请核对已配置的来源，勿猜测其他地址。");
  }
}

function formatEpisodeLine(episode: PodcastEpisode): string {
  const meta = [
    episode.publishedAt ? episode.publishedAt.slice(0, 10) : "",
    episode.duration ? `时长 ${episode.duration}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const head = `- ${episode.title}${meta ? ` [${meta}]` : ""}`;
  const linkLine = episode.link ? `  ${episode.link}` : "";
  const audioLine = episode.audioUrl && episode.audioUrl !== episode.link ? `  音频: ${episode.audioUrl}` : "";
  const snippet = episode.shownotes ? `  ${episode.shownotes.replace(/\s+/g, " ").slice(0, 220)}` : "";
  return [head, linkLine, audioLine, snippet].filter(Boolean).join("\n");
}

export const podcastPlugin: PluginManifest = {
  id: "podcast",
  name: "播客订阅",
  description:
    "通过 Apple Podcasts 搜索节目并订阅标准 Podcast RSS，自动解析单集音频、时长与 Shownotes 笔记（免 API Key）。",
  icon: "🎙️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "无需 API Key 即可搜索播客节目并追踪单集更新与 Shownotes 要点。",
  setupHint: "免 Key 使用；可用 podcast_search 查找节目的 RSS 地址，再添加为播客来源。",
  fields: [
    {
      key: "itunesApiBase",
      label: "Apple Podcasts API 地址（可选）",
      type: "url",
      default: DEFAULT_ITUNES_API_BASE,
      placeholder: DEFAULT_ITUNES_API_BASE,
      hint: "默认 https://itunes.apple.com；用于按关键词搜索播客节目及获取 RSS Feed URL。",
    },
  ],
  source: {
    types: ["podcast"],
    label: "播客 RSS 订阅",
    description: "轮询播客 RSS Feed，提取最新单集标题、时长、音频链接与 Shownotes。",
    observe: "poll",
    sourceFields: [
      {
        key: "feedUrl",
        label: "播客 RSS 地址",
        type: "url",
        required: true,
        placeholder: "https://feeds.example.com/podcast.xml",
        hint: "标准 Podcast RSS 2.0 XML 链接（可通过 podcast_search 工具查询）。",
      },
      {
        key: "query",
        label: "标题/Shownotes 关键词过滤（可选）",
        type: "text",
        placeholder: "AI 或 创业",
      },
      {
        key: "maxItems",
        label: "单次最多抓取集数",
        type: "number",
        default: 10,
        min: 1,
        max: 30,
      },
    ],
    fetch: ({ source, config }) => fetchPodcastSourceItems(source, config),
  },
  tools: [
    {
      name: "podcast_search",
      keywords: "播客 节目目录 主持人 podcast podcasts 电台",
      label: "搜索播客节目",
      description: "Search Apple Podcasts directory by keyword to discover podcast shows and their RSS feed URLs.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search term (show name, host, or topic)" },
          limit: { type: "number", description: "Max shows to return (1-30, default 10)" },
          country: { type: "string", description: "Optional two-letter country code (e.g. cn, us)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const query = str(args.query);
        if (!query) return toolFail("请提供搜索关键词 query。");
        try {
          const base=normalizeBaseUrl(context.config.itunesApiBase, DEFAULT_ITUNES_API_BASE);
          const source=base===DEFAULT_ITUNES_API_BASE?"Apple Podcasts 目录":"已配置播客目录";
          const shows = await searchPodcasts(
            query,
            {
              limit: clampInt(args.limit, 10, 1, 30),
              country: str(args.country) || undefined,
            },
            { itunesApiBase: base },
          );
          if (!shows.length) return toolOk(`未找到与「${query}」匹配的播客节目。`);
          return toolOk(`找到 ${shows.length} 个与「${query}」相关的播客节目（来源：${source}，仅元数据）：\n${shows.map(formatShowLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "podcast_episodes",
      label: "查播客最新单集",
      description: "Fetch and parse recent episodes from a Podcast RSS feed URL (with duration, audio URL, and shownotes).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          feedUrl: { type: "string", description: "Podcast RSS feed URL (optional if a podcast source is already configured)" },
          query: { type: "string", description: "Optional keyword filter on episode title or shownotes" },
          limit: { type: "number", description: "Max episodes to return (1-30, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        if(context.podcastRequest)return readSubscribedShow(context.podcastRequest,args);
        const feedUrl = str(args.feedUrl) || firstPodcastFeedUrl(context);
        if (!feedUrl) {
          return toolFail("需要提供 feedUrl（播客 RSS 地址），或先添加一个播客订阅来源。");
        }
        try {
          const { channelTitle, episodes } = await fetchPodcastEpisodes(feedUrl, {
            query: str(args.query) || undefined,
            limit: clampInt(args.limit, 10, 1, 30),
          });
          const source = str(args.feedUrl) ? "" : "来源为已配置的订阅。复查同一节目请继续省略 feedUrl，query 只筛选本订阅。\n";
          if (!episodes.length) return toolOk(source+`播客「${channelTitle || feedUrl}」暂无符合条件的单集。`);
          return toolOk(
            source+`播客「${channelTitle || feedUrl}」最近 ${episodes.length} 集：\n${episodes.map(formatEpisodeLine).join("\n")}`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【播客订阅插件】\n" +
    "- 优先提炼单集的嘉宾背景、核心话题、时间轴与 Shownotes 提到的参考资料，评估是否值得收听。\n" +
    "- 可使用 podcast_search 查找新节目的 RSS 地址，或用 podcast_episodes 回顾历史单集；不要编造 Shownotes 未提及的观点。",
  chatHint: "可搜索播客节目（Apple Podcasts）并抓取任意 Podcast RSS 的最新单集与 Shownotes。",
  test: (context) => testPodcastConnection(context),
};
