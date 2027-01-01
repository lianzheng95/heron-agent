// Historical source rows remain on disk. Only supported types are visible to new tasks.
const sourceTypes = [
  "arxiv",
  "rss",
  "webhook",
  "feishu",
  "slack",
  "email",
  "wecom",
  "dingtalk",
  "ruliu",
  "calendar",
  "wechat",
  "alipay",
  "github",
  "hackernews",
  "huggingface",
  "obsidian",
  "mail_archive",
  "weather",
  "v2ex",
  "finance_fx",
  "ashare",
  "amap",
  "dingtalk_app",
  "npm_pypi",
  "uptime",
  "podcast",
  "scholar_feeds",
  "personal_finance",
  "apple_health",
  "steam",
  "webpage_diff",
  "digest",
  "demo",
  "rail12306",
  "flight_hotel",
  "meituan",
  "dianping",
  "jd",
  "taobao",
  "boss",
  "maimai",
  "jobs_feed",
  "manual", // synthetic source for direct requests
] as const;
export type SourceType = typeof sourceTypes[number];
const supportedSources = new Set<string>(sourceTypes);
export const isSourceType = (type: string): type is SourceType => supportedSources.has(type);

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

export type MonitorOriginType = "chat" | "manual" | "onboarding" | "import" | "clone" | "template" | "evolution";
export type TaskTriggerKind = "monitor" | "inbox_route" | "chat_oneoff" | "schedule" | "manual";

export type MonitorOutputChannel =
  | "local"
  | "webhook"
  | "feishu"
  | "dingtalk_app"
  | "wecom_app";

export interface TaskConfigSnapshot {
  kind?: "monitor" | "schedule";
  name?: string;
  workspaceDir?: string;
  intent?: string;
  instruction?: string;
  volume?: VolumePolicy;
  frequency?: ScheduleFrequency;
  timeOfDay?: string;
  weekday?: number;
  sourceIds?: string[];
  sourceNames?: string[];
  tools?: string[];
  output?: MonitorOutput;
}

export interface IntentHistoryEntry {
  id: string;
  monitorId: string;
  intent: string;
  source: string;
  createdAt: string;
  snapshot?: TaskConfigSnapshot;
}

export interface Monitor {
  id: string;
  name: string;
  intent: string;
  sourceIds: string[];
  enabled: boolean;
  /** Optional user-defined group, e.g. 论文 / 事故 / 资讯. */
  group?: string;
  /** Dedicated local workspace directory bound to this automation. */
  workspaceDir?: string;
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
  channel: MonitorOutputChannel;
  /** Target URL for the webhook channel. */
  webhookUrl?: string;
  /** Target chat for the feishu channel (`oc_...`). Falls back to the default chat. */
  chatId?: string;
  /** Optional channel-specific target (chat_id / channel_id / user_id) for IM plugins. */
  target?: string;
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
  workspaceDir?: string;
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

export type RunStatus = "started" | "waiting_user" | "completed" | "failed" | "timeout";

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
  workspaceDir?: string;
  automationId?: string;
  workbenchId?: string;
  /** API connection selected for this conversation (independent across sessions). */
  apiConnectionId?: string;
  /** Set when this conversation was branched from another one. */
  parentSessionId?: string;
  forkedFromMessageId?: string;
  /** Title of the source conversation at fork time (it may be renamed later). */
  forkedFromTitle?: string;
  forkedAt?: string;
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
  readAt?: string;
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
  materialOnly?: boolean;
  monitors: string[];
  sources: string[];
  memoryFiles: string[];
  /** Per-node API connection & model metadata bound to this message turn. */
  apiConnectionId?: string;
  apiConnectionName?: string;
  provider?: string;
  model?: string;
}

export interface ChatEntityRef {
  kind: "session" | "monitor" | "schedule" | "source" | "task" | "skill";
  id: string;
  label: string;
}

export interface ChatTaskCard {
  taskId: string;
  title: string;
  status: TaskStatus;
  summary?: string;
  summaryPreview?: string;
  monitorId?: string;
  scheduleId?: string;
  sourceName?: string;
  url?: string;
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
  /** Structured @ entity references attached by the user. */
  references?: ChatEntityRef[];
  /** Completion card pushed back when a background task finishes. */
  taskCard?: ChatTaskCard;
  /**
   * A periodic profile question attached to this turn ("定时询问"). It is
   * persisted with the message so reloading the page keeps the question and the
   * user can answer later.
   */
  probe?: ProfileProbeQuestion;
  /** User-starred chat message (including task execution result messages). */
  bookmarked?: boolean;
  bookmarkedAt?: string;
}

