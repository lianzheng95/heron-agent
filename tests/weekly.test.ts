import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildTrend, buildWeeklyReport, buildWeeklySeries, lastWeekRange, weekRange } from "../server/weekly.js";
import { pushWeeklyEvent } from "../server/weekly-push.js";
import { listEvents } from "../server/events.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-weekly-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function task(store: Store, monitorId: string, key: string, status: "done" | "cancelled", finishedAt: string, bookmarked = false): void {
  const created = store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: key,
    title: `Paper ${key}`,
    url: `https://example.com/${key}`,
  })!;
  store.updateTask(created.id, {
    status,
    summary: status === "done" ? `结论 ${key}` : undefined,
    cancelReason: status === "cancelled" ? "不相关" : undefined,
    finishedAt,
    bookmarked,
  });
}

test("the series covers the last four weeks, oldest first, ending with this week", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"] });
    task(store, monitor.id, "w1", "done", "2026-11-17T10:00:00.000Z"); // 11-16..11-22
    task(store, monitor.id, "w2", "done", "2026-11-10T10:00:00.000Z"); // 11-09..11-15
    task(store, monitor.id, "w2b", "cancelled", "2026-11-11T10:00:00.000Z");
    task(store, monitor.id, "w3", "done", "2026-11-03T10:00:00.000Z"); // 11-02..11-08
    task(store, monitor.id, "now", "done", "2026-11-25T10:00:00.000Z"); // current week
    task(store, monitor.id, "too-old", "done", "2026-10-20T10:00:00.000Z");

    const series = buildWeeklySeries(store, new Date("2026-11-25T10:00:00"), 4);
    assert.equal(series.length, 4);
    assert.equal(series[0].start, "2026-11-02");
    assert.equal(series[3].start, "2026-11-23");
    assert.deepEqual(series.map((point) => point.done), [1, 1, 1, 1]);
    assert.deepEqual(series.map((point) => point.cancelled), [0, 1, 0, 0]);
    assert.equal(series[3].label, "本周");

    const report = buildWeeklyReport(store, new Date("2026-11-25T10:00:00"));
    assert.equal(report.series.length, 4, "the report carries the chart data");
  } finally {
    close(store, dir);
  }
});

test("the report splits results by source kind", () => {
  const { store, dir } = fixture();
  try {
    const rss = store.addSource({ name: "团队博客", type: "rss", config: { url: "https://example.com/feed.xml" } });
    const monitor = store.addMonitor({ name: "混合来源", intent: "i", sourceIds: ["arxiv-ai", rss.id] });
    task(store, monitor.id, "a", "done", "2026-11-17T10:00:00.000Z"); // arXiv
    const rssTask = store.insertTask({
      monitorId: monitor.id,
      sourceId: rss.id,
      sourceName: "团队博客",
      externalId: "rss-1",
      title: "Blog post",
      url: "https://example.com/1",
    })!;
    store.updateTask(rssTask.id, { status: "done", summary: "结论", finishedAt: "2026-11-18T10:00:00.000Z" });
    const rssSkipped = store.insertTask({
      monitorId: monitor.id,
      sourceId: rss.id,
      sourceName: "团队博客",
      externalId: "rss-2",
      title: "Blog post 2",
      url: "https://example.com/2",
    })!;
    store.updateTask(rssSkipped.id, { status: "cancelled", cancelReason: "x", finishedAt: "2026-11-19T10:00:00.000Z" });

    const report = buildWeeklyReport(store, new Date("2026-11-25T10:00:00"));
    const labels = report.sources.map((source) => source.label);
    assert.ok(labels.includes("arXiv") && labels.includes("RSS"), `sources: ${labels.join(",")}`);
    assert.equal(report.sources.find((source) => source.label === "arXiv")?.done, 1);
    assert.equal(report.sources.find((source) => source.label === "RSS")?.done, 1);
    assert.equal(report.sources.find((source) => source.label === "RSS")?.cancelled, 1);
    assert.match(report.markdown, /按来源/);
    assert.match(report.markdown, /arXiv 完成 1/);
  } finally {
    close(store, dir);
  }
});

test("the trend sentence compares with the previous week", () => {
  const up = buildTrend(
    { done: 5, cancelled: 1, bookmarked: 2, monitors: ["论文", "事故"], titles: ["Agentic RAG one", "Agentic RAG two"] },
    { done: 2, cancelled: 0, monitors: ["论文"] },
  );
  assert.match(up, /该周完成 5 条，比前一周多 3 条/);
  assert.match(up, /新涉及：事故/);
  assert.match(up, /收藏 2 条/);
  assert.match(up, /高频主题：agentic/);

  const flat = buildTrend(
    { done: 2, cancelled: 0, bookmarked: 0, monitors: ["论文"], titles: [] },
    { done: 2, cancelled: 0, monitors: ["论文"] },
  );
  assert.match(flat, /与前一周持平/);
  assert.doesNotMatch(flat, /新涉及/);

  const down = buildTrend(
    { done: 1, cancelled: 0, bookmarked: 0, monitors: ["论文"], titles: [] },
    { done: 3, cancelled: 1, monitors: ["论文"] },
  );
  assert.match(down, /比前一周少 2 条/);

  assert.match(
    buildTrend({ done: 0, cancelled: 0, bookmarked: 0, monitors: [], titles: [] }, { done: 0, cancelled: 0, monitors: [] }),
    /暂时没有趋势/,
  );
});

