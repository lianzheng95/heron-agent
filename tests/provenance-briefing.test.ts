import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { SCHEMA_VERSION } from "../server/db.js";
import { flushPendingMonitors, ingestItems, queryEvents, routeEventsToMonitor } from "../server/events.js";
import {
  appendHistoryJournal,
  appendMonitorProgress,
  listHistoryJournals,
  readHistoryJournal,
  readMonitorProgress,
} from "../server/memory.js";
import { recallMemories, recordMemoryItem } from "../server/memory-rsi.js";
import { buildDigest } from "../server/digest.js";
import { buildWeeklyReport } from "../server/weekly.js";
import { discussedTaskSessions } from "../web/src/thread-model.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-prov-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("v15 provenance persists chat -> monitor -> inbox event -> task lineage across flush and reload", () => {
  const { store, dir } = fixture();
  try {
    assert.equal(SCHEMA_VERSION, 15);
    const chat = store.createChatSession("AI 论文跟踪讨论");
    const monitor = store.addMonitor({
      name: "AI 论文速读",
      intent: "只看 Agent 方向论文",
      sourceIds: ["arxiv-ai"],
      volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 20 },
      originType: "chat",
      originChatSessionId: chat.id,
      intentSource: "chat",
    });

    assert.equal(monitor.originType, "chat");
    assert.equal(monitor.originChatSessionId, chat.id);
    assert.ok(monitor.provenanceTags?.includes("origin:chat"));
    assert.ok(monitor.provenanceTags?.includes(`chat:${chat.id}`));

    const source = store.getSource("arxiv-ai")!;
    ingestItems(store, source, [
      {
        externalId: "arxiv-2612-0001",
        title: "Agentic Memory Lineage",
        url: "https://arxiv.org/abs/2612.0001",
        abstract: "End-to-end provenance tracking for personal agents.",
      },
    ]);

    const flushed = flushPendingMonitors(store);
    assert.equal(flushed, 1);

    const tasks = store.listTasks(10);
    assert.equal(tasks.length, 1);
    const task = tasks[0];
    assert.equal(task.monitorId, monitor.id);
    assert.equal(task.triggerKind, "monitor");
    assert.equal(task.originChatSessionId, chat.id);
    assert.ok(task.eventId, "buffered pending item must preserve eventId on flush");
    assert.ok(task.provenanceTags?.includes(`event:${task.eventId}`));
    assert.ok(task.provenanceTags?.includes(`chat:${chat.id}`));

    // Inbox reverse lookup returns downstream routed tasks
    const inboxPage = queryEvents(store, { limit: 10 });
    assert.equal(inboxPage.events.length, 1);
    assert.equal(inboxPage.events[0].routedTasks?.length, 1);
    assert.equal(inboxPage.events[0].routedTasks?.[0].taskId, task.id);
    assert.equal(inboxPage.events[0].routedTasks?.[0].monitorId, monitor.id);

    // Reload from disk to verify persistence
    store.close();
    const reopened = new Store(dir);
    try {
      const reloadedMonitor = reopened.getMonitor(monitor.id)!;
      assert.equal(reloadedMonitor.originChatSessionId, chat.id);
      assert.equal(reloadedMonitor.originType, "chat");
      const reloadedTask = reopened.getTask(task.id)!;
      assert.equal(reloadedTask.eventId, task.eventId);
      assert.equal(reloadedTask.originChatSessionId, chat.id);
      assert.equal(reloadedTask.triggerKind, "monitor");
    } finally {
      reopened.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("schedule and manual inbox routing preserve upstream provenance and scheduleId", () => {
  const { store, dir } = fixture();
  try {
    const chat = store.createChatSession("早报计划会话");
    const schedule = store.addSchedule({
      instruction: "每天汇总 AI 行业头条",
      timeOfDay: "09:00",
      frequency: "daily",
      originType: "chat",
      originChatSessionId: chat.id,
    });
    assert.equal(schedule.originType, "chat");
    assert.equal(schedule.originChatSessionId, chat.id);
    assert.ok(schedule.provenanceTags?.includes(`chat:${chat.id}`));

    const scheduledTask = store.createManualTask({
      instruction: schedule.instruction,
      triggerKind: "schedule",
      scheduleId: schedule.id,
      originChatSessionId: schedule.originChatSessionId,
      provenanceTags: schedule.provenanceTags,
    });
    assert.equal(scheduledTask.triggerKind, "schedule");
    assert.equal(scheduledTask.scheduleId, schedule.id);
    assert.equal(scheduledTask.originChatSessionId, chat.id);
    assert.ok(scheduledTask.provenanceTags?.includes(`schedule:${schedule.id}`));

    // Inbox route from chat records inbox_route + chatSessionId
    const source = store.getSource("openai-blog")!;
    ingestItems(store, source, [
      { externalId: "post-1", title: "Release Notes", url: "https://openai.com/blog/1" },
    ]);
    const evt = queryEvents(store, { sourceId: source.id }).events[0];
    const monitor = store.addMonitor({ name: "博客精选", intent: "总结重点", sourceIds: [source.id] });
    const routed = routeEventsToMonitor(store, [evt.id], monitor.id, { originChatSessionId: chat.id });
    assert.equal(routed.created, 1);

    const routedTask = store.listTasks(20).find((t) => t.eventId === evt.id)!;
    assert.equal(routedTask.triggerKind, "inbox_route");
    assert.equal(routedTask.originChatSessionId, chat.id);
    assert.ok(routedTask.provenanceTags?.includes("trigger:inbox_route"));
  } finally {
    cleanup(store, dir);
  }
});

test("provenance tags are persisted to on-disk journal, PROGRESS.md, and Memory RSI items", () => {
  const { store, dir } = fixture();
  try {
    const chat = store.createChatSession("研究记忆溯源");
    const monitor = store.addMonitor({
      name: "系统架构观察",
      intent: "跟踪本地优先 Agent 设计",
      sourceIds: ["arxiv-ai"],
      originType: "chat",
      originChatSessionId: chat.id,
    });

    const now = new Date("2026-12-02T14:30:00+08:00");
    const journalFile = appendHistoryJournal(store, {
      kind: "task_finished",
      title: "Local-First Memory Architecture",
      detail: "四层记忆与来源标签落盘",
      chatSessionId: chat.id,
      monitorId: monitor.id,
      taskId: "task_demo_1",
      provenanceTags: ["trigger:monitor", "source:arxiv-ai"],
      now,
    });
    assert.ok(fs.existsSync(journalFile));
    const journal = readHistoryJournal(store, "2026-12-02");
    assert.match(journal.content, /Local-First Memory Architecture/);
    assert.match(journal.content, new RegExp(`chat:${chat.id}`));
    assert.match(journal.content, /trigger:monitor/);
    assert.equal(listHistoryJournals(store)[0]?.date, "2026-12-02");

    appendMonitorProgress(store, monitor.id, "Local-First Memory → 完成分析", now, ["trigger:monitor", `chat:${chat.id}`]);
    const progress = readMonitorProgress(store, monitor.id);
    assert.match(progress, /trigger:monitor/);
    assert.match(progress, new RegExp(`chat:${chat.id}`));

    const recorded = recordMemoryItem(store, {
      content: "用户重点关注本地优先 Agent 的全链路来源标签落盘设计",
      dimension: "interests",
      layer: "episodic",
      sourceKind: "task_result",
      monitorId: monitor.id,
      originChatSessionId: chat.id,
      taskId: "task_demo_1",
      eventId: "evt_demo_1",
      provenanceTags: ["trigger:monitor", "source:arxiv-ai"],
      now,
    });
    assert.equal(recorded.item.originChatSessionId, chat.id);
    assert.equal(recorded.item.taskId, "task_demo_1");
    assert.equal(recorded.item.eventId, "evt_demo_1");
    assert.ok(recorded.item.provenanceTags.includes("trigger:monitor"));
    assert.ok(recorded.item.tags.includes(`chat:${chat.id.toLowerCase()}`));

    const recalled = recallMemories(store, {
      query: "来源标签落盘",
      tags: [`chat:${chat.id}`],
      limit: 5,
      now,
    });
    assert.ok(recalled.results.some((hit) => hit.item.id === recorded.item.id));
  } finally {
    cleanup(store, dir);
  }
});

test("daily digest and weekly report include provenance, Mon-Sun breakdown, and monitor filter", () => {
  const { store, dir } = fixture();
  try {
    const chat = store.createChatSession("周报测试会话");
    const m1 = store.addMonitor({ name: "任务A", intent: "i", sourceIds: ["arxiv-ai"], originChatSessionId: chat.id });
    const m2 = store.addMonitor({ name: "任务B", intent: "i", sourceIds: ["openai-blog"] });

    const t1 = store.insertTask({
      monitorId: m1.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "a1",
      title: "Paper One",
      url: "https://example.com/a1",
    })!;
    store.updateTask(t1.id, {
      status: "done",
      summary: "论文一核心结论",
      finishedAt: "2026-12-02T10:00:00+08:00",
      bookmarked: true,
    });

    const t2 = store.insertTask({
      monitorId: m2.id,
      sourceId: "openai-blog",
      sourceName: "OpenAI Blog",
      externalId: "b1",
      title: "Blog Two",
      url: "https://example.com/b1",
    })!;
    store.updateTask(t2.id, {
      status: "done",
      summary: "博客二结论",
      finishedAt: "2026-12-02T11:00:00+08:00",
    });

    const dailyAll = buildDigest(store, { date: "2026-12-02" });
    assert.equal(dailyAll.done, 2);
    assert.equal(dailyAll.bookmarked, 1);
    const dailyT1 = dailyAll.items.find((i) => i.id === t1.id)!;
    assert.equal(dailyT1.monitorId, m1.id);
    assert.equal(dailyT1.originChatSessionId, chat.id);
    assert.equal(dailyT1.bookmarked, true);

    const dailyM1 = buildDigest(store, { date: "2026-12-02", monitorId: m1.id });
    assert.equal(dailyM1.done, 1);
    assert.equal(dailyM1.items[0].id, t1.id);

    const weeklyThis = buildWeeklyReport(store, new Date("2026-12-02T18:00:00+08:00"), 0);
    assert.equal(weeklyThis.done, 2);
    assert.equal(weeklyThis.bookmarked, 1);
    assert.equal(weeklyThis.daily.length, 7);
    const wed = weeklyThis.daily.find((d) => d.date === "2026-12-02")!;
    assert.equal(wed.done, 2);
    const weeklyItem = weeklyThis.groups.flatMap((g) => g.items).find((i) => i.id === t1.id)!;
    assert.equal(weeklyItem.originChatSessionId, chat.id);
    assert.equal(weeklyItem.monitorId, m1.id);

    const weeklyM1 = buildWeeklyReport(store, new Date("2026-12-02T18:00:00+08:00"), 0, { monitorId: m1.id });
    assert.equal(weeklyM1.done, 1);

    const sessions = discussedTaskSessions([
      { sessionId: chat.id, text: `关于这条结果：Paper One（结果 ID：${t1.id}），请分析` },
    ]);
    assert.equal(sessions.get(t1.id), chat.id);
  } finally {
    cleanup(store, dir);
  }
});
