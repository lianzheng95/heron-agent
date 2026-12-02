import type { Monitor, Task } from "./types.js";

export interface RailRow {
  id: string;
  name: string;
  enabled: boolean;
  pending: number;
  unread: number;
  lastActivityAt?: string;
  group?: string;
}

export interface RailGroup {
  /** Empty string means the ungrouped bucket. */
  group: string;
  rows: RailRow[];
  unread: number;
}

function parse(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function taskActivity(task: Task): { stamp: number; iso?: string } {
  const finished = parse(task.finishedAt);
  if (finished > 0) return { stamp: finished, iso: task.finishedAt };
  const created = parse(task.createdAt);
  if (created > 0) return { stamp: created, iso: task.createdAt };
  return { stamp: 0, iso: undefined };
}

/** Latest finished/created timestamp for a monitor's tasks. */
export function lastActivityAt(tasks: Task[], monitorId: string): string | undefined {
  let best = 0;
  let bestIso: string | undefined;
  for (const task of tasks) {
    if (task.monitorId !== monitorId) continue;
    const { stamp, iso } = taskActivity(task);
    if (stamp > best) {
      best = stamp;
      bestIso = iso;
    }
  }
  return bestIso;
}

/** Results finished after the user last opened this monitor. */
export function unreadCount(tasks: Task[], monitorId: string, seenAt?: string): number {
  const seen = parse(seenAt);
  return tasks.filter((task) => {
    if (task.monitorId !== monitorId) return false;
    if (task.status !== "done" && task.status !== "failed") return false;
    return taskActivity(task).stamp > seen;
  }).length;
}

/**
 * One ordering for the rail: unread first, then most recent activity, then
 * name. Keeping it deterministic avoids items jumping around while the user
 * is reading them.
 */
export function buildRailRows(monitors: Monitor[], tasks: Task[], seen: Record<string, string>): RailRow[] {
  const rows: RailRow[] = monitors.map((monitor) => ({
    id: monitor.id,
    name: monitor.name,
    enabled: monitor.enabled,
    pending: monitor.pending?.length ?? 0,
    unread: unreadCount(tasks, monitor.id, seen[monitor.id]),
    lastActivityAt: lastActivityAt(tasks, monitor.id),
    group: monitor.group,
  }));

  return rows.sort((left, right) => {
    if (left.unread !== right.unread) return right.unread - left.unread;
    const activity = parse(right.lastActivityAt) - parse(left.lastActivityAt);
    if (activity !== 0) return activity;
    return left.name.localeCompare(right.name, "zh-CN") || left.id.localeCompare(right.id);
  });
}

export function totalUnread(rows: RailRow[]): number {
  return rows.reduce((sum, row) => sum + row.unread, 0);
}

/**
 * Group rows for the rail. Named groups are sorted by name; the ungrouped
 * bucket stays last so it never pushes real groups down.
 */
export function groupRailRows(rows: RailRow[]): RailGroup[] {
  const buckets = new Map<string, RailRow[]>();
  for (const row of rows) {
    const key = row.group?.trim() || "";
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => {
      if (!left) return 1;
      if (!right) return -1;
      return left.localeCompare(right, "zh-CN");
    })
    .map(([group, bucket]) => ({
      group,
      rows: bucket,
      unread: bucket.reduce((sum, row) => sum + row.unread, 0),
    }));
}
