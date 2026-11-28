export type SourceType =
  | "arxiv"
  | "rss"
  | "webhook"
  | "feishu"
  | "slack"
  | "email"
  | "wecom"
  | "dingtalk"
  | "ruliu"
  | "calendar"
  | "digest"
  | "demo"
  /** Synthetic source for work the user asked for directly, without a Monitor. */
  | "manual";

export interface SourceConfig {
  query?: string;
  url?: string;
  maxItems?: number;
  /** Local secret for the push endpoint; never forwarded to task workers. */
  secret?: string;
}

export type SourceHealth = "ok" | "degraded" | "paused";

export interface Source {
  id: string;
  name: string;
  type: SourceType;
  config: SourceConfig;
  lastChecked?: string;
  lastError?: string;
  health?: SourceHealth;
  consecutiveFailures?: number;
  /** When the scheduler will observe this source again (derived from timers). */
  nextPollAt?: string;
  /** Bounded list of external ids we have already routed (recent window only). */
  seen?: string[];
}

/**
 * `continuous` is the default for high-volume feeds: whenever something new
 * arrives, analyse it right away — but never more than `topK` items in one
 * batch, so a single burst cannot spend the user's budget unnoticed.
 * `rate_limited` is the old drip (one item per interval) kept for existing
 * monitors. `immediate` drains everything the source produced.
 */
export type VolumeMode = "continuous" | "immediate" | "rate_limited";

export interface VolumePolicy {
  mode: VolumeMode;
  /** Minimum gap between batches; only used by the legacy `rate_limited` mode. */
  minIntervalMinutes: number;
  /** Max items in one batch (continuous) or one tick (rate_limited). */
  topK: number;
  maxTasksPerDay: number;
}

export interface PendingItem {
  sourceId: string;
  sourceName: string;
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
  discoveredAt: string;
}

export interface IntentHistoryEntry {
  id: string;
  monitorId: string;
  intent: string;
  source: string;
  createdAt: string;
}

export interface Monitor {
  id: string;
  name: string;
  intent: string;
  sourceIds: string[];
  enabled: boolean;
  /** Optional user-defined group, e.g. 论文 / 事故 / 资讯. */
  group?: string;
  createdAt: string;
  /** How much of a high-volume stream to process, and how often. */
  volume: VolumePolicy;
  /**
   * Optional hard cap on a single summary, derived from what the user asked
   * for. There is no product-wide default: the intent decides.
   */
  maxSummaryChars?: number;
  /** Tools the worker may ask the Tool Gateway to run. Defaults to read-only tools. */
  tools?: string[];
  /** Where results are delivered, and whether a human must approve first. */
  output?: MonitorOutput;
  /** Items buffered until the next rate-limited batch. */
  pending?: PendingItem[];
  lastBatchAt?: string;
  /** A rejected batch retries sooner than the full interval; this overrides it. */
  retryAt?: string;
}

export interface MonitorOutput {
  channel: "local" | "webhook";
  /** Target URL for the webhook channel. */
  webhookUrl?: string;
  /** `approval` parks each message in the outbox until a human approves it. */
  notify: "always" | "approval";
}

export type TaskStatus = "queued" | "running" | "waiting_user" | "done" | "cancelled" | "failed";

export interface Task {
  id: string;
  monitorId?: string;
  /** The batch this item was picked in; one batch = one visible session. */
  sessionId?: string;
  sourceId: string;
  sourceName: string;
  eventId?: string;
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
  /**
   * What the user asked for, when there is no Monitor. A one-off task carries
   * its own instruction; a scheduled task carries the instruction that fired it.
   */
  instruction?: string;
  status: TaskStatus;
  summary?: string;
  error?: string;
  cancelReason?: string;
  /** Higher runs first; user-requested foreground work uses 10. */
  priority?: number;
  attempts?: number;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  runId?: string;
  demo?: boolean;
  bookmarked?: boolean;
  bookmarkedAt?: string;
  bookmarkRank?: number;
}

export type EventStatus = "new" | "routed" | "ignored";

export interface EventRecord {
  id: string;
  sourceId: string;
  dedupeKey: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
  receivedAt: string;
  status: EventStatus;
  routedCount: number;
}

export type TimerKind = "source_poll" | "followup";

export interface TimerRecord {
  id: string;
  kind: TimerKind;
  /** Stable unique key, e.g. `source:<sourceId>`. */
  key: string;
  fireAt: string;
  intervalMs?: number;
  jitterMs: number;
  payload?: Record<string, unknown>;
  status: "active" | "done" | "cancelled";
  createdAt: string;
  lastFiredAt?: string;
  firedCount: number;
  missedCount: number;
}

export type RunStatus = "started" | "completed" | "failed" | "timeout";

export interface RunRecord {
  id: string;
  taskId: string;
  status: RunStatus;
  provider?: string;
  model?: string;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  error?: string;
  /** JSON file with the exact prompt, model output and tool calls for this run. */
  tracePath?: string;
  startedAt: string;
  endedAt?: string;
}

/**
 * One analysis batch. A monitor that picks three papers in one observation
 * produces one session with three items, so the result list reads as a report
 * instead of three unrelated cards.
 */
export interface Session {
  id: string;
  monitorId?: string;
  title: string;
  status: "running" | "done" | "partial";
  taskIds: string[];
  itemCount: number;
  doneCount: number;
  cancelledCount: number;
  failedCount: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  createdAt: string;
  finishedAt?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
}

export type OutboxStatus = "draft" | "pending_approval" | "sending" | "sent" | "failed" | "rejected";

