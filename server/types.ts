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
  | "wechat"
  | "alipay"
  | "github"
  | "hackernews"
  | "huggingface"
  | "obsidian"
  | "youtube"
  | "reddit"
  | "notion"
  | "mail_archive"
  | "weather"
  | "v2ex"
  | "todoist"
  | "finance_fx"
  | "amap"
  | "imap_mail"
  | "dingtalk_app"
  | "wecom_app"
  | "telegram"
  | "slack_app"
  | "ticktick"
  | "yuque"
  | "linear"
  | "raindrop"
  | "readwise"
  | "caldav"
  | "npm_pypi"
  | "uptime"
  | "gitlab"
  | "sentry"
  | "jira"
  | "podcast"
  | "scholar_feeds"
  | "personal_finance"
  | "apple_health"
  | "steam"
  | "webpage_diff"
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
  /** Auto-created by the Feishu watcher: the app's own inbox, not a webhook source. */
  watch?: boolean;
  /** Local folder a plugin should scan (WeChat exports, Alipay bills). */
  path?: string;
  /** Free-form per-plugin source settings (e.g. WeChat archive format). */
  [key: string]: unknown;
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
  eventId?: string;
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
  discoveredAt: string;
}

export type MonitorOriginType = "chat" | "manual" | "onboarding" | "import" | "clone" | "template";
export type TaskTriggerKind = "monitor" | "inbox_route" | "chat_oneoff" | "schedule" | "manual";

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
  /** Provenance: how and from which chat session this monitor was created. */
  originType?: MonitorOriginType;
  originChatSessionId?: string;
  originChatMessageId?: string;
  provenanceTags?: string[];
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
  channel: "local" | "webhook" | "feishu";
  /** Target URL for the webhook channel. */
  webhookUrl?: string;
  /** Target chat for the feishu channel (`oc_...`). Falls back to the default chat. */
  chatId?: string;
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
  /** Provenance: what triggered this task and which chat/schedule created it. */
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  provenanceTags?: string[];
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

export interface EventRoutedTask {
  taskId: string;
  monitorId?: string;
  monitorName?: string;
  status: TaskStatus;
  finishedAt?: string;
}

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
  routedTasks?: EventRoutedTask[];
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
  /** Feishu message this delivery replies to, when the task came from one. */
  replyTo?: string;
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
  /**
   * A periodic profile question attached to this turn ("定时询问"). It is
   * persisted with the message so reloading the page keeps the question and the
   * user can answer later.
   */
  probe?: ProfileProbeQuestion;
}

/** One multiple-choice profile question generated from the current conversation. */
export interface ProfileProbeQuestion {
  id: string;
  prompt: string;
  /** Exactly three options; skipping is always available and is not one of them. */
  options: Array<{ id: string; label: string }>;
  /** Which profile dimension the answer will be written to. */
  dimension: "identity" | "goals" | "interests" | "output" | "boundaries";
  /** True the first time a probe ever appears, so the UI can explain itself. */
  notice?: boolean;
  askedAt: string;
}

export interface ProfileProbeStatus {
  enabled: boolean;
  everyK: number;
  /** False when there is no model configured, so questions cannot be generated. */
  askable: boolean;
  noticeSeen: boolean;
  disabledReason?: string;
  /** How many questions have been answered, skipped or dismissed overall. */
  answered: number;
  skipped: number;
  dismissed: number;
  lastAskedAt?: string;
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
  originType?: "chat" | "manual";
  originChatSessionId?: string;
  provenanceTags?: string[];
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
  /** Feishu / Lark self-built app. Secrets stay in config.json, never in SQLite. */
  feishu?: FeishuConfig;
  /** Per-plugin enable/config/permission state. Secrets live here, never in SQLite. */
  plugins?: Record<string, { enabled?: boolean; config?: Record<string, unknown>; tools?: Record<string, boolean> }>;
  /**
   * Who this instance serves. A personal agent needs a named owner: it writes
   * in their voice, judges relevance against their goals, and has to recognise
   * them inside group chats.
   */
  owner?: OwnerProfile;
  /** Periodic profile questions shown in chat (the "定时询问" loop). */
  profileProbe?: {
    /** Global on/off. Defaults to on; the in-chat "关闭询问" button flips it off. */
    enabled?: boolean;
    /** Ask one question every K user turns. */
    everyK?: number;
    /** Set once the explanatory notice has been shown. */
    noticeSeenAt?: string;
    /** Why it was switched off, for the settings screen. */
    disabledReason?: string;
  };
}

