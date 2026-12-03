import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_NOTION_API_BASE = "https://api.notion.com";
const NOTION_VERSION = "2022-06-28";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type NotionSourceMode = "recent" | "database";

export interface NotionFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface NotionRecordSummary {
  id: string;
  object: "page" | "database";
  title: string;
  url: string;
  properties: Record<string, string>;
  createdAt?: string;
  lastEditedAt?: string;
}

export class NotionApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "NotionApiError";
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
  const base = str(raw) || DEFAULT_NOTION_API_BASE;
  return base.replace(/\/+$/, "");
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate =
    str(explicit) || str(config.token) || str(process.env.NOTION_TOKEN) || str(process.env.NOTION_API_KEY);
  return candidate || undefined;
}

function formatUuid(hex32: string): string {
  const h = hex32.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Parse a Notion page/database UUID (with or without hyphens) or a full
 * Notion URL (`https://www.notion.so/Title-<32hex>?v=...`) into canonical UUID.
 */
export function parseNotionId(raw: unknown): string | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      // Extract from pathname only so `?v=<viewId>` does not shadow the database/page ID.
      text = url.pathname;
    } catch {
      return undefined;
    }
  }
  const hyphenated = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(text);
  if (hyphenated) return hyphenated[0].toLowerCase();
  const compact = /([0-9a-f]{32})(?:$|[^0-9a-f])/i.exec(text);
  if (compact) return formatUuid(compact[1]);
  return undefined;
}

export function resolveNotionDatabaseId(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseNotionId(explicit);
  if (direct) return direct;
  const fromConfig = parseNotionId(context.config.defaultDatabaseId);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "notion") continue;
    const fromSource = parseNotionId(source.config.databaseId);
    if (fromSource) return fromSource;
  }
  return undefined;
}

function richTextToPlain(raw: unknown): string {
  if (!Array.isArray(raw)) return "";
  return raw
    .map((entry) => {
      const item = asRecord(entry);
      if (!item) return "";
      const plain = str(item.plain_text);
      if (plain) return plain;
      return str(asRecord(item.text)?.content);
    })
    .join("")
    .trim();
}

export function extractNotionTitle(raw: Record<string, unknown>): string {
  if (raw.object === "database") {
    const dbTitle = richTextToPlain(raw.title);
    if (dbTitle) return dbTitle;
  }
  const props = asRecord(raw.properties);
  if (props) {
    for (const propValue of Object.values(props)) {
      const prop = asRecord(propValue);
      if (prop?.type === "title") {
        const text = richTextToPlain(prop.title);
        if (text) return text;
      }
    }
  }
  return str(raw.id) || "未命名 Notion 页面";
}

export function summarizeNotionProperties(rawProps: unknown): Record<string, string> {
  const props = asRecord(rawProps);
  if (!props) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(props)) {
    const prop = asRecord(value);
    if (!prop) continue;
    const type = str(prop.type);
    if (type === "title") continue;
    let formatted = "";
    if (type === "rich_text") formatted = richTextToPlain(prop.rich_text);
    else if (type === "select") formatted = str(asRecord(prop.select)?.name);
    else if (type === "status") formatted = str(asRecord(prop.status)?.name);
    else if (type === "multi_select" && Array.isArray(prop.multi_select)) {
      formatted = prop.multi_select.map((opt) => str(asRecord(opt)?.name)).filter(Boolean).join(", ");
    } else if (type === "checkbox") formatted = prop.checkbox ? "是" : "否";
    else if (type === "number" && typeof prop.number === "number" && Number.isFinite(prop.number)) {
      formatted = String(prop.number);
    } else if (type === "url") formatted = str(prop.url);
    else if (type === "email") formatted = str(prop.email);
    else if (type === "phone_number") formatted = str(prop.phone_number);
    else if (type === "date") {
      const date = asRecord(prop.date);
      const start = str(date?.start);
      const end = str(date?.end);
      formatted = start ? (end ? `${start} → ${end}` : start) : "";
    } else if (type === "people" && Array.isArray(prop.people)) {
      formatted = prop.people
        .map((person) => str(asRecord(person)?.name) || str(asRecord(person)?.id))
        .filter(Boolean)
        .join(", ");
    } else if (type === "formula") {
      const formula = asRecord(prop.formula);
      if (formula) {
        const fType = str(formula.type);
        const fVal = formula[fType];
        if (typeof fVal === "string" || typeof fVal === "number" || typeof fVal === "boolean") {
          formatted = String(fVal);
        }
      }
    }
    if (formatted) out[key] = formatted.slice(0, 200);
  }
  return out;
}

