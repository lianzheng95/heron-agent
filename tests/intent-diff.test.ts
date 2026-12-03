import test from "node:test";
import assert from "node:assert/strict";
import { diffWords } from "../web/src/intent-diff.js";

test("identical text produces one unchanged part", () => {
  const parts = diffWords("只挑 agent 论文", "只挑 agent 论文");
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0], { type: "same", text: "只挑 agent 论文" });
});

test("added and removed words are highlighted separately", () => {
  const parts = diffWords("只挑 agent 论文，写 300 字", "只挑 agent 论文，写 200 字，附代码");
  const added = parts.filter((part) => part.type === "add").map((part) => part.text).join("");
  const removed = parts.filter((part) => part.type === "remove").map((part) => part.text).join("");
  assert.match(added, /200/);
  assert.match(added, /附代码/);
  assert.match(removed, /300/);
  assert.ok(parts.some((part) => part.type === "same" && part.text.includes("只挑")));
});

test("a pure addition keeps the original text intact", () => {
  const parts = diffWords("第一阶段", "第一阶段，补充：优先开源");
  const same = parts.filter((part) => part.type === "same").map((part) => part.text).join("");
  const added = parts.filter((part) => part.type === "add").map((part) => part.text).join("");
  assert.equal(same, "第一阶段");
  assert.match(added, /补充/);
  assert.equal(parts.filter((part) => part.type === "remove").length, 0);
});

test("empty sides behave", () => {
  assert.deepEqual(diffWords("", ""), []);
  const fromEmpty = diffWords("", "新增内容");
  assert.deepEqual(fromEmpty, [{ type: "add", text: "新增内容" }]);
  const toEmpty = diffWords("旧内容", "");
  assert.deepEqual(toEmpty, [{ type: "remove", text: "旧内容" }]);
});
