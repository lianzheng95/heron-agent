import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildHistoryMessagesForAgent, createChatAgent, getModels, resolveModel } from "./pi.js";
import { resolveActiveSessionTasks } from "./task-switch-guard.js";
import { isPushSourceType } from "./connectors.js";
import { NO_OUTBOUND_NOTIFICATION_NOTICE, needsNotificationNotice } from "./notifications.js";
import { findProvider, getProvider, providerModels } from "./providers.js";
import { listFiles, resolveWorkspaceRoot } from "./fs-tools.js";
import { inspectUserResume } from "./resume.js";
import { ControlEventBus } from "./sse.js";
import { Store, nowIso, parseConnectionSpec, uid } from "./store.js";
import { clampSummary, isTerminalStatus, taskInstructionMessage, taskSystemPrompt, taskUserMessage } from "./core.js";
import { budgetFromEnv, estimateCostUsd } from "./budget.js";
import { defaultVolumePolicy, formatVolumePolicy } from "./volume.js";
import { flushPendingMonitors, flushUnroutedEvents, ingestItems, queryEvents, routeEventsToMonitor } from "./events.js";
import { repairLegacySourceUrls } from "./source-repair.js";
import {
  dueTimers,
  ensureSourceTimers,
  listTimers,
  markTimerFired,
  nextTimer,
  pullForwardSourceTimer,
  sourceOfTimer,
} from "./timers.js";
import {
  claimNextTask,
  completeTask,
  DEFAULT_LEASE_MS,
  extendLease,
  finishRun,
  MAX_ATTEMPTS,
  queueStats,
  reconcileTasks,
  requeueForShutdown,
  runningLeases,
  scheduleRetryAfterRejection,
  startRun,
} from "./queue.js";
import {
  appendHistoryJournal,
  appendMonitorProgress,
  appendProfileEntry,
  appendProfileEntryDetailed,
  dedupeProfile,
  ensureMemoryFiles,
  findSimilarProfileEntry,
  memoryPack,
  moveProfileEntry,
  parseProfileEntries,
  readProfile,
  renderProfileForPrompt,
  replaceProfileSection,
} from "./memory.js";
import {
  buildRsiMemoryContext,
  consolidateMemoryRsi,
  recallMemories,
  recordMemoryItem,
  syncProfileDiffToMemoryRsi,
} from "./memory-rsi.js";
import type { ProfileDimension } from "./memory.js";
import { findRelatedTasks } from "./related.js";
import {
  generateProbeQuestion,
  markProbeShown,
  probeStatus,
  readProbeConfig,
  recordProbeAnswer,
  writeProbeConfig,
} from "./profile-probe.js";
import { buildDigest } from "./digest.js";
import { buildWeeklyReport } from "./weekly.js";
import { archiveDir, dueArchiveDate, exportDay, listArchives, pruneArchives } from "./archive.js";
import { runDueBriefings } from "./briefing-schedule.js";
import { approveOutbox, createNotifier, drainOutbox, listOutbox, notifyNow, outboxStats, recordTaskResult, rejectOutbox, type Notifier } from "./outbox.js";
import { executeTool } from "./gateway.js";
import {
  detectPromptExtraction,
  PROMPT_EXTRACTION_GUARD,
  redactSecrets,
  redactSystemPromptLeak,
  secretsFromConfig,
} from "./redact.js";
import { PluginService } from "./plugins/service.js";
import { BUILTIN_PLUGINS } from "./plugins/registry.js";
import type { PluginView } from "./plugins/types.js";
import { FeishuService } from "./feishu-service.js";
import {
  ActivityWatcher,
  emitActivityEvent,
  listActivities,
  recordActivity,
  type ActivityScanOptions,
} from "./activity-journal.js";
import { EvolutionService } from "./evolution.js";
import { displayNameFor } from "./identity.js";
import { inQuietHours, startOfLocalDay } from "./schedules.js";
import { workerEnv } from "./worker-env.js";
import {
  deleteOld as pruneOldCheckpoints,
  markCheckpoint,
  markRunningInterrupted,
  readCheckpoint,
  writeCheckpoint,
  type CheckpointStatus,
  type TaskCheckpoint,
} from "./checkpoints.js";
import { SCHEMA_VERSION } from "./db.js";
import { VERSION } from "./version.js";
import type {
  AppSettings,
  ChatEntityRef,
  ChatMessage,
  ChatToolTrace,
  CustomProviderConfig,
  RunRecord,
  RunTrace,
  SourceItem,
  SystemStatus,
  Task,
  ToolRequest,
  ToolResponse,
  WorkerCheckpointMessage,
  WorkerPayload,
  WorkerResult,
  WorkerResume,
  WorkerToolSpec,
} from "./types.js";

function parseEnvNumber(raw: string | undefined, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (raw === undefined || raw.trim() === "") return Math.min(max, Math.max(min, fallback));
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return Math.min(max, Math.max(min, fallback));
  return Math.min(max, Math.max(min, parsed));
}

const WORKER_TICK_MS = parseEnvNumber(process.env.WORKER_TICK_MS, 2_500, 50);
const POLL_INTERVAL_MS = parseEnvNumber(process.env.POLL_INTERVAL_MS, 45_000, 500);
const WORKER_TIMEOUT_MS = parseEnvNumber(process.env.WORKER_TIMEOUT_MS, 120_000, 5_000);
const WORKER_CONCURRENCY = parseEnvNumber(process.env.WORKER_CONCURRENCY, 2, 1, 8);
const PER_MONITOR_CONCURRENCY = parseEnvNumber(process.env.PER_MONITOR_CONCURRENCY, 1, 1);
const DEMO_RUN_MS = parseEnvNumber(process.env.DEMO_RUN_MS, 1_200, 0);
const LEASE_TTL_MS = parseEnvNumber(process.env.LEASE_TTL_MS, DEFAULT_LEASE_MS, 10_000);
const MAX_THINKING_CHARS = 20_000;
const MAX_TRACE_CHARS = 1_600;
/** Profile text injected into the chat prompt; the task prompt has its own budget. */
const MAX_PROFILE_PROMPT_CHARS = 3_600;
/**
 * Safety caps for the transient desktop-pet chat state. A hung model call can
 * never pin `thinking`/`replying` on the pet state endpoint: `until` goes stale
 * and GET /api/pet/state falls back to the environment action.
 */
const PET_CHAT_TIMEOUT_MS = 3 * 60_000;
/** How long `replying` is held after the final delta (scaled by reply length). */
const PET_CHAT_REPLY_MIN_MS = 2_500;
const PET_CHAT_REPLY_MAX_MS = 12_000;

const SENSITIVE_SOURCE_CONFIG_KEY = /(secret|token|password|passwd|apikey|api_key|cookie|auth|privatekey|private_key)/i;

/**
 * Strip every credential-like field from a source's config before forwarding
 * it to an isolated task worker process (prevents secrets/tokens/passwords from
 * leaking across the worker boundary or into run traces).
 */
export function sanitizeSourceConfigForWorker<T extends Record<string, unknown>>(config: T): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config ?? {})) {
    if (SENSITIVE_SOURCE_CONFIG_KEY.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}

type Emit = (event: Record<string, unknown>) => void;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clipText(text: string, max = MAX_TRACE_CHARS): string {
  const clean = text.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function formatTraceValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  return clipText(text) || undefined;
}

/** Tool results are `{ content: [...] }` in Pi; prefer the human-readable text. */
function toolResultText(result: unknown): string | undefined {
  if (typeof result === "object" && result !== null && "content" in result) {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const text = content
        .filter(
          (block): block is { type: "text"; text: string } =>
            typeof block === "object" &&
            block !== null &&
            "type" in block &&
            (block as { type?: unknown }).type === "text" &&
            typeof (block as { text?: unknown }).text === "string",
        )
        .map((block) => block.text)
        .join("\n");
      if (text.trim()) return clipText(text);
    }
  }
  if (typeof result === "string") return clipText(result);
  return undefined;
}

export interface RuntimeOptions {
  notifier?: Notifier;
  tickMs?: number;
  pollMs?: number;
  workerTimeoutMs?: number;
  concurrency?: number;
  demoRunMs?: number;
  outboxWindowMs?: number;
  backupDir?: string;
  autoBackup?: boolean;
}

/**
 * The control plane. A single process owns the database, so the scheduler is
 * deliberately serial: one tick at a time, claiming work with leases, and
 * never holding a model session open between runs.
 */
export class Runtime {
  readonly store: Store;
  readonly notifier: Notifier;
  /** Feishu / Lark capability: client, token cache and the always-on watcher. */
  readonly feishu: FeishuService;
  /** Personal Activity Journal watcher (Feishu Drive docs + local workspaces + Git). */
  readonly activityWatcher: ActivityWatcher;
  /** Hot-pluggable capability catalog and the user's enable/config state. */
  readonly plugins: PluginService;
  /** Per-user SSE event bus for real-time control-plane updates. */
  readonly events = new ControlEventBus();
  /**
   * Transient desktop-pet chat state: `thinking` while the model is working and
   * `replying` for a short hold after the answer. Read by GET /api/pet/state
   * (server/routes/pet.ts); `until` is an epoch-ms deadline so a stale moment can
   * never outlive its turn even if the clearing timer is lost.
   */
  petChatMoment: { kind: "thinking" | "replying"; until: number } | null = null;
  private petMomentTimer?: NodeJS.Timeout;
  private tickMs: number;
  private pollMs: number;
  private workerTimeoutMs: number;
  private concurrency: number;
  private demoRunMs: number;
  private outboxWindowMs?: number;

  private tickTimer?: NodeJS.Timeout;
  private ticking = false;
  private stopping = false;
  private startedAt = 0;
  private lastPruneAt = 0;
  private backupDir: string;
  private autoBackup: boolean;
  private owner = `runtime:${process.pid}`;
  /** Task id → child process (undefined while a demo run is in flight). */
  private active = new Map<string, ChildProcess | undefined>();
  /** Checkpoint progress SSE throttle: last emit time and trailing timer per task. */
  private progressEmitAt = new Map<string, number>();
  private progressTimers = new Map<string, NodeJS.Timeout>();
  private chatChain: Promise<void> = Promise.resolve();
  private cachedBackupAt?: string;
  private cachedBackupCheckedMs = 0;

