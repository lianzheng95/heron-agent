import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import {
  cancelSourceTimers,
  dueTimers,
  ensureSourceTimers,
  getTimerByKey,
  jitterFor,
  markTimerFired,
  nextTimer,
  pullForwardSourceTimer,
  scheduleFollowup,
} from "../server/timers.js";

const POLL = 60_000;

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-timers-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("one poll timer exists per watched pollable source, and none for push sources", () => {
  const { store, dir } = fixture();
  try {
    assert.deepEqual(ensureSourceTimers(store, new Date(), POLL), { added: 0, removed: 0, kept: 0 });

    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    const push = store.addSource({ name: "hook", type: "webhook", config: { secret: "s".repeat(48) } });
    store.addMonitor({ name: "push", intent: "i", sourceIds: [push.id] });

    const result = ensureSourceTimers(store, new Date(), POLL);
    assert.equal(result.added, 1, "only the pollable source gets a timer");
    assert.ok(getTimerByKey(store, "source:arxiv-ai"));
    assert.equal(getTimerByKey(store, `source:${push.id}`), undefined);

    store.updateMonitor(monitor.id, { enabled: false });
    const removed = ensureSourceTimers(store, new Date(), POLL);
    assert.equal(removed.removed, 1);
    assert.equal(getTimerByKey(store, "source:arxiv-ai")?.status, "cancelled");
  } finally {
    close(store, dir);
  }
});

test("timers fire exactly when due and are pulled forward on demand", () => {
  const { store, dir } = fixture();
  try {
    store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    const now = new Date("2026-11-26T10:00:00.000Z");
    ensureSourceTimers(store, now, POLL);

    const timer = getTimerByKey(store, "source:arxiv-ai")!;
    assert.equal(timer.fireAt, now.toISOString(), "first observation is immediate");
    assert.equal(dueTimers(store, now).length, 1);
    assert.equal(dueTimers(store, new Date(now.getTime() - 1)).length, 0);

    pullForwardSourceTimer(store, "arxiv-ai", new Date(now.getTime() + 10_000));
    assert.equal(getTimerByKey(store, "source:arxiv-ai")?.fireAt, now.toISOString(), "already-due timers are left alone");
  } finally {
    close(store, dir);
  }
});

test("firing advances the interval and counts skipped periods instead of replaying them", () => {
  const { store, dir } = fixture();
  try {
    store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    const start = new Date("2026-11-26T10:00:00.000Z");
    ensureSourceTimers(store, start, POLL);
    const timer = getTimerByKey(store, "source:arxiv-ai")!;

    const fired = markTimerFired(store, timer, start);
    assert.equal(fired.firedCount, 1);
    assert.equal(fired.missedCount, 0);
    const next = Date.parse(fired.fireAt);
    assert.ok(next >= start.getTime() + POLL, "next fire is at least one interval out");
    assert.ok(next <= start.getTime() + POLL + jitterFor(timer.key, POLL));

    // The laptop slept for six intervals.
    const sleepy = new Date(next + 6 * POLL);
    const afterSleep = markTimerFired(store, { ...fired, fireAt: new Date(next).toISOString() }, sleepy);
    assert.equal(afterSleep.missedCount, 6, "six missed periods are recorded, not replayed");
    assert.ok(Date.parse(afterSleep.fireAt) > sleepy.getTime(), "the next fire is in the future");
    assert.equal(dueTimers(store, sleepy).length, 0, "no catch-up storm");
  } finally {
    close(store, dir);
  }
});

test("failures back off exponentially and are capped", () => {
  const { store, dir } = fixture();
  try {
    store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    const now = new Date("2026-11-26T10:00:00.000Z");
    ensureSourceTimers(store, now, POLL);
    const timer = getTimerByKey(store, "source:arxiv-ai")!;

    const first = markTimerFired(store, timer, now, { failed: true, failureCount: 1 });
    const second = markTimerFired(store, { ...first, fireAt: now.toISOString() }, now, { failed: true, failureCount: 2 });
    const capped = markTimerFired(store, { ...second, fireAt: now.toISOString() }, now, { failed: true, failureCount: 9 });

    const delay1 = Date.parse(first.fireAt) - now.getTime() - first.jitterMs;
    const delay2 = Date.parse(second.fireAt) - now.getTime() - second.jitterMs;
    const delayCapped = Date.parse(capped.fireAt) - now.getTime() - capped.jitterMs;
    assert.equal(delay1, POLL);
    assert.equal(delay2, POLL * 2);
    assert.equal(delayCapped, Math.min(POLL * 32, 60 * 60_000), "backoff never exceeds one hour");
  } finally {
    close(store, dir);
  }
});

test("follow-ups are one-shot timers", () => {
  const { store, dir } = fixture();
  try {
    const now = new Date("2026-11-26T10:00:00.000Z");
    const followup = scheduleFollowup(store, {
      key: "followup:task-1",
      fireAt: new Date(now.getTime() + 3 * 24 * 60 * 60_000),
      payload: { taskId: "task-1" },
    }, now);
    assert.equal(followup.kind, "followup");
    assert.equal(dueTimers(store, now).length, 0);
    assert.equal(nextTimer(store)?.key, "followup:task-1");

    const fired = markTimerFired(store, followup, new Date(now.getTime() + 4 * 24 * 60 * 60_000));
    assert.equal(fired.status, "done");
    assert.equal(listActive(store), 0);
  } finally {
    close(store, dir);
  }
});

test("re-enabling a monitor reactivates its timer instead of crashing on the unique key", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    const now = new Date("2026-11-26T10:00:00.000Z");
    ensureSourceTimers(store, now, POLL);
    store.updateMonitor(monitor.id, { enabled: false });
    ensureSourceTimers(store, now, POLL);
    assert.equal(getTimerByKey(store, "source:arxiv-ai")?.status, "cancelled");

    store.updateMonitor(monitor.id, { enabled: true });
    assert.doesNotThrow(() => ensureSourceTimers(store, now, POLL));
    assert.equal(getTimerByKey(store, "source:arxiv-ai")?.status, "active");
    assert.equal(listActive(store), 1);
  } finally {
    close(store, dir);
  }
});

test("jitter is deterministic and bounded", () => {
  const a = jitterFor("source:arxiv-ai", POLL);
  const b = jitterFor("source:arxiv-ai", POLL);
  assert.equal(a, b);
  assert.ok(a >= 0 && a <= POLL * 0.15);
  assert.notEqual(jitterFor("source:a", POLL), jitterFor("source:b", POLL));
});

test("cancelling all source timers leaves follow-ups alone", () => {
  const { store, dir } = fixture();
  try {
    store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    ensureSourceTimers(store, new Date(), POLL);
    scheduleFollowup(store, { key: "followup:x", fireAt: new Date(Date.now() + 60_000) });
    cancelSourceTimers(store);
    assert.equal(listActive(store), 1);
    assert.equal(nextTimer(store)?.key, "followup:x");
  } finally {
    close(store, dir);
  }
});

function listActive(store: Store): number {
  return store.db.count("timers", "status = 'active'");
}
