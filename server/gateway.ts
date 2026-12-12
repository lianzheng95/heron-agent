import { XMLParser } from "fast-xml-parser";
import { nowIso, uid } from "./clock.js";
import { safeFetchText, stripHtml } from "./net.js";
import { listFiles, readTextFile, writeTextFile, resolveWorkspaceRoot, FileAccessError } from "./fs-tools.js";
import { appendProfileEntryDetailed } from "./memory.js";
import { recordMemoryItem, syncProfileDiffToMemoryRsi } from "./memory-rsi.js";
import { notifyNow } from "./outbox.js";
import { runFeishuTool } from "./feishu-tools.js";
import type { FeishuService } from "./feishu-service.js";
import type { ProfileDimension } from "./memory.js";
import type { Store } from "./store.js";
import { BUILTIN_PLUGINS } from "./plugins/registry.js";
import { PluginService } from "./plugins/service.js";
import { fetchWithSafeRedirects, readBoundedResponseText } from "./plugins/http-kit.js";
import type { PluginManifest, PluginToolContext, ToolExecutionResult } from "./plugins/types.js";
import { USER_AGENT } from "./version.js";

/**
 * Every tool any built-in plugin exposes. A Monitor's CapabilityBundle is a
 * subset of this list (validated on write), so adding a plugin is what makes its
 * tools selectable, auditable and budget-guarded. Tools implemented inside this
 * gateway (core tools) declare metadata in their plugin manifests; plugin-owned
 * tools are dispatched to the plugin implementation.
 */
export const GATEWAY_TOOLS: readonly string[] = BUILTIN_PLUGINS.flatMap((plugin) =>
  plugin.tools.map((tool) => tool.name),
);

export type GatewayToolName = string;

/** Read-only, network-only subset. Kept for callers that want a narrow bundle. */
export const DEFAULT_TOOLS = ["web_fetch", "citations_lookup", "github_search_code"] as const;

/**
 * The bundle a task gets when it does not restrict itself. A Monitor that never
 * picked tools receives the full set of enabled plugin tools; the runtime then
 * removes tools whose plugin the user switched off.
 */
export const ALL_TOOLS: readonly string[] = GATEWAY_TOOLS;

/** The bundle for a task: its Monitor's list, or the full set when unset. */
export function resolveAllowedTools(monitor?: { tools?: string[] }): string[] {
  return monitor?.tools?.length ? [...monitor.tools] : [...ALL_TOOLS];
}

export interface ToolContext {
  taskId?: string;
  runId?: string;
  monitorId?: string;
  taskUrl?: string;
  workspaceDir?: string;
  allowedTools: string[];
  /** Feishu capability, owned by the control plane. Absent when not configured. */
  feishu?: FeishuService;
  /** Optional shared PluginService (includes loaded dynamic user plugins). */
  plugins?: PluginService;
}

export interface ToolExecution {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
}

function text(body: string, isError = false): ToolExecution {
  return { content: [{ type: "text", text: body }], isError };
}

export function normalizeArxivId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^[0-9]{4}\.[0-9]{4,5}(v\d+)?$/i.test(trimmed)) return trimmed;
  return trimmed.match(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/i)?.[1];
}

function xmlText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(xmlText).filter(Boolean).join(" ");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof record["#text"] === "string") parts.push(record["#text"]);
    if (typeof record["#cdata"] === "string") parts.push(record["#cdata"]);
    for (const [key, nested] of Object.entries(record)) {
      if (key === "#text" || key === "#cdata" || key.startsWith("@_")) continue;
      const textPart = xmlText(nested);
      if (textPart) parts.push(textPart);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }
  return "";
}

