import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { assertPublicUrl, isPrivateIp } from "../server/net.js";
import { flushPendingMonitors } from "../server/events.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import type { Monitor as WebMonitor, Source as WebSource } from "../web/src/types.js";
import { normalizeOwner } from "../server/identity.js";
import { buildDigest } from "../server/digest.js";
import { findRelatedTasks } from "../server/related.js";
import { normalizeWebhookPayload } from "../server/webhook.js";
import { CONNECTORS, connectorById } from "../server/connectors.js";
import { sourceLabel } from "../server/weekly.js";
import { ensureSourceTimers, listTimers } from "../server/timers.js";
import { createMemoryNotifier } from "../server/outbox.js";
import { GATEWAY_TOOLS } from "../server/gateway.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-checkup-r3-"));
  const store = new Store(dir);
  return { dir, store };
}

function cleanup(store: Store, dir: string, runtime?: Runtime) {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

// Sample R3-01: SSRF IPv6 brackets, hex IPv4-mapped IPv6, link-local /10, multicast, expanded loopback
test("R3-01: SSRF guard blocks bracketed IPv6, hex IPv4-mapped loopback/metadata, fe80::/10, and multicast", async () => {
  for (const ip of [
    "::1",
    "[::1]",
    "0:0:0:0:0:0:0:1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "[::ffff:7f00:1]",
    "::ffff:a9fe:a9fe", // 169.254.169.254 metadata in hex IPv4-mapped IPv6
    "::ffff:0a00:0001", // 10.0.0.1
    "::ffff:c0a8:0101", // 192.168.1.1
    "fe90::1", // inside fe80::/10 link-local
    "febf::dead:beef", // upper bound of fe80::/10
    "ff02::1", // IPv6 multicast
  ]) {
    assert.equal(isPrivateIp(ip), true, `${ip} must be classified as private`);
  }

  for (const pub of ["8.8.8.8", "2606:4700:4700::1111", "::ffff:0808:0808"]) {
    assert.equal(isPrivateIp(pub), false, `${pub} must be classified as public`);
  }

  for (const blockedUrl of [
    "http://[::1]:8787/api/health",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://[fe90::1]/secret",
  ]) {
    await assert.rejects(assertPublicUrl(blockedUrl), /本地|私网/, `${blockedUrl} must be rejected`);
  }
});

// Sample R3-02: flushPendingMonitors must not stamp lastBatchAt on a second monitor whose batch had 0 new tasks
test("R3-02: flushPendingMonitors isolates per-monitor created counts so Monitor A does not stall Monitor B", () => {
  const { dir, store } = fixture();
  try {
    const monA = store.addMonitor({
      name: "监控 A",
      intent: "a",
      sourceIds: ["arxiv-ai"],
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
    });
    const monB = store.addMonitor({
      name: "监控 B",
      intent: "b",
      sourceIds: ["arxiv-ai"],
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
    });

    const now = new Date("2026-12-01T01:00:00.000Z");
    // Monitor A has 1 fresh pending item -> creates 1 task.
    store.addPending(monA.id, {
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "fresh-a-1",
      title: "Paper A",
      url: "https://arxiv.org/abs/2612.00001",
      discoveredAt: now.toISOString(),
    });
    // Monitor B has 1 pending item whose task ALREADY exists (will be deduplicated, 0 tasks created for B).
    store.insertTask({
      monitorId: monB.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "dup-b-1",
      title: "Dup B",
      url: "https://arxiv.org/abs/2612.00002",
    });
    // Insert a pending item that gets skipped by insertTask OR stale cleanup:
    // Directly test a monitor whose pending list is empty after dedupe vs race:
    // Add another monitor C with a fresh item? Actually test the exact branch where
    // Monitor B's selected item triggers INSERT OR IGNORE (0 new tasks created for B)
    // by inserting a task for B with the same externalId right before flush, wait:
    // flushPendingMonitors filters `existing`, so simulate a concurrent duplicate via a second pending item
    // with same externalId on two sources!
    const rss = store.addSource({ name: "RSS Mirror", type: "rss", config: { url: "https://example.com/rss" } });
    store.updateMonitor(monB.id, { sourceIds: ["arxiv-ai", rss.id] });
    // Put same externalId in pending under two different sources so `fresh` has 2 items, TopK=2 tries both, wait:
    // Better: monB already has task `dup-b-1`, and we verify lastBatchAt stays undefined for monB!
    store.addPending(monB.id, {
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "dup-b-1",
      title: "Dup B",
      url: "https://arxiv.org/abs/2612.00002",
      discoveredAt: now.toISOString(),
    });

    // Also test a monitor C where insertTask returns undefined for every selected item (race condition)
    const monC = store.addMonitor({
      name: "监控 C",
      intent: "c",
      sourceIds: ["arxiv-ai", rss.id],
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
    });
    store.addPending(monC.id, {
      sourceId: rss.id,
      sourceName: "RSS Mirror",
      externalId: "race-c-1",
      title: "Race C",
      url: "https://example.com/race-c",
      discoveredAt: now.toISOString(),
    });
    const origInsert = store.insertTask.bind(store);
    store.insertTask = ((input: Parameters<Store["insertTask"]>[0]) => {
      if (input.monitorId === monC.id) return undefined;
      return origInsert(input);
    }) as Store["insertTask"];

    const createdTotal = flushPendingMonitors(store, now);
    assert.equal(createdTotal, 1, "only Monitor A created a task");
    assert.equal(store.getMonitor(monA.id)?.lastBatchAt, now.toISOString(), "Monitor A consumes its interval");
    assert.equal(store.getMonitor(monB.id)?.lastBatchAt, undefined, "Monitor B must NOT have lastBatchAt stamped");
    assert.equal(
      store.getMonitor(monC.id)?.lastBatchAt,
      undefined,
      "Monitor C created 0 tasks and must NOT be stalled by Monitor A's created count",
    );
  } finally {
    cleanup(store, dir);
  }
});

// Sample R3-03: Frontend Monitor JSON config accepts every v0.7 plugin tool
test("R3-03: frontend parseMonitorConfig accepts all 21 v0.7 gateway plugin tools", () => {
  const source: WebSource = {
    id: "arxiv-ai",
    name: "arXiv",
    type: "arxiv",
    config: { query: "cat:cs.AI", maxItems: 5 },
    seen: [],
  };
  const monitor: WebMonitor = {
    id: "mon_1",
    name: "全插件监控",
    intent: "测试工具列表同步",
    sourceIds: ["arxiv-ai"],
    enabled: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
  };
  const json = JSON.stringify({
    ...monitor,
    tools: [...GATEWAY_TOOLS],
  });
  const parsed = parseMonitorConfig(json, monitor, [source]);
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  if (parsed.ok) {
    assert.deepEqual(parsed.config.tools, [...GATEWAY_TOOLS]);
  }
});

// Sample R3-04: normalizeOwner survives null/malformed bindings, strips unknown kinds, and deduplicates
test("R3-04: normalizeOwner safely ignores null/invalid bindings and deduplicates (kind, id) pairs", () => {
  const dirty = {
    name: "连政",
    bindings: [
      null,
      undefined,
      "bad-string",
      { kind: "unknown_app", id: "x1", verified: true, method: "code", at: "2026-12-01T00:00:00Z" },
      { kind: "feishu", id: "   ", verified: false, method: "claim", at: "2026-12-01T00:00:00Z" },
      { kind: "feishu", id: "ou_123", displayName: "张三", verified: true, method: "code", at: "2026-12-01T00:00:00Z" },
      { kind: "feishu", id: "ou_123", displayName: "重复张三", verified: false, method: "claim", at: "2026-12-01T00:01:00Z" },
      { kind: "email", id: "me@example.com", verified: false, method: "claim", at: "2026-12-01T00:00:00Z" },
    ],
  } as unknown as Parameters<typeof normalizeOwner>[0];

  const clean = normalizeOwner(dirty);
  assert.equal(clean.bindings?.length, 2);
  assert.equal(clean.bindings?.[0].kind, "feishu");
  assert.equal(clean.bindings?.[0].id, "ou_123");
  assert.equal(clean.bindings?.[0].displayName, "张三");
  assert.equal(clean.bindings?.[1].kind, "email");
});

// Sample R3-05: buildDigest rejects rolled-over invalid calendar dates (2026-02-31) and malformed date strings
test("R3-05: buildDigest rejects invalid calendar dates like 2026-02-31 and header-unsafe inputs", () => {
  const { dir, store } = fixture();
  try {
    for (const bad of ["2026-02-31", "2026-04-31", "2026-13-01", "2026-2-5", "2026-11-30\r\nX-Inject: 1", "not-a-date"]) {
      assert.throws(() => buildDigest(store, { date: bad }), /日期/, `${bad} must be rejected`);
    }
    const ok = buildDigest(store, { date: "2026-02-28" });
    assert.equal(ok.date, "2026-02-28");
  } finally {
    cleanup(store, dir);
  }
});

// Sample R3-06: findRelatedTasks finds exact same_item match even beyond the 80-row recent window
test("R3-06: findRelatedTasks finds exact external_id same_item history beyond the latest 80 tasks", () => {
  const { dir, store } = fixture();
  try {
    const mon = store.addMonitor({ name: "长期追踪", intent: "追踪历史", sourceIds: ["arxiv-ai"] });
    const oldTask = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "arxiv:2501.00001",
      title: "Foundational Agent Paper",
      url: "https://arxiv.org/abs/2501.00001",
    })!;
    store.updateTask(oldTask.id, {
      status: "done",
      summary: "旧版摘要结论",
      finishedAt: "2026-01-01T00:00:00.000Z",
    });

    // Insert 95 newer unrelated finished tasks to push oldTask past the 80-row window
    for (let i = 0; i < 95; i += 1) {
      const t = store.insertTask({
        monitorId: mon.id,
        sourceId: "arxiv-ai",
        sourceName: "arXiv",
        externalId: `unrelated-${i}`,
        title: `Unrelated Topic Number ${i}`,
        url: `https://arxiv.org/abs/2611.${String(i).padStart(5, "0")}`,
      })!;
      store.updateTask(t.id, {
        status: "done",
        summary: `summary ${i}`,
        finishedAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      });
    }

    const incoming = store.insertTask({
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "arxiv:2501.00001",
      title: "Completely Different Title For Same External ID",
      url: "https://arxiv.org/abs/2501.00001",
    })!;

    const related = findRelatedTasks(store, incoming, 3);
    assert.ok(
      related.some((r) => r.id === oldTask.id && r.reason === "same_item"),
      "exact external_id match beyond 80 tasks must still be found",
    );
  } finally {
    cleanup(store, dir);
  }
});

