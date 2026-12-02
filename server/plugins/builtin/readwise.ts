import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  normalizeBaseUrl,
  pluginRequestJson,
  pluginRequestText,
  safeHttpUrl,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_READWISE_API_BASE = "https://readwise.io";

export type ReadwiseMode = "highlights" | "reader";
export type ReadwiseLocation = "all" | "new" | "later" | "feed" | "archive";

export interface ReadwiseFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface ReadwiseHighlight {
  id: string;
  text: string;
  note: string;
  bookId?: string;
  url: string;
  tags: string[];
  highlightedAt?: string;
  updated?: string;
}

export interface ReadwiseReaderItem {
  id: string;
  title: string;
  author?: string;
  url: string;
  summary: string;
  category?: string;
  location?: string;
  savedAt?: string;
}

export function normalizeReadwiseMode(raw: unknown): ReadwiseMode {
  return str(raw).toLowerCase() === "reader" ? "reader" : "highlights";
}

export function normalizeReadwiseLocation(raw: unknown): ReadwiseLocation {
  const value = str(raw).toLowerCase();
  if (value === "all" || value === "new" || value === "later" || value === "feed" || value === "archive") {
    return value;
  }
  return "new";
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.READWISE_TOKEN);
  return candidate || undefined;
}

function parseIsoOrUndefined(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export async function readwiseRequestJson<T>(
  endpointPath: string,
  options: ReadwiseFetchOptions = {},
): Promise<T> {
  const token = str(options.token);
  if (!token) {
    throw new PluginHttpError("尚未配置 Readwise Access Token：请在「插件 → Readwise 阅读与划线」填入 Token。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_READWISE_API_BASE);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  return pluginRequestJson<T>(url, {
    method: "GET",
    headers: { authorization: `Token ${token}` },
    timeoutMs: options.timeoutMs,
    providerLabel: "Readwise",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

function extractTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const cleaned = entry.trim();
      if (cleaned) tags.push(cleaned);
    } else {
      const rec = asRecord(entry);
      const name = str(rec?.name);
      if (name) tags.push(name);
    }
  }
  return tags;
}

export function normalizeReadwiseHighlights(
  raw: unknown,
  options: { query?: string; limit?: number } = {},
): ReadwiseHighlight[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    rows = Array.isArray(obj?.results) ? obj.results : [];
  }

  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);
  const out: ReadwiseHighlight[] = [];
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
    const text = str(item.text).replace(/\r\n/g, "\n").slice(0, 3_000);
    if (!id || !text || seen.has(id)) continue;

    const note = str(item.note).replace(/\r\n/g, "\n").slice(0, 1_500);
    const tags = extractTags(item.tags);
    const rawBookId = item.book_id;
    const bookId =
      typeof rawBookId === "number" && Number.isFinite(rawBookId)
        ? String(Math.floor(rawBookId))
        : str(rawBookId) || undefined;

    if (query) {
      const haystack = `${text}\n${note}\n${tags.join(" ")}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const url = safeHttpUrl(
      item.url ?? item.readwise_url,
      `https://readwise.io/open/${encodeURIComponent(id)}`,
    );
    const highlightedAt = parseIsoOrUndefined(item.highlighted_at);
    const updated = parseIsoOrUndefined(item.updated);

    seen.add(id);
    out.push({
      id,
      text,
      note,
      bookId,
      url,
      tags,
      highlightedAt,
      updated,
    });
  }

  out.sort((a, b) => {
    const am = a.updated ? Date.parse(a.updated) : a.highlightedAt ? Date.parse(a.highlightedAt) : 0;
    const bm = b.updated ? Date.parse(b.updated) : b.highlightedAt ? Date.parse(b.highlightedAt) : 0;
    if (bm !== am) return bm - am;
    return b.id.localeCompare(a.id);
  });

  return out.slice(0, limit);
}

export function normalizeReadwiseReaderItems(
  raw: unknown,
  options: { location?: ReadwiseLocation; query?: string; limit?: number } = {},
): ReadwiseReaderItem[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    rows = Array.isArray(obj?.results) ? obj.results : [];
  }

  const locationFilter = options.location && options.location !== "all" ? options.location : undefined;
  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);
  const out: ReadwiseReaderItem[] = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = str(item.id);
    const title = str(item.title);
    if (!id || !title || seen.has(id)) continue;

    const location = str(item.location).toLowerCase() || undefined;
    if (locationFilter && location && location !== locationFilter) continue;

    const author = str(item.author) || undefined;
    const summary = str(item.summary).replace(/\r\n/g, "\n").slice(0, 2_000);
    const category = str(item.category) || undefined;

    if (query) {
      const haystack = `${title}\n${author ?? ""}\n${summary}\n${category ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const url = safeHttpUrl(
      item.source_url,
      safeHttpUrl(item.url, `https://read.readwise.io/read/${encodeURIComponent(id)}`),
    );
    const savedAt = parseIsoOrUndefined(item.saved_at ?? item.created_at ?? item.updated_at);

    seen.add(id);
    out.push({
      id,
      title,
      author,
      url,
      summary,
      category,
      location,
      savedAt,
    });
  }

  out.sort((a, b) => {
    const am = a.savedAt ? Date.parse(a.savedAt) : 0;
    const bm = b.savedAt ? Date.parse(b.savedAt) : 0;
    if (bm !== am) return bm - am;
    return b.id.localeCompare(a.id);
  });

  return out.slice(0, limit);
}

