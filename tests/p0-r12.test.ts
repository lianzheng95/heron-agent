import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../server/store.js";
import { executeTool, redactToolArgs } from "../server/gateway.js";
import { chatTools } from "../server/pi.js";
import { ingestItems, queryEvents, routeEventsToMonitor } from "../server/events.js";
import { resolveWechatInsideRoot } from "../server/plugins/builtin/wechat.js";
import { resolveAlipayInsideRoot } from "../server/plugins/builtin/alipay.js";

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("P0-R12-1: gateway redacts sensitive tool args in SQLite audit logs and eliminates bare fetch calls", async () => {
  const masked = redactToolArgs({
    query: "agent memory",
    limit: 5,
    apiKey: "sk-live-123",
    nested: {
      password: "secret-password",
      headers: { authorization: "Bearer tok", safe: "ok" },
    },
    items: [{ token: "t1", label: "keep" }],
  }) as Record<string, any>;

  assert.equal(masked.query, "agent memory");
  assert.equal(masked.limit, 5);
  assert.equal(masked.apiKey, "[REDACTED]");
  assert.equal(masked.nested.password, "[REDACTED]");
  assert.equal(masked.nested.headers.authorization, "[REDACTED]");
  assert.equal(masked.nested.headers.safe, "ok");
  assert.equal(masked.items[0].token, "[REDACTED]");
  assert.equal(masked.items[0].label, "keep");

  // Verify executeTool persists redacted args into tool_calls audit table.
  const dir = mkTempDir("heron-p0r12-gw-");
  const store = new Store(dir);
  try {
    await executeTool(
      store,
      { allowedTools: ["web_fetch"] },
      "web_fetch",
      { url: "", token: "super-secret-token", nested: { appSecret: "sec-999" } },
    );
    const logged = store.listToolCalls(1)[0];
    assert.ok(logged);
    const parsedArgs = JSON.parse(logged.args ?? "{}") as Record<string, any>;
    assert.equal(parsedArgs.token, "[REDACTED]");
    assert.equal(parsedArgs.nested.appSecret, "[REDACTED]");
    assert.doesNotMatch(logged.args ?? "", /super-secret-token|sec-999/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Verify server/gateway.ts has zero bare `fetch(` calls left.
  const gwSrc = fs.readFileSync(path.join(process.cwd(), "server", "gateway.ts"), "utf8");
  assert.doesNotMatch(gwSrc, /\bawait\s+fetch\s*\(/);
  assert.match(gwSrc, /fetchWithSafeRedirects\(/);
  assert.match(gwSrc, /readBoundedResponseText\(/);
});

test("P0-R12-2: chat list_inbox and list_tasks expose real IDs so route_inbox_item and get_task chain reliably", async () => {
  const dir = mkTempDir("heron-p0r12-pi-");
  const store = new Store(dir);
  try {
    const source = store.getSource("arxiv-ai")!;
    ingestItems(store, source, [
      {
        externalId: "arxiv:2612.09999",
        title: "Self-Verifying Personal Agents",
        url: "https://arxiv.org/abs/2612.09999",
        abstract: "Abstract text",
      },
    ]);
    const monitor = store.addMonitor({
      name: "Agent 研究",
      intent: "关注个人助理研究",
      sourceIds: [source.id],
    });
    const manualTask = store.createManualTask({
      title: "检查季度汇总",
      instruction: "汇总本周进展",
    });

    const tools = chatTools({
      getState: () => store.state,
      save: () => store.saveConfig(),
      createMonitor: (input) => store.addMonitor(input as any),
      updateMonitor: (id, patch) => store.updateMonitor(id, patch),
      addSource: (input) => store.addSource(input),
      listPendingApprovals: () => [],
      decideApproval: () => undefined,
      readProfile: () => ({ profile: "" }),
      updateProfile: () => "",
      buildDigest: () => "",
      getTask: (id) => store.getTask(id),
      listInbox: (q) => queryEvents(store, { limit: q.limit ?? 10, status: q.status }),
      routeInbox: (eventIds, monitorId) => routeEventsToMonitor(store, eventIds, monitorId),
    });

    const listInbox = tools.find((t) => t.name === "list_inbox")!;
    const routeInbox = tools.find((t) => t.name === "route_inbox_item")!;
    const listTasks = tools.find((t) => t.name === "list_tasks")!;
    const getTask = tools.find((t) => t.name === "get_task")!;

    const inboxRes = (await listInbox.execute("c1", { limit: 10 })) as { content: Array<{ text: string }> };
    const eventIdMatch = inboxRes.content[0].text.match(/\[id:\s*(evt_[^\]]+)\]/);
    assert.ok(eventIdMatch, `list_inbox must include [id: evt_...], got: ${inboxRes.content[0].text}`);

    const routedRes = (await routeInbox.execute("c2", {
      eventId: eventIdMatch[1],
      monitor: monitor.name,
    })) as { content: Array<{ text: string }>; isError?: boolean };
    assert.equal(routedRes.isError, false);
    assert.match(routedRes.content[0].text, /Agent 研究/);

    const tasksRes = (await listTasks.execute("c3", { limit: 10 })) as { content: Array<{ text: string }> };
    assert.match(tasksRes.content[0].text, new RegExp(`\\[id:\\s*${manualTask.id}\\]`));

    const gotRes = (await getTask.execute("c4", { id: manualTask.id })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    assert.equal(gotRes.isError, false);
    assert.match(gotRes.content[0].text, /检查季度汇总/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-R12-3: wechat and alipay resolveInsideRoot enforce realpath symlink containment", async () => {
  const base = mkTempDir("heron-p0r12-offline-");
  const root = path.join(base, "exports");
  const outside = path.join(base, "outside");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const insideFile = path.join(root, "chat.txt");
  const outsideFile = path.join(outside, "leak.csv");
  fs.writeFileSync(insideFile, "hello", "utf8");
  fs.writeFileSync(outsideFile, "secret", "utf8");

  const linkDir = path.join(root, "escape");
  fs.symlinkSync(outside, linkDir, process.platform === "win32" ? "junction" : "dir");
  const escapedTarget = path.join(linkDir, "leak.csv");

  try {
    // Valid inside file succeeds for both plugins.
    const okWechat = await resolveWechatInsideRoot(root, insideFile);
    assert.equal(path.basename(okWechat), "chat.txt");
    const okAlipay = await resolveAlipayInsideRoot(root, insideFile);
    assert.equal(path.basename(okAlipay), "chat.txt");

    // Escaping symlink/junction target is rejected by both plugins.
    await assert.rejects(() => resolveWechatInsideRoot(root, escapedTarget), /超出/);
    await assert.rejects(() => resolveAlipayInsideRoot(root, escapedTarget), /超出/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("P0-R12-4: Sidebar surfaces bulk-intent errors and avoids dual-highlighting monitors on global inbox view", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "web", "src", "Sidebar.tsx"), "utf8");

  assert.match(src, /const \[intentError, setIntentError\] = useState\(""\);/);
  assert.match(src, /setIntentError\(error instanceof Error \? error\.message : String\(error\)\);/);
  assert.match(src, /\{intentError && <div className="config-error" role="alert">\{intentError\}<\/div>\}/);
  assert.match(src, /const active = activeMonitorId === row\.id && view === "monitor";/);
});
