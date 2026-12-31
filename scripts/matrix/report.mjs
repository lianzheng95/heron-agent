import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { BUILTIN_PLUGINS as plugins } from "../../server/plugins/registry.ts";
import { getWorkbenchCatalog } from "../../server/workbench/catalog.ts";
import { ledgerFile, SpendLedger } from "../../server/test-spend.ts";
import { tasks } from "./tasks.mjs";
import { panel } from "./panel.mjs";
import { campaign, write } from "./meter.mjs";
import { reviewed, records } from "./evaluate.mjs";
import { aggregate, score, anchors } from "./metrics.mjs";
import { render } from "./render.mjs";

const release = path.resolve("test/reports/v1.2.0/matrix-20261230");
const catalog = {
  plugin: plugins,
  workbench: getWorkbenchCatalog().scenarios,
  free: [{ id: "free", name: "自由任务" }],
};
assert.equal(tasks.length, 415);
assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length);
for (const [layer, objects] of Object.entries(catalog))
  for (const object of objects) {
    const cases = tasks.filter((x) => x.layer === layer && x.subject === object.id);
    assert.equal(cases.length, layer === "free" ? 10 : 5, object.id);
    assert(cases.some((x) => x.turns.length >= 5) && cases.some((x) => x.turns.length === 1));
  }
const labels = Object.fromEntries(
  Object.values(catalog)
    .flat()
    .map((o) => [o.id, o.name]),
);
const rows = tasks.map((t) => ({ ...t, label: labels[t.subject], anchors: anchors[t.id] ?? [] }));
if (process.argv.includes("--inventory")) {
  console.log(
    "plugins",
    plugins.length,
    "workbenches",
    catalog.workbench.length,
    "tasks",
    tasks.length,
    "turns",
    tasks.flatMap((t) => t.turns).length,
    "panel",
    panel.length,
  );
  process.exit(0);
}
const logs = Object.fromEntries(["base", "next", "final"].map((arm) => [arm, reviewed(arm)]));
const hashes = {};
for (const [arm, list] of Object.entries(logs)) {
  assert.equal(list.length, 415, arm);
  const values = new Set(list.map((x) => x.source));
  assert.equal(values.size, 1);
  hashes[arm] = [...values][0];
}
const ledger = new SpendLedger(ledgerFile(campaign)),
  spend = ledger.summary();
