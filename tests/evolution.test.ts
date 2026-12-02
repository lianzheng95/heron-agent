import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import {
  checkGitRepository,
  EvolutionService,
  normalizeEvolutionConfig,
  parseApplyConflicts,
  parseTestCounts,
  proposalIsSafe,
  suggestedQueries,
  summarizeResearch,
  type EvolutionServiceOptions,
  type ProposalDraft,
  type ResearchSnippet,
  type TestEvidence,
} from "../server/evolution.js";

/**
 * These tests use only temporary git repositories and injected research /
 * experiment doubles: no network, no model and no dependency on the working
 * tree this test file happens to live in.
 */

const GIT_AVAILABLE = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
})();

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).trim();
}

const SNIPPETS: ResearchSnippet[] = [
  {
    title: "Self-Refine: Iterative Refinement with Self-Feedback",
    url: "https://arxiv.org/abs/2303.17651",
    text: "A model improves its own output iteratively without any extra training or fine-tuning.",
  },
  {
    title: "Reflexion: Language Agents with Verbal Reinforcement Learning",
    url: "https://arxiv.org/abs/2303.11366",
    text: "Agents reflect on failures in natural language and store lessons in an episodic memory buffer.",
  },
];

const OK_TESTS: TestEvidence = {
  ok: true,
  typecheck: true,
  passed: 2,
  failed: 0,
  log: "注入的实验：tsconfig 类型检查通过；node --test 通过 2，失败 0。",
};

interface Fixture {
  root: string;
  storeDir: string;
  store: Store;
  head: string;
}

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-evolution-repo-"));
  git(root, "init", "-q");
  git(root, "config", "user.email", "evolution@test.local");
  git(root, "config", "user.name", "Evolution Test");
  git(root, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(root, "hello.txt"), "one\ntwo\nthree\n");
  fs.writeFileSync(path.join(root, "lib.ts"), "export const value = 1;\nexport const other = 5;\n");
  fs.writeFileSync(path.join(root, "other.txt"), "alpha\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-evolution-store-"));
  const store = new Store(storeDir);
  return { root, storeDir, store, head: git(root, "rev-parse", "HEAD") };
}

