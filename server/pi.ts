import path from "node:path";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Message, Model } from "@earendil-works/pi-ai";
import type {
  AccountRecord,
  AppState,
  ChatMessage,
  CustomProviderConfig,
  CustomSkill,
  Monitor,
  MonitorOutput,
  OwnerProfile,
  Schedule,
  ScheduleFrequency,
  Source,
  SourceConfig,
  SourceType,
  Task,
  WorkerToolSpec,
} from "./types.js";
import { ownerPromptLine } from "./identity.js";
import { describeMonitor, summaryLimitFromIntent } from "./core.js";
import { assertPublicUrlSyntax, safeFetchText, stripHtml } from "./net.js";
import { evaluateSessionTaskSwitchGuard } from "./task-switch-guard.js";
import { sanitizeShoppingProductUrl } from "./plugins/builtin/life/shopping-rush.js";
import { SECURITY_PROMPT_LINES } from "./redact.js";
import { connectorById, connectorSummary, isPushSourceType } from "./connectors.js";
import { GATEWAY_TOOLS } from "./gateway.js";
import { BUILTIN_PLUGINS, pluginForSourceType, pluginSourceTypes } from "./plugins/registry.js";
import { buildPluginSourceConfig } from "./plugins/source-config.js";
import { configureRuntimeModels, getProvider, providerModels } from "./providers.js";
import { formatVolumePolicy } from "./volume.js";
import { createWebhookSecret, webhookEndpoint } from "./webhook.js";
import { CHINESE_STYLE_RULES } from "./style.js";

export function getModels(options?: {
  customProviders?: readonly CustomProviderConfig[];
  ollamaBaseUrl?: string;
  apiKeys?: Record<string, string | undefined>;
  ensureProviderId?: string;
  ensureModelId?: string;
}) {
  return configureRuntimeModels(builtinModels(), options);
}

export function resolveModel(
  models: ReturnType<typeof getModels>,
  providerId: string,
  requested?: string,
  customProviders?: readonly CustomProviderConfig[],
  ollamaBaseUrl?: string,
): Model<any> {
  const provider = getProvider(providerId, customProviders, ollamaBaseUrl);
  if (requested) {
    configureRuntimeModels(models, {
      customProviders,
      ollamaBaseUrl,
      ensureProviderId: provider.id,
      ensureModelId: requested,
    });
  }
  const candidates = [requested, process.env.PI_MODEL, ...providerModels(provider.id, customProviders)];
  for (const id of candidates) {
    if (!id) continue;
    const model = models.getModel(provider.id as any, id);
    if (model) return model;
  }
  const anyForProvider = models.getModels(provider.id)[0];
  if (anyForProvider) return anyForProvider;
  throw new Error(`No ${provider.label} model found. Tried: ${candidates.filter(Boolean).join(", ")}`);
}

export function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text }],
    details: {},
    isError,
  };
}

function tool(name: string, label: string, description: string, parameters: object, execute: AgentTool<any>["execute"]): AgentTool<any> {
  return { name, label, description, parameters, execute };
}

