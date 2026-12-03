import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { createMemoryNotifier, drainOutbox, listOutbox } from "../server/outbox.js";
import { countEvents } from "../server/events.js";
import type { VolumePolicy } from "../server/types.js";

const immediate: VolumePolicy = { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 };

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-runtime-"));
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000, label = "condition"): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("runtime: poll -> inbox -> queue -> worker -> outbox -> progress, end to end", async () => {
  const dir = tempDir();
  const store = new Store(dir);
  const notifier = createMemoryNotifier();
  const runtime = new Runtime(store, {
    notifier,
    tickMs: 20,
    pollMs: 60_000,
    demoRunMs: 5,
    outboxWindowMs: 60_000,
  });

  try {
    store.updateSettings({ demoMode: true });
    const source = store.addSource({ name: "Demo feed", type: "demo", config: {} });
    const monitor = store.addMonitor({ name: "Demo monitor", intent: "总结条目", sourceIds: [source.id], volume: immediate });

    runtime.start();
    await waitFor(
      () => store.listTasks().filter((task) => task.status === "done").length === 3,
      8_000,
      "three demo tasks to finish",
    );

    const tasks = store.listTasks();
    assert.equal(tasks.length, 3);
    assert.ok(tasks.every((task) => task.status === "done" && task.summary?.includes("演示摘要")));
    assert.equal(countEvents(store), 3);
    assert.equal(store.db.count("events", "status = 'routed'"), 3);

    const runs = store.db.all<{ status: string; steps: number }>("SELECT * FROM runs ORDER BY started_at ASC");
    assert.equal(runs.length, 3);
    assert.ok(runs.every((run) => run.status === "completed"));

    const progress = fs.readFileSync(path.join(dir, "memory", "monitor", monitor.id, "PROGRESS.md"), "utf8");
    assert.equal(progress.trim().split("\n").length, 3);

    const draft = listOutbox(store);
    assert.equal(draft.length, 1, "three results are batched into one digest");
    assert.match(draft[0].title, /Demo monitor/);
    assert.equal((draft[0].body.match(/^- /gm) ?? []).length, 3);
    assert.equal(notifier.messages.length, 0, "nothing is delivered before the window closes");

    await drainOutbox(store, notifier, { windowMs: 0 });
    assert.equal(notifier.messages.length, 1);
    assert.equal(store.db.count("outbox", "status = 'sent'"), 1);

    const status = runtime.systemStatus();
    assert.equal(status.queue.queued, 0);
    assert.equal(status.queue.running, 0);
    assert.equal(status.events.total, 3);
    assert.ok(status.runs.lastHour >= 3);
    assert.equal(status.leases.length, 0, "no lease survives a finished run");
    assert.ok(status.timers.active >= 1, "the source keeps a poll timer");
    assert.equal(status.supervisor.running, false, "no supervisor pid in tests");
  } finally {
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime: a crashed run is requeued on boot and finishes without manual help", async () => {
  const dir = tempDir();
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), tickMs: 20, pollMs: 60_000, demoRunMs: 5 });

  try {
    store.updateSettings({ demoMode: true });
    const source = store.getSource("arxiv-ai")!;
    const orphan = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "orphan-1",
      title: "Interrupted item",
      url: "https://example.com/orphan",
    })!;
    // Simulate a process that died mid-run: status= running, lease expired.
    store.updateTask(orphan.id, {
      status: "running",
      leaseOwner: "runtime:dead",
      leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      startedAt: new Date(Date.now() - 120_000).toISOString(),
      attempts: 1,
    });

    runtime.start();
    await waitFor(() => store.getTask(orphan.id)?.status === "done", 5_000, "orphaned task to recover");

    const recovered = store.getTask(orphan.id)!;
    assert.equal(recovered.status, "done");
    assert.match(recovered.summary ?? "", /演示摘要/);
    assert.equal(recovered.leaseOwner, undefined);
    assert.equal(store.db.count("runs", "task_id = ?", orphan.id), 1);
  } finally {
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime: concurrent chat requests are serialized, not rejected", async () => {
  const dir = tempDir();
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), tickMs: 1_000, pollMs: 60_000 });

  try {
    store.updateSettings({ demoMode: true });
    const events: string[] = [];
    const emit = (event: Record<string, unknown>) => events.push(String(event.type));

    await Promise.all([
      runtime.chat("你好", emit),
      runtime.chat("再说一句", emit),
    ]);

    const chat = store.listChat();
    assert.equal(chat.filter((message) => message.role === "user").length, 2);
    assert.equal(chat.filter((message) => message.role === "assistant").length, 3, "welcome + two replies");
    assert.equal(events.filter((type) => type === "done").length, 2);
  } finally {
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime: disabling a monitor cancels its observation timer", async () => {
  const dir = tempDir();
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), tickMs: 20, pollMs: 60_000, demoRunMs: 1 });

  try {
    store.updateSettings({ demoMode: true });
    const source = store.addSource({ name: "Demo feed", type: "demo", config: {} });
    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: [source.id], volume: immediate });

    runtime.start();
    await waitFor(() => runtime.timers().some((timer) => timer.key === `source:${source.id}`), 2_000, "poll timer");
    store.updateMonitor(monitor.id, { enabled: false });
    await waitFor(() => runtime.timers().every((timer) => timer.key !== `source:${source.id}`), 2_000, "timer removal");
    assert.equal(runtime.systemStatus().timers.active, 0);
  } finally {
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
