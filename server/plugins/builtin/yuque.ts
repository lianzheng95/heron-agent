import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  str,
  stripHtmlTags,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_YUQUE_API_BASE = "https://www.yuque.com/api/v2";
const MAX_DOC_BODY_CHARS = 8_000;

export interface YuqueFetchOptions {
  apiBaseUrl?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface YuqueDocSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  repoNamespace?: string;
  url: string;
  wordCount?: number;
  updatedAt?: string;
  createdAt?: string;
  author?: string;
}

export interface YuqueDocDetail extends YuqueDocSummary {
  body: string;
  truncated: boolean;
}

const VALID_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;

function isSafeSegment(seg: string): boolean {
  return Boolean(seg) && seg !== "." && seg !== ".." && VALID_SEGMENT_RE.test(seg);
}

/**
 * Parse a Yuque repository namespace (`team/docs`) or full Yuque URL
 * (`https://www.yuque.com/team/docs/...`). Rejects path traversal and invalid slugs.
 */
export function parseYuqueRepo(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;

  let parts: string[];
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (!/(^|\.)yuque\.com$/i.test(url.hostname)) return undefined;
      parts = url.pathname
        .split("/")
        .filter(Boolean)
        .map((seg) => decodeURIComponent(seg));
    } catch {
      return undefined;
    }
  } else {
    if (text.includes("\\") || text.includes("?") || text.includes("#")) return undefined;
    parts = text.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length !== 2) return undefined;
  }

  if (parts.length < 2) return undefined;
  const [login, slug] = parts;
  if (!isSafeSegment(login) || !isSafeSegment(slug)) return undefined;
  return `${login}/${slug}`;
}

export function parseYuqueDocSlug(raw: unknown): string | undefined {
  let text = str(raw);
  if (!text) return undefined;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname
        .split("/")
        .filter(Boolean)
        .map((seg) => decodeURIComponent(seg));
      if (parts.length < 3) return undefined;
      text = parts[2];
    } catch {
      return undefined;
    }
  }
  if (!isSafeSegment(text)) return undefined;
  return text;
}

function resolveToken(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.token) || str(process.env.YUQUE_TOKEN);
  return candidate || undefined;
}

export async function yuqueRequestJson<T>(
  endpointPath: string,
  options: YuqueFetchOptions & { method?: "GET" } = {},
): Promise<T> {
  const token = str(options.token);
  if (!token) {
    throw new PluginHttpError("尚未配置语雀 Token：请在「插件 → 语雀知识库」填入 X-Auth-Token。");
  }
  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_YUQUE_API_BASE);
  const url = `${base}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;
  return pluginRequestJson<T>(url, {
    method: options.method ?? "GET",
    headers: { "x-auth-token": token },
    timeoutMs: options.timeoutMs,
    providerLabel: "语雀知识库",
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
}

function parseIsoOrUndefined(raw: unknown): string | undefined {
  const text = str(raw);
  if (!text) return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function deriveYuqueOrigin(apiBaseUrl?: string): string {
  const base = normalizeBaseUrl(apiBaseUrl, DEFAULT_YUQUE_API_BASE);
  try {
    return new URL(base).origin;
  } catch {
    return "https://www.yuque.com";
  }
}

function buildDocUrl(rawUrl: unknown, namespace: string | undefined, slug: string, webOrigin = "https://www.yuque.com"): string {
  const candidate = str(rawUrl);
  if (/^https?:\/\//i.test(candidate)) return candidate;
  if (candidate.startsWith("/") && !candidate.startsWith("//")) {
    return `${webOrigin}${candidate}`;
  }
  if (namespace && slug) {
    return `${webOrigin}/${namespace}/${encodeURIComponent(slug)}`;
  }
  return safeHttpUrl(candidate, webOrigin);
}

export function normalizeYuqueDocs(
  raw: unknown,
  options: {
    repoNamespace?: string;
    webOrigin?: string;
    query?: string;
    limit?: number;
  } = {},
): YuqueDocSummary[] {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else {
    const obj = asRecord(raw);
    rows = Array.isArray(obj?.data) ? obj.data : [];
  }

  const query = str(options.query).toLowerCase();
  const limit = clampInt(options.limit, 15, 1, 50);
  const out: YuqueDocSummary[] = [];
  const seen = new Set<string>();

  for (const entry of rows) {
    const item = asRecord(entry);
    if (!item) continue;
    // Search endpoint wraps doc fields inside `target` sometimes, or puts them at top-level.
    const target = asRecord(item.target) ?? item;
    const rawId = target.id ?? item.id;
    const id =
      typeof rawId === "string"
        ? rawId.trim()
        : typeof rawId === "number" && Number.isFinite(rawId)
          ? String(Math.floor(rawId))
          : "";
    const slug = str(target.slug) || str(item.slug);
    const title = stripHtmlTags(str(target.title) || str(item.title));
    if ((!id && !slug) || !title) continue;
    const key = id || slug;
    if (seen.has(key)) continue;

    const description = stripHtmlTags(
      str(target.description) || str(item.summary) || str(target.custom_description),
    ).slice(0, 1_500);
    const book = asRecord(target.book) ?? asRecord(item.book);
    const repoNamespace = str(book?.namespace) || options.repoNamespace || undefined;
    const user = asRecord(target.user) ?? asRecord(target.last_editor);
    const author = str(user?.name) || str(user?.login) || undefined;

    if (query) {
      const haystack = `${title}\n${description}\n${slug}\n${author ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const updatedAt = parseIsoOrUndefined(target.updated_at ?? target.content_updated_at ?? item.updated_at);
    const createdAt = parseIsoOrUndefined(target.created_at ?? item.created_at);
    const wordCount =
      typeof target.word_count === "number" && Number.isFinite(target.word_count)
        ? Math.max(0, Math.floor(target.word_count))
        : undefined;
    const url = buildDocUrl(item.url ?? target.url, repoNamespace, slug, options.webOrigin);

    seen.add(key);
    out.push({
      id: id || slug,
      slug: slug || id,
      title,
      description,
      repoNamespace,
      url,
      wordCount,
      updatedAt,
      createdAt,
      author,
    });
  }

  out.sort((a, b) => {
    const am = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const bm = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    if (bm !== am) return bm - am;
    return a.id.localeCompare(b.id);
  });

  return out.slice(0, limit);
}

