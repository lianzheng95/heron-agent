import { XMLParser } from "fast-xml-parser";
import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects, readBoundedResponseText } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_YOUTUBE_BASE = "https://www.youtube.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

export type ParsedYoutubeTarget =
  | { kind: "channel"; id: string }
  | { kind: "playlist"; id: string }
  | { kind: "handle"; handle: string };

export interface YoutubeFetchOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface YoutubeVideo {
  videoId: string;
  title: string;
  channelTitle: string;
  author: string;
  url: string;
  description: string;
  publishedAt?: string;
  views?: number;
  isShort: boolean;
}

export class YoutubeFeedError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "YoutubeFeedError";
    this.status = status;
  }
}

const MAX_HANDLE_CACHE = 200;
const MAX_YOUTUBE_RESPONSE_BYTES = 1_024 * 1024;
const handleCache = new Map<string, string>();

function setHandleCache(key: string, channelId: string): void {
  if (handleCache.size >= MAX_HANDLE_CACHE && !handleCache.has(key)) {
    const oldest = handleCache.keys().next().value;
    if (oldest !== undefined) handleCache.delete(oldest);
  }
  handleCache.set(key, channelId);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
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

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(raw: unknown): string {
  const base = str(raw) || DEFAULT_YOUTUBE_BASE;
  return base.replace(/\/+$/, "");
}

function isValidChannelId(value: string): boolean {
  return /^UC[A-Za-z0-9_-]{20,30}$/.test(value);
}

function isValidPlaylistId(value: string): boolean {
  return /^(?:PL|UU|LL|FL|RD|OLAK5uy_)[A-Za-z0-9_-]{8,64}$/.test(value);
}

function isValidHandle(value: string): boolean {
  return /^@[A-Za-z0-9._-]{2,60}$/.test(value);
}

/**
 * Parse a YouTube channel ID (`UC...`), playlist ID (`PL...`), `@handle`,
 * channel/playlist URL, or official Atom feed URL into a typed target.
 */
export function parseYoutubeTarget(raw: unknown): ParsedYoutubeTarget | undefined {
  const text = str(raw);
  if (!text) return undefined;

  if (isValidChannelId(text)) return { kind: "channel", id: text };
  if (isValidPlaylistId(text)) return { kind: "playlist", id: text };
  if (isValidHandle(text)) return { kind: "handle", handle: text };

  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return undefined;
    }
    const channelParam = str(url.searchParams.get("channel_id"));
    if (isValidChannelId(channelParam)) return { kind: "channel", id: channelParam };

    const playlistParam = str(url.searchParams.get("playlist_id") ?? url.searchParams.get("list"));
    if (isValidPlaylistId(playlistParam)) return { kind: "playlist", id: playlistParam };

    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] === "channel" && segments[1] && isValidChannelId(segments[1])) {
      return { kind: "channel", id: segments[1] };
    }
    if (segments[0] && isValidHandle(segments[0])) {
      return { kind: "handle", handle: segments[0] };
    }
  }
  return undefined;
}

export function resolveYoutubeTargetFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string {
  const direct = str(explicit);
  if (direct) return direct;
  const fromConfig = str(context.config.defaultTarget);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "youtube") continue;
    const fromSource = str(source.config.target) || str(source.config.url);
    if (fromSource) return fromSource;
  }
  return "";
}

/**
 * Resilient HTTP GET for YouTube Atom feeds and handle pages with SSRF guard,
 * timeout, bounded retries on transient 5xx/429/network errors, and clear errors.
 */
