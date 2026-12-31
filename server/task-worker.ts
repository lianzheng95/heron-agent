import {boundReader} from "./bound-observation.js";
import { HARNESS, HeronAgent, type AgentTool } from "./harness.js";
import {archiveReadProgress} from "./scheduled-observation.js";
import {sourceFileStage,workbookStage} from "./workbench/workbook-stage.js";
import {workerOfficeView} from "./workbench/worker-office.js";
import { getModels, resolveModel, extractAssistantText } from "./pi.js";
import { getProvider, hasProviderEnv } from "./providers.js";
import type {
  RunTrace,
  TraceMessage,
  WorkerCheckpointMessage,
  WorkerPayload,
  WorkerResult,
  WorkerToolSpec,
  ToolResponse,
} from "./types.js";
import { SUMMARY_HARD_LIMIT, clampSummary, validateSummary } from "./core.js";
import { RunBudget, guardTools, MODEL_REQUEST_TIMEOUT_MS } from "./budget.js";
import { trimMessages } from "./checkpoints.js";
import {monitorFinishTool} from "./monitor-finish.js";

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
    harness: HARNESS,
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
  const partial = clampSummary(streamedText, maxChars);
  return buildFailedResult(partial
    ? "run deadline reached; partial output retained in trace only"
    : "run deadline reached before a summary", budget);
}

