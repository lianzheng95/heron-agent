import { writePrivateJson } from "./private-json.js";
import { textBrief } from "./workbench/brief.js";
import fs from "node:fs";
import path from "node:path";
import { Db } from "./db.js";
import { nowIso, uid } from "./clock.js";
import { MAX_PENDING_ITEMS, normalizeVolumePolicy } from "./volume.js";
import { defaultModel, defaultProvider, getProvider, hasProviderEnv, providerModels } from "./providers.js";
import { appendIntentLine } from "./intent-note.js";
import { nextOccurrence, parseFrequency, parseTimeOfDay } from "./schedules.js";
import { mirrorChatMessage, mirrorTaskResult, systemDirOf, userFilesDir } from "./user-layout.js";
import { isSourceType } from "./types.js";
import type {
  AccountRecord,
  AgentPlaybook,
  ApiConnection,
  AppConfig,
  AppSettings,
  AppState,
  AutomationItem,
  BookmarkedChatMessage,
  ChatEntityRef,
  ChatMessage,
  ChatSession,
  ChatTaskCard,
  CustomProviderConfig,
  CustomSkill,
  EvolutionCommitRecord,
  IdentityBinding,
  IntentBacktestSummary,
  IntentHistoryEntry,
  InternalEvolutionProposal,
  InternalProposalKind,
  Monitor,
  MonitorOriginType,
  MonitorOutput,
  MonitorOutputChannel,
  OwnerProfile,
  PendingItem,
  Schedule,
  ScheduleFrequency,
  Session,
  Source,
  TaskConfigSnapshot,
  SourceConfig,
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

/**
 * Mask an API key so the user can recognize which key is saved (first few chars +
 * `*`s in the middle + last few chars) without ever leaking the full credential.
 */
export function maskApiKey(rawKey: string | undefined | null): string {
  const key = String(rawKey ?? "").trim();
  if (!key) return "";
  if (key.length >= 16 && key.startsWith("sk-")) {
    return `${key.slice(0, 6)}********${key.slice(-4)}`;
  }
  if (key.length >= 12) {
    return `${key.slice(0, 4)}********${key.slice(-4)}`;
  }
  if (key.length >= 8) {
    return `${key.slice(0, 3)}******${key.slice(-3)}`;
  }
  if (key.length >= 5) {
    return `${key.slice(0, 2)}****${key.slice(-2)}`;
  }
  return `${key.slice(0, 1)}****`;
}

/**
 * `deepseek-chat` was shipped as the default DeepSeek model by older builds even
 * though the DeepSeek API never served it. `deepseek-flash` is the real chat
 * model that replaces it in both the catalog and persisted settings.
 */
export const LEGACY_DEEPSEEK_MODEL = "deepseek-chat";
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-flash";

/** Map a persisted model id onto its replacement, but only for built-in DeepSeek. */
function replaceLegacyDeepseekModel(provider: string | undefined, model: string | undefined): string | undefined {
  return provider === "deepseek" && model === LEGACY_DEEPSEEK_MODEL ? DEEPSEEK_DEFAULT_MODEL : undefined;
}

const TASK_CAP = 200;
const CHAT_CAP = 100;
const SEEN_WINDOW = 20;

export const DEFAULT_MONITOR_OUTPUT: MonitorOutput = { channel: "local", notify: "always" };

const PLUGIN_DELIVERY_CHANNELS = new Set<MonitorOutputChannel>([
  "dingtalk_app",
  "wecom_app",
]);

/** Always return a usable delivery policy; reject nonsense by falling back. */
export function normalizeMonitorOutput(input: unknown): MonitorOutput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ...DEFAULT_MONITOR_OUTPUT };
  const value = input as Record<string, unknown>;
  const notify = value.notify === "approval" ? "approval" : "always";
  const rawChannel = typeof value.channel === "string" ? value.channel : "local";
  if (rawChannel === "feishu") {
    const chatId = typeof value.chatId === "string" ? value.chatId.trim() : "";
    return chatId ? { channel: "feishu", chatId, notify } : { channel: "local", notify };
  }
  if (PLUGIN_DELIVERY_CHANNELS.has(rawChannel as MonitorOutputChannel)) {
    const target = typeof value.target === "string" ? value.target.trim() : "";
    return {
      channel: rawChannel as MonitorOutputChannel,
      ...(target ? { target } : {}),
      notify,
    };
  }
  const webhookUrl = typeof value.webhookUrl === "string" ? value.webhookUrl.trim() : "";
  const channel = rawChannel === "webhook" && webhookUrl ? "webhook" : "local";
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

