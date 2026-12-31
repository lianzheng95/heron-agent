/**
 * Periodic profile probing ("定时询问").
 *
 * Every K user turns Heron asks ONE multiple-choice question that reveals a
 * durable fact about the user (identity / goals / interests / output style /
 * boundaries), then folds the chosen option into USER.md. The question is
 * generated from the current conversation plus the existing profile; when the
 * model call or its JSON fails, a deterministic template rotates in so the
 * feature still works offline.
 *
 * Ownership split: the runtime owns UI state and persists the returned question
 * with the chat message (`markProbeShown` is called after persisting). This
 * module owns the answer registry (a `profile_probe:q:<id>` meta row) and the
 * counters, so `recordProbeAnswer` can resolve a question id later without
 * reading chat rows.
 */
import { HeronAgent } from "./harness.js";
import { extractAssistantText, getModels, resolveModel } from "./pi.js";
import { hasProviderEnv } from "./providers.js";
import type { Store } from "./store.js";
import { nowIso, uid } from "./clock.js";
import {
  PROFILE_DIMENSIONS,
  appendProfileEntryDetailed,
  parseProfileEntries,
  readProfile,
  renderProfileForPrompt,
} from "./memory.js";
import { recordMemoryItem } from "./memory-rsi.js";
import type { AppConfig, ProfileProbeQuestion, ProfileProbeStatus } from "./types.js";

export const PROFILE_PROBE_DEFAULTS: { enabled: boolean; everyK: number } = { enabled: true, everyK: 8 };

const EVERY_K_MIN = 2;
const EVERY_K_MAX = 50;
const MAX_PROMPT_CHARS = 120;
const MAX_OPTION_CHARS = 60;
const MAX_ENTRY_CHARS = 300;
const PROFILE_PROMPT_CHARS = 1_200;
const TURN_CLIP_CHARS = 200;
const CURRENT_TURN_CLIP_CHARS = 400;
const RECENT_TURNS = 6;
const MODEL_TIMEOUT_MS = 20_000;

type ProbeDimension = ProfileProbeQuestion["dimension"];

/**
 * Meta row names. Counters and the answer registry live in the existing `meta`
 * table; no schema change is needed for this feature.
 */
export const PROFILE_PROBE_META_KEYS = {
  answered: "profile_probe:answered",
  skipped: "profile_probe:skipped",
  dismissed: "profile_probe:dismissed",
  lastAskedAt: "profile_probe:lastAskedAt",
  question: (id: string) => `profile_probe:q:${id}`,
} as const;

type CounterKey = "answered" | "skipped" | "dismissed";

export interface ProbeConfig {
  enabled: boolean;
  everyK: number;
  noticeSeenAt?: string;
  disabledReason?: string;
}

/** A parsed/generated question before it gets an id and timestamps. */
export interface ProbeQuestionDraft {
  prompt: string;
  options: Array<{ id: string; label: string }>;
  dimension: ProbeDimension;
}

/** What the registry remembers so an answer can be applied later. */
export interface RegisteredProbeQuestion extends ProbeQuestionDraft {
  sessionId?: string;
  askedAt?: string;
}

export interface ProbeAnswerResult {
  ok: boolean;
  error?: string;
  profileProbe: ProfileProbeStatus;
  entry?: { dimension: string; text: string };
}

// ---------------------------------------------------------------------- config

function clampEveryK(value: unknown): number {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return PROFILE_PROBE_DEFAULTS.everyK;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return PROFILE_PROBE_DEFAULTS.everyK;
  return Math.min(EVERY_K_MAX, Math.max(EVERY_K_MIN, Math.round(parsed)));
}

/** Read the persisted probe config with defaults and clamping applied. */
export function readProbeConfig(store: Store): ProbeConfig {
  const raw = store.config.profileProbe;
  const noticeSeenAt = typeof raw?.noticeSeenAt === "string" && raw.noticeSeenAt.trim() ? raw.noticeSeenAt : undefined;
  const disabledReason =
    typeof raw?.disabledReason === "string" && raw.disabledReason.trim() ? raw.disabledReason.trim() : undefined;
  return {
    enabled: raw?.enabled !== false,
    everyK: clampEveryK(raw?.everyK ?? PROFILE_PROBE_DEFAULTS.everyK),
    ...(noticeSeenAt ? { noticeSeenAt } : {}),
    ...(disabledReason ? { disabledReason } : {}),
  };
}

