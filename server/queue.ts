import { nowIso, uid } from "./clock.js";
import type { Store, TaskRow } from "./store.js";
import type { RunRecord, Task, WorkerResult } from "./types.js";

function parseEnvInt(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || raw.trim() === "") return Math.max(min, fallback);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return Math.max(min, fallback);
  return Math.max(min, Math.floor(parsed));
}

export const DEFAULT_LEASE_MS = parseEnvInt(process.env.LEASE_TTL_MS, 180_000, 10_000);
export const MAX_ATTEMPTS = parseEnvInt(process.env.TASK_MAX_ATTEMPTS, 3, 1);

function leaseIso(now: Date, leaseMs: number): string {
  return new Date(now.getTime() + leaseMs).toISOString();
}

/**
 * Crash recovery. A `running` task whose lease expired belonged to a process
 * that died (or to a machine that slept); it goes back to the queue, and only
 * after repeated failures becomes terminal. This is the piece that stops an
 * always-on app from accumulating zombie tasks.
 */
export function reconcileTasks(
  store: Store,
  now = new Date(),
  maxAttempts = MAX_ATTEMPTS,
  options: {
    alive?: (row: TaskRow) => boolean;
    /**
     * Boot recovery: no worker survives a process restart (the data-dir lock
     * guarantees a single Heron process), so a `running` row left by the
     * previous process is orphaned even if its lease has not expired yet.
     * Without this, work interrupted by an app upgrade sat idle for up to one
     * lease TTL after the new version started.
     */
    ignoreLease?: boolean;
  } = {},
): { requeued: number; failed: number } {
  const stale = options.ignoreLease
    ? store.db.all<TaskRow>("SELECT * FROM tasks WHERE status = 'running'")
    : store.db.all<TaskRow>(
        "SELECT * FROM tasks WHERE status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)",
        now.toISOString(),
      );
  let requeued = 0;
  let failed = 0;
  for (const row of stale) {
    // A laptop that slept, or an event loop blocked long enough to miss a
    // heartbeat, must not make us requeue work whose child is still running:
    // that would analyse the same item twice and send the notification twice.
    if (options.alive?.(row)) {
      store.db.run(
        "UPDATE tasks SET lease_expires_at = ? WHERE id = ? AND status = 'running'",
        leaseIso(now, DEFAULT_LEASE_MS),
        row.id,
      );
      continue;
    }
    const attempts = row.attempts ?? 0;
    if (attempts >= maxAttempts) {
      store.db.run(
        "UPDATE tasks SET status = 'failed', error = ?, lease_owner = NULL, lease_expires_at = NULL, finished_at = ? WHERE id = ?",
        `lease expired after ${attempts} attempt(s)`,
        now.toISOString(),
        row.id,
      );
      if (row.session_id) store.refreshSession(row.session_id);
      failed += 1;
      continue;
    }
    store.db.run(
      "UPDATE tasks SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, started_at = NULL, run_id = NULL WHERE id = ?",
      row.id,
    );
    if (row.session_id) store.refreshSession(row.session_id);
    requeued += 1;
  }
  return { requeued, failed };
}

/**
 * Clean shutdown (app quit, restart for an upgrade): hand a task this process
 * was running back to the queue and refund the attempt it consumed. The
 * interruption is ours, not the task's, so it must not push the task towards
 * MAX_ATTEMPTS. Its checkpoint stays `interrupted`, so the next attempt resumes
 * from the last completed step instead of starting over.
 */
export function requeueForShutdown(store: Store, taskId: string, owner: string): boolean {
  const result = store.db.run(
    `UPDATE tasks
        SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, started_at = NULL, run_id = NULL,
            attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END
      WHERE id = ? AND status = 'running' AND lease_owner = ?`,
    taskId,
    owner,
  );
  return result.changes === 1;
}

/**
 * Claim the next runnable Task Item with an atomic lease. A Monitor may only
 * have one running task at a time: five items arriving together should become
 * a readable sequence, not five simultaneous notifications.
 */
export function claimNextTask(
  store: Store,
  owner: string,
  options: { now?: Date; leaseMs?: number; perMonitorLimit?: number; initializing?: ReadonlySet<string> } = {},
): Task | undefined {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const perMonitorLimit = options.perMonitorLimit ?? 1;
  const initializing = options.initializing?.size ? JSON.stringify([...options.initializing]) : undefined;

  // Filtering in SQL (instead of `continue`-ing past ineligible rows inside a
  // LIMIT window) is what stops one monitor's backlog from starving every
  // other monitor: a runnable task at row 51 used to be invisible forever.
  const queued = store.db.all<TaskRow>(
    `SELECT t.* FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
      WHERE t.status = 'queued'
        AND (t.monitor_id IS NULL OR m.enabled = 1)
        ${initializing ? "AND NOT EXISTS (SELECT 1 FROM json_each(?) a WHERE a.value = t.monitor_id OR a.value = t.schedule_id)" : ""}
        AND (t.monitor_id IS NULL OR (
              SELECT COUNT(*) FROM tasks r
               WHERE r.monitor_id = t.monitor_id AND r.status = 'running'
            ) < ?)
      ORDER BY t.priority DESC, t.created_at ASC
      LIMIT 50`,
    ...(initializing ? [initializing] : []), perMonitorLimit,
  );

  for (const row of queued) {
    const runId = uid("run");
    const claimed = store.db.run(
      `UPDATE tasks
          SET status = 'running', lease_owner = ?, lease_expires_at = ?, started_at = ?, run_id = ?,
              attempts = attempts + 1
        WHERE id = ? AND status = 'queued'`,
      owner,
      leaseIso(now, leaseMs),
      now.toISOString(),
      runId,
      row.id,
    );
    if (claimed.changes !== 1) continue;
    return store.getTask(row.id);
  }
  return undefined;
}

