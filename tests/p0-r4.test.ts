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
import {
  listMemoryItems,
  memoryRsiStats,
  recallMemories,
  recordMemoryItem,
} from "../server/memory-rsi.js";
import { listProfileRevisions } from "../server/memory.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0-r4-"));
  return { store: new Store(dir), dir };
}

async function startTestApp(): Promise<{
  store: Store;
  runtime: Runtime;
  base: string;
  close: () => Promise<void>;
}> {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    store,
    runtime,
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.stop();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("P0-R4-01: POST/PATCH/PUT /api/monitors accept all 95+ plugin tools and reject unknown tool names", async () => {
  const ctx = await startTestApp();
  try {
    const pluginTools = ["github_repo_releases", "fx_rates", "amap_route", "feishu_doc", "imap_recent"];

    // 1. POST /api/monitors with plugin tools
    const createRes = await fetch(`${ctx.base}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "插件工具全量测试",
        intent: "用插件工具跟踪动态",
        sourceIds: ["arxiv-ai"],
        tools: pluginTools,
      }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as { ok: boolean; monitor: { id: string; tools: string[] } };
    assert.deepEqual(created.monitor.tools, pluginTools);

    // 2. PATCH /api/monitors/:id with new plugin tool
    const patchRes = await fetch(`${ctx.base}/api/monitors/${encodeURIComponent(created.monitor.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tools: ["uptime_check", "package_vulns"] }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as { ok: boolean; monitor: { tools: string[] } };
    assert.deepEqual(patched.monitor.tools, ["uptime_check", "package_vulns"]);

    // 3. PUT /api/monitors/:id (used by Web UI MonitorEditor Save)
    const putRes = await fetch(`${ctx.base}/api/monitors/${encodeURIComponent(created.monitor.id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "插件工具全量测试",
        enabled: true,
        sourceIds: ["arxiv-ai"],
        intent: "用插件工具跟踪动态",
        tools: ["calendar_upcoming", "wechat_recent", "alipay_summary", "steam_app_details"],
      }),
    });
    assert.equal(putRes.status, 200);
    const replaced = (await putRes.json()) as { ok: boolean; monitor: { tools: string[] } };
    assert.deepEqual(replaced.monitor.tools, [
      "calendar_upcoming",
      "wechat_recent",
      "alipay_summary",
      "steam_app_details",
    ]);

    // 4. Unknown tool still rejected with 400
    const badRes = await fetch(`${ctx.base}/api/monitors/${encodeURIComponent(created.monitor.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tools: ["totally_fake_tool"] }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    await ctx.close();
  }
});

test("P0-R4-02: editing, deleting, overwriting, and restoring USER.md syncs Memory RSI and prevents deleted ghosts", async () => {
  const ctx = await startTestApp();
  try {
    // 1. Append a boundary entry -> enters USER.md and Memory RSI (pinned)
    const addRes = await fetch(`${ctx.base}/api/memory/append`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dimension: "boundaries",
        content: "绝不在周末上午推送工作通知",
      }),
    });
    assert.equal(addRes.status, 200);
    const added = (await addRes.json()) as { entries: Array<{ dimension: string; line: number; text: string }> };
    const entry = added.entries.find((e) => e.dimension === "boundaries" && e.text.includes("周末上午"));
    assert.ok(entry);

    // 2. Edit the entry -> old text archived, new text active in Memory RSI
    const editRes = await fetch(`${ctx.base}/api/memory/entry`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dimension: entry.dimension,
        line: entry.line,
        text: "绝不在周日全天推送工作通知",
      }),
    });
    assert.equal(editRes.status, 200);
    const edited = (await editRes.json()) as { entries: Array<{ dimension: string; line: number; text: string }> };
    const activeAfterEdit = listMemoryItems(ctx.store, { status: "active" });
    assert.ok(!activeAfterEdit.some((m) => m.content.includes("周末上午")), "old text must be archived on edit");
    assert.ok(activeAfterEdit.some((m) => m.content.includes("周日全天")), "new text must be recorded on edit");

    // 3. Delete the edited boundary -> must NOT be recalled anymore (pinned cleared & archived)
    const updatedEntry = edited.entries.find((e) => e.dimension === "boundaries" && e.text.includes("周日全天"));
    assert.ok(updatedEntry);
    const delRes = await fetch(
      `${ctx.base}/api/memory/entry?dimension=${encodeURIComponent(updatedEntry.dimension)}&line=${updatedEntry.line}`,
      { method: "DELETE" },
    );
    assert.equal(delRes.status, 200);
    const recalledAfterDelete = recallMemories(ctx.store, { query: "工作通知规则", recordTrace: false });
    assert.ok(
      !recalledAfterDelete.results.some((r) => r.item.content.includes("周日全天")),
      "deleted boundary must not linger as an active ghost in Memory RSI",
    );

    // 4. Restore previous revision -> restored boundary returns to active Memory RSI
    const revisions = listProfileRevisions(ctx.store);
    assert.ok(revisions.length > 0);
    const restoreRes = await fetch(`${ctx.base}/api/memory/revisions/${encodeURIComponent(revisions[0].name)}/restore`, {
      method: "POST",
    });
    assert.equal(restoreRes.status, 200);
    const activeAfterRestore = listMemoryItems(ctx.store, { status: "active" });
    assert.ok(
      activeAfterRestore.some((m) => m.content.includes("周日全天")),
      "restoring a USER.md revision must re-sync restored entries into Memory RSI",
    );
  } finally {
    await ctx.close();
  }
});

test("P0-R4-03: runChat records memory_rsi in turn context.memoryFiles without double-counting retrievals", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  try {
    recordMemoryItem(store, {
      content: "关注高德通勤拥堵与 USD/CNY 汇率波动",
      dimension: "interests",
      layer: "semantic",
      sourceKind: "observation",
      confidence: 0.9,
    });
    const beforeRetrievals = memoryRsiStats(store).retrievals;

    // Trigger chat without API key so it runs the fast deterministic path after building context
    const session = store.createChatSession("记忆追踪测试");
    await runtime.chat("帮我看看今天的 USD/CNY 汇率", () => {}, session.id);

    const messages = store.listChat(10, session.id);
    const assistant = messages.find((m) => m.role === "assistant");
    assert.ok(assistant);
    assert.ok(
      assistant.context?.memoryFiles.includes("memory_rsi"),
      `expected memory_rsi in turn context.memoryFiles, got: ${JSON.stringify(assistant.context?.memoryFiles)}`,
    );
    const afterRetrievals = memoryRsiStats(store).retrievals;
    assert.equal(afterRetrievals - beforeRetrievals, 1, "turn must record exactly one Memory RSI retrieval trace");
  } finally {
    await runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