export function parseConnectionSpec(spec?: string | null): { connId: string; modelOverride?: string } | undefined {
  const clean = typeof spec === "string" ? spec.trim() : "";
  if (!clean) return undefined;
  const sep = clean.indexOf("::");
  if (sep < 0) return { connId: clean };
  const connId = clean.slice(0, sep).trim();
  const modelOverride = clean.slice(sep + 2).trim() || undefined;
  if (!connId) return undefined;
  return { connId, ...(modelOverride ? { modelOverride } : {}) };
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
  workspace_dir: string | null;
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
  workspace_dir: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface ScheduleRow {
  id: string;
  name: string | null;
  group_name: string | null;
  instruction: string;
  time_of_day: string;
  frequency: string;
  weekday: number | null;
  enabled: number;
  next_at: string;
  last_run_at: string | null;
  tools_json: string | null;
  output_json: string | null;
  workspace_dir: string | null;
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
  const validOrigin =
    row.origin_type === "chat" ||
    row.origin_type === "manual" ||
    row.origin_type === "template" ||
    row.origin_type === "evolution"
      ? row.origin_type
      : undefined;
  return {
    id: row.id,
    name: row.name ?? undefined,
    group: row.group_name ?? undefined,
    instruction: row.instruction,
    timeOfDay: row.time_of_day,
    frequency: row.frequency as ScheduleFrequency,
    weekday: row.weekday ?? undefined,
    enabled: Boolean(row.enabled),
    nextAt: row.next_at,
    lastRunAt: row.last_run_at ?? undefined,
    tools: parseJson<string[] | undefined>(row.tools_json, undefined),
    output: row.output_json ? normalizeMonitorOutput(parseJson<unknown>(row.output_json, undefined)) : undefined,
    workspaceDir: row.workspace_dir ?? undefined,
    originType: validOrigin,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    provenanceTags,
    createdAt: row.created_at,
  };
}

interface ChatRow {
  id: string;
  session_id: string | null;
  role: string;
  text: string;
  created_at: string;
  thinking: string | null;
  tools_json: string | null;
  usage_json: string | null;
  context_json: string | null;
  references_json: string | null;
  task_card_json: string | null;
  probe_json: string | null;
  bookmarked?: number | null;
  bookmarked_at?: string | null;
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
    workspaceDir: row.workspace_dir ?? undefined,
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
  workspaceDir: "workspace_dir",
};

/**
 * Persistence facade. SQLite is the source of truth; `state` returns a fresh
 * snapshot so HTTP handlers can serialise it without holding a live reference
 * that could drift from the database.
 */
export class Store {
  readonly dir: string;
  /** `<userDir>/.heron` — database, config, account, backups, traces. */
  readonly systemDir: string;
  readonly dbPath: string;
  readonly configPath: string;
  readonly accountPath: string;
  readonly db: Db;
  config: AppConfig;
  /** Immutable local identity behind this data directory. */
  readonly account: AccountRecord;

  // An isolated evaluation store can shorten recurring local schedules without
  // changing the system clock, frequency, production settings or HTTP surface.
  usesSchedulePolicy(spec:Pick<Schedule,"frequency"|"output">) {
    return !!this.schedulePolicy && spec.frequency!=="once" && (spec.output?.channel??"local")==="local";
  }
  private nextScheduleAt(spec: Pick<Schedule, "timeOfDay" | "frequency" | "weekday" | "output">, now: Date) {
    const nominal = nextOccurrence(spec, now);
    if (!this.usesSchedulePolicy(spec)) return nominal;
    return this.schedulePolicy?.(spec, now, nominal) ?? nominal;
  }

  constructor(dir = process.env.DATA_DIR || path.resolve(process.cwd(), "data"),
    private readonly schedulePolicy?: (spec: Pick<Schedule, "timeOfDay" | "frequency" | "weekday">, now: Date, nominal: Date) => Date) {
    this.dir = dir;
    this.systemDir = systemDirOf(dir);
    fs.mkdirSync(this.systemDir, { recursive: true, mode: 0o700 });
    this.dbPath = path.join(this.systemDir, "alwayson.db");
    this.configPath = path.join(this.systemDir, "config.json");
    this.accountPath = path.join(this.systemDir, "account.json");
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
    writePrivateJson(this.accountPath, account);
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
    const provider = map.get("provider") ?? DEFAULT_PROVIDER;
    const model = map.get("model") ?? DEFAULT_MODEL;
    const rawCustomProviders =
      this.config.customProviders ?? parseJson<CustomProviderConfig[] | undefined>(map.get("customProviders"), undefined) ?? [];
    // Never let a stale `apiKey` field on a custom provider reach AppSettings:
    // credentials are stored per connection in AppConfig and must not be
    // returned by /api/bootstrap or /api/settings.
    const customProviders: CustomProviderConfig[] = rawCustomProviders.map((item) => ({
      id: item.id,
      label: item.label,
      baseUrl: item.baseUrl,
      models: item.models,
      ...(item.requiresKey !== undefined ? { requiresKey: item.requiresKey } : {}),
    }));
    // Multi-API registry: fall back to the legacy single-provider config only
    // when the user has never saved the registry (an explicitly emptied []
    // registry must stay empty instead of resurrecting legacy keys).
    const hasStoredConnections = map.has("apiConnections");
    const storedConnections = parseJson<ApiConnection[]>(map.get("apiConnections"), []);
    const apiConnections = hasStoredConnections
      ? storedConnections
      : this.deriveLegacyApiConnections(provider, model);
    const storedActiveId = map.get("activeConnectionId") || undefined;
    const activeConnectionId =
      (storedActiveId && apiConnections.some((connection) => connection.id === storedActiveId)
        ? storedActiveId
        : undefined) ??
      apiConnections.find((connection) => connection.provider === provider && connection.model === model)?.id ??
      apiConnections.find((connection) => connection.provider === provider)?.id ??
      apiConnections[0]?.id;
    const storedBgConnId = map.get("backgroundConnectionId") || this.config.backgroundConnectionId || undefined;
    const parsedStoredBg = parseConnectionSpec(storedBgConnId);
    const backgroundConnectionId =
      storedBgConnId && parsedStoredBg && apiConnections.some((connection) => connection.id === parsedStoredBg.connId)
        ? storedBgConnId
        : undefined;
    return {
      provider,
      model,
      apiConnections,
      activeConnectionId,
      backgroundConnectionId,
      backgroundProvider: map.get("backgroundProvider") || this.config.backgroundProvider || undefined,
      backgroundModel: map.get("backgroundModel") || this.config.backgroundModel || undefined,
      customProviders,
      defaultWorkspaceDir: map.get("defaultWorkspaceDir") || undefined,
      recentWorkspaces: this.config.recentWorkspaces ?? parseJson<string[]>(map.get("recentWorkspaces"), []),
      watchedDirs: parseJson<string[]>(map.get("watchedDirs"), []),
      localFilePerceptionEnabled: map.get("localFilePerceptionEnabled") !== "0",
      sourceRepoPath: map.get("sourceRepoPath") || this.config.sourceRepoPath || undefined,
      demoMode: map.get("demoMode") === "1",
      paused: map.get("paused") === "1",
      quietStart: map.get("quietStart") ?? "",
      quietEnd: map.get("quietEnd") ?? "",
      dailyCostCapUsd: Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 0,
      briefingDailyEnabled: map.get("briefingDailyEnabled") === "1",
      briefingDailyTime: map.get("briefingDailyTime") || "09:00",
      briefingWeeklyEnabled: map.get("briefingWeeklyEnabled") === "1",
      briefingWeeklyDay: Number.isFinite(Number(map.get("briefingWeeklyDay")))
        ? Math.max(0, Math.min(6, Number(map.get("briefingWeeklyDay"))))
        : 1,
      briefingWeeklyTime: map.get("briefingWeeklyTime") || "09:00",
    };
  }

  /**
   * Materialise one connection per known provider credential when the user has
   * not saved the multi-API registry yet. This is derived on read (never
   * persisted by itself) so upgrading an existing install immediately shows its
   * registered keys; ids are stable per provider so activating/saving migrates
   * the registry in place instead of duplicating entries.
   */
  private deriveLegacyApiConnections(provider: string, model: string): ApiConnection[] {
    const customProviders = this.config.customProviders ?? [];
    const now = nowIso();
    const seen = new Set<string>();
    const connections: ApiConnection[] = [];
    const push = (providerId: string, label: string, modelId: string) => {
      if (seen.has(providerId)) return;
      seen.add(providerId);
      connections.push({
        id: `conn_${providerId}`,
        name: label,
        provider: providerId,
        model: modelId,
        createdAt: now,
        updatedAt: now,
      });
    };
    const current = getProvider(provider, customProviders, this.config.ollamaBaseUrl);
    if (
      current.keyless ||
      this.config.keys?.[current.id]?.trim() ||
      this.config.connectionKeys?.[`conn_${current.id}`]?.trim()
    ) {
      push(current.id, current.label, model);
    }
    for (const cp of customProviders) {
      if (!cp.requiresKey || this.config.keys?.[cp.id] || this.config.connectionKeys?.[`conn_${cp.id}`]) {
        push(cp.id, cp.label || cp.id, cp.models[0] || "gpt-4o-mini");
      }
    }
    for (const providerId of Object.keys(this.config.keys ?? {})) {
      if (providerId === current.id) continue;
      const info = getProvider(providerId, customProviders, this.config.ollamaBaseUrl);
      if (info.id !== providerId) continue; // unknown provider id
      push(info.id, info.label, providerModels(info.id, customProviders)[0] || model);
    }
    return connections;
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
      apiConnections: merged.apiConnections ?? [],
      activeConnectionId:
        typeof merged.activeConnectionId === "string" && merged.activeConnectionId ? merged.activeConnectionId : undefined,
      backgroundConnectionId:
        typeof merged.backgroundConnectionId === "string" && merged.backgroundConnectionId
          ? merged.backgroundConnectionId
          : undefined,
    };
    // Changing the active provider through a legacy caller (e.g. onboarding)
    // keeps the registry in sync: point at the connection using that provider.
    if (patch.provider !== undefined && patch.activeConnectionId === undefined) {
      const match = next.apiConnections!.find((connection) => connection.provider === next.provider);
      next.activeConnectionId = match?.id;
    }
    if (next.activeConnectionId && !next.apiConnections!.some((connection) => connection.id === next.activeConnectionId)) {
      next.activeConnectionId = undefined;
    }
    const parsedNextBg = parseConnectionSpec(next.backgroundConnectionId);
    if (
      next.backgroundConnectionId &&
      (!parsedNextBg || !next.apiConnections!.some((connection) => connection.id === parsedNextBg.connId))
    ) {
      next.backgroundConnectionId = undefined;
    }
    const put = (key: string, value: string) =>
      this.db.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        value,
      );
    const shouldPersistConnections =
      patch.apiConnections !== undefined ||
      (next.apiConnections?.length ?? 0) > 0 ||
      this.db.get<{ one: number }>("SELECT 1 AS one FROM settings WHERE key = 'apiConnections' LIMIT 1") !== undefined;
    this.db.transaction(() => {
      put("provider", next.provider);
      put("model", next.model);
      if (shouldPersistConnections) {
        put("apiConnections", JSON.stringify(next.apiConnections ?? []));
      }
      put("activeConnectionId", next.activeConnectionId ?? "");
      put("backgroundConnectionId", next.backgroundConnectionId ?? "");
      put("backgroundProvider", next.backgroundProvider ?? "");
      put("backgroundModel", next.backgroundModel ?? "");
      put("defaultWorkspaceDir", next.defaultWorkspaceDir ?? "");
      put("sourceRepoPath", next.sourceRepoPath ?? "");
      put("demoMode", next.demoMode ? "1" : "0");
      put("paused", next.paused ? "1" : "0");
      put("quietStart", next.quietStart);
      put("quietEnd", next.quietEnd);
      put("dailyCostCapUsd", String(next.dailyCostCapUsd));
      put("briefingDailyEnabled", next.briefingDailyEnabled ? "1" : "0");
      put("briefingDailyTime", next.briefingDailyTime || "09:00");
      put("briefingWeeklyEnabled", next.briefingWeeklyEnabled ? "1" : "0");
      put("briefingWeeklyDay", String(typeof next.briefingWeeklyDay === "number" ? next.briefingWeeklyDay : 1));
      put("briefingWeeklyTime", next.briefingWeeklyTime || "09:00");
      if (next.customProviders !== undefined) {
        put("customProviders", JSON.stringify(next.customProviders));
      }
      if (next.recentWorkspaces !== undefined) {
        put("recentWorkspaces", JSON.stringify(next.recentWorkspaces));
      }
      if (next.watchedDirs !== undefined) {
        put("watchedDirs", JSON.stringify(next.watchedDirs));
      }
      if (next.localFilePerceptionEnabled !== undefined) {
        put("localFilePerceptionEnabled", next.localFilePerceptionEnabled === false ? "0" : "1");
      }
    });
    return next;
  }

  /**
   * v1.0.0 persisted its hardcoded weekly defaults (Sunday 20:00) even when the
   * user never picked them. v1.0.1 defaults to Monday 09:00, so upgrade the
   * stored pair once — but only while the weekly report is disabled, so a real
   * user choice is never overwritten.
   */
  migrateLegacyBriefingDefaults(): boolean {
    const settings = this.getSettings();
    if (settings.briefingWeeklyEnabled) return false;
    if (settings.briefingWeeklyDay !== 0 || settings.briefingWeeklyTime !== "20:00") return false;
    this.updateSettings({ briefingWeeklyDay: 1, briefingWeeklyTime: "09:00" });
    return true;
  }

  /**
   * Older builds stored the non-existent DeepSeek model id `deepseek-chat` as
   * the default model and in API connections (plus the `config.json` overlay,
   * which re-applies settings on every boot). Rewrite the *exact* legacy id to
   * the real `deepseek-flash`, but only for the built-in DeepSeek provider:
   * custom providers and user-typed model ids are never touched. Idempotent —
   * returns the number of rewritten entries, which is 0 on a clean database.
   */
  migrateLegacyModelIds(): number {
    const settings = this.getSettings();
    let rewritten = 0;

    const nextModel = replaceLegacyDeepseekModel(settings.provider, settings.model);
    if (nextModel !== undefined) rewritten += 1;

    const connections = settings.apiConnections ?? [];
    const migratedConnections = connections.map((connection) => {
      const nextConnectionModel = replaceLegacyDeepseekModel(connection.provider, connection.model);
      if (nextConnectionModel === undefined) return connection;
      rewritten += 1;
      return { ...connection, model: nextConnectionModel, updatedAt: nowIso() };
    });

    // Background workers may target a different provider than the chat default.
    const backgroundProvider = settings.backgroundProvider ?? settings.provider;
    const nextBackgroundModel = replaceLegacyDeepseekModel(backgroundProvider, settings.backgroundModel);
    if (nextBackgroundModel !== undefined) rewritten += 1;

    // `applyConfig()` re-applies these values on every boot, so patch the file
    // too — otherwise the next launch would resurrect the dead model id.
    let configChanged = false;
    const nextConfigModel = replaceLegacyDeepseekModel(this.config.provider ?? settings.provider, this.config.model);
    if (nextConfigModel !== undefined) {
      this.config.model = nextConfigModel;
      configChanged = true;
      rewritten += 1;
    }
    const nextConfigBackgroundModel = replaceLegacyDeepseekModel(
      this.config.backgroundProvider ?? this.config.provider ?? settings.provider,
      this.config.backgroundModel,
    );
    if (nextConfigBackgroundModel !== undefined) {
      this.config.backgroundModel = nextConfigBackgroundModel;
      configChanged = true;
      rewritten += 1;
    }
    if (configChanged) this.saveConfig();

    const patch: Partial<AppSettings> = {};
    if (nextModel !== undefined) patch.model = nextModel;
    if (migratedConnections.some((connection, index) => connection !== connections[index])) {
      patch.apiConnections = migratedConnections;
    }
    if (nextBackgroundModel !== undefined) patch.backgroundModel = nextBackgroundModel;
    if (Object.keys(patch).length > 0) this.updateSettings(patch);

    return rewritten;
  }

  rememberWorkspace(dir: string): string[] {    const clean = dir.trim();
    if (!clean) return this.getSettings().recentWorkspaces ?? [];
    const existing = this.getSettings().recentWorkspaces ?? [];
    const deduped = [clean, ...existing.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 12);
    this.config.recentWorkspaces = deduped;
    this.saveConfig();
    this.updateSettings({ recentWorkspaces: deduped });
    return deduped;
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
    writePrivateJson(this.configPath, this.config);
  }

  private activeApiConnection(): ApiConnection | undefined {
    const settings = this.getSettings();
    if (!settings.activeConnectionId) return undefined;
    return settings.apiConnections?.find((connection) => connection.id === settings.activeConnectionId);
  }

  apiKeyFor(provider: string, preferredConnectionId?: string): string | undefined {
    const info = getProvider(provider, this.config.customProviders, this.config.ollamaBaseUrl);
    const settings = this.getSettings();
    const prefId = parseConnectionSpec(preferredConnectionId)?.connId;
    if (prefId) {
      const preferred = settings.apiConnections?.find((connection) => connection.id === prefId);
      if (preferred && preferred.provider === info.id) {
        const preferredKey = this.config.connectionKeys?.[preferred.id]?.trim();
        if (preferredKey) return preferredKey;
      }
    }
    const active = settings.apiConnections?.find((connection) => connection.id === settings.activeConnectionId);
    if (active && active.provider === info.id) {
      const connectionKey = this.config.connectionKeys?.[active.id]?.trim();
      if (connectionKey) return connectionKey;
    }
    // Background workers may target another provider: accept any registered
    // connection for it, so a second account is still usable off-turn.
    for (const connection of settings.apiConnections ?? []) {
      if (connection.provider !== info.id) continue;
      const key = this.config.connectionKeys?.[connection.id]?.trim();
      if (key) return key;
    }
    if (this.config.keys?.[info.id]) return this.config.keys[info.id];
    if (info.keyless) return "local-no-key";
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
    const info = getProvider(provider, this.config.customProviders, this.config.ollamaBaseUrl);
    if (info.keyless) return true;
    return Boolean(this.apiKeyFor(info.id));
  }

  // --------------------------------------------------------- API connections

  listApiConnections(): ApiConnection[] {
    return this.getSettings().apiConnections ?? [];
  }

  getApiConnection(idOrSpec: string): ApiConnection | undefined {
    const parsed = parseConnectionSpec(idOrSpec);
    if (!parsed) return undefined;
    const conn = this.listApiConnections().find((connection) => connection.id === parsed.connId);
    if (!conn) return undefined;
    if (parsed.modelOverride) {
      const customProviders = this.config.customProviders ?? [];
      const info = getProvider(conn.provider, customProviders, this.config.ollamaBaseUrl);
      const allowed = providerModels(conn.provider, customProviders);
      if (!info.allowCustomModel && allowed.length > 0 && !allowed.includes(parsed.modelOverride)) {
        return undefined;
      }
    }
    return conn;
  }

  /** Whether a specific registered connection has a usable credential. */
  hasApiKeyForConnection(idOrSpec: string): boolean {
    const parsed = parseConnectionSpec(idOrSpec);
    if (!parsed) return false;
    const connection = this.getApiConnection(parsed.connId);
    if (!connection) return false;
    const info = getProvider(connection.provider, this.config.customProviders, this.config.ollamaBaseUrl);
    if (info.keyless) return true;
    if (this.config.connectionKeys?.[connection.id]?.trim()) return true;
    if (this.config.keys?.[info.id]) return true;
    return hasProviderEnv(info.id, this.config.customProviders);
  }

  /**
   * Return a safely masked preview of a connection's API key (first few + `*`s + last few chars)
   * for display in Settings without ever exposing the full secret over HTTP.
   */
  maskedApiKeyForConnection(idOrSpec: string): string {
    const parsed = parseConnectionSpec(idOrSpec);
    if (!parsed) return "";
    const connection = this.getApiConnection(parsed.connId);
    if (!connection) return "";
    const direct = this.config.connectionKeys?.[connection.id]?.trim();
    if (direct) return maskApiKey(direct);
    const info = getProvider(connection.provider, this.config.customProviders, this.config.ollamaBaseUrl);
    const providerKey = this.config.keys?.[info.id]?.trim();
    if (providerKey) return maskApiKey(providerKey);
    if (info.keyless) return "免密钥";
    if (info.id === "anthropic") {
      const envAnthropic =
        process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_OAUTH_TOKEN;
      if (envAnthropic?.trim()) return maskApiKey(envAnthropic);
    }
    if (info.env && process.env[info.env]?.trim()) {
      return maskApiKey(process.env[info.env]);
    }
    return "";
  }

  /**
   * Create/update a registered API connection. Keys never enter AppSettings:
   * they live in the local AppConfig (`connectionKeys`) and are mirrored into
   * the legacy per-provider `keys` map for subsystems that still read it.
   */
  upsertApiConnection(input: {
    id?: string;
    name: string;
    provider: string;
    model: string;
    apiKey?: string;
    clearKey?: boolean;
    makeActive?: boolean;
  }): ApiConnection {
    const settings = this.getSettings();
    const list = [...(settings.apiConnections ?? [])];
    const now = nowIso();
    // The first save for a provider upgrades the derived legacy entry in place
    // (`conn_<provider>`) instead of leaving a duplicate behind.
    const legacyIndex = !input.id
      ? list.findIndex(
          (connection) =>
            connection.id === `conn_${input.provider}` &&
            connection.provider === input.provider &&
            !this.config.connectionKeys?.[connection.id],
        )
      : -1;
    const existingIndex = input.id ? list.findIndex((connection) => connection.id === input.id) : legacyIndex;
    const existing = existingIndex >= 0 ? list[existingIndex] : undefined;
    const connection: ApiConnection = existing
      ? {
          ...existing,
          name: input.name.trim().slice(0, 60) || existing.name,
          provider: input.provider,
          model: input.model,
          updatedAt: now,
        }
      : {
          id: uid("api"),
          name: input.name.trim().slice(0, 60) || input.provider,
          provider: input.provider,
          model: input.model,
          createdAt: now,
          updatedAt: now,
        };
    if (existing) list[existingIndex] = connection;
    else list.push(connection);

    this.config.connectionKeys ??= {};
    if (input.clearKey) delete this.config.connectionKeys[connection.id];
    if (input.apiKey?.trim()) this.config.connectionKeys[connection.id] = input.apiKey.trim();
    if (existing && existing.provider !== connection.provider) {
      if (!list.some((item) => item.provider === existing.provider)) {
        delete this.config.keys?.[existing.provider];
      }
    }

    const shouldActivate = Boolean(input.makeActive) || !settings.activeConnectionId;
    this.updateSettings({
      apiConnections: list,
      ...(shouldActivate
        ? { activeConnectionId: connection.id, provider: connection.provider, model: connection.model }
        : {}),
    });
    this.syncConnectionConfig();
    this.saveConfig();
    return connection;
  }

  setActiveApiConnection(idOrSpec: string): AppSettings {
    const parsed = parseConnectionSpec(idOrSpec);
    const connection = this.getApiConnection(idOrSpec);
    const settings = this.getSettings();
    if (!connection) return settings;
    const nextModel = parsed?.modelOverride || connection.model;
    this.updateSettings({
      activeConnectionId: connection.id,
      provider: connection.provider,
      model: nextModel,
    });
    this.syncConnectionConfig();
    this.saveConfig();
    return this.getSettings();
  }

  deleteApiConnection(idOrSpec: string): AppSettings {
    const id = parseConnectionSpec(idOrSpec)?.connId ?? idOrSpec;
    const settings = this.getSettings();
    const connection = settings.apiConnections?.find((item) => item.id === id);
    if (!connection) return settings;
    const list = (settings.apiConnections ?? []).filter((item) => item.id !== id);
    this.config.connectionKeys ??= {};
    delete this.config.connectionKeys[id];
    const wasActive = settings.activeConnectionId === id;
    const wasBackground = parseConnectionSpec(settings.backgroundConnectionId)?.connId === id;
    const nextActive = wasActive ? list[0] : undefined;
    this.updateSettings({
      apiConnections: list,
      ...(wasActive ? { activeConnectionId: nextActive?.id } : {}),
      ...(wasActive && nextActive ? { provider: nextActive.provider, model: nextActive.model } : {}),
      ...(wasBackground ? { backgroundConnectionId: undefined, backgroundProvider: "", backgroundModel: "" } : {}),
    });
    this.db.run(
      "UPDATE chat_sessions SET api_connection_id = NULL WHERE api_connection_id = ? OR api_connection_id LIKE ?",
      id,
      `${id}::%`,
    );
    // Deleting the last connection for a provider removes its stored legacy key
    // too, otherwise the key would silently resurrect via the config fallback.
    if (!list.some((item) => item.provider === connection.provider)) {
      delete this.config.keys?.[connection.provider];
    }
    this.syncConnectionConfig();
    this.saveConfig();
    return this.getSettings();
  }

  /** Mirror the active connection's provider/model/key into AppConfig + legacy maps. */
  private syncConnectionConfig(): void {
    const settings = this.getSettings();
    const active = settings.apiConnections?.find((connection) => connection.id === settings.activeConnectionId);
    if (!active) return;
    this.config.provider = active.provider;
    this.config.model = settings.provider === active.provider && settings.model ? settings.model : active.model;
    const key = this.config.connectionKeys?.[active.id]?.trim();
    if (key) {
      this.config.keys ??= {};
      this.config.keys[active.provider] = key;
    }
  }

  // ------------------------------------------------------------------- sources

  listSources(): Source[] {
    const rows = this.db.all<SourceRow>("SELECT * FROM sources ORDER BY rowid ASC");
    const nextPolls = this.db.all<{ key: string; fire_at: string }>(
      "SELECT key, fire_at FROM timers WHERE status = 'active' AND kind = 'source_poll'",
    );
    const nextPollBySource = new Map(nextPolls.map((row) => [row.key.replace(/^source:/, ""), row.fire_at]));
    return rows.filter(row => isSourceType(row.type)).map((row) => this.sourceFromRow(row, nextPollBySource.get(row.id)));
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
    return row && isSourceType(row.type) ? this.sourceFromRow(row) : undefined;
  }

  addSource(input: Pick<Source, "name" | "type" | "config"> & { id?: string }): Source {
    if (!isSourceType(input.type)) throw new Error("不支持此来源类型。");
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

  updateSource(
    id: string,
    patch: { name?: string; config?: SourceConfig; resetSeen?: boolean; resetHealth?: boolean },
  ): Source | undefined {
    const current = this.getSource(id);
    if (!current || current.type === "manual") return undefined;
    const nextName = patch.name !== undefined ? patch.name.trim() || current.name : current.name;
    const nextConfig = patch.config !== undefined ? { ...current.config, ...patch.config } : current.config;
    this.db.transaction(() => {
      this.db.run(
        `UPDATE sources
            SET name = ?, config_json = ?,
                last_error = CASE WHEN ? = 1 THEN NULL ELSE last_error END,
                health = CASE WHEN ? = 1 THEN 'ok' ELSE health END,
                consecutive_failures = CASE WHEN ? = 1 THEN 0 ELSE consecutive_failures END
          WHERE id = ?`,
        nextName,
        JSON.stringify(nextConfig),
        patch.resetHealth !== false ? 1 : 0,
        patch.resetHealth !== false ? 1 : 0,
        patch.resetHealth !== false ? 1 : 0,
        id,
      );
      if (patch.resetSeen) {
        this.db.run("DELETE FROM source_seen WHERE source_id = ?", id);
      }
    });
    return this.getSource(id);
  }

  removeSource(id: string): { removed: boolean; detachedMonitors: string[]; pausedMonitors: string[] } {
    const current = this.getSource(id);
    if (!current || current.type === "manual") {
      return { removed: false, detachedMonitors: [], pausedMonitors: [] };
    }
    const detachedMonitors: string[] = [];
    const pausedMonitors: string[] = [];
    this.db.transaction(() => {
      for (const monitor of this.listMonitors()) {
        if (!monitor.sourceIds.includes(id)) continue;
        const remaining = monitor.sourceIds.filter((sid) => sid !== id);
        detachedMonitors.push(monitor.id);
        if (remaining.length === 0) {
          pausedMonitors.push(monitor.id);
          this.db.run(
            "UPDATE monitors SET source_ids_json = '[]', enabled = 0 WHERE id = ?",
            monitor.id,
          );
        } else {
          this.db.run(
            "UPDATE monitors SET source_ids_json = ? WHERE id = ?",
            JSON.stringify(remaining),
            monitor.id,
          );
        }
      }
      this.db.run("DELETE FROM pending_items WHERE source_id = ?", id);
      this.db.run("DELETE FROM source_seen WHERE source_id = ?", id);
      this.db.run("DELETE FROM timers WHERE key = ?", `source:${id}`);
      this.db.run("DELETE FROM sources WHERE id = ?", id);
    });
    return { removed: true, detachedMonitors, pausedMonitors };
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
      row.origin_type === "template" ||
      row.origin_type === "evolution"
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
      workspaceDir: row.workspace_dir ?? undefined,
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
      workspaceDir?: string;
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
      ...(input.provenanceTags ?? []),
      ...sourceIds.map((sid) => {
        const src = allSources.find((s) => s.id === sid);
        return `source:${src?.type ?? sid}`;
      }),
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
      workspaceDir: input.workspaceDir?.trim() || undefined,
      originType,
      originChatSessionId: input.originChatSessionId,
      originChatMessageId: input.originChatMessageId,
      provenanceTags,
      pending: [],
    };
    this.db.run(
      `INSERT INTO monitors
        (id, name, intent, source_ids_json, enabled, volume_json, output_json, tools_json, group_name, workspace_dir,
         max_summary_chars, origin_type, origin_chat_session_id, origin_chat_message_id, provenance_tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      monitor.id,
      monitor.name,
      monitor.intent,
      JSON.stringify(monitor.sourceIds),
      monitor.enabled ? 1 : 0,
      JSON.stringify(monitor.volume),
      JSON.stringify(monitor.output),
      monitor.tools ? JSON.stringify(monitor.tools) : null,
      monitor.group ?? null,
      monitor.workspaceDir ?? null,
      monitor.maxSummaryChars ?? null,
      monitor.originType ?? null,
      monitor.originChatSessionId ?? null,
      monitor.originChatMessageId ?? null,
      monitor.provenanceTags ? JSON.stringify(monitor.provenanceTags) : null,
      monitor.createdAt,
    );
    this.recordIntentHistory(
      monitor.id,
      monitor.intent,
      input.intentSource ?? originType,
      this.monitorToConfigSnapshot(monitor, allSources),
    );
    return monitor;
  }

  // ---------------------------------------------------------- intent history

  monitorToConfigSnapshot(monitor: Monitor, sourcesList?: Source[]): TaskConfigSnapshot {
    const allSources = sourcesList ?? this.listSources();
    const sourceNames = monitor.sourceIds
      .map((sid) => allSources.find((s) => s.id === sid)?.name ?? sid)
      .filter(Boolean);
    return {
      kind: "monitor",
      name: monitor.name,
      workspaceDir: monitor.workspaceDir,
      intent: monitor.intent,
      volume: monitor.volume,
      sourceIds: [...monitor.sourceIds],
      sourceNames,
      tools: [...(monitor.tools ?? [])],
      output: monitor.output ?? DEFAULT_MONITOR_OUTPUT,
    };
  }

  scheduleToConfigSnapshot(schedule: Schedule): TaskConfigSnapshot {
    return {
      kind: "schedule",
      name: schedule.name || schedule.instruction.slice(0, 32),
      workspaceDir: schedule.workspaceDir,
      instruction: schedule.instruction,
      frequency: schedule.frequency,
      timeOfDay: schedule.timeOfDay,
      weekday: schedule.weekday,
      tools: [...(schedule.tools ?? [])],
      output: schedule.output ?? DEFAULT_MONITOR_OUTPUT,
    };
  }

  recordIntentHistory(
    monitorId: string,
    intent: string,
    source = "manual",
    snapshot?: TaskConfigSnapshot,
  ): void {
    const clean = intent.trim();
    if (!clean) return;
    const latest = this.listIntentHistory(monitorId, 1)[0];
    if (latest && latest.intent === clean) return;
    this.db.run(
      "INSERT INTO intent_history (id, monitor_id, intent, source, created_at, snapshot_json) VALUES (?, ?, ?, ?, ?, ?)",
      uid("int"),
      monitorId,
      clean,
      source,
      nowIso(),
      snapshot ? JSON.stringify(snapshot) : null,
    );
    // Keep the last 20 versions per monitor/schedule.
    this.db.run(
      `DELETE FROM intent_history
        WHERE monitor_id = ? AND id NOT IN (
          SELECT id FROM intent_history WHERE monitor_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20
        )`,
      monitorId,
      monitorId,
    );
  }

  /**
   * Records a full task configuration snapshot (for Monitors or Schedules)
   * whenever any task configuration attribute changed via the Task Settings API.
   */
  recordConfigSnapshot(
    targetId: string,
    contentText: string,
    source = "manual",
    snapshot: TaskConfigSnapshot,
  ): void {
    const clean = contentText.trim();
    if (!clean) return;
    const serialized = JSON.stringify(snapshot);
    const latest = this.listIntentHistory(targetId, 1)[0];
    if (latest) {
      if (latest.snapshot && JSON.stringify(latest.snapshot) === serialized) {
        return;
      }
      if (!latest.snapshot && latest.intent === clean && source !== "restore") {
        // Backfill missing snapshot on legacy entry if intent was identical and no snapshot existed yet,
        // unless config fields differed (in which case we still record the new snapshot version).
      }
    }
    this.db.run(
      "INSERT INTO intent_history (id, monitor_id, intent, source, created_at, snapshot_json) VALUES (?, ?, ?, ?, ?, ?)",
      uid("int"),
      targetId,
      clean,
      source,
      nowIso(),
      serialized,
    );
    this.db.run(
      `DELETE FROM intent_history
        WHERE monitor_id = ? AND id NOT IN (
          SELECT id FROM intent_history WHERE monitor_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20
        )`,
      targetId,
      targetId,
    );
  }

  listIntentHistory(monitorId: string, limit = 20): IntentHistoryEntry[] {
    return this.db
      .all<{
        id: string;
        monitor_id: string;
        intent: string;
        source: string;
        created_at: string;
        snapshot_json: string | null;
      }>(
        "SELECT id, monitor_id, intent, source, created_at, snapshot_json FROM intent_history WHERE monitor_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
        monitorId,
        Math.max(1, Math.min(50, limit)),
      )
      .map((row) => {
        const snapshot = row.snapshot_json
          ? parseJson<TaskConfigSnapshot | undefined>(row.snapshot_json, undefined)
          : undefined;
        return {
          id: row.id,
          monitorId: row.monitor_id,
          intent: row.intent,
          source: row.source,
          createdAt: row.created_at,
          ...(snapshot ? { snapshot } : {}),
        };
      });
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
      /** Empty string or null clears the workspace override. */
      workspaceDir?: string | null;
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
        : normalizeVolumePolicy(
            { ...current.volume, ...(typeof patch.volume === "object" && patch.volume) }, sourceIds, this.listSources(),
          );
    const output = patch.output === undefined ? current.output : normalizeMonitorOutput(patch.output);
    const tools = patch.tools === undefined ? current.tools : patch.tools;
    const intentChanged = patch.intent !== undefined && patch.intent !== current.intent;

    const nextMonitorForSnapshot: Monitor = {
      ...current,
      name: patch.name ?? current.name,
      intent: patch.intent ?? current.intent,
      sourceIds,
      enabled: patch.enabled ?? current.enabled,
      volume,
      output: output ?? DEFAULT_MONITOR_OUTPUT,
      tools: tools && tools.length ? tools : undefined,
      group: patch.group === undefined ? current.group : patch.group.trim() || undefined,
      workspaceDir:
        patch.workspaceDir === undefined ? current.workspaceDir : patch.workspaceDir?.trim() || undefined,
      maxSummaryChars:
        patch.maxSummaryChars === undefined
          ? current.maxSummaryChars
          : patch.maxSummaryChars ?? undefined,
    };

    this.db.transaction(() => {
      if (intentChanged) {
        this.recordIntentHistory(
          id,
          patch.intent!,
          patch.intentSource ?? "manual",
          this.monitorToConfigSnapshot(nextMonitorForSnapshot),
        );
      }
      this.db.run(
        `UPDATE monitors
            SET name = ?, intent = ?, source_ids_json = ?, enabled = ?, volume_json = ?,
                output_json = ?, tools_json = ?, group_name = ?, workspace_dir = ?, max_summary_chars = ?,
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
        patch.workspaceDir === undefined ? (current.workspaceDir ?? null) : (patch.workspaceDir?.trim() || null),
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
    name?: string;
    group?: string;
    instruction: string;
    timeOfDay: string;
    frequency: ScheduleFrequency;
    weekday?: number;
    enabled?: boolean;
    tools?: string[];
    output?: unknown;
    workspaceDir?: string;
    originType?: "chat" | "manual" | "template" | "evolution";
    originChatSessionId?: string;
    provenanceTags?: string[];
    now?: Date;
  }): Schedule {
    const instruction = input.instruction.trim();
    if (!instruction) throw new Error("计划内容不能为空");
    if (instruction.length > 32_000) throw new Error("计划指令超过 32000 字，请缩短后重试");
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
    const originType = input.originType ?? (input.originChatSessionId ? "chat" : "manual");
    const provenanceTags = normalizeProvenanceTags([
      `origin:${originType}`,
      `schedule:${frequency.value!}`,
      ...(input.originChatSessionId ? [`chat:${input.originChatSessionId}`] : []),
      ...(input.provenanceTags ?? []),
    ]);
    const cleanName = input.name?.trim().slice(0, 80) || undefined;
    const cleanGroup = input.group?.trim().slice(0, 40) || undefined;
    const output = input.output !== undefined ? normalizeMonitorOutput(input.output) : undefined;
    const enabled = input.enabled ?? true;
    const schedule: Schedule = {
      id: uid("sch"),
      name: cleanName,
      group: cleanGroup,
      instruction,
      timeOfDay: time.value!,
      frequency: frequency.value!,
      weekday,
      enabled,
      nextAt: this.nextScheduleAt({ timeOfDay: time.value!, frequency: frequency.value!, weekday, output }, now).toISOString(),
      tools: input.tools?.length ? [...new Set(input.tools)] : undefined,
      output,
      workspaceDir: input.workspaceDir?.trim() || undefined,
      originType,
      originChatSessionId: input.originChatSessionId,
      provenanceTags,
      createdAt: nowIso(now),
    };
    this.db.run(
      `INSERT INTO schedules
        (id, name, group_name, instruction, time_of_day, frequency, weekday, enabled, next_at,
         tools_json, output_json, workspace_dir, origin_type, origin_chat_session_id, provenance_tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      schedule.id,
      schedule.name ?? null,
      schedule.group ?? null,
      schedule.instruction,
      schedule.timeOfDay,
      schedule.frequency,
      schedule.weekday ?? null,
      schedule.enabled ? 1 : 0,
      schedule.nextAt,
      schedule.tools ? JSON.stringify(schedule.tools) : null,
      schedule.output ? JSON.stringify(schedule.output) : null,
      schedule.workspaceDir ?? null,
      schedule.originType ?? null,
      schedule.originChatSessionId ?? null,
      schedule.provenanceTags ? JSON.stringify(schedule.provenanceTags) : null,
      schedule.createdAt,
    );
    this.recordConfigSnapshot(
      schedule.id,
      schedule.instruction,
      schedule.originType ?? "manual",
      this.scheduleToConfigSnapshot(schedule),
    );
    return schedule;
  }

  updateSchedule(
    id: string,
    patch: {
      name?: string | null;
      group?: string | null;
      instruction?: string;
      timeOfDay?: string;
      frequency?: ScheduleFrequency;
      weekday?: number | null;
      enabled?: boolean;
      tools?: string[];
      output?: unknown;
      workspaceDir?: string | null;
      now?: Date;
    },
  ): Schedule | undefined {
    const current = this.getSchedule(id);
    if (!current) return undefined;
    const instruction = patch.instruction !== undefined ? patch.instruction.trim() : current.instruction;
    if (!instruction) throw new Error("计划内容不能为空");
    if (instruction.length > 32_000) throw new Error("计划指令超过 32000 字，请缩短后重试");

    let timeOfDay = current.timeOfDay;
    if (patch.timeOfDay !== undefined) {
      const parsed = parseTimeOfDay(patch.timeOfDay);
      if (!parsed.ok) throw new Error(parsed.error);
      timeOfDay = parsed.value!;
    }
    let frequency = current.frequency;
    if (patch.frequency !== undefined) {
      const parsed = parseFrequency(patch.frequency);
      if (!parsed.ok) throw new Error(parsed.error);
      frequency = parsed.value!;
    }
    let weekday = patch.weekday === undefined ? current.weekday : (patch.weekday ?? undefined);
    if (frequency === "weekly") {
      const rawDay = weekday === undefined ? 1 : Number(weekday);
      weekday = Number.isFinite(rawDay) ? Math.max(0, Math.min(6, Math.trunc(rawDay))) : 1;
    } else {
      weekday = undefined;
    }
    const enabled = patch.enabled ?? current.enabled;
    const timingChanged =
      timeOfDay !== current.timeOfDay ||
      frequency !== current.frequency ||
      weekday !== current.weekday ||
      (enabled && !current.enabled);
    const now = patch.now ?? new Date();
    const nextAt =
      enabled && timingChanged
        ? this.nextScheduleAt({ timeOfDay, frequency, weekday, output: patch.output === undefined ? current.output : normalizeMonitorOutput(patch.output) }, now).toISOString()
        : current.nextAt;
    const tools = patch.tools === undefined ? current.tools : patch.tools;
    const output = patch.output === undefined ? current.output : normalizeMonitorOutput(patch.output);

    this.db.run(
      `UPDATE schedules
          SET name = ?, group_name = ?, instruction = ?, time_of_day = ?, frequency = ?, weekday = ?,
              enabled = ?, next_at = ?, tools_json = ?, output_json = ?, workspace_dir = ?
        WHERE id = ?`,
      patch.name === undefined ? (current.name ?? null) : (patch.name?.trim().slice(0, 80) || null),
      patch.group === undefined ? (current.group ?? null) : (patch.group?.trim().slice(0, 40) || null),
      instruction,
      timeOfDay,
      frequency,
      weekday ?? null,
      enabled ? 1 : 0,
      nextAt,
      tools && tools.length ? JSON.stringify(tools) : null,
      output ? JSON.stringify(output) : null,
      patch.workspaceDir === undefined ? (current.workspaceDir ?? null) : (patch.workspaceDir?.trim() || null),
      id,
    );
    return this.getSchedule(id);
  }

  /** Unified view over event-driven Monitors and time-driven Schedules. */
  listAutomations(): AutomationItem[] {
    const monitors: AutomationItem[] = this.listMonitors().map((m) => ({
      id: m.id,
      kind: "event",
      name: m.name,
      enabled: m.enabled,
      group: m.group,
      workspaceDir: m.workspaceDir,
      tools: m.tools,
      output: m.output,
      createdAt: m.createdAt,
      intent: m.intent,
      sourceIds: m.sourceIds,
      volume: m.volume,
      maxSummaryChars: m.maxSummaryChars,
      pendingCount: m.pending?.length ?? 0,
      lastBatchAt: m.lastBatchAt,
    }));
    const schedules: AutomationItem[] = this.listSchedules().map((s) => ({
      id: s.id,
      kind: "schedule",
      name: s.name || s.instruction.replace(/\s+/g, " ").trim().slice(0, 32) || "定时计划",
      enabled: s.enabled,
      group: s.group,
      workspaceDir: s.workspaceDir,
      tools: s.tools,
      output: s.output,
      createdAt: s.createdAt,
      instruction: s.instruction,
      timeOfDay: s.timeOfDay,
      frequency: s.frequency,
      weekday: s.weekday,
      nextAt: s.nextAt,
      lastRunAt: s.lastRunAt,
    }));
    return [...monitors, ...schedules];
  }

  /** Remove a schedule; what it already produced stays in the task history. */
  removeSchedule(id: string): boolean {
    return this.db.run("DELETE FROM schedules WHERE id = ?", id).changes === 1;
  }

  setScheduleEnabled(id: string, enabled: boolean, now = new Date()): Schedule | undefined {
    const current = this.getSchedule(id);
    if (!current) return undefined;
    const nextAt = enabled
      ? this.nextScheduleAt(current, now).toISOString()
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
    const nextAt = this.nextScheduleAt(current, now).toISOString();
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
    workspaceDir?: string;
    provenanceTags?: string[];
  }): Task {
    const instruction = input.instruction.trim();
    if (!instruction) throw new Error("任务内容不能为空");
    const source = this.ensureManualSource();
    const title = (input.title ?? instruction).replace(/\s+/g, " ").trim().slice(0, 80) || "手动任务";
    const triggerKind: TaskTriggerKind =
      input.triggerKind ??
      (input.scheduleId ? "schedule" : input.originChatSessionId ? "chat_oneoff" : "manual");
    const inheritedWorkspace =
      input.workspaceDir ||
      (input.scheduleId ? this.getSchedule(input.scheduleId)?.workspaceDir : undefined) ||
      (input.originChatSessionId ? this.getChatSession(input.originChatSessionId)?.workspaceDir : undefined);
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
      workspaceDir: inheritedWorkspace,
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
    workspaceDir?: string;
  }): Task | undefined {
    const monitor = input.monitorId ? this.getMonitor(input.monitorId) : undefined;
    const schedule = input.scheduleId ? this.getSchedule(input.scheduleId) : undefined;
    const triggerKind: TaskTriggerKind =
      input.triggerKind ??
      (input.monitorId ? "monitor" : input.scheduleId ? "schedule" : input.originChatSessionId ? "chat_oneoff" : "manual");
    const originChatSessionId = input.originChatSessionId ?? monitor?.originChatSessionId ?? schedule?.originChatSessionId;
    const workspaceDir = input.workspaceDir ?? monitor?.workspaceDir ?? schedule?.workspaceDir;
    const autoTags: string[] = [
      `trigger:${triggerKind}`,
      ...(input.monitorId ? [`monitor:${input.monitorId}`] : []),
      ...(originChatSessionId ? [`chat:${originChatSessionId}`] : []),
      ...(input.scheduleId ? [`schedule:${input.scheduleId}`] : []),
      ...(input.eventId ? [`event:${input.eventId}`] : []),
      ...(input.sourceId ? [`source:${input.sourceId}`] : []),
      ...(monitor?.provenanceTags?.includes("workbench") ? monitor.provenanceTags : []),
      ...(schedule?.provenanceTags?.includes("workbench") ? schedule.provenanceTags : []),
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
      workspaceDir,
    };
    const result = this.db.run(
      `INSERT OR IGNORE INTO tasks
        (id, monitor_id, session_id, source_id, source_name, event_id, trigger_kind, origin_chat_session_id,
         schedule_id, provenance_tags_json, external_id, title, url, abstract, published_at, instruction,
         status, priority, attempts, demo, workspace_dir, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      task.workspaceDir ?? null,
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
    const updated = this.getTask(id);
    if (
      updated &&
      patch.status !== undefined &&
      (updated.status === "done" || updated.status === "failed" || updated.status === "cancelled")
    ) {
      mirrorTaskResult(this.dir, {
        id: updated.id,
        title: updated.title,
        status: updated.status,
        summary: updated.summary,
        error: updated.error,
        cancelReason: updated.cancelReason,
        sourceName: updated.sourceName,
        url: updated.url,
        monitorName: updated.monitorId ? this.getMonitor(updated.monitorId)?.name : undefined,
        instruction: updated.instruction,
        createdAt: updated.createdAt,
        finishedAt: updated.finishedAt,
      });
    }
    return updated;
  }

  /** The user's own default working directory: `<userDir>/files`. */
  defaultFilesDir(): string {
    return userFilesDir(this.dir);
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
  recentDoneTitles(monitorId: string | undefined, excludeTaskId: string | undefined, limit = 5, scope?:{task:Task;sourceIds:string[]}): Array<{ externalId: string; title: string }> {
    if (!monitorId) return [];
    if(scope&&(!scope.sourceIds.length||scope.task.monitorId!==monitorId))return [];
    const restriction=scope?` AND workspace_dir IS ? AND origin_chat_session_id IS ? AND COALESCE(demo,0)=0
      AND source_id IN (${scope.sourceIds.map(()=>"?").join(",")})`:"";
    return this.db
      .all<{ external_id: string; title: string }>(
        `SELECT external_id, title FROM tasks
          WHERE monitor_id = ? AND status = 'done' AND id != ?${restriction}
          ORDER BY finished_at DESC LIMIT ?`,
        monitorId,
        excludeTaskId ?? "",
        ...(scope?[scope.task.workspaceDir??null,scope.task.originChatSessionId??null,...scope.sourceIds]:[]),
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

  /** Server-side paginated task query (unlocks history beyond the 200-item bootstrap window). */
  queryTasks(filter: {
    monitorId?: string;
    scheduleId?: string;
    status?: string;
    bookmarked?: boolean;
    triggerKind?: string;
    q?: string;
    limit?: number;
    offset?: number;
  } = {}): { tasks: Task[]; total: number } {
    const clauses: string[] = ["1 = 1"];
    const params: unknown[] = [];
    if (filter.monitorId) {
      clauses.push("monitor_id = ?");
      params.push(filter.monitorId);
    }
    if (filter.scheduleId) {
      clauses.push("schedule_id = ?");
      params.push(filter.scheduleId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.bookmarked !== undefined) {
      clauses.push("bookmarked = ?");
      params.push(filter.bookmarked ? 1 : 0);
    }
    if (filter.triggerKind) {
      clauses.push("trigger_kind = ?");
      params.push(filter.triggerKind);
    }
    if (filter.q?.trim()) {
      const escaped = filter.q.trim().replace(/[!%_]/g, "!$&");
      const pattern = `%${escaped}%`;
      clauses.push("(title LIKE ? ESCAPE '!' OR summary LIKE ? ESCAPE '!' OR cancel_reason LIKE ? ESCAPE '!')");
      params.push(pattern, pattern, pattern);
    }
    const whereSql = clauses.join(" AND ");
    const totalRow = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tasks WHERE ${whereSql}`, ...params);
    const limit = Math.max(1, Math.min(500, filter.limit ?? 50));
    const offset = Math.max(0, filter.offset ?? 0);
    const rows = this.db.all<TaskRow>(
      `SELECT * FROM tasks WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    return {
      tasks: rows.map(taskFromRow),
      total: Number(totalRow?.n ?? 0),
    };
  }

  // ---------------------------------------------------------------------- chat

  /**
   * Resolve the API connection & model for a specific chat turn/node without
   * mutating global settings or other sessions.
   */
  resolveChatConnection(options?: {
    sessionId?: string;
    apiConnectionId?: string;
    priorHistory?: ChatMessage[];
  }): {
    connectionId?: string;
    connectionName?: string;
    provider: string;
    model: string;
  } {
    const settings = this.getSettings();
    const resolveSpec = (spec?: string | null) => {
      const parsed = parseConnectionSpec(spec);
      if (!parsed) return undefined;
      const hit = this.getApiConnection(spec!);
      if (!hit) return undefined;
      const model = parsed.modelOverride || hit.model;
      return {
        connection: hit,
        spec: parsed.modelOverride ? `${hit.id}::${model}` : hit.id,
        model,
      };
    };

    let chosen = resolveSpec(options?.apiConnectionId);
    if (!chosen && options?.sessionId) {
      const session = this.getChatSession(options.sessionId);
      chosen = resolveSpec(session?.apiConnectionId);
    }
    if (!chosen && options?.priorHistory?.length) {
      for (let i = options.priorHistory.length - 1; i >= 0; i -= 1) {
        const nodeCtx = options.priorHistory[i].context;
        const hit = resolveSpec(nodeCtx?.apiConnectionId);
        if (hit) {
          chosen = {
            ...hit,
            model: nodeCtx?.model && !nodeCtx.apiConnectionId?.includes("::") ? nodeCtx.model : hit.model,
          };
          break;
        }
      }
    }
    if (!chosen && settings.activeConnectionId) {
      const activeHit = this.getApiConnection(settings.activeConnectionId);
      if (activeHit) {
        const defaultModel =
          settings.provider === activeHit.provider && settings.model ? settings.model : activeHit.model;
        chosen = {
          connection: activeHit,
          spec: activeHit.id,
          model: defaultModel,
        };
      }
    }
    if (chosen) {
      return {
        connectionId: chosen.spec,
        connectionName: chosen.connection.name,
        provider: chosen.connection.provider,
        model: chosen.model,
      };
    }
    return {
      provider: settings.provider,
      model: settings.model,
    };
  }

  private mapChatSessionRow(row: {
    id: string;
    title: string;
    pinned: number;
    workspace_dir?: string | null;
    automation_id?: string | null;
    workbench_id?: string | null;
    api_connection_id?: string | null;
    parent_session_id?: string | null;
    forked_from_message_id?: string | null;
    forked_from_title?: string | null;
    forked_at?: string | null;
    created_at: string;
    updated_at: string;
  }): ChatSession {
    return {
      id: row.id,
      title: row.title,
      pinned: Boolean(row.pinned),
      workspaceDir: row.workspace_dir || this.defaultFilesDir(),
      automationId: row.automation_id ?? undefined,
      workbenchId: row.workbench_id ?? undefined,
      apiConnectionId: row.api_connection_id ?? undefined,
      parentSessionId: row.parent_session_id ?? undefined,
      forkedFromMessageId: row.forked_from_message_id ?? undefined,
      forkedFromTitle: row.forked_from_title ?? undefined,
      forkedAt: row.forked_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listChatSessions(): ChatSession[] {
    const rows = this.db.all<{
      id: string;
      title: string;
      pinned: number;
      workspace_dir: string | null;
      automation_id: string | null;
      workbench_id: string | null;
      api_connection_id: string | null;
      parent_session_id: string | null;
      forked_from_message_id: string | null;
      forked_from_title: string | null;
      forked_at: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT c.id, c.title, c.pinned, c.workspace_dir, c.automation_id, c.api_connection_id,
              c.parent_session_id, c.forked_from_message_id, c.forked_from_title, c.forked_at,
              w.id AS workbench_id, c.created_at, c.updated_at
         FROM chat_sessions c
         LEFT JOIN workbenches w ON w.chat_session_id = c.id
        WHERE NOT (
          c.automation_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user'
          )
        )
        ORDER BY c.pinned DESC, c.updated_at DESC`,
    );
    return rows.map((row) => this.mapChatSessionRow(row));
  }

  createChatSession(
    title = "新会话",
    options?: { workspaceDir?: string; automationId?: string; apiConnectionId?: string },
  ): ChatSession {
    const now = nowIso();
    let workspaceDir = options?.workspaceDir?.trim();
    const automationId = options?.automationId?.trim() || undefined;
    const requestedConn = options?.apiConnectionId?.trim();
    const apiConnectionId =
      requestedConn && this.getApiConnection(requestedConn) ? requestedConn : undefined;
    if (!workspaceDir && automationId) {
      workspaceDir =
        this.getMonitor(automationId)?.workspaceDir ??
        this.getSchedule(automationId)?.workspaceDir;
    }
    if (!workspaceDir) {
      workspaceDir = this.getSettings().defaultWorkspaceDir || this.defaultFilesDir();
    }
    const id = uid("chat");
    this.db.run(
      "INSERT INTO chat_sessions (id, title, pinned, workspace_dir, automation_id, api_connection_id, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?)",
      id,
      title,
      workspaceDir,
      automationId ?? null,
      apiConnectionId ?? null,
      now,
      now,
    );
    return this.getChatSession(id)!;
  }

  getChatSession(id: string): ChatSession | undefined {
    const row = this.db.get<{
      id: string;
      title: string;
      pinned: number;
      workspace_dir: string | null;
      automation_id: string | null;
      workbench_id: string | null;
      api_connection_id: string | null;
      parent_session_id: string | null;
      forked_from_message_id: string | null;
      forked_from_title: string | null;
      forked_at: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT c.id, c.title, c.pinned, c.workspace_dir, c.automation_id, c.api_connection_id,
              c.parent_session_id, c.forked_from_message_id, c.forked_from_title, c.forked_at,
              w.id AS workbench_id, c.created_at, c.updated_at
         FROM chat_sessions c
         LEFT JOIN workbenches w ON w.chat_session_id = c.id
        WHERE c.id = ?`,
      id,
    );
    if (!row) return undefined;
    return this.mapChatSessionRow(row);
  }

  latestChatSession(): ChatSession | undefined {
    const row = this.db.get<{
      id: string;
      title: string;
      pinned: number;
      workspace_dir: string | null;
      automation_id: string | null;
      api_connection_id: string | null;
      parent_session_id: string | null;
      forked_from_message_id: string | null;
      forked_from_title: string | null;
      forked_at: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, title, pinned, workspace_dir, automation_id, api_connection_id,
              parent_session_id, forked_from_message_id, forked_from_title, forked_at,
              created_at, updated_at
         FROM chat_sessions
        WHERE id NOT IN (SELECT chat_session_id FROM workbenches WHERE chat_session_id IS NOT NULL)
          AND NOT (
            automation_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM chat_messages m WHERE m.session_id = chat_sessions.id AND m.role = 'user'
            )
          )
        ORDER BY pinned DESC, updated_at DESC
        LIMIT 1`,
    );
    if (!row) return undefined;
    return this.mapChatSessionRow(row);
  }

  setChatSessionPinned(id: string, pinned: boolean): ChatSession | undefined {
    this.db.run("UPDATE chat_sessions SET pinned = ? WHERE id = ?", pinned ? 1 : 0, id);
    return this.getChatSession(id);
  }

  setChatSessionApiConnection(id: string, apiConnectionId: string | null): ChatSession | undefined {
    const clean = apiConnectionId?.trim() || null;
    if (clean && !this.getApiConnection(clean)) return this.getChatSession(id);
    this.db.run("UPDATE chat_sessions SET api_connection_id = ? WHERE id = ?", clean, id);
    return this.getChatSession(id);
  }

  setChatSessionWorkspace(id: string, workspaceDir: string): ChatSession | undefined {
    const clean = workspaceDir.trim();
    if (!clean) return this.getChatSession(id);
    this.db.run("UPDATE chat_sessions SET workspace_dir = ?, updated_at = ? WHERE id = ?", clean, nowIso(), id);
    this.rememberWorkspace(clean);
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

  // A fork has an independent history and UI address. Its original workbench
  // is retained for policy checks only, even if the owner no longer exists.
  forkWorkbenchId(id: string): string | undefined {
    return this.db.get<{owner: string | null}>(
      "SELECT fork_workbench_id AS owner FROM chat_sessions WHERE id = ?", id,
    )?.owner ?? undefined;
  }

  workbenchSessionActive(sessionId: string, workbenchId: string, captured?: {pluginIds?: string[]}): boolean {
    const row = this.db.get<{plugin_ids_json:string|null}>(
      `SELECT w.plugin_ids_json FROM chat_sessions c JOIN workbenches w ON w.id = ?
        WHERE c.id = ? AND (w.chat_session_id = c.id OR c.fork_workbench_id = w.id)`,
      workbenchId, sessionId,
    );
    return !!row && (!captured || row.plugin_ids_json === (captured.pluginIds ? JSON.stringify(captured.pluginIds) : null));
  }

  /**
   * Branch a conversation at an arbitrary message: creates a new session that
   * owns a copy of every message up to and including `messageId`, preserving
   * order/content and the source workspace. The source conversation is never
   * mutated. Probe prompts / task cards / bookmarks are intentionally not
   * copied: they are transient UI state, not conversation content.
   */
  forkChatSession(
    sourceSessionId: string,
    messageId: string,
    options?: { title?: string },
  ): { session: ChatSession; messages: ChatMessage[] } | undefined {
    const source = this.getChatSession(sourceSessionId);
    if (!source) return undefined;
    const rows = this.db.all<ChatRow & { row_id: number }>(
      "SELECT rowid AS row_id, * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC, row_id ASC",
      sourceSessionId,
    );
    const pivot = rows.findIndex((row) => row.id === messageId);
    if (pivot < 0) return undefined;
    const now = nowIso();
    const id = uid("chat");
    const requested = options?.title?.replace(/\s+/g, " ").trim().slice(0, 60);
    const title = requested || `${source.title} · 分支`;
    let forkedApiConnectionId = source.apiConnectionId ?? null;
    for (let idx = pivot; idx >= 0; idx -= 1) {
      const nodeCtx = parseJson<ChatMessage["context"]>(rows[idx].context_json, undefined);
      if (nodeCtx?.apiConnectionId && this.getApiConnection(nodeCtx.apiConnectionId)) {
        forkedApiConnectionId = nodeCtx.apiConnectionId;
        break;
      }
    }
    this.db.run(
      `INSERT INTO chat_sessions
        (id, title, pinned, workspace_dir, automation_id, api_connection_id, parent_session_id, fork_workbench_id, forked_from_message_id, forked_from_title, forked_at, created_at, updated_at)
       VALUES (?, ?, 0, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      title,
      source.workspaceDir ?? this.defaultFilesDir(),
      forkedApiConnectionId,
      source.id,
      source.workbenchId ?? this.forkWorkbenchId(source.id) ?? null,
      messageId,
      source.title,
      now,
      now,
      now,
    );
    const messages: ChatMessage[] = [];
    for (const row of rows.slice(0, pivot + 1)) {
      const message: ChatMessage = {
        id: uid("msg"),
        sessionId: id,
        role: row.role as ChatMessage["role"],
        text: row.text,
        createdAt: row.created_at,
        thinking: row.thinking ?? undefined,
        tools: parseJson<ChatMessage["tools"]>(row.tools_json, undefined),
        usage: parseJson<ChatMessage["usage"]>(row.usage_json, undefined),
        context: parseJson<ChatMessage["context"]>(row.context_json, undefined),
        references: parseJson<ChatEntityRef[] | undefined>(row.references_json, undefined),
      };
      this.addChat(message);
      messages.push(message);
    }
    // addChat stamps updated_at with each copied message's historical createdAt;
    // the branch itself is created now, so keep it at the top of the sidebar.
    this.db.run("UPDATE chat_sessions SET updated_at = ? WHERE id = ?", now, id);
    return { session: this.getChatSession(id)!, messages: this.listChat(Math.max(1, messages.length), id) };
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
      references: parseJson<ChatEntityRef[] | undefined>(row.references_json, undefined),
      taskCard: parseJson<ChatTaskCard | undefined>(row.task_card_json, undefined),
      probe: parseJson<ChatMessage["probe"]>(row.probe_json, undefined),
      bookmarked: Boolean(row.bookmarked),
      bookmarkedAt: row.bookmarked_at ?? undefined,
    }));
  }

  addChat(message: ChatMessage): void {
    const sessionId = message.sessionId ?? this.latestChatSession()?.id ?? this.createChatSession().id;
    this.db.run(
      `INSERT INTO chat_messages
        (id, session_id, role, text, created_at, thinking, tools_json, usage_json, context_json, references_json, task_card_json, probe_json, bookmarked, bookmarked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      message.id,
      sessionId,
      message.role,
      message.text,
      message.createdAt,
      message.thinking ?? null,
      message.tools ? JSON.stringify(message.tools) : null,
      message.usage ? JSON.stringify(message.usage) : null,
      message.context ? JSON.stringify(message.context) : null,
      message.references ? JSON.stringify(message.references) : null,
      message.taskCard ? JSON.stringify(message.taskCard) : null,
      message.probe ? JSON.stringify(message.probe) : null,
      message.bookmarked ? 1 : 0,
      message.bookmarkedAt ?? null,
    );
    this.db.run("UPDATE chat_sessions SET updated_at = ? WHERE id = ?", message.createdAt, sessionId);
    if (message.role === "user") {
      const session = this.getChatSession(sessionId);
      if (session && (session.title === "新会话" || session.title === "新对话" || !session.title.trim())) {
        // The shared material-mode header is identical for every example.
        // Use the request, never the pasted content, as the session title.
        const brief = textBrief(message.text);
        const title = brief ? brief.goal.split("\n").slice(1).join(" ") : message.text;
        this.renameChatSession(sessionId, title.replace(/\s+/g, " ").trim().slice(0, 24) || "新对话");
      }
    }
    // Full conversation history is also mirrored to disk (the DB keeps a rolling window).
    if (message.text?.trim()) {
      mirrorChatMessage(this.dir, {
        sessionId,
        sessionTitle: this.getChatSession(sessionId)?.title,
        role: message.role,
        text: message.text,
        createdAt: message.createdAt,
        tools: message.tools?.map((tool) => tool.name),
      });
    }
    this.db.run(
      "DELETE FROM chat_messages WHERE session_id = ? AND bookmarked = 0 AND rowid NOT IN (SELECT rowid FROM chat_messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?)",
      sessionId,
      sessionId,
      CHAT_CAP,
    );
  }

  getChatMessage(id: string): ChatMessage | undefined {
    const row = this.db.get<ChatRow>("SELECT * FROM chat_messages WHERE id = ?", id);
    if (!row) return undefined;
    return {
      id: row.id,
      sessionId: row.session_id ?? undefined,
      role: row.role as ChatMessage["role"],
      text: row.text,
      createdAt: row.created_at,
      thinking: row.thinking ?? undefined,
      tools: parseJson<ChatMessage["tools"]>(row.tools_json, undefined),
      usage: parseJson<ChatMessage["usage"]>(row.usage_json, undefined),
      context: parseJson<ChatMessage["context"]>(row.context_json, undefined),
      references: parseJson<ChatEntityRef[] | undefined>(row.references_json, undefined),
      taskCard: parseJson<ChatTaskCard | undefined>(row.task_card_json, undefined),
      probe: parseJson<ChatMessage["probe"]>(row.probe_json, undefined),
      bookmarked: Boolean(row.bookmarked),
      bookmarkedAt: row.bookmarked_at ?? undefined,
    };
  }

  setChatMessageBookmarked(id: string, value: boolean): ChatMessage | undefined {
    const existing = this.getChatMessage(id);
    if (!existing) return undefined;
    const at = value ? nowIso() : null;
    this.db.run("UPDATE chat_messages SET bookmarked = ?, bookmarked_at = ? WHERE id = ?", value ? 1 : 0, at, id);
    if (existing.taskCard?.taskId) {
      try {
        this.setBookmarked(existing.taskCard.taskId, value);
      } catch {
        // best effort sync
      }
    }
    return this.getChatMessage(id);
  }

  listBookmarkedChatMessages(limit = 200): BookmarkedChatMessage[] {
    const rows = this.db.all<ChatRow & { session_title: string | null }>(
      `SELECT m.*, c.title AS session_title
         FROM chat_messages m
         LEFT JOIN chat_sessions c ON c.id = m.session_id
        WHERE m.bookmarked = 1
        ORDER BY COALESCE(m.bookmarked_at, m.created_at) DESC
        LIMIT ?`,
      limit,
    );
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id ?? undefined,
      sessionTitle: row.session_title || "历史对话",
      role: row.role as ChatMessage["role"],
      text: row.text,
      createdAt: row.created_at,
      thinking: row.thinking ?? undefined,
      tools: parseJson<ChatMessage["tools"]>(row.tools_json, undefined),
      usage: parseJson<ChatMessage["usage"]>(row.usage_json, undefined),
      context: parseJson<ChatMessage["context"]>(row.context_json, undefined),
      references: parseJson<ChatEntityRef[] | undefined>(row.references_json, undefined),
      taskCard: parseJson<ChatTaskCard | undefined>(row.task_card_json, undefined),
      probe: parseJson<ChatMessage["probe"]>(row.probe_json, undefined),
      bookmarked: true,
      bookmarkedAt: row.bookmarked_at ?? undefined,
    }));
  }

  hasTaskCardInSession(sessionId: string, taskId: string): boolean {
    const row = this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ? AND task_card_json LIKE ?",
      sessionId,
      `%"taskId":"${taskId}"%`,
    );
    return Number(row?.n ?? 0) > 0;
  }

  /**
   * Ensure an automation (Monitor or Schedule) has a bound conversation for presenting
   * its execution results. If it already originated from a chat session, reuse that chat;
   * otherwise create and link a dedicated conversation (backfilling recent results once).
   */
  ensureAutomationChatSession(automationId: string, options?: { backfill?: boolean }): ChatSession | undefined {
    const monitor = this.getMonitor(automationId);
    const schedule = monitor ? undefined : this.getSchedule(automationId);
    if (!monitor && !schedule) return undefined;

    const linkedId = monitor?.originChatSessionId ?? schedule?.originChatSessionId;
    if (linkedId) {
      const existing = this.getChatSession(linkedId);
      if (existing) return existing;
    }

    const byAuto = this.db.get<{ id: string }>(
      "SELECT id FROM chat_sessions WHERE automation_id = ? ORDER BY updated_at DESC LIMIT 1",
      automationId,
    );
    if (byAuto) {
      const existing = this.getChatSession(byAuto.id);
      if (existing) {
        if (monitor) this.db.run("UPDATE monitors SET origin_chat_session_id = ? WHERE id = ?", existing.id, monitor.id);
        if (schedule) this.db.run("UPDATE schedules SET origin_chat_session_id = ? WHERE id = ?", existing.id, schedule.id);
        return existing;
      }
    }

    const title = monitor
      ? `任务 · ${monitor.name}`
      : `任务 · ${schedule!.name || schedule!.instruction.slice(0, 24)}`;
    const session = this.createChatSession(title, {
      workspaceDir: monitor?.workspaceDir ?? schedule?.workspaceDir,
      automationId,
    });
    if (monitor) this.db.run("UPDATE monitors SET origin_chat_session_id = ? WHERE id = ?", session.id, monitor.id);
    if (schedule) this.db.run("UPDATE schedules SET origin_chat_session_id = ? WHERE id = ?", session.id, schedule.id);

    if (options?.backfill !== false) {
      const recent = this.queryTasks({
        ...(monitor ? { monitorId: monitor.id } : { scheduleId: schedule!.id }),
        limit: 8,
      }).tasks
        .filter((t) => t.status === "done" || t.status === "failed")
        .reverse();
      for (const t of recent) {
        if (this.hasTaskCardInSession(session.id, t.id)) continue;
        const body =
          t.status === "done"
            ? `**【任务结果】${t.title}**\n\n${t.summary ?? "已完成执行。"}`
            : `**【任务异常】${t.title}**\n\n${t.error ?? t.cancelReason ?? "执行失败"}`;
        this.addChat({
          id: uid("msg"),
          sessionId: session.id,
          role: "assistant",
          text: body,
          createdAt: t.finishedAt ?? t.createdAt,
          taskCard: {
            taskId: t.id,
            title: t.title,
            status: t.status,
            summary: t.summary ?? t.error ?? t.cancelReason,
            summaryPreview: (t.summary ?? t.error ?? t.cancelReason ?? "").slice(0, 180),
            monitorId: t.monitorId,
            scheduleId: t.scheduleId,
            sourceName: t.sourceName,
            url: t.url,
          },
          bookmarked: Boolean(t.bookmarked),
          bookmarkedAt: t.bookmarkedAt,
        });
      }
    }
    return session;
  }

  attachChatProbe(messageId: string, probe: NonNullable<ChatMessage["probe"]>): void {
    this.db.run("UPDATE chat_messages SET probe_json = ? WHERE id = ?", JSON.stringify(probe), messageId);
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

  // ------------------------------------------ Dual-Engine Self-Evolution Store

  listCustomSkills(): CustomSkill[] {
    const rows = this.db.all<{
      id: string;
      name: string;
      summary: string;
      instructions: string;
      prompt_template: string | null;
      scenario_ids_json: string;
      tools_json: string;
      enabled: number;
      origin: string;
      usage_count: number;
      created_at: string;
      updated_at: string;
    }>("SELECT * FROM custom_skills ORDER BY enabled DESC, usage_count DESC, updated_at DESC");
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      summary: row.summary,
      instructions: row.instructions,
      promptTemplate: row.prompt_template ?? undefined,
      scenarioIds: parseJson<string[]>(row.scenario_ids_json, []),
      tools: parseJson<string[]>(row.tools_json, []),
      enabled: Boolean(row.enabled),
      origin: row.origin === "evolution" ? "evolution" : "manual",
      usageCount: Number(row.usage_count ?? 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  getCustomSkill(id: string): CustomSkill | undefined {
    return this.listCustomSkills().find((item) => item.id === id);
  }

  upsertCustomSkill(input: {
    id?: string;
    name: string;
    summary: string;
    instructions: string;
    promptTemplate?: string;
    scenarioIds?: string[];
    tools?: string[];
    enabled?: boolean;
    origin?: "manual" | "evolution";
  }): CustomSkill {
    const id = input.id?.trim() || uid("skill_u");
    const existing = this.getCustomSkill(id);
    const now = nowIso();
    const skill: CustomSkill = {
      id,
      name: input.name.trim().slice(0, 60),
      summary: input.summary.trim().slice(0, 240),
      instructions: input.instructions.trim().slice(0, 6_000),
      promptTemplate: input.promptTemplate?.trim().slice(0, 2_000) || undefined,
      scenarioIds: input.scenarioIds ?? existing?.scenarioIds ?? [],
      tools: input.tools ?? existing?.tools ?? [],
      enabled: input.enabled ?? existing?.enabled ?? true,
      origin: input.origin ?? existing?.origin ?? "manual",
      usageCount: existing?.usageCount ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.db.run(
      `INSERT INTO custom_skills
        (id, name, summary, instructions, prompt_template, scenario_ids_json, tools_json, enabled, origin, usage_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         summary = excluded.summary,
         instructions = excluded.instructions,
         prompt_template = excluded.prompt_template,
         scenario_ids_json = excluded.scenario_ids_json,
         tools_json = excluded.tools_json,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      skill.id,
      skill.name,
      skill.summary,
      skill.instructions,
      skill.promptTemplate ?? null,
      JSON.stringify(skill.scenarioIds ?? []),
      JSON.stringify(skill.tools ?? []),
      skill.enabled ? 1 : 0,
      skill.origin,
      skill.usageCount,
      skill.createdAt,
      skill.updatedAt,
    );
    return skill;
  }

  deleteCustomSkill(id: string): boolean {
    return this.db.run("DELETE FROM custom_skills WHERE id = ?", id).changes > 0;
  }

  incrementSkillUsage(id: string): void {
    this.db.run("UPDATE custom_skills SET usage_count = usage_count + 1, updated_at = ? WHERE id = ?", nowIso(), id);
  }

  listPlaybooks(pluginId?: string): AgentPlaybook[] {
    const rows = pluginId
      ? this.db.all<{
          id: string;
          plugin_id: string;
          title: string;
          symptom: string;
          guidance: string;
          enabled: number;
          hit_count: number;
          created_at: string;
          updated_at: string;
        }>("SELECT * FROM agent_playbooks WHERE plugin_id = ? ORDER BY updated_at DESC", pluginId)
      : this.db.all<{
          id: string;
          plugin_id: string;
          title: string;
          symptom: string;
          guidance: string;
          enabled: number;
          hit_count: number;
          created_at: string;
          updated_at: string;
        }>("SELECT * FROM agent_playbooks ORDER BY enabled DESC, updated_at DESC");
    return rows.map((row) => ({
      id: row.id,
      pluginId: row.plugin_id,
      title: row.title,
      symptom: row.symptom,
      guidance: row.guidance,
      enabled: Boolean(row.enabled),
      hitCount: Number(row.hit_count ?? 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  upsertPlaybook(input: {
    id?: string;
    pluginId: string;
    title: string;
    symptom: string;
    guidance: string;
    enabled?: boolean;
  }): AgentPlaybook {
    const id = input.id?.trim() || uid("pbk");
    const existing = this.listPlaybooks().find((item) => item.id === id);
    const now = nowIso();
    const record: AgentPlaybook = {
      id,
      pluginId: input.pluginId.trim() || "core",
      title: input.title.trim().slice(0, 80),
      symptom: input.symptom.trim().slice(0, 300),
      guidance: input.guidance.trim().slice(0, 2_000),
      enabled: input.enabled ?? existing?.enabled ?? true,
      hitCount: existing?.hitCount ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.db.run(
      `INSERT INTO agent_playbooks
        (id, plugin_id, title, symptom, guidance, enabled, hit_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         plugin_id = excluded.plugin_id,
         title = excluded.title,
         symptom = excluded.symptom,
         guidance = excluded.guidance,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
      record.id,
      record.pluginId,
      record.title,
      record.symptom,
      record.guidance,
      record.enabled ? 1 : 0,
      record.hitCount,
      record.createdAt,
      record.updatedAt,
    );
    return record;
  }

  deletePlaybook(id: string): boolean {
    return this.db.run("DELETE FROM agent_playbooks WHERE id = ?", id).changes > 0;
  }

  listInternalProposals(status?: string): InternalEvolutionProposal[] {
    const rows = status
      ? this.db.all<{
          id: string;
          kind: string;
          status: string;
          title: string;
          summary: string;
          evidence_json: string;
          payload_json: string;
          backtest_json: string | null;
          applied_resource_id: string | null;
          created_at: string;
          resolved_at: string | null;
        }>("SELECT * FROM internal_proposals WHERE status = ? ORDER BY created_at DESC LIMIT 80", status)
      : this.db.all<{
          id: string;
          kind: string;
          status: string;
          title: string;
          summary: string;
          evidence_json: string;
          payload_json: string;
          backtest_json: string | null;
          applied_resource_id: string | null;
          created_at: string;
          resolved_at: string | null;
        }>("SELECT * FROM internal_proposals ORDER BY created_at DESC LIMIT 80");
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as InternalProposalKind,
      status: row.status as InternalEvolutionProposal["status"],
      title: row.title,
      summary: row.summary,
      evidence: parseJson<string[]>(row.evidence_json, []),
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
      backtest: parseJson<IntentBacktestSummary | undefined>(row.backtest_json, undefined),
      appliedResourceId: row.applied_resource_id ?? undefined,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at ?? undefined,
    }));
  }

  getInternalProposal(id: string): InternalEvolutionProposal | undefined {
    return this.listInternalProposals().find((item) => item.id === id);
  }

  insertInternalProposal(input: {
    kind: InternalProposalKind;
    title: string;
    summary: string;
    evidence: string[];
    payload: Record<string, unknown>;
    backtest?: IntentBacktestSummary;
  }): InternalEvolutionProposal {
    const proposal: InternalEvolutionProposal = {
      id: uid("ipro"),
      kind: input.kind,
      status: "pending",
      title: input.title.trim().slice(0, 100),
      summary: input.summary.trim().slice(0, 600),
      evidence: input.evidence.slice(0, 12),
      payload: input.payload,
      backtest: input.backtest,
      createdAt: nowIso(),
    };
    this.db.run(
      `INSERT INTO internal_proposals
        (id, kind, status, title, summary, evidence_json, payload_json, backtest_json, created_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      proposal.id,
      proposal.kind,
      proposal.title,
      proposal.summary,
      JSON.stringify(proposal.evidence),
      JSON.stringify(proposal.payload),
      proposal.backtest ? JSON.stringify(proposal.backtest) : null,
      proposal.createdAt,
    );
    return proposal;
  }

  updateInternalProposal(
    id: string,
    patch: { status?: InternalEvolutionProposal["status"]; appliedResourceId?: string },
  ): InternalEvolutionProposal | undefined {
    const current = this.getInternalProposal(id);
    if (!current) return undefined;
    const status = patch.status ?? current.status;
    const resolvedAt = status !== "pending" ? nowIso() : (current.resolvedAt ?? null);
    this.db.run(
      "UPDATE internal_proposals SET status = ?, applied_resource_id = ?, resolved_at = ? WHERE id = ?",
      status,
      patch.appliedResourceId ?? current.appliedResourceId ?? null,
      resolvedAt,
      id,
    );
    return this.getInternalProposal(id);
  }

  listEvolutionCommits(): EvolutionCommitRecord[] {
    const rows = this.db.all<{
      id: string;
      proposal_id: string;
      title: string;
      commit_sha: string | null;
      pre_merge_sha: string | null;
      files_changed_json: string;
      status: string;
      created_at: string;
      reverted_at: string | null;
    }>("SELECT * FROM evolution_commits ORDER BY created_at DESC LIMIT 60");
    return rows.map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      title: row.title,
      commitSha: row.commit_sha ?? undefined,
      preMergeSha: row.pre_merge_sha ?? undefined,
      filesChanged: parseJson<string[]>(row.files_changed_json, []),
      status: row.status === "reverted" ? "reverted" : "applied",
      createdAt: row.created_at,
      revertedAt: row.reverted_at ?? undefined,
    }));
  }

  insertEvolutionCommit(input: {
    proposalId: string;
    title: string;
    commitSha?: string;
    preMergeSha?: string;
    filesChanged: string[];
  }): EvolutionCommitRecord {
    const record: EvolutionCommitRecord = {
      id: uid("ecmt"),
      proposalId: input.proposalId,
      title: input.title,
      commitSha: input.commitSha,
      preMergeSha: input.preMergeSha,
      filesChanged: input.filesChanged,
      status: "applied",
      createdAt: nowIso(),
    };
    this.db.run(
      `INSERT INTO evolution_commits
        (id, proposal_id, title, commit_sha, pre_merge_sha, files_changed_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'applied', ?)`,
      record.id,
      record.proposalId,
      record.title,
      record.commitSha ?? null,
      record.preMergeSha ?? null,
      JSON.stringify(record.filesChanged),
      record.createdAt,
    );
    return record;
  }

  markEvolutionCommitReverted(id: string): EvolutionCommitRecord | undefined {
    this.db.run("UPDATE evolution_commits SET status = 'reverted', reverted_at = ? WHERE id = ?", nowIso(), id);
    return this.listEvolutionCommits().find((item) => item.id === id);
  }

  close(): void {
    this.db.close();
  }
}

export type { SourceItem };
