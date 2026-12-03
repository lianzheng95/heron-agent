import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { TEMPLATES, applyTemplate } from "../server/templates.js";
import { RunBudget, budgetFromEnv } from "../server/budget.js";
import {
  appendMonitorProgress,
  appendProfileEntryDetailed,
  readProfileEntries,
  replaceProfileSection,
} from "../server/memory.js";
import { executeTool } from "../server/gateway.js";
import { listOutbox } from "../server/outbox.js";
import { messageText, parseMentions } from "../server/feishu.js";
import { clusterTasks, sortSaved } from "../web/src/thread-model.js";
import type { Task as WebTask } from "../web/src/types.js";
import { pushDigestEvent } from "../server/digest-push.js";
import { localDay } from "../server/export.js";
import { renderMetrics } from "../server/metrics.js";
import type { SystemStatus } from "../server/types.js";
import { buildSourceHealth } from "../server/source-health.js";

function tempStore(prefix = "heron-r4-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("R4-01: arXiv templates carry distinct topic queries that persist onto created sources", () => {
  const { store, dir } = tempStore();
  try {
    const arxivTemplates = TEMPLATES.filter((t) => t.source.type === "arxiv");
    assert.ok(arxivTemplates.length >= 3);
    const queries = new Set<string>();
    for (const template of arxivTemplates) {
      assert.ok(template.source.query && template.source.query.trim().length > 0, `${template.id} must define query`);
      queries.add(template.source.query.trim());
      const { source } = applyTemplate(store, template.id);
      assert.equal(source.config.query, template.source.query);
    }
    assert.equal(queries.size, arxivTemplates.length, "each arXiv template should target a distinct query");
  } finally {
    cleanup(store, dir);
  }
});

test("R4-02: budgetFromEnv rejects NaN, negative, and non-finite env overrides without disabling limits", () => {
  const limits = budgetFromEnv({
    RUN_MAX_STEPS: "not-a-number",
    RUN_MAX_COST_USD: "Infinity",
    RUN_MAX_RUNTIME_MS: "-100",
  });
  assert.ok(Number.isFinite(limits.maxSteps) && limits.maxSteps >= 1);
  assert.ok(Number.isFinite(limits.maxCostUsd) && limits.maxCostUsd >= 0.001);
  assert.ok(Number.isFinite(limits.maxRuntimeMs) && limits.maxRuntimeMs >= 5_000);

  const budget = new RunBudget(limits, { startedAt: 1_000, clock: () => 1_000 });
  for (let i = 0; i < limits.maxSteps; i += 1) budget.addStep();
  assert.equal(budget.exhausted, "steps");
});

test("R4-03: memory preserves ASCII identifiers, hardens replaceProfileSection, and blocks monitorId traversal", () => {
  const { store, dir } = tempStore();
  try {
    const go = appendProfileEntryDetailed(store, "interests", "我主要关注 Go 系统编程");
    const rust = appendProfileEntryDetailed(store, "interests", "我主要关注 Rust 系统编程");
    assert.equal(go.outcome, "written");
    assert.equal(rust.outcome, "written", "Go and Rust interests must not collide as duplicates");

    const en1 = appendProfileEntryDetailed(store, "output", "Prefer concise bullet summaries");
    const en2 = appendProfileEntryDetailed(store, "output", "Prefer concise bullet summaries.");
    assert.equal(en1.outcome, "written");
    assert.equal(en2.outcome, "duplicate", "identical English facts should still deduplicate");

    assert.throws(() => replaceProfileSection(store, "goals", "-\n-   \n -"), /不能为空/);
    replaceProfileSection(store, "goals", `  - 重点推进评测\n  - ${"很长".repeat(250)}`);
    const goals = readProfileEntries(store).filter((entry) => entry.dimension === "goals");
    assert.equal(goals.length, 2);
    assert.equal(goals[0].text, "重点推进评测");
    assert.ok(goals[1].text.length <= 300);

    assert.throws(() => appendMonitorProgress(store, "../../escape", "note"), /monitorId/);
    assert.throws(() => appendMonitorProgress(store, "a/b", "note"), /monitorId/);
  } finally {
    cleanup(store, dir);
  }
});