export interface OutboxRecord {
  id: string;
  taskId?: string;
  monitorId?: string;
  channel: string;
  target?: string;
  title: string;
  body: string;
  status: OutboxStatus;
  requiresApproval: boolean;
  approvedAt?: string;
  attempts: number;
  error?: string;
  createdAt: string;
  sentAt?: string;
  nextAttemptAt?: string;
}

export interface ToolCallRecord {
  id: string;
  runId?: string;
  taskId?: string;
  monitorId?: string;
  name: string;
  args?: string;
  status: "ok" | "error" | "denied";
  error?: string;
  outputChars: number;
  durationMs: number;
  createdAt: string;
}

export type ChatToolStatus = "running" | "done" | "error";

export interface ChatToolTrace {
  id: string;
  name: string;
  status: ChatToolStatus;
  input?: string;
  output?: string;
  durationMs?: number;
}

export interface ChatContext {
  at: string;
  sinceLastTurnMs?: number;
  monitors: string[];
  sources: string[];
  memoryFiles: string[];
}

export interface ChatMessage {
  id: string;
  sessionId?: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
  /** Streamed reasoning, when the provider exposes it. */
  thinking?: string;
  /** Tool calls made while producing this message. */
  tools?: ChatToolTrace[];
  /** Model usage for this turn; used by the composer stats and cost display. */
  usage?: ChatUsage;
  /** What was injected into the model before this turn (time + task/source/memory list). */
  context?: ChatContext;
}

export interface AppSettings {
  provider: string;
  model: string;
  demoMode: boolean;
  /** Master switch: a paused Heron claims no background work. */
  paused: boolean;
  /** Local quiet window, "HH:MM". Empty strings mean "no quiet hours". */
  quietStart: string;
  quietEnd: string;
  /** 0 disables the ceiling. Checked against today's spend before dispatch. */
  dailyCostCapUsd: number;
}

/**
 * Something the user asked Heron to do on a schedule, outside any Monitor.
 * `timeOfDay` is local wall-clock time; the next occurrence is precomputed in
 * `nextAt` so the tick never has to reason about time zones.
 */
export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekly";

export interface Schedule {
  id: string;
  instruction: string;
  /** "HH:MM" in local time. */
  timeOfDay: string;
  frequency: ScheduleFrequency;
  /** 0 = Sunday … 6 = Saturday; only for `weekly`. */
  weekday?: number;
  enabled: boolean;
  nextAt: string;
  lastRunAt?: string;
  createdAt: string;
}

/** API-facing snapshot assembled from the database on every request. */
export interface AppState {
  version: 2;
  sources: Source[];
  monitors: Monitor[];
  tasks: Task[];
  sessions: Session[];
  chatSessions: ChatSession[];
  chat: ChatMessage[];
  schedules: Schedule[];
  settings: AppSettings;
}

export interface AppConfig {
  /** Legacy single-key field; new code uses keys[provider]. */
  apiKey?: string;
  keys?: Record<string, string>;
  provider?: string;
  model?: string;
  demoMode?: boolean;
}

export interface SourceItem {
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
}

export interface RunBudgetLimits {
  maxSteps: number;
  maxCostUsd: number;
  maxRuntimeMs: number;
}

export interface WorkerPayload {
  task: Task;
  monitor?: Monitor;
  source: Source;
  provider: string;
  model: string;
  demoMode: boolean;
  systemPrompt: string;
  userMessage: string;
  budget: RunBudgetLimits;
  /** Tools the worker may request from the Tool Gateway; empty means none. */
  allowedTools: string[];
  /** Optional summary cap derived from the monitor's intent; undefined = no cap. */
  maxSummaryChars?: number;
  /** Identity used in the on-disk trace written after the run. */
  runId?: string;
}

export interface TraceToolCall {
  name: string;
  args?: string;
  result?: string;
  isError?: boolean;
  durationMs?: number;
}

export interface TraceMessage {
  role: string;
  text?: string;
  thinking?: string;
  toolCalls?: TraceToolCall[];
  usage?: { inputTokens: number; outputTokens: number };
}

/** Everything needed to debug one run after the fact. Written to data/traces/. */
export interface RunTrace {
  runId?: string;
  taskId?: string;
  monitorId?: string;
  provider?: string;
  model?: string;
  startedAt: string;
  endedAt?: string;
  systemPrompt: string;
  userMessage: string;
  messages: TraceMessage[];
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
  result?: { status: string; summary?: string; reason?: string; error?: string };
}

export interface ToolRequest {
  type: "tool_request";
  requestId: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResponse {
  type: "tool_response";
  requestId: string;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface WorkerResult {
  status: "done" | "cancelled" | "failed";
  summary?: string;
  reason?: string;
  error?: string;
  demo?: boolean;
  steps?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  trace?: RunTrace;
}

export interface SystemStatus {
  version: string;
  uptimeSec: number;
  queue: { queued: number; running: number; failedLastHour: number };
  timers: { active: number; nextFireAt?: string; nextFireKey?: string };
  outbox: { draft: number; pendingApproval: number; sentLastHour: number };
  events: { total: number; pending: number };
  runs: { lastHour: number; costLastHourUsd: number };
  toolCalls: { lastHour: number; deniedLastHour: number };
  db: { path: string; sizeBytes: number; schemaVersion: number };
  backup: { dir: string; lastAt?: string };
  supervisor: { running: boolean; pid?: number };
  leases: Array<{ taskId: string; owner: string; expiresAt: string }>;
}
