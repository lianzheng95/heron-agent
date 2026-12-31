import { SafeFetchError, assertPublicUrl, stripHtml } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_HN_API_BASE = "https://hn.algolia.com/api/v1";
const HN_ITEM_URL = "https://news.ycombinator.com/item?id=";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type HnFeedKind = "front_page" | "show_hn" | "ask_hn" | "latest" | "search";

export interface HnFetchOptions {
  apiBaseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface HnStory {
  id: string;
  title: string;
  url: string;
  hnUrl: string;
  author?: string;
  points: number;
  comments: number;
  text: string;
  tags: string[];
  publishedAt?: string;
}

export class HackerNewsApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "HackerNewsApiError";
    this.status = status;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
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

export function normalizeHnFeed(raw: unknown): HnFeedKind {
  const value = str(raw).toLowerCase();
  if (value === "front_page" || value === "show_hn" || value === "ask_hn" || value === "latest" || value === "search") {
    return value;
  }
  return "front_page";
}

function normalizeApiBase(raw: unknown): string {
  const base = str(raw) || DEFAULT_HN_API_BASE;
  return base.replace(/\/+$/, "");
}

function parseTimestamp(createdAt: unknown, createdAtI: unknown): string | undefined {
  const iso = str(createdAt);
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  const epochSec = Number(createdAtI);
  if (Number.isFinite(epochSec) && epochSec > 0) {
    return new Date(epochSec * 1000).toISOString();
  }
  return undefined;
}

/**
 * Resilient HTTP GET against the Algolia Hacker News API with SSRF guard,
 * timeout, bounded retry on transient 5xx/429/network errors, and clear errors.
 */
export async function hnRequestJson<T>(
  endpointPath: string,
  options: HnFetchOptions = {},
): Promise<T> {
  const base = normalizeApiBase(options.apiBaseUrl);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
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
          accept: "application/json",
          "user-agent": USER_AGENT,
        },
        timeoutMs,
        providerLabel: "Hacker News",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new HackerNewsApiError(`Hacker News 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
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
        throw new HackerNewsApiError("Hacker News API 请求过于频繁（HTTP 429），请稍后重试。", 429);
      }

      throw new HackerNewsApiError(`Hacker News API 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof HackerNewsApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new HackerNewsApiError(`连接 Hacker News 失败：${msg}`);
}

export function isHnQuestionTitle(title:string):boolean{
  // A visible question mark is a lexical filter, not a claim about the
  // author's intent. Do not mistake a URL query string for a question.
  return /[?？]/u.test(title.replace(/(?:https?:\/\/|www\.)\S+/gi,""));
}

export function normalizeHnHits(
  raw: unknown,
  options: { minPoints?: number; limit?: number; questionTitlesOnly?: boolean } = {},
): HnStory[] {
  const container = asRecord(raw);
  const hits = Array.isArray(raw) ? raw : Array.isArray(container?.hits) ? container.hits : [];
  const minPoints = clampInt(options.minPoints, 0, 0, 50_000);
  const limit = clampInt(options.limit, 10, 1, 30);

  const out: HnStory[] = [];
  const seen = new Set<string>();
  for (const entry of hits) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = str(item.objectID) || (typeof item.story_id === "number" ? String(item.story_id) : "");
    const title = str(item.title) || str(item.story_title);
    if (!id || !title || seen.has(id)) continue;
    if (options.questionTitlesOnly && !isHnQuestionTitle(title)) continue;
    const points = clampInt(item.points, 0, 0, 1_000_000);
    if (points < minPoints) continue;
    seen.add(id);

    const hnUrl = `${HN_ITEM_URL}${encodeURIComponent(id)}`;
    const rawUrl = str(item.url) || str(item.story_url);
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : hnUrl;
    const rawText = str(item.story_text) || str(item.comment_text);
    const text = rawText ? stripHtml(rawText).slice(0, 2_500) : "";
    const tags = Array.isArray(item._tags)
      ? item._tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
      : [];

    out.push({
      id,
      title,
      url,
      hnUrl,
      author: str(item.author) || undefined,
      points,
      comments: clampInt(item.num_comments, 0, 0, 1_000_000),
      text,
      tags,
      publishedAt: parseTimestamp(item.created_at, item.created_at_i),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function storyToItem(story: HnStory): SourceItem {
  const meta = [
    `分数: ${story.points}`,
    `评论: ${story.comments}`,
    story.author ? `作者: ${story.author}` : "",
    story.url !== story.hnUrl ? `讨论: ${story.hnUrl}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const abstract = [meta, story.text].filter(Boolean).join("\n\n") || undefined;
  return {
    externalId: `hn:${story.id}`,
    title: story.title.slice(0, 200),
    url: story.url,
    abstract,
    publishedAt: story.publishedAt,
  };
}

export async function fetchHnStories(
  params: {
    feed?: HnFeedKind;
    query?: string;
    minPoints?: number;
    limit?: number;
    sortBy?: "relevance" | "date";
    questionTitlesOnly?: boolean;
  },
  options: HnFetchOptions = {},
): Promise<HnStory[]> {
  const feed = normalizeHnFeed(params.feed);
  const query = str(params.query);
  const minPoints = clampInt(params.minPoints, 0, 0, 50_000);
  const limit = clampInt(params.limit, 10, 1, 30);

  const search = new URLSearchParams();
  search.set("hitsPerPage", String(Math.min(50, Math.max(limit * 2, 15))));

  let endpoint = "/search";
  if (feed === "front_page") {
    search.set("tags", "front_page");
  } else if (feed === "show_hn") {
    endpoint = "/search_by_date";
    search.set("tags", "show_hn");
  } else if (feed === "ask_hn") {
    endpoint = "/search_by_date";
    search.set("tags", "ask_hn");
  } else if (feed === "latest") {
    endpoint = "/search_by_date";
    search.set("tags", "story");
  } else {
    endpoint = params.sortBy === "relevance" ? "/search" : "/search_by_date";
    search.set("tags", "story");
  }

  if (query) search.set("query", query);
  if (minPoints > 0) search.set("numericFilters", `points>=${minPoints}`);

  const payload = await hnRequestJson<unknown>(`${endpoint}?${search.toString()}`, options);
  return normalizeHnHits(payload, { minPoints, limit, questionTitlesOnly:feed==="ask_hn"&&params.questionTitlesOnly===true });
}

export async function fetchHackerNewsSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<HnFetchOptions, "apiBaseUrl"> = {},
): Promise<SourceItem[]> {
  const feed = normalizeHnFeed(source.config.feed);
  const query = str(source.config.query) || undefined;
  if (feed === "search" && !query) {
    throw new HackerNewsApiError("Hacker News 关键词追踪（feed=search）需要填写关键词 query。");
  }
  const defaultMin = clampInt(pluginConfig.defaultMinPoints, 50, 0, 5_000);
  const minPoints = clampInt(source.config.minPoints, defaultMin, 0, 5_000);
  const maxItems = clampInt(source.config.maxItems, 10, 1, 30);

  const stories = await fetchHnStories(
    { feed, query, minPoints, limit: maxItems, sortBy: feed === "search" ? "date" : undefined },
    { ...options, apiBaseUrl: normalizeApiBase(pluginConfig.apiBaseUrl) },
  );
  return stories.map(storyToItem);
}

export async function testHackerNewsConnection(
  context: Pick<PluginToolContext, "config">,
  options: Omit<HnFetchOptions, "apiBaseUrl"> = {},
): Promise<PluginTestResult> {
  const apiBaseUrl = normalizeApiBase(context.config.apiBaseUrl);
  try {
    const stories = await fetchHnStories(
      { feed: "front_page", minPoints: 0, limit: 1 },
      { ...options, apiBaseUrl },
    );
    if (!stories.length) {
      return { ok: true, message: "Hacker News API 连接正常（当前返回 0 条）", detail: { count: 0 } };
    }
    const top = stories[0];
    return {
      ok: true,
      message: `Hacker News 连接正常，当前头条：${top.title.slice(0, 60)}（${top.points} 分 / ${top.comments} 评论）`,
      detail: { topId: top.id, points: top.points, comments: top.comments },
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function formatStoryLine(story: HnStory): string {
  const when = story.publishedAt ? story.publishedAt.slice(0, 10) : "";
  const head = `- [${story.points}分 · ${story.comments}评] ${story.title}${when ? ` (${when})` : ""}`;
  const link = story.url !== story.hnUrl ? `  ${story.url} | 讨论: ${story.hnUrl}` : `  ${story.hnUrl}`;
  const snippet = story.text ? `  ${story.text.replace(/\s+/g, " ").slice(0, 200)}` : "";
  return [head, link, snippet].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const hackernewsPlugin: PluginManifest = {
  id: "hackernews",
  name: "Hacker News",
  description: "接入 Hacker News 官方检索接口，追踪首页热门、Show HN / Ask HN 与关键词讨论。",
  icon: "🟧",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "无需 API Key 即可紧跟全球硅谷技术趋势、开源发布（Show HN）与深度工程讨论。",
  setupHint: "免配置即可使用；可在来源设置里指定板块（首页 / Show HN / Ask HN / 关键词）与最低分数阈值。",
  fields: [
    {
      key: "defaultMinPoints",
      label: "默认最低分数阈值",
      type: "number",
      default: 50,
      min: 0,
      max: 5000,
      hint: "过滤低热度噪音帖，默认 50 分。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_HN_API_BASE,
      placeholder: DEFAULT_HN_API_BASE,
      hint: "默认 Algolia 官方 Hacker News API；如需代理可替换为公网 HTTPS 地址。",
    },
  ],
  source: {
    types: ["hackernews"],
    label: "Hacker News",
    description: "按板块或关键词轮询 Hacker News 热门与最新帖子。",
    observe: "poll",
    sourceFields: [
      {
        key: "feed",
        label: "板块 / 模式",
        type: "select",
        default: "front_page",
        options: [
          { value: "front_page", label: "首页热门（Front Page）" },
          { value: "show_hn", label: "Show HN（新项目发布）" },
          { value: "ask_hn", label: "Ask HN（问答讨论）" },
          { value: "latest", label: "最新故事（按时间）" },
          { value: "search", label: "关键词追踪（需填关键词）" },
        ],
      },
      {
        key: "query",
        label: "关键词（可选，search 模式必填）",
        type: "text",
        placeholder: "LLM agent 或 SQLite",
      },
      {
        key: "minPoints",
        label: "最低分数（Points）",
        type: "number",
        default: 50,
        min: 0,
        max: 5000,
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 10,
        min: 1,
        max: 30,
      },
    ],
    fetch: ({ source, config }) => fetchHackerNewsSourceItems(source, config),
  },
  tools: [
    {
      name: "hn_top_stories",
      label: "查 HN 热门帖子",
      description: "Fetch current Hacker News front page, Show HN, Ask HN, or latest stories with optional point threshold. Ask HN 也包含陈述，选问题时可用 questionTitlesOnly 并逐条确认提问。",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          feed: { type: "string", enum: ["front_page", "show_hn", "ask_hn", "latest"], description: "Feed kind (default front_page)" },
          questionTitlesOnly: { type:"boolean", description:"For ask_hn only. Use true to select actual question candidates by visible question marks in titles before limiting. Keep off for an unfiltered feed." },
          minPoints: { type: "number", description: "Minimum points filter (default plugin setting)" },
          limit: { type: "number", description: "Max stories (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const feed = normalizeHnFeed(args.feed ?? "front_page");
        const questionTitlesOnly=args.questionTitlesOnly===true;
        if(questionTitlesOnly&&feed!=="ask_hn")return toolFail("标题问号筛选只适用于 ask_hn。");
        const defaultMin = clampInt(context.config.defaultMinPoints, 50, 0, 5_000);
        const minPoints = clampInt(args.minPoints, defaultMin, 0, 5_000);
        const limit = clampInt(args.limit, 10, 1, 20);
        const stories = await fetchHnStories(
          { feed: feed === "search" ? "front_page" : feed, minPoints, limit, questionTitlesOnly },
          { apiBaseUrl: normalizeApiBase(context.config.apiBaseUrl) },
        );
        if(stories.length)context.onObservation?.({kind:"score",scope:JSON.stringify([feed,minPoints,limit,questionTitlesOnly]),
          items:stories.map(s=>({key:s.id,value:s.points}))});
        if(questionTitlesOnly){
          return toolOk(`Hacker News（ask_hn，本页 ≥${minPoints} 分，标题含问号的候选 ${stories.length} 条，按原顺序）。需按原文确认具体提问。\n${stories.map(formatStoryLine).join("\n")}`);
        }
        if (!stories.length) return toolOk(`Hacker News（${feed}，≥${minPoints} 分）暂无符合条件的帖子。`);
        return toolOk(`Hacker News（${feed}，共 ${stories.length} 条）：\n${stories.map(formatStoryLine).join("\n")}`);
      },
    },
    {
      name: "hn_search",
      keywords: "hacker news hn 技术论坛 技术社区",
      label: "搜索 Hacker News",
      description: "Search Hacker News stories by keyword, sorted by relevance or date, with optional minimum points.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keywords (required)" },
          sortBy: { type: "string", enum: ["relevance", "date"], description: "Sort order (default relevance)" },
          minPoints: { type: "number", description: "Minimum points filter (default 0)" },
          limit: { type: "number", description: "Max stories (1-20, default 10)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const query = str(args.query);
        if (!query) return toolFail("需要提供搜索关键词 query。");
        const sortBy = str(args.sortBy).toLowerCase() === "date" ? "date" : "relevance";
        const minPoints = clampInt(args.minPoints, 0, 0, 5_000);
        const limit = clampInt(args.limit, 10, 1, 20);
        const stories = await fetchHnStories(
          { feed: "search", query, sortBy, minPoints, limit },
          { apiBaseUrl: normalizeApiBase(context.config.apiBaseUrl) },
        );
        if (!stories.length) return toolOk(`在 Hacker News 没有搜到与「${query}」相关的帖子。`);
        return toolOk(`Hacker News 搜索「${query}」（共 ${stories.length} 条）：\n${stories.map(formatStoryLine).join("\n")}`);
      },
    },
  ],
  workerInstructions:
    "【Hacker News 插件】\n" +
    "- 重点提炼文章核心观点、工程价值及 HN 社区热度（分数与评论数），优先区分原创项目（Show HN）与观点讨论（Ask HN）。\n" +
    "- 如需交叉验证同类讨论可调用 hn_search，如需读原文细节可调用 web_fetch；不要编造未出现的分数或评论观点。",
  chatHint: "可浏览 Hacker News 首页热门、Show HN / Ask HN，并按关键词检索技术讨论。",
  test: (context) => testHackerNewsConnection(context),
};