export function normalizeNotionRecord(raw: unknown): NotionRecordSummary | undefined {
  const item = asRecord(raw);
  if (!item) return undefined;
  const id = str(item.id);
  const object = item.object === "database" ? "database" : item.object === "page" ? "page" : undefined;
  if (!id || !object) return undefined;
  const rawUrl = str(item.url);
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://www.notion.so/${id.replace(/-/g, "")}`;
  const created = str(item.created_time);
  const edited = str(item.last_edited_time);
  return {
    id,
    object,
    title: extractNotionTitle(item),
    url,
    properties: summarizeNotionProperties(item.properties),
    createdAt: created && Number.isFinite(Date.parse(created)) ? new Date(created).toISOString() : undefined,
    lastEditedAt: edited && Number.isFinite(Date.parse(edited)) ? new Date(edited).toISOString() : undefined,
  };
}

/** Convert Notion block children into readable Markdown text. */
export function renderNotionBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  const lines: string[] = [];
  for (const entry of blocks) {
    const block = asRecord(entry);
    if (!block) continue;
    const type = str(block.type);
    const body = asRecord(block[type]);
    if (type === "divider") {
      lines.push("---");
      continue;
    }
    if (!body) continue;
    const text = richTextToPlain(body.rich_text);
    if (type === "heading_1" && text) lines.push(`# ${text}`);
    else if (type === "heading_2" && text) lines.push(`## ${text}`);
    else if (type === "heading_3" && text) lines.push(`### ${text}`);
    else if (type === "bulleted_list_item" && text) lines.push(`- ${text}`);
    else if (type === "numbered_list_item" && text) lines.push(`1. ${text}`);
    else if (type === "to_do" && text) lines.push(`- [${body.checked ? "x" : " "}] ${text}`);
    else if (type === "quote" && text) lines.push(`> ${text}`);
    else if (type === "callout" && text) lines.push(`> 💡 ${text}`);
    else if (type === "code" && text) {
      const lang = str(body.language);
      lines.push(`\`\`\`${lang}\n${text}\n\`\`\``);
    } else if (type === "bookmark") {
      const url = str(body.url);
      if (url) lines.push(`- ${url}`);
    } else if (text) {
      lines.push(text);
    }
  }
  return lines.join("\n").trim();
}

/**
 * Resilient HTTP request against Notion API with SSRF guard, required
 * `Notion-Version` header, timeout, bounded retry on 5xx/429, and clear errors.
 */