function cleanup(fixture: Fixture): void {
  const normalize = (value: string) => path.resolve(value).replaceAll("\\", "/").toLowerCase();
  try {
    const listing = git(fixture.root, "worktree", "list", "--porcelain");
    for (const line of listing.split("\n")) {
      if (!line.startsWith("worktree ")) continue;
      const worktree = line.slice("worktree ".length).trim();
      if (!worktree || normalize(worktree) === normalize(fixture.root) || !fs.existsSync(worktree)) continue;
      try {
        git(fixture.root, "worktree", "remove", "--force", worktree);
      } catch {
        fs.rmSync(worktree, { recursive: true, force: true });
      }
    }
  } catch {
    // best effort: the temp directories are removed below anyway
  }
  try {
    fixture.store.close();
  } catch {
    // already closed
  }
  fs.rmSync(fixture.storeDir, { recursive: true, force: true });
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

/** Writes one file per run and returns a deterministic proposal draft. */
function writingExperiment(
  entries: Array<{ file: string; content: string; title: string; risk?: "low" | "medium" | "high" }>,
): EvolutionServiceOptions["experiment"] {
  let index = 0;
  return async (context) => {
    const entry = entries[index];
    index += 1;
    if (!entry) return undefined;
    fs.writeFileSync(path.join(context.worktree, entry.file), entry.content, "utf8");
    const draft: ProposalDraft = {
      title: entry.title,
      summary: `摘要：${entry.title}`,
      rationale: "调研显示这种做法不需要微调模型，且能缩小改动范围。",
      files: [entry.file],
      risk: entry.risk ?? "low",
      tests: OK_TESTS,
      source: { title: SNIPPETS[0].title, url: SNIPPETS[0].url, method: "self-refine" },
    };
    return draft;
  };
}

function serviceFor(fixture: Fixture, options: Partial<EvolutionServiceOptions> = {}): EvolutionService {
  return new EvolutionService(fixture.store, {
    repoRoot: fixture.root,
    research: async () => SNIPPETS,
    now: () => new Date("2026-02-03T04:05:06.000Z"),
    ...options,
  });
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ------------------------------------------------------------------ helpers

test("pure helpers: queries, test counts, safe paths, research summary", () => {
  const queries = suggestedQueries();
  assert.ok(queries.length >= 3);
  assert.ok(queries.every((query) => query.trim().length > 5));
  assert.ok(queries.some((query) => query.includes("training-free")));

  const passOutput = ["# tests 3", "# suites 0", "# pass 3", "# fail 0", "# cancelled 0", "# skipped 0"].join("\n");
  assert.deepEqual(parseTestCounts(passOutput), { passed: 3, failed: 0, ok: true });
  const failOutput = ["# tests 3", "# pass 2", "# fail 1"].join("\n");
  assert.deepEqual(parseTestCounts(failOutput), { passed: 2, failed: 1, ok: false });
  // Spec-reporter output has no TAP summary; the ✔/✖ fallback still counts.
  assert.deepEqual(parseTestCounts("✔ works\n✔ also works\n✖ breaks"), { passed: 2, failed: 1, ok: false });
  assert.deepEqual(parseTestCounts(""), { passed: 0, failed: 0, ok: false });

  assert.equal(proposalIsSafe(["server/core.ts", "tests/evolution.test.ts", "docs/architecture.md"]), true);
  assert.equal(proposalIsSafe([]), false);
  for (const unsafe of [
    "node_modules/left-pad/index.js",
    "data/alwayson.db",
    ".git/config",
    "dist/server/index.js",
    "dist-test/tests/core.test.js",
    "/etc/passwd",
    "C:/Windows/system32/drivers/etc/hosts",
    "../outside.ts",
    "server/../data/x.json",
    "",
  ]) {
    assert.equal(proposalIsSafe([unsafe]), false, `${unsafe} must be rejected`);
  }

  const summary = summarizeResearch(SNIPPETS);
  assert.match(summary, /Self-Refine/);
  assert.match(summary, /https:\/\/arxiv\.org\/abs\/2303\.17651/);
  const small = summarizeResearch(SNIPPETS, 120);
  assert.ok(small.length <= 140, `summary should be capped, got ${small.length}`);

  assert.deepEqual(parseApplyConflicts("error: lib.ts: does not match index", ["lib.ts", "other.txt"]), ["lib.ts"]);
  assert.deepEqual(parseApplyConflicts("fatal: something odd", ["lib.ts"]), ["lib.ts"]);

  const config = normalizeEvolutionConfig({ intervalHours: 999, maxProposals: 0, researchQueries: "a\nb, c" });
  assert.equal(config.intervalHours, 168);
  assert.equal(config.maxProposals, 1);
  assert.deepEqual(config.researchQueries, ["a", "b", "c"]);
  assert.equal(normalizeEvolutionConfig({}).intervalHours, 24);
});

test("checkGitRepository detects a non-repository directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-not-a-repo-"));
  try {
    const info = checkGitRepository(dir);
    assert.equal(info.ok, false);
    assert.match(info.message, GIT_AVAILABLE ? /git 仓库/ : /git/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------- loop

test("exploration runs in a worktree from the dirty base snapshot and stores a reviewable proposal", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  try {
    // Dirty the base: an uncommitted edit that the worktree must inherit.
    fs.writeFileSync(path.join(fixture.root, "hello.txt"), "one\ntwo-dirty\nthree\n");
    let observed: { hello: string; baseCommit: string; branch: string; snippets: number } | undefined;
    const service = serviceFor(fixture, {
      experiment: async (context) => {
        observed = {
          hello: fs.readFileSync(path.join(context.worktree, "hello.txt"), "utf8"),
          baseCommit: context.baseCommit,
          branch: context.branch,
          snippets: context.snippets.length,
        };
        fs.writeFileSync(
          path.join(context.worktree, "lib.ts"),
          "export const value = 2;\nexport const other = 5;\n",
          "utf8",
        );
        return {
          title: "把常量改成 2",
          summary: "把 lib.ts 里的 value 从 1 改成 2。",
          rationale: "验证自进化流程：小改动、可测试、有调研依据。",
          files: ["lib.ts"],
          risk: "low",
          tests: OK_TESTS,
          source: { title: SNIPPETS[0].title, url: SNIPPETS[0].url, method: "self-refine" },
        } satisfies ProposalDraft;
      },
    });

    const result = await service.runNow("测试");
    assert.equal(result.ok, true, result.error);
    const proposal = result.proposal;
    assert.ok(proposal);

    // The isolated worktree saw the dirty snapshot; the main tree was untouched.
    assert.ok(observed);
    assert.match(observed.hello, /two-dirty/);
    assert.notEqual(proposal.baseCommit, fixture.head, "base snapshot must capture the dirty tree");
    assert.equal(git(fixture.root, "cat-file", "-t", proposal.baseCommit), "commit");
    assert.equal(observed.snippets, 2);
    assert.ok(proposal.branch.startsWith("evolution/"));
    assert.ok(proposal.commit);
    assert.equal(git(fixture.root, "rev-parse", "--verify", proposal.branch), proposal.commit);
    assert.equal(fs.readFileSync(path.join(fixture.root, "lib.ts"), "utf8"), "export const value = 1;\nexport const other = 5;\n");

    assert.equal(proposal.status, "pending");
    assert.equal(proposal.risk, "low");
    assert.deepEqual(proposal.files, ["lib.ts"]);
    assert.match(proposal.diff, /lib\.ts/);
    assert.match(proposal.diff, /\+export const value = 2;/);
    assert.equal(proposal.tests.ok, true);
    assert.equal(proposal.tests.passed, 2);
    assert.equal(proposal.source.url, SNIPPETS[0].url);

    // Persistence: proposals/<id>.json plus a status counter.
    const proposalFile = path.join(fixture.storeDir, "evolution", "proposals", `${proposal.id}.json`);
    assert.ok(fs.existsSync(proposalFile));
    assert.ok(fs.existsSync(path.join(fixture.storeDir, "evolution", "state.json")));
    const researchFiles = fs.readdirSync(path.join(fixture.storeDir, "evolution", "research"));
    assert.equal(researchFiles.length, 1);
    const notes = JSON.parse(
      fs.readFileSync(path.join(fixture.storeDir, "evolution", "research", researchFiles[0]), "utf8"),
    ) as { runs: Array<{ snippets: Array<{ title: string }>; queries: string[] }> };
    assert.equal(notes.runs.length, 1);
    assert.equal(notes.runs[0].snippets.length, 2);
    assert.ok(notes.runs[0].queries.length >= 3, "default research queries are recorded");
    assert.equal(service.listProposals().length, 1);
    assert.deepEqual(service.getProposal(proposal.id)?.files, ["lib.ts"]);
    const status = service.status();
    assert.equal(status.enabled, true);
    assert.equal(status.pending, 1);
    assert.equal(status.explorationsToday, 1);
    assert.equal(status.lastRunAt, "2026-02-03T04:05:06.000Z");
    assert.equal(status.worktrees, 1);
    assert.ok(status.nextRunAt);

    // A second service instance on the same data dir sees the persisted state.
    const reloaded = new EvolutionService(fixture.store, { repoRoot: fixture.root });
    assert.equal(reloaded.listProposals().length, 1);
    assert.equal(EvolutionService.forStore(fixture.store), EvolutionService.forStore(fixture.store));

    // Approval is the only path that touches the main tree.
    const approved = await service.approve(proposal.id);
    assert.equal(approved.ok, true, approved.error);
    assert.equal(approved.applied, true);
    assert.equal(approved.proposal?.status, "approved");
    assert.equal(fs.readFileSync(path.join(fixture.root, "lib.ts"), "utf8"), "export const value = 2;\nexport const other = 5;\n");

    // The user's own dirty file was never part of the proposal or the apply.
    assert.equal(fs.readFileSync(path.join(fixture.root, "hello.txt"), "utf8"), "one\ntwo-dirty\nthree\n");
  } finally {
    cleanup(fixture);
  }
});

test("approve reports a conflict instead of forcing the patch into the working tree", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  try {
    const service = serviceFor(fixture, {
      experiment: writingExperiment([
        { file: "lib.ts", content: "export const value = 2;\nexport const other = 5;\n", title: "常量改成 2" },
      ]),
    });
    const created = await service.runNow("测试");
    assert.equal(created.ok, true, created.error);
    const id = created.proposal!.id;

    // The user edits the same hunk before approving.
    const conflicting = "export const value = 99;\nexport const other = 5;\n";
    fs.writeFileSync(path.join(fixture.root, "lib.ts"), conflicting);

    const result = await service.approve(id);
    assert.equal(result.ok, true, "a conflict is a legitimate outcome, not an API error");
    assert.equal(result.applied, false);
    assert.ok(result.conflicts);
    assert.ok(result.conflicts.includes("lib.ts"), `conflicts: ${JSON.stringify(result.conflicts)}`);
    assert.equal(result.proposal?.status, "conflict");
    assert.equal(fs.readFileSync(path.join(fixture.root, "lib.ts"), "utf8"), conflicting, "the user's edit stays");

    // Once the user resolves the conflict by restoring the base, approval works.
    fs.writeFileSync(path.join(fixture.root, "lib.ts"), "export const value = 1;\nexport const other = 5;\n");
    const retried = await service.approve(id);
    assert.equal(retried.ok, true, retried.error);
    assert.equal(retried.applied, true);
    assert.equal(fs.readFileSync(path.join(fixture.root, "lib.ts"), "utf8"), "export const value = 2;\nexport const other = 5;\n");
  } finally {
    cleanup(fixture);
  }
});

test("reject is terminal and approved proposals cannot be applied twice", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  try {
    const service = serviceFor(fixture, {
      experiment: writingExperiment([
        { file: "other.txt", content: "beta\n", title: "改 other" },
        { file: "lib.ts", content: "export const value = 4;\nexport const other = 5;\n", title: "改 lib" },
      ]),
    });

    const first = await service.runNow("测试");
    assert.equal(first.ok, true, first.error);
    const rejected = service.reject(first.proposal!.id);
    assert.equal(rejected.ok, true);
    assert.equal(rejected.proposal?.status, "rejected");
    const again = service.reject(first.proposal!.id);
    assert.equal(again.ok, false);
    const approveRejected = await service.approve(first.proposal!.id);
    assert.equal(approveRejected.ok, false);
    assert.equal(approveRejected.applied, false);

    const second = await service.runNow("测试");
    assert.equal(second.ok, true, second.error);
    const applied = await service.approve(second.proposal!.id);
    assert.equal(applied.applied, true);
    const twice = await service.approve(second.proposal!.id);
    assert.equal(twice.ok, false);
    assert.match(twice.error ?? "", /已经合入/);

    assert.deepEqual(
      new Set(service.listProposals().map((proposal) => proposal.status)),
      new Set(["approved", "rejected"]),
    );
  } finally {
    cleanup(fixture);
  }
});

