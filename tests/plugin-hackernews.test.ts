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
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { defaultVolumePolicy } from "../server/volume.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  HackerNewsApiError,
  fetchHackerNewsSourceItems,
  fetchHnStories,
  hnRequestJson,
  normalizeHnHits,
  testHackerNewsConnection,
} from "../server/plugins/builtin/hackernews.js";

function tempStore(prefix = "heron-hn-"): { store: Store; dir: string } {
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

test("hackernews plugin: normalizeHnHits filters invalid/duplicate/low-point hits, strips HTML, and falls back to HN URL", () => {
  const stories = normalizeHnHits(
    {
      hits: [
        { objectID: "100", title: "Low score", points: 5, num_comments: 1, url: "https://example.com/low" },
        {
          objectID: "200",
          title: "Show HN: Local Personal Agent",
          url: "https://example.com/agent",
          author: "alice",
          points: 240,
          num_comments: 85,
          created_at_i: 1764500000,
          story_text: "<p>Built with <b>Node 24</b> &amp; SQLite.</p>",
          _tags: ["story", "show_hn"],
        },
        // Duplicate objectID must be skipped.
        { objectID: "200", title: "Duplicate", points: 300 },
        // Ask HN without external url (or unsafe javascript: url) must fall back to HN discussion URL.
        {
          objectID: "201",
          title: "Ask HN: Best local-first architecture?",
          url: "javascript:alert(1)",
          author: "bob",
          points: 120,
          num_comments: 60,
          created_at: "2026-12-01T01:00:00Z",
        },
        // Missing title must be skipped.
        { objectID: "202", points: 500 },
      ],
    },
    { minPoints: 50, limit: 10 },
  );

  assert.equal(stories.length, 2);
  assert.equal(stories[0].id, "200");
  assert.equal(stories[0].url, "https://example.com/agent");
  assert.equal(stories[0].hnUrl, "https://news.ycombinator.com/item?id=200");
  assert.match(stories[0].text, /Built with Node 24/);
  assert.equal(stories[0].publishedAt, new Date(1764500000 * 1000).toISOString());

  assert.equal(stories[1].id, "201");
  assert.equal(stories[1].url, "https://news.ycombinator.com/item?id=201");
});

test("hackernews plugin: hnRequestJson retries transient 503/429, wraps non-JSON/HTTP errors, and blocks SSRF private URLs", async () => {
  // 1) Transient 503 then 429 recovers on 3rd attempt.
  let attempts = 0;
  const recovered = await hnRequestJson<{ hits: unknown[] }>("/search?tags=front_page", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("too many", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ hits: [] });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.deepEqual(recovered.hits, []);

  // 2) Exhausted 429 throws clear HackerNewsApiError.
  await assert.rejects(
    () =>
      hnRequestJson("/search", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("rate limit", { status: 429 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof HackerNewsApiError && err.status === 429 && /429/.test(err.message),
  );

  // 3) Non-JSON 200 throws HackerNewsApiError.
  await assert.rejects(
    () =>
      hnRequestJson("/search", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("<html>oops</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof HackerNewsApiError && /无法解析的 JSON/.test(err.message),
  );

  // 4) SSRF guard blocks loopback custom apiBaseUrl before fetch.
  await assert.rejects(
    () =>
      hnRequestJson("/search", {
        apiBaseUrl: "http://127.0.0.1:8080/api/v1",
        fetchImpl: (async () => {
          throw new Error("fetch must not execute for loopback address");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("hackernews plugin: fetchHnStories & fetchHackerNewsSourceItems build proper queries, validate search query, and produce stable dedupe keys", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    return jsonResp({
      hits: [
        {
          objectID: "42001",
          title: "SQLite in Node.js 24",
          url: "https://nodejs.org/sqlite",
          author: "dev",
          points: 310,
          num_comments: 92,
          created_at: "2026-12-01T00:30:00Z",
        },
      ],
    });
  }) as typeof fetch;
  const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

  // search mode requires non-empty query.
  await assert.rejects(
    () => fetchHackerNewsSourceItems({ config: { feed: "search", query: "" } }, {}, opts),
    (err: unknown) => err instanceof HackerNewsApiError && /关键词/.test(err.message),
  );

  // Show HN uses /search_by_date?tags=show_hn and numericFilters=points>=N.
  const items = await fetchHackerNewsSourceItems(
    { config: { feed: "show_hn", minPoints: 80, maxItems: 5 } },
    { defaultMinPoints: 50 },
    opts,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "hn:42001");
  assert.equal(items[0].url, "https://nodejs.org/sqlite");
  assert.match(items[0].abstract ?? "", /分数: 310/);
  assert.match(items[0].abstract ?? "", /news\.ycombinator\.com\/item\?id=42001/);
  assert.match(seenUrls[0], /\/search_by_date\?/);
  assert.match(seenUrls[0], /tags=show_hn/);
  assert.match(seenUrls[0], /numericFilters=points%3E%3D80/);

  // Explicit relevance search uses /search with query.
  await fetchHnStories({ feed: "search", query: "local agent", sortBy: "relevance", limit: 3 }, opts);
  assert.match(seenUrls[1], /\/search\?/);
  assert.match(seenUrls[1], /query=local\+agent/);
});

test("hackernews plugin: testHackerNewsConnection verifies live parsing and error reporting", async () => {
  const ok = await testHackerNewsConnection(
    { config: {} },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () =>
        jsonResp({
          hits: [{ objectID: "99", title: "Top Headline", points: 450, num_comments: 112 }],
        })) as typeof fetch,
    },
  );
  assert.equal(ok.ok, true);
  assert.match(ok.message, /Top Headline/);
  assert.match(ok.message, /450 分/);

  const bad = await testHackerNewsConnection(
    { config: {} },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => new Response("server error", { status: 500 })) as typeof fetch,
    },
  );
  assert.equal(bad.ok, false);
  assert.match(bad.message, /HTTP 500/);
});

test("hackernews plugin: registry, weekly label, continuous volume default, prompt isolation, hot-disable, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("hackernews")?.id, "hackernews");
    assert.equal(sourceLabel("hackernews", "HN"), "Hacker News");

    const hnSource = store.addSource({
      name: "HN Front Page",
      type: "hackernews",
      config: { feed: "front_page", minPoints: 100 },
    });
    const policy = defaultVolumePolicy([hnSource.id], [hnSource]);
    assert.equal(policy.mode, "continuous", "high-frequency HN feed should default to continuous capped batches");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const hnPrompts = plugins.workerInstructionsFor("hackernews", plugins.availableToolNames()).join("\n");
    assert.match(hnPrompts, /Hacker News 插件/);
    assert.doesNotMatch(hnPrompts, /GitHub 仓库动态插件|飞书|支付宝/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /Hacker News 插件/);

    // hn_search with empty query returns clean tool error.
    const emptySearch = await executeTool(store, { allowedTools: ["hn_search"] }, "hn_search", { query: "   " });
    assert.equal(emptySearch.isError, true);
    assert.match(emptySearch.content[0].text, /关键词/);

    // Disabling hackernews plugin blocks fetchSource and executeTool immediately.
    plugins.update("hackernews", { enabled: false });
    await assert.rejects(plugins.fetchSource(hnSource), /停用/);
    const blocked = await executeTool(store, { allowedTools: ["hn_top_stories"] }, "hn_top_stories", {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    // Frontend Monitor JSON config accepts hn_top_stories and hn_search.
    const monitor = store.addMonitor({ name: "Watch HN", intent: "AI engineering", sourceIds: [hnSource.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [hnSource.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["hn_top_stories", "hn_search"],
      }),
      monitor as any,
      [hnSource as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("hackernews plugin: POST /api/plugins/hackernews/sources and POST /api/sources validate and create sources", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // Invalid feed option -> 400.
    const badFeed = await fetch(`${base}/api/plugins/hackernews/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad Feed", feed: "jobs" }),
    });
    assert.equal(badFeed.status, 400);

    // Valid creation via plugin endpoint with clamping.
    const okPlugin = await fetch(`${base}/api/plugins/hackernews/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "HN Show", feed: "show_hn", minPoints: 120, maxItems: 99 }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "hackernews");
    assert.equal(body1.source.config.feed, "show_hn");
    assert.equal(body1.source.config.minPoints, 120);
    assert.equal(body1.source.config.maxItems, 30);

    // Valid creation via generic /api/sources endpoint.
    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "HN AI Search", type: "hackernews", feed: "search", query: "local agent", minPoints: 30 }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "hackernews");
    assert.equal(body2.source.config.feed, "search");
    assert.equal(body2.source.config.query, "local agent");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
