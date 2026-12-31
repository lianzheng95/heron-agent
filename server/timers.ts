import { nowIso, uid } from "./clock.js";
import { isPushSourceType } from "./connectors.js";
import type { Store } from "./store.js";
import type { Source, TimerRecord } from "./types.js";

export const SOURCE_TIMER_PREFIX = "source:";
const MAX_BACKOFF_MS = 60 * 60_000;
const JITTER_RATIO = 0.15;

/**
 * Consumer/life sources are polite by design. The control-plane default is a
 * 45-second source tick, which is fine for local files but would hammer 12306
 * or a public job feed (and get rate-limited). These per-type floors are used
 * instead of the global interval; the user can still hit "立即检查" manually.
 */
const SLOW_SOURCE_INTERVALS: Partial<Record<Source["type"], number>> = {
  ashare: 60_000,
  rail12306: 10 * 60_000,
  flight_hotel: 15 * 60_000,
  meituan: 10 * 60_000,
  dianping: 10 * 60_000,
  jd: 15 * 60_000,
  taobao: 15 * 60_000,
  boss: 15 * 60_000,
  maimai: 15 * 60_000,
  jobs_feed: 60 * 60_000,
};

export function sourceIntervalMs(source: Source, base = 45_000): number {
  const cfg = (source.config ?? {}) as Record<string, unknown>;
  if ((source.type === "taobao" || source.type === "jd") && String(cfg.mode ?? "") === "rush") {
    const rawSec = Number(cfg.pollSeconds);
    const sec = Number.isFinite(rawSec) && rawSec > 0 ? Math.max(15, Math.min(600, Math.floor(rawSec))) : 30;
    const baseMs = sec * 1_000;
    const cooldownMs = Number(cfg.rateLimitCooldownMs);
    if (
      String(cfg.lastRushStockState ?? "") === "rate_limited" &&
      Number.isFinite(cooldownMs) &&
      cooldownMs > baseMs
    ) {
      return Math.min(20 * 60_000, Math.floor(cooldownMs));
    }
    return baseMs;
  }
  return Math.max(base, SLOW_SOURCE_INTERVALS[source.type] ?? 0);
}

interface TimerRow {
  id: string;
  kind: string;
  key: string;
  fire_at: string;
  interval_ms: number | null;
  jitter_ms: number;
  payload_json: string | null;
  status: string;
  created_at: string;
  last_fired_at: string | null;
  fired_count: number;
  missed_count: number;
}

function parsePayload(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeIntervalMs(raw: unknown, fallback = 45_000): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1_000) return fallback;
  return Math.floor(parsed);
}

function timerFromRow(row: TimerRow): TimerRecord {
  return {
    id: row.id,
    kind: row.kind as TimerRecord["kind"],
    key: row.key,
    fireAt: row.fire_at,
    intervalMs: row.interval_ms ?? undefined,
    jitterMs: row.jitter_ms ?? 0,
    payload: parsePayload(row.payload_json),
    status: row.status as TimerRecord["status"],
    createdAt: row.created_at,
    lastFiredAt: row.last_fired_at ?? undefined,
    firedCount: row.fired_count ?? 0,
    missedCount: row.missed_count ?? 0,
  };
}

/** Stable per-key jitter so observations spread out without randomness in tests. */
export function jitterFor(key: string, intervalMs: number): number {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const ratio = ((hash >>> 0) % 1000) / 1000;
  return Math.round(ratio * intervalMs * JITTER_RATIO);
}

export function listTimers(store: Store): TimerRecord[] {
  return store.db
    .all<TimerRow>("SELECT * FROM timers WHERE status = 'active' ORDER BY fire_at ASC")
    .map(timerFromRow);
}

export function getTimerByKey(store: Store, key: string): TimerRecord | undefined {
  const row = store.db.get<TimerRow>("SELECT * FROM timers WHERE key = ?", key);
  return row ? timerFromRow(row) : undefined;
}

/**
 * Reconcile the source-poll timers with what the user actually wants watched:
 * one timer per pollable source that at least one enabled Monitor subscribes
 * to. Disabling a Monitor (or deleting it) cancels the timer, which is what
 * keeps an idle app truly idle.
 */