/**
 * One external identity that belongs to the owner, e.g. their Feishu account.
 *
 * `displayName` is the name the *app* shows ("张三"); the owner's Heron name is
 * the fallback. Resolution order is: app name → Heron name → local username.
 */
export interface IdentityBinding {
  kind: "feishu" | "email" | "wecom" | "slack";
  /** open_id for Feishu, address for email, user id for the others. */
  id: string;
  /** Human label from the app, kept for display in Settings. */
  label?: string;
  /** What this app calls the owner; wins over the Heron name inside that app. */
  displayName?: string;
  /** false = claimed (someone said "this is me"), true = proven (code round-trip). */
  verified: boolean;
  method?: "claim" | "code";
  at: string;
}

export interface OwnerProfile {
  /** The Heron-bound name: used everywhere an app has no name of its own. */
  name?: string;
  /** Other names the owner uses (nickname, English name) so the model can match them. */
  aliases?: string[];
  /** IANA zone, e.g. Asia/Shanghai. Empty = the machine's zone. */
  timezone?: string;
  /** External accounts that map to this owner. */
  bindings?: IdentityBinding[];
  /** Set once the onboarding interview has been answered or skipped. */
  onboardedAt?: string;
  /** Deprecated: the first Feishu binding, kept for reading old configs. */
  feishuOpenId?: string;
}

/** The local Heron account behind one data directory. */
export interface AccountRecord {
  /** Immutable; usernames may change, this may not. */
  userId: string;
  /** Snapshot of the directory name at creation, for display only. */
  username: string;
  createdAt: string;
}

/**
 * The Feishu connection is a first-class capability, not a per-source setting:
 * one app serves every Monitor, the always-on watcher and the tools. Chats in
 * `watchChats` narrow what the watcher reads; empty means "every chat the bot
 * is in".
 */
export interface FeishuConfig {
  appId?: string;
  appSecret?: string;
  /** Delivery target when a Monitor (or a tool) does not name one. */
  defaultChatId?: string;
  /** Restrict the watcher to these chat ids; empty = auto-discover. */
  watchChats?: string[];
  /** Watcher cadence in ms. Defaults to 15s. */
  pollMs?: number;
  /**
   * How events arrive: `auto` tries the long connection and falls back to
   * polling; `ws` requires the long connection; `poll` always polls.
   */
  mode?: "auto" | "ws" | "poll";
  /** Watch nothing, but keep the tools and delivery available. */
  watchEnabled?: boolean;
  /** Include messages the bot itself sent (default false: no feedback loop). */
  includeSelf?: boolean;
}

/** What the UI and `/api/feishu/status` may see: never the app secret. */
export interface FeishuStatus {
  configured: boolean;
  appId?: string;
  hasSecret: boolean;
  defaultChatId?: string;
  watching: boolean;
  /** Which transport is carrying events right now. */
  transport: "ws" | "poll" | "off";
  /** The configured preference, which may differ from `transport` after a fallback. */
  mode: "auto" | "ws" | "poll";
  /** True while the long connection is authenticated. */
  connected: boolean;
  lastPollAt?: string;
  lastEventAt?: string;
  lastError?: string;
  chats: number;
  pendingChats?: number;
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
  /**
   * Tool definitions to register in the worker, resolved from the owning
   * plugins. The worker never hardcodes a tool list: its context contains only
   * the capabilities its task actually has.
   */
  toolSpecs?: WorkerToolSpec[];
  /** One prompt fragment per plugin the task uses (usually just the source plugin). */
  pluginInstructions?: string[];
  /** Optional summary cap derived from the monitor's intent; undefined = no cap. */
  maxSummaryChars?: number;
  /** Identity used in the on-disk trace written after the run. */
  runId?: string;
}

export interface WorkerToolSpec {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Plugin that owns the tool, purely for trace/debug output. */
  pluginId?: string;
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
  provenance?: {
    triggerKind?: TaskTriggerKind;
    originChatSessionId?: string;
    monitorId?: string;
    monitorName?: string;
    scheduleId?: string;
    eventId?: string;
    sourceId?: string;
    sourceName?: string;
    tags?: string[];
  };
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
