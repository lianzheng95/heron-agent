/**
 * Self-evolution service: the training-free recursive-self-improvement loop.
 *
 * The loop has four stages, all driven by the always-on plugin in
 * `server/plugins/builtin/evolution.ts`:
 *
 *   1. research  — poll the web for new training-free self-improvement methods
 *                  (through the normal tool gateway: web_search / arxiv_search);
 *   2. experiment — one short-lived in-process agent edits a throwaway git
 *                  worktree, runs the type checker and the affected tests;
 *   3. propose   — persist a diff + test evidence, bound to the branch/commit
 *                  that produced it;
 *   4. approve   — the ONLY path that touches the user's working tree. It
 *                  applies the stored diff with `git apply --3way` and reports
 *                  conflicts instead of forcing anything.
 *
 * Safety properties the rest of the app relies on:
 *
 *   - Exploration never mutates the main worktree. The base snapshot is
 *     `git stash create` (a commit of the current dirty tree that changes
 *     nothing) and every experiment happens in
 *     `<store.dir>/evolution/worktrees/<id>` on branch `evolution/<id>`.
 *   - The tick entry point returns immediately; the expensive loop runs in the
 *     background so the control plane keeps its cadence.
 *   - Every child process is spawned with an argv array (no shell string), a
 *     timeout, and its output is trimmed to a log tail.
 *
 * The service is intentionally constructor-injectable (`repoRoot`, `now`,
 * `research`, `experiment`) so tests can exercise the git and state machine
 * without a model or the network.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { nowIso, uid } from "./clock.js";
import type { Store } from "./store.js";

// --------------------------------------------------------------- public types

/** One raw research hit kept for audit and for the experiment prompt. */
export interface ResearchSnippet {
  title: string;
  url: string;
  text: string;
}

/** What a completed experiment hands back to the service. */
export interface ProposalDraft {
  title: string;
  summary: string;
  rationale: string;
  files: string[];
  risk: "low" | "medium" | "high";
  /** Evidence captured inside the worktree (typecheck + node:test). */
  tests?: TestEvidence;
  /** Where the idea came from; defaults to the first research snippet. */
  source?: { title: string; url: string; method: string };
}

export interface TestEvidence {
  ok: boolean;
  typecheck: boolean;
  passed: number;
  failed: number;
  log: string;
}

export interface EvolutionProposal {
  id: string;
  title: string;
  summary: string;
  rationale: string;
  status: "pending" | "approved" | "rejected" | "conflict" | "superseded" | "failed";
  createdAt: string;
  updatedAt: string;
  source: { title: string; url: string; method: string };
  branch: string;
  baseCommit: string;
  commit?: string;
  files: string[];
  diff: string;
  tests: TestEvidence;
  risk: "low" | "medium" | "high";
  conflicts?: string[];
}

export interface RadarPaperItem {
  id: string;
  title: string;
  url: string;
  source: "arxiv" | "huggingface" | "web";
  abstract: string;
  fitScore: number;
  targetModule: string;
  discoveredAt: string;
}

export interface EvolutionBuildStatus {
  running: boolean;
  mode?: "web_server" | "desktop_pack";
  startedAt?: string;
  finishedAt?: string;
  ok?: boolean;
  exitCode?: number | null;
  artifactPath?: string;
  log: string;
}

export interface EvolutionStatus {
  enabled: boolean;
  running: boolean;
  lastRunAt?: string;
  lastError?: string;
  nextRunAt?: string;
  explorationsToday: number;
  pending: number;
  repo: string;
  branch?: string;
  worktrees: number;
  radarCount?: number;
  commitCount?: number;
  build?: EvolutionBuildStatus;
}

/** The isolated workspace handed to an experiment (real or injected). */
export interface ExperimentContext {
  store: Store;
  repoRoot: string;
  /** Throwaway worktree; the only directory an experiment may write to. */
  worktree: string;
  /** Commit the worktree was checked out from (stash snapshot or HEAD). */
  baseCommit: string;
  branch: string;
  snippets: ResearchSnippet[];
  now: Date;
}

/** Injectable seams; `forStore` uses the production defaults. */
export interface EvolutionServiceOptions {
  /** Repository the loop explores; defaults to `process.cwd()`. */
  repoRoot?: string;
  /** Clock override for tests. */
  now?: () => Date;
  /** Research override; defaults to gateway web_search/arxiv_search. */
  research?: (queries: string[]) => Promise<ResearchSnippet[]>;
  /** Experiment override; defaults to the in-process model loop. */
  experiment?: (context: ExperimentContext) => Promise<ProposalDraft | undefined>;
}

export interface EvolutionConfig {
  intervalHours: number;
  maxProposals: number;
  researchQueries: string[];
}

interface EvolutionState {
  lastRunAt?: string;
  lastError?: string;
  explorationsToday: number;
  day?: string;
}

// ----------------------------------------------------------------- constants

const DEFAULT_INTERVAL_HOURS = 24;
const DEFAULT_MAX_PROPOSALS = 10;
const PRECONDITION_BLOCK_MS = 5 * 60_000;
const KEEP_WORKTREES = 5;
const MAX_EXPERIMENT_STEPS = 40;
const MAX_EXPERIMENT_MS = 240_000;
const MAX_STORED_DIFF_CHARS = 400_000;
const MAX_PROPOSAL_FILES = 40;
const LOG_TAIL_CHARS = 4_000;
const GIT_TIMEOUT_MS = 60_000;
const TYPECHECK_TIMEOUT_MS = 60_000;
const BUILD_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 90_000;

const FALLBACK_ARXIV_QUERIES = [
  "self-evolving LLM agents harness memory context",
  "training-free agent self-improvement tool learning",
  "context engineering test-time compute agentic workflow",
];

const SKIP_TREE_ENTRIES = new Set([
  "node_modules",
  "dist",
  "dist-test",
  ".git",
  "data",
  "vendor",
  "coverage",
  ".cache",
  "logs",
  "screenshots",
]);

// ------------------------------------------------------------ pure helpers

/** Default research queries; also the plugin field default. */
export function suggestedQueries(): string[] {
  return [
    "training-free self-improving LLM agents 2026",
    "recursive self-improvement without fine-tuning agent",
    "agent harness prompt optimization self-reflection",
  ];
}

/** Clamp raw plugin config into a usable shape; missing values use defaults. */
export function normalizeEvolutionConfig(raw: Record<string, unknown> | undefined = {}): EvolutionConfig {
  const parsePositive = (value: unknown): number => {
    if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return Number.NaN;
    return Number(value);
  };
  const interval = parsePositive(raw?.intervalHours);
  const maxProposals = parsePositive(raw?.maxProposals);
  const intervalHours = Number.isFinite(interval) ? Math.min(168, Math.max(1, interval)) : DEFAULT_INTERVAL_HOURS;
  const proposalCap = Number.isFinite(maxProposals)
    ? Math.min(50, Math.max(1, maxProposals))
    : DEFAULT_MAX_PROPOSALS;

  const rawQueries = raw?.researchQueries;
  let queries: string[] = [];
  if (Array.isArray(rawQueries)) queries = rawQueries.filter((item): item is string => typeof item === "string");
  else if (typeof rawQueries === "string") queries = rawQueries.split(/\r?\n|,/);
  queries = queries.map((item) => item.trim()).filter(Boolean).slice(0, 6);
  return {
    intervalHours,
    maxProposals: proposalCap,
    researchQueries: queries.length ? queries : suggestedQueries(),
  };
}

/**
 * Count node:test results. Accepts both the TAP summary (`# pass N`) and the
 * spec reporter (`✔` / `✖`). `ok` is false when nothing actually ran.
 */
