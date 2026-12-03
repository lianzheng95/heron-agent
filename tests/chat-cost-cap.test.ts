import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";

test("chat usage counts toward the daily cost cap", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-chat-cap-"));
  const store = new Store(dir);
  const runtime = new Runtime(store);
  try {
    const now = new Date();
    store.updateSettings({ dailyCostCapUsd: 0.01 });
    const over = () => (runtime as unknown as { overDailyCap(day: Date): boolean }).overDailyCap(now);
    assert.equal(over(), false, "no spend is under the cap");

    store.addChat({ id: "chat-cost-1", role: "assistant", text: "x", createdAt: now.toISOString(), usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.02 } });
    assert.equal(over(), true, "chat-only spend above the cap stops dispatch");

    store.updateSettings({ dailyCostCapUsd: 0.05 });
    assert.equal(over(), false, "the cap comparison uses the new ceiling");

    store.addChat({ id: "chat-cost-2", role: "assistant", text: "y", createdAt: now.toISOString(), usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.04 } });
    assert.equal(over(), true, "multiple chat turns accumulate");
  } finally {
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the last-hour status and metric include chat spend", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-chat-hour-"));
  const store = new Store(dir);
  const runtime = new Runtime(store);
  try {
    assert.equal(runtime.systemStatus().runs.costLastHourUsd, 0);
    store.addChat({ id: "chat-hour-1", role: "assistant", text: "x", createdAt: new Date().toISOString(), usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0042 } });
    const status = runtime.systemStatus();
    assert.equal(status.runs.costLastHourUsd, 0.0042, "chat-only spend shows in the last-hour cost");
    assert.equal(status.runs.lastHour, 0, "the run counter itself still counts runs");
  } finally {
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