// Sample R3-07: Webhook dateValue drops unparseable strings so fallback timestamp fields work
test("R3-07: webhook normalizer ignores unparseable publishedAt and falls back to valid timestamp", () => {
  const items = normalizeWebhookPayload(
    {
      id: "evt-date-fallback",
      title: "Deploy Notice",
      text: "Release v0.7 deployed",
      publishedAt: "not-a-valid-date",
      timestamp: 1764547200, // 2025-12-01T00:00:00.000Z
    },
    "auto",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].publishedAt, new Date(1764547200 * 1000).toISOString());

  const noValidDate = normalizeWebhookPayload(
    { id: "evt-no-date", title: "No Date", text: "Hello", publishedAt: "garbage" },
    "auto",
  );
  assert.equal(noValidDate[0].publishedAt, undefined);
});

// Sample R3-08: Push platform connectors have distinct human-readable labels
test("R3-08: push connectors expose distinct platform labels instead of identical '推送入口'", () => {
  const pushIds = ["webhook", "slack", "email", "wecom", "dingtalk", "ruliu"] as const;
  const labels = pushIds.map((id) => connectorById(id)?.label);
  assert.equal(labels.every(Boolean), true);
  assert.equal(new Set(labels).size, pushIds.length, "every push platform must have a unique label");
  assert.equal(connectorById("slack")?.label, "Slack");
  assert.equal(connectorById("wecom")?.label, "企业微信");
  assert.equal(connectorById("dingtalk")?.label, "钉钉");
  assert.ok(CONNECTORS.length >= 11);
});