export function parseTestCounts(output: string): { passed: number; failed: number; ok: boolean } {
  const text = String(output ?? "");
  const int = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const passMatch = text.match(/^\s*[#ℹ]\s*pass\s+(\d+)\s*$/m) ?? text.match(/^\s*[#ℹ]\s*pass\s+(\d+)/m);
  const failMatch = text.match(/^\s*[#ℹ]\s*fail\s+(\d+)\s*$/m) ?? text.match(/^\s*[#ℹ]\s*fail\s+(\d+)/m);

  let passed = int(passMatch?.[1]);
  let failed = int(failMatch?.[1]);
  if (passed === undefined && failed === undefined) {
    const tapOk = text.match(/^ok \d+/gm)?.length ?? 0;
    const tapNotOk = text.match(/^not ok \d+/gm)?.length ?? 0;
    const specOk = text.match(/^✔/gm)?.length ?? 0;
    const specNotOk = text.match(/^✖/gm)?.length ?? 0;
    passed = tapOk + specOk;
    failed = tapNotOk + specNotOk;
  }
  passed = passed ?? 0;
  failed = failed ?? 0;
  return { passed, failed, ok: failed === 0 && passed > 0 };
}

/**
 * A proposal may only touch ordinary, repo-relative source files. Data, build
 * output, dependencies and git internals are off limits — an experiment must
 * never be able to rewrite the user's data or smuggle a binary dependency in.
 */
export function proposalIsSafe(files: string[]): boolean {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((file) => typeof file === "string" && file.length > 0 && !unsafePathReason(file));
}

/** Compact, prompt-sized rendering of research snippets. */
export function summarizeResearch(snippets: ResearchSnippet[], maxChars = 4_000): string {
  if (!Array.isArray(snippets) || snippets.length === 0) return "（本轮没有调研结果）";
  const lines: string[] = [];
  snippets.forEach((snippet, index) => {
    const body = String(snippet.text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 280);
    lines.push(`${index + 1}. ${String(snippet.title ?? "").trim() || "（无标题）"}`);
    lines.push(`   来源：${String(snippet.url ?? "").trim() || "（无链接）"}`);
    if (body) lines.push(`   摘要：${body}`);
  });
  const text = lines.join("\n");
  const cap = Math.max(80, maxChars);
  return text.length > cap ? `${text.slice(0, cap - 18)}\n…（调研摘要已截断）` : text;
}

/** Parse `git apply` stderr into the list of conflicting files. */
export function parseApplyConflicts(stderr: string, files: string[]): string[] {
  const hits = new Set<string>();
  const text = String(stderr ?? "");
  for (const file of files ?? []) {
    if (file && text.includes(file)) hits.add(file);
  }
  for (const match of text.matchAll(/patch failed:\s*([^:\r\n]+?):\d+/g)) {
    const name = match[1]?.trim();
    if (name && (files ?? []).includes(name)) hits.add(name);
  }
  if (hits.size === 0 && files?.length) return [...files];
  return [...hits];
}

const FORBIDDEN_ANY_SEGMENT = new Set(["node_modules", ".git"]);
const FORBIDDEN_TOP_SEGMENTS = new Set(["data", "dist", "dist-test", "vendor", "logs", "screenshots", ".github"]);

function unsafePathReason(file: string): string | undefined {
  if (file.includes("\0")) return "路径包含非法空字节";
  const normalized = file.replaceAll("\\", "/").trim();
  if (!normalized) return "路径为空";
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return "不能使用绝对路径";
  const segments = normalized.split("/").filter((segment) => segment && segment !== ".");
  if (segments.length === 0) return "路径为空";
  if (segments.includes("..")) return "路径不能包含 ..";
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (FORBIDDEN_ANY_SEGMENT.has(lower)) return "不能改动 " + segment;
    if (lower === ".env" || (lower.startsWith(".env.") && lower !== ".env.example")) {
      return "不能改动环境变量文件 " + segment;
    }
  }
  const first = segments[0];
  const firstLower = first.toLowerCase();
  if (FORBIDDEN_TOP_SEGMENTS.has(firstLower) || firstLower.startsWith("data-")) {
    return "不能改动 " + first;
  }
  return undefined;
}

function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatLocal(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${localDay(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function tail(value: string | undefined, max = LOG_TAIL_CHARS): string {
  const text = String(value ?? "").replace(/\r\n/g, "\n").trim();
  return text.length > max ? text.slice(-max) : text;
}

function clampText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, max);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ------------------------------------------------------------- json storage

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function readJson<T>(file: string): T | undefined {
  try {
    if (!fs.existsSync(file)) return undefined;
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------ git plumbing

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number;
}

/** Run git with an argv array; never a shell string. Output is kept raw. */
function runGit(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): GitResult {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      // Capture stderr instead of letting git write over the app's console.
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "", status: 0 };
  } catch (error) {
    const failure = error as { stdout?: string | Buffer; stderr?: string | Buffer; status?: number | null };
    const status = typeof failure.status === "number" ? failure.status : 1;
    return {
      ok: false,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? errorMessage(error)),
      status,
    };
  }
}

function gitText(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): string {
  const result = runGit(cwd, args, timeoutMs);
  return result.ok ? result.stdout.trim() : "";
}

export interface GitRepositoryInfo {
  ok: boolean;
  root?: string;
  message: string;
  detail?: Record<string, unknown>;
}

/** Check `git` exists and `candidate` lives inside a repository. */
export function checkGitRepository(candidate: string): GitRepositoryInfo {
  const cwd = path.resolve(candidate);
  const version = runGit(cwd, ["--version"]);
  if (!version.ok) {
    return { ok: false, message: "自进化需要 git：本机没有找到 git 命令。" };
  }
  const top = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    return { ok: false, message: "自进化需要 git 仓库：当前目录不在任何 git 仓库里。" };
  }
  const root = path.resolve(top.stdout.trim());
  return {
    ok: true,
    root,
    message: `git 可用，仓库根目录：${root}`,
    detail: { git: version.stdout.trim() },
  };
}

/**
 * Snapshot the current dirty tree WITHOUT changing it: `git stash create`
 * returns a commit object for the working tree, or nothing when it is clean.
 */
function snapshotBase(repoRoot: string): string | undefined {
  const stash = runGit(repoRoot, ["stash", "create"]);
  const sha = stash.ok ? stash.stdout.trim() : "";
  if (sha) return sha;
  const head = runGit(repoRoot, ["rev-parse", "HEAD"]);
  const headSha = head.ok ? head.stdout.trim() : "";
  return headSha || undefined;
}

function addWorktree(repoRoot: string, branch: string, worktreePath: string, baseCommit: string): GitResult {
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  return runGit(repoRoot, ["worktree", "add", "-q", "-b", branch, worktreePath, baseCommit]);
}

function headCommit(cwd: string): string | undefined {
  const head = gitText(cwd, ["rev-parse", "HEAD"]);
  return head || undefined;
}

/**
 * Stage and commit everything in the experiment worktree. A temp identity is
 * used as a fallback because a fresh worktree inherits the user's git config,
 * which may not have user.name/user.email set yet.
 */
function commitWorktree(worktree: string, message: string): { ok: boolean; sha?: string; error?: string } {
  const add = runGit(worktree, ["add", "-A"]);
  if (!add.ok) return { ok: false, error: tail(add.stderr) || "git add 失败" };
  const status = runGit(worktree, ["status", "--porcelain"]);
  if (status.ok && !status.stdout.trim()) {
    const sha = headCommit(worktree);
    return sha ? { ok: true, sha } : { ok: false, error: "worktree 没有 HEAD" };
  }
  let commit = runGit(worktree, ["commit", "-q", "-m", message]);
  if (!commit.ok) {
    commit = runGit(worktree, [
      "-c",
      "user.name=Heron Evolution",
      "-c",
      "user.email=evolution@heron.local",
      "commit",
      "-q",
      "-m",
      message,
    ]);
  }
  if (!commit.ok) return { ok: false, error: tail(commit.stderr) || tail(commit.stdout) || "git commit 失败" };
  const sha = headCommit(worktree);
  return sha ? { ok: true, sha } : { ok: false, error: "提交后找不到 HEAD" };
}

function changedFiles(repoRoot: string, baseCommit: string, commit: string): string[] {
  const result = runGit(repoRoot, ["-c", "core.quotepath=false", "diff", "--name-only", baseCommit, commit]);
  if (!result.ok) return [];
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function produceDiff(repoRoot: string, baseCommit: string, commit: string, files: string[]): string {
  if (!files.length) return "";
  const result = runGit(repoRoot, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-color",
    "--no-ext-diff",
    baseCommit,
    commit,
    "--",
    ...files,
  ]);
  return result.ok ? result.stdout : "";
}

/** Remove a junction/symlink without ever following it into node_modules. */
function detachNodeModules(worktree: string): void {
  const link = path.join(worktree, "node_modules");
  try {
    const stat = fs.lstatSync(link);
    if (stat.isSymbolicLink()) fs.unlinkSync(link);
  } catch {
    // absent, or a real directory the experiment created — leave it to git
  }
}

function removeWorktree(repoRoot: string, worktreePath: string): void {
  detachNodeModules(worktreePath);
  const removed = runGit(repoRoot, ["worktree", "remove", "--force", worktreePath]);
  if (!removed.ok) {
    fs.rmSync(worktreePath, { recursive: true, force: true });
    runGit(repoRoot, ["worktree", "prune"]);
  }
}

function countWorktreeDirs(dir: string): number {
  try {
    if (!fs.existsSync(dir)) return 0;
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .length;
  } catch {
    return 0;
  }
}

// -------------------------------------------------------- worktree commands

interface CommandResult {
  ok: boolean;
  output: string;
  timedOut: boolean;
}

function runCommand(command: string, args: string[], cwd: string, timeoutMs: number): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: process.env },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ""}${stderr ?? ""}`;
        if (!error) {
          resolve({ ok: true, output, timedOut: false });
          return;
        }
        const failure = error as NodeJS.ErrnoException & { killed?: boolean };
        resolve({
          ok: false,
          output: output || errorMessage(error),
          timedOut: Boolean(failure.killed),
        });
      },
    );
  });
}

/** Combine typecheck, test build, and node --test exit/failure status without false passes. */
export function evaluateWorktreeTestOutcome(input: {
  typecheck: boolean;
  buildOk: boolean;
  testCommandOk: boolean;
  failed: number;
}): boolean {
  return Boolean(input.typecheck && input.buildOk && input.testCommandOk && input.failed === 0);
}

/** Extract repo-relative target paths referenced in unified diff headers (`---`/`+++`/`diff --git`). */
export function diffTargetPaths(diff: string): string[] {
  const paths = new Set<string>();
  for (const line of String(diff ?? "").split(/\r?\n/)) {
    const header = /^(?:---|\+\+\+)\s+(?:a\/|b\/)?(.+)$/.exec(line);
    if (header) {
      const raw = header[1].split("\t")[0].trim().replace(/^"(.*)"$/, "$1");
      if (raw && raw !== "/dev/null") paths.add(raw);
      continue;
    }
    const gitDiff = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitDiff) {
      for (const candidate of [gitDiff[1], gitDiff[2]]) {
        const clean = candidate.trim().replace(/^"(.*)"$/, "$1");
        if (clean) paths.add(clean);
      }
    }
  }
  return [...paths];
}

/** Link the repo's installed dependencies into the worktree (gitignored). */
function ensureNodeModules(worktree: string, repoRoot: string): string | undefined {
  const target = path.join(repoRoot, "node_modules");
  if (!fs.existsSync(target)) {
    return "主仓库没有 node_modules：先安装依赖才能运行类型检查和测试。";
  }
  // Never link dependencies into a repo that does not ignore them: `git add -A`
  // would otherwise commit thousands of dependency files into the proposal.
  const ignored = runGit(repoRoot, ["check-ignore", "-q", "node_modules"]);
  if (!ignored.ok) {
    return "仓库没有在 .gitignore 里忽略 node_modules：为避免把依赖提交进提案，跳过测试依赖链接。";
  }
  const link = path.join(worktree, "node_modules");
  try {
    if (fs.existsSync(link)) return undefined;
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    return undefined;
  } catch (error) {
    return `无法把 node_modules 链接进 worktree：${errorMessage(error)}`;
  }
}

/**
 * Run the type checker and the changed test files inside the worktree.
 * `changedFiles` are repo-relative paths (git output); `targets` are extra
 * test files the experiment asked for by path.
 */
async function runWorktreeTests(
  worktree: string,
  repoRoot: string,
  changedFilesList: string[],
  targets: string[] = [],
): Promise<TestEvidence> {
  const log: string[] = [];
  const linkProblem = ensureNodeModules(worktree, repoRoot);
  if (linkProblem) log.push(linkProblem);

  const tsc = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  if (!fs.existsSync(tsc)) {
    log.push("主仓库没有 typescript：无法做类型检查。");
    return { ok: false, typecheck: false, passed: 0, failed: 0, log: tail(log.join("\n")) };
  }

  let typecheck = true;
  for (const config of ["tsconfig.server.json", "tsconfig.json"]) {
    const configPath = path.join(worktree, config);
    if (!fs.existsSync(configPath)) {
      typecheck = false;
      log.push(`缺少 ${config}，无法类型检查。`);
      continue;
    }
    const result = await runCommand(process.execPath, [tsc, "--noEmit", "-p", configPath], worktree, TYPECHECK_TIMEOUT_MS);
    log.push(`$ tsc --noEmit -p ${config}: ${result.ok ? "通过" : result.timedOut ? "超时" : "失败"}`);
    if (!result.ok) {
      typecheck = false;
      log.push(tail(result.output));
    }
  }

  let buildOk = true;
  const testConfig = path.join(worktree, "tsconfig.test.json");
  if (fs.existsSync(testConfig)) {
    const build = await runCommand(process.execPath, [tsc, "-p", testConfig], worktree, BUILD_TIMEOUT_MS);
    buildOk = build.ok;
    log.push(`$ tsc -p tsconfig.test.json: ${build.ok ? "通过" : build.timedOut ? "超时" : "失败"}`);
    if (!build.ok) log.push(tail(build.output));
  } else {
    // The published tree ships without the private QA suite; verification then
    // relies on typecheck instead of failing every proposal.
    log.push("未包含 tsconfig.test.json（发行树不含测试套件），跳过测试编译。");
  }

  const testFiles = [
    ...new Set(
      [...changedFilesList, ...targets]
        .filter((file) => typeof file === "string" && !unsafePathReason(file))
        .filter((file) => /(^|\/)tests\/.*\.test\.ts$/.test(file))
        .map((file) => file.replaceAll("\\", "/")),
    ),
  ];

  let passed = 0;
  let failed = 0;
  let testCommandOk = true;
  if (!buildOk) {
    log.push("测试编译失败，未运行 node --test。");
  } else if (testFiles.length === 0) {
    log.push("没有改动 tests/ 下的测试文件，未运行 node --test。");
  } else {
    const compiled = testFiles
      .map((file) => path.join(worktree, "dist-test", file.replace(/\.ts$/, ".js")))
      .filter((file) => fs.existsSync(file));
    if (compiled.length === 0) {
      log.push("没有找到编译后的测试文件。");
    } else {
      const result = await runCommand(process.execPath, ["--test", ...compiled], worktree, TEST_TIMEOUT_MS);
      const counts = parseTestCounts(result.output);
      passed = counts.passed;
      failed = counts.failed;
      if (!result.ok || result.timedOut) testCommandOk = false;
      log.push(
        `$ node --test（${compiled.length} 个测试文件）：${result.ok ? "通过" : result.timedOut ? "超时" : "失败"}（通过 ${passed}，失败 ${failed}）`,
      );
      if (!result.ok || failed > 0) log.push(tail(result.output));
    }
  }

  return {
    ok: evaluateWorktreeTestOutcome({ typecheck, buildOk, testCommandOk, failed }),
    typecheck,
    passed,
    failed,
    log: tail(log.join("\n")),
  };
}

// ------------------------------------------------------- read-only repo tools

interface ResolvedPath {
  abs?: string;
  error?: string;
}

export function resolveInside(root: string, relative: string): ResolvedPath {
  const raw = String(relative ?? "").replaceAll("\\", "/").trim();
  if (!raw || raw === ".") return { abs: root };
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) return { error: "只接受仓库内的相对路径" };
  const segments = raw.split("/").filter((segment) => segment && segment !== ".");
  if (segments.includes("..")) return { error: "路径不能包含 .." };
  if (segments.length === 0) return { abs: root };
  if (segments.some((segment) => segment === "node_modules" || segment === ".git")) {
    return { error: "不允许访问 node_modules / .git" };
  }
  if (segments.some((segment) => segment === ".env" || (segment.startsWith(".env.") && segment !== ".env.example"))) {
    return { error: "不允许访问 .env 敏感配置文件" };
  }
  const abs = path.resolve(root, segments.join("/"));
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { error: "路径必须位于仓库内" };
  return { abs };
}

function isProbablyBinary(buffer: Buffer): boolean {
  const probe = buffer.subarray(0, 8_000);
  return probe.includes(0);
}

function listRepoTree(root: string, relative = ".", depth = 2, limit = 300): string {
  const resolved = resolveInside(root, relative);
  if (!resolved.abs) return `无法列出：${resolved.error ?? "路径无效"}`;
  const out: string[] = [];
  const walk = (dir: string, rel: string, level: number): void => {
    if (out.length >= limit || level > depth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => {
      if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    for (const entry of entries) {
      if (SKIP_TREE_ENTRIES.has(entry.name)) continue;
      const childRel = rel === "." ? entry.name : `${rel}/${entry.name}`;
      // Hidden files are noise for a repo map except the two config files.
      if (entry.name.startsWith(".") && entry.name !== ".gitignore" && entry.name !== ".env.example") {
        if (entry.isDirectory()) continue;
      }
      out.push(entry.isDirectory() ? `${childRel}/` : childRel);
      if (out.length >= limit) return;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), childRel, level + 1);
      if (out.length >= limit) return;
    }
  };
  walk(resolved.abs, relative === "." ? "." : relative.replaceAll("\\", "/"), 1);
  const text = out.join("\n");
  return `${text}${out.length >= limit ? "\n…（目录树已截断）" : ""}`;
}

function collectTextFiles(root: string, limit = 2_500): string[] {
  const files: string[] = [];
  const walk = (dir: string, rel: string, level: number): void => {
    if (files.length >= limit || level > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= limit) return;
      if (SKIP_TREE_ENTRIES.has(entry.name) || entry.name === ".git") continue;
      const childRel = rel === "." ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), childRel, level + 1);
      } else if (/\.(ts|tsx|js|mjs|cjs|json|md|txt|yml|yaml|css|html)$/i.test(entry.name)) {
        files.push(childRel);
      }
    }
  };
  walk(root, ".", 1);
  return files;
}

function grepRepo(root: string, pattern: string, relative = ".", limit = 100): string {
  const raw = String(pattern ?? "").trim();
  if (!raw) return "缺少 pattern";
  const resolved = resolveInside(root, relative);
  if (!resolved.abs) return `无法搜索：${resolved.error ?? "路径无效"}`;
  let matcher: (line: string) => boolean;
  try {
    const regex = new RegExp(raw, "i");
    matcher = (line) => regex.test(line);
  } catch {
    const needle = raw.toLowerCase();
    matcher = (line) => line.toLowerCase().includes(needle);
  }
  const matches: string[] = [];
  const searchFile = (abs: string, label: string): void => {
    if (matches.length >= limit) return;
    let content: string;
    try {
      const buffer = fs.readFileSync(abs);
      if (isProbablyBinary(buffer)) return;
      content = buffer.toString("utf8");
    } catch {
      return;
    }
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length && matches.length < limit; index += 1) {
      if (matcher(lines[index])) {
        const shown = lines[index].length > 300 ? `${lines[index].slice(0, 300)}…` : lines[index];
        matches.push(`${label}:${index + 1}: ${shown.trim()}`);
      }
    }
  };

  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(resolved.abs);
  } catch {
    return "路径不存在";
  }
  if (stat.isFile()) {
    const label = path.relative(root, resolved.abs).replaceAll("\\", "/");
    searchFile(resolved.abs, label);
  } else {
    for (const file of collectTextFiles(resolved.abs)) {
      if (matches.length >= limit) break;
      searchFile(path.join(resolved.abs, file), file);
    }
  }
  return matches.length ? matches.join("\n") : "没有匹配结果";
}

function readRepoFile(
  root: string,
  relative: string,
  maxChars = 14_000,
  startLine?: number,
  endLine?: number,
): string {
  const resolved = resolveInside(root, relative);
  if (!resolved.abs) return `无法读取：${resolved.error ?? "路径无效"}`;
  try {
    const stat = fs.statSync(resolved.abs);
    if (stat.isDirectory()) return "这是一个目录；请用 repo_list 查看内容。";
    const buffer = fs.readFileSync(resolved.abs);
    if (isProbablyBinary(buffer)) return "这是二进制文件，不能读取。";
    const text = buffer.toString("utf8");
    const cap = Math.min(40_000, Math.max(1_000, Number(maxChars) || 14_000));
    if (startLine !== undefined || endLine !== undefined) {
      const lines = text.split(/\r?\n/);
      const from = Math.max(1, Math.trunc(Number(startLine) || 1));
      const to = Math.min(lines.length, Math.max(from, Math.trunc(Number(endLine) || from + 220)));
      const sliced = lines
        .slice(from - 1, to)
        .map((line, idx) => `${from + idx}: ${line}`)
        .join("\n");
      const header = `文件 ${relative}（共 ${lines.length} 行，当前显示第 ${from}-${to} 行）：\n`;
      return sliced.length > cap ? `${header}${sliced.slice(0, cap)}\n…（已截断）` : `${header}${sliced}`;
    }
    return text.length > cap ? `${text.slice(0, cap)}\n…（已截断，可传 startLine/endLine 分段读取）` : text;
  } catch (error) {
    return `无法读取：${errorMessage(error)}`;
  }
}

function editRepoFile(
  root: string,
  relative: string,
  target: string,
  replacement: string,
): { ok: boolean; text: string } {
  const resolved = resolveInside(root, relative);
  if (!resolved.abs) return { ok: false, text: `无法编辑：${resolved.error ?? "路径无效"}` };
  if (!target) return { ok: false, text: "无法编辑：target 不能为空。" };
  try {
    if (!fs.existsSync(resolved.abs)) return { ok: false, text: `文件不存在：${relative}（新建文件请用 repo_write）` };
    const raw = fs.readFileSync(resolved.abs, "utf8");
    const normalizedRaw = raw.replace(/\r\n/g, "\n");
    const normalizedTarget = target.replace(/\r\n/g, "\n");
    const normalizedReplacement = replacement.replace(/\r\n/g, "\n");
    const idx = normalizedRaw.indexOf(normalizedTarget);
    if (idx === -1) {
      return {
        ok: false,
        text: `未能在 ${relative} 中精确匹配到 target 片段。请先用 repo_read 读取最新内容确认缩进与上下文。`,
      };
    }
    const secondIdx = normalizedRaw.indexOf(normalizedTarget, idx + normalizedTarget.length);
    if (secondIdx !== -1) {
      return {
        ok: false,
        text: `target 在 ${relative} 中出现了多次，请补充前后几行上下文使其唯一后再替换。`,
      };
    }
    const next =
      normalizedRaw.slice(0, idx) +
      normalizedReplacement +
      normalizedRaw.slice(idx + normalizedTarget.length);
    if (next.length > 250_000) return { ok: false, text: "替换后文件超过 250000 字符上限。" };
    fs.writeFileSync(resolved.abs, next, "utf8");
    return { ok: true, text: `已精准修改 ${relative}（替换 ${normalizedTarget.length} -> ${normalizedReplacement.length} 字符）。` };
  } catch (error) {
    return { ok: false, text: `编辑失败：${errorMessage(error)}` };
  }
}

function writeRepoFile(root: string, relative: string, content: string): { ok: boolean; text: string } {
  const resolved = resolveInside(root, relative);
  if (!resolved.abs) return { ok: false, text: `无法写入：${resolved.error ?? "路径无效"}` };
  const body = String(content ?? "");
  if (body.length > 200_000) return { ok: false, text: "文件内容超过 200000 字符上限。" };
  try {
    fs.mkdirSync(path.dirname(resolved.abs), { recursive: true });
    fs.writeFileSync(resolved.abs, body, "utf8");
    return { ok: true, text: `已写入 ${relative}（${body.length} 字符）。` };
  } catch (error) {
    return { ok: false, text: `写入失败：${errorMessage(error)}` };
  }
}

// --------------------------------------------------------- research (default)

function textOf(result: { content: Array<{ type: "text"; text: string }> }): string {
  return (result.content ?? []).map((block) => block.text).join("\n");
}

function parseSnippets(text: string, max = 6): ResearchSnippet[] {
  const blocks = String(text ?? "")
    .split(/\n\s*---\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const snippets: ResearchSnippet[] = [];
  for (const block of blocks.slice(0, max)) {
    const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    const urlLineIndex = lines.findIndex((line) => /^https?:\/\//i.test(line));
    const title = lines[0] ?? "";
    const url = urlLineIndex >= 0 ? lines[urlLineIndex] : "";
    const bodyLines = lines.filter((_line, index) => index !== 0 && index !== urlLineIndex);
    const snippet: ResearchSnippet = {
      title: title.replace(/^（.*?）\s*/, "").slice(0, 300),
      url: url.slice(0, 500),
      text: bodyLines.join(" ").replace(/\s+/g, " ").trim().slice(0, 600),
    };
    if (snippet.title || snippet.url) snippets.push(snippet);
  }
  return snippets;
}

function dedupeSnippets(snippets: ResearchSnippet[], max = 12): ResearchSnippet[] {
  const seen = new Set<string>();
  const out: ResearchSnippet[] = [];
  for (const snippet of snippets) {
    const key = (snippet.url || snippet.title).toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(snippet);
    if (out.length >= max) break;
  }
  return out;
}

interface ResearchOutcome {
  snippets: ResearchSnippet[];
  errors: string[];
  queries: string[];
  fallback: boolean;
}

function scoreArchitecturalFit(title: string, text: string): { score: number; targetModule: string } {
  const hay = `${title} ${text}`.toLowerCase();
  let score = 45;
  let targetModule = "server/core.ts · Worker 推理与执行策略";
  if (/memory|episodic|semantic|consolidation|retrieval|forgetting|profile/.test(hay)) {
    score += 26;
    targetModule = "server/memory-rsi.ts · 四层记忆巩固与检索";
  } else if (/context|compression|sliding window|token budget|prompt|kv|summary/.test(hay)) {
    score += 24;
    targetModule = "server/pi.ts · 多轮上下文压缩与编排";
  } else if (/tool|reflection|retry|error recovery|self-healing|planning/.test(hay)) {
    score += 23;
    targetModule = "server/gateway.ts / server/task-worker.ts · 工具自愈与调度";
  } else if (/self-evol|self-improv|agentic|harness|workflow|benchmark/.test(hay)) {
    score += 25;
    targetModule = "server/runtime.ts / server/evolution.ts · 双平面架构与自进化";
  }
  if (/training-free|inference-time|test-time|in-context|prompt/.test(hay)) score += 14;
  if (/fine-tun|rlhf|grpo|lora|gradient|pretrain/.test(hay) && !/training-free/.test(hay)) score -= 18;
  return { score: Math.max(10, Math.min(99, score)), targetModule };
}

async function fetchHuggingFaceDailyPapers(limit = 8): Promise<ResearchSnippet[]> {
  try {
    const { fetchWithSafeRedirects, readBoundedResponseText } = await import("./plugins/http-kit.js");
    const { response } = await fetchWithSafeRedirects("https://huggingface.co/api/daily_papers?limit=15", {
      timeoutMs: 12_000,
      providerLabel: "HuggingFace Daily Papers",
    });
    if (!response.ok) return [];
    const { text } = await readBoundedResponseText(response, 1_500_000);
    const items = JSON.parse(text) as Array<{
      paper?: { id?: string; title?: string; summary?: string };
    }>;
    const out: ResearchSnippet[] = [];
    for (const entry of items) {
      const id = entry.paper?.id?.trim();
      const title = entry.paper?.title?.replace(/\s+/g, " ").trim();
      const summary = entry.paper?.summary?.replace(/\s+/g, " ").trim() ?? "";
      if (!title) continue;
      if (!/agent|memory|context|tool|reason|prompt|self-|evol|plan|retriev|llm/i.test(`${title} ${summary}`)) {
        continue;
      }
      out.push({
        title: `[HF Daily] ${title}`.slice(0, 300),
        url: id ? `https://arxiv.org/abs/${id}` : "https://huggingface.co/papers",
        text: summary.slice(0, 600),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function collectResearch(
  store: Store,
  queries: string[],
  seenUrls?: Set<string>,
): Promise<ResearchOutcome & { radarItems: RadarPaperItem[] }> {
  const { executeTool } = await import("./gateway.js");
  const context = { allowedTools: ["web_search", "arxiv_search"] };
  const errors: string[] = [];
  const rawTagged: Array<{ snippet: ResearchSnippet; sourceKind: "arxiv" | "huggingface" | "web" }> = [];

  const withRaceTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  // Run 2 focused arXiv queries + Hugging Face Daily Papers + optional web_search concurrently
  // with a 10s per-source ceiling so radar refresh finishes in ~3–8s without hitting arXiv 429.
  const arxivQueries = [...new Set([...FALLBACK_ARXIV_QUERIES.slice(0, 1), ...queries.slice(0, 1)])].slice(0, 2);
  const tasks: Array<Promise<void>> = [
    ...arxivQueries.map(async (query) => {
      try {
        const result = await withRaceTimeout(
          executeTool(store, context, "arxiv_search", { query, limit: 6 }),
          10_000,
          { content: [{ type: "text" as const, text: "arXiv timeout" }], isError: true },
        );
        if (!result.isError) {
          for (const s of parseSnippets(textOf(result))) {
            rawTagged.push({ snippet: s, sourceKind: "arxiv" });
          }
        } else {
          errors.push(`arxiv_search「${query}」：${tail(textOf(result), 200)}`);
        }
      } catch (error) {
        errors.push(`arxiv_search「${query}」失败：${errorMessage(error)}`);
      }
    }),
    (async () => {
      const hfSnippets = await withRaceTimeout(fetchHuggingFaceDailyPapers(8), 8_000, []);
      for (const s of hfSnippets) {
        rawTagged.push({ snippet: s, sourceKind: "huggingface" });
      }
    })(),
    ...queries.slice(0, 2).map(async (query) => {
      try {
        const result = await withRaceTimeout(
          executeTool(store, context, "web_search", { query, limit: 4 }),
          8_000,
          { content: [{ type: "text" as const, text: "" }], isError: true },
        );
        if (!result.isError) {
          for (const s of parseSnippets(textOf(result))) {
            rawTagged.push({ snippet: s, sourceKind: "web" });
          }
        }
      } catch {
        // optional when Tavily/Brave key is unconfigured
      }
    }),
  ];
  await Promise.allSettled(tasks);

  const nowAt = nowIso();
  const radarItems: RadarPaperItem[] = [];
  const unseenScored: Array<{ snippet: ResearchSnippet; fitScore: number }> = [];
  const localSeen = new Set<string>();

  for (const { snippet, sourceKind } of rawTagged) {
    const key = (snippet.url || snippet.title).toLowerCase().trim();
    if (!key || localSeen.has(key)) continue;
    localSeen.add(key);
    const { score, targetModule } = scoreArchitecturalFit(snippet.title, snippet.text);
    radarItems.push({
      id: uid("rad"),
      title: snippet.title,
      url: snippet.url,
      source: sourceKind,
      abstract: snippet.text,
      fitScore: score,
      targetModule,
      discoveredAt: nowAt,
    });
    if (!seenUrls?.has(key)) {
      unseenScored.push({
        snippet: {
          ...snippet,
          text: `[架构契合度 ${score}/100 · 推荐落点: ${targetModule}] ${snippet.text}`,
        },
        fitScore: score,
      });
    }
  }

  // Sort unseen candidates by architectural fit score descending; if all were seen, reuse top radar items
  unseenScored.sort((a, b) => b.fitScore - a.fitScore);
  const chosenSnippets =
    unseenScored.length > 0
      ? unseenScored.slice(0, 10).map((x) => x.snippet)
      : radarItems
          .sort((a, b) => b.fitScore - a.fitScore)
          .slice(0, 8)
          .map((r) => ({
            title: r.title,
            url: r.url,
            text: `[架构契合度 ${r.fitScore}/100 · 推荐落点: ${r.targetModule}] ${r.abstract}`,
          }));

  return {
    snippets: dedupeSnippets(chosenSnippets, 10),
    radarItems: radarItems.sort((a, b) => b.fitScore - a.fitScore).slice(0, 24),
    errors,
    queries: [...queries, ...FALLBACK_ARXIV_QUERIES],
    fallback: false,
  };
}

