/**
 * The onboarding interview, as a conversation instead of a form.
 *
 * Two core questions (what to call you, what you do), then adaptive follow-ups:
 * "我是程序员" should lead to "习惯什么技术栈", not to a checklist. The follow-up
 * brain is one small model call (see onboarding-llm.ts); without a model the
 * script asks a single optional question and finishes, so identity capture never
 * blocks on a provider.
 *
 * Every answer is persisted the moment it arrives, so closing the tab resumes
 * instead of restarting, and everything recorded is editable in Settings.
 */
import type { Store } from "./store.js";
import { appendProfileEntry, readProfileEntries } from "./memory.js";
import type { ProfileDimension } from "./memory.js";
import { recordMemoryItem } from "./memory-rsi.js";
import { cleanOwnerName } from "./identity.js";
import type { OnboardingTurn } from "./onboarding-llm.js";

const META_KEY = "onboarding:state";
/** How many adaptive questions the model may ask before we stop. */
export const MAX_FOLLOW_UPS = 3;

export interface OnboardingStep {
  key: "name" | "identity" | "watch";
  prompt: string;
  optional?: boolean;
  dimension?: ProfileDimension;
}

/** The only fixed questions: who you are, and what you do. */
export const CORE_STEPS: OnboardingStep[] = [
  { key: "name", prompt: "先认识一下——我该怎么称呼你？" },
  { key: "identity", prompt: "你平时主要在做什么？", dimension: "identity" },
];

/** Asked only when there is no model to follow up with. */
const FALLBACK_WATCH: OnboardingStep = {
  key: "watch",
  prompt: "最后一件：想让我先盯着点什么？发一个 arXiv 关键词或 RSS 链接，不想就回「跳过」。",
  optional: true,
};

export interface OnboardingMessage {
  role: "agent" | "user";
  text: string;
}

export interface OnboardingState {
  /** Index into CORE_STEPS; beyond the core the conversation is adaptive. */
  index: number;
  history: OnboardingMessage[];
  done: boolean;
  followUps: number;
  fallbackAsked: boolean;
}

export interface OnboardingView {
  active: boolean;
  done: boolean;
  index: number;
  total: number;
  question?: OnboardingStep | { key: "followup"; prompt: string };
  history: OnboardingMessage[];
}

export type AskOnboarding = (input: {
  transcript: OnboardingMessage[];
  lastAnswer: string;
  asked: number;
  maxFollowUps: number;
}) => Promise<OnboardingTurn | undefined>;

function readState(store: Store): OnboardingState | undefined {
  const raw = store.db.getMeta(META_KEY);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    if (typeof parsed.index !== "number" || !Array.isArray(parsed.history)) return undefined;
    // A state written by the old fixed eight-question script cannot be resumed
    // against the new flow; start over, keeping the facts already persisted.
    if (parsed.index > CORE_STEPS.length) return undefined;
    return {
      index: parsed.index,
      history: parsed.history,
      done: Boolean(parsed.done),
      followUps: Number(parsed.followUps ?? 0),
      fallbackAsked: Boolean(parsed.fallbackAsked),
    };
  } catch {
    return undefined;
  }
}

function writeState(store: Store, state: OnboardingState): void {
  store.db.setMeta(META_KEY, JSON.stringify(state));
}

function view(state: OnboardingState, question?: OnboardingStep | { key: "followup"; prompt: string }): OnboardingView {
  return {
    active: !state.done,
    done: state.done,
    index: state.index,
    total: CORE_STEPS.length + MAX_FOLLOW_UPS,
    question: state.done ? undefined : question,
    history: state.history,
  };
}

export function startOnboarding(store: Store): OnboardingView {
  const existing = readState(store);
  if (existing) return view(existing, pendingQuestion(existing));
  const state: OnboardingState = {
    index: 0,
    history: [{ role: "agent", text: CORE_STEPS[0].prompt }],
    done: false,
    followUps: 0,
    fallbackAsked: false,
  };
  writeState(store, state);
  return view(state, CORE_STEPS[0]);
}