test("batch merge applies what it can and reports per-proposal conflicts", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  try {
    const service = serviceFor(fixture, {
      experiment: writingExperiment([
        { file: "lib.ts", content: "export const value = 2;\nexport const other = 5;\n", title: "lib 改 2" },
        { file: "other.txt", content: "beta\n", title: "other 改 beta" },
        { file: "lib.ts", content: "export const value = 3;\nexport const other = 5;\n", title: "lib 改 3" },
      ]),
    });
    const first = await service.runNow("测试");
    const second = await service.runNow("测试");
    const third = await service.runNow("测试");
    assert.ok(first.proposal && second.proposal && third.proposal);

    const merged = await service.merge([first.proposal.id, second.proposal.id, third.proposal.id]);
    assert.equal(merged.ok, false, "the batch has a conflict");
    assert.deepEqual(merged.applied, [first.proposal.id, second.proposal.id]);
    assert.equal(merged.conflicts.length, 1);
    assert.equal(merged.conflicts[0].id, third.proposal.id);
    assert.ok(merged.conflicts[0].conflicts.includes("lib.ts"));

    assert.equal(fs.readFileSync(path.join(fixture.root, "lib.ts"), "utf8"), "export const value = 2;\nexport const other = 5;\n");
    assert.equal(fs.readFileSync(path.join(fixture.root, "other.txt"), "utf8"), "beta\n");
    assert.equal(service.getProposal(first.proposal.id)?.status, "approved");
    assert.equal(service.getProposal(second.proposal.id)?.status, "approved");
    assert.equal(service.getProposal(third.proposal.id)?.status, "conflict");
  } finally {
    cleanup(fixture);
  }
});

