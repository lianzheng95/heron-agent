import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { createMemoryNotifier } from "../server/outbox.js";
import {
  FileAccessError,
  FILE_MAX_BYTES,
  listFiles,
  readTextFile,
  resolveInsideRoot,
} from "../server/fs-tools.js";
import { archiveDir, dueArchiveDate, exportDay, listArchives, pruneArchives } from "../server/archive.js";
import { pushDigestEvent } from "../server/digest-push.js";
import { pushWeeklyEvent } from "../server/weekly-push.js";
import { buildSourceHealth } from "../server/source-health.js";
import { RunBudget, estimateCostUsd, guardTools } from "../server/budget.js";
import { claimNextTask, completeTask, extendLease, reconcileTasks } from "../server/queue.js";
import { inQuietHours, nextOccurrence, parseFrequency, parseTimeOfDay } from "../server/schedules.js";
import { findRelatedTasks, titleSimilarity } from "../server/related.js";
import { answerOnboarding, readOnboarding, skipOnboarding, startOnboarding } from "../server/onboarding.js";
import { renderMetrics } from "../server/metrics.js";
import {
  cancelSourceTimers,
  dueTimers,
  ensureSourceTimers,
  getTimerByKey,
  jitterFor,
  listTimers,
  markTimerFired,
  scheduleFollowup,
} from "../server/timers.js";
import { ingestItems } from "../server/events.js";
import { readProfile, appendProfileEntry, replaceProfileSection, type ProfileDimension } from "../server/memory.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r3-"));
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false, demoRunMs: 0 });
  return { store, runtime, dir };
}

function cleanup(store: Store, runtime: Runtime, dir: string): void {
  runtime.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface TurnRecord {
  turn: number;
  user: string;
  tool?: string;
  output: string;
  isError: boolean;
}

function createConversationDriver(store: Store, runtime: Runtime, title: string) {
  const session = store.createChatSession(title);
  const ctx: ChatToolContext = {
    getState: () => store.state,
    save: () => store.saveConfig(),
    createMonitor: (input) =>
      store.addMonitor({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
        intentSource: "chat",
      }),
    updateMonitor: (id, patch) => store.updateMonitor(id, patch),
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: readProfile(store) }),
    updateProfile: (dimension, mode, content) =>
      mode === "replace"
        ? replaceProfileSection(store, dimension as ProfileDimension, content)
        : appendProfileEntry(store, dimension as ProfileDimension, content),
    buildDigest: () => "digest",
    getTask: (id) => store.getTask(id),
    createTask: (input) =>
      store.createManualTask({
        instruction: input.instruction,
        url: input.url,
        originChatSessionId: session.id,
        triggerKind: "chat_oneoff",
      }),
    addSchedule: (input) =>
      store.addSchedule({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
      }),
    listSchedules: () => store.listSchedules(),
    removeSchedule: (id) => store.removeSchedule(id),
  };
  const tools = new Map(chatTools(ctx).map((t) => [t.name, t]));
  const turns: TurnRecord[] = [];

  async function say(userText: string, toolName?: string, args?: Record<string, unknown>): Promise<TurnRecord> {
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "user", text: userText, createdAt: nowIso() });
    let output = "已记录";
    let isError = false;
    if (toolName) {
      const t = tools.get(toolName);
      assert.ok(t, `tool ${toolName} must exist`);
      const res = (await t.execute(uid("tc"), args ?? {})) as {
        content: Array<{ type: string; text: string }>;
        details?: { isError?: boolean };
        isError?: boolean;
      };
      output = res.content.map((c) => c.text).join("\n");
      isError = Boolean(res.isError || res.details?.isError);
    }
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text: output, createdAt: nowIso() });
    const record: TurnRecord = { turn: turns.length + 1, user: userText, tool: toolName, output, isError };
    turns.push(record);
    return record;
  }

  return { session, turns, say };
}

