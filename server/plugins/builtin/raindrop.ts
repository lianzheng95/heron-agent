import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_RAINDROP_API_BASE = "https://api.raindrop.io/rest/v1";

export interface RaindropFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface RaindropBookmark {
  id: string;
  title: string;
  link: string;
  excerpt: string;
  note: string;
  tags: string[];
  domain?: string;
  created?: string;
  lastUpdate?: string;
}

export function normalizeRaindropCollectionId(raw: unknown, fallback = 0): number {
  const num = finiteNum(raw);
  if (num === undefined) return fallback;
  return Math.max(-1, Math.min(999_999_999, Math.floor(num)));
}

export function validateBookmarkLink(raw: unknown): string | undefined {
  const text = str(raw);
  if (!/^https?:\/\//i.test(text)) return undefined;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.RAINDROP_TOKEN);
  return candidate || undefined;
}

function parseIsoOrUndefined(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export async function raindropRequestJson<T>(
  endpointPath: string,
  options: RaindropFetchOptions & { method?: "GET" | "POST"; body?: unknown } = {},
): Promise<T> {
  const token = str(options.token);
  if (!token) {
    throw new PluginHttpError("尚未配置 Raindrop.io Token：请在「插件 → Raindrop.io 书签」填入测试 Token 或 OAuth Token。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_RAINDROP_API_BASE);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
  };
  let body: string | undefined;
  if (options.method === "POST" && options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const method = options.method ?? "GET";
  return pluginRequestJson<T>(url, {
    method,
    headers,
    body,
    timeoutMs: options.timeoutMs,
    // Never auto-retry non-idempotent POST bookmark creation.
    maxRetries: method === "POST" ? 0 : undefined,
    providerLabel: "Raindrop.io",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

export function normalizeRaindropBookmarks(
  raw: unknown,
  options: { search?: string; tag?: string; limit?: number } = {},
): RaindropBookmark[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    if (Array.isArray(obj?.items)) {
      rows = obj.items;
    } else if (obj?.item && typeof obj.item === "object") {
      rows = [obj.item];
    } else {
      rows = [];
    }
  }

  const search = str(options.search).toLowerCase();
  const tagFilter = str(options.tag).replace(/^#/, "").toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);
  const out: RaindropBookmark[] = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    const rawId = item._id ?? item.id;
    const id =
      typeof rawId === "number" && Number.isFinite(rawId)
        ? String(Math.floor(rawId))
        : typeof rawId === "string"
          ? rawId.trim()
          : "";
    const title = str(item.title);
    const link = safeHttpUrl(item.link, "");
    if (!id || (!title && !link) || seen.has(id)) continue;

    const tags = Array.isArray(item.tags)
      ? item.tags.map((t) => str(t).replace(/^#/, "")).filter(Boolean)
      : [];
    if (tagFilter && !tags.some((t) => t.toLowerCase() === tagFilter)) continue;

    const excerpt = str(item.excerpt).replace(/\r\n/g, "\n").slice(0, 1_500);
    const note = str(item.note).replace(/\r\n/g, "\n").slice(0, 1_500);
    const domain =
      str(item.domain) ||
      (() => {
        if (!link) return undefined;
        try {
          return new URL(link).hostname;
        } catch {
          return undefined;
        }
      })();

    if (search) {
      const haystack = `${title}\n${excerpt}\n${note}\n${tags.join(" ")}\n${domain ?? ""}\n${link}`.toLowerCase();
      if (!haystack.includes(search)) continue;
    }

    const created = parseIsoOrUndefined(item.created);
    const lastUpdate = parseIsoOrUndefined(item.lastUpdate);

    seen.add(id);
    out.push({
      id,
      title: title || link,
      link: link || `https://app.raindrop.io/my/0/item/${encodeURIComponent(id)}`,
      excerpt,
      note,
      tags,
      domain,
      created,
      lastUpdate,
    });
  }

  out.sort((a, b) => {
    const am = a.created ? Date.parse(a.created) : a.lastUpdate ? Date.parse(a.lastUpdate) : 0;
    const bm = b.created ? Date.parse(b.created) : b.lastUpdate ? Date.parse(b.lastUpdate) : 0;
    if (bm !== am) return bm - am;
    return b.id.localeCompare(a.id);
  });

  return out.slice(0, limit);
}

function bookmarkToItem(bm: RaindropBookmark): SourceItem {
  const meta = [
    bm.domain ? `站点: ${bm.domain}` : "",
    bm.tags.length ? `标签: ${bm.tags.map((t) => `#${t}`).join(" ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [meta, bm.excerpt, bm.note ? `笔记：${bm.note}` : ""].filter(Boolean).join("\n\n");

  return {
    externalId: `raindrop:${bm.id}`,
    title: bm.title.slice(0, 200),
    url: bm.link,
    abstract: body.slice(0, 3_500) || undefined,
    publishedAt: bm.created ?? bm.lastUpdate,
  };
}

export async function fetchRaindropBookmarks(
  params: {
    collectionId?: number;
    search?: string;
    tag?: string;
    limit?: number;
  } = {},
  options: RaindropFetchOptions = {},
): Promise<{ collectionId: number; bookmarks: RaindropBookmark[] }> {
  const collectionId = normalizeRaindropCollectionId(params.collectionId, 0);
  const limit = clampInt(params.limit, 15, 1, 50);
  const cleanSearch = str(params.search);
  const cleanTag = str(params.tag).replace(/^#/, "");

  const qs = new URLSearchParams({ perpage: String(limit) });
  const combinedSearch = [cleanSearch, cleanTag ? `#${cleanTag}` : ""].filter(Boolean).join(" ").trim();
  if (combinedSearch) qs.set("search", combinedSearch);

  const raw = await raindropRequestJson<unknown>(`/raindrops/${collectionId}?${qs.toString()}`, {
    ...options,
    method: "GET",
  });

  return {
    collectionId,
    bookmarks: normalizeRaindropBookmarks(raw, {
      search: cleanSearch || undefined,
      tag: cleanTag || undefined,
      limit,
    }),
  };
}

export async function createRaindropBookmark(
  params: {
    link: string;
    title?: string;
    tags?: string[];
    note?: string;
    collectionId?: number;
  },
  options: RaindropFetchOptions = {},
): Promise<RaindropBookmark> {
  const validLink = validateBookmarkLink(params.link);
  if (!validLink) {
    throw new PluginHttpError("收藏书签需要提供有效的 http(s):// 链接（link）。");
  }

  const body: Record<string, unknown> = { link: validLink };
  const title = str(params.title);
  if (title) body.title = title.slice(0, 300);
  const note = str(params.note);
  if (note) body.note = note.slice(0, 4_000);

  if (Array.isArray(params.tags)) {
    const cleanTags = params.tags
      .map((t) => str(t).replace(/^#/, ""))
      .filter(Boolean)
      .slice(0, 20);
    if (cleanTags.length) body.tags = cleanTags;
  }

  if (params.collectionId !== undefined) {
    const cid = normalizeRaindropCollectionId(params.collectionId, 0);
    if (cid !== 0) {
      body.collection = { $id: cid };
    }
  }

  const created = await raindropRequestJson<unknown>("/raindrop", {
    ...options,
    method: "POST",
    body,
  });
  const normalized = normalizeRaindropBookmarks(created, { limit: 1 });
  if (!normalized.length) {
    throw new PluginHttpError("Raindrop.io 创建书签成功但返回结构无法解析。");
  }
  return normalized[0];
}

export async function fetchRaindropSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<RaindropFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const defaultCollection = normalizeRaindropCollectionId(pluginConfig.defaultCollectionId, 0);
  const collectionId = normalizeRaindropCollectionId(source.config.collectionId, defaultCollection);
  const { bookmarks } = await fetchRaindropBookmarks(
    {
      collectionId,
      search: str(source.config.search) || undefined,
      tag: str(source.config.tag) || undefined,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      token: resolveToken(pluginConfig),
    },
  );
  return bookmarks.map(bookmarkToItem);
}

export async function testRaindropConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<RaindropFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  if (!token) {
    return { ok: false, message: "尚未配置 Raindrop.io Token：请在插件设置中填入后重试。" };
  }
  try {
    const raw = await raindropRequestJson<unknown>("/user", {
      ...options,
      apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
      token,
      method: "GET",
    });
    const envelope = asRecord(raw);
    const user = asRecord(envelope?.user) ?? envelope;
    const fullName = str(user?.fullName) || str(user?.name);
    const email = str(user?.email);
    const display = fullName && email ? `${fullName} (${email})` : fullName || email || "已认证用户";
    return {
      ok: true,
      message: `Raindrop.io 连接正常（当前账号：${display}）`,
      detail: { fullName: fullName || undefined, email: email || undefined },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatBookmarkLine(bm: RaindropBookmark): string {
  const meta = [
    bm.domain ? bm.domain : "",
    bm.tags.length ? bm.tags.map((t) => `#${t}`).join(" ") : "",
    bm.created ? bm.created.slice(0, 10) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const desc = [bm.excerpt, bm.note ? `笔记: ${bm.note}` : ""]
    .filter(Boolean)
    .join(" | ")
    .replace(/\s+/g, " ")
    .slice(0, 160);
  return [`- ${bm.title}${meta ? ` (${meta})` : ""}`, `  ${bm.link}`, desc ? `  ${desc}` : ""]
    .filter(Boolean)
    .join("\n");
}

export const raindropPlugin: PluginManifest = {
  id: "raindrop",
  name: "Raindrop.io 书签",
  description: "通过 Raindrop.io REST API 同步最新收藏的网页书签与笔记，支持按标签/关键词检索及对话中一键收藏。",
  icon: "💧",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动整理你新收藏的文章和资料，并在对话中随时检索或保存新书签。",
  setupHint: "在 Raindrop.io「Settings → Integrations → For Developers」创建应用并复制 Test token 填入下方。",
  fields: [
    {
      key: "token",
      label: "Raindrop.io Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "在 Raindrop.io 开发者设置中获取 Test token",
      hint: "仅保存在本地 config.json，也可通过环境变量 RAINDROP_TOKEN 提供。",
    },
    {
      key: "defaultCollectionId",
      label: "默认收藏夹 ID",
      type: "number",
      default: 0,
      min: -1,
      max: 999_999_999,
      hint: "0=全部书签, -1=未分类",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_RAINDROP_API_BASE,
      placeholder: DEFAULT_RAINDROP_API_BASE,
      hint: "默认 https://api.raindrop.io/rest/v1。",
    },
  ],
  source: {
    types: ["raindrop"],
    label: "Raindrop.io 书签",
    description: "定时轮询指定收藏夹或标签下新保存的 Raindrop.io 书签。",
    observe: "poll",
    sourceFields: [
      {
        key: "collectionId",
        label: "收藏夹 ID（0=全部, -1=未分类）",
        type: "number",
        default: 0,
        min: -1,
        max: 999_999_999,
      },
      {
        key: "search",
        label: "搜索关键词（可选）",
        type: "text",
        placeholder: "AI、Rust",
      },
      {
        key: "tag",
        label: "标签过滤（可选）",
        type: "text",
        placeholder: "reading",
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
    fetch: ({ source, config }) => fetchRaindropSourceItems(source, config),
  },
  tools: [
    {
      name: "raindrop_bookmarks",
      label: "查 Raindrop 书签",
      description: "List or search bookmarks in Raindrop.io by collectionId, search keyword, and tag.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          collectionId: { type: "number", description: "Collection ID (0=all, -1=unsorted)" },
          search: { type: "string", description: "Optional search keyword" },
          tag: { type: "string", description: "Optional tag name" },
          limit: { type: "number", description: "Max bookmarks (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const defaultCid = normalizeRaindropCollectionId(context.config.defaultCollectionId, 0);
        const collectionId = normalizeRaindropCollectionId(args.collectionId, defaultCid);
        try {
          const { bookmarks } = await fetchRaindropBookmarks(
            {
              collectionId,
              search: str(args.search) || undefined,
              tag: str(args.tag) || undefined,
              limit: clampInt(args.limit, 15, 1, 50),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          if (!bookmarks.length) return toolOk("Raindrop.io 当前没有符合条件的书签。");
          return toolOk(`Raindrop.io 书签（共 ${bookmarks.length} 条）：\n${bookmarks.map(formatBookmarkLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "raindrop_add_bookmark",
      label: "收藏 Raindrop 书签",
      description: "Save a new http(s) bookmark to Raindrop.io with optional title, tags, note, and collectionId.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          link: { type: "string", description: "Bookmark URL starting with http:// or https:// (required)" },
          title: { type: "string", description: "Optional bookmark title" },
          tags: { type: "array", items: { type: "string" }, description: "Optional tags" },
          note: { type: "string", description: "Optional note" },
          collectionId: { type: "number", description: "Optional collection ID" },
        },
        required: ["link"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const defaultCid = normalizeRaindropCollectionId(context.config.defaultCollectionId, 0);
        const collectionId =
          args.collectionId !== undefined
            ? normalizeRaindropCollectionId(args.collectionId, defaultCid)
            : defaultCid !== 0
              ? defaultCid
              : undefined;
        try {
          const bm = await createRaindropBookmark(
            {
              link: str(args.link),
              title: str(args.title) || undefined,
              tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
              note: str(args.note) || undefined,
              collectionId,
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          return toolOk(`已收藏到 Raindrop.io：\n${formatBookmarkLine(bm)}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Raindrop.io 书签插件】\n" +
    "- 整理书签时请保留原始链接、标签与用户备注，提炼核心主题。\n" +
    "- 仅在用户明确要求保存链接时才调用 raindrop_add_bookmark。",
  chatHint: "可检索 Raindrop.io 书签与笔记，并支持在对话中直接收藏新链接。",
  test: (context) => testRaindropConnection(context),
};
