import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { dueArchiveDate, exportDay, listArchives, pruneArchives } from "../server/archive.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-archive-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("a day is archived once the configured hour passes, and only once", () => {
  const now = new Date("2026-11-27T09:30:00"); // local time
  assert.equal(dueArchiveDate(now, 9, new Set()), "2026-11-26");
  assert.equal(dueArchiveDate(now, 9, new Set(["2026-11-26"])), null);
  assert.equal(dueArchiveDate(new Date("2026-11-27T08:00:00"), 9, new Set()), null);
});

test("exportDay writes a digest file with that day's count", () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({ name: "论文", intent: "i", sourceIds: ["arxiv-ai"] });
    const task = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "a",
      title: "Paper a",
      url: "https://example.com/a",
    })!;
    store.updateTask(task.id, { status: "done", summary: "结论", finishedAt: "2026-11-26T10:00:00.000Z" });

    const result = exportDay(store, "2026-11-26");
    assert.equal(result.count, 1);
    assert.ok(fs.existsSync(result.path));
    assert.match(fs.readFileSync(result.path, "utf8"), /Paper a/);
    assert.equal(listArchives(path.dirname(result.path)).length, 1);
  } finally {
    close(store, dir);
  }
});

test("old archives are pruned, newest kept", () => {
  const { store, dir } = fixture();
  try {
    const archiveDir = path.join(dir, "exports");
    fs.mkdirSync(archiveDir, { recursive: true });
    for (let index = 1; index <= 5; index += 1) {
      fs.writeFileSync(path.join(archiveDir, `digest-2026-11-0${index}.md`), "x");
    }
    assert.equal(listArchives(archiveDir).length, 5);
    assert.equal(pruneArchives(archiveDir, 2), 3);
    assert.deepEqual(
      listArchives(archiveDir).map((file) => file.name),
      ["digest-2026-11-05.md", "digest-2026-11-04.md"],
    );
  } finally {
    close(store, dir);
  }
});
