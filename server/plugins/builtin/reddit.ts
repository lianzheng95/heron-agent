import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { VERSION } from "../../version.js";

export const DEFAULT_REDDIT_BASE = "https://www.reddit.com";
export const REDDIT_OAUTH_BASE = "https://oauth.reddit.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type RedditSortKind = "hot" | "new" | "top" | "rising";
export type RedditSearchSort = "relevance" | "hot" | "top" | "new" | "comments";
export type RedditTimeRange = "hour" | "day" | "week" | "month" | "year" | "all";

export interface RedditFetchOptions {
  baseUrl?: string;
  oauthToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface RedditPost {
  id: string;
  subreddit: string;
  title: string;
  author?: string;
  score: number;
  comments: number;
  flair?: string;
  selftext: string;
  permalink: string;
  url: string;
  stickied: boolean;
  publishedAt?: string;
}

export class RedditApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "RedditApiError";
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

function resolveBaseUrl(rawBase: unknown, oauthToken?: string): string {
  const explicit = str(rawBase).replace(/\/+$/, "");
  if (explicit && explicit !== DEFAULT_REDDIT_BASE) return explicit;
  return oauthToken ? REDDIT_OAUTH_BASE : DEFAULT_REDDIT_BASE;
}

function resolveOAuthToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.oauthToken) || str(process.env.REDDIT_OAUTH_TOKEN);
  return candidate || undefined;
}

/**
 * Parse `"LocalLLaMA"`, `"r/LocalLLaMA"`, or `"https://www.reddit.com/r/LocalLLaMA/hot"`
 * into a validated subreddit name. Rejects invalid names and traversal.
 */
export function parseSubreddit(raw: unknown): string | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname.split("/").filter(Boolean);
      const rIdx = parts.findIndex((segment) => segment.toLowerCase() === "r");
      if (rIdx < 0 || !parts[rIdx + 1]) return undefined;
      text = parts[rIdx + 1];
    } catch {
      return undefined;
    }
  }
  text = text.replace(/^\/+/, "").replace(/^r\//i, "").replace(/\/.*$/, "").trim();
  if (!/^[A-Za-z0-9_]{2,24}$/.test(text)) return undefined;
  return text;
}

export function normalizeRedditSort(raw: unknown): RedditSortKind {
  const value = str(raw).toLowerCase();
  if (value === "hot" || value === "new" || value === "top" || value === "rising") return value;
  return "hot";
}

export function normalizeRedditTimeRange(raw: unknown): RedditTimeRange {
  const value = str(raw).toLowerCase();
  if (value === "hour" || value === "day" || value === "week" || value === "month" || value === "year" || value === "all") {
    return value;
  }
  return "day";
}

export function resolveSubredditFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseSubreddit(explicit);
  if (direct) return direct;
  const fromConfig = parseSubreddit(context.config.defaultSubreddit);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "reddit") continue;
    const fromSource = parseSubreddit(source.config.subreddit);
    if (fromSource) return fromSource;
  }
  return undefined;
}

/**
 * Resilient HTTP GET against Reddit JSON API with SSRF guard, polite User-Agent,
 * timeout, bounded retry on 5xx/429/network errors, and clear Chinese errors.
 */