// ============================================================================
// R3-S01: Local sandbox file tools — realRoot containment, case-insensitivity, binary & traversal guards
// ============================================================================
test("R3-S01 (10+ turns): fs-tools realRoot containment, Windows case-insensitivity, binary & traversal guards", async () => {
  const { store, runtime, dir } = fixture();
  const root = path.join(dir, "workspace-files");
  fs.mkdirSync(path.join(root, "notes"), { recursive: true });
  try {
    const driver = createConversationDriver(store, runtime, "本地沙箱文件工具安全审计");

    fs.writeFileSync(path.join(root, "notes", "plan.md"), "# Roadmap\nShip clean modules.\n", "utf8");
    fs.writeFileSync(path.join(root, ".hidden-secret.txt"), "do not list", "utf8");
    fs.writeFileSync(path.join(root, "binary.txt"), Buffer.from([0x48, 0x00, 0x69, 0x00]));
    fs.writeFileSync(path.join(root, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(root, "huge.log"), "A".repeat(FILE_MAX_BYTES + 1024), "utf8");

    const t1 = await driver.say("列出根目录并确认隐藏文件不会暴露");
    const listed = listFiles(root, ".");
    assert.ok(listed.entries.some((e) => e.name === "notes" && e.isDir));
    assert.ok(!listed.entries.some((e) => e.name.startsWith(".")));

    const t2 = await driver.say("验证 Windows 驱动器字母大小写不同时仍能正常列目录（R3 修复）");
    const swappedCaseRoot =
      process.platform === "win32" && /^[A-Za-z]:/.test(root)
        ? `${root[0] === root[0].toUpperCase() ? root[0].toLowerCase() : root[0].toUpperCase()}${root.slice(1)}`
        : root;
    const listedSwapped = listFiles(swappedCaseRoot, "notes");
    assert.equal(listedSwapped.entries.length, 1);
    assert.equal(listedSwapped.entries[0].path, "notes/plan.md");

    const t3 = await driver.say("读取合法 Markdown 笔记并核对相对路径");
    const note = readTextFile(swappedCaseRoot, "notes/plan.md");
    assert.equal(note.path, "notes/plan.md");
    assert.match(note.text, /Ship clean modules/);
    assert.equal(note.truncated, false);

    const t4 = await driver.say("拒绝 .. 目录穿越读取根目录外文件");
    assert.throws(() => resolveInsideRoot(root, "../config.json"), FileAccessError);

    const t5 = await driver.say("拒绝绝对路径与盘符路径");
    assert.throws(() => resolveInsideRoot(root, path.join(root, "notes", "plan.md")), FileAccessError);
    assert.throws(() => resolveInsideRoot(root, "C:\\Windows\\System32\\drivers\\etc\\hosts"), FileAccessError);

    const t6 = await driver.say("拒绝包含 NUL 字符的非法路径");
    assert.throws(() => resolveInsideRoot(root, "notes/plan.md\0.txt"), FileAccessError);

    const t7 = await driver.say("拒绝不支持的二进制扩展名 .png");
    assert.throws(() => readTextFile(root, "photo.png"), /只支持文本文件/);

    const t8 = await driver.say("拒绝伪装成 .txt 的含 NUL 字节二进制文件");
    assert.throws(() => readTextFile(root, "binary.txt"), /二进制/);

    const t9 = await driver.say("读取超大文本日志时按 FILE_MAX_BYTES 安全截断");
    const huge = readTextFile(root, "huge.log");
    assert.equal(huge.truncated, true);
    assert.equal(Buffer.byteLength(huge.text, "utf8"), FILE_MAX_BYTES);

    const t10 = await driver.say("验证 mustExist=false 的新写入目标解析在根目录内");
    const target = resolveInsideRoot(root, "notes/new-draft.md", false);
    assert.ok(target.endsWith(path.join("notes", "new-draft.md")));
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S02: Daily archive atomic writes, pruning, dueArchiveDate & pushDigestEvent resilience
// ============================================================================
test("R3-S02 (10+ turns): daily archive atomic write, pruning, dueArchiveDate & pushDigestEvent resilience", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "每日归档原子写入与推送容错");
    const src = store.addSource({ name: "Arch Feed", type: "rss", config: { url: "https://example.com/arch.xml" } });
    const mon = store.addMonitor({ name: "归档监控", intent: "汇总", sourceIds: [src.id] });

    const day1 = new Date(2026, 10, 20, 14, 0, 0); // 2026-11-20 local
    const task = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: mon.id,
      externalId: "arch-1",
      title: "Atomic Archive Entry",
      url: "https://example.com/a1",
    })!;
    store.updateTask(task.id, { status: "done", summary: "归档摘要内容", finishedAt: day1.toISOString() });

    const t1 = await driver.say("导出 2026-11-20 每日摘要并确认无残留 .tmp 文件");
    const res1 = exportDay(store, "2026-11-20");
    assert.equal(res1.count, 1);
    assert.equal(res1.date, "2026-11-20");
    const filesAfterWrite = fs.readdirSync(archiveDir(store));
    assert.ok(filesAfterWrite.includes("digest-2026-11-20.md"));
    assert.ok(!filesAfterWrite.some((f) => f.endsWith(".tmp")));

    const t2 = await driver.say("再导出 3 天摘要用于测试保留策略");
    exportDay(store, "2026-11-21");
    exportDay(store, "2026-11-22");
    exportDay(store, "2026-11-23");
    assert.equal(listArchives(archiveDir(store)).length, 4);

    const t3 = await driver.say("执行 pruneArchives 仅保留最新 2 份归档");
    const removed = pruneArchives(archiveDir(store), 2);
    assert.equal(removed, 2);
    const remaining = listArchives(archiveDir(store)).map((a) => a.name);
    assert.deepEqual(remaining, ["digest-2026-11-23.md", "digest-2026-11-22.md"]);

    const t4 = await driver.say("验证 dueArchiveDate 在未到设定小时前返回 null");
    const earlyMorning = new Date(2026, 10, 21, 0, 30, 0);
    assert.equal(dueArchiveDate(earlyMorning, 2, new Set()), null);

    const t5 = await driver.say("验证 dueArchiveDate 在设定小时之后返回昨日日期且不重复");
    const afterHour = new Date(2026, 10, 21, 3, 0, 0);
    assert.equal(dueArchiveDate(afterHour, 2, new Set()), "2026-11-20");
    assert.equal(dueArchiveDate(afterHour, 2, new Set(["2026-11-20"])), null);

    const t6 = await driver.say("验证非法 Date 传入 dueArchiveDate 安全返回 null");
    assert.equal(dueArchiveDate(new Date("invalid"), 2, new Set()), null);

    const t7 = await driver.say("推送 2026-11-20 摘要到收件箱并验证幂等去重");
    const push1 = pushDigestEvent(store, new Date(2026, 10, 21, 9, 0, 0), "2026-11-20");
    assert.equal(push1.created, true);
    assert.match(push1.title, /昨日摘要/);
    const push2 = pushDigestEvent(store, new Date(2026, 10, 21, 10, 0, 0), "2026-11-20");
    assert.equal(push2.created, false);

    const t8 = await driver.say("验证空日期摘要不会推送空事件到收件箱");
    const pushEmpty = pushDigestEvent(store, new Date(2026, 10, 25, 9, 0, 0), "2026-11-24");
    assert.equal(pushEmpty.created, false);

    const t9 = await driver.say("验证非法 now 传入 pushDigestEvent 不崩溃（R3 修复）");
    const pushSafe = pushDigestEvent(store, new Date("not-a-date"), "2026-11-20");
    assert.equal(pushSafe.date, "2026-11-20");
    assert.equal(pushSafe.created, false); // already pushed

    const t10 = await driver.say("验证非法 dateOverride 传入 pushDigestEvent 明确抛错");
    assert.throws(() => pushDigestEvent(store, new Date(), "2026-99-99"), /日期/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S03: Weekly inbox push & buildSourceHealth failure / volume tracking
// ============================================================================
test("R3-S03 (10+ turns): weekly report inbox push idempotency & source health consecutive failure metrics", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "周报推送与来源健康度审计");
    const sHealthy = store.addSource({ name: "Healthy Feed", type: "rss", config: { url: "https://example.com/ok.xml" } });
    const sFlaky = store.addSource({ name: "Flaky Feed", type: "rss", config: { url: "https://example.com/flaky.xml" } });

    const t1 = await driver.say("空上周数据时 pushWeeklyEvent 保持静默不打扰");
    const refNow = new Date(2026, 11, 3, 10, 0, 0); // Thursday 2026-12-03
    const emptyPush = pushWeeklyEvent(store, refNow);
    assert.equal(emptyPush.created, false);

    const t2 = await driver.say("写入一条上周完成的结果");
    const lastWeekDay = new Date(2026, 10, 26, 12, 0, 0); // Thursday of previous week
    const task = store.insertTask({
      sourceId: sHealthy.id,
      sourceName: sHealthy.name,
      externalId: "wk-1",
      title: "Last Week Breakthrough",
      url: "https://example.com/wk1",
    })!;
    store.updateTask(task.id, { status: "done", summary: "上周亮点总结", finishedAt: lastWeekDay.toISOString() });

    const t3 = await driver.say("首次推送上周周报到收件箱应成功");
    const wk1 = pushWeeklyEvent(store, refNow);
    assert.equal(wk1.created, true);
    assert.match(wk1.title, /周报/);

    const t4 = await driver.say("同一周再次推送应幂等去重");
    const wk2 = pushWeeklyEvent(store, refNow);
    assert.equal(wk2.created, false);

    const t5 = await driver.say("对 Flaky Feed 连续记录 3 次拉取失败");
    store.recordSourcePoll(sFlaky.id, { error: "ECONNRESET" });
    store.recordSourcePoll(sFlaky.id, { error: "ETIMEDOUT" });
    store.recordSourcePoll(sFlaky.id, { error: "503 Service Unavailable" });

    const t6 = await driver.say("对 Healthy Feed 灌入 2 条新事件并记录成功轮询");
    ingestItems(store, sHealthy, [
      { externalId: "h-1", title: "Fresh 1", url: "https://example.com/h1" },
      { externalId: "h-2", title: "Fresh 2", url: "https://example.com/h2" },
    ]);
    store.recordSourcePoll(sHealthy.id, {});

    const t7 = await driver.say("调用 buildSourceHealth 校验连续失败计数与近期事件量");
    const health = buildSourceHealth(store, new Date(), 7);
    const flakyHealth = health.find((h) => h.id === sFlaky.id)!;
    const okHealth = health.find((h) => h.id === sHealthy.id)!;
    assert.equal(flakyHealth.consecutiveFailures, 3);
    assert.equal(flakyHealth.lastError, "503 Service Unavailable");
    assert.equal(okHealth.consecutiveFailures, 0);
    assert.equal(okHealth.eventsRecent, 2);
    assert.equal(okHealth.tasksTotal, 1);

    const t8 = await driver.say("Flaky Feed 恢复成功一次后连续失败计数应清零");
    store.recordSourcePoll(sFlaky.id, {});
    const recovered = buildSourceHealth(store).find((h) => h.id === sFlaky.id)!;
    assert.equal(recovered.consecutiveFailures, 0);
    assert.equal(recovered.lastError, undefined);

    const t9 = await driver.say("通过 list_sources 确认所有来源状态可见", "list_sources");
    assert.equal(t9.isError, false);
    assert.match(t9.output, /Healthy Feed/);
    assert.match(t9.output, /Flaky Feed/);

    const t10 = await driver.say("验证 buildSourceHealth 对非法 days 参数安全回退默认 7 天");
    const fallbackHealth = buildSourceHealth(store, new Date("invalid"), -10);
    assert.ok(fallbackHealth.length >= 2);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S04: RunBudget limits, negative/NaN poisoning resistance & guardTools
// ============================================================================
test("R3-S04 (10+ turns): RunBudget limits, negative/NaN poisoning resistance & finish_task exemption", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "运行预算硬上限与防投毒校验");
    let fakeNow = 1_000_000;
    const budget = new RunBudget(
      { maxSteps: 3, maxCostUsd: 0.02, maxRuntimeMs: 10_000 },
      { startedAt: fakeNow, clock: () => fakeNow },
    );

    const t1 = await driver.say("初始预算未耗尽且剩余时间满额");
    assert.equal(budget.exhausted, null);
    assert.equal(budget.remainingMs(), 10_000);

    const t2 = await driver.say("尝试注入负数和 NaN 步数，预算不应被回退或污染（R3 修复）");
    budget.addStep(-5);
    budget.addStep(Number.NaN);
    assert.equal(budget.steps, 0);

    const t3 = await driver.say("尝试注入负数和 NaN 费用/Token，预算不应被清零（R3 修复）");
    budget.addUsage({ inputTokens: 1000, outputTokens: 500, costUsd: 0.01 });
    budget.addUsage({ inputTokens: -9999, outputTokens: Number.NaN, costUsd: -0.05 });
    budget.addUsage({ costUsd: Number.NaN });
    assert.equal(budget.inputTokens, 1000);
    assert.equal(budget.outputTokens, 500);
    assert.equal(budget.costUsd, 0.01);

    const t4 = await driver.say("验证模型成本估算区分已知模型与保守回退价");
    const dsCost = estimateCostUsd("deepseek-flash", 1_000_000, 0);
    const fallbackCost = estimateCostUsd("unknown-model", 1_000_000, 0);
    assert.ok(dsCost < fallbackCost);

    let fetchCalls = 0;
    let finishCalls = 0;
    const guarded = guardTools(
      [
        { name: "web_fetch", execute: (_id: string, _params: unknown) => { fetchCalls += 1; return { content: [{ type: "text", text: "ok" }], details: {} }; } },
        { name: "finish_task", execute: (_id: string, _params: unknown) => { finishCalls += 1; return { content: [{ type: "text", text: "done" }], details: {} }; } },
      ],
      budget,
    );
    const webFetch = guarded[0];
    const finishTask = guarded[1];

    const t5 = await driver.say("前 3 次普通工具调用放行并递增步数");
    webFetch.execute("1", {});
    webFetch.execute("2", {});
    webFetch.execute("3", {});
    assert.equal(fetchCalls, 3);
    assert.equal(budget.exhausted, "steps");

    const t6 = await driver.say("步数耗尽后第 4 次普通工具调用被拒绝且返回中文收尾提示");
    const blocked = webFetch.execute("4", {}) as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(fetchCalls, 3);
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /预算已用完（steps）/);

    const t7 = await driver.say("预算耗尽后 finish_task 依然豁免可执行");
    finishTask.execute("5", {});
    assert.equal(finishCalls, 1);

    const t8 = await driver.say("验证费用耗尽触发 cost 原因");
    const costBudget = new RunBudget({ maxSteps: 10, maxCostUsd: 0.01, maxRuntimeMs: 10_000 });
    costBudget.addUsage({ costUsd: 0.015 });
    assert.equal(costBudget.exhausted, "cost");

    const t9 = await driver.say("验证墙钟超时触发 time 原因");
    let clock = 5000;
    const timeBudget = new RunBudget({ maxSteps: 10, maxCostUsd: 1, maxRuntimeMs: 3000 }, { startedAt: 5000, clock: () => clock });
    clock = 9000;
    assert.equal(timeBudget.exhausted, "time");
    assert.equal(timeBudget.remainingMs(), 0);

    const t10 = await driver.say("检查预算快照字段完整性");
    const snap = budget.snapshot();
    assert.equal(snap.steps, 3);
    assert.equal(snap.exhausted, "steps");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S05: Task queue lease lifecycle, per-monitor cap, crash recovery & late-worker guard
// ============================================================================
test("R3-S05 (10+ turns): task queue claim, per-monitor limit, heartbeat, crash reconcile & cancel guard", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "任务队列租约与崩溃恢复");
    const src = store.addSource({ name: "Q Feed", type: "rss", config: { url: "https://example.com/q.xml" } });
    const mon = store.addMonitor({ name: "串行监控", intent: "按序处理", sourceIds: [src.id] });

    const taskA = store.insertTask({ sourceId: src.id, sourceName: src.name, monitorId: mon.id, externalId: "q-a", title: "Queue Item A", url: "https://example.com/qa", priority: 1 })!;
    const taskB = store.insertTask({ sourceId: src.id, sourceName: src.name, monitorId: mon.id, externalId: "q-b", title: "Queue Item B", url: "https://example.com/qb", priority: 0 })!;

    const base = new Date();
    const t1 = await driver.say("领取优先级更高的任务 A 并验证租约与 attempts=1");
    const claimed1 = claimNextTask(store, "worker-1", { now: base, leaseMs: 30_000, perMonitorLimit: 1 });
    assert.equal(claimed1?.id, taskA.id);
    assert.equal(claimed1?.attempts, 1);

    const t2 = await driver.say("同一监控已有运行中任务时，任务 B 不得被并发领取");
    const blocked = claimNextTask(store, "worker-2", { now: base, leaseMs: 30_000, perMonitorLimit: 1 });
    assert.equal(blocked, undefined);

    const t3 = await driver.say("主进程续租成功，非租约持有者续租被拒");
    assert.equal(extendLease(store, taskA.id, "worker-1", 60_000), true);
    assert.equal(extendLease(store, taskA.id, "impostor-worker", 60_000), false);

    const t4 = await driver.say("若子进程仍存活，reconcileTasks 只续租不重排队");
    const future = new Date(base.getTime() + 120_000);
    const aliveRec = reconcileTasks(store, future, 2, { alive: () => true });
    assert.deepEqual(aliveRec, { requeued: 0, failed: 0 });
    assert.equal(store.getTask(taskA.id)?.status, "running");

    const t5 = await driver.say("若子进程死亡且租约过期，reconcileTasks 将任务 A 重新入队");
    const farFuture = new Date(future.getTime() + 300_000);
    const deadRec = reconcileTasks(store, farFuture, 2);
    assert.deepEqual(deadRec, { requeued: 1, failed: 0 });
    assert.equal(store.getTask(taskA.id)?.status, "queued");

    const t6 = await driver.say("二次领取任务 A（attempts=2）后再次超时，达到 maxAttempts=2 转为 failed");
    const claimed2 = claimNextTask(store, "worker-3", { now: farFuture, leaseMs: 10_000 });
    assert.equal(claimed2?.attempts, 2);
    const failRec = reconcileTasks(store, new Date(farFuture.getTime() + 20_000), 2);
    assert.deepEqual(failRec, { requeued: 0, failed: 1 });
    assert.equal(store.getTask(taskA.id)?.status, "failed");

    const t7 = await driver.say("任务 A 终止后任务 B 立刻可被领取");
    const claimedB = claimNextTask(store, "worker-4", { now: farFuture, leaseMs: 30_000 });
    assert.equal(claimedB?.id, taskB.id);

    const t8 = await driver.say("用户在运行途中取消任务 B");
    store.updateTask(taskB.id, { status: "cancelled", cancelReason: "user_cancelled" });

    const t9 = await driver.say("迟到的 worker 完成回报不得复活已被用户取消的任务 B");
    const lateRes = completeTask(store, taskB.id, { status: "done", summary: "迟到摘要" });
    assert.equal(lateRes?.status, "cancelled");
    assert.equal(store.getTask(taskB.id)?.status, "cancelled");

    const t10 = await driver.say("通过 list_tasks 核对失败与取消状态均准确持久化", "list_tasks", { limit: 10 });
    assert.equal(t10.isError, false);
    assert.match(t10.output, /Queue Item A/);
    assert.match(t10.output, /Queue Item B/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S06: Quiet hours (midnight wrap & invalid Date) & schedule nextOccurrence edge cases
// ============================================================================
test("R3-S06 (10+ turns): quiet hours wrap-around/invalid-Date safety & nextOccurrence across frequencies", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "静默时段与定时触发计算");

    const t1 = await driver.say("校验合法与非法时间格式解析");
    assert.equal(parseTimeOfDay("9:05").value, "09:05");
    assert.equal(parseTimeOfDay("25:00").ok, false);
    assert.equal(parseFrequency("WEEKDAYS").value, "weekdays");
    assert.equal(parseFrequency("hourly").ok, false);

    const t2 = await driver.say("跨午夜静默时段（22:00 → 08:00）在 23:30 与 07:15 均生效");
    assert.equal(inQuietHours(new Date(2026, 11, 3, 23, 30), "22:00", "08:00"), true);
    assert.equal(inQuietHours(new Date(2026, 11, 3, 7, 15), "22:00", "08:00"), true);

    const t3 = await driver.say("跨午夜静默时段在 08:00 边界与白天 14:00 不生效");
    assert.equal(inQuietHours(new Date(2026, 11, 3, 8, 0), "22:00", "08:00"), false);
    assert.equal(inQuietHours(new Date(2026, 11, 3, 14, 0), "22:00", "08:00"), false);

    const t4 = await driver.say("日间静默时段（12:00 → 14:00）及空值/相等边界行为正确");
    assert.equal(inQuietHours(new Date(2026, 11, 3, 12, 30), "12:00", "14:00"), true);
    assert.equal(inQuietHours(new Date(2026, 11, 3, 12, 30), "12:00", "12:00"), false);
    assert.equal(inQuietHours(new Date(2026, 11, 3, 12, 30), "", ""), false);

    const t5 = await driver.say("非法 Date 传入 inQuietHours 安全返回 false（R3 修复）");
    assert.equal(inQuietHours(new Date("bad"), "22:00", "08:00"), false);

    const fridayEvening = new Date(2026, 11, 4, 18, 0, 0); // Friday 2026-12-04 18:00
    const t6 = await driver.say("weekdays 计划在周五傍晚后自动跳过周末排到下周一");
    const nextWd = nextOccurrence({ timeOfDay: "09:00", frequency: "weekdays" }, fridayEvening);
    assert.equal(nextWd.getDay(), 1); // Monday
    assert.equal(nextWd.getDate(), 7);

    const t7 = await driver.say("daily 计划在当天时间点已过时顺延到次日");
    const nextDaily = nextOccurrence({ timeOfDay: "09:00", frequency: "daily" }, fridayEvening);
    assert.equal(nextDaily.getDate(), 5);

    const t8 = await driver.say("weekly 计划精确命中下个目标星期几");
    const nextSun = nextOccurrence({ timeOfDay: "20:00", frequency: "weekly", weekday: 0 }, fridayEvening);
    assert.equal(nextSun.getDay(), 0);
    assert.equal(nextSun.getDate(), 6);

    const t9 = await driver.say("通过 schedule_task 创建工作日晨报计划", "schedule_task", {
      instruction: "汇总夜间新增告警",
      time: "08:30",
      frequency: "weekdays",
    });
    assert.equal(t9.isError, false);

    const t10 = await driver.say("列出计划验证已持久化", "list_schedules");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /08:30 weekdays/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S07: Related tasks engine — CJK/English trigrams, same_item vs same_topic ranking
// ============================================================================
test("R3-S07 (10+ turns): related tasks trigram similarity, same_item exact match & long-horizon history", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "关联任务召回与长历史匹配");
    const src = store.addSource({ name: "Paper Feed", type: "arxiv", config: { query: "cat:cs.AI" } });
    const monA = store.addMonitor({ name: "监控A", intent: "看推理", sourceIds: [src.id] });
    const monB = store.addMonitor({ name: "监控B", intent: "看架构", sourceIds: [src.id] });

    const t1 = await driver.say("验证中英文字符三元组相似度计算");
    assert.ok(titleSimilarity("多智能体长期记忆巩固框架", "多智能体长期记忆检索框架") > 0.45);
    assert.ok(titleSimilarity("Speculative Decoding with Draft Trees", "Speculative Decoding with Tree Verification") > 0.4);
    assert.equal(titleSimilarity("完全无关天气预报", "SQLite B-Tree Page Cache"), 0);

    const t2 = await driver.say("写入一条相同 externalId 的历史记录（跨监控）");
    const oldSameItem = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: monA.id,
      externalId: "arxiv:2612.00042",
      title: "Completely Renamed Title",
      url: "https://arxiv.org/abs/2612.00042",
    })!;
    store.updateTask(oldSameItem.id, { status: "done", summary: "监控A历史摘要", finishedAt: "2025-01-01T00:00:00.000Z" });

    const t3 = await driver.say("写入一条同主题的近期记录和一条无关记录");
    const sameTopic = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: monA.id,
      externalId: "arxiv:2612.00099",
      title: "多智能体长期记忆检索与衰减机制",
      url: "https://arxiv.org/abs/2612.00099",
    })!;
    store.updateTask(sameTopic.id, { status: "done", summary: "同主题摘要", finishedAt: nowIso() });

    const unrelated = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: monA.id,
      externalId: "arxiv:2612.00100",
      title: "Ocean Salinity Measurement Satellites",
      url: "https://arxiv.org/abs/2612.00100",
    })!;
    store.updateTask(unrelated.id, { status: "done", summary: "海洋观测", finishedAt: nowIso() });

    const t4 = await driver.say("构造监控 B 的新任务并查询关联任务");
    const currentTask = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: monB.id,
      externalId: "arxiv:2612.00042",
      title: "多智能体长期记忆检索框架",
      url: "https://arxiv.org/abs/2612.00042",
    })!;
    const related = findRelatedTasks(store, currentTask, 5, 0.3);

    const t5 = await driver.say("确认 same_item 排在首位（score=1）且即便早于近期窗口也能召回");
    assert.equal(related[0].id, oldSameItem.id);
    assert.equal(related[0].reason, "same_item");
    assert.equal(related[0].score, 1);

    const t6 = await driver.say("确认 same_topic 命中且无关海洋论文被过滤");
    assert.ok(related.some((r) => r.id === sameTopic.id && r.reason === "same_topic"));
    assert.ok(!related.some((r) => r.id === unrelated.id));

    const t7 = await driver.say("确认当前任务本身不会被作为自己的关联任务返回");
    assert.ok(!related.some((r) => r.id === currentTask.id));

    const t8 = await driver.say("确认仅返回已终结（done/cancelled）任务，排队中任务不混入");
    const queuedSame = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: monA.id,
      externalId: "arxiv:2612.00101",
      title: "多智能体长期记忆检索框架续篇",
      url: "https://arxiv.org/abs/2612.00101",
    })!;
    const relatedAfter = findRelatedTasks(store, currentTask, 5, 0.3);
    assert.ok(!relatedAfter.some((r) => r.id === queuedSame.id));

    const t9 = await driver.say("验证 limit 截断上限有效");
    assert.equal(findRelatedTasks(store, currentTask, 1, 0.3).length, 1);

    const t10 = await driver.say("通过 get_task 读取历史同项结果详情", "get_task", { id: oldSameItem.id });
    assert.equal(t10.isError, false);
    assert.match(t10.output, /监控A历史摘要/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S08: Conversational onboarding interview — core steps, adaptive follow-ups, watch & resume
// ============================================================================
test("R3-S08 (10+ turns): onboarding interview core steps, adaptive follow-ups, resume & skip", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "对话式初次引导闭环");

    const t1 = await driver.say("启动引导会话并校验第一个核心问题（称呼）");
    const v0 = startOnboarding(store);
    assert.equal(v0.active, true);
    assert.equal(v0.done, false);
    assert.equal(v0.question?.key, "name");

    const t2 = await driver.say("回答称呼并验证自动清洗问候语写入 owner.name");
    const v1 = await answerOnboarding(store, "你好，我叫陈墨。");
    assert.equal(store.owner.name, "陈墨");
    assert.equal(v1.question?.key, "identity");

    const t3 = await driver.say("验证中途刷新页面 readOnboarding 能够无缝断点续聊");
    const resumed = readOnboarding(store);
    assert.equal(resumed.active, true);
    assert.equal(resumed.index, 1);
    assert.equal(resumed.question?.key, "identity");

    let followUpCalls = 0;
    const mockAsk = async () => {
      followUpCalls += 1;
      if (followUpCalls === 1) {
        return {
          dimension: "goals" as const,
          note: "正在搭建本地 AI 知识库",
          nextQuestion: "你平时希望摘要偏向结论还是细节？",
        };
      }
      return {
        dimension: "output" as const,
        note: "偏好先给三点结论",
        nextQuestion: null,
      };
    };

    const t4 = await driver.say("回答职业/日常工作，触发模型自适应追问第 1 轮");
    const v2 = await answerOnboarding(store, "我是一名全栈工程师，主要做研发效能", { ask: mockAsk });
    assert.equal(v2.finished, false);
    assert.equal(v2.question?.key, "followup");
    assert.match(readProfile(store), /全栈工程师/);
    assert.match(readProfile(store), /本地 AI 知识库/);

    const t5 = await driver.say("回答自适应追问，模型决定结束引导并写入输出偏好");
    const v3 = await answerOnboarding(store, "先给三点结论就好", { ask: mockAsk });
    assert.equal(v3.finished, true);
    assert.equal(v3.done, true);
    assert.match(readProfile(store), /先给三点结论/);

    const t6 = await driver.say("引导结束后再调用 answerOnboarding 幂等不再重复修改");
    const v4 = await answerOnboarding(store, "多余回复", { ask: mockAsk });
    assert.equal(v4.finished, false);
    assert.equal(v4.done, true);

    const t7 = await driver.say("在第二个独立用户目录测试无模型离线回退（FALLBACK_WATCH）创建 arXiv 监控");
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "heron-onboard2-"));
    const store2 = new Store(dir2);
    try {
      startOnboarding(store2);
      await answerOnboarding(store2, "林安");
      const fb = await answerOnboarding(store2, "系统研究员");
      assert.equal(fb.done, false);
      assert.match(fb.question?.prompt ?? "", /arXiv|RSS/);

      const t8 = await driver.say("在离线回退步骤输入 arXiv 关键词自动创建首条关注任务");
      const woke: string[] = [];
      const fbDone = await answerOnboarding(store2, "multi-agent memory", { wake: (ids) => woke.push(...ids) });
      assert.equal(fbDone.finished, true);
      assert.equal(store2.listMonitors().length, 1);
      assert.ok(woke.length >= 1);

      const t9 = await driver.say("测试 skipOnboarding 标记已完成并写入 onboardedAt");
      const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "heron-onboard3-"));
      const store3 = new Store(dir3);
      try {
        const skipped = skipOnboarding(store3);
        assert.equal(skipped.done, true);
        assert.ok(store3.owner.onboardedAt);
      } finally {
        store3.close();
        fs.rmSync(dir3, { recursive: true, force: true });
      }
    } finally {
      store2.close();
      fs.rmSync(dir2, { recursive: true, force: true });
    }

    const t10 = await driver.say("通过 read_profile 工具复核引导沉淀结果", "read_profile");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /全栈工程师/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S09: Source-creation SSRF hardening (add_source / add_calendar_source / create_monitor) & Prometheus metrics
