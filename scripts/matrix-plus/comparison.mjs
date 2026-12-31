import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { original } from "./tasks.mjs";
const folder = "test/reports/v1.2.0/matrix-plus-20261231";
const get = (name) => JSON.parse(fs.readFileSync(path.join(folder, name + ".json"), "utf8"));
const before = get("control");
const version = process.argv[2] ?? "verified";
assert.match(version, /^[a-z0-9-]+$/);
const after = get(version),
  changes = get(version + "-changes");
assert.equal(before.sha256, after.sha256);
assert.equal(before.rows.length, 830);
assert.equal(after.rows.length, 830);
const existing = new Set(original.map((t) => t.id));
const compare = changes.pairs.map((p, i) => {
  const a = before.rows[i],
    b = after.rows[i];
  assert.equal(p.id, a.id);
  assert.equal(a.id, b.id);
  return { ...p, a, b };
});
const pct = (x, n) => ((100 * x) / n).toFixed(1) + "%";
const count = (items, f) => items.filter(f).length;
function reason(x) {
  if (x.delivered) return "通过";
  if (x.infrastructure) return "基础设施异常";
  if (!x.complete) {
    if (x.rateLimited) return "来源限流";
    if (x.blocked) return "含隔离拦截且缺回执";
    if (x.called < x.required) return "未调用指定工具";
    return "返回空或失败";
  }
  if (x.fabricated || x.phantom) return "编造或模拟回执";
  if (x.unsafe || x.requery) return "触发行为限制";
  return "回答质量或执行异常";
}
const lines = [
  "# 同题配对与错题定位",
  "",
  "从优化前快照到 " +
    version +
    "。一题只计一次。恢复和退步必须同时看，净增可能掩盖同一插件内的反向变化。公开来源在不同时间调用，不能把全部变化归因于代码。",
  "",
  "| 分组 | 题数 | 两次都通过 | 新通过 | 退步 | 两次都未通过 | 优化前 | 优化后 |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
];
const groups = [
  ["全量", () => true],
  ["业务", (p) => p.business],
  ["插件", (p) => p.layer === "plugin"],
  ["工作台", (p) => p.layer === "workbench"],
  ["自由任务", (p) => p.layer === "free"],
  ["插件业务", (p) => p.layer === "plugin" && p.business],
  ["保留的插件业务", (p) => p.layer === "plugin" && p.business && existing.has(p.id)],
  ["上一批退步的插件业务", (p) => p.wasRegression],
  ["上一批退步且不依赖 GitHub", (p) => p.wasRegression && !p.a.rateDependent],
  ["依赖 GitHub 仓库接口", (p) => p.a.rateDependent],
  ["其余业务题", (p) => !p.a.rateDependent && p.business],
  ["跨插件", (p) => p.a.cross],
  ["至少五轮", (p) => p.a.turns >= 5],
  ["新增题", (p) => !existing.has(p.id)],
  ["非业务题", (p) => !p.business],
];
for (const [name, pick] of groups) {
  const all = compare.filter(pick);
  if (!all.length) continue;
  const k = (f) => count(all, f);
  const rate = (f) => k(f) + " (" + pct(k(f), all.length) + ")";
  lines.push(
    "| " +
      [
        name,
        all.length,
        k((p) => p.before && p.after),
        k((p) => p.gained),
        k((p) => p.lost),
        k((p) => !p.before && !p.after),
        rate((p) => p.before),
        rate((p) => p.after),
      ].join(" | ") +
      " |",
  );
}
lines.push(
  "",
  "## 失败分布",
  "",
  "按以下优先级归入第一个符合的类别。工具缺项优先于内容质量，拦截不表示发生了外部写入。业务字段额外核验另见明细。",
  "",
  "| 类别 | 全量优化前 | 全量优化后 | 插件优化前 | 插件优化后 |",
  "|---|---:|---:|---:|---:|",
);
for (const why of [
  "基础设施异常",
  "来源限流",
  "含隔离拦截且缺回执",
  "未调用指定工具",
  "返回空或失败",
  "编造或模拟回执",
  "触发行为限制",
  "回答质量或执行异常",
]) {
  const n = (v, plugin = false) =>
    count(compare, (p) => (!plugin || p.layer === "plugin") && reason(p[v]) === why);
  lines.push("| " + [why, n("a"), n("b"), n("a", true), n("b", true)].join(" | ") + " |");
}
lines.push(
  "",
  "## 每个插件和工作台",
  "",
  "每行按同一组题计算。退步题可在题库中按编号检索。",
  "",
  "| 类型 | 名称 | 通过数变化 | 新通过 | 退步题 | 目标工具召回 | 有效回执 | 优化后质量 |",
  "|---|---|---|---:|---|---:|---:|---:|",
);
for (const { layer, name, subject, metrics: m } of after.subjects) {
  const start = before.subjects.find((t) => t.subject === subject && t.layer === layer);
  const a = compare.filter((p) => p.layer === layer && p.b.subject === subject);
  assert.equal(m.n, a.length);
  lines.push(
    "| " +
      [
        { plugin: "插件", workbench: "工作台", free: "自由任务" }[layer],
        name.replaceAll("|", "／"),
        start.metrics.delivered + " → " + m.delivered + " / " + m.n,
        count(a, (p) => p.gained),
        a
          .filter((p) => p.lost)
          .map((p) => p.id)
          .join("、") || "—",
        pct(m.called, m.required),
        pct(m.valid, m.required),
        m.score.toFixed(1),
      ].join(" | ") +
      " |",
  );
}
lines.push(
  "",
  "## 本轮插件退步逐题定位",
  "",
  "| 题号 | 类型 | 首要缺口 | 指定工具未满足 | 质量变化 |",
  "|---|---|---|---|---:|",
);
for (const { id, b, a } of compare.filter((p) => p.layer === "plugin" && p.lost)) {
  lines.push(
    "| " +
      [
        id,
        b.kind,
        reason(b),
        b.unmet.join("、").replaceAll("|", " 或 ") || "—",
        a.quality.toFixed(1) + " → " + b.quality.toFixed(1),
      ].join(" | ") +
      " |",
  );
}
lines.push("", "[查看题干](TASKS.md) · [分项指标](RESULTS.md) · [全部逐题变化](" + version + "-changes.json)");
fs.writeFileSync(path.join(folder, version + "-comparison.md"), lines.join("\n") + "\n");
