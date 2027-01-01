import fs from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";
import { dashboard } from "../matrix/dashboard.mjs";
import { expanded, read, root } from "../matrix/meter.mjs";
import { tasks } from "./tasks.mjs";

assert(expanded);
const out = "test/reports/v1.2.0/matrix-plus-20261231";
const get = (name) => read(path.join(out, name + ".json"));
const checkpoint = process.argv.includes("--checkpoint") ? get("checkpoint") : null;
const paired = process.argv.includes("--paired");
assert(!(paired && checkpoint));
const live = paired || !!checkpoint || process.argv.includes("--production");
const included = checkpoint
  ? tasks.filter((t) => Object.values(checkpoint).every((v) => v.rows.some((s) => s.id === t.id)))
  : tasks;
const arms = paired ? { base: "control", final: "production" } : live
  ? { base: "control", next: "refined", final: "production" }
  : { base: "control", next: "verified", final: "refined" };
const { audit, groups } = get("tasks");
const cost = get("cost");
const data = {},
  summary = {};
for (const [k, arm] of Object.entries(arms)) {
  const report = checkpoint ? checkpoint[arm] : get(arm);
  if (checkpoint) {
    const { aggregate } = await import("../matrix/metrics.mjs");
    report.rows = report.rows.filter((r) => included.some((t) => t.id === r.id));
    report.slices.all = aggregate(report.rows.map((r) => ({ ...r, turnMs: [], modelMs: [] })));
  }
  assert.equal(report.sha256, audit.sha256);
  assert.equal(report.rows.length, included.length);
  data[k] = report;
  summary[k] = { 全部: report.slices.all };
}
const rows = included.map((task, i) => {
  const { id, layer, level, kind, turns } = task;
  const label = groups.find((g) => g.ids.includes(id)).name;
  const item = { id, layer, level, kind, turns, label };
  for (const [k, arm] of Object.entries(arms)) {
    const x = data[k].rows[i];
    assert.equal(id, x.id);
    const log = read(path.join(root, arm, id + ".json"));
    assert.equal(log.source, data[k].source);
    const trace = log.rows.map((r) =>
      r.calls.map((c) => {
        // Never include tool inputs, raw responses, arbitrary names or local paths.
        const name = /^[a-z0-9_]{1,64}$/.test(c.name) ? c.name : "其他";
        return (
          name +
          (c.blocked
            ? "（已拦截）"
            : c.error
              ? "（失败）"
              : c.args?.accessOnly === true
                ? "（仅权限）"
                : c.args?.configOnly === true
                  ? "（仅配置）"
                  : "")
        );
      }),
    );
    item[k] = { trace };
    for (const field of "delivered quality required called valid unmet tokens input hit cost fabricated blocked turns cross unsafe audited reasoningTurns".split(
      " ",
    ))
      item[k][field] = x[field];
  }
  return item;
});
const title = (m) => m.delivered + "/" + m.n + " · " + m.strict.toFixed(1) + "%";
const overview =
  (checkpoint?"<div><span>同题严格通过</span><b>":"<div><span>全部严格通过</span><b>") +
  (paired ? summary.final.全部.strict.toFixed(1) + "%" : title(summary.final.全部)) +
  "</b><small>" +
  (paired ? summary.final.全部.delivered + "/" + summary.final.全部.n + " · 基线 " + summary.base.全部.strict.toFixed(1) + "%" : "基线 " + title(summary.base.全部)) +
  "</small></div>";
let html = dashboard({ rows, summary, spend: { all: cost.total } })
  .replace("2026.12.30", "2026.12.31")
  .replace(
    "全场景任务评测",
    checkpoint ? "已评分的 " + included.length + " 道共同题目" : "830 道任务的整段对话验收",
  )
  .replace(
    "45 个插件　36 个工作台　10 道自由任务　·　每版 943 轮对话",
    checkpoint
      ? "仅含各版都已评分的题目，未完成 830 题验收。"
      : "45 个插件　36 个工作台　20 道自由任务　·　每版 2,385 轮对话",
  )
  .replace("RESULTS.md", checkpoint ? "CHECKPOINT.md" : "RESULTS.md")
  .replace("<section>", "<section>" + overview)
  .replace(
    "最后的权限修复单独报告。",
    paired ? "两组专项复测单列，不替换首评。" : live
      ? "第一版按需推理，第二版采用正式默认推理并更新证据处理。权限检查不代表数据可读。"
      : "第一版关闭思考，第二版更新了回执处理，并在复杂轮保留模型默认思考。权限检查不代表数据可读。",
  )
  .replace("方法与限制", "详细指标")
  .replace("第二版缺回执", "第二版证据不足")
  .replace("仅含各版都已评分的题目，未完成 830 题验收。","仅含各版都已评分的题目，未完成 830 题验收。每题展开展示基线、按需推理和正式默认版。")
  .replace("t.id,t.label,t.turns","t.id,t.label,t.turns,...versions.map(k=>t[k].trace)")
  .replace(
    '<option value="long">',
    '<option value="strict">第二版未通过</option><option value="extra">严格通过但加强核验有缺口</option><option value="long">',
  )
  .replace(
    "({miss:x.unmet.length",
    "({strict:!x.delivered,extra:x.delivered&&!x.audited,miss:x.valid<x.required",
  )
  .replace(
    "['估价（元）'",
    "['加强核验',x=>x.audited?'通过':'未通过'],['思考轮次',x=>x.reasoningTurns],['估价（元）'",
  )
  .replace("第二版未满足的工具目标", "第二版缺失回执且无等效来源的工具目标")
  .replace("repeat(4,1fr)", "repeat(5,1fr)");
if (paired) {
  // The older dashboards require three complete arms. Render just the two
  // full sets here, keeping all text substitutions outside the task JSON.
  const start = html.indexOf('<script type="application/json" id="data">');
  const end = html.indexOf("</script><script>", start);
  assert(start > 0 && end > start);
  html = html.slice(0, start)
    .replace("<span>第一版</span>", "")
    .replaceAll("第二版", "默认推理")
    .replaceAll("repeat(3,", "repeat(2,")
    .replace("每版 2,385 轮对话", "每版 " + summary.final.全部.turns.toLocaleString("en-US") + " 轮对话")
    .replace("2026.12.31", "2026.12.31 – 2027.01.01") +
    html.slice(start, end) +
    html.slice(end)
      .replace("versions=['base','next','final']", "versions=['base','final']")
      .replace("final:'二版'", "final:'默认推理'")
      .replaceAll("第二版", "默认推理");
  assert(html.includes("versions=['base','final']"));
}
assert(html.includes("extra:x.delivered") && html.includes("思考轮次"));
assert(!/sk-[a-z0-9]{18,}|[A-Z]:\\Users\\/i.test(html));
const [_, body, script] = html.match(
  /<script type="application\/json" id="data">([\s\S]+?)<\/script><script>([\s\S]+?)<\/script>/,
);
assert.equal(JSON.parse(body).length, included.length);
new Function(script);
fs.writeFileSync(path.join(out, paired ? "paired.html" : checkpoint ? "checkpoint.html" : live ? "index.html" : "adaptive.html"), html);
