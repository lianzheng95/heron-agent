import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { createMemoryNotifier } from "../server/outbox.js";
import { buildMonitorBundle, cloneMonitor, importMonitorBundle } from "../server/portable.js";
import { TEMPLATES, applyTemplate } from "../server/templates.js";
import { buildExport, localDay } from "../server/export.js";
import {
  appendHistoryJournal,
  appendProfileEntry,
  appendProfileEntryDetailed,
  readHistoryJournal,
  readProfile,
  replaceProfileSection,
  type ProfileDimension,
} from "../server/memory.js";
import {
  consolidateMemoryRsi,
  listMemoryItems,
  memoryRsiStats,
  recallMemories,
  recordMemoryFeedback,
  recordMemoryItem,
} from "../server/memory-rsi.js";
import { cleanOwnerName, displayNameFor, normalizeOwner } from "../server/identity.js";
import { flushPendingMonitors, ingestItems, queryEvents, routeEventsToMonitor } from "../server/events.js";
import { normalizeWebhookPayload, verifyWebhookSecret, createWebhookSecret } from "../server/webhook.js";
import {
  markProbeShown,
  probeStatus,
  recordProbeAnswer,
  shouldAskProbe,
  writeProbeConfig,
} from "../server/profile-probe.js";
import { assertPublicUrlSyntax } from "../server/net.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r2-"));
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false, demoRunMs: 0 });
  return { store, runtime, dir };
}

function cleanup(store: Store, runtime: Runtime, dir: string): void {
  runtime.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface TurnRecord {
  turn: number;
  user: string;
  tool?: string;
  output: string;
  isError: boolean;
}

function createConversationDriver(store: Store, runtime: Runtime, title: string) {
  const session = store.createChatSession(title);
  const ctx: ChatToolContext = {
    getState: () => store.state,
    save: () => store.saveConfig(),
    createMonitor: (input) => {
      const m = store.addMonitor({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
        intentSource: "chat",
      });
      appendHistoryJournal(store, {
        kind: "monitor_created",
        title: `创建关注任务「${m.name}」`,
        chatSessionId: session.id,
        monitorId: m.id,
        provenanceTags: m.provenanceTags,
      });
      return m;
    },
    updateMonitor: (id, patch) =>
      store.updateMonitor(id, {
        ...patch,
        ...(patch.intent !== undefined ? { intentSource: "chat" } : {}),
      }),
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: readProfile(store) }),
    updateProfile: (dimension, mode, content) =>
      mode === "replace"
        ? replaceProfileSection(store, dimension as ProfileDimension, content)
        : appendProfileEntry(store, dimension as ProfileDimension, content),
    appendProfile: (dimension, content) => {
      const r = appendProfileEntryDetailed(store, dimension as ProfileDimension, content);
      return { outcome: r.outcome, matchedText: r.matched?.text };
    },
    buildDigest: () => "digest",
    getTask: (id) => store.getTask(id),
    listInbox: (opts) => ({
      events: store.db
        .all<any>("SELECT * FROM events ORDER BY received_at DESC LIMIT ?", opts.limit ?? 10)
        .map((r) => ({
          id: r.id,
          sourceId: r.source_id,
          externalId: r.external_id,
          title: r.title,
          url: r.url,
          status: r.status,
          receivedAt: r.received_at,
        })),
      total: store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events")?.n ?? 0,
    }),
    routeInbox: (eventIds, monitorId) =>
      routeEventsToMonitor(store, eventIds, monitorId, { originChatSessionId: session.id }),
    usageReport: (limit) => {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const today = store.db.get<{ n: number; failed: number; input: number; output: number; cost: number }>(
        `SELECT COUNT(*) AS n,
                COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
                COALESCE(SUM(input_tokens), 0) AS input,
                COALESCE(SUM(output_tokens), 0) AS output,
                COALESCE(SUM(cost_usd), 0) AS cost
           FROM runs WHERE started_at >= ?`,
        start.toISOString(),
      );
      const rows = store.db.all<{
        id: string;
        task_id: string;
        title: string | null;
        status: string;
        cost_usd: number;
        input_tokens: number;
        output_tokens: number;
        error: string | null;
        started_at: string;
      }>(
        `SELECT r.id, r.task_id, r.status, r.cost_usd, r.input_tokens, r.output_tokens, r.error, r.started_at, t.title
           FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
          ORDER BY r.started_at DESC LIMIT ?`,
        limit,
      );
      return {
        today: {
          runs: Number(today?.n ?? 0),
          failed: Number(today?.failed ?? 0),
          inputTokens: Number(today?.input ?? 0),
          outputTokens: Number(today?.output ?? 0),
          costUsd: Number(today?.cost ?? 0),
        },
        runs: rows.map((r) => ({
          id: r.id,
          taskId: r.task_id,
          title: r.title ?? undefined,
          status: r.status,
          costUsd: Number(r.cost_usd),
          inputTokens: Number(r.input_tokens),
          outputTokens: Number(r.output_tokens),
          error: r.error ?? undefined,
          startedAt: r.started_at,
        })),
      };
    },
    createTask: (input) =>
      store.createManualTask({
        instruction: input.instruction,
        url: input.url,
        originChatSessionId: session.id,
        triggerKind: "chat_oneoff",
      }),
    addSchedule: (input) =>
      store.addSchedule({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
      }),
    listSchedules: () => store.listSchedules(),
    removeSchedule: (id) => store.removeSchedule(id),
    recallMemory: (query, limit) =>
      recallMemories(store, { query, limit }).results.map((r) => ({
        layer: r.item.layer,
        dimension: r.item.dimension,
        content: r.item.content,
        score: r.score,
      })),
  };

  const tools = new Map(chatTools(ctx).map((t) => [t.name, t]));
  const turns: TurnRecord[] = [];

  async function say(userText: string, toolName?: string, args?: Record<string, unknown>): Promise<TurnRecord> {
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "user", text: userText, createdAt: nowIso() });
    let output = "已记录";
    let isError = false;
    if (toolName) {
      const t = tools.get(toolName);
      assert.ok(t, `tool ${toolName} must exist`);
      const res = (await t.execute(uid("tc"), args ?? {})) as {
        content: Array<{ type: string; text: string }>;
        details?: { isError?: boolean };
        isError?: boolean;
      };
      output = res.content.map((c) => c.text).join("\n");
      isError = Boolean(res.isError || res.details?.isError);
    }
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text: output, createdAt: nowIso() });
    const record: TurnRecord = { turn: turns.length + 1, user: userText, tool: toolName, output, isError };
    turns.push(record);
    return record;
  }

  return { session, turns, say };
}