function highlightToItem(hl: ReadwiseHighlight): SourceItem {
  const firstLine = hl.text.replace(/\s+/g, " ").trim();
  const title = firstLine.length > 90 ? `${firstLine.slice(0, 89)}…` : firstLine;
  const meta = [
    hl.bookId ? `Book #${hl.bookId}` : "",
    hl.tags.length ? `标签: ${hl.tags.map((t) => `#${t}`).join(" ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [meta, hl.text, hl.note ? `笔记：${hl.note}` : ""].filter(Boolean).join("\n\n");

  return {
    externalId: `readwise:hl:${hl.id}`,
    title: `[划线] ${title}`.slice(0, 200),
    url: hl.url,
    abstract: body.slice(0, 3_500) || undefined,
    publishedAt: hl.highlightedAt ?? hl.updated,
  };
}

function readerToItem(item: ReadwiseReaderItem): SourceItem {
  const meta = [
    item.author ? `作者: ${item.author}` : "",
    item.category ? `分类: ${item.category}` : "",
    item.location ? `位置: ${item.location}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [meta, item.summary].filter(Boolean).join("\n\n");

  return {
    externalId: `readwise:reader:${item.id}`,
    title: item.title.slice(0, 200),
    url: item.url,
    abstract: body.slice(0, 3_500) || undefined,
    publishedAt: item.savedAt,
  };
}

export async function fetchReadwiseHighlights(
  params: { query?: string; limit?: number } = {},
  options: ReadwiseFetchOptions = {},
): Promise<ReadwiseHighlight[]> {
  const limit = clampInt(params.limit, 15, 1, 50);
  const qs = new URLSearchParams({ page_size: String(limit) });
  const raw = await readwiseRequestJson<unknown>(`/api/v2/highlights/?${qs.toString()}`, options);
  return normalizeReadwiseHighlights(raw, { query: params.query, limit });
}

export async function fetchReadwiseReaderList(
  params: { location?: ReadwiseLocation; category?: string; query?: string; limit?: number } = {},
  options: ReadwiseFetchOptions = {},
): Promise<ReadwiseReaderItem[]> {
  const location = normalizeReadwiseLocation(params.location ?? "new");
  const limit = clampInt(params.limit, 15, 1, 50);
  const qs = new URLSearchParams();
  if (location !== "all") qs.set("location", location);
  const category = str(params.category);
  if (category) qs.set("category", category);
  const qsStr = qs.toString();
  const endpoint = qsStr ? `/api/v3/list/?${qsStr}` : "/api/v3/list/";
  const raw = await readwiseRequestJson<unknown>(endpoint, options);
  return normalizeReadwiseReaderItems(raw, { location, query: params.query, limit });
}

export async function fetchReadwiseSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<ReadwiseFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const mode = normalizeReadwiseMode(source.config.mode);
  const query = str(source.config.query) || undefined;
  const limit = clampInt(source.config.maxItems, 15, 1, 50);
  const reqOpts: ReadwiseFetchOptions = {
    ...options,
    apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
    token: resolveToken(pluginConfig),
  };

  if (mode === "reader") {
    const location = normalizeReadwiseLocation(source.config.location ?? "new");
    const items = await fetchReadwiseReaderList({ location, query, limit }, reqOpts);
    return items.map(readerToItem);
  }

  const highlights = await fetchReadwiseHighlights({ query, limit }, reqOpts);
  return highlights.map(highlightToItem);
}

export async function testReadwiseConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<ReadwiseFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  if (!token) {
    return { ok: false, message: "尚未配置 Readwise Access Token：请在插件设置中填入后重试。" };
  }
  const base = normalizeBaseUrl(context.config.apiBaseUrl, DEFAULT_READWISE_API_BASE);
  const url = `${base}/api/v2/auth/`;
  try {
    const res = await pluginRequestText(url, {
      method: "GET",
      headers: { authorization: `Token ${token}` },
      timeoutMs: options.timeoutMs,
      providerLabel: "Readwise",
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    });
    return {
      ok: true,
      message: `Readwise 连接正常（认证通过，HTTP ${res.status}）`,
      detail: { status: res.status },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatHighlightLine(hl: ReadwiseHighlight): string {
  const tags = hl.tags.length ? ` · ${hl.tags.map((t) => `#${t}`).join(" ")}` : "";
  const quote = hl.text.replace(/\s+/g, " ").slice(0, 200);
  const note = hl.note ? `  笔记：${hl.note.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [`- "${quote}"${tags}`, `  ${hl.url}`, note].filter(Boolean).join("\n");
}

function formatReaderLine(item: ReadwiseReaderItem): string {
  const meta = [item.author, item.category, item.location].filter(Boolean).join(" · ");
  const summary = item.summary ? `  ${item.summary.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [`- ${item.title}${meta ? ` (${meta})` : ""}`, `  ${item.url}`, summary].filter(Boolean).join("\n");
}

export const readwisePlugin: PluginManifest = {
  id: "readwise",
  name: "Readwise 阅读与划线",
  description: "通过 Readwise v2 / Reader v3 API 同步书籍文章划线笔记与稍后阅读列表，支持按主题与阅读位置检索。",
  icon: "📚",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动回顾你的 Readwise 划线灵感和 Reader 待读文章，帮你串联知识。",
  setupHint: "前往 https://readwise.io/access_token 复制个人 Access Token 填入下方，点击测试连接即可启用。",
  fields: [
    {
      key: "token",
      label: "Readwise Access Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "从 readwise.io/access_token 获取",
      hint: "仅保存在本地 config.json，也可通过环境变量 READWISE_TOKEN 提供。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_READWISE_API_BASE,
      placeholder: DEFAULT_READWISE_API_BASE,
      hint: "默认 https://readwise.io。",
    },
  ],
  source: {
    types: ["readwise"],
    label: "Readwise 阅读与划线",
    description: "定时轮询 Readwise 最新划线笔记或 Reader 稍后阅读列表。",
    observe: "poll",
    sourceFields: [
      {
        key: "mode",
        label: "内容类型",
        type: "select",
        default: "highlights",
        options: [
          { value: "highlights", label: "划线笔记 (Highlights)" },
          { value: "reader", label: "Reader 稍后阅读" },
        ],
      },
      {
        key: "location",
        label: "Reader 位置（Reader 模式）",
        type: "select",
        default: "new",
        options: [
          { value: "all", label: "全部位置" },
          { value: "new", label: "收件箱 (new)" },
          { value: "later", label: "稍后阅读 (later)" },
          { value: "feed", label: "订阅流 (feed)" },
          { value: "archive", label: "已归档 (archive)" },
        ],
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "系统设计、LLM",
      },
      {
        key: "maxItems",
        label: "单次最多抓取条数",
        type: "number",
        default: 15,
        min: 1,
        max: 50,
      },
    ],
    fetch: ({ source, config }) => fetchReadwiseSourceItems(source, config),
  },
  tools: [
    {
      name: "readwise_highlights",
      label: "查 Readwise 划线",
      description: "List recent Readwise highlights with optional keyword filtering.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional keyword substring filter" },
          limit: { type: "number", description: "Max highlights (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const highlights = await fetchReadwiseHighlights(
            { query: str(args.query) || undefined, limit: clampInt(args.limit, 15, 1, 50) },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          if (!highlights.length) return toolOk("Readwise 当前没有符合条件的划线笔记。");
          return toolOk(`Readwise 划线笔记（共 ${highlights.length} 条）：\n${highlights.map(formatHighlightLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "readwise_reader_list",
      label: "查 Readwise Reader 列表",
      description: "List documents in Readwise Reader by location (all/new/later/feed/archive), category, and optional keyword.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          location: { type: "string", enum: ["all", "new", "later", "feed", "archive"], description: "Reader location (default new)" },
          category: { type: "string", description: "Optional category (e.g. article, pdf, epub, rss)" },
          query: { type: "string", description: "Optional keyword substring filter" },
          limit: { type: "number", description: "Max items (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const items = await fetchReadwiseReaderList(
            {
              location: normalizeReadwiseLocation(args.location ?? "new"),
              category: str(args.category) || undefined,
              query: str(args.query) || undefined,
              limit: clampInt(args.limit, 15, 1, 50),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          if (!items.length) return toolOk("Readwise Reader 当前没有符合条件的阅读条目。");
          return toolOk(`Readwise Reader 列表（共 ${items.length} 条）：\n${items.map(formatReaderLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Readwise 阅读与划线插件】\n" +
    "- 引用划线时保留原文要点与用户个人笔记；推荐 Reader 待读文章时注明作者、分类与来源链接。",
  chatHint: "可查询 Readwise 书籍文章划线笔记与 Reader 稍后阅读列表。",
  test: (context) => testReadwiseConnection(context),
};
