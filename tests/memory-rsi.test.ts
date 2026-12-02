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
import { memoryPack, readProfile } from "../server/memory.js";
import {
  DEFAULT_RSI_WEIGHTS,
  consolidateMemoryRsi,
  effectiveSalience,
  getMemoryItem,
  getRsiWeights,
  listMemoryItems,
  memoryRsiStats,
  normalizeEntityKeys,
  normalizeTags,
  recallMemories,
  recordMemoryFeedback,
  recordMemoryItem,
  tokenizeForMemory,
} from "../server/memory-rsi.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-memrsi-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("memory-rsi: bilingual tokenizer, entity key extraction, and tag normalization", () => {
  const toks = tokenizeForMemory("关注 Agent 架构与 USD/CNY 汇率波动");
  assert.ok(toks.includes("agent"));
  assert.ok(toks.includes("关注"));
  assert.ok(toks.includes("架构"));
  assert.ok(toks.includes("汇率"));

  const entities = normalizeEntityKeys(["Repo:OpenAI/Swarm"], "盯着 USD/CNY 和 $BTC 以及 monitor:m1");
  assert.ok(entities.includes("repo:openai/swarm"));
  assert.ok(entities.includes("fx:usd/cny"));
  assert.ok(entities.includes("ticker:btc"));
  assert.ok(entities.includes("monitor:m1"));

  const tags = normalizeTags(["#AI"], "每天早上汇总 #论文 与 #work/ops");
  assert.ok(tags.includes("ai"));
  assert.ok(tags.includes("论文"));
  assert.ok(tags.includes("work/ops"));
});

test("memory-rsi: exact reinforcement, near-duplicate merge, and contradiction superseding", () => {
  const { store, dir } = tempStore();
  try {
    // 1. Fresh insert
    const r1 = recordMemoryItem(store, {
      content: "用户偏好简洁的技术摘要，突出关键实验指标与开源仓库地址。",
      dimension: "output",
      tags: ["summary"],
    });
    assert.equal(r1.action, "inserted");
    assert.equal(r1.item.evidenceCount, 1);

    // 2. Exact canonical hash hit reinforces instead of duplicating
    const r2 = recordMemoryItem(store, {
      content: "用户偏好简洁的技术摘要，突出关键实验指标与开源仓库地址",
      dimension: "output",
      tags: ["tech"],
    });
    assert.equal(r2.action, "reinforced");
    assert.equal(r2.item.id, r1.item.id);
    assert.equal(r2.item.evidenceCount, 2);
    assert.ok(r2.item.confidence > r1.item.confidence);
    assert.ok(r2.item.tags.includes("tech"));

    // 3. Near-duplicate merges into existing memory
    const r3 = recordMemoryItem(store, {
      content: "用户偏好简洁的技术摘要，突出关键实验指标与开源仓库地址并附上结论。",
      dimension: "output",
    });
    assert.equal(r3.action, "merged");
    assert.equal(r3.item.id, r1.item.id);
    assert.equal(r3.item.evidenceCount, 3);
    assert.match(r3.item.content, /附上结论/);

    // 4. Contradiction / correction supersedes older item on overlapping entity key
    const oldPref = recordMemoryItem(store, {
      content: "每天使用 repo:heron-agent/heron 追踪英文新闻。",
      dimension: "interests",
      entityKeys: ["repo:heron-agent/heron"],
    });
    assert.equal(oldPref.action, "inserted");

    const corrected = recordMemoryItem(store, {
      content: "不再用 repo:heron-agent/heron 追踪英文新闻，改为只盯中文技术社区。",
      dimension: "interests",
      entityKeys: ["repo:heron-agent/heron"],
      sourceKind: "user_correction",
    });
    assert.equal(corrected.action, "superseded");
    assert.deepEqual(corrected.affectedIds, [oldPref.item.id]);
    const oldAfter = getMemoryItem(store, oldPref.item.id);
    assert.equal(oldAfter?.status, "superseded");
    assert.equal(oldAfter?.supersededBy, corrected.item.id);
  } finally {
    cleanup(store, dir);
  }
});

test("memory-rsi: hybrid exact + semantic recall always surfaces boundaries and exact entities", () => {
  const { store, dir } = tempStore();
  try {
    recordMemoryItem(store, {
      content: "红线：绝不在未获确认的情况下向外部群聊自动发送消息。",
      dimension: "boundaries",
      layer: "core",
    });
    recordMemoryItem(store, {
      content: "盯紧 USD/CNY 汇率，低于 7.15 时提醒换汇。",
      dimension: "interests",
      entityKeys: ["fx:usd/cny"],
    });
    recordMemoryItem(store, {
      content: "深入研究开源本地 AI Agent 的持久化记忆与调度架构。",
      dimension: "goals",
      embedding: [0.9, 0.1, 0.0],
    });
    recordMemoryItem(store, {
      content: "周末喜欢去公园慢跑和喝手冲咖啡。",
      dimension: "identity",
      embedding: [0.0, 0.0, 1.0],
    });

    // Exact entity + boundary recall
    const fxRecall = recallMemories(store, {
      query: "帮我看看今天 USD/CNY 换汇窗口",
      entityKeys: ["fx:usd/cny"],
      limit: 5,
    });
    assert.ok(fxRecall.results.length >= 2);
    assert.ok(fxRecall.results.some((r) => r.item.dimension === "boundaries" && r.matchKind === "exact_boundary"));
    assert.ok(fxRecall.results.some((r) => r.item.entityKeys.includes("fx:usd/cny") && r.matchKind === "exact_entity"));

    // Dense embedding hybrid recall boosts matching vector item above unrelated hobby
    const semRecall = recallMemories(store, {
      query: "持久记忆",
      queryEmbedding: [0.95, 0.05, 0.0],
      includeBoundaries: false,
      limit: 3,
    });
    assert.equal(semRecall.results.length, 1);
    assert.match(semRecall.results[0].item.content, /持久化记忆/);

    // memoryPack integrates [MEMORY_RSI] when query is supplied
    const pack = memoryPack(store, { query: "USD/CNY 汇率" });
    assert.ok(pack.files.includes("memory_rsi"));
    assert.match(pack.text, /\[MEMORY_RSI\]/);
    assert.match(pack.text, /7\.15/);
  } finally {
    cleanup(store, dir);
  }
});

