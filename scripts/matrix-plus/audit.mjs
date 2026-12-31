// Offline checks use fixtures and the archived task definitions. No model, network or profile access.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { tasks, added, original } from "./tasks.mjs";
import { BUILTIN_PLUGINS } from "../../server/plugins/registry.ts";
import { getWorkbenchCatalog } from "../../server/workbench/catalog.ts";
import { turnEvidence } from "../../server/turn-evidence.ts";
import { historyOnlyReply } from "../../server/conversation-state.ts";
const previous = JSON.parse(fs.readFileSync("test/reports/v1.2.0/matrix-20261230/tasks.json", "utf8"));
for (const t of original) {
  const snapshot = previous.find((x) => x.id === t.id);
  for (const k of Object.keys(t)) assert.deepEqual(t[k], snapshot[k], t.id);
}
const roster = [
  ...BUILTIN_PLUGINS.map((p) => ["plugin", p.id, p.name, 10]),
  ...getWorkbenchCatalog().scenarios.map((w) => ["workbench", w.id, w.name, 10]),
  ["free", "free", "自由任务", 20],
];
const groups = roster.map(([layer, subject, name, count]) => {
  const group = tasks.filter((t) => t.layer === layer && t.subject === subject);
  assert.equal(group.length, count, subject);
  assert.equal(group.filter((t) => t.scenario).length, count / 2);
  return { layer, subject, name, count, ids: group.map((t) => t.id) };
});
assert.equal(groups.flatMap((g) => g.ids).length, tasks.length);
const audit = {
  original: original.length,
  added: added.length,
  total: tasks.length,
  turns: tasks.flatMap((t) => t.turns).length,
  business: tasks.filter((t) => t.kind === "业务").length,
  multi: tasks.filter((t) => t.turns.length > 1).length,
  long: tasks.filter((t) => t.turns.length >= 5).length,
  addedByLevel: Object.fromEntries(
    ["复杂", "困难", "长程"].map((k) => [k, added.filter((t) => t.level === k).length]),
  ),
  price: 0,
  decision: 0,
  schedule: 0,
  checkedTurns: 0,
  freeze: 0,
  historyOnly: 0,
};
const seen = new Set(),
  failures = [];
for (const t of added) {
  const history = [];
  const signature = JSON.stringify(t.turns.map((turn) => turn.q));
  assert(!seen.has(signature), t.id);
  seen.add(signature);
  for (const [i, { q, freeze, need }] of t.turns.entries()) {
    if (freeze) {
      audit.freeze++;
      if (historyOnlyReply(q)) audit.historyOnly++;
    }
    const tools = [];
    const state = turnEvidence(history, t.id, q, () => true);
    for (const [name, body] of Object.entries(t.files ?? {})) {
      if (!q.includes(name)) continue;
      assert(need.includes("read_file"));
      const output = "工作区文件：" + name + "（" + Buffer.byteLength(body) + " 字节）\n\n" + body;
      tools.push({ status: "done", name: "read_file", output, id: t.id + "-" + i });
      state?.observe("read_file", output);
    }
    for (const check of t.checks.filter((c) => c.turn === i + 1)) {
      const projection = state?.project();
      audit.checkedTurns++;
      const price = t.id.endsWith("-7"),
        decision = t.id.endsWith("-8");
      const pass = price
        ? projection?.expected === Math.round(Number(check.contains[0]) * 100)
        : decision
          ? projection?.actual?.value === check.contains[0] && projection.actual.revision === check.contains[1]
          : i === 2
            ? projection?.brief.includes("=" + check.contains[0] + "分钟")
            : i === 3
              ? projection?.brief.includes("保留" + check.contains[0] + "节") &&
                projection?.brief.includes("余" + check.contains[1] + "分钟")
              : projection?.brief.includes("上限" + check.contains[0] + "分钟");
      if (!pass) failures.push(t.id + "." + (i + 1));
      else audit[price ? "price" : decision ? "decision" : "schedule"]++;
    }
    history.push(
      { role: "user", sessionId: t.id, text: q },
      { role: "assistant", sessionId: t.id, text: "未核实猜测 666666", tools },
    );
  }
}
audit.unresolved = failures;
audit.sha256 = createHash("sha256").update(JSON.stringify(tasks)).digest("hex");
console.log(audit);
if (process.argv.includes("--export")) {
  const dir = path.resolve("test/reports/v1.2.0/matrix-plus-20261231");
  fs.mkdirSync(dir, { recursive: true });
  const catalogue = [
    "# 跨轮任务索引",
    "",
    "共 830 题。每题展示首轮需求及最终交付，完整对话、工具目标、测试材料与核对点见 [tasks.json](tasks.json)。同一组先列保留题，再列新增题。",
    "",
  ];
  const clean = (q) =>
    q
      .replace(/（限本轮简答.*|（只读，答复简明.*|\n只读查询.*/gs, "")
      .replace(/\s+/g, " ")
      .replaceAll("|", "／");
  for (const group of groups) {
    catalogue.push(
      "## " + { plugin: "插件", workbench: "工作台", free: "自由任务" }[group.layer] + " · " + group.name,
      "",
      "| 题号 | 难度 | 轮数 | 类型 | 首轮需求 | 末轮交付 |",
      "|---|---|---:|---|---|---|",
    );
    for (const id of group.ids) {
      const t = tasks.find((x) => x.id === id);
      catalogue.push(
        "| " +
          [
            id,
            t.level,
            t.turns.length,
            t.kind,
            clean(t.turns[0].q),
            t.turns.length > 1 ? clean(t.turns.at(-1).q) : "同轮交付",
          ].join(" | ") +
          " |",
      );
    }
    catalogue.push("");
  }
  fs.writeFileSync(path.join(dir, "TASKS.md"), catalogue.join("\n"));
  fs.writeFileSync(path.join(dir, "tasks.json"), JSON.stringify({ audit, groups, tasks }, null, 2) + "\n");
}
if (failures.length) process.exitCode = 1;
