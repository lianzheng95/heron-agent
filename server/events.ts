import { uid } from "./clock.js";
import { MAX_NEW_TASKS_PER_POLL } from "./core.js";
import { isBatchDue, selectBatch } from "./volume.js";
import type { Store } from "./store.js";
import type { EventRecord, EventRoutedTask, EventStatus, Monitor, Source, SourceItem, TaskStatus } from "./types.js";

export interface IngestResult {
  accepted: number;
  created: number;
  buffered: number;
  skipped: number;
}

interface EventRow {
  id: string;
  source_id: string;
  dedupe_key: string;
  title: string;
  url: string;
  abstract: string | null;
  published_at: string | null;
  received_at: string;
  status: string;
  routed_count: number;
}

function eventFromRow(row: EventRow): EventRecord {
  return {
    id: row.id,
    sourceId: row.source_id,
    dedupeKey: row.dedupe_key,
    title: row.title,
    url: row.url,
    abstract: row.abstract ?? undefined,
    publishedAt: row.published_at ?? undefined,
    receivedAt: row.received_at,
    status: row.status as EventStatus,
    routedCount: row.routed_count,
  };
}

const UNSAFE_EVENT_URL_SCHEME = /^(?:javascript|data|vbscript|blob):/i;

/** Strip dangerous executable URL schemes at the central inbox ingress while preserving http(s) and benign plugin URIs. */
export function sanitizeEventUrl(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "";
  if (UNSAFE_EVENT_URL_SCHEME.test(value)) return "";
  return value;
}

function dedupeKeyFor(item: SourceItem): string {
  return (item.externalId || sanitizeEventUrl(item.url) || item.title).trim();
}

export interface EventQuery {
  /** Restricted inbox view. An empty allowlist matches nothing, including totals. */
  sourceIds?: readonly string[];
  limit?: number;
  offset?: number;
  status?: EventStatus;
  sourceId?: string;
  monitorId?: string;
  q?: string;
}

export interface EventPage {
  events: EventRecord[];
  total: number;
}