  constructor(store: Store, options: RuntimeOptions = {}) {
    this.store = store;
    // Upgrade path: patch known-bad template source URLs (and their stale error
    // counters) before the first bootstrap is served, so the very first screen
    // never shows a red「信息源连接异常」banner for a bug that is already fixed.
    try {
      repairLegacySourceUrls(this.store);
    } catch (error) {
      console.warn(`[sources] legacy repair skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      if (this.store.migrateLegacyBriefingDefaults()) {
        console.log("[briefing] legacy weekly defaults migrated to Monday 09:00");
      }
    } catch (error) {
      console.warn(`[briefing] default migration skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
    // Upgrade path: older builds shipped the non-existent `deepseek-chat` as the
    // default model; rewrite persisted settings/connections (and config.json)
    // before the first bootstrap so the next model call cannot 404 again.
    try {
      const repairedModels = this.store.migrateLegacyModelIds();
      if (repairedModels > 0) {
        console.log(`[models] migrated ${repairedModels} legacy DeepSeek model id(s) to deepseek-flash`);
      }
    } catch (error) {
      console.warn(`[models] legacy model migration skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.plugins = new PluginService(store, BUILTIN_PLUGINS);
    this.feishu = new FeishuService(store, (sourceId, items) => this.ingestSourceItems(sourceId, items));
    this.activityWatcher = new ActivityWatcher(
      store,
      this.feishu,
      (entry) => {
        this.events.emit("activity_updated", {
          id: entry.id,
          kind: entry.kind,
          source: entry.source,
          title: entry.title,
        });
      },
      () => this.plugins.enabled("feishu"),
    );
    this.notifier =
      options.notifier ??
      createNotifier({
        dir: store.dir,
        feishu: async (chatId, text, options) => {
          if (!this.plugins.enabled("feishu")) throw new Error("飞书插件已停用，无法投递");
          if (options?.replyTo) {
            await this.feishu.replyToMessage(options.replyTo, text);
            return;
          }
          await this.feishu.sendText(chatId, text);
        },
        pluginChannel: async (channel, msg) => {
          await this.plugins.deliverChannel(channel, msg);
        },
        onDelivered: (msg) => {
          this.events.emit("notification", {
            channel: msg.channel,
            title: msg.title,
            body: msg.body.slice(0, 280),
          });
        },
      });
    this.tickMs = options.tickMs ?? WORKER_TICK_MS;
    this.pollMs = options.pollMs ?? POLL_INTERVAL_MS;
    this.workerTimeoutMs = options.workerTimeoutMs ?? WORKER_TIMEOUT_MS;
    this.concurrency = options.concurrency ?? WORKER_CONCURRENCY;
    this.demoRunMs = options.demoRunMs ?? DEMO_RUN_MS;
    this.outboxWindowMs = options.outboxWindowMs;
    this.backupDir = options.backupDir ?? path.join(store.systemDir, "backups");
    this.autoBackup = options.autoBackup ?? process.env.AUTO_BACKUP !== "0";
  }

  start(): void {
    if (this.tickTimer) return;
    this.stopping = false;
    this.startedAt = Date.now();
    ensureMemoryFiles(this.store);
    this.recover();
    void this.plugins.reloadDynamicPlugins().catch((error) => {
      console.warn(`[plugins] dynamic plugin load failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    // Feishu is a standing capability, but only while its plugin is enabled.
    if (this.plugins.enabled("feishu")) {
      try {
        this.feishu.start();
      } catch (error) {
        console.error(`[feishu] watcher failed to start: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.activityWatcher.start();
    this.tickTimer = setInterval(() => void this.tick(), this.tickMs);
    void this.tick();
  }

  stop(): void {
    this.stopping = true;
    this.activityWatcher.stop();
    this.feishu.stop();
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = undefined;
    for (const taskId of this.active.keys()) {
      this.finishCheckpoint(taskId, "interrupted", { onlyIfRunning: true });
      // A clean stop (quit, restart for an upgrade) hands the task back to the
      // queue without charging it an attempt; it resumes from its checkpoint.
      try {
        requeueForShutdown(this.store, taskId, this.owner);
      } catch {
        // database already closed: boot recovery requeues it instead
      }
    }
    for (const child of this.active.values()) child?.kill();
    this.active.clear();
  }

  /** Is this task running in this process right now? */
  private isAlive(row: { id: string; lease_owner: string | null }): boolean {
    return row.lease_owner === this.owner && this.active.has(row.id);
  }

  /**
   * Cancel is a product action, not just a database write: the child must stop
   * spending tokens and must not keep calling tools after the user said stop.
   */
  cancelTask(taskId: string, reason = "user_cancelled"): boolean {
    const existing = this.store.getTask(taskId);
    if (!existing || isTerminalStatus(existing.status)) return false;
    const task = this.store.updateTask(taskId, {
      status: "cancelled",
      cancelReason: reason,
      finishedAt: new Date().toISOString(),
    });
    const child = this.active.get(taskId);
    if (child) {
      try {
        child.kill();
      } catch {
        // already gone
      }
    }
    if (task) this.finishCheckpoint(task.id, "cancelled");
    if (task?.sessionId) this.store.refreshSession(task.sessionId);
    if (task) this.events.emit("task_updated", { taskId: task.id, status: "cancelled" });
    return Boolean(task);
  }

  /** HTTP handlers call this after a Monitor change; it pulls sources forward. */
  wake(sourceIds?: string[]): void {
    if (this.stopping) return;
    const now = new Date();
    for (const sourceId of sourceIds ?? []) pullForwardSourceTimer(this.store, sourceId, now);
    setImmediate(() => {
      if (!this.stopping) void this.tick();
    });
  }

  /** Boot recovery: requeue orphaned runs, then let the tick schedule timers. */
  private recover(): void {
    try {
      // No worker survives a restart: whatever was mid-run is now resumable.
      const interrupted = markRunningInterrupted(this.store.dir);
      if (interrupted) console.log(`[recovery] ${interrupted} task checkpoint(s) marked interrupted`);
    } catch (error) {
      console.warn(`[recovery] checkpoint scan failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const { requeued, failed } = reconcileTasks(this.store, new Date(), MAX_ATTEMPTS, {
      alive: (row) => this.isAlive(row),
      ignoreLease: true,
    });
    if (requeued || failed) {
      console.log(`[recovery] requeued ${requeued} task(s), failed ${failed} after lease expiry`);
    }
    ensureSourceTimers(this.store, new Date(), this.pollMs, {
      isSourceEnabled: (type) => this.plugins.sourceEnabled(type),
    });
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    const now = new Date();
    const settings = this.store.getSettings();
    try {
      reconcileTasks(this.store, now, MAX_ATTEMPTS, { alive: (row) => this.isAlive(row) });
      ensureSourceTimers(this.store, now, this.pollMs, {
        isSourceEnabled: (type) => this.plugins.sourceEnabled(type),
      });
      await this.fireDueTimers(now);
      this.fireDueSchedules(now);
      flushPendingMonitors(this.store, now);
      flushUnroutedEvents(this.store, now);
      // Daily digest / weekly report at the user's own configured time. On an
      // ordinary tick this is pure local date math; the period keys in SQLite
      // make sure a day/week is pushed exactly once across ticks and restarts.
      await runDueBriefings(this.store, now, settings, () => this.ensureFreshActivities());
      // Always-on plugins (self-evolution) get the same clock. They are expected
      // to decide their own cadence and return immediately.
      await this.plugins.tick(now);
      await this.dispatch(now);
      // Quiet hours hold delivery, not work: results keep accumulating and go
      // out when the window closes.
      if (!inQuietHours(now, settings.quietStart, settings.quietEnd)) {
        await drainOutbox(this.store, this.notifier, { now, windowMs: this.outboxWindowMs });
      }
      if (now.getTime() - this.lastPruneAt > 60 * 60_000) {
        this.lastPruneAt = now.getTime();
        this.maintain(now);
      }
    } catch (error) {
      console.error(`[tick] ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.ticking = false;
    }
  }

  /** Tell the user once per day that the ceiling was hit, then stay quiet. */
  private announceCostCap(now: Date): void {
    const day = startOfLocalDay(now).toISOString();
    // Persist the day in SQLite: a restart used to re-send the notice because
    // the guard lived only in process memory.
    if (this.store.db.getMeta("cost_cap_notice_day") === day) return;
    this.store.db.setMeta("cost_cap_notice_day", day);
    const cap = this.store.getSettings().dailyCostCapUsd;
    try {
      notifyNow(this.store, {
        title: "已达到每日花费上限",
        body: `今天已经花到 $${cap.toFixed(2)}，后台任务会停到明天。可以在运行台里调整上限或关闭。`,
      });
    } catch (error) {
      console.warn(`[budget] could not queue cap notice: ${error instanceof Error ? error.message : String(error)}`);
    }
    console.warn(`[budget] daily cap $${cap} reached at ${now.toISOString()}`);
  }

  /**
   * User-defined schedules become ordinary manual tasks. A scheduled task is
   * just "the same request, queued again by the clock", so it inherits the
   * worker budget, tool bundle and audit trail without a new execution path.
   */
  private fireDueSchedules(now: Date): void {
    for (const schedule of this.store.dueSchedules(now)) {
      try {
        const task = this.store.createManualTask({
          instruction: schedule.instruction,
          title: schedule.instruction.replace(/\s+/g, " ").slice(0, 60),
          triggerKind: "schedule",
          scheduleId: schedule.id,
          originChatSessionId: schedule.originChatSessionId,
          provenanceTags: schedule.provenanceTags,
        });
        this.store.markScheduleFired(schedule.id, now);
        try {
          appendHistoryJournal(this.store, {
            kind: "schedule_fired",
            title: `定时计划触发：${task.title}`,
            detail: `${schedule.timeOfDay} (${schedule.frequency})`,
            provenanceTags: task.provenanceTags,
            chatSessionId: schedule.originChatSessionId,
            scheduleId: schedule.id,
            taskId: task.id,
            now,
          });
        } catch {
          // journal write is best-effort
        }
        console.log(`[schedule] fired ${schedule.id} -> ${task.id}`);
      } catch (error) {
        console.error(`[schedule] ${schedule.id}: ${error instanceof Error ? error.message : String(error)}`);
        // Advance anyway so a broken schedule cannot spin the tick.
        this.store.markScheduleFired(schedule.id, now);
      }
    }
  }

  /** Chat turns are not `runs`, so their usage has to be added explicitly. */
  private chatCostSince(sinceIso: string): number {
    const row = this.store.db.get<{ cost: number }>(
      `SELECT COALESCE(SUM(CAST(json_extract(usage_json, '$.costUsd') AS REAL)), 0) AS cost
         FROM chat_messages WHERE created_at >= ? AND usage_json IS NOT NULL`,
      sinceIso,
    );
    return Number(row?.cost ?? 0);
  }

  /** Today's spend (tasks + chat), compared with the user's ceiling. Zero means "no ceiling". */
  private overDailyCap(now: Date): boolean {
    const cap = this.store.getSettings().dailyCostCapUsd;
    if (!cap || cap <= 0) return false;
    const since = startOfLocalDay(now).toISOString();
    const row = this.store.db.get<{ cost: number }>(
      "SELECT COALESCE(SUM(cost_usd), 0) AS cost FROM runs WHERE started_at >= ?",
      since,
    );
    return Number(row?.cost ?? 0) + this.chatCostSince(since) >= cap;
  }

  private async fireDueTimers(now: Date): Promise<void> {    for (const timer of dueTimers(this.store, now)) {
      if (timer.kind === "source_poll") {
        const source = sourceOfTimer(this.store, timer);
        if (!source) {
          markTimerFired(this.store, timer, new Date());
          continue;
        }
        // A disabled plugin stops being observed immediately, without deleting
        // the user's source or its history.
        if (!this.plugins.sourceEnabled(source.type)) {
          markTimerFired(this.store, timer, new Date());
          continue;
        }
        try {
          const items = await this.plugins.fetchSource(source);
          this.store.recordSourcePoll(source.id, { at: new Date().toISOString() });
          if (items.length) {
            const ingested = ingestItems(this.store, source, items, new Date());
            if (ingested.accepted > 0) {
              for (const item of items) {
                if (/^(?:jd|taobao)-rush:hit:/.test(item.externalId)) {
                  this.events.emit("notification", {
                    id: `rush_${Date.now()}_${source.id}`,
                    title: item.title,
                    body: (item.abstract ?? "检测到放货并已加入购物车，请立即打开购物车确认付款！").slice(0, 220),
                    url: item.url,
                    createdAt: new Date().toISOString(),
                  });
                }
              }
            }
          }
          if (source.type === "jd" || source.type === "taobao") {
            this.events.emit("bootstrap_dirty", { reason: "source_polled", sourceId: source.id });
          }
          markTimerFired(this.store, timer, new Date());
        } catch (error) {
          const failures = this.store.nextSourcePollFailureCount(source.id) + 1;
          const message = error instanceof Error ? error.message : String(error);
          this.store.recordSourcePoll(source.id, { at: new Date().toISOString(), error: message });
          markTimerFired(this.store, timer, new Date(), { failed: true, failureCount: failures });
          console.warn(`[poll] ${source.name}: ${message} (failure ${failures})`);
        }
        continue;
      }
      // follow-ups become ordinary wakes; the payload decides what to do later.
      markTimerFired(this.store, timer, new Date());
    }
  }

  /** Push sources (webhooks) enter through exactly the same inbox path. */
  ingestSourceItems(sourceId: string, items: SourceItem[]): { created: number; buffered: number; skipped: number; accepted: number } {
    const source = this.store.getSource(sourceId);
    if (!source) throw new Error("source not found");
    const result = ingestItems(this.store, source, items, new Date());
    if (result.accepted > 0) {
      this.events.emit("inbox_updated", { sourceId, ...result });
      for (const item of items) {
        if (/^(?:jd|taobao)-rush:hit:/.test(item.externalId)) {
          this.events.emit("notification", {
            id: `rush_${Date.now()}_${source.id}`,
            title: item.title,
            body: (item.abstract ?? "检测到放货并已加入购物车，请立即打开购物车确认付款！").slice(0, 220),
            url: item.url,
            createdAt: new Date().toISOString(),
          });
        }
      }
    }
    this.wake([sourceId]);
    return result;
  }

  /** Immediate on-demand source poll used by UI "拉取" action (`POST /api/sources/:id/poll`). */
  async pollSourceNow(sourceId: string): Promise<{ fetched: number; newEvents: number }> {
    const source = this.store.getSource(sourceId);
    if (!source) throw new Error("信息源不存在");
    if (!this.plugins.sourceEnabled(source.type)) {
      throw new Error("提供该来源的插件当前已停用");
    }
    try {
      const items = await this.plugins.fetchSource(source);
      this.store.recordSourcePoll(source.id, { at: new Date().toISOString() });
      const ingested = items.length
        ? ingestItems(this.store, source, items, new Date())
        : { created: 0, buffered: 0, skipped: 0, accepted: 0 };
      if (ingested.accepted > 0) {
        this.events.emit("inbox_updated", { sourceId, ...ingested });
        for (const item of items) {
          if (/^(?:jd|taobao)-rush:hit:/.test(item.externalId)) {
            this.events.emit("notification", {
              id: `rush_${Date.now()}_${source.id}`,
              title: item.title,
              body: (item.abstract ?? "检测到放货并已加入购物车，请立即打开购物车确认付款！").slice(0, 220),
              url: item.url,
              createdAt: new Date().toISOString(),
            });
          }
        }
      }
      if (source.type === "jd" || source.type === "taobao") {
        this.events.emit("bootstrap_dirty", { reason: "source_polled", sourceId: source.id });
      }
      this.wake([source.id]);
      return { fetched: items.length, newEvents: ingested.accepted };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.store.recordSourcePoll(source.id, { at: new Date().toISOString(), error: message });
      throw error;
    }
  }

  private resolveBackgroundModel(): { connectionId?: string; provider: string; model: string } {
    const settings = this.store.getSettings();
    const bgSpec = parseConnectionSpec(settings.backgroundConnectionId);
    if (bgSpec) {
      const bgConn = this.store.getApiConnection(settings.backgroundConnectionId!);
      if (bgConn && this.store.hasApiKeyForConnection(bgConn.id)) {
        const info = getProvider(bgConn.provider, settings.customProviders, this.store.config.ollamaBaseUrl);
        return {
          connectionId: bgConn.id,
          provider: info.id,
          model:
            bgSpec.modelOverride ||
            settings.backgroundModel?.trim() ||
            bgConn.model ||
            info.models[0] ||
            settings.model,
        };
      }
    }
    const bgProvider = settings.backgroundProvider?.trim();
    const bgModel = settings.backgroundModel?.trim();
    if (bgProvider && this.store.hasApiKey(bgProvider)) {
      const info = getProvider(bgProvider, settings.customProviders, this.store.config.ollamaBaseUrl);
      return {
        provider: info.id,
        model: bgModel || info.models[0] || settings.model,
      };
    }
    const activeConn = settings.activeConnectionId
      ? this.store.getApiConnection(settings.activeConnectionId)
      : undefined;
    if (activeConn) {
      return {
        connectionId: activeConn.id,
        provider: activeConn.provider,
        model: settings.provider === activeConn.provider && settings.model ? settings.model : activeConn.model,
      };
    }
    return { provider: settings.provider, model: settings.model };
  }

  private async dispatch(now: Date): Promise<void> {
    const settings = this.store.getSettings();
    if (settings.paused) return;
    const bgTarget = this.resolveBackgroundModel();
    const hasBgKey = bgTarget.connectionId
      ? this.store.hasApiKeyForConnection(bgTarget.connectionId)
      : this.store.hasApiKey(bgTarget.provider);
    if (!settings.demoMode && !hasBgKey) return;
    if (this.overDailyCap(now)) {
      this.announceCostCap(now);
      return;
    }

    while (this.active.size < this.concurrency) {
      const task = claimNextTask(this.store, this.owner, {
        now,
        leaseMs: LEASE_TTL_MS,
        perMonitorLimit: PER_MONITOR_CONCURRENCY,
      });
      if (!task) return;
      this.active.set(task.id, undefined);
      void this.runTask(task, settings.demoMode).catch((error) => {
        console.error(`[dispatch] ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
        this.active.delete(task.id);
      });
    }
  }

  private async runTask(task: Task, demoMode: boolean): Promise<void> {
    const settings = this.store.getSettings();
    let run: RunRecord | undefined;
    const heartbeat = setInterval(() => {
      try {
        if (this.stopping || !extendLease(this.store, task.id, this.owner, LEASE_TTL_MS)) {
          clearInterval(heartbeat);
        }
      } catch {
        clearInterval(heartbeat);
      }
    }, Math.max(1_000, Math.floor(LEASE_TTL_MS / 3)));
    heartbeat.unref?.();

    try {
      const bgTarget = this.resolveBackgroundModel();
      run = startRun(this.store, task, { provider: bgTarget.provider, model: bgTarget.model });
      this.events.emit("task_updated", { taskId: task.id, status: "running" });
      const resume = this.beginCheckpoint(task, run.id, !demoMode);
      const result = demoMode ? await this.runDemoTask(task, run.id) : await this.runWorker(task, run.id, resume);
      if (this.stopping) {
        // stop() killed the worker and already requeued the task: a truncated
        // outcome from a killed child must never be recorded as a real failure.
        this.finishCheckpoint(task.id, "interrupted", { onlyIfRunning: true });
        try {
          finishRun(this.store, run.id, {
            status: "failed",
            steps: result.steps,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            costUsd: result.costUsd,
            error: "interrupted: Heron was shutting down",
          });
        } catch {
          // database may already be closed
        }
        return;
      }
      const current = this.store.getTask(task.id);
      if (current?.status === "cancelled") {
        this.finishCheckpoint(task.id, "cancelled");
        // The user cancelled while the worker was running: keep the cancellation
        // while still recording any tokens/spend the worker already incurred.
        if (run) {
          finishRun(this.store, run.id, {
            status: "failed",
            steps: result.steps,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            costUsd: result.costUsd,
            error: "cancelled by user",
          });
        }
        if (current.sessionId) this.store.refreshSession(current.sessionId);
        return;
      }
      if (result.trace) {
        const monitor = task.monitorId ? this.store.getMonitor(task.monitorId) : undefined;
        result.trace.provenance = {
          triggerKind: task.triggerKind,
          originChatSessionId: task.originChatSessionId,
          monitorId: task.monitorId,
          monitorName: monitor?.name,
          scheduleId: task.scheduleId,
          eventId: task.eventId,
          sourceId: task.sourceId,
          sourceName: task.sourceName,
          tags: task.provenanceTags,
        };
      }
      const tracePath = result.trace ? this.writeTrace(run.id, result.trace) : undefined;
      if (tracePath) result.trace = undefined;
      const completed = completeTask(this.store, task.id, result);
      this.finishCheckpoint(
        task.id,
        completed?.status === "done" ? "done" : completed?.status === "cancelled" ? "cancelled" : "failed",
        { error: completed?.status === "failed" ? completed.error : undefined },
      );
      finishRun(this.store, run.id, {
        status: result.status === "done" ? "completed" : result.status === "cancelled" ? "completed" : "failed",
        steps: result.steps,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costUsd: result.costUsd,
        error: result.error,
        tracePath,
      });
      if (completed?.sessionId) this.store.refreshSession(completed.sessionId);
      if (completed && completed.status === "done") {
        if (task.monitorId) {
          appendMonitorProgress(
            this.store,
            task.monitorId,
            `${completed.title} → ${clampSummary(completed.summary ?? "")}`,
            new Date(),
            completed.provenanceTags,
          );
        }
        try {
          appendHistoryJournal(this.store, {
            kind: "task_finished",
            title: completed.title,
            detail: clampSummary(completed.summary ?? ""),
            provenanceTags: completed.provenanceTags,
            chatSessionId: completed.originChatSessionId,
            monitorId: completed.monitorId,
            scheduleId: completed.scheduleId,
            taskId: completed.id,
            eventId: completed.eventId,
          });
        } catch {
          // journal write is best-effort
        }
        try {
          const summarySnippet = (completed.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 220);
          if (summarySnippet && !completed.demo) {
            recordMemoryItem(this.store, {
              content: `任务产出：《${completed.title}》— ${summarySnippet}`,
              dimension: "interests",
              layer: "episodic",
              sourceKind: "task_result",
              monitorId: completed.monitorId,
              originChatSessionId: completed.originChatSessionId,
              taskId: completed.id,
              scheduleId: completed.scheduleId,
              eventId: completed.eventId,
              provenanceTags: completed.provenanceTags,
              confidence: 0.68,
              salience: 0.62,
            });
          }
        } catch {
          // auxiliary memory write is non-fatal
        }
        try {
          if (!completed.demo) {
            const monitorName = completed.monitorId
              ? this.store.getMonitor(completed.monitorId)?.name
              : undefined;
            const rec = recordActivity(this.store, {
              kind: "task_done",
              source: monitorName || completed.sourceName || "Heron 任务",
              title: completed.title,
              summary: (completed.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 260),
              url: completed.url,
              dedupeKey: `task:${completed.id}`,
              occurredAt: completed.finishedAt ?? nowIso(),
              metadata: {
                taskId: completed.id,
                monitorId: completed.monitorId,
              },
            });
            if (rec.created && rec.entry) {
              this.events.emit("activity_updated", {
                id: rec.entry.id,
                kind: rec.entry.kind,
                source: rec.entry.source,
                title: rec.entry.title,
              });
            }
          }
        } catch {
          // activity journal write is non-fatal
        }
        recordTaskResult(this.store, completed);
      }
      if (completed) {
        this.events.emit("task_updated", {
          taskId: completed.id,
          status: completed.status,
          monitorId: completed.monitorId,
          scheduleId: completed.scheduleId,
        });
        // Push every completed or failed task execution result directly into its associated conversation:
        // - If originated from a chat session, deliver right into that chat;
        // - If configured directly as a standalone task, automatically ensure/start a dedicated conversation.
        if (completed.status === "done" || completed.status === "failed") {
          let targetSession = completed.originChatSessionId
            ? this.store.getChatSession(completed.originChatSessionId)
            : undefined;
          const autoId = completed.monitorId ?? completed.scheduleId;
          if (!targetSession && autoId) {
            targetSession = this.store.ensureAutomationChatSession(autoId, { backfill: false });
          }
          if (targetSession && !this.store.hasTaskCardInSession(targetSession.id, completed.id)) {
            const monitorName = completed.monitorId
              ? this.store.getMonitor(completed.monitorId)?.name
              : undefined;
            const prefix = monitorName ? `【${monitorName}】` : completed.scheduleId ? "【定时任务】" : "【后台任务】";
            const cardText =
              completed.status === "done"
                ? `${prefix} **${completed.title}**\n\n${completed.summary ?? "已完成执行。"}`
                : `${prefix} **${completed.title}** 未完成：${completed.error ?? completed.cancelReason ?? "执行失败"}`;
            const preview = (completed.summary ?? completed.error ?? completed.cancelReason ?? "").slice(0, 180);
            this.store.addChat({
              id: uid("msg"),
              sessionId: targetSession.id,
              role: "assistant",
              text: cardText,
              createdAt: nowIso(),
              taskCard: {
                taskId: completed.id,
                title: completed.title,
                status: completed.status,
                summary: completed.summary ?? completed.error ?? completed.cancelReason,
                summaryPreview: preview,
                monitorId: completed.monitorId,
                scheduleId: completed.scheduleId,
                sourceName: completed.sourceName,
                url: completed.url,
              },
            });
            this.events.emit("chat_updated", {
              sessionId: targetSession.id,
              taskId: completed.id,
            });
          }
        }
      }
      // A rejection is information, not a reason to idle: retry the next
      // buffered candidate shortly instead. Any model-driven skip counts (the
      // old code only matched the literal "not_relevant", which never happened
      // because the prompt asks for a human-readable sentence).
      if (completed?.status === "cancelled" && completed.cancelReason !== "user_cancelled") {
        if (scheduleRetryAfterRejection(this.store, completed)) this.wake();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // During shutdown the database may already be closed; throwing here would
      // surface as an unhandled rejection and a non-zero exit for a clean stop.
      // A stop/restart leaves the checkpoint resumable; a real failure closes it.
      this.finishCheckpoint(task.id, this.stopping ? "interrupted" : "failed", {
        error: message,
        onlyIfRunning: true,
      });
      if (!this.stopping) {
        try {
          const failed = completeTask(this.store, task.id, { status: "failed", error: message });
          if (run) finishRun(this.store, run.id, { status: "failed", error: message });
          const sessionId = failed?.sessionId ?? task.sessionId;
          if (sessionId) this.store.refreshSession(sessionId);
        } catch {
          // best effort: nothing useful left to persist
        }
      }
    } finally {
      clearInterval(heartbeat);
      this.active.delete(task.id);
    }
  }

  /** Persist the full prompt/response/tool transcript so a run is debuggable. */
  private writeTrace(runId: string, trace: RunTrace): string {
    const dir = path.join(this.store.systemDir, "traces");
    fs.mkdirSync(dir, { recursive: true });
    const relative = path.posix.join(".heron", "traces", `${runId}.json`);
    fs.writeFileSync(path.join(this.store.dir, relative), `${JSON.stringify(trace, null, 2)}\n`, "utf8");
    return relative;
  }

  // ------------------------------------------------------------ checkpoints

  /**
   * Open this attempt's checkpoint. When the previous attempt of the same task
   * was interrupted (crash, restart, lease expiry) mid-run, its transcript is
   * returned as `resume` so the worker continues instead of starting over. The
   * queue's attempt counter / MAX_ATTEMPTS still bound how often this happens.
   */
  private beginCheckpoint(task: Task, runId: string, allowResume: boolean): WorkerResume | undefined {
    try {
      const prior = readCheckpoint(this.store.dir, task.id);
      let resume: WorkerResume | undefined;
      let resumedFrom: TaskCheckpoint["resumedFrom"];
      if (
        allowResume &&
        prior &&
        (prior.status === "running" || prior.status === "interrupted") &&
        prior.runId !== runId &&
        prior.messages.length > 1
      ) {
        resume = { messages: prior.messages, steps: prior.steps, fromRunId: prior.runId, fromAttempt: prior.attempt };
        resumedFrom = { runId: prior.runId, attempt: prior.attempt, steps: prior.steps, at: nowIso() };
      }
      writeCheckpoint(this.store.dir, {
        taskId: task.id,
        runId,
        attempt: task.attempts ?? 1,
        status: "running",
        steps: resume ? prior?.steps ?? 0 : 0,
        lastTool: resume ? prior?.lastTool : undefined,
        lastToolAt: resume ? prior?.lastToolAt : undefined,
        messages: resume?.messages ?? [],
        resumedFrom,
      });
      if (resume) {
        console.log(`[checkpoint] ${task.id}: resuming attempt ${task.attempts ?? "?"} from step ${resume.steps}`);
      }
      return resume;
    } catch (error) {
      console.warn(`[checkpoint] ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** Persist a worker progress snapshot and tell the UI (throttled). */
  private recordCheckpoint(task: Task, runId: string | undefined, message: WorkerCheckpointMessage): void {
    try {
      const current = readCheckpoint(this.store.dir, task.id);
      // Never let a late snapshot reopen a closed checkpoint or overwrite a newer attempt's.
      if (current && current.status !== "running") return;
      if (current?.runId && runId && current.runId !== runId) return;
      const steps = Math.max(0, Math.floor(Number(message.steps) || 0));
      const lastTool = typeof message.lastTool === "string" ? message.lastTool.slice(0, 120) : current?.lastTool;
      writeCheckpoint(this.store.dir, {
        taskId: task.id,
        runId: runId ?? current?.runId,
        attempt: current?.attempt ?? task.attempts ?? 1,
        status: "running",
        steps,
        lastTool,
        lastToolAt: typeof message.lastToolAt === "string" ? message.lastToolAt : current?.lastToolAt,
        startedAt: current?.startedAt,
        messages: Array.isArray(message.messages) ? message.messages : current?.messages ?? [],
        partialText: typeof message.partialText === "string" ? message.partialText : undefined,
        resumedFrom: current?.resumedFrom,
      });
      this.emitProgress(task.id, { steps, lastTool });
    } catch (error) {
      console.warn(`[checkpoint] ${task.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private emitProgress(taskId: string, progress: { steps: number; lastTool?: string }): void {
    const pending = this.progressTimers.get(taskId);
    if (pending) clearTimeout(pending);
    this.progressTimers.delete(taskId);
    const fire = () => {
      this.progressTimers.delete(taskId);
      this.progressEmitAt.set(taskId, Date.now());
      this.events.emit("task_updated", { taskId, progress });
    };
    const wait = 1_000 - (Date.now() - (this.progressEmitAt.get(taskId) ?? 0));
    if (wait <= 0) {
      fire();
      return;
    }
    const timer = setTimeout(fire, wait);
    timer.unref?.();
    this.progressTimers.set(taskId, timer);
  }

  private finishCheckpoint(
    taskId: string,
    status: CheckpointStatus,
    options: { error?: string; onlyIfRunning?: boolean } = {},
  ): void {
    const pending = this.progressTimers.get(taskId);
    if (pending) clearTimeout(pending);
    this.progressTimers.delete(taskId);
    this.progressEmitAt.delete(taskId);
    try {
      if (options.onlyIfRunning && readCheckpoint(this.store.dir, taskId)?.status !== "running") return;
      markCheckpoint(this.store.dir, taskId, status, { error: options.error });
    } catch {
      // checkpoints are advisory
    }
  }

  private async runDemoTask(task: Task, runId?: string): Promise<WorkerResult> {
    if (this.demoRunMs) await sleep(this.demoRunMs);
    // Demo runs have no worker, but the progress UI should still show a step.
    this.recordCheckpoint(task, runId, { type: "checkpoint", steps: 1, lastTool: "demo_summary", lastToolAt: nowIso(), messages: [] });
    const monitor = task.monitorId ? this.store.getMonitor(task.monitorId) : undefined;
    const excerpt = (task.abstract ?? task.title).replace(/\s+/g, " ").slice(0, 180);
    return {
      status: "done",
      demo: true,
      summary: clampSummary(
        `（演示摘要）${task.title}：${excerpt}${excerpt.length >= 180 ? "…" : ""} 这是 Always-On 流程的示例输出；配置 API Key 后会由 Pi agent 生成真实摘要。`,
        monitor?.maxSummaryChars,
      ),
      steps: 1,
      costUsd: 0,
    };
  }

  private async runWorker(task: Task, runId: string, resume?: WorkerResume): Promise<WorkerResult> {
    const settings = this.store.getSettings();
    const bgTarget = this.resolveBackgroundModel();
    const monitor = task.monitorId ? this.store.getMonitor(task.monitorId) : undefined;
    const schedule = task.scheduleId ? this.store.getSchedule(task.scheduleId) : undefined;
    const source = this.store.getSource(task.sourceId);
    if (!source) throw new Error("source missing");

    const explicitTools = monitor?.tools ?? schedule?.tools;
    const workspaceDir = resolveWorkspaceRoot(
      this.store,
      task.workspaceDir ?? monitor?.workspaceDir ?? schedule?.workspaceDir,
    );

    // Never hand source credentials (secrets, tokens, passwords, cookies, API keys) to a task worker.
    const safeSourceConfig = sanitizeSourceConfigForWorker(source.config);
    const memory = memoryPack(this.store, {
      monitorId: task.monitorId,
      query: [task.title, monitor?.intent, task.instruction].filter(Boolean).join(" "),
      budgetTokens: Number(process.env.MEMORY_BUDGET_TOKENS || 1_200),
    });
    const allowedTools = this.plugins.allowedToolNames(explicitTools);
    const toolSpecs = this.resolveToolSpecs(allowedTools);
    const pluginInstructions = this.plugins.workerInstructionsFor(source.type, allowedTools, {
      explicitTools: Boolean(explicitTools?.length),
    });
    const basePrompt = taskSystemPrompt({
      monitor,
      source,
      memory,
      owner: { name: displayNameFor(this.store.account, this.store.owner) },
      instruction: task.instruction,
      recent: this.store.recentDoneTitles(task.monitorId, task.id, 5),
      related: findRelatedTasks(this.store, task, 3),
      maxSummaryChars: monitor?.maxSummaryChars,
    });
    const workspaceHint = `\n\n当前任务绑定的本地工作区：${workspaceDir}（调用 list_files / read_file / write_file 时使用相对该工作区的路径）。`;
    const payload: WorkerPayload = {
      task,
      monitor,
      source: { ...source, config: safeSourceConfig },
      provider: bgTarget.provider,
      model: bgTarget.model,
      demoMode: false,
      systemPrompt:
        (pluginInstructions.length
          ? `${basePrompt}\n\n这次任务的插件说明（只包含本任务用到的插件）：\n${pluginInstructions.join("\n\n")}`
          : basePrompt) + workspaceHint,
      maxSummaryChars: monitor?.maxSummaryChars,
      runId,
      workspaceDir,
      customProviders: settings.customProviders,
      ollamaBaseUrl: this.store.config.ollamaBaseUrl,
      userMessage: task.instruction
        ? taskInstructionMessage({ instruction: task.instruction, url: task.url })
        : taskUserMessage(task),
      budget: budgetFromEnv(),
      allowedTools,
      toolSpecs,
      pluginInstructions,
      ...(resume ? { resume } : {}),
    };
    return this.spawnWorker(payload, task, bgTarget.connectionId);
  }

  /**
   * Tool definitions for one task, resolved from all registered plugin manifests
   * (including hot-loaded user-space dynamic plugins).
   */
  private resolveToolSpecs(allowedTools: string[]): WorkerToolSpec[] {
    const specs: WorkerToolSpec[] = [];
    for (const plugin of this.plugins.all()) {
      if (!this.plugins.enabled(plugin.id)) continue;
      for (const tool of plugin.tools) {
        if (!allowedTools.includes(tool.name)) continue;
        if (!this.plugins.toolEnabled(plugin.id, tool.name)) continue;
        specs.push({
          name: tool.name,
          label: tool.label,
          description: tool.description,
          parameters: tool.parameters,
          pluginId: plugin.id,
          risk: tool.risk,
        });
      }
    }
    return specs;
  }

  private spawnWorker(payload: WorkerPayload, task: Task, connectionId?: string): Promise<WorkerResult> {
    return new Promise((resolve, reject) => {
      const entry = workerEntry();
      let child: ChildProcess;
      try {
        child = fork(entry.file, [], {
          execArgv: entry.execArgv,
          stdio: ["ignore", "pipe", "pipe", "ipc"],
          env: workerEnv(
            payload.provider,
            process.env,
            this.store.apiKeyFor(payload.provider, connectionId),
            payload.customProviders,
          ),
        });
      } catch (error) {
        reject(error);
        return;
      }
      this.active.set(task.id, child);
      let settled = false;
      let stderr = "";
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new Error(`worker timeout after ${this.workerTimeoutMs}ms`));
      }, this.workerTimeoutMs);

      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
        if (stderr.length > 8000) stderr = stderr.slice(-8000);
      });
      child.on("message", (message) => {
        const typed = message as { type?: string } & ToolRequest;
        if (typed?.type === "tool_request") {
          void this.handleToolRequest(child, task, payload.runId, typed);
          return;
        }
        if (typed?.type === "checkpoint") {
          if (!settled) this.recordCheckpoint(task, payload.runId, message as WorkerCheckpointMessage);
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(message as WorkerResult);
      });
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.on("exit", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`worker exited (${code ?? "?"})${stderr ? `: ${stderr.slice(-1000)}` : ""}`));
      });
      child.send(payload);
    });
  }

  /**
   * Execute a worker's tool request in the control plane. The worker never
   * holds the GitHub token, cannot reach private networks, and every call is
   * audited in `tool_calls`.
   */
  private async handleToolRequest(
    child: ChildProcess,
    task: Task,
    runId: string | undefined,
    request: ToolRequest,
  ): Promise<void> {
    const monitor = task.monitorId ? this.store.getMonitor(task.monitorId) : undefined;
    const schedule = task.scheduleId ? this.store.getSchedule(task.scheduleId) : undefined;
    const allowedTools = this.plugins.allowedToolNames(monitor?.tools ?? schedule?.tools);
    const workspaceDir = resolveWorkspaceRoot(
      this.store,
      task.workspaceDir ?? monitor?.workspaceDir ?? schedule?.workspaceDir,
    );
    let response: ToolResponse;
    try {
      const execution = await executeTool(
        this.store,
        {
          taskId: task.id,
          runId: runId ?? task.runId,
          monitorId: monitor?.id,
          taskUrl: task.url,
          workspaceDir,
          allowedTools,
          feishu: this.feishu,
          plugins: this.plugins,
        },
        request.name,
        request.args ?? {},
      );
      response = {
        type: "tool_response",
        requestId: request.requestId,
        content: execution.content,
        isError: execution.isError,
      };
    } catch (error) {
      response = {
        type: "tool_response",
        requestId: request.requestId,
        content: [{ type: "text", text: `工具网关错误：${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
    if (child.connected) {
      try {
        child.send(response);
      } catch {
        // The worker may have exited while the tool was running.
      }
    }
  }

  private hasBackupFor(day: string): boolean {
    if (!fs.existsSync(this.backupDir)) return false;
    return fs.readdirSync(this.backupDir).some((name) => name.startsWith(`alwayson-${day}`));
  }

  /** Hourly housekeeping: retention, then at most one backup per UTC day. */
  private maintain(now: Date): void {
    try {
      const pruned = this.store.pruneRetention({}, now);
      this.pruneTraces(now);
      pruneOldCheckpoints(this.store.dir, now);
      if (pruned.tasks || pruned.events || pruned.toolCalls) {
        console.log(
          `[retention] tasks=${pruned.tasks} events=${pruned.events} runs=${pruned.runs} tool_calls=${pruned.toolCalls} chat=${pruned.chat}`,
        );
      }
      const day = now.toISOString().slice(0, 10);
      if (this.autoBackup && !this.hasBackupFor(day)) {
        const { path: file, bytes } = this.store.backupTo(this.backupDir, now);
        this.store.pruneBackups(this.backupDir, Number(process.env.BACKUP_KEEP || 7));
        console.log(`[backup] ${file} (${bytes} bytes)`);
      }

      // Periodic Memory RSI consolidation & Ebbinghaus decay (at most once every 6 hours)
      const lastConsMs = Date.parse(this.store.db.getMeta("memory_rsi:last_consolidated_at") ?? "");
      if (!Number.isFinite(lastConsMs) || now.getTime() - lastConsMs >= 6 * 3_600_000) {
        consolidateMemoryRsi(this.store, { syncToProfile: false, now });
        this.store.db.setMeta("memory_rsi:last_consolidated_at", now.toISOString());
      }

      const archiveHour = parseEnvNumber(process.env.AUTO_EXPORT_HOUR, 9, 0, 23);
      const dir = archiveDir(this.store);
      const archivedDates = new Set(listArchives(dir).map((file) => file.name.slice(7, 17)));
      const due = dueArchiveDate(now, archiveHour, archivedDates);
      if (due) {
        const result = exportDay(this.store, due, dir);
        pruneArchives(dir, parseEnvNumber(process.env.EXPORT_KEEP, 30, 1, 365));
        console.log(`[archive] ${result.path} (${result.count} items)`);
      }
    } catch (error) {
      console.error(`[maintenance] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Trace files follow the same retention window as runs, so debug data does not grow forever. */
  private pruneTraces(now: Date): void {
    const dir = path.join(this.store.systemDir, "traces");
    if (!fs.existsSync(dir)) return;
    const keepDays = Math.max(1, Number(process.env.TRACE_KEEP_DAYS || 30));
    const cutoff = now.getTime() - keepDays * 86_400_000;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      try {
        if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
      } catch {
        // A locked or already-removed trace is not worth failing maintenance over.
      }
    }
  }

  // ------------------------------------------------------------------- chat

  /**
   * Chat messages are serialised instead of rejected: a second POST waits.
   *
   * The per-turn wrapper publishes the transient desktop-pet moment
   * (`thinking` → `replying`) around the real run and notifies SSE clients via
   * `pet_updated`, while forwarding every chat event unchanged so SSE ordering,
   * error handling and the chat chain stay untouched.
   */
  chat(
    message: string,
    emit: Emit,
    sessionId?: string,
    workbenchContext?: string,
    options?: { workspaceDir?: string; references?: ChatEntityRef[]; apiConnectionId?: string },
  ): Promise<void> {
    let streamedChars = 0;
    let sawDelta = false;
    let failed = false;
    const wrappedEmit: Emit = (event) => {
      if (event.type === "delta" && typeof event.text === "string" && event.text) {
        streamedChars += event.text.length;
        if (!sawDelta) {
          sawDelta = true;
          // First visible token: the character starts speaking while the rest streams.
          this.setPetChatMoment("replying", PET_CHAT_TIMEOUT_MS);
        }
      } else if (event.type === "error") {
        failed = true;
      }
      emit(event);
    };
    const run = this.chatChain.then(async () => {
      this.setPetChatMoment("thinking", PET_CHAT_TIMEOUT_MS);
      try {
        await this.runChat(message, wrappedEmit, sessionId, workbenchContext, options);
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        if (failed || streamedChars === 0) {
          this.clearPetChatMoment();
        } else {
          // Longer answers stay "replying" a little longer (2.5s – 12s) before the
          // environment action takes over again.
          const holdMs = Math.min(
            PET_CHAT_REPLY_MAX_MS,
            Math.max(PET_CHAT_REPLY_MIN_MS, PET_CHAT_REPLY_MIN_MS + streamedChars * 40),
          );
          this.setPetChatMoment("replying", holdMs);
        }
      }
    });
    this.chatChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Sets (and broadcasts) the transient pet chat moment, replacing any previous one. */
  private setPetChatMoment(kind: "thinking" | "replying", holdMs: number): void {
    if (this.petMomentTimer) {
      clearTimeout(this.petMomentTimer);
      this.petMomentTimer = undefined;
    }
    const moment = { kind, until: Date.now() + holdMs };
    this.petChatMoment = moment;
    const timer = setTimeout(() => {
      if (this.petChatMoment !== moment) return;
      this.petChatMoment = null;
      this.petMomentTimer = undefined;
      this.events.emit("pet_updated", { petChatMoment: null });
    }, Math.max(0, holdMs));
    timer.unref?.();
    this.petMomentTimer = timer;
    this.events.emit("pet_updated", { petChatMoment: { kind, until: moment.until } });
  }

  /** Clears the pet chat moment (failed/empty turns) and tells connected pets to refresh. */
  private clearPetChatMoment(): void {
    if (this.petMomentTimer) {
      clearTimeout(this.petMomentTimer);
      this.petMomentTimer = undefined;
    }
    if (!this.petChatMoment) return;
    this.petChatMoment = null;
    this.events.emit("pet_updated", { petChatMoment: null });
  }

  private resolveChatReferences(references?: ChatEntityRef[]): string | undefined {
    if (!references?.length) return undefined;
    const blocks: string[] = [];
    for (const ref of references) {
      if (ref.kind === "task") {
        const task = this.store.getTask(ref.id);
        if (task) {
          blocks.push(
            `[@结果《${task.title}》(${task.status})]\n来源：${task.sourceName}${task.url ? ` · ${task.url}` : ""}\n正文：${(task.summary ?? task.error ?? task.cancelReason ?? task.abstract ?? "").slice(0, 3_000)}`,
          );
        }
      } else if (ref.kind === "monitor") {
        const mon = this.store.getMonitor(ref.id);
        if (mon) {
          blocks.push(
            `[@自动化监控「${mon.name}」(${mon.enabled ? "运行中" : "已暂停"})]\n判断标准：${mon.intent}\n订阅信息源 ID：${mon.sourceIds.join(", ")}`,
          );
        }
      } else if (ref.kind === "schedule") {
        const sch = this.store.getSchedule(ref.id);
        if (sch) {
          blocks.push(
            `[@定时计划「${sch.name || sch.instruction.slice(0, 30)}」(${sch.timeOfDay} · ${sch.frequency})]\n执行指令：${sch.instruction}`,
          );
        }
      } else if (ref.kind === "source") {
        const src = this.store.getSource(ref.id);
        if (src) {
          blocks.push(
            `[@信息源「${src.name}」(类型: ${src.type}，健康状态: ${src.health ?? "ok"})]${src.lastError ? `\n最近错误：${src.lastError}` : ""}`,
          );
        }
      } else if (ref.kind === "session") {
        const targetMsgs = this.store.listChat(10, ref.id).filter((m) => m.text.trim());
        if (targetMsgs.length) {
          blocks.push(
            `[@历史对话「${ref.label}」最近摘录]\n` +
              targetMsgs.map((m) => `${m.role === "user" ? "用户" : "Heron"}：${m.text.slice(0, 500)}`).join("\n"),
          );
        }
      } else if (ref.kind === "skill") {
        const custom = this.store.getCustomSkill(ref.id);
        if (custom) {
          this.store.incrementSkillUsage(custom.id);
          blocks.push(`[@启用专属技能「${custom.name}」]\n执行规范：${custom.instructions}`);
        }
      }
    }
    return blocks.length ? blocks.join("\n\n---\n\n") : undefined;
  }

  private summarizeWorkspaceDir(workspaceDir: string): string | undefined {
    try {
      const listing = listFiles(workspaceDir, ".", 24);
      if (!listing.entries.length) return "（工作区目前为空，可直接创建文件）";
      return listing.entries
        .map((e) => (e.isDir ? `${e.name}/` : e.name))
        .join(", ");
    } catch {
      return undefined;
    }
  }

  private captureImplicitUserFeedback(sessionId: string, message: string): void {
    const clean = message.trim();
    if (clean.length < 4 || clean.length > 360) return;
    if (/(?:以后不要|以后别|以后都|请记住|太啰嗦|太长了|不要用表格|不要发表情|说错了|不对，应该是)/.test(clean)) {
      try {
        const isOutput = /(?:啰嗦|太长|格式|表格|表情|语气|字数|简洁|详细)/.test(clean);
        recordMemoryItem(this.store, {
          content: `用户在对话中给出的明确偏好/纠偏：${clean.slice(0, 260)}`,
          dimension: isOutput ? "output" : "boundaries",
          layer: "semantic",
          sourceKind: "user_correction",
          originChatSessionId: sessionId,
          provenanceTags: ["origin:implicit_feedback"],
          confidence: 0.88,
          salience: 0.9,
          contradicts: true,
        });
      } catch {
        // non-fatal implicit feedback
      }
    }
  }

  private recordChatTurnActivity(
    sessionId: string,
    sessionTitle: string | undefined,
    userPrompt: string,
    toolNames: string[],
  ): void {
    if (sessionTitle === "🐾 Heron 桌宠陪伴") return;
    const cleanPrompt = userPrompt.replace(/\s+/g, " ").trim();
    if (!cleanPrompt) return;
    const displayTitle =
      sessionTitle && sessionTitle !== "新会话"
        ? sessionTitle.slice(0, 48)
        : cleanPrompt.slice(0, 42);
    const rec = recordActivity(this.store, {
      kind: "chat_note",
      source: "智能体对话",
      title: `对话协作「${displayTitle}」`,
      summary: toolNames.length
        ? `讨论「${cleanPrompt.slice(0, 72)}」，调用工具：${toolNames.slice(0, 6).join("、")}`
        : `讨论「${cleanPrompt.slice(0, 96)}」`,
      targetRef: `chat_session:${sessionId}`,
      url: `#/chat/${encodeURIComponent(sessionId)}`,
      dedupeKey: `chat_turn:${sessionId}`,
      coalesceWindowMs: 30 * 60_000,
      coalesceGroup: "chat_turn",
      mergeSession: (prev) => {
        const count = (typeof prev.metadata?.editCount === "number" ? prev.metadata.editCount : 1) + 1;
        const prevTools = Array.isArray(prev.metadata?.tools) ? (prev.metadata.tools as string[]) : [];
        const allTools = [...new Set([...prevTools, ...toolNames])];
        return {
          title: `对话协作「${displayTitle}」`,
          summary:
            `连续交互 ${count} 轮（最新：「${cleanPrompt.slice(0, 60)}」）` +
            (allTools.length ? ` · 调用工具：${allTools.slice(0, 6).join("、")}` : ""),
          metadata: { tools: allTools },
        };
      },
      metadata: {
        actor: "user",
        sessionId,
        tools: toolNames,
      },
    });
    emitActivityEvent(this.events, rec);
  }

  private async runChat(
    message: string,
    emit: Emit,
    sessionId?: string,
    workbenchContext?: string,
    options?: { workspaceDir?: string; references?: ChatEntityRef[]; apiConnectionId?: string },
  ): Promise<void> {
    const existedSession = sessionId ? this.store.getChatSession(sessionId) : undefined;
    let session =
      existedSession ??
      this.store.latestChatSession() ??
      this.store.createChatSession();
    // Only apply options.workspaceDir when creating/initializing a session without an explicit binding;
    // explicit workspace changes go through PATCH /api/chat/sessions/:id so a stale UI fallback never overwrites a bound workspace.
    if (options?.workspaceDir && !existedSession) {
      session = this.store.setChatSessionWorkspace(session.id, options.workspaceDir) ?? session;
    }
    if (options?.apiConnectionId && this.store.getApiConnection(options.apiConnectionId)) {
      session = this.store.setChatSessionApiConnection(session.id, options.apiConnectionId) ?? session;
    }
    const activeWorkspaceDir = resolveWorkspaceRoot(this.store, session.workspaceDir);
    await this.ensureFreshActivities(1_500);
    const conversationState = this.store.state;
    // Capture prior conversation history BEFORE persisting the incoming user message
    // so Agent.initialState.messages contains strictly prior turns and agent.prompt(message) appends the new turn once.
    const priorHistory = this.store.listChat(60, session.id);
    const turnTarget = this.store.resolveChatConnection({
      sessionId: session.id,
      apiConnectionId: options?.apiConnectionId,
      priorHistory,
    });
    const previous = priorHistory[priorHistory.length - 1];
    const baseMemoryFiles = memoryPack(this.store, {}).files;
    const recalledMemory = buildRsiMemoryContext(this.store, { query: message, limit: 6, maxChars: 900 });
    const referenceContext = this.resolveChatReferences(options?.references);
    this.captureImplicitUserFeedback(session.id, message);
    const context: ChatMessage["context"] = {
      at: nowIso(),
      sinceLastTurnMs: previous ? Math.max(0, Date.now() - Date.parse(previous.createdAt)) : undefined,
      monitors: conversationState.monitors.map((monitor) => monitor.name),
      sources: conversationState.sources.map((source) => source.name),
      memoryFiles: recalledMemory ? [...baseMemoryFiles, "memory_rsi"] : baseMemoryFiles,
      ...(turnTarget.connectionId ? { apiConnectionId: turnTarget.connectionId } : {}),
      ...(turnTarget.connectionName ? { apiConnectionName: turnTarget.connectionName } : {}),
      provider: turnTarget.provider,
      model: turnTarget.model,
    };
    const userMessage: ChatMessage = {
      id: uid("msg"),
      sessionId: session.id,
      role: "user",
      text: message,
      createdAt: nowIso(),
      context,
      ...(options?.references?.length ? { references: options.references } : {}),
    };
    this.store.addChat(userMessage);
    emit({ type: "user", message: userMessage, sessionId: session.id, workspaceDir: activeWorkspaceDir });

    try {
      if (this.store.getSettings().demoMode) {
        await this.demoChat(message, emit, session.id, context);
        return;
      }
      const hasTurnKey = turnTarget.connectionId
        ? this.store.hasApiKeyForConnection(turnTarget.connectionId)
        : this.store.hasApiKey(turnTarget.provider);
      if (!hasTurnKey) {
        const text = "当前会话所选的 API 连接还没有配置密钥，请在用户配置 → API 连接中补填 API Key。";
        emit({ type: "delta", text });
        this.store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text, createdAt: nowIso(), context });
        emit({ type: "done" });
        return;
      }

      const agent = this.getChatAgent(session.id, message, recalledMemory, workbenchContext, {
        priorHistory,
        workspaceDir: activeWorkspaceDir,
        referenceContext,
        securityNote: detectPromptExtraction(message) ? PROMPT_EXTRACTION_GUARD : undefined,
        apiConnectionId: turnTarget.connectionId,
      });
      let assistantText = "";
      let assistantThinking = "";
      let assistantError = "";
      const assistantUsage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
      const assistantTools: ChatToolTrace[] = [];
      const persistAssistant = (text: string): string => {
        const thinking = assistantThinking.trim();
        for (const tool of assistantTools) {
          if (tool.status === "running") tool.status = "error";
        }
        const assistantId = uid("msg");
        this.store.addChat({
          id: assistantId,
          sessionId: session.id,
          role: "assistant",
          text,
          createdAt: nowIso(),
          thinking: thinking ? clipText(thinking, MAX_THINKING_CHARS) : undefined,
          tools: assistantTools.length ? assistantTools : undefined,
          usage:
            assistantUsage.inputTokens || assistantUsage.outputTokens
              ? {
                  inputTokens: assistantUsage.inputTokens,
                  outputTokens: assistantUsage.outputTokens,
                  costUsd: Number(assistantUsage.costUsd.toFixed(6)),
                }
              : undefined,
          context,
        });
        try {
          const toolNames = [...new Set(assistantTools.map((t) => t.name))];
          appendHistoryJournal(this.store, {
            kind: "chat_turn",
            title: `对话「${session.title}」：${message.replace(/\s+/g, " ").slice(0, 80)}`,
            detail: toolNames.length ? `调用工具：${toolNames.join(", ")}` : text.replace(/\s+/g, " ").slice(0, 120),
            chatSessionId: session.id,
            provenanceTags: ["origin:chat", ...toolNames.map((n) => `tool:${n}`)],
          });
          this.recordChatTurnActivity(session.id, session.title, message, toolNames);
        } catch {
          // journal write is best-effort
        }
        return assistantId;
      };

      const knownSecrets = secretsFromConfig(this.store.config);
      const unsubscribe = agent.subscribe((event: any) => {
        if (event.type === "message_update") {
          const assistantEvent = event.assistantMessageEvent;
          if (assistantEvent?.type === "text_delta") {
            const delta = String(assistantEvent.delta ?? "");
            if (delta) {
              assistantText += delta;
              emit({ type: "delta", text: delta });
            }
          } else if (assistantEvent?.type === "thinking_delta") {
            const delta = String(assistantEvent.delta ?? "");
            if (delta) {
              assistantThinking += delta;
              emit({ type: "thinking_delta", text: delta });
            }
          }
        } else if (event.type === "tool_execution_start") {
          const id = String(event.toolCallId);
          const name = String(event.toolName);
          const input = redactSecrets(formatTraceValue(event.args) ?? "", knownSecrets) || undefined;
          assistantTools.push({ id, name, status: "running", input });
          emit({ type: "tool", phase: "start", id, name, input });
        } else if (event.type === "tool_execution_end") {
          const id = String(event.toolCallId);
          const name = String(event.toolName);
          const status = event.isError ? "error" : "done";
          const output = redactSecrets(toolResultText(event.result) ?? "", knownSecrets) || undefined;
          const durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
          const trace = assistantTools.find((candidate) => candidate.id === id);
          if (trace) Object.assign(trace, { status, output, durationMs });
          emit({
            type: "tool",
            phase: "end",
            id,
            name,
            isError: Boolean(event.isError),
            output,
            durationMs,
          });
        } else if (event.type === "message_end" && event.message?.role === "assistant") {
          const assistantMessage = event.message;
          if (assistantMessage.stopReason === "error" || assistantMessage.stopReason === "aborted") {
            assistantError = String(assistantMessage.errorMessage ?? assistantMessage.stopReason ?? "model call failed");
          }
          const usage = assistantMessage.usage;
          if (usage) {
            const inTok = Number(usage.input ?? 0);
            const outTok = Number(usage.output ?? 0);
            assistantUsage.inputTokens += inTok;
            assistantUsage.outputTokens += outTok;
            assistantUsage.costUsd +=
              typeof usage.cost?.total === "number" && Number.isFinite(usage.cost.total)
                ? usage.cost.total
                : estimateCostUsd(turnTarget.model, inTok, outTok);
          }
          const text = (assistantMessage.content ?? [])
            .filter((block: any) => block?.type === "text")
            .map((block: any) => block.text)
            .join("");
          if (!assistantText.trim() && text) assistantText = text;
          if (!assistantThinking.trim()) {
            const thinking = (assistantMessage.content ?? [])
              .filter((block: any) => block?.type === "thinking")
              .map((block: any) => String(block.thinking ?? ""))
              .join("");
            if (thinking) assistantThinking = thinking;
          }
        }
      });

      try {
        await agent.prompt(message);
      } finally {
        unsubscribe();
      }

      if (assistantUsage.inputTokens || assistantUsage.outputTokens) {
        emit({
          type: "usage",
          inputTokens: assistantUsage.inputTokens,
          outputTokens: assistantUsage.outputTokens,
          costUsd: Number(assistantUsage.costUsd.toFixed(6)),
        });
      }

      // Defense in depth: even with the confidentiality policy, a model can be
      // tricked into echoing its system prompt. Detect distinctive verbatim
      // fragments, replace the turn with a neutral refusal, and correct the
      // streamed text in the UI via a `replace` event.
      const leakCheck = redactSystemPromptLeak(assistantText);
      if (leakCheck.leaked) {
        console.warn("[security] blocked system-prompt echo", { sessionId: session.id, sessionIdLength: session.id.length });
        assistantText = leakCheck.text;
        emit({ type: "replace", text: assistantText });
      }

      if (assistantText.trim() && needsNotificationNotice(message, assistantText)) {
        assistantText += NO_OUTBOUND_NOTIFICATION_NOTICE;
        emit({ type: "delta", text: NO_OUTBOUND_NOTIFICATION_NOTICE });
      }

      if (assistantError && !assistantText.trim()) {
        const text = `模型调用失败：${redactSecrets(assistantError, knownSecrets)}`;
        emit({ type: "error", message: text });
        persistAssistant(text);
        return;
      }
      let assistantMsgId: string;
      if (assistantText.trim()) {
        assistantMsgId = persistAssistant(assistantText.trim());
      } else {
        const text = "模型没有返回文本。请检查 API Key 和模型配置。";
        emit({ type: "error", message: text });
        persistAssistant(text);
        return;
      }
      // Attach any periodic profile question directly onto this assistant message BEFORE emitting `done`
      // so the composer never unlocks prematurely and no empty phantom assistant bubble is created.
      await this.maybeAskProfileQuestion(session.id, assistantMsgId, message, assistantText, emit);
      emit({ type: "done" });
    } catch (error) {
      const detail = redactSecrets(error instanceof Error ? error.message : String(error), secretsFromConfig(this.store.config));
      const text = `对话失败：${detail}`;
      emit({ type: "error", message: text });
      this.store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text, createdAt: nowIso(), context });
    }
  }

  /**
   * Periodic profile question ("定时询问"). Attaches `probe` onto the current
   * assistant reply row (bounded by a 4.5s timeout) before `done` is emitted;
   * failures are silent so probing never breaks or stalls a chat.
   */
  private async maybeAskProfileQuestion(
    sessionId: string,
    assistantMessageId: string,
    userMessage: string,
    assistantText: string,
    emit: Emit,
  ): Promise<void> {
    try {
      if (!readProbeConfig(this.store).enabled) return;
      const question = await Promise.race([
        generateProbeQuestion(this.store, { sessionId, userMessage, assistantText }),
        sleep(4_500).then(() => undefined),
      ]);
      if (!question) return;
      this.store.attachChatProbe(assistantMessageId, question);
      markProbeShown(this.store, question, sessionId);
      emit({ type: "probe", question, messageId: assistantMessageId });
    } catch (error) {
      console.warn(`[probe] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Settings/UI surface for the periodic profile questions. */
  profileProbeStatus() {
    return probeStatus(this.store);
  }

  updateProfileProbe(patch: { enabled?: boolean; everyK?: number }) {
    return writeProbeConfig(this.store, patch);
  }

  answerProfileProbe(input: {
    questionId: string;
    sessionId?: string;
    action: "answer" | "skip" | "dismiss";
    answerId?: string;
  }) {
    return recordProbeAnswer(this.store, input);
  }

  /**
   * A chat agent is rebuilt every turn from persisted state.
   *
   * The previous version cached the Agent (and the system prompt frozen at
   * creation) per session, so after a restart the model had no memory of the
   * conversation and after creating a monitor its prompt still said "(none)".
   * Rebuilding is cheap; stale context is not.
   */
  private getChatAgent(
    sessionId: string,
    incoming?: string,
    precomputedRsi?: string,
    workbenchContext?: string,
    turnOptions?: {
      priorHistory?: ChatMessage[];
      workspaceDir?: string;
      referenceContext?: string;
      securityNote?: string;
      apiConnectionId?: string;
    },
  ) {
    const settings = this.store.getSettings();
    const session = this.store.getChatSession(sessionId);
    const activeWorkspaceDir =
      turnOptions?.workspaceDir ?? resolveWorkspaceRoot(this.store, session?.workspaceDir);
    const prior = turnOptions?.priorHistory ?? this.store.listChat(60, sessionId);
    const turnTarget = this.store.resolveChatConnection({
      sessionId,
      apiConnectionId: turnOptions?.apiConnectionId,
      priorHistory: prior,
    });
    const models = getModels({
      customProviders: settings.customProviders,
      ollamaBaseUrl: this.store.config.ollamaBaseUrl,
      ensureProviderId: turnTarget.provider,
      ensureModelId: turnTarget.model,
    });
    const resolvedModel = resolveModel(
      models,
      turnTarget.provider,
      turnTarget.model,
      settings.customProviders,
      this.store.config.ollamaBaseUrl,
    );
    const historyMessages = buildHistoryMessagesForAgent(prior, {
      api: String(resolvedModel.api),
      provider: String(resolvedModel.provider),
      id: String(resolvedModel.id),
    });
    const customSkills = this.store.listCustomSkills().filter((s) => s.enabled);
    const recentActs = listActivities(this.store, { days: 2, limit: 12 });
    const recentActivitiesContext = recentActs.length
      ? recentActs
          .map((a) => {
            const ts = new Date(a.occurredAt).toLocaleString("zh-CN", {
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            });
            const summary = a.summary ? `：${a.summary.slice(0, 90)}` : "";
            const ref = a.targetRef ? ` (ref=${a.targetRef})` : "";
            return `- [${ts}] [${a.source}] ${a.title}${summary}${ref}`;
          })
          .join("\n")
      : "";

    const turnStartedAtMs = Date.now();
    const activeSessionTasks = resolveActiveSessionTasks({
      state: this.store.state,
      sessionId,
      sessionAutomationId: session?.automationId,
      priorHistory: prior,
      turnStartedAtMs,
    });

    const extras = {
      profile: clipText(renderProfileForPrompt(readProfile(this.store)), MAX_PROFILE_PROMPT_CHARS),
      recalledMemory:
        precomputedRsi !== undefined
          ? precomputedRsi
          : buildRsiMemoryContext(this.store, { query: incoming, limit: 6, maxChars: 900 }),
      owner: this.store.owner,
      account: this.store.account,
      historyMessages,
      workspaceDir: activeWorkspaceDir,
      workspaceSummary: this.summarizeWorkspaceDir(activeWorkspaceDir),
      customSkills,
      referenceContext: turnOptions?.referenceContext,
      pluginHints: this.plugins.chatHints(),
      workbenchContext,
      recentActivitiesContext,
      now: new Date(turnStartedAtMs),
      securityNote: turnOptions?.securityNote,
      activeSessionTasks: activeSessionTasks.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
    };
    const { agent } = createChatAgent({
      getState: () => this.store.state,
      ...(incoming !== undefined ? { userMessage: incoming } : {}),
      sessionId,
      sessionAutomationId: session?.automationId,
      priorHistory: prior,
      turnStartedAtMs,
      save: () => this.store.saveConfig(),
      ollamaBaseUrl: this.store.config.ollamaBaseUrl,
      createMonitor: (input) => {
        const monitor = this.store.addMonitor({
          ...input,
          workspaceDir: activeWorkspaceDir,
          originType: "chat",
          originChatSessionId: sessionId,
          intentSource: "chat",
        });
        this.events.emit("automation_updated", { id: monitor.id, kind: "event" });
        try {
          appendHistoryJournal(this.store, {
            kind: "monitor_created",
            title: `创建关注任务「${monitor.name}」`,
            detail: monitor.intent.slice(0, 160),
            provenanceTags: monitor.provenanceTags,
            chatSessionId: sessionId,
            monitorId: monitor.id,
          });
          recordMemoryItem(this.store, {
            content: `在对话中创建了关注任务「${monitor.name}」：${monitor.intent.replace(/\s+/g, " ").slice(0, 200)}`,
            dimension: "goals",
            layer: "episodic",
            sourceKind: "chat_conclusion",
            monitorId: monitor.id,
            originChatSessionId: sessionId,
            provenanceTags: monitor.provenanceTags,
            confidence: 0.78,
            salience: 0.72,
          });
          emitActivityEvent(
            this.events,
            recordActivity(this.store, {
              kind: "automation",
              source: "对话创建盯盘",
              title: `通过对话创建常驻盯盘「${monitor.name}」`,
              summary: monitor.intent.replace(/\s+/g, " ").slice(0, 160),
              targetRef: `monitor:${monitor.id}`,
              url: `#/automation/${encodeURIComponent(monitor.id)}`,
              dedupeKey: `auto_create:${monitor.id}`,
              metadata: { actor: "user", kind: "monitor", id: monitor.id, originChatSessionId: sessionId },
            }),
          );
        } catch {
          // non-fatal
        }
        if (monitor.enabled) this.wake(monitor.sourceIds);
        return monitor;
      },
      updateMonitor: (id, patch) => {
        const updated = this.store.updateMonitor(id, {
          ...patch,
          ...(patch.intent !== undefined ? { intentSource: "chat" } : {}),
        });
        if (updated) {
          try {
            appendHistoryJournal(this.store, {
              kind: "monitor_updated",
              title: `更新关注任务「${updated.name}」`,
              detail: Object.keys(patch).join(", "),
              provenanceTags: updated.provenanceTags,
              chatSessionId: sessionId,
              monitorId: updated.id,
            });
            emitActivityEvent(
              this.events,
              recordActivity(this.store, {
                kind: "automation",
                source: "对话更新盯盘",
                title: `通过对话更新盯盘任务「${updated.name}」`,
                summary: updated.intent.replace(/\s+/g, " ").slice(0, 140),
                targetRef: `monitor:${updated.id}`,
                url: `#/automation/${encodeURIComponent(updated.id)}`,
                dedupeKey: `auto_edit:${updated.id}`,
                coalesceWindowMs: 15 * 60_000,
                metadata: { actor: "user", kind: "monitor", id: updated.id, enabled: updated.enabled },
              }),
            );
          } catch {
            // non-fatal
          }
        }
        if (updated?.enabled) this.wake(updated.sourceIds);
        return updated;
      },
      addSource: (input) => {
        const source = this.store.addSource(input);
        if (!isPushSourceType(source.type)) this.wake([source.id]);
        this.events.emit("bootstrap_dirty", { reason: "source_added", sourceId: source.id });
        return source;
      },
      updateSource: (id, patch) => {
        const updated = this.store.updateSource(id, patch);
        if (updated && !isPushSourceType(updated.type)) this.wake([updated.id]);
        if (updated) this.events.emit("bootstrap_dirty", { reason: "source_updated", sourceId: updated.id });
        return updated;
      },
      removeSource: (id) => {
        const result = this.store.removeSource(id);
        if (result.removed) this.events.emit("bootstrap_dirty", { reason: "source_removed", sourceId: id });
        return result;
      },
      listPendingApprovals: () =>
        listOutbox(this.store, 20, "pending_approval").map((message) => ({
          id: message.id,
          title: message.title,
          channel: message.channel,
          body: message.body,
          createdAt: message.createdAt,
        })),
      decideApproval: (id, approve) => {
        const updated = approve ? approveOutbox(this.store, id) : rejectOutbox(this.store, id);
        if (!updated) return undefined;
        if (approve) this.wake();
        return { id: updated.id, status: updated.status };
      },
      readProfile: () => ({ profile: readProfile(this.store) }),
      checkRecruitingResume: () => {
        const res = inspectUserResume(this.store, activeWorkspaceDir);
        return {
          ready: res.ready,
          headline: res.profile?.headline,
          missingReason: res.missingReason,
        };
      },
      findProfileDuplicate: (content) => {
        const entry = findSimilarProfileEntry(this.store, content);
        return entry ? { dimension: entry.dimension, line: entry.line, text: entry.text } : undefined;
      },
      dedupeProfile: (dimension, content) => dedupeProfile(this.store, dimension as ProfileDimension, content),
      appendProfile: (dimension, content) => {
        const dim = dimension as ProfileDimension;
        const result = appendProfileEntryDetailed(this.store, dim, content);
        try {
          if (result.outcome === "superseded" && result.matched?.text) {
            syncProfileDiffToMemoryRsi(this.store, [{ dimension: dim, text: result.matched.text }], []);
          }
          recordMemoryItem(this.store, {
            content,
            dimension: dim,
            layer: "semantic",
            sourceKind: result.outcome === "superseded" ? "user_correction" : "chat_conclusion",
            originChatSessionId: sessionId,
            provenanceTags: ["origin:chat"],
            contradicts: result.outcome === "superseded",
            confidence: result.outcome === "superseded" ? 0.92 : 0.82,
          });
        } catch {
          // keep profile write authoritative
        }
        return { outcome: result.outcome, matchedText: result.matched?.text };
      },
      // Chat runs in the control plane, so it can reuse the exact same gateway
      // (and therefore the same SSRF, size and audit boundaries) as a worker.
      runGatewayTool: async (name, args) => {
        const result = await executeTool(
          this.store,
          {
            workspaceDir: activeWorkspaceDir,
            allowedTools: this.plugins.availableToolNames(),
            feishu: this.feishu,
            plugins: this.plugins,
          },
          name,
          args,
        );
        return { text: result.content.map((block) => block.text).join("\n"), isError: Boolean(result.isError) };
      },
      pluginTools: this.resolveToolSpecs(this.plugins.availableToolNames()),
      // The config surface stays in the UI, but chat may read the real state and
      // write the non-secret half so "帮我接飞书" is not a dead end.
      feishuStatus: () => this.feishu.status(),
      feishuConfigure: (patch) => {
        const config = this.feishu.updateConfig(patch);
        return { configured: this.feishu.configured, hasSecret: Boolean(config.appSecret) };
      },
      createTask: (input) => {
        const task = this.store.createManualTask({
          ...input,
          triggerKind: "chat_oneoff",
          originChatSessionId: sessionId,
          workspaceDir: activeWorkspaceDir,
        });
        try {
          appendHistoryJournal(this.store, {
            kind: "task_created",
            title: `派发一次性任务：${task.title}`,
            detail: input.instruction.slice(0, 160),
            provenanceTags: task.provenanceTags,
            chatSessionId: sessionId,
            taskId: task.id,
          });
          emitActivityEvent(
            this.events,
            recordActivity(this.store, {
              kind: "automation",
              source: "对话派发任务",
              title: `通过对话派发一次性任务「${task.title}」`,
              summary: input.instruction.replace(/\s+/g, " ").slice(0, 160),
              targetRef: `task:${task.id}`,
              url: "#/tasks",
              dedupeKey: `manual_task:${task.id}`,
              metadata: { actor: "user", taskId: task.id, originChatSessionId: sessionId },
            }),
          );
        } catch {
          // non-fatal
        }
        this.events.emit("task_updated", { taskId: task.id, status: "queued" });
        this.wake();
        return task;
      },
      addSchedule: (input) => {
        const schedule = this.store.addSchedule({
          ...input,
          workspaceDir: activeWorkspaceDir,
          originType: "chat",
          originChatSessionId: sessionId,
        });
        this.events.emit("automation_updated", { id: schedule.id, kind: "schedule" });
        try {
          appendHistoryJournal(this.store, {
            kind: "schedule_created",
            title: `创建定时计划：${schedule.instruction.slice(0, 80)}`,
            detail: `${schedule.timeOfDay} (${schedule.frequency})`,
            provenanceTags: schedule.provenanceTags,
            chatSessionId: sessionId,
            scheduleId: schedule.id,
          });
          emitActivityEvent(
            this.events,
            recordActivity(this.store, {
              kind: "automation",
              source: "对话创建定时",
              title: `通过对话创建定时任务「${schedule.name || schedule.instruction.slice(0, 40)}」`,
              summary: `执行时间：${schedule.timeOfDay}（${schedule.frequency}）`,
              targetRef: `schedule:${schedule.id}`,
              url: `#/automation/${encodeURIComponent(schedule.id)}`,
              dedupeKey: `auto_create:${schedule.id}`,
              metadata: { actor: "user", kind: "schedule", id: schedule.id, originChatSessionId: sessionId },
            }),
          );
        } catch {
          // non-fatal
        }
        return schedule;
      },
      listSchedules: () => this.store.listSchedules(),
      removeSchedule: (id) => this.store.removeSchedule(id),
      moveProfileEntry: (fromDimension, line, toDimension, content) => {
        const before = parseProfileEntries(readProfile(this.store));
        const moved = moveProfileEntry(
          this.store,
          fromDimension as ProfileDimension,
          line,
          toDimension as ProfileDimension,
          content,
        );
        try {
          syncProfileDiffToMemoryRsi(this.store, before, parseProfileEntries(readProfile(this.store)));
        } catch {
          // keep profile write authoritative
        }
        return moved;
      },
      updateProfile: (dimension, mode, content) => {
        const before = parseProfileEntries(readProfile(this.store));
        const out =
          mode === "replace"
            ? replaceProfileSection(this.store, dimension as ProfileDimension, content)
            : appendProfileEntry(this.store, dimension as ProfileDimension, content);
        try {
          if (mode === "replace") {
            syncProfileDiffToMemoryRsi(this.store, before, parseProfileEntries(readProfile(this.store)));
          } else {
            recordMemoryItem(this.store, {
              content: content.slice(0, 750),
              dimension: dimension as ProfileDimension,
              layer: "semantic",
              sourceKind: "profile_sync",
              originChatSessionId: sessionId,
              provenanceTags: ["origin:chat"],
            });
          }
        } catch {
          // ignore edge formatting errors
        }
        return out;
      },
      recallMemory: (query, limit) =>
        recallMemories(this.store, { query, limit: limit ?? 6, includeBoundaries: true }).results.map((hit) => ({
          layer: hit.item.layer,
          dimension: hit.item.dimension,
          content: hit.item.content,
          score: hit.score,
        })),
      listInbox: (query) => {
        const page = queryEvents(this.store, { limit: query.limit ?? 10, status: query.status });
        return { events: page.events, total: page.total };
      },
      routeInbox: (eventIds, monitorId) => {
        const result = routeEventsToMonitor(this.store, eventIds, monitorId, { originChatSessionId: sessionId });
        try {
          if (result.created > 0) {
            appendHistoryJournal(this.store, {
              kind: "inbox_routed",
              title: `对话中分派了 ${result.created} 条收件箱条目`,
              chatSessionId: sessionId,
              monitorId,
              eventId: eventIds[0],
              provenanceTags: ["origin:chat", "trigger:inbox_route"],
            });
          }
        } catch {
          // non-fatal
        }
        this.wake();
        return result;
      },
      usageReport: (limit) => {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        const today = this.store.db.get<{
          n: number;
          failed: number;
          input: number;
          output: number;
          cost: number;
        }>(
          `SELECT COUNT(*) AS n,
                  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
                  COALESCE(SUM(input_tokens), 0) AS input,
                  COALESCE(SUM(output_tokens), 0) AS output,
                  COALESCE(SUM(cost_usd), 0) AS cost
             FROM runs WHERE started_at >= ?`,
          start.toISOString(),
        );
        const rows = this.store.db.all<{
          id: string;
          task_id: string;
          title: string | null;
          status: string;
          cost_usd: number;
          input_tokens: number;
          output_tokens: number;
          error: string | null;
          trace_path: string | null;
          started_at: string;
        }>(
          `SELECT r.id, r.task_id, r.status, r.cost_usd, r.input_tokens, r.output_tokens,
                  r.error, r.trace_path, r.started_at, t.title
             FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
            ORDER BY r.started_at DESC LIMIT ?`,
          limit,
        );
        return {
          today: {
            runs: Number(today?.n ?? 0),
            failed: Number(today?.failed ?? 0),
            inputTokens: Number(today?.input ?? 0),
            outputTokens: Number(today?.output ?? 0),
            costUsd: Number(today?.cost ?? 0) + this.chatCostSince(start.toISOString()),
          },
          runs: rows.map((row) => ({
            id: row.id,
            taskId: row.task_id,
            title: row.title ?? undefined,
            status: row.status,
            costUsd: Number(row.cost_usd ?? 0),
            inputTokens: Number(row.input_tokens ?? 0),
            outputTokens: Number(row.output_tokens ?? 0),
            error: row.error ?? undefined,
            tracePath: row.trace_path ?? undefined,
            startedAt: row.started_at,
          })),
        };
      },
      buildDigest: (date) => buildDigest(this.store, { date }).markdown,
      buildWeekly: (weeksAgo) => buildWeeklyReport(this.store, new Date(), weeksAgo ?? 0).markdown,
      getTask: (id) => this.store.getTask(id),
      apiKeyFor: (provider) => this.store.apiKeyFor(provider, turnTarget.connectionId),
      modelOverride: { provider: turnTarget.provider, model: turnTarget.model },
      },
      extras,
    );
    return agent;
  }

