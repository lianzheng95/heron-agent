import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { createMemoryNotifier, listOutbox } from "../server/outbox.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-cap-"));
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function seedOverCap(store: Store): void {
  const today = new Date().toISOString();
  store.updateSettings({ dailyCostCapUsd: 0.01, demoMode: true });
  store.db.run(
    "INSERT INTO runs (id, task_id, status, provider, model, steps, input_tokens, output_tokens, cost_usd, started_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    "run_cap_test",
    "task_cap_test",
    "completed",
    "deepseek",
    "deepseek-flash",
    1,
    10,
    5,
    0.02,
    today,
  );
}

test("the daily cap notice is persisted and not repeated after a restart", async () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    seedOverCap(store);
    const first = new Runtime(store, { notifier: createMemoryNotifier(), tickMs: 20, pollMs: 60_000 });
    first.start();
    for (let i = 0; i < 40; i += 1) {
      if (listOutbox(store).some((row) => row.title.includes("每日花费上限"))) break;
      await sleep(25);
    }
    first.stop();
    const noticed = listOutbox(store).filter((row) => row.title.includes("每日花费上限"));
    assert.equal(noticed.length, 1, "one notice in the first process");
    assert.equal(store.db.getMeta("cost_cap_notice_day") !== undefined, true, "day persisted in meta");

    const second = new Runtime(store, { notifier: createMemoryNotifier(), tickMs: 20, pollMs: 60_000 });
    second.start();
    await sleep(300);
    second.stop();
    assert.equal(listOutbox(store).filter((row) => row.title.includes("每日花费上限")).length, 1, "restart must not notify twice");

    // A new local day may notify once more.
    store.db.setMeta("cost_cap_notice_day", new Date(Date.now() - 86_400_000).toISOString());
    const third = new Runtime(store, { notifier: createMemoryNotifier(), tickMs: 20, pollMs: 60_000 });
    third.start();
    for (let i = 0; i < 40; i += 1) {
      if (listOutbox(store).filter((row) => row.title.includes("每日花费上限")).length >= 2) break;
      await sleep(25);
    }
    third.stop();
    assert.equal(listOutbox(store).filter((row) => row.title.includes("每日花费上限")).length, 2, "a new day notifies again");

    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
