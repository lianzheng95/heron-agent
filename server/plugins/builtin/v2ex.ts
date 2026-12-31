import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_V2EX_BASE = "https://www.v2ex.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type V2exFeedKind = "hot" | "latest" | "node";

export interface V2exFetchOptions {
  baseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface V2exTopic {
  id: string;
  title: string;
  url: string;
  content: string;
  replies: number;
  author?: string;
  nodeName?: string;
  nodeTitle?: string;
  publishedAt?: string;
}

export class V2exApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "V2exApiError";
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

function resolveBaseUrl(rawBase: unknown): string {
  const explicit = str(rawBase).replace(/\/+$/, "");
  return explicit || DEFAULT_V2EX_BASE;
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.V2EX_TOKEN);
  return candidate || undefined;
}

function stripBasicHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

/**
 * Parse `"programmer"`, `"go/programmer"`, or `"https://www.v2ex.com/go/programmer?p=2"`
 * into a validated V2EX node slug. Rejects traversal and invalid characters.
 */
export function parseV2exNode(raw: unknown): string | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname.split("/").filter(Boolean);
      const goIdx = parts.findIndex((segment) => segment.toLowerCase() === "go");
      if (goIdx < 0 || !parts[goIdx + 1]) return undefined;
      text = parts[goIdx + 1];
    } catch {
      return undefined;
    }
  }
  text = text.replace(/^\/+/, "").replace(/^go\//i, "").replace(/[/?#].*$/, "").trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(text)) return undefined;
  return text;
}

export function normalizeV2exFeed(raw: unknown): V2exFeedKind {
  const value = str(raw).toLowerCase();
  if (value === "hot" || value === "latest" || value === "node") return value;
  return "hot";
}

export function resolveNodeFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseV2exNode(explicit);
  if (direct) return direct;
  const fromConfig = parseV2exNode(context.config.defaultNode);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "v2ex") continue;
    const fromSource = parseV2exNode(source.config.node);
    if (fromSource) return fromSource;
  }
  return undefined;
}

/**
 * Resilient HTTP GET against V2EX v1/v2 JSON API with SSRF guard,
 * timeout, bounded retries on 502/503/504/429/network errors, and clear Chinese errors.
 */
