import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { countEvents, flushPendingMonitors, flushUnroutedEvents, ingestItems, listEvents, queryEvents, routeEventsToMonitor } from "../server/events.js";
import type { Monitor, SourceItem, VolumePolicy } from "../server/types.js";

const immediate: VolumePolicy = { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 };
const limited: VolumePolicy = { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 };

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-events-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function item(id: string): SourceItem {
  return { externalId: id, title: `title-${id}`, url: `https://example.com/${id}` };
}

function addMonitor(store: Store, volume: VolumePolicy, enabled = true): Monitor {
  return store.addMonitor({ name: `m-${volume.mode}`, intent: "test", sourceIds: ["arxiv-ai"], volume, enabled });
}

test("ingest writes one event per item and dedupes repeats by source + id", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    addMonitor(store, immediate, true);

    const first = ingestItems(store, source, [item("a"), item("b")]);
    assert.equal(first.accepted, 2);
    assert.equal(first.created, 2);
    assert.equal(countEvents(store), 2);
    assert.equal(store.listTasks().length, 2);

    const second = ingestItems(store, source, [item("a"), item("b")]);
    assert.equal(second.created, 0);
    assert.equal(second.skipped, 2);
    assert.equal(countEvents(store), 2, "the inbox keeps a single row per item");
    assert.equal(store.listTasks().length, 2, "routing is idempotent");
  } finally {
    close(store, dir);
  }
});

test("a disabled monitor neither observes nor routes", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    addMonitor(store, immediate, false);
    const result = ingestItems(store, source, [item("a")]);
    assert.equal(result.created, 0);
    assert.equal(result.buffered, 0);
    assert.equal(store.listTasks().length, 0);
    assert.equal(listEvents(store)[0]?.status, "ignored", "events stay visible for later inspection");
  } finally {
    close(store, dir);
  }
});

test("rate-limited monitors buffer items and take TopK after the interval", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    const monitor = addMonitor(store, limited, true);

    const ingest = ingestItems(store, source, [item("a"), item("b")]);
    assert.equal(ingest.buffered, 2);
    assert.equal(store.listTasks().length, 0);
    assert.equal(store.getMonitor(monitor.id)?.pending?.length, 2);

    const now = new Date();
    const created = flushPendingMonitors(store, now);
    assert.equal(created, 1, "TopK=1 creates a single task per batch");
    assert.equal(store.listTasks().length, 1);
    assert.equal(store.getMonitor(monitor.id)?.pending?.length, 1);
    assert.equal(store.getMonitor(monitor.id)?.lastBatchAt, now.toISOString());

    assert.equal(flushPendingMonitors(store, now), 0, "the same interval does not batch twice");
    const later = new Date(now.getTime() + 61 * 60_000);
    assert.equal(flushPendingMonitors(store, later), 1, "a later interval drains the next batch");
  } finally {
    close(store, dir);
  }
});

test("one event routes to every enabled monitor but not to duplicates", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    addMonitor(store, immediate, true);
    addMonitor(store, { ...immediate, maxTasksPerDay: 30 }, true);

    const result = ingestItems(store, source, [item("shared")]);
    assert.equal(result.created, 2);
    const tasks = store.listTasks();
    assert.equal(new Set(tasks.map((task) => task.monitorId)).size, 2);

    const again = ingestItems(store, source, [item("shared")]);
    assert.equal(again.created, 0);
    assert.equal(store.listTasks().length, 2);
  } finally {
    close(store, dir);
  }
});

test("a burst is capped per pass and the inbox drains on the next pass", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    addMonitor(store, immediate, true);

    const items = Array.from({ length: 8 }, (_, index) => item(`burst-${index}`));
    const result = ingestItems(store, source, items);
    assert.equal(result.accepted, 8);
    assert.equal(result.created, 5, "MAX_NEW_TASKS_PER_POLL bounds model work per pass");
    assert.equal(countEvents(store), 8, "but nothing is lost from the inbox");
    assert.equal(store.db.count("events", "status = 'new'"), 3);

    const drained = flushUnroutedEvents(store, new Date());
    assert.equal(drained, 3);
    assert.equal(store.listTasks().length, 8);
    assert.equal(store.db.count("events", "status = 'new'"), 0);
  } finally {
    close(store, dir);
  }
});

test("events that arrived while nothing was watching are not replayed later", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    ingestItems(store, source, [item("before")]);
    assert.equal(listEvents(store)[0]?.status, "ignored");

    addMonitor(store, immediate, true);
    flushUnroutedEvents(store, new Date());
    assert.equal(store.listTasks().length, 0, "old items do not flood a brand-new monitor");
  } finally {
    close(store, dir);
  }
});

test("daily caps pause immediate routing instead of dropping the event", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    addMonitor(store, { ...immediate, maxTasksPerDay: 1 }, true);

    const result = ingestItems(store, source, [item("a"), item("b")]);
    assert.equal(result.created, 1);
    assert.equal(store.listTasks().length, 1);
    assert.equal(store.db.count("events", "status = 'new'"), 1, "the capped item waits in the inbox");
    assert.equal(listEvents(store).filter((event) => event.status === "ignored").length, 0);
  } finally {
    close(store, dir);
  }
});

