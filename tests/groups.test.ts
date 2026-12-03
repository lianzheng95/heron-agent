import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildMonitorBundle, importMonitorBundle } from "../server/portable.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-groups-"));
  return { store: new Store(dir), dir };
}

test("monitor groups are stored, updated and cleared", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"], group: "论文" });
    assert.equal(monitor.group, "论文");
    assert.equal(store.getMonitor(monitor.id)?.group, "论文");

    store.updateMonitor(monitor.id, { group: "研究" });
    assert.equal(store.getMonitor(monitor.id)?.group, "研究");

    store.updateMonitor(monitor.id, { group: "" });
    assert.equal(store.getMonitor(monitor.id)?.group, undefined, "empty string clears the group");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("groups survive a reopen", () => {
  const { store, dir } = fixture();
  const monitor = store.addMonitor({ name: "事故", intent: "i", sourceIds: ["arxiv-ai"], group: "运维" });
  store.close();
  const reopened = new Store(dir);
  try {
    assert.equal(reopened.getMonitor(monitor.id)?.group, "运维");
  } finally {
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("groups can be paused and resumed in bulk", () => {
  const { store, dir } = fixture();
  try {
    const papers = store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"], group: "论文" });
    const blog = store.addMonitor({ name: "博客", intent: "i", sourceIds: ["arxiv-ai"], group: "论文" });
    const ops = store.addMonitor({ name: "事故", intent: "i", sourceIds: ["arxiv-ai"], group: "运维" });
    assert.equal(store.getMonitor(ops.id)?.enabled, true);

    const paused = store.setMonitorsEnabled([papers.id, blog.id], false);
    assert.deepEqual(paused.updated.sort(), [papers.id, blog.id].sort());
    assert.equal(store.getMonitor(papers.id)?.enabled, false);
    assert.equal(store.getMonitor(blog.id)?.enabled, false);
    assert.equal(store.getMonitor(ops.id)?.enabled, true, "other groups are untouched");

    store.setMonitorsEnabled([papers.id, blog.id], true);
    assert.equal(store.getMonitor(papers.id)?.enabled, true);

    const missing = store.setMonitorsEnabled([papers.id, "mon_nope"], false);
    assert.deepEqual(missing.missing, ["mon_nope"]);
    assert.deepEqual(missing.updated, [papers.id]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("groups travel with shared monitor configs", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"], group: "论文" });
    const bundle = buildMonitorBundle(store, monitor.id);
    assert.equal(bundle.monitor.group, "论文");

    const imported = importMonitorBundle(store, JSON.parse(JSON.stringify(bundle)));
    assert.equal(imported.monitor.group, "论文");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
