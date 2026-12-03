import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { searchAll } from "../server/search.js";
import { ingestItems } from "../server/events.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-search-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function task(store: Store, key: string, title: string, summary?: string): void {
  const monitor = store.listMonitors()[0] ?? store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"] });
  const created = store.insertTask({
    monitorId: monitor.id,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: key,
    title,
    url: `https://example.com/${key}`,
  })!;
  store.updateTask(created.id, { status: "done", summary, finishedAt: "2026-11-26T10:00:00.000Z" });
}

test("search matches result titles and summaries", () => {
  const { store, dir } = fixture();
  try {
    task(store, "a", "Agentic RAG with self-correction", "使用 DART 方法");
    task(store, "b", "Tokenisation is not in APX");
    const results = searchAll(store, "agent");
    assert.equal(results.tasks.length, 1);
    assert.match(results.tasks[0].title, /Agentic/);
    assert.equal(searchAll(store, "DART").tasks.length, 1, "summary text is searchable");
    assert.equal(searchAll(store, "nothing-here").tasks.length, 0);
  } finally {
    close(store, dir);
  }
});

test("search also looks inside the inbox", () => {
  const { store, dir } = fixture();
  try {
    const source = store.getSource("arxiv-ai")!;
    ingestItems(store, source, [
      { externalId: "x", title: "Multimodal retrieval benchmark", url: "https://example.com/x" },
      { externalId: "y", title: "Unrelated item", url: "https://example.com/y" },
    ]);
    const results = searchAll(store, "retrieval");
    assert.equal(results.events.length, 1);
    assert.match(results.events[0].title, /Multimodal/);
  } finally {
    close(store, dir);
  }
});

test("an empty query returns nothing and never scans everything", () => {
  const { store, dir } = fixture();
  try {
    task(store, "a", "Agentic RAG");
    const results = searchAll(store, "   ");
    assert.deepEqual(results, { query: "", tasks: [], events: [], messages: [] });
  } finally {
    close(store, dir);
  }
});
