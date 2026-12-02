import type { Store } from "./store.js";

export interface SourceHealth {
  id: string;
  name: string;
  type: string;
  lastCheckedAt?: string;
  lastError?: string;
  consecutiveFailures: number;
  eventsTotal: number;
  /** Items received in the last 7 days. */
  eventsRecent: number;
  tasksTotal: number;
  lastTaskAt?: string;
}

interface SourceRow {
  id: string;
  name: string;
  type: string;
  last_checked_at: string | null;
  last_error: string | null;
  consecutive_failures: number | null;
  events_total: number;
  events_recent: number;
  tasks_total: number;
  last_task_at: string | null;
}

/** Per-source health: last check/error, recent volume, and total produced tasks. */
export function buildSourceHealth(store: Store, now = new Date(), days = 7): SourceHealth[] {
  const safeDays = Number.isFinite(days) && days > 0 ? Math.min(365, Math.max(1, Math.floor(days))) : 7;
  const baseMs = Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
  const cutoff = new Date(baseMs - safeDays * 86_400_000).toISOString();
  const rows = store.db.all<SourceRow>(
    `SELECT s.id, s.name, s.type, s.last_checked_at, s.last_error, s.consecutive_failures,
            (SELECT COUNT(*) FROM events e WHERE e.source_id = s.id) AS events_total,
            (SELECT COUNT(*) FROM events e WHERE e.source_id = s.id AND e.received_at >= ?) AS events_recent,
            (SELECT COUNT(*) FROM tasks t WHERE t.source_id = s.id) AS tasks_total,
            (SELECT MAX(t.finished_at) FROM tasks t WHERE t.source_id = s.id) AS last_task_at
       FROM sources s
      ORDER BY s.name COLLATE NOCASE`,
    cutoff,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    lastCheckedAt: row.last_checked_at ?? undefined,
    lastError: row.last_error ?? undefined,
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    eventsTotal: Number(row.events_total ?? 0),
    eventsRecent: Number(row.events_recent ?? 0),
    tasksTotal: Number(row.tasks_total ?? 0),
    lastTaskAt: row.last_task_at ?? undefined,
  }));
}
