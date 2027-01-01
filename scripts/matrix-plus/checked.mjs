import { contradictions } from "./final-claims.mjs";
import { hasEvidenceValue as contains } from "../../server/delivery-values.ts";
import { score } from "../matrix/metrics.mjs";

export function checked(log) {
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