  resetChat(): void {
    // Chat agents are reconstructed statelessly per turn from SQLite messages;
    // notify connected clients when configuration affecting chat changes.
    this.events.emit("bootstrap_dirty", { reason: "chat_reset" });
  }

  private async demoChat(
    message: string,
    emit: Emit,
    sessionId?: string,
    context?: ChatMessage["context"],
  ): Promise<void> {
    const state = this.store.state;
    const withArxiv = /arxiv|论文|paper/i.test(message);
    const wantsMonitor = /监控|关注|monitor|watch/i.test(message);
    const thinking = wantsMonitor
      ? "用户想创建一个监督任务。arXiv 是高频来源；不阻塞提问，直接用默认限流策略：先入队，每 1 小时最多创建 1 条任务，每日最多 20 条。Monitor 默认启用，不需要全局开关。"
      : /开始|启动|stop|停止/i.test(message)
        ? "用户提到全局启停，但现在没有全局开关；应该提醒他每个 Monitor 独立启停，并在对应卡片上操作。"
        : withArxiv
          ? "用户在询问论文。我可以先说明能做什么；如果要持续跟踪，需要创建一个带明确 intent 的 Monitor。"
          : "这是演示模式。我需要说明当前能力边界，并引导用户创建 Monitor。";

    for (const chunk of thinking.match(/.{1,10}/gu) ?? [thinking]) {
      emit({ type: "thinking_delta", text: chunk });
      await sleep(10);
    }

    const tools: ChatToolTrace[] = [];
    let reply: string;
    const sessObj = sessionId ? this.store.getChatSession(sessionId) : undefined;
    const wsRoot = resolveWorkspaceRoot(this.store, sessObj?.workspaceDir);

    const runDemoToolTrace = async (toolName: string, args: Record<string, unknown>) => {
      const toolId = uid("tool");
      const input = formatTraceValue(args);
      emit({ type: "tool", phase: "start", id: toolId, name: toolName, input });
      const startedAt = Date.now();
      const res = await executeTool(
        this.store,
        { allowedTools: [toolName], workspaceDir: wsRoot },
        toolName,
        args,
      );
      const output = res.content.map((b) => b.text).join("\n");
      const durationMs = Date.now() - startedAt;
      tools.push({ id: toolId, name: toolName, status: res.isError ? "error" : "done", input, output, durationMs });
      emit({ type: "tool", phase: "end", id: toolId, name: toolName, isError: Boolean(res.isError), output, durationMs });
      return { output, isError: Boolean(res.isError) };
    };

    if (/(A股|沪深|量化盯盘|买入价格)/i.test(message)) {
      const scanRes = await runDemoToolTrace("ashare_screen", {
        symbols: "600519,300750,601318,002594,600036,000333",
        topK: 3,
      });
      const src = this.store.addSource({
        name: "A股核心标的实时量化数据流",
        type: "ashare",
        config: { symbols: "600519,300750,601318,002594,600036,000333", minBuyScore: 68, includeWatchSetup: true },
      });
      const monitor = this.store.addMonitor({
        name: "A股核心行情常驻量化盯盘",
        intent: message,
        sourceIds: [src.id],
        volume: { mode: "immediate", minIntervalMinutes: 5, topK: 4, maxTasksPerDay: 24 },
        tools: ["ashare_quote", "ashare_quant_analyze", "ashare_screen"],
        originType: "chat",
        originChatSessionId: sessionId,
        intentSource: "chat",
      });
      this.wake(monitor.sourceIds);
      reply =
        `演示模式：已为你开启常驻任务「${monitor.name}」（每分钟巡检沪深实时行情与前复权日 K 线多因子数据流；严格仅做信号提醒，绝不代客买卖）。\n\n` +
        `首轮实盘量化扫描快照（含建议买入价格区间、目标/止损卖出价格与持仓比例）：\n\n${scanRes.output.slice(0, 1400)}`;
    } else if (/(悦荔|荔枝冰酒|抢购)/i.test(message)) {
      const rushRes = await runDemoToolTrace("taobao_rush_cart", {
        shopName: "悦荔官方旗舰店",
        keyword: "荔枝冰酒",
        quantity: 1,
        autoAddToCart: true,
      });
      const tbSrc = this.store.addSource({
        name: "淘宝 · 悦荔官方旗舰店荔枝冰酒",
        type: "taobao",
        config: { mode: "rush", shopName: "悦荔官方旗舰店", keyword: "荔枝冰酒", quantity: 1, autoAddToCart: true },
      });
      const jdSrc = this.store.addSource({
        name: "京东 · 悦荔官方旗舰店荔枝冰酒",
        type: "jd",
        config: { mode: "rush", shopName: "悦荔官方旗舰店", keyword: "荔枝冰酒", quantity: 1, autoAddToCart: true },
      });
      const monitor = this.store.addMonitor({
        name: "在悦荔官方旗舰店抢购一瓶荔枝冰酒",
        intent: message,
        sourceIds: [tbSrc.id, jdSrc.id],
        volume: { mode: "immediate", minIntervalMinutes: 1, topK: 4, maxTasksPerDay: 30 },
        tools: ["taobao_rush_cart", "jd_rush_cart", "taobao_purchase_handoff", "jd_purchase_handoff"],
        originType: "chat",
        originChatSessionId: sessionId,
        intentSource: "chat",
      });
      this.wake(monitor.sourceIds);
      reply =
        `演示模式：已开启常驻抢购盯盘「${monitor.name}」，同时高频盯紧淘宝与京东「悦荔官方旗舰店」放货动态；一旦现货上架将自动安全加入购物车（严禁自动提交订单或支付），并第一时间提醒你本人确认付款。\n\n` +
        `${rushRes.output.slice(0, 900)}`;
    } else if (/(脉脉|BOSS|直聘|求职盯岗|投递简历)/i.test(message)) {
      const statusCheck = inspectUserResume(this.store, wsRoot);
      if (!statusCheck.ready) {
        await runDemoToolTrace("resume_status", {});
        reply =
          "演示模式：在接入脉脉与 BOSS直聘开启常驻盯岗前，我需要先获取你的简历才能精准匹配岗位与生成自荐话术。请直接在此粘贴简历正文，或点击输入框下方「📎 上传文件/简历」上传 PDF / Word / Markdown 简历，并告诉我意向城市与期望薪资。";
      } else {
        const matchRes = await runDemoToolTrace("boss_resume_match", {
          keyword: statusCheck.profile?.targetRoles[0] || "AI Agent 工程师",
          city: statusCheck.profile?.preferredCities[0] || "北京",
        });
        const bossSrc = this.store.addSource({
          name: "BOSS直聘 · 简历匹配盯岗",
          type: "boss",
          config: {
            mode: "smart",
            keyword: statusCheck.profile?.targetRoles[0] || "AI Agent 工程师",
            city: statusCheck.profile?.preferredCities[0] || "北京",
            minMatchScore: 55,
          },
        });
        const mmSrc = this.store.addSource({
          name: "脉脉 · 岗位与内推盯岗",
          type: "maimai",
          config: {
            mode: "smart",
            keyword: statusCheck.profile?.targetRoles[0] || "AI Agent 工程师",
            minMatchScore: 55,
          },
        });
        const monitor = this.store.addMonitor({
          name: "脉脉与 BOSS直聘常驻求职匹配",
          intent: message,
          sourceIds: [bossSrc.id, mmSrc.id],
          volume: { mode: "continuous", minIntervalMinutes: 30, topK: 5, maxTasksPerDay: 20 },
          tools: ["resume_status", "boss_resume_match", "boss_apply_handoff", "maimai_resume_match", "maimai_outreach_handoff"],
          originType: "chat",
          originChatSessionId: sessionId,
          intentSource: "chat",
        });
        this.wake(monitor.sourceIds);
        reply =
          `演示模式：已识别你的简历档案（${statusCheck.profile?.headline ?? "求职者画像"}），并开启常驻盯岗任务「${monitor.name}」。\n\n` +
          `${matchRes.output.slice(0, 1000)}`;
      }
    } else if (/(全部操作|本地.*PPT|git diff|日报与周报)/i.test(message)) {
      await this.ensureFreshActivities(0);
      const digestMd = buildDigest(this.store, {}).markdown;
      reply = `演示模式：已实时同步系统内全部操作、类 git diff 差异及本机外部文件/PPT 变更，汇总日报如下：\n\n${digestMd}`;
    } else if (wantsMonitor) {
      const source = state.sources.find((candidate) => candidate.id === "arxiv-ai") ?? state.sources[0];
      if (source) {
        const toolId = uid("tool");
        const volume = defaultVolumePolicy([source.id], state.sources);
        const input = formatTraceValue({ name: "演示监控", intent: message, sourceIds: [source.id], volume });
        emit({ type: "tool", phase: "start", id: toolId, name: "create_monitor", input });
        const startedAt = Date.now();
        await sleep(900);
        const monitor = this.store.addMonitor({
          name: "演示监控",
          intent: message,
          sourceIds: [source.id],
          volume,
          originType: "chat",
          originChatSessionId: sessionId,
          intentSource: "chat",
        });
        this.wake(monitor.sourceIds);
        const output = `已创建 Monitor「${monitor.name}」（${monitor.id}）；提醒：这可能是高频来源，当前按「${formatVolumePolicy(monitor.volume)}」触发。`;
        const durationMs = Date.now() - startedAt;
        tools.push({ id: toolId, name: "create_monitor", status: "done", input, output, durationMs });
        emit({ type: "tool", phase: "end", id: toolId, name: "create_monitor", isError: false, output, durationMs });
        reply = `演示模式：已创建 Monitor「${monitor.name}」，订阅 ${source.name}，默认启用。提醒：这可能是高频来源，我会按「${formatVolumePolicy(monitor.volume)}」触发；可在 Monitor config 里调整。当前摘要为演示内容，配置 API Key 后会由 Pi agent 生成。`;
      } else {
        reply = "演示模式：当前没有可用来源。";
      }
    } else if (/开始|启动|stop|停止/i.test(message)) {
      reply = "演示模式：现在没有全局启停开关。每个 Monitor 在自己的卡片上独立开启/暂停；也可以在 Chat 里告诉我具体要监控什么。";
    } else if (withArxiv) {
      reply = "演示模式：我看到了你对论文的兴趣。可以对我说「监控 arXiv」来创建 Monitor，或配置 API Key 后让我真实判断高引/开源代码。";
    } else {
      reply = "演示模式：这是本地演示，结果用示例摘要。配置模型 API Key 后会真实对话与处理；在下面告诉我你要关注什么就能开始。";
    }

    if (needsNotificationNotice(message, reply)) {
      reply += NO_OUTBOUND_NOTIFICATION_NOTICE;
    }

    for (const chunk of reply.match(/.{1,12}/gu) ?? [reply]) {
      emit({ type: "delta", text: chunk });
      await sleep(18);
    }
    this.store.addChat({
      id: uid("msg"),
      sessionId,
      role: "assistant",
      text: reply,
      createdAt: nowIso(),
      thinking,
      tools: tools.length ? tools : undefined,
      ...(context ? { context } : {}),
    });
    if (sessionId) {
      const sess = this.store.getChatSession(sessionId);
      this.recordChatTurnActivity(
        sessionId,
        sess?.title,
        message,
        [...new Set(tools.map((t) => t.name))],
      );
    }
    emit({ type: "done" });
  }

