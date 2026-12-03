import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildSourceHealth } from "../server/source-health.js";
import { ingestItems } from "../server/events.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-source-health-"));
  return { store: new Store(dir), dir };
}

test("source health reports volume, routing and errors", () => {
  const { store, dir } = fixture();
  try {
    const arxiv = store.getSource("arxiv-ai")!;
    ingestItems(store, arxiv, [
      { externalId: "a", title: "Paper a", url: "https://example.com/a" },
      { externalId: "b", title: "Paper b", url: "https://example.com/b" },
    ]);
    const monitor = store.addMonitor({ name: "论文", intent: "i", sourceIds: [arxiv.id] });
    const now = new Date();
    const task = store.insertTask({
      monitorId: monitor.id,
      sourceId: arxiv.id,
      sourceName: arxiv.name,
      externalId: "a",
      title: "Paper a",
      url: "https://example.com/a",
    })!;
    store.updateTask(task.id, { status: "done", finishedAt: now.toISOString() });

    const stats = buildSourceHealth(store, now, 7);
    const entry = stats.find((source) => source.id === arxiv.id)!;
    assert.equal(entry.name, arxiv.name);
    assert.equal(entry.eventsTotal, 2);
    assert.equal(entry.eventsRecent, 2);
    assert.equal(entry.tasksTotal, 1);
    assert.equal(entry.lastTaskAt, now.toISOString());
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("old events fall outside the recent window", () => {
  const { store, dir } = fixture();
  try {
    const arxiv = store.getSource("arxiv-ai")!;
    store.db.run(
      "INSERT INTO events (id, source_id, dedupe_key, title, url, received_at) VALUES ('evt_old', ?, 'old', 'Old item', '', ?)",
      arxiv.id,
      "2026-11-01T00:00:00.000Z",
    );
    const stats = buildSourceHealth(store, new Date("2026-11-27T00:00:00.000Z"), 7);
    const entry = stats.find((source) => source.id === arxiv.id)!;
    assert.equal(entry.eventsTotal, 1);
    assert.equal(entry.eventsRecent, 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty store still returns the seeded sources", () => {
  const { store, dir } = fixture();
  try {
    const stats = buildSourceHealth(store);
    assert.ok(stats.length >= 1);
    assert.ok(stats.every((source) => source.eventsTotal === 0 && source.tasksTotal === 0));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