export function ensureSourceTimers(
  store: Store,
  now = new Date(),
  intervalMs = normalizeIntervalMs(process.env.POLL_INTERVAL_MS, 45_000),
  options: { isSourceEnabled?: (type: Source["type"]) => boolean } = {},
): { added: number; removed: number; kept: number } {
  const safeIntervalMs = normalizeIntervalMs(intervalMs, 45_000);
  const desired = new Set<string>();
  for (const monitor of store.listMonitors()) {
    if (!monitor.enabled) continue;
    for (const sourceId of monitor.sourceIds) {
      const source = store.getSource(sourceId);
      // An obsolete shopping mode cannot be converted to a restock or cart action.
      if (source && (source.type === "jd" || source.type === "taobao") &&
          source.config.mode && !["rush", "handoff"].includes(String(source.config.mode))) continue;
      if (source && !isPushSourceType(source.type) && (options.isSourceEnabled?.(source.type) ?? true)) {
        desired.add(sourceId);
      }
    }
  }

  const existing = new Map(
    store.db
      .all<TimerRow>("SELECT * FROM timers WHERE kind = 'source_poll' AND status = 'active'")
      .map((row) => [row.key, row]),
  );

  let added = 0;
  let removed = 0;
  for (const sourceId of desired) {
    const key = `${SOURCE_TIMER_PREFIX}${sourceId}`;
    const source = store.getSource(sourceId);
    if (!source) continue;
    const interval = sourceIntervalMs(source, safeIntervalMs);
    const jitter = jitterFor(key, interval);
    const existingRow = existing.get(key);
    if (existingRow) {
      // Source types added after the timer was created (e.g. life sources with
      // a polite floor) must not keep hammering the old 45-second cadence.
      if (existingRow.interval_ms !== interval || existingRow.jitter_ms !== jitter) {
        store.db.run(
          "UPDATE timers SET interval_ms = ?, jitter_ms = ?, status = 'active' WHERE id = ?",
          interval,
          jitter,
          existingRow.id,
        );
      }
      continue;
    }
    store.db.run(
      `INSERT INTO timers (id, kind, key, fire_at, interval_ms, jitter_ms, status, created_at)
       VALUES (?, 'source_poll', ?, ?, ?, ?, 'active', ?)
       ON CONFLICT(key) DO UPDATE SET
         status = 'active',
         fire_at = excluded.fire_at,
         interval_ms = excluded.interval_ms,
         jitter_ms = excluded.jitter_ms`,
      uid("tmr"),
      key,
      now.toISOString(),
      interval,
      jitter,
      nowIso(now),
    );
    added += 1;
  }
  for (const [key, row] of existing) {
    const sourceId = key.slice(SOURCE_TIMER_PREFIX.length);
    if (desired.has(sourceId)) continue;
    store.db.run("UPDATE timers SET status = 'cancelled' WHERE id = ?", row.id);
    removed += 1;
  }
  return { added, removed, kept: desired.size - added };
}

/** Pull a source's next observation forward (Monitor created / re-enabled). */
export function pullForwardSourceTimer(store: Store, sourceId: string, now = new Date()): void {
  const key = `${SOURCE_TIMER_PREFIX}${sourceId}`;
  store.db.run(
    "UPDATE timers SET fire_at = ? WHERE key = ? AND status = 'active' AND fire_at > ?",
    now.toISOString(),
    key,
    now.toISOString(),
  );
}

export function dueTimers(store: Store, now = new Date()): TimerRecord[] {
  return store.db
    .all<TimerRow>(
      "SELECT * FROM timers WHERE status = 'active' AND fire_at <= ? ORDER BY fire_at ASC",
      now.toISOString(),
    )
    .map(timerFromRow);
}

export function nextTimer(store: Store): TimerRecord | undefined {
  const row = store.db.get<TimerRow>(
    "SELECT * FROM timers WHERE status = 'active' ORDER BY fire_at ASC LIMIT 1",
  );
  return row ? timerFromRow(row) : undefined;
}

