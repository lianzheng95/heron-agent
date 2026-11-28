import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-bookmark-"));
  return { store: new Store(dir), dir };
}

function makeTask(store: Store): string {
  const monitor = store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"] });
  const task = store.insertTask({
    monitorId: monitor.id,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: "a",
    title: "Paper a",
    url: "https://example.com/a",
  })!;
  return task.id;
}

test("tasks start unbookmarked and can be toggled", () => {
  const { store, dir } = fixture();
  try {
    const id = makeTask(store);
    assert.equal(store.getTask(id)!.bookmarked, false);
    const flagged = store.updateTask(id, { bookmarked: true });
    assert.equal(flagged!.bookmarked, true);
    assert.equal(store.updateTask(id, { bookmarked: false })!.bookmarked, false);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bookmarks record when they were saved and their manual rank", () => {
  const { store, dir } = fixture();
  try {
    const first = makeTask(store);
    const second = makeTask(store);
    const savedFirst = store.setBookmarked(first, true)!;
    const savedSecond = store.setBookmarked(second, true)!;
    assert.equal(savedFirst.bookmarked, true);
    assert.ok(savedFirst.bookmarkedAt, "bookmark time is recorded");
    assert.equal(savedFirst.bookmarkRank, 1);
    assert.equal(savedSecond.bookmarkRank, 2, "new bookmarks append to the list");

    store.reorderBookmarks([second, first]);
    assert.equal(store.getTask(second)!.bookmarkRank, 1);
    assert.equal(store.getTask(first)!.bookmarkRank, 2);

    const cleared = store.setBookmarked(first, false)!;
    assert.equal(cleared.bookmarked, false);
    assert.equal(cleared.bookmarkRank, 0);
    assert.equal(cleared.bookmarkedAt, undefined);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bookmarks survive a reopen", () => {
  const { store, dir } = fixture();
  const id = makeTask(store);
  store.updateTask(id, { bookmarked: true });
  store.close();

  const reopened = new Store(dir);
  try {
    assert.equal(reopened.getTask(id)!.bookmarked, true);
    assert.equal(reopened.state.tasks.find((task) => task.id === id)?.bookmarked, true);
  } finally {
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