export function buildArxivSearchQuery(query: string): string {
  const clean = query.trim();
  if (/(?:^|[\s(])(?:all|ti|au|abs|co|jr|cat|rn|id):/i.test(clean)) return clean;
  return `all:${clean}`;
}

export function formatArxivSearchXml(xml: string): string {
  const parser = new XMLParser({ ignoreAttributes: false, trimValues: true, parseTagValue: false });
  const parsed = parser.parse(xml) as { feed?: { entry?: unknown } };
  const raw = parsed?.feed?.entry;
  const entries = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Array<Record<string, unknown>>;
  if (!entries.length) return "没有找到相关论文。";
  const lines = entries.map((entry) => {
    const rawAuthors = Array.isArray(entry.author) ? entry.author : entry.author ? [entry.author] : [];
    const authors = rawAuthors
      .map((item) => xmlText((item as Record<string, unknown>)?.name).trim())
      .filter(Boolean)
      .slice(0, 4)
      .join(", ");
    const title = stripHtml(xmlText(entry.title)).replace(/\s+/g, " ").trim();
    const id = xmlText(entry.id).trim();
    const published = xmlText(entry.published).trim();
    const summary = stripHtml(xmlText(entry.summary)).replace(/\s+/g, " ").trim().slice(0, 400);
    return [
      title,
      id,
      published ? `published ${published.slice(0, 10)}` : "",
      authors ? `authors ${authors}` : "",
      summary,
    ]
      .filter(Boolean)
      .join("\n");
  });
  return lines.join("\n\n---\n\n");
}

function pluginService(store: Store): PluginService {
  return new PluginService(store, BUILTIN_PLUGINS);
}

/** Core tools are implemented in this gateway; plugins supply the rest. */
const CORE_TOOL_NAMES = new Set([
  "read_file",
  "list_files",
  "write_file",
  "remember",
  "notify_user",
  "web_fetch",
  "web_search",
  "citations_lookup",
  "github_search_code",
  "arxiv_search",
  "feishu_list_chats",
  "feishu_read_messages",
  "feishu_send_message",
  "feishu_doc",
  "feishu_bitable",
  "feishu_sheet",
]);

function pluginToolContext(
  store: Store,
  context: ToolContext,
  plugin: PluginManifest,
  service: PluginService,
): PluginToolContext {
  return service.toolContext(plugin.id, {
    taskId: context.taskId,
    runId: context.runId,
    monitorId: context.monitorId,
    taskUrl: context.taskUrl,
    services: { feishu: context.feishu },
  });
}

const SENSITIVE_ARG_KEY = /(secret|token|password|passwd|api[-_]?key|cookie|auth|credential|private[-_]?key)/i;
const SENSITIVE_URL_QUERY = /([?&](?:token|api_key|apikey|secret|key|access_token)=)[^&#\s]+/gi;

/** Recursively mask credential-like tool argument keys and URL token query params before writing to SQLite audit logs. */
export function redactToolArgs(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.replace(SENSITIVE_URL_QUERY, "$1[REDACTED]");
  }
  if (depth > 6 || value === null || value === undefined || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactToolArgs(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_ARG_KEY.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactToolArgs(val, depth + 1);
    }
  }
  return out;
}

/**
 * The Tool Gateway runs in the control plane, never in the worker process:
 * credentials (GITHUB_TOKEN) and network egress stay here, the worker only
 * receives a capability list and gets results back over IPC. Plugin tools run
 * here too, with their own configuration and permission switch enforced.
 */
export async function executeTool(
  store: Store,
  context: ToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
  const started = Date.now();
  const id = uid("tool");
  const safeArgs = redactToolArgs(args) as Record<string, unknown>;
  const record = (status: "ok" | "error" | "denied", result: ToolExecution, error?: string) => {
    store.recordToolCall({
      id,
      runId: context.runId,
      taskId: context.taskId,
      monitorId: context.monitorId,
      name,
      args: safeArgs,
      status,
      error,
      outputChars: result.content.reduce((sum, block) => sum + block.text.length, 0),
      durationMs: Date.now() - started,
      createdAt: nowIso(),
    });
  };

  if (!context.allowedTools.includes(name)) {
    const result = text(`工具 ${name} 不在当前 Monitor 的 CapabilityBundle 中，调用被拒绝。`, true);
    record("denied", result, "not_in_capability_bundle");
    return result;
  }

  const service = context.plugins ?? pluginService(store);
  const owner = service.toolOwner(name);
  if (owner && !service.enabled(owner.id)) {
    const result = text(`插件「${owner.name}」已停用，工具 ${name} 不可用。`, true);
    record("denied", result, "plugin_disabled");
    return result;
  }
  if (owner && !service.toolEnabled(owner.id, name)) {
    const result = text(`工具 ${name} 已在「${owner.name}」插件权限里关闭。`, true);
    record("denied", result, "tool_disabled");
    return result;
  }

  try {
    let result: ToolExecution;
    if (!CORE_TOOL_NAMES.has(name)) {
      if (!owner) {
        result = text(`未知工具：${name}`, true);
      } else {
        const executed: ToolExecutionResult = await service.executeTool(
          name,
          pluginToolContext(store, context, owner, service),
          args,
        );
        result = { content: executed.content, isError: Boolean(executed.isError) };
      }
      record(result.isError ? "error" : "ok", result, result.isError ? "tool_error" : undefined);
      return result;
    }

    switch (name) {
      case "web_fetch":
        result = await runWebFetch(args);
        break;
      case "citations_lookup":
        result = await runCitations(context, args);
        break;
      case "github_search_code":
        result = await runGithubSearch(service, args);
        break;
      case "arxiv_search":
        result = await runArxivSearch(args);
        break;
      case "web_search":
        result = await runWebSearch(service, args);
        break;
      case "read_file":
        result = runReadFile(store, context, args);
        break;
      case "list_files":
        result = runListFiles(store, context, args);
        break;
      case "write_file":
        result = runWriteFile(store, context, args);
        break;
      case "remember":
        result = runRemember(store, context, args);
        break;
      case "notify_user":
        result = runNotify(store, context, args);
        break;
      case "feishu_list_chats":
      case "feishu_read_messages":
      case "feishu_send_message":
      case "feishu_doc":
      case "feishu_bitable":
      case "feishu_sheet":
        result = await runFeishuTool(context.feishu, name, args);
        break;
      default:
        result = text(`未知工具：${name}`, true);
        break;
    }
    record(result.isError ? "error" : "ok", result, result.isError ? "tool_error" : undefined);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const result = text(`工具执行失败：${message}`, true);
    record("error", result, message);
    return result;
  }
}

async function runWebFetch(args: Record<string, unknown>): Promise<ToolExecution> {
  const url = String(args.url ?? "").trim();
  if (!url) return text("缺少 url", true);
  const { text: body, finalUrl } = await safeFetchText(url);
  const readable = stripHtml(body).slice(0, 8000);
  if (!readable) return text("(empty page)", true);
  return text(`URL: ${finalUrl}\n\n${readable}`);
}

const SCHOLAR_CACHE_TTL_MS = 10 * 60_000;
const SCHOLAR_CACHE_MAX = 128;
const scholarCache = new Map<string, { expiresAt: number; text: string }>();

function getCachedScholar(key: string): string | undefined {
  const hit = scholarCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    scholarCache.delete(key);
    return undefined;
  }
  return hit.text;
}

