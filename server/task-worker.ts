import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { getModels, resolveModel, extractAssistantText } from "./pi.js";
import { getProvider, hasProviderEnv } from "./providers.js";
import type {
  RunTrace,
  TraceMessage,
  WorkerCheckpointMessage,
  WorkerPayload,
  WorkerResult,
  WorkerToolSpec,
} from "./types.js";
import { SUMMARY_HARD_LIMIT, clampSummary, validateSummary } from "./core.js";
import { RunBudget, guardTools } from "./budget.js";
import { trimMessages } from "./checkpoints.js";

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
/** Steps completed by the interrupted attempt this run resumes (0 for fresh runs). */
let resumedSteps = 0;
/** Steps pre-charged to the budget so a resumed run cannot loop past the task's step limit. */
let budgetStepOffset = 0;

/**
 * Continuation prompt for a resumed run. The prior transcript is already in the
 * agent's context; this only tells the model where it stopped.
 */
export function resumeInstruction(steps: number): string {
  return `（系统）上次执行在第 ${Math.max(1, steps)} 步中断，请基于以上已完成的步骤继续完成任务，不要重复已完成的工具调用；完成后调用 finish_task。`;
}

/**
 * Clean a checkpoint transcript before seeding the agent: drop failed/aborted
 * assistant turns and any trailing assistant tool call whose results never
 * arrived, so the transcript ends on a consistent boundary.
 */
export function sanitizeResumeMessages(messages: unknown[]): unknown[] {
  const cleaned = (Array.isArray(messages) ? messages : []).filter((message) => {
    if (!message || typeof message !== "object") return false;
    const typed = message as { role?: unknown; stopReason?: unknown };
    if (typed.role === "assistant" && (typed.stopReason === "error" || typed.stopReason === "aborted")) return false;
    return typeof typed.role === "string";
  });
  while (cleaned.length) {
    const last = cleaned[cleaned.length - 1] as { role?: unknown; content?: unknown };
    const hasToolCall =
      last.role === "assistant" &&
      Array.isArray(last.content) &&
      last.content.some((block) => block && typeof block === "object" && (block as { type?: unknown }).type === "toolCall");
    if (!hasToolCall) break;
    cleaned.pop();
  }
  return cleaned;
}

function sendCheckpoint(message: WorkerCheckpointMessage): void {
  if (sent || !process.send) return;
  try {
    process.send(message);
  } catch {
    // A checkpoint is advisory; never let IPC trouble fail the run.
  }
}

export function buildTraceForPayload(
  payload: WorkerPayload,
  input: {
    startedAt: string;
    endedAt?: string;
    messages: TraceMessage[];
    usage: { inputTokens: number; outputTokens: number; costUsd?: number };
    result?: { status: string; summary?: string; reason?: string; error?: string };
  },
): RunTrace {
  return {
    runId: payload.runId,
    taskId: payload.task.id,
    monitorId: payload.task.monitorId,
    provenance: {
      triggerKind: payload.task.triggerKind,
      originChatSessionId: payload.task.originChatSessionId ?? payload.monitor?.originChatSessionId,
      monitorId: payload.task.monitorId,
      monitorName: payload.monitor?.name,
      scheduleId: payload.task.scheduleId,
      eventId: payload.task.eventId,
      sourceId: payload.task.sourceId,
      sourceName: payload.task.sourceName,
      tags: payload.task.provenanceTags,
    },
    provider: payload.provider,
    model: payload.model,
    startedAt: input.startedAt,
    endedAt: input.endedAt ?? new Date().toISOString(),
    systemPrompt: payload.systemPrompt,
    userMessage: payload.userMessage,
    messages: input.messages,
    usage: input.usage,
    result: input.result,
  };
}

function buildTrace(result?: { status: string; summary?: string; reason?: string; error?: string }): RunTrace | undefined {
  if (!currentPayload) return undefined;
  return buildTraceForPayload(currentPayload, {
    startedAt: traceStartedAt,
    messages: traceMessages,
    usage: traceUsage,
    result,
  });
}