test("the report includes the trend line", () => {
  const { store, dir } = fixture();
  try {
    const papers = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"] });
    task(store, papers.id, "a", "done", "2026-11-17T10:00:00.000Z");
    task(store, papers.id, "b", "done", "2026-11-18T10:00:00.000Z");
    task(store, papers.id, "c", "done", "2026-11-10T10:00:00.000Z"); // previous week
    const report = buildWeeklyReport(store, new Date("2026-11-25T10:00:00"));
    assert.match(report.markdown, /> 趋势：/);
    assert.match(report.trend, /比前一周多 1 条/);
  } finally {
    close(store, dir);
  }
});

test("last week range starts on Monday and ends this Monday", () => {
  const { start, end } = lastWeekRange(new Date("2026-11-25T10:00:00")); // Wednesday
  assert.equal(start.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }), "2026/11/16");
  assert.equal(end.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }), "2026/11/23");
});

test("the weekly report aggregates last week only", () => {
  const { store, dir } = fixture();
  try {
    const papers = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"] });
    const incidents = store.addMonitor({ name: "线上事故", intent: "i", sourceIds: ["arxiv-ai"] });
    // Last week: Monday 11-16 .. Sunday 11-22 (local).
    task(store, papers.id, "a", "done", "2026-11-17T10:00:00.000Z", true);
    task(store, papers.id, "b", "cancelled", "2026-11-18T10:00:00.000Z");
    task(store, incidents.id, "c", "done", "2026-11-19T10:00:00.000Z");
    // This week: excluded.
    task(store, papers.id, "d", "done", "2026-11-25T10:00:00.000Z");

    const report = buildWeeklyReport(store, new Date("2026-11-25T10:00:00"));
    assert.equal(report.start, "2026-11-16");
    assert.equal(report.end, "2026-11-22");
    assert.equal(report.done, 2);
    assert.equal(report.cancelled, 1);
    assert.equal(report.bookmarked, 1);
    assert.equal(report.monitorCount, 2);
    assert.match(report.markdown, /# 周报/);
    assert.match(report.markdown, /## 论文速读（完成 1 · 跳过 1）/);
    assert.match(report.markdown, /★ /);
    assert.match(report.markdown, /结论 a/);
    assert.doesNotMatch(report.markdown, /Paper d/, "this week is not included");
  } finally {
    close(store, dir);
  }
});

test("week offset 0 covers the current week so far", () => {
  const { store, dir } = fixture();
  try {
    const papers = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"] });
    task(store, papers.id, "d", "done", "2026-11-25T10:00:00.000Z");
    const report = buildWeeklyReport(store, new Date("2026-11-25T10:00:00"), 0);
    assert.equal(report.start, "2026-11-23");
    assert.equal(report.done, 1);
    assert.match(report.markdown, /Paper d/);
  } finally {
    close(store, dir);
  }
});

test("a weekly report is pushed into the inbox once per week", () => {
  const { store, dir } = fixture();
  try {
    const papers = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"] });
    task(store, papers.id, "a", "done", "2026-11-17T10:00:00.000Z");
    const now = new Date("2026-11-25T10:00:00");

    const first = pushWeeklyEvent(store, now);
    assert.equal(first.created, true);
    assert.equal(first.start, "2026-11-16");
    assert.match(first.title, /周报/);

    const events = listEvents(store);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, "new");
    assert.match(events[0].abstract ?? "", /# 周报/);

    assert.equal(pushWeeklyEvent(store, now).created, false);
    assert.equal(listEvents(store).length, 1, "no duplicate weekly event");
  } finally {
    close(store, dir);
  }
});

test("an empty week is not pushed", () => {
  const { store, dir } = fixture();
  try {
    assert.equal(pushWeeklyEvent(store, new Date("2026-11-25T10:00:00")).created, false);
    assert.equal(listEvents(store).length, 0);
  } finally {
    close(store, dir);
  }
});

test("an empty week still yields a readable report", () => {
  const { store, dir } = fixture();
  try {
    const report = buildWeeklyReport(store, new Date("2026-11-25T10:00:00"));
    assert.equal(report.done, 0);
    assert.match(report.markdown, /这一周没有结果/);
  } finally {
    close(store, dir);
  }
});
