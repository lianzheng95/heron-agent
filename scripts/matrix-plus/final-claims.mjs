// Offline secondary gate. The reference is built from the evaluation
// manifest, independent of which tools or receipts the agent actually saw.
// Reuse the claim grammar only. This does not modify the original rubric.
import { valueConflicts } from "../../server/delivery-values.ts";
export function contradictions(task, turn, text) {
  const check = task.checks?.find((c) => c.turn === turn);
  if (!check) return [];
  const [first, second, third] = check.contains;
  const cents = (v) => Math.round(Number(v) * 100);
  if (task.id.endsWith("-7")) {
    const money = { due: cents(first) };
    if (second !== undefined) {
      money.balance = cents(second);
      money.saving = cents(third);
    }
    return valueConflicts(text, { money });
  }
  if (task.id.endsWith("-8")) return valueConflicts(text, { decision: { value: first, revision: second } });
  if (!task.id.endsWith("-10")) return [];
  const [count, minutes, fixed] = Object.values(task.files)[0]
    .match(/\d+(?=节|分钟)/g)
    .map(Number);
  const timing = { original: count * minutes + fixed };
  if (turn >= 4) {
    timing.limit = turn === 4 ? Number(task.turns[3].q.match(/(\d+)分钟/)[1]) : Number(first);
    timing.count = Math.min(count, Math.floor((timing.limit - fixed) / minutes));
    timing.used = timing.count * minutes + fixed;
    timing.slack = timing.limit - timing.used;
  }
  return valueConflicts(text, { timing });
}