test("R4-04: notify_user tool inherits monitor channel, target, and approval gate", async () => {
  const { store, dir } = tempStore();
  try {
    const feishuMonitor = store.addMonitor({
      name: "飞书审批监控",
      intent: "重要消息先审批",
      sourceIds: ["arxiv-ai"],
      output: { channel: "feishu", chatId: "oc_group_42", notify: "approval" },
      tools: ["notify_user"],
    });
    const res1 = await executeTool(
      store,
      { taskId: "tsk_1", monitorId: feishuMonitor.id, allowedTools: ["notify_user"] },
      "notify_user",
      { title: "告警", body: "需要审批确认" },
    );
    assert.equal(res1.isError, false);
    assert.match(res1.content[0].text, /审批/);

    const webhookMonitor = store.addMonitor({
      name: "Webhook 监控",
      intent: "推送到 Webhook",
      sourceIds: ["arxiv-ai"],
      output: { channel: "webhook", webhookUrl: "https://hooks.example.com/abc", notify: "always" },
      tools: ["notify_user"],
    });
    const res2 = await executeTool(
      store,
      { taskId: "tsk_2", monitorId: webhookMonitor.id, allowedTools: ["notify_user"] },
      "notify_user",
      { title: "更新", body: "已推送" },
    );
    assert.equal(res2.isError, false);

    const rows = listOutbox(store);
    const feishuRow = rows.find((r) => r.monitorId === feishuMonitor.id);
    const webhookRow = rows.find((r) => r.monitorId === webhookMonitor.id);
    assert.ok(feishuRow);
    assert.equal(feishuRow.channel, "feishu");
    assert.equal(feishuRow.target, "oc_group_42");
    assert.equal(feishuRow.requiresApproval, true);
    assert.equal(feishuRow.status, "pending_approval");

    assert.ok(webhookRow);
    assert.equal(webhookRow.channel, "webhook");
    assert.equal(webhookRow.target, "https://hooks.example.com/abc");
    assert.equal(webhookRow.requiresApproval, false);
    assert.equal(webhookRow.status, "draft");
  } finally {
    cleanup(store, dir);
  }
});

test("R4-05: Feishu post messageText extracts top-level and nested locale-wrapped rich text", () => {
  const topLocalePost = JSON.stringify({
    zh_cn: {
      title: "本周同步",
      content: [
        [
          { tag: "text", text: "已完成方案评审，" },
          { tag: "a", text: "查看文档", href: "https://example.com/doc" },
        ],
        [{ tag: "at", user_name: "Alice" }, { tag: "text", text: " 请跟进" }],
      ],
    },
    en_us: {
      title: "Weekly Sync",
      content: [[{ tag: "text", text: "Should not duplicate" }]],
    },
  });
  const textA = messageText("post", topLocalePost);
  assert.match(textA, /本周同步/);
  assert.match(textA, /已完成方案评审，查看文档/);
  assert.match(textA, /@Alice 请跟进/);
  assert.doesNotMatch(textA, /Should not duplicate/);

  const nestedLocalePost = JSON.stringify({
    title: "每日简报",
    content: {
      zh_cn: [[{ tag: "text", text: "第一条重点" }], [{ tag: "img" }]],
    },
  });
  const textB = messageText("post", nestedLocalePost);
  assert.match(textB, /每日简报/);
  assert.match(textB, /第一条重点/);
  assert.match(textB, /\[图片\]/);
});

test("R4-06: Feishu parseMentions preserves individual mentions alongside @_all and replaces @_user_10 before @_user_1", () => {
  const mixed = parseMentions(
    [
      { key: "@_user_1", id: { open_id: "ou_alice" }, name: "张三" },
      { key: "@_user_10", id: { open_id: "ou_bob" }, name: "李四" },
    ],
    "@_all @_user_1 和 @_user_10 请确认发布窗口",
  );
  assert.equal(mixed.mentionAll, true);
  assert.deepEqual(mixed.mentions, [
    { id: "ou_alice", name: "张三" },
    { id: "ou_bob", name: "李四" },
  ]);
  assert.equal(mixed.text, "@所有人 @张三 和 @李四 请确认发布窗口");
});

test("R4-07: thread-model clusterTasks does not merge empty externalIds and sortSaved handles invalid dates", () => {
  const makeTask = (id: string, title: string, extra: Partial<WebTask> = {}): WebTask => ({
    id,
    sourceId: "src_1",
    sourceName: "RSS",
    monitorId: "mon_1",
    externalId: "",
    title,
    url: "",
    status: "done",
    createdAt: "2026-11-30T10:00:00.000Z",
    finishedAt: "2026-11-30T10:05:00.000Z",
    bookmarked: true,
    ...extra,
  });

  const a = makeTask("t1", "Rust 编译器增量构建提速");
  const b = makeTask("t2", "量子计算纠错码实验突破");
  const clusters = clusterTasks([a, b]);
  assert.equal(clusters.length, 2, "distinct tasks with empty externalId must stay separate");

  const validOld = makeTask("t_old", "旧条目", { bookmarkedAt: "2026-11-28T08:00:00.000Z" });
  const validNew = makeTask("t_new", "新条目", { bookmarkedAt: "2026-11-30T08:00:00.000Z" });
  const invalidDate = makeTask("t_bad", "脏时间", { bookmarkedAt: "not-a-date" });

  const recent = sortSaved([invalidDate, validOld, validNew], "recent");
  assert.deepEqual(
    recent.map((item) => item.id),
    ["t_new", "t_old", "t_bad"],
  );

  const oldest = sortSaved([validNew, validOld, invalidDate], "oldest");
  assert.deepEqual(
    oldest.map((item) => item.id),
    ["t_bad", "t_old", "t_new"],
  );
});

