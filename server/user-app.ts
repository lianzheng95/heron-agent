import express from "express";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_MONITOR_OUTPUT, Store, nowIso } from "./store.js";
import { Runtime } from "./runtime.js";
import { VERSION } from "./version.js";
import { allProviders, discoverOllamaModels, getProvider, providerModels } from "./providers.js";
import { connectorById, isPushSourceType } from "./connectors.js";
import { BUILTIN_PLUGINS } from "./plugins/registry.js";
import { buildPluginSourceConfig } from "./plugins/source-config.js";
import { sanitizeShoppingProductUrl } from "./plugins/builtin/life/shopping-rush.js";
import { browseLocalDirectories, validateWorkspaceDir } from "./workspace.js";
import { resolveWorkspaceRoot } from "./fs-tools.js";
import { extractDocumentTextFromBuffer, saveUserResume } from "./resume.js";
import { registerAutomationRoutes } from "./routes/automations.js";
import { createWebhookSecret, normalizeWebhookPayload, verifyWebhookSecret, webhookBaseUrl, webhookEndpoint } from "./webhook.js";
import { queryEvents, routeEventsToMonitor } from "./events.js";
import { findRelatedTasks } from "./related.js";
import { buildExport, localDay } from "./export.js";
import { assertPublicUrlSyntax } from "./net.js";
import { isSensitiveField, redactSecrets, secretsFromConfig } from "./redact.js";
import { buildDigest } from "./digest.js";
import { archiveDir, exportDay, listArchives, pruneArchives } from "./archive.js";
import { pushDigestEvent } from "./digest-push.js";
import { buildWeeklyReport } from "./weekly.js";
import { pushWeeklyEvent } from "./weekly-push.js";
import { buildMonitorBundle, cloneMonitor, importMonitorBundle } from "./portable.js";
import { buildSourceHealth } from "./source-health.js";
import { searchAll } from "./search.js";
import { TEMPLATES, applyTemplate } from "./templates.js";
import {
  approveAllOutbox,
  approveOutbox,
  listNotifications,
  listOutbox,
  markNotificationsRead,
  outboxStats,
  rejectAllOutbox,
  rejectOutbox,
} from "./outbox.js";
import { recordMemoryItem } from "./memory-rsi.js";
import { emitActivityEvent, listActivities, recordActivity } from "./activity-journal.js";
import {
  appendHistoryJournal,
  ensureMemoryFiles,
  parseProfileEntries,
  readHistoryJournal,
  readProfile,
} from "./memory.js";
import { registerMemoryRoutes } from "./routes/memory.js";
import { registerFeishuOwnerRoutes } from "./routes/feishu-owner.js";
import { registerPluginOpsRoutes } from "./routes/plugins-ops.js";
import { registerChatTaskRoutes } from "./routes/chat-tasks.js";
import { registerWorkbenchRoutes } from "./routes/workbench.js";
import { manualBinding } from "./workbench/automation.js";
import { registerPetAndActivityRoutes } from "./routes/pet.js";
import { registerCheckpointRoutes } from "./routes/checkpoints.js";
import { registerOfficeRoutes, searchOffice } from "./apps/registry.js";
import { budgetFromEnv } from "./budget.js";
import { MAX_ATTEMPTS } from "./queue.js";
import { GATEWAY_TOOLS } from "./gateway.js";
import { renderMetrics } from "./metrics.js";
import { log } from "./logger.js";
import type { WebhookFormat } from "./webhook.js";
import type { EventStatus, Monitor, MonitorOutput, Source, SourceType } from "./types.js";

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

/**
 * Optional mirror URLs for an RSS source (comma / newline separated or an
 * array). Mirrors are tried only after the primary URL fails, and every entry
 * goes through the same public-URL guard as the primary address.
 */
function parseRssMirrors(input: unknown): { ok: true; mirrors?: string[] } | { ok: false; error: string } {
  if (input === undefined || input === null) return { ok: true };
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\n,，、]+/)
      : [];
  const mirrors: string[] = [];
  for (const entry of raw.slice(0, 5)) {
    const mirror = typeof entry === "string" ? entry.trim() : "";
    if (!mirror) continue;
    if (!/^https?:\/\//i.test(mirror)) return { ok: false, error: `镜像地址必须是 http(s)：${mirror}` };
    try {
      assertPublicUrlSyntax(mirror);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "镜像地址必须是公网可访问地址" };
    }
    mirrors.push(mirror.slice(0, 500));
  }
  return { ok: true, mirrors: mirrors.length ? mirrors : undefined };
}

function parseTools(input: unknown): { ok: true; tools?: string[] } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (!Array.isArray(input) || !input.every((item) => typeof item === "string")) {
    return { ok: false, error: "tools 必须是字符串数组" };
  }
  const validTools = new Set<string>([
    ...(GATEWAY_TOOLS as readonly string[]),
    ...runtime.plugins.all().flatMap((plugin) => (plugin.tools ?? []).map((tool) => tool.name)),
  ]);
  const unknown = input.filter((name) => !validTools.has(name));
  if (unknown.length) return { ok: false, error: `未知工具：${unknown.join(", ")}` };
  return { ok: true, tools: [...new Set(input as string[])] };
}

const PLUGIN_IM_CHANNELS = new Set(["dingtalk_app", "wecom_app"]);

