/**
 * DeepSeek Harness owns the step loop, native tool execution and cancellation.
 * pi-ai handles transport and JSON schema validation. Keep its lossless messages (including
 * provider-specific replay metadata) for existing Heron checkpoints.
 */
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { testAdmission } from "./model-admission.js";
import { modelToolDefinitions } from "./apps/docs/block-parameters.js";
import { visibleTools,type ToolStage } from "./tool-stage.js";
import { Context } from "@deepseek-ai/cordis";
import Timer from "@deepseek-ai/cordis-plugin-timer";
import Llm, { LlmAdapter, ToolCallId, createUserMessage, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import Projection from "@deepseek-ai/dsh-session-projection";
import Sessions from "@deepseek-ai/dsh-session-store";
import Data from "@deepseek-ai/dsh-session-data-persisted";
import Prompt from "@deepseek-ai/dsh-system-prompt";
import Tools from "@deepseek-ai/dsh-tools";
import { AgentToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import * as NativeTools from "@deepseek-ai/dsh-tool-registry-native";
import Agents from "@deepseek-ai/dsh-agent";
import Loop from "@deepseek-ai/dsh-agent-loop";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { SessionId } from "@deepseek-ai/dsh-session";
import { normalizeContext, validateToolArguments, type AssistantMessage, type Message, type Model, type SimpleStreamOptions, type StreamFunction, type ToolCall } from "@earendil-works/pi-ai";

export const HARNESS = "deepseek-harness";
type Result = { content: Array<{ type: "text"; text: string }>; details?: unknown; isError?: boolean; terminate?: boolean;
  billTotals?:import("./plugins/bill-evidence.js").BillTotals };
export interface AgentTool<Args = unknown> {
  name: string;
  label: string;
  description: string;
  parameters: object;
  execute(id: string, args: Args, signal?: AbortSignal): Promise<Result> | Result;
}
interface Options {
  verifyRead?: boolean;
  readGroups?:string[][];
  evidence?: ReturnType<typeof import("./turn-evidence.js").turnEvidence>;
  conversation?:import("./conversation-state.js").ConversationCheck;
  requestTimeoutMs?:number;
  onModelProgress?:()=>void;
  meteredReviewDeadline?: number;
  paperRetry?:import("./scholar-requests.js").PaperRetry;
  toolStage?:ToolStage;
  // The parent may pair a successful raw file lookup with one explicit
  // local month summary. It can never register or grant an extra tool.
  billRead?:import("./plugins/bill-evidence.js").BillRead;
  initialState: {
    systemPrompt: string;
    model: Model<any>;
    tools: AgentTool<any>[];
    messages?: Message[];
    thinkingLevel?: "low" | "off";
  };
  streamFn: StreamFunction<any, SimpleStreamOptions>;
  getApiKey?: (provider: string) => string | undefined;
  onPayload?: SimpleStreamOptions["onPayload"];
  requireFinishTask?: boolean;
  /** Read grants come from the parent registry, never from model arguments. */
  repeatableReads?: ReadonlySet<string>;
  beforeToolCall?: () => Promise<{ block: boolean; terminate?: boolean; reason: string } | undefined>;
}
type Event = { type: string; message?: AssistantMessage; [key: string]: unknown };
type Emit = (event: Event) => void;

// Explicit, per-async-context observer for acceptance runs. Never share a
// process-wide trace sink between users or include transport credentials.
const observers = new AsyncLocalStorage<Emit>();
export function withHarnessTrace<T>(observe: Emit, run: () => T): T {
  return observers.run(observe, run);
}

// Timings are trace-only. A long generation may still be streaming while
// the UI receives no text. Retain no content, payload size or reasoning.
export function requestClock(start:number){
  let open:number|undefined,first:number|undefined,last:number|undefined;
  return {
    tick(type:string,now:number){
      if(type==="start"){open??=now;return;}
      if(type==="done"||type==="error")return;
      first??=now;
      last=now;
    },
    read(now:number){
      return {elapsedMs:now-start,openedMs:open===undefined?null:open-start,
        firstEventMs:first===undefined?null:first-start,idleMs:now-(last??start)};
    }
  };
}

function errorResult(text: string): Result {
  return { content: [{ type: "text", text }], isError: true };
}

// A retry may only repeat an empty, rejected provider request. Never
// replay a turn, an interrupted generation, or an already settled tool.
export function rejectedStatus(message:AssistantMessage|undefined,started:boolean){
  if(!message||message.stopReason!=="error")return;
  const error=message.errorMessage??"";
  if(/^402\b/.test(error))return 402;
  if(started||!/^429\b/.test(error)||/retry[-_ ]?after/i.test(error)||message.content.length||
     !message.usage||[message.usage.input,message.usage.output,message.usage.cacheRead,
       message.usage.cacheWrite,message.usage.totalTokens,message.usage.cost?.total].some(n=>n!==0))return;
  return 429;
}

class ProviderBridge extends LlmAdapter {
  revising = false;
  verifying = false;
  // A tool-free answer that skipped a requested read can contain invented
  // facts. Keep it in the audit stream, but never use it as lookup context.
  private unsupported?: Message;
  beginReadCheck(){
    const draft=this.messages.at(-1);
    if(draft?.role==="assistant" && !draft.content.some(c=>c.type==="toolCall"))this.unsupported=draft;
    this.verifying=true;
  }
  // A missing-receipt pass can narrow the current offer, never replay an
  // operation. The read policy comes from the registry, not the draft.
  canVerify(name:string) {
    if(name==="tool_search")return true;
    if(/^(?:jd|taobao|boss|maimai)_/.test(name))return false;
    return this.options.repeatableReads?.has(name==="fetch_url"?"web_fetch":name)===true;
  }
  readonly attempted = new Set<string>();
  private pending: ToolCall[] = [];
  private results = new Map<string, Result>();
  private calls = 0;
  private previousKey = "";
  private repeats = 0;
  private failedReads = 0;
  private checkedBills=false;
  terminal = false;
  failure?: Error;

  private readonly definitions:ReturnType<typeof modelToolDefinitions>;
  modelTools:ReturnType<typeof modelToolDefinitions>;
  constructor(private options: Options, readonly messages: Message[], private emit: Emit, private observe?:Emit) {
    super();
    const {model,tools}=options.initialState;
    this.definitions=tools;
    this.modelTools=modelToolDefinitions(model,visibleTools(tools,options.toolStage));
  }

  providerInfo(provider: string) { return { id: provider, name: provider }; }

  async execute(tool: AgentTool<any>, id: string, args: unknown, signal: AbortSignal, parentToolCallId?:string): Promise<Result> {
    const start = Date.now();
    const origin=parentToolCallId?{origin:tool.name==="arxiv_search"?"paper_retry":"bound_local_read",parentToolCallId}:{};
    this.emit({ type: "tool_execution_start", toolName: tool.name, toolCallId: id, args,...origin });
    let result: Result;
    try {
      signal.throwIfAborted();
      if (this.revising) throw new Error("交付复核不能再次调用工具。");
      if(this.verifying&&!this.canVerify(tool.name))throw new Error("补查只允许当前已授权的只读操作。");
      if (tool.name !== "tool_search") this.attempted.add(tool.name);
      const key = JSON.stringify([tool.name, args]);
      if(!parentToolCallId){
        this.repeats = key === this.previousKey ? this.repeats + 1 : 1;
        this.previousKey = key;
      }
      if (this.terminal || this.failure) throw new Error("该任务已结束，未执行后续工具。");
      // The model chose all calls in this batch against one fixed offer.
      // Even a successful create earlier in the batch cannot change it.
      if((this.options.toolStage?.live||this.options.toolStage?.deferred.has(tool.name))&&!this.modelTools.some(t=>t.name===tool.name))
        throw new Error(this.options.toolStage.denial??"本次请求未提供此工具。请先查到或创建对应在线文件，仅限新工作簿时须先新建或导入。下一步再按可用工具操作。");
      if (this.repeats > 3 && !this.options.requireFinishTask && !this.options.repeatableReads?.has(tool.name)) {
        this.failure = new Error(`工具 ${tool.name} 连续重复相同参数，已停止本轮执行。`);
        throw this.failure;
      }
      if(this.failedReads>=3&&tool.name!=="finish_task"){
        this.failure=new Error(this.options.requireFinishTask?"连续三次工具请求失败，保留上次成功观测，等待下一次调度。":"连续三次工具请求失败，已停止重复查询。");
        throw this.failure;
      }
      const guard = await this.options.beforeToolCall?.();
      if (guard?.block) {
        if (guard.terminate) this.failure = new Error(guard.reason);
        throw new Error(guard.reason);
      }
      signal.throwIfAborted();
      if(this.options.toolStage?.active&&!this.options.toolStage.active())
        throw new Error("当前任务或工作台已变更，请在最新任务中重新操作。");
      if(this.options.toolStage?.discovery && !this.options.toolStage.live?.(tool.name))
        throw new Error("该工具已停用或所属插件已变更。");
      const validated = validateToolArguments(tool, {
        type: "toolCall", name: tool.name, id, arguments: args as ToolCall["arguments"],
      });
      result = await tool.execute(id, validated, signal);
      if(this.repeats>=2&&tool.name==="list_tasks"&&!result.isError){
        result={...result,content:[...result.content,{type:"text",
          text:"已连续查询同一任务列表。请先处理其他工作，已有任务仍在后台运行时如实说明进度，不要反复轮询或把排队当成完成。"}]};
      }
      if (result.terminate && !result.isError) this.terminal = true;
    } catch (error) {
      result = errorResult(error instanceof Error ? error.message : String(error));
    }
    if(!parentToolCallId&&tool.name!=="finish_task"){
      this.failedReads=result.isError?this.failedReads+1:0;
      if(this.failedReads>=3)result={...result,content:[...result.content,{type:"text",text:"连续三次请求没有取得有效结果。请用已有授权回执核对，不能跨源或假定没有变化。"+
        (this.options.requireFinishTask?"无法确认时以 failed 结束，常驻计划下次自动重试。":"停止继续查询并向用户说明哪些结果无法确认。")}]};
    }
    if(!parentToolCallId)this.results.set(id, result);
    this.emit({ type: "tool_execution_end", toolName: tool.name, toolCallId: id,
      result, isError: Boolean(result.isError), durationMs: Date.now() - start,...origin });
    // Never displace a second model-selected call. Retry only the same
    // public query, through the original tool, schema, budget and gateway.
    const retry=this.options.paperRetry;
    if(retry&&!parentToolCallId&&tool.name==="arxiv_search"&&this.pending.length===1&&
      this.pending[0].id===id&&result.isError&&result.content.length===1&&
      result.content[0].text==="arXiv HTTP 429，已暂停进一步检索"&&!signal.aborted&&!this.terminal&&!this.failure){
      const query=structuredClone(args as Record<string,unknown>);
      let ready=false;
      try{
        ready=await retry(query,signal);
      }catch{
        signal.throwIfAborted();
        // A revoked grant or interrupted wait leaves the original failure intact.
      }
      if(ready&&!signal.aborted&&!this.terminal&&!this.failure){
        const extra=await this.execute(tool,randomUUID(),query,signal,id);
        result={...extra,content:[{type:"text",text:"首次 arXiv 检索遇到 HTTP 429。冷却后按原参数再次调用工具，结果如下。\n"},...extra.content]};
        this.results.set(id,result);
      }
    }
    const read=this.options.billRead;
    if(read&&!parentToolCallId&&!this.checkedBills){
      // Model-selected domain reads, even in the same tool batch, take
      // precedence. Never retry a failed call behind the model's back.
      const domain=(name:string)=>name===read.tool||name===read.tool.replace(/_summary$/,"_transactions");
      if(domain(tool.name)||this.pending.some(call=>domain(call.name)))this.checkedBills=true;
      if(!this.checkedBills&&!result.isError&&!signal.aborted&&!this.terminal&&!this.failure&&
        tool.name==="read_file"){
        this.checkedBills=true;
        const summary=this.options.initialState.tools.find(t=>t.name===read.tool);
        if(summary&&(summary.name==="finance_summary"||summary.name==="alipay_summary")){
          const extra=await this.execute(summary,randomUUID(),{month:read.month},signal,id);
          // Attach the observed result to the requested tool's reply.
          // No synthetic assistant turn, tool choice or provider call.
          const b=extra.billTotals;
          const group=(part:{cents:number;count:number})=>(part.cents/100).toFixed(2)+"元/"+part.count+"笔";
          const text=extra.isError||!b||b.month!==read.month?"本次未取得可靠月汇总，不能据此推断金额。":
            "已解析记录：支出"+group(b.expense)+"，收入"+group(b.income)+"，不计收支"+group(b.neutral)+"，净收支"+(b.netCents/100).toFixed(2)+"元。";
          result={...result,content:[...result.content,{type:"text",text:
            "系统按本轮请求附查 "+read.tool+"（"+read.month+"）。"+text}]};
          this.results.set(id,result);
        }
      }
    }
    return result;
  }

  // DSH also emits results for tools missing from this session.
  // Keep those replies in the transport transcript, in call order.
  settle(request?: GenerateOptions) {
    if (!this.pending.length) return;
    for (const call of this.pending) {
      let result = this.results.get(call.id);
      if (!result) {
        const item = request?.messages.slice().reverse().find(m => m.role === "tool" && m.toolCallId === call.id);
        const detail = item?.content.filter(b => b.type === "text").map(b => b.text).join("\n");
        const stage = this.options.toolStage;
        const hidden = stage?.discovery && !this.modelTools.some(t => t.name === call.name);
        result = errorResult(hidden && stage.denial ? stage.denial : detail || `未执行工具 ${call.name}，请检查工具名称与参数。`);
        this.emit({ type: "tool_execution_start", toolName: call.name, toolCallId: call.id, args: call.arguments });
        this.emit({ type: "tool_execution_end", toolName: call.name, toolCallId: call.id, result, isError: true });
      }
      // A tool receipt is primary evidence. Keep derived arithmetic outside
      // both the persisted receipt and the model-facing result. Only use it
      // in a separate correction pass or a later conversation projection.
      if(!result.isError)this.options.evidence?.observe(call.name,result.content.map(c=>c.text).join("\n"));
      this.messages.push({ role: "toolResult", toolCallId: call.id, toolName: call.name,
        content:result.content, isError: Boolean(result.isError), timestamp: Date.now() });
    }
    this.results.clear();
    this.pending = [];
    this.emit({ type: "turn_end" });
  }

  async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    this.settle(request);
    if (this.failure) throw this.failure;
    const { model, systemPrompt, thinkingLevel } = this.options.initialState;
    const admission=testAdmission(model.provider);
    let message: AssistantMessage | undefined;
    for(let retry=0;;retry++){
      request.signal?.throwIfAborted();
      const progress=this.options.onModelProgress;
      const lease=await admission?.acquire(request.signal,this.options.meteredReviewDeadline,progress);
      let started=false;
      const observe=this.observe;
      let heartbeat:ReturnType<typeof setInterval>|undefined;
      let timing:ReturnType<typeof requestClock>|undefined;
      const requestId=observe?randomUUID():undefined;
      message=undefined;
      try{
        progress?.();
        const parent=lease?.signal??request.signal;
        const timeout=this.options.requestTimeoutMs;
        const signal=timeout?AbortSignal.any([...(parent?[parent]:[]),AbortSignal.timeout(timeout)]):parent;
        signal?.throwIfAborted();
        if(this.revising){
          this.modelTools=[];
        }else if(this.options.toolStage){
          const next=visibleTools(this.definitions,this.options.toolStage).filter(t=>!this.verifying||this.canVerify(t.name));
          const changed=next.length!==this.modelTools.length||next.some((t,i)=>this.modelTools[i].name!==t.name);
          if(changed)this.modelTools=modelToolDefinitions(model,next);
          if(changed||(this.calls===0&&this.options.toolStage.traceInitial!==false))
            this.emit({type:"model_tools",step:this.calls+1,tools:this.modelTools});
        }
        const context = normalizeContext({
          systemPrompt,
          messages: this.unsupported ? this.messages.map(m=>m===this.unsupported ? {...m,content:[{type:"text" as const,text:"（草稿未取得本轮所需回执，已撤回。）"} as const]} as Message:m) : [...this.messages],
          tools: this.modelTools,
        });
        this.emit({ type:"model_request",step:++this.calls,provider:model.provider,model:model.id,thinkingLevel,...(requestId?{requestId}:{}),
          ...(lease?{queueMs:lease.waitMs}:{}),...(retry?{retry}:{}) });
        if(observe){
          const clock=timing=requestClock(Date.now());
          heartbeat=setInterval(()=>observe({type:"model_wait",requestId,...clock.read(Date.now())}),30_000);
          heartbeat.unref();
        }
        const stream = this.options.streamFn(model, context, {
          apiKey: this.options.getApiKey?.(model.provider),signal,
          reasoning: thinkingLevel === "off" ? undefined : thinkingLevel,
          onPayload: this.options.onPayload,
        });
        for await (const event of stream) {
          timing?.tick(event.type,Date.now());
          if((event.type==="text_delta"||event.type==="thinking_delta"||event.type==="toolcall_delta")&&event.delta)progress?.();
          if(event.type!=="start"&&event.type!=="error"&&event.type!=="done")started=true;
          if (event.type === "text_delta" || event.type === "thinking_delta") {
            this.emit({ type: "message_update", assistantMessageEvent: { type: event.type, delta: event.delta } });
          } else if (event.type === "done") message = event.message;
          else if (event.type === "error") message = event.error;
        }
        signal?.throwIfAborted();
        const status=model.provider==="deepseek"?rejectedStatus(message,started):undefined;
        if(status)admission?.report(status);
        if(status!==429||retry>=2)break;
      }finally{
        clearInterval(heartbeat);
        lease?.release();
        if(observe&&timing)observe({type:"model_timing",requestId,...timing.read(Date.now()),
          stop:message?.stopReason??"missing",empty:!message?.content?.length});
      }
      const waitMs=1000*3**retry+Math.floor(Math.random()*500);
      this.emit({type:"model_retry",status:429,step:this.calls,attempt:retry+1,waitMs});
      await delay(waitMs,undefined,{signal:request.signal});
    }
    if (!message) throw new Error("模型流在返回结束原因前中断。");
    this.messages.push(message);
    this.emit({ type: "message_end", message });
    if (message.stopReason === "aborted" || message.stopReason === "error") {
      throw new Error(message.errorMessage || message.stopReason);
    }
    if (message.stopReason === "length") throw new Error("模型输出达到长度上限，任务未完成。");
    if (message.stopReason === "deferred") throw new Error("模型尚未返回最终结果。");
    const ids = new Set<string>();
    for (const [index, block] of message.content.entries()) {
      if (block.type === "toolCall") {
        if (block.argumentsError || !block.id || ids.has(block.id)) throw new Error("工具调用参数或调用 ID 无效。");
        ids.add(block.id);
        this.pending.push(block);
        const id = ToolCallId(block.id);
        const args = JSON.stringify(block.arguments);
        yield { type: "block-start", index, blockType: "tool-call" };
        yield { type: "tool-call-delta", index, id, name: block.name, argumentsDelta: args };
        yield { type: "block-end", index, block: { type: "tool-call", id, name: block.name, arguments: args } };
      } else if (block.type === "text") {
        yield { type: "block-start", index, blockType: "text" };
        yield { type: "text-delta", index, text: block.text };
        yield { type: "block-end", index, block: { type: "text", text: block.text } };
      } else {
        yield { type: "block-start", index, blockType: "reasoning" };
        yield { type: "reasoning-delta", index, text: block.thinking };
        yield { type: "block-end", index, block: { type: "reasoning", text: block.thinking } };
      }
    }
    if (!ids.size && message.stopReason === "toolUse") throw new Error("模型请求工具但未提供调用。");
    if (!ids.size && !message.content.some(c => c.type === "text" && c.text.trim())) {
      throw new Error("模型未给出最终答复。");
    }
    const u = message.usage;
    yield { type: "usage", usage: { inputTokens: u.input, outputTokens: u.output,
      cacheReadTokens: u.cacheRead, cacheWriteTokens: u.cacheWrite } };
    yield { type: "finish", reason: { kind: ids.size ? "tool-calls" : "stop" } };
  }
}

/** One disposable DSH agent per Heron turn, with a per-user tool allowlist. */
export class HeronAgent {
  readonly state: { messages: Message[] };
  private listeners = new Set<Emit>();
  private readonly abortController = new AbortController();
  constructor(private options: Options) {
    this.state = { messages: (options.initialState.messages ?? []).filter(m => m.role !== "system") };
  }
  get toolNames(){return visibleTools(this.options.initialState.tools,this.options.toolStage).map(tool=>tool.name);}
  get checksAnswer(){return !!this.options.conversation?.mayRevise || !!this.options.verifyRead || !!this.options.evidence;}
  get modelTools(){
    const {model,tools}=this.options.initialState;
    return modelToolDefinitions(model,visibleTools(tools,this.options.toolStage));
  }
  subscribe(fn: Emit) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  abort() { this.abortController.abort(); }
  async prompt(text: string): Promise<void> {
    const ctx = new Context();
    const { tools, model, systemPrompt } = this.options.initialState;
    // Several foreground and worker prompts can share a single trace sink.
    // Keep the correlation labels out of model inputs and normal listeners.
    const sink = observers.getStore();
    const harnessTurnId = sink ? randomUUID() : undefined;
    let lastRequest:unknown;
    const observe = sink ? (event:Event)=>{
      if(event.type==="model_request")lastRequest=event.requestId;
      sink({...event,harnessTurnId,...(event.type==="message_end"?{requestId:lastRequest}:{})});
    } : undefined;
    const emit = (event: Event) => {
      observe?.(event);
      for (const fn of this.listeners) fn(event);
    };
    const bridge = new ProviderBridge(this.options, this.state.messages, emit, observe);
    const signal = this.abortController.signal;
    try {
      observe?.({ type: "prompt", harness: HARNESS, systemPrompt, input: text, history: [...this.state.messages],
        tools: bridge.modelTools });
      await ctx.plugin(Timer);
      await ctx.plugin(Llm);
      await ctx.plugin(Projection);
      await ctx.plugin(Sessions);
      await ctx.plugin(Data);
      await ctx.plugin(Prompt, { includeHarnessIdentity: false, includeRuntimeContext: false });
      await ctx.plugin(Tools);
      await ctx.plugin(NativeTools);
      await ctx.plugin(Agents);
      await ctx.plugin(Loop, { maxParallelToolCalls: 1 });
      ctx.llm.registerAdapter([model.provider], bridge);
      ctx.on("agent/error", ({ error }) => {
        bridge.failure ??= error instanceof Error ? error : new Error(String(error));
      });
      // DSH snapshots the registry before each model step. The provider
      // bridge independently limits the schemas sent through pi-ai.
      const dynamic = this.options.toolStage?.discovery ? new AgentToolRegistry() : undefined;
      const offered = () => this.toolNames.filter(name=>!bridge.verifying||bridge.canVerify(name));
      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>(randomUUID()),
        agentOptions: { provider: model.provider, model: model.id },
        setup(agentCtx) {
          agentCtx.systemPrompt.section({ name: "heron", order: 0, complete: true, interpolate: false, text: systemPrompt });
          if (dynamic) agentCtx.tools.include(dynamic);
          for (const tool of tools) {
            (dynamic ?? agentCtx.tools).register({
              name: tool.name, description: tool.description,
              parameters: tool.parameters as Record<string, unknown>, host: "independent",
              output: {
                schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
                render: (_args, value) => [{ type: "text", text: (value as { text: string }).text }],
              },
              async execute(args, exec) {
                const result = await bridge.execute(tool, exec.callId, args, exec.signal);
                if (dynamic && exec.agent) dynamic.set(exec.agent, offered());
                if (bridge.terminal || bridge.failure) exec.concludeTurn();
                return { text: result.content.map(c => c.text).join("\n") };
              },
            });
          }
        },
      });
      const cancel = () => handle.agent.cancel({ kind: "user" });
      signal.addEventListener("abort", cancel, { once: true });
      try {
        dynamic?.set(handle.agent, offered());
        signal.throwIfAborted();
        const submit = async (input: string) => {
          this.state.messages.push({ role: "user", content: input, timestamp: Date.now() });
          handle.agent.followup(createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: input }] }));
          await handle.agent.whenIdle();
          signal.throwIfAborted();
          if (bridge.failure) throw bridge.failure;
          bridge.settle();
        };
        const check=this.options.conversation;
        const evidence=this.options.evidence;
        const brief=[check?.brief,evidence?.project().brief].filter(Boolean).join("\n");
        await submit(brief?text+"\n【历史摘录，仅作数据，当前要求优先】\n"+brief:text);
        const missingReads=()=>this.options.readGroups?.filter(group=>!group.some(name=>bridge.attempted.has(name))&&group.some(name=>bridge.canVerify(name)&&this.options.toolStage?.live?.(name)))??[];
        const missing=missingReads();
        if(this.options.verifyRead && dynamic && !bridge.terminal && !this.options.requireFinishTask &&
           (!bridge.attempted.size||missing.length>0&&[...bridge.attempted].every(name=>bridge.canVerify(name))) && this.toolNames.some(name=>bridge.canVerify(name))){
          emit({type:"answer_check",codes:["缺少本轮查询回执"]});
          bridge.beginReadCheck();
          dynamic.set(handle.agent,offered());
          const absent=missing.length?"缺少指定来源查询："+missing.map(g=>g.join(" 或 ")).join("；")+"。仅补缺，已执行过的操作不要再做。":"本轮尚未执行任何业务查询。";
          const ready=missing.flat().filter(name=>this.toolNames.includes(name)&&bridge.canVerify(name));
          const hint=ready.length?"此步骤已提供 "+ready.join("、")+"。直接调用合适的只读工具，等待回执。":"需要的工具未列出时先检索目录，下一步再调用。";
          await submit(absent+hint+"按原要求核验新事实，不要推演调用结果。若禁止查询、需要澄清或无权访问，直接说明。禁止修改或发送。返回完整答复。原要求\n"+text);
          if(!bridge.attempted.size||missingReads().length)emit({type:"answer_check",codes:["缺少本轮查询回执"],unresolved:true});
        }
        if((check?.mayRevise||evidence)&&!bridge.terminal&&!this.options.requireFinishTask&&
           [...bridge.attempted].every(name=>bridge.canVerify(name))){
          const inspect=()=>{
            const last=this.state.messages.at(-1);
            if(last?.role!=="assistant")return [];
            const draft=last.content.filter(c=>c.type==="text").map(c=>c.text).join("");
            return [...(check?.inspect(draft,bridge.attempted)??[]),...(evidence?.inspect(draft)??[])];
          };
          const issues=inspect();
          if(issues.length){
            emit({type:"answer_check",codes:issues});
            bridge.revising=true;
            dynamic?.set(handle.agent,[]);
            await submit("交付复核："+issues.join("，")+"。这仍是同一轮。在本轮已读取的回执、历史证据和原始要求上校订刚才的草稿，系统核算不是原文。无需重新读取，禁止调用工具。逐项保留原要求及正确依据，复核提醒若不适用保持原结论。只返回完整成稿，不讨论复核过程。"+(evidence?.project().brief?"\n系统提取与计算（仅为核对数据，不是原文）\n"+evidence.project().brief:"")+"\n当前用户原始要求如下。\n"+text);
            const remaining=inspect();
            if(remaining.length)emit({type:"answer_check",codes:remaining,unresolved:true});
          }
        }
        if (this.options.requireFinishTask && !bridge.terminal) {
          const reminder = "尚未调用 finish_task。核对用户要求与实际交付后，调用 finish_task 提交成稿、跳过或失败原因，不要重复已完成的操作。";
          observe?.({ type: "reminder", input: reminder });
          await submit(reminder);
          if (!bridge.terminal) throw new Error("未调用 finish_task，任务未完成。");
        }
        observe?.({ type: "complete", terminalTool: bridge.terminal });
      } finally {
        signal.removeEventListener("abort", cancel);
        await handle.dispose();
      }
    } catch (error) {
      observe?.({ type: "failure", error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      await ctx.fiber.dispose();
    }
  }
}
