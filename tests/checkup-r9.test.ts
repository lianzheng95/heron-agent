import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { clampSummary, validateSummary } from "../server/core.js";
import { FeishuService } from "../server/feishu-service.js";
import type { FeishuClient, FeishuMessage } from "../server/feishu.js";
import type { FeishuWsOptions, FeishuWsTransport } from "../server/feishu-ws.js";
import { ensureSourceTimers } from "../server/timers.js";
import { notifyNow } from "../server/outbox.js";
import type { SourceItem } from "../server/types.js";

function tempStore(prefix = "heron-r9-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("R9-01: applyFeishuConfig persists pollMs and disabling Feishu plugin preserves watchEnabled preference without starting", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  try {
    runtime.applyFeishuConfig({ appId: "cli_abc", appSecret: "sec_1", pollMs: 45_000, mode: "poll", watchEnabled: true });
    assert.equal(store.config.feishu?.pollMs, 45_000);
    assert.equal(store.config.feishu?.watchEnabled, true);

    runtime.updatePlugin("feishu", { enabled: false });
    await runtime.feishu.whenSettled();
    assert.equal(store.config.feishu?.watchEnabled, true, "disabling plugin must not permanently flip watchEnabled=false");
    assert.equal(runtime.feishu.status().transport, "off");
  } finally {
    cleanup(store, dir, runtime);
  }
});

test("R9-02: Runtime.updatePlugin synchronously cancels source timers when a source plugin is disabled", () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  try {
    const rss = store.addSource({ name: "Feed", type: "rss", config: { url: "https://example.com/rss.xml" } });
    store.addMonitor({ name: "Watch RSS", intent: "i", sourceIds: [rss.id] });
    ensureSourceTimers(store, new Date(), 60_000, {
      isSourceEnabled: (type) => runtime.plugins.sourceEnabled(type),
    });
    assert.ok(runtime.timers().some((t) => t.key === `source:${rss.id}`));

    runtime.updatePlugin("rss", { enabled: false });
    assert.equal(
      runtime.timers().some((t) => t.key === `source:${rss.id}`),
      false,
      "disabling rss plugin must immediately cancel its source_poll timer",
    );

    runtime.updatePlugin("rss", { enabled: true });
    assert.equal(
      runtime.timers().some((t) => t.key === `source:${rss.id}`),
      true,
      "re-enabling rss plugin must immediately restore its source_poll timer",
    );
  } finally {
    cleanup(store, dir, runtime);
  }
});

test("R9-03: Chat decideApproval wakes runtime immediately when approving a pending outbox message", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  try {
    const parked = notifyNow(store, {
      title: "审批告警",
      body: "需要确认发送",
      requiresApproval: true,
    });
    assert.equal(parked.status, "pending_approval");

    let woke = 0;
    const origWake = runtime.wake.bind(runtime);
    runtime.wake = ((ids?: string[]) => {
      woke += 1;
      return origWake(ids);
    }) as typeof runtime.wake;

    // Exercise the chat orchestrator's decide_message tool wired by Runtime.
    const session = store.createChatSession("测试");
    const agent = (runtime as unknown as { getChatAgent: (sid: string) => any }).getChatAgent(session.id);
    const decideTool = agent.state.tools.find((t: { name: string }) => t.name === "decide_message");
    assert.ok(decideTool);
    const res = await decideTool.execute("1", { id: parked.id, decision: "approve" });
    assert.equal(res.isError, false);
    assert.equal(woke, 1, "approving an outbox message from chat must wake runtime immediately");
  } finally {
    cleanup(store, dir, runtime);
  }
});

test("R9-04: Runtime.cancelTask refuses to overwrite already terminal tasks", () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  try {
    const mon = store.addMonitor({ name: "M", intent: "i", sourceIds: ["arxiv-ai"] });
    const doneTask = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "done_1",
      title: "Completed Paper",
      url: "",
    })!;
    store.updateTask(doneTask.id, { status: "done", summary: "最终成稿" });

    assert.equal(runtime.cancelTask(doneTask.id, "stale_cancel"), false);
    assert.equal(store.getTask(doneTask.id)?.status, "done");
    assert.equal(store.getTask(doneTask.id)?.summary, "最终成稿");

    const queuedTask = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "q_1",
      title: "Queued Paper",
      url: "",
    })!;
    assert.equal(runtime.cancelTask(queuedTask.id, "user_cancelled"), true);
    assert.equal(store.getTask(queuedTask.id)?.status, "cancelled");
  } finally {
    cleanup(store, dir, runtime);
  }
});

