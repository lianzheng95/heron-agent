import fs from "node:fs";
import path from "node:path";
import { Db } from "./db.js";
import { nowIso, uid } from "./clock.js";
import { MAX_PENDING_ITEMS, normalizeVolumePolicy } from "./volume.js";
import { defaultModel, defaultProvider, getProvider, hasProviderEnv } from "./providers.js";
import { appendIntentLine } from "./intent-note.js";
import { nextOccurrence, parseFrequency, parseTimeOfDay } from "./schedules.js";
import type {
  AccountRecord,
  AppConfig,
  AppSettings,
  AppState,
  ChatMessage,
  ChatSession,
  IdentityBinding,
  IntentHistoryEntry,
  Monitor,
  MonitorOriginType,
  MonitorOutput,
  OwnerProfile,
  PendingItem,
  Schedule,
  ScheduleFrequency,
  Session,
  Source,
  SourceItem,
  SourceType,
  Task,
  TaskStatus,
  TaskTriggerKind,
  ToolCallRecord,
  VolumePolicy,
} from "./types.js";
import { normalizeOwner } from "./identity.js";

export { nowIso } from "./clock.js";
export { uid } from "./clock.js";

export const DEFAULT_PROVIDER = defaultProvider();
export const DEFAULT_MODEL = defaultModel(DEFAULT_PROVIDER);

const TASK_CAP = 200;
const CHAT_CAP = 100;
const SEEN_WINDOW = 20;

export const DEFAULT_MONITOR_OUTPUT: MonitorOutput = { channel: "local", notify: "always" };

/** Always return a usable delivery policy; reject nonsense by falling back. */
export function normalizeMonitorOutput(input: unknown): MonitorOutput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ...DEFAULT_MONITOR_OUTPUT };
  const value = input as Record<string, unknown>;
  const notify = value.notify === "approval" ? "approval" : "always";
  if (value.channel === "feishu") {
    const chatId = typeof value.chatId === "string" ? value.chatId.trim() : "";
    return chatId ? { channel: "feishu", chatId, notify } : { channel: "local", notify };
  }
  const webhookUrl = typeof value.webhookUrl === "string" ? value.webhookUrl.trim() : "";
  const channel = value.channel === "webhook" && webhookUrl ? "webhook" : "local";
  return webhookUrl ? { channel, webhookUrl, notify } : { channel: "local", notify };
}

export function defaultSources(): Source[] {
  return [
    {
      id: "arxiv-ai",
      name: "arXiv cs.AI / cs.CL",
      type: "arxiv",
      config: { query: "cat:cs.AI OR cat:cs.CL", maxItems: 5 },
    },
    {
      id: "openai-blog",
      name: "OpenAI Blog",
      type: "rss",
      config: { url: "https://openai.com/blog/rss.xml", maxItems: 4 },
    },
  ];
}

function welcomeMessage(): ChatMessage {
  return {
    id: uid("msg"),
    role: "assistant",
    text:
      "我是 Heron，住在这台电脑上的助理：替你关注几个信息源，挑出值得看的，把结果讲清楚。\n\n" +
      "告诉我你想长期关注什么就行。我会建一个关注任务持续关注，有新内容就分析；每条结果都会留在这里，外发前可以让你先过目。",
    createdAt: nowIso(),
  };
}

/** Static default state used by tests and first-run seeding. */
export function createDefaultState(): AppState {
  return {
    version: 2,
    sources: defaultSources(),
    monitors: [],
    tasks: [],
    sessions: [],
    chatSessions: [],
    chat: [welcomeMessage()],
    schedules: [],
    settings: {
      provider: DEFAULT_PROVIDER,
      model: DEFAULT_MODEL,
      demoMode: false,
      paused: false,
      quietStart: "",
      quietEnd: "",
      dailyCostCapUsd: 0,
    },
  };
}

interface SourceRow {
  id: string;
  name: string;
  type: string;
  config_json: string;
  created_at: string;
  last_checked_at: string | null;
  last_error: string | null;
  health: string | null;
  consecutive_failures: number | null;
}

interface MonitorRow {
  id: string;
  name: string;
  intent: string;
  source_ids_json: string;
  enabled: number;
  volume_json: string;
  output_json: string | null;
  tools_json: string | null;
  group_name: string | null;
  max_summary_chars: number | null;
  origin_type: string | null;
  origin_chat_session_id: string | null;
  origin_chat_message_id: string | null;
  provenance_tags_json: string | null;
  created_at: string;
  last_batch_at: string | null;
  retry_at: string | null;
}

