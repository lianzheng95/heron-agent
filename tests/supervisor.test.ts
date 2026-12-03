import test from "node:test";
import assert from "node:assert/strict";
import { decideRestart } from "../server/supervisor.js";

const base = { stopping: false, attempt: 0, ranMs: 10 * 60_000 };

test("a clean exit or an explicit stop never restarts", () => {
  assert.equal(decideRestart({ ...base, code: 0, signal: null }).restart, false);
  assert.equal(decideRestart({ ...base, code: null, signal: "SIGTERM", stopping: true }).restart, false);
});

test("a crash after a healthy run restarts quickly", () => {
  const decision = decideRestart({ ...base, code: 1, signal: null, ranMs: 120_000 });
  assert.equal(decision.restart, true);
  assert.equal(decision.delayMs, 1_000);
  assert.equal(decision.nextAttempt, 1);
});

test("a crash loop backs off exponentially and caps out", () => {
  const first = decideRestart({ ...base, code: 1, signal: null, ranMs: 800 });
  assert.equal(first.delayMs, 500);
  const third = decideRestart({ ...base, code: 1, signal: null, ranMs: 800, attempt: 3 });
  assert.equal(third.delayMs, 4_000);
  assert.equal(third.nextAttempt, 4);

  const capped = decideRestart({ ...base, code: 1, signal: null, ranMs: 800, attempt: 20 });
  assert.equal(capped.delayMs, 30_000);
  assert.equal(capped.nextAttempt, 21);
});

test("a short healthy run resets the attempt counter to one", () => {
  const decision = decideRestart({ ...base, code: 2, signal: null, ranMs: 90_000, attempt: 5 });
  assert.equal(decision.nextAttempt, 1);
  assert.equal(decision.delayMs, 1_000);
});