function setCachedScholar(key: string, value: string): void {
  if (scholarCache.size >= SCHOLAR_CACHE_MAX) {
    const oldest = scholarCache.keys().next().value;
    if (oldest) scholarCache.delete(oldest);
  }
  scholarCache.set(key, { expiresAt: Date.now() + SCHOLAR_CACHE_TTL_MS, text: value });
}

async function fetchScholarWithRetry(url: string, providerLabel: string, timeoutMs: number): Promise<Response> {
  const attempt = async () =>
    (
      await fetchWithSafeRedirects(url, {
        timeoutMs,
        providerLabel,
        headers: { "user-agent": USER_AGENT },
      })
    ).response;
  let response = await attempt();
  if (response.status === 429 || response.status === 503) {
    await response.body?.cancel?.().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1_500));
    response = await attempt();
  }
  return response;
}

async function runCitations(context: ToolContext, args: Record<string, unknown>): Promise<ToolExecution> {
  const id = normalizeArxivId(String(args.arxivId ?? "")) || normalizeArxivId(context.taskUrl) || "";
  if (!/^[0-9]{4}\.[0-9]{4,5}(v\d+)?$/i.test(id)) {
    return text("没有找到有效的 arXiv id，无法查询引用。", true);
  }
  const cacheKey = `s2:${id.toLowerCase()}`;
  const cached = getCachedScholar(cacheKey);
  if (cached) return text(cached);

  const url =
    `https://api.semanticscholar.org/graph/v1/paper/arXiv:${encodeURIComponent(id)}` +
    "?fields=title,citationCount,influentialCitationCount,venue,year,authors,externalIds";
  const response = await fetchScholarWithRetry(url, "Semantic Scholar", 20_000);
  if (!response.ok) return text(`Semantic Scholar HTTP ${response.status}`, true);
  const { text: rawBody } = await readBoundedResponseText(response, 1_000_000);
  const data = JSON.parse(rawBody) as {
    title?: string;
    citationCount?: number;
    influentialCitationCount?: number;
    venue?: string;
    year?: number;
    authors?: Array<{ name?: string }>;
  };
  const formatted = JSON.stringify(
    {
      title: data.title,
      citationCount: data.citationCount,
      influentialCitationCount: data.influentialCitationCount,
      venue: data.venue,
      year: data.year,
      authors: (data.authors ?? []).map((author) => author.name),
    },
    null,
    2,
  );
  setCachedScholar(cacheKey, formatted);
  return text(formatted);
}