export function normalizeCancelReason(raw: unknown): string {
  const clean = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  return clean || "not_relevant";
}

export function buildFailedResult(
  error: unknown,
  budget: Pick<RunBudget, "steps" | "costUsd" | "inputTokens" | "outputTokens">,
): WorkerResult {
  return {
    status: "failed",
    error: error instanceof Error ? error.message : String(error),
    steps: budget.steps,
    costUsd: Number(budget.costUsd.toFixed(6)),
    inputTokens: budget.inputTokens,
    outputTokens: budget.outputTokens,
  };
}

export function buildDeadlineResult(
  streamedText: string,
  maxChars: number,
  budget: Pick<RunBudget, "steps" | "costUsd" | "inputTokens" | "outputTokens">,
): WorkerResult {
  const fallback = clampSummary(streamedText, maxChars);
  const usage = {
    steps: budget.steps,
    costUsd: Number(budget.costUsd.toFixed(6)),
    inputTokens: budget.inputTokens,
    outputTokens: budget.outputTokens,
  };
  return fallback
    ? { status: "done", summary: fallback, error: "run deadline reached; partial output used", ...usage }
    : { status: "failed", error: "run deadline reached before a summary", ...usage };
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

function tool(
  name: string,
  label: string,
  description: string,
  parameters: object,
  execute: AgentTool<any>["execute"],
): AgentTool<any> {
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

function gatewayTool(spec: WorkerToolSpec): AgentTool<any> {
  return tool(spec.name, spec.label, spec.description, spec.parameters, async (_id, params: any) => {
    try {
      const response = await requestTool(spec.name, (params ?? {}) as Record<string, unknown>);
      return {
        content: response.content,
        details: { via: "gateway", plugin: spec.pluginId },
        isError: Boolean(response.isError),
      };
    } catch (error) {
      return textResult(`工具调用失败：${error instanceof Error ? error.message : String(error)}`, true);
    }
  });
}

async function runAgent(
  payload: WorkerPayload,
  budget = new RunBudget(payload.budget),
): Promise<{ result: WorkerResult; budget: RunBudget }> {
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

  const provider = getProvider(payload.provider, payload.customProviders, payload.ollamaBaseUrl);
  if (!hasProviderEnv(provider.id, payload.customProviders)) {
    return {
      budget,
      result: { status: "failed", error: `未配置 ${provider.label} API Key。请在设置里配置。` },
    };
  }

  const models = getModels({
    customProviders: payload.customProviders,
    ollamaBaseUrl: payload.ollamaBaseUrl,
    ensureProviderId: provider.id,
    ensureModelId: payload.model,
  });
  const model = resolveModel(models, provider.id, payload.model, payload.customProviders, payload.ollamaBaseUrl);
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
        finished = { status: "cancelled", reason: normalizeCancelReason(params.reason) };
        return { ...textResult("已取消该任务。"), terminate: true };
      }
      const checked = validateSummary(String(params.summary ?? ""), maxChars);
      if (!checked.ok) return textResult(checked.error, true);
      finished = { status: "done", summary: checked.summary };
      return { ...textResult("已完成。"), terminate: true };
    },
  );

  // The tool surface is exactly what the control plane resolved for this task:
  // only enabled plugins, only the task's capability bundle, no other plugin's
  // tools or prompt instructions.
  const specs = payload.toolSpecs ?? [];
  const capability = specs
    .filter((spec) => payload.allowedTools.includes(spec.name))
    .map((spec) => gatewayTool(spec));

  /**
   * Budget enforcement lives at the tool boundary: once the run is over
   * budget, every tool except finish_task refuses to run, which forces the
   * model to deliver whatever it already has instead of looping.
   */
  const budgeted = guardTools([finishTool, ...capability], budget) as AgentTool<any>[];

  const resumeMessages = payload.resume ? sanitizeResumeMessages(payload.resume.messages) : [];
  const agent = new Agent({
    initialState: {
      systemPrompt: payload.systemPrompt,
      model,
      tools: budgeted,
      thinkingLevel: model.reasoning ? "low" : "off",
      ...(resumeMessages.length ? { messages: resumeMessages as any[] } : {}),
    },
    streamFn: models.streamSimple.bind(models),
  });
  let lastTool: string | undefined;
  let lastToolAt: string | undefined;
  const cumulativeSteps = () => resumedSteps + Math.max(0, budget.steps - budgetStepOffset);

  // Hard wall-clock deadline: the parent kills the process a little later, so
  // this is the worker's chance to write a partial result instead of dying
  // silently.
  const deadline = setTimeout(() => {
    if (finished) return;
    traceUsage.costUsd = Number(budget.costUsd.toFixed(6));
    finish(buildDeadlineResult(streamedText, maxChars, budget));
  }, payload.budget.maxRuntimeMs);
  deadline.unref?.();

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
    } else if (event.type === "turn_end") {
      // A turn is complete (assistant message + all its tool results): the
      // transcript is at a consistent boundary and safe to resume from.
      sendCheckpoint({
        type: "checkpoint",
        steps: cumulativeSteps(),
        lastTool,
        lastToolAt,
        messages: trimMessages([...(agent.state.messages ?? [])]),
        partialText: streamedText ? streamedText.slice(0, 4_000) : undefined,
      });
    } else if (event.type === "tool_execution_end") {
      lastTool = String(event.toolName ?? "") || lastTool;
      lastToolAt = new Date().toISOString();
      const last = [...traceMessages].reverse().find((message) => message.toolCalls?.some((call) => call.result === undefined));
      const call = last?.toolCalls?.find((item) => item.result === undefined);
      if (call) {
        call.result = formatToolResultForTrace(event.result);
        call.isError = Boolean(event.isError);
        call.durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
      }
    }
  });

  try {
    await agent.prompt(resumeMessages.length ? resumeInstruction(resumedSteps) : payload.userMessage);
  } finally {
    clearTimeout(deadline);
  }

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

