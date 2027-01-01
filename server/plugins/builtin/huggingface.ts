import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_HF_BASE = "https://huggingface.co";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type HfSourceKind = "daily_papers" | "models" | "datasets";
export type HfSortKind = "trending" | "likes" | "downloads" | "lastModified";

export interface HfFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface HfDailyPaper {
  id: string;
  title: string;
  summary: string;
  aiSummary?: string;
  authors: string[];
  upvotes: number;
  comments: number;
  url: string;
  githubRepo?: string;
  publishedAt?: string;
  submittedOnDailyAt?: string;
}

export interface HfHubEntry {
  kind: "models" | "datasets";
  id: string;
  author?: string;
  likes: number;
  downloads: number;
  pipelineTag?: string;
  libraryName?: string;
  tags: string[];
  url: string;
  lastModified?: string;
}

export class HuggingFaceApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "HuggingFaceApiError";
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

function normalizeBaseUrl(raw: unknown): string {
  const base = str(raw) || DEFAULT_HF_BASE;
  return base.replace(/\/+$/, "");
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.HF_TOKEN) || str(process.env.HUGGINGFACE_TOKEN);
  return candidate || undefined;
}

export function normalizeHfKind(raw: unknown): HfSourceKind {
  const value = str(raw).toLowerCase();
  if (value === "models" || value === "datasets" || value === "daily_papers") return value;
  return "daily_papers";
}

export function normalizeHfSort(raw: unknown): HfSortKind {
  const value = str(raw);
  if (value === "likes" || value === "downloads" || value === "lastModified" || value === "trending") return value;
  return "trending";
}

function sortParamFor(sort: HfSortKind): string {
  if (sort === "trending") return "trendingScore";
  return sort;
}

