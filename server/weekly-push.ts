import { randomUUID } from "node:crypto";
import { ensureDigestSource } from "./digest-push.js";
import { buildWeeklyReport } from "./weekly.js";
import type { Store } from "./store.js";

export interface WeeklyPushResult {
  created: boolean;
  start: string;
  end: string;
  title: string;
}

function shortDate(value: string): string {
  return new Date(`${value}T12:00:00`).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

/** Put last week's report into the inbox once. Dedupe key is the week start. */
export function pushWeeklyEvent(store: Store, now = new Date()): WeeklyPushResult {
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const report = buildWeeklyReport(store, safeNow);
  const title = `周报 · ${shortDate(report.start)} – ${shortDate(report.end)}`;
  if (!report.done && !report.cancelled && !report.activityCount) {
    return { created: false, start: report.start, end: report.end, title };
  }

  const source = ensureDigestSource(store);
  const result = store.db.run(
    `INSERT OR IGNORE INTO events
       (id, source_id, dedupe_key, title, url, abstract, received_at, status, routed_count)
     VALUES (?, ?, ?, ?, '', ?, ?, 'new', 0)`,
    `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    source.id,
    `weekly:${report.start}`,
    title,
    report.markdown,
    safeNow.toISOString(),
  );
  return { created: result.changes > 0, start: report.start, end: report.end, title };
}
