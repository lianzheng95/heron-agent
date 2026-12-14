import { randomUUID } from "node:crypto";
import { buildDigest, previousLocalDay } from "./digest.js";
import { localDay } from "./export.js";
import type { Source } from "./types.js";
import type { Store } from "./store.js";

export interface DigestPushResult {
  created: boolean;
  date: string;
  title: string;
}

/** The synthetic source that daily digests arrive from. */
export function ensureDigestSource(store: Store): Source {
  return (
    store.listSources().find((source) => source.type === "digest") ??
    store.addSource({ name: "每日摘要", type: "digest", config: {} })
  );
}

/**
 * Put one day's digest into the inbox as an event. Idempotent per day: the
 * unique (source_id, dedupe_key) pair means the scheduled job and a manual
 * "放入收件箱" click cannot create duplicates.
 */
export function pushDigestEvent(store: Store, now = new Date(), dateOverride?: string): DigestPushResult {
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const today = localDay(safeNow.toISOString());
  const yesterday = previousLocalDay(safeNow);
  const requestedDate = dateOverride ?? yesterday;
  const digest = buildDigest(store, { date: requestedDate, now: safeNow });
  const date = digest.date;
  const prefix = date === yesterday ? "昨日摘要" : date === today ? "今日摘要" : "每日摘要";
  const title = `${prefix} · ${new Date(`${date}T12:00:00`).toLocaleDateString("zh-CN", { month: "long", day: "numeric" })}`;
  if (!digest.items.length && !digest.activityCount) return { created: false, date, title };

  const source = ensureDigestSource(store);
  const result = store.db.run(
    `INSERT OR IGNORE INTO events
       (id, source_id, dedupe_key, title, url, abstract, received_at, status, routed_count)
     VALUES (?, ?, ?, ?, '', ?, ?, 'new', 0)`,
    `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    source.id,
    `digest:${date}`,
    title,
    digest.markdown,
    safeNow.toISOString(),
  );
  return { created: result.changes > 0, date, title };
}