// ------------------------------------------------------- experiment (default)

function tool(
  name: string,
  label: string,
  description: string,
  parameters: object,
  execute: AgentTool<any>["execute"],
): AgentTool<any> {
  return { name, label, description, parameters, execute };
}

function experimentText(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text }],
    details: {},
    isError,
  };
}

const EXPERIMENT_SYSTEM_PROMPT = [
  "你是 Heron（本机常驻个人助理）的自进化实验员。",
  "你的任务：基于给出的调研材料，判断有没有一种 training-free 的自我改进方法能真正改善这个 harness，并在隔离的 git worktree 里实现、测试、提交提案。",
  "",
  "硬性规则：",
  "- 只做 training-free 改动：不训练、不微调模型，不新增 npm 依赖。",
  "- 只能读写这个 worktree 里的文件；不要碰主仓库，不要 push，不要改 data/、node_modules/、.git/。",
  "- 改动必须小、可验证：优先改提示词、任务分派、记忆、worker 上下文、调度、评测。",
  "- 如果仓库包含 tests/，必须为改动新增或更新 node:test 测试并调用 run_tests 验证；发行树不含测试时，至少让类型检查通过。",
  "- 最后调用 propose_change 提交提案（它会再跑一次类型检查和测试并提交）；没有可信改动就直接结束。",
  "- title/summary/rationale 用中文，面向用户，简洁；不要夸大，说明为什么这个改动值得。",
].join("\n");

