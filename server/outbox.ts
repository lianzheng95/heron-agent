import fs from "node:fs";
import path from "node:path";
import { nowIso, uid } from "./clock.js";
import { safePostJson } from "./net.js";
import { DEFAULT_MONITOR_OUTPUT } from "./store.js";
import type { Store } from "./store.js";
import type { MonitorOutput, OutboxRecord, Task } from "./types.js";
import { USER_AGENT } from "./version.js";

function parseEnvMs(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || raw.trim() === "") return Math.max(min, fallback);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return Math.max(min, fallback);
  return Math.max(min, Math.floor(parsed));
}

/** Messages produced close together for the same Monitor are folded into one. */
export const AGGREGATE_WINDOW_MS = parseEnvMs(process.env.OUTBOX_AGGREGATE_MS, 90_000, 0);
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60_000;
const WEBHOOK_TIMEOUT_MS = 10_000;
/** Keep aggregated drafts safely under Feishu's 4,000-character message limit. */
const MAX_AGGREGATED_BODY_CHARS = 3_600;
/**
 * A row is claimed by stamping `next_attempt_at` as a short lease while its
 * status is `sending`. If the process dies mid-delivery the stamp expires and
 * the message returns to the queue instead of being lost forever.
 */
const STALE_SEND_MS = parseEnvMs(process.env.OUTBOX_SEND_LEASE_MS, 120_000, 30_000);

export interface OutboxMessage {
  channel: string;
  target?: string;
  /** Reply in the thread of this message instead of posting a new one. */
  replyTo?: string;
  title: string;
  body: string;
}

export interface Notifier {
  send(message: OutboxMessage): void | Promise<void>;
}