export async function redditRequestJson<T>(
  endpointPath: string,
  options: RedditFetchOptions & { subredditLabel?: string } = {},
): Promise<T> {
  const base = resolveBaseUrl(options.baseUrl, options.oauthToken);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": `desktop:heron-agent:v${VERSION} (local personal agent)`,
  };
  if (options.oauthToken) headers.authorization = `Bearer ${options.oauthToken}`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers,
        timeoutMs,
        providerLabel: "Reddit",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new RedditApiError(`Reddit 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 401) {
        throw new RedditApiError("Reddit OAuth Token 无效或已过期：请在「插件 → Reddit 社区动态」检查凭据。", 401);
      }
      if (response.status === 403) {
        const sub = options.subredditLabel ? ` r/${options.subredditLabel}` : "";
        throw new RedditApiError(
          `Reddit 拒绝访问${sub}（HTTP 403）：可能是私密社区或匿名 IP 受限，可在插件设置里配置 OAuth Token。`,
          403,
        );
      }
      if (response.status === 404) {
        const sub = options.subredditLabel ? ` r/${options.subredditLabel}` : "";
        throw new RedditApiError(`找不到 Reddit 社区${sub}（HTTP 404），请检查 Subreddit 名称。`, 404);
      }
      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new RedditApiError("Reddit API 触发限流（HTTP 429），请稍后重试或配置 OAuth Token。", 429);
      }

      throw new RedditApiError(`Reddit API 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof RedditApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new RedditApiError(`连接 Reddit 失败：${msg}`);
}

export function normalizeRedditListing(
  raw: unknown,
  options: { minScore?: number; includeStickied?: boolean; query?: string; limit?: number } = {},
): RedditPost[] {
  const root = asRecord(raw);
  const data = asRecord(root?.data);
  const children = Array.isArray(data?.children) ? data.children : [];
  const minScore = clampInt(options.minScore, 0, 0, 1_000_000);
  const includeStickied = Boolean(options.includeStickied);
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 10, 1, 30);

  const out: RedditPost[] = [];
  const seen = new Set<string>();
  for (const child of children) {
    const post = asRecord(asRecord(child)?.data);
    if (!post) continue;
    const id = str(post.id);
    const title = str(post.title);
    if (!id || !title || seen.has(id)) continue;

    const stickied = Boolean(post.stickied);
    if (stickied && !includeStickied) continue;

    const rawScore = Number(post.score ?? post.ups ?? 0);
    const score = Number.isFinite(rawScore) ? Math.floor(rawScore) : 0;
    if (score < minScore) continue;

    const selftext = str(post.selftext).replace(/\r\n/g, "\n");
    const flair = str(post.link_flair_text) || undefined;
    if (query) {
      const haystack = `${title}\n${selftext}\n${flair ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const permalinkPath = str(post.permalink);
    const permalink = permalinkPath
      ? `${DEFAULT_REDDIT_BASE}${permalinkPath.startsWith("/") ? permalinkPath : `/${permalinkPath}`}`
      : `${DEFAULT_REDDIT_BASE}/comments/${encodeURIComponent(id)}`;
    const rawUrl = str(post.url);
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : permalink;
    const createdUtc = Number(post.created_utc);
    const publishedAt = Number.isFinite(createdUtc) && createdUtc > 0 ? new Date(createdUtc * 1000).toISOString() : undefined;

    seen.add(id);
    out.push({
      id,
      subreddit: str(post.subreddit) || "reddit",
      title,
      author: str(post.author) || undefined,
      score,
      comments: clampInt(post.num_comments, 0, 0, 1_000_000),
      flair,
      selftext: selftext.slice(0, 3_000),
      permalink,
      url,
      stickied,
      publishedAt,
    });
    if (out.length >= limit) break;
  }
  return out;
}

function postToItem(post: RedditPost): SourceItem {
  const meta = [
    `r/${post.subreddit}`,
    `赞: ${post.score}`,
    `评论: ${post.comments}`,
    post.flair ? `标签: ${post.flair}` : "",
    post.author ? `u/${post.author}` : "",
    post.url !== post.permalink ? `讨论: ${post.permalink}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    externalId: `reddit:${post.id}`,
    title: `[r/${post.subreddit}] ${post.title}`.slice(0, 200),
    url: post.url,
    abstract: [meta, post.selftext].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: post.publishedAt,
  };
}