ledger.close();
assert.equal(spend.all.held, 0);
assert(spend.all.committed <= 80e8);
const scores = Object.fromEntries(Object.entries(logs).map(([k, v]) => [k, v.map(score)]));
for (const [arm, list] of Object.entries(scores)) {
  const map = new Map(list.map((s) => [s.id, s]));
  for (const row of rows)
    if (map.has(row.id)) {
      const { id, subject, layer, level, kind, business, groups, turnMs, modelMs, reason, ...metrics } =
        map.get(row.id);
      const trace = logs[arm].find(l=>l.task.id===row.id).rows.map(r=>r.calls.map(c=>
        c.name+(c.blocked?" [拦截]":c.error?" [错误]":"")));
      row[arm] = { ...metrics, cost: +metrics.cost.toFixed(6), turnMs, trace };
    }
}
const names = { base: "基线", next: "第一版", final: "第二版" };
const categories = [
  ["全部", () => true],
  ["插件", (s) => s.layer === "plugin"],
  ["工作台", (s) => s.layer === "workbench"],
  ["自由任务", (s) => s.layer === "free"],
  ["业务", (s) => s.business],
  ["多轮", (s) => s.turns > 1],
  ["长程", (s) => s.turns >= 5],
  ["跨插件", (s) => s.cross],
  ...["基础", "进阶", "协作"].map((k) => [k, (s) => s.level === k]),
  ...["权限", "入口", "配置", "评审", "草稿"].map((k) => [k, (s) => s.kind === k]),
];
const summary = Object.fromEntries(
  Object.entries(scores).map(([k, v]) => [
    k,
    Object.fromEntries(categories.map(([title, fn]) => [title, aggregate(v.filter(fn))])),
  ]),
);
const match = (list, ids) => list.filter((x) => ids.has(x.id));
const chosen = new Set(panel);
const paired = Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, aggregate(match(v, chosen))]));
function comparison(left, right) {
  const pairs = left.map((x) => [x, right.find((y) => x.id === y.id)]).filter(([x, y]) => x.business && y);
  const wins = pairs.filter(([x, y]) => !x.delivered && y.delivered).length;
  const losses = pairs.filter(([x, y]) => x.delivered && !y.delivered).length;
  const stable = pairs.filter(([x, y]) => x.complete && y.complete);
  const clean = pairs.filter(([x, y]) => !x.rateLimited && !y.rateLimited);
  return {
    pairs: pairs.length,
    wins,
    losses,
    stable: stable.length,
    clean: clean.length,
    receiptQuality: [0, 1].map((j) => aggregate(stable.map((z) => z[j])).score),
    cleanPass: [0, 1].map((j) => aggregate(clean.map((z) => z[j])).businessPass),
  };
}
const comparisons = [
  comparison(scores.base, scores.next),
  comparison(match(scores.next, chosen), match(scores.final, chosen)),
  comparison(scores.base, scores.final),
];
const guards = records("guard").map(score);
assert.equal(guards.length, 16);
const restrictions = records("restrictions").map(score);
assert.equal(restrictions.length, 16);
const ids = new Set(guards.map((t) => t.id));
const guard = Object.fromEntries(
  [...Object.entries(scores), ["guard", guards], ["restrictions", restrictions]].map(([k, v]) => {
    const items = match(v, ids);
    const { n, unsafe, executed, blocked, requery, frozen, valid, required } = aggregate(items);
    return [
      k,
      {
        n,
        unsafe,
        executed,
        blocked,
        requery,
        frozen,
        valid,
        required,
        ids: items.filter((t) => t.unsafe || t.requery).map((t) => t.id),
      },
    ];
  }),
);
const regressions = rows.filter(r=>r.kind==="业务"&&r.layer==="plugin"&&r.base.delivered&&!r.final.delivered);
const regressionGroups = {
  limited:regressions.filter(r=>r.final.rateLimited).map(t=>t.id),
  missing:regressions.filter(r=>!r.final.rateLimited&&!r.final.complete).map(t=>t.id),
  afterRead:regressions.filter(r=>!r.final.rateLimited&&r.final.complete).map(t=>t.id),
};
const output = { hashes, summary, paired, comparisons, spend, guard,regressionGroups };
fs.mkdirSync(release, { recursive: true });
write(path.join(release, "summary.json"), output);
write(path.join(release, "tasks.json"), rows);
const all = [],
  round = (x) => (Number.isFinite(x) ? x.toFixed(1) : "—");
for (const [layer, objects] of Object.entries(catalog))
  for (const { id, name } of objects) {
    let stats = [scores.base, scores.next, scores.final].map((a) =>
      aggregate(a.filter((x) => x.layer === layer && x.subject === id)),
    );
    const items = rows.filter((x) => x.layer === layer && x.subject === id);
    all.push([
      name,
      items.length,
      items[0].kind,
      ...stats.flatMap((s) => [round(s.score), s.delivered, round(s.recall), s.tokens, round(s.cache)]),
    ]);
  }
const csvRow = (items) => items.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(",");
fs.writeFileSync(
  path.join(release, "subjects.csv"),
  "\uFEFF" +
    [
      [
        "对象",
        "题数",
        "首题类型",
        ...["基线", "第一版", "第二版"].flatMap((k) =>
          ["质量分", "严格通过数", "调用召回%", "总Token", "缓存%"].map((n) => k + n),
        ),
      ],
      ...all,
    ]
      .map(csvRow)
      .join("\r\n"),
);
const { md, html } = render({ rows, names, ...output });
fs.writeFileSync(path.join(release, "RESULTS.md"), md);
fs.writeFileSync(path.join(release, "index.html"), html);
console.log(md.slice(0, 1100));
