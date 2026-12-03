import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-intent-"));
  return { store: new Store(dir), dir };
}

test("creating a monitor records the first intent version", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文", intent: "只挑 agent 论文", sourceIds: ["arxiv-ai"] });
    const history = store.listIntentHistory(monitor.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].intent, "只挑 agent 论文");
    assert.equal(history[0].source, "manual");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("only real intent changes add versions, with their source", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文", intent: "v1", sourceIds: ["arxiv-ai"] });
    store.updateMonitor(monitor.id, { name: "改名不影响" });
    assert.equal(store.listIntentHistory(monitor.id).length, 1, "renaming adds no version");

    store.updateMonitor(monitor.id, { intent: "v2", intentSource: "chat" });
    const history = store.listIntentHistory(monitor.id);
    assert.equal(history.length, 2);
    assert.equal(history[0].intent, "v2");
    assert.equal(history[0].source, "chat");
    assert.equal(history[1].intent, "v1");

    store.updateMonitor(monitor.id, { intent: "v2" });
    assert.equal(store.listIntentHistory(monitor.id).length, 2, "same intent is not duplicated");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("history keeps the last 20 versions and survives a reopen", () => {
  const { store, dir } = fixture();
  const monitor = store.addMonitor({ name: "论文", intent: "v0", sourceIds: ["arxiv-ai"] });
  for (let index = 1; index <= 25; index += 1) {
    store.updateMonitor(monitor.id, { intent: `v${index}` });
  }
  const history = store.listIntentHistory(monitor.id, 20);
  assert.equal(history.length, 20);
  assert.equal(history[0].intent, "v25");
  store.close();

  const reopened = new Store(dir);
  try {
    const persisted = reopened.listIntentHistory(monitor.id, 20);
    assert.equal(persisted.length, 20);
    assert.equal(persisted[0].intent, "v25");
    assert.ok(!persisted.some((entry) => entry.intent === "v0"), "oldest versions are pruned");
  } finally {
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("restoring a version keeps it in history with a restore source", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文", intent: "original", sourceIds: ["arxiv-ai"] });
    store.updateMonitor(monitor.id, { intent: "changed" });
    const original = store.listIntentHistory(monitor.id).find((entry) => entry.intent === "original")!;

    store.updateMonitor(monitor.id, { intent: original.intent, intentSource: "restore" });
    assert.equal(store.getMonitor(monitor.id)?.intent, "original");
    const history = store.listIntentHistory(monitor.id);
    assert.equal(history[0].source, "restore");
    assert.equal(history[0].intent, "original");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
