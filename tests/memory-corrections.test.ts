import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import {
  appendProfileEntryDetailed,
  isProfileCorrection,
  listProfileRevisions,
  memoryPack,
  readMemoryFile,
  readProfile,
  readProfileEntries,
  renderProfileForPrompt,
  restoreProfileRevision,
  writeProfile,
} from "../server/memory.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-memory2-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("a correction supersedes the fact it negates instead of being dropped as a duplicate", () => {
  const { store, dir } = fixture();
  try {
    const first = appendProfileEntryDetailed(store, "output", "每周五发日报");
    assert.equal(first.outcome, "written");

    const second = appendProfileEntryDetailed(store, "output", "不要每周五发日报");
    assert.equal(second.outcome, "superseded");
    assert.equal(second.matched?.text, "每周五发日报");

    const entries = readProfileEntries(store).filter((entry) => entry.dimension === "output");
    assert.equal(entries.length, 1, "the old fact is replaced, not duplicated");
    assert.match(entries[0].text, /不要每周五发日报/);
  } finally {
    close(store, dir);
  }
});

test("a rephrasing of the same fact is still a duplicate, not a replacement", () => {
  const { store, dir } = fixture();
  try {
    appendProfileEntryDetailed(store, "interests", "关注办公智能体评测");
    const again = appendProfileEntryDetailed(store, "interests", "关注办公智能体评测方向");
    assert.equal(again.outcome, "duplicate");
    assert.equal(readProfileEntries(store).filter((entry) => entry.dimension === "interests").length, 1);
  } finally {
    close(store, dir);
  }
});

test("correction detection does not fire on unrelated facts", () => {
  assert.equal(isProfileCorrection("用中文回答", "不要用英文回答"), false);
  assert.equal(isProfileCorrection("每周五发日报", "不要每周五发日报"), true);
  assert.equal(isProfileCorrection("关注 arXiv", "关注 arXiv 的 agent 论文"), false);
});

test("every profile write leaves a restorable revision", () => {
  const { store, dir } = fixture();
  try {
    appendProfileEntryDetailed(store, "identity", "我在做一个办公智能体");
    appendProfileEntryDetailed(store, "identity", "我在做一个办公智能体项目");

    const revisions = listProfileRevisions(store);
    assert.ok(revisions.length >= 1, "a revision exists after the second write");
    const restored = restoreProfileRevision(store, revisions[0].name);
    assert.ok(restored.length > 0);
    assert.ok(fs.existsSync(path.join(dir, "memory", "history", revisions[0].name)));
  } finally {
    close(store, dir);
  }
});

test("prompt rendering keeps the newest entries and every dimension", () => {
  const { store, dir } = fixture();
  try {
    const interests = Array.from({ length: 40 }, (_, index) => `- 兴趣 ${index}：${"很长的描述".repeat(8)}`).join("\n");
    writeProfile(
      store,
      [
        "# PROFILE.md",
        "## 身份与场景",
        "- 工程师",
        "## 长期目标与项目",
        "## 关注领域与信息源",
        interests,
        "## 输出偏好",
        "- 中文，先结论",
        "## 边界与约束",
        "- 不要外发未经审批的消息",
        "",
      ].join("\n"),
    );
    const rendered = renderProfileForPrompt(readProfile(store));
    assert.match(rendered, /## 边界与约束/);
    assert.match(rendered, /不要外发未经审批的消息/, "boundaries survive a long interests list");
    assert.match(rendered, /兴趣 39/, "the newest entry survives");
    assert.doesNotMatch(rendered, /兴趣 0：/, "the oldest entry is evicted");
    assert.match(rendered, /更早的 \d+ 条已省略/);

    const pack = memoryPack(store);
    assert.ok(Array.from(pack.text).length <= 2_400);
    assert.ok(pack.tokens > 0);
  } finally {
    close(store, dir);
  }
});

test("the history file is capped so the disk does not grow forever", () => {
  const { store, dir } = fixture();
  try {
    for (let index = 0; index < 26; index += 1) {
      appendProfileEntryDetailed(store, "goals", `长期目标 ${index}`);
    }
    const revisions = listProfileRevisions(store);
    assert.equal(revisions.length, 20, "keeps the last 20 revisions");
    const files = fs.readdirSync(path.join(dir, "memory", "history")).filter((name) => name.endsWith(".md"));
    assert.equal(files.length, 20);
    assert.equal(new Set(revisions.map((revision) => revision.name)).size, 20, "every revision name is unique");
  } finally {
    close(store, dir);
  }
});

test("an oversized entry is still bounded on disk", () => {
  const { store, dir } = fixture();
  try {
    const result = appendProfileEntryDetailed(store, "identity", "很长".repeat(400));
    assert.equal(result.outcome, "written");
    const entry = readProfileEntries(store).find((item) => item.dimension === "identity");
    assert.ok(entry);
    assert.ok(Array.from(entry.text).length <= 300);
    assert.ok(readMemoryFile(store, path.join(dir, "memory", "PROFILE.md")).includes("很长"));
  } finally {
    close(store, dir);
  }
});
