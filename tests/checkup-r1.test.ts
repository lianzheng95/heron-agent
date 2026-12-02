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
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS } from "../server/plugins/registry.js";
import { chatTools } from "../server/pi.js";
import { parseIcsEvents, resolveCalendarUrl } from "../server/plugins/builtin/calendar.js";
import { parseRssItems } from "../server/plugins/builtin/rss.js";
import { describeMonitor, toolListLabel } from "../server/core.js";
import { workerEnv } from "../server/worker-env.js";
import { formatToolResultForTrace } from "../server/task-worker.js";
import { createMemoryNotifier, listOutbox } from "../server/outbox.js";
import type { Monitor, Source } from "../server/types.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-checkup-r1-"));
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

// Sample 1: Plugin context isolation under default (unrestricted) monitor bundle
test("R1-01: default monitor bundle keeps workerInstructions scoped to its source plugin", () => {
  const { dir, store } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("wechat", { enabled: true });
    plugins.update("alipay", { enabled: true });
    plugins.update("feishu", { enabled: true });
    plugins.update("calendar", { enabled: true });
    plugins.update("arxiv", { enabled: true });

    const defaultTools = plugins.allowedToolNames(undefined);
    assert.ok(defaultTools.includes("alipay_transactions"));
    assert.ok(defaultTools.includes("feishu_send_message"));

    const wechatOnly = plugins.workerInstructionsFor("wechat", defaultTools, { explicitTools: false }).join("\n");
    assert.match(wechatOnly, /微信/);
    assert.doesNotMatch(wechatOnly, /支付宝/);
    assert.doesNotMatch(wechatOnly, /飞书/);
    assert.doesNotMatch(wechatOnly, /arXiv/);

    // Explicit narrowing to include a Feishu tool on a WeChat monitor opts into Feishu instructions.
    const explicit = plugins.workerInstructionsFor("wechat", ["wechat_recent", "feishu_send_message"], {
      explicitTools: true,
    }).join("\n");
    assert.match(explicit, /微信/);
    assert.match(explicit, /飞书/);
  } finally {
    cleanup(store, dir);
  }
});

// Sample 2: Chat orchestrator dynamically exposes enabled plugin tools and hides disabled ones
test("R1-02: chat orchestrator dynamically syncs tools with enabled plugins", () => {
  const { dir, store } = fixture();
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  try {
    runtime.plugins.update("wechat", { enabled: true });
    runtime.plugins.update("alipay", { enabled: true });
    runtime.plugins.update("calendar", { enabled: true });
    runtime.plugins.update("feishu", { enabled: false });
    runtime.plugins.update("web", { tools: { web_fetch: false } });

    const available = runtime.plugins.availableToolNames();
    const specs = BUILTIN_PLUGINS.flatMap((plugin) =>
      runtime.plugins.enabled(plugin.id)
        ? plugin.tools
            .filter((t) => available.includes(t.name))
            .map((t) => ({
              name: t.name,
              label: t.label,
              description: t.description,
              parameters: t.parameters,
              pluginId: plugin.id,
            }))
        : [],
    );

    const tools = chatTools({
      getState: () => store.state,
      save: () => store.saveConfig(),
      createMonitor: () => {
        throw new Error("unused");
      },
      updateMonitor: () => undefined,
      addSource: () => {
        throw new Error("unused");
      },
      listPendingApprovals: () => [],
      decideApproval: () => undefined,
      readProfile: () => ({ profile: "" }),
      updateProfile: () => "",
      buildDigest: () => "",
      getTask: () => undefined,
      pluginTools: specs,
    });
    const names = new Set(tools.map((t) => t.name));

    // New source/capability plugin tools are exposed to Chat orchestrator
    assert.ok(names.has("calendar_upcoming"));
    assert.ok(names.has("calendar_search"));
    assert.ok(names.has("wechat_recent"));
    assert.ok(names.has("wechat_search"));
    assert.ok(names.has("alipay_transactions"));
    assert.ok(names.has("alipay_summary"));
    assert.ok(names.has("citations_lookup"));
    assert.ok(names.has("github_search_code"));

    // Disabled plugin tools and disabled individual tools are omitted
    assert.equal(names.has("feishu_send_message"), false);
    assert.equal(names.has("feishu_doc"), false);
    assert.equal(names.has("fetch_url"), false, "fetch_url omitted when web_fetch is disabled");
    assert.equal(names.has("remember"), false, "remember is covered by update_profile in chat");
  } finally {
    cleanup(store, dir, runtime);
  }
});

