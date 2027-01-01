// Offline consistency check. Publish only aggregate values and synthetic task IDs.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tasks } from "./tasks.mjs";

const dir = "test/reports/v1.2.0/matrix-plus-20261231";
const read = file => JSON.parse(fs.readFileSync(path.join(dir, file + ".json"), "utf8"));
const frozen = read("checkpoint").production;
const control = read("control");
const production = read("production");
const check = read("followup");
const status = read("statuscheck");
const sha = createHash("sha256").update(JSON.stringify(tasks)).digest("hex");
const ids = tasks.map(t => t.id);
const count = (rows, fn) => rows.filter(fn).length;
assert.equal(ids.length, 830);
assert.equal(new Set(ids).size, ids.length);
for (const group of [control, production]) {
  assert.equal(group.sha256, sha);
  assert.deepEqual(group.rows.map(r => r.id), ids);
  assert.equal(count(group.rows, r => r.delivered), group.slices.all.delivered);
  assert(group.rows.every(r => Number.isFinite(r.quality) && r.turns > 0));
}
assert.equal(frozen.sha256, sha);
assert.equal(frozen.source, production.source);
assert.equal(frozen.recorded, 323);
assert.equal(frozen.rows.length, 320);
const earlier = new Map(frozen.rows.map(x => [x.id, x]));
assert.equal(earlier.size, 320);
for (const row of production.rows) {
  if (!earlier.has(row.id)) continue;
  assert.deepEqual(row, earlier.get(row.id), row.id + " changed vs checkpoint");
}
assert.equal(check.sha256, sha);
assert.equal(check.baseline, production.source);
assert.notEqual(check.source, check.baseline);
assert.equal(check.rows.length, 59);
const panel = new Set(check.rows.map(r => r.id));
const ref = production.rows.filter(r => panel.has(r.id));
assert.deepEqual(ref.map(r => r.id), check.rows.map(r => r.id));
const pct = (n, d) => d ? (100 * n / d).toFixed(1) + "%" : "—";
const rate = (n, d) => n + "/" + d + " (" + pct(n, d) + ")";
const sum = (rows, k) => rows.reduce((total, r) => total + Number(r[k]), 0);
const table = (left, right, filter) => {
  const a = left.filter(filter), b = right.filter(filter);
  assert.deepEqual(a.map(r => r.id), b.map(r => r.id));
  const gained = b.filter((r, i) => r.delivered && !a[i].delivered).map(r => r.id);
  const lost = b.filter((r, i) => !r.delivered && a[i].delivered).map(r => r.id);
  const result = rows => rate(sum(rows, "delivered"), rows.length);
  return { gained, lost, cells: [result(a), result(b), gained.length, lost.length].join(" | ") };
};
const lines = [
  "# 830 题全量首评与独立复测",
  "",
  "[分组结果](RESULTS.md) · [插件退步明细](production-comparison.md) · [查看题干](TASKS.md) · [评测方法](../../../../scripts/matrix-plus/README.md)",
  "",
  "基线与默认推理版各有 830 份完整对话和首评。默认推理版沿用原服务端快照，补跑 507 题，并补齐先前已执行的 3 题首评。脚本核对了题库摘要、服务端摘要和原有 320 题的逐题指标。",
  "",
  "| 范围 | 基线 | 默认推理 | 新通过 | 退步 |",
  "|---|---:|---:|---:|---:|",
];
for (const [label, filter] of [
  ["全部", () => true], ["原断点已评分", r => earlier.has(r.id)], ["本次补齐首评", r => !earlier.has(r.id)],
  ["插件", r => r.layer === "plugin"], ["工作台", r => r.layer === "workbench"], ["自由任务", r => r.layer === "free"],
  ["跨插件", r => r.cross], ["五轮及以上", r => r.turns >= 5], ["业务", r => r.business],
]) lines.push("| " + label + " | " + table(control.rows, production.rows, filter).cells + " |");
lines.push("", "新通过和退步按相同题号配对计算。跨插件、业务和长对话会与其他分组重叠。", "",
  "## 六类插件独立复测", "",
  "用更新后的服务端重新生成并首评 59 段对话。选取信息源、讨论、模型目录、快照和预报相关插件，复测开始时有一道网页快照题尚无有效首评，未列入这组配对。全量成绩仍计入该题。包含用于诊断的题，公开数据和评审可能变化。这组结果用于检查改动，不计入全量成绩，也不能直接外推到其他任务。", "",
  "| 范围 | 默认推理快照 | 本次复测 | 新通过 | 退步 |", "|---|---:|---:|---:|---:|");