function persistProbeConfig(store: Store, next: ProbeConfig): void {
  const stored: NonNullable<AppConfig["profileProbe"]> = { enabled: next.enabled, everyK: next.everyK };
  if (next.noticeSeenAt) stored.noticeSeenAt = next.noticeSeenAt;
  if (next.disabledReason) stored.disabledReason = next.disabledReason;
  store.config.profileProbe = stored;
  store.saveConfig();
}

/**
 * Merge a patch into the probe config and persist it.
 *
 * Enabling always clears `disabledReason`; disabling keeps the previous reason
 * unless a new one is supplied. `everyK` is clamped to 2..50.
 */
export function writeProbeConfig(
  store: Store,
  patch: { enabled?: boolean; everyK?: number; disabledReason?: string },
): ProfileProbeStatus {
  const current = readProbeConfig(store);
  const next: ProbeConfig = { ...current };
  if (patch.everyK !== undefined) next.everyK = clampEveryK(patch.everyK);
  if (patch.enabled !== undefined) {
    next.enabled = patch.enabled;
    if (patch.enabled) next.disabledReason = undefined;
  }
  if (patch.disabledReason !== undefined) {
    const reason = patch.disabledReason.replace(/\s+/g, " ").trim().slice(0, 120);
    if (reason) next.disabledReason = reason;
    else if (!patch.enabled) next.disabledReason = undefined;
  }
  persistProbeConfig(store, next);
  return probeStatus(store);
}

/** API-facing snapshot of the feature: config + model availability + counters. */
export function probeStatus(store: Store): ProfileProbeStatus {
  const config = readProbeConfig(store);
  const provider = store.getSettings().provider;
  const lastAskedAt = store.db.getMeta(PROFILE_PROBE_META_KEYS.lastAskedAt) || undefined;
  return {
    enabled: config.enabled,
    everyK: config.everyK,
    // A disabled feature cannot ask either, so "askable" implies both.
    askable: config.enabled && store.hasApiKey(provider),
    noticeSeen: Boolean(config.noticeSeenAt),
    ...(config.disabledReason ? { disabledReason: config.disabledReason } : {}),
    answered: readCounter(store, "answered"),
    skipped: readCounter(store, "skipped"),
    dismissed: readCounter(store, "dismissed"),
    ...(lastAskedAt ? { lastAskedAt } : {}),
  };
}

