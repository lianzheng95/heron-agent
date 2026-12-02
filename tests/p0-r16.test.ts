import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import test from "node:test";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { appendProfileEntry } from "../server/memory.js";
import { listMemoryItems, recordMemoryItem } from "../server/memory-rsi.js";
import { amapRequestJson } from "../server/plugins/builtin/amap.js";
import {
  clearWebpageDiffCache,
  fetchWebpageDiffSourceItems,
  webpageDiffPlugin,
} from "../server/plugins/builtin/webpage-diff.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestServer(store: Store, runtime: Runtime): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("p0-r16: POST /api/identity/import archives removed profile facts in Memory RSI & RSI routes validate sourceKind/matchedVia", async () => {
  const dir = makeTempDir("heron-p0-r16-api-");
  const store = new Store(dir);
  const runtime = new Runtime(store);
  const srv = await startTestServer(store, runtime);
  try {
    // Seed an existing USER.md fact + Memory RSI core item
    appendProfileEntry(store, "boundaries", "旧约束：不要发周末提醒");
    recordMemoryItem(store, {
      content: "旧约束：不要发周末提醒",
      dimension: "boundaries",
      layer: "core",
      sourceKind: "profile_sync",
    });

    // Import an identity card replacing USER.md with a brand-new boundary
    const newProfile = [
      "# USER.md — 用户画像",
      "",
      "## 身份与场景",
      "- 新身份：独立开发者",
      "",
      "## 长期目标与项目",
      "",
      "## 关注领域与信息源",
      "",
      "## 输出偏好",
      "",
      "## 边界与约束",
      "- 新约束：只发送工作日汇总",
      "",
    ].join("\n");

    const importRes = await fetch(`${srv.baseUrl}/api/identity/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        includeProfile: true,
        card: {
          version: 1,
          owner: { name: "Alice" },
          profile: newProfile,
        },
      }),
    });
    assert.equal(importRes.status, 200);

    const active = listMemoryItems(store, { status: "active", limit: 50 });
    const archived = listMemoryItems(store, { status: "archived", limit: 50 });
    assert.equal(
      active.some((m) => m.content.includes("旧约束：不要发周末提醒")),
      false,
      "old removed profile fact must NOT linger as active ghost in Memory RSI after identity import",
    );
    assert.equal(
      archived.some((m) => m.content.includes("旧约束：不要发周末提醒")),
      true,
      "old removed profile fact must be archived on identity import",
    );
    assert.equal(
      active.some((m) => m.content.includes("新约束：只发送工作日汇总")),
      true,
      "newly imported profile fact must be recorded active in Memory RSI",
    );

    // Invalid sourceKind must be rejected with 400
    const badRec = await fetch(`${srv.baseUrl}/api/memory/rsi/record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "测试记忆", sourceKind: "totally_bogus_kind" }),
    });
    assert.equal(badRec.status, 400);

    // Valid record + invalid matchedVia on feedback must be rejected with 400
    const goodRec = await fetch(`${srv.baseUrl}/api/memory/rsi/record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "测试记忆条目", sourceKind: "observation", confidence: "not-a-number" }),
    });
    assert.equal(goodRec.status, 200);
    const recJson = (await goodRec.json()) as { item: { id: string } };

    const badFb = await fetch(`${srv.baseUrl}/api/memory/rsi/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ memoryId: recJson.item.id, signal: "helpful", matchedVia: "unknown_strategy" }),
    });
    assert.equal(badFb.status, 400);
  } finally {
    await srv.close();
    await runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("p0-r16: amapRequestJson redacts apiKey on non-PluginHttpError failures such as SSRF SafeFetchError", async () => {
  const secretKey = "amap-live-secret-998877";
  await assert.rejects(
    () =>
      amapRequestJson(
        "/v3/geocode/geo",
        { address: "北京市海淀区" },
        {
          apiBaseUrl: "http://127.0.0.1:9999",
          apiKey: secretKey,
          // Keep SSRF check enabled so assertPublicUrl throws SafeFetchError containing the full URL with ?key=
          skipPublicUrlCheck: false,
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.includes(secretKey), false, "raw AMAP apiKey must never leak in SafeFetchError");
      return true;
    },
  );
});

test("p0-r16: webpage_diff isolates snapshotCache per user/source scope so multiple monitors on the same URL never swallow updates", async () => {
  clearWebpageDiffCache();
  let pageVersion = 1;
  const mockFetch: typeof fetch = (async () => {
    const html = `<html><head><title>Pricing</title></head><body><main>Plan v${pageVersion}</main></body></html>`;
    return new Response(html, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", etag: `"v${pageVersion}"` },
    });
  }) as typeof fetch;

  try {
    const url = "https://example.com/pricing";
    // User A polls v1 -> gets baseline
    const itemsA1 = await fetchWebpageDiffSourceItems(
      { id: "src_a", config: { url } },
      {},
      { scopeKey: "userA::src_a", fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(itemsA1.length, 1);
    assert.match(itemsA1[0].title, /网页基线/);

    // User B polls the SAME URL -> must ALSO get baseline (not suppressed by User A's cache!)
    const itemsB1 = await fetchWebpageDiffSourceItems(
      { id: "src_b", config: { url } },
      {},
      { scopeKey: "userB::src_b", fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(itemsB1.length, 1);
    assert.match(itemsB1[0].title, /网页基线/);

    // Page changes to v2 -> BOTH User A and User B must independently receive `[网页变更]`
    pageVersion = 2;
    const itemsA2 = await fetchWebpageDiffSourceItems(
      { id: "src_a", config: { url } },
      {},
      { scopeKey: "userA::src_a", fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    const itemsB2 = await fetchWebpageDiffSourceItems(
      { id: "src_b", config: { url } },
      {},
      { scopeKey: "userB::src_b", fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(itemsA2.length, 1);
    assert.match(itemsA2[0].title, /网页变更/);
    assert.equal(itemsB2.length, 1);
    assert.match(itemsB2[0].title, /网页变更/);

    // Verify plugin manifest source.fetch wires store.dir + source.id scope
    const srcText = fs.readFileSync(path.resolve("server/plugins/builtin/webpage-diff.ts"), "utf8");
    assert.match(srcText, /scopeKey:\s*`\$\{store\?\.dir \?\? ""\}::\$\{source\.id\}`/);
    assert.ok(webpageDiffPlugin.source?.fetch);
  } finally {
    clearWebpageDiffCache();
  }
});

test("p0-r16: App Chat preserves onError banner without wiping it, prevents concurrent send, and guards openChat async race", () => {
  const source = fs.readFileSync(path.resolve("web/src/App.tsx"), "utf8");
  // Prevent concurrent double-send while streaming
  assert.match(source, /const send = async \(text: string\) => \{\s*if \(!text\.trim\(\) \|\| streamingRef\.current\) return;/);
  // onError must keep error visible instead of immediately calling syncActiveSession()
  assert.match(
    source,
    /onError: \(message\) => \{\s*slashOverlayRef\.current = true;\s*updateAssistant\([\s\S]*?stopStreaming\(\);\s*void refresh\(\);\s*\},/,
  );
  // openChat must check active session before setMessages
  assert.match(
    source,
    /const list = await getChatMessages\(id\);\s*if \(chatSessionRef\.current === id && !pendingNewChatRef\.current\) \{\s*setMessages\(list\);\s*\}/,
  );
});