  // --------------------------------------------------------------- plugins

  /** Runtime status a plugin wants to expose on its catalog card. */
  pluginRuntimeStatus(id: string): Record<string, unknown> | undefined {
    if (id === "feishu") return this.feishu.status() as unknown as Record<string, unknown>;
    if (id === "evolution") {
      return EvolutionService.forStore(this.store).status() as unknown as Record<string, unknown>;
    }
    return undefined;
  }

  pluginViews(): PluginView[] {
    const runtime: Record<string, Record<string, unknown>> = {};
    for (const id of ["feishu", "evolution"]) {
      const status = this.pluginRuntimeStatus(id);
      if (status) runtime[id] = status;
    }
    return this.plugins.listViews(runtime);
  }

  pluginView(id: string): PluginView | undefined {
    return this.pluginViews().find((item) => item.id === id);
  }

  /**
   * Apply a plugin change. This is the hot-plug path: no restart, no rebuild of
   * other plugins. Side effects (like the Feishu watcher) are reconciled here.
   */
  updatePlugin(
    id: string,
    patch: {
      enabled?: boolean;
      config?: Record<string, unknown>;
      clearSecrets?: string[];
      tools?: Record<string, boolean>;
    },
  ): PluginView | undefined {
    const view = this.plugins.update(id, patch);
    if (!view) return undefined;
    void this.reconcilePlugin(id);
    ensureSourceTimers(this.store, new Date(), this.pollMs, {
      isSourceEnabled: (type) => this.plugins.sourceEnabled(type),
    });
    this.resetChat();
    if (view.enabled) this.wake();
    return view;
  }