function readCounter(store: Store, key: CounterKey): number {
  const raw = store.db.getMeta(PROFILE_PROBE_META_KEYS[key]);
  const value = Number(raw ?? 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function incrementCounter(store: Store, key: CounterKey): void {
  store.db.setMeta(PROFILE_PROBE_META_KEYS[key], String(readCounter(store, key) + 1));
}

// --------------------------------------------------------------------- counters

/** How many user messages this chat session already has. */
export function countUserTurns(store: Store, sessionId: string): number {
  if (!sessionId) return 0;
  const row = store.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ? AND role = 'user'",
    sessionId,
  );
  return Number(row?.n ?? 0);
}

/**
 * Cheap pre-check the runtime can call before generating: enabled, a model is
 * configured, and this turn lands on a K-th user message.
 */
export function shouldAskProbe(store: Store, sessionId: string): boolean {
  const config = readProbeConfig(store);
  if (!config.enabled) return false;
  if (!store.hasApiKey(store.getSettings().provider)) return false;
  const turns = countUserTurns(store, sessionId);
  if (turns <= 0) return false;
  // Adaptive cadence: once USER.md already holds >= 16 entries and the user kept default cadence,
  // ask half as often so long-term profiles stay crisp instead of accumulating micro-answers.
  const explicitEveryK = store.config.profileProbe?.everyK;
  const entryCount = parseProfileEntries(readProfile(store)).length;
  const effectiveEveryK =
    explicitEveryK === undefined && entryCount >= 16 ? Math.min(EVERY_K_MAX, config.everyK * 2) : config.everyK;
  return turns % effectiveEveryK === 0;
}

// ---------------------------------------------------------------- answer registry

function questionMetaKey(questionId: string): string {
  return PROFILE_PROBE_META_KEYS.question(questionId);
}

/**
 * Remember a generated question so `recordProbeAnswer` can find the prompt and
 * options later. Called by `generateProbeQuestion`, and idempotently by
 * `markProbeShown` in case the runtime persisted a question from elsewhere.
 */
export function registerProbeQuestion(
  store: Store,
  sessionId: string | undefined,
  question: ProfileProbeQuestion,
): void {
  const record: RegisteredProbeQuestion = {
    ...(sessionId ? { sessionId } : {}),
    prompt: question.prompt,
    options: question.options.map((option) => ({ id: option.id, label: option.label })),
    dimension: question.dimension,
    askedAt: question.askedAt,
  };
  store.db.setMeta(questionMetaKey(question.id), JSON.stringify(record));
}

/** Read a registered question, or undefined when it was never stored / expired. */
export function getProbeQuestion(store: Store, questionId: string): RegisteredProbeQuestion | undefined {
  if (!questionId) return undefined;
  const raw = store.db.getMeta(questionMetaKey(questionId));
  if (!raw) return undefined;
  let parsed: Partial<RegisteredProbeQuestion>;
  try {
    parsed = JSON.parse(raw) as Partial<RegisteredProbeQuestion>;
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed.prompt !== "string" || !Array.isArray(parsed.options)) return undefined;
  const options = parsed.options
    .filter((option): option is { id: string; label: string } => {
      if (!option || typeof option !== "object") return false;
      const value = option as { id?: unknown; label?: unknown };
      return typeof value.id === "string" && value.id.trim() !== "" && typeof value.label === "string" && value.label.trim() !== "";
    })
    .map((option) => ({ id: option.id, label: option.label }));
  if (options.length !== 3) return undefined;
  const dimension = DIMENSION_IDS.includes(parsed.dimension as ProbeDimension)
    ? (parsed.dimension as ProbeDimension)
    : "interests";
  return {
    ...(typeof parsed.sessionId === "string" && parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
    prompt: parsed.prompt,
    options,
    dimension,
    ...(typeof parsed.askedAt === "string" && parsed.askedAt ? { askedAt: parsed.askedAt } : {}),
  };
}

/**
 * Called by the runtime right after persisting the question on the chat
 * message: marks the first-time notice as seen, records "last asked", and
 * registers the question for answering. Safe to call more than once.
 */
export function markProbeShown(store: Store, question: ProfileProbeQuestion, sessionId?: string): void {
  const config = readProbeConfig(store);
  if (!config.noticeSeenAt) {
    persistProbeConfig(store, { ...config, noticeSeenAt: nowIso() });
  }
  store.db.setMeta(PROFILE_PROBE_META_KEYS.lastAskedAt, question.askedAt || nowIso());
  registerProbeQuestion(store, sessionId, question);
}

/**
 * Apply a user's decision on a probe.
 *
 * - `answer`: write the chosen option into USER.md and consume the question.
 * - `skip`: count it, keep the feature on.
 * - `dismiss`: turn the whole feature off (re-enable from Settings later).
 */
export function recordProbeAnswer(
  store: Store,
  input: {
    questionId: string;
    sessionId?: string;
    action: "answer" | "skip" | "dismiss";
    answerId?: string;
  },
): ProbeAnswerResult {
  if (input.action === "dismiss") {
    if (input.questionId) store.db.run("DELETE FROM meta WHERE key = ?", questionMetaKey(input.questionId));
    incrementCounter(store, "dismissed");
    writeProbeConfig(store, { enabled: false, disabledReason: "用户点击了关闭询问" });
    return { ok: true, profileProbe: probeStatus(store) };
  }
  if (input.action === "skip") {
    if (input.questionId) store.db.run("DELETE FROM meta WHERE key = ?", questionMetaKey(input.questionId));
    incrementCounter(store, "skipped");
    return { ok: true, profileProbe: probeStatus(store) };
  }
  if (input.action !== "answer") {
    return { ok: false, error: "不支持的操作类型。", profileProbe: probeStatus(store) };
  }

  const question = getProbeQuestion(store, input.questionId);
  if (!question) {
    return { ok: false, error: "问题已过期，跳过这一次就好。", profileProbe: probeStatus(store) };
  }
  const option = question.options.find((candidate) => candidate.id === input.answerId);
  if (!option) {
    return { ok: false, error: "这个选项已经失效，请重新打开问题。", profileProbe: probeStatus(store) };
  }
  // The question is context for the fact, not the fact itself: keep the line
  // readable when USER.md is injected into a prompt later.
  const text = clipChars(`${question.prompt} → ${option.label}`, MAX_ENTRY_CHARS);
  try {
    const detailed = appendProfileEntryDetailed(store, question.dimension, text);
    try {
      recordMemoryItem(store, {
        content: text,
        dimension: question.dimension,
        layer: "core",
        sourceKind: detailed.outcome === "superseded" ? "user_correction" : "profile_sync",
        contradicts: detailed.outcome === "superseded",
        confidence: 0.92,
        salience: 0.88,
      });
    } catch {
      // Keep USER.md write authoritative
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "写入用户画像失败。",
      profileProbe: probeStatus(store),
    };
  }
  store.db.run("DELETE FROM meta WHERE key = ?", questionMetaKey(input.questionId));
  incrementCounter(store, "answered");
  return { ok: true, profileProbe: probeStatus(store), entry: { dimension: question.dimension, text } };
}

// ------------------------------------------------------------------ model output

const DIMENSION_IDS: ProbeDimension[] = PROFILE_DIMENSIONS.map((dimension) => dimension.id);
const OPTION_IDS = ["a", "b", "c"] as const;

function clipChars(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** Pull the first usable JSON object out of a reply, tolerating fences/prose braces. */
function extractJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      const parsed: unknown = JSON.parse(fenced[1].trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // fall through to balanced scan
    }
  }
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          const parsed: unknown = JSON.parse(trimmed.slice(start, i + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
        } catch {
          // keep scanning next balanced brace span
        }
        start = -1;
      }
    }
  }
  return undefined;
}

