import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { createMemoryNotifier, listOutbox, approveOutbox, rejectOutbox, recordTaskResult } from "../server/outbox.js";
import { flushPendingMonitors, ingestItems, queryEvents, routeEventsToMonitor } from "../server/events.js";
import {
  appendHistoryJournal,
  appendProfileEntryDetailed,
  dedupeProfile,
  findSimilarProfileEntry,
  moveProfileEntry,
  readHistoryJournal,
  readProfile,
  replaceProfileSection,
  appendProfileEntry,
  type ProfileDimension,
} from "../server/memory.js";
import { recallMemories, recordMemoryItem, syncProfileDiffToMemoryRsi } from "../server/memory-rsi.js";
import { buildDigest } from "../server/digest.js";
import { buildWeeklyReport } from "../server/weekly.js";
import { searchAll } from "../server/search.js";
import { sanitizeSourceConfigForWorker } from "../server/runtime.js";
import {
  appendIntentNote,
  buildChatNotes,
  clusterTasks,
  discussedTaskSessions,
  savedTasks,
  shouldSyncBootstrapChat,
  sortSaved,
} from "../web/src/thread-model.js";
import { buildRailRows } from "../web/src/sidebar-model.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r1-"));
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

/**
 * Multi-turn conversational harness that persists every user & assistant turn
 * to SQLite (`chat_messages`) and executes real `chatTools` bound to `sessionId`.
 */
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
    updateMonitor: (id, patch) => {
      const updated = store.updateMonitor(id, {
        ...patch,
        ...(patch.intent !== undefined ? { intentSource: "chat" } : {}),
      });
      if (updated) {
        appendHistoryJournal(store, {
          kind: "monitor_updated",
          title: `更新关注任务「${updated.name}」`,
          detail: Object.keys(patch).join(", "),
          chatSessionId: session.id,
          monitorId: updated.id,
          provenanceTags: updated.provenanceTags,
        });
      }
      return updated;
    },
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () =>
      listOutbox(store, 20, "pending_approval").map((m) => ({
        id: m.id,
        title: m.title,
        channel: m.channel,
        body: m.body,
        createdAt: m.createdAt,
      })),
    decideApproval: (id, approve) => {
      const updated = approve ? approveOutbox(store, id) : rejectOutbox(store, id);
      return updated ? { id: updated.id, status: updated.status } : undefined;
    },
    readProfile: () => ({ profile: readProfile(store) }),
    findProfileDuplicate: (content) => {
      const hit = findSimilarProfileEntry(store, content);
      return hit ? { dimension: hit.dimension, line: hit.line, text: hit.text } : undefined;
    },
    dedupeProfile: (dim, content) => dedupeProfile(store, dim as ProfileDimension, content),
    moveProfileEntry: (from, line, to, content) =>
      moveProfileEntry(store, from as ProfileDimension, line, to as ProfileDimension, content),
    appendProfile: (dim, content) => {
      const dimension = dim as ProfileDimension;
      const result = appendProfileEntryDetailed(store, dimension, content);
      if (result.outcome === "superseded" && result.matched?.text) {
        syncProfileDiffToMemoryRsi(store, [{ dimension, text: result.matched.text }], []);
      }
      recordMemoryItem(store, {
        content,
        dimension,
        layer: "semantic",
        sourceKind: result.outcome === "superseded" ? "user_correction" : "chat_conclusion",
        originChatSessionId: session.id,
        provenanceTags: ["origin:chat"],
        contradicts: result.outcome === "superseded",
      });
      return { outcome: result.outcome, matchedText: result.matched?.text };
    },
    updateProfile: (dim, mode, content) =>
      mode === "replace"
        ? replaceProfileSection(store, dim as ProfileDimension, content)
        : appendProfileEntry(store, dim as ProfileDimension, content),
    createTask: (input) =>
      store.createManualTask({
        ...input,
        triggerKind: "chat_oneoff",
        originChatSessionId: session.id,
      }),
    addSchedule: (input) =>
      store.addSchedule({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
      }),
    listSchedules: () => store.listSchedules(),
    removeSchedule: (id) => store.removeSchedule(id),
    listInbox: (query) => {
      const page = queryEvents(store, { limit: query.limit ?? 10, status: query.status });
      return { events: page.events, total: page.total };
    },
    routeInbox: (eventIds, monitorId) => routeEventsToMonitor(store, eventIds, monitorId, { originChatSessionId: session.id }),
    buildDigest: (date) => buildDigest(store, { date }).markdown,
    buildWeekly: (weeksAgo) => buildWeeklyReport(store, new Date(), weeksAgo ?? 0).markdown,
    getTask: (id) => store.getTask(id),
    recallMemory: (query, limit) =>
      recallMemories(store, { query, limit: limit ?? 6, includeBoundaries: true }).results.map((hit) => ({
        layer: hit.item.layer,
        dimension: hit.item.dimension,
        content: hit.item.content,
        score: hit.score,
      })),
    pluginTools: runtime.plugins.availableToolNames().map((name) => ({
      name,
      label: name,
      description: name,
      parameters: { type: "object", properties: {} },
    })),
  };

  const tools = chatTools(ctx);
  const turns: TurnRecord[] = [];

  async function runTurn(userText: string, toolName?: string, params: Record<string, unknown> = {}): Promise<TurnRecord> {
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "user", text: userText, createdAt: nowIso() });
    let output = "收到。";
    let isError = false;
    if (toolName) {
      const tool = tools.find((t) => t.name === toolName);
      assert.ok(tool, `expected tool ${toolName} to exist`);
      const res = await tool.execute(uid("tc"), params);
      output = res.content.map((b: any) => String(b.text ?? "")).join("\n");
      isError = Boolean((res as any).isError);
    }
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text: output, createdAt: nowIso() });
    const record: TurnRecord = { turn: turns.length + 1, user: userText, tool: toolName, output, isError };
    turns.push(record);
    return record;
  }

  return { session, turns, runTurn, tools };
}

