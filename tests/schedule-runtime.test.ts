import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { createMemoryNotifier } from "../server/outbox.js";

function fixture(): { store: Store; dir: string; runtime: Runtime } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-runtime-sched-"));
  const store = new Store(dir);
  store.updateSettings({ demoMode: true });
  const runtime = new Runtime(store, {
    tickMs: 40,
    pollMs: 60_000,
    demoRunMs: 5,
    notifier: createMemoryNotifier(),
    autoBackup: false,
  });
  return { store, dir, runtime };
}

function close(store: Store, dir: string, runtime: Runtime): void {
  runtime.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function waitFor(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("condition not met in time");
}

test("a due schedule becomes a manual task and is delivered by a demo worker", async () => {
  const { store, dir, runtime } = fixture();
  try {
    const schedule = store.addSchedule({ instruction: "总结昨天的结果", timeOfDay: "09:00", frequency: "daily" });
    // Make it due now, as if the clock had reached it.
    store.db.run("UPDATE schedules SET next_at = ? WHERE id = ?", new Date(Date.now() - 60_000).toISOString(), schedule.id);

    runtime.start();
    await waitFor(() => store.listTasks().some((task) => task.instruction === "总结昨天的结果"));

    const task = store.listTasks().find((item) => item.instruction === "总结昨天的结果")!;
    assert.equal(task.priority, 10);
    assert.equal(store.getSource(task.sourceId)?.type, "manual");

    await waitFor(() => store.getTask(task.id)?.status === "done");
    assert.match(store.getTask(task.id)?.summary ?? "", /演示摘要/);

    const advanced = store.getSchedule(schedule.id)!;
    assert.ok(new Date(advanced.nextAt).getTime() > Date.now(), "the schedule moved to its next occurrence");
    assert.equal(store.dueSchedules().length, 0);
  } finally {
    close(store, dir, runtime);
  }
});

test("a paused runtime claims nothing, and resuming drains the queue", async () => {
  const { store, dir, runtime } = fixture();
  try {
    store.updateSettings({ paused: true });
    const task = store.createManualTask({ instruction: "暂停期间不要执行" });
    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(store.getTask(task.id)?.status, "queued", "paused means no dispatch");

    store.updateSettings({ paused: false });
    await waitFor(() => store.getTask(task.id)?.status === "done");
  } finally {
    close(store, dir, runtime);
  }
});

test("the daily cost ceiling stops dispatch and warns once", async () => {
  const { store, dir, runtime } = fixture();
  try {
    // Fake today's spend above the ceiling.
    store.db.run(
      `INSERT INTO runs (id, task_id, status, provider, model, steps, input_tokens, output_tokens, cost_usd, started_at)
       VALUES ('run_fake', 'task_fake', 'completed', 'deepseek', 'deepseek-flash', 1, 0, 0, 9.5, ?)`,
      new Date().toISOString(),
    );
    store.updateSettings({ dailyCostCapUsd: 1 });
    const task = store.createManualTask({ instruction: "超过上限就不要跑" });
    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(store.getTask(task.id)?.status, "queued", "over the cap, nothing is claimed");

    await waitFor(() => store.db.count("outbox", "status = 'draft'") >= 1);
    const message = store.db.get<{ title: string }>("SELECT title FROM outbox ORDER BY created_at DESC LIMIT 1");
    assert.match(message?.title ?? "", /花费上限/);
  } finally {
    close(store, dir, runtime);
  }
});
