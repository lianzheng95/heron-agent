import test from "node:test";
import assert from "node:assert/strict";
import { RunBudget, budgetExhaustedNotice, estimateCostUsd, guardTools } from "../server/budget.js";

test("step budget stops the run", () => {
  const budget = new RunBudget({ maxSteps: 2, maxCostUsd: 1, maxRuntimeMs: 60_000 });
  assert.equal(budget.exhausted, null);
  budget.addStep();
  assert.equal(budget.exhausted, null);
  budget.addStep();
  assert.equal(budget.exhausted, "steps");
});

test("cost budget is checked using reported or estimated cost", () => {
  const budget = new RunBudget({ maxSteps: 10, maxCostUsd: 0.05, maxRuntimeMs: 60_000 });
  budget.addUsage({ inputTokens: 100_000, outputTokens: 20_000, model: "deepseek-flash" });
  assert.ok(budget.costUsd > 0);
  budget.addUsage({ costUsd: 0.06 });
  assert.equal(budget.exhausted, "cost");
});

test("wall-clock budget is enforced against an injectable clock", () => {
  let now = 1_000;
  const budget = new RunBudget(
    { maxSteps: 10, maxCostUsd: 1, maxRuntimeMs: 30_000 },
    { startedAt: now, clock: () => now },
  );
  assert.equal(budget.remainingMs(), 30_000);
  now += 29_999;
  assert.equal(budget.exhausted, null);
  now += 1;
  assert.equal(budget.exhausted, "time");
  assert.equal(budget.remainingMs(), 0);
});

test("cost estimation prefers the model catalog and falls back conservatively", () => {
  assert.equal(estimateCostUsd("deepseek-flash", 1_000_000, 1_000_000), 0.7);
  assert.equal(estimateCostUsd("unknown-model", 1_000_000, 0), 1);
  assert.equal(estimateCostUsd(undefined, 0, 1_000_000), 5);
});

test("the exhausted notice tells the model to finish instead of calling tools", () => {
  for (const reason of ["steps", "cost", "time"] as const) {
    const notice = budgetExhaustedNotice(reason);
    assert.match(notice, /预算已用完/);
    assert.match(notice, new RegExp(reason));
    assert.match(notice, /finish_task/);
  }
});

test("budget snapshots are stable for persistence", () => {
  const budget = new RunBudget({ maxSteps: 3, maxCostUsd: 1, maxRuntimeMs: 60_000 });
  budget.addStep();
  budget.addUsage({ inputTokens: 10, outputTokens: 5, costUsd: 0.001 });
  assert.deepEqual(budget.snapshot(), {
    steps: 1,
    costUsd: 0.001,
    inputTokens: 10,
    outputTokens: 5,
    exhausted: null,
  });
});

test("guarded tools refuse work once the budget is spent, except finish_task", async () => {
  const budget = new RunBudget({ maxSteps: 1, maxCostUsd: 1, maxRuntimeMs: 60_000 });
  const calls: string[] = [];
  const tools = [
    {
      name: "web_fetch",
      execute: (_id: string, params: any) => {
        calls.push(`fetch:${params.url}`);
        return { ok: true };
      },
    },
    {
      name: "finish_task",
      execute: (_id: string, params: any) => {
        calls.push(`finish:${params.status}`);
        return { ok: true };
      },
    },
  ];

  const guarded = guardTools(tools, budget);
  const web = guarded.find((tool) => tool.name === "web_fetch")!;
  const finish = guarded.find((tool) => tool.name === "finish_task")!;

  assert.deepEqual(await web.execute("1", { url: "https://example.com" }), { ok: true });
  assert.equal(budget.steps, 1);

  const refused = (await web.execute("2", { url: "https://example.com" })) as unknown as {
    isError: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /预算已用完/);
  assert.equal(calls.length, 1, "the blocked tool never ran");

  await finish.execute("3", { status: "done" });
  assert.deepEqual(calls, ["fetch:https://example.com", "finish:done"]);
});