/** Local channel: append-only log next to the database, mirroring the in-app list. */
export function createLocalFileNotifier(dir: string): Notifier {
  const file = path.join(dir, "outbox.log");
  return {
    send(message) {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify({ at: nowIso(), ...message })}\n`, "utf8");
    },
  };
}

export function createMemoryNotifier(): Notifier & { messages: OutboxMessage[] } {
  const messages: OutboxMessage[] = [];
  return {
    messages,
    send(message) {
      messages.push(message);
    },
  };
}

export interface NotifierOptions {
  dir: string;
  fetchImpl?: typeof fetch;
  /**
   * Feishu delivery. Injected by the runtime because the app credentials and
   * the token cache live in the Feishu service, not in the notifier.
   */
  feishu?: (chatId: string, text: string, options?: { replyTo?: string }) => Promise<void>;
  /** Generic IM plugin delivery (dingtalk_app, wecom_app, or dynamic plugins). */
  pluginChannel?: (channel: string, message: OutboxMessage) => Promise<void>;
  /** Fired whenever a message is delivered (e.g. for SSE & Electron native notification bell). */
  onDelivered?: (message: OutboxMessage) => void;
}

const PLUGIN_DELIVERY_CHANNELS = new Set(["dingtalk_app", "wecom_app"]);

/**
 * Delivery dispatcher: `local` writes the in-app log, `webhook` POSTs the
 * message to the URL configured on the Monitor (Slack-style incoming
 * webhooks), `feishu` sends it through the configured app into a chat, and
 * IM channel plugins dispatch through `pluginChannel`.
 * Failures bubble up so the outbox retries.
 */
export function createNotifier(options: NotifierOptions): Notifier {
  const local = createLocalFileNotifier(options.dir);
  const doFetch = options.fetchImpl;
  return {
    async send(message) {
      if (message.channel === "feishu") {
        if (!message.target) throw new Error("feishu channel without a chat id");
        if (!options.feishu) throw new Error("飞书通道不可用：还没有配置飞书应用");
        await options.feishu(message.target, `${message.title}\n${message.body}`, {
          ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        });
        options.onDelivered?.(message);
        return;
      }
      if (PLUGIN_DELIVERY_CHANNELS.has(message.channel) || message.channel.startsWith("custom_")) {
        if (!options.pluginChannel) throw new Error(`插件投递通道 ${message.channel} 不可用`);
        await options.pluginChannel(message.channel, message);
        options.onDelivered?.(message);
        return;
      }
      if (message.channel !== "webhook") {
        local.send(message);
        options.onDelivered?.(message);
        return;
      }
      if (!message.target) throw new Error("webhook channel without a target URL");
      const payload = {
        text: `${message.title}\n${message.body}`,
        title: message.title,
        body: message.body,
      };
      if (doFetch) {
        // Injected transport (tests): the caller owns the trust boundary.
        const response = await doFetch(message.target, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": USER_AGENT },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`webhook HTTP ${response.status}`);
        options.onDelivered?.(message);
        return;
      }
      // Real deliveries go through the SSRF guard, hop by hop.
      await safePostJson(message.target, payload);
      options.onDelivered?.(message);
    },
  };
}

interface OutboxRow {
  id: string;
  task_id: string | null;
  monitor_id: string | null;
  channel: string;
  target: string | null;
  reply_to: string | null;
  title: string;
  body: string;
  status: string;
  requires_approval: number;
  approved_at: string | null;
  attempts: number;
  error: string | null;
  next_attempt_at: string | null;
  created_at: string;
  sent_at: string | null;
  read_at: string | null;
}

function outboxFromRow(row: OutboxRow): OutboxRecord {
  return {
    id: row.id,
    taskId: row.task_id ?? undefined,
    monitorId: row.monitor_id ?? undefined,
    channel: row.channel,
    target: row.target ?? undefined,
    replyTo: row.reply_to ?? undefined,
    title: row.title,
    body: row.body,
    status: row.status as OutboxRecord["status"],
    requiresApproval: Boolean(row.requires_approval),
    approvedAt: row.approved_at ?? undefined,
    attempts: row.attempts ?? 0,
    error: row.error ?? undefined,
    createdAt: row.created_at,
    sentAt: row.sent_at ?? undefined,
    nextAttemptAt: row.next_attempt_at ?? undefined,
    readAt: row.read_at ?? undefined,
  };
}

/**
 * Send a message *now*, without waiting for the task to finish.
 *
 * Background runs used to be able to talk to the user only through the final
 * result. A run that notices something time-sensitive mid-way ("this source is
 * returning 500s") had no way to say so. This writes a draft that the next
 * drain delivers; it never bypasses approval or the aggregation window.
 */
export function notifyNow(
  store: Store,
  input: {
    title: string;
    body: string;
    taskId?: string;
    monitorId?: string;
    channel?: string;
    target?: string;
    replyTo?: string;
    requiresApproval?: boolean;
  },
  now = new Date(),
): OutboxRecord {
  const record: OutboxRecord = {
    id: uid("out"),
    taskId: input.taskId,
    monitorId: input.monitorId,
    channel: input.channel ?? "local",
    target: input.target,
    replyTo: input.replyTo,
    title: input.title.slice(0, 120),
    body: input.body.slice(0, 4_000),
    status: input.requiresApproval ? "pending_approval" : "draft",
    requiresApproval: Boolean(input.requiresApproval),
    attempts: 0,
    createdAt: now.toISOString(),
  };
  return store.db.transaction(() => insertMessage(store, record, "notice"));
}

function linkTask(store: Store, message: OutboxRecord, kind: "result" | "notice") {
  if (message.taskId) store.db.run(
    "INSERT OR IGNORE INTO outbox_task_links (outbox_id,task_id,kind) VALUES (?,?,?)",
    message.id, message.taskId, kind,
  );
  return message;
}

function insertMessage(store: Store, record: OutboxRecord, kind: "result" | "notice") {
  store.db.run(
    `INSERT INTO outbox (id, task_id, monitor_id, channel, target, reply_to, title, body, status, requires_approval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    record.id,
    record.taskId ?? null,
    record.monitorId ?? null,
    record.channel,
    record.target ?? null,
    record.replyTo ?? null,
    record.title,
    record.body,
    record.status,
    record.requiresApproval ? 1 : 0,
    record.createdAt,
  );
  return linkTask(store, record, kind);
}

export function sameDestination(a:MonitorOutput,b:MonitorOutput){
  return a.channel===b.channel&&a.webhookUrl===b.webhookUrl&&a.chatId===b.chatId&&a.target===b.target;
}

type ResultOptions={ now?: Date; windowMs?: number; startedOutput?:MonitorOutput };

/**
 * Record a finished task in the outbox. This is the seam where "the agent
 * produced something" becomes "the user is told about it", with pacing,
 * approval and retry in one place.
 */
export function recordTaskResult(
  store: Store,
  task: Task,
  options: ResultOptions = {},
): OutboxRecord | undefined {
  if (task.status !== "done" || !task.summary) return undefined;
  return store.db.transaction(() => enqueueResult(store, task, options));
}

function enqueueResult(store: Store, task: Task, options: ResultOptions) {
  const now = options.now ?? new Date();
  const windowMs = options.windowMs ?? AGGREGATE_WINDOW_MS;
  const monitor = task.monitorId ? store.getMonitor(task.monitorId) : undefined;
  const schedule = task.scheduleId ? store.getSchedule(task.scheduleId) : undefined;
  const current = monitor?.output ?? schedule?.output ?? DEFAULT_MONITOR_OUTPUT;
  // Re-read under the outbox transaction. The new destination applies to
  // future runs; hold a changed external route for local review only.
  const changed=options.startedOutput&&current.channel!=="local"&&!sameDestination(options.startedOutput,current);
  const output:MonitorOutput=changed?{channel:"local",notify:"approval"}:current;
  const title = monitor ? monitor.name : schedule?.name ? schedule.name : "任务结果";
  const line = (changed?"执行期间收件目标有变，本次结果仅留在本地待审。\n":"")+`- ${task.title}：${task.summary}`;
  const windowStart = new Date(now.getTime() - windowMs).toISOString();
  const requiresApproval = output.notify === "approval"||options.startedOutput?.notify==="approval";
  // The same Monitor/Schedule output row carries a URL, chatId, or IM target.
  const target =
    output.channel === "feishu"
      ? output.chatId
      : output.channel === "webhook"
        ? output.webhookUrl
        : output.target;
  // A Feishu task that came from a message can answer in that message's thread
  // instead of posting a loose message into the group.
  const replyTo = output.channel === "feishu" && /^om_/.test(task.externalId) ? task.externalId : undefined;

  const existing = task.monitorId && !requiresApproval
    ? store.db.get<OutboxRow>(
        `SELECT * FROM outbox
          WHERE monitor_id = ? AND status = 'draft' AND approved_at IS NULL AND attempts = 0
            AND EXISTS (SELECT 1 FROM outbox_task_links l WHERE l.outbox_id = outbox.id AND l.kind = 'result')
            AND channel = ? AND IFNULL(target, '') = ?
            AND IFNULL(reply_to, '') = ?
            AND created_at >= ?
          ORDER BY created_at DESC LIMIT 1`,
        task.monitorId,
        output.channel,
        target ?? "",
        replyTo ?? "",
        windowStart,
      )
    : undefined;

  if (existing && existing.body.length + 1 + line.length <= MAX_AGGREGATED_BODY_CHARS) {
    store.db.run(
      "UPDATE outbox SET body = ?, task_id = ? WHERE id = ?",
      `${existing.body}\n${line}`,
      task.id,
      existing.id,
    );
    const updated = store.db.get<OutboxRow>("SELECT * FROM outbox WHERE id = ?", existing.id)!;
    return linkTask(store, outboxFromRow(updated), "result");
  }

  const record: OutboxRecord = {
    id: uid("out"),
    taskId: task.id,
    monitorId: task.monitorId,
    channel: output.channel,
    target,
    replyTo,
    title,
    body: line,
    status: requiresApproval ? "pending_approval" : "draft",
    requiresApproval,
    attempts: 0,
    createdAt: now.toISOString(),
  };
  return insertMessage(store, record, "result");
}

/** Approve a parked message: it becomes sendable on the next drain. */
export function approveOutbox(store: Store, id: string, now = new Date()): OutboxRecord | undefined {
  const row = store.db.get<OutboxRow>("SELECT * FROM outbox WHERE id = ?", id);
  if (!row || row.status !== "pending_approval") return undefined;
  store.db.run(
    "UPDATE outbox SET status = 'draft', approved_at = ? WHERE id = ?",
    now.toISOString(),
    id,
  );
  return outboxFromRow(store.db.get<OutboxRow>("SELECT * FROM outbox WHERE id = ?", id)!);
}

/** Approve all currently parked messages in one atomic statement. */
export function approveAllOutbox(store: Store, now = new Date()): number {
  const result = store.db.run(
    "UPDATE outbox SET status = 'draft', approved_at = ? WHERE status = 'pending_approval'",
    now.toISOString(),
  );
  return result.changes;
}

export function rejectOutbox(store: Store, id: string): OutboxRecord | undefined {
  const row = store.db.get<OutboxRow>("SELECT * FROM outbox WHERE id = ?", id);
  if (!row || row.status !== "pending_approval") return undefined;
  store.db.run("UPDATE outbox SET status = 'rejected' WHERE id = ?", id);
  return outboxFromRow(store.db.get<OutboxRow>("SELECT * FROM outbox WHERE id = ?", id)!);
}

/** Reject all currently parked messages in one atomic statement. */
export function rejectAllOutbox(store: Store): number {
  const result = store.db.run("UPDATE outbox SET status = 'rejected' WHERE status = 'pending_approval'");
  return result.changes;
}

/**
 * A crash during delivery used to leave the row in `sending` forever: not
 * picked up by the drain query, not retried, not failed — the one message the
 * agent existed to produce simply vanished. Boot (and every drain) reclaims
 * rows whose send lease expired.
 */
export function recoverStaleSending(store: Store, now = new Date()): number {
  const result = store.db.run(
    `UPDATE outbox
        SET status = 'draft',
            error = COALESCE(error, 'delivery interrupted; retrying'),
            next_attempt_at = ?
      WHERE status = 'sending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`,
    now.toISOString(),
    now.toISOString(),
  );
  return result.changes;
}

/** Flush drafts that have finished aggregating (and are due for a retry). */
export async function drainOutbox(
  store: Store,
  notifier: Notifier,
  options: { now?: Date; windowMs?: number } = {},
): Promise<{ sent: number; failed: number }> {
  const now = options.now ?? new Date();
  const windowMs = options.windowMs ?? AGGREGATE_WINDOW_MS;
  const cutoff = new Date(now.getTime() - windowMs).toISOString();
  recoverStaleSending(store, now);
  const rows = store.db.all<OutboxRow>(
    `SELECT * FROM outbox
      WHERE status = 'draft'
        AND (created_at <= ? OR approved_at IS NOT NULL)
        AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY created_at ASC LIMIT 20`,
    cutoff,
    now.toISOString(),
  );

  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const claim = store.db.run(
      // Another result can join a digest while the previous row is in flight.
      // Leave changed drafts for the next drain, never send the stale body.
      "UPDATE outbox SET status = 'sending', next_attempt_at = ? WHERE id = ? AND status = 'draft' AND body = ? AND attempts = ?",
      new Date(now.getTime() + STALE_SEND_MS).toISOString(),
      row.id,
      row.body,
      row.attempts,
    );
    if (claim.changes !== 1) continue;
    try {
      await notifier.send({
        channel: row.channel,
        target: row.target ?? undefined,
        replyTo: row.reply_to ?? undefined,
        title: row.title,
        body: row.body,
      });
      store.db.run(
        "UPDATE outbox SET status = 'sent', sent_at = ?, error = NULL, next_attempt_at = NULL WHERE id = ?",
        nowIso(now),
        row.id,
      );
      sent += 1;
    } catch (error) {
      const attempts = (row.attempts ?? 0) + 1;
      const message = error instanceof Error ? error.message : String(error);
      if (attempts >= MAX_ATTEMPTS) {
        store.db.run(
          "UPDATE outbox SET status = 'failed', attempts = ?, error = ?, next_attempt_at = NULL WHERE id = ?",
          attempts,
          message,
          row.id,
        );
        failed += 1;
      } else {
        store.db.run(
          "UPDATE outbox SET status = 'draft', attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?",
          attempts,
          message,
          new Date(now.getTime() + RETRY_DELAY_MS).toISOString(),
          row.id,
        );
      }
    }
  }
  return { sent, failed };
}