function finish(result: WorkerResult): void {
  if (sent) return;
  sent = true;
  const withTrace: WorkerResult = { ...result, trace: result.trace ?? buildTrace(result) };
  // Do not terminate while a large trace is still in the IPC write queue.
  if (!process.send || !process.connected) return process.exit(1);
  const timer = setTimeout(() => process.exit(1), 5_000);
  try {
    process.send(withTrace, (error) => {
      clearTimeout(timer);
      process.exit(error ? 1 : 0);
    });
  } catch {
    process.exit(1);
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
  budget: RunBudget;
}

type GatewayResponse=Omit<ToolResponse,"type">;

let toolSequence = 0;
const pendingTools = new Map<string, PendingTool>();

function requestTool(budget: RunBudget, name: string, args: Record<string, unknown>): Promise<GatewayResponse> {
  toolSequence += 1;
  const requestId = `req_${process.pid}_${toolSequence}`;
  return new Promise((resolve, reject) => {
    // The parent's HTTP requests have individual timeouts. Never abandon
    // the IPC response while the parent is still working on the same tool.
    if (!process.send || !process.connected) return reject(new Error("工具网关不可用：没有 IPC 通道"));
    pendingTools.set(requestId, { resolve, reject, budget });
    const failed = (error: Error | null) => {
      if (error && pendingTools.delete(requestId)) reject(error);
    };
    try {
      process.send({ type: "tool_request", requestId, name, args }, failed);
    } catch (error) {
      pendingTools.delete(requestId);
      reject(error);
    }
  });
}

function resolveToolResponse(response: GatewayResponse): void {
  const pending = pendingTools.get(response.requestId);
  if (!pending) return;
  pending.budget.progress();
  pendingTools.delete(response.requestId);
  pending.resolve(response);
}

function gatewayTool(budget:RunBudget,spec: WorkerToolSpec,refresh?:(response:GatewayResponse,params:Record<string,unknown>)=>void): AgentTool<any> {
  return tool(spec.name, spec.label, spec.description, spec.parameters, async (_id, params: any) => {
    try {
      const response = await requestTool(budget,spec.name, (params ?? {}) as Record<string, unknown>);
      refresh?.(response,params??{});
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

  let finished: WorkerResult | undefined;
  const archive=payload.archiveObservation&&archiveReadProgress(payload.archiveObservation.unbounded);
  let streamedText = "";

  const limitLabel = limit && limit > 0 ? `${limit} 字以内` : "按用户要求的篇幅";
  const finishTool = payload.ledgerFinish?monitorFinishTool(limitLabel,maxChars,r=>{finished=r;}):tool(
    "finish_task",
    "Finish task",
    `Finish this item. Use status='done' with the final text for the user (${limitLabel}), status='cancelled' for an irrelevant item, or status='failed' with the reason when required work remains unfinished.`,
    {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "cancelled", "failed"] },
        summary: { type: "string", description: `Final text for the user (${limitLabel}); required for done` },
        reason: { type: "string", description: "Short reason for a cancelled or failed task" },
      },
      required: ["status"],
      additionalProperties: false,
    },
    async (_id, params: any) => {
      if (params.status === "failed") {
        const error = String(params.reason ?? "").trim();
        if (!error) return textResult("任务未完成时请用 reason 说明缺少什么以及原因。", true);
        finished = { status: "failed", error };
        return { ...textResult("已记录未完成原因。"), terminate: true };
      }
      if (params.status === "cancelled") {
        finished = { status: "cancelled", reason: normalizeCancelReason(params.reason) };
        return { ...textResult("已取消该任务。"), terminate: true };
      }
      const missing=archive?.missing();
      if(missing)return textResult(missing,true);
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
  let unlocked=new Set<string>();
  const office=payload.stageOffice&&workerOfficeView(specs,payload.stageOffice);
  const stage=office?.stage??(payload.stageSourceFiles?sourceFileStage(name=>unlocked.has(name)):
    payload.stageWorkbookWrites?workbookStage(specs,name=>unlocked.has(name)):undefined);
  const capability = specs
    .filter((spec) => payload.allowedTools.includes(spec.name))
    .map((spec) => gatewayTool(budget,spec,stage||archive?(response,params)=>{
      archive?.record(spec.name,params,!response.isError&&response.content.some(c=>c.type==="text"&&c.text.trim()));
      if(!stage)return;
      if(office)return office.refresh(response.officeVisible);
      unlocked=new Set((payload.stageSourceFiles?response.sourceFiles:response.workbookWrites)??[]);
    }:undefined));


  // Program-selected reads use the same gateway, permission checks, worker
  // receipts and finish_task as model-selected reads. Do not fabricate an
  // assistant turn for a run with no model calls.
  if(payload.observationRead&&!payload.resume&&!payload.ledgerFinish){
    const record=(name:string,args:Record<string,unknown>,result:unknown,isError:boolean,started:number)=>{
      traceMessages.push({role:"tool",toolCalls:[{id:"local-"+traceMessages.length,name,args:safeJson(args),
        result:formatToolResultForTrace(result),isError,durationMs:Date.now()-started}]});
    };
    let read=payload.observationRead;
    // A failed read cannot establish availability. The rail adapter has
    // already handled retries. No model can recover the missing ticket data.
    const readFailure=async(detail:string)=>{
      const source=read.name==="rail_train_search"?"12306 余票":read.name;
      const args={status:"failed",reason:"本次 "+source+" 未能核实，保留上次成功基线，等待下一次调度。"+detail.slice(0,240)};
      const start=Date.now();
      const result=await finishTool.execute("local-failure",args);
      record("finish_task",args,result,!!result.isError,start);
      return {budget,result:finished??{status:"failed" as const,error:args.reason}};
    };
    while(!budget.exhausted&&payload.allowedTools.includes(read.name)&&specs.some(s=>s.name===read.name)){
      const started=Date.now();
      budget.addStep();
      let reply:GatewayResponse;
      try{reply=await requestTool(budget,read.name,read.args);}
      catch(error){
        record(read.name,read.args,textResult(error instanceof Error?error.message:"网关错误",true),true,started);
        if(read.name==="rail_train_search"||boundReader(read.name))return readFailure("工具网关未返回有效回执。");
        break;
      }
      record(read.name,read.args,reply,!!reply.isError,started);
      archive?.record(read.name,read.args,!reply.isError&&reply.content.some(c=>!!c.text.trim()));
      const step=reply.observationStep;
      if((read.name==="rail_train_search"||boundReader(read.name))&&(reply.isError||!step))
        return readFailure(reply.isError?reply.content[0]?.text??"查询失败。":"目标、字段或前后范围无法可靠对齐。");
      if(reply.isError||!step)break;
      if("next" in step){read=step.next;continue;}
      const args={status:"done",summary:step.summary};
      const start=Date.now();
      const result=await finishTool.execute("local-finish",args);
      record("finish_task",args,result,!!result.isError,start);
      if(finished)return {budget,result:finished};
      break;
    }
    // No trusted comparison was available. Leave a trace of the fallback
    // and let the normal agent and independent reviewer handle the request.
    traceMessages.push({role:"system",text:"自动比对证据不足，转入模型核对。"});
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
  /**
   * Budget enforcement lives at the tool boundary: once the run is over
   * budget, every tool except finish_task refuses to run, which forces the
   * model to deliver whatever it already has instead of looping.
   */
  const budgeted = guardTools([finishTool, ...capability], budget) as AgentTool<any>[];

  const resumeMessages = payload.resume ? sanitizeResumeMessages(payload.resume.messages) : [];
  let lastNotice = -Infinity;
  const agent = new HeronAgent({
    requestTimeoutMs: MODEL_REQUEST_TIMEOUT_MS,
    onModelProgress: () => {
      if (!budget.limits.idleTimeout) return;
      budget.progress();
      const now = Date.now();
      if (now - lastNotice < 1000 || !process.connected) return;
      lastNotice = now;
      process.send?.({ type: "model_progress" }, () => {});
    },
    toolStage:stage,
    initialState: {
      systemPrompt: payload.systemPrompt,
      model,
      tools: budgeted,
      thinkingLevel: model.reasoning ? "low" : "off",
      ...(resumeMessages.length ? { messages: resumeMessages as any[] } : {}),
    },
    streamFn: models.streamSimple.bind(models),
    requireFinishTask: true,
  });
  let lastTool: string | undefined;
  let lastToolAt: string | undefined;
  const cumulativeSteps = () => resumedSteps + Math.max(0, budget.steps - budgetStepOffset);

  // Report a failure with the partial trace before the parent kills the worker.
  let deadline:NodeJS.Timeout;
  const checkIdle=()=>{
    if (finished) return;
    const left=budget.remainingMs();
    if(left>0){
      deadline=setTimeout(checkIdle,left);
      deadline.unref?.();
      return;
    }
    traceUsage.costUsd = Number(budget.costUsd.toFixed(6));
    agent.abort();
    finish(buildDeadlineResult(streamedText, maxChars, budget));
  };
  deadline=setTimeout(checkIdle,Math.max(1,budget.remainingMs()));
  deadline.unref?.();

  agent.subscribe((event: any) => {
    if(event.type==="model_tools"){
      traceMessages.push({role:"transport",text:JSON.stringify({step:event.step,tools:event.tools.map((t:AgentTool)=>t.name)})});
    }else if(event.type==="model_retry"){
      traceMessages.push({role:"transport",text:JSON.stringify({status:event.status,step:event.step,attempt:event.attempt,waitMs:event.waitMs})});
    } else if (event.type === "message_end" && event.message?.role === "assistant") {
      if(event.message.stopReason!=="error"&&event.message.stopReason!=="aborted")budget.progress();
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
        stopReason: event.message.stopReason,
        text: text || undefined,
        thinking: thinking || undefined,
        usage: usage ? { inputTokens: Number(usage.input ?? 0), outputTokens: Number(usage.output ?? 0) } : undefined,
      });
    } else if (event.type === "tool_execution_start") {
      traceMessages.push({
        role: "tool",
        toolCalls: [{ id: String(event.toolCallId), name: String(event.toolName), args: safeJson(event.args) }],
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
      if(!event.isError)budget.progress();
      lastTool = String(event.toolName ?? "") || lastTool;
      lastToolAt = new Date().toISOString();
      const last = [...traceMessages].reverse().find((message) => message.toolCalls?.some((call) => call.id === event.toolCallId));
      const call = last?.toolCalls?.find((item) => item.id === event.toolCallId);
      if (call) {
        // Keep up to 16k characters plus four server-generated file headers.
        const grouped=call.name==="read_file"&&payload.toolSpecs?.some(s=>s.name==="read_file"&&
          typeof s.parameters.properties==="object"&&s.parameters.properties!==null&&"group" in s.parameters.properties)&&
          /^\s*\{\s*"group"\s*:\s*"(?:inputs|previous)"\s*\}\s*$/.test(call.args??"");
        call.result = formatToolResultForTrace(event.result,grouped?17_000:4_000);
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
  return { budget, result: { status: "failed", error: "未调用 finish_task，任务未完成。" } };
}

/** Format a Heron tool result (`{ content: [{ type: "text", text }] }`) for trace files. */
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

process.on("disconnect", () => {
  for (const pending of pendingTools.values()) pending.reject(new Error("工具网关连接已断开"));
  pendingTools.clear();
  if (currentPayload) process.exit(1);
});

process.on("message", async (message: unknown) => {
  const typed = message as { type?: string } & GatewayResponse;
  if (typed?.type === "tool_progress") {
    pendingTools.get(typed.requestId)?.budget.progress();
    return;
  }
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