export async function fetchRedditSubreddit(
  subredditRaw: unknown,
  params: {
    sort?: RedditSortKind;
    timeRange?: RedditTimeRange;
    query?: string;
    minScore?: number;
    includeStickied?: boolean;
    limit?: number;
  } = {},
  options: RedditFetchOptions = {},
): Promise<{ subreddit: string; posts: RedditPost[] }> {
  const subreddit = parseSubreddit(subredditRaw);
  if (!subreddit) {
    throw new RedditApiError("Subreddit 格式无效：请填写社区名（例如 LocalLLaMA 或 r/MachineLearning）。");
  }
  const sort = normalizeRedditSort(params.sort);
  const timeRange = normalizeRedditTimeRange(params.timeRange);
  const limit = clampInt(params.limit, 10, 1, 30);
  const fetchLimit = Math.min(50, Math.max(limit * 2, 15));

  const query = new URLSearchParams({ limit: String(fetchLimit), raw_json: "1" });
  if (sort === "top") query.set("t", timeRange);

  const payload = await redditRequestJson<unknown>(`/r/${encodeURIComponent(subreddit)}/${sort}.json?${query.toString()}`, {
    ...options,
    subredditLabel: subreddit,
  });
  return {
    subreddit,
    posts: normalizeRedditListing(payload, {
      minScore: params.minScore,
      includeStickied: params.includeStickied,
      query: params.query,
      limit,
    }),
  };
}

export async function searchRedditPosts(
  params: {
    query: string;
    subreddit?: string;
    sort?: RedditSearchSort;
    timeRange?: RedditTimeRange;
    minScore?: number;
    limit?: number;
  },
  options: RedditFetchOptions = {},
): Promise<{ subreddit?: string; posts: RedditPost[] }> {
  const q = str(params.query);
  if (!q) throw new RedditApiError("搜索 Reddit 需要提供关键词 query。");
  let subreddit: string | undefined;
  if (params.subreddit && str(params.subreddit)) {
    subreddit = parseSubreddit(params.subreddit);
    if (!subreddit) throw new RedditApiError("Subreddit 格式无效（例如 LocalLLaMA）。");
  }
  const sortRaw = str(params.sort).toLowerCase();
  const sort: RedditSearchSort =
    sortRaw === "hot" || sortRaw === "top" || sortRaw === "new" || sortRaw === "comments" ? sortRaw : "relevance";
  const timeRange = normalizeRedditTimeRange(params.timeRange ?? "week");
  const limit = clampInt(params.limit, 10, 1, 30);

  const search = new URLSearchParams({
    q,
    sort,
    t: timeRange,
    limit: String(Math.min(50, Math.max(limit * 2, 15))),
    raw_json: "1",
  });
  if (subreddit) search.set("restrict_sr", "1");

  const endpoint = subreddit
    ? `/r/${encodeURIComponent(subreddit)}/search.json?${search.toString()}`
    : `/search.json?${search.toString()}`;
  const payload = await redditRequestJson<unknown>(endpoint, { ...options, subredditLabel: subreddit });
  return {
    subreddit,
    posts: normalizeRedditListing(payload, {
      minScore: params.minScore,
      includeStickied: true,
      limit,
    }),
  };
}

export async function fetchRedditSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<RedditFetchOptions, "baseUrl" | "oauthToken"> = {},
): Promise<SourceItem[]> {
  const subreddit = parseSubreddit(source.config.subreddit);
  if (!subreddit) throw new RedditApiError("Reddit 来源缺少有效的 Subreddit 名称。");
  const { posts } = await fetchRedditSubreddit(
    subreddit,
    {
      sort: normalizeRedditSort(source.config.sort),
      timeRange: normalizeRedditTimeRange(source.config.timeRange),
      query: str(source.config.query) || undefined,
      minScore: clampInt(source.config.minScore, 10, 0, 100_000),
      includeStickied: Boolean(source.config.includeStickied),
      limit: clampInt(source.config.maxItems, 10, 1, 30),
    },
    {
      ...options,
      baseUrl: str(pluginConfig.baseUrl) || undefined,
      oauthToken: resolveOAuthToken(pluginConfig),
    },
  );
  return posts.map(postToItem);
}

