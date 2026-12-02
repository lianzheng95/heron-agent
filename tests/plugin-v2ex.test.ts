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
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "../server/plugins/registry.js";
import { connectorById } from "../server/connectors.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { defaultVolumePolicy } from "../server/volume.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  V2exApiError,
  fetchV2exSourceItems,
  fetchV2exTopics,
  normalizeV2exTopics,
  parseV2exNode,
  testV2exConnection,
  v2exRequestJson,
} from "../server/plugins/builtin/v2ex.js";

function tempStore(prefix = "heron-v2ex-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("v2ex plugin: parseV2exNode normalizes slugs and URLs while rejecting invalid/traversal inputs", () => {
  assert.equal(parseV2exNode("programmer"), "programmer");
  assert.equal(parseV2exNode("go/create"), "create");
  assert.equal(parseV2exNode("/go/jobs/"), "jobs");
  assert.equal(parseV2exNode("https://www.v2ex.com/go/programmer?p=2"), "programmer");
  assert.equal(parseV2exNode("https://v2ex.com/go/apple#top"), "apple");
  assert.equal(parseV2exNode("node_v2-beta"), "node_v2-beta");
  assert.equal(parseV2exNode(""), undefined);
  assert.equal(parseV2exNode("../etc"), undefined);
  assert.equal(parseV2exNode("https://www.v2ex.com/t/12345"), undefined);
  assert.equal(parseV2exNode("bad node!"), undefined);
});

test("v2ex plugin: normalizeV2exTopics handles v1 arrays, v2 envelopes, filtering, dedupe, HTML fallback, and unsafe URLs", () => {
  const v1 = normalizeV2exTopics(
    [
      {
        id: 1001,
        title: "Low reply chat",
        replies: 2,
        content: "AI agent discussion",
        member: { username: "bob" },
        node: { name: "programmer", title: "程序员" },
        url: "https://www.v2ex.com/t/1001",
        created: 1764500000,
      },
      {
        id: 1002,
        title: "开源本地 Personal Agent 架构实践",
        replies: 48,
        content: "",
        content_rendered: "<p>使用 <b>Node.js</b> 与 SQLite 构建常驻代理<br/>支持插件化信息源。</p>",
        member: { username: "alice" },
        node: { name: "create", title: "分享创造" },
        url: "javascript:alert(1)",
        created: 1764501200,
      },
      // Duplicate id must be skipped.
      {
        id: 1002,
        title: "Duplicate entry",
        replies: 99,
        content: "Agent dup",
      },
    ],
    { minReplies: 10, query: "agent" },
  );

  assert.equal(v1.length, 1);
  assert.equal(v1[0].id, "1002");
  assert.equal(v1[0].url, "https://www.v2ex.com/t/1002", "unsafe URL must fall back to canonical topic URL");
  assert.equal(v1[0].author, "alice");
  assert.equal(v1[0].nodeName, "create");
  assert.equal(v1[0].nodeTitle, "分享创造");
  assert.match(v1[0].content, /Node\.js 与 SQLite/);
  assert.equal(v1[0].publishedAt, new Date(1764501200 * 1000).toISOString());

  // v2 envelope
  const v2 = normalizeV2exTopics(
    {
      success: true,
      result: [
        { id: 2001, title: "Rust 异步运行时对比", replies: 31, content: "tokio vs monoio", created: 1764502000 },
      ],
    },
    { fallbackNode: "rust" },
  );
  assert.equal(v2.length, 1);
  assert.equal(v2[0].id, "2001");
  assert.equal(v2[0].nodeName, "rust");
  assert.equal(v2[0].url, "https://www.v2ex.com/t/2001");

  // Error envelopes must raise V2exApiError
  assert.throws(
    () => normalizeV2exTopics({ success: false, message: "Invalid token" }),
    (err: unknown) => err instanceof V2exApiError && /Invalid token/.test(err.message),
  );
  assert.throws(
    () => normalizeV2exTopics({ status: "error", message: "Node not found" }),
    (err: unknown) => err instanceof V2exApiError && /Node not found/.test(err.message),
  );
});