function parseOutput(input: unknown): { ok: true; output?: MonitorOutput } | { ok: false; error: string } {
  if (input === undefined) return { ok: true };
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "output 必须是 object" };
  }
  const value = input as Record<string, unknown>;
  const allowed = new Set(["channel", "notify", "webhookUrl", "chatId", "target"]);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) return { ok: false, error: `output 不支持的字段：${unknown.join(", ")}` };
  const notify =
    value.notify === "approval"
      ? "approval"
      : value.notify === "always" || value.notify === undefined
        ? "always"
        : undefined;
  if (!notify) return { ok: false, error: "output.notify 必须是 always 或 approval" };

  if (value.channel === "feishu") {
    const chatId = typeof value.chatId === "string" ? value.chatId.trim() : "";
    if (!chatId) return { ok: false, error: "飞书通道需要 chatId（oc_...）；可以先用 /api/feishu/chats 查" };
    return { ok: true, output: { channel: "feishu", notify, chatId } };
  }

  if (typeof value.channel === "string" && PLUGIN_IM_CHANNELS.has(value.channel)) {
    const target = typeof value.target === "string" ? value.target.trim() : undefined;
    return {
      ok: true,
      output: {
        channel: value.channel as MonitorOutput["channel"],
        notify,
        ...(target ? { target } : {}),
      },
    };
  }

  const channel =
    value.channel === "webhook"
      ? "webhook"
      : value.channel === "local" || value.channel === undefined
        ? "local"
        : undefined;
  if (!channel) {
    return {
      ok: false,
      error: "output.channel 必须是 local、webhook、feishu、dingtalk_app 或 wecom_app",
    };
  }
  const webhookUrl = typeof value.webhookUrl === "string" ? value.webhookUrl.trim() : "";
  if (channel === "webhook") {
    if (!/^https?:\/\//i.test(webhookUrl)) return { ok: false, error: "webhook 通道需要 http(s) webhookUrl" };
    try {
      assertPublicUrlSyntax(webhookUrl);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "webhookUrl 必须为公网可访问地址" };
    }
    return { ok: true, output: { channel, notify, webhookUrl } };
  }
  return { ok: true, output: { channel: "local", notify } };
}

/**
 * `Number(req.query.x)` yields NaN for `?x=abc` and 0 for `?x=`, and NaN used to
 * reach SQL `LIMIT/OFFSET` and date math, turning a typo into a 500. Clamp instead.
 */
function intParam(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "" || typeof raw === "boolean") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Deep-redact secrets / system prompts from arbitrary API payloads (trace, source config). */
function stripSecretsDeep(value: unknown, knownSecrets: string[]): unknown {
  if (typeof value === "string") return redactSecrets(value, knownSecrets);
  if (Array.isArray(value)) return value.map((item) => stripSecretsDeep(item, knownSecrets));
  if (!value || typeof value !== "object") return value;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveField(key)) {
      output[key] = "[已隐藏]";
    } else {
      output[key] = stripSecretsDeep(entry, knownSecrets);
    }
  }
  return output;
}

function sanitizeSourceForApi(source: Source): Source {
  const clean = stripSecretsDeep(source.config, secretsFromConfig(store.config)) as Record<string, unknown>;
  // Source config secrets are dropped entirely (not just masked) so ordinary
  // list/bootstrap reads cannot recover them; the dedicated reveal endpoint is
  // the only way to obtain the full webhook URL.
  for (const key of Object.keys(clean)) {
    if (isSensitiveField(key)) delete clean[key];
  }
  return { ...source, config: clean as Source["config"] };
}

/** Webhook URLs embed the token; list APIs show a masked form only. */
function maskedWebhookEndpoint(source: Source): string {
  return webhookEndpoint(source).replace(/([?&]token=)[^&]+/i, "$1[已隐藏]");
}

/** API snapshot: sources keep their shape but drop embedded secrets. */
function sanitizedState() {
  const state = store.state;
  return {
    ...state,
    sources: state.sources.map((source) => sanitizeSourceForApi(source)),
  };
}