const HARNESS_FACTS = [
  "- 控制面常驻、任务面短命：每个 Task Item 起一个独立 worker 进程（server/runtime.ts 领取任务，server/task-worker.ts 执行后退出）。",
  "- 提示词集中：worker 提示在 server/core.ts，chat 提示在 server/pi.ts。",
  "- Monitor.intent 决定输出标准；长期记忆在 USER.md / server/memory.ts。",
  "- 插件系统在 server/plugins（types / registry / service），每个插件有独立的 manifest、配置字段、工具和提示片段。",
  "- 测试用 node:test，位于 tests/*.test.ts（若仓库包含）；类型检查用 tsconfig.server.json 与 tsconfig.json。",
  "- 自进化服务本身在 server/evolution.ts，插件清单在 server/plugins/builtin/evolution.ts。",
].join("\n");

function architectureSummary(worktree: string): string {
  const file = path.join(worktree, "docs", "architecture.md");
  try {
    const text = fs.readFileSync(file, "utf8");
    if (text.length <= 2_400) return text.trim();
    return `${text.slice(0, 2_400).trim()}\n…（架构文档已截断，细节用 repo_read 读 docs/architecture.md）`;
  } catch {
    return "（没有 docs/architecture.md）";
  }
}

function experimentPrompt(input: { worktree: string; snippets: ResearchSnippet[]; now: Date }): string {
  return [
    `今天是 ${formatLocal(input.now)}。`,
    "",
    "=== 调研材料（来自公开网络，可能不完整） ===",
    summarizeResearch(input.snippets, 3_800),
    "",
    "=== 隔离 worktree 的顶层结构 ===",
    listRepoTree(input.worktree, ".", 2, 220),
    "",
    "=== docs/architecture.md（摘要） ===",
    architectureSummary(input.worktree),
    "",
    "=== Harness 事实 ===",
    HARNESS_FACTS,
    "",
    "=== 下一步 ===",
    "1. 先用 repo_list / repo_grep / repo_read 找到最值得改的位置。",
    "2. 选一个最小、可测试的改动实现它，并补测试。",
    "3. 调用 run_tests，确认类型检查和测试全部通过。",
    "4. 调用 propose_change 提交提案；没有可信改动就结束。",
  ].join("\n");
}

interface ExperimentToolContext {
  store: Store;
  worktree: string;
  repoRoot: string;
  onProposal: (draft: ProposalDraft) => void;
}