export async function youtubeFetchText(
  url: string,
  options: YoutubeFetchOptions = {},
): Promise<string> {
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers: {
          accept: "application/atom+xml, application/xml, text/xml, text/html;q=0.9",
          "user-agent": USER_AGENT,
        },
        timeoutMs,
        providerLabel: "YouTube",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        const { text } = await readBoundedResponseText(response, MAX_YOUTUBE_RESPONSE_BYTES);
        return text;
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new YoutubeFeedError("YouTube 请求过于频繁（HTTP 429），请稍后重试。", 429);
      }

      if (response.status === 404) {
        throw new YoutubeFeedError("找不到对应的 YouTube 频道或播放列表（HTTP 404），请检查 channel_id / @handle / 链接。", 404);
      }

      throw new YoutubeFeedError(`YouTube 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof YoutubeFeedError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new YoutubeFeedError(`连接 YouTube 失败：${msg}`);
}

/** Extract `UC...` channel ID from a YouTube `@handle` HTML page. */
export function extractChannelIdFromHtml(html: string): string | undefined {
  const patterns = [
    /"channelId"\s*:\s*"(UC[A-Za-z0-9_-]{20,30})"/,
    /\/channel\/(UC[A-Za-z0-9_-]{20,30})/,
    /itemprop="identifier"\s+content="(UC[A-Za-z0-9_-]{20,30})"/,
    /itemprop="channelId"\s+content="(UC[A-Za-z0-9_-]{20,30})"/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1] && isValidChannelId(match[1])) return match[1];
  }
  return undefined;
}

export async function resolveFeedUrlForTarget(
  rawTarget: unknown,
  options: YoutubeFetchOptions = {},
): Promise<{ feedUrl: string; target: ParsedYoutubeTarget }> {
  const parsed = parseYoutubeTarget(rawTarget);
  if (!parsed) {
    throw new YoutubeFeedError(
      "YouTube 目标格式无效：请填写频道 ID（UC...）、@handle、播放列表 ID（PL...）或完整 YouTube 链接。",
    );
  }
  const base = normalizeBaseUrl(options.baseUrl);
  if (parsed.kind === "channel") {
    return {
      feedUrl: `${base}/feeds/videos.xml?channel_id=${encodeURIComponent(parsed.id)}`,
      target: parsed,
    };
  }
  if (parsed.kind === "playlist") {
    return {
      feedUrl: `${base}/feeds/videos.xml?playlist_id=${encodeURIComponent(parsed.id)}`,
      target: parsed,
    };
  }

  const cacheKey = `${base}:${parsed.handle.toLowerCase()}`;
  const cached = !options.fetchImpl ? handleCache.get(cacheKey) : undefined;
  if (cached) {
    return {
      feedUrl: `${base}/feeds/videos.xml?channel_id=${encodeURIComponent(cached)}`,
      target: { kind: "channel", id: cached },
    };
  }

  const html = await youtubeFetchText(`${base}/${encodeURIComponent(parsed.handle)}`, options);
  const channelId = extractChannelIdFromHtml(html);
  if (!channelId) {
    throw new YoutubeFeedError(`无法从 ${parsed.handle} 页面解析频道 ID，请改用 UC... 频道 ID 或完整 feeds/videos.xml 链接。`);
  }
  if (!options.fetchImpl) setHandleCache(cacheKey, channelId);
  return {
    feedUrl: `${base}/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
    target: { kind: "channel", id: channelId },
  };
}

function extractEntryLink(entry: any): string {
  const links = asArray(entry?.link);
  const preferred =
    links.find((l: any) => typeof l === "object" && l !== null && (!l["@_rel"] || l["@_rel"] === "alternate") && typeof l["@_href"] === "string") ??
    links.find((l: any) => typeof l === "object" && l !== null && typeof l["@_href"] === "string") ??
    links.find((l: any) => typeof l === "string" && l.trim());
  if (typeof preferred === "string") return preferred.trim();
  if (preferred && typeof preferred === "object" && typeof preferred["@_href"] === "string") {
    return preferred["@_href"].trim();
  }
  return "";
}

function parseVideoId(entry: any, link: string): string {
  const direct = extractXmlText(entry?.["yt:videoId"]).trim();
  if (direct) return direct;
  const rawId = extractXmlText(entry?.id).trim();
  const idMatch = /^yt:video:([A-Za-z0-9_-]{6,20})$/.exec(rawId);
  if (idMatch) return idMatch[1];
  if (link) {
    try {
      const url = new URL(link);
      const v = str(url.searchParams.get("v"));
      if (v) return v;
      const shorts = /^\/shorts\/([A-Za-z0-9_-]{6,20})/.exec(url.pathname);
      if (shorts) return shorts[1];
    } catch {
      // ignore invalid URL
    }
  }
  return "";
}