export interface TaskRow {
  id: string;
  monitor_id: string | null;
  session_id: string | null;
  source_id: string;
  source_name: string;
  event_id: string | null;
  trigger_kind: string | null;
  origin_chat_session_id: string | null;
  schedule_id: string | null;
  provenance_tags_json: string | null;
  external_id: string;
  title: string;
  url: string;
  abstract: string | null;
  published_at: string | null;
  instruction: string | null;
  status: string;
  summary: string | null;
  error: string | null;
  cancel_reason: string | null;
  priority: number | null;
  attempts: number | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  run_id: string | null;
  demo: number | null;
  bookmarked: number | null;
  bookmarked_at: string | null;
  bookmark_rank: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface ScheduleRow {
  id: string;
  instruction: string;
  time_of_day: string;
  frequency: string;
  weekday: number | null;
  enabled: number;
  next_at: string;
  last_run_at: string | null;
  origin_type: string | null;
  origin_chat_session_id: string | null;
  provenance_tags_json: string | null;
  created_at: string;
}

function normalizeProvenanceTags(tags?: readonly string[]): string[] | undefined {
  if (!tags?.length) return undefined;
  const clean = [...new Set(tags.map((item) => item.trim()).filter(Boolean))].slice(0, 16);
  return clean.length ? clean : undefined;
}

function scheduleFromRow(row: ScheduleRow): Schedule {
  const provenanceTags = normalizeProvenanceTags(parseJson<string[]>(row.provenance_tags_json, []));
  return {
    id: row.id,
    instruction: row.instruction,
    timeOfDay: row.time_of_day,
    frequency: row.frequency as ScheduleFrequency,
    weekday: row.weekday ?? undefined,
    enabled: Boolean(row.enabled),
    nextAt: row.next_at,
    lastRunAt: row.last_run_at ?? undefined,
    originType: row.origin_type === "chat" || row.origin_type === "manual" ? row.origin_type : undefined,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    provenanceTags,
    createdAt: row.created_at,
  };
}

interface ChatRow {  id: string;
  session_id: string | null;
  role: string;
  text: string;
  created_at: string;
  thinking: string | null;
  tools_json: string | null;
  usage_json: string | null;
  context_json: string | null;
  probe_json: string | null;
}

interface SessionRow {
  id: string;
  monitor_id: string | null;
  title: string;
  status: string;
  task_ids_json: string;
  item_count: number;
  done_count: number;
  cancelled_count: number;
  failed_count: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  created_at: string;
  finished_at: string | null;
}

function sessionFromRow(row: SessionRow): Session {
  return {
    id: row.id,
    monitorId: row.monitor_id ?? undefined,
    title: row.title,
    status: row.status as Session["status"],
    taskIds: parseJson<string[]>(row.task_ids_json, []),
    itemCount: Number(row.item_count ?? 0),
    doneCount: Number(row.done_count ?? 0),
    cancelledCount: Number(row.cancelled_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    costUsd: Number(row.cost_usd ?? 0),
    createdAt: row.created_at,
    finishedAt: row.finished_at ?? undefined,
  };
}

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function taskFromRow(row: TaskRow): Task {
  const provenanceTags = normalizeProvenanceTags(parseJson<string[]>(row.provenance_tags_json, []));
  const triggerKind =
    row.trigger_kind === "monitor" ||
    row.trigger_kind === "inbox_route" ||
    row.trigger_kind === "chat_oneoff" ||
    row.trigger_kind === "schedule" ||
    row.trigger_kind === "manual"
      ? (row.trigger_kind as TaskTriggerKind)
      : row.monitor_id
        ? "monitor"
        : row.schedule_id
          ? "schedule"
          : row.origin_chat_session_id
            ? "chat_oneoff"
            : row.source_id === "manual"
              ? "manual"
              : undefined;
  return {
    id: row.id,
    monitorId: row.monitor_id ?? undefined,
    sessionId: row.session_id ?? undefined,
    sourceId: row.source_id,
    sourceName: row.source_name,
    eventId: row.event_id ?? undefined,
    triggerKind,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
    provenanceTags,
    externalId: row.external_id,
    title: row.title,
    url: row.url,
    abstract: row.abstract ?? undefined,
    publishedAt: row.published_at ?? undefined,
    instruction: row.instruction ?? undefined,
    status: row.status as TaskStatus,
    summary: row.summary ?? undefined,
    error: row.error ?? undefined,
    cancelReason: row.cancel_reason ?? undefined,
    priority: row.priority ?? 0,
    attempts: row.attempts ?? 0,
    leaseOwner: row.lease_owner ?? undefined,
    leaseExpiresAt: row.lease_expires_at ?? undefined,
    createdAt: row.created_at,
    startedAt: row.started_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
    runId: row.run_id ?? undefined,
    demo: Boolean(row.demo),
    bookmarked: Boolean(row.bookmarked),
    bookmarkedAt: row.bookmarked_at ?? undefined,
    bookmarkRank: row.bookmark_rank ?? 0,
  };
}

const TASK_PATCH_COLUMNS: Record<string, string> = {
  status: "status",
  sessionId: "session_id",
  summary: "summary",
  instruction: "instruction",
  error: "error",
  cancelReason: "cancel_reason",
  priority: "priority",
  attempts: "attempts",
  leaseOwner: "lease_owner",
  leaseExpiresAt: "lease_expires_at",
  runId: "run_id",
  startedAt: "started_at",
  finishedAt: "finished_at",
  demo: "demo",
  bookmarked: "bookmarked",
  bookmarkedAt: "bookmarked_at",
  bookmarkRank: "bookmark_rank",
};

/**
 * Persistence facade. SQLite is the source of truth; `state` returns a fresh
 * snapshot so HTTP handlers can serialise it without holding a live reference
 * that could drift from the database.
 */
export class Store {
  readonly dir: string;
  readonly dbPath: string;
  readonly configPath: string;
  readonly accountPath: string;
  readonly db: Db;
  config: AppConfig;
  /** Immutable local identity behind this data directory. */
  readonly account: AccountRecord;

  constructor(dir = process.env.DATA_DIR || path.resolve(process.cwd(), "data")) {
    this.dir = dir;
    this.dbPath = path.join(dir, "alwayson.db");
    this.configPath = path.join(dir, "config.json");
    this.accountPath = path.join(dir, "account.json");
    fs.mkdirSync(dir, { recursive: true });
    this.db = new Db(this.dbPath);
    this.config = this.readConfig();
    // Old configs carry a bare feishuOpenId; normalising on read means every
    // consumer sees bindings without a migration step.
    this.config.owner = normalizeOwner(this.config.owner);
    this.account = this.readAccount();
    this.importLegacyState();
    this.ensureDefaults();
    this.backfillSessions();
    this.applyConfig();
  }

  /**
   * The local account: a stable `userId` plus the directory name for display.
   *
   * The username can change (rename the directory); the userId is what history
   * should refer to, so it is created once and never derived from the name.
   */
  private readAccount(): AccountRecord {
    const username = path.basename(this.dir);
    try {
      if (fs.existsSync(this.accountPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.accountPath, "utf8")) as Partial<AccountRecord>;
        if (parsed.userId) {
          return {
            userId: parsed.userId,
            username: parsed.username || username,
            createdAt: parsed.createdAt || nowIso(),
          };
        }
      }
    } catch {
      // A broken file is replaced; losing the id only affects cross-device links.
    }
    const created: AccountRecord = { userId: uid("usr"), username, createdAt: nowIso() };
    this.writeAccount(created);
    return created;
  }

  private writeAccount(account: AccountRecord): void {
    const tmp = `${this.accountPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(account, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.accountPath);
  }

  /** Owner profile with bindings normalised (and legacy fields dropped). */
  get owner(): OwnerProfile {
    return this.config.owner ?? {};
  }

  /** Merge a patch into the owner profile; bindings are replaced wholesale. */
  setOwner(patch: Partial<OwnerProfile>): OwnerProfile {
    const next = normalizeOwner({ ...this.owner, ...patch });
    this.config.owner = next;
    this.saveConfig();
    return next;
  }

  /** Add or replace one external identity binding. */
  bindIdentity(binding: IdentityBinding): OwnerProfile {
    const others = (this.owner.bindings ?? []).filter(
      (item) => !(item.kind === binding.kind && item.id === binding.id),
    );
    return this.setOwner({ bindings: [...others, binding] });
  }

  unbindIdentity(kind: IdentityBinding["kind"], id?: string): OwnerProfile {
    const bindings = (this.owner.bindings ?? []).filter(
      (item) => !(item.kind === kind && (!id || item.id === id)),
    );
    return this.setOwner({ bindings });
  }

  /**
   * v0.2 groups results into batches. Tasks created before the upgrade have no
   * session; group each monitor's loose tasks by observation time so old
   * results still read as reports instead of one long undifferentiated list.
   */
  private backfillSessions(): void {
    const rows = this.db.all<{ id: string; monitor_id: string | null; created_at: string }>(
      "SELECT id, monitor_id, created_at FROM tasks WHERE session_id IS NULL ORDER BY created_at ASC",
    );
    if (!rows.length) return;
    const groups: Array<{ monitorId?: string; ids: string[]; last: number }> = [];
    for (const row of rows) {
      const at = Date.parse(row.created_at) || 0;
      const current = groups[groups.length - 1];
      const sameMonitor = current && (current.monitorId ?? null) === (row.monitor_id ?? null);
      if (current && sameMonitor && at - current.last <= 10 * 60_000) {
        current.ids.push(row.id);
        current.last = at;
      } else {
        groups.push({ monitorId: row.monitor_id ?? undefined, ids: [row.id], last: at });
      }
    }
    for (const group of groups) {
      const monitor = group.monitorId ? this.getMonitor(group.monitorId) : undefined;
      const session = this.createSession({
        monitorId: group.monitorId,
        title: monitor?.name ?? "手动任务",
        taskIds: group.ids,
      });
      this.assignTasksToSession(group.ids, session.id);
      this.refreshSession(session.id);
    }
  }

  // ---------------------------------------------------------------- state view

  get state(): AppState {
    return {
      version: 2,
      sources: this.listSources(),
      monitors: this.listMonitors(),
      tasks: this.listTasks(TASK_CAP),
      sessions: this.listSessions(40),
      // Empty normal conversations are scaffolding, not history: clicking
      // "new chat" twice must not fill the sidebar with identical rows. A
      // workbench conversation is different: it is an explicit destination and
      // must appear under 对话 as soon as its workbench is created.
      chatSessions: this.listChatSessions().filter(
        (session) =>
          this.db.get<{ one: number }>("SELECT 1 AS one FROM chat_messages WHERE session_id = ? LIMIT 1", session.id) !==
            undefined ||
          this.db.get<{ one: number }>(
            "SELECT 1 AS one FROM workbenches WHERE chat_session_id = ? LIMIT 1",
            session.id,
          ) !== undefined,
      ),
      chat: this.listChat(CHAT_CAP),
      schedules: this.listSchedules(),
      settings: this.getSettings(),
    };
  }

  // ------------------------------------------------------------------- settings

  getSettings(): AppSettings {
    const rows = this.db.all<{ key: string; value: string }>("SELECT key, value FROM settings");
    const map = new Map(rows.map((row) => [row.key, row.value]));
    const rawCap = Number(map.get("dailyCostCapUsd") ?? 0);
    return {
      provider: map.get("provider") ?? DEFAULT_PROVIDER,
      model: map.get("model") ?? DEFAULT_MODEL,
      demoMode: map.get("demoMode") === "1",
      paused: map.get("paused") === "1",
      quietStart: map.get("quietStart") ?? "",
      quietEnd: map.get("quietEnd") ?? "",
      dailyCostCapUsd: Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 0,
    };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const normalizeQuiet = (value: unknown): string => {
      if (typeof value !== "string" || !value.trim()) return "";
      const parsed = parseTimeOfDay(value);
      return parsed.ok && parsed.value ? parsed.value : "";
    };
    const merged = { ...this.getSettings(), ...patch };
    const rawCap = Number(merged.dailyCostCapUsd);
    const next: AppSettings = {
      ...merged,
      quietStart: normalizeQuiet(merged.quietStart),
      quietEnd: normalizeQuiet(merged.quietEnd),
      dailyCostCapUsd: Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 0,
    };
    const put = (key: string, value: string) =>
      this.db.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        value,
      );
    this.db.transaction(() => {
      put("provider", next.provider);
      put("model", next.model);
      put("demoMode", next.demoMode ? "1" : "0");
      put("paused", next.paused ? "1" : "0");
      put("quietStart", next.quietStart);
      put("quietEnd", next.quietEnd);
      put("dailyCostCapUsd", String(next.dailyCostCapUsd));
    });
    return next;
  }

  // -------------------------------------------------------------------- config

  private readConfig(): AppConfig {
    try {
      if (!fs.existsSync(this.configPath)) return {};
      return JSON.parse(fs.readFileSync(this.configPath, "utf8")) as AppConfig;
    } catch {
      return {};
    }
  }

  private applyConfig(): void {
    const settings = this.getSettings();
    const next: AppSettings = { ...settings };
    if (this.config.provider) next.provider = getProvider(this.config.provider).id;
    if (this.config.model) next.model = this.config.model;
    if (this.config.demoMode !== undefined) next.demoMode = this.config.demoMode;
    if (next.provider !== settings.provider || next.model !== settings.model || next.demoMode !== settings.demoMode) {
      this.updateSettings(next);
    }
    // Legacy single-key config: attach it to the configured/current provider
    // inside this store only — never mutate process.env across multi-user stores.
    if (this.config.apiKey) {
      this.config.keys ??= {};
      if (!this.config.keys[next.provider]) {
        this.config.keys[next.provider] = this.config.apiKey;
      }
    }
  }

  saveConfig(): void {
    const tmp = `${this.configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.config, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.configPath);
  }

  apiKeyFor(provider: string): string | undefined {
    const info = getProvider(provider);
    if (this.config.keys?.[info.id]) return this.config.keys[info.id];
    if (info.id === "anthropic") {
      return (
        process.env.ANTHROPIC_API_KEY ||
        process.env.ANTHROPIC_AUTH_TOKEN ||
        process.env.ANTHROPIC_OAUTH_TOKEN ||
        undefined
      );
    }
    return process.env[info.env] || undefined;
  }

  hasApiKey(provider: string = this.getSettings().provider): boolean {
    return Boolean(this.config.keys?.[provider] || hasProviderEnv(provider));
  }

  // ------------------------------------------------------------------- sources

  listSources(): Source[] {
    const rows = this.db.all<SourceRow>("SELECT * FROM sources ORDER BY rowid ASC");
    const nextPolls = this.db.all<{ key: string; fire_at: string }>(
      "SELECT key, fire_at FROM timers WHERE status = 'active' AND kind = 'source_poll'",
    );
    const nextPollBySource = new Map(nextPolls.map((row) => [row.key.replace(/^source:/, ""), row.fire_at]));
    return rows.map((row) => this.sourceFromRow(row, nextPollBySource.get(row.id)));
  }

  private sourceFromRow(row: SourceRow, nextPollAt?: string): Source {
    return {
      id: row.id,
      name: row.name,
      type: row.type as SourceType,
      config: parseJson(row.config_json, {}),
      lastChecked: row.last_checked_at ?? undefined,
      lastError: row.last_error ?? undefined,
      health: (row.health as Source["health"]) ?? "ok",
      consecutiveFailures: row.consecutive_failures ?? 0,
      nextPollAt,
      seen: this.db
        .all<{ dedupe_key: string }>(
          "SELECT dedupe_key FROM source_seen WHERE source_id = ? ORDER BY first_seen_at DESC, rowid DESC LIMIT ?",
          row.id,
          SEEN_WINDOW,
        )
        .map((seen) => seen.dedupe_key),
    };
  }

  getSource(id: string): Source | undefined {
    const row = this.db.get<SourceRow>("SELECT * FROM sources WHERE id = ?", id);
    return row ? this.sourceFromRow(row) : undefined;
  }

  addSource(input: Pick<Source, "name" | "type" | "config"> & { id?: string }): Source {
    const source: Source = {
      id: input.id ?? uid("src"),
      name: input.name,
      type: input.type,
      config: input.config,
    };
    this.db.run(
      "INSERT INTO sources (id, name, type, config_json, created_at) VALUES (?, ?, ?, ?, ?)",
      source.id,
      source.name,
      source.type,
      JSON.stringify(source.config),
      nowIso(),
    );
    return source;
  }

  /** Record an observation attempt; failures drive exponential backoff. */
  recordSourcePoll(id: string, result: { at?: string; error?: string }): void {
    const at = result.at ?? nowIso();
    if (result.error) {
      this.db.run(
        "UPDATE sources SET last_checked_at = ?, last_error = ?, health = 'degraded', consecutive_failures = consecutive_failures + 1 WHERE id = ?",
        at,
        result.error,
        id,
      );
      return;
    }
    this.db.run(
      "UPDATE sources SET last_checked_at = ?, last_error = NULL, health = 'ok', consecutive_failures = 0 WHERE id = ?",
      at,
      id,
    );
  }

  nextSourcePollFailureCount(id: string): number {
    const row = this.db.get<{ consecutive_failures: number }>(
      "SELECT consecutive_failures FROM sources WHERE id = ?",
      id,
    );
    return row?.consecutive_failures ?? 0;
  }

  hasSeen(sourceId: string, dedupeKey: string): boolean {
    return Boolean(
      this.db.get("SELECT 1 AS hit FROM source_seen WHERE source_id = ? AND dedupe_key = ?", sourceId, dedupeKey),
    );
  }

  markSeen(sourceId: string, dedupeKey: string, at = nowIso()): void {
    this.db.run(
      "INSERT OR IGNORE INTO source_seen (source_id, dedupe_key, first_seen_at) VALUES (?, ?, ?)",
      sourceId,
      dedupeKey,
      at,
    );
  }

  // ------------------------------------------------------------------ monitors

  listMonitors(): Monitor[] {
    const rows = this.db.all<MonitorRow>("SELECT * FROM monitors ORDER BY rowid ASC");
    const pendingByMonitor = this.pendingMap();
    return rows.map((row) => this.monitorFromRow(row, pendingByMonitor.get(row.id) ?? []));
  }

  getMonitor(id: string): Monitor | undefined {
    const row = this.db.get<MonitorRow>("SELECT * FROM monitors WHERE id = ?", id);
    return row ? this.monitorFromRow(row, this.listPending(id)) : undefined;
  }

  private monitorFromRow(row: MonitorRow, pending: PendingItem[]): Monitor {
    const validOrigin =
      row.origin_type === "chat" ||
      row.origin_type === "manual" ||
      row.origin_type === "onboarding" ||
      row.origin_type === "import" ||
      row.origin_type === "clone" ||
      row.origin_type === "template"
        ? (row.origin_type as MonitorOriginType)
        : undefined;
    const provenanceTags = normalizeProvenanceTags(parseJson<string[]>(row.provenance_tags_json, []));
    return {
      id: row.id,
      name: row.name,
      intent: row.intent,
      sourceIds: parseJson<string[]>(row.source_ids_json, []),
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
      volume: this.normalizeVolume(row.volume_json, parseJson<string[]>(row.source_ids_json, [])),
      maxSummaryChars: row.max_summary_chars ?? undefined,
      tools: parseJson<string[] | undefined>(row.tools_json, undefined),
      output: normalizeMonitorOutput(parseJson<unknown>(row.output_json, undefined)),
      group: row.group_name ?? undefined,
      originType: validOrigin,
      originChatSessionId: row.origin_chat_session_id ?? undefined,
      originChatMessageId: row.origin_chat_message_id ?? undefined,
      provenanceTags,
      pending: pending.length ? pending : undefined,
      lastBatchAt: row.last_batch_at ?? undefined,
      retryAt: row.retry_at ?? undefined,
    };
  }

  private normalizeVolume(raw: string, sourceIds: string[]): VolumePolicy {
    const parsed = parseJson<unknown>(raw, undefined);
    return normalizeVolumePolicy(parsed, sourceIds, this.listSources());
  }

  addMonitor(
    input: Pick<Monitor, "name" | "intent" | "sourceIds"> & {
      id?: string;
      enabled?: boolean;
      volume?: unknown;
      maxSummaryChars?: number;
      tools?: string[];
      output?: unknown;
      group?: string;
      originType?: MonitorOriginType;
      originChatSessionId?: string;
      originChatMessageId?: string;
      provenanceTags?: string[];
      /** Seed the intent history (default manual). */
      intentSource?: string;
    },
  ): Monitor {
    const sourceIds = input.sourceIds;
    const allSources = this.listSources();
    const volume = normalizeVolumePolicy(input.volume, sourceIds, allSources);
    const originType: MonitorOriginType =
      input.originType ??
      (input.originChatSessionId || input.intentSource === "chat"
        ? "chat"
        : input.intentSource === "import"
          ? "import"
          : input.intentSource === "clone"
            ? "clone"
            : input.intentSource === "template"
              ? "template"
              : "manual");
    const autoTags: string[] = [
      `origin:${originType}`,
      ...(input.originChatSessionId ? [`chat:${input.originChatSessionId}`] : []),
      ...sourceIds.map((sid) => {
        const src = allSources.find((s) => s.id === sid);
        return `source:${src?.type ?? sid}`;
      }),
      ...(input.provenanceTags ?? []),
    ];
    const provenanceTags = normalizeProvenanceTags(autoTags);
    const monitor: Monitor = {
      id: input.id ?? uid("mon"),
      name: input.name,
      intent: input.intent,
      sourceIds,
      enabled: input.enabled ?? true,
      createdAt: nowIso(),
      volume,
      maxSummaryChars: input.maxSummaryChars,
      tools: input.tools,
      output: normalizeMonitorOutput(input.output),
      group: input.group?.trim() || undefined,
      originType,
      originChatSessionId: input.originChatSessionId,
      originChatMessageId: input.originChatMessageId,
      provenanceTags,
      pending: [],
    };
    this.db.run(
      `INSERT INTO monitors
        (id, name, intent, source_ids_json, enabled, volume_json, output_json, tools_json, group_name,
         max_summary_chars, origin_type, origin_chat_session_id, origin_chat_message_id, provenance_tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      monitor.id,
      monitor.name,
      monitor.intent,
      JSON.stringify(monitor.sourceIds),
      monitor.enabled ? 1 : 0,
      JSON.stringify(monitor.volume),
      JSON.stringify(monitor.output),
      monitor.tools ? JSON.stringify(monitor.tools) : null,
      monitor.group ?? null,
      monitor.maxSummaryChars ?? null,
      monitor.originType ?? null,
      monitor.originChatSessionId ?? null,
      monitor.originChatMessageId ?? null,
      monitor.provenanceTags ? JSON.stringify(monitor.provenanceTags) : null,
      monitor.createdAt,
    );
    this.recordIntentHistory(monitor.id, monitor.intent, input.intentSource ?? originType);
    return monitor;
  }

  // ---------------------------------------------------------- intent history

  recordIntentHistory(monitorId: string, intent: string, source = "manual"): void {
    const clean = intent.trim();
    if (!clean) return;
    const latest = this.listIntentHistory(monitorId, 1)[0];
    if (latest && latest.intent === clean) return;
    this.db.run(
      "INSERT INTO intent_history (id, monitor_id, intent, source, created_at) VALUES (?, ?, ?, ?, ?)",
      uid("int"),
      monitorId,
      clean,
      source,
      nowIso(),
    );
    // Keep the last 20 versions per monitor.
    this.db.run(
      `DELETE FROM intent_history
        WHERE monitor_id = ? AND id NOT IN (
          SELECT id FROM intent_history WHERE monitor_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20
        )`,
      monitorId,
      monitorId,
    );
  }

  listIntentHistory(monitorId: string, limit = 20): IntentHistoryEntry[] {
    return this.db
      .all<{ id: string; monitor_id: string; intent: string; source: string; created_at: string }>(
        "SELECT id, monitor_id, intent, source, created_at FROM intent_history WHERE monitor_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
        monitorId,
        Math.max(1, Math.min(50, limit)),
      )
      .map((row) => ({
        id: row.id,
        monitorId: row.monitor_id,
        intent: row.intent,
        source: row.source,
        createdAt: row.created_at,
      }));
  }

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
      /** Empty string clears the group. */
      group?: string;
      /** Who changed the intent: manual | chat | import | restore. */
      intentSource?: string;
      lastBatchAt?: string | null;
      /** null clears the retry override. */
      retryAt?: string | null;
      clearPending?: boolean;
    },
  ): Monitor | undefined {
    const current = this.getMonitor(id);
    if (!current) return undefined;
    const sourceIds = patch.sourceIds ?? current.sourceIds;
    const volume =
      patch.volume === undefined
        ? patch.sourceIds
          ? normalizeVolumePolicy(current.volume, sourceIds, this.listSources())
          : current.volume
        : normalizeVolumePolicy(patch.volume, sourceIds, this.listSources());
    const output = patch.output === undefined ? current.output : normalizeMonitorOutput(patch.output);
    const tools = patch.tools === undefined ? current.tools : patch.tools;
    const intentChanged = patch.intent !== undefined && patch.intent !== current.intent;

    this.db.transaction(() => {
      if (intentChanged) this.recordIntentHistory(id, patch.intent!, patch.intentSource ?? "manual");
      this.db.run(
        `UPDATE monitors
            SET name = ?, intent = ?, source_ids_json = ?, enabled = ?, volume_json = ?,
                output_json = ?, tools_json = ?, group_name = ?, max_summary_chars = ?,
                last_batch_at = ?, retry_at = ?
          WHERE id = ?`,
        patch.name ?? current.name,
        patch.intent ?? current.intent,
        JSON.stringify(sourceIds),
        (patch.enabled ?? current.enabled) ? 1 : 0,
        JSON.stringify(volume),
        JSON.stringify(output ?? DEFAULT_MONITOR_OUTPUT),
        tools && tools.length ? JSON.stringify(tools) : null,
        patch.group === undefined ? (current.group ?? null) : patch.group.trim() || null,
        patch.maxSummaryChars === undefined ? (current.maxSummaryChars ?? null) : patch.maxSummaryChars,
        patch.lastBatchAt === undefined ? (current.lastBatchAt ?? null) : patch.lastBatchAt,
        patch.retryAt === undefined ? (current.retryAt ?? null) : patch.retryAt,
        id,
      );
      if (patch.clearPending) this.clearPending(id);
    });
    return this.getMonitor(id);
  }

  removeMonitor(id: string): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM pending_items WHERE monitor_id = ?", id);
      this.db.run("DELETE FROM monitors WHERE id = ?", id);
    });
  }

  setMonitorBatchAt(id: string, at: string): void {
    this.db.run("UPDATE monitors SET last_batch_at = ? WHERE id = ?", at, id);
  }

  // ------------------------------------------------------------------- pending

  private pendingMap(): Map<string, PendingItem[]> {
    const rows = this.db.all<{
      monitor_id: string;
      source_id: string;
      source_name: string;
      event_id: string | null;
      external_id: string;
      title: string;
      url: string;
      abstract: string | null;
      published_at: string | null;
      discovered_at: string;
    }>("SELECT * FROM pending_items ORDER BY discovered_at ASC");
    const map = new Map<string, PendingItem[]>();
    for (const row of rows) {
      const list = map.get(row.monitor_id) ?? [];
      list.push({
        sourceId: row.source_id,
        sourceName: row.source_name,
        eventId: row.event_id ?? undefined,
        externalId: row.external_id,
        title: row.title,
        url: row.url,
        abstract: row.abstract ?? undefined,
        publishedAt: row.published_at ?? undefined,
        discoveredAt: row.discovered_at,
      });
      map.set(row.monitor_id, list);
    }
    return map;
  }

  listPending(monitorId: string): PendingItem[] {
    return (
      this.pendingMap().get(monitorId) ??
      []
    );
  }

  addPending(monitorId: string, item: PendingItem): boolean {
    const result = this.db.run(
      `INSERT OR IGNORE INTO pending_items
        (monitor_id, source_id, source_name, event_id, external_id, title, url, abstract, published_at, discovered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      monitorId,
      item.sourceId,
      item.sourceName,
      item.eventId ?? null,
      item.externalId,
      item.title,
      item.url,
      item.abstract ?? null,
      item.publishedAt ?? null,
      item.discoveredAt,
    );
    if (result.changes > 0) {
      // Keep the buffer bounded, newest items win.
      this.db.run(
        `DELETE FROM pending_items
          WHERE monitor_id = ? AND rowid NOT IN (
            SELECT rowid FROM pending_items WHERE monitor_id = ? ORDER BY discovered_at DESC LIMIT ?
          )`,
        monitorId,
        monitorId,
        MAX_PENDING_ITEMS,
      );
    }
    return result.changes > 0;
  }

  removePending(monitorId: string, keys: Array<{ sourceId: string; externalId: string }>): void {
    if (!keys.length) return;
    this.db.transaction(() => {
      for (const key of keys) {
        this.db.run(
          "DELETE FROM pending_items WHERE monitor_id = ? AND source_id = ? AND external_id = ?",
          monitorId,
          key.sourceId,
          key.externalId,
        );
      }
    });
  }

  clearPending(monitorId: string): void {
    this.db.run("DELETE FROM pending_items WHERE monitor_id = ?", monitorId);
  }

  // --------------------------------------------------------------------- tasks

  listTasks(limit = TASK_CAP): Task[] {
    const rows = this.db.all<TaskRow>(
      "SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?",
      limit,
    );
    return rows.reverse().map(taskFromRow);
  }

  getTask(id: string): Task | undefined {
    const row = this.db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", id);
    return row ? taskFromRow(row) : undefined;
  }

  // ------------------------------------------------------------------ sessions

  createSession(input: { monitorId?: string; title: string; taskIds: string[] }): Session {
    const id = uid("ses");
    return this.db.transaction(() => {
      this.db.run(
        "INSERT INTO sessions (id, monitor_id, title, status, task_ids_json, item_count, created_at) VALUES (?, ?, ?, 'running', ?, ?, ?)",
        id,
        input.monitorId ?? null,
        input.title,
        JSON.stringify(input.taskIds),
        input.taskIds.length,
        nowIso(),
      );
      if (input.taskIds.length) {
        for (const taskId of input.taskIds) {
          this.db.run("UPDATE tasks SET session_id = ? WHERE id = ?", id, taskId);
        }
      }
      return this.refreshSession(id)!;
    });
  }

  getSession(id: string): Session | undefined {
    const row = this.db.get<SessionRow>("SELECT * FROM sessions WHERE id = ?", id);
    return row ? sessionFromRow(row) : undefined;
  }

  assignTasksToSession(taskIds: string[], sessionId: string): void {
    if (!taskIds.length) return;
    this.db.transaction(() => {
      for (const id of taskIds) this.db.run("UPDATE tasks SET session_id = ? WHERE id = ?", sessionId, id);
    });
  }

  listSessions(limit = 40): Session[] {
    const rows = this.db.all<SessionRow>("SELECT * FROM sessions ORDER BY created_at DESC LIMIT ?", limit);
    return rows.reverse().map(sessionFromRow);
  }

  // ------------------------------------------------------------------ schedules

  listSchedules(): Schedule[] {
    const rows = this.db.all<ScheduleRow>("SELECT * FROM schedules ORDER BY next_at ASC");
    return rows.map(scheduleFromRow);
  }

  getSchedule(id: string): Schedule | undefined {
    const row = this.db.get<ScheduleRow>("SELECT * FROM schedules WHERE id = ?", id);
    return row ? scheduleFromRow(row) : undefined;
  }

  /** Create a user-defined schedule and precompute its first firing instant. */
  addSchedule(input: {
    instruction: string;
    timeOfDay: string;
    frequency: ScheduleFrequency;
    weekday?: number;
    originType?: "chat" | "manual";
    originChatSessionId?: string;
    provenanceTags?: string[];
    now?: Date;
  }): Schedule {
    const instruction = input.instruction.trim();
    if (!instruction) throw new Error("计划内容不能为空");
    const time = parseTimeOfDay(input.timeOfDay);
    if (!time.ok) throw new Error(time.error);
    const frequency = parseFrequency(input.frequency);
    if (!frequency.ok) throw new Error(frequency.error);
    let weekday: number | undefined;
    if (frequency.value === "weekly") {
      const rawDay = input.weekday === undefined ? 1 : Number(input.weekday);
      if (!Number.isFinite(rawDay)) {
        throw new Error("每周计划的 weekday 必须是 0-6 的数字（0=周日..6=周六）");
      }
      weekday = Math.max(0, Math.min(6, Math.trunc(rawDay)));
    }
    const now = input.now ?? new Date();
    const originType: "chat" | "manual" = input.originType ?? (input.originChatSessionId ? "chat" : "manual");
    const provenanceTags = normalizeProvenanceTags([
      `origin:${originType}`,
      `schedule:${frequency.value!}`,
      ...(input.originChatSessionId ? [`chat:${input.originChatSessionId}`] : []),
      ...(input.provenanceTags ?? []),
    ]);
    const schedule: Schedule = {
      id: uid("sch"),
      instruction: instruction.slice(0, 2_000),
      timeOfDay: time.value!,
      frequency: frequency.value!,
      weekday,
      enabled: true,
      nextAt: nextOccurrence({ timeOfDay: time.value!, frequency: frequency.value!, weekday }, now).toISOString(),
      originType,
      originChatSessionId: input.originChatSessionId,
      provenanceTags,
      createdAt: nowIso(now),
    };
    this.db.run(
      `INSERT INTO schedules
        (id, instruction, time_of_day, frequency, weekday, enabled, next_at, origin_type, origin_chat_session_id, provenance_tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      schedule.id,
      schedule.instruction,
      schedule.timeOfDay,
      schedule.frequency,
      schedule.weekday ?? null,
      schedule.nextAt,
      schedule.originType ?? null,
      schedule.originChatSessionId ?? null,
      schedule.provenanceTags ? JSON.stringify(schedule.provenanceTags) : null,
      schedule.createdAt,
    );
    return schedule;
  }

  /** Remove a schedule; what it already produced stays in the task history. */
  removeSchedule(id: string): boolean {
    return this.db.run("DELETE FROM schedules WHERE id = ?", id).changes === 1;
  }

  setScheduleEnabled(id: string, enabled: boolean, now = new Date()): Schedule | undefined {
    const current = this.getSchedule(id);
    if (!current) return undefined;
    const nextAt = enabled
      ? nextOccurrence({ timeOfDay: current.timeOfDay, frequency: current.frequency, weekday: current.weekday }, now).toISOString()
      : current.nextAt;
    this.db.run("UPDATE schedules SET enabled = ?, next_at = ? WHERE id = ?", enabled ? 1 : 0, nextAt, id);
    return this.getSchedule(id);
  }

  /** Schedules whose next occurrence is due. */
  dueSchedules(now = new Date()): Schedule[] {
    return this.db
      .all<ScheduleRow>("SELECT * FROM schedules WHERE enabled = 1 AND next_at <= ? ORDER BY next_at ASC", now.toISOString())
      .map(scheduleFromRow);
  }

  markScheduleFired(id: string, now = new Date()): Schedule | undefined {
    const current = this.getSchedule(id);
    if (!current) return undefined;
    if (current.frequency === "once") {
      this.db.run(
        "UPDATE schedules SET enabled = 0, last_run_at = ?, next_at = ? WHERE id = ?",
        nowIso(now),
        current.nextAt,
        id,
      );
      return this.getSchedule(id);
    }
    const nextAt = nextOccurrence(
      { timeOfDay: current.timeOfDay, frequency: current.frequency, weekday: current.weekday },
      now,
    ).toISOString();
    this.db.run("UPDATE schedules SET last_run_at = ?, next_at = ? WHERE id = ?", nowIso(now), nextAt, id);
    return this.getSchedule(id);
  }

  // ----------------------------------------------------------------- manual work

  /**
   * A synthetic source for work the user asked for directly. It never polls; it
   * exists so one-off work can be a Task without inventing a Monitor.
   */
  ensureManualSource(): Source {
    const existing = this.getSource("manual");
    if (existing) return existing;
    return this.addSource({ id: "manual", name: "手动任务", type: "manual", config: {} });
  }

  /** Queue one piece of work with its own instruction, outside any Monitor. */
  createManualTask(input: {
    instruction: string;
    title?: string;
    url?: string;
    priority?: number;
    triggerKind?: TaskTriggerKind;
    originChatSessionId?: string;
    scheduleId?: string;
    provenanceTags?: string[];
  }): Task {
    const instruction = input.instruction.trim();
    if (!instruction) throw new Error("任务内容不能为空");
    const source = this.ensureManualSource();
    const title = (input.title ?? instruction).replace(/\s+/g, " ").trim().slice(0, 80) || "手动任务";
    const triggerKind: TaskTriggerKind =
      input.triggerKind ??
      (input.scheduleId ? "schedule" : input.originChatSessionId ? "chat_oneoff" : "manual");
    const task = this.insertTask({
      sourceId: source.id,
      sourceName: triggerKind === "schedule" ? "定时计划" : triggerKind === "chat_oneoff" ? "对话任务" : source.name,
      externalId: uid("manual"),
      title,
      url: input.url?.trim() ?? "",
      abstract: instruction,
      instruction,
      priority: input.priority ?? 10,
      triggerKind,
      originChatSessionId: input.originChatSessionId,
      scheduleId: input.scheduleId,
      provenanceTags: input.provenanceTags,
    });
    if (!task) throw new Error("任务创建失败");
    return task;
  }

  /** Recompute a batch from its tasks; cheap, idempotent, and crash-safe. */
  refreshSession(id: string): Session | undefined {
    const counts = this.db.get<{
      item_count: number;
      done_count: number;
      cancelled_count: number;
      failed_count: number;
      open_count: number;
    }>(
      `SELECT COUNT(*) AS item_count,
              SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_count,
              SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count,
              SUM(CASE WHEN status IN ('queued', 'running', 'waiting_user') THEN 1 ELSE 0 END) AS open_count
         FROM tasks WHERE session_id = ?`,
      id,
    );
    if (!counts) return undefined;
    const usage = this.db.get<{ input_tokens: number; output_tokens: number; cost_usd: number }>(
      `SELECT COALESCE(SUM(r.input_tokens), 0) AS input_tokens,
              COALESCE(SUM(r.output_tokens), 0) AS output_tokens,
              COALESCE(SUM(r.cost_usd), 0) AS cost_usd
         FROM runs r JOIN tasks t ON t.id = r.task_id
        WHERE t.session_id = ?`,
      id,
    );
    const open = Number(counts.open_count ?? 0);
    const failed = Number(counts.failed_count ?? 0);
    const status = open > 0 ? "running" : failed > 0 ? "partial" : "done";
    const taskIds = this.db
      .all<{ id: string }>("SELECT id FROM tasks WHERE session_id = ? ORDER BY created_at ASC, rowid ASC", id)
      .map((row) => row.id);
    this.db.run(
      `UPDATE sessions
          SET status = ?, item_count = ?, done_count = ?, cancelled_count = ?, failed_count = ?,
              input_tokens = ?, output_tokens = ?, cost_usd = ?, task_ids_json = ?,
              finished_at = CASE WHEN ? = 0 THEN COALESCE(finished_at, ?) ELSE NULL END
        WHERE id = ?`,
      status,
      Number(counts.item_count ?? 0),
      Number(counts.done_count ?? 0),
      Number(counts.cancelled_count ?? 0),
      failed,
      Number(usage?.input_tokens ?? 0),
      Number(usage?.output_tokens ?? 0),
      Number(usage?.cost_usd ?? 0),
      JSON.stringify(taskIds),
      open,
      nowIso(),
      id,
    );
    return this.getSession(id);
  }

  /**
   * Insert a Task Item. Returns `undefined` when the (monitorId, externalId)
   * pair already exists — the unique index makes routing idempotent.
   */
  insertTask(input: {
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
    priority?: number;
    status?: TaskStatus;
    demo?: boolean;
  }): Task | undefined {
    const monitor = input.monitorId ? this.getMonitor(input.monitorId) : undefined;
    const triggerKind: TaskTriggerKind =
      input.triggerKind ??
      (input.monitorId ? "monitor" : input.scheduleId ? "schedule" : input.originChatSessionId ? "chat_oneoff" : "manual");
    const originChatSessionId = input.originChatSessionId ?? monitor?.originChatSessionId;
    const autoTags: string[] = [
      `trigger:${triggerKind}`,
      ...(input.monitorId ? [`monitor:${input.monitorId}`] : []),
      ...(originChatSessionId ? [`chat:${originChatSessionId}`] : []),
      ...(input.scheduleId ? [`schedule:${input.scheduleId}`] : []),
      ...(input.eventId ? [`event:${input.eventId}`] : []),
      ...(input.sourceId ? [`source:${input.sourceId}`] : []),
      ...(input.provenanceTags ?? []),
    ];
    const provenanceTags = normalizeProvenanceTags(autoTags);
    const task: Task = {
      id: uid("task"),
      monitorId: input.monitorId,
      sessionId: input.sessionId,
      sourceId: input.sourceId,
      sourceName: input.sourceName,
      eventId: input.eventId,
      triggerKind,
      originChatSessionId,
      scheduleId: input.scheduleId,
      provenanceTags,
      externalId: input.externalId,
      title: input.title,
      url: input.url,
      abstract: input.abstract,
      publishedAt: input.publishedAt,
      instruction: input.instruction,
      status: input.status ?? "queued",
      priority: input.priority ?? 0,
      attempts: 0,
      createdAt: nowIso(),
      demo: input.demo,
    };
    const result = this.db.run(
      `INSERT OR IGNORE INTO tasks
        (id, monitor_id, session_id, source_id, source_name, event_id, trigger_kind, origin_chat_session_id,
         schedule_id, provenance_tags_json, external_id, title, url, abstract, published_at, instruction,
         status, priority, attempts, demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      task.id,
      input.monitorId ?? null,
      input.sessionId ?? null,
      input.sourceId,
      input.sourceName,
      input.eventId ?? null,
      task.triggerKind ?? null,
      task.originChatSessionId ?? null,
      task.scheduleId ?? null,
      task.provenanceTags ? JSON.stringify(task.provenanceTags) : null,
      input.externalId,
      input.title,
      input.url,
      input.abstract ?? null,
      input.publishedAt ?? null,
      input.instruction ?? null,
      task.status,
      task.priority ?? 0,
      0,
      input.demo ? 1 : 0,
      task.createdAt,
    );
    if (result.changes === 0) return undefined;
    return task;
  }

  updateTask(id: string, patch: Partial<Task>): Task | undefined {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(TASK_PATCH_COLUMNS)) {
      if (!(key in patch)) continue;
      const value = (patch as Record<string, unknown>)[key];
      // `demo` is NOT NULL with a default; an absent flag means "leave it".
      if (key === "demo" && value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(typeof value === "boolean" ? (value ? 1 : 0) : (value ?? null));
    }
    if (!sets.length) return this.getTask(id);
    values.push(id);
    this.db.run(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, ...values);
    return this.getTask(id);
  }

  /** Bookmark toggle that also maintains the manual order (newest last). */
  setBookmarked(id: string, value: boolean): Task | undefined {
    const task = this.getTask(id);
    if (!task) return undefined;
    if (!value) {
      this.db.run("UPDATE tasks SET bookmarked = 0, bookmarked_at = NULL, bookmark_rank = 0 WHERE id = ?", id);
      return this.getTask(id);
    }
    if (task.bookmarked) return task;
    const row = this.db.get<{ n: number }>("SELECT COALESCE(MAX(bookmark_rank), 0) AS n FROM tasks WHERE bookmarked = 1");
    const rank = Number(row?.n ?? 0) + 1;
    this.db.run(
      "UPDATE tasks SET bookmarked = 1, bookmarked_at = ?, bookmark_rank = ? WHERE id = ?",
      nowIso(),
      rank,
      id,
    );
    return this.getTask(id);
  }

  /** Persist a manual ordering for bookmarked results (1-based). */
  reorderBookmarks(ids: string[]): number {
    const clean = [...new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0))];
    let updated = 0;
    this.db.transaction(() => {
      let rank = 1;
      for (const id of clean) {
        const res = this.db.run("UPDATE tasks SET bookmark_rank = ? WHERE id = ? AND bookmarked = 1", rank, id);
        if (res.changes > 0) {
          rank += 1;
          updated += 1;
        }
      }
    });
    return updated;
  }

  /** Pause or resume many monitors at once (group-level actions). */
  setMonitorsEnabled(ids: string[], enabled: boolean): { updated: string[]; missing: string[] } {
    const updated: string[] = [];
    const missing: string[] = [];
    this.db.transaction(() => {
      for (const id of ids) {
        const monitor = this.getMonitor(id);
        if (!monitor) {
          missing.push(id);
          continue;
        }
        this.db.run("UPDATE monitors SET enabled = ? WHERE id = ?", enabled ? 1 : 0, id);
        updated.push(id);
      }
    });
    return { updated, missing };
  }

  /** Append the same note to several monitors' criteria (group-level edit). */
  appendMonitorsIntent(ids: string[], text: string): { updated: string[]; skipped: string[]; missing: string[] } {
    const updated: string[] = [];
    const skipped: string[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      const monitor = this.getMonitor(id);
      if (!monitor) {
        missing.push(id);
        continue;
      }
      const next = appendIntentLine(monitor.intent, text);
      if (next === monitor.intent) {
        skipped.push(id);
        continue;
      }
      this.updateMonitor(id, { intent: next, intentSource: "group", clearPending: true, lastBatchAt: null });
      updated.push(id);
    }
    return { updated, skipped, missing };
  }

  /** Free-text search over stored results (title / summary / skip reason). */
  searchTasks(query: string, limit = 20): Task[] {
    const clean = query.trim();
    if (!clean) return [];
    const escaped = clean.replace(/[!%_]/g, "!$&");
    const pattern = `%${escaped}%`;
    return this.db
      .all<TaskRow>(
        `SELECT * FROM tasks
          WHERE title LIKE ? ESCAPE '!' OR summary LIKE ? ESCAPE '!' OR cancel_reason LIKE ? ESCAPE '!'
          ORDER BY created_at DESC LIMIT ?`,
        pattern,
        pattern,
        pattern,
        Math.max(1, Math.min(50, limit)),
      )
      .map(taskFromRow);
  }

  countTasksForMonitorSince(monitorId: string, sinceIso: string): number {
    const row = this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM tasks WHERE monitor_id = ? AND created_at >= ?",
      monitorId,
      sinceIso,
    );
    return Number(row?.n ?? 0);
  }