export function readOnboarding(store: Store): OnboardingView {
  const state = readState(store);
  if (!state) return { active: false, done: false, index: 0, total: CORE_STEPS.length, history: [] };
  return view(state, pendingQuestion(state));
}

/** Mark onboarding skipped in both owner profile and persisted conversation state. */
export function skipOnboarding(store: Store): OnboardingView {
  const existing = readState(store);
  const state: OnboardingState = existing
    ? { ...existing, done: true }
    : { index: CORE_STEPS.length, history: [], done: true, followUps: 0, fallbackAsked: true };
  writeState(store, state);
  store.setOwner({ onboardedAt: new Date().toISOString() });
  return view(state);
}
export function ensureOnboarding(store: Store): OnboardingView {
  return readState(store) ? readOnboarding(store) : startOnboarding(store);
}

/** The question currently waiting for an answer, derived from the last agent line. */
function pendingQuestion(state: OnboardingState): OnboardingStep | { key: "followup"; prompt: string } | undefined {
  if (state.done) return undefined;
  if (state.index < CORE_STEPS.length) return CORE_STEPS[state.index];
  const last = [...state.history].reverse().find((message) => message.role === "agent");
  return last ? { key: "followup", prompt: last.text } : undefined;
}

const SKIP = /^(跳过|skip|算了|不知道|不清楚|不想说)[。.!！]?$/i;

export interface OnboardingAnswerResult extends OnboardingView {
  finished: boolean;
  summary?: string;
}

/**
 * Record one answer and advance. Async because the next question may come from
 * the model; every answer is written before that call, so a failure never loses
 * what the user already said.
 */
export async function answerOnboarding(
  store: Store,
  text: string,
  options: { wake?: (sourceIds: string[]) => void; ask?: AskOnboarding } = {},
): Promise<OnboardingAnswerResult> {
  const state = readState(store) ?? {
    index: 0,
    history: [],
    done: false,
    followUps: 0,
    fallbackAsked: false,
  };
  if (state.done) return { ...view(state), finished: false };

  const answer = text.trim();
  const skipped = !answer || SKIP.test(answer);
  state.history.push({ role: "user", text: skipped ? "跳过" : answer });

  if (state.index < CORE_STEPS.length) {
    const step = CORE_STEPS[state.index];
    if (!skipped) applyCoreAnswer(store, step, answer);
    state.index += 1;
    if (state.index < CORE_STEPS.length) {
      const next = CORE_STEPS[state.index];
      state.history.push({ role: "agent", text: next.prompt });
      writeState(store, state);
      return { ...view(state, next), finished: false };
    }
  } else if (!skipped) {
    maybeCreateWatch(store, answer, { ...options, allowKeyword: state.fallbackAsked });
  }

  return continueInterview(store, state, skipped ? "" : answer, options);
}

async function continueInterview(
  store: Store,
  state: OnboardingState,
  lastAnswer: string,
  options: { wake?: (sourceIds: string[]) => void; ask?: AskOnboarding },
): Promise<OnboardingAnswerResult> {
  const canAsk = Boolean(options.ask) && state.followUps < MAX_FOLLOW_UPS;
  if (canAsk && lastAnswer) {
    const turn = await options.ask?.({
      transcript: state.history,
      lastAnswer,
      asked: state.followUps,
      maxFollowUps: MAX_FOLLOW_UPS,
    });
    if (turn) {
      recordNote(store, turn);
      if (turn.nextQuestion) {
        state.followUps += 1;
        state.history.push({ role: "agent", text: turn.nextQuestion });
        writeState(store, state);
        return { ...view(state, { key: "followup", prompt: turn.nextQuestion }), finished: false };
      }
      return finish(store, state);
    }
  }

  // No model, or it could not answer: one optional question, then done.
  if (!state.fallbackAsked) {
    state.fallbackAsked = true;
    state.history.push({ role: "agent", text: FALLBACK_WATCH.prompt });
    writeState(store, state);
    return { ...view(state, FALLBACK_WATCH), finished: false };
  }
  return finish(store, state);
}