function configSecret(service: PluginService, pluginId: string, key: string): string {
  const val = service.config(pluginId)[key];
  return typeof val === "string" ? val.trim() : "";
}

async function runGithubSearch(service: PluginService, args: Record<string, unknown>): Promise<ToolExecution> {
  const token =
    configSecret(service, "research", "githubToken") ||
    configSecret(service, "github", "token") ||
    (process.env.GITHUB_TOKEN ?? "").trim();
  if (!token) {
    return text("GITHUB_TOKEN 未配置，无法搜索代码；可在「插件 → 引用与代码检索 / GitHub」中填写 Token（或设置环境变量 GITHUB_TOKEN），或用 web_fetch 检查论文页链接。", true);
  }
  const query = String(args.query ?? "").trim();
  if (!query) return text("缺少 query", true);
  const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
  const { response } = await fetchWithSafeRedirects(
    `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=${limit}`,
    {
      timeoutMs: 20_000,
      providerLabel: "GitHub",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": USER_AGENT,
      },
    },
  );
  if (!response.ok) return text(`GitHub HTTP ${response.status}`, true);
  const { text: rawBody } = await readBoundedResponseText(response, 2_000_000);
  const data = JSON.parse(rawBody) as {
    items?: Array<{ repository?: { full_name?: string }; path?: string; html_url?: string }>;
  };
  const lines = (data.items ?? []).map(
    (item) => `${item.repository?.full_name ?? "?"} · ${item.path ?? "?"}\n${item.html_url ?? ""}`,
  );
  return text(lines.join("\n\n") || "没有结果");
}

/**
 * Structured arXiv search: the difference between "watch a query" and "answer a
 * question right now" without creating a Monitor.
 */
async function runArxivSearch(args: Record<string, unknown>): Promise<ToolExecution> {
  const query = String(args.query ?? "").trim();
  if (!query) return text("缺少 query", true);
  const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
  const builtQuery = buildArxivSearchQuery(query);
  const cacheKey = `arxiv:${builtQuery.toLowerCase()}:${limit}`;
  const cached = getCachedScholar(cacheKey);
  if (cached) return text(cached);

  const url =
    "https://export.arxiv.org/api/query?search_query=" +
    encodeURIComponent(builtQuery) +
    `&start=0&max_results=${limit}&sortBy=submittedDate&sortOrder=descending`;
  const response = await fetchScholarWithRetry(url, "arXiv", 25_000);
  if (!response.ok) return text(`arXiv HTTP ${response.status}`, true);
  const { text: xml } = await readBoundedResponseText(response, 4_000_000);
  const formatted = formatArxivSearchXml(xml);
  setCachedScholar(cacheKey, formatted);
  return text(formatted);
}

