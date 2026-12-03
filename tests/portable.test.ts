import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildMonitorBundle, cloneMonitor, importMonitorBundle } from "../server/portable.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-portable-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("a monitor exports its settings and sources", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({
      name: "论文速读",
      intent: "只挑 agent 论文，写 300 字摘要",
      sourceIds: ["arxiv-ai"],
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
      output: { channel: "local", notify: "always" },
      tools: ["fetch_url", "cite_count"],
    });
    const bundle = buildMonitorBundle(store, monitor.id, new Date("2026-11-27T00:00:00.000Z"));
    assert.equal(bundle.version, 1);
    assert.equal(bundle.monitor.name, "论文速读");
    assert.equal(bundle.monitor.intent, "只挑 agent 论文，写 300 字摘要");
    assert.equal(bundle.monitor.volume.mode, "rate_limited");
    assert.deepEqual(bundle.monitor.tools, ["fetch_url", "cite_count"]);
    assert.equal(bundle.sources.length, 1);
    assert.equal(bundle.sources[0].type, "arxiv");
    assert.ok(!JSON.stringify(bundle).includes("secret"), "no secrets are exported");
  } finally {
    close(store, dir);
  }
});

test("importing a bundle regenerates ids but keeps the settings", () => {
  const { store, dir } = fixture();
  try {
    const original = store.addMonitor({ name: "分享的任务", intent: "判断标准", sourceIds: ["arxiv-ai"] });
    const bundle = JSON.parse(JSON.stringify(buildMonitorBundle(store, original.id)));

    const imported = importMonitorBundle(store, bundle);
    assert.notEqual(imported.monitor.id, original.id);
    assert.equal(imported.monitor.name, "分享的任务");
    assert.equal(imported.monitor.intent, "判断标准");
    assert.equal(imported.monitor.enabled, true);
    // Source is reused rather than duplicated.
    assert.equal(imported.sources.length, 1);
    assert.equal(store.listSources().filter((source) => source.name === bundle.sources[0].name).length, 1);
  } finally {
    close(store, dir);
  }
});

test("invalid bundles are rejected without creating a monitor", () => {
  const { store, dir } = fixture();
  try {
    const before = store.listMonitors().length;
    assert.throws(() => importMonitorBundle(store, null), /不是有效的 JSON/);
    assert.throws(() => importMonitorBundle(store, { version: 2 }), /不支持的配置版本/);
    assert.throws(() => importMonitorBundle(store, { version: 1, monitor: { name: "" } }), /缺少关注任务名称/);
    assert.throws(
      () => importMonitorBundle(store, { version: 1, monitor: { name: "x", intent: "y" }, sources: [{ type: "webhook", name: "hook" }] }),
      /不支持导入的来源类型/,
    );
    assert.throws(
      () => importMonitorBundle(store, { version: 1, monitor: { name: "x", intent: "y" }, sources: [{ type: "rss", name: "bad", config: { url: "javascript:alert(1)" } }] }),
      /必须是 http/,
    );
    assert.equal(store.listMonitors().length, before);
  } finally {
    close(store, dir);
  }
});

test("webhook-like sources are omitted from shared configs to protect secrets", () => {
  const { store, dir } = fixture();
  try {
    const hook = store.addSource({
      name: "事故告警（飞书）",
      type: "feishu",
      config: { secret: "top-secret-token" },
    });
    const monitor = store.addMonitor({ name: "告警", intent: "i", sourceIds: ["arxiv-ai", hook.id] });
    const bundle = buildMonitorBundle(store, monitor.id);
    assert.deepEqual(bundle.sources.map((source) => source.type), ["arxiv"]);
    assert.deepEqual(bundle.omittedSources, ["事故告警（飞书）"]);
    assert.ok(!JSON.stringify(bundle).includes("top-secret-token"), "the secret never leaves the device");
  } finally {
    close(store, dir);
  }
});