/** Parent-side heartbeat: the child process itself never touches the database. */
export function extendLease(store: Store, taskId: string, owner: string, leaseMs = DEFAULT_LEASE_MS): boolean {
  const result = store.db.run(
    "UPDATE tasks SET lease_expires_at = ? WHERE id = ? AND lease_owner = ? AND status = 'running'",
    leaseIso(new Date(), leaseMs),
    taskId,
    owner,
  );
  return result.changes === 1;
}

export function completeTask(
  store: Store,
  taskId: string,
  result: WorkerResult,
  now = new Date(),
): Task | undefined {
  // Never let a late-arriving worker outcome resurrect a task the user already cancelled.
  const current = store.getTask(taskId);
  if (!current) return undefined;
  if (current.status === "cancelled") return current;
  const patch: Partial<Task> = {
    leaseOwner: undefined,
    leaseExpiresAt: undefined,
    finishedAt: now.toISOString(),
    demo: result.demo,
  };
  if (result.status === "done" && result.summary) {
    patch.status = "done";
    patch.summary = result.summary;
    patch.error = result.error;
  } else if (result.status === "cancelled") {
    patch.status = "cancelled";
    patch.cancelReason = result.reason ?? "not_relevant";
  } else {
    patch.status = "failed";
    patch.error = result.error ?? "unknown worker error";
  }
  const updated = store.updateTask(taskId, patch);
  if (updated?.sessionId) store.refreshSession(updated.sessionId);
  return updated;
}

export function startRun(
  store: Store,
  task: Task,
  input: { provider?: string; model?: string; now?: Date },
): RunRecord {
  const run: RunRecord = {
    id: task.runId ?? uid("run"),
    taskId: task.id,
    status: "started",
    provider: input.provider,
    model: input.model,
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    startedAt: nowIso(input.now),
  };
  store.db.run(
    `INSERT OR REPLACE INTO runs
      (id, task_id, status, provider, model, steps, input_tokens, output_tokens, cost_usd, started_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
    run.id,
    run.taskId,
    run.status,
    run.provider ?? null,
    run.model ?? null,
    run.startedAt,
  );
  return run;
}

export function finishRun(
  store: Store,
  runId: string,
  patch: {
    status: RunRecord["status"];
    steps?: number;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    error?: string;
    tracePath?: string;
  },
): void {
  store.db.run(
    `UPDATE runs
        SET status = ?, steps = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?, error = ?, trace_path = ?, ended_at = ?
      WHERE id = ?`,
    patch.status,
    patch.steps ?? 0,
    patch.inputTokens ?? 0,
    patch.outputTokens ?? 0,
    patch.costUsd ?? 0,
    patch.error ?? null,
    patch.tracePath ?? null,
    nowIso(),
    runId,
  );
}

export function queueStats(store: Store): { queued: number; running: number; failedLastHour: number } {
  const anHourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  return {
    queued: store.db.count("tasks", "status = 'queued'"),
    running: store.db.count("tasks", "status = 'running'"),
    failedLastHour: store.db.count("tasks", "status = 'failed' AND finished_at >= ?", anHourAgo),
  };
}

/** How long a rejected (not relevant) batch waits before the next attempt. */
export const REJECT_RETRY_MS = parseEnvInt(process.env.REJECT_RETRY_MS, 60_000, 0);

/**
 * A precision filter rejects most candidates. Making a rejection consume the
 * full rate-limit interval would stall the monitor for an hour after one bad
 * pick, so rejections schedule a short retry instead.
 */
export function scheduleRetryAfterRejection(
  store: Store,
  task: Task,
  options: { now?: Date; delayMs?: number } = {},
): boolean {
  if (!task.monitorId) return false;
  const monitor = store.getMonitor(task.monitorId);
  if (!monitor || monitor.volume.mode === "immediate") return false;
  const now = options.now ?? new Date();
  const delay = options.delayMs ?? REJECT_RETRY_MS;
  store.updateMonitor(monitor.id, { retryAt: new Date(now.getTime() + delay).toISOString() });
  return true;
}

export function runningLeases(store: Store): Array<{ taskId: string; owner: string; expiresAt: string }> {
  return store.db
    .all<{ id: string; lease_owner: string | null; lease_expires_at: string | null }>(
      "SELECT id, lease_owner, lease_expires_at FROM tasks WHERE status = 'running'",
    )
    .map((row) => ({
      taskId: row.id,
      owner: row.lease_owner ?? "unknown",
      expiresAt: row.lease_expires_at ?? "",
    }));
}