function experimentTools(context: ExperimentToolContext): AgentTool<any>[] {
  const { worktree, repoRoot } = context;
  return [
    tool(
      "repo_list",
      "List repo files",
      "List the file tree inside the isolated worktree (depth-limited; dependencies, build output and data are skipped).",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative directory, default '.'" },
          depth: { type: "number", description: "Depth limit, default 2, max 4" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const depth = Math.max(1, Math.min(4, Number(params?.depth) || 2));
        return experimentText(listRepoTree(worktree, String(params?.path ?? "."), depth, 300));
      },
    ),
    tool(
      "repo_read",
      "Read a repo file",
      "Read a UTF-8 text file from the isolated worktree. Supports optional startLine/endLine for large files.",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path" },
          startLine: { type: "number", description: "Optional 1-based start line" },
          endLine: { type: "number", description: "Optional 1-based inclusive end line" },
          maxChars: { type: "number", description: "Max characters, default 14000" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const result = readRepoFile(
          worktree,
          String(params?.path ?? ""),
          Number(params?.maxChars) || 14_000,
          params?.startLine !== undefined ? Number(params.startLine) : undefined,
          params?.endLine !== undefined ? Number(params.endLine) : undefined,
        );
        return experimentText(result, result.startsWith("无法") || result.startsWith("这是"));
      },
    ),
    tool(
      "repo_edit",
      "Surgically edit a repo file",
      "Replace one exact unique code block (`target` -> `replacement`) inside an existing file in the isolated worktree. Strongly preferred over repo_write for modifying existing files.",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path" },
          target: { type: "string", description: "Exact existing snippet to replace (include 2-4 surrounding lines for uniqueness)" },
          replacement: { type: "string", description: "Complete drop-in replacement snippet" },
        },
        required: ["path", "target", "replacement"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const relative = String(params?.path ?? "");
        const unsafe = unsafePathReason(relative);
        if (unsafe) return experimentText(`不能改这个路径：${unsafe}`, true);
        const result = editRepoFile(
          worktree,
          relative,
          String(params?.target ?? ""),
          String(params?.replacement ?? ""),
        );
        return experimentText(result.text, !result.ok);
      },
    ),
    tool(
      "repo_grep",
      "Search repo text",
      "Search text files inside the worktree. Uses a case-insensitive regex when valid, plain substring otherwise. At most 100 matching lines.",
      {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Substring or regular expression" },
          path: { type: "string", description: "Relative directory or file, default '.'" },
        },
        required: ["pattern"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const pattern = String(params?.pattern ?? "");
        if (!pattern.trim()) return experimentText("缺少 pattern", true);
        return experimentText(grepRepo(worktree, pattern, String(params?.path ?? "."), 100));
      },
    ),
    tool(
      "repo_write",
      "Write a repo file",
      "Write a UTF-8 text file inside the isolated worktree (creates directories). Only source/config/docs/test files are allowed.",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path" },
          content: { type: "string", description: "Full file content" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const relative = String(params?.path ?? "");
        const unsafe = unsafePathReason(relative);
        if (unsafe) return experimentText(`不能写这个路径：${unsafe}`, true);
        const result = writeRepoFile(worktree, relative, String(params?.content ?? ""));
        return experimentText(result.text, !result.ok);
      },
    ),
    tool(
      "run_tests",
      "Run typecheck and tests",
      "Run the TypeScript type check (tsconfig.server.json + tsconfig.json), compile the test project, then run node --test for changed tests (plus optional extra test paths).",
      {
        type: "object",
        properties: {
          scripts: {
            type: "array",
            items: { type: "string" },
            description: "Optional extra test file paths (repo-relative, e.g. tests/evolution.test.ts)",
          },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const targets = Array.isArray(params?.scripts) ? params.scripts.map(String) : [];
        const changed = changedFilesInWorktree(worktree);
        const evidence = await runWorktreeTests(worktree, repoRoot, changed, targets);
        const summary = [
          `类型检查：${evidence.typecheck ? "通过" : "失败"}`,
          `测试：通过 ${evidence.passed}，失败 ${evidence.failed}`,
          `整体：${evidence.ok ? "通过" : "未通过"}`,
          "",
          "日志尾部：",
          evidence.log,
        ].join("\n");
        return experimentText(summary, !evidence.ok);
      },
    ),
    tool(
      "propose_change",
      "Submit the proposal",
      "Validate the worktree, run the type check and tests once more, commit the change and submit the proposal. This ends the experiment.",
      {
        type: "object",
        properties: {
          title: { type: "string", description: "Short Chinese title" },
          summary: { type: "string", description: "What changed, in Chinese" },
          rationale: { type: "string", description: "Why it helps, backed by the research, in Chinese" },
          files: { type: "array", items: { type: "string" }, description: "Files you changed (informational)" },
          risk: { type: "string", enum: ["low", "medium", "high"] },
          method: { type: "string", description: "Research method name, optional" },
          sourceTitle: { type: "string", description: "Research source title, optional" },
          sourceUrl: { type: "string", description: "Research source link, optional" },
        },
        required: ["title", "summary", "rationale"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const title = clampText(params?.title, 120);
        const summary = clampText(params?.summary, 2_000);
        const rationale = clampText(params?.rationale, 4_000);
        if (!title || !summary || !rationale) return experimentText("propose_change 需要 title、summary、rationale。", true);
        const risk: "low" | "medium" | "high" =
          params?.risk === "low" || params?.risk === "high" ? params.risk : "medium";

        const add = runGit(worktree, ["add", "-A"]);
        if (!add.ok) return experimentText(`提交前 git add 失败：${tail(add.stderr)}`, true);
        const staged = runGit(worktree, ["-c", "core.quotepath=false", "diff", "--cached", "--name-only"]);
        const files = staged.ok
          ? staged.stdout
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
          : [];
        if (files.length === 0) return experimentText("没有检测到任何文件改动；先 repo_write 修改文件再提交。", true);
        const unsafe = files.filter((file) => unsafePathReason(file));
        if (unsafe.length) {
          return experimentText(`这些路径不允许改动：${unsafe.join("、")}。请撤回这些改动。`, true);
        }
        if (files.length > MAX_PROPOSAL_FILES) {
          return experimentText(`改动文件过多（${files.length} 个），请把提案拆小。`, true);
        }
        const evidence = await runWorktreeTests(worktree, repoRoot, files);
        if (!evidence.ok) {
          return experimentText(`类型检查或测试没有通过，未提交提案：\n${evidence.log}`, true);
        }
        const committed = commitWorktree(worktree, `evolution: ${title}`);
        if (!committed.ok) return experimentText(`git commit 失败：${committed.error ?? "未知错误"}`, true);
        const source: ProposalDraft["source"] = {
          title: clampText(params?.sourceTitle, 300) || title,
          url: clampText(params?.sourceUrl, 500),
          method: clampText(params?.method, 120) || "training-free 自我改进",
        };
        const draft: ProposalDraft = { title, summary, rationale, files, risk, tests: evidence, source };
        context.onProposal(draft);
        return {
          ...experimentText(
            `提案「${title}」已提交：${files.length} 个文件，类型检查通过，测试通过 ${evidence.passed} 个、失败 ${evidence.failed} 个。实验结束。`,
          ),
          terminate: true,
        };
      },
    ),
  ];
}

function changedFilesInWorktree(worktree: string): string[] {
  const result = runGit(worktree, ["-c", "core.quotepath=false", "status", "--porcelain"]);
  if (!result.ok) return [];
  const files: string[] = [];
  for (const line of result.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Porcelain v1: XY<space>path, and "R  old -> new" for renames.
    const body = trimmed.slice(2).trim();
    const renamed = body.includes(" -> ") ? body.split(" -> ").pop() ?? body : body;
    files.push(renamed.replace(/^"|"$/g, ""));
  }
  return files;
}

/** The production experiment: one in-process model loop over the worktree. */
async function defaultExperiment(context: ExperimentContext): Promise<ProposalDraft | undefined> {
  const { store, worktree, repoRoot, snippets, now } = context;
  const settings = store.getSettings();
  if (!store.hasApiKey(settings.provider)) return undefined;

  let model: any;
  let models: any;
  try {
    const pi = await import("./pi.js");
    models = pi.getModels({
      customProviders: settings.customProviders,
      ollamaBaseUrl: store.config.ollamaBaseUrl,
      ensureProviderId: settings.provider,
      ensureModelId: settings.model,
    });
    model = pi.resolveModel(
      models,
      settings.provider,
      settings.model,
      settings.customProviders,
      store.config.ollamaBaseUrl,
    );
  } catch {
    return undefined;
  }
  if (!model) return undefined;

  let draft: ProposalDraft | undefined;
  let steps = 0;
  const agent = new Agent({
    initialState: {
      systemPrompt: EXPERIMENT_SYSTEM_PROMPT + "\n- 修改已有大文件时优先使用 repo_edit 做行级精准替换，避免整文件重写截断。",
      model,
      tools: experimentTools({
        store,
        worktree,
        repoRoot,
        onProposal: (submitted) => {
          draft = submitted;
        },
      }),
      thinkingLevel: model.reasoning ? "low" : "off",
    },
    streamFn: models.streamSimple.bind(models),
    getApiKey: (provider: string) => store.apiKeyFor(provider),
    beforeToolCall: async () => {
      steps += 1;
      if (steps > MAX_EXPERIMENT_STEPS) {
        return { block: true, terminate: true, reason: `工具调用已达上限（${MAX_EXPERIMENT_STEPS} 次），请结束实验。` };
      }
      return undefined;
    },
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      agent.prompt(experimentPrompt({ worktree, snippets, now })),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          agent.abort();
          reject(new Error(`实验超时（${Math.round(MAX_EXPERIMENT_MS / 1000)} 秒）`));
        }, MAX_EXPERIMENT_MS);
      }),
    ]);
  } catch {
    // A model/provider failure or the wall-clock deadline: the service records
    // "no proposal" and the user sees lastError instead of a fake success.
  } finally {
    if (timer) clearTimeout(timer);
  }
  return draft;
}

// ------------------------------------------------------------- the service

export class EvolutionService {
  readonly store: Store;
  /** `<store.dir>/evolution` — state, proposals, research notes, worktrees. */
  readonly dir: string;
  private readonly explicitRepoRoot?: string;
  private repoRoot?: string;
  private repositoryError?: string;
  private readonly customResearch?: (queries: string[]) => Promise<ResearchSnippet[]>;
  private readonly customExperiment?: (context: ExperimentContext) => Promise<ProposalDraft | undefined>;
  private readonly nowFn: () => Date;

  private state: EvolutionState;
  private lastConfig: EvolutionConfig = normalizeEvolutionConfig();
  private running = false;
  private blockedUntil = 0;
  private branchCache?: { at: number; value?: string };
  private lastExperimentError?: string;
  private buildState: EvolutionBuildStatus = { running: false, log: "" };

  private static readonly instances = new Map<string, EvolutionService>();

  constructor(store: Store, options: EvolutionServiceOptions = {}) {
    this.store = store;
    this.dir = path.join(store.systemDir, "evolution");
    this.explicitRepoRoot = options.repoRoot;
    this.customResearch = options.research;
    this.customExperiment = options.experiment;
    this.nowFn = options.now ?? (() => new Date());
    fs.mkdirSync(path.join(this.dir, "proposals"), { recursive: true });
    fs.mkdirSync(path.join(this.dir, "research"), { recursive: true });
    fs.mkdirSync(path.join(this.dir, "worktrees"), { recursive: true });

    this.rebindRepo(options.repoRoot);
    this.state = readJson<EvolutionState>(this.statePath()) ?? {
      explorationsToday: 0,
    };
    if (!Number.isFinite(this.state.explorationsToday)) this.state.explorationsToday = 0;
    const savedBuild = readJson<EvolutionBuildStatus>(path.join(this.dir, "build-state.json"));
    if (savedBuild && !savedBuild.running) this.buildState = savedBuild;
  }

  /** Re-evaluate the Git repository binding (supports configuring `sourceRepoPath` in UI). */
  rebindRepo(overridePath?: string): { ok: boolean; repoRoot?: string; error?: string } {
    const candidate = overridePath?.trim() || this.explicitRepoRoot || this.store.getSettings().sourceRepoPath?.trim() || process.cwd();
    const info = checkGitRepository(candidate);
    if (info.ok && info.root) {
      this.repoRoot = info.root;
      this.repositoryError = undefined;
      this.branchCache = undefined;
      return { ok: true, repoRoot: info.root };
    }
    this.repoRoot = undefined;
    this.repositoryError = info.message;
    return { ok: false, error: info.message };
  }

  /** One service per user data directory; the plugin and the HTTP API share it. */
  static forStore(store: Store): EvolutionService {
    const key = path.resolve(store.dir);
    let service = EvolutionService.instances.get(key);
    if (!service) {
      service = new EvolutionService(store);
      EvolutionService.instances.set(key, service);
    }
    return service;
  }

  // ------------------------------------------------------------------ paths

  private statePath(): string {
    return path.join(this.dir, "state.json");
  }

  private proposalPath(id: string): string | undefined {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return undefined;
    return path.join(this.dir, "proposals", `${id}.json`);
  }

  // ------------------------------------------------------------- persistence

  private persistState(): void {
    writeJson(this.statePath(), this.state);
  }

  private saveProposal(proposal: EvolutionProposal): void {
    const file = this.proposalPath(proposal.id);
    if (!file) return;
    writeJson(file, proposal);
  }

  private currentDay(now: Date): string {
    return localDay(now);
  }

  /** Reset the per-day exploration counter when the local day changes. */
  private beginDay(now: Date): void {
    const day = this.currentDay(now);
    if (this.state.day !== day) {
      this.state.day = day;
      this.state.explorationsToday = 0;
    }
  }

  private bumpExploration(now: Date): void {
    this.beginDay(now);
    this.state.explorationsToday += 1;
    this.persistState();
  }

  private finishFailure(now: Date, message: string, countRun: boolean): void {
    this.state.lastError = message;
    if (countRun) this.state.lastRunAt = nowIso(now);
    this.persistState();
  }