test("cloning copies settings under a unique name", () => {
  const { store, dir } = fixture();
  try {
    const original = store.addMonitor({
      name: "论文速读",
      intent: "只挑 agent 论文",
      sourceIds: ["arxiv-ai"],
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
      output: { channel: "local", notify: "approval" },
      tools: ["fetch_url"],
    });
    const first = cloneMonitor(store, original.id);
    assert.notEqual(first.id, original.id);
    assert.equal(first.name, "论文速读（副本）");
    assert.equal(first.intent, "只挑 agent 论文");
    assert.deepEqual(first.sourceIds, original.sourceIds);
    assert.equal(first.volume.mode, "rate_limited");
    assert.equal(first.output?.notify, "approval");
    assert.deepEqual(first.tools, ["fetch_url"]);
    assert.equal(first.enabled, true);

    const second = cloneMonitor(store, original.id);
    assert.equal(second.name, "论文速读（副本） 2");
    assert.throws(() => cloneMonitor(store, "mon_missing"), /关注任务不存在/);
  } finally {
    close(store, dir);
  }
});

test("an imported bundle without sources still creates a monitor", () => {
  const { store, dir } = fixture();
  try {
    const imported = importMonitorBundle(store, {
      version: 1,
      monitor: { name: "手动任务", intent: "先建着，稍后接来源" },
      sources: [],
    });
    assert.equal(imported.monitor.sourceIds.length, 0);
    assert.equal(imported.sources.length, 0);
  } finally {
    close(store, dir);
  }
});

test("import keeps webhook output and validates tool names", () => {
  const { store, dir } = fixture();
  try {
    const original = store.addMonitor({
      name: "webhook monitor",
      intent: "i",
      sourceIds: ["arxiv-ai"],
      output: { channel: "webhook", notify: "approval", webhookUrl: "https://example.com/hook?token=abc" },
      tools: ["web_fetch", "remember"],
    });
    const bundle = JSON.parse(JSON.stringify(buildMonitorBundle(store, original.id)));
    const imported = importMonitorBundle(store, bundle);
    assert.equal(imported.monitor.output?.channel, "webhook");
    assert.equal(imported.monitor.output?.notify, "approval");
    assert.equal(imported.monitor.output?.webhookUrl, "https://example.com/hook?token=abc");
    assert.deepEqual(imported.monitor.tools, ["web_fetch", "remember"]);

    assert.throws(
      () => importMonitorBundle(store, { version: 1, monitor: { name: "x", intent: "y", output: { channel: "webhook" } }, sources: [] }),
      /webhookUrl/,
    );
    assert.throws(
      () => importMonitorBundle(store, { version: 1, monitor: { name: "x", intent: "y", tools: ["a"] }, sources: [] }),
      /未知工具/,
    );
    const many = importMonitorBundle(store, {
      version: 1,
      monitor: { name: "many tools", intent: "y", tools: ["web_fetch", "remember", "read_file", "web_search", "list_files"] },
      sources: [],
    });
    assert.equal(many.monitor.tools?.length, 4);
  } finally {
    close(store, dir);
  }
});

test("import keeps a Feishu delivery chat and drops it when no chat is named", () => {
  const { store, dir } = fixture();
  try {
    const original = store.addMonitor({
      name: "feishu monitor",
      intent: "i",
      sourceIds: ["arxiv-ai"],
      output: { channel: "feishu", notify: "always", chatId: "oc_123" },
    });
    const bundle = JSON.parse(JSON.stringify(buildMonitorBundle(store, original.id)));
    const imported = importMonitorBundle(store, bundle);
    assert.equal(imported.monitor.output?.channel, "feishu");
    assert.equal(imported.monitor.output?.chatId, "oc_123");

    const local = importMonitorBundle(store, {
      version: 1,
      monitor: { name: "no chat", intent: "y", output: { channel: "feishu", notify: "always" } },
      sources: [],
    });
    assert.equal(local.monitor.output?.channel, "local");
  } finally {
    close(store, dir);
  }
});
