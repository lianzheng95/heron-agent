import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { ensureMemoryFiles, readProfile, readProfileEntries } from "../server/memory.js";
import { proposalIsSafe } from "../server/evolution.js";
import { buildMonitorBundle, importMonitorBundle } from "../server/portable.js";
import { answerOnboarding, readOnboarding, startOnboarding } from "../server/onboarding.js";
import { getProbeQuestion, recordProbeAnswer, registerProbeQuestion } from "../server/profile-probe.js";
import { FeishuService } from "../server/feishu-service.js";
import { runFeishuTool } from "../server/feishu-tools.js";
import type { FeishuClient, FeishuMessage } from "../server/feishu.js";
import { nextOccurrence } from "../server/schedules.js";
import { listFiles } from "../server/fs-tools.js";
import { approveOutbox, createMemoryNotifier, drainOutbox, recordTaskResult } from "../server/outbox.js";
import { startRun, finishRun } from "../server/queue.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-checkup-r2-"));
  const store = new Store(dir);
  return { dir, store };
}

function cleanup(store: Store, dir: string, runtime?: Runtime) {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function withServer(
  store: Store,
  runtime: Runtime,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// Sample R2-01: Legacy PROFILE.md -> USER.md migration on upgrade
test("R2-01: legacy memory/PROFILE.md is migrated to USER.md without losing existing profile entries", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-checkup-r2-mig-"));
  const memDir = path.join(dir, "memory");
  fs.mkdirSync(memDir, { recursive: true });
  const legacyContent = [
    "# PROFILE.md — 用户画像",
    "",
    "## 身份与场景",
    "- 资深全栈工程师，长期关注 AI Agent",
    "",
    "## 边界与约束",
    "- 不经批准绝不外发消息",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(memDir, "PROFILE.md"), legacyContent, "utf8");

  const store = new Store(dir);
  try {
    ensureMemoryFiles(store);
    const content = readProfile(store);
    assert.match(content, /资深全栈工程师/);
    assert.match(content, /不经批准绝不外发消息/);
    assert.equal(fs.existsSync(path.join(memDir, "USER.md")), true);
    assert.equal(fs.existsSync(path.join(memDir, "PROFILE.md")), false, "legacy file renamed once");
    assert.equal(readProfileEntries(store).length, 2);
  } finally {
    cleanup(store, dir);
  }
});

// Sample R2-02: Self-evolution path safety (.env secrets, nested .git/node_modules, false-positive names)
test("R2-02: evolution proposalIsSafe blocks .env and nested .git/node_modules while allowing database.ts", () => {
  for (const dangerous of [
    ".env",
    ".env.local",
    ".env.production",
    "server/.env",
    "server/.git/hooks/pre-commit",
    "web/node_modules/evil/index.js",
    "data-alice/config.json",
  ]) {
    assert.equal(proposalIsSafe([dangerous]), false, `${dangerous} must be blocked`);
  }

  for (const safe of [
    ".env.example",
    "database.ts",
    "distributed.ts",
    "logstore.ts",
    "server/plugins/builtin/rss.ts",
  ]) {
    assert.equal(proposalIsSafe([safe]), true, `${safe} must be allowed`);
  }
});

// Sample R2-03: Monitor bundle export/import preserves maxSummaryChars and rejects URL-less RSS/calendar sources
test("R2-03: monitor bundle export/import preserves maxSummaryChars and rejects broken RSS/calendar sources", () => {
  const { dir, store } = fixture();
  try {
    const monitor = store.addMonitor({
      name: "精简论文监控",
      intent: "每篇 300 字以内总结核心方法",
      sourceIds: ["arxiv-ai"],
      maxSummaryChars: 300,
      tools: ["web_fetch", "citations_lookup"],
      output: { channel: "feishu", chatId: "oc_team_01", notify: "approval" },
    });

    const bundle = buildMonitorBundle(store, monitor.id);
    assert.equal(bundle.monitor.maxSummaryChars, 300);
    const imported = importMonitorBundle(store, bundle);
    assert.equal(imported.monitor.maxSummaryChars, 300, "maxSummaryChars must survive export/import");
    assert.equal(imported.monitor.output?.channel, "feishu");
    assert.equal(imported.monitor.output?.chatId, "oc_team_01");

    // RSS/calendar source without url must throw instead of importing a broken source
    assert.throws(
      () =>
        importMonitorBundle(store, {
          ...bundle,
          sources: [{ name: "Broken RSS", type: "rss", config: {} }],
        }),
      /地址/,
    );
    assert.throws(
      () =>
        importMonitorBundle(store, {
          ...bundle,
          sources: [{ name: "Broken Cal", type: "calendar", config: {} }],
        }),
      /地址/,
    );
  } finally {
    cleanup(store, dir);
  }
});

// Sample R2-04: Onboarding URL punctuation cleanup, fallback arXiv keyword watch, and /api/onboarding/skip sync
test("R2-04: onboarding strips trailing punctuation from URLs, creates arXiv watch on keyword, and syncs skip state", async () => {
  // 4a: URL with trailing Chinese punctuation
  const f1 = fixture();
  try {
    startOnboarding(f1.store);
    await answerOnboarding(f1.store, "小陈");
    await answerOnboarding(f1.store, "做 AI 应用开发");
    const done = await answerOnboarding(f1.store, "帮我盯 https://example.com/feed.xml。");
    assert.equal(done.finished, true);
    const rss = f1.store.listSources().find((s) => s.type === "rss" && s.name === "RSS 订阅");
    assert.ok(rss);
    assert.equal(rss.config.url, "https://example.com/feed.xml");
  } finally {
    cleanup(f1.store, f1.dir);
  }

  // 4b: Fallback watch with arXiv keyword
  const f2 = fixture();
  try {
    startOnboarding(f2.store);
    await answerOnboarding(f2.store, "小李");
    await answerOnboarding(f2.store, "做多智能体研究");
    const done = await answerOnboarding(f2.store, "LLM agent memory");
    assert.equal(done.finished, true);
    const arxiv = f2.store.listSources().find((s) => s.type === "arxiv" && s.name.includes("LLM agent memory"));
    assert.ok(arxiv, "fallback keyword should create an arXiv source");
    assert.equal(arxiv.config.query, "all:LLM agent memory");
    assert.ok(f2.store.listMonitors().some((m) => m.sourceIds.includes(arxiv.id)));
  } finally {
    cleanup(f2.store, f2.dir);
  }

  // 4c: POST /api/onboarding/skip marks conversation state done so GET /api/onboarding stops being active
  const f3 = fixture();
  const runtime = new Runtime(f3.store, { notifier: createMemoryNotifier(), autoBackup: false });
  try {
    startOnboarding(f3.store);
    await withServer(f3.store, runtime, async (baseUrl) => {
      const skipRes = await fetch(`${baseUrl}/api/onboarding/skip`, { method: "POST" });
      assert.equal(skipRes.status, 200);
      const getRes = await fetch(`${baseUrl}/api/onboarding`);
      const body = (await getRes.json()) as { ok: boolean; onboarding: { active: boolean; done: boolean } };
      assert.equal(body.onboarding.done, true);
      assert.equal(body.onboarding.active, false);
    });
    assert.equal(readOnboarding(f3.store).done, true);
  } finally {
    cleanup(f3.store, f3.dir, runtime);
  }
});

// Sample R2-05: Profile probe skip/dismiss consumes stored question so it cannot be re-answered
test("R2-05: skipping or dismissing a profile probe consumes its stored question", () => {
  const { dir, store } = fixture();
  try {
    const q1 = {
      id: "probe_skip_me",
      prompt: "你偏好哪种摘要长度？",
      options: [
        { id: "a", label: "短" },
        { id: "b", label: "中" },
        { id: "c", label: "长" },
      ],
      dimension: "output" as const,
      notice: false,
      askedAt: new Date().toISOString(),
    };
    registerProbeQuestion(store, "ses_1", q1);
    assert.ok(getProbeQuestion(store, q1.id));

    const skip = recordProbeAnswer(store, { questionId: q1.id, action: "skip" });
    assert.equal(skip.ok, true);
    assert.equal(getProbeQuestion(store, q1.id), undefined, "skipped question must be removed from meta");

    const lateAnswer = recordProbeAnswer(store, { questionId: q1.id, action: "answer", answerId: "a" });
    assert.equal(lateAnswer.ok, false, "a skipped question must not be answerable later");

    const q2 = { ...q1, id: "probe_dismiss_me" };
    registerProbeQuestion(store, "ses_1", q2);
    const dismiss = recordProbeAnswer(store, { questionId: q2.id, action: "dismiss" });
    assert.equal(dismiss.ok, true);
    assert.equal(getProbeQuestion(store, q2.id), undefined, "dismissed question must be removed from meta");
  } finally {
    cleanup(store, dir);
  }
});

// Sample R2-06: Feishu identity verification rejects embedded digits inside longer numbers
test("R2-06: Feishu verification ignores 6-digit codes embedded inside longer order IDs/URLs", async () => {
  const { dir, store } = fixture();
  let ingested = 0;
  let capturedOnMessage: ((msg: FeishuMessage) => void) | undefined;
  const service = new FeishuService(
    store,
    (_sourceId, items) => {
      ingested += items.length;
    },
    {
      wsFactory: (opts) => {
        capturedOnMessage = opts.onMessage;
        return {
          connected: true,
          start: async () => true,
          stop: async () => undefined,
        };
      },
      clientFactory: () =>
        ({
          appId: "cli_test",
          userName: async () => "测试用户",
        }) as unknown as FeishuClient,
    },
  );
  try {
    service.updateConfig({ appId: "cli_test", appSecret: "sec_test", mode: "ws", watchEnabled: true });
    await service.whenSettled();
    const pending = service.startVerification();
    assert.match(pending.code, /^\d{6}$/);
    assert.ok(capturedOnMessage);

    // Embedded inside a longer order number -> must NOT verify owner; treated as ordinary content
    capturedOnMessage!({
      messageId: "om_order_1",
      chatId: "oc_1",
      msgType: "text",
      text: `订单号 99${pending.code}88 已发货`,
      senderId: "ou_stranger",
      senderType: "user",
      createTime: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(service.pendingVerification(), "embedded digits must not consume pending verification");
    assert.equal(store.owner.bindings?.length ?? 0, 0);
    assert.equal(ingested, 1);

    // Standalone 6-digit code -> verifies owner and is NOT ingested as content
    capturedOnMessage!({
      messageId: "om_verify_2",
      chatId: "oc_1",
      msgType: "text",
      text: `验证码 ${pending.code}`,
      senderId: "ou_owner_real",
      senderType: "user",
      createTime: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(service.pendingVerification(), undefined);
    assert.equal(store.owner.bindings?.[0]?.id, "ou_owner_real");
    assert.equal(store.owner.bindings?.[0]?.verified, true);
    assert.equal(ingested, 1, "verification message must not be ingested");
  } finally {
    service.stop();
    cleanup(store, dir);
  }
});

// Sample R2-07: Feishu tools doc append index coercion + wiki URL resolution in bitable & sheet
test("R2-07: Feishu tools preserve undefined append index on empty/null and resolve wiki links for bitable/sheet", async () => {
  const { dir, store } = fixture();
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const mockClient = {
    appId: "cli_test",
    appendDocumentText: async (docId: string, text: string, opts: { index?: number; parentBlockId?: string }) => {
      calls.push({ method: "appendDocumentText", args: [docId, text, opts] });
    },
    resolveWikiNode: async (token: string) => {
      calls.push({ method: "resolveWikiNode", args: [token] });
      return { objToken: `resolved_${token}`, objType: "bitable" };
    },
    listBitableTables: async (appToken: string) => {
      calls.push({ method: "listBitableTables", args: [appToken] });
      return [{ tableId: "tbl_1", name: "项目表" }];
    },
    listSheets: async (spreadsheetToken: string) => {
      calls.push({ method: "listSheets", args: [spreadsheetToken] });
      return [{ sheetId: "sht_1", title: "Sheet1", rowCount: 10 }];
    },
  };
  const service = new FeishuService(store, () => undefined, {
    clientFactory: () => mockClient as unknown as FeishuClient,
  });
  try {
    service.updateConfig({ appId: "cli_test", appSecret: "sec_test", watchEnabled: false });

    // Empty string and null index must stay undefined (append at end), not coerce to 0 (top)
    const r1 = await runFeishuTool(service, "feishu_doc", {
      action: "append",
      documentId: "doxcn123",
      text: "末尾一段",
      index: "",
    });
    assert.equal(r1.isError, false);
    const appendCall = calls.find((c) => c.method === "appendDocumentText");
    assert.equal((appendCall?.args[2] as { index?: number }).index, undefined);

    // Wiki URL passed to bitable resolves via resolveWikiNode
    const r2 = await runFeishuTool(service, "feishu_bitable", {
      action: "tables",
      url: "https://demo.feishu.cn/wiki/wikcnBitableNode",
    });
    assert.equal(r2.isError, false);
    assert.match(r2.content[0].text, /tbl_1/);
    assert.ok(calls.some((c) => c.method === "listBitableTables" && c.args[0] === "resolved_wikcnBitableNode"));

    // Wiki URL passed to sheet resolves via resolveWikiNode
    const r3 = await runFeishuTool(service, "feishu_sheet", {
      action: "sheets",
      url: "https://demo.feishu.cn/wiki/wikcnSheetNode",
    });
    assert.equal(r3.isError, false);
    assert.match(r3.content[0].text, /sht_1/);
    assert.ok(calls.some((c) => c.method === "listSheets" && c.args[0] === "resolved_wikcnSheetNode"));
  } finally {
    service.stop();
    cleanup(store, dir);
  }
});

// Sample R2-08: Weekly schedule weekday validation and negative wrap normalization
test("R2-08: weekly schedules reject invalid weekdays and normalize negative offsets safely", () => {
  const from = new Date(2026, 10, 30, 10, 0, 0, 0); // Monday 2026-11-30 10:00 local
  // Negative weekday (-1 -> Saturday = 6) must land on Saturday, not spin 8 days
  const sat = nextOccurrence({ timeOfDay: "09:00", frequency: "weekly", weekday: -1 }, from);
  assert.equal(sat.getDay(), 6);
  assert.ok(sat.getTime() > from.getTime());

  assert.throws(() => nextOccurrence({ timeOfDay: "09:00", frequency: "weekly", weekday: Number.NaN }, from), /weekday/);

  const { dir, store } = fixture();
  try {
    assert.throws(
      () => store.addSchedule({ instruction: "周报", timeOfDay: "09:00", frequency: "weekly", weekday: Number.NaN }),
      /0-6/,
    );
    const clampedLow = store.addSchedule({ instruction: "周报", timeOfDay: "09:00", frequency: "weekly", weekday: -3, now: from });
    assert.equal(clampedLow.weekday, 0);
    assert.equal(new Date(clampedLow.nextAt).getDay(), 0);
    const valid = store.addSchedule({ instruction: "周报", timeOfDay: "09:00", frequency: "weekly", weekday: 5, now: from });
    assert.equal(valid.weekday, 5);
    assert.equal(new Date(valid.nextAt).getDay(), 5);
  } finally {
    cleanup(store, dir);
  }
});

// Sample R2-09: GET /api/runs/:id/trace rejects path traversal outside traces/
test("R2-09: GET /api/runs/:id/trace blocks path traversal pointing to config.json", async () => {
  const { dir, store } = fixture();
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  try {
    store.config.keys = { deepseek: "sk-top-secret-key" };
    store.saveConfig();

    const task = store.insertTask({
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "ext-trace-sec",
      title: "Trace test",
      url: "https://arxiv.org/abs/2611.00010",
    })!;
    const run = startRun(store, task, { provider: "deepseek", model: "deepseek-flash" });
    finishRun(store, run.id, { status: "completed", tracePath: "../config.json" });

    // Also test a valid trace file inside traces/
    const tracesDir = path.join(dir, "traces");
    fs.mkdirSync(tracesDir, { recursive: true });
    const runOk = startRun(store, { ...task, runId: "run_valid_trace" }, { provider: "deepseek", model: "deepseek-flash" });
    fs.writeFileSync(path.join(tracesDir, `${runOk.id}.json`), JSON.stringify({ runId: runOk.id, ok: true }), "utf8");
    finishRun(store, runOk.id, { status: "completed", tracePath: `traces/${runOk.id}.json` });

    await withServer(store, runtime, async (baseUrl) => {
      const badRes = await fetch(`${baseUrl}/api/runs/${run.id}/trace`);
      assert.equal(badRes.status, 400);
      const badBody = (await badRes.json()) as { ok: boolean; code: string };
      assert.equal(badBody.ok, false);
      assert.equal(badBody.code, "invalid_trace_path");

      const okRes = await fetch(`${baseUrl}/api/runs/${runOk.id}/trace`);
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { ok: boolean; trace: { runId: string } };
      assert.equal(okBody.trace.runId, runOk.id);
    });
  } finally {
    cleanup(store, dir, runtime);
  }
});

// Sample R2-10: fs-tools listFiles hides escaping symlinks + outbox drains approved messages immediately
test("R2-10: listFiles hides symlinks escaping FILES_ROOT and drainOutbox delivers human-approved messages immediately", async () => {
  const { dir, store } = fixture();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-outside-"));
  try {
    // Part A: Symlink escape hidden in listFiles
    const filesDir = path.join(dir, "files");
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, "safe.md"), "# Safe note\n", "utf8");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top secret", "utf8");

    const linkPath = path.join(filesDir, "escaped-link");
    let linkCreated = false;
    try {
      fs.symlinkSync(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");
      linkCreated = true;
    } catch {
      linkCreated = false;
    }
    assert.equal(linkCreated, true, "junction/symlink fixture should be created");

    const listed = listFiles(fs.realpathSync(filesDir), ".");
    assert.deepEqual(
      listed.entries.map((entry) => entry.name),
      ["safe.md"],
      "symlink pointing outside FILES_ROOT must be omitted from listFiles",
    );

    // Part B: Human-approved outbox message drains immediately even inside 90s aggregation window
    const monitor = store.addMonitor({
      name: "审批测试",
      intent: "测试审批后立即投递",
      sourceIds: ["arxiv-ai"],
      output: { channel: "local", notify: "approval" },
    });
    const task = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "ext-approve-now",
      title: "紧急结论",
      url: "https://example.com/urgent",
    })!;
    const done = store.updateTask(task.id, { status: "done", summary: "立即发出" })!;
    const now = new Date("2026-12-01T00:00:00.000Z");
    const rec = recordTaskResult(store, done, { now, windowMs: 90_000 })!;
    assert.equal(rec.status, "pending_approval");

    const approvedAt = new Date(now.getTime() + 5_000); // only 5s after creation (< 90s window)
    approveOutbox(store, rec.id, approvedAt);
    const notifier = createMemoryNotifier();
    const drained = await drainOutbox(store, notifier, { now: approvedAt, windowMs: 90_000 });
    assert.deepEqual(drained, { sent: 1, failed: 0 });
    assert.equal(notifier.messages.length, 1);
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
    cleanup(store, dir);
  }
});