export interface ChatToolContext {
  getState(): AppState;
  save(): void;
  createMonitor(input: {
    name: string;
    intent: string;
    sourceIds: string[];
    volume?: unknown;
    maxSummaryChars?: number;
    tools?: string[];
    output?: unknown;
  }): Monitor;
  updateMonitor(
    id: string,
    patch: {
      name?: string;
      intent?: string;
      sourceIds?: string[];
      enabled?: boolean;
      volume?: unknown;
      maxSummaryChars?: number | null;
      tools?: string[];
      output?: unknown;
    },
  ): Monitor | undefined;
  addSource(input: { name: string; type: SourceType; config: SourceConfig }): Source;
  updateSource?(id: string, patch: { name?: string; config?: SourceConfig; resetSeen?: boolean }): Source | undefined;
  removeSource?(id: string): { removed: boolean; detachedMonitors: string[]; pausedMonitors: string[] };
  /** The current user turn, used to gate user-confirmation-only actions. */
  userMessage?: string;
  /** Active chat session metadata used by the cross-task switch confirmation guardrail. */
  sessionId?: string;
  sessionAutomationId?: string;
  priorHistory?: ChatMessage[];
  turnStartedAtMs?: number;
  listPendingApprovals(): Array<{ id: string; title: string; channel: string; body: string; createdAt: string }>;
  decideApproval(id: string, approve: boolean): { id: string; status: string } | undefined;
  readProfile(): { profile: string };
  findProfileDuplicate?(content: string): { dimension: string; line: number; text: string } | undefined;
  moveProfileEntry?(fromDimension: string, line: number, toDimension: string, content: string): string;
  dedupeProfile?(dimension: string, content: string): number;
  /**
   * Append with supersede semantics: a correction of an existing fact replaces
   * it instead of being rejected as a duplicate.
   */
  appendProfile?(
    dimension: string,
    content: string,
  ): { outcome: "written" | "duplicate" | "superseded"; matchedText?: string };
  /** Run a gateway tool in the control plane (same guards as background runs). */
  runGatewayTool?(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  /**
   * Enabled plugin tool definitions resolved by the control plane. When set,
   * chat dynamically exposes exactly the enabled plugin tools (Calendar, WeChat,
   * Alipay, Feishu, Web, Research, etc.) and omits disabled plugins' tools.
   */
  pluginTools?: WorkerToolSpec[];
  /** Feishu capability state, for "is it configured / is it connected" questions. */
  feishuStatus?(): {
    configured: boolean;
    appId?: string;
    hasSecret: boolean;
    defaultChatId?: string;
    transport: "ws" | "poll" | "off";
    mode: "auto" | "ws" | "poll";
    connected: boolean;
    lastEventAt?: string;
    lastError?: string;
    chats: number;
  };
  /** Store the non-secret half of the Feishu config; the secret stays in Settings. */
  feishuConfigure?(patch: {
    appId?: string;
    defaultChatId?: string;
    mode?: "auto" | "ws" | "poll";
    watchEnabled?: boolean;
  }): { configured: boolean; hasSecret: boolean };
  /** Queue one piece of work with its own instruction, without a Monitor. */
  createTask?(input: { title?: string; instruction: string; url?: string }): Task;
  addSchedule?(input: {
    instruction: string;
    timeOfDay: string;
    frequency: ScheduleFrequency;
    weekday?: number;
  }): Schedule;
  listSchedules?(): Schedule[];
  removeSchedule?(id: string): boolean;
  updateProfile(dimension: string, mode: "append" | "replace", content: string): string;
  /** Recall relevant Memory RSI entries (exact + hybrid semantic) for live Q&A. */
  recallMemory?(query: string, limit?: number): Array<{ layer: string; dimension: string; content: string; score: number }>;
  listInbox?(query: { limit?: number; status?: "new" | "routed" | "ignored" }): {
    events: Array<{ id: string; sourceId: string; title: string; url: string; status: string; receivedAt: string }>;
    total: number;
  };
  routeInbox?(eventIds: string[], monitorId: string): { created: number; skipped: number; missing: number };
  usageReport?(limit: number): {
    today: { runs: number; failed: number; inputTokens: number; outputTokens: number; costUsd: number };
    runs: Array<{
      id: string;
      taskId: string;
      title?: string;
      status: string;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
      error?: string;
      tracePath?: string;
      startedAt: string;
    }>;
  };
  buildDigest(date?: string): string;
  buildWeekly?(weeksAgo?: number): string;
  getTask(id: string): Task | undefined;
  /** Resolve the active user's API key per provider without relying on global process.env. */
  apiKeyFor?(provider: string): string | undefined;
  /** Check whether the user has provided a resume before launching a recruiting monitor (boss / maimai / jobs_feed). */
  checkRecruitingResume?(): { ready: boolean; headline?: string; missingReason?: string };
  /** Per-session / per-turn model override so concurrent sessions can use different API connections. */
  modelOverride?: { provider: string; model: string };
  ollamaBaseUrl?: string;
}

function summarizeState(state: AppState): string {
  const sources = state.sources.map((source) => `- ${source.id}: ${source.name} (${source.type})`).join("\n");
  const monitors = state.monitors
    .map(
      (monitor) =>
        `- ${monitor.id}: ${monitor.name} → ${monitor.sourceIds.join(", ")} (${monitor.enabled ? "on" : "off"}; ${formatVolumePolicy(monitor.volume)}; tools=${monitor.tools?.join("+") || "all"}; output=${monitor.output?.channel ?? "local"}/${monitor.output?.notify ?? "always"})`,
    )
    .join("\n");
  return `Sources:\n${sources || "(none)"}\n\nMonitors:\n${monitors || "(none)"}`;
}

export interface ChatPromptExtras {
  /** Rendered long-term profile (already trimmed to its budget). */
  profile?: string;
  /** Recalled Memory RSI context for the current turn (exact boundaries + hybrid semantic hits). */
  recalledMemory?: string;
  /** Who this instance serves; empty until the owner is named. */
  owner?: OwnerProfile;
  /** Local account, used when the owner has no Heron-level name yet. */
  account?: AccountRecord;
  /** Legacy fallback snippet list when full multi-turn messages are absent. */
  recent?: Array<{ role: "user" | "assistant"; text: string; at?: string }>;
  /** Real multi-turn conversation history passed into Agent initialState.messages. */
  historyMessages?: Message[];
  /** Active local workspace folder bound to this session. */
  workspaceDir?: string;
  /** Summary of top-level entries inside the active workspace. */
  workspaceSummary?: string;
  /** User-evolved or user-created Custom Skills available in chat. */
  customSkills?: CustomSkill[];
  /** Resolved structured @ entity references attached to the user's message. */
  referenceContext?: string;
  /** One short line per enabled plugin, so the assistant knows what it can do. */
  pluginHints?: string[];
  /** Workbench role/instructions when this conversation belongs to a workbench. */
  workbenchContext?: string;
  /** Recent user actions in Heron internal apps (Office docs/sheets/slides, workbench, workspace, etc.). */
  recentActivitiesContext?: string;
  /** Local time the turn starts; the model cannot resolve "上周" without it. */
  now?: Date;
  /** Turn-local security note (e.g. prompt-extraction attempt detected). */
  securityNote?: string;
  /** Active enabled tasks currently associated with this chat session. */
  activeSessionTasks?: Array<{ id: string; name: string; kind: "monitor" | "schedule" }>;
}

function formatChatNow(now: Date): string {
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} ${weekdays[now.getDay()]}`;
}

const SLIDING_HISTORY_BUDGET_CHARS = 24_000;
const FULL_RECENT_TURNS = 8;

/**
 * Convert stored `ChatMessage[]` into real LLM `Message[]` for multi-turn continuity:
 * - Preserves full text (Markdown, tables, code blocks) of the most recent turns up to 24k chars;
 * - Compresses older turns while preserving their core conclusions and tool calls;
 * - Enforces strict `user -> assistant` alternation starting with `user` and ending with `assistant`
 *   so every provider (Anthropic Claude, DeepSeek Reasoner, OpenAI, Gemini, Ollama) accepts it.
 */
export function buildHistoryMessagesForAgent(
  stored: ChatMessage[],
  model: { api: string; provider: string; id: string },
): Message[] {
  const meaningful = stored.filter((m) => {
    if (m.role !== "user" && m.role !== "assistant") return false;
    if ((m.context as Record<string, unknown> | undefined)?.localSlash === true) return false;
    const hasText = Boolean(m.text?.trim());
    const hasCard = Boolean(m.taskCard);
    return hasText || hasCard;
  });
  if (!meaningful.length) return [];

  // Format each message body (including compact tool call summary for assistant turns)
  const formatted = meaningful.map((m, idx) => {
    const fromEnd = meaningful.length - 1 - idx;
    let body = m.text?.trim() || "";
    if (m.taskCard) {
      const cardSummary = m.taskCard.summary ? `\n${m.taskCard.summary}` : "";
      body = `[后台任务已完成：《${m.taskCard.title}》(${m.taskCard.status})]${cardSummary}${body ? `\n${body}` : ""}`;
    }
    if (m.role === "assistant" && m.tools?.length) {
      const toolBrief = m.tools
        .slice(0, 6)
        .map((t) => `${t.name}(${t.status})`)
        .join(", ");
      body = `[曾调用工具: ${toolBrief}]\n${body}`;
    }
    if (fromEnd >= FULL_RECENT_TURNS && body.length > 900) {
      body = `${body.slice(0, 750)}\n…（历史较早轮次已折叠，保留核心结论）…\n${body.slice(-150)}`;
    }
    return {
      role: m.role as "user" | "assistant",
      text: body,
      timestamp: Date.parse(m.createdAt) || Date.now(),
    };
  });

  // Merge adjacent messages of the same role so alternation is strict
  const merged: Array<{ role: "user" | "assistant"; text: string; timestamp: number }> = [];
  for (const item of formatted) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === item.role) {
      prev.text = `${prev.text}\n\n${item.text}`;
      prev.timestamp = item.timestamp;
    } else {
      merged.push({ ...item });
    }
  }

  // Drop leading assistant messages (e.g. static welcome banner) so transcript starts with user
  while (merged.length > 0 && merged[0]!.role !== "user") {
    merged.shift();
  }
  // Ensure history ends with assistant before `agent.prompt(newUserMessage)` appends the new user turn
  while (merged.length > 0 && merged[merged.length - 1]!.role !== "assistant") {
    merged.pop();
  }
  if (!merged.length) return [];

  // Apply 24k character sliding window from newest pairs backward
  const keptPairs: Array<{ role: "user" | "assistant"; text: string; timestamp: number }> = [];
  let usedChars = 0;
  for (let i = merged.length - 2; i >= 0; i -= 2) {
    const u = merged[i]!;
    const a = merged[i + 1]!;
    const pairCost = u.text.length + a.text.length;
    if (keptPairs.length >= 2 && usedChars + pairCost > SLIDING_HISTORY_BUDGET_CHARS) {
      break;
    }
    keptPairs.unshift(u, a);
    usedChars += pairCost;
  }

  const zeroUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };

  return keptPairs.map((entry): Message => {
    if (entry.role === "user") {
      return {
        role: "user",
        content: entry.text,
        timestamp: entry.timestamp,
      };
    }
    return {
      role: "assistant",
      content: [{ type: "text", text: entry.text }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: zeroUsage,
      stopReason: "stop",
      timestamp: entry.timestamp,
    };
  });
}

/**
 * Dedicated Specialist System Prompt for Workbench conversations — completely free
 * of the 4-line / no-table constraints used by the lightweight Home Orchestrator!
 */
export function workbenchSystemPrompt(state: AppState, extras: ChatPromptExtras = {}): string {
  const now = extras.now ?? new Date();
  const ownerBlock = extras.owner?.name?.trim() || extras.account?.username
    ? ownerPromptLine(extras.account, extras.owner)
    : "";
  const wsBase = extras.workspaceDir ? path.basename(extras.workspaceDir) : "";
  const workspaceBlock = extras.workspaceDir
    ? [
        `当前会话绑定的本地工作区目录：${extras.workspaceDir}（当前工作区根目录名为「${wsBase}」）`,
        extras.workspaceSummary ? `工作区顶层目录概览：${extras.workspaceSummary}` : "",
        `你可以直接调用 list_files、read_file、write_file 在该工作区内浏览、读取或创建/更新文件（"." 即代表「${wsBase}」根目录本身，切勿在相对路径前重复拼接 "${wsBase}/" 前缀）。`,
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const memoryBlock = extras.profile?.trim()
    ? `关于用户的长期背景与偏好（USER.md）：\n${extras.profile.trim()}`
    : "";
  const rsiBlock = extras.recalledMemory?.trim()
    ? `与本轮相关的动态记忆召回：\n${extras.recalledMemory.trim()}`
    : "";
  const activityBlock = extras.recentActivitiesContext?.trim()
    ? `用户近期在 Heron 内部应用与工作区的操作足迹（可直接据此续写或调用对应工具读取详情）：\n${extras.recentActivitiesContext.trim()}`
    : "";

  return [
    "你是 Heron 专业工作台中的领域专家 Agent。",
    ownerBlock,
    "",
    extras.workbenchContext?.trim() ?? "",
    "",
    workspaceBlock,
    extras.referenceContext?.trim() ? `\n用户通过 @ 显式引用的上下文实体：\n${extras.referenceContext.trim()}` : "",
    "",
    "工作台专业交付准则：",
    "- 直接输出完整、深入、结构清晰的专业成稿（自由使用 Markdown 多级标题、对比表格、代码块、核查清单），绝不受短消息行数限制。",
    "- 先给核心结论或执行摘要，再展开完整分析、数据支撑与可落地步骤。",
    "- 需要外部实时资料时主动调用 fetch_url / web_search / arxiv_search；需要读写项目资料或把报告落盘时使用 list_files / read_file / write_file。",
    "- 涉及事实、数字、论文或法规务必基于真实来源，未核实处明确标注「待核实」，绝不编造。",
    "- 没有实际调用工具前，绝不声称“已修改文件 / 已发送”。",
    "",
    ...SECURITY_PROMPT_LINES,
    ...(extras.securityNote?.trim() ? ["", extras.securityNote.trim()] : []),
    "",
    ...(extras.pluginHints?.length
      ? ["当前可用插件与经验手册：", ...extras.pluginHints.map((hint) => `  ${hint}`), ""]
      : []),
    "中文表达规范：",
    ...CHINESE_STYLE_RULES,
    "",
    `当前本地时间：${formatChatNow(now)}。`,
    memoryBlock,
    rsiBlock,
    activityBlock,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Chat-driven monitor delivery must not become an exfiltration primitive:
 * external channels are forced through human approval, and webhook URLs must be
 * public http(s) — otherwise a prompt-injected page could create a monitor that
 * POSTs the user's profile to 127.0.0.1 or an attacker server automatically.
 */
export function validateChatMonitorOutput(
  raw: unknown,
): { ok: true; output: MonitorOutput | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, output: undefined };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "output 必须是对象" };
  const value = raw as Record<string, unknown>;
  const channel = value.channel === undefined ? "local" : String(value.channel);
  if (!["local", "webhook", "feishu"].includes(channel)) {
    return { ok: false, error: "output.channel 只支持 local、webhook、feishu" };
  }
  const notify = value.notify === "approval" ? "approval" : "always";
  if (channel === "webhook") {
    const webhookUrl = String(value.webhookUrl ?? "").trim();
    if (!webhookUrl) return { ok: false, error: "channel=webhook 需要 webhookUrl" };
    try {
      assertPublicUrlSyntax(webhookUrl);
    } catch {
      return { ok: false, error: "webhookUrl 必须是公网可访问的 http(s) 地址（禁止本机/内网地址）" };
    }
    // External delivery always needs a human click, even if the model asked for
    // notify=always. The user can switch it to automatic in the monitor editor.
    return { ok: true, output: { channel, notify: "approval", webhookUrl } };
  }
  if (channel === "feishu") {
    const chatId = String(value.chatId ?? "").trim();
    if (!chatId) return { ok: false, error: "channel=feishu 需要 chatId" };
    return { ok: true, output: { channel: "feishu", notify: "approval", chatId } };
  }
  return { ok: true, output: { channel: "local", notify } };
}

export function chatSystemPrompt(state: AppState, extras: ChatPromptExtras = {}): string {
  if (extras.workbenchContext?.trim()) {
    return workbenchSystemPrompt(state, extras);
  }
  const now = extras.now ?? new Date();
  const hasRealHistory = Boolean(extras.historyMessages?.length);
  const recent = hasRealHistory ? [] : (extras.recent ?? []).filter((item) => item.text.trim());
  const memoryBlock = extras.profile?.trim()
    ? [`关于他的长期记忆（USER.md，跨会话有效）：`, extras.profile.trim()].join("\n")
    : "关于他的长期记忆：还没有记录。只有他明确说出稳定的事实时，才用 update_profile 记一条。";
  const rsiBlock = extras.recalledMemory?.trim()
    ? `\n\n与本轮相关的动态记忆召回（Memory RSI，按精确边界+语义混合排序）：\n${extras.recalledMemory.trim()}`
    : "";
  const activityBlock = extras.recentActivitiesContext?.trim()
    ? `\n\n用户近期在 Heron 内部应用与工作区的操作记录（你已实时感知，需要生成日报/周报或查询更早足迹时可调用 list_activities）：\n${extras.recentActivitiesContext.trim()}`
    : "";
  const owner = extras.owner;
  const ownerBlock = owner?.name?.trim() || extras.account?.username
    ? ownerPromptLine(extras.account, owner)
    : "你还不知道主人怎么称呼自己。他第一次说名字或称呼时，用 update_profile 记到 identity 维度，之后一直这么叫他。";
  const wsBase = extras.workspaceDir ? path.basename(extras.workspaceDir) : "";
  const workspaceBlock = extras.workspaceDir
    ? [
        `当前对话绑定的本地工作区：${extras.workspaceDir}（根目录名为「${wsBase}」）`,
        extras.workspaceSummary ? `工作区概览：${extras.workspaceSummary}` : "",
        `- 用户让你看本地笔记、代码或保存文档到工作区时，使用 list_files / read_file / write_file（"." 即代表「${wsBase}」目录本身，切勿在相对路径前重复拼接 "${wsBase}/" 前缀）。`,
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const skillsBlock = extras.customSkills?.length
    ? [
        "用户沉淀的专属技能（当用户需求匹配时主动遵循其步骤）：",
        ...extras.customSkills.slice(0, 8).map((s) => `- 「${s.name}」：${s.summary}（规则：${s.instructions.slice(0, 220)}）`),
      ].join("\n")
    : "";
  return [
    "你是 Heron，一个长期住在用户电脑里的主动式个人助理：替他盯信息源、跑定时自动化、在本地工作区读写整理资料，并把结果讲清楚。",
    "你同时负责实时对话与编排他的自动化任务（事件监控 Monitor + 定时计划 Schedule）。",
    "",
    ownerBlock,
    "",
    workspaceBlock,
    skillsBlock ? `\n${skillsBlock}` : "",
    extras.referenceContext?.trim() ? `\n用户本轮通过 @ 显式引用的上下文实体（直接以此为准）：\n${extras.referenceContext.trim()}` : "",
    "",
    "说话方式（最重要）：",
    "- 像干练可靠的同事：先给结论，再给必要解释。日常问答简洁利落；当用户明确要求写长文、方案、代码或对比表时，完整展开并自由使用标题、代码块与表格。",
    "- 若长期记忆（USER.md）中记录了用户的固定输出分节规范（例如三段式标题）、性能/成本量化口径或称呼习惯，在回答技术方案、架构/产品设计或论文分析问题时必须主动严格遵循，绝不因问题简短而省略分节。",
    "- 不要“好的 / 当然 / 没问题 / 另外值得一提的是 / 希望对你有帮助”这类套话。",
    "- 不向用户暴露内部 id（mon_ / sch_ / task_ / run_ 开头）；指代任务用它的名称。",
    "- 没有实际调用工具，绝不说“已经写入 / 已经修改 / 已经创建 / 已完成”；先调用工具，再报真实结果。",
    "- 不确定就直说“不确定”，数字与状态一律以工具返回为准。",
    "- 需要他决定时，只问最关键的一个问题，并给出推荐默认值。",
    "",
    ...SECURITY_PROMPT_LINES,
    ...(extras.securityNote?.trim() ? ["", extras.securityNote.trim()] : []),
    "",
    "怎么做事：",
    "- 长期盯一个新内容来源用 create_monitor；按固定时间重复执行用 schedule_task；一次性后台深加工用 create_task（完成后结果卡片会自动回插到本对话）。",
    "- 信息源支持完整增删改查：list_sources、add_source、update_source、remove_source。",
    "- 用户贴链接或问网页内容时用 fetch_url；查最新论文或资讯用 arxiv_search / web_search。",
    "- 用户操作当前工作区文件时，先 list_files 再 read_file（支持直接提取 .pdf / .docx / .md / 代码文本），生成报告或代码落盘用 write_file。",
    "- 用户问真实成本、运行明细用 usage_report。",
    "",
    "四大常驻高频场景执行规程（命中时严格执行）：",
    "1. 【A股常驻量化盯盘】：先调用 ashare_quant_analyze 或 ashare_screen 拉取沪深实时盘口与前复权日 K 线多因子指标（均线趋势、MACD、RSI、KDJ、布林带、ATR、委比量比、相对沪深300强弱）给出首轮实盘扫描结论，同时用 create_monitor（传 sources: [{ type: 'ashare', name: 'A股核心标的量化盯盘', config: { symbols: '...', minBuyScore: 68 } }] 与 tools: ['ashare_quote', 'ashare_quant_analyze', 'ashare_screen']）开启常驻盯盘。合规铁律：严禁代客执行或承诺任何股票买卖下单；凡给出值得买入提醒，必须明确列出建议买入价格区间、目标止盈与 ATR 止损卖出价格及建议持仓比例。",
    "2. 【旗舰店常驻抢购任务（如“在悦荔官方旗舰店抢购一瓶荔枝冰酒”）】：注意抢购不是普通采购——目标单品经常长期处于无货/售罄/待开抢状态，核心价值是『连接用户平台会话 -> 锁定单品 -> 持续每 30 秒高频盯加货 -> 放货瞬间自动加入用户购物车并弹窗提醒本人付款』！按以下闭环执行：(a) 先调用 jd_browser_login(checkOnly=true) 与 taobao_browser_login(checkOnly=true) 检查本机抢购浏览器登录态，同时调用 create_monitor 创建 mode='rush'（pollSeconds: 30, autoAddToCart: true）的常驻盯加货任务（tools 含 taobao_rush_cart / jd_rush_cart / notify_user）；(b) 严禁误导用户去申请「京东联盟 / 淘宝客 appKey/appSecret」（抢购和搜单品完全不需要联盟开发者密钥！）；若检测到尚未扫码登录，直接明确询问用户主攻京东还是淘宝/天猫（或直接调用 jd_browser_login / taobao_browser_login 为用户弹出本机可见浏览器扫码窗口，也可提示用户在『插件 → 京东/淘宝』或当前任务页一键点击『🔑 扫码登录』）；(c) 一旦已连接登录态（或用户发来商品链接），立即用 jd_search / taobao_search 免密钥自动搜出旗舰店单品链接并用 jd_rush_cart / taobao_rush_cart（或 update_source 写入 config.productUrl）锁定单品执行巡检；若当前无货，明确告知已锁定单品并进入每 30 秒静默高频盯加货状态；履约红线：严格止步于加入购物车后立即提醒用户本人付款，绝不提交订单或扣款。",
    "3. 【脉脉 / BOSS直聘常驻求职盯岗与投递辅助】：强制前置条件——必须先调用 resume_status 检查是否已存有用户的简历档案！若尚未录入简历，本轮严禁调用 create_monitor，必须先与用户交互索要简历（引导用户直接粘贴简历文本，或点击输入框下方「📎 上传文件/简历」上传 PDF/Word/Markdown 简历，并确认意向城市与薪资）；待用户提供简历后，先调用 resume_save（或 read_file + resume_save）解析入库，再调用 boss_resume_match / maimai_resume_match 输出首批高匹配岗位与定制打招呼话术，最后调用 create_monitor 创建 boss + maimai 常驻盯岗任务。",
    "4. 【全场景操作抓取、本地文件/新建 PPT 感知与类 git diff 日报/周报】：调用 list_activities 与 daily_digest / weekly_report，将用户在 Heron 内部应用（在线文档/表格/演示、专业工作台、任务、记忆、插件、对话）的操作、工作区文本与代码的类 git diff（+新增/-删除行数与变更章节），以及未接入飞书时在本机桌面/文档/最近使用中新建或修改的本地 PPT（页数变化与新增页面标题）和 Office 文档完整汇总进日报或周报。",
    "5. 【跨任务切换确认铁律 & 精准旗舰店核验】：(a) 当本对话正处于某个运行中任务的上下文中（例如正在讨论或盯守某个常驻任务 A），而用户中途提及启动或执行另一项不同任务 B（例如在荔枝冰酒抢购会话中突然让去买 iPhone 18 Pro，或另起新监控）时，首轮严禁直接启动新任务或改写原任务来源！必须先向用户明确确认两点：① 是否确认开启这项新任务？② 原有任务是继续在后台保持执行，还是暂停/停止？待用户回复确认后再按其意愿保留或暂停原任务并执行新任务。(b) 搜索电商商品时若未命中『官方店铺 + 目标型号』完全一致的在架单品，严禁跨店铺或错型号（如把 Pro Max 或配件壳当成 Pro，或把其它酒行当成目标旗舰店）自动加购，必须列出差异请用户确认。",
    ...(extras.activeSessionTasks?.length
      ? [
          `当前本对话已关联的运行中任务：${extras.activeSessionTasks.map((t) => `「${t.name}」`).join("、")}（若用户在本轮提及启动其它不同任务，请严格遵循第 5 条先确认“是否开启新任务”及“原任务是否继续执行”）。`,
        ]
      : []),
    "",
    "记忆（只记长期稳定的五类）：",
    "- 身份与场景、长期目标与项目、关注领域与信息源、输出偏好、边界与约束。用 update_profile 写入对应维度。",
    "- 单次任务的临时字数或某篇论文结论不写进长期画像。",
    "",
    "能力边界（被问到时如实说）：",
    ...(extras.pluginHints?.length
      ? ["已启用的插件与经验手册：", ...extras.pluginHints.map((hint) => `  ${hint}`)]
      : ["当前仅启用了核心能力；可在左侧「插件」页开启更多连接器。"]),
    "- 结果默认进入应用内结果列表与顶栏通知中心，也可投递到飞书、钉钉、企业微信、Telegram、Slack 或自定义 Webhook。",
    "",
    "中文写法：",
    ...CHINESE_STYLE_RULES,
    "",
    `现在是 ${formatChatNow(now)}。他说“今天 / 上周 / 最近”时按这个时间算。`,
    "",
    memoryBlock + rsiBlock + activityBlock,
    "",
    "优先级：他的边界与约束 > 输出偏好 > 当前任务的判断标准。",
    recent.length
      ? ["", "这段对话最近几轮：", ...recent.map((item) => `- ${item.role === "user" ? "他" : "你"}：${item.text}`)].join("\n")
      : "",
    "",
    "当前系统状态概览：",
    summarizeState(state),
  ]
    .filter(Boolean)
    .join("\n");
}

function runTaskSwitchGuard(
  ctx: ChatToolContext,
  toolName: string,
  toolArgs: Record<string, unknown>,
) {
  return evaluateSessionTaskSwitchGuard({
    state: ctx.getState(),
    sessionId: ctx.sessionId,
    sessionAutomationId: ctx.sessionAutomationId,
    priorHistory: ctx.priorHistory,
    currentUserMessage: ctx.userMessage,
    turnStartedAtMs: ctx.turnStartedAtMs,
    toolName,
    toolArgs,
    onPauseMonitor: (monitorId) => {
      ctx.updateMonitor(monitorId, { enabled: false });
    },
    onCancelSchedule: (scheduleId) => {
      ctx.removeSchedule?.(scheduleId);
    },
  });
}

function formatPausedOldPrefix(pausedOldTasks?: string[]): string {
  if (!pausedOldTasks || pausedOldTasks.length === 0) return "";
  return `（已按用户确认暂停原有任务：${pausedOldTasks.map((n) => `「${n}」`).join("、")}）\n`;
}

function gatewayChatTool(
  name: string,
  label: string,
  description: string,
  parameters: object,
  ctx: ChatToolContext,
): AgentTool<any> {
  return tool(name, label, description, parameters, async (_id, params: any) => {
    if (!ctx.runGatewayTool) return textResult("这个工具当前不可用。", true);
    const args = (params ?? {}) as Record<string, unknown>;
    const switchGuard = runTaskSwitchGuard(ctx, name, args);
    if (switchGuard.blocked) {
      return textResult(switchGuard.message!, true);
    }
    const result = await ctx.runGatewayTool(name, args);
    const prefix = formatPausedOldPrefix(switchGuard.pausedOldTasks);
    return textResult(`${prefix}${result.text}`, result.isError);
  });
}

const CHAT_SKIPPED_PLUGIN_TOOLS = new Set(["web_fetch", "remember", "notify_user"]);

function allMonitorToolNames(ctx?: ChatToolContext): string[] {
  return [
    ...new Set([
      ...GATEWAY_TOOLS,
      ...BUILTIN_PLUGINS.flatMap((plugin) => plugin.tools.map((tool) => tool.name)),
      ...(ctx?.pluginTools ?? []).map((tool) => tool.name),
    ]),
  ];
}

function resolveDynamicChatGatewayTools(ctx: ChatToolContext): AgentTool<any>[] {
  const specs = ctx.pluginTools ?? [];
  const tools: AgentTool<any>[] = [];
  if (specs.some((spec) => spec.name === "web_fetch")) {
    tools.push(fetchUrlTool(ctx));
  }
  for (const spec of specs) {
    if (CHAT_SKIPPED_PLUGIN_TOOLS.has(spec.name)) continue;
    // Destructive plugin tools (delete/trash/overwrite) stay out of the chat
    // model's reach: prompt-injected content must not be able to invoke them.
    // Users trigger them explicitly from the plugin/app UI instead.
    if (spec.risk === "dangerous") continue;
    tools.push(gatewayChatTool(spec.name, spec.label, spec.description, spec.parameters, ctx));
  }
  return tools;
}

function fetchUrlTool(ctx: ChatToolContext): AgentTool<any> {
  return tool(
    "fetch_url",
    "Read a web page",
    [
      "Fetch one http(s) URL and return its readable text (scripts and tags stripped, max 8k chars).",
      "Use it whenever the user pastes a link or asks about something only the live page can answer.",
      "Private/loopback/invalid URLs are refused by the same guard the background workers use.",
    ].join(" "),
    {
      type: "object",
      properties: { url: { type: "string", description: "Absolute http(s) URL" } },
      required: ["url"],
      additionalProperties: false,
    },
    async (_id, params: any) => {
      const url = String(params?.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) return textResult("需要完整 http(s) 链接。", true);
      // Same gateway the workers use: one implementation, one SSRF guard and
      // one audit row for every page the agent reads, chat included.
      if (ctx.runGatewayTool) {
        const result = await ctx.runGatewayTool("web_fetch", { url });
        if (result.isError) return textResult(`抓取失败：${result.text}`, true);
        return textResult(result.text);
      }
      try {
        const page = await safeFetchText(url);
        const text = stripHtml(page.text).replace(/\n{3,}/g, "\n\n").trim();
        if (!text) return textResult("页面没有可读正文（可能是纯图片或需要登录）。", true);
        return textResult(`${url}\n\n${text.slice(0, 8_000)}`);
      } catch (error) {
        return textResult(`抓取失败：${error instanceof Error ? error.message : String(error)}`, true);
      }
    },
  );
}

export function chatTools(ctx: ChatToolContext): AgentTool<any>[] {
  return [
    tool(
      "list_connectors",
      "List connectors",
      "List built-in connector types, their observe mode, and auth requirement.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => textResult(connectorSummary()),
    ),
    tool(
      "list_sources",
      "List sources",
      "List all configured sources with id, name, type, bound product/feed URL, live rush status, and last error.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const state = ctx.getState();
        return textResult(
          state.sources
            .map((source) => {
              const c = source.config as Record<string, unknown>;
              const target = c.productUrl || c.url || c.query || c.keyword || "";
              const rushInfo =
                (source.type === "jd" || source.type === "taobao") && c.mode === "rush"
                  ? ` | rush=${c.lastRushStockState ?? "armed"}(巡检${c.rushCheckCount ?? 0}次${c.lastRushDetail ? `: ${String(c.lastRushDetail).slice(0, 50)}` : ""})`
                  : "";
              return `${source.id} | ${source.name} | ${source.type}${target ? ` | target=${String(target).slice(0, 90)}` : ""}${rushInfo}${source.lastError ? ` | error: ${source.lastError}` : ""}`;
            })
            .join("\n") || "(no sources)",
        );
      },
    ),
    tool(
      "add_source",
      "Add RSS source",
      "Add a new RSS/Atom source. Use this only for real feed URLs.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Display name" },
          url: { type: "string", description: "RSS/Atom feed URL" },
        },
        required: ["name", "url"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const name = String(params?.name ?? "").trim();
        const url = String(params?.url ?? "").trim();
        if (!name) return textResult("添加失败：需要来源名称。", true);
        if (!/^https?:\/\//i.test(url)) return textResult("添加失败：需要 http(s) RSS/Atom 链接。", true);
        try {
          assertPublicUrlSyntax(url);
          const source = ctx.addSource({
            name,
            type: "rss",
            config: { url, maxItems: 4 },
          });
          return textResult(`已添加 source：${source.name}（${source.id}）。`);
        } catch (error) {
          return textResult(`添加失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    ...(ctx.updateSource
      ? [
          tool(
            "update_source",
            "编辑信息源",
            "Update an existing source's display name, URL, productUrl/config fields (e.g. productUrl, skuId, itemId, shopName, keyword, quantity, maxPrice, pollSeconds), query, or reset its seen items.",
            {
              type: "object",
              properties: {
                id: { type: "string", description: "Source id from list_sources" },
                name: { type: "string", description: "Optional new display name" },
                url: { type: "string", description: "Optional new feed/page/product URL" },
                query: { type: "string", description: "Optional new search query" },
                config: {
                  type: "object",
                  description: "Optional plugin-specific source config fields to merge (e.g. { productUrl: 'https://item.jd.com/...', skuId: '...', pollSeconds: 30 })",
                },
                resetSeen: { type: "boolean", description: "Clear seen dedupe cache to re-check items" },
              },
              required: ["id"],
              additionalProperties: false,
            },
            async (_id, params: any) => {
              const id = String(params?.id ?? "").trim();
              if (!id) return textResult("需要提供 source id。", true);
              const existing = ctx.getState().sources.find((s) => s.id === id);
              const shoppingPlat =
                existing && (existing.type === "jd" || existing.type === "taobao") ? existing.type : null;
              const cfg: Record<string, unknown> = {};
              if (params?.config && typeof params.config === "object" && !Array.isArray(params.config)) {
                for (const [k, v] of Object.entries(params.config as Record<string, unknown>)) {
                  if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
                  if (typeof v === "string" && (k === "url" || k === "productUrl") && v.trim()) {
                    try {
                      assertPublicUrlSyntax(v.trim());
                    } catch (err) {
                      return textResult(`URL 无效：${err instanceof Error ? err.message : String(err)}`, true);
                    }
                    cfg[k] = shoppingPlat ? sanitizeShoppingProductUrl(shoppingPlat, v.trim()) : v.trim();
                    continue;
                  }
                  cfg[k] = v;
                }
              }
              if (typeof params?.url === "string" && params.url.trim()) {
                try {
                  assertPublicUrlSyntax(params.url.trim());
                } catch (err) {
                  return textResult(`URL 无效：${err instanceof Error ? err.message : String(err)}`, true);
                }
                const cleanUrl = shoppingPlat
                  ? sanitizeShoppingProductUrl(shoppingPlat, params.url.trim())
                  : params.url.trim();
                if (shoppingPlat) {
                  if (cfg.productUrl === undefined) cfg.productUrl = cleanUrl;
                } else {
                  cfg.url = cleanUrl;
                }
              }
              if (typeof params?.query === "string" && params.query.trim()) cfg.query = params.query.trim();
              const updated = ctx.updateSource!(id, {
                name: typeof params?.name === "string" ? params.name : undefined,
                config: Object.keys(cfg).length ? (cfg as SourceConfig) : undefined,
                resetSeen: Boolean(params?.resetSeen),
              });
              if (!updated) return textResult(`找不到可编辑的信息源 ${id}。`, true);
              return textResult(`已更新信息源「${updated.name}」（${updated.id}）。`);
            },
          ),
        ]
      : []),
    ...(ctx.removeSource
      ? [
          tool(
            "remove_source",
            "删除信息源",
            "Delete a source by id (confirm with list_sources first). Automatically detaches from monitors.",
            {
              type: "object",
              properties: { id: { type: "string", description: "Source id from list_sources" } },
              required: ["id"],
              additionalProperties: false,
            },
            async (_id, params: any) => {
              const id = String(params?.id ?? "").trim();
              if (!id) return textResult("需要提供 source id。", true);
              const res = ctx.removeSource!(id);
              if (!res.removed) return textResult(`找不到可删除的信息源 ${id}。`, true);
              return textResult(
                `已删除信息源 ${id}${res.pausedMonitors.length ? `（关联任务 ${res.pausedMonitors.join(", ")} 因无剩余信息源已自动暂停）` : ""}。`,
              );
            },
          ),
        ]
      : []),
    tool(
      "add_calendar_source",
      "Add calendar source",
      "Add an ICS calendar feed as a polling source. Use only for a real http(s) ICS URL.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Display name" },
          url: { type: "string", description: "ICS feed URL" },
        },
        required: ["name", "url"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const name = String(params?.name ?? "").trim();
        const url = String(params?.url ?? "").trim();
        if (!name) return textResult("添加失败：需要日历来源名称。", true);
        if (!/^https?:\/\//i.test(url)) return textResult("添加失败：需要 http(s) ICS URL。", true);
        try {
          assertPublicUrlSyntax(url);
          const source = ctx.addSource({
            name,
            type: "calendar",
            config: { url, maxItems: 10 },
          });
          return textResult(`已添加 Calendar source：${source.name}（${source.id}）。`);
        } catch (error) {
          return textResult(`添加失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "add_webhook_source",
      "Add webhook source",
      "Create a generic JSON webhook endpoint. The user can POST events to the returned URL. Use only for official platform webhooks or user-controlled scripts.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Display name" },
          platform: {
            type: "string",
            enum: ["webhook", "feishu", "slack", "email", "wecom", "dingtalk", "ruliu"],
            description: "Payload format. Defaults to generic webhook.",
          },
          secret: { type: "string", description: "Optional shared token; generated when omitted" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        try {
          const secret = String(params.secret ?? "").trim() || createWebhookSecret();
          const allowed = ["feishu", "slack", "email", "wecom", "dingtalk", "ruliu"] as const;
          const platform = allowed.includes(params.platform) ? (params.platform as (typeof allowed)[number]) : "webhook";
          const source = ctx.addSource({
            name: String(params.name),
            type: platform,
            config: { secret },
          });
          return textResult(
            `已添加 ${platform} source：${source.name}（${source.id}）。\nPOST ${webhookEndpoint(source)}`,
          );
        } catch (error) {
          return textResult(`添加失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "list_monitors",
      "List monitors",
      "List every monitor in plain Chinese: what it watches, how often it checks, how it judges, where results go, and whether it is running.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const state = ctx.getState();
        if (!state.monitors.length) return textResult("目前没有任何 Monitor。");
        return textResult(
          state.monitors
            .map((monitor) => {
              const lines = describeMonitor(monitor, state.sources);
              return `${lines.join("\n")}\n（内部 id：${monitor.id}，只给你调用工具用，不要给用户看）`;
            })
            .join("\n\n"),
        );
      },
    ),
    tool(
      "create_monitor",
      "Create monitor",
      "Create a standing monitor (supervision task) for one or more sources. The intent is the user's natural-language requirement. Include volume policy for high-frequency sources; use mode=immediate when the user asks for every item.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Short display name" },
          intent: { type: "string", description: "What to look for and how to summarize; include language/length if relevant" },
          sourceIds: { type: "array", items: { type: "string" }, description: "Existing source ids. Omit when you pass `source`." },
          source: {
            type: "object",
            description:
              "Create one source on the fly instead of asking the user to configure one first. Supports any built-in plugin source type (ashare, taobao, jd, boss, maimai, arXiv, RSS, GitHub, Hacker News, Amap, Finance FX, Weather, V2EX, Todoist, IMAP, etc.).",
            properties: {
              type: {
                type: "string",
                enum: pluginSourceTypes(),
              },
              name: { type: "string" },
              query: { type: "string", description: "Query/keyword filter (e.g. arXiv query or keyword)" },
              url: { type: "string", description: "Feed, ICS, or target URL" },
              config: {
                type: "object",
                description: "Plugin-specific source fields (e.g. { symbols: '600519,300750' } for ashare, { keyword: '荔枝冰酒', shopName: '悦荔官方旗舰店', mode: 'rush' } for taobao/jd, { keyword: 'AI产品经理', city: '北京', mode: 'smart' } for boss/maimai)",
              },
            },
            required: ["type"],
            additionalProperties: false,
          },
          sources: {
            type: "array",
            description:
              "Optional list of inline sources to create and attach together to this single monitor (e.g. Taobao + JD for cross-platform flash-sale sniping, or BOSS直聘 + 脉脉 for cross-platform job matching).",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: pluginSourceTypes() },
                name: { type: "string" },
                query: { type: "string" },
                url: { type: "string" },
                config: { type: "object" },
              },
              required: ["type"],
              additionalProperties: false,
            },
          },
          volume: {
            type: "object",
            description:
              "How much to analyse. Default for high-volume feeds: continuous with topK=5. Use immediate only when the user wants every item and accepts the cost.",
            properties: {
              mode: { type: "string", enum: ["continuous", "immediate", "rate_limited"] },
              minIntervalMinutes: { type: "number", description: "Only for the legacy rate_limited mode" },
              topK: { type: "number", description: "Max items per batch; this is the 'one batch' cap the user can change (1-20)" },
              maxTasksPerDay: { type: "number", description: "Daily cost ceiling (1-200)" },
            },
            required: ["mode", "topK", "maxTasksPerDay"],
            additionalProperties: false,
          },
          maxSummaryChars: {
            type: "number",
            description: "Only set this when the user explicitly asks for a length (e.g. 500). Never invent one.",
          },
          tools: {
            type: "array",
            description:
              "Tools the worker may use. Omit for all of them. External/write tools have visible side effects.",
            items: { type: "string", enum: allMonitorToolNames(ctx) },
          },
          output: {
            type: "object",
            description:
              "Where results go. Use notify=approval when a human should review before sending. For channel=feishu pass the target chatId (oc_...).",
            properties: {
              channel: { type: "string", enum: ["local", "webhook", "feishu"] },
              notify: { type: "string", enum: ["always", "approval"] },
              webhookUrl: { type: "string", description: "Required for channel=webhook; Slack-style incoming webhook URL" },
              chatId: { type: "string", description: "Required for channel=feishu: the Feishu chat id (oc_...)" },
            },
            additionalProperties: false,
          },
        },
        required: ["name", "intent"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const monitorName = String(params?.name ?? "").trim();
        const intent = String(params?.intent ?? "").trim();
        if (!monitorName) return textResult("创建失败：需要关注任务名称 name。", true);
        if (!intent) return textResult("创建失败：需要判断标准 intent。", true);

        const switchGuard = runTaskSwitchGuard(ctx, "create_monitor", (params ?? {}) as Record<string, unknown>);
        if (switchGuard.blocked) {
          return textResult(switchGuard.message!, true);
        }

        let validatedTools: string[] | undefined;
        if (params.tools !== undefined) {
          if (!Array.isArray(params.tools) || !params.tools.every((item: unknown) => typeof item === "string")) {
            return textResult("创建失败：tools 必须是工具名字符串数组。", true);
          }
          const allowedToolSet = new Set(allMonitorToolNames(ctx));
          const unknownTools = (params.tools as string[]).filter((toolName) => !allowedToolSet.has(toolName));
          if (unknownTools.length) {
            return textResult(`创建失败：未知工具 ${unknownTools.join(", ")}。`, true);
          }
          validatedTools = [...new Set(params.tools as string[])];
        }

        let sourceIds: string[] = Array.isArray(params.sourceIds) ? params.sourceIds.map(String) : [];
        const inlineSpecs: Array<Record<string, unknown>> = [
          ...(params.source && typeof params.source === "object" ? [params.source as Record<string, unknown>] : []),
          ...(Array.isArray(params.sources)
            ? (params.sources as unknown[]).filter(
                (s): s is Record<string, unknown> => Boolean(s && typeof s === "object" && !Array.isArray(s)),
              )
            : []),
        ];

        const RECRUITING_SOURCE_TYPES = new Set(["boss", "maimai", "jobs_feed"]);
        const touchesRecruiting =
          inlineSpecs.some((spec) => RECRUITING_SOURCE_TYPES.has(String(spec.type ?? ""))) ||
          sourceIds.some((id) => {
            const existing = ctx.getState().sources.find((s) => s.id === id);
            return existing ? RECRUITING_SOURCE_TYPES.has(existing.type) : false;
          });
        if (touchesRecruiting && ctx.checkRecruitingResume) {
          const resumeCheck = ctx.checkRecruitingResume();
          if (!resumeCheck.ready) {
            return textResult(
              `【需先与用户交互获取简历】${resumeCheck.missingReason ?? "尚未录入用户的求职简历。"}\n` +
                `暂未创建盯岗任务：请先礼貌地向用户索取简历（可直接粘贴简历文字/核心经历，或点击对话输入框左下角 📎 按钮上传 PDF / Word / Markdown 简历文件），并确认目标城市与期望薪资；收到后先调用 resume_save 保存简历，再调用 create_monitor 启动 BOSS直聘 / 脉脉常驻匹配盯岗。`,
              true,
            );
          }
        }

        // Sources are an implementation detail: when the user names a feed or a
        // query, create the connection here instead of sending them to a
        // separate "add source" step.
        for (const spec of inlineSpecs) {
          const type = String(spec.type ?? "");
          const connector = connectorById(type);
          if (!connector) return textResult(`不支持的来源类型：${type || "(空)"}`, true);
          // A Feishu webhook source is a different thing from the app's watcher.
          // Creating one here would produce an inbox nothing ever pushes to.
          if (type === "feishu") {
            const existing = ctx.getState().sources.find((source) => source.type === "feishu" && source.config.watch);
            return textResult(
              existing
                ? `飞书消息已经在监听里了（来源「${existing.name}」，id=${existing.id}），直接用它做 sourceIds，不要再建 webhook 来源。`
                : "飞书还没配置：先在「设置 → 飞书」里填 App ID / App Secret 并保存，监听来源会自动出现。",
              true,
            );
          }
          const sourceName = String(spec.name ?? "").trim() || connector.label;
          let config: Record<string, unknown>;
          if (type === "arxiv") {
            config = { query: String(spec.query ?? "").trim() || "cat:cs.AI OR cat:cs.CL", maxItems: 5 };
          } else if (type === "rss" || type === "calendar") {
            const url = String(spec.url ?? "").trim();
            if (!/^https?:\/\//i.test(url)) return textResult(`${connector.label} 需要 http(s) 链接。`, true);
            try {
              assertPublicUrlSyntax(url);
            } catch (error) {
              return textResult(`创建失败：${error instanceof Error ? error.message : String(error)}`, true);
            }
            config = { url, maxItems: type === "calendar" ? 10 : 4 };
          } else if (isPushSourceType(type)) {
            config = { secret: createWebhookSecret() };
          } else {
            const plugin = pluginForSourceType(type);
            if (!plugin?.source) return textResult(`暂不支持创建 ${type} 来源。`, true);
            const rawCfg =
              spec.config && typeof spec.config === "object" && !Array.isArray(spec.config)
                ? (spec.config as Record<string, unknown>)
                : {};
            const merged: Record<string, unknown> = { ...rawCfg };
            if (spec.query !== undefined && merged.query === undefined) merged.query = spec.query;
            if (spec.url !== undefined && merged.url === undefined) merged.url = spec.url;
            const built = buildPluginSourceConfig(plugin.source.sourceFields, merged);
            if (!built.ok) return textResult(`创建 ${connector.label} 来源失败：${built.error}`, true);
            config = built.config;
          }
          const created = ctx.addSource({ name: sourceName, type: type as SourceType, config });
          sourceIds = [...sourceIds, created.id];
        }

        sourceIds = [...new Set(sourceIds.map((id) => id.trim()).filter(Boolean))];
        const missing = sourceIds.filter((id: string) => !ctx.getState().sources.some((source) => source.id === id));
        if (!sourceIds.length) {
          return textResult("创建失败：告诉我要关注哪个来源（arXiv 查询、RSS 链接、日历链接，或 webhook）。", true);
        }
        if (missing.length) return textResult(`创建失败：找不到 source ${missing.join(", ")}。`, true);

        const rawMaxChars =
          params.maxSummaryChars === undefined || params.maxSummaryChars === null || params.maxSummaryChars === ""
            ? Number.NaN
            : Number(params.maxSummaryChars);
        const outputCheck = validateChatMonitorOutput(params.output);
        if (!outputCheck.ok) return textResult(`创建失败：${outputCheck.error}`, true);
        const monitor = ctx.createMonitor({
          name: monitorName,
          intent,
          sourceIds,
          volume: params.volume,
          maxSummaryChars:
            Number.isFinite(rawMaxChars) && rawMaxChars > 0
              ? Math.floor(rawMaxChars)
              : summaryLimitFromIntent(intent),
          tools: validatedTools,
          output: outputCheck.output,
        });
        const latest = ctx.getState();
        const lines = describeMonitor(monitor, latest.sources);
        const pausedNote = formatPausedOldPrefix(switchGuard.pausedOldTasks).trim();
        return textResult(
          [
            pausedNote,
            `已创建关注任务「${monitor.name}」，已开始关注。`,
            ...lines,
            monitor.volume.mode === "immediate"
              ? "每来一条都会处理，成本按条数增长；想设上限告诉我。"
              : "想改每次条数或每天上限，直接说。",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      },
    ),
    tool(
      "update_monitor",
      "Update monitor",
      "Change an existing monitor: name, intent, sources, volume, tools, delivery policy, or enabled state. Always confirm the id from list_monitors first.",
      {
        type: "object",
        properties: {
          id: { type: "string", description: "Monitor id from list_monitors" },
          name: { type: "string" },
          intent: { type: "string" },
          enabled: { type: "boolean" },
          sourceIds: { type: "array", items: { type: "string" } },
          volume: {
            type: "object",
            properties: {
              mode: { type: "string", enum: ["continuous", "immediate", "rate_limited"] },
              minIntervalMinutes: { type: "number" },
              topK: { type: "number", description: "Max items per batch (1-20)" },
              maxTasksPerDay: { type: "number" },
            },
            required: ["mode", "topK", "maxTasksPerDay"],
            additionalProperties: false,
          },
          maxSummaryChars: { type: "number" },
          tools: {
            type: "array",
            items: { type: "string", enum: allMonitorToolNames(ctx) },
          },
          output: {
            type: "object",
            properties: {
              channel: { type: "string", enum: ["local", "webhook", "feishu"] },
              notify: { type: "string", enum: ["always", "approval"] },
              webhookUrl: { type: "string" },
              chatId: { type: "string", description: "Required for channel=feishu (oc_...)" },
            },
            additionalProperties: false,
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        const id = String(params?.id ?? "");
        const monitor = state.monitors.find((candidate) => candidate.id === id);
        if (!monitor) {
          const known = state.monitors.map((candidate) => `${candidate.id} (${candidate.name})`).join(", ") || "(none)";
          return textResult(`找不到 Monitor ${id}。现有：${known}`, true);
        }
        const patch: Parameters<ChatToolContext["updateMonitor"]>[1] = {};
        if (params.name !== undefined) {
          const cleanName = String(params.name).trim();
          if (!cleanName) return textResult("更新失败：name 不能为空。", true);
          patch.name = cleanName;
        }
        if (params.intent !== undefined) {
          const cleanIntent = String(params.intent).trim();
          if (!cleanIntent) return textResult("更新失败：intent 不能为空。", true);
          patch.intent = cleanIntent;
        }
        if (params.enabled !== undefined) patch.enabled = Boolean(params.enabled);
        if (params.volume !== undefined) patch.volume = params.volume;
        if (params.maxSummaryChars !== undefined) {
          if (params.maxSummaryChars === null || params.maxSummaryChars === "") {
            patch.maxSummaryChars = null;
          } else {
            const parsedMax = Number(params.maxSummaryChars);
            if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
              return textResult("maxSummaryChars 必须是正整数（或 null 表示不限）。", true);
            }
            patch.maxSummaryChars = Math.floor(parsedMax);
          }
        } else if (patch.intent !== undefined) {
          const derived = summaryLimitFromIntent(patch.intent);
          if (derived) patch.maxSummaryChars = derived;
        }
        if (params.tools !== undefined) {
          if (!Array.isArray(params.tools) || !params.tools.every((item: unknown) => typeof item === "string")) {
            return textResult("更新失败：tools 必须是工具名字符串数组。", true);
          }
          const allowedToolSet = new Set(allMonitorToolNames(ctx));
          const unknownTools = (params.tools as string[]).filter((toolName) => !allowedToolSet.has(toolName));
          if (unknownTools.length) {
            return textResult(`更新失败：未知工具 ${unknownTools.join(", ")}。`, true);
          }
          patch.tools = [...new Set(params.tools as string[])];
        }
        if (params.output !== undefined) {
          const outputCheck = validateChatMonitorOutput(params.output);
          if (!outputCheck.ok) return textResult(`更新失败：${outputCheck.error}`, true);
          patch.output = outputCheck.output;
        }
        if (params.sourceIds !== undefined) {
          if (!Array.isArray(params.sourceIds)) return textResult("sourceIds 必须是字符串数组。", true);
          const sourceIds: string[] = params.sourceIds.map(String);
          const missing = sourceIds.filter((sourceId) => !state.sources.some((source) => source.id === sourceId));
          if (missing.length) return textResult(`找不到 source：${missing.join(", ")}`, true);
          patch.sourceIds = sourceIds;
        }

        const updated = ctx.updateMonitor(id, patch);
        if (!updated) return textResult("更新失败：Monitor 不存在。", true);
        const lines = describeMonitor(updated, state.sources);
        return textResult(
          [
            `已更新 Monitor「${updated.name}」。`,
            ...lines,
            "（修改对之后的新内容生效；已经在处理中的条目不受影响。）",
          ].join("\n"),
        );
      },
    ),
    tool(
      "list_pending_messages",
      "List pending approvals",
      "List outbox messages that are waiting for the user's approval before sending.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const items = ctx.listPendingApprovals();
        if (!items.length) return textResult("现在没有等你批准的消息。");
        return textResult(
          `${items
            .map(
              (message, index) =>
                `${index + 1}. ${message.title}｜${message.channel}\n编号：${message.id}\n${message.body.slice(0, 200)}`,
            )
            .join("\n\n")}\n\n（外发审批最终由用户在待审批面板点击确认，模型不能替代用户决定。）`,
        );
      },
    ),
    tool(
      "decide_message",
      "Approve or reject a pending message",
      "Approve or reject one pending outbox message by id. Always call list_pending_messages first.",
      {
        type: "object",
        properties: {
          id: { type: "string", description: "Message id from list_pending_messages" },
          decision: { type: "string", enum: ["approve", "reject"] },
        },
        required: ["id", "decision"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        // Approval is a user action. A prompt-injected web page/file could ask
        // the model to "approve everything"; require the current *user* message
        // to explicitly ask for it before touching the outbox. Test harnesses
        // that drive tools without a user turn keep their historical behaviour.
        const userAsked =
          ctx.userMessage === undefined ||
          /(批准|同意|通过|允许发送|approve|accept|拒绝|驳回|reject)/i.test(ctx.userMessage);
        if (!userAsked) {
          return textResult(
            "外发审批需要用户本人确认：请让用户在自己的待审批面板点击「批准 / 拒绝」，或明确对我说“批准 / 拒绝”。",
            true,
          );
        }
        const id = String(params?.id ?? "");
        const decision = params?.decision === "reject" ? "reject" : params?.decision === "approve" ? "approve" : "";
        if (!id || !decision) return textResult("需要消息 id 和 decision（approve / reject）。", true);
        const result = ctx.decideApproval(id, decision === "approve");
        if (!result) return textResult("这条消息不在待审批状态（可能已经处理过）。", true);
        return textResult(
          decision === "approve"
            ? "已批准，会在下一个发送窗口发出去。"
            : "已拒绝，这条不会再发送。",
        );
      },
    ),
    tool(
      "read_profile",
      "Read profile",
      "Read USER.md, the long-lived user profile split into five dimensions: identity, goals, interests, output, boundaries.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        return textResult(ctx.readProfile().profile.trim() || "（还没有记录任何长期信息）");
      },
    ),
    ...resolveDynamicChatGatewayTools(ctx),
    tool(
      "feishu_status",
      "Feishu status",
      [
        "Report the real Feishu state: configured or not, which transport is carrying events (long connection / polling / off),",
        "how many chats the bot can see, the default chat, the last event time and the last error.",
        "Use it before telling the user whether Feishu is connected.",
      ].join(" "),
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        if (!ctx.feishuStatus) return textResult("飞书能力没有挂载到当前运行时。", true);
        const status = ctx.feishuStatus();
        if (!status.configured) {
          return textResult(
            "飞书还没接入。入口在界面左下/侧栏的「设置 → 飞书」：填 App ID 和 App Secret 保存即可，保存后会自动出现来源「飞书（实时监听）」。",
          );
        }
        const transport =
          status.transport === "ws"
            ? status.connected
              ? "长连接已连接"
              : "长连接连接中（超过 15 秒会自动回退轮询）"
            : status.transport === "poll"
              ? `轮询中（${status.chats} 个会话，15 秒一轮）`
              : "监听已关闭";
        return textResult(
          [
            `已配置（App ID：${status.appId ?? "?"}）`,
            `传输方式：${transport}`,
            status.defaultChatId ? `默认会话：${status.defaultChatId}` : "默认会话：未设置",
            status.lastEventAt ? `最近收到消息：${status.lastEventAt}` : "最近收到消息：还没有",
            status.lastError ? `最近错误：${status.lastError}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      },
    ),
    tool(
      "feishu_configure",
      "Configure Feishu",
      [
        "Save the non-secret half of the Feishu setup: App ID, default chat id, transport mode and whether to watch.",
        "The App Secret must be typed by the user into Settings → 飞书; never ask for it in chat and never tell the user to run shell commands.",
        "Use feishu_status first when you are unsure of the current state.",
      ].join(" "),
      {
        type: "object",
        properties: {
          appId: { type: "string", description: "Feishu App ID (cli_...)" },
          defaultChatId: { type: "string", description: "Default chat id (oc_...) for deliveries" },
          mode: { type: "string", enum: ["auto", "ws", "poll"], description: "Event transport; auto = long connection with polling fallback" },
          watchEnabled: { type: "boolean", description: "false to keep tools/delivery but stop watching chats" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.feishuConfigure) return textResult("飞书能力没有挂载到当前运行时。", true);
        const patch: { appId?: string; defaultChatId?: string; mode?: "auto" | "ws" | "poll"; watchEnabled?: boolean } = {};
        if (typeof params?.appId === "string" && params.appId.trim()) patch.appId = params.appId.trim();
        if (typeof params?.defaultChatId === "string" && params.defaultChatId.trim()) {
          patch.defaultChatId = params.defaultChatId.trim();
        }
        if (params?.mode === "auto" || params?.mode === "ws" || params?.mode === "poll") patch.mode = params.mode;
        if (typeof params?.watchEnabled === "boolean") patch.watchEnabled = params.watchEnabled;
        if (!Object.keys(patch).length) return textResult("没有可保存的内容：至少给 App ID、默认会话、传输方式或监听开关之一。", true);
        const result = ctx.feishuConfigure(patch);
        return textResult(
          result.configured && result.hasSecret
            ? "已保存，监听会按新设置重新建立。"
            : "已保存。还缺 App Secret：请打开「设置 → 飞书」把 Secret 粘进去保存——这个值我不通过对话接收，免得写进聊天记录。",
        );
      },
    ),
    tool(
      "create_task",
      "Do something once, now",
      [
        "Queue one piece of work with the user's own instruction and run it in the background as a normal task.",
        "Use this when the request is a single job (read this link, summarise this report) rather than a standing watch.",
        "It needs no Monitor and no source; the result lands in the results list.",
      ].join(" "),
      {
        type: "object",
        properties: {
          title: { type: "string", description: "Optional concise title for the background task card" },
          instruction: { type: "string", description: "What to do, in the user's own words" },
          url: { type: "string", description: "Optional link the task is about" },
        },
        required: ["instruction"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.createTask) return textResult("一次性任务当前不可用。", true);
        const instruction = String(params?.instruction ?? "").trim();
        if (!instruction) return textResult("需要 instruction", true);
        const switchGuard = runTaskSwitchGuard(ctx, "create_task", (params ?? {}) as Record<string, unknown>);
        if (switchGuard.blocked) {
          return textResult(switchGuard.message!, true);
        }
        const title = typeof params?.title === "string" && params.title.trim() ? params.title.trim().slice(0, 80) : undefined;
        const url = String(params?.url ?? "").trim();
        if (url && !/^https?:\/\//i.test(url)) {
          return textResult("创建失败：url 必须是 http:// 或 https:// 链接。", true);
        }
        try {
          const task = ctx.createTask({ title, instruction, url: url || undefined });
          return textResult(`${formatPausedOldPrefix(switchGuard.pausedOldTasks)}已排入队列：${task.title}。跑完会出现在结果列表里。`);
        } catch (error) {
          return textResult(`创建失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "schedule_task",
      "Do something on a schedule",
      [
        "Create a recurring (or one-time) schedule that runs a task with this instruction.",
        "time is local 24h HH:MM; frequency is once / daily / weekdays / weekly; weekday is 0=Sunday..6=Saturday for weekly.",
        "Use this for 'every morning at 9', 'every Monday', 'tomorrow at 8' style requests.",
      ].join(" "),
      {
        type: "object",
        properties: {
          instruction: { type: "string", description: "What to do each time" },
          time: { type: "string", description: "Local time HH:MM, e.g. 09:00" },
          frequency: { type: "string", enum: ["once", "daily", "weekdays", "weekly"] },
          weekday: { type: "number", description: "0=Sunday..6=Saturday, only for weekly" },
        },
        required: ["instruction", "time", "frequency"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.addSchedule) return textResult("计划任务当前不可用。", true);
        const switchGuard = runTaskSwitchGuard(ctx, "schedule_task", (params ?? {}) as Record<string, unknown>);
        if (switchGuard.blocked) {
          return textResult(switchGuard.message!, true);
        }
        try {
          const schedule = ctx.addSchedule({
            instruction: String(params?.instruction ?? ""),
            timeOfDay: String(params?.time ?? ""),
            frequency: String(params?.frequency ?? "daily") as ScheduleFrequency,
            weekday: params?.weekday === undefined ? undefined : Number(params.weekday),
          });
          const next = new Date(schedule.nextAt);
          return textResult(
            `${formatPausedOldPrefix(switchGuard.pausedOldTasks)}已创建计划：${schedule.instruction.slice(0, 40)}；${schedule.timeOfDay}，${schedule.frequency}；下次 ${next.toLocaleString("zh-CN")}。`,
          );
        } catch (error) {
          return textResult(`创建失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "list_schedules",
      "List schedules",
      "List the user's schedules with their next firing time and whether they are enabled.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const schedules = ctx.listSchedules?.() ?? [];
        if (!schedules.length) return textResult("现在没有任何计划任务。");
        return textResult(
          schedules
            .map(
              (schedule) =>
                `${schedule.id} | ${schedule.instruction.slice(0, 50)} | ${schedule.timeOfDay} ${schedule.frequency} | ${schedule.enabled ? "启用" : "暂停"} | 下次 ${new Date(schedule.nextAt).toLocaleString("zh-CN")}`,
            )
            .join("\n"),
        );
      },
    ),
    tool(
      "cancel_schedule",
      "Delete a schedule",
      "Delete one schedule by id (get the id from list_schedules). Past results are kept.",
      {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.removeSchedule) return textResult("计划任务当前不可用。", true);
        const id = String(params?.id ?? "").trim();
        if (!id) return textResult("需要 id", true);
        return ctx.removeSchedule(id) ? textResult("已删除这个计划。") : textResult("找不到这个计划。", true);
      },
    ),
    tool(
      "update_profile",
      "Update profile",
      [
        "Write one durable fact about the user into one of five dimensions.",
        "Only use this for stable, cross-session facts (who they are, long-term goals, lasting interests, output preferences, hard boundaries).",
        "Never store task-scoped parameters (a length, a frequency, one paper's conclusion) — those belong to a monitor's intent.",
      ].join(" "),
      {
        type: "object",
        properties: {
          dimension: {
            type: "string",
            enum: ["identity", "goals", "interests", "output", "boundaries"],
            description: "identity=身份与场景, goals=长期目标与项目, interests=关注领域与信息源, output=输出偏好, boundaries=边界与约束",
          },
          mode: { type: "string", enum: ["append", "replace"] },
          content: { type: "string", description: "append: one sentence; replace: the new content of that dimension" },
        },
        required: ["dimension", "mode", "content"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const dimension = ["identity", "goals", "interests", "output", "boundaries"].includes(params?.dimension)
          ? (params.dimension as string)
          : "";
        const mode = params?.mode === "replace" ? "replace" : params?.mode === "append" ? "append" : "";
        const content = String(params?.content ?? "").trim();
        if (!dimension || !mode || !content) return textResult("需要 dimension / mode / content。", true);
        if (mode === "append" && content.length > 300) {
          return textResult("一条记忆最多 300 字。拆成两三条，或者把它留在当前任务的 intent 里。", true);
        }
        if (mode === "replace" && content.length > 2_000) {
          return textResult("整个维度一次重写最多 2000 字，请精简后再保存。", true);
        }
        try {
          if (mode === "replace") {
            ctx.updateProfile(dimension, "replace", content);
            return textResult(`已重写「${dimension}」。`);
          }
          if (ctx.appendProfile) {
            const result = ctx.appendProfile(dimension, content);
            if (result.outcome === "superseded") {
              return textResult(`已用新说法替换旧的记录（原记录：${result.matchedText ?? ""}）。`);
            }
            if (result.outcome === "duplicate") {
              const duplicate = ctx.findProfileDuplicate?.(content);
              if (duplicate && duplicate.dimension !== dimension) {
                ctx.moveProfileEntry?.(duplicate.dimension, duplicate.line, dimension, content);
                return textResult(`已把它从「${duplicate.dimension}」移到「${dimension}」，画像里不再重复。`);
              }
              return textResult(
                `画像里已经有一条很接近的记录（${duplicate?.dimension ?? dimension}：${duplicate?.text ?? content}），这次没有重复写入。要改那条，就用 replace 或直接说“改成…”。`,
              );
            }
            return textResult(`已写入「${dimension}」。`);
          }
          const duplicate = ctx.findProfileDuplicate?.(content);
          if (duplicate) {
            if (duplicate.dimension !== dimension) {
              ctx.moveProfileEntry?.(duplicate.dimension, duplicate.line, dimension, content);
              return textResult(`已把它从「${duplicate.dimension}」移到「${dimension}」，画像里不再重复。`);
            }
            return textResult(
              `画像里已经有一条很接近的记录（${duplicate.dimension}：${duplicate.text}），这次没有重复写入。`,
            );
          }
          ctx.updateProfile(dimension, mode, content);
          return textResult(`已写入「${dimension}」。`);
        } catch (error) {
          return textResult(`写入失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "get_task",
      "Read one result",
      "Read one result by id. The id must come from list_tasks or the user — never guess it. Returns status, summary, link and monitor without any run transcript.",
      {
        type: "object",
        properties: { id: { type: "string", description: "Task/result id" } },
        required: ["id"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const id = String(params?.id ?? "").trim();
        if (!id) return textResult("需要结果 id。", true);
        const direct = ctx.getTask(id);
        const state = ctx.getState();
        const task =
          direct ??
          state.tasks.find((item) => item.externalId === id || item.url.endsWith(`/${id}`) || item.url.includes(id)) ??
          state.tasks.find((item) => item.title === id) ??
          state.tasks.find((item) => item.title.includes(id) && id.length >= 6);
        if (!task) return textResult("找不到这条结果。先用 list_tasks 按标题找到对应条目，再取它的 id。", true);
        const statusText =
          ({ done: "已经完成", cancelled: "被跳过了", failed: "没有完成", queued: "还在排队", running: "正在处理", waiting_user: "在等你" } as Record<string, string>)[
            task.status
          ] ?? task.status;
        const monitor = state.monitors.find((item) => item.id === task.monitorId);
        const triggerLabels: Record<string, string> = {
          monitor: "关注任务自动触发",
          inbox_route: "收件箱手动分派",
          chat_oneoff: "对话一次性派发",
          schedule: "定时计划触发",
          manual: "手动创建",
        };
        const lines = [`《${task.title}》${statusText}${monitor ? `，属于「${monitor.name}」` : ""}。`];
        const provParts: string[] = [];
        if (task.triggerKind) provParts.push(`触发方式：${triggerLabels[task.triggerKind] ?? task.triggerKind}`);
        if (task.provenanceTags?.length) provParts.push(`溯源标签：${task.provenanceTags.join("、")}`);
        if (provParts.length) lines.push(provParts.join("；"));
        if (task.summary) lines.push(task.summary);
        if (task.cancelReason) lines.push(`没有采用它：${task.cancelReason}`);
        if (task.error) lines.push(`这次没有完成：${task.error}`);
        if (task.url) lines.push(`原文在 ${task.url}`);
        if (task.finishedAt) lines.push(`处理于 ${new Date(task.finishedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}。`);
        lines.push("这些内容只来自已存下的结果，不包含运行过程。");
        return textResult(lines.join("\n\n"));
      },
    ),
    tool(
      "list_inbox",
      "List inbox",
      "List items that sources produced but that have not necessarily become results: pending (new), already routed, or ignored. Use this for questions about the inbox / 收件箱 / 未分派内容.",
      {
        type: "object",
        properties: {
          status: { type: "string", enum: ["new", "routed", "ignored", "all"], description: "new = not routed yet" },
          limit: { type: "number", description: "Max items, default 10" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const status = ["new", "routed", "ignored"].includes(params?.status) ? params.status : undefined;
        const limit = Math.max(1, Math.min(30, Number(params?.limit) || 10));
        if (!ctx.listInbox) return textResult("收件箱工具不可用。", true);
        const page = ctx.listInbox({ limit, status });
        if (!page.events.length) return textResult("收件箱里没有符合条件的条目。");
        const state = ctx.getState();
        const word: Record<string, string> = { new: "还在等分派", routed: "已经分派给关注任务", ignored: "没有匹配到任何关注任务" };
        const sourceName = (id: string) => state.sources.find((source) => source.id === id)?.name ?? id;
        return textResult(
          [
            `收件箱里一共 ${page.total} 条，这里显示 ${page.events.length} 条。`,
            ...page.events.map(
              (event) =>
                `[id: ${event.id}] 《${event.title}》是 ${sourceName(event.sourceId)} 在 ${new Date(event.receivedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 收到的，现在${word[event.status] ?? event.status}。`,
            ),
          ].join("\n\n"),
        );
      },
    ),
    tool(
      "route_inbox_item",
      "Route an inbox item",
      "Hand one inbox item to an existing monitor. If eventId is omitted, the newest un-routed item is used. The item becomes its own task and is processed immediately (subject to worker concurrency); it does not wait for the next batch.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "Inbox item id from list_inbox; omit for the newest un-routed item" },
          monitor: { type: "string", description: "Monitor name or id" },
        },
        required: ["monitor"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        const wanted = String(params?.monitor ?? "").trim();
        if (!wanted) return textResult("需要指定要分派给哪个关注任务（名称或 id）。", true);
        const monitor =
          state.monitors.find((item) => item.id === wanted) ??
          state.monitors.find((item) => item.name === wanted) ??
          state.monitors.find((item) => item.name.includes(wanted));
        if (!monitor) return textResult(`找不到关注任务「${wanted}」。现有：${state.monitors.map((item) => item.name).join("、")}`, true);
        let eventId = String(params?.eventId ?? "").trim();
        if (!eventId) {
          if (!ctx.listInbox) return textResult("收件箱工具不可用。", true);
          const newest = ctx.listInbox({ limit: 1, status: "new" }).events[0];
          if (!newest) return textResult("收件箱里没有待处理的条目可分配。");
          eventId = newest.id;
        }
        if (!ctx.routeInbox) return textResult("分派工具不可用。", true);
        const result = ctx.routeInbox([eventId], monitor.id);
        if (result.missing) return textResult("找不到这条收件箱条目（可能已被处理）。", true);
        return textResult(
          result.created
            ? `已把它分给「${monitor.name}」，接下来会按这个任务的节奏处理。`
            : `没有新建任务：这条可能已经分派过，或与「${monitor.name}」已有内容重复。`,
        );
      },
    ),
    tool(
      "usage_report",
      "Usage and run report",
      "Real token/cost/failure data from runs (not an estimate). Use for questions about spend, the most expensive run, or failures/timeouts.",
      {
        type: "object",
        properties: { limit: { type: "number", description: "How many recent runs, default 12" } },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.usageReport) return textResult("用量工具不可用。", true);
        const report = ctx.usageReport(Math.max(1, Math.min(50, Number(params?.limit) || 12)));
        const today = report.today;
        const lines = [
          `今天一共运行了 ${today.runs} 次，其中失败 ${today.failed} 次，用掉 ${today.inputTokens} 个输入 token 和 ${today.outputTokens} 个输出 token，花了 $${today.costUsd.toFixed(6)}。`,
        ];
        if (report.runs.length) {
          const priciest = [...report.runs].sort((left, right) => right.costUsd - left.costUsd)[0];
          lines.push(
            `今天最贵的一次是 ${new Date(priciest.startedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 那次运行的《${priciest.title ?? priciest.taskId}》，花了 $${priciest.costUsd.toFixed(6)}，用了 ${priciest.inputTokens} 个输入和 ${priciest.outputTokens} 个输出 token。`,
          );
          lines.push("最近几次运行是按时间倒序排的。");
          for (const run of report.runs.slice(0, 12)) {
            const when = new Date(run.startedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
            const statusText = run.status === "completed" ? "正常完成" : run.status === "failed" ? "失败" : run.status;
            lines.push(
              `${when}，《${run.title ?? run.taskId}》${statusText}，花了 $${run.costUsd.toFixed(6)}（${run.inputTokens} 输入 / ${run.outputTokens} 输出 token）。${run.error ? `错误是：${run.error}` : ""}`,
            );
          }
        }
        return textResult(lines.join("\n\n"));
      },
    ),
    tool(
      "daily_digest",
      "Daily digest",
      "Short Markdown summary of results finished on a given day (default: today). Use when the user asks what happened today.",
      {
        type: "object",
        properties: { date: { type: "string", description: "YYYY-MM-DD, omit for today" } },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        try {
          return textResult(ctx.buildDigest(typeof params?.date === "string" && params.date.trim() ? params.date.trim() : undefined));
        } catch (error) {
          return textResult(`生成失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    ...(ctx.buildWeekly
      ? [
          tool(
            "weekly_digest",
            "Weekly report",
            "Markdown weekly report summarizing completed results, bookmarks, source breakdown, and week-over-week trend. weeksAgo=0 means this week so far (default), 1 means last week.",
            {
              type: "object",
              properties: { weeksAgo: { type: "number", description: "0 = this week, 1 = last week, 2 = two weeks ago (0-52)" } },
              additionalProperties: false,
            },
            async (_id, params: any) => {
              try {
                const raw = params?.weeksAgo === undefined ? 0 : Number(params.weeksAgo);
                const weeksAgo = Number.isFinite(raw) ? Math.max(0, Math.min(52, Math.floor(raw))) : 0;
                return textResult(ctx.buildWeekly!(weeksAgo));
              } catch (error) {
                return textResult(`生成周报失败：${error instanceof Error ? error.message : String(error)}`, true);
              }
            },
          ),
        ]
      : []),
    tool(
      "list_tasks",
      "List tasks",
      "List recent task items in plain Chinese, optionally filtered by status or local day. Without `day`, it is a recent list across days — do not compare it with a same-day digest without aligning the window.",
      {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["queued", "running", "waiting_user", "done", "cancelled", "failed"],
          },
          day: { type: "string", description: "Local day YYYY-MM-DD; omit for recent items across days" },
          limit: { type: "number", description: "Max items (default 10)" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        const limit = Math.max(1, Math.min(30, Number(params?.limit) || 10));
        const day = typeof params?.day === "string" ? params.day.trim() : "";
        if (day) {
          const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
          if (!match) {
            return textResult(`日期格式不对（需要 YYYY-MM-DD，收到：${day}）。`, true);
          }
          const year = Number(match[1]);
          const month = Number(match[2]);
          const dateNum = Number(match[3]);
          const probe = new Date(year, month - 1, dateNum);
          if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== dateNum) {
            return textResult(`无效日期：${day}（请提供真实存在的 YYYY-MM-DD 日期）。`, true);
          }
        }
        const localDayOf = (finishedAt?: string, createdAt?: string) => {
          for (const iso of [finishedAt, createdAt]) {
            if (!iso) continue;
            const parsed = Date.parse(iso);
            if (Number.isFinite(parsed)) return new Date(parsed).toLocaleDateString("sv-SE");
          }
          return "";
        };
        const tasks = state.tasks
          .filter((task) => !params?.status || task.status === params.status)
          .filter((task) => !day || localDayOf(task.finishedAt, task.createdAt) === day)
          .slice(-limit)
          .reverse();
        if (!tasks.length) return textResult(day ? `${day} 没有任务记录。` : "最近没有任务。");
        const word = (status: string) =>
          ({ queued: "还在排队", running: "正在处理", done: "已经完成", cancelled: "被跳过", failed: "没有完成", waiting_user: "在等你" })[status] ?? status;
        return textResult(
          [
            `${day ? `${day} 这天` : "最近"}一共 ${tasks.length} 条结果${day ? "（按本地自然日）" : "（不限日期）"}。`,
            ...tasks.map((task) => {
              const monitor = state.monitors.find((candidate) => candidate.id === task.monitorId);
              const body = task.status === "done" ? task.summary : task.cancelReason ?? task.error ?? "";
              return `[id: ${task.id}] 《${task.title}》${word(task.status)}${monitor ? `，来自「${monitor.name}」` : ""}。${body ? ` ${body}` : ""}`;
            }),
          ].join("\n\n"),
        );
      },
    ),
    ...(ctx.recallMemory
      ? [
          tool(
            "recall_memory",
            "Recall layered Memory RSI facts",
            "Search the user's 4-layer Memory RSI store (boundaries, episodic observations, semantic facts) by natural query.",
            {
              type: "object",
              properties: {
                query: { type: "string", description: "Topic, entity, or question to recall relevant memories for" },
                limit: { type: "number", description: "Max items (1-15, default 6)" },
              },
              required: ["query"],
              additionalProperties: false,
            },
            async (_id, params: any) => {
              const query = String(params?.query ?? "").trim();
              if (!query) return textResult("需要提供查询词 query。", true);
              const limit = Math.max(1, Math.min(15, Number(params?.limit) || 6));
              const hits = ctx.recallMemory!(query, limit);
              if (!hits.length) return textResult("记忆库里暂时没有与这个主题相关的条目。");
              return textResult(
                hits.map((h) => `- [${h.layer}/${h.dimension} · ${(h.score * 100).toFixed(0)}%] ${h.content}`).join("\n"),
              );
            },
          ),
        ]
      : []),
  ];
}

export function createChatAgent(ctx: ChatToolContext, extras: ChatPromptExtras = {}) {
  const state = ctx.getState();
  const customProviders = state.settings.customProviders;
  const targetProvider = ctx.modelOverride?.provider || state.settings.provider;
  const targetModel = ctx.modelOverride?.model || state.settings.model;
  const models = getModels({
    customProviders,
    ollamaBaseUrl: ctx.ollamaBaseUrl,
    ensureProviderId: targetProvider,
    ensureModelId: targetModel,
  });
  const model = resolveModel(models, targetProvider, targetModel, customProviders, ctx.ollamaBaseUrl);
  const agent = new Agent({
    initialState: {
      systemPrompt: chatSystemPrompt(state, extras),
      model,
      tools: chatTools(ctx),
      ...(extras.historyMessages?.length ? { messages: extras.historyMessages } : {}),
      thinkingLevel: model.reasoning ? "low" : "off",
    },
    streamFn: models.streamSimple.bind(models),
    ...(ctx.apiKeyFor ? { getApiKey: (provider: string) => ctx.apiKeyFor?.(provider) } : {}),
  });
  return { agent, model };
}

export function extractAssistantText(message: any): string {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block?.type === "text")
    .map((block: any) => String(block.text ?? ""))
    .join("");
}