test("v2ex plugin: v2exRequestJson retries 503/429, wraps 401/403/404/non-JSON, and enforces SSRF protection", async () => {
  let attempts = 0;
  let capturedAuth = "";
  const ok = await v2exRequestJson<{ success: boolean }>("/api/v2/nodes/programmer/topics?p=1", {
    token: "v2ex_pat_secret",
    useBearerToken: true,
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      capturedAuth = (init?.headers as Record<string, string>).authorization ?? "";
      if (attempts === 1) return new Response("bad gateway", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ success: true });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(ok.success, true);
  assert.equal(capturedAuth, "Bearer v2ex_pat_secret");

  await assert.rejects(
    () =>
      v2exRequestJson("/api/v2/nodes/programmer/topics", {
        token: "bad_tok",
        useBearerToken: true,
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof V2exApiError && err.status === 401 && /Token 无效/.test(err.message),
  );

  await assert.rejects(
    () =>
      v2exRequestJson("/api/topics/show.json?node_name=nonexistent", {
        nodeLabel: "nonexistent",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof V2exApiError && err.status === 404 && /nonexistent/.test(err.message),
  );

  await assert.rejects(
    () =>
      v2exRequestJson("/api/topics/hot.json", {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>cloudflare</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof V2exApiError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF check must reject loopback/private base URLs when skipPublicUrlCheck is false.
  await assert.rejects(
    () => v2exRequestJson("/api/topics/hot.json", { baseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("v2ex plugin: fetchV2exSourceItems routes hot/latest/node (v1 & v2) and testV2exConnection verifies endpoints", async () => {
  const seenUrls: string[] = [];
  const seenAuths: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    seenAuths.push((init?.headers as Record<string, string>)?.authorization ?? "");
    if (url.includes("/api/v2/nodes/")) {
      return jsonResp({
        success: true,
        result: [{ id: 8801, title: "v2 节点热门讨论", replies: 25, content: "详情", created: 1764505000 }],
      });
    }
    return jsonResp([
      {
        id: 7701,
        title: "2026 个人开发者技术栈调查",
        replies: 64,
        content: "讨论 TypeScript 与 SQLite",
        member: { username: "dev1" },
        node: { name: "programmer", title: "程序员" },
        url: "https://www.v2ex.com/t/7701",
        created: 1764503000,
      },
    ]);
  }) as typeof fetch;

  // 1. Hot feed (keyless v1)
  const hotItems = await fetchV2exSourceItems(
    { config: { feed: "hot", minReplies: 10, maxItems: 5 } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(hotItems.length, 1);
  assert.equal(hotItems[0].externalId, "v2ex:7701");
  assert.match(hotItems[0].title, /^\[程序员\] 2026 个人开发者/);
  assert.match(hotItems[0].abstract ?? "", /回复: 64/);
  assert.match(seenUrls[0], /\/api\/topics\/hot\.json$/);
  assert.equal(seenAuths[0], "");

  // 2. Node feed without token uses v1 show.json
  const nodeV1 = await fetchV2exSourceItems(
    { config: { feed: "node", node: "https://www.v2ex.com/go/programmer" } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(nodeV1.length, 1);
  assert.match(seenUrls[1], /\/api\/topics\/show\.json\?node_name=programmer$/);

  // 3. Node feed with token uses official v2 API with Bearer auth
  const nodeV2 = await fetchV2exSourceItems(
    { config: { feed: "node", node: "create" } },
    { token: "pat_v2_token" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(nodeV2.length, 1);
  assert.equal(nodeV2[0].externalId, "v2ex:8801");
  assert.match(seenUrls[2], /\/api\/v2\/nodes\/create\/topics\?p=1$/);
  assert.equal(seenAuths[2], "Bearer pat_v2_token");

  // 4. Node feed missing node rejects cleanly
  await assert.rejects(
    () => fetchV2exSourceItems({ config: { feed: "node" } }, {}, { fetchImpl: mockFetch, skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof V2exApiError && /缺少有效的节点名称/.test(err.message),
  );

  // 5. Connection test (keyless hot + authenticated v2 node)
  const { store, dir } = tempStore();
  try {
    const okHot = await testV2exConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okHot.ok, true);
    assert.match(okHot.message, /热门主题/);

    const okAuth = await testV2exConnection(
      { config: { token: "pat_v2_token", defaultNode: "create" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okAuth.ok, true);
    assert.match(okAuth.message, /API v2/);

    const bad = await testV2exConnection(
      { config: { token: "expired_tok" }, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      },
    );
    assert.equal(bad.ok, false);
    assert.match(bad.message, /Token 无效/);
  } finally {
    cleanup(store, dir);
  }
});

test("v2ex plugin: registry, weekly bucket, continuous volume, secret masking, isolation, hot-toggle, and Monitor JSON parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.ok(BUILTIN_PLUGINS.some((plugin) => plugin.id === "v2ex"));
    assert.equal(pluginForSourceType("v2ex")?.id, "v2ex");
    assert.equal(connectorById("v2ex")?.auth, "none");
    assert.equal(sourceLabel("v2ex", "V2EX 热门"), "V2EX");

    const source = store.addSource({
      name: "V2EX 程序员",
      type: "v2ex",
      config: { feed: "node", node: "programmer", minReplies: 5, maxItems: 10 },
    });
    const policy = defaultVolumePolicy([source.id], store.listSources());
    assert.equal(policy.mode, "continuous", "high-frequency community feed should default to continuous batching");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("v2ex", { config: { token: "secret-v2ex-token", defaultNode: "programmer" } });

    // Secret token must be masked in view().
    const view = plugins.view("v2ex");
    assert.ok(view);
    const tokenField = view.fields.find((field) => field.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined);
    const nodeField = view.fields.find((field) => field.key === "defaultNode");
    assert.equal(nodeField?.value, "programmer");

    // workerInstructionsFor must only include v2ex when enabled and matching the source plugin.
    const v2exPrompts = plugins.workerInstructionsFor("v2ex", plugins.availableToolNames()).join("\n");
    assert.match(v2exPrompts, /V2EX 社区插件/);
    assert.doesNotMatch(v2exPrompts, /Reddit 社区插件|YouTube 频道插件|GitHub 仓库动态插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /V2EX 社区插件/);

    // Invalid node tool call returns structured error without hitting network.
    const badNodeRes = await executeTool(store, { allowedTools: ["v2ex_topics"] }, "v2ex_topics", {
      feed: "node",
      node: "../etc",
    });
    assert.equal(badNodeRes.isError, true);
    assert.match(badNodeRes.content[0].text, /节点/);

    // Monitor JSON editor must accept v2ex_topics.
    const monitor = store.addMonitor({ name: "V2EX 工程实践追踪", intent: "筛选高质量工程实践帖", sourceIds: [source.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [source.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: policy,
        tools: ["v2ex_topics", "web_fetch"],
      }),
      monitor as any,
      [source as any],
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config.tools, ["v2ex_topics", "web_fetch"]);
    }

    // Hot-disable must block both source polling and tool execution.
    plugins.update("v2ex", { enabled: false });
    assert.doesNotMatch(plugins.workerInstructionsFor("v2ex", plugins.availableToolNames()).join("\n"), /V2EX 社区插件/);
    await assert.rejects(() => plugins.fetchSource(source), /已停用|禁用/);

    const toolRes = await executeTool(store, { allowedTools: ["v2ex_topics"] }, "v2ex_topics", { feed: "hot" });
    assert.equal(toolRes.isError, true);
    assert.match(toolRes.content[0].text, /停用|禁用/);
  } finally {
    cleanup(store, dir);
  }
});

test("v2ex plugin: HTTP endpoints POST /api/plugins/v2ex/sources and POST /api/sources validate and create sources", async () => {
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
    // 1. Create via plugin-specific endpoint with clamping
    const res1 = await fetch(`${base}/api/plugins/v2ex/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "V2EX 分享创造",
        feed: "node",
        node: "create",
        query: "AI",
        minReplies: 15,
        maxItems: 99,
      }),
    });
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "v2ex");
    assert.equal(body1.source.config.feed, "node");
    assert.equal(body1.source.config.node, "create");
    assert.equal(body1.source.config.minReplies, 15);
    assert.equal(body1.source.config.maxItems, 30, "maxItems must clamp to schema max 30");

    // 2. Create via generic /api/sources endpoint
    const res2 = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "v2ex",
        name: "V2EX 热门",
        feed: "hot",
        minReplies: 20,
        maxItems: 8,
      }),
    });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "v2ex");
    assert.equal(body2.source.config.feed, "hot");
    assert.equal(body2.source.config.minReplies, 20);

    // 3. Invalid select value for feed must be rejected with 400
    const resBad = await fetch(`${base}/api/plugins/v2ex/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "无效列表",
        feed: "invalid_mode",
      }),
    });
    assert.equal(resBad.status, 400);

    // 4. Verify fetchV2exTopics validation when feed=node without any node
    const missingNode = await fetchV2exTopics({ feed: "node" }, { skipPublicUrlCheck: true }).catch((e) => e);
    assert.ok(missingNode instanceof V2exApiError);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