export interface BookmarkedChatMessage extends ChatMessage {
  sessionTitle: string;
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

export interface CustomProviderConfig {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
  requiresKey?: boolean;
}

/**
 * One registered model API endpoint the user can switch between.
 *
 * Keys are deliberately NOT stored here: connection credentials live in the
 * local AppConfig (`connectionKeys`), never in SQLite or API responses.
 */
export interface ApiConnection {
  id: string;
  /** User-facing label, e.g. "DeepSeek 主号". */
  name: string;
  /** Builtin provider id, or a custom OpenAI-compatible provider id. */
  provider: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppSettings {
  provider: string;
  model: string;
  /** Multiple registered APIs; `activeConnectionId` picks the default orchestrator connection. */
  apiConnections?: ApiConnection[];
  activeConnectionId?: string;
  /** Default execution (worker) API connection; empty/undefined follows the default orchestrator model. */
  backgroundConnectionId?: string;
  /** Optional lighter/cheaper model for background workers, probes, and telemetry. */
  backgroundProvider?: string;
  backgroundModel?: string;
  customProviders?: CustomProviderConfig[];
  defaultWorkspaceDir?: string;
  recentWorkspaces?: string[];
  /** Optional extra local folders watched for zero-Feishu document/PPT/code diff perception. */
  watchedDirs?: string[];
  /** Enables OS Recent / Desktop / Documents local file & PPT change perception (default true). */
  localFilePerceptionEnabled?: boolean;
  sourceRepoPath?: string;
  demoMode: boolean;
  /** Master switch: a paused Heron claims no background work. */
  paused: boolean;
  /** Local quiet window, "HH:MM". Empty strings mean "no quiet hours". */
  quietStart: string;
  quietEnd: string;
  /** 0 disables the ceiling. Checked against today's spend before dispatch. */
  dailyCostCapUsd: number;
  /** Opt-in daily/weekly briefing tasks configured from the Tasks center. */
  briefingDailyEnabled?: boolean;
  briefingDailyTime?: string;
  briefingWeeklyEnabled?: boolean;
  briefingWeeklyDay?: number;
  briefingWeeklyTime?: string;
}

/**
 * Something the user asked Heron to do on a schedule, outside any Monitor.
 * `timeOfDay` is local wall-clock time; the next occurrence is precomputed in
 * `nextAt` so the tick never has to reason about time zones.
 */
export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekly";

export interface Schedule {
  id: string;
  name?: string;
  group?: string;
  instruction: string;
  /** "HH:MM" in local time. */
  timeOfDay: string;
  frequency: ScheduleFrequency;
  /** 0 = Sunday … 6 = Saturday; only for `weekly`. */
  weekday?: number;
  enabled: boolean;
  nextAt: string;
  lastRunAt?: string;
  tools?: string[];
  output?: MonitorOutput;
  workspaceDir?: string;
  originType?: "chat" | "manual" | "template" | "evolution";
  originChatSessionId?: string;
  provenanceTags?: string[];
  createdAt: string;
}

export interface AutomationItem {
  id: string;
  kind: "event" | "schedule";
  name: string;
  enabled: boolean;
  group?: string;
  workspaceDir?: string;
  tools?: string[];
  output?: MonitorOutput;
  createdAt: string;
  intent?: string;
  sourceIds?: string[];
  volume?: VolumePolicy;
  maxSummaryChars?: number;
  pendingCount?: number;
  lastBatchAt?: string;
  instruction?: string;
  timeOfDay?: string;
  frequency?: ScheduleFrequency;
  weekday?: number;
  nextAt?: string;
  lastRunAt?: string;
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
  /** Per-connection API keys, keyed by ApiConnection.id. */
  connectionKeys?: Record<string, string>;
  provider?: string;
  model?: string;
  backgroundConnectionId?: string;
  backgroundProvider?: string;
  backgroundModel?: string;
  customProviders?: CustomProviderConfig[];
  ollamaBaseUrl?: string;
  recentWorkspaces?: string[];
  sourceRepoPath?: string;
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
  /** The default watchdog tracks queue, model stream and gateway activity. */
  idleTimeout?: boolean;
}

export interface WorkerPayload {
  /** Parent-selected Office names withheld pending successful discovery. */
  stageOffice?:string[];
  stageSourceFiles?:boolean;
  stageWorkbookWrites?:boolean;
  /** The parent resolved an explicit alert vs. ledger-only monitor. */
  ledgerFinish?:boolean;
  archiveObservation?:{unbounded:boolean};
  observationRead?:import("./local-observation.js").ObservationRead;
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
  /** Active local workspace bound to this task. */
  workspaceDir?: string;
  /** Custom OpenAI-compatible provider metadata (secrets passed via env). */
  customProviders?: CustomProviderConfig[];
  ollamaBaseUrl?: string;
  /**
   * Resume an interrupted run from its checkpoint: the worker seeds the agent
   * with these prior messages and prompts it to continue instead of starting
   * over with `userMessage`.
   */
  resume?: WorkerResume;
}

export interface WorkerResume {
  /** Provider messages retained across Heron harness restarts. */
  messages: unknown[];
  /** Steps already completed before the interruption. */
  steps: number;
  fromRunId?: string;
  fromAttempt?: number;
}

/** Worker → parent progress snapshot, sent after every completed agent turn. */
export interface WorkerCheckpointMessage {
  type: "checkpoint";
  /** Cumulative steps, including steps from the resumed attempt. */
  steps: number;
  lastTool?: string;
  lastToolAt?: string;
  messages: unknown[];
  partialText?: string;
}

export interface WorkerToolSpec {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Owning plugin, assigned by the parent when resolving this grant. */
  pluginId?: string;
  /** Declared risk level; chat refuses dangerous tools without an explicit UI action. */
  risk?: "read" | "write" | "external" | "dangerous";
}

export interface TraceToolCall {
  id?: string;
  name: string;
  args?: string;
  result?: string;
  isError?: boolean;
  durationMs?: number;
}

export interface TraceMessage {
  stopReason?: string;
  role: string;
  text?: string;
  thinking?: string;
  toolCalls?: TraceToolCall[];
  usage?: { inputTokens: number; outputTokens: number };
}

/** Everything needed to debug one run after the fact. Written to data/traces/. */
export interface RunTrace {
  harness?: string;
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
  observationStep?:import("./local-observation.js").ObservationStep;
  officeVisible?:string[];
  sourceFiles?:string[];
  /** Parent-side projection only. Never taken from model arguments. */
  workbookWrites?:string[];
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
  outbox: { draft: number; pendingApproval: number; sentLastHour: number; unread?: number };
  events: { total: number; pending: number };
  runs: { lastHour: number; costLastHourUsd: number };
  toolCalls: { lastHour: number; deniedLastHour: number };
  db: { path: string; sizeBytes: number; schemaVersion: number };
  backup: { dir: string; lastAt?: string };
  supervisor: { running: boolean; pid?: number };
  leases: Array<{ taskId: string; owner: string; expiresAt: string }>;
}

// ------------------------------------------------ Dual-Engine Self-Evolution

export interface CustomSkill {
  id: string;
  name: string;
  summary: string;
  instructions: string;
  promptTemplate?: string;
  scenarioIds?: string[];
  tools?: string[];
  enabled: boolean;
  origin: "manual" | "evolution";
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentPlaybook {
  id: string;
  pluginId: string;
  title: string;
  symptom: string;
  guidance: string;
  enabled: boolean;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

export type InternalProposalKind =
  | "skill"
  | "automation"
  | "playbook"
  | "intent_tuning"
  | "dynamic_plugin"
  | "memory_rule";

export interface IntentBacktestSummary {
  sampleCount: number;
  beforePassCount: number;
  afterPassCount: number;
  keptBookmarked: number;
  details: Array<{
    title: string;
    bookmarked?: boolean;
    before: "pass" | "skip";
    after: "pass" | "skip";
    note?: string;
  }>;
}

export interface InternalEvolutionProposal {
  id: string;
  kind: InternalProposalKind;
  status: "pending" | "approved" | "rejected" | "rolled_back";
  title: string;
  summary: string;
  evidence: string[];
  payload: Record<string, unknown>;
  backtest?: IntentBacktestSummary;
  appliedResourceId?: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface EvolutionCommitRecord {
  id: string;
  proposalId: string;
  title: string;
  commitSha?: string;
  preMergeSha?: string;
  filesChanged: string[];
  status: "applied" | "reverted";
  createdAt: string;
  revertedAt?: string;
}