export async function v2exRequestJson<T>(
  endpointPath: string,
  options: V2exFetchOptions & { nodeLabel?: string; useBearerToken?: boolean } = {},
): Promise<T> {
  const base = resolveBaseUrl(options.baseUrl);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": `${USER_AGENT} (local personal agent)`,
  };
  if (options.useBearerToken && options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers,
        timeoutMs,
        providerLabel: "V2EX",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new V2exApiError(`V2EX 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 401) {
        throw new V2exApiError(
          "V2EX Personal Access Token 无效或已过期：请在「插件 → V2EX 技术社区」检查凭据。",
          401,
        );
      }
      if (response.status === 403) {
        const nodeText = options.nodeLabel ? `节点 ${options.nodeLabel} ` : "";
        throw new V2exApiError(
          `V2EX 拒绝访问${nodeText}（HTTP 403）：可能是节点需要登录或访问受限，可尝试配置 Personal Access Token。`,
          403,
        );
      }
      if (response.status === 404) {
        const nodeText = options.nodeLabel ? `「${options.nodeLabel}」` : "";
        throw new V2exApiError(`找不到 V2EX 节点${nodeText}或接口（HTTP 404），请检查节点名（如 programmer、create）。`, 404);
      }
      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new V2exApiError("V2EX API 触发限流（HTTP 429），请稍后重试或配置 Personal Access Token。", 429);
      }

      throw new V2exApiError(`V2EX API 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof V2exApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new V2exApiError(`连接 V2EX 失败：${msg}`);
}

/**
 * Normalize both V2EX v1 array payloads and v2 `{ success, result }` envelopes
 * into clean, deduplicated, filtered topic items.
 */
export function normalizeV2exTopics(
  raw: unknown,
  options: { minReplies?: number; query?: string; limit?: number; fallbackNode?: string } = {},
): V2exTopic[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    if (!obj) return [];
    if (obj.success === false) {
      const msg = str(obj.message) || "请求失败";
      throw new V2exApiError(`V2EX 接口返回错误：${msg}`);
    }
    if (obj.status === "error") {
      const msg = str(obj.message) || "请求失败";
      throw new V2exApiError(`V2EX 接口返回错误：${msg}`);
    }
    rows = Array.isArray(obj.result) ? obj.result : [];
  }

  const minReplies = clampInt(options.minReplies, 0, 0, 1_000_000);
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 10, 1, 30);

  const out: V2exTopic[] = [];
  const seen = new Set<string>();
  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    const rawId = item.id;
    const id =
      typeof rawId === "number" && Number.isFinite(rawId)
        ? String(Math.floor(rawId))
        : typeof rawId === "string"
          ? rawId.trim()
          : "";
    const title = str(item.title);
    if (!id || !title || seen.has(id)) continue;

    const replies = clampInt(item.replies, 0, 0, 1_000_000);
    if (replies < minReplies) continue;

    const memberObj = asRecord(item.member);
    const author = str(memberObj?.username) || (typeof item.member === "string" ? item.member.trim() : "") || undefined;
    const nodeObj = asRecord(item.node);
    const nodeName = str(nodeObj?.name) || options.fallbackNode || undefined;
    const nodeTitle = str(nodeObj?.title) || undefined;

    const rawContent = str(item.content).replace(/\r\n/g, "\n");
    const content = (rawContent || stripBasicHtml(str(item.content_rendered))).slice(0, 3_000);

    if (query) {
      const haystack = `${title}\n${content}\n${nodeName ?? ""}\n${nodeTitle ?? ""}\n${author ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const rawUrl = str(item.url);
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `${DEFAULT_V2EX_BASE}/t/${encodeURIComponent(id)}`;
    const createdSec = Number(item.created ?? item.last_touched);
    const publishedAt =
      Number.isFinite(createdSec) && createdSec > 0 ? new Date(createdSec * 1000).toISOString() : undefined;

    seen.add(id);
    out.push({
      id,
      title,
      url,
      content,
      replies,
      author,
      nodeName,
      nodeTitle,
      publishedAt,
    });
    if (out.length >= limit) break;
  }

  return out;
}

function topicToItem(topic: V2exTopic): SourceItem {
  const nodeTag = topic.nodeTitle || topic.nodeName;
  const meta = [
    nodeTag ? `节点: ${nodeTag}${topic.nodeName && topic.nodeTitle && topic.nodeName !== topic.nodeTitle ? ` (${topic.nodeName})` : ""}` : "",
    `回复: ${topic.replies}`,
    topic.author ? `作者: @${topic.author}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    externalId: `v2ex:${topic.id}`,
    title: `${nodeTag ? `[${nodeTag}] ` : ""}${topic.title}`.slice(0, 200),
    url: topic.url,
    abstract: [meta, topic.content].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: topic.publishedAt,
  };
}

export async function fetchV2exTopics(
  params: {
    feed?: V2exFeedKind;
    node?: string;
    query?: string;
    minReplies?: number;
    limit?: number;
  } = {},
  options: V2exFetchOptions = {},
): Promise<{ feed: V2exFeedKind; node?: string; topics: V2exTopic[] }> {
  const feed = normalizeV2exFeed(params.feed);
  const limit = clampInt(params.limit, 10, 1, 30);

  let endpoint: string;
  let node: string | undefined;
  let useBearerToken = false;

  if (feed === "node") {
    node = parseV2exNode(params.node);
    if (!node) {
      throw new V2exApiError("节点模式需要提供有效的 V2EX 节点名（例如 programmer、create、jobs）。");
    }
    if (options.token) {
      endpoint = `/api/v2/nodes/${encodeURIComponent(node)}/topics?p=1`;
      useBearerToken = true;
    } else {
      endpoint = `/api/topics/show.json?node_name=${encodeURIComponent(node)}`;
    }
  } else if (feed === "latest") {
    endpoint = "/api/topics/latest.json";
  } else {
    endpoint = "/api/topics/hot.json";
  }

  const payload = await v2exRequestJson<unknown>(endpoint, {
    ...options,
    nodeLabel: node,
    useBearerToken,
  });

  return {
    feed,
    node,
    topics: normalizeV2exTopics(payload, {
      minReplies: params.minReplies,
      query: params.query,
      limit,
      fallbackNode: node,
    }),
  };
}

