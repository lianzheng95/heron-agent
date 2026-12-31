import fs from "node:fs";
import assert from "node:assert/strict";
import { cases, checkpoints } from "./cases.mjs";
import { replay } from "./replay.mjs";
import { parseInsight } from "../../server/skydive-flash.ts";
const dir = "test/reports/v1.2.0/skydive-vision-20261230/";
const read = (name) => JSON.parse(fs.readFileSync(dir + name + ".json", "utf8"));
assert.deepEqual(read("plan").cases, cases);
const pct = (n, d) => (d ? +((100 * n) / d).toFixed(2) : null);
const dev = process.argv.includes("--dev");
const groups = dev ? ["D"] : ["D", "H"];
const data = groups.flatMap((g) => read(g));
const all = new Map(data.map((row) => [row.id, row]));
assert.equal(data.length, all.size);
const arms = ["old", "new", ...(data.some((r) => r.id.endsWith("-fine")) ? ["fine"] : [])];
const sum = (rows, key) => rows.reduce((s, x) => s + x[key], 0);
function totals(rows) {
  const input = sum(rows, "input"),
    output = sum(rows, "output"),
    hit = sum(rows, "hit");
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    calls: rows.length,
    input,
    output,
    total: input + output,
    hit,
    cache: pct(hit, input),
    peak: sum(rows, "peak") / 1e8,
    medianMs: ms[Math.ceil(ms.length * 0.5) - 1],
    p95Ms: ms[Math.ceil(ms.length * 0.95) - 1],
    invalid: rows.filter((r) => !r.prediction).length,
  };
}
function stats(pool, arm, schedule) {
  const trials = [],
    probes = [],
    weekly = [];
  for (const c of pool)
    for (let trial = 1; trial <= 3; trial++) {
      const get = (id) => {
        const r = all.get(c.id + "-r" + trial + "-" + id + "-" + arm);
        assert.ok(r);
        return r.prediction;
      };
      const labels = c.stages.map((s, i) => {
        const value = get("v" + i);
        probes.push({ id: c.id, trial, i, expected: s.label, value, correct: s.label === value });
        return value ?? "unknown";
      });
      const r = replay(c, schedule, labels);
      for (const w of r.weeks) {
        const hit = c.gold.filter((k) => w.actual.includes(k));
        const summary = get("d" + w.day);
        weekly.push({
          id: c.id,
          trial,
          day: w.day,
          hit: hit.length,
          gold: c.gold,
          actual: w.actual,
          missing: c.gold.filter((k) => !hit.includes(k)),
          extra: w.actual.filter((k) => !hit.includes(k)),
          digest: summary && (arm === "old") === (schedule === "old") ? parseInsight(summary, w.events) : null,
        });
      }
      trials.push({ id: c.id, trial, ...r });
    }
  const hit = sum(weekly, "hit"),
    expected = weekly.flatMap((w) => w.gold).length,
    returned = weekly.flatMap((w) => w.actual).length;
  const equalities = [],
    sets = [];
  for (const c of pool)
    for (const day of checkpoints) {
      const sets3 = weekly.filter((w) => w.id === c.id && w.day === day).map((w) => w.actual);
      sets.push(new Set(sets3.map((s) => s.join())).size === 1);
      for (const [a, b] of [
        [0, 1],
        [0, 2],
        [1, 2],
      ]) {
        const union = new Set([...sets3[a], ...sets3[b]]);
        equalities.push(union.size ? sets3[a].filter((k) => sets3[b].includes(k)).length / union.size : 1);
      }
    }
  const byRole = trials.flatMap((r) => r.opportunities);
  const blind = byRole.filter((r) => r.blind);
  const seen = byRole.filter((r) => r.hits > 0);
  const missed = trials
    .flatMap((t) => [0, 1, 2].map((role) => t.opportunities.filter((r) => role === r.role)))
    .filter((rows) => rows.every((o) => !o.correct));
  const active = probes.filter((r) => r.expected !== "unknown");
  const masked = probes.filter((r) => r.expected === "unknown");
  const exact = weekly.filter((w) => !w.extra.length && !w.missing.length).length;
  const rows = data.filter(
    (row) => pool.some((c) => row.id.startsWith(c.id + "-")) && row.id.endsWith("-" + arm),
  );
  const vision = rows.filter((r) => r.id.includes("-v"));
  const summary = rows.filter((r) => r.id.includes("-d"));
  assert.equal(vision.length, probes.length);
  assert.equal(summary.length, weekly.length);
  return {
    profile: {
      hit,
      returned,
      expected,
      precision: pct(hit, returned),
      recall: pct(hit, expected),
      f1: pct(2 * hit, returned + expected),
      exact,
      complete: pct(exact, weekly.length),
      stable: sets.filter(Boolean).length,
      consistent: pct(sets.filter(Boolean).length, sets.length),
      jaccard: pct(
        equalities.reduce((a, b) => a + b, 0),
        equalities.length,
      ),
    },
    recognition: {
      accuracy: pct(probes.filter((r) => r.correct).length, probes.length),
      visible: pct(active.filter((r) => r.correct).length, active.length),
      abstained: masked.filter((r) => r.correct).length,
      masked: masked.length,
      weighted: pct(sum(trials, "correct"), sum(trials, "frames")),
    },
    sampling: {
      days: byRole.length,
      seen: seen.length,
      blind: blind.length,
      covered: pct(seen.length, byRole.length),
      visibleCoverage: pct(seen.length, byRole.length - blind.length),
      unrecognisedSeries: missed.length,
      zeroFrameSeries: missed.filter((rows) => rows.every((o) => !o.hits)).length,
      dailyFrames: +(sum(trials, "frames") / trials.length / 21).toFixed(2),
      blocked: sum(trials, "blocked"),
      deferred: sum(trials, "delayed"),
    },
    usage: totals(rows),
    vision: totals(vision),
    summary: totals(summary),
    weekly,
    probes,
  };
}
const result = {};
for (const name of [...groups, ...(dev ? [] : ["all"])]) {
  const pool = cases.filter((c) => name === "all" || c.id.startsWith(name));
  result[name] = {};
  for (const arm of arms) {
    const { weekly, probes, ...out } = stats(pool, arm, arm === "old" ? "old" : "new");
    result[name][arm] = name === "all" ? { ...out, weekly, probes } : out;
    console.log(name, arm, JSON.stringify([out.profile, out.recognition, out.sampling, out.usage]));
    if (name === "all" || dev)
      for (const c of pool) {
        const tasks = weekly.filter((w) => w.id === c.id);
        console.log(
          c.id,
          sum(tasks, "hit"),
          tasks.flatMap((w) => w.actual).length,
          probes.filter((r) => r.id === c.id && r.correct).length,
          [...new Set(tasks.flatMap((t) => t.missing))].join(","),
        );
      }
  }
}
if (!dev) {
  result.ablation = {};
  for (const arm of arms)
    for (const schedule of ["old", "new"]) {
      result.ablation[arm + "@" + schedule] = stats(cases, arm, schedule).profile;
    }
  fs.writeFileSync(dir + "metrics.json", JSON.stringify(result, null, 2) + "\n");
}
