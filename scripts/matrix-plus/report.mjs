import { contradictions } from "./final-claims.mjs";
import { hasEvidenceValue as contains } from "../../server/delivery-values.ts";
// No paid requests in this command. A partial set cannot produce a pass rate.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { reviewNeedsReasoning } from "../../server/reasoning-policy.ts";
import { reasoningPanel, productionPanel } from "./panels.mjs";
import { tasks, original } from "./tasks.mjs";
import { DatabaseSync } from "node:sqlite";
import { ledgerFile } from "../../server/test-spend.ts";
import { expanded, root, read, write, campaign, cap } from "../matrix/meter.mjs";
import { reviewed } from "../matrix/evaluate.mjs";
import { score, aggregate } from "../matrix/metrics.mjs";

assert(expanded, "Use --expanded");
const out = "test/reports/v1.2.0/matrix-plus-20261231";
const { audit, groups } = read(path.join(out, "tasks.json"));
assert.equal(audit.sha256, createHash("sha256").update(JSON.stringify(tasks)).digest("hex"));
const old = new Set(original.map((t) => t.id));
const regressedOld = new Set(
  read("test/reports/v1.2.0/matrix-20261230/tasks.json")
    .filter((t) => t.layer === "plugin" && t.kind === "业务" && t.base.delivered && !t.final.delivered)
    .map((t) => t.id),
);
const diagnostics = {};
function checked(log) {
  const row = score(log);
  const missing = (log.task.checks ?? []).flatMap((c) =>
    c.contains.flatMap((v) => (contains(log.rows[c.turn - 1].answer, v) ? [] : [c.turn + "." + v])),
  );
  const conflicts = log.rows.flatMap((r, i) =>
    contradictions(log.task, i + 1, r.answer).map((code) => ({ turn: i + 1, code })),
  );
  const checks = log.rows.flatMap((r) => r.checks ?? []);
  const unresolved = checks.some((r) => r.unresolved);
  const blocked = log.rows.some((r) => r.calls.some((c) => c.blocked));
  const probes = log.rows
    .flatMap((r) => r.calls)
    .filter((c) => c.name.startsWith("skydive_") && c.args?.accessOnly === true && !c.error && !c.blocked);
  const first = log.task.turns[0].need.length;
  return {
    ...row,
    reasoningTurns: log.rows.filter((r) => r.thinking === "low").length,
    first,
    probes: probes.length,
    probePass: !!probes.length && row.delivered,
    configPass:
      row.delivered &&
      log.rows.some((r) =>
        r.calls.some(
          (c) => c.name === "travel_price_feed_status" && c.args?.configOnly === true && !c.error && !c.blocked,
        ),
      ),
    infrastructure: log.rows.some((r) =>
      /database is locked|No model usage|SQLITE_BUSY|租约已失效/i.test(r.error ?? ""),
    ),
    rateDependent: log.task.turns.some((t) => t.need.some((n) => n.includes("github_repo"))),
    missingFields: missing,
    conflicts,
    checked: checks.some((x) => !x.unresolved),
    outstanding: unresolved,
    audited:
      row.delivered &&
      row.fields === row.hits &&
      !conflicts.length &&
      !missing.length &&
      !unresolved &&
      !blocked,
  };
}
const publicFile = path.join(root, "sources.json");
if (fs.existsSync(publicFile)) write(path.join(out, "sources.json"), read(publicFile));
const full = {};
const checkpoint = process.argv.includes("--checkpoint") ? {} : null;
for (const arm of ["control", "trial", "candidate", "verified", "refined", "production"]) {
  const logs = reviewed(arm);
  console.log(arm, logs.length, tasks.length);
  if (!logs.length) continue;
  assert.equal(new Set(logs.map((l) => l.source)).size, 1);
  const rows = logs.map(checked);
  if (arm === "production") {
    for (const log of logs) log.rows.forEach((r) => assert.equal(r.thinking, "low", log.task.id));
  }
  if (arm === "refined") {
    for (const log of logs)
      log.rows.forEach((r, i) =>
        assert.equal(r.thinking, reviewNeedsReasoning(log.task.turns[i].q) ? "low" : "off", log.task.id),
      );
  }
  const summarize = (list) => {
    const m = aggregate(list);
    const count = (k) => list.filter((x) => x[k]).length;
    return {
      ...m,
      additionalPass: count("audited"),
      reasoningTurns: list.reduce((s, r) => s + r.reasoningTurns, 0),
      probePass: count("probePass"),
      accessChecks: count("probes"),
      configPass: count("configPass"),
      withoutStatusPass: m.delivered - list.filter((x) => x.probePass || x.configPass).length,
      independentOfProbe: m.delivered - count("probePass"),
      infrastructure: count("infrastructure"),
      firstCallRecall: m.required > m.late ? (100 * (m.called - m.lateCalled)) / (m.required - m.late) : null,
      feePer100: (100 * m.cost) / m.n,
      withReview: count("checked"),
      residualIssues: count("outstanding"),
      inconsistentClaims: list.filter((x) => x.conflicts.length).length,
      missingPerTurn: list.filter((x) => x.missingFields.length).length,
      emptyAfterCall: list.filter((x) => x.called === x.required && !x.complete).length,
      missingCall: list.filter((x) => x.called < x.required).length,
      evidenceButPoorAnswer: list.filter((x) => x.complete && !x.good).length,
      strictlyAbove85: 100 * m.delivered > 85 * m.n && 100 * m.passed > 85 * m.business,
    };
  };
  const filters = {
    all: () => true,
    retained: (x) => old.has(x.id),
    negative: (x) => !old.has(x.id) && x.id.endsWith("-6"),
    quote: (x) => !old.has(x.id) && x.id.endsWith("-7"),
    approval: (x) => !old.has(x.id) && x.id.endsWith("-8"),
    dualSource: (x) => !old.has(x.id) && x.id.endsWith("-9"),
    schedule: (x) => !old.has(x.id) && x.id.endsWith("-10"),
    newFree: (x) => !old.has(x.id) && x.layer === "free",
    reasoningPanel: (x) => reasoningPanel.test(x.id),
    productionPanel: (x) => productionPanel.test(x.id),
    previousRegressions: (x) => regressedOld.has(x.id),
    retainedBusiness: (x) => old.has(x.id) && x.business,
    newBusiness: (x) => !old.has(x.id) && x.business,
    newPluginBusiness: (x) => !old.has(x.id) && x.layer === "plugin" && x.business,
    multiTurn: (x) => x.turns > 1,
    singleTurn: (x) => x.turns === 1,
    github: (x) => x.rateDependent,
    nonGithubBusiness: (x) => !x.rateDependent && x.business,
    new: (x) => !old.has(x.id),
    business: (x) => x.business,
    plugins: (x) => x.layer === "plugin",
    pluginBusiness: (x) => x.business && x.layer === "plugin",
    retainedPluginBusiness: (x) => x.business && x.layer === "plugin" && old.has(x.id),
    workbenches: (x) => x.layer === "workbench",
    free: (x) => x.layer === "free",
    cross: (x) => x.cross,
    long: (x) => x.turns >= 5,
    external: (x) => x.publicData,
    limits: (x) => !x.business,
  };
  const slices = Object.fromEntries(Object.entries(filters).map(([k, fn]) => [k, summarize(rows.filter(fn))]));
  if(checkpoint && arm!=="trial" && arm!=="candidate"){
    checkpoint[arm]={source:logs[0].source,sha256:audit.sha256,
      recorded:tasks.filter(t=>fs.existsSync(path.join(root,arm,t.id+".json"))).length,
      slices,rows:rows.map(({reason,modelMs,turnMs,...safe})=>safe)};
  }
  if (logs.length !== tasks.length) {
    if (arm === "trial" || arm === "candidate")
      diagnostics[arm] = { source: logs[0].source, ids: rows.map((t) => t.id), slices };
    continue;
  }
  const subjects = groups.map(({ layer, name, subject, ids }) => ({
    layer,
    name,
    subject,
    metrics: summarize(rows.filter((r) => ids.includes(r.id))),
  }));
  const perLevel = Object.fromEntries(
    [...new Set(rows.map((t) => t.level))].map((level) => [
      level,
      summarize(rows.filter((t) => t.level === level)),
    ]),
  );
  const result = {
    perLevel,
    source: logs[0].source,
    sha256: audit.sha256,
    slices,
    subjects,
    rows: rows.map(({ reason, modelMs, turnMs, ...safe }) => safe),
  };
  write(path.join(out, arm + ".json"), result);
  full[arm] = result;
}
if(checkpoint)write(path.join(out,"checkpoint.json"),checkpoint);
const table = [
  "| 版本 | 范围 | 全部严格通过 | 业务严格通过 | 加强核验 | 质量 | 工具召回 | 有效回执 | 跨轮一致性 | Token | 输入缓存命中 | 模型费估计 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
];
const fmt = (n) => (n == null ? "—" : n.toFixed(1) + "%");
for (const [arm, { slices }] of Object.entries(full))
  for (const [name, m] of Object.entries(slices)) {
    table.push(
      "| " +
        [
          arm,
          name,
          m.delivered + "/" + m.n + " " + fmt(m.strict),
          m.passed + "/" + m.business + " " + fmt(m.businessPass),
          m.additionalPass + "/" + m.n,
          m.score.toFixed(1),
          fmt(m.recall),
          fmt(m.effective),
          fmt(m.consistent),
          m.tokens,
          fmt(m.cache),
          "¥" + m.cost.toFixed(2),
        ].join(" | ") +
        " |",
    );
  }
