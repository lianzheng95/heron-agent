// Counterfactuals reuse the recorded predictions without making more calls.
import fs from "node:fs";
import { cases } from "./cases.mjs";
import { replay } from "./replay.mjs";
const dir = "test/reports/v1.2.0/skydive-vision-20261230/";
const data = ["D", "H"].flatMap((g) => JSON.parse(fs.readFileSync(dir + g + ".json", "utf8")));
const all = new Map(data.map((r) => [r.id, r.prediction]));
const out = {};
for (const arm of ["old", "new", "fine"]) {
  const stats = {
    missing: 0,
    spurious: 0,
    maskedContribution: 0,
    rotatingHit: 0,
    rotatingReturned: 0,
    rotatingExpected: 0,
  };
  const schedule = arm === "old" ? "old" : "new";
  for (const c of cases) {
    const probes = [1, 2, 3].map((t) =>
      c.stages.map((_, i) => all.get(c.id + "-r" + t + "-v" + i + "-" + arm) ?? "unknown"),
    );
    for (let j = 0; j < 3; j++) {
      const labels = probes[j];
      const weeks = replay(c, schedule, labels).weeks;
      const abstain = replay(
        c,
        schedule,
        labels.map((p, i) => (i === 7 ? "unknown" : p)),
      ).weeks;
      for (const [i, w] of weeks.entries()) {
        stats.maskedContribution += w.actual.filter((a) => !abstain[i].actual.includes(a)).length;
      }
      for (const role of c.gold) {
        const drop = labels.map((p, i) => (c.stages[i].label === role ? "unknown" : p));
        for (const w of replay(c, schedule, drop).weeks) {
          stats.missing++;
          if (w.actual.includes(role)) stats.spurious++;
        }
      }
      for (const w of replay(c, schedule, (d) => probes[(d + j) % 3]).weeks) {
        stats.rotatingHit += w.actual.filter((a) => c.gold.includes(a)).length;
        stats.rotatingReturned += w.actual.length;
        stats.rotatingExpected += c.gold.length;
      }
    }
  }
  out[arm] = stats;
}
console.log(out);
fs.writeFileSync(dir + "stress.json", JSON.stringify(out, null, 2) + "\n");
