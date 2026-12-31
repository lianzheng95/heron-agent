import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tasks } from "./tasks.mjs";
import { expanded, read, write } from "../matrix/meter.mjs";
import { reviewed, facets } from "../matrix/evaluate.mjs";
import { score } from "../matrix/metrics.mjs";

assert(expanded);
const folder = "test/reports/v1.2.0/matrix-plus-20261231";
const primary = read(path.join(folder, "production.json"));
// reviewed checks every grading key against the same rubric, answers and tool evidence.
const lists = [1, 2, 3].map((round) =>
  reviewed("production", round).map((log) => {
    assert.equal(log.source, primary.source);
    return score(log);
  }),
);
for (const list of lists) assert.equal(list.length, tasks.length);
const rows = tasks.map(({ id, layer }, i) => {
  const scores = lists.map((list) => list[i]);
  for (const s of scores) assert.equal(s.id, id);
  const first = scores[0];
  assert.equal(primary.rows[i].id, id);
  assert.equal(primary.rows[i].delivered, first.delivered);
  const pass = scores.map((x) => x.delivered);
  const votes = pass.filter(Boolean).length;
  return {
    id,
    layer,
    complete: first.complete,
    business: first.business,
    long: first.turns >= 5,
    pass,
    votes,
    split: votes === 1 || votes === 2,
    quality: scores.map((x) => x.quality),
    diff: facets.filter((k) => new Set(scores.map((x) => x[k] >= 3)).size > 1),
    disputedFact: new Set(scores.map((x) => x.fabricated)).size > 1,
  };
});
const share = (n, d) => ((100 * n) / d).toFixed(1) + "%";
const lines = [
  "# 同一份答案重复盲评",
  "",
  "每题保留第一次完整评分用于验收。随后两次使用同一模型、同一评审提示与同一份回执和回答，不带入其他评分或版本标签。每轮都重新应用相同硬条件。这里衡量的是评分波动，任务只执行一次，不能据此推断模型重复做题的稳定性。",
  "",
  "| 范围 | 题数 | 首评 | 复评一 | 复评二 | 三次全通过 | 三次全失败 | 有分歧 | 至少两次通过 |",
  "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
];
const breakdown = {};
for (const [name, pick] of Object.entries({
  全部: () => true,
  业务: (r) => r.business,
  插件: (r) => r.layer === "plugin",
  插件业务: (r) => r.business && r.layer === "plugin",
  工作台: (r) => r.layer === "workbench",
  自由任务: (r) => r.layer === "free",
  至少五轮: (r) => r.long,
  必需回执齐全: (r) => r.complete,
})) {
  const xs = rows.filter(pick),
    n = xs.length,
    k = (f) => xs.filter(f).length;
  const rates = [0, 1, 2].map((i) => k((r) => r.pass[i]));
  const counts = [0, 1, 2, 3].map((i) => k((r) => r.votes === i));
  const split = k((r) => r.split);
  breakdown[name] = { n, rates, counts, split };
  const cell = (v) => v + " (" + share(v, n) + ")";
  lines.push(
    "| " +
      [name, n, ...rates.map(cell), counts[3], counts[0], cell(split), cell(counts[2] + counts[3])].join(
        " | ",
      ) +
      " |",
  );
}
lines.push(
  "",
  "必需回执缺失时，评审给高分也无法严格通过。上表单列回执齐全的题，便于识别硬条件带来的表面一致。票数只作敏感性分析。",
  "",
  "## 各维度越过评分门槛的题数",
  "",
  "同一维度三次评分中同时出现至少 3 分和低于 3 分的情况。一题可有多个分歧。",
  "",
);
const labels = ["准确", "覆盖", "可用", "连续性"];
for (const [i, k] of facets.entries())
  lines.push("- " + labels[i] + " " + rows.filter((x) => x.diff.includes(k)).length + " 题");
lines.push(
  "- 是否存在编造的判断不一致 " + rows.filter((x) => x.disputedFact).length + " 题",
  "",
  "## 严格通过结论有分歧的题目",
  "",
  "| 题号 | 首评 | 复评一 | 复评二 | 有分歧的维度 |",
  "|---|---|---|---|---|",
);
for (const r of rows.filter((r) => r.split))
  lines.push(
    "| " +
      [
        r.id,
        ...r.pass.map((p) => (p ? "通过" : "未通过")),
        [...r.diff.map((k) => labels[facets.indexOf(k)]), ...(r.disputedFact ? ["编造"] : [])].join("、"),
      ].join(" | ") +
      " |",
  );
write(path.join(folder, "agreement.json"), { source: primary.source, sha256: primary.sha256, breakdown, rows });
fs.writeFileSync(path.join(folder, "agreement.md"), lines.join("\n") + "\n");
console.log(breakdown.全部);