  private preconditionFailure(message: string): void {
    this.blockedUntil = this.nowFn().getTime() + PRECONDITION_BLOCK_MS;
    if (this.state.lastError !== message) {
      this.state.lastError = message;
      this.persistState();
    }
  }

  private resolveConfig(): EvolutionConfig {
    return this.lastConfig;
  }

  private effectiveExplorations(now: Date): number {
    return this.state.day === this.currentDay(now) ? this.state.explorationsToday : 0;
  }

  // ------------------------------------------------------------- read model

  status(): EvolutionStatus {
    if (!this.explicitRepoRoot) this.rebindRepo();
    const now = this.nowFn();
    const config = this.resolveConfig();
    const lastRunMs = this.state.lastRunAt ? Date.parse(this.state.lastRunAt) : Number.NaN;
    const lastError = this.state.lastError ?? this.repositoryError;
    const pending = this.proposalsNeedingAttention().length;
    return {
      enabled: Boolean(this.repoRoot),
      running: this.running,
      lastRunAt: this.state.lastRunAt,
      lastError,
      nextRunAt:
        Number.isFinite(lastRunMs) && this.repoRoot
          ? new Date(lastRunMs + config.intervalHours * 3_600_000).toISOString()
          : undefined,
      explorationsToday: this.effectiveExplorations(now),
      pending,
      repo: this.repoRoot ?? "",
      branch: this.currentBranch(),
      worktrees: countWorktreeDirs(path.join(this.dir, "worktrees")),
      radarCount: this.listRadar().length,
      commitCount: this.store.listEvolutionCommits().length,
      build: this.buildState,
    };
  }

  listRadar(): RadarPaperItem[] {
    return readJson<RadarPaperItem[]>(path.join(this.dir, "radar.json")) ?? [];
  }

  private seenUrlsSet(): Set<string> {
    const arr = readJson<string[]>(path.join(this.dir, "seen-papers.json")) ?? [];
    return new Set(arr.map((u) => u.toLowerCase().trim()));
  }

  private recordRadarAndSeen(items: RadarPaperItem[]): void {
    if (!items.length) return;
    const existingRadar = this.listRadar();
    const byKey = new Map<string, RadarPaperItem>();
    for (const item of [...items, ...existingRadar]) {
      const k = (item.url || item.title).toLowerCase().trim();
      if (k && !byKey.has(k)) byKey.set(k, item);
    }
    writeJson(path.join(this.dir, "radar.json"), [...byKey.values()].slice(0, 40));

    const seen = this.seenUrlsSet();
    for (const item of items.slice(0, 8)) {
      const k = (item.url || item.title).toLowerCase().trim();
      if (k) seen.add(k);
    }
    writeJson(path.join(this.dir, "seen-papers.json"), [...seen].slice(-400));
  }

  /** Refresh SOTA paper radar without running a worktree code experiment. */
  async refreshRadarNow(): Promise<{ ok: boolean; items: RadarPaperItem[]; errors: string[] }> {
    const config = this.resolveConfig();
    const collected = await collectResearch(this.store, config.researchQueries, this.seenUrlsSet());
    this.recordRadarAndSeen(collected.radarItems);
    return { ok: true, items: this.listRadar(), errors: collected.errors };
  }

