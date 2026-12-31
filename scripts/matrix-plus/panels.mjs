import { tasks, original } from "./tasks.mjs";
import { expanded, read } from "../matrix/meter.mjs";
import { reviewed } from "../matrix/evaluate.mjs";
import { score } from "../matrix/metrics.mjs";
import assert from "node:assert/strict";
export const productionPanel =
  /^(?:p-(?:weather-5|feishu-(?:1|4|5)|wecom_app-5|meituan-(?:3|6)|travel-2|rss-1|ashare-3|webpage_diff-3|wechat-5|research-6|jd-5|core-(?:3|5|7|8|10)|finance_fx-(?:6|7)|calendar-5|podcast-4|steam-5|alipay-5|ashare-5|apple_health-6|personal_finance-10|web-5)|w-(?:consulting-5|finance-ops-10|marketing-7|teaching-10|translation-10|legal-1|finance-research-5|ai-frontier-3|always-on-2)|f-(?:K|O))$/;
export const reasoningPanel =
  /^(?:p-(?:weather-5|core-(?:3|5|7|8|10)|finance_fx-(?:6|7)|calendar-5|podcast-4|steam-5|alipay-5|ashare-5|apple_health-6|personal_finance-10|web-5)|w-(?:consulting-5|finance-ops-10|marketing-7|teaching-10|translation-10|legal-1)|f-(?:K|O))$/;
export const trial =
  /^(?:p-.+-[1-5]|p-(?:core|weather|github|podcast|steam|calendar|personal_finance|travel|webhook|office_docs|taobao|boss)-(?:[6-9]|10)|f-[K-T])$/;
export const limited = (t) => t.turns.some((u) => u.need.some((g) => g.includes("github_repo")));
export function candidate() {
  assert(expanded);
  const old = read("test/reports/v1.2.0/matrix-20261230/tasks.json");
  const originalIds = new Set(original.map((t) => t.id));
  const passedBefore = old.filter(
    (t) => t.layer === "plugin" && t.kind === "业务" && t.base.delivered && !t.final.delivered,
  );
  const misses = new Set(passedBefore.map((t) => t.id));
  for (const arm of ["control", "trial"]) {
    const rows = reviewed(arm)
      .filter((l) => originalIds.has(l.task.id))
      .map(score);
    assert.equal(rows.length, arm === "control" ? 415 : 225);
    for (const r of rows) if (!r.delivered && r.business) misses.add(r.id);
  }
  return tasks
    .filter(
      (t) =>
        !limited(t) &&
        (misses.has(t.id) ||
          t.subject === "skydive" ||
          t.subject === "always-on" ||
          /^(p-(core|calendar|office_docs|office_slides|finance_fx|podcast|steam|personal_finance)-([6-9]|10)|w-(translation|finance-ops|marketing|teaching|home-renovation)-(8|10)|f-[KLMOP])$/.test(
            t.id,
          )),
    )
    .map((t) => t.id);
}
if (process.argv[1] === import.meta.filename) {
  const panel = candidate();
  console.log(
    "trial",
    tasks.filter((t) => trial.test(t.id)).length,
    "candidate",
    panel.length,
    "deferred",
    tasks.filter(limited).length,
  );
}