  async testPlugin(id: string): Promise<{ ok: boolean; message: string; detail?: Record<string, unknown> }> {
    if (id === "feishu") {
      const result = await this.feishu.test();
      return {
        ok: result.ok,
        message: result.ok ? `连接成功${result.bot ? `：${result.bot}` : ""}，可见会话 ${result.chats ?? 0} 个。` : result.error ?? "连接失败",
        detail: { bot: result.bot, chats: result.chats, status: this.feishu.status() as unknown as Record<string, unknown> },
      };
    }
    return (await this.plugins.test(id)) ?? { ok: false, message: "这个插件没有提供连接测试。" };
  }

  private async reconcilePlugin(id: string): Promise<void> {
    if (id === "feishu") {
      const enabled = this.plugins.enabled(id);
      const config = this.plugins.config(id);
      const existingPollMs = this.store.config.feishu?.pollMs;
      const mapped = {
        appId: typeof config.appId === "string" ? config.appId : undefined,
        appSecret: typeof config.appSecret === "string" ? config.appSecret : undefined,
        defaultChatId: typeof config.defaultChatId === "string" ? config.defaultChatId : undefined,
        watchEnabled: config.watchEnabled !== false,
        mode: (config.mode === "ws" || config.mode === "poll" ? config.mode : "auto") as "auto" | "ws" | "poll",
        watchChats: Array.isArray(config.watchChats) ? (config.watchChats as string[]) : undefined,
        includeSelf: config.includeSelf === true,
        ...(existingPollMs !== undefined ? { pollMs: existingPollMs } : {}),
      };
      this.feishu.updateConfig(mapped, { start: enabled });
      if (!enabled) this.feishu.stop();
    }
    await this.plugins.notifyChanged(id);
  }