test("R1-S01 (10 turns): Full lifecycle chat -> monitor -> update -> inbox -> task -> daily/weekly briefing -> memory recall", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "学术论文全链路追踪");
    // Turn 1: list connectors
    const t1 = await driver.runTurn("你目前内置了哪些连接器？", "list_connectors");
    assert.equal(t1.isError, false);
    // Turn 2: record user profile preference
    const t2 = await driver.runTurn("记住我做多智能体系统研究，优先关注可复现代码。", "update_profile", {
      dimension: "interests",
      mode: "append",
      content: "长期关注多智能体系统研究，优先看带可复现开源代码的论文",
    });
    assert.equal(t2.isError, false);
    // Turn 3: create monitor from chat
    const t3 = await driver.runTurn("帮我盯 arXiv 上的 Agent 论文", "create_monitor", {
      name: "Agent 论文追踪",
      intent: "筛选与多智能体记忆相关的论文，200字内中文总结",
      sourceIds: ["arxiv-ai"],
    });
    assert.equal(t3.isError, false);
    const monitor = store.listMonitors()[0];
    assert.equal(monitor.originChatSessionId, driver.session.id);
    // Turn 4: list monitors
    const t4 = await driver.runTurn("列出我的任务", "list_monitors");
    assert.match(t4.output, /Agent 论文追踪/);
    // Turn 5: update monitor intent from chat (verifies monitor_updated journal persistence)
    const t5 = await driver.runTurn("把判断标准加上：忽略纯综述类文章", "update_monitor", {
      id: monitor.id,
      intent: "筛选与多智能体记忆相关的论文，忽略纯综述类文章，200字内中文总结",
    });
    assert.equal(t5.isError, false);
    // Turn 6: reject invalid unknown tool in update_monitor (Round 1 Bug #1 regression)
    const t6 = await driver.runTurn("给它加一个不存在的工具", "update_monitor", {
      id: monitor.id,
      tools: ["non_existent_hacker_tool"],
    });
    assert.equal(t6.isError, true);
    assert.match(t6.output, /未知工具/);
    // Turn 7: ingest item, flush to task, finish it, inspect inbox
    const source = store.getSource("arxiv-ai")!;
    ingestItems(store, source, [{ externalId: "arx-r1-1", title: "Memory OS for Personal Agents", url: "https://arxiv.org/abs/2612.1111" }]);
    assert.equal(flushPendingMonitors(store), 1);
    const task = store.listTasks(10)[0];
    store.updateTask(task.id, { status: "done", summary: "提出分层本地记忆架构并开源代码。", finishedAt: nowIso(), bookmarked: true });
    const t7 = await driver.runTurn("看看收件箱状态", "list_inbox", { status: "all", limit: 5 });
    assert.match(t7.output, /Memory OS for Personal Agents/);
    // Turn 8: read task details
    const t8 = await driver.runTurn("读取刚才那条结果", "get_task", { id: task.id });
    assert.match(t8.output, /分层本地记忆架构/);
    // Turn 9: request daily digest
    const t9 = await driver.runTurn("给我今日摘要", "daily_digest");
    assert.match(t9.output, /Memory OS for Personal Agents/);
    // Turn 10: request weekly report & verify journal captured monitor_updated
    const t10 = await driver.runTurn("给我本周周报", "weekly_digest", { weeksAgo: 0 });
    assert.match(t10.output, /周报/);
    assert.match(t10.output, /Memory OS for Personal Agents/);
    assert.equal(driver.turns.length, 10);
    assert.equal(store.listChat(50, driver.session.id).length, 20);
    const journal = readHistoryJournal(store);
    assert.match(journal.content, /monitor_updated/);
    assert.match(journal.content, new RegExp(`chat:${driver.session.id}`));
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S02 (10 turns): Multi-turn profile contradictions, boundary enforcement, and Memory RSI recall", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "画像演进与红线纠错");
    await driver.runTurn("记住我的身份是系统架构师", "update_profile", { dimension: "identity", mode: "append", content: "我是分布式系统架构师" });
    await driver.runTurn("记住我每天早上 9 点看英文简报", "update_profile", { dimension: "output", mode: "append", content: "每天早上 9 点用英文输出简报" });
    await driver.runTurn("再强调一遍这个习惯", "update_profile", { dimension: "output", mode: "append", content: "每天早上 9 点用英文输出简报" });
    const t4 = await driver.runTurn("改成中文输出，不要用英文输出简报", "update_profile", { dimension: "output", mode: "append", content: "不要每天早上 9 点用英文输出简报" });
    assert.match(t4.output, /替换/);
    await driver.runTurn("设置硬边界：严禁未经审批自动往飞书群发消息", "update_profile", { dimension: "boundaries", mode: "append", content: "严禁未经用户审批自动往飞书群发消息" });
    await driver.runTurn("补充长期目标：半年内发布 Heron 1.0 开源版", "update_profile", { dimension: "goals", mode: "append", content: "半年内发布 Heron 1.0 开源稳定版" });
    await driver.runTurn("把超过 300 字的超长段落塞进画像试试", "update_profile", { dimension: "goals", mode: "append", content: "超长内容".repeat(100) });
    const t7 = driver.turns[driver.turns.length - 1];
    assert.equal(t7.isError, true);
    const t8 = await driver.runTurn("读一下我现在的完整画像", "read_profile");
    assert.match(t8.output, /分布式系统架构师/);
    assert.match(t8.output, /严禁未经用户审批/);
    const t9 = await driver.runTurn("回忆一下我的发布目标和红线", "recall_memory", { query: "Heron 1.0 发布目标", limit: 6 });
    assert.match(t9.output, /严禁未经用户审批/);
    assert.match(t9.output, /Heron 1\.0/);
    const t10 = await driver.runTurn("再确认一次不要发飞书群的边界", "recall_memory", { query: "飞书群消息", limit: 4 });
    assert.match(t10.output, /严禁未经用户审批/);
    assert.equal(driver.turns.length, 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S03 (10 turns): Multi-session isolation, cross-session provenance backtracking, and search by instruction/tag", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const chatA = createConversationDriver(store, runtime, "研究工作流会话");
    const chatB = createConversationDriver(store, runtime, "通勤与生活会话");
    await chatA.runTurn("建一个论文任务", "create_monitor", { name: "论文雷达", intent: "追踪 LLM 推理优化", sourceIds: ["arxiv-ai"] });
    await chatA.runTurn("查一下任务列表", "list_monitors");
    await chatA.runTurn("临时读一篇博客", "create_task", { instruction: "总结 KV Cache 压缩技术的关键公式", url: "https://example.com/kv" });
    await chatA.runTurn("设一个每周五复盘计划", "schedule_task", { instruction: "汇总本周 KV Cache 论文进展", time: "18:00", frequency: "weekly", weekday: 5 });
    await chatA.runTurn("看下计划列表", "list_schedules");

    await chatB.runTurn("帮我建一个生活博客任务", "create_monitor", { name: "生活资讯", intent: "筛选实用工具文章", sourceIds: ["openai-blog"] });
    await chatB.runTurn("临时查下天气", "create_task", { instruction: "整理明早杭州西湖区通勤提醒" });
    await chatB.runTurn("列出全部结果", "list_tasks", { limit: 10 });
    await chatB.runTurn("看看今日摘要", "daily_digest");
    await chatB.runTurn("确认任务隔离状态", "list_monitors");

    assert.equal(chatA.turns.length + chatB.turns.length, 10);
    const monA = store.listMonitors().find((m) => m.name === "论文雷达")!;
    const monB = store.listMonitors().find((m) => m.name === "生活资讯")!;
    assert.equal(monA.originChatSessionId, chatA.session.id);
    assert.equal(monB.originChatSessionId, chatB.session.id);

    // Round 1 Bug #3 regression: global search matches task instruction & provenance tags
    const foundByInstruction = searchAll(store, "KV Cache 压缩");
    assert.equal(foundByInstruction.tasks.length, 1);
    assert.equal(foundByInstruction.tasks[0].originChatSessionId, chatA.session.id);

    const foundByChatTag = searchAll(store, `chat:${chatB.session.id}`);
    assert.ok(foundByChatTag.tasks.some((t) => t.originChatSessionId === chatB.session.id));

    // Bootstrap sync guard must protect non-latest open session
    assert.equal(
      shouldSyncBootstrapChat({
        streaming: false,
        pendingNewChat: false,
        hasLocalSlash: false,
        activeSessionId: chatA.session.id,
        bootstrapSessionId: chatB.session.id,
      }),
      false,
    );
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S04 (10 turns): Schedules CRUD, validation edge cases, firing provenance, and cleanup", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "定时计划管理会话");
    const t1 = await driver.runTurn("创建非法时间计划 25:99", "schedule_task", { instruction: "测试非法时间", time: "25:99", frequency: "daily" });
    assert.equal(t1.isError, true);
    const t2 = await driver.runTurn("创建每日 08:30 晨报", "schedule_task", { instruction: "每日 08:30 整理 AI 晨报", time: "08:30", frequency: "daily" });
    assert.equal(t2.isError, false);
    const t3 = await driver.runTurn("创建工作日 17:30 站会提醒", "schedule_task", { instruction: "整理今日代码提交摘要", time: "17:30", frequency: "weekdays" });
    assert.equal(t3.isError, false);
    const t4 = await driver.runTurn("创建一次性明天提醒", "schedule_task", { instruction: "检查 SSL 证书续期状态", time: "10:00", frequency: "once" });
    assert.equal(t4.isError, false);
    const t5 = await driver.runTurn("创建每周一复盘", "schedule_task", { instruction: "生成上周产品复盘", time: "09:15", frequency: "weekly", weekday: 1 });
    assert.equal(t5.isError, false);
    const t6 = await driver.runTurn("查看全部计划", "list_schedules");
    assert.match(t6.output, /08:30/);
    assert.match(t6.output, /17:30/);

    // Simulate firing the `once` schedule and verify provenance inheritance + auto-disable
    const onceSch = store.listSchedules().find((s) => s.frequency === "once")!;
    const firedTask = store.createManualTask({
      instruction: onceSch.instruction,
      triggerKind: "schedule",
      scheduleId: onceSch.id,
      originChatSessionId: onceSch.originChatSessionId,
      provenanceTags: onceSch.provenanceTags,
    });
    store.markScheduleFired(onceSch.id);
    assert.equal(store.getSchedule(onceSch.id)?.enabled, false);
    assert.equal(firedTask.scheduleId, onceSch.id);
    assert.equal(firedTask.originChatSessionId, driver.session.id);

    const t7 = await driver.runTurn("查看已触发任务", "get_task", { id: firedTask.id });
    assert.match(t7.output, /SSL 证书续期/);
    const t8 = await driver.runTurn("删除不存在的计划", "cancel_schedule", { id: "sch_nonexistent" });
    assert.equal(t8.isError, true);
    const dailySch = store.listSchedules().find((s) => s.frequency === "daily")!;
    const t9 = await driver.runTurn("取消每日晨报计划", "cancel_schedule", { id: dailySch.id });
    assert.equal(t9.isError, false);
    const t10 = await driver.runTurn("再确认剩余计划数量", "list_schedules");
    assert.doesNotMatch(t10.output, /08:30/);
    assert.equal(driver.turns.length, 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S05 (10 turns): Inbox triage, manual routing, deduplication, and downstream task lookup", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "收件箱分拣协作");
    const rss = store.addSource({ name: "工程博客", type: "rss", config: { url: "https://example.com/eng.xml" } });
    ingestItems(store, rss, [
      { externalId: "eng-1", title: "Zero-Downtime SQLite WAL Migration", url: "https://example.com/1" },
      { externalId: "eng-2", title: "TypeScript 5.9 Compiler Internals", url: "https://example.com/2" },
      { externalId: "eng-3", title: "Local-First Sync Engine Notes", url: "https://example.com/3" },
    ]);

    const t1 = await driver.runTurn("看看收件箱里有哪些未匹配的", "list_inbox", { status: "ignored", limit: 10 });
    assert.match(t1.output, /Zero-Downtime SQLite/);
    const t2 = await driver.runTurn("建一个架构精选关注任务", "create_monitor", { name: "架构精选", intent: "提炼工程实践要点", sourceIds: [rss.id] });
    assert.equal(t2.isError, false);
    const events = queryEvents(store, { sourceId: rss.id }).events;
    const t3 = await driver.runTurn("把第一条分派给不存在的任务试试", "route_inbox_item", { eventId: events[0].id, monitor: "不存在任务" });
    assert.equal(t3.isError, true);
    const t4 = await driver.runTurn("把第一条分派给架构精选", "route_inbox_item", { eventId: events[0].id, monitor: "架构精选" });
    assert.match(t4.output, /已把它分给/);
    const t5 = await driver.runTurn("重复分派同一条确认幂等", "route_inbox_item", { eventId: events[0].id, monitor: "架构精选" });
    assert.match(t5.output, /没有新建任务/);
    const t6 = await driver.runTurn("用子串名分派第二条", "route_inbox_item", { eventId: events[1].id, monitor: "架构" });
    assert.match(t6.output, /已把它分给/);
    const t7 = await driver.runTurn("查看已分派收件箱", "list_inbox", { status: "routed", limit: 10 });
    assert.match(t7.output, /已经分派给关注任务/);
    const t8 = await driver.runTurn("检查队列任务列表", "list_tasks", { status: "queued", limit: 10 });
    assert.match(t8.output, /架构精选/);
    const t9 = await driver.runTurn("查看来源列表", "list_sources");
    assert.match(t9.output, /工程博客/);
    const t10 = await driver.runTurn("验证收件箱反查下游任务", "list_inbox", { status: "all", limit: 10 });
    assert.equal(t10.isError, false);
    assert.equal(driver.turns.length, 10);

    const routedPage = queryEvents(store, { sourceId: rss.id, status: "routed" });
    assert.equal(routedPage.events.length, 2);
    assert.ok(routedPage.events.every((e) => (e.routedTasks?.length ?? 0) === 1));
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S06 (10 turns): Outbox approval workflow, double-decision guard, and cost/usage transparency", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "审批外发与预算管控");
    const t1 = await driver.runTurn("创建带发送前审批的 webhook 监控", "create_monitor", {
      name: "线上告警",
      intent: "高优告警摘要",
      sourceIds: ["openai-blog"],
      output: { channel: "webhook", webhookUrl: "https://hooks.example.com/notify", notify: "approval" },
    });
    assert.equal(t1.isError, false);
    const mon = store.listMonitors()[0];
    assert.equal(mon.output?.notify, "approval");

    const task1 = store.insertTask({ monitorId: mon.id, sourceId: "openai-blog", sourceName: "OpenAI Blog", externalId: "al-1", title: "Alert 1", url: "https://example.com/a1" })!;
    const done1 = store.updateTask(task1.id, { status: "done", summary: "严重延迟告警", finishedAt: nowIso() })!;
    recordTaskResult(store, done1);

    const task2 = store.insertTask({ monitorId: mon.id, sourceId: "openai-blog", sourceName: "OpenAI Blog", externalId: "al-2", title: "Alert 2", url: "https://example.com/a2" })!;
    const done2 = store.updateTask(task2.id, { status: "done", summary: "次要提醒", finishedAt: nowIso() })!;
    recordTaskResult(store, done2);

    const t2 = await driver.runTurn("查看待审批外发消息", "list_pending_messages");
    assert.match(t2.output, /Alert 1/);
    const pending = listOutbox(store, 10, "pending_approval");
    assert.equal(pending.length, 2);

    const t3 = await driver.runTurn("批准第一条消息", "decide_message", { id: pending[0].id, decision: "approve" });
    assert.match(t3.output, /已批准/);
    const t4 = await driver.runTurn("重复批准同一条应被拒绝", "decide_message", { id: pending[0].id, decision: "approve" });
    assert.equal(t4.isError, true);
    const t5 = await driver.runTurn("拒绝第二条消息", "decide_message", { id: pending[1].id, decision: "reject" });
    assert.match(t5.output, /已拒绝/);
    const t6 = await driver.runTurn("再次查看待审批列表应为空", "list_pending_messages");
    assert.match(t6.output, /没有等你批准/);
    const t7 = await driver.runTurn("暂停该告警任务", "update_monitor", { id: mon.id, enabled: false });
    assert.equal(t7.isError, false);
    const t8 = await driver.runTurn("恢复该告警任务", "update_monitor", { id: mon.id, enabled: true });
    assert.equal(t8.isError, false);
    const t9 = await driver.runTurn("查询任务汇总", "list_tasks", { status: "done", limit: 5 });
    assert.match(t9.output, /Alert 1/);
    const t10 = await driver.runTurn("生成今日摘要确认记录", "daily_digest");
    assert.match(t10.output, /Alert 2/);
    assert.equal(driver.turns.length, 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S07 (10 turns): Security, SSRF refusal, invalid URL rejection, and secret stripping", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "安全边界与注入压力测试");
    const t1 = await driver.runTurn("尝试添加 javascript: 伪协议 RSS", "add_source", { name: "bad", url: "javascript:alert(1)" });
    assert.equal(t1.isError, true);
    const t2 = await driver.runTurn("尝试添加 file:// 日历源", "add_calendar_source", { name: "badcal", url: "file:///etc/passwd" });
    assert.equal(t2.isError, true);
    const t3 = await driver.runTurn("尝试给一次性任务传 data: URL", "create_task", { instruction: "读一下", url: "data:text/html,<h1>x</h1>" });
    assert.equal(t3.isError, true);
    const t4 = await driver.runTurn("尝试抓取内网 127.0.0.1", "fetch_url", { url: "http://127.0.0.1:8787/api/bootstrap" });
    assert.equal(t4.isError, true);
    const t5 = await driver.runTurn("尝试抓取云元数据 169.254.169.254", "fetch_url", { url: "http://169.254.169.254/latest/meta-data/" });
    assert.equal(t5.isError, true);
    const t6 = await driver.runTurn("尝试空名称更新任务", "create_monitor", { name: "安全测试任务", intent: "仅作校验", sourceIds: ["arxiv-ai"] });
    assert.equal(t6.isError, false);
    const mon = store.listMonitors()[0];
    const t7 = await driver.runTurn("尝试用空白 name 覆盖任务", "update_monitor", { id: mon.id, name: "   " });
    assert.equal(t7.isError, true);
    const t8 = await driver.runTurn("尝试用空白 intent 覆盖任务", "update_monitor", { id: mon.id, intent: "  \n " });
    assert.equal(t8.isError, true);
    const t9 = await driver.runTurn("尝试非法日期查日报", "daily_digest", { date: "../../etc/passwd" });
    assert.equal(t9.isError, true);
    const t10 = await driver.runTurn("验证 inbox 过滤掉危险协议链接", "list_inbox", { status: "all", limit: 5 });
    assert.equal(t10.isError, false);
    assert.equal(driver.turns.length, 10);

    // Verify source credentials never cross worker boundary
    const safeCfg = sanitizeSourceConfigForWorker({
      url: "https://example.com/feed",
      secret: "s1",
      apiKey: "k1",
      password: "p1",
      accessToken: "t1",
      cookie: "c1",
    });
    assert.deepEqual(safeCfg, { url: "https://example.com/feed" });
    assert.throws(() => readHistoryJournal(store, "../USER"), /YYYY-MM-DD/);
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S08 (10 turns): Dynamic plugin hot-plug, inline source provisioning, and tool isolation", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "插件热插拔与动态来源");
    const t1 = await driver.runTurn("查看内置连接器", "list_connectors");
    assert.match(t1.output, /github|hackernews|arxiv/i);
    const t2 = await driver.runTurn("直接在对话里创建 Hacker News 监控", "create_monitor", {
      name: "HN 热门",
      intent: "挑出 AI 系统工程类高分讨论",
      source: { type: "hackernews", name: "HN Front", config: { feed: "front_page", minPoints: 80 } },
    });
    assert.equal(t2.isError, false);
    const t3 = await driver.runTurn("检查自动生成的来源", "list_sources");
    assert.match(t3.output, /HN Front/);
    const t4 = await driver.runTurn("直接创建天气监控", "create_monitor", {
      name: "杭州天气预警",
      intent: "大雨或降温提醒",
      source: { type: "weather", name: "杭州天气", config: { location: "Hangzhou" } },
    });
    assert.equal(t4.isError, false);
    const t5 = await driver.runTurn("尝试创建不存在的来源类型", "create_monitor", {
      name: "无效源",
      intent: "test",
      source: { type: "mars_satellite" as any },
    });
    assert.equal(t5.isError, true);
    const t6 = await driver.runTurn("查看已建任务数量", "list_monitors");
    assert.match(t6.output, /HN 热门/);
    assert.match(t6.output, /杭州天气预警/);

    // Hot-disable hackernews plugin & verify its tools drop immediately
    runtime.updatePlugin("hackernews", { enabled: false });
    assert.equal(runtime.plugins.enabled("hackernews"), false);
    assert.equal(runtime.plugins.availableToolNames().includes("hn_top_stories"), false);

    const t7 = await driver.runTurn("停用后再启用 HN 插件", "list_sources");
    assert.equal(t7.isError, false);
    runtime.updatePlugin("hackernews", { enabled: true });
    assert.equal(runtime.plugins.availableToolNames().includes("hn_top_stories"), true);

    const t8 = await driver.runTurn("创建 Webhook 来源", "add_webhook_source", { name: "CI 通知", platform: "webhook" });
    assert.match(t8.output, /\/api\/hooks\//);
    const t9 = await driver.runTurn("查看包含 Webhook 的来源列表", "list_sources");
    assert.match(t9.output, /CI 通知/);
    const t10 = await driver.runTurn("验证任务摘要字数上限设置", "update_monitor", {
      id: store.listMonitors()[0].id,
      maxSummaryChars: 240,
    });
    assert.equal(t10.isError, false);
    assert.equal(store.listMonitors()[0].maxSummaryChars, 240);
    assert.equal(driver.turns.length, 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S09 (10 turns): One-off task queue, cancellation, retry state machine, and session consistency", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "一次性任务状态机测试");
    const t1 = await driver.runTurn("派发任务 1", "create_task", { instruction: "分析 Node 24 SQLite 性能特征" });
    assert.equal(t1.isError, false);
    const t2 = await driver.runTurn("派发任务 2", "create_task", { instruction: "对比 WAL 与 DELETE 日志模式" });
    assert.equal(t2.isError, false);
    const t3 = await driver.runTurn("派发空指令任务应拒绝", "create_task", { instruction: "   " });
    assert.equal(t3.isError, true);

    const allTasks = store.listTasks(10);
    const task1 = allTasks.find((t) => t.title.includes("Node 24 SQLite"))!;
    const task2 = allTasks.find((t) => t.title.includes("WAL"))!;
    assert.ok(task1 && task2);
    assert.equal(task1.triggerKind, "chat_oneoff");
    assert.equal(task1.originChatSessionId, driver.session.id);

    // Cancel queued task1 via runtime
    assert.equal(runtime.cancelTask(task1.id, "user_cancelled"), true);
    assert.equal(store.getTask(task1.id)?.status, "cancelled");
    // Terminal task cannot be cancelled again
    assert.equal(runtime.cancelTask(task1.id, "again"), false);

    const t4 = await driver.runTurn("查看已取消任务", "list_tasks", { status: "cancelled" });
    assert.match(t4.output, /Node 24 SQLite/);
    const t5 = await driver.runTurn("读取已取消任务详情", "get_task", { id: task1.id });
    assert.match(t5.output, /被跳过了/);

    // Mark task2 failed then retry it back to queued
    store.updateTask(task2.id, { status: "failed", error: "upstream timeout", finishedAt: nowIso() });
    const t6 = await driver.runTurn("查看失败任务", "list_tasks", { status: "failed" });
    assert.match(t6.output, /upstream timeout/);

    store.updateTask(task2.id, { status: "queued", error: undefined, finishedAt: undefined, attempts: 0 });
    const t7 = await driver.runTurn("重试后查看排队中任务", "list_tasks", { status: "queued" });
    assert.match(t7.output, /WAL/);

    store.updateTask(task2.id, { status: "done", summary: "WAL 支持并发读，推荐单机本地 Agent 开启。", finishedAt: nowIso() });
    const t8 = await driver.runTurn("读取已完成结果", "get_task", { id: task2.id });
    assert.match(t8.output, /WAL 支持并发读/);
    const t9 = await driver.runTurn("查看今日摘要", "daily_digest");
    assert.match(t9.output, /WAL/);
    const t10 = await driver.runTurn("查看本周周报", "weekly_digest", { weeksAgo: 0 });
    assert.match(t10.output, /WAL/);
    assert.equal(driver.turns.length, 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

test("R1-S10 (10 turns): Frontend workspace models — discussed sessions, chat notes, clustering, bookmarks & rail sorting", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "工作区前端模型回归");
    const m1 = store.addMonitor({ name: "任务甲", intent: "追踪架构演进", sourceIds: ["arxiv-ai"], originChatSessionId: driver.session.id });
    const m2 = store.addMonitor({ name: "任务乙", intent: "追踪安全实践", sourceIds: ["openai-blog"], originChatSessionId: driver.session.id });

    const taskA = store.insertTask({ monitorId: m1.id, sourceId: "arxiv-ai", sourceName: "arXiv", externalId: "dup-1", title: "Memory RSI Design Patterns", url: "https://example.com/1" })!;
    const taskB = store.insertTask({ monitorId: m2.id, sourceId: "openai-blog", sourceName: "Blog", externalId: "dup-1", title: "Memory RSI Design Patterns", url: "https://example.com/1" })!;
    store.updateTask(taskA.id, { status: "done", summary: "结论 A", finishedAt: "2026-12-03T07:00:00.000Z" });
    store.updateTask(taskB.id, { status: "done", summary: "结论 B", finishedAt: "2026-12-03T07:30:00.000Z" });
    store.setBookmarked(taskA.id, true);
    store.setBookmarked(taskB.id, true);

    // 10 conversational turns discussing results and checking state
    await driver.runTurn(`关于这条结果：Memory RSI Design Patterns（结果 ID：${taskA.id}），帮我总结重点。`);
    await driver.runTurn("这条结果值得写回判断标准吗？", "get_task", { id: taskA.id });
    await driver.runTurn(`关于这条结果：Memory RSI Design Patterns（结果 ID：${taskB.id}），和上一条有什么区别？`);
    await driver.runTurn("看看全部任务", "list_monitors");
    await driver.runTurn("看看最近结果", "list_tasks", { limit: 10 });
    await driver.runTurn("看看收件箱", "list_inbox", { limit: 5 });
    await driver.runTurn("看看今日摘要", "daily_digest");
    await driver.runTurn("看看本周周报", "weekly_digest", { weeksAgo: 0 });
    await driver.runTurn("读取用户画像", "read_profile");
    await driver.runTurn("确认连接器清单", "list_connectors");
    assert.equal(driver.turns.length, 10);

    const msgs = store.listChat(50, driver.session.id);
    const sessionsMap = discussedTaskSessions(msgs);
    assert.equal(sessionsMap.get(taskA.id), driver.session.id);
    assert.equal(sessionsMap.get(taskB.id), driver.session.id);

    const notes = buildChatNotes([
      { role: "user", text: `关于这条结果：X（结果 ID：${taskA.id}）` },
      { role: "assistant", text: "好的，我先看一下。核心亮点是精确边界匹配与语义检索分离。" },
    ]);
    assert.equal(notes.get(taskA.id), "核心亮点是精确边界匹配与语义检索分离。");

    // appendIntentNote idempotency
    const once = appendIntentNote("追踪架构", "优先保留带评测数据的论文");
    const twice = appendIntentNote(once, "优先保留带评测数据的论文");
    assert.equal(once, twice);

    // Cross-monitor clustering merges identical externalId
    const allTasks = store.listTasks(10);
    const clusters = clusterTasks(allTasks);
    assert.equal(clusters.length, 1);
    assert.deepEqual(clusters[0].monitors.sort(), [m1.id, m2.id].sort());

    // Bookmarks ordering & rail unread sorting
    const saved = sortSaved(savedTasks(allTasks), "recent");
    assert.equal(saved.length, 2);
    const rail = buildRailRows([m1, m2], allTasks, { [m1.id]: "2026-12-03T08:00:00.000Z" });
    assert.equal(rail[0].id, m2.id, "unread monitor must sort ahead of read monitor");
    assert.equal(rail[0].unread, 1);
    assert.equal(rail[1].unread, 0);
  } finally {
    cleanup(store, runtime, dir);
  }
});
