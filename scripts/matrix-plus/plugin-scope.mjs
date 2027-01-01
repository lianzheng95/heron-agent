import assert from "node:assert/strict";
import { original, tasks } from "./tasks.mjs";

// Predefined task populations. Selection never depends on scores.
export function pluginScope(arm) {
  if (arm === "pluginfix") {
    const all = tasks.filter(t => t.layer === "plugin");
    assert.equal(all.length, 450);
    return all;
  }
  if (arm === "pluginrecap") {
    const long = original.filter(t => t.layer === "plugin" && t.turns.length >= 5);
    assert.equal(long.length, 45);
    assert.equal(new Set(long.map(t => t.subject)).size, 45);
    return long;
  }
  return tasks;
}
