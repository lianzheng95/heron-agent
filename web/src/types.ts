import type { OfficeAppId } from "./apps/office/types";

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
  | "ashare"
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
  | "rail12306"
  | "flight_hotel"
  | "meituan"
  | "dianping"
  | "jd"
  | "taobao"
  | "boss"
  | "maimai"
  | "jobs_feed"
  | "manual";
export type TaskStatus = "queued" | "running" | "waiting_user" | "done" | "cancelled" | "failed";

/** A detected release, as returned by the global `/api/updates` endpoint. */
export interface UpdateRelease {
  version: string;
  name: string;
  notes: string;
  releaseUrl: string;
  downloadUrl?: string;
  sha256?: string;
  publishedAt?: string;
  minSupportedVersion?: string;
  mandatory?: boolean;
  assetName?: string;
  assetSize?: number;
}

export interface UpdateSnapshot {
  currentVersion: string;
  latest?: UpdateRelease;
  available: boolean;
  compatible: boolean;
  checkedAt?: string;
  checkedBy?: "startup" | "daily" | "manual";
  error?: string;
  /** The repository has no published release yet (not an error). */
  noRelease: boolean;
  feedUrl: string;
  dailyAt: string;
  nextCheckAt?: string;
  lastNotifiedVersion?: string;
  requiresManualInstall: boolean;
  serviceStartedAt: string;
  /** The check triggered by this app launch has finished. */
  startupCheckDone: boolean;
}

export type ShoppingPlatform = "jd" | "taobao";

export interface ShoppingSessionStatus {
  platform: ShoppingPlatform;
  platformLabel: string;
  connected: boolean;
  accountHint?: string;
  verifiedAt?: string;
  lastCheckAt?: string;
  loginInProgress: boolean;
  cookieConfigured: boolean;
  browserAvailable: boolean;
  profileDir?: string;
}

export interface ShoppingSessionsMap {
  jd: ShoppingSessionStatus;
  taobao: ShoppingSessionStatus;
}

export interface Source {
  id: string;
  name: string;
  type: SourceType;
  config: {
    query?: string;
    url?: string;
    path?: string;
    maxItems?: number;
    secret?: string;
    watch?: boolean;
    mode?: string;
    productUrl?: string;
    shopName?: string;
    keyword?: string;
    skuId?: string;
    itemId?: string;
    quantity?: number;
    pollSeconds?: number;
    autoAddToCart?: boolean;
    rushCheckCount?: number;
    lastRushCheckAt?: string;
    lastRushStockState?: string;
    lastRushTitle?: string;
    lastRushPrice?: number;
    lastRushDetail?: string;
    rushSessionConnected?: boolean;
    rushEverConnected?: boolean;
    [key: string]: unknown;
  };
  endpoint?: string;
  lastChecked?: string;
  lastError?: string;
  health?: "ok" | "degraded" | "paused";
  nextPollAt?: string;
  seen?: string[];
}

export type VolumeMode = "continuous" | "immediate" | "rate_limited";

