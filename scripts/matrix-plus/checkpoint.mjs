import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { aggregate } from "../matrix/metrics.mjs";
import { expanded, read } from "../matrix/meter.mjs";
import { tasks, original } from "./tasks.mjs";

assert(expanded);
const out = "test/reports/v1.2.0/matrix-plus-20261231";
const parts = read(path.join(out, "checkpoint.json"));
const { total, ceiling } = read(path.join(out, "cost.json"));
const ids = tasks
  .map((t) => t.id)
  .filter((id) => Object.values(parts).every((v) => v.rows.some((x) => x.id === id)));
const old = new Set(original.map((t) => t.id));
const oldLoss = new Set(
  read("test/reports/v1.2.0/matrix-20261230/tasks.json")
    .filter((t) => t.layer === "plugin" && t.kind === "业务" && t.base.delivered && !t.final.delivered)
    .map((t) => t.id),
);
const picked = {};
const rate = (x) => x.toFixed(1) + "%";
const pair = (n, d) => (d ? n + "/" + d + " (" + rate((n * 100) / d) + ")" : "—");
const cash = (v) => "¥" + (v / 1e8).toFixed(2);
const doc = [
  "# 运行断点与同题对照",
  "",
  "**以下为中途记录，只有全套评分才能判断是否达标。** 任务执行、首评和两次复评各自保存。下表登记已写完的对话记录，含执行报错。部分轮次中断且没有形成完整记录的题未计入。未测题不补分。",
  "",
  "| 版本 | 已记录 / 830 | 已首评 | 已评中通过 | 业务已评中通过 | 即使剩余全过的上限 |",
  "|---|---:|---:|---:|---:|---:|",
];
for (const [name, p] of Object.entries(parts)) {
  const m = p.slices.all;
  assert.equal(p.sha256, parts.control.sha256);
  picked[name] = p.rows.filter((t) => ids.includes(t.id));
  assert.deepEqual(
    picked[name].map((t) => t.id),
    ids,
  );
  doc.push(
    "| " +
      [
        name,
        p.recorded,
        m.n,
        pair(m.delivered, m.n),
        pair(m.passed, m.business),
        pair(m.delivered + tasks.length - m.n, tasks.length),
      ].join(" | ") +
      " |",
  );
}
doc.push(
  "",
  "每版至少需要 706 道全量通过和 562 道业务通过。各版本保留同一计分口径，首评结果不会被复评替换。",
  "",
  "## 四版共同首评的 " + ids.length + " 题",
  "",
  "基线、关闭思考优化版、按需推理版和正式默认版依次对应 control、verified、refined、production。每一行都用相同的题号。已完成顺序与难度和插件有关，不能用当前样本外推全量。",
  "",
  "| 范围 | control | verified | refined | production |",
  "|---|---:|---:|---:|---:|",
);
for (const [label, fn] of Object.entries({
  合计: () => true,
  业务: (t) => t.business,
  插件: (t) => t.layer === "plugin",
  插件业务: (t) => t.layer === "plugin" && t.business,
  保留的插件业务: (t) => old.has(t.id) && t.layer === "plugin" && t.business,
  上批退步的插件业务: (t) => oldLoss.has(t.id),
  工作台: (t) => t.layer === "workbench",
  自由任务: (t) => t.layer === "free",
  至少五轮: (t) => t.turns >= 5,
  旧题: (t) => old.has(t.id),
  新增: (t) => !old.has(t.id),
  跨插件: (t) => t.cross,
  权限与入口等: (t) => !t.business,
  不依赖仓库接口: (t) => !t.rateDependent,
})) {
  const cols = Object.values(picked).map((list) => {
    const rows = list.filter(fn);
    return pair(rows.filter((t) => t.delivered).length, rows.length);
  });
  doc.push("| " + [label, ...cols].join(" | ") + " |");
}
doc.push(
  "",
  "| 版本 | 质量 / 100 | 召回 | 有效回执 | 连续性过线 | 标记编造 | 缺必需回执 | 回执齐全仍失败 | 加强核验通过 | Token | 缓存命中 |",
  "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
);
for (const [name, xs] of Object.entries(picked)) {
  const m = aggregate(xs.map((t) => ({ ...t, modelMs: [], turnMs: [] })));
  doc.push(
    "| " +
      [
        name,
        m.score.toFixed(1),
        rate(m.recall),
        rate(m.effective),
        rate(m.consistent),
        m.fabricated,
        m.n - m.complete,
        m.complete - m.delivered,
        xs.filter((t) => t.audited).length,
        m.tokens,
        rate(m.cache),
      ].join(" | ") +
      " |",
  );
}
doc.push("", "## 插件的同题变化", "", "| 版本 | 新通过 | 退步 | 退步题号 |", "|---|---:|---:|---|");
for (const arm of ["verified", "refined", "production"]) {
  const delta = picked[arm].filter(
    (t, i) => t.layer === "plugin" && picked.control[i].delivered !== t.delivered,
  );
  const bad = delta.filter((t) => !t.delivered);
  doc.push(
    "| " +
      [arm, delta.length - bad.length, bad.length, bad.map((t) => t.id).join("、") || "—"].join(" | ") +
      " |",
  );
}
doc.push(
  "",
  "## 预算",
  "",
  "共用账本按高峰价折算 " +
    cash(total.measured) +
    "，另有 " +
    total.held +
    " 次用量未回传，按完整预留计入后上界 " +
    cash(total.committed) +
    "。总上限 " +
    cash(ceiling) +
    "。此处包含诊断、首评、复评和中断消耗。",
  "",
  "[共同题目交互对照](checkpoint.html) · [各版已评题明细](checkpoint.json) · [题库](TASKS.md) · [方法](../../../../scripts/matrix-plus/README.md)",
);
fs.writeFileSync(path.join(out, "CHECKPOINT.md"), doc.join("\n") + "\n");
