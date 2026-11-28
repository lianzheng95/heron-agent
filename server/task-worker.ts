import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { RunTrace, TraceMessage, WorkerPayload, WorkerResult } from "./types.js";
import { SUMMARY_HARD_LIMIT, clampSummary, validateSummary } from "./core.js";
import { resolveModel, extractAssistantText } from "./pi.js";
import { getProvider, hasProviderEnv } from "./providers.js";
import { RunBudget, guardTools } from "./budget.js";

process.on("uncaughtException", (error) => {
  finish({ status: "failed", error: `worker uncaught: ${error.message}` });
});
process.on("unhandledRejection", (error) => {
  finish({ status: "failed", error: `worker rejection: ${error instanceof Error ? error.message : String(error)}` });
});

let sent = false;
let currentPayload: WorkerPayload | undefined;
let traceMessages: TraceMessage[] = [];
let traceUsage: { inputTokens: number; outputTokens: number; costUsd?: number } = { inputTokens: 0, outputTokens: 0 };
let traceStartedAt = new Date().toISOString();

function buildTrace(result?: { status: string; summary?: string; reason?: string; error?: string }): RunTrace | undefined {
  if (!currentPayload) return undefined;
  return {
    runId: currentPayload.runId,
    taskId: currentPayload.task.id,
    monitorId: currentPayload.task.monitorId,
    provider: currentPayload.provider,
    model: currentPayload.model,
    startedAt: traceStartedAt,
    endedAt: new Date().toISOString(),
    systemPrompt: currentPayload.systemPrompt,
    userMessage: currentPayload.userMessage,
    messages: traceMessages,
    usage: traceUsage,
    result,
  };
}

function finish(result: WorkerResult): void {
  if (sent) return;
  sent = true;
  const withTrace: WorkerResult = { ...result, trace: result.trace ?? buildTrace(result) };
  try {
    process.send?.(withTrace);
  } finally {
    setTimeout(() => process.exit(0), 100);
  }
}

function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text }],
    details: {},
    isError,
  };
}

function tool(name: string, label: string, description: string, parameters: object, execute: AgentTool<any>["execute"]): AgentTool<any> {
  return { name, label, description, parameters, execute };
}

// ---------------------------------------------------------------------------
// Tool Gateway client: the worker never touches credentials or the network for
// tools. It asks the parent process over IPC and waits for the result.
// ---------------------------------------------------------------------------

