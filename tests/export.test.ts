import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildExport } from "../server/export.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-export-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function finished(
  store: Store,
  monitorId: string,
  key: string,
  status: "done" | "cancelled",
  finishedAt: string,
  summary?: string,
): void {
  const task = store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: key,
    title: `Paper ${key}`,
    url: `https://example.com/${key}`,
  })!;
  store.updateTask(task.id, { status, summary, cancelReason: status === "cancelled" ? "与主题无关" : undefined, finishedAt });
}

test("markdown export groups by day and includes summaries and links", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "导出测试", intent: "i", sourceIds: ["arxiv-ai"] });
    finished(store, monitor.id, "a", "done", "2026-11-27T10:00:00.000Z", "结论 A");
    finished(store, monitor.id, "b", "cancelled", "2026-11-27T09:00:00.000Z");
    finished(store, monitor.id, "c", "done", "2026-11-26T10:00:00.000Z", "结论 C");

    const result = buildExport(store, { monitorId: monitor.id, now: new Date("2026-11-27T12:00:00.000Z") });
    assert.equal(result.count, 3);
    assert.match(result.markdown, /# AlwaysOn 结果导出/);
    assert.match(result.markdown, /关注任务：导出测试/);
    assert.match(result.markdown, /## 2026-11-27/);
    assert.match(result.markdown, /## 2026-11-26/);
    assert.match(result.markdown, /结论 A/);
    assert.match(result.markdown, /跳过原因：与主题无关/);
    assert.match(result.markdown, /https:\/\/example\.com\/a/);
    assert.ok(result.markdown.indexOf("Paper a") < result.markdown.indexOf("Paper c"), "newest first");
    assert.equal(result.dateStamp, "2026-11-27", "filename uses the local calendar day");
  } finally {
    close(store, dir);
  }
});

test("json export is machine-readable and respects the day range", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "导出测试", intent: "i", sourceIds: ["arxiv-ai"] });
    finished(store, monitor.id, "old", "done", "2026-10-01T10:00:00.000Z", "很久以前");
    finished(store, monitor.id, "new", "done", "2026-11-27T10:00:00.000Z", "最近");

    const result = buildExport(store, { monitorId: monitor.id, days: 7, now: new Date("2026-11-27T12:00:00.000Z") });
    assert.equal(result.count, 1);
    const parsed = JSON.parse(result.json) as {
      count: number;
      rangeDays: number;
      monitor: { name: string };
      items: Array<{ title: string; summary: string; status: string }>;
    };
    assert.equal(parsed.count, 1);
    assert.equal(parsed.rangeDays, 7);
    assert.equal(parsed.monitor.name, "导出测试");
    assert.equal(parsed.items[0].title, "Paper new");
    assert.equal(parsed.items[0].summary, "最近");
  } finally {
    close(store, dir);
  }
});

test("bookmarked-only export contains just the starred results", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "导出测试", intent: "i", sourceIds: ["arxiv-ai"] });
    finished(store, monitor.id, "starred", "done", "2026-11-27T10:00:00.000Z", "收藏的结论");
    finished(store, monitor.id, "plain", "done", "2026-11-27T09:00:00.000Z", "普通结论");
    const starred = store.listTasks().find((task) => task.externalId === "starred")!;
    store.updateTask(starred.id, { bookmarked: true });

    const result = buildExport(store, { now: new Date("2026-11-27T12:00:00.000Z"), bookmarkedOnly: true });
    assert.equal(result.count, 1);
    assert.match(result.markdown, /仅收藏/);
    assert.match(result.markdown, /收藏的结论/);
    assert.doesNotMatch(result.markdown, /普通结论/);
    const parsed = JSON.parse(result.json) as { bookmarkedOnly: boolean; count: number };
    assert.equal(parsed.bookmarkedOnly, true);
    assert.equal(parsed.count, 1);

    const everything = buildExport(store, { now: new Date("2026-11-27T12:00:00.000Z") });
    assert.equal(everything.count, 2, "the normal export is unaffected");
  } finally {
    close(store, dir);
  }
});

test("export without a monitor covers every monitor and ignores unfinished tasks", () => {
  const { store, dir } = fixture();
  try {
    const first = store.addMonitor({ name: "A", intent: "i", sourceIds: ["arxiv-ai"] });
    const second = store.addMonitor({ name: "B", intent: "i", sourceIds: ["arxiv-ai"] });
    finished(store, first.id, "a", "done", "2026-11-27T10:00:00.000Z", "A 的结论");
    finished(store, second.id, "b", "done", "2026-11-27T11:00:00.000Z", "B 的结论");
    const queued = store.insertTask({
      monitorId: first.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "queued",
      title: "还没处理",
      url: "https://example.com/q",
    })!;
    assert.ok(queued);

    const result = buildExport(store, { now: new Date("2026-11-27T12:00:00.000Z") });
    assert.equal(result.count, 2);
    assert.match(result.markdown, /A 的结论/);
    assert.match(result.markdown, /B 的结论/);
    assert.doesNotMatch(result.markdown, /还没处理/);
  } finally {
    close(store, dir);
  }
});