/**
 * Validate one model reply into a question draft. Exported for tests: any
 * malformed shape (wrong option count, duplicate/empty labels, empty prompt)
 * returns undefined so the caller can fall back to a template.
 */
export function parseProbeModelOutput(text: string): ProbeQuestionDraft | undefined {
  const raw = extractJsonObject(text ?? "");
  if (!raw) return undefined;
  const prompt = typeof raw.prompt === "string" ? clipChars(raw.prompt.replace(/\s+/g, " ").trim(), MAX_PROMPT_CHARS) : "";
  if (!prompt) return undefined;
  const list = Array.isArray(raw.options) ? raw.options : [];
  const labels: string[] = [];
  for (const item of list) {
    let label = "";
    if (typeof item === "string") label = item;
    else if (item && typeof item === "object") {
      const value = item as { label?: unknown; text?: unknown };
      label = typeof value.label === "string" ? value.label : typeof value.text === "string" ? value.text : "";
    }
    const clean = clipChars(String(label).replace(/\s+/g, " ").trim(), MAX_OPTION_CHARS);
    if (clean) labels.push(clean);
  }
  if (labels.length !== OPTION_IDS.length) return undefined;
  if (new Set(labels).size !== labels.length) return undefined;
  const dimension = DIMENSION_IDS.includes(raw.dimension as ProbeDimension)
    ? (raw.dimension as ProbeDimension)
    : "interests";
  return { prompt, options: labels.map((label, index) => ({ id: OPTION_IDS[index], label })), dimension };
}

/**
 * Deterministic offline fallbacks, rotated by question index. Each is a durable
 * fact that can be answered in one click; skipping is the UI's job.
 */