interface PendingTool {
  resolve(response: GatewayResponse): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

interface GatewayResponse {
  requestId: string;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

let toolSequence = 0;
const pendingTools = new Map<string, PendingTool>();

function requestTool(name: string, args: Record<string, unknown>): Promise<GatewayResponse> {
  toolSequence += 1;
  const requestId = `req_${process.pid}_${toolSequence}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingTools.delete(requestId);
      reject(new Error("工具网关超时（60s）"));
    }, 60_000);
    pendingTools.set(requestId, { resolve, reject, timer });
    if (!process.send) {
      clearTimeout(timer);
      pendingTools.delete(requestId);
      reject(new Error("工具网关不可用：没有 IPC 通道"));
      return;
    }
    process.send({ type: "tool_request", requestId, name, args });
  });
}

function resolveToolResponse(response: GatewayResponse): void {
  const pending = pendingTools.get(response.requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingTools.delete(response.requestId);
  pending.resolve(response);
}

function gatewayTool(name: string, label: string, description: string, parameters: object): AgentTool<any> {
  return tool(name, label, description, parameters, async (_id, params: any) => {
    try {
      const response = await requestTool(name, (params ?? {}) as Record<string, unknown>);
      return {
        content: response.content,
        details: { via: "gateway" },
        isError: Boolean(response.isError),
      };
    } catch (error) {
      return textResult(`工具调用失败：${error instanceof Error ? error.message : String(error)}`, true);
    }
  });
}

async function runAgent(payload: WorkerPayload): Promise<{ result: WorkerResult; budget: RunBudget }> {
  const budget = new RunBudget(payload.budget);
  const limit = payload.maxSummaryChars ?? payload.monitor?.maxSummaryChars ?? undefined;
  const maxChars = limit && limit > 0 ? limit : SUMMARY_HARD_LIMIT;

  if (payload.demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const excerpt = (payload.task.abstract ?? payload.task.title).replace(/\s+/g, " ").slice(0, 180);
    return {
      budget,
      result: {
        status: "done",
        demo: true,
        summary: clampSummary(
          `（演示摘要）${payload.task.title}：${excerpt}${excerpt.length >= 180 ? "…" : ""} 这是 Always-On 流程的示例输出，配置 API Key 后会由模型生成真实摘要。`,
          maxChars,
        ),
      },
    };
  }

  const provider = getProvider(payload.provider);
  if (!hasProviderEnv(provider.id)) {
    return {
      budget,
      result: { status: "failed", error: `未配置 ${provider.label} API Key。请在设置里配置。` },
    };
  }

  const models = builtinModels();
  const model = resolveModel(models, provider.id, payload.model);
  let finished: WorkerResult | undefined;
  let streamedText = "";
  let assistantError = "";

  const limitLabel = limit && limit > 0 ? `${limit} 字以内` : "按用户要求的篇幅";
  const finishTool = tool(
    "finish_task",
    "Finish task",
    `Finish this item. Use status='done' with the final text for the user (${limitLabel}), or status='cancelled' with a short reason if the item does not match the user's request.`,
    {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "cancelled"] },
        summary: { type: "string", description: `Final text for the user (${limitLabel}); required for done` },
        reason: { type: "string", description: "Short cancellation reason; required for cancelled" },
      },
      required: ["status"],
      additionalProperties: false,
    },
    async (_id, params: any) => {
      if (params.status === "cancelled") {
        finished = { status: "cancelled", reason: String(params.reason ?? "not_relevant") };
        return { ...textResult("已取消该任务。"), terminate: true };
      }
      const checked = validateSummary(String(params.summary ?? ""), maxChars);
      if (!checked.ok) return textResult(checked.error, true);
      finished = { status: "done", summary: checked.summary };
      return { ...textResult("已完成。"), terminate: true };
    },
  );

  const citationsTool = gatewayTool(
    "citations_lookup",
    "Look up citations",
    "Look up citation count, venue, year, and authors for an arXiv paper using Semantic Scholar.",
    {
      type: "object",
      properties: { arxivId: { type: "string", description: "arXiv id, e.g. 2611.00001" } },
      additionalProperties: false,
    },
  );

  const githubTool = gatewayTool(
    "github_search_code",
    "Search GitHub code",
    "Search GitHub code for a paper/project. Requires GITHUB_TOKEN in the control plane; if unavailable, use web_fetch on the paper page instead.",
    {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query, e.g. paper title or method name" },
        limit: { type: "number", description: "Max results, default 5" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  );

  const webTool = gatewayTool(
    "web_fetch",
    "Fetch web page",
    "Fetch a public web page and return readable text. Use it to inspect paper pages for GitHub links or more details.",
    {
      type: "object",
      properties: { url: { type: "string", description: "http/https URL" } },
      required: ["url"],
      additionalProperties: false,
    },
  );

  const arxivTool = gatewayTool(
    "arxiv_search",
    "Search arXiv",
    "Search arXiv by topic and return the newest matching papers with title, link, date, authors and abstract. Use it when the item mentions a method or topic you need context on.",
    {
      type: "object",
      properties: {
        query: { type: "string", description: "Search terms, e.g. 'agent memory'" },
        limit: { type: "number", description: "Max results, default 5" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  );

  const searchTool = gatewayTool(
    "web_search",
    "Search the web",
    "Search the public web (Tavily or Brave, configured in the control plane). Returns titles, links and snippets.",
    {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        limit: { type: "number", description: "Max results, default 5" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  );

  const readTool = gatewayTool(
    "read_file",
    "Read a local file",
    "Read a text file from the user's allowed folder (notes, markdown, csv, json). Paths are relative to that folder; anything outside it is refused.",
    {
      type: "object",
      properties: { path: { type: "string", description: "Relative path, e.g. notes/project.md" } },
      required: ["path"],
      additionalProperties: false,
    },
  );

  const listTool = gatewayTool(
    "list_files",
    "List the allowed folder",
    "List files and directories under the user's allowed folder to find what exists before reading it.",
    {
      type: "object",
      properties: { path: { type: "string", description: "Relative directory, default '.'" } },
      additionalProperties: false,
    },
  );

  const rememberTool = gatewayTool(
    "remember",
    "Remember one durable fact",
    [
      "Record one stable, cross-session fact about the user into their profile.",
      "Only for durable things (who they are, long-term projects, lasting preferences, hard boundaries) — never task-scoped details.",
      "One sentence, max 300 characters.",
    ].join(" "),
    {
      type: "object",
      properties: {
        dimension: { type: "string", enum: ["identity", "goals", "interests", "output", "boundaries"] },
        content: { type: "string", description: "One sentence, max 300 chars" },
      },
      required: ["dimension", "content"],
      additionalProperties: false,
    },
  );

  const notifyTool = gatewayTool(
    "notify_user",
    "Tell the user now",
    [
      "Send one short message to the user immediately, without finishing the task.",
      "Use it only when something is time-sensitive or needs a decision before you can continue.",
      "The final summary still goes through finish_task; do not duplicate the same content twice.",
    ].join(" "),
    {
      type: "object",
      properties: {
        title: { type: "string", description: "Short headline, max 120 chars" },
        body: { type: "string", description: "One or two sentences" },
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
  );

  /**
   * Budget enforcement lives at the tool boundary: once the run is over
   * budget, every tool except finish_task refuses to run, which forces the
   * model to deliver whatever it already has instead of looping.
   */
  const capability = [
    citationsTool,
    githubTool,
    webTool,
    arxivTool,
    searchTool,
    readTool,
    listTool,
    rememberTool,
    notifyTool,
  ].filter((item) => payload.allowedTools.includes(item.name));
  const budgeted = guardTools([finishTool, ...capability], budget) as AgentTool<any>[];

  const agent = new Agent({
    initialState: {
      systemPrompt: payload.systemPrompt,
      model,
      tools: budgeted,
      thinkingLevel: model.reasoning ? "low" : "off",
    },
    streamFn: models.streamSimple.bind(models),
  });

  // Hard wall-clock deadline: the parent kills the process a little later, so
  // this is the worker's chance to write a partial result instead of dying
  // silently.
  const deadline = setTimeout(() => {
    if (finished) return;
    const fallback = clampSummary(streamedText, maxChars);
    finish(
      fallback
        ? { status: "done", summary: fallback, error: "run deadline reached; partial output used" }
        : { status: "failed", error: "run deadline reached before a summary" },
    );
  }, payload.budget.maxRuntimeMs);

  agent.subscribe((event: any) => {
    if (event.type === "message_end" && event.message?.role === "assistant") {
      if (event.message.stopReason === "error" || event.message.stopReason === "aborted") {
        assistantError = String(event.message.errorMessage ?? event.message.stopReason ?? "model call failed");
      }
      const usage = event.message.usage;
      if (usage) {
        budget.addUsage({
          inputTokens: usage.input,
          outputTokens: usage.output,
          model: payload.model,
          costUsd: typeof usage.cost?.total === "number" ? usage.cost.total : undefined,
        });
        traceUsage.inputTokens += Number(usage.input ?? 0);
        traceUsage.outputTokens += Number(usage.output ?? 0);
      }
      const text = extractAssistantText(event.message);
      if (text) streamedText = text;
      const thinking = (event.message.content ?? [])
        .filter((block: any) => block?.type === "thinking")
        .map((block: any) => String(block.thinking ?? ""))
        .join("");
      traceMessages.push({
        role: "assistant",
        text: text || undefined,
        thinking: thinking || undefined,
        usage: usage ? { inputTokens: Number(usage.input ?? 0), outputTokens: Number(usage.output ?? 0) } : undefined,
      });
    } else if (event.type === "tool_execution_start") {
      traceMessages.push({
        role: "tool",
        toolCalls: [{ name: String(event.toolName), args: safeJson(event.args) }],
      });
    } else if (event.type === "tool_execution_end") {
      const last = [...traceMessages].reverse().find((message) => message.toolCalls?.some((call) => call.result === undefined));
      const call = last?.toolCalls?.find((item) => item.result === undefined);
      if (call) {
        call.result = String(event.result ?? "").slice(0, 4_000);
        call.isError = Boolean(event.isError);
        call.durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
      }
    }
  });

  await agent.prompt(payload.userMessage);
  clearTimeout(deadline);

  if (finished) return { budget, result: finished };
  if (assistantError) return { budget, result: { status: "failed", error: `模型调用失败：${assistantError}` } };
  const fallback = clampSummary(streamedText, maxChars);
  if (fallback) {
    return {
      budget,
      result: {
        status: "done",
        summary: fallback,
        error: "模型没有调用 finish_task；已使用最终文本作为摘要。",
      },
    };
  }
  return { budget, result: { status: "failed", error: "模型没有产生摘要或调用 finish_task。" } };
}

function safeJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

process.on("message", async (message: unknown) => {
  const typed = message as { type?: string } & GatewayResponse;
  if (typed?.type === "tool_response") {
    resolveToolResponse(typed);
    return;
  }

  const payload = message as WorkerPayload;
  currentPayload = payload;
  traceStartedAt = new Date().toISOString();
  traceMessages = [{ role: "user", text: payload.userMessage }];
  traceUsage = { inputTokens: 0, outputTokens: 0 };
  try {
    const { result, budget } = await runAgent(payload);
    traceUsage.costUsd = Number(budget.costUsd.toFixed(6));
    finish({
      ...result,
      steps: budget.steps,
      costUsd: Number(budget.costUsd.toFixed(6)),
      inputTokens: budget.inputTokens,
      outputTokens: budget.outputTokens,
    });
  } catch (error) {
    finish({ status: "failed", error: error instanceof Error ? error.message : String(error) });
  }
});