  /** Kept for the legacy Feishu settings screen: writes both config surfaces. */
  applyFeishuConfig(patch: Record<string, unknown>): void {
    const hasCredentials = Boolean(patch.appId || patch.appSecret || this.feishu.configured);
    if (typeof patch.pollMs === "number" && Number.isFinite(patch.pollMs)) {
      this.store.config.feishu = { ...(this.store.config.feishu ?? {}), pollMs: patch.pollMs };
      this.store.saveConfig();
    }
    this.plugins.update("feishu", {
      config: patch as Record<string, unknown>,
      ...(hasCredentials && patch.appId !== "" ? { enabled: true } : {}),
    });
    void this.reconcilePlugin("feishu");
  }

  // -------------------------------------------------------------- settings

  updateSettings(input: {
    apiKey?: string;
    clearKey?: boolean;
    keyProvider?: string;
    provider?: string;
    model?: string;
    activeConnectionId?: string;
    backgroundConnectionId?: string;
    backgroundProvider?: string;
    backgroundModel?: string;
    customProviders?: CustomProviderConfig[];
    ollamaBaseUrl?: string;
    defaultWorkspaceDir?: string;
    watchedDirs?: string[];
    localFilePerceptionEnabled?: boolean;
    sourceRepoPath?: string;
    demoMode?: boolean;
    briefingDailyEnabled?: boolean;
    briefingDailyTime?: string;
    briefingWeeklyEnabled?: boolean;
    briefingWeeklyDay?: number;
    briefingWeeklyTime?: string;
  }): void {
    if (input.customProviders !== undefined) {
      this.store.config.customProviders = input.customProviders;
      this.store.updateSettings({ customProviders: input.customProviders });
    }
    if (input.ollamaBaseUrl !== undefined) {
      this.store.config.ollamaBaseUrl = input.ollamaBaseUrl || undefined;
    }
    const customProviders = this.store.config.customProviders ?? [];
    const ollamaUrl = this.store.config.ollamaBaseUrl;

    if (input.provider) {
      const info = getProvider(input.provider, customProviders, ollamaUrl);
      const nextProvider = info.id;
      const available = providerModels(nextProvider, customProviders);
      const nextModel =
        input.model && (info.allowCustomModel || available.includes(input.model))
          ? input.model
          : available[0] || "deepseek-flash";
      const requestedActiveId = input.activeConnectionId ? parseConnectionSpec(input.activeConnectionId)?.connId : undefined;
      const validActiveConn = requestedActiveId ? this.store.getApiConnection(requestedActiveId) : undefined;
      this.store.updateSettings({
        provider: nextProvider,
        model: nextModel,
        ...(validActiveConn && validActiveConn.provider === nextProvider
          ? { activeConnectionId: validActiveConn.id }
          : {}),
      });
      this.store.config.provider = nextProvider;
      this.store.config.model = nextModel;
    } else if (input.activeConnectionId) {
      const parsedActive = parseConnectionSpec(input.activeConnectionId);
      const validActiveConn = parsedActive ? this.store.getApiConnection(input.activeConnectionId) : undefined;
      if (validActiveConn) {
        const nextModel = parsedActive?.modelOverride || input.model || validActiveConn.model;
        this.store.updateSettings({
          activeConnectionId: validActiveConn.id,
          provider: validActiveConn.provider,
          model: nextModel,
        });
        this.store.config.provider = validActiveConn.provider;
        this.store.config.model = nextModel;
      }
    }
    const provider = this.store.getSettings().provider;
    const targetKeyProvider = input.keyProvider || provider;
    if (input.clearKey) {
      this.store.config.keys ??= {};
      delete this.store.config.keys[targetKeyProvider];
      if (targetKeyProvider === provider) delete this.store.config.apiKey;
    } else if (input.apiKey !== undefined && input.apiKey.trim()) {
      this.store.config.keys ??= {};
      this.store.config.keys[targetKeyProvider] = input.apiKey.trim();
      if (targetKeyProvider === provider) this.store.config.apiKey = input.apiKey.trim();
    }
    // The legacy settings screen writes keys per provider; mirror that into the
    // active registered connection so the two credential surfaces never drift.
    const activeConnection = this.store
      .getSettings()
      .apiConnections?.find((item) => item.id === this.store.getSettings().activeConnectionId);
    if (activeConnection && activeConnection.provider === targetKeyProvider) {
      this.store.config.connectionKeys ??= {};
      if (input.clearKey) delete this.store.config.connectionKeys[activeConnection.id];
      else if (this.store.config.keys?.[targetKeyProvider]) {
        this.store.config.connectionKeys[activeConnection.id] = this.store.config.keys[targetKeyProvider];
      }
    }
    if (input.model) {
      const info = getProvider(provider, customProviders, ollamaUrl);
      const available = providerModels(provider, customProviders);
      if (info.allowCustomModel || available.includes(input.model)) {
        this.store.updateSettings({ model: input.model });
        this.store.config.model = input.model;
      }
    }
    if (input.backgroundConnectionId !== undefined) {
      const cleanBgId = input.backgroundConnectionId.trim();
      if (!cleanBgId) {
        this.store.config.backgroundConnectionId = undefined;
        this.store.config.backgroundProvider = undefined;
        this.store.config.backgroundModel = undefined;
        this.store.updateSettings({
          backgroundConnectionId: "",
          backgroundProvider: "",
          backgroundModel: "",
        });
      } else {
        const parsedBg = parseConnectionSpec(cleanBgId);
        const bgConn = parsedBg ? this.store.getApiConnection(cleanBgId) : undefined;
        if (bgConn) {
          const resolvedBgModel = parsedBg?.modelOverride || input.backgroundModel?.trim() || bgConn.model;
          const storedBgSpec = parsedBg?.modelOverride ? `${bgConn.id}::${resolvedBgModel}` : bgConn.id;
          this.store.config.backgroundConnectionId = storedBgSpec;
          this.store.config.backgroundProvider = bgConn.provider;
          this.store.config.backgroundModel = resolvedBgModel;
          this.store.updateSettings({
            backgroundConnectionId: storedBgSpec,
            backgroundProvider: bgConn.provider,
            backgroundModel: resolvedBgModel,
          });
        }
      }
    }
    if (input.backgroundProvider !== undefined && input.backgroundConnectionId === undefined) {
      this.store.config.backgroundProvider = input.backgroundProvider || undefined;
      this.store.updateSettings({ backgroundProvider: input.backgroundProvider });
    }
    if (input.backgroundModel !== undefined && input.backgroundConnectionId === undefined) {
      this.store.config.backgroundModel = input.backgroundModel || undefined;
      this.store.updateSettings({ backgroundModel: input.backgroundModel });
    }
    if (input.defaultWorkspaceDir !== undefined) {
      this.store.updateSettings({ defaultWorkspaceDir: input.defaultWorkspaceDir });
    }
    if (input.watchedDirs !== undefined) {
      this.store.updateSettings({ watchedDirs: input.watchedDirs });
    }
    if (input.localFilePerceptionEnabled !== undefined) {
      this.store.updateSettings({ localFilePerceptionEnabled: input.localFilePerceptionEnabled });
    }
    if (input.sourceRepoPath !== undefined) {
      this.store.config.sourceRepoPath = input.sourceRepoPath || undefined;
      this.store.updateSettings({ sourceRepoPath: input.sourceRepoPath });
    }
    if (input.demoMode !== undefined) {
      this.store.updateSettings({ demoMode: input.demoMode });
      this.store.config.demoMode = input.demoMode;
      if (input.demoMode) this.wake();
    }
    if (
      input.briefingDailyEnabled !== undefined ||
      input.briefingDailyTime !== undefined ||
      input.briefingWeeklyEnabled !== undefined ||
      input.briefingWeeklyDay !== undefined ||
      input.briefingWeeklyTime !== undefined
    ) {
      this.store.updateSettings({
        ...(input.briefingDailyEnabled !== undefined ? { briefingDailyEnabled: input.briefingDailyEnabled } : {}),
        ...(input.briefingDailyTime !== undefined ? { briefingDailyTime: input.briefingDailyTime } : {}),
        ...(input.briefingWeeklyEnabled !== undefined ? { briefingWeeklyEnabled: input.briefingWeeklyEnabled } : {}),
        ...(input.briefingWeeklyDay !== undefined ? { briefingWeeklyDay: input.briefingWeeklyDay } : {}),
        ...(input.briefingWeeklyTime !== undefined ? { briefingWeeklyTime: input.briefingWeeklyTime } : {}),
      });
    }
    this.store.saveConfig();
    this.resetChat();
  }