const FALLBACK_QUESTIONS: ProbeQuestionDraft[] = [
  {
    prompt: "我回复你时，哪种方式最顺手？",
    dimension: "output",
    options: [
      { id: "a", label: "先给结论，再补解释" },
      { id: "b", label: "直接给完整分析" },
      { id: "c", label: "按要点分条说明" },
    ],
  },
  {
    prompt: "你平时主要在做什么？",
    dimension: "identity",
    options: [
      { id: "a", label: "写代码、做技术" },
      { id: "b", label: "做产品、带项目" },
      { id: "c", label: "做研究、写论文" },
    ],
  },
  {
    prompt: "哪类信息最值得我长期帮你盯着？",
    dimension: "interests",
    options: [
      { id: "a", label: "技术圈的新进展" },
      { id: "b", label: "行业和商业动态" },
      { id: "c", label: "方法和工具技巧" },
    ],
  },
  {
    prompt: "接下来最想让我帮你推进什么？",
    dimension: "goals",
    options: [
      { id: "a", label: "把手上的项目做出来" },
      { id: "b", label: "把研究或论文推进" },
      { id: "c", label: "把日常流程自动化" },
    ],
  },
  {
    prompt: "有什么希望我默认别做的？",
    dimension: "boundaries",
    options: [
      { id: "a", label: "别直接对外发消息" },
      { id: "b", label: "别花超出日常的预算" },
      { id: "c", label: "别替我猜不确定的事" },
    ],
  },
  {
    prompt: "你的阅读习惯更接近哪种？",
    dimension: "output",
    options: [
      { id: "a", label: "越短越好" },
      { id: "b", label: "中等长度就够" },
      { id: "c", label: "想看到详细细节" },
    ],
  },
];

/** Rotate through the offline templates; index is usually count / everyK. */
export function probeFallbackQuestion(index: number): ProbeQuestionDraft {
  const safe = Number.isFinite(index) ? Math.floor(index) : 0;
  const slot = ((safe % FALLBACK_QUESTIONS.length) + FALLBACK_QUESTIONS.length) % FALLBACK_QUESTIONS.length;
  const template = FALLBACK_QUESTIONS[slot];
  return {
    prompt: template.prompt,
    options: template.options.map((option) => ({ id: option.id, label: option.label })),
    dimension: template.dimension,
  };
}

// --------------------------------------------------------------------- generation

const SYSTEM = [
  "你在为长期助手维护用户的画像（USER.md）。",
  "根据最近的对话和已有画像，设计一个只需一次点击就能回答的选择题，用来补一条尚未记录的长期稳定事实。",
  "规则：",
  "- 只问跨月稳定的事实：身份、长期目标、关注领域、输出偏好、边界；严禁问单次或当前任务的细节（严禁出现「这次」「这半程」「本轮」「这篇」等临时词）。",
  "- 先对照已有画像：凡是画像里已经明确写过的规则（如三段式结构、字数偏好、技术栈），绝不重复发问或用笼统选项覆盖。",
  "- 问题要短、口语化，不超过 30 个字。",
  "- 恰好 3 个选项，每个不超过 14 个字，互斥且覆盖常见情况；「跳过」由界面提供，不要写进选项。",
  "- dimension 只能是 identity、goals、interests、output、boundaries 之一。",
  "只输出 JSON，不要解释：",
  '{"prompt":"问题","options":[{"id":"a","label":"选项A"},{"id":"b","label":"选项B"},{"id":"c","label":"选项C"}],"dimension":"identity|goals|interests|output|boundaries"}',
].join("\n");

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    // A pending timer must not keep a test or a shutting-down process alive.
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function buildTranscript(
  store: Store,
  input: { sessionId: string; userMessage: string; assistantText: string; recent?: Array<{ role: string; text: string }> },
): string {
  const source = input.recent ?? store.listChat(12, input.sessionId).map((message) => ({ role: message.role, text: message.text }));
  const lines = source
    .filter((message) => message.role !== "system" && message.text.trim())
    .slice(-RECENT_TURNS)
    .map(
      (message) =>
        `${message.role === "user" ? "用户" : "你"}：${clipChars(message.text.replace(/\s+/g, " ").trim(), TURN_CLIP_CHARS)}`,
    );
  const userLine = clipChars(input.userMessage.replace(/\s+/g, " ").trim(), CURRENT_TURN_CLIP_CHARS);
  if (userLine) lines.push(`用户（当前）：${userLine}`);
  const assistantLine = clipChars(input.assistantText.replace(/\s+/g, " ").trim(), CURRENT_TURN_CLIP_CHARS);
  if (assistantLine) lines.push(`你（当前）：${assistantLine}`);
  return lines.join("\n");
}