test("R4-08: pushDigestEvent chooses accurate title prefix for yesterday, today, and historical dates", () => {
  const { store, dir } = tempStore();
  try {
    const now = new Date("2026-11-30T09:00:00.000Z");
    const today = localDay(now.toISOString());
    const yesterday = localDay(new Date(now.getTime() - 86_400_000).toISOString());
    const older = localDay(new Date(now.getTime() - 4 * 86_400_000).toISOString());

    const monitor = store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"] });
    const seedDone = (ext: string, at: string) => {
      const created = store.insertTask({
        monitorId: monitor.id,
        sourceId: "arxiv-ai",
        sourceName: "arXiv",
        externalId: ext,
        title: `论文 ${ext}`,
        url: `https://arxiv.org/abs/${ext}`,
      });
      assert.ok(created);
      store.updateTask(created.id, { status: "done", summary: "关键摘要", finishedAt: at });
    };

    seedDone("2611.00001", `${yesterday}T12:00:00.000Z`);
    seedDone("2611.00002", `${today}T02:00:00.000Z`);
    seedDone("2611.00003", `${older}T12:00:00.000Z`);

    const rYesterday = pushDigestEvent(store, now);
    assert.equal(rYesterday.created, true);
    assert.match(rYesterday.title, /^昨日摘要 · /);

    const rToday = pushDigestEvent(store, now, today);
    assert.equal(rToday.created, true);
    assert.match(rToday.title, /^今日摘要 · /);

    const rOlder = pushDigestEvent(store, now, older);
    assert.equal(rOlder.created, true);
    assert.match(rOlder.title, /^每日摘要 · /);
  } finally {
    cleanup(store, dir);
  }
});

test("R4-09: renderMetrics escapes label values and guards NaN or Infinity gauges", () => {
  const status: SystemStatus = {
    version: '0.7.0-"beta"\\x\nline',
    uptimeSec: Number.NaN,
    queue: { queued: 1, running: 0, failedLastHour: Number.POSITIVE_INFINITY },
    timers: { active: 2 },
    events: { total: 5, pending: 1 },
    outbox: { draft: 0, pendingApproval: 0, sentLastHour: 0 },
    runs: { lastHour: 1, costLastHourUsd: Number.NEGATIVE_INFINITY },
    toolCalls: { lastHour: 2, deniedLastHour: 0 },
    db: { path: "/tmp/heron.db", sizeBytes: 4096, schemaVersion: 14 },
    backup: { dir: "/tmp/backups" },
    supervisor: { running: true, pid: 1234 },
    leases: [],
  };
  const output = renderMetrics(status);
  assert.match(output, /alwayson_build_info\{version="0\.7\.0-\\"beta\\"\\\\x\\nline",schema="14"\} 1/);
  assert.doesNotMatch(output, /\bNaN\b/);
  assert.doesNotMatch(output, /\bInfinity\b/);
  assert.match(output, /alwayson_uptime_seconds 0/);
  assert.match(output, /alwayson_cost_last_hour_usd 0/);
});

test("R4-10: buildSourceHealth handles NaN, non-positive days, and invalid Date without throwing", () => {
  const { store, dir } = tempStore();
  try {
    const now = new Date("2026-11-30T10:00:00.000Z");
    const hNan = buildSourceHealth(store, now, Number.NaN);
    const hZero = buildSourceHealth(store, now, 0);
    const hNeg = buildSourceHealth(store, now, -5);
    const hInvalidNow = buildSourceHealth(store, new Date("invalid"), 7);

    assert.ok(hNan.length > 0);
    assert.equal(hNan.length, hZero.length);
    assert.equal(hNan.length, hNeg.length);
    assert.equal(hNan.length, hInvalidNow.length);
  } finally {
    cleanup(store, dir);
  }
});
