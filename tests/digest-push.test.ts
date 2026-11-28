import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { listEvents } from "../server/events.js";
import { ensureDigestSource, pushDigestEvent } from "../server/digest-push.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-digest-push-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function finishTask(store: Store): void {
  const monitor = store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"] });
  const task = store.insertTask({
    monitorId: monitor.id,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: "a",
    title: "Paper a",
    url: "https://example.com/a",
  })!;
  store.updateTask(task.id, { status: "done", summary: "结论 A", finishedAt: "2026-11-26T10:00:00.000Z" });
}

test("a digest is pushed into the inbox exactly once per day", () => {
  const { store, dir } = fixture();
  try {
    finishTask(store);
    const now = new Date("2026-11-27T09:00:00");
    const first = pushDigestEvent(store, now);
    assert.equal(first.created, true);
    assert.equal(first.date, "2026-11-26");
    assert.match(first.title, /昨日摘要/);

    const events = listEvents(store);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, "new");
    assert.match(events[0].abstract ?? "", /Paper a/);
    assert.equal(events[0].sourceId, ensureDigestSource(store).id);

    const again = pushDigestEvent(store, now);
    assert.equal(again.created, false);
    assert.equal(listEvents(store).length, 1, "no duplicate event");

    const digestSources = store.listSources().filter((source) => source.type === "digest");
    assert.equal(digestSources.length, 1, "one synthetic source is reused");
  } finally {
    close(store, dir);
  }
});

test("an empty day is not pushed", () => {
  const { store, dir } = fixture();
  try {
    const result = pushDigestEvent(store, new Date("2026-11-27T09:00:00"));
    assert.equal(result.created, false);
    assert.equal(listEvents(store).length, 0);
    assert.equal(store.listSources().filter((source) => source.type === "digest").length, 0);
  } finally {
    close(store, dir);
  }
});

test("an explicit date can be pushed for the day that was viewed", () => {
  const { store, dir } = fixture();
  try {
    finishTask(store);
    const result = pushDigestEvent(store, new Date("2026-11-27T09:00:00"), "2026-11-26");
    assert.equal(result.created, true);
    assert.equal(result.date, "2026-11-26");
    assert.match(result.title, /11月26日/);
  } finally {
    close(store, dir);
  }
});
