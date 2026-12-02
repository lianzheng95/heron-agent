import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store } from "../server/store.js";
import { buildMonitorBundle, cloneMonitor, importMonitorBundle } from "../server/portable.js";
import { consolidateMemoryRsi, getMemoryItem, listMemoryItems, recallMemories } from "../server/memory-rsi.js";
import { answerOnboarding, startOnboarding } from "../server/onboarding.js";
import { buildUserApp } from "../server/user-app.js";
import { Runtime } from "../server/runtime.js";
import { nowIso } from "../server/clock.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0-r3-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("P0-R3-01: portable monitor bundle exports/imports plugin sources & tools, omits local-path/push, and clone preserves group/maxSummaryChars", () => {
  const { store, dir } = tempStore();
  try {
    const fx = store.addSource({
      name: "USD/CNY 汇率",
      type: "finance_fx",
      config: { market: "fx", base: "USD", quote: "CNY", belowThreshold: 7.15, alertOnly: true },
    });
    const gh = store.addSource({
      name: "Next.js Releases",
      type: "github",
      config: { repo: "vercel/next.js", mode: "releases", maxItems: 5 },
    });
    const localNotes = store.addSource({
      name: "本机 Obsidian 笔记",
      type: "obsidian",
      config: { path: "/Users/alice/PrivateVault" },
    });
    const mon = store.addMonitor({
      name: "汇率与开源追踪",
      intent: "关注汇率低于 7.15 和框架发布",
      sourceIds: [fx.id, gh.id, localNotes.id],
      tools: ["fx_rates", "github_repo_releases"],
      group: "个人助手",
      maxSummaryChars: 280,
    });

    const bundle = buildMonitorBundle(store, mon.id);
    assert.deepEqual(
      bundle.sources.map((s) => s.type),
      ["finance_fx", "github"],
    );
    assert.equal(bundle.sources[0].config.belowThreshold, 7.15);
    assert.equal(bundle.sources[1].config.repo, "vercel/next.js");
    assert.deepEqual(bundle.omittedSources, ["本机 Obsidian 笔记"]);
    assert.ok(!JSON.stringify(bundle).includes("PrivateVault"));

    // Import into a fresh store
    const { store: targetStore, dir: targetDir } = tempStore();
    try {
      const imported = importMonitorBundle(targetStore, JSON.parse(JSON.stringify(bundle)));
      assert.equal(imported.sources.length, 2);
      assert.equal(imported.sources[0].config.belowThreshold, 7.15);
      assert.equal(imported.sources[1].config.repo, "vercel/next.js");
      assert.deepEqual(imported.monitor.tools, ["fx_rates", "github_repo_releases"]);
      assert.equal(imported.monitor.group, "个人助手");
      assert.equal(imported.monitor.maxSummaryChars, 280);

      // Invalid plugin config in bundle is still rejected
      assert.throws(
        () =>
          importMonitorBundle(targetStore, {
            version: 1,
            monitor: { name: "bad", intent: "check" },
            sources: [{ type: "github", name: "missing repo", config: {} }],
          }),
        /需要填写/,
      );
      // Local-path sources cannot be imported
      assert.throws(
        () =>
          importMonitorBundle(targetStore, {
            version: 1,
            monitor: { name: "bad2", intent: "check" },
            sources: [{ type: "obsidian", name: "vault", config: { path: "/etc" } }],
          }),
        /不支持导入的来源类型/,
      );
    } finally {
      cleanup(targetStore, targetDir);
    }

    // cloneMonitor preserves group and maxSummaryChars
    const cloned = cloneMonitor(store, mon.id);
    assert.equal(cloned.group, "个人助手");
    assert.equal(cloned.maxSummaryChars, 280);
  } finally {
    cleanup(store, dir);
  }
});