  // ------------------------------------------------------- API connections

  /**
   * Register/update one API connection. Switching (activation) only writes
   * settings: the next chat turn re-reads them in runChat/getChatAgent, so a
   * mid-conversation switch takes effect on the very next model call, while an
   * in-flight reply keeps using the connection it started with.
   */
  saveApiConnection(input: {
    id?: string;
    name?: string;
    provider: string;
    model?: string;
    apiKey?: string;
    clearKey?: boolean;
    makeActive?: boolean;
  }): AppSettings {
    const customProviders = this.store.config.customProviders ?? [];
    const info = findProvider(input.provider, customProviders, this.store.config.ollamaBaseUrl);
    if (!info) throw new Error("未知的服务商");
    const models = providerModels(info.id, customProviders);
    const model = (input.model ?? "").trim() || models[0] || "deepseek-flash";
    if (!info.allowCustomModel && !models.includes(model)) {
      throw new Error(`服务商 ${info.label} 不支持模型 ${model}`);
    }
    const apiKey = input.apiKey?.trim();
    if (apiKey && (apiKey.length > 4096 || /\s/.test(apiKey))) throw new Error("API Key 格式不合法");
    const name = (input.name ?? "").trim() || info.label;
    this.store.upsertApiConnection({
      ...(input.id ? { id: input.id } : {}),
      name,
      provider: info.id,
      model,
      ...(apiKey ? { apiKey } : {}),
      ...(input.clearKey ? { clearKey: true } : {}),
      // First connection auto-activates; later saves never steal the active
      // slot unless the caller explicitly asks for it.
      makeActive: typeof input.makeActive === "boolean" ? input.makeActive : undefined,
    });
    return this.store.getSettings();
  }

