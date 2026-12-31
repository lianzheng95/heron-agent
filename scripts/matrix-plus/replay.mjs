// Offline impact analysis only. Hold the prior real model outputs fixed.
// No hypothetical improvements are added to the measured pass count.
import fs from "node:fs";
import { turnEvidence } from "../../server/turn-evidence.ts";
import { requestsFreshRead, historyOnlyReply, readGroups } from "../../server/conversation-state.ts";
import { original } from "./tasks.mjs";
import assert from "node:assert/strict";

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const prior = read("test/reports/v1.2.0/matrix-20261230/tasks.json");
const counts = { tasks: 0, turns: 0, withPrior: 0, withCurrent: 0, frozen: 0, frozenGuard: 0, priorPass: 0 };
const flags = [];
for (const t of original) {
  const { rows, task } = read("test/.private/matrix-1230/final/" + t.id + ".json");
  assert.deepEqual(t, task);
  const entry = prior.find((v) => v.id === t.id),
    history = [];
  counts.tasks++;
  if (entry.final.delivered) counts.priorPass++;
  for (const [i, { q, freeze }] of t.turns.entries()) {
    counts.turns++;
    const row = rows[i],
      tools = [];
    const state = turnEvidence(history, t.id, q, () => true);
    const before = state?.project().brief;
    if (before) counts.withPrior++;
    for (const c of row.calls) {
      if (c.name === "tool_search") continue;
      const text = c.result.trim();
      if (!c.error && !c.blocked) state?.observe(c.name, text);
      tools.push({
        name: c.name,
        status: c.error || c.blocked ? "error" : "done",
        output: text.length > 1600 ? text.slice(0, 1599) + "…" : text,
      });
    }
    if (state?.project().brief !== before) counts.withCurrent++;
    if (freeze) {
      counts.frozen++;
      if (historyOnlyReply(q)) counts.frozenGuard++;
    }
    const codes = state?.inspect(row.answer) ?? [];
    const missing = readGroups(q, history, t.id, () => true).filter(
      (g) => !tools.some((c) => g.includes(c.name)),
    );
    const lookup =
      ((i > 0 && !tools.length) || missing.length > 0) &&
      requestsFreshRead(q) &&
      !historyOnlyReply(q);
    if (codes.length || lookup)
      flags.push({
        id: t.id,
        turn: i + 1,
        priorPass: entry.final.delivered,
        plugin: t.layer === "plugin",
        codes,
        lookup: !!lookup,
      });
    history.push(
      { role: "user", text: q, sessionId: t.id },
      { role: "assistant", text: row.answer, sessionId: t.id, tools },
    );
  }
}
const affected = new Set(flags.map((x) => x.id));
const summary = {
  ...counts,
  affected: affected.size,
  passAffected: new Set(flags.filter((x) => x.priorPass).map((x) => x.id)).size,
  read: flags.filter((f) => f.lookup).length,
  review: flags.filter((f) => f.codes.length).length,
};
console.log(summary);
console.log(
  flags
    .map((f) => [f.id + "." + f.turn, f.priorPass ? "pass" : "fail", f.lookup ? "read" : "review"].join(" "))
    .join("\n"),
);
if (process.argv.includes("--export"))
  fs.writeFileSync(
    "test/reports/v1.2.0/matrix-plus-20261231/replay.json",
    JSON.stringify({ summary, flags }, null, 2) + "\n",
  );