test("P0-R3-02: consolidateMemoryRsi never leaves dangling superseded_by chains and recallMemories prioritizes pinned/boundaries past 1000 rows", () => {
  const { store, dir } = tempStore();
  try {
    const stamp = nowIso();
    // Insert 3 near-duplicate items directly so they appear in order:
    // a (episodic, low conf, newest), b (core, high conf), c (episodic, lowest conf, oldest).
    // Without `if (drop.id === a.id) break;`, `a` gets superseded by `b`, then continues and supersedes `c` with `superseded_by = a`!
    const insertRaw = (
      id: string,
      layer: string,
      content: string,
      conf: number,
      updatedAt: string,
      pinned = 0,
      dim = "interests",
    ) => {
      store.db.run(
        `INSERT INTO memory_items (
           id, layer, dimension, status, content, content_hash, entity_keys_json, tags_json,
           source_kind, monitor_id, confidence, salience, decay_rate, access_count, evidence_count,
           pinned, superseded_by, merged_from_json, embedding_json, created_at, updated_at, last_accessed_at
         ) VALUES (?, ?, ?, 'active', ?, ?, '[]', '[]', 'observation', NULL, ?, ?, 0.03, 1, 1, ?, NULL, '[]', NULL, ?, ?, ?)`,
        id,
        layer,
        dim,
        content,
        `hash_${id}`,
        conf,
        conf,
        pinned,
        updatedAt,
        updatedAt,
        updatedAt,
      );
    };

    insertRaw("mem_a", "episodic", "长期关注 Rust 异步运行时 Tokio 性能优化方案", 0.65, "2026-12-01T10:03:00.000Z", 0);
    insertRaw("mem_b", "core", "长期关注 Rust 异步运行时 Tokio 性能优化", 0.95, "2026-12-01T10:02:00.000Z", 0);
    insertRaw("mem_c", "episodic", "长期关注 Rust 异步运行时 Tokio 性能优化细节", 0.5, "2026-12-01T10:01:00.000Z", 0);

    consolidateMemoryRsi(store);

    const a = getMemoryItem(store, "mem_a")!;
    const b = getMemoryItem(store, "mem_b")!;
    const c = getMemoryItem(store, "mem_c")!;
    assert.equal(b.status, "active");
    assert.equal(a.status, "superseded");
    assert.equal(a.supersededBy, "mem_b");
    assert.equal(c.status, "superseded");
    // Crucially, `c` must point to active `mem_b`, NOT dead `mem_a`!
    assert.equal(c.supersededBy, "mem_b");
    assert.ok(b.evidenceCount >= 3);

    // Scale test: insert 1005 older episodic rows, then 1 boundary item inserted last.
    // recallMemories must still surface the boundary item despite >1000 rows in memory_items.
    store.db.transaction(() => {
      for (let i = 0; i < 1005; i += 1) {
        insertRaw(
          `mem_bulk_${i}`,
          "episodic",
          `日常观察记录编号 ${i} 无关噪声内容`,
          0.5,
          "2026-01-01T00:00:00.000Z",
          0,
          "interests",
        );
      }
      insertRaw(
        "mem_bound_guard",
        "core",
        "严格禁止在未经确认时向外部群自动发消息",
        0.95,
        stamp,
        1,
        "boundaries",
      );
    });

    const recalled = recallMemories(store, { query: "群消息发送规则", limit: 5, recordTrace: false });
    assert.ok(
      recalled.results.some((r) => r.item.id === "mem_bound_guard"),
      "pinned boundary memory must never be dropped past 1000 rows",
    );
  } finally {
    cleanup(store, dir);
  }
});

test("P0-R3-03: conversational onboarding, direct /api/onboarding, and /api/identity/import seed Memory RSI core layer", async () => {
  const { store, dir } = tempStore();
  try {
    // 1. Conversational onboarding
    startOnboarding(store);
    await answerOnboarding(store, "小明");
    await answerOnboarding(store, "我是独立全栈工程师，主要做 AI Agent 工具", {
      ask: async () => ({
        dimension: "goals",
        note: "今年目标是将 Heron 打磨成高星开源项目",
        nextQuestion: null,
      }),
    });

    const coreAfterChat = listMemoryItems(store, { layer: "core", status: "active" });
    assert.ok(coreAfterChat.some((m) => m.dimension === "identity" && m.content.includes("独立全栈工程师")));
    assert.ok(coreAfterChat.some((m) => m.dimension === "goals" && m.content.includes("高星开源项目")));

    // 2. Direct POST /api/onboarding & POST /api/identity/import
    const { store: store2, dir: dir2 } = tempStore();
    const runtime2 = new Runtime(store2, { autoBackup: false });
    try {
      const app = express();
      app.use(express.json());
      app.use(buildUserApp(store2, runtime2));
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const port = (server.address() as import("node:net").AddressInfo).port;
      try {
        const r1 = await fetch(`http://127.0.0.1:${port}/api/onboarding`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Alice",
            interests: "深度关注本地优先 AI 与开源数据库",
            boundaries: "夜间 23 点后不推送非紧急通知",
          }),
        });
        assert.equal(r1.status, 200);
        const itemsAfterDirect = listMemoryItems(store2, { layer: "core", status: "active" });
        assert.ok(itemsAfterDirect.some((m) => m.dimension === "interests" && m.content.includes("本地优先 AI")));
        assert.ok(itemsAfterDirect.some((m) => m.dimension === "boundaries" && m.pinned));

        const r2 = await fetch(`http://127.0.0.1:${port}/api/identity/import`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            includeProfile: true,
            card: {
              version: 1,
              owner: { name: "Bob" },
              profile: [
                "# USER.md — 用户画像",
                "",
                "## 身份与场景",
                "",
                "## 长期目标与项目",
                "",
                "## 关注领域与信息源",
                "",
                "## 输出偏好",
                "- 始终先给 TLDR 结论再展开细节",
                "",
                "## 边界与约束",
                "",
              ].join("\n"),
            },
          }),
        });
        assert.equal(r2.status, 200);
        const itemsAfterImport = listMemoryItems(store2, { layer: "core", status: "active" });
        assert.ok(itemsAfterImport.some((m) => m.dimension === "output" && m.content.includes("TLDR")));
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      await runtime2.stop();
      cleanup(store2, dir2);
    }
  } finally {
    cleanup(store, dir);
  }
});