export function listOutbox(store: Store, limit = 20, status?: OutboxRecord["status"]): OutboxRecord[] {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(200, Math.max(1, Math.floor(limit))) : 20;
  const rows = status
    ? store.db.all<OutboxRow>(
        "SELECT * FROM outbox WHERE status = ? ORDER BY created_at DESC LIMIT ?",
        status,
        safeLimit,
      )
    : store.db.all<OutboxRow>("SELECT * FROM outbox ORDER BY created_at DESC LIMIT ?", safeLimit);
  return rows.map(outboxFromRow);
}

export function outboxStats(store: Store): { draft: number; pendingApproval: number; sentLastHour: number; unread: number } {
  const anHourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  return {
    draft: store.db.count("outbox", "status IN ('draft', 'sending')"),
    pendingApproval: store.db.count("outbox", "status = 'pending_approval'"),
    sentLastHour: store.db.count("outbox", "status = 'sent' AND sent_at >= ?", anHourAgo),
    unread: store.db.count("outbox", "read_at IS NULL AND status IN ('sent', 'pending_approval', 'failed')"),
  };
}

export function listNotifications(store: Store, limit = 30): {
  items: OutboxRecord[];
  unreadCount: number;
  pendingApprovalCount: number;
} {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = store.db.all<OutboxRow>(
    "SELECT * FROM outbox WHERE status IN ('sent', 'pending_approval', 'failed', 'draft') ORDER BY created_at DESC LIMIT ?",
    safeLimit,
  );
  return {
    items: rows.map(outboxFromRow),
    unreadCount: store.db.count("outbox", "read_at IS NULL AND status IN ('sent', 'pending_approval', 'failed')"),
    pendingApprovalCount: store.db.count("outbox", "status = 'pending_approval'"),
  };
}

export function markNotificationsRead(store: Store, ids?: string[]): number {
  const at = nowIso();
  if (ids?.length) {
    let changed = 0;
    store.db.transaction(() => {
      for (const id of ids) {
        changed += store.db.run("UPDATE outbox SET read_at = COALESCE(read_at, ?) WHERE id = ?", at, id).changes;
      }
    });
    return changed;
  }
  return store.db.run("UPDATE outbox SET read_at = ? WHERE read_at IS NULL", at).changes;
}