// Sample 3: Calendar ICS nested VALARM preservation & calendar source URL fallback
test("R1-03: ICS parser ignores nested VALARM fields and calendar tools fall back to calendar source URL", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:evt-design-review@heron",
    "DTSTART:20261201T090000Z",
    "DTEND:20261201T100000Z",
    "SUMMARY:Heron 架构评审会",
    "DESCRIPTION:讨论插件系统与常驻编排器对齐",
    "LOCATION:Room 302",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT15M",
    "SUMMARY:Alarm",
    "DESCRIPTION:This is an event reminder",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const events = parseIcsEvents(ics, { sourceId: "cal-1" });
  assert.equal(events.length, 1);
  assert.equal(events[0].title, "Heron 架构评审会");
  assert.equal(events[0].description, "讨论插件系统与常驻编排器对齐");
  assert.equal(events[0].location, "Room 302");

  const { dir, store } = fixture();
  try {
    assert.equal(resolveCalendarUrl({ config: {}, store }), "");
    store.addSource({
      name: "工作日历",
      type: "calendar",
      config: { url: "https://calendar.example.com/work.ics", maxItems: 10 },
    });
    assert.equal(resolveCalendarUrl({ config: {}, store }), "https://calendar.example.com/work.ics");
    assert.equal(
      resolveCalendarUrl({ config: { icsUrl: "https://calendar.example.com/plugin.ics" }, store }),
      "https://calendar.example.com/plugin.ics",
    );
  } finally {
    cleanup(store, dir);
  }
});

// Sample 4: RSS/Atom parser with multiple <link> tags and typed <summary>/<content>
test("R1-04: RSS/Atom parser selects alternate link and extracts typed text nodes without [object Object]", () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Engineering Releases</title>
  <entry>
    <id>tag:example.com,2026:release-1</id>
    <title type="text">Heron v0.7 Released</title>
    <link rel="replies" type="application/atom+xml" href="https://example.com/releases/1/comments.xml" />
    <link rel="alternate" type="text/html" href="https://example.com/releases/1" />
    <summary type="html">&lt;p&gt;Full plugin system and RSI loop.&lt;/p&gt;</summary>
    <updated>2026-11-30T12:00:00Z</updated>
  </entry>
</feed>`;

  const items = parseRssItems(atom, 5);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, "https://example.com/releases/1");
  assert.equal(items[0].title, "Heron v0.7 Released");
  assert.equal(items[0].abstract, "Full plugin system and RSI loop.");
  assert.equal(items[0].publishedAt, "2026-11-30T12:00:00Z");
  assert.doesNotMatch(items[0].url, /\[object Object\]/);
  assert.doesNotMatch(items[0].abstract ?? "", /\[object Object\]/);
});

// Sample 5: POST /api/plugins/:id/sources platform type selection & field validation
test("R1-05: plugin source creation API validates required fields, URL schemes, and multi-type selection", async () => {
  const { dir, store } = fixture();
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  try {
    runtime.plugins.update("wechat", { enabled: true });
    await withServer(store, runtime, async (baseUrl) => {
      // Multi-type webhook plugin honors requested platform type
      const slackRes = await fetch(`${baseUrl}/api/plugins/webhook/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Team Slack", type: "slack" }),
      });
      assert.equal(slackRes.status, 200);
      const slackJson = (await slackRes.json()) as { ok: boolean; source: Source; endpoint: string };
      assert.equal(slackJson.source.type, "slack");
      assert.ok(slackJson.endpoint.includes("/api/hooks/"));

      // Reject unknown source type for webhook plugin
      const badTypeRes = await fetch(`${baseUrl}/api/plugins/webhook/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Invalid", type: "rss" }),
      });
      assert.equal(badTypeRes.status, 400);

      // Reject missing required URL on RSS plugin
      const missingUrlRes = await fetch(`${baseUrl}/api/plugins/rss/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Empty RSS" }),
      });
      assert.equal(missingUrlRes.status, 400);

      // Reject non-http(s) URL scheme on RSS plugin
      const badUrlRes = await fetch(`${baseUrl}/api/plugins/rss/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Evil RSS", url: "javascript:alert(1)" }),
      });
      assert.equal(badUrlRes.status, 400);

      // Reject missing required local path on WeChat plugin
      const missingPathRes = await fetch(`${baseUrl}/api/plugins/wechat/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Missing Path" }),
      });
      assert.equal(missingPathRes.status, 400);
    });
  } finally {
    cleanup(store, dir, runtime);
  }
});