// ============================================================================
test("R3-S09 (10+ turns): SSRF blocking on source/monitor creation & Prometheus metrics rendering", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "来源创建 SSRF 拦截与指标暴露");
    const initialRssCalCount = store.listSources().filter((s) => s.type === "rss" || s.type === "calendar").length;

    const t1 = await driver.say("add_source 拒绝 127.0.0.1 内网 RSS 地址（R3 修复）", "add_source", {
      name: "Loopback RSS",
      url: "http://127.0.0.1:8787/api/health",
    });
    assert.equal(t1.isError, true);
    assert.match(t1.output, /拒绝访问/);

    const t2 = await driver.say("add_source 拒绝云元数据地址 169.254.169.254", "add_source", {
      name: "Cloud Meta",
      url: "http://169.254.169.254/latest/meta-data/",
    });
    assert.equal(t2.isError, true);

    const t3 = await driver.say("add_calendar_source 拒绝 localhost ICS 地址（R3 修复）", "add_calendar_source", {
      name: "Local ICS",
      url: "http://localhost:8080/cal.ics",
    });
    assert.equal(t3.isError, true);
    assert.match(t3.output, /拒绝访问/);

    const t4 = await driver.say("create_monitor 内联 rss 来源拒绝内网 IPv6 ::1（R3 修复）", "create_monitor", {
      name: "Bad Inline Monitor",
      intent: "test",
      source: { type: "rss", name: "IPv6 Loopback", url: "http://[::1]:8787/feed.xml" },
    });
    assert.equal(t4.isError, true);
    assert.match(t4.output, /拒绝访问/);

    const t5 = await driver.say("create_monitor 内联 calendar 来源拒绝 10.0.0.1 私网地址", "create_monitor", {
      name: "Bad Private Cal",
      intent: "test",
      source: { type: "calendar", name: "Private Cal", url: "http://10.0.0.1/team.ics" },
    });
    assert.equal(t5.isError, true);

    const t6 = await driver.say("确认上述失败尝试未污染数据库 sources/monitors 表");
    assert.equal(store.listSources().filter((s) => s.type === "rss" || s.type === "calendar").length, initialRssCalCount);

    const t7 = await driver.say("添加合法公网 RSS 来源应正常成功", "add_source", {
      name: "Public Feed",
      url: "https://example.com/public.xml",
    });
    assert.equal(t7.isError, false);

    const t8 = await driver.say("添加合法公网 Calendar 来源应正常成功", "add_calendar_source", {
      name: "Public Cal",
      url: "https://example.com/public.ics",
    });
    assert.equal(t8.isError, false);

    const t9 = await driver.say("渲染 Prometheus 指标文本并校验转义与 NaN 防护");
    const metricsText = renderMetrics({
      ...runtime.systemStatus(),
      version: '0.7.0-"rc"',
      uptimeSec: Number.NaN,
      leases: [{ taskId: "t1", owner: "w1", expiresAt: nowIso() }],
    });
    assert.match(metricsText, /version="0\.7\.0-\\"rc\\""/);
    assert.match(metricsText, /alwayson_uptime_seconds 0/);
    assert.match(metricsText, /alwayson_leases_active 1/);

    const t10 = await driver.say("通过 list_sources 确认只有两个合法公网来源", "list_sources");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /Public Feed/);
    assert.match(t10.output, /Public Cal/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R3-S10: Durable timers — source sync, exponential backoff, missed intervals, follow-ups & re-enable
// ============================================================================
test("R3-S10 (10+ turns): durable timers sync, backoff, missed interval collapse, follow-ups & cancel", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "持久化定时器与退避调度");
    const rss = store.addSource({ name: "Timer RSS", type: "rss", config: { url: "https://example.com/t.xml" } });
    const hook = store.addSource({ name: "Timer Hook", type: "webhook", config: { secret: "sec" } });
    const mon = store.addMonitor({ name: "定时轮询任务", intent: "追踪更新", sourceIds: [rss.id, hook.id] });

    const base = new Date(2026, 11, 3, 10, 0, 0);
    const t1 = await driver.say("同步来源定时器：只为可轮询来源建定时器，跳过 push 来源");
    const sync1 = ensureSourceTimers(store, base, 60_000);
    assert.equal(sync1.added, 1);
    assert.equal(listTimers(store).length, 1);

    const t2 = await driver.say("验证稳定抖动值确定性且在 15% 范围内");
    const j1 = jitterFor(`source:${rss.id}`, 60_000);
    const j2 = jitterFor(`source:${rss.id}`, 60_000);
    assert.equal(j1, j2);
    assert.ok(j1 >= 0 && j1 <= 9_000);

    const t3 = await driver.say("到期后查询 dueTimers 并记录一次正常触发");
    const due1 = dueTimers(store, new Date(base.getTime() + 120_000));
    assert.equal(due1.length, 1);
    const firedOk = markTimerFired(store, due1[0], new Date(base.getTime() + 300_000));
    assert.equal(firedOk.firedCount, 1);
    assert.ok(firedOk.missedCount >= 1); // collapsed missed periods instead of replaying

    const t4 = await driver.say("连续失败时按指数退避拉长下次触发间隔");
    const failAt = new Date(Date.parse(firedOk.fireAt) + 1_000);
    const firedFail = markTimerFired(store, firedOk, failAt, { failed: true, failureCount: 4 });
    const backoffDelay = Date.parse(firedFail.fireAt) - failAt.getTime();
    assert.ok(backoffDelay >= 60_000 * 8);

    const t5 = await driver.say("创建一次性 followup 定时器并验证触发后转为 done");
    const fu = scheduleFollowup(store, { key: "followup:demo", fireAt: new Date(base.getTime() + 5_000), payload: { taskId: "t_1" } }, base);
    assert.equal(fu.kind, "followup");
    const fuDone = markTimerFired(store, fu, new Date(base.getTime() + 6_000));
    assert.equal(fuDone.status, "done");

    const t6 = await driver.say("向 scheduleFollowup 传入非法时间应明确抛错");
    assert.throws(() => scheduleFollowup(store, { key: "followup:bad", fireAt: "not-a-date" }), /有效/);

    const t7 = await driver.say("禁用监控后 ensureSourceTimers 取消对应轮询定时器");
    store.updateMonitor(mon.id, { enabled: false });
    const syncDisabled = ensureSourceTimers(store, base, 60_000);
    assert.equal(syncDisabled.removed, 1);
    assert.equal(getTimerByKey(store, `source:${rss.id}`)?.status, "cancelled");

    const t8 = await driver.say("重新启用监控后原定时器 key 干净复活不触发唯一索引冲突");
    store.updateMonitor(mon.id, { enabled: true });
    const syncReenabled = ensureSourceTimers(store, base, 60_000);
    assert.equal(syncReenabled.added, 1);
    assert.equal(getTimerByKey(store, `source:${rss.id}`)?.status, "active");

    const t9 = await driver.say("cancelSourceTimers 只取消轮询定时器，保留活动中的 followup");
    scheduleFollowup(store, { key: "followup:keep", fireAt: new Date(base.getTime() + 90_000) }, base);
    cancelSourceTimers(store);
    assert.equal(getTimerByKey(store, `source:${rss.id}`)?.status, "cancelled");
    assert.equal(getTimerByKey(store, "followup:keep")?.status, "active");

    const t10 = await driver.say("列出当前活动定时器确认仅剩 followup:keep");
    const active = listTimers(store);
    assert.equal(active.length, 1);
    assert.equal(active[0].key, "followup:keep");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});