export interface VolumePolicy {
  mode: VolumeMode;
  minIntervalMinutes: number;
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

export type MonitorOriginType = "chat" | "manual" | "onboarding" | "import" | "clone" | "template";
export type TaskTriggerKind = "monitor" | "inbox_route" | "chat_oneoff" | "schedule" | "manual";

export type MonitorOutputChannel =
  | "local"
  | "webhook"
  | "feishu"
  | "dingtalk_app"
  | "wecom_app"
  | "telegram"
  | "slack_app"
  | string;

export interface MonitorOutput {
  channel: MonitorOutputChannel;
  webhookUrl?: string;
  chatId?: string;
  target?: string;
  notify: "always" | "approval";
}

export interface Monitor {
  id: string;
  name: string;
  intent: string;
  sourceIds: string[];
  enabled: boolean;
  group?: string;
  workspaceDir?: string;
  originType?: MonitorOriginType;
  originChatSessionId?: string;
  originChatMessageId?: string;
  provenanceTags?: string[];
  createdAt: string;
  volume: VolumePolicy;
  maxSummaryChars?: number;
  tools?: string[];
  output?: MonitorOutput;
  pending?: PendingItem[];
  lastBatchAt?: string;
  retryAt?: string;
}

export interface Task {
  id: string;
  monitorId?: string;
  sessionId?: string;
  sourceId: string;
  sourceName: string;
  eventId?: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  provenanceTags?: string[];
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
  instruction?: string;
  status: TaskStatus;
  summary?: string;
  error?: string;
  cancelReason?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  runId?: string;
  demo?: boolean;
  workspaceDir?: string;
  bookmarked?: boolean;
  bookmarkedAt?: string;
  bookmarkRank?: number;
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
  apiConnectionId?: string;
  apiConnectionName?: string;
  provider?: string;
  model?: string;
}

export interface ChatEntityRef {
  kind: "task" | "monitor" | "schedule" | "source" | "session" | "workbench" | "file";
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

export interface ChatSession {
  id: string;
  title: string;
  pinned: boolean;
  workspaceDir?: string;
  automationId?: string;
  workbenchId?: string;
  apiConnectionId?: string;
  parentSessionId?: string;
  forkedFromMessageId?: string;
  forkedFromTitle?: string;
  forkedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  sessionId?: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
  thinking?: string;
  tools?: ChatToolTrace[];
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
  context?: ChatContext;
  references?: ChatEntityRef[];
  taskCard?: ChatTaskCard;
  /** A periodic profile question attached to this turn ("定时询问"). */
  probe?: ProfileProbeQuestion;
  bookmarked?: boolean;
  bookmarkedAt?: string;
}

export interface BookmarkedChatMessage extends ChatMessage {
  sessionTitle: string;
}

/** One analysis batch: the unit the result list groups by. */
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

export interface AppState {
  version: 2;
  sources: Source[];
  monitors: Monitor[];
  tasks: Task[];
  sessions: Session[];
  chatSessions: ChatSession[];
  chat: ChatMessage[];
  schedules: Schedule[];
}

export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekly";

export interface Schedule {
  id: string;
  name?: string;
  group?: string;
  instruction: string;
  timeOfDay: string;
  frequency: ScheduleFrequency;
  weekday?: number;
  enabled: boolean;
  nextAt: string;
  lastRunAt?: string;
  workspaceDir?: string;
  tools?: string[];
  output?: MonitorOutput;
  originType?: "chat" | "manual";
  originChatSessionId?: string;
  provenanceTags?: string[];
  createdAt: string;
}

export interface AutomationItem {
  id: string;
  kind: "monitor" | "schedule";
  name: string;
  group?: string;
  enabled: boolean;
  workspaceDir?: string;
  summary: string;
  intent?: string;
  sourceIds?: string[];
  volume?: VolumePolicy;
  maxSummaryChars?: number;
  timeOfDay?: string;
  frequency?: ScheduleFrequency;
  weekday?: number;
  nextAt?: string;
  lastRunAt?: string;
  tools?: string[];
  output?: MonitorOutput;
  originType?: string;
  originChatSessionId?: string;
  provenanceTags?: string[];
  createdAt: string;
}

export interface FeishuStatus {
  configured: boolean;
  appId?: string;
  hasSecret: boolean;
  defaultChatId?: string;
  watching: boolean;
  transport: "ws" | "poll" | "off";
  mode: "auto" | "ws" | "poll";
  connected: boolean;
  lastPollAt?: string;
  lastEventAt?: string;
  lastError?: string;
  chats: number;
}

export interface FeishuChatSummary {
  chatId: string;
  name: string;
  description?: string;
}

export interface IdentityBinding {
  kind: "feishu" | "email" | "wecom" | "slack";
  id: string;
  label?: string;
  displayName?: string;
  verified: boolean;
  method?: "claim" | "code";
  at: string;
}

export interface OwnerProfile {
  name?: string;
  feishuOpenId?: string;
  aliases?: string[];
  timezone?: string;
  bindings?: IdentityBinding[];
  onboardedAt?: string;
}

export interface AccountRecord {
  userId: string;
  username: string;
  createdAt: string;
}

export interface CustomProviderConfig {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
  hasKey?: boolean;
  models: string[];
}

/** One registered model API in the multi-API switcher (never includes the raw key). */
export interface ApiConnectionView {
  id: string;
  name: string;
  provider: string;
  providerLabel: string;
  model: string;
  hasKey: boolean;
  maskedKey?: string;
  active: boolean;
}

export interface PublicSettings {
  hasKey: boolean;
  demoMode?: boolean;
  provider: string;
  providerLabel: string;
  model: string;
  apiConnections?: ApiConnectionView[];
  activeConnectionId?: string;
  backgroundConnectionId?: string;
  backgroundProvider?: string;
  backgroundModel?: string;
  ollamaBaseUrl?: string;
  customProviders?: CustomProviderConfig[];
  defaultWorkspace?: string;
  recentWorkspaces?: string[];
  watchedDirs?: string[];
  localFilePerceptionEnabled?: boolean;
  models: string[];
  providers: Array<{
    id: string;
    label: string;
    models: string[];
    baseUrl?: string;
    keyless?: boolean;
    allowCustomModel?: boolean;
    isCustom?: boolean;
    hasKey?: boolean;
  }>;
  paused?: boolean;
  quietStart?: string;
  quietEnd?: string;
  dailyCostCapUsd?: number;
  briefingDailyEnabled?: boolean;
  briefingDailyTime?: string;
  briefingWeeklyEnabled?: boolean;
  briefingWeeklyDay?: number;
  briefingWeeklyTime?: string;
  feishu?: FeishuStatus;
  owner?: OwnerProfile;
  account?: AccountRecord;
  pendingVerify?: { code: string; createdAt: string; expiresAt: string } | null;
  recentSender?: { openId?: string; name?: string; at?: string };
  /** Periodic profile questions ("定时询问") master switch and counters. */
  profileProbe?: ProfileProbeStatus;
  /** Sanitized excerpts from USER.md used for personalized home tips. */
  profileHints?: Array<{ dimension: string; text: string }>;
  /** Recent user actions from HistoryJournal used for personalized home tips. */
  recentActivities?: Array<{ kind: string; title: string }>;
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

export type OutboxStatus = "draft" | "pending_approval" | "sending" | "sent" | "failed" | "rejected";

export interface OutboxMessage {
  id: string;
  taskId?: string;
  monitorId?: string;
  channel: string;
  target?: string;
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
  readAt?: string;
}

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
  receivedAt: string;
  status: "new" | "routed" | "ignored";
  routedCount: number;
  routedTasks?: EventRoutedTask[];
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

export interface RelatedTask {
  id: string;
  title: string;
  status: TaskStatus;
  summary?: string;
  finishedAt?: string;
  reason: "same_item" | "same_topic";
  score: number;
}

export interface DigestItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  skipReason?: string;
  monitorId?: string;
  monitor?: string;
  source: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
  bookmarked?: boolean;
  finishedAt?: string;
  url: string;
}

export interface Digest {
  date: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  bookmarked?: number;
  monitorCount: number;
  activityCount?: number;
  activities?: ActivityEntry[];
  allActivities?: ActivityEntry[];
  activityBreakdown?: ActivityKindCount[];
  items: DigestItem[];
  markdown: string;
}

export interface WeeklyItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  bookmarked: boolean;
  finishedAt?: string;
  monitorId?: string;
  monitor?: string;
  sourceName?: string;
  url?: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
}

export interface WeeklyReport {
  start: string;
  end: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  activityCount?: number;
  activities?: ActivityEntry[];
  activityBreakdown?: ActivityKindCount[];
  costUsd?: number;
  groups: Array<{
    monitorId?: string;
    name: string;
    done: number;
    cancelled: number;
    bookmarked: number;
    items: WeeklyItem[];
  }>;
  sources: Array<{ label: string; done: number; cancelled: number }>;
  daily?: Array<{ date: string; label: string; done: number; cancelled: number }>;
  trend: string;
  series: Array<{ start: string; end: string; label: string; done: number; cancelled: number }>;
  markdown: string;
  json: string;
}

export interface SearchMessage {
  id: string;
  sessionId: string;
  sessionTitle: string;
  role: string;
  text: string;
  createdAt: string;
}

/**
 * 顶栏全局搜索命中的办公套件条目（Batch 12 / v0.27.0）。
 *
 * 服务端只回传渲染结果行与跳转所需的最小投影（`app` + `id` 打开对应编辑器）；
 * 旧版本服务端没有该字段，所以 `SearchResults.office` 是可选的。
 */
export interface SearchOfficeHit {
  app: OfficeAppId;
  id: string;
  title: string;
  icon?: string;
  preview?: string;
  snippet?: string;
  updatedAt: string;
  starred?: boolean;
  trashed?: boolean;
}

export interface SearchResults {
  query: string;
  tasks: Task[];
  events: EventRecord[];
  messages: SearchMessage[];
  /** 办公套件命中（可选：兼容尚未升级的服务端）。 */
  office?: SearchOfficeHit[];
}

export interface SourceHealth {
  id: string;
  name: string;
  type: string;
  lastCheckedAt?: string;
  lastError?: string;
  consecutiveFailures: number;
  eventsTotal: number;
  eventsRecent: number;
  tasksTotal: number;
  lastTaskAt?: string;
}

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

export interface MonitorTemplate {
  id: string;
  title: string;
  description: string;
  tags: string[];
  source: { type: string; name: string };
}

export interface ArchiveFile {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface MemoryEntry {
  dimension: string;
  line: number;
  text: string;
}

export interface MemoryDimension {
  id: string;
  title: string;
  hint: string;
}

export interface MemoryDoc {
  root: string;
  raw: string;
  dimensions: MemoryDimension[];
  entries: MemoryEntry[];
}

export interface RunRecord {
  id: string;
  taskId: string;
  status: string;
  provider?: string;
  model?: string;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  error?: string;
  tracePath?: string;
  startedAt: string;
  endedAt?: string;
}

export interface Bootstrap {
  state: AppState;
  settings: PublicSettings;
  system?: SystemStatus;
  server: {
    pollIntervalMs: number;
    workerTickMs: number;
    version: string;
    webhookBaseUrl: string;
    leaseTtlMs?: number;
    maxAttempts?: number;
    budget?: { maxSteps: number; maxCostUsd: number; maxRuntimeMs: number };
  };
}

// ------------------------------------------------------------------- plugins

/**
 * A plugin is one user-facing capability: a source, a channel, a set of tools,
 * or an always-on loop. The plugin manager renders one card per plugin from the
 * manifest the server exposes in GET /api/plugins.
 */
export type PluginCategory = "source" | "channel" | "capability" | "always-on" | "core";

export type PluginFieldType =
  | "text"
  | "password"
  | "url"
  | "path"
  | "number"
  | "boolean"
  | "select"
  | "textarea"
  | "string-list";

/** One editable configuration field of a plugin. */
export interface PluginField {
  key: string;
  label: string;
  type: PluginFieldType;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  /** Secret values are never returned by the API; the UI only says “已保存”. */
  secret?: boolean;
  options?: Array<{ value: string; label: string }>;
  default?: string | number | boolean;
  min?: number;
  max?: number;
}

/** A field plus the current value resolved from the user's saved config. */
export interface PluginViewField extends PluginField {
  hasValue: boolean;
  value?: string | number | boolean | string[];
}

export type PluginToolRisk = "read" | "write" | "external" | "dangerous";

/** One tool a plugin exposes, with the per-tool permission switch. */
export interface PluginToolView {
  name: string;
  label: string;
  description: string;
  risk: PluginToolRisk;
  enabled: boolean;
}

/** A plugin that can own source instances (RSS, calendar, Feishu events, …). */
export interface PluginSourceView {
  types: SourceType[];
  label: string;
  description: string;
  observe: "poll" | "push" | "none";
  /** Fields a new source instance of this plugin needs. */
  sourceFields: PluginField[];
  /** How many configured source instances use this plugin. */
  sourceCount: number;
}

/** What GET /api/plugins returns for one plugin. */
export interface PluginView {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: PluginCategory;
  version: string;
  value?: string;
  setupHint?: string;
  defaultEnabled: boolean;
  /** Core plugins cannot be disabled — the agent would stop working. */
  locked: boolean;
  dynamic?: boolean;
  filePath?: string;
  enabled: boolean;
  /** True when every required field has a value. */
  configured: boolean;
  /** True when this plugin exposes a connection test action. */
  canTest?: boolean;
  missingFields: string[];
  status: "ready" | "needs_setup" | "disabled";
  fields: PluginViewField[];
  source?: PluginSourceView;
  tools: PluginToolView[];
  /** Free-form runtime status supplied by the owning service (e.g. Feishu transport). */
  runtime?: Record<string, unknown>;
}

export interface PluginTestResult {
  ok: boolean;
  message: string;
  detail?: Record<string, unknown>;
}

/** Result of adding one source instance from a plugin card. */
export interface PluginSourceResult {
  source: Source;
  /** Callback URL for push plugins; the user copies it into the other app. */
  endpoint?: string;
}

/** Body of PATCH /api/plugins/:id. All three parts are optional. */
export interface PluginPatch {
  enabled?: boolean;
  config?: Record<string, unknown>;
  clearSecrets?: string[];
  tools?: Record<string, boolean>;
}

// ------------------------------------------------------------- profile probe

export type ProfileProbeDimension = "identity" | "goals" | "interests" | "output" | "boundaries";

export type ProfileProbeAction = "answer" | "skip" | "dismiss";

export interface ProfileProbeOption {
  id: string;
  label: string;
}

/**
 * One multiple-choice profile question attached to an assistant turn. Skipping
 * is always available and therefore never one of the options.
 */
export interface ProfileProbeQuestion {
  id: string;
  prompt: string;
  /** Exactly three options. */
  options: ProfileProbeOption[];
  /** Which profile dimension the answer will be written to. */
  dimension: ProfileProbeDimension;
  /** True the first time a probe ever appears, so the UI explains itself. */
  notice?: boolean;
  askedAt: string;
}

export interface ProfileProbeStatus {
  enabled: boolean;
  /** Ask one question every K user turns. */
  everyK: number;
  /** False when there is no model configured, so questions cannot be generated. */
  askable: boolean;
  noticeSeen: boolean;
  disabledReason?: string;
  answered: number;
  skipped: number;
  dismissed: number;
  lastAskedAt?: string;
}

export interface ProfileProbeAnswerResult {
  profileProbe: ProfileProbeStatus;
  /** The profile line the answer produced; absent for skip/dismiss. */
  entry?: { dimension: string; text: string };
}

// ---------------------------------------------------------------- evolution

export type EvolutionProposalStatus = "pending" | "approved" | "rejected" | "conflict" | "superseded" | "failed";

export type EvolutionRisk = "low" | "medium" | "high";

/** Where the idea came from: a paper, a blog post, an issue, … */
export interface EvolutionSource {
  title: string;
  url: string;
  method: string;
}

export interface EvolutionTests {
  ok: boolean;
  typecheck: boolean;
  passed: number;
  failed: number;
  log: string;
}

/** One self-improvement proposal produced in an isolated git worktree. */
export interface EvolutionProposal {
  id: string;
  title: string;
  summary: string;
  rationale: string;
  status: EvolutionProposalStatus;
  createdAt: string;
  updatedAt: string;
  source: EvolutionSource;
  branch: string;
  baseCommit: string;
  commit?: string;
  files: string[];
  tests: EvolutionTests;
  diff: string;
  risk: EvolutionRisk;
  conflicts?: string[];
}

/** State of the always-on self-evolution loop. */
export interface EvolutionStatus {
  enabled: boolean;
  running: boolean;
  lastRunAt?: string;
  lastError?: string;
  nextRunAt?: string;
  explorationsToday: number;
  pending: number;
  repo: string;
  branch?: string;
}

export interface RadarPaperItem {
  id: string;
  title: string;
  url: string;
  origin: "arxiv" | "hf_daily" | "web";
  abstract: string;
  publishedAt?: string;
  discoveredAt: string;
  fitScore: number;
  targetModule: string;
  explored?: boolean;
}

export interface EvolutionBuildStatus {
  state: "idle" | "running" | "succeeded" | "failed";
  mode?: "web" | "desktop";
  startedAt?: string;
  finishedAt?: string;
  log: string;
  outputPath?: string;
  error?: string;
}

export interface EvolutionCommitRecord {
  id: string;
  proposalId?: string;
  commitSha: string;
  title: string;
  summary: string;
  files: string[];
  revertedAt?: string;
  revertSha?: string;
  createdAt: string;
}

export interface EvolutionSnapshot {
  status: EvolutionStatus;
  proposals: EvolutionProposal[];
  radar?: RadarPaperItem[];
  commits?: EvolutionCommitRecord[];
  build?: EvolutionBuildStatus;
}

export interface EvolutionApprovalResult {
  proposal: EvolutionProposal;
  /** Whether the diff landed; false means the proposal is now a conflict. */
  applied: boolean;
  commitSha?: string;
  conflicts?: string[];
}

export interface EvolutionMergeResult {
  applied: string[];
  conflicts: Array<{ id: string; conflicts: string[] }>;
}

// ------------------------------------------------ internal personal evolution

export interface CustomSkill {
  id: string;
  name: string;
  icon: string;
  description: string;
  prompt: string;
  triggerHint?: string;
  enabled: boolean;
  origin: "manual" | "synthesized";
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentPlaybook {
  id: string;
  pluginId: string;
  toolName?: string;
  title: string;
  rule: string;
  failurePattern?: string;
  enabled: boolean;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface IntentBacktestSummary {
  sampleSize: number;
  beforePass: number;
  beforeSkip: number;
  afterPass: number;
  afterSkip: number;
  bookmarkedRetained: number;
  bookmarkedTotal: number;
  sampleDiffs: Array<{
    title: string;
    before: "pass" | "skip";
    after: "pass" | "skip";
    bookmarked?: boolean;
    reason?: string;
  }>;
}

export type InternalProposalKind =
  | "skill"
  | "automation"
  | "playbook"
  | "intent_tuning"
  | "dynamic_plugin";

export type InternalProposalStatus = "pending" | "approved" | "rejected" | "rolled_back";

export interface InternalEvolutionProposal {
  id: string;
  kind: InternalProposalKind;
  title: string;
  summary: string;
  rationale: string;
  evidence: string[];
  payload: Record<string, unknown>;
  backtest?: IntentBacktestSummary;
  status: InternalProposalStatus;
  appliedTargetId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalTelemetrySummary {
  totalTasks: number;
  doneTasks: number;
  skippedTasks: number;
  failedTasks: number;
  bookmarkedTasks: number;
  totalChatMessages: number;
  failedToolCalls: number;
  activeSkillsCount: number;
  activePlaybooksCount: number;
  dynamicPluginsCount: number;
  memoryActiveCount: number;
  highNoiseMonitors: Array<{
    id: string;
    name: string;
    total: number;
    skipped: number;
    skipRate: number;
    bookmarked: number;
  }>;
  topFailedTools: Array<{
    name: string;
    pluginId: string;
    failures: number;
    sampleError?: string;
  }>;
}

export interface PersonalEvolutionSnapshot {
  telemetry: PersonalTelemetrySummary;
  proposals: InternalEvolutionProposal[];
  skills: CustomSkill[];
  playbooks: AgentPlaybook[];
  dynamicPlugins: Array<{
    id: string;
    name: string;
    description: string;
    enabled: boolean;
    filePath?: string;
    tools: string[];
  }>;
}

// --------------------------------------------------- workspaces & profiles

export interface DirectoryBrowseEntry {
  name: string;
  path: string;
}

export interface DirectoryBrowseResult {
  current: string;
  parent?: string | null;
  roots: Array<{ label: string; path: string }>;
  entries: DirectoryBrowseEntry[];
}

export interface WorkspacesResponse {
  defaultWorkspace: string;
  recentWorkspaces: string[];
  browse?: DirectoryBrowseResult;
}

export interface UserProfileSummary {
  username: string;
  createdAt: string;
  lastActiveAt: string;
}

export interface ControlPlaneEvent {
  type:
    | "task"
    | "monitor"
    | "schedule"
    | "source"
    | "outbox"
    | "notification"
    | "chat"
    | "evolution"
    | "activity_updated"
    | "pet_updated"
    | "system_updated"
    | "settings"
    | "ping";
  action?: string;
  id?: string;
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
  at: string;
}

// -------------------------------------------- Personal Activity & Companion Pet

export type ActivityKind =
  | "office_doc"
  | "office_sheet"
  | "office_slide"
  | "workbench"
  | "automation"
  | "bookmark"
  | "memory"
  | "plugin"
  | "feishu_doc"
  | "feishu_chat"
  | "workspace_fs"
  | "git_commit"
  | "task_done"
  | "chat_note"
  | "manual_note";

export interface ActivityKindCount {
  kind: ActivityKind;
  label: string;
  count: number;
}

export interface ActivityEntry {
  id: string;
  kind: ActivityKind;
  source: string;
  title: string;
  summary?: string;
  targetRef?: string;
  url?: string;
  occurredAt: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Situational desktop-pet actions.
 *
 * `coding` and `writing` keep the legacy offline CSS/SVG scene props (monitor +
 * keyboard / paper + pen) around the static sprite, while every action is also
 * mapped onto a generated animation scene (see
 * `assets/pet/animations/manifest.json`). `booking` is a running-task scene and
 * `thinking` / `replying` are transient chat states pushed by the server.
 *
 * The `search` … `night_watch` group is the 50-scene video expansion: the server
 * maps agent activity onto these actions and the renderer maps each action back
 * onto its same-named WebM scene (falling back to `idle` / `working` while a
 * scene is still being generated).
 */
export type PetAction =
  | "idle"
  | "greeting"
  | "working"
  | "coding"
  | "writing"
  | "celebrate"
  | "care"
  | "observing"
  | "sleeping"
  | "booking"
  | "thinking"
  | "replying"
  | "search"
  | "write_doc"
  | "code"
  | "read_mail"
  | "monitor"
  | "schedule_wait"
  | "task_failed"
  | "need_approval"
  | "retry"
  | "memory"
  | "evolve"
  | "multitask"
  | "night_watch";

export interface PetState {
  name: string;
  avatarMode: "default" | "custom";
  hasCustomAvatar: boolean;
  customAvatarUrl: string | null;
  defaultSprites: Record<PetAction, string>;
  action: PetAction;
  moodLabel: string;
  bubbleText: string;
  ownerName: string;
  todayStats: {
    doneToday: number;
    running: number;
    activitiesToday: number;
    latestActivityTitle?: string;
  };
}

export interface PetAnimationSceneRecord {
  id: string;
  no: number;
  name: string;
  category: string;
  usageScenario: string;
  oneLine: string;
  motionPrompt: string;
  seconds: number;
  loop: boolean;
  defaultWebm?: string;
  customVideoUrl?: string;
}

export interface PetAnimationJobState {
  status: "idle" | "running" | "succeeded" | "failed";
  providerId?: string;
  model?: string;
  total: number;
  completed: number;
  failed: number;
  currentSceneId?: string;
  currentSceneName?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  completedScenes: string[];
}

export interface PetAnimationsSnapshot {
  scenes: PetAnimationSceneRecord[];
  job: PetAnimationJobState;
  videoApi: {
    configured: boolean;
    providerId?: string;
    providerLabel?: string;
    recommendedProviderId: string;
  };
}

/** Task progress checkpoint (resume-after-disconnect); never includes the transcript. */
export type TaskCheckpointStatus = "running" | "interrupted" | "done" | "failed" | "cancelled";

export interface TaskCheckpointView {
  taskId: string;
  runId?: string;
  attempt: number;
  status: TaskCheckpointStatus;
  steps: number;
  lastTool?: string;
  lastToolAt?: string;
  startedAt: string;
  updatedAt: string;
  resumedFrom?: { runId?: string; attempt: number; steps: number; at: string };
  error?: string;
}

export interface ActiveTaskCheckpoint extends TaskCheckpointView {
  title: string;
  taskStatus: TaskStatus;
  monitorId?: string;
  scheduleId?: string;
}