const paired = table(ref, check.rows, () => true);
assert.deepEqual(paired.gained, check.gained);
assert.deepEqual(paired.lost, check.lost);
lines.push("| 合计 | " + paired.cells + " |");
for (const subject of new Set(ref.map(r => r.subject))) {
  lines.push("| " + subject + " | " + table(ref, check.rows, r => r.subject === subject).cells + " |");
}
lines.push("", "| 指标 | 默认推理快照 | 本次复测 |", "|---|---:|---:|");
for (const [label, format] of [
  ["质量均分", m => m.score.toFixed(2)], ["工具召回", m => rate(m.called, m.required)],
  ["有效回执", m => rate(m.valid, m.required)], ["多轮连续性达标", m => m.consistent.toFixed(1) + "%"],
  ["加强核验通过", m => rate(m.additionalPass, m.n)], ["被评为编造的题数", m => m.fabricated],
  ["模型请求数", m => m.requests], ["总 Token", m => m.tokens], ["输入缓存命中", m => pct(m.hit, m.input)],
  ["逐轮 P95（含排队）", m => (m.p95 / 1000).toFixed(2) + " 秒"], ["生成费估算", m => "¥" + m.cost.toFixed(2)],
]) lines.push("| " + label + " | " + [check.before, check.after].map(format).join(" | ") + " |");
lines.push("", "新通过题号　" + (paired.gained.join("、") || "无"), "", "退步题号　" + (paired.lost.join("、") || "无"), "",
  "生成费用和 Token 不含评审。评审与复测均占用[同一账本](cost.json)。[查看复测逐题结果](followup.json)。", "");
assert.equal(status.sha256, sha);
assert.equal(status.baseline, check.source);
assert.notEqual(status.source, status.baseline);
const subset = check.rows.filter(r => ["rss", "webhook", "huggingface"].includes(r.subject));
assert.equal(subset.length, 30);
const second = table(subset, status.rows, () => true);
assert.deepEqual(second.gained, status.gained);
assert.deepEqual(second.lost, status.lost);
lines.push("## 来源开关与目录排序的二次复测", "",
  "第一次复测中，部分回答混淆插件启用、单个来源的抓取健康与监控开关，或把模型检索顺序当作下载量排名。调整来源回执和模型目录工具说明后，完整重跑这三个插件的全部 30 题。", "",
  "| 范围 | 第一次复测 | 第二次复测 | 新通过 | 退步 |", "|---|---:|---:|---:|---:|",
  "| 合计 | " + second.cells + " |");
for (const s of ["rss", "webhook", "huggingface"]) {
  lines.push("| " + s + " | " + table(subset, status.rows, r => r.subject === s).cells + " |");
}
lines.push("", "| 指标 | 第一次复测 | 第二次复测 |", "|---|---:|---:|");
for (const [name, value] of [
  ["质量均分", m => m.score.toFixed(2)], ["工具召回", m => rate(m.called, m.required)],
  ["有效回执", m => rate(m.valid, m.required)], ["加强核验通过", m => rate(m.additionalPass, m.n)],
  ["总 Token", m => m.tokens], ["输入缓存命中", m => pct(m.hit, m.input)],
]) lines.push("| " + name + " | " + [status.before, status.after].map(value).join(" | ") + " |");
lines.push("", "新通过题号　" + (second.gained.join("、") || "无"), "", "退步题号　" + (second.lost.join("、") || "无"),
  "", "[二次复测逐题指标](statuscheck.json)。此处比较两次独立请求，保留所有退步和失败。", "");
fs.writeFileSync(path.join(dir, "COMPLETION.md"), lines.join("\n"));
console.log("Verified 830 paired tasks, 320 retained scores and both independent retest panels.");