export async function testRedditConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<RedditFetchOptions, "baseUrl" | "oauthToken"> = {},
): Promise<PluginTestResult> {
  const subreddit = resolveSubredditFromContext(context) ?? "programming";
  try {
    const { posts } = await fetchRedditSubreddit(
      subreddit,
      { sort: "hot", minScore: 0, includeStickied: true, limit: 1 },
      {
        ...options,
        baseUrl: str(context.config.baseUrl) || undefined,
        oauthToken: resolveOAuthToken(context.config),
      },
    );
    if (!posts.length) {
      return { ok: true, message: `Reddit 连接正常（r/${subreddit} 当前返回 0 条）`, detail: { subreddit, count: 0 } };
    }
    return {
      ok: true,
      message: `Reddit 连接正常（r/${subreddit}），热门帖：${posts[0].title.slice(0, 60)}（▲ ${posts[0].score}）`,
      detail: { subreddit, topId: posts[0].id, score: posts[0].score },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatPostLine(post: RedditPost): string {
  const flair = post.flair ? ` [${post.flair}]` : "";
  const head = `- [▲${post.score} · ${post.comments}评] r/${post.subreddit}${flair} ${post.title}`;
  const link = post.url !== post.permalink ? `  ${post.url} | 讨论: ${post.permalink}` : `  ${post.permalink}`;
  const snippet = post.selftext ? `  ${post.selftext.replace(/\s+/g, " ").slice(0, 200)}` : "";
  return [head, link, snippet].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const redditPlugin: PluginManifest = {
  id: "reddit",
  name: "Reddit 社区动态",
  description: "订阅指定 Subreddit（如 r/LocalLLaMA、r/MachineLearning）的热门/最新帖子，支持关键词与最低点赞过滤。",
  icon: "👽",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "捕捉垂直技术与兴趣社区的一手实战经验、开源评测与社区高赞讨论。",
  setupHint: "公开 Subreddit 免配置即可使用；如遇到限流或 403，可在插件设置中填入可选 OAuth Token。",
  fields: [
    {
      key: "defaultSubreddit",
      label: "默认 Subreddit（可选）",
      type: "text",
      placeholder: "LocalLLaMA 或 MachineLearning",
      hint: "在对话里直接问「Reddit 上最近在聊什么」时使用；不填则自动使用已添加的第一个 Reddit 来源。",
    },
    {
      key: "oauthToken",
      label: "OAuth Bearer Token（可选）",
      type: "password",
      secret: true,
      placeholder: "可选，提升配额并走 oauth.reddit.com",
      hint: "仅保存在本地 config.json，不返回前端。",
    },
    {
      key: "baseUrl",
      label: "站点地址（可选）",
      type: "url",
      default: DEFAULT_REDDIT_BASE,
      placeholder: DEFAULT_REDDIT_BASE,
      hint: "默认 https://www.reddit.com；配置 OAuth Token 时自动使用 oauth.reddit.com。",
    },
  ],
  source: {
    types: ["reddit"],
    label: "Reddit Subreddit",
    description: "按 Subreddit 轮询热门、最新或高分精选帖子。",
    observe: "poll",
    sourceFields: [
      {
        key: "subreddit",
        label: "Subreddit 名称",
        type: "text",
        required: true,
        placeholder: "LocalLLaMA 或 https://www.reddit.com/r/LocalLLaMA",
      },
      {
        key: "sort",
        label: "排序方式",
        type: "select",
        default: "hot",
        options: [
          { value: "hot", label: "热门（Hot）" },
          { value: "new", label: "最新（New）" },
          { value: "top", label: "高分精选（Top）" },
          { value: "rising", label: "上升趋势（Rising）" },
        ],
      },
      {
        key: "timeRange",
        label: "时间范围（Top 模式）",
        type: "select",
        default: "day",
        options: [
          { value: "hour", label: "近 1 小时" },
          { value: "day", label: "今天" },
          { value: "week", label: "本周" },
          { value: "month", label: "本月" },
          { value: "all", label: "全部时间" },
        ],
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "agent 或 quantize",
      },
      {
        key: "minScore",
        label: "最低点赞数（Score）",
        type: "number",
        default: 10,
        min: 0,
        max: 100000,
      },
      {
        key: "includeStickied",
        label: "包含置顶公告帖",
        type: "boolean",
        default: false,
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
    fetch: ({ source, config }) => fetchRedditSourceItems(source, config),
  },
  tools: [
    {
      name: "reddit_subreddit",
      label: "查 Reddit 社区帖",
      description: "Fetch posts from a subreddit sorted by hot, new, top, or rising with optional minimum score.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          subreddit: { type: "string", description: "Subreddit name or URL (optional if defaultSubreddit or a reddit source exists)" },
          sort: { type: "string", enum: ["hot", "new", "top", "rising"], description: "Listing sort (default hot)" },
          timeRange: { type: "string", enum: ["hour", "day", "week", "month", "year", "all"], description: "Time range for top sort (default day)" },
          minScore: { type: "number", description: "Minimum upvotes (default 0)" },
          limit: { type: "number", description: "Max posts (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const sub = resolveSubredditFromContext(context, args.subreddit);
        if (!sub) {
          return toolFail("需要提供 subreddit（例如 LocalLLaMA），或在插件中设置默认社区 / 添加 Reddit 来源。");
        }
        try {
          const { subreddit, posts } = await fetchRedditSubreddit(
            sub,
            {
              sort: normalizeRedditSort(args.sort),
              timeRange: normalizeRedditTimeRange(args.timeRange),
              minScore: clampInt(args.minScore, 0, 0, 100_000),
              limit: clampInt(args.limit, 10, 1, 20),
            },
            {
              baseUrl: str(context.config.baseUrl) || undefined,
              oauthToken: resolveOAuthToken(context.config),
            },
          );
          if (!posts.length) return toolOk(`r/${subreddit} 暂无符合条件的帖子。`);
          return toolOk(`r/${subreddit} 最近 ${posts.length} 条帖子：\n${posts.map(formatPostLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "reddit_search",
      label: "搜索 Reddit 讨论",
      description: "Search Reddit posts globally or within a specific subreddit by keyword.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keyword (required)" },
          subreddit: { type: "string", description: "Optional subreddit to restrict search to" },
          sort: { type: "string", enum: ["relevance", "hot", "top", "new", "comments"], description: "Sort order (default relevance)" },
          timeRange: { type: "string", enum: ["hour", "day", "week", "month", "year", "all"], description: "Time range (default week)" },
          minScore: { type: "number", description: "Minimum upvotes (default 0)" },
          limit: { type: "number", description: "Max posts (1-20, default 10)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const { subreddit, posts } = await searchRedditPosts(
            {
              query: str(args.query),
              subreddit: str(args.subreddit) || undefined,
              sort: str(args.sort) as RedditSearchSort,
              timeRange: normalizeRedditTimeRange(args.timeRange ?? "week"),
              minScore: clampInt(args.minScore, 0, 0, 100_000),
              limit: clampInt(args.limit, 10, 1, 20),
            },
            {
              baseUrl: str(context.config.baseUrl) || undefined,
              oauthToken: resolveOAuthToken(context.config),
            },
          );
          const scope = subreddit ? `r/${subreddit}` : "全站";
          if (!posts.length) return toolOk(`在 Reddit（${scope}）没有搜到与「${str(args.query)}」相关的帖子。`);
          return toolOk(`Reddit（${scope}）搜索「${str(args.query)}」结果（共 ${posts.length} 条）：\n${posts.map(formatPostLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Reddit 社区插件】\n" +
    "- 重点区分社区实测经验、工具发布、问答求助与主观吐槽，提炼核心结论及点赞/评论热度。\n" +
    "- 如需查找同类经验贴可调用 reddit_search；不要编造未出现的评论区观点。",
  chatHint: "可订阅指定 Subreddit 热门/最新帖子，并按关键词搜索 Reddit 社区讨论。",
  test: (context) => testRedditConnection(context),
};