/** Filtered, paginated inbox query. `total` is the count before pagination. */
export function queryEvents(store: Store, query: EventQuery = {}): EventPage {
  const rawLimit = Number(query.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;
  const rawOffset = Number(query.offset);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const where: string[] = [];
  const params: unknown[] = [];

  if (query.sourceIds !== undefined) {
    if (!query.sourceIds.length) return {events:[],total:0};
    where.push("source_id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(query.sourceIds));
  }

  if (query.status) {
    where.push("status = ?");
    params.push(query.status);
  }
  if (query.sourceId) {
    where.push("source_id = ?");
    params.push(query.sourceId);
  }
  if (query.monitorId) {
    where.push(
      "(EXISTS (SELECT 1 FROM tasks t WHERE t.monitor_id = ? AND t.source_id = events.source_id AND t.external_id = events.dedupe_key) OR EXISTS (SELECT 1 FROM pending_items p WHERE p.monitor_id = ? AND p.source_id = events.source_id AND p.external_id = events.dedupe_key))",
    );
    params.push(query.monitorId, query.monitorId);
  }
  if (query.q?.trim()) {
    // Keep `%` and `_` literal so a query cannot turn into a match-all wildcard.
    const pattern = `%${query.q.trim().slice(0, 100).replace(/[!%_]/g, "!$&")}%`;
    where.push("(title LIKE ? ESCAPE '!' OR abstract LIKE ? ESCAPE '!')");
    params.push(pattern, pattern);
  }

  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = Number(
    store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM events ${clause}`, ...params)?.n ?? 0,
  );
  const rows = store.db.all<EventRow>(
    `SELECT * FROM events ${clause} ORDER BY received_at DESC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );
  const events = rows.map(eventFromRow);
  if (events.length) {
    const taskLookup = store.db.all<{
      id: string;
      event_id: string | null;
      source_id: string;
      external_id: string;
      monitor_id: string | null;
      monitor_name: string | null;
      status: string;
      finished_at: string | null;
    }>(
      `SELECT t.id, t.event_id, t.source_id, t.external_id, t.monitor_id, m.name AS monitor_name, t.status, t.finished_at
         FROM tasks t
         LEFT JOIN monitors m ON m.id = t.monitor_id
        WHERE t.event_id IN (${events.map(() => "?").join(",")})
           OR (t.source_id IN (${events.map(() => "?").join(",")}) AND t.external_id IN (${events.map(() => "?").join(",")}))
        ORDER BY t.created_at DESC`,
      ...events.map((item) => item.id),
      ...events.map((item) => item.sourceId),
      ...events.map((item) => item.dedupeKey),
    );
    const byEventId = new Map<string, EventRoutedTask[]>();
    const byKey = new Map<string, EventRoutedTask[]>();
    for (const t of taskLookup) {
      const ref: EventRoutedTask = {
        taskId: t.id,
        monitorId: t.monitor_id ?? undefined,
        monitorName: t.monitor_name ?? undefined,
        status: t.status as TaskStatus,
        finishedAt: t.finished_at ?? undefined,
      };
      if (t.event_id) {
        const list = byEventId.get(t.event_id) ?? [];
        list.push(ref);
        byEventId.set(t.event_id, list);
      }
      const key = `${t.source_id}::${t.external_id}`;
      const list = byKey.get(key) ?? [];
      list.push(ref);
      byKey.set(key, list);
    }
    for (const ev of events) {
      const merged = new Map<string, EventRoutedTask>();
      for (const ref of byEventId.get(ev.id) ?? []) merged.set(ref.taskId, ref);
      for (const ref of byKey.get(`${ev.sourceId}::${ev.dedupeKey}`) ?? []) merged.set(ref.taskId, ref);
      if (merged.size > 0) ev.routedTasks = [...merged.values()];
    }
  }
  return { events, total };
}

export function listEvents(store: Store, limit = 50): EventRecord[] {
  return queryEvents(store, { limit }).events;
}

export function countEvents(store: Store, status?: EventStatus): number {
  return status
    ? store.db.count("events", "status = ?", status)
    : store.db.count("events");
}

/**
 * Inbox ingest. Every arriving item becomes an `events` row first; routing to
 * Task Items happens afterwards, and a Monitor that appears later can still
 * route events that are still `new`. This is the single entry point for pull
 * (poll) and push (webhook) sources.
 */
export function ingestItems(store: Store, source: Source, items: SourceItem[], now = new Date()): IngestResult {
  const result: IngestResult = { accepted: items.length, created: 0, buffered: 0, skipped: 0 };
  const at = now.toISOString();

  store.db.transaction(() => {
    for (const item of items) {
      const key = dedupeKeyFor(item);
      const safeUrl = sanitizeEventUrl(item.url);
      const inserted = store.db.run(
        `INSERT OR IGNORE INTO events
          (id, source_id, dedupe_key, title, url, abstract, published_at, received_at, status, routed_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', 0)`,
        uid("evt"),
        source.id,
        key,
        item.title,
        safeUrl,
        item.abstract ?? null,
        item.publishedAt ?? null,
        at,
      );
      if (inserted.changes === 0) {
        result.skipped += 1;
        continue;
      }
      // Seen keys are the cheap "have I already handled this" index; the events
      // table is the durable record. Keeping both means a later Monitor can
      // still see what arrived while nothing was watching.
      store.markSeen(source.id, key, at);
    }
  });

  const routed = routeNewEvents(store, source.id, now, MAX_NEW_TASKS_PER_POLL);
  result.created += routed.created;
  result.buffered += routed.buffered;
  result.skipped += routed.skipped;
  return result;
}

/**
 * Route unrouted events for one source. Returns how many Task Items were
 * created (as opposed to buffered for a rate-limited Monitor).
 */
export function routeNewEvents(
  store: Store,
  sourceId: string,
  now = new Date(),
  limit = MAX_NEW_TASKS_PER_POLL,
): { created: number; buffered: number; skipped: number } {
  const monitors = store.listMonitors().filter((monitor) => monitor.enabled && monitor.sourceIds.includes(sourceId));
  const row = store.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM events WHERE source_id = ? AND status = 'new'",
    sourceId,
  );
  if (!row?.n) return { created: 0, buffered: 0, skipped: 0 };

  const events = store.db.all<EventRow>(
    "SELECT * FROM events WHERE source_id = ? AND status = 'new' ORDER BY received_at ASC LIMIT ?",
    sourceId,
    limit,
  );

  let created = 0;
  let buffered = 0;
  let skipped = 0;
  const source = store.getSource(sourceId);
  if (!source) return { created, buffered, skipped };

  for (const event of events) {
    if (!monitors.length) {
      store.db.run("UPDATE events SET status = 'ignored', routed_count = 0 WHERE id = ?", event.id);
      skipped += 1;
      continue;
    }

    let routedTo = 0;
    let capped = false;
    for (const monitor of monitors) {
      const outcome = routeToMonitor(store, monitor, source, event, now);
      if (outcome === "created") {
        created += 1;
        routedTo += 1;
      } else if (outcome === "buffered") {
        buffered += 1;
        routedTo += 1;
      } else if (outcome === "capped") {
        capped = true;
      }
    }

    // A daily cap is a pause, not a drop: keep the event `new` so a later pass
    // can route it once capacity returns. Everything else is either routed or
    // genuinely irrelevant.
    if (routedTo === 0 && capped) continue;

    store.db.run(
      "UPDATE events SET status = ?, routed_count = ? WHERE id = ?",
      routedTo > 0 ? "routed" : "ignored",
      routedTo,
      event.id,
    );
  }

  return { created, buffered, skipped };
}

type RouteOutcome = "created" | "buffered" | "skipped" | "capped";

function routeToMonitor(
  store: Store,
  monitor: Monitor,
  source: Source,
  event: EventRow,
  now: Date,
): RouteOutcome {
  const already = store.db.get(
    "SELECT 1 AS hit FROM tasks WHERE monitor_id = ? AND external_id = ?",
    monitor.id,
    event.dedupe_key,
  );
  if (already) return "skipped";

  const pendingExists = store.db.get(
    "SELECT 1 AS hit FROM pending_items WHERE monitor_id = ? AND source_id = ? AND external_id = ?",
    monitor.id,
    source.id,
    event.dedupe_key,
  );
  if (pendingExists) return "skipped";

  // Skip the rolling count entirely unless the monitor has a daily cap.
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  if (monitor.volume.maxTasksPerDay > 0 && store.countTasksForMonitorSince(monitor.id, dayAgo) >= monitor.volume.maxTasksPerDay) {
    return "capped";
  }

  const item: SourceItem & { discoveredAt: string } = {
    externalId: event.dedupe_key,
    title: event.title,
    url: event.url,
    abstract: event.abstract ?? undefined,
    publishedAt: event.published_at ?? undefined,
    discoveredAt: event.received_at,
  };

  if (monitor.volume.mode === "rate_limited" || monitor.volume.mode === "continuous") {
    store.addPending(monitor.id, {
      sourceId: source.id,
      sourceName: source.name,
      eventId: event.id,
      externalId: item.externalId,
      title: item.title,
      url: item.url,
      abstract: item.abstract,
      publishedAt: item.publishedAt,
      discoveredAt: item.discoveredAt,
    });
    return "buffered";
  }

  const task = store.insertTask({
    monitorId: monitor.id,
    sourceId: source.id,
    sourceName: source.name,
    eventId: event.id,
    triggerKind: "monitor",
    originChatSessionId: monitor.originChatSessionId,
    externalId: event.dedupe_key,
    title: event.title,
    url: event.url,
    abstract: event.abstract ?? undefined,
    publishedAt: event.published_at ?? undefined,
  });
  if (task) {
    // Immediate mode has no batch to group with; it still gets a one-item
    // session so the result list can show time, cost and token usage.
    const session = store.createSession({ monitorId: monitor.id, title: monitor.name, taskIds: [task.id] });
    store.assignTasksToSession([task.id], session.id);
    store.refreshSession(session.id);
  }
  return task ? "created" : "skipped";
}

/**
 * Turn buffered candidates into Task Items. Rate-limited monitors take TopK
 * once per interval and leave the rest queued; immediate monitors drain the
 * buffer. Daily caps are enforced before any model call.
 */
export function flushPendingMonitors(store: Store, now = new Date()): number {
  let created = 0;
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

  for (const monitor of store.listMonitors()) {
    if (!monitor.enabled || !monitor.pending?.length) continue;
    if (!isBatchDue(monitor, now)) continue;

    // Drop buffered items that already have a Task Item (e.g. after a retry or
    // an intent change) before selecting, otherwise a duplicate could consume
    // the single TopK slot and stall the monitor.
    const existing = new Set(
      store.db
        .all<{ external_id: string }>("SELECT external_id FROM tasks WHERE monitor_id = ?", monitor.id)
        .map((row) => row.external_id),
    );
    const stale = monitor.pending.filter((item) => existing.has(item.externalId));
    if (stale.length) {
      store.removePending(
        monitor.id,
        stale.map((item) => ({ sourceId: item.sourceId, externalId: item.externalId })),
      );
    }
    const fresh = monitor.pending.filter((item) => !existing.has(item.externalId));
    if (!fresh.length) continue;

    const limit = monitor.volume.maxTasksPerDay;
    const capacity = limit > 0 ? Math.max(0, limit - store.countTasksForMonitorSince(monitor.id, dayAgo)) : fresh.length;
    if (capacity <= 0) continue;

    const selected = selectBatch({ ...monitor, pending: fresh }, capacity, now);
    if (!selected.length) continue;

    const sourceNameById = new Map(fresh.map((item) => [item.sourceId, item.sourceName]));
    const consumed: Array<{ sourceId: string; externalId: string }> = [];
    const createdIds: string[] = [];

    for (const item of selected) {
      const resolvedEventId =
        item.eventId ??
        store.db.get<{ id: string }>(
          "SELECT id FROM events WHERE source_id = ? AND dedupe_key = ? LIMIT 1",
          item.sourceId,
          item.externalId,
        )?.id;
      const task = store.insertTask({
        monitorId: monitor.id,
        sourceId: item.sourceId,
        sourceName: sourceNameById.get(item.sourceId) ?? item.sourceId,
        eventId: resolvedEventId,
        triggerKind: "monitor",
        originChatSessionId: monitor.originChatSessionId,
        externalId: item.externalId,
        title: item.title,
        url: item.url,
        abstract: item.abstract,
        publishedAt: item.publishedAt,
      });
      consumed.push({ sourceId: item.sourceId, externalId: item.externalId });
      if (task) {
        created += 1;
        createdIds.push(task.id);
      }
    }

    // One observation = one visible session, so a burst of 5 papers reads as a
    // single report instead of five unrelated cards.
    if (createdIds.length) {
      const session = store.createSession({ monitorId: monitor.id, title: monitor.name, taskIds: createdIds });
      store.assignTasksToSession(createdIds, session.id);
      store.refreshSession(session.id);
    }

    store.removePending(monitor.id, consumed);
    // Only a batch that actually produced work for THIS monitor consumes its
    // interval. A batch that was entirely deduplicated should retry on the next tick.
    if (monitor.volume.mode === "rate_limited" && createdIds.length > 0) {
      store.updateMonitor(monitor.id, { lastBatchAt: now.toISOString(), retryAt: null });
    }
  }

  return created;
}

/** Safety net: route anything still `new` (e.g. a Monitor was created later). */
export function flushUnroutedEvents(store: Store, now = new Date(), perSourceLimit = 5): number {
  const sources = store.db.all<{ source_id: string }>(
    "SELECT DISTINCT source_id FROM events WHERE status = 'new'",
  );
  let created = 0;
  for (const row of sources) {
    const monitors = store.listMonitors().some(
      (monitor) => monitor.enabled && monitor.sourceIds.includes(row.source_id),
    );
    if (!monitors) continue;
    created += routeNewEvents(store, row.source_id, now, perSourceLimit).created;
  }
  return created;
}

export function pruneEvents(store: Store, beforeIso: string): number {
  return store.db.run("DELETE FROM events WHERE status != 'new' AND received_at < ?", beforeIso).changes;
}

/**
 * Manual routing: the user picked inbox items and said "hand these to that
 * monitor". This bypasses pacing (an explicit human action), but not dedupe —
 * an item that already has a task is skipped, never duplicated.
 */
export function routeEventsToMonitor(
  store: Store,
  eventIds: string[],
  monitorId: string,
  options: { originChatSessionId?: string; createdTaskIds?:string[] } = {},
): { created: number; skipped: number; missing: number } {
  const monitor = store.getMonitor(monitorId);
  if (!monitor) throw new Error("monitor not found");

  let created = 0;
  let skipped = 0;
  let missing = 0;
  const createdIds: string[] = [];

  for (const eventId of eventIds) {
    const event = store.db.get<EventRow>("SELECT * FROM events WHERE id = ?", eventId);
    if (!event) {
      missing += 1;
      continue;
    }
    const source = store.getSource(event.source_id);
    if (!source) {
      missing += 1;
      continue;
    }
    const task = store.insertTask({
      monitorId,
      sourceId: source.id,
      sourceName: source.name,
      eventId: event.id,
      triggerKind: "inbox_route",
      originChatSessionId: options.originChatSessionId ?? monitor.originChatSessionId,
      externalId: event.dedupe_key,
      title: event.title,
      url: event.url,
      abstract: event.abstract ?? undefined,
      publishedAt: event.published_at ?? undefined,
      priority: 10,
    });
    if (!task) {
      skipped += 1;
      continue;
    }
    created += 1;
    createdIds.push(task.id);
    store.removePending(monitorId, [{ sourceId: source.id, externalId: event.dedupe_key }]);
    store.db.run("UPDATE events SET status = 'routed', routed_count = routed_count + 1 WHERE id = ?", event.id);
  }

  if (createdIds.length) {
    const session = store.createSession({ monitorId, title: monitor.name, taskIds: createdIds });
    store.assignTasksToSession(createdIds, session.id);
    store.refreshSession(session.id);
    options.createdTaskIds?.push(...createdIds);
  }

  return { created, skipped, missing };
}
