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
  | "demo";
export type TaskStatus = "queued" | "running" | "waiting_user" | "done" | "cancelled" | "failed";

export interface Source {
  id: string;
  name: string;
  type: SourceType;
  config: { query?: string; url?: string; maxItems?: number; secret?: string };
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

export interface Monitor {
  id: string;
  name: string;
  intent: string;
  sourceIds: string[];
  enabled: boolean;
  group?: string;
  createdAt: string;
  volume: VolumePolicy;
  maxSummaryChars?: number;
  tools?: string[];
  output?: MonitorOutput;
  pending?: PendingItem[];
  lastBatchAt?: string;
  retryAt?: string;
}

export interface MonitorOutput {
  channel: "local" | "webhook";
  webhookUrl?: string;
  notify: "always" | "approval";
}

export interface Task {
  id: string;
  monitorId?: string;
  sessionId?: string;
  sourceId: string;
  sourceName: string;
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
  status: TaskStatus;
  summary?: string;
  error?: string;
  cancelReason?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  runId?: string;
  demo?: boolean;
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
}

export interface ChatSession {
  id: string;
  title: string;
  pinned: boolean;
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
  settings: { provider: string; model: string };
}

export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekly";

export interface Schedule {
  id: string;
  instruction: string;
  timeOfDay: string;
  frequency: ScheduleFrequency;
  weekday?: number;
  enabled: boolean;
  nextAt: string;
  lastRunAt?: string;
  createdAt: string;
}

export interface PublicSettings {
  hasKey: boolean;
  provider: string;
  providerLabel: string;
  model: string;
  demoMode: boolean;
  models: string[];
  providers: Array<{ id: string; label: string; models: string[] }>;
  paused?: boolean;
  quietStart?: string;
  quietEnd?: string;
  dailyCostCapUsd?: number;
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

export type OutboxStatus = "draft" | "pending_approval" | "sending" | "sent" | "failed" | "rejected";

export interface OutboxMessage {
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

export interface Digest {
  date: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  monitorCount: number;
  items: Array<{
    id: string;
    title: string;
    status: "done" | "cancelled";
    summary?: string;
    skipReason?: string;
    monitor?: string;
    source: string;
    finishedAt?: string;
    url: string;
  }>;
  markdown: string;
}

export interface SearchMessage {
  id: string;
  sessionId: string;
  sessionTitle: string;
  role: string;
  text: string;
  createdAt: string;
}

export interface SearchResults {
  query: string;
  tasks: Task[];
  events: EventRecord[];
  messages: SearchMessage[];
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

export interface IntentHistoryEntry {
  id: string;
  monitorId: string;
  intent: string;
  source: string;
  createdAt: string;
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
    demoMode?: boolean;
  };
}
