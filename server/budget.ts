import type { RunBudgetLimits } from "./types.js";

/**
 * Always count usage. Only an explicit user/operator limit caps cost or steps.
 * A wall-clock deadline remains in force for a stalled worker.
 */
const PRICES_PER_MILLION: Record<string, { input: number; output: number }> = {
  "deepseek-flash": { input: 0.28, output: 0.42 },
  "claude-opus-5-5": { input: 15, output: 75 },
  "claude-sonnet-5-5": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 1, output: 5 },
};

const FALLBACK_PRICE = { input: 1, output: 5 };

function parseBoundedNumber(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || raw.trim() === "") return Math.max(min, fallback);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return Math.max(min, fallback);
  return Math.max(min, parsed);
}

export const MODEL_REQUEST_TIMEOUT_MS = 120_000;
const explicitRuntime=(env:NodeJS.ProcessEnv)=>Number.isFinite(Number(env.RUN_MAX_RUNTIME_MS))&&Number(env.RUN_MAX_RUNTIME_MS)>0;
export const DEFAULT_BUDGET: RunBudgetLimits = {
  maxSteps: parseBoundedNumber(process.env.RUN_MAX_STEPS, Number.MAX_SAFE_INTEGER, 1),
  maxCostUsd: parseBoundedNumber(process.env.RUN_MAX_COST_USD, Number.MAX_SAFE_INTEGER, 0.001),
  maxRuntimeMs: parseBoundedNumber(process.env.RUN_MAX_RUNTIME_MS, MODEL_REQUEST_TIMEOUT_MS, 5_000),
  idleTimeout: !explicitRuntime(process.env),
};

export function budgetFromEnv(env: NodeJS.ProcessEnv = process.env): RunBudgetLimits {
  return {
    maxSteps: parseBoundedNumber(env.RUN_MAX_STEPS, DEFAULT_BUDGET.maxSteps, 1),
    maxCostUsd: parseBoundedNumber(env.RUN_MAX_COST_USD, DEFAULT_BUDGET.maxCostUsd, 0.001),
    maxRuntimeMs: parseBoundedNumber(env.RUN_MAX_RUNTIME_MS, DEFAULT_BUDGET.maxRuntimeMs, 5_000),
    idleTimeout: !explicitRuntime(env) && DEFAULT_BUDGET.idleTimeout,
  };
}

export function estimateCostUsd(model: string | undefined, inputTokens: number, outputTokens: number): number {
  const price = (model && PRICES_PER_MILLION[model]) || FALLBACK_PRICE;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

export type BudgetExhaustedReason = "steps" | "cost" | "time";

export class RunBudget {
  readonly limits: RunBudgetLimits;
  readonly startedAt: number;
  steps = 0;
  inputTokens = 0;
  outputTokens = 0;
  costUsd = 0;

  constructor(
    limits: RunBudgetLimits = DEFAULT_BUDGET,
    options: { startedAt?: number; clock?: () => number } = {},
  ) {
    this.limits = limits;
    this.startedAt = options.startedAt ?? Date.now();
    this.lastProgress = this.startedAt;
    this.clock = options.clock ?? (() => Date.now());
  }

  private readonly clock: () => number;
  private lastProgress: number;

  progress(): void {
    if (!this.limits.idleTimeout) return;
    const now = this.clock();
    // A response arriving after the timeout cannot revive an expired run.
    if (now - this.lastProgress < this.limits.maxRuntimeMs) this.lastProgress = now;
  }

  addStep(count = 1): void {
    if (Number.isFinite(count) && count > 0) this.steps += count;
  }

  addUsage(usage: { inputTokens?: number; outputTokens?: number; model?: string; costUsd?: number }): void {
    const inputTokens = Number.isFinite(usage.inputTokens) && (usage.inputTokens ?? 0) > 0 ? usage.inputTokens! : 0;
    const outputTokens = Number.isFinite(usage.outputTokens) && (usage.outputTokens ?? 0) > 0 ? usage.outputTokens! : 0;
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;
    const deltaCost =
      usage.costUsd !== undefined
        ? Number.isFinite(usage.costUsd) && usage.costUsd > 0
          ? usage.costUsd
          : 0
        : estimateCostUsd(usage.model, inputTokens, outputTokens);
    this.costUsd += deltaCost;
  }

  get elapsedMs(): number {
    return Math.max(0, this.clock() - this.startedAt);
  }

  remainingMs(): number {
    return Math.max(0, this.limits.maxRuntimeMs - (this.clock() - this.lastProgress));
  }

  get exhausted(): BudgetExhaustedReason | null {
    if (this.steps >= this.limits.maxSteps) return "steps";
    if (this.costUsd >= this.limits.maxCostUsd) return "cost";
    if (!this.remainingMs()) return "time";
    return null;
  }

  snapshot(): { steps: number; costUsd: number; inputTokens: number; outputTokens: number; exhausted: BudgetExhaustedReason | null } {
    return {
      steps: this.steps,
      costUsd: this.costUsd,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      exhausted: this.exhausted,
    };
  }
}

/** Message injected when the model still has work to do but the budget is spent. */
export function budgetExhaustedNotice(reason: BudgetExhaustedReason): string {
  return `预算已用完（${reason}）：不要再调用任何工具，立刻用已有信息调用 finish_task 写出摘要。`;
}

interface GuardableTool {
  name: string;
  execute: (id: string, params: any) => unknown;
}

/**
 * Wrap tools so that, once the run is over budget, every tool except
 * `finish_task` refuses to execute. Returning a normal error result (instead of
 * throwing) lets the model see why and wrap up on its next turn.
 */
export function guardTools<T extends GuardableTool>(tools: T[], budget: RunBudget, exempt = "finish_task"): T[] {
  return tools.map((item) => {
    if (item.name === exempt) return item;
    return {
      ...item,
      execute: (id: string, params: any) => {
        const reason = budget.exhausted;
        if (reason) {
          return {
            content: [{ type: "text" as const, text: budgetExhaustedNotice(reason) }],
            details: {},
            isError: true,
          };
        }
        budget.addStep();
        return item.execute(id, params);
      },
    } as T;
  });
}