test("memory-rsi: consolidation promotes L1->L2->L3 USER.md, archives decayed L1, and RSI feedback tunes weights", () => {
  const { store, dir } = tempStore();
  try {
    const t0 = new Date("2026-10-01T00:00:00Z");
    const tLater = new Date("2026-12-01T00:00:00Z"); // 61 days later

    // High-confidence reinforced episode -> should promote to L2 and L3 USER.md
    const strong = recordMemoryItem(store, {
      content: "长期推进 Heron 开源个人助理项目的插件生态与稳定性建设。",
      dimension: "goals",
      layer: "episodic",
      confidence: 0.85,
      salience: 0.85,
      now: tLater,
    });
    recordMemoryItem(store, {
      content: "长期推进 Heron 开源个人助理项目的插件生态与稳定性建设",
      dimension: "goals",
      layer: "episodic",
      now: tLater,
    });

    // Old weak episode -> should decay and be archived
    const stale = recordMemoryItem(store, {
      content: "临时顺手看了一眼某场已结束的发布会。",
      dimension: "interests",
      layer: "episodic",
      confidence: 0.4,
      salience: 0.4,
      decayRate: 0.05,
      now: t0,
    });
    assert.ok(effectiveSalience(stale.item, tLater) < 0.18);

    // Pinned boundary -> must NEVER decay or archive
    const boundary = recordMemoryItem(store, {
      content: "严禁上传本地敏感账单文件到任何外部服务。",
      dimension: "boundaries",
      layer: "episodic",
      now: t0,
    });

    const cons = consolidateMemoryRsi(store, { syncToProfile: true, now: tLater });
    assert.ok(cons.promotedToSemantic.includes(strong.item.id));
    assert.ok(cons.promotedToProfile.includes(strong.item.id));
    assert.ok(cons.archivedIds.includes(stale.item.id));
    assert.equal(cons.archivedIds.includes(boundary.item.id), false);
    assert.match(readProfile(store), /Heron 开源个人助理/);

    // RSI feedback tunes weights within safe bounds and updates item state
    const beforeW = getRsiWeights(store);
    assert.equal(beforeW.exact, DEFAULT_RSI_WEIGHTS.exact);
    const fb1 = recordMemoryFeedback(store, {
      memoryId: strong.item.id,
      signal: "helpful",
      matchedVia: "semantic",
      note: "非常准确",
    });
    assert.ok(fb1.weights.semantic > beforeW.semantic);

    const fb2 = recordMemoryFeedback(store, {
      memoryId: stale.item.id,
      signal: "outdated",
    });
    assert.ok(fb2.weights.recency > fb1.weights.recency);

    const stats = memoryRsiStats(store);
    assert.equal(stats.feedback.helpful, 1);
    assert.equal(stats.feedback.outdated, 1);
    assert.ok(listMemoryItems(store, { status: "archived" }).some((m) => m.id === stale.item.id));
  } finally {
    cleanup(store, dir);
  }
});

test("memory-rsi: HTTP endpoints /api/memory/rsi/* work end-to-end", async () => {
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
    // 1. Record via HTTP
    const recRes = await fetch(`${base}/api/memory/rsi/record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "每天早上 8:30 通过高德地图检查上班通勤路况。",
        dimension: "interests",
        tags: ["commute", "amap"],
        confidence: 0.82,
      }),
    });
    assert.equal(recRes.status, 200);
    const recBody = (await recRes.json()) as { ok: boolean; action: string; item: { id: string } };
    assert.equal(recBody.ok, true);
    assert.equal(recBody.action, "inserted");

    // 2. Recall via HTTP
    const recallRes = await fetch(`${base}/api/memory/rsi/recall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "早上通勤路况", limit: 5 }),
    });
    assert.equal(recallRes.status, 200);
    const recallBody = (await recallRes.json()) as { ok: boolean; retrievalId: string; results: Array<{ item: { id: string } }> };
    assert.equal(recallBody.ok, true);
    assert.equal(recallBody.results.length, 1);
    assert.equal(recallBody.results[0].item.id, recBody.item.id);

    // 3. Feedback via HTTP
    const fbRes = await fetch(`${base}/api/memory/rsi/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        memoryId: recBody.item.id,
        retrievalId: recallBody.retrievalId,
        signal: "helpful",
        matchedVia: "hybrid",
      }),
    });
    assert.equal(fbRes.status, 200);

    // Invalid signal -> 400
    const badFb = await fetch(`${base}/api/memory/rsi/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ memoryId: recBody.item.id, signal: "bogus" }),
    });
    assert.equal(badFb.status, 400);

    // 4. GET overview + POST consolidate
    const listRes = await fetch(`${base}/api/memory/rsi`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { ok: boolean; stats: { total: number; feedback: { helpful: number } } };
    assert.equal(listBody.ok, true);
    assert.equal(listBody.stats.total, 1);
    assert.equal(listBody.stats.feedback.helpful, 1);

    const consRes = await fetch(`${base}/api/memory/rsi/consolidate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ syncToProfile: false }),
    });
    assert.equal(consRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