// Sample R3-09: Weekly report sourceLabel groups wechat and alipay sources by kind
test("R3-09: weekly report sourceLabel categorizes wechat and alipay source plugins", () => {
  assert.equal(sourceLabel("wechat", "工作群归档"), "微信归档");
  assert.equal(sourceLabel("alipay", "2026年11月账单"), "支付宝账单");
  assert.equal(sourceLabel("calendar", "Google 日历"), "日历");
  assert.equal(sourceLabel("arxiv", "arXiv cs.AI"), "arXiv");
});

// Sample R3-10: Disabling a plugin cancels its source polling timer immediately; re-enabling restores it
test("R3-10: ensureSourceTimers cancels polling timers for disabled plugins and restores them when re-enabled", () => {
  const { dir, store } = fixture();
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  try {
    const rss = store.addSource({
      name: "Tech Blog",
      type: "rss",
      config: { url: "https://example.com/feed.xml", maxItems: 4 },
    });
    store.addMonitor({ name: "RSS 盯盘", intent: "看技术博客", sourceIds: [rss.id], enabled: true });

    const checkEnabled = (type: Parameters<typeof runtime.plugins.sourceEnabled>[0]) => runtime.plugins.sourceEnabled(type);
    const now = new Date("2026-12-01T01:00:00.000Z");

    ensureSourceTimers(store, now, 45_000, { isSourceEnabled: checkEnabled });
    assert.equal(listTimers(store).some((t) => t.key === `source:${rss.id}`), true);

    // Disable RSS plugin -> polling timer must be cancelled immediately
    runtime.plugins.update("rss", { enabled: false });
    const afterDisable = ensureSourceTimers(store, now, 45_000, { isSourceEnabled: checkEnabled });
    assert.equal(afterDisable.removed, 1);
    assert.equal(listTimers(store).some((t) => t.key === `source:${rss.id}`), false);

    // Re-enable RSS plugin -> polling timer is restored cleanly without conflict
    runtime.plugins.update("rss", { enabled: true });
    const afterEnable = ensureSourceTimers(store, now, 45_000, { isSourceEnabled: checkEnabled });
    assert.equal(afterEnable.added, 1);
    assert.equal(listTimers(store).some((t) => t.key === `source:${rss.id}`), true);
  } finally {
    cleanup(store, dir, runtime);
  }
});
