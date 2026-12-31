// Isolate the effect of the additional numeric checks on already recorded
// replies. Do not call the model or treat a review signal as a correction.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { turnEvidence } from "../../server/turn-evidence.ts";
import { records } from "../matrix/evaluate.mjs";
import { expanded, write } from "../matrix/meter.mjs";

assert(expanded);
const report = {};
for (const arm of ["control", "trial", "candidate", "verified", "refined", "production"]) {
  const logs = records(arm);
  if (!logs.length) continue;
  const sources = new Set(logs.map((l) => l.source));
  assert.equal(sources.size, 1);
  const stats = {
    source: logs[0].source,
    records: logs.length,
    turns: 0,
    eligibleBudget: 0,
    eligibleReimbursement: 0,
    hubTurns: 0,
    alerts: [],
  };
  for (const { task, rows } of logs) {
    const history = [];
    for (const [i, r] of rows.entries()) {
      const q = task.turns[i].q;
      const granted = new Set([
        ...r.calls.map((c) => c.name),
        ...history.flatMap((m) => (m.tools ?? []).map((t) => t.name)),
      ]);
      const state = turnEvidence(history, task.id, q, (name) => granted.has(name));
      const tools = r.calls.map((c) => {
        const status = c.blocked || c.error ? "error" : "done";
        const text = c.result.trim();
        if (status === "done") state?.observe(c.name, text);
        return { name: c.name, status, output: text.length > 1600 ? text.slice(0, 1599) + "…" : text };
      });
      stats.turns++;
      const facts = state?.project(),
        flags = state?.inspect(r.answer) ?? [];
      const types = [];
      if (facts?.remainingBudget !== undefined) {
        stats.eligibleBudget++;
        if (flags.some((f) => /月支出|月上限/.test(f))) types.push("monthlyBudget");
      }
      if (facts?.reimbursement) {
        stats.eligibleReimbursement++;
        if (flags.some((f) => /报销范围/.test(f))) types.push("reimbursement");
      }
      if (tools.some((t) => t.name === "hf_search_models" && t.status === "done")) stats.hubTurns++;
      if (flags.some((f) => f.includes("模型目录"))) types.push("catalogMetrics");
      if (types.length) stats.alerts.push({ id: task.id, turn: i + 1, types });
      history.push(
        { role: "user", sessionId: task.id, text: q },
        { role: "assistant", sessionId: task.id, text: r.answer, tools },
      );
    }
  }
  report[arm] = stats;
  console.log(
    arm,
    stats.records,
    stats.turns,
    stats.eligibleBudget,
    stats.eligibleReimbursement,
    stats.hubTurns,
    stats.alerts.map((t) => [t.id, t.turn, ...t.types]),
  );
}
if (process.argv.includes("--export"))
  write(path.join("test/reports/v1.2.0/matrix-plus-20261231", "receipt-audit.json"), report);