function publicSettings() {
  const settings = store.getSettings();
  const customProviders = settings.customProviders ?? store.config.customProviders ?? [];
  const ollamaBaseUrl = store.config.ollamaBaseUrl;
  const providerList = allProviders(customProviders, ollamaBaseUrl);
  const provider = getProvider(settings.provider, customProviders, ollamaBaseUrl);
  const lastSender = store.db.getMeta("feishu:last_sender");
  let recentSender: { openId?: string; name?: string; at?: string } | undefined;
  if (lastSender) {
    try {
      recentSender = JSON.parse(lastSender) as { openId?: string; name?: string; at?: string };
    } catch {
      recentSender = undefined;
    }
  }
  const defaultWorkspace = settings.defaultWorkspaceDir || store.defaultFilesDir();
  const apiConnections = (settings.apiConnections ?? []).map((connection) => {
    const info = getProvider(connection.provider, customProviders, ollamaBaseUrl);
    return {
      id: connection.id,
      name: connection.name,
      provider: connection.provider,
      providerLabel: info.label,
      model: connection.model,
      hasKey: store.hasApiKeyForConnection(connection.id),
      maskedKey: store.maskedApiKeyForConnection(connection.id),
      active: connection.id === settings.activeConnectionId,
    };
  });
  let profileHints: Array<{ dimension: string; text: string }> = [];
  let recentActivities: Array<{ kind: string; title: string; source?: string; url?: string; summary?: string }> = [];
  try {
    const knownSecrets = secretsFromConfig(store.config);
    profileHints = parseProfileEntries(readProfile(store))
      .slice(-12)
      .map((entry) => ({
        dimension: entry.dimension,
        text: String(stripSecretsDeep(entry.text, knownSecrets)).slice(0, 120),
      }));
    const structured = listActivities(store, { days: 7, limit: 8 }).map((entry) => ({
      kind: entry.kind,
      title: String(stripSecretsDeep(entry.title, knownSecrets)).slice(0, 120),
      source: entry.source,
      url: entry.url,
      summary: entry.summary ? String(stripSecretsDeep(entry.summary, knownSecrets)).slice(0, 140) : undefined,
    }));
    const journal = readHistoryJournal(store);
    const historyRows = journal.content
      .split(/\r?\n/)
      .map((line) => /^-\s+\d{2}:\d{2}:\d{2}\s+\(([^)]+)\)\s+(.+)$/.exec(line.trim()))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .slice(-6)
      .reverse()
      .map((m) => ({
        kind: m[1],
        title: String(stripSecretsDeep(m[2].replace(/\s*\[[^\]]+\]\s*$/, ""), knownSecrets)).slice(0, 120),
      }));
    const seenTitles = new Set<string>();
    for (const item of [...structured, ...historyRows]) {
      const key = `${item.kind}:${item.title}`;
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      recentActivities.push(item);
      if (recentActivities.length >= 10) break;
    }
  } catch {
    // non-fatal personalization signals
  }
  return {
    hasKey: store.hasApiKey(provider.id),
    provider: provider.id,
    providerLabel: provider.label,
    model: settings.model,
    apiConnections,
    activeConnectionId: settings.activeConnectionId ?? "",
    backgroundConnectionId: settings.backgroundConnectionId ?? "",
    backgroundProvider: settings.backgroundProvider ?? "",
    backgroundModel: settings.backgroundModel ?? "",
    ollamaBaseUrl: ollamaBaseUrl ?? "",
    customProviders,
    defaultWorkspace,
    recentWorkspaces: settings.recentWorkspaces ?? [],
    watchedDirs: settings.watchedDirs ?? [],
    localFilePerceptionEnabled: settings.localFilePerceptionEnabled !== false,
    sourceRepoPath: settings.sourceRepoPath ?? "",
    demoMode: settings.demoMode,
    models: providerModels(provider.id, customProviders),
    // Product rule: only external model APIs are user-selectable. Local runtimes
    // (Ollama) stay supported for legacy configs but are never advertised here.
    providers: providerList
      .filter((item) => item.id !== "ollama")
      .map((item) => ({
        id: item.id,
        label: item.label,
        models: item.models,
        baseUrl: item.baseUrl,
        keyless: Boolean(item.keyless),
        allowCustomModel: Boolean(item.allowCustomModel),
        isCustom: Boolean(item.isCustom),
        hasKey: store.hasApiKey(item.id),
      })),
    paused: settings.paused,
    quietStart: settings.quietStart,
    quietEnd: settings.quietEnd,
    dailyCostCapUsd: settings.dailyCostCapUsd,
    briefingDailyEnabled: Boolean(settings.briefingDailyEnabled),
    briefingDailyTime: settings.briefingDailyTime || "09:00",
    briefingWeeklyEnabled: Boolean(settings.briefingWeeklyEnabled),
    briefingWeeklyDay: typeof settings.briefingWeeklyDay === "number" ? settings.briefingWeeklyDay : 1,
    briefingWeeklyTime: settings.briefingWeeklyTime || "09:00",
    feishu: runtime.feishu.status(),
    pendingVerify: runtime.feishu.pendingVerification() ?? null,
    owner: store.owner ?? {},
    account: store.account,
    recentSender,
    profileProbe: runtime.profileProbeStatus(),
    profileHints,
    pluginAccess:Object.fromEntries(runtime.plugins.all().map(p=>[p.id,runtime.plugins.availability(p.id)])),
    recentActivities,
  };
}

