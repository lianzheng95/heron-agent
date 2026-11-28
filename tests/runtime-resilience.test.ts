import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { claimNextTask, completeTask, extendLease, reconcileTasks } from "../server/queue.js";
import { drainOutbox, listOutbox, recordTaskResult, recoverStaleSending } from "../server/outbox.js";
import type { Notifier } from "../server/outbox.js";
import type { Task } from "../server/types.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-resilience-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function addTask(store: Store, monitorId: string | undefined, id: string) {
  return store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: id,
    title: `title-${id}`,
    url: `https://example.com/${id}`,
  })!;
}

test("a slept laptop does not requeue work whose child is still alive", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    addTask(store, monitor.id, "a");
    const claimed = claimNextTask(store, "runtime:1", { leaseMs: 1_000 });
    assert.ok(claimed);

    const now = new Date(Date.now() + 10_000);
    // Lease expired, but this process still owns a live child for it.
    const kept = reconcileTasks(store, now, 3, { alive: () => true });
    assert.equal(kept.requeued, 0);
    assert.equal(kept.failed, 0);
    const after = store.getTask(claimed.id)!;
    assert.equal(after.status, "running");
    assert.ok(Date.parse(after.leaseExpiresAt!) > now.getTime(), "the lease is renewed instead");

    // Without a live child the same row is requeued once its renewed lease lapses.
    const later = new Date(now.getTime() + 24 * 60 * 60_000);
    const reclaimed = reconcileTasks(store, later, 3, { alive: () => false });
    assert.equal(reclaimed.requeued, 1);
    assert.equal(store.getTask(claimed.id)!.status, "queued");
  } finally {
    close(store, dir);
  }
});

test("one monitor's backlog cannot starve another monitor", () => {
  const { store, dir } = fixture();
  try {
    const noisy = store.addMonitor({ name: "noisy", intent: "i", sourceIds: ["arxiv-ai"] });
    const quiet = store.addMonitor({ name: "quiet", intent: "i", sourceIds: ["arxiv-ai"] });
    for (let index = 0; index < 60; index += 1) addTask(store, noisy.id, `noisy-${index}`);
    store.updateMonitor(noisy.id, { enabled: false });
    const quietTask = addTask(store, quiet.id, "quiet-1");

    const claimed = claimNextTask(store, "runtime:1", { leaseMs: 60_000 });
    assert.ok(claimed, "a runnable task is found past the 50-row window");
    assert.equal(claimed.id, quietTask.id);
  } finally {
    close(store, dir);
  }
});

test("a review task that is already running still respects the per-monitor limit", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
    addTask(store, monitor.id, "a");
    addTask(store, monitor.id, "b");
    const first = claimNextTask(store, "runtime:1", { leaseMs: 60_000 });
    assert.ok(first);
    assert.equal(claimNextTask(store, "runtime:1", { leaseMs: 60_000 }), undefined);
    assert.equal(extendLease(store, first.id, "runtime:2"), false, "another owner cannot renew it");
    completeTask(store, first.id, { status: "done", summary: "ok" });
  } finally {
    close(store, dir);
  }
});

function doneTask(store: Store, monitorId: string, key: string, summary: string): Task {
  const task = store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: key,
    title: `论文 ${key}`,
    url: `https://example.com/${key}`,
  })!;
  return store.updateTask(task.id, { status: "done", summary })!;
}

/** Produce one draft outbox message through the real code path. */
function seedMessage(store: Store): string {
  const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
  recordTaskResult(store, doneTask(store, monitor.id, `k-${Math.random()}`, "摘要"), {
    now: new Date(Date.now() - 120_000),
    windowMs: 0,
  });
  const message = listOutbox(store)[0];
  assert.ok(message, "a draft message exists");
  return message.id;
}

test("a crash mid-delivery returns the message to the queue instead of losing it", async () => {
  const { store, dir } = fixture();
  try {
    const id = seedMessage(store);
    // Simulate the process dying after claiming the row.
    store.db.run(
      "UPDATE outbox SET status = 'sending', next_attempt_at = ? WHERE id = ?",
      new Date(Date.now() - 60_000).toISOString(),
      id,
    );
    const reclaimed = recoverStaleSending(store);
    assert.equal(reclaimed, 1);
    assert.equal(store.db.get<{ status: string }>("SELECT status FROM outbox WHERE id = ?", id)!.status, "draft");

    const sent: string[] = [];
    const notifier: Notifier = {
      send(message) {
        sent.push(message.title);
      },
    };
    const result = await drainOutbox(store, notifier, { windowMs: 0 });
    assert.equal(result.sent, 1);
    assert.equal(sent.length, 1);
  } finally {
    close(store, dir);
  }
});

test("two concurrent drains deliver an aggregated message exactly once", async () => {
  const { store, dir } = fixture();
  try {
    seedMessage(store);
    const sent: string[] = [];
    const notifier: Notifier = {
      async send(message) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        sent.push(message.title);
      },
    };
    const [first, second] = await Promise.all([
      drainOutbox(store, notifier, { windowMs: 0 }),
      drainOutbox(store, notifier, { windowMs: 0 }),
    ]);
    assert.equal(sent.length, 1, "the claim is atomic");
    assert.equal(first.sent + second.sent, 1);
  } finally {
    close(store, dir);
  }
});
