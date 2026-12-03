import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildDigest } from "../server/digest.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-digest-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function finish(store: Store, monitorId: string, key: string, status: "done" | "cancelled", finishedAt: string, summary?: string): void {
  const task = store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: key,
    title: `Paper ${key}`,
    url: `https://example.com/${key}`,
  })!;
  store.updateTask(task.id, { status, summary, cancelReason: status === "cancelled" ? "不相关" : undefined, finishedAt });
}

test("digest condenses today's results per monitor", () => {
  const { store, dir } = fixture();
  try {
    const papers = store.addMonitor({ name: "论文速读", intent: "i", sourceIds: ["arxiv-ai"] });
    const incidents = store.addMonitor({ name: "线上事故", intent: "i", sourceIds: ["arxiv-ai"] });
    finish(store, papers.id, "a", "done", "2026-11-27T10:00:00.000Z", "研究问题：X。方法：Y。结果：Z。");
    finish(store, papers.id, "b", "cancelled", "2026-11-27T11:00:00.000Z");
    finish(store, incidents.id, "c", "done", "2026-11-27T12:00:00.000Z", "事故已恢复");

    const digest = buildDigest(store, { now: new Date("2026-11-27T13:00:00.000Z") });
    assert.equal(digest.date, "2026-11-27");
    assert.equal(digest.done, 2);
    assert.equal(digest.cancelled, 1);
    assert.equal(digest.monitorCount, 2);
    assert.match(digest.markdown, /# 今日摘要/);
    assert.match(digest.markdown, /完成 2 条 · 跳过 1 条 · 涉及 2 个关注任务/);
    assert.match(digest.markdown, /## 论文速读/);
    assert.match(digest.markdown, /研究问题：X。方法：Y。结果：Z。/);
    assert.match(digest.markdown, /## 线上事故/);
    assert.match(digest.markdown, /事故已恢复/);
  } finally {
    close(store, dir);
  }
});

test("digest only includes the requested calendar day", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"] });
    finish(store, monitor.id, "yesterday", "done", "2026-11-26T10:00:00.000Z", "昨天");
    finish(store, monitor.id, "today", "done", "2026-11-27T10:00:00.000Z", "今天");

    const digest = buildDigest(store, { date: "2026-11-27" });
    assert.equal(digest.items.length, 1);
    assert.equal(digest.items[0].title, "Paper today");
    assert.doesNotMatch(digest.markdown, /昨天/);
  } finally {
    close(store, dir);
  }
});

test("an empty day still produces a useful digest", () => {
  const { store, dir } = fixture();
  try {
    const digest = buildDigest(store, { date: "2026-11-27" });
    assert.equal(digest.items.length, 0);
    assert.match(digest.markdown, /今天还没有结果/);
    assert.match(digest.markdown, /完成 0 条/);
  } finally {
    close(store, dir);
  }
});

test("an invalid date is rejected", () => {
  const { store, dir } = fixture();
  try {
    assert.throws(() => buildDigest(store, { date: "not-a-date" }), /日期格式/);
  } finally {
    close(store, dir);
  }
});
