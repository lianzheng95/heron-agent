import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import {
  claimNextTask,
  completeTask,
  extendLease,
  finishRun,
  queueStats,
  reconcileTasks,
  scheduleRetryAfterRejection,
  startRun,
} from "../server/queue.js";

function fixture(): { store: Store; dir: string; monitorId: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-queue-"));
  const store = new Store(dir);
  const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: ["arxiv-ai"] });
  return { store, dir, monitorId: monitor.id };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function addTask(store: Store, monitorId: string, id: string) {
  return store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: id,
    title: `title-${id}`,
    url: `https://example.com/${id}`,
  })!;
}

test("claiming takes a lease, increments attempts, and serializes a monitor", () => {
  const { store, dir, monitorId } = fixture();
  try {
    addTask(store, monitorId, "a");
    addTask(store, monitorId, "b");

    const first = claimNextTask(store, "runtime:1", { leaseMs: 60_000 });
    assert.ok(first);
    assert.equal(first.status, "running");
    assert.equal(first.leaseOwner, "runtime:1");
    assert.equal(first.attempts, 1);
    assert.ok(Date.parse(first.leaseExpiresAt!) > Date.now());

    const second = claimNextTask(store, "runtime:1", { leaseMs: 60_000 });
    assert.equal(second, undefined, "one running task per monitor");

    completeTask(store, first.id, { status: "done", summary: "ok" });
    const third = claimNextTask(store, "runtime:1", { leaseMs: 60_000 });
    assert.ok(third, "the next queued task runs after the first completes");
    assert.notEqual(third.id, first.id);
  } finally {
    close(store, dir);
  }
});

test("tasks of a disabled monitor are not claimable", () => {
  const { store, dir, monitorId } = fixture();
  try {
    addTask(store, monitorId, "a");
    store.updateMonitor(monitorId, { enabled: false });
    assert.equal(claimNextTask(store, "runtime:1"), undefined);
    store.updateMonitor(monitorId, { enabled: true });
    assert.ok(claimNextTask(store, "runtime:1"));
  } finally {
    close(store, dir);
  }
});

test("lease extension is owner-scoped", () => {
  const { store, dir, monitorId } = fixture();
  try {
    addTask(store, monitorId, "a");
    const task = claimNextTask(store, "runtime:1", { leaseMs: 10_000 })!;
    const original = Date.parse(task.leaseExpiresAt!);

    assert.equal(extendLease(store, task.id, "runtime:2", 60_000), false, "another process cannot steal the lease");
    assert.equal(extendLease(store, task.id, "runtime:1", 60_000), true);
    assert.ok(Date.parse(store.getTask(task.id)!.leaseExpiresAt!) > original);
  } finally {
    close(store, dir);
  }
});

test("reconcile requeues expired leases and fails only after max attempts", () => {
  const { store, dir, monitorId } = fixture();
  try {
    const first = addTask(store, monitorId, "a");
    store.updateTask(first.id, {
      status: "running",
      leaseOwner: "runtime:dead",
      leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      attempts: 1,
      startedAt: new Date(Date.now() - 120_000).toISOString(),
    });
    const second = addTask(store, monitorId, "b");
    store.updateTask(second.id, {
      status: "running",
      leaseOwner: "runtime:dead",
      leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      attempts: 3,
    });
    const alive = addTask(store, monitorId, "c");
    store.updateTask(alive.id, {
      status: "running",
      leaseOwner: "runtime:alive",
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      attempts: 1,
    });

    const result = reconcileTasks(store, new Date(), 3);
    assert.deepEqual(result, { requeued: 1, failed: 1 });
    assert.equal(store.getTask(first.id)?.status, "queued");
    assert.equal(store.getTask(first.id)?.leaseOwner, undefined);
    assert.equal(store.getTask(second.id)?.status, "failed");
    assert.match(store.getTask(second.id)?.error ?? "", /lease expired/);
    assert.equal(store.getTask(alive.id)?.status, "running", "a live lease is untouched");
  } finally {
    close(store, dir);
  }
});

test("completing a task maps every worker outcome and clears the lease", () => {
  const { store, dir, monitorId } = fixture();
  try {
    const done = addTask(store, monitorId, "done");
    claimNextTask(store, "runtime:1");
    completeTask(store, done.id, { status: "done", summary: "摘要" });
    assert.equal(store.getTask(done.id)?.status, "done");
    assert.equal(store.getTask(done.id)?.summary, "摘要");
    assert.equal(store.getTask(done.id)?.leaseOwner, undefined);

    const cancelled = addTask(store, monitorId, "cancelled");
    claimNextTask(store, "runtime:1");
    completeTask(store, cancelled.id, { status: "cancelled", reason: "not_relevant" });
    assert.equal(store.getTask(cancelled.id)?.status, "cancelled");
    assert.equal(store.getTask(cancelled.id)?.cancelReason, "not_relevant");

    const failed = addTask(store, monitorId, "failed");
    claimNextTask(store, "runtime:1");
    completeTask(store, failed.id, { status: "failed", error: "boom" });
    assert.equal(store.getTask(failed.id)?.status, "failed");
    assert.equal(store.getTask(failed.id)?.error, "boom");
  } finally {
    close(store, dir);
  }
});

test("a rejected task schedules a short retry for paced monitors", () => {
  const { store, dir, monitorId } = fixture();
  try {
    assert.equal(store.getMonitor(monitorId)?.volume.mode, "continuous", "arXiv analyses continuously by default");
    const task = addTask(store, monitorId, "a");
    const now = new Date("2026-11-26T10:00:00.000Z");

    assert.equal(scheduleRetryAfterRejection(store, task, { now, delayMs: 60_000 }), true);
    assert.equal(store.getMonitor(monitorId)?.retryAt, "2026-11-26T10:01:00.000Z");

    const immediate = store.addMonitor({
      name: "immediate",
      intent: "i",
      sourceIds: ["arxiv-ai"],
      volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 },
    });
    const immediateTask = addTask(store, immediate.id, "b");
    assert.equal(scheduleRetryAfterRejection(store, immediateTask, { now }), false);
    assert.equal(store.getMonitor(immediate.id)?.retryAt, undefined);

    const manual = store.insertTask({
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "manual",
      title: "manual",
      url: "https://example.com/manual",
    })!;
    assert.equal(scheduleRetryAfterRejection(store, manual, { now }), false, "manual tasks have no monitor");
  } finally {
    close(store, dir);
  }
});

test("run rows capture steps and cost for the cost panel", () => {  const { store, dir, monitorId } = fixture();
  try {
    const task = addTask(store, monitorId, "a");
    const claimed = claimNextTask(store, "runtime:1")!;
    const run = startRun(store, claimed, { provider: "deepseek", model: "deepseek-flash" });
    assert.equal(store.db.count("runs", "status = 'started'"), 1);

    finishRun(store, run.id, { status: "completed", steps: 4, inputTokens: 1000, outputTokens: 300, costUsd: 0.0004 });
    const row = store.db.get<{ status: string; steps: number; cost_usd: number }>("SELECT * FROM runs WHERE id = ?", run.id)!;
    assert.equal(row.status, "completed");
    assert.equal(row.steps, 4);
    assert.equal(row.cost_usd, 0.0004);
    assert.equal(task.id, claimed.id);

    completeTask(store, claimed.id, { status: "done", summary: "ok" });
    assert.deepEqual(queueStats(store), { queued: 0, running: 0, failedLastHour: 0 });
  } finally {
    close(store, dir);
  }
});
