import { XMLParser } from "fast-xml-parser";
import { nowIso, uid } from "./clock.js";
import { safeFetchText, stripHtml } from "./net.js";
import { listFiles, readTextFile, filesRoot, FileAccessError } from "./fs-tools.js";
import { appendProfileEntryDetailed } from "./memory.js";
import { notifyNow } from "./outbox.js";
import type { ProfileDimension } from "./memory.js";
import type { Store } from "./store.js";

/**
 * Every tool the gateway can execute. A Monitor's CapabilityBundle is a subset
 * of this list (validated on write), so adding a tool here is what makes it
 * selectable, auditable and budget-guarded.
 */
export const GATEWAY_TOOLS = [
  "web_fetch",
  "citations_lookup",
  "github_search_code",
  "arxiv_search",
  "web_search",
  "read_file",
  "list_files",
  "remember",
  "notify_user",
] as const;
export type GatewayToolName = (typeof GATEWAY_TOOLS)[number];

/** Read-only, network-only subset. Kept for callers that want a narrow bundle. */
export const DEFAULT_TOOLS = ["web_fetch", "citations_lookup", "github_search_code"] as const;

/**
 * The bundle a task gets when it does not restrict itself.
 *
 * A Monitor that never picked tools used to receive only `DEFAULT_TOOLS`, which
 * made half the product look broken ("why can't it read my notes?"). The user
 * asked for full permissions by default; a Monitor can still narrow this list.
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
  allowedTools: string[];
}

export interface ToolExecution {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
}

function text(body: string, isError = false): ToolExecution {
  return { content: [{ type: "text", text: body }], isError };
}

function arxivIdFrom(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.match(/(?:arxiv\.org\/abs\/|arxiv:)([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/i)?.[1];
}

/**
 * The Tool Gateway runs in the control plane, never in the worker process:
 * credentials (GITHUB_TOKEN) and network egress stay here, the worker only
 * receives a capability list and gets results back over IPC.
 */
export async function executeTool(
  store: Store,
  context: ToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolExecution> {
  const started = Date.now();
  const id = uid("tool");
  const record = (status: "ok" | "error" | "denied", result: ToolExecution, error?: string) => {
    store.recordToolCall({
      id,
      runId: context.runId,
      taskId: context.taskId,
      monitorId: context.monitorId,
      name,
      args,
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

  try {
    let result: ToolExecution;
    switch (name) {
      case "web_fetch":
        result = await runWebFetch(args);
        break;
      case "citations_lookup":
        result = await runCitations(context, args);
        break;
      case "github_search_code":
        result = await runGithubSearch(args);
        break;
      case "arxiv_search":
        result = await runArxivSearch(args);
        break;
      case "web_search":
        result = await runWebSearch(args);
        break;
      case "read_file":
        result = runReadFile(store, args);
        break;
      case "list_files":
        result = runListFiles(store, args);
        break;
      case "remember":
        result = runRemember(store, args);
        break;
      case "notify_user":
        result = runNotify(store, context, args);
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

async function runCitations(context: ToolContext, args: Record<string, unknown>): Promise<ToolExecution> {
  const id = String(args.arxivId ?? "").trim() || arxivIdFrom(context.taskUrl) || "";
  if (!/^[0-9]{4}\.[0-9]{4,5}(v\d+)?$/.test(id)) {
    return text("没有找到有效的 arXiv id，无法查询引用。", true);
  }
  const url =
    `https://api.semanticscholar.org/graph/v1/paper/arXiv:${encodeURIComponent(id)}` +
    "?fields=title,citationCount,influentialCitationCount,venue,year,authors,externalIds";
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers: { "user-agent": "Heron/0.0.3" },
  });
  if (!response.ok) return text(`Semantic Scholar HTTP ${response.status}`, true);
  const data = (await response.json()) as {
    title?: string;
    citationCount?: number;
    influentialCitationCount?: number;
    venue?: string;
    year?: number;
    authors?: Array<{ name?: string }>;
  };
  return text(
    JSON.stringify(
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
    ),
  );
}

async function runGithubSearch(args: Record<string, unknown>): Promise<ToolExecution> {  const token = process.env.GITHUB_TOKEN;
  if (!token) return text("GITHUB_TOKEN 未配置，无法搜索代码；可以用 web_fetch 检查论文页中的 GitHub 链接。", true);
  const query = String(args.query ?? "").trim();
  if (!query) return text("缺少 query", true);
  const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
  const response = await fetch(
    `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=${limit}`,
    {
      signal: AbortSignal.timeout(20_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "Heron/0.0.3",
      },
    },
  );
  if (!response.ok) return text(`GitHub HTTP ${response.status}`, true);
  const data = (await response.json()) as { items?: Array<{ repository?: { full_name?: string }; path?: string; html_url?: string }> };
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
  const url =
    "https://export.arxiv.org/api/query?search_query=" +
    encodeURIComponent(`all:${query}`) +
    `&start=0&max_results=${limit}&sortBy=submittedDate&sortOrder=descending`;
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000), headers: { "user-agent": "Heron/0.4.0" } });
  if (!response.ok) return text(`arXiv HTTP ${response.status}`, true);
  const xml = await response.text();
  const parser = new XMLParser({ ignoreAttributes: false, trimValues: true });
  const parsed = parser.parse(xml) as { feed?: { entry?: unknown } };
  const raw = parsed?.feed?.entry;
  const entries = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Array<{
    title?: string;
    summary?: string;
    id?: string;
    published?: string;
    author?: unknown;
  }>;
  if (!entries.length) return text("没有找到相关论文。");
  const lines = entries.map((entry) => {
    const authors = Array.isArray(entry.author)
      ? entry.author.map((item: any) => item?.name).filter(Boolean).slice(0, 4).join(", ")
      : (entry.author as any)?.name ?? "";
    return [
      String(entry.title ?? "").replace(/\s+/g, " ").trim(),
      String(entry.id ?? "").trim(),
      entry.published ? `published ${String(entry.published).slice(0, 10)}` : "",
      authors ? `authors ${authors}` : "",
      String(entry.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 400),
    ]
      .filter(Boolean)
      .join("\n");
  });
  return text(lines.join("\n\n---\n\n"));
}

/**
 * Web search needs a provider key (Tavily or Brave). Without one the tool says
 * exactly what to configure instead of pretending the web is unreachable.
 */
async function runWebSearch(args: Record<string, unknown>): Promise<ToolExecution> {
  const query = String(args.query ?? "").trim();
  if (!query) return text("缺少 query", true);
  const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
  const tavily = process.env.TAVILY_API_KEY;
  const brave = process.env.BRAVE_API_KEY;

  /** Provider errors carry the reason in the body; "HTTP 432" alone is useless. */
  const failure = async (provider: string, response: Response): Promise<string> => {
    let detail = "";
    try {
      detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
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
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      signal: AbortSignal.timeout(25_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: tavily, query, max_results: limit, search_depth: "basic" }),
    });
    if (response.ok) {
      const data = (await response.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
      const rows = (data.results ?? []).map(
        (item) => `${item.title ?? ""}\n${item.url ?? ""}\n${(item.content ?? "").slice(0, 400)}`,
      );
      return text(rows.join("\n\n---\n\n") || "没有结果");
    }
    problems.push(await failure("Tavily", response));
    if (!brave || !exhausted(response.status)) return text(problems.join("\n"), true);
  }

  if (brave) {
    const response = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`,
      {
        signal: AbortSignal.timeout(25_000),
        headers: { accept: "application/json", "x-subscription-token": brave, "user-agent": "Heron/0.4.0" },
      },
    );
    if (response.ok) {
      const data = (await response.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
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
    "web_search 还没有配置搜索服务：在 .env 里设置 TAVILY_API_KEY 或 BRAVE_API_KEY 后重启。现在可以用 web_fetch 直接读已知网址。",
    true,
  );
}

function runReadFile(store: Store, args: Record<string, unknown>): ToolExecution {
  try {
    const root = filesRoot(store);
    const file = readTextFile(root, String(args.path ?? ""));
    const body = file.text.length > 12_000 ? `${file.text.slice(0, 12_000)}\n…（已截断）` : file.text;
    return text(`文件：${file.path}（${file.bytes} 字节${file.truncated ? "，已按大小截断" : ""}）\n\n${body}`);
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法读取：${error.message}`, true);
    throw error;
  }
}