/** Parse a YouTube Atom feed XML document into normalized `YoutubeVideo` entries. */
export function parseYoutubeAtomFeed(
  xml: string,
  options: { query?: string; excludeShorts?: boolean; limit?: number } = {},
): { channelTitle: string; videos: YoutubeVideo[] } {
  let parsed: any;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    throw new YoutubeFeedError("YouTube Feed XML 解析失败。");
  }
  const feed = parsed?.feed;
  if (!feed || typeof feed !== "object") {
    throw new YoutubeFeedError("YouTube 返回的内容不是有效的 Atom Feed。");
  }

  const channelTitle = extractXmlText(feed.title).trim();
  const entries = asArray(feed.entry);
  const query = str(options.query).toLowerCase();
  const excludeShorts = Boolean(options.excludeShorts);
  const limit = clampInt(options.limit, 10, 1, 15);

  const videos: YoutubeVideo[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const rawLink = extractEntryLink(entry);
    const videoId = parseVideoId(entry, rawLink);
    const title = extractXmlText(entry.title).trim();
    if (!videoId || !title || seen.has(videoId)) continue;

    const url = /^https?:\/\//i.test(rawLink) ? rawLink : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    const mediaGroup = entry["media:group"] ?? {};
    const description = extractXmlText(mediaGroup["media:description"]).replace(/\r\n/g, "\n").trim();
    const isShort = /\/shorts\//i.test(url) || /#shorts\b/i.test(`${title}\n${description}`);
    if (excludeShorts && isShort) continue;

    if (query) {
      const haystack = `${title}\n${description}\n${channelTitle}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const author = extractXmlText(entry.author?.name).trim() || channelTitle;
    const rawPublished = extractXmlText(entry.published).trim() || extractXmlText(entry.updated).trim();
    const publishedMs = rawPublished ? Date.parse(rawPublished) : Number.NaN;
    const publishedAt = Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : undefined;
    const rawViewsAttr = mediaGroup["media:community"]?.["media:statistics"]?.["@_views"];
    const rawViewsStr = rawViewsAttr === undefined || rawViewsAttr === null ? "" : String(rawViewsAttr).trim();
    const rawViews = rawViewsStr !== "" ? Number(rawViewsStr) : Number.NaN;
    const views = Number.isFinite(rawViews) && rawViews >= 0 ? Math.floor(rawViews) : undefined;

    seen.add(videoId);
    videos.push({
      videoId,
      title,
      channelTitle: channelTitle || author,
      author,
      url,
      description: description.slice(0, 3_000),
      publishedAt,
      views,
      isShort,
    });
    if (videos.length >= limit) break;
  }

  return { channelTitle, videos };
}

export async function fetchYoutubeVideos(
  rawTarget: unknown,
  params: { query?: string; excludeShorts?: boolean; limit?: number } = {},
  options: YoutubeFetchOptions = {},
): Promise<{ channelTitle: string; videos: YoutubeVideo[] }> {
  const { feedUrl } = await resolveFeedUrlForTarget(rawTarget, options);
  const xml = await youtubeFetchText(feedUrl, options);
  return parseYoutubeAtomFeed(xml, params);
}

export async function fetchYoutubeSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<YoutubeFetchOptions, "baseUrl"> = {},
): Promise<SourceItem[]> {
  const target = str(source.config.target) || str(source.config.url);
  if (!target) {
    throw new YoutubeFeedError("YouTube 来源缺少频道或播放列表 target。");
  }
  const { videos } = await fetchYoutubeVideos(
    target,
    {
      query: str(source.config.query) || undefined,
      excludeShorts: Boolean(source.config.excludeShorts),
      limit: clampInt(source.config.maxItems, 10, 1, 15),
    },
    { ...options, baseUrl: normalizeBaseUrl(pluginConfig.baseUrl) },
  );

  return videos.map((video) => {
    const meta = [
      video.channelTitle ? `频道: ${video.channelTitle}` : "",
      video.views !== undefined ? `播放量: ${video.views.toLocaleString("en-US")}` : "",
      video.isShort ? "Shorts" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      externalId: `yt:${video.videoId}`,
      title: `[YouTube] ${video.title}`.slice(0, 200),
      url: video.url,
      abstract: [meta, video.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
      publishedAt: video.publishedAt,
    };
  });
}

export async function testYoutubeConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<YoutubeFetchOptions, "baseUrl"> = {},
): Promise<PluginTestResult> {
  const target = resolveYoutubeTargetFromContext(context);
  if (!target) {
    return {
      ok: false,
      message: "还没有配置 YouTube 频道或播放列表：请填入默认频道/播放列表（如 UC... 或 @handle），或添加一个 YouTube 来源。",
    };
  }
  try {
    const { channelTitle, videos } = await fetchYoutubeVideos(
      target,
      { limit: 3 },
      { ...options, baseUrl: normalizeBaseUrl(context.config.baseUrl) },
    );
    if (!videos.length) {
      return {
        ok: true,
        message: `YouTube 订阅连接正常（${channelTitle || target}），当前 Feed 暂无视频。`,
        detail: { channelTitle, count: 0 },
      };
    }
    return {
      ok: true,
      message: `YouTube 订阅连接正常（${channelTitle || target}），最新视频：${videos[0].title.slice(0, 60)}`,
      detail: { channelTitle, latestVideoId: videos[0].videoId, count: videos.length },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatVideoLine(video: YoutubeVideo): string {
  const when = video.publishedAt ? video.publishedAt.slice(0, 10) : "";
  const views = video.views !== undefined ? ` · ${video.views.toLocaleString("en-US")}次播放` : "";
  const head = `- ${video.title}${when ? ` [${when}]` : ""}${views}${video.isShort ? " [Shorts]" : ""}`;
  const snippet = video.description ? `  ${video.description.replace(/\s+/g, " ").slice(0, 220)}` : "";
  return [head, `  ${video.url}`, snippet].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const youtubePlugin: PluginManifest = {
  id: "youtube",
  name: "YouTube 频道更新",
  description: "通过 YouTube 官方公开 Atom Feed 订阅频道或播放列表的新视频（免 API Key），支持 UC 频道 ID、@handle 与播放列表链接。",
  icon: "▶️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "无需申请 Google API Key 即可持续追踪技术博主、播客频道与课程播放列表更新。",
  setupHint: "免 Key 使用；添加来源时直接填频道 ID（UC...）、@handle 或播放列表链接即可。",
  fields: [
    {
      key: "defaultTarget",
      label: "默认频道 / 播放列表（可选）",
      type: "text",
      placeholder: "@GoogleDevelopers 或 UC_x5XG1OV2P6uZZ5FSM9Ttw",
      hint: "在对话里直接问「这个频道最近更新了什么」时使用；留空则自动回落到已添加的第一个 YouTube 来源。",
    },
    {
      key: "baseUrl",
      label: "站点地址（可选）",
      type: "url",
      default: DEFAULT_YOUTUBE_BASE,
      placeholder: DEFAULT_YOUTUBE_BASE,
      hint: "默认 https://www.youtube.com；如需反代可改为公网 HTTPS 地址。",
    },
  ],
  source: {
    types: ["youtube"],
    label: "YouTube 频道 / 播放列表",
    description: "按频道或播放列表轮询最新发布的视频。",
    observe: "poll",
    sourceFields: [
      {
        key: "target",
        label: "频道 / 播放列表",
        type: "text",
        required: true,
        placeholder: "@AndrejKarpathy / UC... / 播放列表链接",
        hint: "支持 UC 频道 ID、@handle、PL 播放列表 ID、频道/播放列表网址或 feeds/videos.xml。",
      },
      {
        key: "query",
        label: "标题/简介关键词过滤（可选）",
        type: "text",
        placeholder: "LLM 或 Agent",
      },
      {
        key: "excludeShorts",
        label: "排除 Shorts 短视频",
        type: "boolean",
        default: false,
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 10,
        min: 1,
        max: 15,
      },
    ],
    fetch: ({ source, config }) => fetchYoutubeSourceItems(source, config),
  },
  tools: [
    {
      name: "youtube_channel_videos",
      label: "查 YouTube 频道视频",
      description: "Fetch the latest videos from a YouTube channel (UC id, @handle, URL) or playlist via public Atom feed.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", description: "Channel ID (UC...), @handle, playlist ID (PL...), or YouTube URL (optional if defaultTarget or a youtube source exists)" },
          query: { type: "string", description: "Optional keyword filter on video title/description" },
          excludeShorts: { type: "boolean", description: "Skip YouTube Shorts (default false)" },
          limit: { type: "number", description: "Max videos (1-15, default 8)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const target = resolveYoutubeTargetFromContext(context, args.target);
        if (!target) {
          return toolFail("需要提供 target（频道 ID / @handle / 播放列表链接），或在插件中设置默认频道 / 添加 YouTube 来源。");
        }
        try {
          const { channelTitle, videos } = await fetchYoutubeVideos(
            target,
            {
              query: str(args.query) || undefined,
              excludeShorts: Boolean(args.excludeShorts),
              limit: clampInt(args.limit, 8, 1, 15),
            },
            { baseUrl: normalizeBaseUrl(context.config.baseUrl) },
          );
          if (!videos.length) return toolOk(`频道/列表「${channelTitle || target}」暂无符合条件的视频。`);
          return toolOk(
            `YouTube「${channelTitle || target}」最近 ${videos.length} 条视频：\n${videos.map(formatVideoLine).join("\n")}`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【YouTube 频道插件】\n" +
    "- 重点提炼视频主题、简介中列出的核心议题/时间轴/参考链接与发布时间，判断值不值得观看。\n" +
    "- 如需查看该频道近期其他视频可调用 youtube_channel_videos；不要编造视频正文里未出现的观点。",
  chatHint: "可订阅并查询 YouTube 频道或播放列表的最新视频（免 API Key）。",
  test: (context) => testYoutubeConnection(context),
};
