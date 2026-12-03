import test from "node:test";
import assert from "node:assert/strict";
import { appendIntentNote, buildChatNotes, clusterTasks, discussedTaskIds, filterTasks, focusTasks, groupTasksByDay, savedClusters, savedTasks, sortSaved, titleSimilarity, unreadTasks } from "../web/src/thread-model.js";
import type { Task } from "../web/src/types.js";

function task(id: string, title: string, finishedAt?: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: id,
    title,
    url: "https://example.com",
    status: "done",
    createdAt: finishedAt ?? "2026-11-26T00:00:00.000Z",
    finishedAt,
    ...extra,
  };
}

test("search matches title, summary and skip reason, case-insensitively", () => {
  const tasks = [
    task("a", "Agentic RAG", "2026-11-26T10:00:00.000Z", { summary: "关于检索增强" }),
    task("b", "Tokenisation", "2026-11-26T11:00:00.000Z", { cancelReason: "与 agent 无关", status: "cancelled" }),
    task("c", "Other", "2026-11-26T12:00:00.000Z"),
  ];
  assert.deepEqual(filterTasks(tasks, "AGENT").map((item) => item.id), ["a", "b"]);
  assert.deepEqual(filterTasks(tasks, "检索").map((item) => item.id), ["a"]);
  assert.equal(filterTasks(tasks, "  ").length, 3, "empty query keeps everything");
  assert.equal(filterTasks(tasks, "nothing matches").length, 0);
});

test("tasks are grouped by day, newest first, with human labels", () => {
  const now = new Date("2026-11-27T09:00:00.000Z");
  const tasks = [
    task("today-1", "今天 A", "2026-11-27T08:00:00.000Z"),
    task("today-2", "今天 B", "2026-11-27T06:00:00.000Z"),
    task("yesterday", "昨天", "2026-11-26T06:00:00.000Z"),
    task("older", "更早", "2026-11-20T10:00:00.000Z"),
  ];
  const groups = groupTasksByDay(tasks, now);
  assert.deepEqual(groups.map((group) => group.label), ["今天", "昨天", "11月20日"]);
  assert.deepEqual(groups[0].tasks.map((item) => item.id), ["today-1", "today-2"]);
  assert.equal(groups[1].tasks.length, 1);
});

test("tasks without a finish time fall back to creation time", () => {
  const now = new Date("2026-11-27T09:00:00.000Z");
  const groups = groupTasksByDay(
    [task("queued", "排队中", undefined, { status: "queued", createdAt: "2026-11-27T01:00:00.000Z" })],
    now,
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "今天");
});

test("saved results keep only bookmarks, newest first", () => {
  const tasks = [
    task("old", "旧收藏", "2026-11-26T10:00:00.000Z", { bookmarked: true }),
    task("plain", "没收藏", "2026-11-27T10:00:00.000Z"),
    task("new", "新收藏", "2026-11-27T11:00:00.000Z", { bookmarked: true }),
  ];
  assert.deepEqual(savedTasks(tasks).map((item) => item.id), ["new", "old"]);
});

test("chat references are collected into discussed result ids", () => {
  const ids = discussedTaskIds([
    { text: "关于这条结果：Paper a（结果 ID：task_abc123），帮我解释" },
    { text: "顺便也看下（结果 ID：task_def456）" },
    { text: "没有引用的消息" },
  ]);
  assert.deepEqual([...ids].sort(), ["task_abc123", "task_def456"]);
  assert.equal(discussedTaskIds([]).size, 0);
});

test("chat conclusions are quoted from the assistant reply's first sentence", () => {
  const notes = buildChatNotes([
    { role: "user", text: "关于这条结果：Paper a（结果 ID：task_abc），帮我解释" },
    { role: "assistant", text: "这条结果讲的是用 DART 从失败轨迹里挖训练数据。后面还有细节。" },
    { role: "user", text: "再看（结果 ID：task_def）" },
    { role: "assistant", text: "**结论**：方法在 MATH-500 上提升明显！其余略。" },
    { role: "user", text: "没有引用" },
    { role: "assistant", text: "这条不会被记录。" },
  ]);
  assert.equal(notes.get("task_abc"), "这条结果讲的是用 DART 从失败轨迹里挖训练数据。");
  assert.equal(notes.get("task_def"), "**结论**：方法在 MATH-500 上提升明显！");
  assert.equal(notes.size, 2);
});

test("filler openers are skipped when quoting the conclusion", () => {
  const notes = buildChatNotes([
    { role: "user", text: "结果 ID：task_skip" },
    { role: "assistant", text: "我先看一下这条结果的完整内容。这篇论文提出了 DART 方法。其余略。" },
  ]);
  assert.equal(notes.get("task_skip"), "这篇论文提出了 DART 方法。");
});

test("no note without a non-empty assistant reply", () => {
  const notes = buildChatNotes([
    { role: "user", text: "结果 ID：task_x" },
    { role: "assistant", text: "   " },
    { role: "user", text: "换话题" },
    { role: "assistant", text: "好的。" },
  ]);
  assert.equal(notes.size, 0);
});

test("a long conclusion is clipped", () => {
  const long = `${"很长的一句话".repeat(40)}。`;
  const notes = buildChatNotes([
    { role: "user", text: "结果 ID：task_long" },
    { role: "assistant", text: long },
  ]);
  assert.ok((notes.get("task_long") ?? "").length <= 140);
});

