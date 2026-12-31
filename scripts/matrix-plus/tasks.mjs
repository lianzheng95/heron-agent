import assert from "node:assert/strict";
import { tasks as original } from "../matrix/tasks.mjs";
import { added } from "./design.mjs";
import "./plugins.mjs";
import "./workbenches.mjs";
import "./free.mjs";
export { added, original };
for (const t of added)
  if (t.turns.some((turn) => turn.need.some((name) => /^(office|docs|sheets|slides)_/.test(name))))
    t.office = true;
export const tasks = [...original, ...added];
assert.equal(new Set(tasks.map((t) => t.id)).size, 830);
for (const target of new Set(original.map((t) => t.layer + "-" + t.subject))) {
  const matches = (t) => t.layer + "-" + t.subject === target;
  assert.equal(added.filter(matches).length, original.filter(matches).length, target);
}