  private currentBranch(): string | undefined {
    if (!this.repoRoot) return undefined;
    const nowMs = this.nowFn().getTime();
    if (this.branchCache && nowMs - this.branchCache.at < 5_000) return this.branchCache.value;
    const branch = gitText(this.repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const value = branch && branch !== "HEAD" ? branch : undefined;
    this.branchCache = { at: nowMs, value };
    return value;
  }

  listProposals(): EvolutionProposal[] {
    let entries: string[];
    try {
      entries = fs.readdirSync(path.join(this.dir, "proposals"));
    } catch {
      return [];
    }
    const proposals: EvolutionProposal[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const id = entry.slice(0, -5);
      const proposal = this.getProposal(id);
      if (proposal) proposals.push(proposal);
    }
    return proposals.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  }

  getProposal(id: string): EvolutionProposal | undefined {
    const file = this.proposalPath(String(id ?? ""));
    if (!file) return undefined;
    const proposal = readJson<EvolutionProposal>(file);
    if (!proposal || typeof proposal !== "object" || !proposal.id) return undefined;
    return proposal;
  }

  private proposalsNeedingAttention(): EvolutionProposal[] {
    return this.listProposals().filter(
      (proposal) => proposal.status === "pending" || proposal.status === "conflict",
    );
  }

  // ----------------------------------------------------------- research notes

  private persistResearch(now: Date, outcome: ResearchOutcome): void {
    try {
      const day = this.currentDay(now);
      const file = path.join(this.dir, "research", `${day}.json`);
      const existing = readJson<{
        date: string;
        runs: Array<{ at: string; queries: string[]; errors: string[]; snippets: ResearchSnippet[] }>;
      }>(file);
      const runs = existing?.runs ?? [];
      runs.push({
        at: nowIso(now),
        queries: outcome.queries,
        errors: outcome.errors.slice(0, 20),
        snippets: outcome.snippets.slice(0, 12),
      });
      writeJson(file, { date: day, runs: runs.slice(-5) });
    } catch {
      // Research notes are an audit trail; failing to write them must not stop
      // the loop.
    }
  }

  // ------------------------------------------------------------- the loop

  /**
   * Run one full exploration now (manual trigger). Precondition failures are
   * cheap and do not count as a run; research/experiment failures do, so the
   * cadence backoff applies to them.
   */
  async runNow(reason = "手动"): Promise<{ ok: boolean; proposal?: EvolutionProposal; error?: string }> {
    if (this.running) return { ok: false, error: "自进化正在运行中，请等这一轮结束。" };
    if (!this.explicitRepoRoot) this.rebindRepo();
    if (!this.repoRoot) {
      const message = this.repositoryError ?? "自进化需要绑定本地 Heron Git 源码仓库。";
      this.preconditionFailure(message);
      return { ok: false, error: message };
    }
    const now = this.nowFn();
    const config = this.resolveConfig();
    const attention = this.proposalsNeedingAttention();
    if (attention.length >= config.maxProposals) {
      const message = `还有 ${attention.length} 条提案待确认，先处理完再继续探索。`;
      this.preconditionFailure(message);
      return { ok: false, error: message };
    }
    if (!this.customExperiment) {
      const settings = this.store.getSettings();
      if (!this.store.hasApiKey(settings.provider)) {
        const message = "还没有配置模型 API Key：自进化需要用模型分析并实验，先在设置里配置模型。";
        this.preconditionFailure(message);
        return { ok: false, error: message };
      }
    }

    const repoRoot = this.repoRoot;
    this.running = true;
    this.lastExperimentError = undefined;
    let worktree: { id: string; path: string; branch: string; baseCommit: string } | undefined;
    /**
     * Branch that must be removed unless this run persists a proposal. Every
     * early return (research empty, tests failed, model gave up) leaves it set.
     */
    let branchToDelete: string | undefined;
    try {
      this.beginDay(now);
      this.persistState();

      // 1. Research ------------------------------------------------------
      let outcome: ResearchOutcome;
      try {
        if (this.customResearch) {
          const snippets = await this.customResearch(config.researchQueries);
          outcome = {
            snippets: dedupeSnippets(Array.isArray(snippets) ? snippets : []),
            errors: [],
            queries: config.researchQueries,
            fallback: false,
          };
        } else {
          const collected = await collectResearch(this.store, config.researchQueries, this.seenUrlsSet());
          this.recordRadarAndSeen(collected.radarItems);
          outcome = collected;
        }
      } catch (error) {
        const message = `调研失败：${errorMessage(error)}`;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      this.persistResearch(now, outcome);
      if (outcome.snippets.length === 0) {
        const detail = outcome.errors[0] ? `（${outcome.errors[0]}）` : "";
        const message = `调研没有拿到可用结果：web_search 与 arxiv_search 都不可用${detail}`;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }

      // 2. Isolated worktree from the current tree ------------------------
      const baseCommit = snapshotBase(repoRoot);
      if (!baseCommit) {
        const message = "无法创建自进化基线：仓库还没有提交，或 git stash create 失败。";
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      const id = uid("evo");
      const branch = `evolution/${id}`;
      const worktreePath = path.join(this.dir, "worktrees", id);
      const added = addWorktree(repoRoot, branch, worktreePath, baseCommit);
      if (!added.ok) {
        const message = `无法创建隔离 worktree：${tail(added.stderr) || "git worktree add 失败"}`;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      worktree = { id, path: worktreePath, branch, baseCommit };
      branchToDelete = branch;
      this.bumpExploration(now);

      // 3. Experiment -----------------------------------------------------
      const experiment = this.customExperiment ?? defaultExperiment;
      let draft: ProposalDraft | undefined;
      try {
        draft = await experiment({
          store: this.store,
          repoRoot,
          worktree: worktreePath,
          baseCommit,
          branch,
          snippets: outcome.snippets,
          now,
        });
      } catch (error) {
        this.lastExperimentError = `实验失败：${errorMessage(error)}`;
      }
      if (!draft) {
        const message = this.lastExperimentError ?? "这一轮实验没有产出可提交的提案（模型未配置、超时或主动放弃）。";
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }

      // 4. Commit + validate + diff + evidence ---------------------------
      const draftTitle = clampText(draft.title, 120);
      const draftSummary = clampText(draft.summary, 2_000);
      const draftRationale = clampText(draft.rationale, 4_000);
      if (!draftTitle || !draftSummary) {
        const message = "实验返回的提案缺少标题或摘要，已丢弃。";
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      const committed = commitWorktree(worktreePath, `evolution: ${draftTitle}`);
      if (!committed.ok || !committed.sha) {
        const message = `实验提交失败：${committed.error ?? "git commit 失败"}`;
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      const commit = committed.sha;
      if (commit === baseCommit) {
        const message = "实验没有产生任何文件改动，未生成提案。";
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      const files = changedFiles(repoRoot, baseCommit, commit);
      if (!files.length) {
        const message = "实验没有产生任何文件改动，未生成提案。";
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      const unsafe = files.filter((file) => unsafePathReason(file));
      if (unsafe.length) {
        const message = `实验改动了不允许的路径，已丢弃：${unsafe.join("、")}`;
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      if (files.length > MAX_PROPOSAL_FILES) {
        const message = `实验改动了 ${files.length} 个文件，超过单条提案 ${MAX_PROPOSAL_FILES} 个的上限，已丢弃。`;
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      let diff = produceDiff(repoRoot, baseCommit, commit, files);
      if (!diff.trim()) {
        const message = "无法生成提案 diff，已丢弃。";
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      if (diff.length > MAX_STORED_DIFF_CHARS) {
        const message = `提案 diff 过大（${diff.length} 字符），请让实验拆成更小的改动。`;
        this.discardWorktree(repoRoot, worktreePath);
        worktree = undefined;
        this.finishFailure(now, message, true);
        return { ok: false, error: message };
      }
      if (!diff.endsWith("\n")) diff += "\n";

      let evidence = normalizeEvidence(draft.tests);
      if (!evidence) {
        evidence = await runWorktreeTests(worktreePath, repoRoot, files);
      }

      const firstSnippet = outcome.snippets[0];
      const source = draft.source?.title
        ? {
            title: draft.source.title,
            url: draft.source.url ?? "",
            method: draft.source.method ?? "training-free 自我改进",
          }
        : {
            title: firstSnippet?.title ?? "training-free 自我改进",
            url: firstSnippet?.url ?? "",
            method: "training-free 自我改进",
          };

      const createdAt = nowIso(now);
      const proposal: EvolutionProposal = {
        id,
        title: draftTitle,
        summary: draftSummary,
        rationale: draftRationale,
        status: "pending",
        createdAt,
        updatedAt: createdAt,
        source,
        branch,
        baseCommit,
        commit,
        files,
        diff,
        tests: evidence,
        risk: draft.risk === "low" || draft.risk === "high" ? draft.risk : "medium",
      };
      this.saveProposal(proposal);
      branchToDelete = undefined;

      this.state.lastError = undefined;
      this.state.lastRunAt = createdAt;
      this.state.day = this.currentDay(now);
      this.persistState();
      return { ok: true, proposal };
    } catch (error) {
      const message = `自进化失败：${errorMessage(error)}`;
      if (worktree) this.discardWorktree(repoRoot, worktree.path);
      this.finishFailure(now, message, true);
      return { ok: false, error: message };
    } finally {
      if (branchToDelete) this.deleteBranch(repoRoot, branchToDelete);
      this.running = false;
      this.persistState();
    }
  }

  /**
   * Always-on cadence guard. Launches the loop in the background so the
   * control-plane tick keeps its 2.5s default rhythm (WORKER_TICK_MS) instead of
   * blocking for minutes.
   */
  async tick(config: Record<string, unknown>, now: Date): Promise<void> {
    this.lastConfig = normalizeEvolutionConfig(config);
    if (this.running) return;
    if (now.getTime() < this.blockedUntil) return;
    const lastRunMs = this.state.lastRunAt ? Date.parse(this.state.lastRunAt) : Number.NaN;
    const intervalMs = this.lastConfig.intervalHours * 3_600_000;
    if (Number.isFinite(lastRunMs) && now.getTime() - lastRunMs < intervalMs) {
      this.cleanupWorktrees();
      this.cleanupOrphanBranches();
      return;
    }
    void this.runNow("定时").catch((error) => {
      console.error(`[evolution] background run failed: ${errorMessage(error)}`);
    });
  }

  // ------------------------------------------------------------- decisions

  reject(id: string): { ok: boolean; proposal?: EvolutionProposal; error?: string } {
    const proposal = this.getProposal(id);
    if (!proposal) return { ok: false, error: "找不到这条提案。" };
    if (proposal.status !== "pending" && proposal.status !== "conflict") {
      return { ok: false, proposal, error: "只有待确认或冲突的提案可以拒绝。" };
    }
    const updated: EvolutionProposal = {
      ...proposal,
      status: "rejected",
      conflicts: undefined,
      updatedAt: nowIso(this.nowFn()),
    };
    this.saveProposal(updated);
    return { ok: true, proposal: updated };
  }

  /**
   * Apply the stored diff to the MAIN worktree. This is the only path that
   * touches the user's checkout: `git apply --3way`, then leave the change
   * there for the user to review and commit. A failed apply becomes a
   * `conflict` proposal with the file list, never a forced overwrite.
   */
  async approve(
    id: string,
    options?: { autoCommit?: boolean },
  ): Promise<{
    ok: boolean;
    applied: boolean;
    committed?: boolean;
    commitSha?: string;
    conflicts?: string[];
    proposal?: EvolutionProposal;
    error?: string;
  }> {
    if (!this.explicitRepoRoot) this.rebindRepo();
    const proposal = this.getProposal(id);
    if (!proposal) return { ok: false, applied: false, error: "找不到这条提案。" };
    if (!this.repoRoot) {
      return { ok: false, applied: false, proposal, error: this.repositoryError ?? "自进化需要 git 仓库。" };
    }
    if (proposal.status === "approved") {
      return { ok: false, applied: false, proposal, error: "这条提案已经合入过。" };
    }
    if (proposal.status === "rejected") {
      return { ok: false, applied: false, proposal, error: "这条提案已被拒绝。" };
    }
    if (proposal.status !== "pending" && proposal.status !== "conflict") {
      return { ok: false, applied: false, proposal, error: `提案状态是 ${proposal.status}，不能合入。` };
    }
    if (!proposal.diff.trim()) {
      return { ok: false, applied: false, proposal, error: "提案没有可应用的 diff。" };
    }
    const allTargets = [...new Set([...proposal.files, ...diffTargetPaths(proposal.diff)])];
    const unsafeTargets = allTargets.filter((file) => unsafePathReason(file));
    if (unsafeTargets.length) {
      return {
        ok: false,
        applied: false,
        proposal,
        error: `提案包含不允许改动的路径，已拒绝合入：${unsafeTargets.join("、")}`,
      };
    }

    const repoRoot = this.repoRoot;
    const preMergeSha = gitText(repoRoot, ["rev-parse", "HEAD"]);
    const statusBefore = runGit(repoRoot, ["status", "--porcelain"]);
    const wasCleanBefore = statusBefore.ok && statusBefore.stdout.trim().length === 0;

    const outcome = this.applyStoredDiff(proposal);
    const now = this.nowFn();
    if (outcome.error && !outcome.conflicts.length) {
      return { ok: false, applied: false, proposal, error: outcome.error };
    }
    if (!outcome.applied) {
      const conflicts = outcome.conflicts.length ? outcome.conflicts : proposal.files;
      const updated: EvolutionProposal = {
        ...proposal,
        status: "conflict",
        conflicts,
        updatedAt: nowIso(now),
      };
      this.saveProposal(updated);
      return {
        ok: true,
        applied: false,
        conflicts,
        proposal: updated,
        error: outcome.error ?? `改动与当前工作区冲突：${conflicts.join("、")}`,
      };
    }

    // Git commit archiving when the working tree was clean before applying
    let committed = false;
    let commitSha: string | undefined;
    if (options?.autoCommit !== false && wasCleanBefore) {
      const staged = runGit(repoRoot, ["add", "--", ...allTargets]);
      if (staged.ok) {
        const cmt = runGit(repoRoot, [
          "-c",
          "user.name=Heron Self-Evolution",
          "-c",
          "user.email=evolution@heron.local",
          "commit",
          "-m",
          `feat(evolution): ${proposal.title} [${proposal.id}]`,
        ]);
        if (cmt.ok) {
          committed = true;
          commitSha = gitText(repoRoot, ["rev-parse", "HEAD"]);
        }
      }
    }

    this.store.insertEvolutionCommit({
      proposalId: proposal.id,
      title: proposal.title,
      commitSha,
      preMergeSha,
      filesChanged: allTargets,
    });

    const updated: EvolutionProposal = {
      ...proposal,
      status: "approved",
      commit: commitSha ?? proposal.commit,
      conflicts: undefined,
      updatedAt: nowIso(now),
    };
    this.saveProposal(updated);
    return { ok: true, applied: true, committed, commitSha, proposal: updated };
  }

  /**
   * Smart Rebase & Conflict Resolution:
   * Checks out the current HEAD into an isolated temp worktree, attempts a 3-way
   * patch apply, and if conflicts remain, invokes the user's LLM to surgically
   * re-apply the proposal's changes onto the latest files and re-verify `tsc` + tests!
   */
  async rebaseProposal(id: string): Promise<{
    ok: boolean;
    proposal?: EvolutionProposal;
    resolvedBy?: "git_3way" | "ai_merge";
    error?: string;
  }> {
    if (!this.explicitRepoRoot) this.rebindRepo();
    const proposal = this.getProposal(id);
    if (!proposal) return { ok: false, error: "找不到这条提案。" };
    if (!this.repoRoot) return { ok: false, error: this.repositoryError ?? "自进化需要绑定 Git 仓库。" };

    const repoRoot = this.repoRoot;
    const baseCommit = snapshotBase(repoRoot);
    if (!baseCommit) return { ok: false, error: "无法获取当前仓库最新基线提交。" };

    const tempId = `rebase_${uid("rb")}`;
    const branch = `evolution/${tempId}`;
    const worktreePath = path.join(this.dir, "worktrees", tempId);
    const added = addWorktree(repoRoot, branch, worktreePath, baseCommit);
    if (!added.ok) {
      return { ok: false, error: `创建临时 Rebase 工作树失败：${tail(added.stderr)}` };
    }

    try {
      const patchFile = path.join(this.dir, "tmp", `${tempId}.patch`);
      fs.mkdirSync(path.dirname(patchFile), { recursive: true });
      fs.writeFileSync(patchFile, proposal.diff.endsWith("\n") ? proposal.diff : `${proposal.diff}\n`, "utf8");
      const threeWay = runGit(worktreePath, ["apply", "--3way", patchFile]);
      fs.rmSync(patchFile, { force: true });

      let resolvedBy: "git_3way" | "ai_merge" = "git_3way";
      if (!threeWay.ok || /conflict/i.test(`${threeWay.stdout}\n${threeWay.stderr}`)) {
        // Reset worktree clean and invoke LLM conflict resolver against latest HEAD!
        runGit(worktreePath, ["reset", "--hard", baseCommit]);
        resolvedBy = "ai_merge";
        const settings = this.store.getSettings();
        if (!this.store.hasApiKey(settings.provider)) {
          return { ok: false, error: "自动 3-way 合并仍存在行级冲突，且当前未配置模型 API Key 无法运行 AI 冲突消解。" };
        }
        const pi = await import("./pi.js");
        const models = pi.getModels({
          customProviders: settings.customProviders,
          ollamaBaseUrl: this.store.config.ollamaBaseUrl,
          ensureProviderId: settings.provider,
          ensureModelId: settings.model,
        });
        const model = pi.resolveModel(
          models,
          settings.provider,
          settings.model,
          settings.customProviders,
          this.store.config.ollamaBaseUrl,
        );
        let rebasedDraft: ProposalDraft | undefined;
        let steps = 0;
        const agent = new Agent({
          initialState: {
            systemPrompt: [
              "你是 Heron 框架自进化的 Git 冲突消解专家。",
              "一条历史进化提案因主分支代码迭代产生了行级冲突。请在当前最新代码的隔离 worktree 中，用 repo_read 读取最新文件，并用 repo_edit 重新无冲突地实现原提案的意图，然后调用 run_tests 和 propose_change 完成重验。",
            ].join("\n"),
            model,
            tools: experimentTools({
              store: this.store,
              worktree: worktreePath,
              repoRoot,
              onProposal: (d) => {
                rebasedDraft = d;
              },
            }),
            thinkingLevel: model.reasoning ? "low" : "off",
          },
          streamFn: models.streamSimple.bind(models),
          getApiKey: (p: string) => this.store.apiKeyFor(p),
          beforeToolCall: async () => {
            steps += 1;
            return steps > 28 ? { block: true, terminate: true, reason: "已达步数上限" } : undefined;
          },
        });
        await agent.prompt(
          [
            `原提案标题：${proposal.title}`,
            `原提案摘要：${proposal.summary}`,
            `理论依据：${proposal.rationale}`,
            `涉及文件：${proposal.files.join(", ")}`,
            `原提案 Diff 参考：\n${proposal.diff.slice(0, 12_000)}`,
            "",
            "请读取当前最新文件，用 repo_edit 重新合入上述改进并调用 propose_change 提交。",
          ].join("\n\n"),
        );
        if (!rebasedDraft) {
          return { ok: false, error: "AI 自动消解冲突未能通过类型检查或测试，请人工审阅。" };
        }
      }

      const files = changedFilesInWorktree(worktreePath);
      const committed = commitWorktree(worktreePath, `evolution(rebase): ${proposal.title}`);
      const sha = committed.sha ?? gitText(worktreePath, ["rev-parse", "HEAD"]);
      if (!sha || sha === baseCommit) {
        return { ok: false, error: "Rebase 后未产生有效差异（可能该优化已在主分支存在）。" };
      }
      const changed = changedFiles(repoRoot, baseCommit, sha);
      const evidence = await runWorktreeTests(worktreePath, repoRoot, changed.length ? changed : files);
      if (!evidence.ok) {
        return { ok: false, error: `Rebase 后类型检查或测试未通过：\n${evidence.log}` };
      }
      let newDiff = produceDiff(repoRoot, baseCommit, sha, changed);
      if (!newDiff.endsWith("\n")) newDiff += "\n";

      const updated: EvolutionProposal = {
        ...proposal,
        baseCommit,
        commit: sha,
        files: changed,
        diff: newDiff,
        tests: evidence,
        status: "pending",
        conflicts: undefined,
        updatedAt: nowIso(this.nowFn()),
      };
      this.saveProposal(updated);
      return { ok: true, proposal: updated, resolvedBy };
    } finally {
      this.discardWorktree(repoRoot, worktreePath);
      this.deleteBranch(repoRoot, branch);
    }
  }

  /** Roll back a previously committed evolution change using `git revert`. */
  rollbackCommit(commitRecordId: string): { ok: boolean; revertSha?: string; error?: string } {
    if (!this.explicitRepoRoot) this.rebindRepo();
    if (!this.repoRoot) return { ok: false, error: this.repositoryError ?? "未绑定 Git 仓库。" };
    const record = this.store.listEvolutionCommits().find((c) => c.id === commitRecordId);
    if (!record) return { ok: false, error: "找不到该进化归版记录。" };
    if (record.status === "reverted") return { ok: false, error: "该版本已经回滚过了。" };
    if (!record.commitSha) {
      return { ok: false, error: "该提案当时合入到了未提交的脏工作区，无独立 Git Commit SHA，请用 git diff 手动撤回。" };
    }
    const dirty = runGit(this.repoRoot, ["status", "--porcelain"]);
    if (!dirty.ok || dirty.stdout.trim().length > 0) {
      return { ok: false, error: "当前源码工作区有未提交修改，请先提交或暂存后再执行一键回滚。" };
    }
    const reverted = runGit(this.repoRoot, [
      "-c",
      "user.name=Heron Self-Evolution",
      "-c",
      "user.email=evolution@heron.local",
      "revert",
      "--no-edit",
      record.commitSha,
    ]);
    if (!reverted.ok) {
      runGit(this.repoRoot, ["revert", "--abort"]);
      return { ok: false, error: `Git 回滚冲突：${tail(reverted.stderr)}` };
    }
    const revertSha = gitText(this.repoRoot, ["rev-parse", "HEAD"]);
    this.store.markEvolutionCommitReverted(record.id);
    return { ok: true, revertSha };
  }

  /** Trigger an asynchronous build (`npm run build` or `npm run desktop:pack`) to compile evolved code into dist / Heron.exe! */
  startBuild(mode: "web_server" | "desktop_pack" = "web_server"): { ok: boolean; status: EvolutionBuildStatus; error?: string } {
    if (!this.explicitRepoRoot) this.rebindRepo();
    if (!this.repoRoot) {
      return { ok: false, status: this.buildState, error: this.repositoryError ?? "未绑定 Heron 源码仓库，无法执行编译。" };
    }
    if (this.buildState.running) {
      return { ok: false, status: this.buildState, error: "已有编译任务正在进行中，请等待完成。" };
    }
    const repoRoot = this.repoRoot;
    const scriptName = mode === "desktop_pack" ? "desktop:pack" : "build";
    const startedAt = nowIso();
    this.buildState = {
      running: true,
      mode,
      startedAt,
      log: `[${startedAt}] 开始执行 npm run ${scriptName}（目录：${repoRoot}）...\n`,
    };

    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const child = spawn(npmCmd, ["run", scriptName], {
      cwd: repoRoot,
      shell: process.platform === "win32",
      windowsHide: true,
    });

    const appendLog = (chunk: Buffer | string) => {
      this.buildState.log = `${this.buildState.log}${String(chunk)}`.slice(-12_000);
    };
    child.stdout?.on("data", appendLog);
    child.stderr?.on("data", appendLog);

    child.on("close", (code) => {
      const ok = code === 0;
      const exeCandidate = path.join(repoRoot, "release", "win-unpacked", "Heron.exe");
      const distCandidate = path.join(repoRoot, "dist", "server", "index.js");
      this.buildState = {
        ...this.buildState,
        running: false,
        finishedAt: nowIso(),
        ok,
        exitCode: code,
        artifactPath:
          mode === "desktop_pack" && fs.existsSync(exeCandidate)
            ? exeCandidate
            : ok && fs.existsSync(distCandidate)
              ? path.join(repoRoot, "dist")
              : undefined,
        log: `${this.buildState.log}\n[${nowIso()}] 构建结束（退出码 ${code ?? "?"}）。\n`.slice(-12_000),
      };
      writeJson(path.join(this.dir, "build-state.json"), this.buildState);
    });

    child.on("error", (err) => {
      this.buildState = {
        ...this.buildState,
        running: false,
        finishedAt: nowIso(),
        ok: false,
        log: `${this.buildState.log}\n启动构建失败：${errorMessage(err)}\n`,
      };
      writeJson(path.join(this.dir, "build-state.json"), this.buildState);
    });

    return { ok: true, status: this.buildState };
  }

  getBuildStatus(): EvolutionBuildStatus {
    return this.buildState;
  }

  /** Apply proposals one by one; a conflict stops only that proposal. */
  async merge(ids: string[]): Promise<{ ok: boolean; applied: string[]; conflicts: Array<{ id: string; conflicts: string[] }> }> {
    const applied: string[] = [];
    const conflicts: Array<{ id: string; conflicts: string[] }> = [];
    const seen = new Set<string>();
    for (const rawId of Array.isArray(ids) ? ids : []) {
      const id = String(rawId ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const proposal = this.getProposal(id);
      if (!proposal) {
        conflicts.push({ id, conflicts: ["提案不存在"] });
        continue;
      }
      const result = await this.approve(id);
      if (result.applied) {
        applied.push(id);
        continue;
      }
      if (result.ok) {
        conflicts.push({ id, conflicts: result.conflicts?.length ? result.conflicts : [result.error ?? "冲突"] });
      } else {
        conflicts.push({ id, conflicts: [result.error ?? "无法合入"] });
      }
    }
    return { ok: conflicts.length === 0, applied, conflicts };
  }

  /**
   * Apply a stored patch to the MAIN worktree without ever risking conflict
   * markers in the user's files.
   *
   * `git apply --3way` can fall back to a 3-way merge when the index and the
   * working tree disagree, and that merge may write `<<<<<<<` markers before
   * failing. To keep the user's tree clean we only run it when a plain
   * `--check` also passes (i.e. the patch applies to the current file content
   * exactly). If only the plain check passes — typical when the exploration
   * snapshot contained uncommitted edits — we apply the patch without 3-way,
   * which touches the working tree only, exactly as the user expects.
   */
  private applyStoredDiff(proposal: EvolutionProposal): {
    applied: boolean;
    conflicts: string[];
    error?: string;
  } {
    const repoRoot = this.repoRoot;
    if (!repoRoot) return { applied: false, conflicts: [], error: this.repositoryError ?? "自进化需要 git 仓库。" };
    const patchDir = path.join(this.dir, "tmp");
    const patchFile = path.join(patchDir, `${proposal.id}.patch`);
    try {
      fs.mkdirSync(patchDir, { recursive: true });
      const body = proposal.diff.endsWith("\n") ? proposal.diff : `${proposal.diff}\n`;
      fs.writeFileSync(patchFile, body, "utf8");

      // Both checks are dry runs; neither modifies the working tree or index.
      // A plain `--check` proves the patch matches the current file content.
      const plainCheck = runGit(repoRoot, ["apply", "--check", patchFile]);
      if (!plainCheck.ok) {
        const stderr = tail(`${plainCheck.stderr}\n${plainCheck.stdout}`);
        return {
          applied: false,
          conflicts: parseApplyConflicts(stderr, proposal.files),
          error: `改动与当前工作区冲突：${stderr}`,
        };
      }

      // `--check --3way` performs an in-memory 3-way merge and may report a
      // conflict while still exiting 0, so look at its output as well.
      const threeWayCheck = runGit(repoRoot, ["apply", "--check", "--3way", patchFile]);
      const threeWayOutput = `${threeWayCheck.stdout}\n${threeWayCheck.stderr}`;
      const cleanThreeWay = threeWayCheck.ok && !/conflict/i.test(threeWayOutput);

      // Prefer the plain apply when the 3-way dry run is not clean: it touches
      // the working tree only and can never produce conflict markers.
      let applied = cleanThreeWay
        ? runGit(repoRoot, ["apply", "--3way", patchFile])
        : runGit(repoRoot, ["apply", patchFile]);
      if (!applied.ok && cleanThreeWay) {
        applied = runGit(repoRoot, ["apply", patchFile]);
      }
      if (!applied.ok) {
        const stderr = tail(`${applied.stderr}\n${applied.stdout}`);
        return {
          applied: false,
          conflicts: parseApplyConflicts(stderr, proposal.files),
          error: `应用补丁失败：${stderr}`,
        };
      }
      return { applied: true, conflicts: [] };
    } catch (error) {
      return { applied: false, conflicts: [], error: `应用补丁失败：${errorMessage(error)}` };
    } finally {
      try {
        fs.rmSync(patchFile, { force: true });
      } catch {
        // best-effort temp cleanup
      }
    }
  }

  // ------------------------------------------------------------- worktrees

  private discardWorktree(repoRoot: string, worktreePath: string): void {
    try {
      removeWorktree(repoRoot, worktreePath);
    } catch {
      // Leaving an extra directory behind is harmless; the next tick prunes.
    }
  }

  /** Remove the exploration branch of a run that produced no proposal. */
  private deleteBranch(repoRoot: string, branch: string): void {
    try {
      runGit(repoRoot, ["branch", "-D", branch]);
    } catch {
      // Best effort: an orphan branch is noise, not a correctness problem.
    }
  }

  /**
   * Failed explorations must not leave branches behind. Only branches that are
   * referenced by a persisted proposal are kept (the diff is stored there too,
   * but keeping the branch makes re-apply and manual inspection possible).
   */
  private cleanupOrphanBranches(): void {
    if (!this.repoRoot) return;
    const keep = new Set(this.listProposals().map((proposal) => proposal.branch));
    const listed = runGit(this.repoRoot, ["branch", "--list", "evolution/*"]);
    if (listed.status !== 0) return;
    for (const line of listed.stdout.split(/\r?\n/)) {
      const branch = line.replace(/^\*?\s*/, "").trim();
      if (!branch || keep.has(branch)) continue;
      // Only touch branches this feature created (`evolution/evo_<hex>`); a
      // user's own branch that happens to live under evolution/ is left alone.
      if (!/^evolution\/evo_[0-9a-f]+$/i.test(branch)) continue;
      this.deleteBranch(this.repoRoot, branch);
    }
  }

  /** Keep only the newest few experiment worktrees; proposals keep their diffs. */
  private cleanupWorktrees(): void {
    if (!this.repoRoot) return;
    const dir = path.join(this.dir, "worktrees");
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch {
      return;
    }
    if (entries.length <= KEEP_WORKTREES) return;
    const withTime = entries
      .map((entry) => {
        const full = path.join(dir, entry.name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          mtime = 0;
        }
        return { full, mtime };
      })
      .sort((left, right) => right.mtime - left.mtime);
    for (const stale of withTime.slice(KEEP_WORKTREES)) {
      this.discardWorktree(this.repoRoot, stale.full);
    }
  }
}

/** Coerce evidence handed back by an injected experiment. */
function normalizeEvidence(value: unknown): TestEvidence | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const passed = Number(record.passed);
  const failed = Number(record.failed);
  return {
    ok: Boolean(record.ok),
    typecheck: Boolean(record.typecheck),
    passed: Number.isFinite(passed) ? Math.max(0, Math.trunc(passed)) : 0,
    failed: Number.isFinite(failed) ? Math.max(0, Math.trunc(failed)) : 0,
    log: tail(typeof record.log === "string" ? record.log : "", LOG_TAIL_CHARS),
  };
}
