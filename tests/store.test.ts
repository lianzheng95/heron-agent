import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-store-"));
}

function withStore(fn: (store: Store) => void | Promise<void>): Promise<void> {
  const dir = tempDir();
  const store = new Store(dir);
  return Promise.resolve()
    .then(() => fn(store))
    .finally(() => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("a fresh store seeds sources, no monitors, and one welcome message", () =>
  withStore((store) => {
    const state = store.state;
    assert.equal(state.version, 2);
    assert.ok(state.sources.length >= 2, "built-in sources are seeded");
    assert.equal(state.monitors.length, 0, "no default monitors");
    assert.equal(state.tasks.length, 0);
    assert.equal(state.chat.length, 1);
  }));

test("monitors, pending items and enabled state survive a reload", () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    const source = store.getSource("arxiv-ai")!;
    const monitor = store.addMonitor({ name: "暂停的监控", intent: "暂时不看", sourceIds: [source.id], enabled: false });
    store.addPending(monitor.id, {
      sourceId: source.id,
      sourceName: source.name,
      externalId: "2611.00001",
      title: "A paper",
      url: "https://arxiv.org/abs/2611.00001",
      discoveredAt: new Date().toISOString(),
    });
    store.close();

    const reloaded = new Store(dir);
    const restored = reloaded.getMonitor(monitor.id);
    assert.ok(restored);
    assert.equal(restored.enabled, false);
    assert.equal(restored.pending?.length, 1);
    assert.equal(reloaded.state.monitors.length, 1, "empty monitors are not re-seeded");
    reloaded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("updating a monitor re-normalizes the volume policy and can clear pending", () =>
  withStore((store) => {
    const source = store.getSource("arxiv-ai")!;
    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: [source.id] });
    store.addPending(monitor.id, {
      sourceId: source.id,
      sourceName: source.name,
      externalId: "x",
      title: "t",
      url: "https://example.com/x",
      discoveredAt: new Date().toISOString(),
    });

    const updated = store.updateMonitor(monitor.id, {
      name: "renamed",
      volume: { mode: "immediate", minIntervalMinutes: 5, topK: 3, maxTasksPerDay: 7 },
      clearPending: true,
    });
    assert.equal(updated?.name, "renamed");
    assert.equal(updated?.volume.mode, "immediate");
    assert.equal(updated?.volume.maxTasksPerDay, 7);
    assert.equal(updated?.pending, undefined);
  }));

test("source seen keys dedupe and expose a bounded recent window", () =>
  withStore((store) => {
    const source = store.getSource("arxiv-ai")!;
    assert.equal(store.hasSeen(source.id, "2611.00001"), false);
    store.markSeen(source.id, "2611.00001");
    assert.equal(store.hasSeen(source.id, "2611.00001"), true);

    for (let index = 0; index < 40; index += 1) store.markSeen(source.id, `id-${index}`);
    const recent = store.getSource(source.id)!.seen ?? [];
    assert.equal(recent.length, 20, "only a window of recent keys is exposed");
    assert.ok(recent.includes("id-39"));
  }));

test("task insertion is idempotent per monitor and external id", () =>
  withStore((store) => {
    const source = store.getSource("arxiv-ai")!;
    const monitor = store.addMonitor({ name: "m", intent: "i", sourceIds: [source.id] });
    const input = {
      monitorId: monitor.id,
      sourceId: source.id,
      sourceName: source.name,
      externalId: "2611.00001",
      title: "A paper",
      url: "https://arxiv.org/abs/2611.00001",
    };
    const first = store.insertTask(input);
    const second = store.insertTask(input);
    assert.ok(first);
    assert.equal(second, undefined, "duplicate (monitor, externalId) is rejected");
    assert.equal(store.listTasks().length, 1);
  }));

test("cancelling and retrying a task round-trips through the database", () =>
  withStore((store) => {
    const source = store.getSource("arxiv-ai")!;
    const task = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "manual-1",
      title: "manual",
      url: "https://example.com/manual",
    })!;
    store.updateTask(task.id, {
      status: "cancelled",
      cancelReason: "user_cancelled",
      leaseOwner: "runtime:test",
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    let current = store.getTask(task.id)!;
    assert.equal(current.status, "cancelled");
    assert.equal(current.cancelReason, "user_cancelled");

    store.updateTask(task.id, {
      status: "queued",
      cancelReason: undefined,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      attempts: 0,
    });
    current = store.getTask(task.id)!;
    assert.equal(current.status, "queued");
    assert.equal(current.leaseOwner, undefined);
    assert.equal(current.attempts, 0);
  }));

test("imports a legacy state.json once and keeps the old file as .migrated", () => {
  const dir = tempDir();
  try {
    const legacy = {
      version: 1,
      sources: [
        { id: "legacy-rss", name: "Legacy", type: "rss", config: { url: "https://example.com/feed.xml" }, seen: ["k1", "k2"] },
      ],
      monitors: [
        {
          id: "mon-legacy",
          name: "旧监控",
          intent: "旧意图",
          sourceIds: ["legacy-rss"],
          enabled: true,
          createdAt: "2026-11-20T00:00:00.000Z",
          volume: { mode: "rate_limited", minIntervalMinutes: 30, topK: 2, maxTasksPerDay: 10 },
          pending: [],
        },
      ],
      tasks: [
        {
          id: "task-legacy",
          monitorId: "mon-legacy",
          sourceId: "legacy-rss",
          sourceName: "Legacy",
          externalId: "item-1",
          title: "旧任务",
          url: "https://example.com/1",
          status: "done",
          summary: "旧摘要",
          createdAt: "2026-11-20T01:00:00.000Z",
        },
      ],
      chat: [{ id: "msg-1", role: "assistant", text: "hi", createdAt: "2026-11-20T00:00:00.000Z" }],
      settings: { provider: "deepseek", model: "deepseek-flash", demoMode: true },
    };
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(legacy), "utf8");

    const store = new Store(dir);
    assert.equal(store.getSource("legacy-rss")?.config.url, "https://example.com/feed.xml");
    assert.equal(store.hasSeen("legacy-rss", "k1"), true);
    assert.equal(store.getMonitor("mon-legacy")?.volume.topK, 2);
    assert.equal(store.getTask("task-legacy")?.status, "done");
    assert.equal(store.getSettings().demoMode, true);
    assert.equal(store.listSources().length, 1, "defaults are not merged into an imported profile");
    assert.equal(fs.existsSync(path.join(dir, "state.json")), false);
    assert.equal(fs.existsSync(path.join(dir, "state.json.migrated")), true);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reopening an existing database does not duplicate settings or seed data", () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    store.addMonitor({ name: "m", intent: "i", sourceIds: [store.getSource("arxiv-ai")!.id] });
    store.close();

    const reopened = new Store(dir);
    assert.equal(reopened.listSources().length, 2);
    assert.equal(reopened.listMonitors().length, 1);
    assert.equal(reopened.listChat().length, 1);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor delivery policy and capability bundle round-trip", () =>
  withStore((store) => {
    const source = store.getSource("arxiv-ai")!;
    const monitor = store.addMonitor({
      name: "m",
      intent: "i",
      sourceIds: [source.id],
      tools: ["web_fetch"],
      output: { channel: "webhook", webhookUrl: "https://hooks.example.com/x", notify: "approval" },
    });
    const restored = store.getMonitor(monitor.id)!;
    assert.deepEqual(restored.tools, ["web_fetch"]);
    assert.equal(restored.output?.channel, "webhook");
    assert.equal(restored.output?.notify, "approval");

    const updated = store.updateMonitor(monitor.id, { tools: ["citations_lookup"], output: { channel: "local", notify: "always" } })!;
    assert.deepEqual(updated.tools, ["citations_lookup"]);
    assert.equal(updated.output?.channel, "local");
    assert.equal(updated.output?.webhookUrl, undefined);
  }));

test("retention removes old terminal tasks but keeps live work and recent rows", () =>
  withStore((store) => {
    const source = store.getSource("arxiv-ai")!;
    const old = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "old-done",
      title: "old",
      url: "https://example.com/old",
    })!;
    store.updateTask(old.id, { status: "done", finishedAt: "2020-01-01T00:00:00.000Z" });
    store.db.run("UPDATE tasks SET created_at = ? WHERE id = ?", "2020-01-01T00:00:00.000Z", old.id);

    const oldQueued = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "old-queued",
      title: "queued",
      url: "https://example.com/queued",
    })!;
    store.db.run("UPDATE tasks SET created_at = ? WHERE id = ?", "2020-01-01T00:00:00.000Z", oldQueued.id);

    const recent = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "recent",
      title: "recent",
      url: "https://example.com/recent",
    })!;

    const result = store.pruneRetention({ taskDays: 90 }, new Date());
    assert.equal(result.tasks, 1);
    assert.equal(store.getTask(old.id), undefined);
    assert.ok(store.getTask(oldQueued.id), "queued work is never pruned");
    assert.ok(store.getTask(recent.id));
  }));

test("online backup produces a second database and keeps a bounded history", () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    store.addMonitor({ name: "m", intent: "i", sourceIds: [store.getSource("arxiv-ai")!.id] });
    const backupDir = path.join(dir, "backups");

    const first = store.backupTo(backupDir, new Date("2026-11-26T10:00:00.000Z"));
    assert.ok(fs.existsSync(first.path));
    assert.ok(first.bytes > 0);
    const second = store.backupTo(backupDir, new Date("2026-11-26T11:00:00.000Z"));
    assert.notEqual(first.path, second.path);

    assert.equal(store.pruneBackups(backupDir, 1), 1);
    assert.equal(fs.readdirSync(backupDir).filter((name) => name.endsWith(".db")).length, 1);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