/**
 * Advance a repeating timer *after* firing. A long gap (laptop asleep, app
 * closed) collapses into a single catch-up run: we never replay every missed
 * interval, we record how many were skipped instead.
 */
export function markTimerFired(
  store: Store,
  timer: TimerRecord,
  now = new Date(),
  options: { failed?: boolean; failureCount?: number } = {},
): TimerRecord {
  const firedCount = timer.firedCount + 1;
  if (!timer.intervalMs) {
    store.db.run(
      "UPDATE timers SET status = 'done', last_fired_at = ?, fired_count = ? WHERE id = ?",
      now.toISOString(),
      firedCount,
      timer.id,
    );
    return { ...timer, status: "done", lastFiredAt: now.toISOString(), firedCount };
  }

  const fallbackBase = normalizeIntervalMs(timer.intervalMs, 45_000);
  const freshSource = timer.kind === "source_poll" ? sourceOfTimer(store, timer) : undefined;
  const safeInterval = freshSource ? sourceIntervalMs(freshSource, fallbackBase) : fallbackBase;
  const fireMs = Date.parse(timer.fireAt);
  const elapsed = Number.isFinite(fireMs) ? Math.max(0, now.getTime() - fireMs) : 0;
  const missed = Math.max(0, Math.floor(elapsed / safeInterval));

  const rawFailures = Number(options.failureCount);
  const failures = options.failed ? Math.max(1, Number.isFinite(rawFailures) ? Math.floor(rawFailures) : 1) : 0;
  const multiplier = failures ? Math.min(2 ** Math.min(failures - 1, 5), 32) : 1;
  const delay = Math.min(safeInterval * multiplier, MAX_BACKOFF_MS);
  const safeJitter = Number.isFinite(timer.jitterMs) && timer.jitterMs > 0 ? timer.jitterMs : 0;
  const next = new Date(now.getTime() + delay + safeJitter).toISOString();

  store.db.run(
    "UPDATE timers SET fire_at = ?, interval_ms = ?, last_fired_at = ?, fired_count = ?, missed_count = missed_count + ? WHERE id = ?",
    next,
    safeInterval,
    now.toISOString(),
    firedCount,
    missed,
    timer.id,
  );
  return {
    ...timer,
    intervalMs: safeInterval,
    fireAt: next,
    lastFiredAt: now.toISOString(),
    firedCount,
    missedCount: timer.missedCount + missed,
  };
}

export function scheduleFollowup(
  store: Store,
  input: { key: string; fireAt: string | Date; payload?: Record<string, unknown> },
  now = new Date(),
): TimerRecord {
  const parsedDate = input.fireAt instanceof Date ? input.fireAt : new Date(input.fireAt);
  if (!Number.isFinite(parsedDate.getTime())) {
    throw new Error("followup fireAt 必须是有效的日期时间");
  }
  const fireAt = parsedDate.toISOString();
  store.db.run(
    `INSERT INTO timers (id, kind, key, fire_at, interval_ms, jitter_ms, payload_json, status, created_at)
     VALUES (?, 'followup', ?, ?, NULL, 0, ?, 'active', ?)
     ON CONFLICT(key) DO UPDATE SET fire_at = excluded.fire_at, payload_json = excluded.payload_json, status = 'active'`,
    uid("tmr"),
    input.key,
    fireAt,
    input.payload ? JSON.stringify(input.payload) : null,
    nowIso(now),
  );
  return getTimerByKey(store, input.key)!;
}

export function cancelTimer(store: Store, key: string): void {
  store.db.run("UPDATE timers SET status = 'cancelled' WHERE key = ?", key);
}

export function cancelSourceTimers(store: Store): void {
  store.db.run("UPDATE timers SET status = 'cancelled' WHERE kind = 'source_poll' AND status = 'active'");
}

export function sourceOfTimer(store: Store, timer: TimerRecord): Source | undefined {
  if (timer.kind !== "source_poll") return undefined;
  return store.getSource(timer.key.slice(SOURCE_TIMER_PREFIX.length));
}