/**
 * Web search needs a provider key (Tavily or Brave). Without one the tool says
 * exactly what to configure instead of pretending the web is unreachable.
 */
async function runWebSearch(service: PluginService, args: Record<string, unknown>): Promise<ToolExecution> {
  const query = String(args.query ?? "").trim();
  if (!query) return text("缺少 query", true);
  const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
  const tavily = configSecret(service, "web", "tavilyApiKey") || (process.env.TAVILY_API_KEY ?? "").trim();
  const brave = configSecret(service, "web", "braveApiKey") || (process.env.BRAVE_API_KEY ?? "").trim();

  /** Provider errors carry the reason in the body; "HTTP 432" alone is useless. */
  const failure = async (provider: string, response: Response): Promise<string> => {
    let detail = "";
    try {
      detail = (await readBoundedResponseText(response, 32_768)).text.replace(/\s+/g, " ").trim().slice(0, 300);
    } catch {
      // body already consumed or unreadable
    }
    const hint =
      response.status === 401 || response.status === 403
        ? "（key 无效或权限不足）"
        : response.status === 432 || response.status === 429
          ? "（额度已用完或被限流，换 key、升级套餐，或先用 arxiv_search / web_fetch）"
          : "";
    return `${provider} HTTP ${response.status}${hint}${detail ? `：${detail}` : ""}`;
  };

  /** A second provider is a real fallback: quotas run out unattended. */
  const exhausted = (status: number) => status === 401 || status === 403 || status === 429 || status === 432;
  const problems: string[] = [];

  if (tavily) {
    const { response } = await fetchWithSafeRedirects("https://api.tavily.com/search", {
      method: "POST",
      timeoutMs: 25_000,
      providerLabel: "Tavily",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: tavily, query, max_results: limit, search_depth: "basic" }),
    });
    if (response.ok) {
      const { text: rawBody } = await readBoundedResponseText(response, 2_000_000);
      const data = JSON.parse(rawBody) as { results?: Array<{ title?: string; url?: string; content?: string }> };
      const rows = (data.results ?? []).map(
        (item) => `${item.title ?? ""}\n${item.url ?? ""}\n${(item.content ?? "").slice(0, 400)}`,
      );
      return text(rows.join("\n\n---\n\n") || "没有结果");
    }
    problems.push(await failure("Tavily", response));
    if (!brave || !exhausted(response.status)) return text(problems.join("\n"), true);
  }

  if (brave) {
    const { response } = await fetchWithSafeRedirects(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`,
      {
        timeoutMs: 25_000,
        providerLabel: "Brave",
        headers: { accept: "application/json", "x-subscription-token": brave, "user-agent": USER_AGENT },
      },
    );
    if (response.ok) {
      const { text: rawBody } = await readBoundedResponseText(response, 2_000_000);
      const data = JSON.parse(rawBody) as {
        web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
      };
      const rows = (data.web?.results ?? []).map(
        (item) => `${item.title ?? ""}\n${item.url ?? ""}\n${stripHtml(item.description ?? "").slice(0, 400)}`,
      );
      const prefix = problems.length ? `（Tavily 不可用，已改用 Brave）\n\n` : "";
      return text(`${prefix}${rows.join("\n\n---\n\n") || "没有结果"}`);
    }
    problems.push(await failure("Brave", response));
    return text(problems.join("\n"), true);
  }

  if (problems.length) return text(problems.join("\n"), true);
  return text(
    "web_search 还没有配置搜索服务：可在「插件 → 网页抓取与搜索」中填写 Tavily/Brave API Key（或在 .env 设置 TAVILY_API_KEY / BRAVE_API_KEY）。现在也可以用 web_fetch 直接读已知网址。",
    true,
  );
}

function runReadFile(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  try {
    const root = resolveWorkspaceRoot(store, context.workspaceDir);
    const file = readTextFile(root, String(args.path ?? ""));
    const body = file.text.length > 12_000 ? `${file.text.slice(0, 12_000)}\n…（已截断）` : file.text;
    return text(`工作区：${root}\n文件：${file.path}（${file.bytes} 字节${file.truncated ? "，已按大小截断" : ""}）\n\n${body}`);
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法读取：${error.message}`, true);
    throw error;
  }
}