test("R9-05: FeishuService WS mode enforces watchChats allowlist while still accepting owner verification codes", async () => {
  const { store, dir } = tempStore();
  const ingested: SourceItem[][] = [];
  let wsOpts: FeishuWsOptions | undefined;
  const service = new FeishuService(
    store,
    (_srcId, items) => {
      ingested.push(items);
    },
    {
      wsFactory: (opts) => {
        wsOpts = opts;
        const transport: FeishuWsTransport = {
          connected: true,
          async start() {
            opts.onReady?.();
            return true;
          },
          async stop() {},
        };
        return transport;
      },
      clientFactory: () =>
        ({
          appId: "cli_1",
          userName: async () => "Alice",
        }) as unknown as FeishuClient,
    },
  );
  try {
    service.updateConfig({
      appId: "cli_1",
      appSecret: "sec_1",
      mode: "ws",
      watchEnabled: true,
      watchChats: ["oc_allowed"],
    });
    await service.whenSettled();
    assert.ok(wsOpts);

    // Message from non-allowlisted chat must be dropped.
    await wsOpts.onMessage({
      messageId: "om_other",
      chatId: "oc_blocked",
      createTime: Date.now(),
      msgType: "text",
      text: "不该进入收件箱",
      senderType: "user",
      senderId: "ou_1",
    });
    assert.equal(ingested.length, 0);

    // Message from allowlisted chat must be ingested.
    await wsOpts.onMessage({
      messageId: "om_ok",
      chatId: "oc_allowed",
      createTime: Date.now(),
      msgType: "text",
      text: "重要群通知",
      senderType: "user",
      senderId: "ou_1",
    });
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0][0].externalId, "om_ok");
  } finally {
    service.stop();
    cleanup(store, dir);
  }
});

test("R9-06: FeishuService rebuilds client on appSecret rotation and survives userName lookup errors during WS ingest & verification", async () => {
  const { store, dir } = tempStore();
  const builtSecrets: string[] = [];
  const ingested: SourceItem[][] = [];
  let wsOpts: FeishuWsOptions | undefined;

  const service = new FeishuService(
    store,
    (_srcId, items) => {
      ingested.push(items);
    },
    {
      wsFactory: (opts) => {
        wsOpts = opts;
        return {
          connected: true,
          async start() {
            opts.onReady?.();
            return true;
          },
          async stop() {},
        };
      },
      clientFactory: ({ appId, appSecret }) => {
        builtSecrets.push(appSecret);
        return {
          appId,
          userName: async () => {
            throw new Error("missing contact:user.base:readonly scope");
          },
        } as unknown as FeishuClient;
      },
    },
  );
  try {
    store.config.feishu = { appId: "cli_1", appSecret: "sec_v1", mode: "ws", watchEnabled: true };
    store.saveConfig();
    assert.ok(service.client());
    assert.deepEqual(builtSecrets, ["sec_v1"]);

    // Rotate secret in config with same appId -> client() must rebuild with sec_v2.
    store.config.feishu = { appId: "cli_1", appSecret: "sec_v2", mode: "ws", watchEnabled: true };
    store.saveConfig();
    assert.ok(service.client());
    assert.deepEqual(builtSecrets, ["sec_v1", "sec_v2"]);

    service.start();
    await service.whenSettled();
    assert.ok(wsOpts);

    // Verification must succeed even if userName() throws permission error.
    const pending = service.startVerification();
    await wsOpts.onMessage({
      messageId: "om_verify",
      chatId: "oc_1",
      createTime: Date.now(),
      msgType: "text",
      text: `验证码 ${pending.code}`,
      senderType: "user",
      senderId: "ou_owner_99",
    });
    assert.equal(store.owner.bindings?.[0]?.id, "ou_owner_99");
    assert.equal(store.owner.bindings?.[0]?.verified, true);

    // Regular message must also be ingested even if userName() throws.
    await wsOpts.onMessage({
      messageId: "om_msg",
      chatId: "oc_1",
      createTime: Date.now(),
      msgType: "text",
      text: "群里告警",
      senderType: "user",
      senderId: "ou_someone",
    });
    assert.equal(ingested.length, 1);
    assert.match(ingested[0][0].abstract ?? "", /ou_someone/);
  } finally {
    service.stop();
    cleanup(store, dir);
  }
});