export async function fetchV2exSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<V2exFetchOptions, "baseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const feed = normalizeV2exFeed(source.config.feed);
  const node = feed === "node" ? parseV2exNode(source.config.node) ?? parseV2exNode(pluginConfig.defaultNode) : undefined;
  if (feed === "node" && !node) {
    throw new V2exApiError("V2EX 节点来源缺少有效的节点名称（例如 programmer、create）。");
  }
  const { topics } = await fetchV2exTopics(
    {
      feed,
      node,
      query: str(source.config.query) || undefined,
      minReplies: clampInt(source.config.minReplies, 0, 0, 10_000),
      limit: clampInt(source.config.maxItems, 10, 1, 30),
    },
    {
      ...options,
      baseUrl: str(pluginConfig.baseUrl) || undefined,
      token: resolveToken(pluginConfig),
    },
  );
  return topics.map(topicToItem);
}

export async function testV2exConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<V2exFetchOptions, "baseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  const configuredNode = resolveNodeFromContext(context);
  const feed: V2exFeedKind = token || configuredNode ? "node" : "hot";
  const node = feed === "node" ? configuredNode ?? "programmer" : undefined;

  try {
    const { topics } = await fetchV2exTopics(
      { feed, node, limit: 1 },
      {
        ...options,
        baseUrl: str(context.config.baseUrl) || undefined,
        token,
      },
    );
    const scope = feed === "node" ? `节点 ${node}${token ? "（API v2）" : ""}` : "热门主题";
    if (!topics.length) {
      return { ok: true, message: `V2EX 连接正常（${scope}当前返回 0 条）`, detail: { feed, node, count: 0 } };
    }
    return {
      ok: true,
      message: `V2EX 连接正常（${scope}），最新：${topics[0].title.slice(0, 60)}（${topics[0].replies} 回复）`,
      detail: { feed, node, topId: topics[0].id, replies: topics[0].replies },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatTopicLine(topic: V2exTopic): string {
  const tag = topic.nodeTitle || topic.nodeName;
  const head = `- [${topic.replies}评] ${tag ? `[${tag}] ` : ""}${topic.title}${topic.author ? ` (@${topic.author})` : ""}`;
  const link = `  ${topic.url}`;
  const snippet = topic.content ? `  ${topic.content.replace(/\s+/g, " ").slice(0, 180)}` : "";
  return [head, link, snippet].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const v2exPlugin: PluginManifest = {
  id: "v2ex",
  name: "V2EX 技术社区",
  description: "追踪 V2EX 热门主题、最新帖或指定节点（如 programmer / create / jobs）的技术与产品讨论。",
  icon: "💬",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "紧跟中文开发者社区的热门工程实践、独立开发分享、工具推荐与职场动态。",
  setupHint: "热门/最新与公开节点免配置即可使用；可选填入 V2EX Personal Access Token 以启用官方 API v2。",
  fields: [
    {
      key: "defaultNode",
      label: "默认节点（可选）",
      type: "text",
      placeholder: "programmer、create 或 jobs",
      hint: "在对话里直接查 V2EX 节点讨论时作为默认节点；支持直接粘贴 https://www.v2ex.com/go/programmer。",
    },
    {
      key: "token",
      label: "Personal Access Token（可选）",
      type: "password",
      secret: true,
      placeholder: "可选，填写后节点查询走官方 API v2",
      hint: "在 v2ex.com/settings/tokens 生成，仅保存在本地 config.json，不返回前端。",
    },
    {
      key: "baseUrl",
      label: "站点地址（可选）",
      type: "url",
      default: DEFAULT_V2EX_BASE,
      placeholder: DEFAULT_V2EX_BASE,
      hint: "默认 https://www.v2ex.com，可改为自建反代地址。",
    },
  ],
  source: {
    types: ["v2ex"],
    label: "V2EX 技术社区",
    description: "定时轮询 V2EX 热门主题、最新主题或指定节点讨论，支持最低回复数与关键词过滤。",
    observe: "poll",
    sourceFields: [
      {
        key: "feed",
        label: "订阅列表",
        type: "select",
        default: "hot",
        options: [
          { value: "hot", label: "热门主题（Hot）" },
          { value: "latest", label: "最新主题（Latest）" },
          { value: "node", label: "指定节点（Node）" },
        ],
      },
      {
        key: "node",
        label: "节点名称（指定节点模式）",
        type: "text",
        placeholder: "programmer、create、jobs 或 https://www.v2ex.com/go/programmer",
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "AI、Rust、独立开发",
      },
      {
        key: "minReplies",
        label: "最低回复数",
        type: "number",
        default: 0,
        min: 0,
        max: 10000,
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
    fetch: ({ source, config }) => fetchV2exSourceItems(source, config),
  },
  tools: [
    {
      name: "v2ex_topics",
      label: "查 V2EX 主题",
      description: "Fetch V2EX hot topics, latest topics, or topics from a specific node (e.g. programmer, create, jobs).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          feed: { type: "string", enum: ["hot", "latest", "node"], description: "Feed kind (default hot, or node when node is provided)" },
          node: { type: "string", description: "Node slug or URL (e.g. programmer, create, https://www.v2ex.com/go/jobs)" },
          query: { type: "string", description: "Optional keyword filter on title/content/author" },
          minReplies: { type: "number", description: "Minimum reply count (default 0)" },
          limit: { type: "number", description: "Max topics (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitNode = str(args.node);
        const explicitFeed = str(args.feed);
        const feed: V2exFeedKind = explicitFeed
          ? normalizeV2exFeed(explicitFeed)
          : explicitNode
            ? "node"
            : "hot";
        let node: string | undefined;
        if (feed === "node") {
          if (explicitNode) {
            node = parseV2exNode(explicitNode);
            if (!node) {
              return toolFail("节点名格式无效：请填写合法的 V2EX 节点名（如 programmer、create）或 /go/<节点> 链接。");
            }
          } else {
            node = resolveNodeFromContext(context);
            if (!node) {
              return toolFail("节点模式需要提供有效节点名（如 programmer、create），或在插件中配置默认节点。");
            }
          }
        }
        try {
          const { topics } = await fetchV2exTopics(
            {
              feed,
              node,
              query: str(args.query) || undefined,
              minReplies: clampInt(args.minReplies, 0, 0, 10_000),
              limit: clampInt(args.limit, 10, 1, 20),
            },
            {
              baseUrl: str(context.config.baseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          const scope = feed === "node" ? `节点 ${node}` : feed === "latest" ? "最新主题" : "热门主题";
          if(node&&topics.length)context.onObservation?.({kind:"score",scope:"V2EX/"+node,
            items:topics.map(t=>({key:String(t.id),value:t.replies}))});
          if (!topics.length) return toolOk(`V2EX（${scope}）暂无符合条件的主题。`);
          return toolOk(`V2EX ${scope}（共 ${topics.length} 条）：\n${topics.map(formatTopicLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【V2EX 社区插件】\n" +
    "- 提炼帖子里的技术方案、独立产品/工具发布、踩坑经验与高讨论度议题，注明所属节点与回复数。\n" +
    "- 区分客观工程经验与情绪吐槽，不编造帖子中未出现的评论区回复；如需补查同类主题可调用 v2ex_topics。",
  chatHint: "可追踪 V2EX 热门主题、最新主题或指定节点（programmer / create / jobs 等）讨论。",
  test: (context) => testV2exConnection(context),
};