/** What the question model sees; also the seam the tests stub. */
export interface ProbeModelContext {
  transcript: string;
  profile: string;
  turns: number;
  everyK: number;
}

export interface ProbeGenerationOptions {
  /**
   * Test seam: replace the real model call and return the raw reply text.
   * Production callers never set this.
   */
  askModel?: (context: ProbeModelContext) => Promise<string | undefined>;
}

/** One cheap model call: no tools, thinking off, 20s cap, returns raw text. */
async function askProbeQuestionModel(
  store: Store,
  context: ProbeModelContext & { provider: string; model: string },
): Promise<string | undefined> {
  if (!hasProviderEnv(context.provider) && !store.apiKeyFor(context.provider)) return undefined;
  const models = getModels();
  const model = resolveModel(models, context.provider, context.model);
  const agent = new HeronAgent({
    initialState: { systemPrompt: SYSTEM, model, tools: [], thinkingLevel: "off" },
    streamFn: models.streamSimple.bind(models),
    getApiKey: (provider: string) => store.apiKeyFor(provider),
  });
  let text = "";
  agent.subscribe((event: any) => {
    if (event?.type === "message_end" && event.message?.role === "assistant") {
      text = extractAssistantText(event.message);
    }
  });
  const prompt = [
    `现在是第 ${context.turns} 轮用户发言（每 ${context.everyK} 轮询问一次）。`,
    "",
    "最近对话：",
    context.transcript || "（暂无）",
    "",
    "已有 USER.md：",
    context.profile || "（还没有记录）",
  ].join("\n");
  try {
    await withTimeout(agent.prompt(prompt), MODEL_TIMEOUT_MS, "profile probe model timeout");
  } catch (error) {
    agent.abort();
    throw error;
  }
  return text;
}

/**
 * Generate the probe question for this turn, or undefined when it is not due.
 *
 * One cheap model call (no tools, thinking off, 20s cap). On any model failure
 * a rotating offline template is used instead, so the feature never blocks the
 * chat turn. The returned question is registered for answering but is NOT
 * written to the chat: the runtime persists it and then calls `markProbeShown`.
 */
export async function generateProbeQuestion(
  store: Store,
  input: {
    sessionId: string;
    userMessage: string;
    assistantText: string;
    recent?: Array<{ role: string; text: string }>;
  },
  options: ProbeGenerationOptions = {},
): Promise<ProfileProbeQuestion | undefined> {
  const config = readProbeConfig(store);
  if (!config.enabled) return undefined;
  const settings = store.getSettings();
  if (!store.hasApiKey(settings.provider)) return undefined;
  const turns = countUserTurns(store, input.sessionId);
  if (!turns || turns % config.everyK !== 0) return undefined;

  const profile = clipChars(renderProfileForPrompt(readProfile(store)).trim(), PROFILE_PROMPT_CHARS);
  const transcript = buildTranscript(store, input);
  const context: ProbeModelContext = { transcript, profile, turns, everyK: config.everyK };
  let draft: ProbeQuestionDraft | undefined;
  try {
    const reply = options.askModel
      ? await options.askModel(context)
      : await askProbeQuestionModel(store, {
          ...context,
          provider: settings.provider,
          model: settings.model,
        });
    draft = reply ? parseProbeModelOutput(reply) : undefined;
  } catch {
    // Model down, timed out, or replied with nonsense: use the template below.
    draft = undefined;
  }
  const chosen = draft ?? probeFallbackQuestion(Math.floor(turns / config.everyK));
  const question: ProfileProbeQuestion = {
    id: uid("probe"),
    prompt: chosen.prompt,
    options: chosen.options,
    dimension: chosen.dimension,
    notice: !config.noticeSeenAt,
    askedAt: nowIso(),
  };
  registerProbeQuestion(store, input.sessionId, question);
  return question;
}