// ============================================================================
// R2-S01: Portable monitor bundle export -> import -> clone -> provenance & secret stripping
// ============================================================================
test("R2-S01 (10+ turns): portable bundle export, import, clone provenance inheritance & secret stripping", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "可移植配置与克隆溯源");

    const t1 = await driver.say("添加 RSS 来源用于导出", "add_source", {
      name: "Systems Weekly",
      url: "https://example.com/systems.xml",
    });
    assert.equal(t1.isError, false);

    const t2 = await driver.say("再添加一个带秘钥的 webhook 来源", "add_webhook_source", {
      name: "Internal Alerts",
      platform: "webhook",
      secret: "super-secret-token-xyz",
    });
    assert.equal(t2.isError, false);

    const rss = store.listSources().find((s) => s.type === "rss")!;
    const hook = store.listSources().find((s) => s.type === "webhook")!;

    const t3 = await driver.say("创建同时绑定 RSS 与 webhook 的监控", "create_monitor", {
      name: "系统架构追踪",
      intent: "跟踪分布式一致性与存储引擎文章，中文总结要点",
      sourceIds: [rss.id, hook.id],
      tools: ["web_fetch"],
      output: { channel: "local", notify: "approval" },
    });
    assert.equal(t3.isError, false);
    const orig = store.listMonitors().find((m) => m.name === "系统架构追踪")!;
    assert.equal(orig.originType, "chat");
    assert.equal(orig.originChatSessionId, driver.session.id);

    const bundle = buildMonitorBundle(store, orig.id);
    const t4 = await driver.say("导出可移植配置包并确认不含密钥");
    assert.equal(bundle.version, 1);
    assert.equal(bundle.sources.length, 1);
    assert.deepEqual(bundle.omittedSources, ["Internal Alerts"]);
    assert.ok(!JSON.stringify(bundle).includes("super-secret-token-xyz"));

    const cloned = cloneMonitor(store, orig.id);
    const t5 = await driver.say("克隆该关注任务并核对溯源继承");
    assert.equal(cloned.originType, "clone");
    assert.equal(cloned.originChatSessionId, driver.session.id);
    assert.ok(cloned.provenanceTags?.includes(`clone:${orig.id}`));
    assert.equal(store.listIntentHistory(cloned.id, 5)[0]?.source, "clone");

    const cloned2 = cloneMonitor(store, orig.id);
    const t6 = await driver.say("再次克隆验证名称自动去重递增");
    assert.notEqual(cloned2.name, cloned.name);
    assert.match(cloned2.name, /2$/);

    const imported = importMonitorBundle(store, {
      ...bundle,
      monitor: { ...bundle.monitor, name: "系统架构追踪·导入版", output: { channel: "local", notify: "relevant" } },
    });
    const t7 = await driver.say("导入配置包并验证 originType=import 及旧 notify 归一化");
    assert.equal(imported.monitor.originType, "import");
    assert.equal(imported.monitor.output?.notify, "always");
    assert.equal(store.listIntentHistory(imported.monitor.id, 5)[0]?.source, "import");
    // Reuses identical existing RSS source instead of duplicating
    assert.equal(imported.sources[0].id, rss.id);

    const t8 = await driver.say("验证导入非法未知工具被拒绝");
    assert.throws(
      () =>
        importMonitorBundle(store, {
          ...bundle,
          monitor: { ...bundle.monitor, name: "坏工具", tools: ["rm_rf_tool"] },
        }),
      /未知工具/,
    );

    const t9 = await driver.say("查看全部关注任务列表", "list_monitors");
    assert.equal(t9.isError, false);
    assert.match(t9.output, /系统架构追踪/);
    assert.match(t9.output, /导入版/);

    const t10 = await driver.say("再次确认原始与克隆任务均绑定同一上游对话");
    assert.equal(store.getMonitor(orig.id)?.originChatSessionId, driver.session.id);
    assert.equal(store.getMonitor(cloned.id)?.originChatSessionId, driver.session.id);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S02: Template application -> intent editing -> intent history diff & restore