  activateApiConnection(id: string): AppSettings {
    if (!this.store.getApiConnection(id)) throw new Error("API 连接不存在");
    return this.store.setActiveApiConnection(id);
  }

  deleteApiConnection(id: string): AppSettings {
    if (!this.store.getApiConnection(id)) throw new Error("API 连接不存在");
    return this.store.deleteApiConnection(id);
  }

  // ---------------------------------------------------------------- status

  private resolveLastBackupAt(): string | undefined {
    const nowMs = Date.now();
    if (nowMs - this.cachedBackupCheckedMs < 60_000) {
      return this.cachedBackupAt;
    }
    this.cachedBackupCheckedMs = nowMs;
    if (!fs.existsSync(this.backupDir)) {
      this.cachedBackupAt = undefined;
      return undefined;
    }
    const backupFiles = fs
      .readdirSync(this.backupDir)
      .filter((name) => name.startsWith("alwayson-") && name.endsWith(".db"));
    const lastBackup = backupFiles
      .map((name) => {
        const file = path.join(this.backupDir, name);
        return { file, at: fs.statSync(file).mtime.toISOString() };
      })
      .sort((left, right) => right.at.localeCompare(left.at))[0];
    this.cachedBackupAt = lastBackup?.at;
    return this.cachedBackupAt;
  }

  systemStatus(): SystemStatus {
    const timers = listTimers(this.store);
    const next = nextTimer(this.store);
    const lastHour = new Date(Date.now() - 60 * 60_000).toISOString();
    const runRow = this.store.db.get<{ n: number; cost: number }>(
      "SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS cost FROM runs WHERE started_at >= ?",
      lastHour,
    );
    const tools = this.store.toolCallStats(lastHour);
    const dbSize = fs.existsSync(this.store.dbPath) ? fs.statSync(this.store.dbPath).size : 0;

    return {
      version: VERSION,
      uptimeSec: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
      queue: queueStats(this.store),
      timers: { active: timers.length, nextFireAt: next?.fireAt, nextFireKey: next?.key },
      outbox: outboxStats(this.store),
      events: {
        total: this.store.db.count("events"),
        pending: this.store.db.count("events", "status = 'new'"),
      },
      runs: { lastHour: Number(runRow?.n ?? 0), costLastHourUsd: Number(runRow?.cost ?? 0) + this.chatCostSince(lastHour) },
      toolCalls: { lastHour: tools.total, deniedLastHour: tools.denied },
      db: { path: this.store.dbPath, sizeBytes: dbSize, schemaVersion: SCHEMA_VERSION },
      backup: { dir: this.backupDir, lastAt: this.resolveLastBackupAt() },
      supervisor: supervisorStatus(),
      leases: runningLeases(this.store),
    };
  }

  /** Trigger an immediate personal activity scan (Feishu docs + bound workspace diffs + external local PPT/Office + Git). */
  async scanActivitiesNow(options?: ActivityScanOptions) {
    return this.activityWatcher.scanNow(options);
  }

  /** Ensure personal activities & local file diffs were scanned within `maxAgeMs` before generating a briefing. */
  async ensureFreshActivities(maxAgeMs = 1_500): Promise<void> {
    await this.activityWatcher.ensureFreshScan(maxAgeMs);
  }

  /** Exposed for tests and diagnostics. */
  timers(): ReturnType<typeof listTimers> {
    return listTimers(this.store);
  }
}

/** True when the local engine is supervised by the Electron desktop host process. */
function supervisorStatus(): { running: boolean; pid?: number } {
  if (process.env.HERON_DESKTOP === "1") {
    return { running: true, pid: process.ppid || undefined };
  }
  const pid = Number(process.env.ALWAYSON_SUPERVISOR_PID || 0);
  if (!pid) return { running: false };
  try {
    process.kill(pid, 0);
    return { running: true, pid };
  } catch {
    return { running: false, pid };
  }
}

function workerEntry(): { file: string; execArgv?: string[] } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const tsx = path.extname(fileURLToPath(import.meta.url)) === ".ts";
  if (tsx) {
    return { file: path.join(here, "task-worker.ts"), execArgv: ["--import", "tsx"] };
  }
  return { file: path.join(here, "task-worker.js") };
}