export async function notionRequestJson<T>(
  method: "GET" | "POST",
  endpointPath: string,
  options: NotionFetchOptions & { body?: unknown } = {},
): Promise<T> {
  if (!options.token) {
    throw new NotionApiError("Notion 插件还没配置 Integration Token：请在「插件 → Notion 页面与数据库」填写 Token。");
  }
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
    authorization: `Bearer ${options.token}`,
    "notion-version": NOTION_VERSION,
    "user-agent": USER_AGENT,
  };
  if (options.body !== undefined) headers["content-type"] = "application/json";

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        timeoutMs,
        providerLabel: "Notion",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new NotionApiError(`Notion 返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 401) {
        throw new NotionApiError("Notion Integration Token 无效或已失效：请检查 Token 配置。", 401);
      }
      if (response.status === 403) {
        throw new NotionApiError("Notion 拒绝访问（HTTP 403）：请在目标页面/数据库右上角「Connections」里授权该 Integration。", 403);
      }
      if (response.status === 404) {
        throw new NotionApiError("找不到对应的 Notion 页面或数据库（HTTP 404）：请确认 ID 正确且已将该页面授权给 Integration。", 404);
      }
      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new NotionApiError("Notion API 触发限流（HTTP 429），请稍后重试。", 429);
      }

      let apiMsg = "";
      try {
        apiMsg = str(asRecord(await response.json())?.message);
      } catch {
        // ignore non-JSON body
      }
      throw new NotionApiError(
        `Notion API 请求失败（HTTP ${response.status}${apiMsg ? `：${apiMsg}` : ""}）`,
        response.status,
      );
    } catch (error) {
      if (error instanceof NotionApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new NotionApiError(`连接 Notion 失败：${msg}`);
}

export async function searchNotionWorkspace(
  params: { query?: string; filter?: "page" | "database"; limit?: number } = {},
  options: NotionFetchOptions = {},
): Promise<NotionRecordSummary[]> {
  const limit = clampInt(params.limit, 10, 1, 30);
  const body: Record<string, unknown> = {
    page_size: limit,
    sort: { direction: "descending", timestamp: "last_edited_time" },
  };
  const q = str(params.query);
  if (q) body.query = q;
  if (params.filter === "page" || params.filter === "database") {
    body.filter = { property: "object", value: params.filter };
  }
  const data = await notionRequestJson<{ results?: unknown[] }>("POST", "/v1/search", { ...options, body });
  return (data.results ?? [])
    .map(normalizeNotionRecord)
    .filter((item): item is NotionRecordSummary => Boolean(item))
    .slice(0, limit);
}

export async function queryNotionDatabase(
  databaseIdRaw: unknown,
  params: { query?: string; limit?: number } = {},
  options: NotionFetchOptions = {},
): Promise<{ databaseId: string; records: NotionRecordSummary[] }> {
  const databaseId = parseNotionId(databaseIdRaw);
  if (!databaseId) {
    throw new NotionApiError("Notion 数据库 ID 无效：请填写 32 位数据库 ID 或完整的 Notion 数据库链接。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const data = await notionRequestJson<{ results?: unknown[] }>(
    "POST",
    `/v1/databases/${encodeURIComponent(databaseId)}/query`,
    {
      ...options,
      body: {
        page_size: Math.min(50, Math.max(limit * 2, 15)),
        sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
      },
    },
  );
  const needle = str(params.query).toLowerCase();
  const records = (data.results ?? [])
    .map(normalizeNotionRecord)
    .filter((item): item is NotionRecordSummary => Boolean(item))
    .filter((item) => {
      if (!needle) return true;
      const hay = `${item.title}\n${Object.entries(item.properties).map(([k, v]) => `${k}:${v}`).join("\n")}`.toLowerCase();
      return hay.includes(needle);
    })
    .slice(0, limit);
  return { databaseId, records };
}

export async function readNotionPage(
  pageIdRaw: unknown,
  options: NotionFetchOptions & { maxChars?: number } = {},
): Promise<{ page: NotionRecordSummary; content: string; clipped: boolean }> {
  const pageId = parseNotionId(pageIdRaw);
  if (!pageId) {
    throw new NotionApiError("Notion 页面 ID 无效：请填写页面 ID 或完整 Notion 链接。");
  }
  const [pageRaw, blocksRaw] = await Promise.all([
    notionRequestJson<Record<string, unknown>>("GET", `/v1/pages/${encodeURIComponent(pageId)}`, options),
    notionRequestJson<{ results?: unknown[] }>("GET", `/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=100`, options),
  ]);
  const page = normalizeNotionRecord(pageRaw) ?? {
    id: pageId,
    object: "page" as const,
    title: pageId,
    url: `https://www.notion.so/${pageId.replace(/-/g, "")}`,
    properties: {},
  };
  const rendered = renderNotionBlocks(blocksRaw?.results);
  const maxChars = clampInt(options.maxChars, 8_000, 200, 20_000);
  return { page, content: rendered.slice(0, maxChars), clipped: rendered.length > maxChars };
}

function recordToItem(record: NotionRecordSummary): SourceItem {
  const propPairs = Object.entries(record.properties)
    .slice(0, 10)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" · ");
  const editStamp = record.lastEditedAt ?? record.createdAt ?? "static";
  const prefix = record.object === "database" ? "Notion DB" : "Notion";
  return {
    // Include lastEditedAt so edits to a Notion page/row emit a fresh update.
    externalId: `notion:${record.id}:${editStamp}`,
    title: `[${prefix}] ${record.title}`.slice(0, 200),
    url: record.url,
    abstract: propPairs || undefined,
    publishedAt: record.lastEditedAt ?? record.createdAt,
  };
}