// ============================================================================
test("R2-S02 (10+ turns): template provenance, intent editing, history tracking & restore", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "模板与意图版本恢复");

    const t1 = await driver.say("查看内置模板列表");
    assert.ok(TEMPLATES.length >= 4);

    const applied = applyTemplate(store, "agent-papers");
    const t2 = await driver.say("一键应用 agent-papers 模板并校验模板溯源");
    assert.equal(applied.monitor.originType, "template");
    assert.ok(applied.monitor.provenanceTags?.includes("template:agent-papers"));
    assert.equal(store.listIntentHistory(applied.monitor.id, 10)[0]?.source, "template");

    const t3 = await driver.say("尝试应用不存在的模板应报错");
    assert.throws(() => applyTemplate(store, "nonexistent-template-id"), /模板不存在/);

    const t4 = await driver.say("第一次通过对话微调模板意图", "update_monitor", {
      id: applied.monitor.id,
      intent: "只看工具调用与长期记忆方向的 Agent 论文，给出 150 字中文摘要",
    });
    assert.equal(t4.isError, false);

    const t5 = await driver.say("第二次通过对话收紧模板意图", "update_monitor", {
      id: applied.monitor.id,
      intent: "仅保留有开源代码的 Multi-Agent 论文，中文分点列方法与评测",
    });
    assert.equal(t5.isError, false);

    const history = store.listIntentHistory(applied.monitor.id, 20);
    const t6 = await driver.say("检查意图历史记录包含 3 个版本");
    assert.equal(history.length, 3);
    assert.equal(history[history.length - 1].source, "template");

    const originalEntry = history[history.length - 1];
    const restored = store.updateMonitor(applied.monitor.id, {
      intent: originalEntry.intent,
      intentSource: "restore",
    });
    const t7 = await driver.say("回滚意图到最初的模板版本");
    assert.equal(restored?.intent, originalEntry.intent);
    assert.equal(store.listIntentHistory(applied.monitor.id, 20).length, 4);
    assert.equal(store.listIntentHistory(applied.monitor.id, 20)[0].source, "restore");

    const appliedAgain = applyTemplate(store, "agent-papers");
    const t8 = await driver.say("再次应用同一模板验证来源复用而非重复创建");
    assert.equal(appliedAgain.source.id, applied.source.id);

    const t9 = await driver.say("列出监控确认两个模板任务都在", "list_monitors");
    assert.equal(t9.isError, false);
    assert.match(t9.output, /Agent 论文速读/);

    const t10 = await driver.say("检查所有模板任务均保留 template 溯源标签");
    assert.equal(store.getMonitor(applied.monitor.id)?.originType, "template");
    assert.equal(store.getMonitor(appliedAgain.monitor.id)?.originType, "template");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S03: Export pipeline (Markdown + JSON + bookmarkedOnly + provenance tags)