// Sample 6: describeMonitor Feishu channel & plugin-era toolListLabel
test("R1-06: describeMonitor reports Feishu channel and toolListLabel reflects enabled plugins", () => {
  assert.match(toolListLabel(undefined), /已启用插件/);
  assert.doesNotMatch(toolListLabel(undefined), /全部只读工具/);

  const source: Source = { id: "src_feishu_watch", name: "飞书（实时监听）", type: "feishu", config: { watch: true } };
  const monitor: Monitor = {
    id: "mon_feishu",
    name: "群消息总结",
    intent: "总结重要决议",
    sourceIds: [source.id],
    enabled: true,
    createdAt: "2026-11-30T00:00:00.000Z",
    volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 50 },
    output: { channel: "feishu", chatId: "oc_abc123", notify: "approval" },
  };
  const prose = describeMonitor(monitor, [source]).join("\n");
  assert.match(prose, /飞书会话/);
  assert.doesNotMatch(prose, /应用内的结果列表/);
  assert.match(prose, /发送前需要你点一下批准/);
});

// Sample 7: Provider switching model consistency & per-user key injection in workerEnv
test("R1-07: updateSettings keeps valid model on provider switch and workerEnv uses per-user key override", () => {
  const { dir, store } = fixture();
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  const prevDeepseek = process.env.DEEPSEEK_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;
  try {
    runtime.updateSettings({ provider: "deepseek", model: "deepseek-flash" });
    assert.equal(store.getSettings().provider, "deepseek");
    assert.equal(store.getSettings().model, "deepseek-flash");

    // Switching provider while client still sends old provider's model must not leave mismatched model
    runtime.updateSettings({ provider: "anthropic", model: "deepseek-flash" });
    assert.equal(store.getSettings().provider, "anthropic");
    assert.notEqual(store.getSettings().model, "deepseek-flash");
    assert.match(store.getSettings().model, /^claude-/);

    // Per-user API key override isolates worker environment from another user's process.env key
    const envAlice = workerEnv("deepseek", { PATH: "/usr/bin", DEEPSEEK_API_KEY: "sk-global-bob" }, "sk-user-alice");
    assert.equal(envAlice.DEEPSEEK_API_KEY, "sk-user-alice");
  } finally {
    if (prevDeepseek === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevDeepseek;
    if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    cleanup(store, dir, runtime);
  }
});

// Sample 8: Worker trace tool result serialization
test("R1-08: formatToolResultForTrace extracts Pi content blocks instead of [object Object]", () => {
  const piResult = {
    content: [
      { type: "text", text: "Found 2 matching papers" },
      { type: "text", text: "1. Agentic RSI" },
    ],
    details: { via: "gateway" },
  };
  const formatted = formatToolResultForTrace(piResult);
  assert.equal(formatted, "Found 2 matching papers\n1. Agentic RSI");
  assert.doesNotMatch(formatted, /\[object Object\]/);

  const structured = formatToolResultForTrace({ count: 3, ok: true });
  assert.equal(structured, JSON.stringify({ count: 3, ok: true }));
  assert.equal(formatToolResultForTrace("plain text"), "plain text");
  assert.equal(formatToolResultForTrace(undefined), "");
});

// Sample 9: Deleting a monitor terminates active worker child processes via runtime.cancelTask
test("R1-09: DELETE /api/monitors/:id cancels active tasks through runtime.cancelTask and kills worker", async () => {
  const { dir, store } = fixture();
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  try {
    const monitor = store.addMonitor({
      name: "待删除监控",
      intent: "测试删除时终止运行中的 worker",
      sourceIds: ["arxiv-ai"],
    });
    const task = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "ext-kill-test",
      title: "Running paper",
      url: "https://arxiv.org/abs/2611.99999",
      status: "running",
    })!;
    const session = store.createSession({ monitorId: monitor.id, title: monitor.name, taskIds: [task.id] });
    store.assignTasksToSession([task.id], session.id);

    let killed = false;
    const fakeChild = {
      kill() {
        killed = true;
        return true;
      },
    };
    // Simulate an in-flight worker tracked by Runtime.active
    (runtime as unknown as { active: Map<string, unknown> }).active.set(task.id, fakeChild);

    await withServer(store, runtime, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/monitors/${monitor.id}`, { method: "DELETE" });
      assert.equal(res.status, 200);
    });

    assert.equal(killed, true, "in-flight worker child process must be killed when its monitor is deleted");
    const updatedTask = store.getTask(task.id)!;
    assert.equal(updatedTask.status, "cancelled");
    assert.equal(updatedTask.cancelReason, "monitor_deleted");
    const refreshedSession = store.getSession(session.id)!;
    assert.equal(refreshedSession.cancelledCount, 1);
    assert.equal(refreshedSession.status, "done");
  } finally {
    cleanup(store, dir, runtime);
  }
});

// Sample 10: One-off task outbox delivery + store.searchTasks wildcard escaping
test("R1-10: completed one-off tasks write to outbox and store.searchTasks escapes LIKE wildcards", async () => {
  const { dir, store } = fixture();
  const notifier = createMemoryNotifier();
  const runtime = new Runtime(store, { notifier, autoBackup: false, demoRunMs: 10, tickMs: 25, outboxWindowMs: 0 });
  try {
    runtime.updateSettings({ demoMode: true });
    const manual = store.createManualTask({
      instruction: "帮我整理 50% 增长率的季度报告",
      title: "50% 增长率分析",
    });
    store.insertTask({
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "ext-other",
      title: "普通论文标题",
      url: "https://arxiv.org/abs/2611.00002",
      status: "done",
    });

    // LIKE wildcard escaping in store.searchTasks
    const percentMatches = store.searchTasks("%");
    assert.equal(percentMatches.length, 1);
    assert.equal(percentMatches[0].id, manual.id);
    assert.equal(store.searchTasks("_").length, 0);

    // Run demo worker on the manual (one-off) task and verify outbox record is created
    runtime.start();
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const current = store.getTask(manual.id);
      if (current?.status === "done" && listOutbox(store, 20).some((row) => row.taskId === manual.id)) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    runtime.stop();

    const finished = store.getTask(manual.id)!;
    assert.equal(finished.status, "done");
    const outboxRows = listOutbox(store, 20).filter((row) => row.taskId === manual.id);
    assert.equal(outboxRows.length, 1, "completed one-off task must produce an outbox record");
    assert.equal(outboxRows[0].title, "任务结果");
  } finally {
    cleanup(store, dir, runtime);
  }
});
