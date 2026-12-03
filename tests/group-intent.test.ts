import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { appendIntentLine } from "../server/intent-note.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-group-intent-"));
  return { store: new Store(dir), dir };
}

test("a group note is appended once and normalised", () => {
  const intent = "只挑 agent 论文";
  const next = appendIntentLine(intent, "  都要有开源代码  ");
  assert.match(next, /只挑 agent 论文/);
  assert.match(next, /- 分组补充：都要有开源代码/);
  assert.equal(appendIntentLine(next, "都要有开源代码"), next, "no duplicates");
  assert.equal(appendIntentLine(intent, "   "), intent, "empty notes change nothing");
});

test("a group note never exceeds the intent limit", () => {
  const intent = "很长的判断标准".repeat(250);
  const next = appendIntentLine(intent, "补充".repeat(200), 4_000);
  assert.ok(next.length <= 4_000, `length ${next.length}`);
  assert.match(next, /补充/);
});

test("bulk intent edits only touch monitors that need it", () => {
  const { store, dir } = fixture();
  try {
    const a = store.addMonitor({ name: "A", intent: "只挑 agent 论文", sourceIds: ["arxiv-ai"] });
    const b = store.addMonitor({ name: "B", intent: "只挑 agent 论文", sourceIds: ["arxiv-ai"] });
    const c = store.addMonitor({ name: "C", intent: "只挑 agent 论文\n- 分组补充：都要有开源代码", sourceIds: ["arxiv-ai"] });

    const result = store.appendMonitorsIntent([a.id, b.id, c.id, "mon_missing"], "都要有开源代码");
    assert.deepEqual(result.updated.sort(), [a.id, b.id].sort());
    assert.deepEqual(result.skipped, [c.id]);
    assert.deepEqual(result.missing, ["mon_missing"]);

    assert.match(store.getMonitor(a.id)!.intent, /- 分组补充：都要有开源代码/);
    assert.equal(store.listIntentHistory(a.id)[0].source, "group", "bulk edits are labelled in history");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