function docToItem(doc: YuqueDocSummary): SourceItem {
  const meta = [
    doc.repoNamespace ? `知识库: ${doc.repoNamespace}` : "",
    doc.author ? `作者: ${doc.author}` : "",
    doc.wordCount !== undefined ? `字数: ${doc.wordCount}` : "",
    doc.updatedAt ? `更新: ${doc.updatedAt}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    externalId: `yuque:${doc.id}:${doc.updatedAt || "unknown"}`,
    title: doc.title.slice(0, 200),
    url: doc.url,
    abstract: [meta, doc.description].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
    publishedAt: doc.updatedAt ?? doc.createdAt,
  };
}

export async function fetchYuqueRepoDocs(
  params: { repo: string; query?: string; limit?: number },
  options: YuqueFetchOptions = {},
): Promise<{ repo: string; docs: YuqueDocSummary[] }> {
  const repo = parseYuqueRepo(params.repo);
  if (!repo) {
    throw new PluginHttpError("无效的语雀知识库标识：请填写 `login/slug` 或完整的语雀知识库链接。");
  }
  const limit = clampInt(params.limit, 15, 1, 50);
  const [login, slug] = repo.split("/");
  const raw = await yuqueRequestJson<unknown>(
    `/repos/${encodeURIComponent(login)}/${encodeURIComponent(slug)}/docs?limit=${limit}`,
    { ...options, method: "GET" },
  );
  const docs = normalizeYuqueDocs(raw, {
    repoNamespace: repo,
    webOrigin: deriveYuqueOrigin(options.apiBaseUrl),
    query: params.query,
    limit,
  });
  return { repo, docs };
}

export async function searchYuqueDocs(
  params: { query: string; limit?: number },
  options: YuqueFetchOptions = {},
): Promise<YuqueDocSummary[]> {
  const query = str(params.query);
  if (!query) {
    throw new PluginHttpError("搜索语雀文档需要提供非空关键词 query。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const qs = new URLSearchParams({ q: query, type: "doc" });
  const raw = await yuqueRequestJson<unknown>(`/search?${qs.toString()}`, { ...options, method: "GET" });
  return normalizeYuqueDocs(raw, { webOrigin: deriveYuqueOrigin(options.apiBaseUrl), limit });
}

export async function readYuqueDoc(
  params: { repo: string; slug: string },
  options: YuqueFetchOptions = {},
): Promise<YuqueDocDetail> {
  const repo = parseYuqueRepo(params.repo);
  if (!repo) {
    throw new PluginHttpError("无效的语雀知识库标识：请填写 `login/slug` 或完整的语雀知识库链接。");
  }
  const docSlug = parseYuqueDocSlug(params.slug);
  if (!docSlug) {
    throw new PluginHttpError("无效的语雀文档 slug。");
  }
  const [login, bookSlug] = repo.split("/");
  const raw = await yuqueRequestJson<unknown>(
    `/repos/${encodeURIComponent(login)}/${encodeURIComponent(bookSlug)}/docs/${encodeURIComponent(docSlug)}`,
    { ...options, method: "GET" },
  );
  const envelope = asRecord(raw);
  const data = asRecord(envelope?.data) ?? envelope;
  if (!data) {
    throw new PluginHttpError("语雀返回了无法解析的文档数据。");
  }
  const summaries = normalizeYuqueDocs([data], { repoNamespace: repo, limit: 1 });
  const summary = summaries[0];
  if (!summary) {
    throw new PluginHttpError("语雀文档缺少标题或标识字段。");
  }
  const rawBody = str(data.body) || stripHtmlTags(str(data.body_html) || str(data.body_lake));
  const normalizedBody = rawBody.replace(/\r\n/g, "\n").trim();
  const truncated = normalizedBody.length > MAX_DOC_BODY_CHARS;
  return {
    ...summary,
    body: normalizedBody.slice(0, MAX_DOC_BODY_CHARS),
    truncated,
  };
}

export async function fetchYuqueSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<YuqueFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<SourceItem[]> {
  const repo = parseYuqueRepo(source.config.repo) ?? parseYuqueRepo(pluginConfig.defaultRepo);
  if (!repo) {
    throw new PluginHttpError("语雀知识库来源缺少有效的知识库路径（repo，例如 team/docs）。");
  }
  const { docs } = await fetchYuqueRepoDocs(
    {
      repo,
      query: str(source.config.query) || undefined,
      limit: clampInt(source.config.maxItems, 15, 1, 50),
    },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      token: resolveToken(pluginConfig),
    },
  );
  return docs.map(docToItem);
}

export async function testYuqueConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<YuqueFetchOptions, "apiBaseUrl" | "token"> = {},
): Promise<PluginTestResult> {
  const token = resolveToken(context.config);
  if (!token) {
    return { ok: false, message: "尚未配置语雀 Token：请在插件设置中填入后重试。" };
  }
  try {
    const raw = await yuqueRequestJson<unknown>("/user", {
      ...options,
      apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
      token,
      method: "GET",
    });
    const envelope = asRecord(raw);
    const data = asRecord(envelope?.data) ?? envelope;
    const name = str(data?.name);
    const login = str(data?.login);
    const display = name && login ? `${name} (@${login})` : name || login || "已认证用户";
    return {
      ok: true,
      message: `语雀知识库连接正常（当前账号：${display}）`,
      detail: { name: name || undefined, login: login || undefined },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatDocLine(doc: YuqueDocSummary): string {
  const meta = [
    doc.repoNamespace ? `[${doc.repoNamespace}]` : "",
    doc.slug ? `slug:${doc.slug}` : "",
    doc.updatedAt ? `更新 ${doc.updatedAt.slice(0, 10)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const desc = doc.description ? `  ${doc.description.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return [`- ${doc.title}${meta ? ` (${meta})` : ""}`, `  ${doc.url}`, desc].filter(Boolean).join("\n");
}

function resolveRepoFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string | undefined {
  const direct = parseYuqueRepo(explicit);
  if (direct) return direct;
  const fromConfig = parseYuqueRepo(context.config.defaultRepo);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "yuque") continue;
    const fromSource = parseYuqueRepo(source.config.repo);
    if (fromSource) return fromSource;
  }
  return undefined;
}

export const yuquePlugin: PluginManifest = {
  id: "yuque",
  name: "语雀知识库",
  description: "通过语雀 Open API 追踪团队/个人知识库的文档更新，支持关键词检索与 Markdown 正文阅读。",
  icon: "🪶",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "让助理自动跟踪团队语雀知识库的新增与变更文档，并在对话中随时检索和精读正文。",
  setupHint: "在语雀「个人设置 → Token」创建具备只读权限的个人 Token 填入下方，点击测试连接即可启用。",
  fields: [
    {
      key: "token",
      label: "语雀 Token (X-Auth-Token)",
      type: "password",
      required: true,
      secret: true,
      placeholder: "在语雀「账户设置 → Token」中生成",
      hint: "仅保存在本地 config.json，也可通过环境变量 YUQUE_TOKEN 提供。",
    },
    {
      key: "defaultRepo",
      label: "默认知识库（可选）",
      type: "text",
      placeholder: "例如 team/docs 或 https://www.yuque.com/team/docs",
      hint: "对话查询文档但未指定知识库时使用此默认值。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_YUQUE_API_BASE,
      placeholder: DEFAULT_YUQUE_API_BASE,
      hint: "默认 https://www.yuque.com/api/v2；企业空间可填入专属 API 地址。",
    },
  ],
  source: {
    types: ["yuque"],
    label: "语雀知识库",
    description: "按文档更新时间增量轮询指定语雀知识库的新文档与修订。",
    observe: "poll",
    sourceFields: [
      {
        key: "repo",
        label: "知识库路径（login/slug 或链接）",
        type: "text",
        required: true,
        placeholder: "例如 team/docs 或 https://www.yuque.com/team/docs",
      },
      {
        key: "query",
        label: "关键词过滤（可选）",
        type: "text",
        placeholder: "架构、周报、复盘",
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
    fetch: ({ source, config }) => fetchYuqueSourceItems(source, config),
  },
  tools: [
    {
      name: "yuque_search",
      label: "搜索语雀文档",
      description: "Search Yuque documents by keyword.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keyword (required)" },
          limit: { type: "number", description: "Max results (1-30, default 10)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const docs = await searchYuqueDocs(
            { query: str(args.query), limit: clampInt(args.limit, 10, 1, 30) },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          if (!docs.length) return toolOk(`语雀未检索到与「${str(args.query)}」相关的文档。`);
          return toolOk(`语雀搜索结果（共 ${docs.length} 篇）：\n${docs.map(formatDocLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "yuque_read_doc",
      label: "读取语雀文档正文",
      description: "Read the Markdown body of a specific Yuque document (capped at 8,000 characters).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string", description: "Repository namespace (login/slug) or URL; falls back to defaultRepo" },
          slug: { type: "string", description: "Document slug or full doc URL (required)" },
        },
        required: ["slug"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitRepo = str(args.repo);
        const repo = explicitRepo
          ? parseYuqueRepo(explicitRepo)
          : resolveRepoFromContext(context, str(args.slug));
        if (!repo) {
          return toolFail("无效或缺少语雀知识库路径 repo（例如 team/docs）。");
        }
        try {
          const doc = await readYuqueDoc(
            { repo, slug: str(args.slug) },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          const header = `# ${doc.title}\n来源：${doc.url}${doc.updatedAt ? ` · 更新：${doc.updatedAt}` : ""}`;
          const suffix = doc.truncated ? "\n\n（正文已截断至 8,000 字符）" : "";
          return toolOk(`${header}\n\n${doc.body || "（文档正文为空）"}${suffix}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "yuque_repo_docs",
      label: "列出语雀知识库文档",
      description: "List recently updated documents in a Yuque repository.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string", description: "Repository namespace (login/slug) or URL; falls back to defaultRepo" },
          query: { type: "string", description: "Optional keyword substring filter" },
          limit: { type: "number", description: "Max documents (1-50, default 15)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const explicitRepo = str(args.repo);
        const repo = explicitRepo ? parseYuqueRepo(explicitRepo) : resolveRepoFromContext(context);
        if (!repo) {
          return toolFail("请提供有效的知识库路径 repo（例如 team/docs），或在插件设置中配置默认知识库。");
        }
        try {
          const { docs } = await fetchYuqueRepoDocs(
            {
              repo,
              query: str(args.query) || undefined,
              limit: clampInt(args.limit, 15, 1, 50),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              token: resolveToken(context.config),
            },
          );
          if (!docs.length) return toolOk(`语雀知识库 ${repo} 当前没有符合条件的文档。`);
          return toolOk(`语雀知识库 ${repo}（共 ${docs.length} 篇）：\n${docs.map(formatDocLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【语雀知识库插件】\n" +
    "- 总结文档变更时请注明知识库路径、文档标题与更新时间，必要时调用 yuque_read_doc 精读关键章节。\n" +
    "- 保持只读检索与摘要，不编造文档中未出现的数据。",
  chatHint: "可搜索语雀知识库文档、列出近期更新并阅读 Markdown 正文。",
  test: (context) => testYuqueConnection(context),
};
