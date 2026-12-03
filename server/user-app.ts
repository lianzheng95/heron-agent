import express from "express";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_MONITOR_OUTPUT, Store, nowIso } from "./store.js";
import { Runtime, VERSION } from "./runtime.js";
import { PROVIDERS, getProvider, providerModels } from "./providers.js";
import { EvolutionService } from "./evolution.js";
import { CONNECTORS, connectorById, isPushSourceType } from "./connectors.js";
import { BUILTIN_PLUGINS } from "./plugins/registry.js";
import { buildPluginSourceConfig } from "./plugins/source-config.js";
import { createWebhookSecret, normalizeWebhookPayload, verifyWebhookSecret, webhookBaseUrl, webhookEndpoint } from "./webhook.js";
import { queryEvents, routeEventsToMonitor } from "./events.js";
import { findRelatedTasks } from "./related.js";
import { buildExport, localDay } from "./export.js";
import { assertPublicUrlSyntax } from "./net.js";
import { buildDigest } from "./digest.js";
import { archiveDir, exportDay, listArchives, pruneArchives } from "./archive.js";
import { pushDigestEvent } from "./digest-push.js";
import { buildWeeklyReport } from "./weekly.js";
import { pushWeeklyEvent } from "./weekly-push.js";
import { buildMonitorBundle, cloneMonitor, importMonitorBundle } from "./portable.js";
import { buildSourceHealth } from "./source-health.js";
import { searchAll } from "./search.js";
import { TEMPLATES, applyTemplate } from "./templates.js";
import { approveOutbox, listOutbox, outboxStats, rejectOutbox } from "./outbox.js";
import {
  consolidateMemoryRsi,
  listMemoryItems,
  memoryRsiStats,
  recallMemories,
  recordMemoryFeedback,
  recordMemoryItem,
  syncProfileDiffToMemoryRsi,
  type MemoryFeedbackSignal,
  type MemoryLayer,
  type MemorySourceKind,
  type MemoryStatus,
  type RecalledMemory,
} from "./memory-rsi.js";
import {
  PROFILE_DIMENSIONS,
  appendHistoryJournal,
  appendProfileEntry,
  deleteProfileEntry,
  ensureMemoryFiles,
  listHistoryJournals,
  memoryRoot,
  listProfileRevisions,
  parseProfileEntries,
  readHistoryJournal,
  readProfile,
  restoreProfileRevision,
  updateProfileEntry,
  writeProfile,
} from "./memory.js";
import type { ProfileDimension } from "./memory.js";
import { budgetFromEnv } from "./budget.js";
import { answerOnboarding, ensureOnboarding, readOnboarding, skipOnboarding, startOnboarding } from "./onboarding.js";
import { cleanOwnerName } from "./identity.js";
import { askOnboardingModel } from "./onboarding-llm.js";
import { MAX_ATTEMPTS } from "./queue.js";
import { GATEWAY_TOOLS, buildArxivSearchQuery } from "./gateway.js";
import { parseTimeOfDay } from "./schedules.js";
import { renderMetrics } from "./metrics.js";
import { log } from "./logger.js";
import type { WebhookFormat } from "./webhook.js";
import type { AppSettings, EventStatus, Monitor, MonitorOutput, OwnerProfile, ScheduleFrequency, Source, SourceType, Task } from "./types.js";

/**
 * Build the whole product API for one user. Every route closes over that user's
 * Store and Runtime, so mounts, sources, tasks and chat are naturally isolated.
 * The root server owns auth, static files and the x-user dispatch; this router
 * only sees requests that were already resolved to `store`/`runtime`.
 */
export function buildUserApp(store: Store, runtime: Runtime): express.Router {
  const app = express.Router();

function fail(res: express.Response, status: number, code: string, error: string): void {
  res.status(status).json({ ok: false, code, error });
}

const ALL_VALID_TOOLS = new Set<string>([
  ...(GATEWAY_TOOLS as readonly string[]),
  ...BUILTIN_PLUGINS.flatMap((plugin) => (plugin.tools ?? []).map((tool) => tool.name)),
]);

function parseTools(input: unknown): { ok: true; tools?: string[] } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (!Array.isArray(input) || !input.every((item) => typeof item === "string")) {
    return { ok: false, error: "tools 必须是字符串数组" };
  }
  const unknown = input.filter((name) => !ALL_VALID_TOOLS.has(name));
  if (unknown.length) return { ok: false, error: `未知工具：${unknown.join(", ")}` };
  return { ok: true, tools: [...new Set(input as string[])] };
}

function parseOutput(input: unknown): { ok: true; output?: MonitorOutput } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "output 必须是 object" };
  }
  const value = input as Record<string, unknown>;
  const allowed = new Set(["channel", "notify", "webhookUrl", "chatId"]);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) return { ok: false, error: `output 不支持的字段：${unknown.join(", ")}` };
  const notify = value.notify === "approval" ? "approval" : value.notify === "always" || value.notify === undefined ? "always" : undefined;
  if (!notify) return { ok: false, error: "output.notify 必须是 always 或 approval" };

  if (value.channel === "feishu") {
    const chatId = typeof value.chatId === "string" ? value.chatId.trim() : "";
    if (!chatId) return { ok: false, error: "飞书通道需要 chatId（oc_...）；可以先用 /api/feishu/chats 查" };
    return { ok: true, output: { channel: "feishu", notify, chatId } };
  }

  const channel = value.channel === "webhook" ? "webhook" : value.channel === "local" || value.channel === undefined ? "local" : undefined;
  if (!channel) return { ok: false, error: "output.channel 必须是 local、webhook 或 feishu" };
  const webhookUrl = typeof value.webhookUrl === "string" ? value.webhookUrl.trim() : "";
  if (channel === "webhook") {
    if (!/^https?:\/\//i.test(webhookUrl)) return { ok: false, error: "webhook 通道需要 http(s) webhookUrl" };
    return { ok: true, output: { channel, notify, webhookUrl } };
  }
  return { ok: true, output: { channel: "local", notify } };
}

/**
 * `Number(req.query.x)` yields NaN for `?x=abc`, and NaN used to reach SQL
 * `LIMIT/OFFSET` and date math, turning a typo into a 500. Clamp instead.
 */
function intParam(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function publicSettings() {
  const settings = store.getSettings();
  const provider = getProvider(settings.provider);
  const lastSender = store.db.getMeta("feishu:last_sender");
  let recentSender: { openId?: string; name?: string; at?: string } | undefined;
  if (lastSender) {
    try {
      recentSender = JSON.parse(lastSender) as { openId?: string; name?: string; at?: string };
    } catch {
      recentSender = undefined;
    }
  }
  return {
    hasKey: store.hasApiKey(provider.id),
    provider: provider.id,
    providerLabel: provider.label,
    model: settings.model,
    models: providerModels(provider.id),
    providers: PROVIDERS.map((item) => ({ id: item.id, label: item.label, models: item.models })),
    paused: settings.paused,
    quietStart: settings.quietStart,
    quietEnd: settings.quietEnd,
    dailyCostCapUsd: settings.dailyCostCapUsd,
    feishu: runtime.feishu.status(),
    pendingVerify: runtime.feishu.pendingVerification() ?? null,
    owner: store.owner ?? {},
    account: store.account,
    recentSender,
    profileProbe: runtime.profileProbeStatus(),
  };
}

app.get("/api/bootstrap", (_req, res) => {
  const settings = store.getSettings();
  res.json({
    state: store.state,
    settings: publicSettings(),
    system: runtime.systemStatus(),
    server: {
      pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || 45_000),
      workerTickMs: Number(process.env.WORKER_TICK_MS || 2_500),
      version: VERSION,
      webhookBaseUrl: webhookBaseUrl(),
      leaseTtlMs: Number(process.env.LEASE_TTL_MS || 180_000),
      maxAttempts: MAX_ATTEMPTS,
      budget: budgetFromEnv(),
      },
  });
});

app.get("/api/system", (_req, res) => {
  res.json({ ok: true, system: runtime.systemStatus() });
});

/** Recent runs, newest first, including where their debug trace lives. */
app.get("/api/runs", (req, res) => {
  const limit = intParam(req.query.limit, 20, 1, 100);
  const rows = store.db.all<{
    id: string;
    task_id: string;
    status: string;
    provider: string | null;
    model: string | null;
    steps: number;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    error: string | null;
    trace_path: string | null;
    started_at: string;
    ended_at: string | null;
  }>("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?", limit);
  res.json({
    ok: true,
    runs: rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      status: row.status,
      provider: row.provider ?? undefined,
      model: row.model ?? undefined,
      steps: row.steps,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costUsd: row.cost_usd,
      error: row.error ?? undefined,
      tracePath: row.trace_path ?? undefined,
      startedAt: row.started_at,
      endedAt: row.ended_at ?? undefined,
    })),
  });
});

/** The full prompt/response/tool transcript for one run. */
app.get("/api/runs/:id/trace", (req, res) => {
  const row = store.db.get<{ trace_path: string | null }>("SELECT trace_path FROM runs WHERE id = ?", req.params.id);
  if (!row?.trace_path) return fail(res, 404, "trace_missing", "这次运行没有保存 trace");
  const tracesDir = path.resolve(store.dir, "traces");
  const candidate = path.resolve(store.dir, row.trace_path);
  const tracesPrefix = tracesDir.endsWith(path.sep) ? tracesDir : `${tracesDir}${path.sep}`;
  if (!candidate.startsWith(tracesPrefix)) {
    return fail(res, 400, "invalid_trace_path", "trace 路径不合法");
  }
  try {
    const realTraces = fs.realpathSync(tracesDir);
    const realFile = fs.realpathSync(candidate);
    const realPrefix = realTraces.endsWith(path.sep) ? realTraces : `${realTraces}${path.sep}`;
    if (!realFile.startsWith(realPrefix)) {
      return fail(res, 400, "invalid_trace_path", "trace 路径不合法");
    }
    const trace = JSON.parse(fs.readFileSync(realFile, "utf8")) as unknown;
    res.json({ ok: true, trace });
  } catch {
    fail(res, 404, "trace_missing", "trace 文件不存在（可能已被清理）");
  }
});