  /** Titles of the most recent finished items for a monitor (near-duplicate guard, no transcript). */
  recentDoneTitles(monitorId: string | undefined, excludeTaskId: string | undefined, limit = 5): Array<{ externalId: string; title: string }> {
    if (!monitorId) return [];
    return this.db
      .all<{ external_id: string; title: string }>(
        `SELECT external_id, title FROM tasks
          WHERE monitor_id = ? AND status = 'done' AND id != ?
          ORDER BY finished_at DESC LIMIT ?`,
        monitorId,
        excludeTaskId ?? "",
        limit,
      )
      .map((row) => ({ externalId: row.external_id, title: row.title }));
  }

  countRunningForMonitor(monitorId: string): number {    const row = this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM tasks WHERE monitor_id = ? AND status = 'running'",
      monitorId,
    );
    return Number(row?.n ?? 0);
  }

  // ---------------------------------------------------------------------- chat

  listChatSessions(): ChatSession[] {
    // Workbench conversations are shown in the chat rail too; the caller can
    // mark them with the workbench metadata. They stay regular chat sessions
    // here so opening one still uses the same message/history APIs.
    const rows = this.db.all<{ id: string; title: string; pinned: number; created_at: string; updated_at: string }>(
      "SELECT id, title, pinned, created_at, updated_at FROM chat_sessions ORDER BY pinned DESC, updated_at DESC",
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  createChatSession(title = "新对话"): ChatSession {
    const now = nowIso();
    const session: ChatSession = { id: uid("chat"), title, pinned: false, createdAt: now, updatedAt: now };
    this.db.run(
      "INSERT INTO chat_sessions (id, title, pinned, created_at, updated_at) VALUES (?, ?, 0, ?, ?)",
      session.id,
      session.title,
      session.createdAt,
      session.updatedAt,
    );
    return session;
  }

  getChatSession(id: string): ChatSession | undefined {
    // Direct lookup: workbench sessions are filtered out of listChatSessions()
    // but must still be readable by their own workbench.
    const row = this.db.get<{ id: string; title: string; pinned: number; created_at: string; updated_at: string }>(
      "SELECT id, title, pinned, created_at, updated_at FROM chat_sessions WHERE id = ?",
      id,
    );
    if (!row) return undefined;
    return {
      id: row.id,
      title: row.title,
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  latestChatSession(): ChatSession | undefined {
    // Fallback for a chat request with no explicit session: never attach an
    // ordinary chat turn to a workbench conversation. Workbench chats are
    // still listed in the rail, but selected explicitly by their workbench.
    const row = this.db.get<{ id: string; title: string; pinned: number; created_at: string; updated_at: string }>(
      `SELECT id, title, pinned, created_at, updated_at
         FROM chat_sessions
        WHERE id NOT IN (SELECT chat_session_id FROM workbenches WHERE chat_session_id IS NOT NULL)
        ORDER BY pinned DESC, updated_at DESC
        LIMIT 1`,
    );
    if (!row) return undefined;
    return {
      id: row.id,
      title: row.title,
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  setChatSessionPinned(id: string, pinned: boolean): ChatSession | undefined {
    this.db.run("UPDATE chat_sessions SET pinned = ? WHERE id = ?", pinned ? 1 : 0, id);
    return this.getChatSession(id);
  }

  renameChatSession(id: string, title: string): ChatSession | undefined {
    const clean = title.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!clean) return undefined;
    this.db.run("UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?", clean, nowIso(), id);
    return this.getChatSession(id);
  }

  deleteChatSession(id: string): void {
    this.db.run("DELETE FROM chat_messages WHERE session_id = ?", id);
    this.db.run("DELETE FROM chat_sessions WHERE id = ?", id);
  }

  listChat(limit = CHAT_CAP, sessionId?: string): ChatMessage[] {
    const id = sessionId ?? this.latestChatSession()?.id;
    if (!id) return [];
    const rows = this.db.all<ChatRow>(
      "SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?",
      id,
      limit,
    );
    return rows.reverse().map((row) => ({
      id: row.id,
      sessionId: row.session_id ?? undefined,
      role: row.role as ChatMessage["role"],
      text: row.text,
      createdAt: row.created_at,
      thinking: row.thinking ?? undefined,
      tools: parseJson<ChatMessage["tools"]>(row.tools_json, undefined),
      usage: parseJson<ChatMessage["usage"]>(row.usage_json, undefined),
      context: parseJson<ChatMessage["context"]>(row.context_json, undefined),
      probe: parseJson<ChatMessage["probe"]>(row.probe_json, undefined),
    }));
  }

  addChat(message: ChatMessage): void {
    const sessionId = message.sessionId ?? this.latestChatSession()?.id ?? this.createChatSession().id;
    this.db.run(
      "INSERT INTO chat_messages (id, session_id, role, text, created_at, thinking, tools_json, usage_json, context_json, probe_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      message.id,
      sessionId,
      message.role,
      message.text,
      message.createdAt,
      message.thinking ?? null,
      message.tools ? JSON.stringify(message.tools) : null,
      message.usage ? JSON.stringify(message.usage) : null,
      message.context ? JSON.stringify(message.context) : null,
      message.probe ? JSON.stringify(message.probe) : null,
    );
    this.db.run("UPDATE chat_sessions SET updated_at = ? WHERE id = ?", message.createdAt, sessionId);
    if (message.role === "user") {
      const session = this.getChatSession(sessionId);
      if (session && (session.title === "新对话" || !session.title.trim())) {
        this.renameChatSession(sessionId, message.text.replace(/\s+/g, " ").trim().slice(0, 24) || "新对话");
      }
    }
    this.db.run(
      "DELETE FROM chat_messages WHERE session_id = ? AND rowid NOT IN (SELECT rowid FROM chat_messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?)",
      sessionId,
      sessionId,
      CHAT_CAP,
    );
  }

  // ------------------------------------------------------------------ defaults

  private ensureDefaults(): void {
    if (this.db.count("sources") === 0) {
      for (const source of defaultSources()) {
        this.addSource({ ...source, id: source.id });
      }
    }
    if (this.db.count("chat_sessions") === 0) {
      this.createChatSession();
    }
    this.db.run("UPDATE chat_sessions SET title = ? WHERE title LIKE ?", "默认对话", "我是 Heron%");
    if (this.db.count("chat_messages") === 0) {
      this.addChat(welcomeMessage());
    }
    if (this.db.count("settings") === 0) {
      this.updateSettings({
        provider: DEFAULT_PROVIDER,
        model: DEFAULT_MODEL,
        demoMode: process.env.DEMO_MODE === "1",
      });
    }
  }

  /**
   * One-time import of the v0.0.1 `state.json` document. The old file is kept
   * next to the database as `.migrated` so a downgrade is still possible.
   */
  private importLegacyState(): void {
    const legacyPath = path.join(this.dir, "state.json");
    if (!fs.existsSync(legacyPath)) return;
    if (this.db.count("sources") > 0) return;

    let legacy: {
      sources?: Source[];
      monitors?: Monitor[];
      tasks?: Task[];
      chat?: ChatMessage[];
      settings?: AppSettings;
    };
    try {
      legacy = JSON.parse(fs.readFileSync(legacyPath, "utf8")) as typeof legacy;
    } catch {
      return;
    }

    this.db.transaction(() => {
      for (const source of legacy.sources ?? []) {
        this.db.run(
          "INSERT OR IGNORE INTO sources (id, name, type, config_json, created_at, last_checked_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?)",
          source.id,
          source.name,
          source.type,
          JSON.stringify(source.config ?? {}),
          nowIso(),
          source.lastChecked ?? null,
          source.lastError ?? null,
        );
        for (const key of source.seen ?? []) {
          this.db.run(
            "INSERT OR IGNORE INTO source_seen (source_id, dedupe_key, first_seen_at) VALUES (?, ?, ?)",
            source.id,
            key,
            nowIso(),
          );
        }
      }
      for (const monitor of legacy.monitors ?? []) {
        const volume = normalizeVolumePolicy(monitor.volume, monitor.sourceIds ?? [], this.listSources());
        this.db.run(
          "INSERT OR IGNORE INTO monitors (id, name, intent, source_ids_json, enabled, volume_json, created_at, last_batch_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          monitor.id,
          monitor.name,
          monitor.intent,
          JSON.stringify(monitor.sourceIds ?? []),
          monitor.enabled ? 1 : 0,
          JSON.stringify(volume),
          monitor.createdAt ?? nowIso(),
          monitor.lastBatchAt ?? null,
        );
        for (const item of monitor.pending ?? []) {
          this.db.run(
            `INSERT OR IGNORE INTO pending_items (monitor_id, source_id, source_name, external_id, title, url, abstract, published_at, discovered_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            monitor.id,
            item.sourceId,
            item.sourceName,
            item.externalId,
            item.title,
            item.url,
            item.abstract ?? null,
            item.publishedAt ?? null,
            item.discoveredAt ?? nowIso(),
          );
        }
      }
      for (const task of (legacy.tasks ?? []).slice(-TASK_CAP)) {
        this.db.run(
          `INSERT OR IGNORE INTO tasks
            (id, monitor_id, source_id, source_name, external_id, title, url, abstract, published_at,
             status, summary, error, cancel_reason, demo, created_at, started_at, finished_at, run_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          task.id,
          task.monitorId ?? null,
          task.sourceId,
          task.sourceName,
          task.externalId,
          task.title,
          task.url,
          task.abstract ?? null,
          task.publishedAt ?? null,
          task.status,
          task.summary ?? null,
          task.error ?? null,
          task.cancelReason ?? null,
          task.demo ? 1 : 0,
          task.createdAt,
          task.startedAt ?? null,
          task.finishedAt ?? null,
          task.runId ?? null,
        );
      }
      for (const message of (legacy.chat ?? []).slice(-CHAT_CAP)) {
        this.db.run(
          "INSERT OR IGNORE INTO chat_messages (id, role, text, created_at, thinking, tools_json) VALUES (?, ?, ?, ?, ?, ?)",
          message.id,
          message.role,
          message.text,
          message.createdAt,
          message.thinking ?? null,
          message.tools ? JSON.stringify(message.tools) : null,
        );
      }
    });

    if (legacy.settings) this.updateSettings(legacy.settings);
    try {
      fs.renameSync(legacyPath, `${legacyPath}.migrated`);
    } catch {
      // best effort; the import is idempotent because sources are keyed by id
    }
  }

  // ---------------------------------------------------------------- tool audit

  recordToolCall(input: {
    id: string;
    runId?: string;
    taskId?: string;
    monitorId?: string;
    name: string;
    args: Record<string, unknown>;
    status: ToolCallRecord["status"];
    error?: string;
    outputChars: number;
    durationMs: number;
    createdAt: string;
  }): void {
    this.db.run(
      `INSERT INTO tool_calls (id, run_id, task_id, monitor_id, name, args_json, status, error, output_chars, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.runId ?? null,
      input.taskId ?? null,
      input.monitorId ?? null,
      input.name,
      JSON.stringify(input.args),
      input.status,
      input.error ?? null,
      input.outputChars,
      input.durationMs,
      input.createdAt,
    );
  }

  listToolCalls(limit = 50): ToolCallRecord[] {
    return this.db
      .all<{
        id: string;
        run_id: string | null;
        task_id: string | null;
        monitor_id: string | null;
        name: string;
        args_json: string | null;
        status: string;
        error: string | null;
        output_chars: number;
        duration_ms: number;
        created_at: string;
      }>("SELECT * FROM tool_calls ORDER BY created_at DESC LIMIT ?", limit)
      .map((row) => ({
        id: row.id,
        runId: row.run_id ?? undefined,
        taskId: row.task_id ?? undefined,
        monitorId: row.monitor_id ?? undefined,
        name: row.name,
        args: row.args_json ?? undefined,
        status: row.status as ToolCallRecord["status"],
        error: row.error ?? undefined,
        outputChars: row.output_chars,
        durationMs: row.duration_ms,
        createdAt: row.created_at,
      }));
  }

  toolCallStats(sinceIso: string): { total: number; denied: number } {
    const row = this.db.get<{ total: number; denied: number }>(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'denied' THEN 1 ELSE 0 END) AS denied FROM tool_calls WHERE created_at >= ?",
      sinceIso,
    );
    return { total: Number(row?.total ?? 0), denied: Number(row?.denied ?? 0) };
  }

  // -------------------------------------------------------------- maintenance

  /**
   * Retention is time-based, not count-based: a commercial install should keep
   * a quarter of history for related-task lookup instead of silently dropping
   * the 201st task.
   */
  pruneRetention(
    options: { taskDays?: number; eventDays?: number; chatKeep?: number } = {},
    now = new Date(),
  ): { tasks: number; events: number; runs: number; toolCalls: number; chat: number } {
    const clampPositive = (raw: unknown, fallback: number): number => {
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
    };
    const taskDays = clampPositive(options.taskDays ?? process.env.TASK_RETENTION_DAYS, 90);
    const eventDays = clampPositive(options.eventDays ?? process.env.EVENT_RETENTION_DAYS, 30);
    const chatKeep = clampPositive(options.chatKeep ?? process.env.CHAT_KEEP, 200);
    const baseMs = Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
    const taskCutoff = new Date(baseMs - taskDays * 86_400_000).toISOString();
    const eventCutoff = new Date(baseMs - eventDays * 86_400_000).toISOString();

    const tasks = this.db.run(
      "DELETE FROM tasks WHERE created_at < ? AND status IN ('done', 'cancelled', 'failed') AND COALESCE(bookmarked, 0) = 0",
      taskCutoff,
    ).changes;
    const events = this.db.run(
      "DELETE FROM events WHERE received_at < ? AND status != 'new'",
      eventCutoff,
    ).changes;
    const runs = this.db.run("DELETE FROM runs WHERE started_at < ?", taskCutoff).changes;
    const toolCalls = this.db.run("DELETE FROM tool_calls WHERE created_at < ?", eventCutoff).changes;
    const chat = this.db.run(
      "DELETE FROM chat_messages WHERE rowid NOT IN (SELECT rowid FROM chat_messages ORDER BY created_at DESC LIMIT ?)",
      chatKeep,
    ).changes;
    return { tasks, events, runs, toolCalls, chat };
  }

  /** Consistent online backup using SQLite's VACUUM INTO. */
  backupTo(dir: string, now = new Date()): { path: string; bytes: number } {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `alwayson-${stamp}.db`);
    this.db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    const bytes = fs.statSync(file).size;
    return { path: file, bytes };
  }

  /** Keep the newest N backups, delete the rest. */
  pruneBackups(dir: string, keep = 7): number {
    if (!fs.existsSync(dir)) return 0;
    const safeKeep = Number.isFinite(keep) ? Math.max(1, Math.floor(keep)) : 7;
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith("alwayson-") && name.endsWith(".db"))
      .sort()
      .reverse();
    let removed = 0;
    for (const name of files.slice(safeKeep)) {
      try {
        fs.rmSync(path.join(dir, name));
        removed += 1;
      } catch {
        // best effort
      }
    }
    return removed;
  }

  close(): void {
    this.db.close();
  }
}

export type { SourceItem };
