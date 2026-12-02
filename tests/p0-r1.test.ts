import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { executeTool } from "../server/gateway.js";
import { chatSystemPrompt, chatTools, type ChatToolContext } from "../server/pi.js";
import { listMemoryItems, recallMemories, recordMemoryItem } from "../server/memory-rsi.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0r1-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("P0-R1-01: gateway remember tool dual-writes to Memory RSI store", async () => {
  const { store, dir } = tempStore();
  try {
    const res = await executeTool(store, { allowedTools: ["remember"] }, "remember", {
      dimension: "interests",
      content: "持续追踪开源本地 AI Agent 与 SQLite 持久化记忆架构。",
    });
    assert.equal(res.isError, false);

    const rsiItems = listMemoryItems(store, { status: "active" });
    assert.equal(rsiItems.length, 1);
    assert.equal(rsiItems[0].layer, "semantic");
    assert.equal(rsiItems[0].dimension, "interests");
    assert.match(rsiItems[0].content, /SQLite 持久化记忆/);
  } finally {
    cleanup(store, dir);
  }
});

test("P0-R1-02: HTTP /api/memory/append and /api/tasks/:id/bookmark automatically feed Memory RSI", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Append profile via HTTP -> dual-writes semantic memory
    const appRes = await fetch(`${base}/api/memory/append`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dimension: "boundaries",
        content: "红线：绝不在未审批前对外发送钉钉或飞书群消息。",
      }),
    });
    assert.equal(appRes.status, 200);

    // 2. Bookmark a done task -> records L1 episodic bookmark signal
    const task = store.createManualTask({
      instruction: "分析 Agent 记忆论文",
      title: "Recursive Self-Improving Memory for Personal Agents",
      url: "https://arxiv.org/abs/2612.0001",
    });
    store.updateTask(task.id, { status: "done", summary: "提出了四层混合记忆架构与在线权重自适应算法。" });

    const bmOn = await fetch(`${base}/api/tasks/${encodeURIComponent(task.id)}/bookmark`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: true }),
    });
    assert.equal(bmOn.status, 200);

    // Unbookmarking must NOT add another entry
    const bmOff = await fetch(`${base}/api/tasks/${encodeURIComponent(task.id)}/bookmark`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: false }),
    });
    assert.equal(bmOff.status, 200);

    const items = listMemoryItems(store, { status: "active" });
    assert.equal(items.length, 2);
    assert.ok(items.some((m) => m.dimension === "boundaries" && m.sourceKind === "profile_sync"));
    assert.ok(items.some((m) => m.layer === "episodic" && m.sourceKind === "bookmark" && /Recursive Self-Improving/.test(m.content)));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});

test("P0-R1-03: chatSystemPrompt injects recalledMemory and chatTools exposes recall_memory", async () => {
  const { store, dir } = tempStore();
  try {
    recordMemoryItem(store, {
      content: "早高峰用高德地图监控通勤路况，超 45 分钟提前提醒。",
      dimension: "interests",
      layer: "semantic",
      tags: ["commute", "amap"],
    });

    const prompt = chatSystemPrompt(store.state, {
      recalledMemory: "- [语义/interests] 早高峰用高德地图监控通勤路况，超 45 分钟提前提醒。",
    });
    assert.match(prompt, /动态记忆召回（Memory RSI/);
    assert.match(prompt, /高德地图监控通勤路况/);

    const stubCtx: ChatToolContext = {
      getState: () => store.state,
      save: () => undefined,
      createMonitor: () => { throw new Error("unused"); },
      updateMonitor: () => undefined,
      addSource: () => { throw new Error("unused"); },
      listPendingApprovals: () => [],
      decideApproval: () => undefined,
      readProfile: () => ({ profile: "" }),
      updateProfile: () => "",
      buildDigest: () => "",
      getTask: () => undefined,
      recallMemory: (query, limit) =>
        recallMemories(store, { query, limit }).results.map((h) => ({
          layer: h.item.layer,
          dimension: h.item.dimension,
          content: h.item.content,
          score: h.score,
        })),
    };

    const tools = chatTools(stubCtx);
    const recallTool = tools.find((t) => t.name === "recall_memory");
    assert.ok(recallTool, "chat orchestrator must expose recall_memory tool");

    const okRes = (await recallTool.execute("call-1", { query: "高德通勤" } as any, undefined as any, undefined as any)) as any;
    assert.equal(okRes.isError, false);
    assert.match(okRes.content[0].text, /45 分钟/);

    const emptyRes = (await recallTool.execute("call-2", { query: "  " } as any, undefined as any, undefined as any)) as any;
    assert.equal(emptyRes.isError, true);
  } finally {
    cleanup(store, dir);
  }
});