export async function fetchNotionSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<NotionFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const mode: NotionSourceMode = str(source.config.mode).toLowerCase() === "database" ? "database" : "recent";
  const maxItems = clampInt(source.config.maxItems, 10, 1, 30);
  const query = str(source.config.query) || undefined;
  const reqOpts: NotionFetchOptions = {
    ...options,
    apiBaseUrl: normalizeBaseUrl(pluginConfig.apiBaseUrl),
    token: resolveToken(pluginConfig),
  };

  if (mode === "database") {
    const dbId = str(source.config.databaseId) || str(pluginConfig.defaultDatabaseId);
    if (!dbId) throw new NotionApiError("Notion 数据库模式（mode=database）需要填写 databaseId。");
    const { records } = await queryNotionDatabase(dbId, { query, limit: maxItems }, reqOpts);
    return records.map(recordToItem);
  }

  const records = await searchNotionWorkspace({ query, filter: "page", limit: maxItems }, reqOpts);
  return records.map(recordToItem);
}

export async function testNotionConnection(
  context: Pick<PluginToolContext, "config">,
  options: Omit<NotionFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  if (!token) {
    return { ok: false, message: "还没有配置 Notion Integration Token：请在插件设置里填写 Token。" };
  }
  try {
    const me = await notionRequestJson<Record<string, unknown>>("GET", "/v1/users/me", {
      ...options,
      apiBaseUrl: normalizeBaseUrl(context.config.apiBaseUrl),
      token,
    });
    const name = str(me?.name);
    const workspace = str(asRecord(asRecord(me?.bot)?.workspace_name) ? undefined : asRecord(me?.bot)?.workspace_name);
    const detailText = [name, workspace ? `工作区 ${workspace}` : ""].filter(Boolean).join(" · ");
    return {
      ok: true,
      message: detailText ? `Notion 连接正常（${detailText}）` : "Notion Integration Token 认证成功",
      detail: { name: name || undefined, workspace: workspace || undefined },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatRecordLine(record: NotionRecordSummary): string {
  const when = record.lastEditedAt ? record.lastEditedAt.slice(0, 16).replace("T", " ") : "";
  const props = Object.entries(record.properties)
    .slice(0, 5)
    .map(([k, v]) => `${k}=${v}`)
    .join(" · ");
  const head = `- [${record.object === "database" ? "数据库" : "页面"}] ${record.title}${when ? ` (${when})` : ""}`;
  return [head, props ? `  ${props}` : "", `  id: ${record.id} | ${record.url}`].filter(Boolean).join("\n");
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const notionPlugin: PluginManifest = {
  id: "notion",
  name: "Notion 页面与数据库",
  description: "使用 Notion Internal Integration Token 连接个人 Notion 工作区，追踪页面/数据库更新并支持检索与正文阅读。",
  icon: "📓",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理随时追踪 Notion 项目看板、知识库页面更新，并在对话中直接检索和阅读页面内容。",
  setupHint: "在 notion.so/my-integrations 创建只读 Integration 拿到 Token，并在需要关注的页面/数据库右上角「Connections」里授权。",
  fields: [
    {
      key: "token",
      label: "Integration Token",
      type: "password",
      required: true,
      secret: true,
      placeholder: "ntn_... 或 secret_...",
      hint: "仅保存在本地 config.json，不返回前端；也支持 NOTION_TOKEN 环境变量。",
    },
    {
      key: "defaultDatabaseId",
      label: "默认数据库 ID / 链接（可选）",
      type: "text",
      placeholder: "32 位数据库 ID 或 Notion 链接",
      hint: "在对话里直接查询数据库时使用；留空则自动回落到已添加的第一个 Notion 数据库来源。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_NOTION_API_BASE,
      placeholder: DEFAULT_NOTION_API_BASE,
      hint: "默认 https://api.notion.com；如需反代可改为公网 HTTPS 地址。",
    },
  ],
  source: {
    types: ["notion"],
    label: "Notion 页面 / 数据库",
    description: "按最近编辑时间轮询已授权的 Notion 页面或指定数据库记录。",
    observe: "poll",
    sourceFields: [
      {
        key: "mode",
        label: "关注模式",
        type: "select",
        default: "recent",
        options: [
          { value: "recent", label: "工作区最近更新页面" },
          { value: "database", label: "指定数据库记录" },
        ],
      },
      {
        key: "databaseId",
        label: "数据库 ID / 链接（数据库模式必填）",
        type: "text",
        placeholder: "https://www.notion.so/... 或 32 位 ID",
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "周报 / Roadmap",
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
    fetch: ({ source, config }) => fetchNotionSourceItems(source, config),
  },
  tools: [
    {
      name: "notion_search",
      label: "搜索 Notion",
      description: "Search authorized Notion pages and databases by keyword, ordered by last edited time.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional search keyword" },
          filter: { type: "string", enum: ["page", "database"], description: "Limit to pages or databases" },
          limit: { type: "number", description: "Max results (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const filterRaw = str(args.filter).toLowerCase();
          const filter = filterRaw === "page" || filterRaw === "database" ? filterRaw : undefined;
          const records = await searchNotionWorkspace(
            { query: str(args.query) || undefined, filter, limit: clampInt(args.limit, 10, 1, 20) },
            { apiBaseUrl: normalizeBaseUrl(context.config.apiBaseUrl), token: resolveToken(context.config) },
          );
          if (!records.length) return toolOk("没有找到匹配的 Notion 页面或数据库。");
          return toolOk(`找到 ${records.length} 条 Notion 记录：\n${records.map(formatRecordLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "notion_read_page",
      label: "阅读 Notion 页面",
      description: "Read a Notion page's title, properties, and block content rendered as Markdown.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          pageId: { type: "string", description: "Notion page ID or full Notion URL (required)" },
          maxChars: { type: "number", description: "Max characters to return (200-20000, default 8000)" },
        },
        required: ["pageId"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const { page, content, clipped } = await readNotionPage(args.pageId, {
            apiBaseUrl: normalizeBaseUrl(context.config.apiBaseUrl),
            token: resolveToken(context.config),
            maxChars: clampInt(args.maxChars, 8_000, 200, 20_000),
          });
          const props = Object.entries(page.properties)
            .map(([k, v]) => `- ${k}: ${v}`)
            .join("\n");
          const out = [
            `# ${page.title}`,
            `链接: ${page.url}`,
            props ? `\n属性：\n${props}` : "",
            content ? `\n正文：\n${content}${clipped ? "\n…（正文已截断）" : ""}` : "\n（该页面暂无正文块）",
          ]
            .filter(Boolean)
            .join("\n");
          return toolOk(out);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "notion_query_database",
      label: "查 Notion 数据库",
      description: "Query recent rows from a Notion database sorted by last edited time, with optional keyword filter.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          databaseId: { type: "string", description: "Notion database ID or URL (optional if defaultDatabaseId or a notion source exists)" },
          query: { type: "string", description: "Optional keyword filter on title and properties" },
          limit: { type: "number", description: "Max rows (1-20, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const dbId = resolveNotionDatabaseId(context, args.databaseId);
        if (!dbId) {
          return toolFail("需要提供 databaseId，或在插件设置里填写默认数据库 ID / 添加 Notion 数据库来源。");
        }
        try {
          const { records } = await queryNotionDatabase(
            dbId,
            { query: str(args.query) || undefined, limit: clampInt(args.limit, 10, 1, 20) },
            { apiBaseUrl: normalizeBaseUrl(context.config.apiBaseUrl), token: resolveToken(context.config) },
          );
          if (!records.length) return toolOk(`Notion 数据库 ${dbId} 暂无匹配的记录。`);
          return toolOk(`Notion 数据库最近 ${records.length} 条记录：\n${records.map(formatRecordLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Notion 页面与数据库插件】\n" +
    "- 重点提炼 Notion 页面或数据库条目的状态变化、属性字段（负责人/截止日期/状态）与核心要点。\n" +
    "- 需要查看完整页面正文或关联数据库条目时，可调用 notion_read_page / notion_search / notion_query_database；不要编造未出现的属性或正文。",
  chatHint: "可检索并阅读已授权的 Notion 页面正文与数据库记录。",
  test: (context) => testNotionConnection(context),
};
