import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import {
  PROFILE_DIMENSIONS,
  appendMonitorProgress,
  appendProfileEntry,
  deleteProfileEntry,
  ensureMemoryFiles,
  memoryPack,
  parseProfileEntries,
  readMemoryFile,
  readMonitorProgress,
  readProfile,
  readProfileEntries,
  replaceProfileSection,
  updateProfileEntry,
  writeProfile,
} from "../server/memory.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-memory-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("a fresh install writes USER.md and injects nothing", () => {
  const { store, dir } = fixture();
  try {
    ensureMemoryFiles(store);
    assert.equal(fs.existsSync(path.join(dir, "memory", "USER.md")), true);
    // Older installs used PROFILE.md; a fresh one must not create both.
    assert.equal(fs.existsSync(path.join(dir, "memory", "PROFILE.md")), false);

    const pack = memoryPack(store);
    assert.equal(pack.text, "");
    assert.deepEqual(pack.files, []);
  } finally {
    close(store, dir);
  }
});

test("the profile template does not smuggle in a summary length", () => {
  const { store, dir } = fixture();
  try {
    const raw = readProfile(store);
    assert.doesNotMatch(raw, /300/);
    assert.doesNotMatch(raw, /500/);
    assert.doesNotMatch(raw, /摘要\s*≤/);
    for (const dimension of PROFILE_DIMENSIONS) {
      assert.match(raw, new RegExp(`## ${dimension.title}`));
    }
  } finally {
    close(store, dir);
  }
});

test("appending a durable fact lands in the requested dimension and is injected", () => {
  const { store, dir } = fixture();
  try {
    appendProfileEntry(store, "identity", "角色：研究员");
    appendProfileEntry(store, "interests", "关注：办公智能体");
    appendProfileEntry(store, "output", "喜欢先给结论");

    const entries = readProfileEntries(store);
    assert.deepEqual(
      entries.map((entry) => [entry.dimension, entry.text]),
      [
        ["identity", "角色：研究员"],
        ["interests", "关注：办公智能体"],
        ["output", "喜欢先给结论"],
      ],
    );

    const pack = memoryPack(store);
    assert.match(pack.text, /研究员/);
    assert.match(pack.text, /办公智能体/);
    assert.deepEqual(pack.files, ["USER.md"]);
  } finally {
    close(store, dir);
  }
});

test("entries can be edited and deleted without touching the other dimensions", () => {
  const { store, dir } = fixture();
  try {
    appendProfileEntry(store, "goals", "目标：做完评测");
    appendProfileEntry(store, "boundaries", "不要动生产环境");
    const entry = parseProfileEntries(readProfile(store)).find((item) => item.dimension === "goals")!;

    updateProfileEntry(store, "goals", entry.line, "目标：做完办公智能体评测");
    assert.match(readProfile(store), /办公智能体评测/);
    assert.match(readProfile(store), /不要动生产环境/);

    assert.throws(() => updateProfileEntry(store, "goals", 0, "改标题"), /只能编辑该维度下的记忆条目/);
    assert.throws(() => deleteProfileEntry(store, "identity", entry.line), /只能删除该维度下的记忆条目/);

    deleteProfileEntry(store, "goals", entry.line);
    assert.doesNotMatch(readProfile(store), /办公智能体评测/);
    assert.match(readProfile(store), /不要动生产环境/);
  } finally {
    close(store, dir);
  }
});

test("replace rewrites one dimension only when asked", () => {
  const { store, dir } = fixture();
  try {
    appendProfileEntry(store, "output", "旧偏好");
    appendProfileEntry(store, "identity", "角色：工程师");
    replaceProfileSection(store, "output", "中文；先结论后细节");
    const raw = readProfile(store);
    assert.doesNotMatch(raw, /旧偏好/);
    assert.match(raw, /先结论后细节/);
    assert.match(raw, /角色：工程师/);
  } finally {
    close(store, dir);
  }
});

test("whole-document edits must keep the five sections", () => {
  const { store, dir } = fixture();
  try {
    assert.throws(() => writeProfile(store, "# USER.md\n- 只有一条"), /缺少/);
    const raw = readProfile(store).replace("## 输出偏好\n", "## 输出偏好\n- 中文\n");
    writeProfile(store, raw);
    assert.match(readProfile(store), /- 中文/);
  } finally {
    close(store, dir);
  }
});

test("the profile pack is clipped to its token budget", () => {
  const { store, dir } = fixture();
  try {
    const lines = Array.from({ length: 60 }, (_, index) => `- 兴趣 ${index}：${"很长的描述".repeat(12)}`).join("\n");
    writeProfile(
      store,
      [
        "# USER.md",
        "## 身份与场景",
        "## 长期目标与项目",
        "## 关注领域与信息源",
        lines,
        "## 输出偏好",
        "## 边界与约束",
        "",
      ].join("\n"),
    );
    const pack = memoryPack(store, { budgetTokens: 100 });
    assert.ok(Array.from(pack.text).length <= 400, `expected <=400 chars, got ${Array.from(pack.text).length}`);
    assert.match(pack.text, /…$/);
  } finally {
    close(store, dir);
  }
});

test("empty profile writes are rejected", () => {
  const { store, dir } = fixture();
  try {
    assert.throws(() => appendProfileEntry(store, "identity", "   "), /不能为空/);
    assert.throws(() => replaceProfileSection(store, "identity", "   "), /不能为空/);
  } finally {
    close(store, dir);
  }
});

test("per-monitor progress is appended, bounded, and scoped to that monitor", () => {
  const { store, dir } = fixture();
  try {
    const first = store.addMonitor({ name: "A", intent: "a", sourceIds: ["arxiv-ai"] });
    const second = store.addMonitor({ name: "B", intent: "b", sourceIds: ["arxiv-ai"] });

    for (let index = 0; index < 45; index += 1) {
      appendMonitorProgress(store, first.id, `第 ${index} 条进展`);
    }
    appendMonitorProgress(store, second.id, "B 的进展");

    const progress = readMonitorProgress(store, first.id);
    assert.equal(progress.trim().split("\n").length, 12, "progress stays bounded");
    assert.doesNotMatch(progress, /第 0 条进展/);
    assert.match(progress, /第 44 条进展/);

    const packA = memoryPack(store, { monitorId: first.id });
    assert.match(packA.text, /第 44 条进展/);
    assert.doesNotMatch(packA.text, /B 的进展/);
    assert.deepEqual(packA.files, [`monitor/${first.id}/PROGRESS.md`]);

    const packB = memoryPack(store, { monitorId: second.id });
    assert.match(packB.text, /B 的进展/);

    const raw = readMemoryFile(store, path.join(dir, "memory", "monitor", first.id, "PROGRESS.md"));
    assert.match(raw, /^- \d\d-\d\d \d\d:\d\d /, "each line carries a date and time");
  } finally {
    close(store, dir);
  }
});