test("R9-07: FeishuService.checkSilentSocket ignores NaN createTime and still falls back to polling on silent socket", async () => {
  const { store, dir } = tempStore();
  const baseTime = Date.now() + 60_000;
  const service = new FeishuService(store, () => {}, {
    wsFactory: (opts) => ({
      connected: true,
      async start() {
        opts.onReady?.();
        return true;
      },
      async stop() {},
    }),
    clientFactory: ({ appId }) =>
      ({
        appId,
        listChats: async () => [{ chatId: "oc_1", name: "测试群" }],
        listMessages: async () => ({
          messages: [
            {
              messageId: "om_nan",
              chatId: "oc_1",
              createTime: Number.NaN,
              msgType: "text",
              text: "bad",
              senderType: "user",
            } satisfies FeishuMessage,
            {
              messageId: "om_real",
              chatId: "oc_1",
              createTime: baseTime,
              msgType: "text",
              text: "real",
              senderType: "user",
            } satisfies FeishuMessage,
          ],
          hasMore: false,
        }),
      }) as unknown as FeishuClient,
  });
  try {
    service.updateConfig({ appId: "cli_1", appSecret: "sec_1", defaultChatId: "oc_1", mode: "auto", watchEnabled: true });
    await service.whenSettled();
    assert.equal(service.status().transport, "ws");

    // Two strikes -> must fall back to poll even with a NaN createTime message present.
    assert.equal(await service.checkSilentSocket(), false);
    assert.equal(await service.checkSilentSocket(), true);
    assert.equal(service.status().transport, "poll");
  } finally {
    service.stop();
    cleanup(store, dir);
  }
});

test("R9-08: validateSummary and clampSummary guard NaN and non-positive maxChars safely", () => {
  const tooLong = "甲".repeat(8_050);
  assert.equal(validateSummary(tooLong, Number.NaN).ok, false, "NaN maxChars must fall back to SUMMARY_HARD_LIMIT instead of bypassing");
  assert.equal(validateSummary(tooLong, -10).ok, false);
  assert.equal(validateSummary("正常摘要", Number.NaN).ok, true);

  assert.equal(clampSummary("短摘要", Number.NaN), "短摘要");
  assert.equal(clampSummary("短摘要", 0), "短摘要");
  assert.equal(clampSummary("一二三四五六", 4), "一二三…");
});

test("R9-09: Runtime demo task respects monitor.maxSummaryChars", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { demoRunMs: 0, autoBackup: false });
  try {
    const mon = store.addMonitor({
      name: "精简演示",
      intent: "简洁摘要",
      sourceIds: ["arxiv-ai"],
      maxSummaryChars: 40,
    });
    const task = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "demo_short",
      title: "Very Long Paper Title For Demo Clamping",
      url: "https://example.com/1",
      abstract: "A".repeat(300),
    })!;
    const res = await (runtime as unknown as { runDemoTask: (t: typeof task) => Promise<{ summary?: string }> }).runDemoTask(task);
    assert.ok(res.summary);
    assert.ok(Array.from(res.summary).length <= 40, `expected <=40 chars, got ${Array.from(res.summary).length}`);
  } finally {
    cleanup(store, dir, runtime);
  }
});

test("R9-10: Runtime overDailyCap and chatCostSince accurately count estimated chat cost when provider omits cost.total", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  try {
    store.updateSettings({ dailyCostCapUsd: 0.01 });
    const session = store.createChatSession("花费统计");
    // Simulate a persisted assistant message whose usage has costUsd computed from estimateCostUsd fallback.
    store.addChat({
      id: "msg_cost_1",
      sessionId: session.id,
      role: "assistant",
      text: "回答内容",
      createdAt: new Date().toISOString(),
      usage: { inputTokens: 10_000, outputTokens: 5_000, costUsd: 0.015 },
    });
    const over = (runtime as unknown as { overDailyCap: (now: Date) => boolean }).overDailyCap(new Date());
    assert.equal(over, true, "chat spend must trip dailyCostCapUsd");

    // Also verify usage_report includes chat spend alongside run spend.
    const agent = (runtime as unknown as { getChatAgent: (sid: string) => any }).getChatAgent(session.id);
    const usageTool = agent.state.tools.find((t: { name: string }) => t.name === "usage_report");
    assert.ok(usageTool);
    const report = await usageTool.execute("1", { limit: 5 });
    assert.match(report.content[0].text, /\$0\.015000/);
  } finally {
    cleanup(store, dir, runtime);
  }
});
