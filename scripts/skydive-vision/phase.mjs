import fs from "node:fs";
import { cases } from "./cases.mjs";
import { replay } from "./replay.mjs";
const dev = process.argv.includes("--dev");
const dir = "test/reports/v1.2.0/skydive-vision-20261230/";
const data = (dev ? ["D"] : ["D", "H"]).flatMap((g) => JSON.parse(fs.readFileSync(dir + g + ".json", "utf8")));
const arms = ["old", "new"];
if (data.some((r) => r.id.endsWith("-fine"))) arms.push("fine");
const all = new Map(data.map((r) => [r.id, r.prediction]));
const pool = cases.filter((c) => !dev || c.id.startsWith("D"));
const results = [];
for (let offset = 0; offset < 120; offset += 10) {
  for (const arm of arms) {
    let hit = 0,
      expected = 0,
      returned = 0,
      seen = 0,
      possible = 0,
      missing = 0,
      slots = 0,
      frames = 0;
    for (const c of pool)
      for (let trial = 1; trial <= 3; trial++) {
        const labels = c.stages.map((_, i) => all.get(c.id + "-r" + trial + "-v" + i + "-" + arm) ?? "unknown");
        const r = replay(c, arm === "old" ? "old" : "new", labels, offset);
        frames += r.frames;
        for (const o of r.opportunities)
          if (!o.blind) {
            possible++;
            if (o.hits) seen++;
          }
        for (const w of r.weeks) {
          hit += w.actual.filter((x) => c.gold.includes(x)).length;
          expected += c.gold.length;
          returned += w.actual.length;
        }
        for (let i = 0; i < 3; i++)
          if (c.blocked !== i) {
            slots++;
            if (!r.opportunities.some((o) => o.role === i && o.hits)) missing++;
          }
      }
    results.push({ offset, arm, hit, expected, returned, seen, possible, missing, slots, frames });
  }
}
console.table(results);
if (!dev) fs.writeFileSync(dir + "phase.json", JSON.stringify(results, null, 2) + "\n");