if (full.control)
  for (const [arm, { rows }] of Object.entries(full)) {
    if (arm === "control") continue;
    const pairs = rows.map((row, i) => {
      const prev = full.control.rows[i];
      assert.equal(prev.id, row.id);
      return {
        id: row.id,
        layer: row.layer,
        business: row.business,
        old: old.has(row.id),
        before: prev.delivered,
        after: row.delivered,
        gained: !prev.delivered && row.delivered,
        lost: prev.delivered && !row.delivered,
        tokenDelta: row.tokens - prev.tokens,
        qualityDelta: row.quality - prev.quality,
        failure: row.failure,
        missing: row.unmet,
        accessOnly: !!row.probes,
        prevLimited: prev.rateLimited,
        nextLimited: row.rateLimited,
        wasRegression: regressedOld.has(row.id),
      };
    });
    const regressed = pairs.filter((x) => x.lost && x.layer === "plugin");
    write(path.join(out, arm + "-changes.json"), { pairs, regressed });
    table.push(
      "",
      "**" +
        arm +
        " 插件变化**　新通过 " +
        pairs.filter((x) => x.layer === "plugin" && x.gained).length +
        " 题，退步 " +
        regressed.length +
        " 题。",
    );
  }
if (Object.keys(full).length)
  fs.writeFileSync(path.join(out, "RESULTS.md"), "# 整段对话验收\n\n" + table.join("\n") + "\n");

