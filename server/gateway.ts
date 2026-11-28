import { nowIso, uid } from "./clock.js";
import { safeFetchText, stripHtml } from "./net.js";
import type { Store } from "./store.js";

/** Read-only tools a worker may request by default. */
export const DEFAULT_TOOLS = ["web_fetch", "citations_lookup", "github_search_code"] as const;
export type GatewayToolName = (typeof DEFAULT_TOOLS)[number];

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
    headers: { "user-agent": "AlwaysOn/0.0.3" },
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

async function runGithubSearch(args: Record<string, unknown>): Promise<ToolExecution> {
  const token = process.env.GITHUB_TOKEN;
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
        "user-agent": "AlwaysOn/0.0.3",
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
