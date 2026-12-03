import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { findRelatedTasks, titleSimilarity } from "../server/related.js";
import type { Task } from "../server/types.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-related-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function insert(
  store: Store,
  input: { externalId: string; title: string; monitorId?: string; summary?: string; status?: Task["status"]; finishedAt?: string },
): Task {
  const task = store.insertTask({
    monitorId: input.monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: input.externalId,
    title: input.title,
    url: `https://example.com/${input.externalId}`,
  })!;
  if (input.summary || input.status) {
    store.updateTask(task.id, {
      status: input.status ?? "done",
      summary: input.summary,
      finishedAt: input.finishedAt ?? "2026-11-26T10:00:00.000Z",
    });
  }
  return store.getTask(task.id)!;
}

test("title similarity catches near-duplicates and ignores unrelated titles", () => {
  assert.ok(titleSimilarity("Agentic RAG with self-correction", "Agentic RAG with self correction") > 0.8);
  assert.ok(titleSimilarity("Agentic RAG", "Tokenisation is not in APX") < 0.1);
});

test("related lookup finds the same item across monitors first", () => {
  const { store, dir } = fixture();
  try {
    const current = insert(store, { externalId: "2611.1", title: "A paper about agents", status: "queued" });
    const twin = insert(store, {
      externalId: "2611.1",
      title: "A paper about agents",
      monitorId: "other",
      summary: "另一个任务的摘要",
      finishedAt: "2026-11-26T09:00:00.000Z",
    });
    const unrelated = insert(store, { externalId: "9999.1", title: "Pure complexity theory", summary: "无关" });

    const related = findRelatedTasks(store, current);
    assert.equal(related[0].id, twin.id);
    assert.equal(related[0].reason, "same_item");
    assert.ok(!related.some((item) => item.id === unrelated.id));
  } finally {
    close(store, dir);
  }
});

test("related lookup matches similar topics and respects the limit", () => {
  const { store, dir } = fixture();
  try {
    const current = insert(store, { externalId: "2611.2", title: "Agentic retrieval with self-correction for multi-hop QA", status: "queued" });
    const similar = insert(store, {
      externalId: "2611.0",
      title: "Agentic retrieval with self-correction",
      summary: "上一版方法",
      finishedAt: "2026-11-25T10:00:00.000Z",
    });
    for (let index = 0; index < 5; index += 1) {
      insert(store, {
        externalId: `extra-${index}`,
        title: `Agentic retrieval variant ${index}`,
        summary: `变体 ${index}`,
        finishedAt: `2026-11-2${index}T10:00:00.000Z`,
      });
    }

    const related = findRelatedTasks(store, current, 3);
    assert.equal(related.length, 3);
    assert.ok(related.some((item) => item.id === similar.id));
    assert.ok(related.every((item) => item.score >= 0.3));
  } finally {
    close(store, dir);
  }
});

test("queued or running tasks are never used as related context", () => {
  const { store, dir } = fixture();
  try {
    const current = insert(store, { externalId: "2611.3", title: "Agent memory survey", status: "queued" });
    insert(store, { externalId: "2611.4", title: "Agent memory survey v2", status: "queued" });
    assert.equal(findRelatedTasks(store, current).length, 0);
  } finally {
    close(store, dir);
  }
});