function validCalendarDate(raw: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return undefined;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function parseIso(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/**
 * Resilient HTTP GET against Hugging Face Hub API with SSRF guard, timeout,
 * bounded retry on transient 5xx/429/network failures, and clear Chinese errors.
 */
export async function hfRequestJson<T>(
  endpointPath: string,
  options: HfFetchOptions = {},
): Promise<T> {
  const base = normalizeBaseUrl(options.apiBaseUrl);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": USER_AGENT,
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers,
        timeoutMs,
        providerLabel: "Hugging Face",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new HuggingFaceApiError(`Hugging Face 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 401) {
        throw new HuggingFaceApiError("Hugging Face Token 无效或已过期：请在「插件 → Hugging Face 论文与模型」检查 Token。", 401);
      }
      if (response.status === 403) {
        throw new HuggingFaceApiError("Hugging Face 拒绝访问（HTTP 403）：可能是受限/私有仓库，请配置有权限的 Access Token。", 403);
      }
      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new HuggingFaceApiError("Hugging Face API 请求过于频繁（HTTP 429），请稍后重试或配置 Token。", 429);
      }

      throw new HuggingFaceApiError(`Hugging Face API 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof HuggingFaceApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new HuggingFaceApiError(`连接 Hugging Face 失败：${msg}`);
}

export function normalizeHfDailyPapers(
  raw: unknown,
  options: { query?: string; minUpvotes?: number; limit?: number; baseUrl?: string } = {},
): HfDailyPaper[] {
  if (!Array.isArray(raw)) return [];
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const minUpvotes = clampInt(options.minUpvotes, 0, 0, 100_000);
  const limit = clampInt(options.limit, 10, 1, 30);
  const query = str(options.query).toLowerCase();

  const out: HfDailyPaper[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const outer = asRecord(entry);
    if (!outer) continue;
    const paper = asRecord(outer.paper) ?? outer;
    const id = str(paper.id);
    const title = str(outer.title) || str(paper.title);
    if (!id || !title || seen.has(id)) continue;

    const upvotes = clampInt(paper.upvotes ?? outer.upvotes, 0, 0, 1_000_000);
    if (upvotes < minUpvotes) continue;

    const summary = str(paper.summary) || str(outer.summary);
    const aiSummary = str(paper.ai_summary) || undefined;
    if (query) {
      const haystack = `${title}\n${summary}\n${aiSummary ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const authors = Array.isArray(paper.authors)
      ? paper.authors
          .map((author) => (typeof author === "string" ? author.trim() : str(asRecord(author)?.name)))
          .filter(Boolean)
          .slice(0, 8)
      : [];
    const githubRepo = str(paper.githubRepo) || undefined;

    seen.add(id);
    out.push({
      id,
      title,
      summary: summary.replace(/\s+/g, " ").slice(0, 2_500),
      aiSummary: aiSummary?.replace(/\s+/g, " ").slice(0, 600),
      authors,
      upvotes,
      comments: clampInt(outer.numComments ?? paper.numComments, 0, 0, 1_000_000),
      url: `${baseUrl}/papers/${encodeURIComponent(id)}`,
      githubRepo: githubRepo && /^https?:\/\//i.test(githubRepo) ? githubRepo : undefined,
      publishedAt: parseIso(outer.publishedAt ?? paper.publishedAt),
      submittedOnDailyAt: parseIso(paper.submittedOnDailyAt ?? outer.submittedOnDailyAt),
    });
  }

  out.sort((left, right) => right.upvotes - left.upvotes);
  return out.slice(0, limit);
}

export function normalizeHfHubEntries(
  raw: unknown,
  options: { kind: "models" | "datasets"; minLikes?: number; limit?: number; baseUrl?: string },
): HfHubEntry[] {
  if (!Array.isArray(raw)) return [];
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const minLikes = clampInt(options.minLikes, 0, 0, 1_000_000);
  const limit = clampInt(options.limit, 10, 1, 30);

  const out: HfHubEntry[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = str(item.id) || str(item.modelId);
    if (!id || seen.has(id)) continue;
    const likes = clampInt(item.likes, 0, 0, 10_000_000);
    if (likes < minLikes) continue;
    seen.add(id);

    const author = str(item.author) || (id.includes("/") ? id.split("/")[0] : undefined);
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0).slice(0, 8)
      : [];
    const urlPath = options.kind === "datasets" ? `/datasets/${id}` : `/${id}`;

    out.push({
      kind: options.kind,
      id,
      author,
      likes,
      downloads: clampInt(item.downloads, 0, 0, 1_000_000_000),
      pipelineTag: str(item.pipeline_tag) || undefined,
      libraryName: str(item.library_name) || undefined,
      tags,
      url: `${baseUrl}${urlPath}`,
      lastModified: parseIso(item.lastModified ?? item.createdAt),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function paperToItem(paper: HfDailyPaper): SourceItem {
  const meta = [
    `点赞: ${paper.upvotes}`,
    paper.comments > 0 ? `讨论: ${paper.comments}` : "",
    paper.authors.length ? `作者: ${paper.authors.slice(0, 4).join(", ")}${paper.authors.length > 4 ? " 等" : ""}` : "",
    paper.githubRepo ? `代码: ${paper.githubRepo}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = paper.aiSummary ? `要点：${paper.aiSummary}\n\n${paper.summary}` : paper.summary;
  return {
    externalId: `hf:paper:${paper.id}`,
    title: `[HF Paper] ${paper.title}`.slice(0, 200),
    url: paper.url,
    abstract: [meta, body].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: paper.publishedAt,
  };
}

function hubEntryToItem(entry: HfHubEntry): SourceItem {
  const prefix = entry.kind === "datasets" ? "dataset" : "model";
  const badge = entry.kind === "datasets" ? "HF Dataset" : "HF Model";
  const meta = [
    `Likes: ${entry.likes}`,
    `Downloads: ${entry.downloads}`,
    entry.pipelineTag ? `任务: ${entry.pipelineTag}` : "",
    entry.libraryName ? `框架: ${entry.libraryName}` : "",
    entry.tags.length ? `标签: ${entry.tags.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    externalId: `hf:${prefix}:${entry.id}`,
    title: `[${badge}] ${entry.id}`.slice(0, 200),
    url: entry.url,
    abstract: meta || undefined,
    publishedAt: entry.lastModified,
  };
}

export async function fetchHfDailyPapers(
  params: { date?: string; query?: string; minUpvotes?: number; limit?: number } = {},
  options: HfFetchOptions = {},
): Promise<HfDailyPaper[]> {
  const search = new URLSearchParams();
  if (params.date) {
    const valid = validCalendarDate(params.date);
    if (!valid) throw new HuggingFaceApiError("date 格式必须为有效的 YYYY-MM-DD（例如 2026-11-30）。");
    search.set("date", valid);
  }
  const qs = search.toString();
  const raw = await hfRequestJson<unknown>(`/api/daily_papers${qs ? `?${qs}` : ""}`, options);
  return normalizeHfDailyPapers(raw, {
    query: params.query,
    minUpvotes: params.minUpvotes,
    limit: params.limit,
    baseUrl: options.apiBaseUrl,
  });
}

export async function fetchHfHubEntries(
  params: {
    kind: "models" | "datasets";
    query?: string;
    author?: string;
    pipelineTag?: string;
    sort?: HfSortKind;
    minLikes?: number;
    limit?: number;
  },
  options: HfFetchOptions = {},
): Promise<HfHubEntry[]> {
  const limit = clampInt(params.limit, 10, 1, 30);
  const sort = normalizeHfSort(params.sort);
  const search = new URLSearchParams({
    sort: sortParamFor(sort),
    direction: "-1",
    limit: String(Math.min(50, Math.max(limit * 2, 15))),
  });
  const query = str(params.query);
  const author = str(params.author);
  const pipelineTag = str(params.pipelineTag);
  if (query) search.set("search", query);
  if (author) search.set("author", author);
  if (params.kind === "models" && pipelineTag) search.set("pipeline_tag", pipelineTag);

  const raw = await hfRequestJson<unknown>(`/api/${params.kind}?${search.toString()}`, options);
  return normalizeHfHubEntries(raw, {
    kind: params.kind,
    minLikes: params.minLikes,
    limit,
    baseUrl: options.apiBaseUrl,
  });
}

export async function fetchHuggingFaceSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<HfFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const kind = normalizeHfKind(source.config.kind);
  const query = str(source.config.query) || undefined;
  const author = str(source.config.author) || undefined;
  const sort = normalizeHfSort(source.config.sort);
  const minUpvotes = clampInt(source.config.minUpvotes, 0, 0, 10_000);
  const maxItems = clampInt(source.config.maxItems, 10, 1, 30);
  const reqOpts: HfFetchOptions = {
    ...options,
    apiBaseUrl: normalizeBaseUrl(pluginConfig.apiBaseUrl),
    token: resolveToken(pluginConfig),
  };

  if (kind === "daily_papers") {
    const papers = await fetchHfDailyPapers({ query, minUpvotes, limit: maxItems }, reqOpts);
    return papers.map(paperToItem);
  }
  const entries = await fetchHfHubEntries(
    { kind, query, author, sort, minLikes: minUpvotes, limit: maxItems },
    reqOpts,
  );
  return entries.map(hubEntryToItem);
}

export async function testHuggingFaceConnection(
  context: Pick<PluginToolContext, "config">,
  options: Omit<HfFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const apiBaseUrl = normalizeBaseUrl(context.config.apiBaseUrl);
  const token = resolveToken(context.config);
  const reqOpts: HfFetchOptions = { ...options, apiBaseUrl, token };

  try {
    if (token) {
      const who = await hfRequestJson<Record<string, unknown>>("/api/whoami-v2", reqOpts);
      const name = str(who?.name) || str(who?.fullname);
      return {
        ok: true,
        message: name ? `已连接 Hugging Face（账号 ${name}）` : "Hugging Face Token 认证成功",
        detail: { name: name || undefined },
      };
    }
    const papers = await fetchHfDailyPapers({ limit: 3 }, reqOpts);
    if (!papers.length) {
      return { ok: true, message: "Hugging Face API 连接正常（今日暂无论文更新）", detail: { count: 0 } };
    }
    return {
      ok: true,
      message: `Hugging Face 连接正常，当前热门论文：${papers[0].title.slice(0, 60)}（▲ ${papers[0].upvotes}）`,
      detail: { topPaperId: papers[0].id, upvotes: papers[0].upvotes },
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function formatPaperLine(paper: HfDailyPaper): string {
  const head = `- [▲${paper.upvotes}] ${paper.title}`;
  const links = [paper.url, paper.githubRepo ? `代码: ${paper.githubRepo}` : ""].filter(Boolean).join(" | ");
  const snippet = (paper.aiSummary ?? paper.summary).slice(0, 220);
  const published=paper.publishedAt ? "  发布字段 publishedAt："+paper.publishedAt : "";
  const submitted=paper.submittedOnDailyAt ? "  入榜字段 submittedOnDailyAt："+paper.submittedOnDailyAt : "";
  return [head, submitted, published, `  ${links}`, snippet ? `  ${snippet}` : ""].filter(Boolean).join("\n");
}

function formatHubLine(entry: HfHubEntry): string {
  const meta = [
    `♥${entry.likes}`,
    `↓${entry.downloads}`,
    entry.pipelineTag ?? "",
    entry.libraryName ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `- ${entry.id} (${meta})\n  ${entry.url}`;
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const huggingfacePlugin: PluginManifest = {
  id: "huggingface",
  name: "Hugging Face 论文与模型",
  description: "追踪 Hugging Face 每日精选论文（Daily Papers）及热门开源模型/数据集动态。",
  icon: "🤗",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "紧跟每天最受 AI 社区关注的开源论文、新发布大模型与数据集，支持国内镜像地址。",
  setupHint: "免 Token 即可浏览公开论文与模型；配置 Access Token 可访问受限/私有模型，可按需修改镜像地址。",
  fields: [
    {
      key: "token",
      label: "Access Token（可选）",
      type: "password",
      secret: true,
      placeholder: "hf_...",
      hint: "仅保存在本地 config.json，不返回前端；留空则使用公开限额（或 HF_TOKEN 环境变量）。",
    },
    {
      key: "apiBaseUrl",
      label: "站点 / 镜像地址（可选）",
      type: "url",
      default: DEFAULT_HF_BASE,
      placeholder: DEFAULT_HF_BASE,
      hint: "默认 https://huggingface.co；网络受限时可切换为公网镜像地址（如 https://hf-mirror.com）。",
    },
  ],
  source: {
    types: ["huggingface"],
    label: "Hugging Face",
    description: "轮询 Hugging Face Daily Papers、热门开源模型或数据集。",
    observe: "poll",
    sourceFields: [
      {
        key: "kind",
        label: "订阅类型",
        type: "select",
        default: "daily_papers",
        options: [
          { value: "daily_papers", label: "每日精选论文（Daily Papers）" },
          { value: "models", label: "开源模型（Models）" },
          { value: "datasets", label: "公开数据集（Datasets）" },
        ],
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "agent / multimodal / qwen",
      },
      {
        key: "author",
        label: "作者 / 组织（仅模型/数据集，可选）",
        type: "text",
        placeholder: "Qwen / deepseek-ai / meta-llama",
      },
      {
        key: "sort",
        label: "排序方式（模型/数据集）",
        type: "select",
        default: "trending",
        options: [
          { value: "trending", label: "热度趋势（Trending）" },
          { value: "likes", label: "点赞最多（Likes）" },
          { value: "downloads", label: "下载最多（Downloads）" },
          { value: "lastModified", label: "最近更新（Last Modified）" },
        ],
      },
      {
        key: "minUpvotes",
        label: "最低点赞 / Upvotes",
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
    fetch: ({ source, config }) => fetchHuggingFaceSourceItems(source, config),
  },
  tools: [
    {
      name: "hf_daily_papers",
      label: "查 HF 每日论文",
      description: "Fetch Hugging Face Daily Papers sorted by upvotes, with optional YYYY-MM-DD date and keyword filter.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "Optional calendar date in YYYY-MM-DD format" },
          query: { type: "string", description: "Optional keyword filter on title/summary" },
          minUpvotes: { type: "number", description: "Minimum upvotes (default 0)" },
          limit: { type: "number", description: "Max papers (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const papers = await fetchHfDailyPapers(
            {
              date: str(args.date) || undefined,
              query: str(args.query) || undefined,
              minUpvotes: clampInt(args.minUpvotes, 0, 0, 10_000),
              limit: clampInt(args.limit, 10, 1, 20),
            },
            {
              apiBaseUrl: normalizeBaseUrl(context.config.apiBaseUrl),
              token: resolveToken(context.config),
            },
          );
          const requested=str(args.date);
          const period=requested ? "查询日 "+requested : "当前列表，未指定查询日";
          if (!papers.length) return toolOk("没有找到符合条件的 Hugging Face 每日论文（"+period+"）。");
          return toolOk(`Hugging Face 每日精选论文（${period}，按票数降序，返回 ${papers.length} 篇，发布字段与榜单日期分开）：\n${papers.map(formatPaperLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "hf_search_models",
      keywords: "hugging face huggingface hf 模型社区 模型库 数据集 开源模型",
      label: "搜 HF 模型/数据集",
      description: "Search Hugging Face Hub models or datasets. Default sort is trending, not downloads. Return IDs verbatim. Namespaces do not prove official status. Compare only the returned rows, using ♥ for likes and ↓ for downloads.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["models", "datasets"], description: "models or datasets (default models)" },
          query: { type: "string", description: "Search keyword" },
          author: { type: "string", description: "Organization or author handle (e.g. Qwen, deepseek-ai)" },
          pipelineTag: { type: "string", description: "Optional pipeline_tag for models (e.g. text-generation)" },
          sort: { type: "string", enum: ["trending", "likes", "downloads", "lastModified"], description: "Sort order (default trending)" },
          limit: { type: "number", description: "Max entries (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const kind = str(args.kind).toLowerCase() === "datasets" ? "datasets" : "models";
        const sort = normalizeHfSort(args.sort);
        try {
          const entries = await fetchHfHubEntries(
            {
              kind,
              query: str(args.query) || undefined,
              author: str(args.author) || undefined,
              pipelineTag: str(args.pipelineTag) || undefined,
              sort,
              limit: clampInt(args.limit, 10, 1, 20),
            },
            {
              apiBaseUrl: normalizeBaseUrl(context.config.apiBaseUrl),
              token: resolveToken(context.config),
            },
          );
          const label = kind === "datasets" ? "数据集" : "模型";
          if (!entries.length) return toolOk(`在 Hugging Face 上没有找到匹配的${label}。`);
          return toolOk(`Hugging Face ${label}检索结果（共 ${entries.length} 条）：\n请求排序=${sort}（降序），仅限返回样本，未核验发布者身份。\n${entries.map(formatHubLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Hugging Face 插件】\n" +
    "- 重点提炼论文核心方法、开源权重/代码可用性、社区点赞（Upvotes）以及模型参数规模/任务类型。\n" +
    "- 可调用 hf_daily_papers 查每日精选论文或 hf_search_models 核实对应开源权重与数据集，不要编造未出现的模型链接或指标。",
  chatHint: "可追踪并检索 Hugging Face 每日精选论文、热门开源模型与数据集。",
  test: (context) => testHuggingFaceConnection(context),
};