test("a rejected batch retries before the interval instead of stalling for an hour", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    const monitor = addMonitor(store, { ...limited, topK: 1, minIntervalMinutes: 60 }, true);
    ingestItems(store, source, [item("a"), item("b")]);

    const t0 = new Date("2026-11-26T10:00:00.000Z");
    assert.equal(flushPendingMonitors(store, t0), 1);
    assert.equal(store.getMonitor(monitor.id)?.pending?.length, 1);

    // The worker rejected that one item; the runtime schedules a short retry.
    store.updateMonitor(monitor.id, { retryAt: new Date(t0.getTime() + 60_000).toISOString() });
    assert.equal(flushPendingMonitors(store, new Date(t0.getTime() + 30_000)), 0, "not before the retry");
    assert.equal(flushPendingMonitors(store, new Date(t0.getTime() + 61_000)), 1, "retry well before 60 minutes");
  } finally {
    close(store, dir);
  }
});

test("a buffered duplicate does not consume the single TopK slot", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    const monitor = addMonitor(store, { ...limited, topK: 1, minIntervalMinutes: 60 }, true);

    ingestItems(store, source, [
      { ...item("older"), publishedAt: "2026-11-25T00:00:00.000Z" },
      { ...item("newer"), publishedAt: "2026-11-26T00:00:00.000Z" },
    ]);
    const t0 = new Date("2026-11-26T10:00:00.000Z");
    assert.equal(flushPendingMonitors(store, t0), 1, "newest is processed first");

    // Re-buffer the item that already has a task; the next tick must skip it.
    store.addPending(monitor.id, {
      sourceId: source.id,
      sourceName: source.name,
      externalId: "newer",
      title: "title-newer",
      url: "https://example.com/newer",
      publishedAt: "2026-11-26T00:00:00.000Z",
      discoveredAt: t0.toISOString(),
    });

    assert.equal(flushPendingMonitors(store, new Date(t0.getTime() + 61 * 60_000)), 1, "processes the fresh item");
    assert.equal(store.getMonitor(monitor.id)?.pending?.length ?? 0, 0);
  } finally {
    close(store, dir);
  }
});

test("the inbox query filters by status, source and text, and paginates", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    addMonitor(store, immediate, true);
    ingestItems(store, source, [item("alpha"), item("beta"), item("gamma"), item("delta"), item("epsilon")]);

    const first = queryEvents(store, { limit: 2, offset: 0 });
    assert.equal(first.total, 5);
    assert.equal(first.events.length, 2);

    const last = queryEvents(store, { limit: 2, offset: 4 });
    assert.equal(last.events.length, 1);
    assert.equal(last.total, 5);

    assert.equal(queryEvents(store, { status: "routed" }).total, 5);
    assert.equal(queryEvents(store, { status: "new" }).total, 0);
    assert.equal(queryEvents(store, { sourceId: source.id }).total, 5);
    assert.equal(queryEvents(store, { sourceId: "missing" }).total, 0);

    const search = queryEvents(store, { q: "gamma" });
    assert.equal(search.total, 1);
    assert.match(search.events[0].title, /gamma/);
  } finally {
    close(store, dir);
  }
});

test("manual routing hands selected inbox items to a monitor and stays idempotent", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    // Ingest while nothing is watching: both events end up "ignored".
    ingestItems(store, source, [item("a"), item("b")]);
    const ids = listEvents(store).map((event) => event.id);
    assert.equal(ids.length, 2);
    assert.ok(listEvents(store).every((event) => event.status === "ignored"));

    const monitor = addMonitor(store, immediate, true);
    const first = routeEventsToMonitor(store, ids, monitor.id);
    assert.deepEqual(first, { created: 2, skipped: 0, missing: 0 });
    assert.equal(store.listTasks().length, 2);
    assert.ok(listEvents(store).every((event) => event.status === "routed" && event.routedCount === 1));

    const again = routeEventsToMonitor(store, ids, monitor.id);
    assert.deepEqual(again, { created: 0, skipped: 2, missing: 0 });
    assert.equal(store.listTasks().length, 2, "manual routing never duplicates a task");

    const missing = routeEventsToMonitor(store, ["evt_missing"], monitor.id);
    assert.deepEqual(missing, { created: 0, skipped: 0, missing: 1 });
  } finally {
    close(store, dir);
  }
});

test("manual routing rejects an unknown monitor", () => {
  const { store, dir } = fixture();
  try {
    assert.throws(() => routeEventsToMonitor(store, ["evt_x"], "mon_missing"), /monitor not found/);
  } finally {
    close(store, dir);
  }
});

test("daily caps stop task creation without losing buffered items", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    const monitor = addMonitor(store, { ...limited, topK: 5, maxTasksPerDay: 1 }, true);
    ingestItems(store, source, [item("a"), item("b")]);
    assert.equal(flushPendingMonitors(store, new Date()), 1);
    assert.equal(store.getMonitor(monitor.id)?.pending?.length, 1);
    const later = new Date(Date.now() + 2 * 60 * 60_000);
    assert.equal(flushPendingMonitors(store, later), 0, "daily capacity is exhausted");
  } finally {
    close(store, dir);
  }
});