/** Format a Pi tool result (`{ content: [{ type: "text", text }] }`) for trace files. */
export function formatToolResultForTrace(result: unknown, maxChars = 4_000): string {
  if (result === undefined || result === null) return "";
  if (typeof result === "string") return result.slice(0, maxChars);
  if (typeof result === "object" && "content" in result) {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const text = content
        .filter(
          (block): block is { type: "text"; text: string } =>
            typeof block === "object" &&
            block !== null &&
            "type" in block &&
            (block as { type?: unknown }).type === "text" &&
            typeof (block as { text?: unknown }).text === "string",
        )
        .map((block) => block.text)
        .join("\n");
      if (text) return text.slice(0, maxChars);
    }
  }
  return (safeJson(result) ?? String(result)).slice(0, maxChars);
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
  const budget = new RunBudget(payload.budget);
  const resuming = Boolean(payload.resume && sanitizeResumeMessages(payload.resume.messages).length);
  if (!resuming) payload.resume = undefined;
  resumedSteps = resuming ? Math.max(0, Math.floor(Number(payload.resume?.steps ?? 0)) || 0) : 0;
  // The step limit is per task, not per attempt: charge the steps the
  // interrupted attempt already used, but always leave room to wrap up.
  budgetStepOffset = resuming ? Math.min(resumedSteps, Math.max(0, payload.budget.maxSteps - 2)) : 0;
  if (budgetStepOffset) budget.addStep(budgetStepOffset);
  if (resuming) {
    traceMessages.push({ role: "user", text: resumeInstruction(resumedSteps) });
  }
  try {
    const { result } = await runAgent(payload, budget);
    traceUsage.costUsd = Number(budget.costUsd.toFixed(6));
    finish({
      ...result,
      steps: Math.max(0, budget.steps - budgetStepOffset),
      costUsd: Number(budget.costUsd.toFixed(6)),
      inputTokens: budget.inputTokens,
      outputTokens: budget.outputTokens,
    });
  } catch (error) {
    traceUsage.costUsd = Number(budget.costUsd.toFixed(6));
    finish(buildFailedResult(error, budget));
  }
});