// ============================================================================
test("R2-S03 (10+ turns): export pipeline preserves provenance, bookmarks filter & local day grouping", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "导出与收藏溯源");
    const src = store.addSource({ name: "AI Feed", type: "rss", config: { url: "https://example.com/ai.xml" } });

    const t1 = await driver.say("创建 AI 论文监控", "create_monitor", {
      name: "AI 前沿追踪",
      intent: "关注大模型推理优化",
      sourceIds: [src.id],
    });
    assert.equal(t1.isError, false);
    const mon = store.listMonitors()[0];

    const finishedNow = nowIso();
    const task1 = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: mon.id,
      externalId: "exp-1",
      title: "Speculative Decoding at Scale",
      url: "https://example.com/spec-dec",
      triggerKind: "monitor",
      originChatSessionId: driver.session.id,
      provenanceTags: ["topic:inference", `monitor:${mon.id}`],
    })!;
    store.updateTask(task1.id, { status: "done", summary: "吞吐提升 2.8x", finishedAt: finishedNow });
    store.setBookmarked(task1.id, true);

    const t2 = await driver.say("派发一个一次性任务并模拟完成", "create_task", {
      instruction: "总结 KV Cache 量化对比",
      url: "https://example.com/kv-quant",
    });
    assert.equal(t2.isError, false);
    const oneOff = store.listTasks(20).find((t) => t.triggerKind === "chat_oneoff")!;
    store.updateTask(oneOff.id, { status: "done", summary: "INT4 量化几乎无损", finishedAt: finishedNow });

    const taskSkipped = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: mon.id,
      externalId: "exp-skip",
      title: "Unrelated Marketing Post",
      url: "https://example.com/mkt",
      triggerKind: "monitor",
    })!;
    store.updateTask(taskSkipped.id, { status: "cancelled", cancelReason: "与推理优化无关", finishedAt: finishedNow });

    const t3 = await driver.say("导出全部近期结果为 Markdown 和 JSON");
    const full = buildExport(store, { days: 7 });
    assert.equal(full.count, 3);
    assert.match(full.markdown, /Speculative Decoding at Scale/);
    assert.match(full.markdown, /溯源：关注任务触发/);
    assert.match(full.markdown, /topic:inference/);
    assert.match(full.markdown, /跳过原因：与推理优化无关/);

    const t4 = await driver.say("校验 JSON 导出包含完整溯源字段");
    const parsedFull = JSON.parse(full.json) as { items: Array<Record<string, unknown>> };
    const exportedOneOff = parsedFull.items.find((i) => i.id === oneOff.id)!;
    assert.equal(exportedOneOff.triggerKind, "chat_oneoff");
    assert.equal(exportedOneOff.originChatSessionId, driver.session.id);

    const t5 = await driver.say("仅导出收藏结果");
    const bookmarked = buildExport(store, { days: 7, bookmarkedOnly: true });
    assert.equal(bookmarked.count, 1);
    assert.match(bookmarked.markdown, /仅收藏/);
    assert.match(bookmarked.markdown, /Speculative Decoding at Scale/);
    assert.ok(!bookmarked.markdown.includes("Unrelated Marketing Post"));

    const t6 = await driver.say("按 monitorId 过滤导出");
    const byMon = buildExport(store, { days: 7, monitorId: mon.id });
    assert.equal(byMon.count, 2);
    assert.match(byMon.markdown, /关注任务：AI 前沿追踪/);

    const t7 = await driver.say("验证 localDay 对非法时间返回 unknown");
    assert.equal(localDay(undefined), "unknown");
    assert.equal(localDay("not-a-date"), "unknown");
    assert.match(localDay(finishedNow), /^\d{4}-\d{2}-\d{2}$/);

    const t8 = await driver.say("验证极端 days 参数被安全裁剪");
    const clamped = buildExport(store, { days: 99999 });
    assert.equal(clamped.rangeDays, 365);

    const t9 = await driver.say("通过 get_task 查看已收藏结果的详情与溯源", "get_task", { id: task1.id });
    assert.equal(t9.isError, false);
    assert.match(t9.output, /关注任务自动触发/);
    assert.match(t9.output, /topic:inference/);

    const t10 = await driver.say("通过 list_tasks 列出已完成结果", "list_tasks", { status: "done" });
    assert.equal(t10.isError, false);
    assert.match(t10.output, /Speculative Decoding at Scale/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S04: list_tasks date validation & get_task provenance across all triggerKinds
// ============================================================================
test("R2-S04 (10+ turns): list_tasks date validation & get_task provenance for monitor/schedule/oneoff/inbox_route", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "任务日期校验与触发溯源");
    const src = store.addSource({ name: "Bench RSS", type: "rss", config: { url: "https://example.com/bench.xml" } });

    const t1 = await driver.say("创建基准监控", "create_monitor", {
      name: "评测基准跟踪",
      intent: "跟踪 SWE-bench 与 LiveBench 更新",
      sourceIds: [src.id],
    });
    assert.equal(t1.isError, false);
    const mon = store.listMonitors()[0];

    const t2 = await driver.say("创建一个定时计划", "schedule_task", {
      instruction: "每周五汇总评测榜单变动",
      time: "18:00",
      frequency: "weekly",
      weekday: 5,
    });
    assert.equal(t2.isError, false);
    const sched = store.listSchedules()[0];

    const schedTask = store.createManualTask({
      instruction: sched.instruction,
      scheduleId: sched.id,
      triggerKind: "schedule",
      originChatSessionId: sched.originChatSessionId,
    });
    store.updateTask(schedTask.id, { status: "done", summary: "本周 SWE-bench 新增 2 个提交", finishedAt: nowIso() });

    const t3 = await driver.say("查询定时计划产出的任务详情", "get_task", { id: schedTask.id });
    assert.equal(t3.isError, false);
    assert.match(t3.output, /触发方式：定时计划触发/);

    const t4 = await driver.say("派发一次性对话任务", "create_task", { instruction: "对比评测集污染率" });
    assert.equal(t4.isError, false);
    const oneOffTask = store.listTasks(20).find((t) => t.triggerKind === "chat_oneoff")!;

    const t5 = await driver.say("查询对话派发任务的溯源说明", "get_task", { id: oneOffTask.id });
    assert.equal(t5.isError, false);
    assert.match(t5.output, /触发方式：对话一次性派发/);

    // Ingest into a separate unmonitored source so the event stays in inbox ("new") until manually routed
    const inboxSrc = store.addSource({ name: "Unmatched Inbox RSS", type: "rss", config: { url: "https://example.com/inbox.xml" } });
    ingestItems(store, inboxSrc, [{ externalId: "inbox-ev-1", title: "LiveBench 2026-12", url: "https://example.com/lb" }]);
    const ev = queryEvents(store, { limit: 10 }).events.find((e) => e.title === "LiveBench 2026-12")!;
    assert.equal(ev.status, "ignored");
    const t6 = await driver.say("把收件箱条目分派给评测基准跟踪", "route_inbox_item", {
      eventId: ev.id,
      monitor: mon.id,
    });
    assert.equal(t6.isError, false);
    const routedTask = store.listTasks(20).find((t) => t.eventId === ev.id)!;

    const t7 = await driver.say("查询收件箱分派任务的溯源说明", "get_task", { id: routedTask.id });
    assert.equal(t7.isError, false);
    assert.match(t7.output, /触发方式：收件箱手动分派/);

    const t8 = await driver.say("用非法格式查询 list_tasks 日期应明确报错", "list_tasks", { day: "2026/12/03" });
    assert.equal(t8.isError, true);
    assert.match(t8.output, /YYYY-MM-DD/);

    const t9 = await driver.say("用不存在的日历日期查询 list_tasks 应明确报错", "list_tasks", { day: "2026-02-31" });
    assert.equal(t9.isError, true);
    assert.match(t9.output, /无效日期/);

    const todayStr = new Date().toLocaleDateString("sv-SE");
    const t10 = await driver.say("用合法的今天日期查询 list_tasks 应成功返回", "list_tasks", { day: todayStr });
    assert.equal(t10.isError, false);
    assert.match(t10.output, /按本地自然日/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S05: Memory RSI consolidation (L1->L2->L3), Ebbinghaus decay & RSI feedback adaptation
// ============================================================================
test("R2-S05 (10+ turns): Memory RSI consolidation, promotion, decay archival & feedback weight adaptation", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Memory RSI 巩固与权重自进化");

    const t1 = await driver.say("记录第一条强化信号（分布式存储偏好）");
    const m1 = recordMemoryItem(store, {
      content: "用户重点关注 Raft 共识算法与 NVMe 存储引擎优化",
      dimension: "interests",
      layer: "episodic",
      entityKeys: ["topic:raft", "topic:nvme"],
      sourceKind: "observation",
      confidence: 0.72,
      salience: 0.78,
    });
    assert.equal(m1.action, "inserted");

    const t2 = await driver.say("重复强化同一主题以触发合并与置信度上升");
    const m2 = recordMemoryItem(store, {
      content: "用户重点关注 Raft 共识算法与 NVMe 存储引擎优化",
      dimension: "interests",
      layer: "episodic",
      entityKeys: ["topic:raft"],
      sourceKind: "bookmark",
      confidence: 0.85,
      salience: 0.85,
    });
    assert.equal(m2.action, "reinforced");
    assert.ok(m2.item.evidenceCount >= 2);

    const t3 = await driver.say("第三次强化以满足 L1 -> L2 晋升阈值");
    const m3 = recordMemoryItem(store, {
      content: "用户重点关注 Raft 共识算法与 NVMe 存储引擎优化",
      dimension: "interests",
      layer: "episodic",
      sourceKind: "chat_conclusion",
      confidence: 0.9,
      salience: 0.9,
    });
    assert.equal(m3.item.id, m1.item.id);

    const t4 = await driver.say("插入一条低置信度陈旧观察用于测试 Ebbinghaus 衰减归档");
    const stale = recordMemoryItem(store, {
      content: "临时测试过一次旧版脚本",
      dimension: "interests",
      layer: "episodic",
      sourceKind: "observation",
      confidence: 0.25,
      salience: 0.15,
    });
    // Backdate last_accessed_at by 120 days so decay archive triggers cleanly
    const oldDate = new Date(Date.now() - 120 * 86_400_000).toISOString();
    store.db.run(
      "UPDATE memory_items SET last_accessed_at = ?, updated_at = ?, created_at = ? WHERE id = ?",
      oldDate,
      oldDate,
      oldDate,
      stale.item.id,
    );

    const t5 = await driver.say("执行 Memory RSI 巩固并同步高置信度语义记忆到 USER.md");
    const cons = consolidateMemoryRsi(store, { syncToProfile: true });
    assert.ok(cons.promotedToSemantic.length >= 1 || cons.promotedToProfile.length >= 1);
    assert.ok(cons.archivedIds.length >= 1);

    const t6 = await driver.say("确认陈旧低价值条目已被归档");
    const archivedList = listMemoryItems(store, { status: "archived" });
    assert.ok(archivedList.some((item) => item.id === stale.item.id));

    const t7 = await driver.say("通过工具召回 Raft 存储引擎记忆", "recall_memory", { query: "Raft NVMe 存储", limit: 5 });
    assert.equal(t7.isError, false);
    assert.match(t7.output, /Raft/);

    const t8 = await driver.say("提交 helpful 反馈提升语义通道权重");
    const beforeWeights = memoryRsiStats(store).weights;
    recordMemoryFeedback(store, { memoryId: m1.item.id, signal: "helpful", matchedVia: "semantic" });
    const afterHelpful = memoryRsiStats(store).weights;
    assert.ok(afterHelpful.semantic >= beforeWeights.semantic);

    const t9 = await driver.say("提交 outdated 反馈验证陈旧条目降权/归档");
    const tempMem = recordMemoryItem(store, {
      content: "旧版每周一早报提醒偏好",
      dimension: "output",
      layer: "semantic",
      sourceKind: "chat_conclusion",
      confidence: 0.6,
      salience: 0.5,
    });
    const fbOutdated = recordMemoryFeedback(store, { memoryId: tempMem.item.id, signal: "outdated" });
    assert.equal(fbOutdated.item.status, "archived");

    const t10 = await driver.say("读取统计确认各层计数与反馈数一致");
    const stats = memoryRsiStats(store);
    assert.ok(stats.feedback.helpful + stats.feedback.outdated >= 2);
    assert.ok(stats.byStatus.active >= 1);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S06: Multi-user store isolation, account.json immutability & identity resolution
// ============================================================================
test("R2-S06 (10+ turns): multi-user store isolation, account immutability & identity display resolution", async () => {
  const { store: storeA, runtime: runtimeA, dir: dirA } = fixture();
  const { store: storeB, runtime: runtimeB, dir: dirB } = fixture();
  try {
    const driverA = createConversationDriver(storeA, runtimeA, "用户 A 身份与隔离测试");
    const driverB = createConversationDriver(storeB, runtimeB, "用户 B 隔离对照");

    const t1 = await driverA.say("校验两个用户拥有互不相同的不可变 account.userId");
    assert.ok(storeA.account.userId);
    assert.ok(storeB.account.userId);
    assert.notEqual(storeA.account.userId, storeB.account.userId);

    const t2 = await driverA.say("验证 cleanOwnerName 清洗礼貌问候语");
    assert.equal(cleanOwnerName("你好，我叫林舟。"), "林舟");
    assert.equal(cleanOwnerName("hi, 叫我「阿杰」！"), "阿杰");

    const t3 = await driverA.say("为用户 A 写入画像偏好", "update_profile", {
      dimension: "identity",
      mode: "append",
      content: "我是基础设施工程师，偏爱简洁结论",
    });
    assert.equal(t3.isError, false);

    const t4 = await driverB.say("确认用户 B 看不到用户 A 的画像", "read_profile");
    assert.equal(t4.isError, false);
    assert.ok(!t4.output.includes("基础设施工程师"));

    const t5 = await driverA.say("为用户 A 配置飞书与邮箱身份绑定并去重规范化");
    const normalized = normalizeOwner({
      name: "林舟",
      feishuOpenId: "ou_legacy_001",
      bindings: [
        { kind: "feishu", id: "ou_verified_999", displayName: "舟哥", verified: true, method: "code", at: nowIso() },
        { kind: "feishu", id: "ou_verified_999", displayName: "重复项", verified: false, method: "claim", at: nowIso() },
        { kind: "email", id: "alice@example.com", displayName: "Alice", verified: true, method: "claim", at: nowIso() },
      ],
    });
    assert.equal(normalized.feishuOpenId, undefined);
    assert.equal(normalized.bindings?.length, 2);

    const t6 = await driverA.say("校验不同场景下的称呼优先级（应用内名 > Heron 名 > 用户名）");
    assert.equal(displayNameFor(storeA.account, normalized, "feishu"), "舟哥");
    assert.equal(displayNameFor(storeA.account, normalized, "email"), "Alice");
    assert.equal(displayNameFor(storeA.account, normalized, "slack"), "林舟");
    assert.equal(displayNameFor(storeA.account, {}), storeA.account.username);

    const t7 = await driverA.say("用户 A 创建私有监控", "create_monitor", {
      name: "用户A专属监控",
      intent: "仅限用户 A 可见",
      source: { type: "rss", name: "Private Feed", url: "https://example.com/a.xml" },
    });
    assert.equal(t7.isError, false);

    const t8 = await driverB.say("确认用户 B 监控列表不受用户 A 影响", "list_monitors");
    assert.equal(t8.isError, false);
    assert.ok(!t8.output.includes("用户A专属监控"));

    const t9 = await driverA.say("写入用户 A 日记并校验磁盘目录隔离");
    appendHistoryJournal(storeA, { kind: "chat_turn", title: "A 独有日记", chatSessionId: driverA.session.id });
    assert.match(readHistoryJournal(storeA).content, /A 独有日记/);
    assert.ok(!readHistoryJournal(storeB).content.includes("A 独有日记"));

    const t10 = await driverA.say("校验磁盘 account.json 文件存在且保持 userId 不变");
    const accountJson = JSON.parse(fs.readFileSync(path.join(dirA, "account.json"), "utf8")) as { userId: string };
    assert.equal(accountJson.userId, storeA.account.userId);
    assert.ok(driverA.turns.length + driverB.turns.length >= 10);
  } finally {
    cleanup(storeA, runtimeA, dirA);
    cleanup(storeB, runtimeB, dirB);
  }
});

// ============================================================================
// R2-S07: Monitor volume policies (continuous / rate_limited / immediate) & maxTasksPerDay
// ============================================================================
test("R2-S07 (10+ turns): monitor volume modes, topK throttling, maxTasksPerDay cap & retry override", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "吞吐策略与每日上限");
    const src = store.addSource({ name: "High Volume Feed", type: "rss", config: { url: "https://example.com/hv.xml" } });

    const t1 = await driver.say("创建 continuous 模式监控（topK=2，日上限=3）", "create_monitor", {
      name: "高频流控测试",
      intent: "每批最多 2 条，每天最多 3 条",
      sourceIds: [src.id],
      volume: { mode: "continuous", minIntervalMinutes: 60, topK: 2, maxTasksPerDay: 3 },
    });
    assert.equal(t1.isError, false);
    const mon = store.listMonitors()[0];

    const t2 = await driver.say("一次性灌入 5 条新事件并验证 continuous 首轮按 topK=2 截断");
    const items = Array.from({ length: 5 }, (_, i) => ({
      externalId: `hv-${i + 1}`,
      title: `Burst Article #${i + 1}`,
      url: `https://example.com/hv/${i + 1}`,
    }));
    ingestItems(store, src, items);
    const firstFlush = flushPendingMonitors(store);
    assert.equal(firstFlush, 2);
    assert.equal(store.getMonitor(mon.id)?.pending?.length, 3);

    const t3 = await driver.say("标记前 2 个任务完成并触发 flushPendingMonitors");
    for (const task of store.listTasks(10)) {
      store.updateTask(task.id, { status: "done", summary: "ok", finishedAt: nowIso() });
    }
    const flushed = flushPendingMonitors(store);
    // Daily cap is 3, already created 2 -> only 1 more may be created!
    assert.equal(flushed, 1);
    assert.equal(store.listTasks(20).length, 3);

    const t4 = await driver.say("再次 flush 验证达到 maxTasksPerDay=3 后不再创建新任务");
    const flushedCap = flushPendingMonitors(store);
    assert.equal(flushedCap, 0);

    const t5 = await driver.say("将监控改为 rate_limited 并提高日上限到 20", "update_monitor", {
      id: mon.id,
      volume: { mode: "rate_limited", minIntervalMinutes: 120, topK: 1, maxTasksPerDay: 20 },
    });
    assert.equal(t5.isError, false);

    const t6 = await driver.say("刚跑完批次时 rate_limited 不应提前放行");
    store.updateMonitor(mon.id, { lastBatchAt: nowIso(), retryAt: null });
    const blockedFlush = flushPendingMonitors(store);
    assert.equal(blockedFlush, 0);

    const t7 = await driver.say("设置已到期的 retryAt 覆盖长间隔立即重试");
    store.updateMonitor(mon.id, { retryAt: new Date(Date.now() - 5_000).toISOString() });
    const retryFlush = flushPendingMonitors(store);
    assert.equal(retryFlush, 1);

    const t8 = await driver.say("切换为 immediate 模式验证新事件立即可全量排入", "update_monitor", {
      id: mon.id,
      volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 50 },
    });
    assert.equal(t8.isError, false);

    const t9 = await driver.say("灌入 3 条新事件验证 immediate 全部创建");
    const immRes = ingestItems(store, src, [
      { externalId: "imm-1", title: "Immediate 1", url: "https://example.com/i1" },
      { externalId: "imm-2", title: "Immediate 2", url: "https://example.com/i2" },
      { externalId: "imm-3", title: "Immediate 3", url: "https://example.com/i3" },
    ]);
    assert.equal(immRes.created, 3);

    const t10 = await driver.say("通过 list_tasks 核对累计任务数", "list_tasks", { limit: 20 });
    assert.equal(t10.isError, false);
    assert.ok(store.listTasks(20).length >= 7);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S08: Chat session lifecycle (create, rename, pin, delete, replay, usage_report)
// ============================================================================
test("R2-S08 (10+ turns): chat session lifecycle, pinning order, deletion cascade & usage_report", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "会话生命周期与用量统计");

    const t1 = await driver.say("重命名当前会话");
    const renamed = store.renameChatSession(driver.session.id, "  核心架构讨论  ");
    assert.equal(renamed?.title, "核心架构讨论");

    const t2 = await driver.say("创建第二个普通会话");
    const s2 = store.createChatSession("临时草稿");
    assert.ok(s2.id);

    const t3 = await driver.say("置顶当前会话并验证排序位于首位");
    store.setChatSessionPinned(driver.session.id, true);
    const ordered = store.listChatSessions();
    assert.equal(ordered[0].id, driver.session.id);
    assert.equal(ordered[0].pinned, true);

    const t4 = await driver.say("取消置顶当前会话并置顶第二个会话");
    store.setChatSessionPinned(driver.session.id, false);
    store.setChatSessionPinned(s2.id, true);
    assert.equal(store.listChatSessions()[0].id, s2.id);

    const t5 = await driver.say("向临时草稿写入消息后删除该会话");
    store.addChat({ id: uid("msg"), sessionId: s2.id, role: "user", text: "草稿内容", createdAt: nowIso() });
    assert.equal(store.listChat(50, s2.id).length, 1);
    store.deleteChatSession(s2.id);
    assert.equal(store.getChatSession(s2.id), undefined);
    assert.equal(store.listChat(50, s2.id).length, 0);

    const t6 = await driver.say("记录两次真实运行开销以便查询 usage_report");
    const tTask = store.createManualTask({ instruction: "测试成本统计", originChatSessionId: driver.session.id });
    const nowRun = nowIso();
    store.db.run(
      `INSERT INTO runs (id, task_id, status, model, input_tokens, output_tokens, cost_usd, started_at, ended_at)
       VALUES (?, ?, 'completed', 'gpt-5.4', 1200, 350, 0.0042, ?, ?)`,
      uid("run"),
      tTask.id,
      nowRun,
      nowRun,
    );
    store.db.run(
      `INSERT INTO runs (id, task_id, status, model, input_tokens, output_tokens, cost_usd, error, started_at, ended_at)
       VALUES (?, ?, 'failed', 'gpt-5.4', 400, 0, 0.001, 'timeout', ?, ?)`,
      uid("run"),
      tTask.id,
      nowRun,
      nowRun,
    );

    const t7 = await driver.say("通过 usage_report 工具核对今日总运行与最贵一次", "usage_report", { limit: 10 });
    assert.equal(t7.isError, false);
    assert.match(t7.output, /一共运行了 2 次/);
    assert.match(t7.output, /失败 1 次/);
    assert.match(t7.output, /0\.004200/);

    const t8 = await driver.say("验证消息持久化和轮次回放完整");
    const history = store.listChat(200, driver.session.id);
    assert.ok(history.length >= 14);

    const t9 = await driver.say("查询当前任务列表验证手动任务可见", "list_tasks", { limit: 5 });
    assert.equal(t9.isError, false);
    assert.match(t9.output, /测试成本统计/);

    const t10 = await driver.say("再次确认会话标题与消息顺序无损");
    assert.equal(store.getChatSession(driver.session.id)?.title, "核心架构讨论");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S09: Webhook ingress normalization, timing-safe secret check & SSRF import refusal
// ============================================================================
test("R2-S09 (10+ turns): multi-platform webhook normalization, secret check & SSRF import refusal", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Webhook 规范化与导入 SSRF 防护");

    const t1 = await driver.say("生成并校验 timing-safe webhook 密钥");
    const secret = createWebhookSecret();
    assert.equal(verifyWebhookSecret(secret, secret), true);
    assert.equal(verifyWebhookSecret(secret, `${secret}x`), false);
    assert.equal(verifyWebhookSecret(secret, ""), false);
    assert.equal(verifyWebhookSecret(undefined, secret), false);

    const t2 = await driver.say("解析通用 JSON webhook 负载");
    const generic = normalizeWebhookPayload({ title: "Deploy #42", text: "Production rollout ok", url: "https://example.com/d42" }, "auto");
    assert.equal(generic.length, 1);
    assert.equal(generic[0].title, "Deploy #42");

    const t3 = await driver.say("解析 Slack webhook 负载");
    const slack = normalizeWebhookPayload({ event: { type: "message", text: "Alert: latency spike", ts: "1733184000.000100" } }, "slack");
    assert.equal(slack.length, 1);
    assert.match(slack[0].abstract ?? slack[0].title, /latency spike/);

    const t4 = await driver.say("解析 Feishu 2.0 事件回调负载");
    const feishu = normalizeWebhookPayload(
      {
        schema: "2.0",
        header: { event_id: "ev_fs_1", event_type: "im.message.receive_v1", create_time: "1733184000000" },
        event: { message: { message_id: "om_1", content: JSON.stringify({ text: "请汇总今天的 PR 列表" }) } },
      },
      "feishu",
    );
    assert.equal(feishu.length, 1);
    assert.match(feishu[0].abstract ?? feishu[0].title, /PR 列表/);

    const t5 = await driver.say("解析 Email 入站负载");
    const email = normalizeWebhookPayload({ subject: "Weekly Infra Digest", from: "ops@example.com", text: "All green." }, "email");
    assert.equal(email.length, 1);
    assert.match(email[0].title, /Weekly Infra Digest/);

    const t6 = await driver.say("解析 WeCom / DingTalk 负载");
    const wecom = normalizeWebhookPayload({ MsgType: "text", Content: "磁盘使用率超过 85%", MsgId: "wc_1" }, "wecom");
    const ding = normalizeWebhookPayload({ msgtype: "text", text: { content: "值班交接提醒" }, msgId: "dt_1" }, "dingtalk");
    assert.equal(wecom.length, 1);
    assert.equal(ding.length, 1);

    const t7 = await driver.say("拒绝向 portable bundle 导入指向 127.0.0.1 的 RSS URL");
    assert.throws(
      () =>
        importMonitorBundle(store, {
          version: 1,
          monitor: { name: "SSRF RSS", intent: "test", volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 }, output: { channel: "local", notify: "always" } },
          sources: [{ name: "Bad RSS", type: "rss", config: { url: "http://127.0.0.1:8787/api/health" } }],
        }),
      /拒绝访问本地|私网/,
    );

    const t8 = await driver.say("拒绝向 portable bundle 导入指向云元数据地址的 webhookUrl");
    assert.throws(
      () =>
        importMonitorBundle(store, {
          version: 1,
          monitor: {
            name: "SSRF Webhook",
            intent: "test",
            volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
            output: { channel: "webhook", notify: "always", webhookUrl: "http://169.254.169.254/latest/meta-data/" },
          },
          sources: [],
        }),
      /拒绝访问本地|私网/,
    );

    const t9 = await driver.say("校验 assertPublicUrlSyntax 拦截 localhost 与 IPv6 ::1");
    assert.throws(() => assertPublicUrlSyntax("http://localhost:3000/secret"), /拒绝访问/);
    assert.throws(() => assertPublicUrlSyntax("http://[::1]:8080/internal"), /拒绝访问/);
    assert.equal(assertPublicUrlSyntax("https://example.com/feed.xml").hostname, "example.com");

    const t10 = await driver.say("添加合法 webhook 来源并验证可用", "add_webhook_source", {
      name: "Prod Alerts",
      platform: "slack",
    });
    assert.equal(t10.isError, false);
    assert.match(t10.output, /\/api\/hooks\//);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R2-S10: Profile probe periodic questions lifecycle (cadence, answer/skip/dismiss, sync)
// ============================================================================
test("R2-S10 (10+ turns): profile probe cadence, answer->profile+MemoryRSI sync, skip & dismiss recovery", async () => {
  const { store, runtime, dir } = fixture();
  try {
    runtime.updateSettings({ provider: "openai", apiKey: "sk-test-probe-key" });
    const driver = createConversationDriver(store, runtime, "定时画像询问闭环");

    const t1 = await driver.say("调整定时询问频率为每 3 轮一次");
    const st1 = writeProbeConfig(store, { enabled: true, everyK: 3 });
    assert.equal(st1.enabled, true);
    assert.equal(st1.everyK, 3);
    assert.equal(st1.askable, true);

    const t2 = await driver.say("第 2 轮尚未到达 everyK=3 触发点");
    assert.equal(shouldAskProbe(store, driver.session.id), false);

    const t3 = await driver.say("第 3 轮命中 everyK=3 触发条件");
    assert.equal(shouldAskProbe(store, driver.session.id), true);

    const q1 = {
      id: "probe_q1",
      prompt: "你更偏好哪种技术摘要风格？",
      dimension: "output" as const,
      askedAt: nowIso(),
      options: [
        { id: "a", label: "先给结论再给证据链" },
        { id: "b", label: "完整背景+方法细节" },
        { id: "c", label: "一句话速览" },
      ],
    };
    markProbeShown(store, q1, driver.session.id);

    const t4 = await driver.say("回答第一个画像问题并校验同步写入 USER.md 与 Memory RSI");
    const ans1 = recordProbeAnswer(store, { questionId: q1.id, sessionId: driver.session.id, action: "answer", answerId: "a" });
    assert.equal(ans1.ok, true);
    assert.equal(ans1.profileProbe.answered, 1);
    assert.match(readProfile(store), /先给结论再给证据链/);
    const recalled = recallMemories(store, { query: "先给结论再给证据链", limit: 5 });
    assert.ok(recalled.results.some((r) => r.item.content.includes("先给结论再给证据链")));

    const t5 = await driver.say("重复回答已消费的问题应返回明确过期提示");
    const dupAns = recordProbeAnswer(store, { questionId: q1.id, action: "answer", answerId: "a" });
    assert.equal(dupAns.ok, false);
    assert.match(dupAns.error ?? "", /过期/);

    const t6 = await driver.say("注册第二个问题并选择跳过");
    const q2 = { ...q1, id: "probe_q2", prompt: "你常用的编程语言？", dimension: "identity" as const };
    markProbeShown(store, q2, driver.session.id);
    const skipRes = recordProbeAnswer(store, { questionId: q2.id, action: "skip" });
    assert.equal(skipRes.ok, true);
    assert.equal(skipRes.profileProbe.skipped, 1);
    assert.equal(skipRes.profileProbe.enabled, true);

    const t7 = await driver.say("注册第三个问题并点击关闭询问（dismiss）");
    const q3 = { ...q1, id: "probe_q3", prompt: "是否需要周末静默？", dimension: "boundaries" as const };
    markProbeShown(store, q3, driver.session.id);
    const dismissRes = recordProbeAnswer(store, { questionId: q3.id, action: "dismiss" });
    assert.equal(dismissRes.ok, true);
    assert.equal(dismissRes.profileProbe.dismissed, 1);
    assert.equal(dismissRes.profileProbe.enabled, false);
    assert.equal(dismissRes.profileProbe.askable, false);

    const t8 = await driver.say("关闭后即使轮数整除也不应再触发询问");
    assert.equal(shouldAskProbe(store, driver.session.id), false);

    const t9 = await driver.say("从设置重新启用询问并校验 disabledReason 被清空");
    const reEnabled = writeProbeConfig(store, { enabled: true, everyK: 100 });
    assert.equal(reEnabled.enabled, true);
    assert.equal(reEnabled.everyK, 50); // clamped to max 50
    assert.equal(reEnabled.disabledReason, undefined);

    const t10 = await driver.say("读取当前画像确认定时询问沉淀已生效", "read_profile");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /先给结论再给证据链/);
    assert.equal(probeStatus(store).answered, 1);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});