app.get("/api/bootstrap", (_req, res) => {
  res.json({
    state: sanitizedState(),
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

/**
 * Control-plane Server-Sent Events stream (`GET /api/stream`).
 * Pushes fine-grained invalidations and notification alerts so Web & Electron
 * clients stay live without 2.5s full-state polling.
 */
app.get("/api/stream", (_req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let closed = false;
  const writeEvent = (payload: unknown) => {
    if (closed) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  writeEvent({
    id: 0,
    type: "connected",
    at: nowIso(),
    data: { version: VERSION, unreadNotifications: listNotifications(store, 1).unreadCount },
  });

  const unsubscribe = runtime.events.subscribe((event) => {
    writeEvent(event);
  });

  const heartbeat = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, 20_000);
  heartbeat.unref?.();

  res.on("close", () => {
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  });
});

app.get("/api/notifications", (req, res) => {
  const limit = intParam(req.query.limit, 30, 1, 100);
  res.json({ ok: true, ...listNotifications(store, limit) });
});

app.post("/api/notifications/read", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : undefined;
  const marked = markNotificationsRead(store, ids);
  res.json({ ok: true, marked, ...listNotifications(store, 30) });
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
      error: row.error ? redactSecrets(row.error, secretsFromConfig(store.config)) : undefined,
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
  const tracesDir = path.resolve(store.systemDir, "traces");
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
    // Debug traces contain the exact system prompt, tool arguments and results.
    // The local UI only needs the shape for troubleshooting; strip secrets and
    // verbatim prompts before they cross the HTTP boundary (defence in depth
    // against a prompt-injected web_fetch reading localhost API responses).
    res.json({ ok: true, trace: stripSecretsDeep(trace, secretsFromConfig(store.config)) });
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
    const result = store.backupTo(path.join(store.systemDir, "backups"));
    store.pruneBackups(path.join(store.systemDir, "backups"), Number(process.env.BACKUP_KEEP || 7));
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

app.post("/api/digest/push", async (req, res) => {
  const date = typeof req.body?.date === "string" && req.body.date.trim() ? req.body.date.trim() : undefined;
  try {
    await runtime.ensureFreshActivities();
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
    const result = applyTemplate(store, req.params.id, req.body?.workbenchId === undefined
      ? undefined : { workbenchId: req.body.workbenchId, plugins: runtime.plugins });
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
    const pollableIds = result.sources
      .filter((s) => !isPushSourceType(s.type))
      .map((s) => s.id);
    if (pollableIds.length) runtime.wake(pollableIds);
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "automation",
        source: "任务模板",
        title: `应用模板创建任务「${result.monitor.name}」`,
        summary: result.monitor.intent.replace(/\s+/g, " ").slice(0, 160),
        targetRef: `monitor:${result.monitor.id}`,
        url: `#/automation/${encodeURIComponent(result.monitor.id)}`,
        dedupeKey: `tpl_apply:${result.monitor.id}`,
        metadata: { actor: "user", templateId: req.params.id, monitorId: result.monitor.id },
      }),
    );
    res.json({
      ok: true,
      monitor: result.monitor,
      sourceId: result.source.id,
      sourceIds: result.sources.map((s) => s.id),
    });
  } catch (error) {
    fail(res, 400, "template_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/weekly", async (req, res) => {
  await runtime.ensureFreshActivities();
  const weeksAgo = Number.isFinite(Number(req.query.weeks)) ? Math.max(0, Math.min(52, Number(req.query.weeks))) : 1;
  const monitorId =
    typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
  const report = buildWeeklyReport(store, new Date(), weeksAgo, { monitorId });
  if (req.query.format === "md") {
    res.setHeader("Content-Disposition", `attachment; filename="heron-weekly-${report.start}.md"`);
    res.type("text/markdown; charset=utf-8").send(report.markdown);
    return;
  }
  res.json({ ok: true, report });
});

app.post("/api/weekly/push", async (_req, res) => {
  try {
    await runtime.ensureFreshActivities();
    res.json({ ok: true, ...pushWeeklyEvent(store) });
  } catch (error) {
    fail(res, 400, "weekly_push_failed", error instanceof Error ? error.message : String(error));
  }
});

app.get("/api/digest", async (req, res) => {
  const date = typeof req.query.date === "string" && req.query.date.trim() ? req.query.date.trim() : undefined;
  const monitorId =
    typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
  try {
    await runtime.ensureFreshActivities();
    const digest = buildDigest(store, { date, monitorId });
    if (req.query.format === "md") {
      res.setHeader("Content-Disposition", `attachment; filename="heron-digest-${digest.date}.md"`);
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
  const scheduleId = typeof req.query.scheduleId === "string" && req.query.scheduleId.trim() ? req.query.scheduleId.trim() : undefined;
  if (monitorId && !store.getMonitor(monitorId)) return fail(res, 404, "not_found", "关注任务不存在");
  if (scheduleId && !store.getSchedule(scheduleId)) return fail(res, 404, "not_found", "定时任务不存在");
  const days = intParam(req.query.days, 30, 1, 365);
  const bookmarkedOnly = String(req.query.bookmarked ?? "") === "1";
  const result = buildExport(store, { monitorId, scheduleId, days, bookmarkedOnly });
  const stamp = result.dateStamp;
  if (format === "json") {
    res.setHeader("Content-Disposition", `attachment; filename="heron-${stamp}${bookmarkedOnly ? "-saved" : ""}.json"`);
    res.type("application/json; charset=utf-8").send(result.json);
    return;
  }
  res.setHeader("Content-Disposition", `attachment; filename="heron-${stamp}${bookmarkedOnly ? "-saved" : ""}.md"`);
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
        emitActivityEvent(
          runtime.events,
          recordActivity(store, {
            kind: "automation",
            source: "收件箱分拣",
            title: `手动分派 ${result.created} 条收件箱信息至「${monitor.name}」`,
            targetRef: `monitor:${monitorId}`,
            url: `#/automation/${encodeURIComponent(monitorId)}`,
            dedupeKey: `inbox_route:${monitorId}:${Math.floor(Date.now() / 10_000)}`,
            metadata: { actor: "user", monitorId, count: result.created },
          }),
        );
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

app.post("/api/outbox/approve-all", (_req, res) => {
  const count = approveAllOutbox(store);
  if (count > 0) runtime.wake();
  log.info("outbox_approved_all", { count });
  res.json({ ok: true, count, stats: outboxStats(store) });
});

app.post("/api/outbox/reject-all", (_req, res) => {
  const count = rejectAllOutbox(store);
  log.info("outbox_rejected_all", { count });
  res.json({ ok: true, count, stats: outboxStats(store) });
});

app.post("/api/outbox/:id/approve", (req, res) => {
  const updated = approveOutbox(store, req.params.id);
  if (!updated) return fail(res, 409, "not_pending", "该消息不在待审批状态");
  runtime.wake();
  log.info("outbox_approved", { id: updated.id });
  emitActivityEvent(
    runtime.events,
    recordActivity(store, {
      kind: "automation",
      source: "通知审批",
      title: `审批放行外发消息《${updated.title}》`,
      targetRef: `outbox:${updated.id}`,
      url: "#/inbox",
      dedupeKey: `outbox_approve:${updated.id}`,
      metadata: { actor: "user", outboxId: updated.id },
    }),
  );
  res.json({ ok: true, message: updated });
});

app.post("/api/outbox/:id/reject", (req, res) => {
  const updated = rejectOutbox(store, req.params.id);
  if (!updated) return fail(res, 409, "not_pending", "该消息不在待审批状态");
  log.info("outbox_rejected", { id: updated.id });
  res.json({ ok: true, message: updated });
});

registerMemoryRoutes(app, {
  store,
  fail,
  intParam,
  onActivity: (act) => emitActivityEvent(runtime.events, act),
});

app.post("/api/settings", (req, res) => {
  const body = req.body ?? {};
  const customProviders = Array.isArray(body.customProviders)
    ? body.customProviders
        .filter((item: any) => item && typeof item.id === "string" && typeof item.baseUrl === "string")
        .map((item: any) => ({
          id: String(item.id).trim().replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40),
          label: String(item.label ?? item.id).trim().slice(0, 60),
          baseUrl: String(item.baseUrl).trim(),
          models: Array.isArray(item.models)
            ? item.models.map((m: unknown) => String(m).trim()).filter(Boolean)
            : String(item.models ?? "")
                .split(",")
                .map((m) => m.trim())
                .filter(Boolean),
          requiresKey: item.requiresKey !== false,
        }))
    : undefined;
  const activeCustom = customProviders ?? store.config.customProviders ?? [];
  const providerInfo = body.provider
    ? getProvider(String(body.provider), activeCustom, store.config.ollamaBaseUrl)
    : getProvider(store.getSettings().provider, activeCustom, store.config.ollamaBaseUrl);

  if (
    body.model &&
    !providerInfo.allowCustomModel &&
    !providerModels(providerInfo.id, activeCustom).includes(String(body.model))
  ) {
    res.status(400).json({ ok: false, error: "unsupported model for provider" });
    return;
  }

  const rawDefaultWorkspace =
    typeof body.defaultWorkspaceDir === "string"
      ? body.defaultWorkspaceDir
      : typeof body.defaultWorkspace === "string"
        ? body.defaultWorkspace
        : undefined;
  let defaultWorkspaceDir: string | undefined;
  if (typeof rawDefaultWorkspace === "string") {
    if (rawDefaultWorkspace.trim() === "") {
      defaultWorkspaceDir = "";
    } else {
      const check = validateWorkspaceDir(rawDefaultWorkspace, true);
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      defaultWorkspaceDir = check.path;
    }
  }

  runtime.updateSettings({
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
    clearKey: Boolean(body.clearKey),
    keyProvider: typeof body.keyProvider === "string" ? body.keyProvider : undefined,
    provider: providerInfo.id,
    model: typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined,
    activeConnectionId:
      typeof body.activeConnectionId === "string" && body.activeConnectionId.trim()
        ? body.activeConnectionId.trim()
        : undefined,
    backgroundConnectionId:
      typeof body.backgroundConnectionId === "string" ? body.backgroundConnectionId.trim() : undefined,
    backgroundProvider: typeof body.backgroundProvider === "string" ? body.backgroundProvider.trim() : undefined,
    backgroundModel: typeof body.backgroundModel === "string" ? body.backgroundModel.trim() : undefined,
    customProviders,
    ollamaBaseUrl: typeof body.ollamaBaseUrl === "string" ? body.ollamaBaseUrl.trim() : undefined,
    defaultWorkspaceDir,
    watchedDirs: Array.isArray(body.watchedDirs)
      ? body.watchedDirs
          .map((d: unknown) => String(d).trim())
          .filter((d: string) => {
            if (!d) return false;
            const chk = validateWorkspaceDir(d, false);
            return chk.ok;
          })
      : undefined,
    localFilePerceptionEnabled:
      typeof body.localFilePerceptionEnabled === "boolean" ? body.localFilePerceptionEnabled : undefined,
    sourceRepoPath: typeof body.sourceRepoPath === "string" ? body.sourceRepoPath.trim() : undefined,
    demoMode: typeof body.demoMode === "boolean" ? body.demoMode : undefined,
    briefingDailyEnabled:
      typeof body.briefingDailyEnabled === "boolean" ? body.briefingDailyEnabled : undefined,
    briefingDailyTime:
      typeof body.briefingDailyTime === "string" && /^\d{1,2}:\d{2}$/.test(body.briefingDailyTime.trim())
        ? body.briefingDailyTime.trim()
        : undefined,
    briefingWeeklyEnabled:
      typeof body.briefingWeeklyEnabled === "boolean" ? body.briefingWeeklyEnabled : undefined,
    briefingWeeklyDay:
      body.briefingWeeklyDay !== undefined && Number.isFinite(Number(body.briefingWeeklyDay))
        ? Math.max(0, Math.min(6, Math.round(Number(body.briefingWeeklyDay))))
        : undefined,
    briefingWeeklyTime:
      typeof body.briefingWeeklyTime === "string" && /^\d{1,2}:\d{2}$/.test(body.briefingWeeklyTime.trim())
        ? body.briefingWeeklyTime.trim()
        : undefined,
  });
  res.json({ ok: true, settings: publicSettings() });
});

app.get("/api/providers/ollama/models", async (req, res) => {
  const rawUrl = typeof req.query.baseUrl === "string" ? req.query.baseUrl : store.config.ollamaBaseUrl;
  const result = await discoverOllamaModels(rawUrl);
  res.json(result);
});

// ---------------------------------------------------------------- API connections
// Multiple registered endpoints with one active choice. Activating only writes
// settings; the next chat turn re-reads them, so mid-conversation switches apply
// to the next model call without disturbing an in-flight reply.

app.post("/api/settings/connections", (req, res) => {
  const body = req.body ?? {};
  const provider = typeof body.provider === "string" ? body.provider.trim() : "";
  if (!provider) return fail(res, 400, "bad_provider", "需要选择服务商");
  if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
    return fail(res, 400, "bad_key", "API Key 必须是字符串");
  }
  try {
    runtime.saveApiConnection({
      ...(typeof body.id === "string" && body.id.trim() ? { id: body.id.trim().slice(0, 80) } : {}),
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      provider,
      ...(typeof body.model === "string" ? { model: body.model } : {}),
      ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
      ...(body.clearKey === true ? { clearKey: true } : {}),
      ...(typeof body.makeActive === "boolean" ? { makeActive: body.makeActive } : {}),
    });
    res.json({ ok: true, settings: publicSettings() });
  } catch (err) {
    fail(res, 400, "bad_connection", err instanceof Error ? err.message : String(err));
  }
});

app.post("/api/settings/connections/:id/activate", (req, res) => {
  try {
    runtime.activateApiConnection(req.params.id);
    log.info("api_connection_activated", { id: req.params.id });
    res.json({ ok: true, settings: publicSettings() });
  } catch (err) {
    fail(res, 404, "connection_not_found", err instanceof Error ? err.message : String(err));
  }
});

app.delete("/api/settings/connections/:id", (req, res) => {
  try {
    runtime.deleteApiConnection(req.params.id);
    res.json({ ok: true, settings: publicSettings() });
  } catch (err) {
    fail(res, 404, "connection_not_found", err instanceof Error ? err.message : String(err));
  }
});

app.get("/api/workspaces", (req, res) => {
  const settings = store.getSettings();
  const defaultWorkspace = settings.defaultWorkspaceDir || store.defaultFilesDir();
  const rawDir = typeof req.query.dir === "string" ? req.query.dir : undefined;
  const browse = browseLocalDirectories(rawDir, store.defaultFilesDir());
  res.json({
    ok: true,
    defaultWorkspace,
    recentWorkspaces: settings.recentWorkspaces ?? [],
    browse,
  });
});

app.post("/api/workspaces/validate", (req, res) => {
  const rawPath = req.body?.path;
  const createIfMissing = Boolean(req.body?.createIfMissing);
  const check = validateWorkspaceDir(rawPath, createIfMissing);
  if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
  const recentWorkspaces = store.rememberWorkspace(check.path);
  emitActivityEvent(
    runtime.events,
    recordActivity(store, {
      kind: "workspace_fs",
      source: "工作区管理",
      title: `绑定本地工作区「${path.basename(check.path)}」`,
      summary: `添加或切换本地工作目录：${check.path}`,
      targetRef: `workspace:bind:${check.path}`,
      dedupeKey: `workspace:bind:${check.path}`,
      coalesceWindowMs: 15 * 60_000,
    }),
  );
  res.json({
    ok: true,
    workspace: check,
    recentWorkspaces,
  });
});

app.post("/api/workspaces/upload", (req, res) => {
  const rawName = typeof req.body?.filename === "string" ? path.basename(req.body.filename).trim() : "";
  const base64 = typeof req.body?.base64 === "string" ? req.body.base64.trim() : "";
  if (!rawName || /[<>:"/\\|?*\x00-\x1F]/.test(rawName)) {
    return fail(res, 400, "bad_filename", "文件名不合法");
  }
  const ext = path.extname(rawName).toLowerCase();
  const allowedExts = new Set([".pdf", ".docx", ".md", ".markdown", ".txt", ".csv", ".tsv", ".json"]);
  if (!allowedExts.has(ext)) {
    return fail(res, 400, "unsupported_type", `仅支持上传 ${[...allowedExts].join(", ")} 文件`);
  }
  if (!base64) return fail(res, 400, "empty_file", "文件内容为空");
  const buf = Buffer.from(base64, "base64");
  if (!buf.length || buf.length > 10 * 1024 * 1024) {
    return fail(res, 413, "file_too_large", "上传文件大小需在 1B ~ 10MB 之间");
  }

  let targetDir = resolveWorkspaceRoot(store);
  if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
    const check = validateWorkspaceDir(req.body.workspaceDir, true);
    if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
    targetDir = check.path;
    store.rememberWorkspace(targetDir);
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, rawName);
  fs.writeFileSync(targetPath, buf);

  let resumeHeadline: string | undefined;
  // A user's explicit choice wins over filename discovery, including false.
  const looksLikeResume = req.body?.saveAsResume === true ||
    (req.body?.saveAsResume === undefined && /(简历|resume|\bcv\b|求职)/i.test(rawName));
  if (looksLikeResume) {
    try {
      const extracted = extractDocumentTextFromBuffer(buf, ext);
      if (extracted.trim().length >= 20) {
        const saved = saveUserResume(store, extracted, {
          sourceLabel: `对话上传简历 ${rawName}`,
        });
        resumeHeadline = saved.headline;
      }
    } catch {
      // keep file upload successful even if PDF is image-only
    }
  }

  emitActivityEvent(
    runtime.events,
    recordActivity(store, {
      kind: resumeHeadline ? "memory" : "workspace_fs",
      source: resumeHeadline ? "求职简历档案" : "对话附件上传",
      title: resumeHeadline ? `上传并解析简历《${rawName}》` : `上传文件《${rawName}》`,
      summary: resumeHeadline
        ? `已提取并更新求职简历档案：${resumeHeadline}`
        : `已将《${rawName}》（${buf.length} 字节）保存至工作区「${path.basename(targetDir)}」。`,
      targetRef: `upload:${targetPath}`,
      dedupeKey: `upload:${targetPath}`,
      coalesceWindowMs: 10 * 60_000,
    }),
  );

  res.json({
    ok: true,
    filename: rawName,
    relativePath: rawName,
    bytes: buf.length,
    workspaceDir: targetDir,
    resumeParsed: Boolean(resumeHeadline),
    resumeHeadline,
  });
});

registerPluginOpsRoutes(app, { store, runtime, fail, publicSettings });
registerFeishuOwnerRoutes(app, { store, runtime, fail, publicSettings });
// Office suite (online docs / sheets / slides): its own extensible app layer.
registerOfficeRoutes(app, {
  store,
  fail,
  onActivity: (entry, meta) => emitActivityEvent(runtime.events, { created: meta.created, updated: meta.updated, entry }),
});

app.get("/api/search", (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q : "";
  const limit = intParam(req.query.limit, 15, 1, 30);
  // v0.27.0: the global search also covers the office suite (docs/sheets/slides).
  // `results.office` is always an array here; the legacy tasks/events/messages
  // fields are untouched and office failures degrade to an empty block.
  const results = searchAll(store, query, limit, {
    office: (officeQuery, officeLimit) => searchOffice(store, officeQuery, officeLimit),
    officeLimit: 8,
  });
  res.json({ ok: true, results: { ...results, office: results.office ?? [] } });
});

app.get("/api/sources/health", (_req, res) => {
  res.json({ ok: true, sources: buildSourceHealth(store) });
});

app.get("/api/sources", (_req, res) => {
  const healthMap = new Map(buildSourceHealth(store).map((h) => [h.id, h]));
  const sources = store
    .listSources()
    .filter((s) => s.type !== "manual")
    .map((s) => ({
      ...sanitizeSourceForApi(s),
      endpoint: isPushSourceType(s.type) ? maskedWebhookEndpoint(s) : undefined,
      healthSummary: healthMap.get(s.id),
    }));
  res.json({ ok: true, sources });
});

/**
 * Explicit reveal for the owner UI: returns the full inbound webhook URL for a
 * push source. Kept as POST + local-only Host so list/bootstrap GETs never carry
 * the token, while the Plugins page can still copy a working endpoint.
 */
app.post("/api/sources/:id/webhook-endpoint", (req, res) => {
  const source = store.getSource(req.params.id);
  if (!source || source.type === "manual" || !isPushSourceType(source.type)) {
    return fail(res, 404, "source_not_found", "入站 webhook 来源不存在");
  }
  res.json({ ok: true, endpoint: webhookEndpoint(source) });
});

app.patch("/api/sources/:id", (req, res) => {
  const current = store.getSource(req.params.id);
  if (!current || current.type === "manual") {
    return fail(res, 404, "source_not_found", "信息源不存在");
  }
  const body = req.body ?? {};
  const name = typeof body.name === "string" ? body.name.trim() : undefined;
  let configPatch: Record<string, unknown> | undefined;
  const shoppingPlatform = current.type === "jd" || current.type === "taobao" ? current.type : null;
  if (body.config && typeof body.config === "object" && !Array.isArray(body.config)) {
    configPatch = { ...(body.config as Record<string, unknown>) };
    if (typeof configPatch.url === "string" && configPatch.url.trim()) {
      try {
        assertPublicUrlSyntax(configPatch.url.trim());
      } catch (error) {
        return fail(res, 400, "bad_url", error instanceof Error ? error.message : "URL 必须是公网可访问地址");
      }
      if (shoppingPlatform && configPatch.productUrl === undefined) {
        configPatch.productUrl = sanitizeShoppingProductUrl(shoppingPlatform, configPatch.url.trim());
        delete configPatch.url;
      }
    }
    if (typeof configPatch.productUrl === "string" && configPatch.productUrl.trim()) {
      try {
        assertPublicUrlSyntax(configPatch.productUrl.trim());
      } catch (error) {
        return fail(res, 400, "bad_url", error instanceof Error ? error.message : "单品链接必须是公网可访问地址");
      }
      configPatch.productUrl = shoppingPlatform
        ? sanitizeShoppingProductUrl(shoppingPlatform, configPatch.productUrl.trim())
        : configPatch.productUrl.trim();
    }
  } else if (
    typeof body.url === "string" ||
    typeof body.productUrl === "string" ||
    typeof body.query === "string" ||
    typeof body.keyword === "string" ||
    typeof body.path === "string"
  ) {
    configPatch = {};
    if (typeof body.productUrl === "string") {
      if (body.productUrl.trim()) {
        try {
          assertPublicUrlSyntax(body.productUrl.trim());
        } catch (error) {
          return fail(res, 400, "bad_url", error instanceof Error ? error.message : "单品链接必须是公网可访问地址");
        }
      }
      configPatch.productUrl = shoppingPlatform
        ? sanitizeShoppingProductUrl(shoppingPlatform, body.productUrl.trim())
        : body.productUrl.trim();
    }
    if (typeof body.url === "string") {
      if (body.url.trim()) {
        try {
          assertPublicUrlSyntax(body.url.trim());
        } catch (error) {
          return fail(res, 400, "bad_url", error instanceof Error ? error.message : "URL 必须是公网可访问地址");
        }
      }
      if (shoppingPlatform && configPatch.productUrl === undefined) {
        configPatch.productUrl = sanitizeShoppingProductUrl(shoppingPlatform, body.url.trim());
      } else {
        configPatch.url = body.url.trim();
      }
    }
    if (typeof body.query === "string") configPatch.query = body.query.trim();
    if (typeof body.keyword === "string") configPatch.keyword = body.keyword.trim();
    if (typeof body.path === "string") configPatch.path = body.path.trim();
    if (body.maxItems !== undefined) configPatch.maxItems = Math.max(1, Math.min(30, Number(body.maxItems) || 5));
  }
  if (current.type === "rss") {
    const rawMirrors = configPatch && "mirrors" in configPatch ? configPatch.mirrors : body.mirrors;
    if (rawMirrors !== undefined) {
      const parsed = parseRssMirrors(rawMirrors);
      if (!parsed.ok) return fail(res, 400, "bad_mirrors", parsed.error);
      // An explicit empty value clears the mirrors (JSON.stringify drops undefined).
      configPatch = { ...(configPatch ?? {}), mirrors: parsed.mirrors };
    }
  }
  const updated = store.updateSource(current.id, {
    name,
    config: configPatch,
    resetSeen: Boolean(body.resetSeen),
  });
  if (updated) {
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "信息源管理",
        title: `更新信息源「${updated.name}」`,
        summary: `类型：${updated.type}`,
        targetRef: `source:${updated.id}`,
        url: "#/plugins",
        dedupeKey: `source_edit:${updated.id}`,
        coalesceWindowMs: 15 * 60_000,
        metadata: { actor: "user", sourceId: updated.id, sourceType: updated.type },
      }),
    );
  }
  if (updated && !isPushSourceType(updated.type)) runtime.wake([updated.id]);
  res.json({
    ok: true,
    source: updated,
    endpoint: updated && isPushSourceType(updated.type) ? webhookEndpoint(updated) : undefined,
  });
});

app.delete("/api/sources/:id", (req, res) => {
  const existing = store.getSource(req.params.id);
  const result = store.removeSource(req.params.id);
  if (!result.removed) return fail(res, 404, "source_not_found", "信息源不存在或不可删除");
  emitActivityEvent(
    runtime.events,
    recordActivity(store, {
      kind: "plugin",
      source: "信息源管理",
      title: `移除信息源「${existing?.name ?? req.params.id}」`,
      targetRef: `source:${req.params.id}`,
      url: "#/plugins",
      dedupeKey: `source_del:${req.params.id}:${Math.floor(Date.now() / 5_000)}`,
      metadata: { actor: "user", sourceId: req.params.id },
    }),
  );
  res.json({ ok: true, ...result });
});

app.post("/api/sources/:id/poll", async (req, res) => {
  const source = store.getSource(req.params.id);
  if (!source || source.type === "manual") return fail(res, 404, "source_not_found", "信息源不存在");
  if (isPushSourceType(source.type)) return fail(res, 400, "push_source", "推送型信息源由外部 Webhook 触发，无需轮询");
  try {
    const stats = await runtime.pollSourceNow(source.id);
    res.json({ ok: true, sourceId: source.id, fetched: stats.fetched, newEvents: stats.newEvents });
  } catch (error) {
    fail(res, 400, "poll_failed", error instanceof Error ? error.message : String(error));
  }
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
    const parsedMirrors = parseRssMirrors(req.body?.mirrors);
    if (!parsedMirrors.ok) {
      res.status(400).json({ ok: false, error: parsedMirrors.error });
      return;
    }
    const source: Source = store.addSource({
      name,
      type,
      config: {
        url,
        maxItems: type === "calendar" ? 10 : 4,
        ...(type === "rss" && parsedMirrors.mirrors ? { mirrors: parsedMirrors.mirrors } : {}),
      },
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

  let workspaceDir: string | undefined;
  if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
    const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
    if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
    workspaceDir = check.path;
    store.rememberWorkspace(workspaceDir);
  }

  let binding:ReturnType<typeof manualBinding>;
  try{
    binding=manualBinding(store,runtime.plugins,req.body?.workbenchId,{workspaceDir,sourceIds,intent,tools:req.body?.tools,output:req.body?.output});
  }catch(error){
    return fail(res,400,"bad_workbench",error instanceof Error?error.message:"无法绑定工作台");
  }
  const monitor: Monitor = store.addMonitor({
    ...binding,
    name,
    intent,
    sourceIds,
    volume: req.body?.volume,
    maxSummaryChars,
    tools: tools.tools,
    output: output.output,
    ...(group ? { group } : {}),
    ...(workspaceDir ? { workspaceDir } : {}),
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
  emitActivityEvent(
    runtime.events,
    recordActivity(store, {
      kind: "automation",
      source: "持续盯盘",
      title: `创建盯盘任务「${monitor.name}」`,
      summary: monitor.intent.replace(/\s+/g, " ").slice(0, 160),
      targetRef: `monitor:${monitor.id}`,
      url: `#/automation/${encodeURIComponent(monitor.id)}`,
      dedupeKey: `auto_create:${monitor.id}`,
      metadata: { actor: "user", kind: "monitor", id: monitor.id },
    }),
  );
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
    res.setHeader("Content-Disposition", `attachment; filename="heron-${slug}.json"`);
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
  if (req.body?.workspaceDir !== undefined) {
    if (req.body.workspaceDir === null || req.body.workspaceDir === "") {
      patch.workspaceDir = null;
    } else if (typeof req.body.workspaceDir === "string") {
      const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      patch.workspaceDir = check.path;
      store.rememberWorkspace(check.path);
    }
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
  if (updated) {
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "automation",
        source: "持续盯盘",
        title:
          typeof req.body?.enabled === "boolean" && Object.keys(req.body ?? {}).length === 1
            ? `${updated.enabled ? "启动" : "暂停"}盯盘任务「${updated.name}」`
            : `更新盯盘任务「${updated.name}」`,
        summary: updated.intent.replace(/\s+/g, " ").slice(0, 140),
        targetRef: `monitor:${updated.id}`,
        url: `#/automation/${encodeURIComponent(updated.id)}`,
        dedupeKey: `auto_edit:${updated.id}`,
        coalesceWindowMs: 15 * 60_000,
        metadata: { actor: "user", kind: "monitor", id: updated.id, enabled: updated.enabled },
      }),
    );
  }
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
  emitActivityEvent(
    runtime.events,
    recordActivity(store, {
      kind: "automation",
      source: "持续盯盘",
      title: `删除盯盘任务「${monitor.name}」`,
      targetRef: `monitor:${monitor.id}`,
      url: "#/tasks",
      dedupeKey: `auto_delete:${monitor.id}:${Math.floor(Date.now() / 5_000)}`,
      metadata: { actor: "user", kind: "monitor", id: monitor.id },
    }),
  );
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
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "bookmark",
          source: "结果收藏",
          title: `收藏任务结果《${task.title}》`,
          summary: task.summary?.replace(/\s+/g, " ").slice(0, 160),
          targetRef: `task:${task.id}`,
          url: "#/saved",
          dedupeKey: `task_bookmark:${task.id}`,
          metadata: { actor: "user", taskId: task.id, monitorId: task.monitorId },
        }),
      );
    } catch {
      // non-fatal auxiliary signal
    }
  }
  res.json({ ok: true, task: updated });
});

registerAutomationRoutes(app, { store, runtime, fail, parseTools, parseOutput });
registerChatTaskRoutes(app, { store, runtime, fail, publicSettings });
registerWorkbenchRoutes(app, { store, runtime, fail });
registerPetAndActivityRoutes(app, { store, runtime, fail });
registerCheckpointRoutes(app, { store, fail });

  return app;
}