function runListFiles(store: Store, args: Record<string, unknown>): ToolExecution {
  try {
    const root = filesRoot(store);
    const listing = listFiles(root, String(args.path ?? "."));
    if (!listing.entries.length) return text(`目录 ${listing.dir} 是空的。`);
    const lines = listing.entries.map(
      (entry) => `${entry.isDir ? "[目录]" : `${entry.bytes}B`}\t${entry.path}`,
    );
    return text(`目录：${listing.dir}\n\n${lines.join("\n")}${listing.truncated ? "\n（只显示前 60 项）" : ""}`);
  } catch (error) {
    if (error instanceof FileAccessError) return text(`无法列出：${error.message}`, true);
    throw error;
  }
}

const PROFILE_DIMENSIONS = new Set(["identity", "goals", "interests", "output", "boundaries"]);

/**
 * Let an unattended run persist a durable fact. Without this the memory layer
 * only learns while the user is chatting; a week of background work taught it
 * nothing.
 */
function runRemember(store: Store, args: Record<string, unknown>): ToolExecution {
  const dimension = String(args.dimension ?? "").trim();
  const content = String(args.content ?? "").trim();
  if (!PROFILE_DIMENSIONS.has(dimension)) {
    return text("dimension 必须是 identity / goals / interests / output / boundaries。", true);
  }
  if (!content) return text("缺少 content", true);
  const result = appendProfileEntryDetailed(store, dimension as ProfileDimension, content);
  if (result.outcome === "duplicate") {
    return text(`画像里已有接近的记录（${result.matched?.text ?? ""}），没有重复写入。`);
  }
  if (result.outcome === "superseded") {
    return text(`已用新说法替换旧记录（原记录：${result.matched?.text ?? ""}）。`);
  }
  return text(`已记入「${dimension}」。`);
}

function runNotify(store: Store, context: ToolContext, args: Record<string, unknown>): ToolExecution {
  const title = String(args.title ?? "").trim();
  const body = String(args.body ?? "").trim();
  if (!title || !body) return text("需要 title 和 body", true);
  const record = notifyNow(store, {
    title,
    body,
    taskId: context.taskId,
    monitorId: context.monitorId,
  });
  return text(`已排入通知队列（${record.id}），下次投递会发给用户。`);
}