function finish(store: Store, state: OnboardingState): OnboardingAnswerResult {
  state.done = true;
  store.setOwner({ onboardedAt: new Date().toISOString() });
  const summary = buildSummary(store);
  state.history.push({ role: "agent", text: summary });
  writeState(store, state);
  return { ...view(state), finished: true, summary };
}

function syncOnboardingMemory(store: Store, dimension: ProfileDimension, text: string): void {
  try {
    recordMemoryItem(store, {
      content: text,
      dimension,
      layer: "core",
      sourceKind: "profile_sync",
      confidence: 0.92,
      salience: dimension === "boundaries" ? 0.96 : 0.85,
    });
  } catch {
    // Memory RSI seeding is best-effort and never interrupts onboarding.
  }
}

function recordNote(store: Store, turn: OnboardingTurn): void {
  if (turn.dimension === "none" || !turn.note) return;
  try {
    appendProfileEntry(store, turn.dimension, turn.note);
    syncOnboardingMemory(store, turn.dimension, turn.note);
  } catch {
    // A duplicate is not worth interrupting the conversation for.
  }
}

function applyCoreAnswer(store: Store, step: OnboardingStep, answer: string): void {
  if (step.key === "name") {
    const name = cleanOwnerName(answer);
    if (name) store.setOwner({ name });
    return;
  }
  if (step.dimension) {
    const trimmed = answer.slice(0, 300);
    appendProfileEntry(store, step.dimension, trimmed);
    syncOnboardingMemory(store, step.dimension, trimmed);
  }
}

/** Clean trailing prose punctuation off a URL pasted inside a Chinese/English sentence. */
function extractWatchUrl(text: string): string | undefined {
  const raw = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/)?.[0];
  if (!raw) return undefined;
  return raw.replace(/[。，、；：！？）》」】),.;!?]+$/u, "");
}

/** A URL (or an arXiv keyword during the fallback watch step) becomes the first thing Heron watches. */
function maybeCreateWatch(
  store: Store,
  answer: string,
  options: { wake?: (sourceIds: string[]) => void; allowKeyword?: boolean },
): void {
  if (store.listMonitors().some((monitor) => monitor.name === "第一件要盯的事")) return;
  const url = extractWatchUrl(answer);
  if (url) {
    const source = store.addSource({ name: "RSS 订阅", type: "rss", config: { url, maxItems: 4 } });
    store.addMonitor({
      name: "第一件要盯的事",
      intent: `关注「${url}」里值得我看的内容，用中文说明它是什么、为什么值得看。`,
      sourceIds: [source.id],
      volume: { mode: "continuous", topK: 5, maxTasksPerDay: 50 },
    });
    options.wake?.([source.id]);
    return;
  }
  if (!options.allowKeyword) return;
  const keyword = answer.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!keyword) return;
  const source = store.addSource({
    name: `arXiv · ${keyword.slice(0, 40)}`,
    type: "arxiv",
    config: { query: `all:${keyword}`, maxItems: 5 },
  });
  store.addMonitor({
    name: "第一件要盯的事",
    intent: `关注「${keyword}」里值得我看的内容，用中文说明它是什么、为什么值得看。`,
    sourceIds: [source.id],
    volume: { mode: "continuous", topK: 5, maxTasksPerDay: 50 },
  });
  options.wake?.([source.id]);
}

function buildSummary(store: Store): string {
  const owner = store.owner;
  const entries = readProfileEntries(store);
  return [
    "记下了。这些是我的理解，随时可以在「设置 → 我的资料」里改。",
    "",
    `称呼：${owner.name ?? "（还没定）"}`,
    ...(owner.timezone ? [`时区：${owner.timezone}`] : []),
    ...(entries.length ? ["", ...entries.map((entry) => `- ${entry.text}`)] : []),
    "",
    "你回一句「开始吧」，我就按这个来干活。",
  ].join("\n");
}