test("tick respects intervalHours and runs at most one exploration per interval", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  try {
    let clock = new Date("2026-03-01T00:00:00.000Z");
    let runs = 0;
    const service = new EvolutionService(fixture.store, {
      repoRoot: fixture.root,
      now: () => clock,
      research: async () => SNIPPETS,
      experiment: async (context) => {
        runs += 1;
        fs.writeFileSync(path.join(context.worktree, "cycle.txt"), `run ${runs}\n`, "utf8");
        return {
          title: `第 ${runs} 次探索`,
          summary: "周期性探索。",
          rationale: "验证 cadence guard。",
          files: ["cycle.txt"],
          risk: "low",
          tests: OK_TESTS,
        } satisfies ProposalDraft;
      },
    });

    await service.tick({ intervalHours: 24, maxProposals: 10, researchQueries: "a\nb" }, clock);
    await waitFor(() => service.listProposals().length === 1, "the first tick to finish an exploration");
    assert.equal(runs, 1);

    // One hour later the interval has not elapsed: nothing new starts.
    clock = new Date(clock.getTime() + 3_600_000);
    await service.tick({ intervalHours: 24 }, clock);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(runs, 1);
    assert.equal(service.listProposals().length, 1);

    // Past the interval the loop runs again.
    clock = new Date(clock.getTime() + 26 * 3_600_000);
    await service.tick({ intervalHours: 24 }, clock);
    await waitFor(() => service.listProposals().length === 2, "the second exploration");
    assert.equal(runs, 2);
  } finally {
    cleanup(fixture);
  }
});