test("saved results can be ordered manually, by time or by monitor", () => {
  const tasks = [
    task("a", "A", "2026-11-25T10:00:00.000Z", { bookmarked: true, bookmarkRank: 2, bookmarkedAt: "2026-11-27T10:00:00.000Z" }),
    task("b", "B", "2026-11-26T10:00:00.000Z", { bookmarked: true, bookmarkRank: 1, bookmarkedAt: "2026-11-27T09:00:00.000Z", monitorId: "m2" }),
    task("c", "C", "2026-11-24T10:00:00.000Z", { bookmarked: true, bookmarkRank: 0, bookmarkedAt: "2026-11-26T10:00:00.000Z", monitorId: "m1" }),
  ];
  assert.deepEqual(sortSaved(tasks, "manual").map((item) => item.id), ["b", "a", "c"], "rank first, unranked last");
  assert.deepEqual(sortSaved(tasks, "recent").map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(sortSaved(tasks, "oldest").map((item) => item.id), ["c", "b", "a"]);
  assert.deepEqual(sortSaved(tasks, "monitor").map((item) => item.id), ["a", "c", "b"], "ungrouped first, then monitor id");
});

test("saved results can be merged by topic", () => {
  const tasks = [
    task("a", "Production incident: checkout latency", "2026-11-27T10:00:00.000Z", { bookmarked: true, bookmarkRank: 1, monitorId: "m1" }),
    task("b", "Production incident: checkout latency", "2026-11-27T09:00:00.000Z", { bookmarked: true, bookmarkRank: 2, monitorId: "m2" }),
    task("c", "Agent memory survey", "2026-11-26T10:00:00.000Z", { bookmarked: true, bookmarkRank: 3, monitorId: "m1" }),
    task("d", "Unrelated", "2026-11-26T09:00:00.000Z"),
  ];
  const clusters = savedClusters(tasks);
  assert.equal(clusters.length, 2, "unbookmarked items are excluded");
  assert.equal(clusters[0].items.length, 2);
  assert.deepEqual(clusters[0].monitors.sort(), ["m1", "m2"]);
  assert.ok(clusters.every((cluster) => cluster.items.every((item) => item.bookmarked)));
});

test("chat conclusions can be appended to the judging criteria once", () => {
  const intent = "只挑 agent 论文，写 300 字摘要。";
  const once = appendIntentNote(intent, "优先看有开源代码的工作");
  assert.match(once, /只挑 agent 论文/);
  assert.match(once, /- 对话补充：优先看有开源代码的工作/);
  assert.equal(appendIntentNote(once, "优先看有开源代码的工作"), once, "no duplicates");
  assert.equal(appendIntentNote(intent, "   "), intent, "empty notes change nothing");
});

test("a note never pushes the criteria past the limit", () => {
  const intent = "很长的判断标准".repeat(180); // 1080 chars
  const next = appendIntentNote(intent, "新补充".repeat(100), 2_000);
  assert.ok(next.length <= 2_000, `length ${next.length}`);
  assert.match(next, /新补充/);
});

test("merged results cluster the same item across monitors", () => {
  const tasks = [
    task("a", "Production incident: checkout latency", "2026-11-27T10:00:00.000Z", { monitorId: "mon_incident", externalId: "evt_1" }),
    task("b", "Production incident: checkout latency", "2026-11-27T09:00:00.000Z", { monitorId: "mon_duty", externalId: "evt_1" }),
    task("c", "Agent memory survey", "2026-11-27T08:00:00.000Z", { monitorId: "mon_papers" }),
  ];
  const clusters = clusterTasks(tasks);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].items.length, 2, "same external id is one topic");
  assert.deepEqual(clusters[0].monitors, ["mon_incident", "mon_duty"]);
  assert.equal(clusters[1].items.length, 1);
});

test("near-identical titles cluster, unrelated titles do not", () => {
  assert.ok(titleSimilarity("Agentic RAG with self-correction", "Agentic RAG with self correction") > 0.8);
  const tasks = [
    task("a", "Agentic RAG with self-correction", "2026-11-27T10:00:00.000Z", { monitorId: "mon_a" }),
    task("b", "Agentic RAG with self-correction v2", "2026-11-27T09:00:00.000Z", { monitorId: "mon_b" }),
    task("c", "Tokenisation is not in APX", "2026-11-27T08:00:00.000Z", { monitorId: "mon_a" }),
  ];
  const clusters = clusterTasks(tasks);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].items.length, 2);
  assert.equal(clusters[1].items[0].id, "c");
});

test("an empty list produces no groups", () => {
  assert.deepEqual(groupTasksByDay([], new Date()), []);
});

test("unread results are the ones finished after the last visit", () => {
  const tasks = [
    task("read", "读过", "2026-11-26T10:00:00.000Z"),
    task("unread", "新的", "2026-11-27T10:00:00.000Z"),
    task("queued", "排队", undefined, { status: "queued", createdAt: "2026-11-27T11:00:00.000Z" }),
  ];
  const unread = unreadTasks(tasks, "2026-11-27T09:00:00.000Z");
  assert.deepEqual(unread.map((item) => item.id), ["unread", "queued"]);
  assert.equal(unreadTasks(tasks).length, 3, "never opened means everything is unread");
});

test("focus mode combines unread-only with search", () => {
  const tasks = [
    task("old-agent", "Agent 旧结果", "2026-11-26T10:00:00.000Z"),
    task("new-agent", "Agent 新结果", "2026-11-27T10:00:00.000Z"),
    task("new-other", "别的内容", "2026-11-27T11:00:00.000Z"),
  ];
  const focused = focusTasks(tasks, "2026-11-27T09:00:00.000Z", "agent", true);
  assert.deepEqual(focused.map((item) => item.id), ["new-agent"]);
  const all = focusTasks(tasks, "2026-11-27T09:00:00.000Z", "agent", false);
  assert.deepEqual(all.map((item) => item.id), ["old-agent", "new-agent"]);
});