function runListFiles(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  try {
    const root = resolveWorkspaceRoot(store, context.workspaceDir);
    const listing = listFiles(root, String(args.path ?? "."));
    if (!listing.entries.length) return text(`工作区（${root}）中的目录 ${listing.dir} 当前为空。`);
    const lines = listing.entries.map(
      (entry) => `${entry.isDir ? "[目录]" : `${entry.bytes}B`}\t${entry.path}`,
    );
    return text(`工作区：${root}\n目录：${listing.dir}\n\n${lines.join("\n")}${listing.truncated ? "\n（只显示前 60 项）" : ""}`);
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法列出：${error.message}`, true);
    throw error;
  }
}

function runWriteFile(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  try {
    const root = resolveWorkspaceRoot(store, context.workspaceDir);
    const mode = args.mode === "append" ? "append" : "overwrite";
    const written = writeTextFile(root, String(args.path ?? ""), String(args.content ?? ""), mode);
    return text(
      `已${mode === "append" ? "追加写入" : "写入"}工作区文件：${written.path}（当前 ${written.bytes} 字节，工作区：${root}）`,
    );
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法写入：${error.message}`, true);
    throw error;
  }
}

const PROFILE_DIMENSIONS = new Set(["identity", "goals", "interests", "output", "boundaries"]);

/**
 * Let an unattended run persist a durable fact. Without this the memory layer
 * only learns while the user is chatting; a week of background work taught it
 * nothing.
 */
function runRemember(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  const dimension = String(args.dimension ?? "").trim();
  const content = String(args.content ?? "").trim();
  if (!PROFILE_DIMENSIONS.has(dimension)) {
    return text("dimension 必须是 identity / goals / interests / output / boundaries。", true);
  }
  if (!content) return text("缺少 content", true);
  if (content.length > 300) {
    return text("一条记忆最多 300 字，请精简后再写入。", true);
  }
  const dim = dimension as ProfileDimension;
  const result = appendProfileEntryDetailed(store, dim, content);
  try {
    if (result.outcome === "superseded" && result.matched?.text) {
      syncProfileDiffToMemoryRsi(
        store,
        [{ dimension: dim, text: result.matched.text }],
        [],
      );
    }
    recordMemoryItem(store, {
      content,
      dimension: dim,
      layer: "semantic",
      monitorId: context.monitorId,
      taskId: context.taskId,
      provenanceTags: ["origin:worker_remember"],
      sourceKind: result.outcome === "superseded" ? "user_correction" : "observation",
      contradicts: result.outcome === "superseded",
      confidence: result.outcome === "superseded" ? 0.9 : 0.78,
    });
  } catch {
    // Keep USER.md write authoritative even if RSI auxiliary store rejects edge input
  }
  if (result.outcome === "duplicate") {
    return text(`画像里已有接近的记录（${result.matched?.text ?? ""}），没有重复写入。`);
  }
  if (result.outcome === "superseded") {
    return text(`已用新说法替换旧记录（原记录：${result.matched?.text ?? ""}）。`);
  }
  return text(`已记入「${dimension}」。`);
}

function runNotify(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  const title = String(args.title ?? "").trim().slice(0, 200);
  const body = String(args.body ?? "").trim().slice(0, 4_000);
  if (!title || !body) return text("需要 title 和 body", true);
  const monitor = context.monitorId ? store.getMonitor(context.monitorId) : undefined;
  const output = monitor?.output;
  const channel = output?.channel ?? "local";
  const target =
    channel === "feishu" ? output?.chatId : channel === "webhook" ? output?.webhookUrl : undefined;
  const requiresApproval = output?.notify === "approval";
  const record = notifyNow(store, {
    title,
    body,
    taskId: context.taskId,
    monitorId: context.monitorId,
    channel,
    target,
    requiresApproval,
  });
  return text(
    requiresApproval
      ? `已排入通知队列（${record.id}），等待人工审批后发送给用户。`
      : `已排入通知队列（${record.id}），下次投递会发给用户。`,
  );
}