test("tick prunes old exploration worktrees and keeps the newest five", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  try {
    let clock = new Date("2026-04-01T00:00:00.000Z");
    let runs = 0;
    const service = new EvolutionService(fixture.store, {
      repoRoot: fixture.root,
      now: () => clock,
      research: async () => SNIPPETS,
      experiment: async (context) => {
        runs += 1;
        fs.writeFileSync(path.join(context.worktree, "cycle.txt"), `run ${runs}\n`, "utf8");
        return {
          title: `探索 ${runs}`,
          summary: "例行探索。",
          rationale: "验证 worktree 清理。",
          files: ["cycle.txt"],
          risk: "low",
          tests: OK_TESTS,
        } satisfies ProposalDraft;
      },
    });
    for (let index = 0; index < 6; index += 1) {
      const result = await service.runNow("测试");
      assert.equal(result.ok, true, result.error);
      clock = new Date(clock.getTime() + 1_000);
    }
    const worktreesDir = path.join(fixture.storeDir, "evolution", "worktrees");
    assert.equal(fs.readdirSync(worktreesDir).filter((entry) => fs.statSync(path.join(worktreesDir, entry)).isDirectory()).length, 6);

    // Not due yet, so the tick only performs maintenance.
    clock = new Date(clock.getTime() + 60_000);
    await service.tick({ intervalHours: 24 }, clock);
    assert.equal(service.status().worktrees, 5);
    assert.equal(service.listProposals().length, 6, "pruning worktrees must not touch proposals");
  } finally {
    cleanup(fixture);
  }
});

test("runNow refuses to explore without a model and leaves no proposal behind", async (t) => {
  if (!GIT_AVAILABLE) return t.skip("git 不可用");
  const fixture = makeFixture();
  const originalHasApiKey = fixture.store.hasApiKey.bind(fixture.store);
  try {
    // The default (non-injected) loop needs a model; force "not configured"
    // without touching the process environment other test files may read.
    fixture.store.hasApiKey = () => false;
    const service = new EvolutionService(fixture.store, { repoRoot: fixture.root });
    const result = await service.runNow("测试");
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /API Key/);
    assert.equal(service.listProposals().length, 0);
    const status = service.status();
    assert.equal(status.lastRunAt, undefined);
    assert.match(status.lastError ?? "", /API Key/);
    assert.equal(status.explorationsToday, 0);
  } finally {
    fixture.store.hasApiKey = originalHasApiKey;
    cleanup(fixture);
  }
});