app.get("/api/ready", (_req, res) => {
  const checks: Record<string, boolean> = {};
  try {
    store.db.run("INSERT INTO meta (key, value) VALUES ('ready_probe', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", nowIso());
    checks.database = true;
  } catch {
    checks.database = false;
  }
  try {
    ensureMemoryFiles(store);
    checks.memory = true;
  } catch {
    checks.memory = false;
  }
  const ready = Object.values(checks).every(Boolean);
  res.status(ready ? 200 : 503).json({ ok: ready, checks, version: VERSION });
});

app.get("/api/metrics", (_req, res) => {
  res.type("text/plain; version=0.0.4").send(renderMetrics(runtime.systemStatus()));
});

app.get("/api/tool-calls", (req, res) => {
  const limit = intParam(req.query.limit, 50, 1, 200);
  res.json({ ok: true, toolCalls: store.listToolCalls(limit) });
});

app.post("/api/admin/backup", (_req, res) => {
  try {
    const result = store.backupTo(path.join(store.dir, "backups"));
    store.pruneBackups(path.join(store.dir, "backups"), Number(process.env.BACKUP_KEEP || 7));
    log.info("backup_manual", { path: result.path, bytes: result.bytes });
    res.json({ ok: true, backup: result });
  } catch (error) {
    fail(res, 500, "backup_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/exports", (_req, res) => {
  const dir = archiveDir(store);
  res.json({ ok: true, dir, hour: Number(process.env.AUTO_EXPORT_HOUR || 9), files: listArchives(dir) });
});

app.post("/api/exports/run", (req, res) => {
  const requested = typeof req.body?.date === "string" && req.body.date.trim() ? req.body.date.trim() : undefined;
  try {
    const date = requested ?? localDay(new Date(Date.now() - 86_400_000).toISOString());
    const result = exportDay(store, date);
    pruneArchives(archiveDir(store), Number(process.env.EXPORT_KEEP || 30));
    res.json({ ok: true, result });
  } catch (error) {
    fail(res, 400, "export_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/digest/push", (req, res) => {
  const date = typeof req.body?.date === "string" && req.body.date.trim() ? req.body.date.trim() : undefined;
  try {
    const result = pushDigestEvent(store, new Date(), date);
    res.json({ ok: true, ...result });
  } catch (error) {
    fail(res, 400, "digest_push_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/templates", (_req, res) => {
  res.json({
    ok: true,
    templates: TEMPLATES.map((template) => ({
      id: template.id,
      title: template.title,
      description: template.description,
      tags: template.tags,
      source: { type: template.source.type, name: template.source.name },
    })),
  });
});

app.post("/api/templates/:id/apply", (req, res) => {
  try {
    const result = applyTemplate(store, req.params.id);
    try {
      appendHistoryJournal(store, {
        kind: "monitor_created",
        title: `模板创建关注任务「${result.monitor.name}」`,
        detail: result.monitor.intent.slice(0, 160),
        monitorId: result.monitor.id,
        provenanceTags: result.monitor.provenanceTags,
      });
    } catch {
      // non-fatal
    }
    if (!isPushSourceType(result.source.type)) runtime.wake([result.source.id]);
    res.json({ ok: true, monitor: result.monitor, sourceId: result.source.id });
  } catch (error) {
    fail(res, 400, "template_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/weekly", (req, res) => {
  const weeksAgo = Number.isFinite(Number(req.query.weeks)) ? Math.max(0, Math.min(52, Number(req.query.weeks))) : 1;
  const monitorId =
    typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
  const report = buildWeeklyReport(store, new Date(), weeksAgo, { monitorId });
  if (req.query.format === "md") {
    res.setHeader("Content-Disposition", `attachment; filename="alwayson-weekly-${report.start}.md"`);
    res.type("text/markdown; charset=utf-8").send(report.markdown);
    return;
  }
  res.json({ ok: true, report });
});

app.post("/api/weekly/push", (_req, res) => {
  try {
    res.json({ ok: true, ...pushWeeklyEvent(store) });
  } catch (error) {
    fail(res, 400, "weekly_push_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/digest", (req, res) => {
  const date = typeof req.query.date === "string" && req.query.date.trim() ? req.query.date.trim() : undefined;
  const monitorId =
    typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
  try {
    const digest = buildDigest(store, { date, monitorId });
    if (req.query.format === "md") {
      res.setHeader("Content-Disposition", `attachment; filename="alwayson-digest-${digest.date}.md"`);
      res.type("text/markdown; charset=utf-8").send(digest.markdown);
      return;
    }
    res.json({ ok: true, digest });
  } catch (error) {
    fail(res, 400, "bad_date", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/export", (req, res) => {
  const format = req.query.format === "json" ? "json" : "md";
  const monitorId = typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
  if (monitorId && !store.getMonitor(monitorId)) return fail(res, 404, "not_found", "关注任务不存在");
  const days = intParam(req.query.days, 30, 1, 365);
  const bookmarkedOnly = String(req.query.bookmarked ?? "") === "1";
  const result = buildExport(store, { monitorId, days, bookmarkedOnly });
  const stamp = result.dateStamp;
  if (format === "json") {
    res.setHeader("Content-Disposition", `attachment; filename="alwayson-${stamp}${bookmarkedOnly ? "-saved" : ""}.json"`);
    res.type("application/json; charset=utf-8").send(result.json);
    return;
  }
  res.setHeader("Content-Disposition", `attachment; filename="alwayson-${stamp}${bookmarkedOnly ? "-saved" : ""}.md"`);
  res.type("text/markdown; charset=utf-8").send(result.markdown);
});

app.get("/api/events", (req, res) => {
  const limit = intParam(req.query.limit, 50, 1, 200);
  const offset = intParam(req.query.offset, 0, 0, 10_000);
  const status = ["new", "routed", "ignored"].includes(String(req.query.status)) ? (req.query.status as EventStatus) : undefined;
  const sourceId = typeof req.query.sourceId === "string" && req.query.sourceId.trim() ? req.query.sourceId.trim() : undefined;
  const monitorId =
    typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
  const q = typeof req.query.q === "string" ? req.query.q : undefined;
  const page = queryEvents(store, { limit, offset, status, sourceId, monitorId, q });
  res.json({ ok: true, events: page.events, total: page.total, offset, limit });
});

app.post("/api/events/route", (req, res) => {
  const eventIds = Array.isArray(req.body?.eventIds) ? req.body.eventIds.map(String) : [];
  const monitorId = String(req.body?.monitorId ?? "");
  if (!eventIds.length) return fail(res, 400, "bad_request", "需要 eventIds");
  if (eventIds.length > 100) return fail(res, 400, "bad_request", "一次最多处理 100 条");
  if (!monitorId) return fail(res, 400, "bad_request", "需要 monitorId");
  const monitor = store.getMonitor(monitorId);
  if (!monitor) return fail(res, 404, "not_found", "关注任务不存在");
  if (!monitor.enabled) return fail(res, 409, "monitor_paused", "该关注任务已暂停，请先启用");
  try {
    const result = routeEventsToMonitor(store, eventIds, monitorId);
    if (result.created > 0) {
      try {
        appendHistoryJournal(store, {
          kind: "inbox_routed",
          title: `手动分派了 ${result.created} 条收件箱条目给「${monitor.name}」`,
          monitorId,
          eventId: eventIds[0],
          provenanceTags: ["origin:manual", "trigger:inbox_route"],
        });
      } catch {
        // non-fatal
      }
    }
    runtime.wake();
    res.json({ ok: true, ...result });
  } catch (error) {
    fail(res, 500, "route_failed", error instanceof Error ? error.message : String(error));
  }
});

const OUTBOX_STATUSES = new Set(["draft", "pending_approval", "sending", "sent", "failed", "rejected"]);

app.get("/api/outbox", (req, res) => {
  const limit = intParam(req.query.limit, 20, 1, 200);
  const rawStatus = typeof req.query.status === "string" ? req.query.status.trim() : "";
  if (rawStatus && !OUTBOX_STATUSES.has(rawStatus)) {
    return fail(res, 400, "bad_status", `不支持的 outbox 状态：${rawStatus}`);
  }
  const status = rawStatus ? (rawStatus as never) : undefined;
  res.json({ ok: true, outbox: listOutbox(store, limit, status), stats: outboxStats(store) });
});

app.post("/api/outbox/:id/approve", (req, res) => {
  const updated = approveOutbox(store, req.params.id);
  if (!updated) return fail(res, 409, "not_pending", "该消息不在待审批状态");
  runtime.wake();
  log.info("outbox_approved", { id: updated.id });
  res.json({ ok: true, message: updated });
});

app.post("/api/outbox/:id/reject", (req, res) => {
  const updated = rejectOutbox(store, req.params.id);
  if (!updated) return fail(res, 409, "not_pending", "该消息不在待审批状态");
  log.info("outbox_rejected", { id: updated.id });
  res.json({ ok: true, message: updated });
});

app.get("/api/memory", (_req, res) => {
  const raw = readProfile(store);
  res.json({
    ok: true,
    memory: {
      root: memoryRoot(store),
      raw,
      dimensions: PROFILE_DIMENSIONS,
      entries: parseProfileEntries(raw),
    },
  });
});

app.post("/api/memory/append", (req, res) => {
  const dimension = String(req.body?.dimension ?? "") as ProfileDimension;
  const content = typeof req.body?.content === "string" ? req.body.content : "";
  if (!PROFILE_DIMENSIONS.some((item) => item.id === dimension)) return fail(res, 400, "bad_dimension", "未知的画像维度");
  try {
    const raw = appendProfileEntry(store, dimension, content);
    try {
      recordMemoryItem(store, { content, dimension, layer: "semantic", sourceKind: "profile_sync", confidence: 0.85 });
    } catch {
      // keep USER.md write authoritative
    }
    res.json({ ok: true, raw, entries: parseProfileEntries(raw) });
  } catch (error) {
    fail(res, 400, "memory_append_failed", error instanceof Error ? error.message : String(error));
  }
});

app.patch("/api/memory/entry", (req, res) => {
  const dimension = String(req.body?.dimension ?? "") as ProfileDimension;
  if (!PROFILE_DIMENSIONS.some((item) => item.id === dimension)) return fail(res, 400, "bad_dimension", "未知的画像维度");
  const line = Number(req.body?.line);
  const text = typeof req.body?.text === "string" ? req.body.text : "";
  try {
    const before = parseProfileEntries(readProfile(store));
    const raw = updateProfileEntry(store, dimension, line, text);
    const after = parseProfileEntries(raw);
    try {
      syncProfileDiffToMemoryRsi(store, before, after);
    } catch {
      // keep USER.md write authoritative
    }
    res.json({ ok: true, raw, entries: after });
  } catch (error) {
    fail(res, 400, "memory_update_failed", error instanceof Error ? error.message : String(error));
  }
});

app.delete("/api/memory/entry", (req, res) => {
  const dimension = String(req.query.dimension ?? "") as ProfileDimension;
  if (!PROFILE_DIMENSIONS.some((item) => item.id === dimension)) return fail(res, 400, "bad_dimension", "未知的画像维度");
  const line = Number(req.query.line);
  try {
    const before = parseProfileEntries(readProfile(store));
    const raw = deleteProfileEntry(store, dimension, line);
    const after = parseProfileEntries(raw);
    try {
      syncProfileDiffToMemoryRsi(store, before, after);
    } catch {
      // keep USER.md write authoritative
    }
    res.json({ ok: true, raw, entries: after });
  } catch (error) {
    fail(res, 400, "memory_delete_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/memory/revisions", (_req, res) => {
  res.json({ ok: true, revisions: listProfileRevisions(store) });
});

app.get("/api/memory/journal", (req, res) => {
  const date = typeof req.query.date === "string" && req.query.date.trim() ? req.query.date.trim() : undefined;
  try {
    const journal = readHistoryJournal(store, date);
    res.json({ ok: true, ...journal, dates: listHistoryJournals(store) });
  } catch (error) {
    fail(res, 400, "bad_date", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/memory/revisions/:name/restore", (req, res) => {
  try {
    const before = parseProfileEntries(readProfile(store));
    const raw = restoreProfileRevision(store, req.params.name);
    const after = parseProfileEntries(raw);
    try {
      syncProfileDiffToMemoryRsi(store, before, after);
    } catch {
      // keep USER.md write authoritative
    }
    res.json({ ok: true, raw, entries: after });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(res, /不存在|ENOENT/.test(message) ? 404 : 400, "memory_restore_failed", message);
  }
});

app.put("/api/memory", (req, res) => {
  const raw = typeof req.body?.raw === "string" ? req.body.raw : undefined;
  if (raw === undefined) return fail(res, 400, "bad_request", "需要 raw 文本");
  try {
    const before = parseProfileEntries(readProfile(store));
    writeProfile(store, raw);
    const after = parseProfileEntries(readProfile(store));
    try {
      syncProfileDiffToMemoryRsi(store, before, after);
    } catch {
      // keep USER.md write authoritative
    }
    res.json({ ok: true, entries: after });
  } catch (error) {
    fail(res, 400, "memory_write_failed", error instanceof Error ? error.message : String(error));
  }
});

// --------------------------------------------------------------- memory RSI

app.get("/api/memory/rsi", (req, res) => {
  const layer = typeof req.query.layer === "string" && ["episodic", "semantic", "core"].includes(req.query.layer)
    ? (req.query.layer as MemoryLayer)
    : undefined;
  const status = typeof req.query.status === "string" && ["active", "superseded", "archived"].includes(req.query.status)
    ? (req.query.status as MemoryStatus)
    : "active";
  const limit = Number(req.query.limit ?? 60);
  res.json({
    ok: true,
    stats: memoryRsiStats(store),
    items: listMemoryItems(store, { layer, status, limit: Number.isFinite(limit) ? limit : 60 }),
  });
});

const VALID_MEMORY_SOURCE_KINDS = new Set([
  "observation",
  "user_correction",
  "chat_conclusion",
  "task_result",
  "bookmark",
  "consolidation",
  "profile_sync",
]);
const VALID_MEMORY_MATCH_KINDS = new Set(["exact_boundary", "exact_entity", "hybrid", "semantic"]);

app.post("/api/memory/rsi/record", (req, res) => {
  const body = req.body ?? {};
  const content = typeof body.content === "string" ? body.content : "";
  if (!content.trim()) return fail(res, 400, "bad_request", "需要 content");
  const rawSourceKind = typeof body.sourceKind === "string" ? body.sourceKind.trim() : "";
  if (rawSourceKind && !VALID_MEMORY_SOURCE_KINDS.has(rawSourceKind)) {
    return fail(res, 400, "bad_source_kind", `不支持的 sourceKind：${rawSourceKind}`);
  }
  const parsedConfidence = body.confidence !== undefined ? Number(body.confidence) : undefined;
  const parsedSalience = body.salience !== undefined ? Number(body.salience) : undefined;
  try {
    const result = recordMemoryItem(store, {
      content,
      dimension: typeof body.dimension === "string" ? (body.dimension as ProfileDimension) : undefined,
      layer: typeof body.layer === "string" ? (body.layer as MemoryLayer) : undefined,
      entityKeys: Array.isArray(body.entityKeys) ? body.entityKeys.map(String) : undefined,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      sourceKind: rawSourceKind ? (rawSourceKind as MemorySourceKind) : undefined,
      monitorId: typeof body.monitorId === "string" ? body.monitorId : undefined,
      confidence: parsedConfidence !== undefined && Number.isFinite(parsedConfidence) ? parsedConfidence : undefined,
      salience: parsedSalience !== undefined && Number.isFinite(parsedSalience) ? parsedSalience : undefined,
      pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
      contradicts: typeof body.contradicts === "boolean" ? body.contradicts : undefined,
    });
    res.json({ ok: true, ...result, stats: memoryRsiStats(store) });
  } catch (error) {
    fail(res, 400, "memory_rsi_record_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/memory/rsi/recall", (req, res) => {
  const body = req.body ?? {};
  const query = typeof body.query === "string" ? body.query : "";
  const limit = body.limit !== undefined ? Number(body.limit) : 8;
  try {
    const result = recallMemories(store, {
      query,
      monitorId: typeof body.monitorId === "string" ? body.monitorId : undefined,
      entityKeys: Array.isArray(body.entityKeys) ? body.entityKeys.map(String) : undefined,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      limit: Number.isFinite(limit) ? limit : 8,
      includeBoundaries: typeof body.includeBoundaries === "boolean" ? body.includeBoundaries : true,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    fail(res, 400, "memory_rsi_recall_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/memory/rsi/feedback", (req, res) => {
  const body = req.body ?? {};
  const memoryId = typeof body.memoryId === "string" ? body.memoryId.trim() : "";
  const signal = typeof body.signal === "string" ? body.signal : "";
  if (!memoryId) return fail(res, 400, "bad_request", "需要 memoryId");
  if (!["helpful", "irrelevant", "outdated", "contradicted"].includes(signal)) {
    return fail(res, 400, "bad_signal", "signal 必须是 helpful / irrelevant / outdated / contradicted");
  }
  const rawMatchedVia = typeof body.matchedVia === "string" ? body.matchedVia.trim() : "";
  if (rawMatchedVia && !VALID_MEMORY_MATCH_KINDS.has(rawMatchedVia)) {
    return fail(res, 400, "bad_matched_via", `不支持的 matchedVia：${rawMatchedVia}`);
  }
  try {
    const updated = recordMemoryFeedback(store, {
      memoryId,
      signal: signal as MemoryFeedbackSignal,
      retrievalId: typeof body.retrievalId === "string" ? body.retrievalId : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
      matchedVia: rawMatchedVia ? (rawMatchedVia as RecalledMemory["matchKind"]) : undefined,
    });
    res.json({ ok: true, ...updated, stats: memoryRsiStats(store) });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    fail(res, /找不到/.test(msg) ? 404 : 400, "memory_rsi_feedback_failed", msg);
  }
});

app.post("/api/memory/rsi/consolidate", (req, res) => {
  const syncToProfile = Boolean(req.body?.syncToProfile);
  try {
    const result = consolidateMemoryRsi(store, { syncToProfile });
    res.json({ ok: true, result, stats: memoryRsiStats(store) });
  } catch (error) {
    fail(res, 400, "memory_rsi_consolidate_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/settings", (req, res) => {
  const body = req.body ?? {};
  const provider = body.provider ? getProvider(String(body.provider)).id : store.getSettings().provider;
  if (body.model && !providerModels(provider).includes(String(body.model))) {
    res.status(400).json({ ok: false, error: "unsupported model for provider" });
    return;
  }
  runtime.updateSettings({
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
    clearKey: Boolean(body.clearKey),
    provider,
    model: typeof body.model === "string" ? body.model : undefined,
  });
  res.json({ ok: true, settings: publicSettings() });
});

app.get("/api/connectors", (_req, res) => {
  // Only connectors whose plugin is enabled can be created from here.
  res.json({ ok: true, connectors: CONNECTORS.filter((connector) => runtime.plugins.enabled(connector.pluginId)) });
});

// ---------------------------------------------------------------- plugins

/** The plugin catalog with the user's enable/config/permission state. */
app.get("/api/plugins", (_req, res) => {
  res.json({ ok: true, plugins: runtime.pluginViews() });
});

app.patch("/api/plugins/:id", (req, res) => {
  const body = req.body ?? {};
  const patch: {
    enabled?: boolean;
    config?: Record<string, unknown>;
    clearSecrets?: string[];
    tools?: Record<string, boolean>;
  } = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (body.config && typeof body.config === "object" && !Array.isArray(body.config)) {
    patch.config = body.config as Record<string, unknown>;
  }
  if (Array.isArray(body.clearSecrets)) {
    const keys = body.clearSecrets.filter((item: unknown): item is string => typeof item === "string" && item.trim() !== "");
    if (keys.length) patch.clearSecrets = keys;
  }
  if (body.tools && typeof body.tools === "object" && !Array.isArray(body.tools)) {
    patch.tools = body.tools as Record<string, boolean>;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "bad_request", "没有可保存的字段");
  const view = runtime.updatePlugin(req.params.id, patch);
  if (!view) return fail(res, 404, "plugin_not_found", "没有这个插件");
  res.json({ ok: true, plugin: view });
});

app.post("/api/plugins/:id/test", async (req, res) => {
  if (!runtime.plugins.get(req.params.id)) return fail(res, 404, "plugin_not_found", "没有这个插件");
  try {
    res.json({ ok: true, result: await runtime.testPlugin(req.params.id) });
  } catch (error) {
    fail(res, 400, "plugin_test_failed", error instanceof Error ? error.message : String(error));
  }
});

// ------------------------------------------------------------- self evolution

function evolutionStatus() {
  const service = EvolutionService.forStore(store);
  const pluginEnabled = runtime.plugins.enabled("evolution");
  return { ...service.status(), enabled: pluginEnabled };
}

app.get("/api/evolution", (_req, res) => {
  const service = EvolutionService.forStore(store);
  res.json({ ok: true, status: evolutionStatus(), proposals: service.listProposals() });
});

app.post("/api/evolution/run", (_req, res) => {
  if (!runtime.plugins.enabled("evolution")) {
    return fail(res, 409, "plugin_disabled", "自进化插件已停用：先在「插件」里打开");
  }
  const service = EvolutionService.forStore(store);
  // Exploration can take minutes (research + model loop + tests). The UI polls
  // status, so the request returns immediately instead of holding the socket.
  void service.runNow("手动触发").catch((error) => {
    log.warn("evolution_run_failed", { error: error instanceof Error ? error.message : String(error) });
  });
  res.json({ ok: true, status: evolutionStatus() });
});

app.post("/api/evolution/proposals/:id/approve", async (req, res) => {
  try {
    const result = await EvolutionService.forStore(store).approve(req.params.id);
    if (!result.ok) return fail(res, 400, "approve_failed", result.error ?? "合入失败");
    res.json({ ...result, ok: true });
  } catch (error) {
    fail(res, 400, "approve_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/evolution/proposals/:id/reject", (req, res) => {
  const result = EvolutionService.forStore(store).reject(req.params.id);
  if (!result.ok) return fail(res, 400, "reject_failed", result.error ?? "拒绝失败");
  res.json({ ...result, ok: true });
});

app.post("/api/evolution/merge", async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
  if (ids.length > 20) return fail(res, 400, "bad_request", "一次最多合入 20 条");
  try {
    const result = await EvolutionService.forStore(store).merge(ids);
    res.json({ ...result, ok: true });
  } catch (error) {
    fail(res, 400, "merge_failed", error instanceof Error ? error.message : String(error));
  }
});

// ------------------------------------------------- periodic profile questions

app.get("/api/profile-probe", (_req, res) => {
  res.json({ ok: true, profileProbe: runtime.profileProbeStatus() });
});

app.post("/api/profile-probe/config", (req, res) => {
  const patch: { enabled?: boolean; everyK?: number } = {};
  if (typeof req.body?.enabled === "boolean") patch.enabled = req.body.enabled;
  if (req.body?.everyK !== undefined) {
    const everyK = Number(req.body.everyK);
    if (!Number.isFinite(everyK)) return fail(res, 400, "bad_request", "everyK 必须是数字");
    patch.everyK = everyK;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "bad_request", "没有可保存的字段");
  res.json({ ok: true, profileProbe: runtime.updateProfileProbe(patch) });
});

app.post("/api/profile-probe/answer", (req, res) => {
  const questionId = typeof req.body?.questionId === "string" ? req.body.questionId.trim() : "";
  if (!questionId) return fail(res, 400, "bad_request", "需要 questionId");
  const action = req.body?.action;
  if (action !== "answer" && action !== "skip" && action !== "dismiss") {
    return fail(res, 400, "bad_request", "action 必须是 answer / skip / dismiss");
  }
  const result = runtime.answerProfileProbe({
    questionId,
    sessionId: typeof req.body?.sessionId === "string" ? req.body.sessionId : undefined,
    action,
    answerId: typeof req.body?.answerId === "string" ? req.body.answerId : undefined,
  });
  if (!result.ok) return fail(res, 400, "probe_not_found", result.error ?? "问题已过期");
  res.json({ ok: true, profileProbe: result.profileProbe, entry: result.entry });
});

/** Add one source instance of a plugin (Feishu, WeChat, Alipay, calendar, GitHub …). */
app.post("/api/plugins/:id/sources", (req, res) => {
  const plugin = runtime.plugins.get(req.params.id);
  if (!plugin) return fail(res, 404, "plugin_not_found", "没有这个插件");
  if (!plugin.source) return fail(res, 400, "no_source", "这个插件不提供来源");
  if (!runtime.plugins.enabled(plugin.id)) return fail(res, 409, "plugin_disabled", `插件「${plugin.name}」还没启用`);
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const name = String(body.name ?? "").trim() || plugin.source.label;
  const requestedType =
    typeof body.type === "string" && body.type.trim()
      ? body.type.trim()
      : typeof body.platform === "string" && body.platform.trim()
        ? body.platform.trim()
        : undefined;
  if (requestedType && !plugin.source.types.includes(requestedType as SourceType)) {
    return fail(res, 400, "bad_source_type", `插件「${plugin.name}」不支持来源类型：${requestedType}`);
  }
  const type = (requestedType as SourceType | undefined) ?? plugin.source.types[0];
  const built = buildPluginSourceConfig(plugin.source.sourceFields, body);
  if (!built.ok) return fail(res, 400, built.code, built.error);
  const config = built.config;
  if (plugin.source.observe === "push") {
    config.secret = String(body.secret ?? "").trim() || createWebhookSecret();
  }
  const source: Source = store.addSource({ name, type, config: config as Source["config"] });
  if (plugin.source.observe !== "push") runtime.wake([source.id]);
  res.json({
    ok: true,
    source,
    endpoint: plugin.source.observe === "push" ? webhookEndpoint(source) : undefined,
  });
});

// ---------------------------------------------------------------- feishu

app.get("/api/feishu/status", (_req, res) => {
  res.json({ ok: true, status: runtime.feishu.status() });
});

// ------------------------------------------------------------------ owner

app.get("/api/owner", (_req, res) => {
  res.json({ ok: true, owner: store.owner, account: store.account, settings: publicSettings() });
});

app.post("/api/owner", (req, res) => {
  const body = req.body ?? {};
  const patch: Record<string, unknown> = {};
  if (typeof body.name === "string") patch.name = cleanOwnerName(body.name);
  if (typeof body.timezone === "string") patch.timezone = body.timezone.trim().slice(0, 60);
  if (Array.isArray(body.aliases)) {
    patch.aliases = body.aliases
      .filter((item: unknown) => typeof item === "string")
      .map((item: string) => item.trim())
      .filter(Boolean)
      .slice(0, 5);
  }
  if (typeof body.feishuOpenId === "string") {
    const openId = body.feishuOpenId.trim();
    if (openId && !/^ou_[A-Za-z0-9]+$/.test(openId)) {
      fail(res, 400, "bad_request", "飞书 open_id 形如 ou_xxx，可以用设置页的「认领最近发言人」自动填入");
      return;
    }
    if (openId) {
      // A claim, not a proof: verified stays false until the code round-trip.
      const displayName = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 40) : undefined;
      store.bindIdentity({
        kind: "feishu",
        id: openId,
        ...(displayName ? { displayName } : {}),
        verified: false,
        method: "claim",
        at: new Date().toISOString(),
      });
    } else {
      store.unbindIdentity("feishu");
    }
  }
  const owner = store.setOwner(patch);
  res.json({ ok: true, owner, account: store.account, settings: publicSettings() });
});

app.delete("/api/owner/binding", (req, res) => {
  const kind = String(req.query.kind ?? "") as "feishu" | "email" | "wecom" | "slack";
  if (!["feishu", "email", "wecom", "slack"].includes(kind)) {
    fail(res, 400, "bad_request", "kind 必须是 feishu / email / wecom / slack");
    return;
  }
  const id = typeof req.query.id === "string" ? req.query.id : undefined;
  const owner = store.unbindIdentity(kind, id);
  res.json({ ok: true, owner, settings: publicSettings() });
});

/**
 * Start a Feishu identity verification.
 *
 * The code is displayed here and must be sent back from the Feishu account being
 * claimed; the inbound watcher completes the binding (see feishu-service).
 */
app.post("/api/owner/verify", (_req, res) => {
  const pending = runtime.feishu.startVerification();
  res.json({ ok: true, pending, status: runtime.feishu.status() });
});

app.get("/api/owner/verify", (_req, res) => {
  res.json({ ok: true, pending: runtime.feishu.pendingVerification() ?? null, owner: store.owner });
});

app.delete("/api/owner/verify", (_req, res) => {
  runtime.feishu.cancelVerification();
  res.json({ ok: true });
});

/**
 * Identity card: what makes this owner *this owner*, portable to another machine.
 *
 * Deliberately excludes API keys and app secrets — those belong to the machine,
 * not the person.
 */
app.get("/api/identity/export", (_req, res) => {
  res.json({
    ok: true,
    card: {
      version: 1,
      exportedAt: new Date().toISOString(),
      account: { userId: store.account.userId, username: store.account.username },
      owner: store.owner,
      profile: readProfile(store),
    },
  });
});

app.post("/api/identity/import", (req, res) => {
  const card = req.body?.card ?? req.body;
  if (!card || typeof card !== "object" || Number(card.version) !== 1) {
    fail(res, 400, "bad_request", "不是有效的身份卡（需要 version: 1）");
    return;
  }
  const shouldImportProfile =
    req.body?.includeProfile === true && typeof card.profile === "string" && Boolean(card.profile.trim());
  if (shouldImportProfile) {
    // Validate and write profile before mutating owner so an invalid card never half-applies.
    const before = parseProfileEntries(readProfile(store));
    try {
      writeProfile(store, card.profile);
    } catch (error) {
      fail(res, 400, "invalid_profile", error instanceof Error ? error.message : String(error));
      return;
    }
    const after = parseProfileEntries(readProfile(store));
    try {
      // Reconcile full diff so removed facts from the previous USER.md are archived instead of lingering as active ghosts.
      syncProfileDiffToMemoryRsi(store, before, after);
    } catch {
      // Memory RSI seeding is best-effort.
    }
  }
  const ownerPatch = typeof card.owner === "object" && card.owner ? (card.owner as Record<string, unknown>) : {};
  const owner = store.setOwner({
    ...(typeof ownerPatch.name === "string" ? { name: ownerPatch.name } : {}),
    ...(typeof ownerPatch.timezone === "string" ? { timezone: ownerPatch.timezone } : {}),
    ...(Array.isArray(ownerPatch.aliases) ? { aliases: ownerPatch.aliases.filter((item: unknown) => typeof item === "string") } : {}),
    ...(Array.isArray(ownerPatch.bindings) ? { bindings: ownerPatch.bindings as OwnerProfile["bindings"] } : {}),
    onboardedAt: new Date().toISOString(),
  });
  res.json({ ok: true, owner, account: store.account, settings: publicSettings() });
});

/**
 * The onboarding interview, as a conversation.
 *
 * The chat surface posts one answer at a time; each answer is persisted before
 * the next question is returned, so a closed tab never loses what was already
 * said. The form-shaped `POST /api/onboarding` below stays as a direct API.
 */
app.get("/api/onboarding", (_req, res) => {
  res.json({ ok: true, onboarding: ensureOnboarding(store) });
});

app.post("/api/onboarding/start", (_req, res) => {
  res.json({ ok: true, onboarding: startOnboarding(store) });
});

app.post("/api/onboarding/answer", async (req, res) => {
  const text = String(req.body?.text ?? "");
  const result = await answerOnboarding(store, text, {
    wake: (sourceIds) => runtime.wake(sourceIds),
    ask: (input) => askOnboardingModel(store, input),
  });
  res.json({ ok: true, onboarding: result, settings: publicSettings() });
});

app.post("/api/onboarding/skip", (_req, res) => {
  const onboarding = skipOnboarding(store);
  res.json({ ok: true, onboarding, owner: store.owner, settings: publicSettings() });
});

/**
 * The onboarding interview (direct API form).
 *
 * Answers land in two places on purpose: the Heron-level name in the owner
 * profile (that is the fallback identity), and the five USER.md dimensions
 * (that is what actually shapes judgement). Marking `onboardedAt` is what stops
 * the UI from asking again.
 */
app.post("/api/onboarding", (req, res) => {
  const body = req.body ?? {};
  const name = String(body.name ?? "").trim().slice(0, 40);
  const timezone = String(body.timezone ?? "").trim().slice(0, 60);
  const answers: Array<{ dimension: ProfileDimension; text: string }> = [
    { dimension: "identity", text: String(body.identity ?? "").trim() },
    { dimension: "goals", text: String(body.goals ?? "").trim() },
    { dimension: "interests", text: String(body.interests ?? "").trim() },
    { dimension: "output", text: String(body.output ?? "").trim() },
    { dimension: "boundaries", text: String(body.boundaries ?? "").trim() },
  ];
  const profile = answers.filter((entry) => entry.text);
  if (!name && !profile.length && body.skip !== true) {
    fail(res, 400, "bad_request", "至少告诉 Heron 怎么称呼你，或者显式跳过");
    return;
  }
  if (name || timezone) {
    store.setOwner({ ...(name ? { name } : {}), ...(timezone ? { timezone } : {}) });
  }
  let written = 0;
  for (const entry of profile) {
    try {
      const text = entry.text.slice(0, 300);
      appendProfileEntry(store, entry.dimension, text);
      written += 1;
      try {
        recordMemoryItem(store, {
          content: text,
          dimension: entry.dimension,
          layer: "core",
          sourceKind: "profile_sync",
          confidence: 0.92,
          salience: entry.dimension === "boundaries" ? 0.96 : 0.85,
        });
      } catch {
        // Memory RSI seeding is best-effort.
      }
    } catch (error) {
      log.warn("onboarding_profile_write_failed", {
        dimension: entry.dimension,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Optional last step: stand up one thing to watch so the agent has work the
  // same day it learned who it works for.
  const watch = body.watch && typeof body.watch === "object" ? (body.watch as Record<string, unknown>) : undefined;
  let createdMonitor: Monitor | undefined;
  if (watch) {
    const kind = String(watch.kind ?? "");
    const target = String(watch.target ?? "").trim();
    let source: Source | undefined;
    if (kind === "arxiv" && target) {
      source = store.addSource({
        name: `arXiv · ${target.slice(0, 40)}`,
        type: "arxiv",
        config: { query: buildArxivSearchQuery(target), maxItems: 5 },
      });
    } else if (kind === "rss" && /^https?:\/\//i.test(target)) {
      source = store.addSource({ name: "RSS 订阅", type: "rss", config: { url: target, maxItems: 4 } });
    }
    if (source) {
      createdMonitor = store.addMonitor({
        name: "第一件要盯的事",
        intent: String(watch.intent ?? "").trim() || `关注「${target}」里值得我看的内容，用中文简要说明它是什么、为什么值得看。`,
        sourceIds: [source.id],
        volume: { mode: "continuous", topK: 5, maxTasksPerDay: 50 },
        originType: "onboarding",
        intentSource: "onboarding",
      });
      runtime.wake([source.id]);
    }
  }

  skipOnboarding(store);
  const owner = store.owner;
  res.json({
    ok: true,
    owner,
    account: store.account,
    profileEntries: written,
    monitor: createdMonitor ? { id: createdMonitor.id, name: createdMonitor.name } : null,
    settings: publicSettings(),
  });
});

app.post("/api/feishu/config", (req, res) => {
  const body = req.body ?? {};
  const patch: Record<string, unknown> = {};
  if (typeof body.appId === "string") patch.appId = body.appId.trim();
  if (typeof body.appSecret === "string" && body.appSecret.trim()) patch.appSecret = body.appSecret.trim();
  if (typeof body.defaultChatId === "string") patch.defaultChatId = body.defaultChatId.trim();
  if (typeof body.watchEnabled === "boolean") patch.watchEnabled = body.watchEnabled;
  if (typeof body.includeSelf === "boolean") patch.includeSelf = body.includeSelf;
  if (body.pollMs !== undefined && body.pollMs !== null && String(body.pollMs).trim() !== "") {
    const pollMs = Number(body.pollMs);
    if (Number.isFinite(pollMs)) patch.pollMs = Math.max(5_000, Math.min(600_000, Math.round(pollMs)));
  }
  if (body.mode === "auto" || body.mode === "ws" || body.mode === "poll") patch.mode = body.mode;
  if (Array.isArray(body.watchChats)) {
    patch.watchChats = body.watchChats.filter((item: unknown) => typeof item === "string");
  }
  if (!Object.keys(patch).length) {
    fail(res, 400, "bad_request", "没有可保存的字段");
    return;
  }
  try {
    runtime.applyFeishuConfig(patch);
    res.json({ ok: true, status: runtime.feishu.status() });
  } catch (error) {
    fail(res, 400, "feishu_config_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/feishu/test", async (_req, res) => {
  const result = await runtime.feishu.test();
  res.json({ ...result, ok: result.ok, status: runtime.feishu.status() });
});

app.post("/api/feishu/diagnose", async (_req, res) => {
  res.json({ ok: true, diagnosis: await runtime.feishu.diagnose() });
});

app.get("/api/feishu/chats", async (_req, res) => {
  try {
    const chats = await runtime.feishu.listChats();
    res.json({ ok: true, chats });
  } catch (error) {
    fail(res, 400, "feishu_chats_failed", error instanceof Error ? error.message : String(error));
  }
});

/** Pull the watcher forward instead of waiting for its next interval. */
app.post("/api/feishu/poll", async (_req, res) => {
  try {
    const result = await runtime.feishu.pollOnce();
    res.json({ ok: true, ...result, status: runtime.feishu.status() });
  } catch (error) {
    fail(res, 400, "feishu_poll_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/feishu/send", async (req, res) => {
  const text = String(req.body?.text ?? "").trim();
  const chatId = typeof req.body?.chatId === "string" ? req.body.chatId.trim() : undefined;
  const replyTo = typeof req.body?.replyToMessageId === "string" ? req.body.replyToMessageId.trim() : "";
  if (!text) {
    fail(res, 400, "bad_request", "需要 text");
    return;
  }
  try {
    if (replyTo) {
      const result = await runtime.feishu.replyToMessage(replyTo, text);
      res.json({ ok: true, messageId: result.messageId, replyTo });
      return;
    }
    const result = await runtime.feishu.sendText(chatId, text);
    res.json({ ok: true, ...result });
  } catch (error) {
    fail(res, 400, "feishu_send_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/search", (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q : "";
  const limit = intParam(req.query.limit, 15, 1, 30);
  res.json({ ok: true, results: searchAll(store, query, limit) });
});

app.get("/api/sources/health", (_req, res) => {
  res.json({ ok: true, sources: buildSourceHealth(store) });
});

app.post("/api/sources", (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  const type = String(req.body?.type ?? "rss");
  const connector = connectorById(type);
  if (!name || !connector) {
    res.status(400).json({ ok: false, error: "需要 name 和受支持的 connector 类型" });
    return;
  }
  const plugin = runtime.plugins.sourcePluginFor(type as SourceType);
  if (!plugin) {
    res.status(400).json({ ok: false, error: "没有插件提供这个来源类型" });
    return;
  }
  if (!runtime.plugins.enabled(plugin.id)) {
    res.status(409).json({ ok: false, error: `插件「${plugin.name}」还没启用，先在插件页打开` });
    return;
  }
  // Missing plugin credentials are surfaced on the plugin card; an inbound
  // webhook source can still be created and will explain the gap when used.

  if (isPushSourceType(type)) {
    const secret = String(req.body?.secret ?? "").trim() || createWebhookSecret();
    const source: Source = store.addSource({ name, type: type as SourceType, config: { secret } });
    res.json({ ok: true, source, endpoint: webhookEndpoint(source) });
    return;
  }

  if (type === "rss" || type === "calendar") {
    const url = String(req.body?.url ?? "").trim();
    if (!/^https?:\/\//i.test(url)) {
      res.status(400).json({ ok: false, error: `${type} source 需要 http(s) URL` });
      return;
    }
    try {
      assertPublicUrlSyntax(url);
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    const source: Source = store.addSource({
      name,
      type,
      config: { url, maxItems: type === "calendar" ? 10 : 4 },
    });
    runtime.wake([source.id]);
    res.json({ ok: true, source });
    return;
  }

  if (type === "arxiv") {
    const query = String(req.body?.query ?? "").trim() || "cat:cs.AI OR cat:cs.CL";
    const source: Source = store.addSource({
      name,
      type,
      config: { query, maxItems: Math.max(1, Math.min(20, Number(req.body?.maxItems) || 5)) },
    });
    runtime.wake([source.id]);
    res.json({ ok: true, source });
    return;
  }

  if (type === "wechat" || type === "alipay") {
    const dir = String(req.body?.path ?? "").trim();
    if (!dir) {
      res.status(400).json({ ok: false, error: `${type} source 需要本地目录 path（导出的聊天记录/账单）` });
      return;
    }
    const source: Source = store.addSource({ name, type, config: { path: dir } });
    runtime.wake([source.id]);
    res.json({ ok: true, source });
    return;
  }

  // Generic path for every other plugin-provided pollable source (GitHub, etc.).
  if (plugin.source) {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const built = buildPluginSourceConfig(plugin.source.sourceFields, body);
    if (!built.ok) {
      res.status(400).json({ ok: false, code: built.code, error: built.error });
      return;
    }
    const source: Source = store.addSource({
      name,
      type: type as SourceType,
      config: built.config as Source["config"],
    });
    runtime.wake([source.id]);
    res.json({ ok: true, source });
    return;
  }

  res.status(400).json({ ok: false, error: "不支持的 source 类型" });
});

app.post("/api/hooks/:sourceId", (req, res) => {
  const source = store.getSource(req.params.sourceId);
  if (!source || !isPushSourceType(source.type)) {
    res.status(404).json({ ok: false, error: "webhook source not found" });
    return;
  }
  // A disabled plugin stops accepting pushes too: hot-unplug must be complete.
  if (!runtime.plugins.sourceEnabled(source.type)) {
    res.status(409).json({ ok: false, error: "提供这个来源的插件已停用" });
    return;
  }

  const authorization = req.get("authorization") ?? "";
  const body = req.body ?? {};
  const queryToken = typeof req.query.token === "string" ? req.query.token : undefined;
  const bodyToken =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>).token ?? (body as Record<string, unknown>).header
      : undefined;
  const headerToken =
    typeof bodyToken === "object" && bodyToken !== null
      ? (bodyToken as Record<string, unknown>).token
      : bodyToken;
  const nonEmpty = (value: unknown): string | undefined => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  };
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7) : undefined;
  const provided =
    nonEmpty(req.get("x-alwayson-token")) ??
    nonEmpty(bearer) ??
    nonEmpty(queryToken) ??
    nonEmpty(headerToken);

  if (!verifyWebhookSecret(source.config.secret, provided)) {
    res.status(401).json({ ok: false, error: "invalid webhook token" });
    return;
  }

  if (typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).challenge === "string") {
    res.json({ challenge: (body as Record<string, unknown>).challenge });
    return;
  }

  const format: WebhookFormat =
    isPushSourceType(source.type) && source.type !== "webhook" ? (source.type as WebhookFormat) : "auto";
  if (
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    typeof (body as { encrypt?: unknown }).encrypt === "string" &&
    !(body as { schema?: unknown }).schema &&
    !(body as { header?: unknown }).header &&
    !(body as { event?: unknown }).event
  ) {
    res.status(400).json({
      ok: false,
      code: "encrypted_payload_unsupported",
      error: "暂不支持 Feishu 加密事件：请在飞书开放平台关闭 Encrypt Key（或改用明文事件）后再试。",
    });
    return;
  }
  const items = normalizeWebhookPayload(body, format);
  if (!items.length) {
    res.status(400).json({ ok: false, error: "no recognizable items in webhook payload" });
    return;
  }

  try {
    const result = runtime.ingestSourceItems(source.id, items);
    res.json({ ok: true, ...result, accepted: items.length });
  } catch (error) {
    res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/monitors", (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  const intent = String(req.body?.intent ?? "").trim();
  const sourceIds: string[] = Array.isArray(req.body?.sourceIds)
    ? [...new Set<string>((req.body.sourceIds as unknown[]).map((id) => String(id).trim()).filter(Boolean))]
    : [];
  if (!name || !intent || !sourceIds.length) {
    res.status(400).json({ ok: false, error: "需要 name / intent / sourceIds" });
    return;
  }
  const missing = sourceIds.filter((id) => !store.getSource(id));
  if (missing.length) {
    res.status(400).json({ ok: false, error: `unknown source: ${missing.join(", ")}` });
    return;
  }
  const tools = parseTools(req.body?.tools);
  if (!tools.ok) return fail(res, 400, "bad_tools", tools.error);
  const output = parseOutput(req.body?.output);
  if (!output.ok) return fail(res, 400, "bad_output", output.error);
  let group: string | undefined;
  if (typeof req.body?.group === "string") {
    const trimmedGroup = req.body.group.trim();
    if (trimmedGroup.length > 40) return fail(res, 400, "bad_group", "分组名最多 40 个字符");
    group = trimmedGroup;
  }
  let maxSummaryChars: number | undefined;
  if (req.body?.maxSummaryChars !== undefined && req.body.maxSummaryChars !== null && req.body.maxSummaryChars !== "") {
    const chars = Number(req.body.maxSummaryChars);
    if (!Number.isFinite(chars) || chars < 1 || chars > 4_000) {
      return fail(res, 400, "bad_limit", "摘要上限必须在 1-4000 字之间");
    }
    maxSummaryChars = Math.round(chars);
  }

  const monitor: Monitor = store.addMonitor({
    name,
    intent,
    sourceIds,
    volume: req.body?.volume,
    maxSummaryChars,
    tools: tools.tools,
    output: output.output,
    ...(group ? { group } : {}),
    originType: "manual",
  });
  try {
    appendHistoryJournal(store, {
      kind: "monitor_created",
      title: `手动创建关注任务「${monitor.name}」`,
      detail: monitor.intent.slice(0, 160),
      monitorId: monitor.id,
      provenanceTags: monitor.provenanceTags,
    });
  } catch {
    // non-fatal
  }
  if (monitor.enabled) runtime.wake(sourceIds);
  res.json({ ok: true, monitor });
});

app.post("/api/monitors/:id/clone", (req, res) => {
  try {
    const monitor = cloneMonitor(store, req.params.id);
    try {
      appendHistoryJournal(store, {
        kind: "monitor_created",
        title: `复制关注任务「${monitor.name}」`,
        detail: monitor.intent.slice(0, 160),
        chatSessionId: monitor.originChatSessionId,
        monitorId: monitor.id,
        provenanceTags: monitor.provenanceTags,
      });
    } catch {
      // non-fatal
    }
    runtime.wake(monitor.sourceIds);
    res.json({ ok: true, monitor });
  } catch (error) {
    fail(res, 400, "clone_failed", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/monitors/bulk-intent", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
  if (ids.length > 100) return fail(res, 400, "bad_request", "一次最多 100 个");
  if (!text) return fail(res, 400, "bad_request", "补充内容不能为空");
  if (text.length > 300) return fail(res, 400, "bad_request", "补充内容最多 300 字");
  const result = store.appendMonitorsIntent(ids, text);
  res.json({ ok: true, ...result });
});

app.post("/api/monitors/bulk-enabled", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
  if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
  if (ids.length > 100) return fail(res, 400, "bad_request", "一次最多 100 个");
  if (typeof req.body?.enabled !== "boolean") return fail(res, 400, "bad_request", "需要 enabled");
  const result = store.setMonitorsEnabled(ids, req.body.enabled);
  if (req.body.enabled) {
    const sourceIds = result.updated.flatMap((id) => store.getMonitor(id)?.sourceIds ?? []);
    runtime.wake([...new Set(sourceIds)]);
  }
  res.json({ ok: true, updated: result.updated.length, missing: result.missing });
});

app.get("/api/monitors/:id/history", (req, res) => {
  const monitor = store.getMonitor(req.params.id);
  if (!monitor) return fail(res, 404, "not_found", "关注任务不存在");
  res.json({ ok: true, history: store.listIntentHistory(monitor.id, 20) });
});

app.post("/api/monitors/:id/history/:entryId/restore", (req, res) => {
  const monitor = store.getMonitor(req.params.id);
  if (!monitor) return fail(res, 404, "not_found", "关注任务不存在");
  const entry = store.listIntentHistory(monitor.id, 50).find((item) => item.id === req.params.entryId);
  if (!entry) return fail(res, 404, "not_found", "历史版本不存在");
  const updated = store.updateMonitor(monitor.id, {
    intent: entry.intent,
    intentSource: "restore",
    clearPending: true,
    lastBatchAt: null,
  });
  if (updated?.enabled) runtime.wake(updated.sourceIds);
  res.json({ ok: true, monitor: updated });
});

app.get("/api/monitors/:id/config", (req, res) => {
  try {
    const bundle = buildMonitorBundle(store, req.params.id);
    const slug = bundle.monitor.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "monitor";
    res.setHeader("Content-Disposition", `attachment; filename="alwayson-${slug}.json"`);
    res.type("application/json; charset=utf-8").send(JSON.stringify(bundle, null, 2));
  } catch (error) {
    fail(res, 404, "not_found", error instanceof Error ? error.message : String(error));
  }
});

app.post("/api/monitors/import", (req, res) => {
  let raw = req.body;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return fail(res, 400, "bad_json", "配置不是有效的 JSON");
    }
  }
  try {
    const imported = importMonitorBundle(store, raw?.bundle ?? raw);
    try {
      appendHistoryJournal(store, {
        kind: "monitor_created",
        title: `导入关注任务「${imported.monitor.name}」`,
        detail: imported.monitor.intent.slice(0, 160),
        monitorId: imported.monitor.id,
        provenanceTags: imported.monitor.provenanceTags,
      });
    } catch {
      // non-fatal
    }
    for (const source of imported.sources) {
      if (!isPushSourceType(source.type)) runtime.wake([source.id]);
    }
    res.json({ ok: true, monitor: imported.monitor, sources: imported.sources.map((source) => source.id) });
  } catch (error) {
    fail(res, 400, "import_failed", error instanceof Error ? error.message : String(error));
  }
});

app.patch("/api/monitors/:id", (req, res) => {
  const monitor = store.getMonitor(req.params.id);
  if (!monitor) {
    res.status(404).json({ ok: false, error: "monitor not found" });
    return;
  }
  const patch: Parameters<Store["updateMonitor"]>[1] = {};

  if (typeof req.body?.name === "string") patch.name = req.body.name.trim() || monitor.name;
  if (typeof req.body?.intent === "string") patch.intent = req.body.intent.trim() || monitor.intent;
  if (typeof req.body?.enabled === "boolean") patch.enabled = req.body.enabled;
  if (typeof req.body?.group === "string") {
    const group = req.body.group.trim();
    if (group.length > 40) return fail(res, 400, "bad_group", "分组名最多 40 个字符");
    patch.group = group;
  }
  if (req.body?.tools !== undefined) {
    const tools = parseTools(req.body.tools);
    if (!tools.ok) return fail(res, 400, "bad_tools", tools.error);
    patch.tools = tools.tools ?? [];
  }
  if (req.body?.output !== undefined) {
    const output = parseOutput(req.body.output);
    if (!output.ok) return fail(res, 400, "bad_output", output.error);
    patch.output = output.output;
  }
  if (req.body?.volume !== undefined) patch.volume = req.body.volume;
  if (req.body?.maxSummaryChars !== undefined) {
    if (req.body.maxSummaryChars === null) {
      patch.maxSummaryChars = null;
    } else {
      const chars = Number(req.body.maxSummaryChars);
      if (!Number.isFinite(chars) || chars < 1 || chars > 4_000) {
        return fail(res, 400, "bad_limit", "摘要上限必须在 1-4000 字之间");
      }
      patch.maxSummaryChars = Math.round(chars);
    }
  }
  if (req.body?.sourceIds !== undefined) {
    if (!Array.isArray(req.body.sourceIds)) {
      res.status(400).json({ ok: false, error: "sourceIds 必须是非空数组" });
      return;
    }
    const ids: string[] = [
      ...new Set<string>((req.body.sourceIds as unknown[]).map((id) => String(id).trim()).filter(Boolean)),
    ];
    if (!ids.length) {
      res.status(400).json({ ok: false, error: "sourceIds 不能为空" });
      return;
    }
    const missing = ids.filter((id: string) => !store.getSource(id));
    if (missing.length) {
      res.status(400).json({ ok: false, error: `unknown source: ${missing.join(", ")}` });
      return;
    }
    patch.sourceIds = ids;
  }

  const intentChanged = patch.intent !== undefined && patch.intent !== monitor.intent;
  const sourcesChanged = patch.sourceIds !== undefined && JSON.stringify(patch.sourceIds) !== JSON.stringify(monitor.sourceIds);
  if (intentChanged || sourcesChanged) {
    patch.clearPending = true;
    patch.lastBatchAt = null;
  }

  const updated = store.updateMonitor(monitor.id, patch);
  if (updated?.enabled) runtime.wake(updated.sourceIds);
  res.json({ ok: true, monitor: updated });
});

// Full config replacement used by the JSON editor in the Monitors panel.
app.put("/api/monitors/:id", (req, res) => {
  const monitor = store.getMonitor(req.params.id);
  if (!monitor) {
    res.status(404).json({ ok: false, error: "monitor not found" });
    return;
  }

  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ ok: false, error: "config 必须是 JSON object" });
    return;
  }
  const config = body as Record<string, unknown>;
  const allowed = new Set(["id", "name", "enabled", "sourceIds", "intent", "createdAt", "volume", "tools", "output", "group", "schemaVersion", "maxSummaryChars"]);
  const unknown = Object.keys(config).filter((key) => !allowed.has(key));
  if (unknown.length) {
    res.status(400).json({ ok: false, error: `不支持的字段：${unknown.join(", ")}` });
    return;
  }
  if (config.id !== undefined && config.id !== monitor.id) {
    res.status(400).json({ ok: false, error: "id 不可修改" });
    return;
  }
  if (config.createdAt !== undefined && config.createdAt !== monitor.createdAt) {
    res.status(400).json({ ok: false, error: "createdAt 不可修改" });
    return;
  }

  const name = typeof config.name === "string" ? config.name.trim() : "";
  if (!name || name.length > 120) {
    res.status(400).json({ ok: false, error: "name 必须是 1-120 字符的字符串" });
    return;
  }
  const intent = typeof config.intent === "string" ? config.intent.trim() : "";
  if (!intent || intent.length > 4000) {
    res.status(400).json({ ok: false, error: "intent 必须是 1-4000 字符的字符串" });
    return;
  }
  if (typeof config.enabled !== "boolean") {
    res.status(400).json({ ok: false, error: "enabled 必须是 boolean" });
    return;
  }
  if (!Array.isArray(config.sourceIds) || config.sourceIds.length === 0) {
    res.status(400).json({ ok: false, error: "sourceIds 必须是非空数组" });
    return;
  }
  if (!config.sourceIds.every((id) => typeof id === "string" && Boolean(id.trim()))) {
    res.status(400).json({ ok: false, error: "sourceIds 必须全部是非空字符串" });
    return;
  }
  const sourceIds = (config.sourceIds as string[]).map((id) => id.trim());
  if (new Set(sourceIds).size !== sourceIds.length) {
    res.status(400).json({ ok: false, error: "sourceIds 不能重复" });
    return;
  }
  const missing = sourceIds.filter((id) => !store.getSource(id));
  if (missing.length) {
    res.status(400).json({ ok: false, error: `unknown source: ${missing.join(", ")}` });
    return;
  }

  const changed = intent !== monitor.intent || JSON.stringify(sourceIds) !== JSON.stringify(monitor.sourceIds);
  const tools = parseTools(config.tools);
  if (!tools.ok) return fail(res, 400, "bad_tools", tools.error);
  const output = parseOutput(config.output);
  if (!output.ok) return fail(res, 400, "bad_output", output.error);
  const group = typeof config.group === "string" ? config.group.trim() : "";
  if (group.length > 40) return fail(res, 400, "bad_group", "分组名最多 40 个字符");
  const maxSummaryChars =
    config.maxSummaryChars === undefined || config.maxSummaryChars === null
      ? null
      : Number(config.maxSummaryChars);
  if (maxSummaryChars !== null && (!Number.isFinite(maxSummaryChars) || maxSummaryChars < 1 || maxSummaryChars > 4_000)) {
    return fail(res, 400, "bad_limit", "摘要上限必须在 1-4000 字之间");
  }

  const updated = store.updateMonitor(monitor.id, {
    name,
    intent,
    enabled: config.enabled,
    sourceIds,
    volume: config.volume === undefined ? monitor.volume : config.volume,
    maxSummaryChars: maxSummaryChars === null ? null : Math.round(maxSummaryChars),
    tools: tools.tools ?? [],
    output: output.output ?? DEFAULT_MONITOR_OUTPUT,
    group,
    clearPending: changed,
    lastBatchAt: changed ? null : undefined,
  });
  if (updated?.enabled) runtime.wake(updated.sourceIds);
  res.json({ ok: true, monitor: updated });
});

app.delete("/api/monitors/:id", (req, res) => {
  const monitor = store.getMonitor(req.params.id);
  if (!monitor) {
    res.status(404).json({ ok: false, error: "monitor not found" });
    return;
  }
  for (const task of store.listTasks(10_000)) {
    if (task.monitorId !== monitor.id) continue;
    if (!["queued", "running", "waiting_user"].includes(task.status)) continue;
    runtime.cancelTask(task.id, "monitor_deleted");
  }
  store.removeMonitor(monitor.id);
  res.json({ ok: true });
});

app.get("/api/tasks/:id/related", (req, res) => {
  const task = store.getTask(req.params.id);
  if (!task) return fail(res, 404, "not_found", "任务不存在");
  res.json({ ok: true, related: findRelatedTasks(store, task, 5) });
});

app.post("/api/tasks/:id/bookmark", (req, res) => {
  const task = store.getTask(req.params.id);
  if (!task) return fail(res, 404, "not_found", "任务不存在");
  const value = typeof req.body?.value === "boolean" ? req.body.value : !task.bookmarked;
  const updated = store.setBookmarked(task.id, value);
  if (value && updated) {
    try {
      recordMemoryItem(store, {
        content: `用户收藏了高价值结果：《${task.title}》${task.summary ? ` — ${task.summary.replace(/\s+/g, " ").slice(0, 220)}` : ""}`,
        dimension: "interests",
        layer: "episodic",
        sourceKind: "bookmark",
        monitorId: task.monitorId,
        originChatSessionId: task.originChatSessionId,
        taskId: task.id,
        scheduleId: task.scheduleId,
        eventId: task.eventId,
        provenanceTags: [...(task.provenanceTags ?? []), "bookmark:saved"],
        salience: 0.78,
        confidence: 0.76,
      });
      appendHistoryJournal(store, {
        kind: "bookmark",
        title: `收藏结果：《${task.title}》`,
        detail: task.summary?.replace(/\s+/g, " ").slice(0, 140),
        chatSessionId: task.originChatSessionId,
        monitorId: task.monitorId,
        scheduleId: task.scheduleId,
        taskId: task.id,
        eventId: task.eventId,
        provenanceTags: [...(task.provenanceTags ?? []), "bookmark:saved"],
      });
    } catch {
      // non-fatal auxiliary signal
    }
  }
  res.json({ ok: true, task: updated });
});

app.post("/api/bookmarks/reorder", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
  if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
  if (ids.length > 500) return fail(res, 400, "bad_request", "一次最多 500 条");
  const missing = ids.filter((id: string) => !store.getTask(id));
  if (missing.length) return fail(res, 400, "not_found", `任务不存在：${missing.slice(0, 3).join(", ")}`);
  const updated = store.reorderBookmarks(ids);
  res.json({ ok: true, updated });
});

app.post("/api/tasks/:id/cancel", (req, res) => {  const task = store.getTask(req.params.id);
  if (!task) {
    res.status(404).json({ ok: false, error: "task not found" });
    return;
  }
  if (task.status === "done" || task.status === "cancelled" || task.status === "failed") {
    res.status(400).json({ ok: false, error: "task is already terminal" });
    return;
  }
  runtime.cancelTask(task.id);
  res.json({ ok: true, task: store.getTask(task.id) });
});

// ------------------------------------------------------- one-off and scheduled work

/** Queue one piece of work with its own instruction, without creating a Monitor. */
app.post("/api/tasks", (req, res) => {
  const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
  if (!instruction) return fail(res, 400, "bad_request", "需要 instruction");
  if (instruction.length > 4_000) return fail(res, 400, "bad_request", "instruction 最多 4000 字");
  const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  if (url && !/^https?:\/\//i.test(url)) {
    return fail(res, 400, "bad_url", "url 必须是 http:// 或 https:// 链接");
  }
  try {
    const task = store.createManualTask({
      instruction,
      url,
      title: typeof req.body?.title === "string" ? req.body.title : undefined,
      triggerKind: "manual",
    });
    try {
      appendHistoryJournal(store, {
        kind: "task_created",
        title: `手动创建一次性任务：${task.title}`,
        detail: instruction.slice(0, 160),
        taskId: task.id,
        provenanceTags: task.provenanceTags,
      });
    } catch {
      // non-fatal
    }
    runtime.wake();
    res.json({ ok: true, task });
  } catch (error) {
    fail(res, 400, "task_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/schedules", (_req, res) => {
  res.json({ ok: true, schedules: store.listSchedules() });
});

app.post("/api/schedules", (req, res) => {
  const instruction = typeof req.body?.instruction === "string" ? req.body.instruction : "";
  try {
    const schedule = store.addSchedule({
      instruction,
      timeOfDay: String(req.body?.timeOfDay ?? req.body?.time ?? ""),
      frequency: String(req.body?.frequency ?? "daily") as ScheduleFrequency,
      weekday:
        req.body?.weekday === undefined || req.body?.weekday === null || req.body?.weekday === ""
          ? undefined
          : Number(req.body.weekday),
      originType: "manual",
    });
    try {
      appendHistoryJournal(store, {
        kind: "schedule_created",
        title: `手动创建定时计划：${schedule.instruction.slice(0, 80)}`,
        detail: `${schedule.timeOfDay} (${schedule.frequency})`,
        scheduleId: schedule.id,
        provenanceTags: schedule.provenanceTags,
      });
    } catch {
      // non-fatal
    }
    res.json({ ok: true, schedule });
  } catch (error) {
    fail(res, 400, "schedule_failed", error instanceof Error ? error.message : String(error));
  }
});

app.patch("/api/schedules/:id", (req, res) => {
  if (typeof req.body?.enabled !== "boolean") return fail(res, 400, "bad_request", "需要 enabled");
  const schedule = store.setScheduleEnabled(req.params.id, req.body.enabled);
  if (!schedule) return fail(res, 404, "not_found", "没有这个计划");
  res.json({ ok: true, schedule });
});

app.delete("/api/schedules/:id", (req, res) => {
  if (!store.removeSchedule(req.params.id)) return fail(res, 404, "not_found", "没有这个计划");
  res.json({ ok: true });
});

/** Global pause, quiet hours and the daily spend ceiling. */
app.post("/api/controls", (req, res) => {
  const patch: Partial<AppSettings> = {};
  if (typeof req.body?.paused === "boolean") patch.paused = req.body.paused;
  if (typeof req.body?.quietStart === "string") {
    const raw = req.body.quietStart.trim();
    if (raw) {
      const parsed = parseTimeOfDay(raw);
      if (!parsed.ok) return fail(res, 400, "bad_quiet_hours", `quietStart ${parsed.error}`);
      patch.quietStart = parsed.value!;
    } else {
      patch.quietStart = "";
    }
  }
  if (typeof req.body?.quietEnd === "string") {
    const raw = req.body.quietEnd.trim();
    if (raw) {
      const parsed = parseTimeOfDay(raw);
      if (!parsed.ok) return fail(res, 400, "bad_quiet_hours", `quietEnd ${parsed.error}`);
      patch.quietEnd = parsed.value!;
    } else {
      patch.quietEnd = "";
    }
  }
  if (req.body?.dailyCostCapUsd !== undefined) {
    const cap = Number(req.body.dailyCostCapUsd);
    if (!Number.isFinite(cap) || cap < 0) return fail(res, 400, "bad_request", "dailyCostCapUsd 必须是非负数");
    // Rounding down used to turn tiny positive caps into 0 = "no ceiling".
    // Round up instead so a non-zero request always leaves a real ceiling.
    patch.dailyCostCapUsd = cap === 0 ? 0 : Math.ceil(cap * 100) / 100;
  }
  const settings = store.updateSettings(patch);
  if (patch.paused === false) runtime.wake();
  res.json({ ok: true, settings: publicSettings(), paused: settings.paused });
});

app.post("/api/tasks/:id/retry", (req, res) => {  const task: Task | undefined = store.getTask(req.params.id);
  if (!task) {
    res.status(404).json({ ok: false, error: "task not found" });
    return;
  }
  if (!["failed", "cancelled"].includes(task.status)) {
    res.status(400).json({ ok: false, error: "only failed/cancelled tasks can be retried" });
    return;
  }
  const updated = store.updateTask(task.id, {
    status: "queued",
    summary: undefined,
    error: undefined,
    cancelReason: undefined,
    startedAt: undefined,
    finishedAt: undefined,
    attempts: 0,
    leaseOwner: undefined,
    leaseExpiresAt: undefined,
  });
  if (task.sessionId) store.refreshSession(task.sessionId);
  runtime.wake();
  res.json({ ok: true, task: updated });
});

app.get("/api/chat/sessions", (_req, res) => {
  res.json({ ok: true, sessions: store.listChatSessions() });
});

app.post("/api/chat/sessions", (req, res) => {
  const title = typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 60) : "新对话";
  res.json({ ok: true, session: store.createChatSession(title) });
});

app.patch("/api/chat/sessions/:id", (req, res) => {
  let session = store.getChatSession(req.params.id);
  if (!session) return fail(res, 404, "session_not_found", "对话不存在");
  const hasPinned = typeof req.body?.pinned === "boolean";
  const hasTitle = typeof req.body?.title === "string";
  if (!hasPinned && !hasTitle) return fail(res, 400, "bad_request", "需要 pinned 或 title");
  if (hasTitle && !req.body.title.replace(/\s+/g, " ").trim()) {
    return fail(res, 400, "bad_title", "对话标题不能为空");
  }
  if (hasPinned) session = store.setChatSessionPinned(req.params.id, req.body.pinned) ?? session;
  if (hasTitle) session = store.renameChatSession(req.params.id, req.body.title) ?? session;
  res.json({ ok: true, session });
});

app.delete("/api/chat/sessions/:id", (req, res) => {
  store.deleteChatSession(req.params.id);
  if (store.listChatSessions().length === 0) store.createChatSession();
  res.json({ ok: true });
});

app.get("/api/chat/sessions/:id/messages", (req, res) => {
  if (!store.getChatSession(req.params.id)) return fail(res, 404, "session_not_found", "对话不存在");
  res.json({ ok: true, messages: store.listChat(200, req.params.id) });
});

app.post("/api/chat", async (req, res) => {
  const message = String(req.body?.message ?? "").trim();
  if (!message) {
    res.status(400).json({ ok: false, error: "message required" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let closed = false;
  const keepAlive = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, 15_000);
  const emit = (event: Record<string, unknown>) => {
    if (closed) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  res.on("close", () => {
    closed = true;
    clearInterval(keepAlive);
  });

  try {
    await runtime.chat(message, emit, typeof req.body?.sessionId === "string" ? req.body.sessionId : undefined);
  } catch (error) {
    emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    clearInterval(keepAlive);
    if (!closed) res.end();
  }
});

  return app;
}