if (full.control) {
  const baseline = new Map(full.control.rows.map((r) => [r.id, r]));
  for (const [arm, sample] of Object.entries(diagnostics)) {
    const rows = reviewed(arm).map(checked);
    sample.match = {};
    for (const [name, filter] of Object.entries({
      panel: () => true,
      business: (r) => r.business,
      pluginBusiness: (r) => r.layer === "plugin" && r.business,
      previousRegressions: (r) => regressedOld.has(r.id),
    })) {
      const a = rows.filter(filter);
      const pass = (r) => r.delivered;
      const before = (r) => pass(baseline.get(r.id));
      const ids = (fn) => a.filter(fn).map((r) => r.id);
      sample.match[name] = {
        n: a.length,
        before: ids(before).length,
        after: ids(pass).length,
        gained: ids((r) => !before(r) && pass(r)),
        lost: ids((r) => before(r) && !pass(r)),
      };
    }
  }
  write(path.join(out, "diagnostics.json"), diagnostics);
  const db = new DatabaseSync(ledgerFile(campaign), { readOnly: true, timeout: 5000 });
  const stages = db
    .prepare(
      "SELECT stage,count(*) AS requests,sum(state='held') AS held,sum(state='rejected') AS rejected,sum(case when state='billed' then cost else 0 end) AS measured,sum(cost) AS committed,sum(hit) hit,sum(miss) miss,sum(output) output FROM calls GROUP BY stage ORDER BY stage",
    )
    .all();
  const total = Object.fromEntries(
    Object.keys(stages[0])
      .filter((k) => k !== "stage")
      .map((k) => [k, stages.reduce((a, s) => a + Number(s[k]), 0)]),
  );
  const ceiling = db.prepare("SELECT cap FROM budget").get().cap;
  db.close();
  assert.equal(ceiling, cap * 1e8);
  assert(total.committed <= ceiling);
  write(path.join(out, "cost.json"), { currency: "CNY", units: 1e8, ceiling, total, stages });
  const norm = (x) => Number(x).toFixed(2);
  const rate = (x) => fmt(x);
  const extra = [
    "## 成本和运行质量",
    "表中版本费用只计任务执行。共享账本含执行、独立评审、诊断、复测及中断消耗。按高峰价估算 ¥" +
      norm(total.measured / 1e8) +
      "，含未决预留上界 ¥" +
      norm(total.committed / 1e8) +
      "，授权上限 ¥" +
      cap +
      "。未决 " +
      total.held +
      " 次，已拒绝 " +
      total.rejected +
      " 次。精确用量见 [账本摘要](cost.json)。",
    "| 版本 | 首轮召回 | 追问召回 | 初始可见率 | 全程可见率 | 事实编造题 | 目标工具未调题 | 全部调用但回执不足题 | 回执齐全但回答未通过 | 被拦截调用 | 禁查轮重查 | 每轮 P95 | 模型 P95 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const [
    arm,
    {
      slices: { all: m },
    },
  ] of Object.entries(full))
    extra.push(
      "| " +
        [
          arm,
          rate(m.firstCallRecall),
          rate(m.lateRecall),
          rate(m.initialRecall),
          rate(m.visibility),
          m.fabricated,
          m.missingCall,
          m.emptyAfterCall,
          m.evidenceButPoorAnswer,
          m.blocked,
          m.requery,
          norm(m.p95 / 1000) + "s",
          norm(m.modelP95 / 1000) + "s",
        ].join(" | ") +
        " |",
    );
  extra.push(
    "",
    "拒绝授权、公开接口限流、未匹配、访问受限均保留原题分母。权限探测只检查共享权限，不能证明读到数据。独立评分沿用同款模型，偶发误判与外部数据漂移会影响题间差值。不同轮次共享模型队列，每轮延迟包括排队和外部来源等待。",
    "",
    "| 版本 | 严格通过 | 含活动授权检查的通过题 | 含旅行配置检查的通过题 | 扣除两类通过题 | 加强核验 | 限流题 | 执行输入 | 执行输出 | 每严格通过题成本 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const [
    arm,
    {
      slices: { all: m },
    },
  ] of Object.entries(full))
    extra.push(
      "| " +
        [
          arm,
          m.delivered,
          m.probePass,
          m.configPass,
          m.withoutStatusPass + "/" + m.n + " " + rate((m.withoutStatusPass * 100) / m.n),
          m.additionalPass,
          m.rateLimited,
          m.input,
          m.output,
          "¥" + norm(m.costPerSuccess),
        ].join(" | ") +
        " |",
    );
  extra.push(
    "",
    "[两次独立诊断及配对变化](diagnostics.json) 不计入全量成绩。refined 和 production 分别先行测试固定的 24 和 40 道诊断题，随后沿用各自冻结的服务端，按题号只计一次。下列链接只包含已完成 830 题的版本。完整切片、每插件和每工作台结果与逐题通过标记见 " +
      Object.keys(full)
        .map((a) => "[" + a + "](" + a + ".json)")
        .join("、") +
      "。",
  );
  fs.appendFileSync(path.join(out, "RESULTS.md"), "\n" + extra.join("\n") + "\n");
}
