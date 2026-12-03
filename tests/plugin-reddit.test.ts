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
  RedditApiError,
  fetchRedditSourceItems,
  normalizeRedditListing,
  parseSubreddit,
  redditRequestJson,
  searchRedditPosts,
  testRedditConnection,
} from "../server/plugins/builtin/reddit.js";

function tempStore(prefix = "heron-reddit-"): { store: Store; dir: string } {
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

test("reddit plugin: parseSubreddit normalizes names and URLs while rejecting invalid/traversal inputs", () => {
  assert.equal(parseSubreddit("LocalLLaMA"), "LocalLLaMA");
  assert.equal(parseSubreddit("r/MachineLearning"), "MachineLearning");
  assert.equal(parseSubreddit("/r/node/hot"), "node");
  assert.equal(parseSubreddit("https://www.reddit.com/r/LocalLLaMA/top/?t=week"), "LocalLLaMA");
  assert.equal(parseSubreddit("https://old.reddit.com/r/rust/"), "rust");
  assert.equal(parseSubreddit(""), undefined);
  assert.equal(parseSubreddit("a"), undefined);
  assert.equal(parseSubreddit("../etc"), undefined);
  assert.equal(parseSubreddit("bad name!"), undefined);
});

test("reddit plugin: normalizeRedditListing skips stickied/low-score/duplicate posts and guards unsafe URLs", () => {
  const posts = normalizeRedditListing(
    {
      data: {
        children: [
          { data: { id: "pin1", subreddit: "LocalLLaMA", title: "Weekly Megathread", score: 500, stickied: true, permalink: "/r/LocalLLaMA/comments/pin1/x/" } },
          { data: { id: "low1", subreddit: "LocalLLaMA", title: "Low score", score: 3, stickied: false, permalink: "/r/LocalLLaMA/comments/low1/x/" } },
          {
            data: {
              id: "ok1",
              subreddit: "LocalLLaMA",
              title: "Running 32B Agents Locally",
              author: "alice",
              score: 420,
              num_comments: 95,
              link_flair_text: "Discussion",
              selftext: "Benchmark details for local agent loops.",
              permalink: "/r/LocalLLaMA/comments/ok1/running/",
              url: "javascript:alert(1)",
              created_utc: 1764500000,
              stickied: false,
            },
          },
          // Duplicate id must be skipped.
          { data: { id: "ok1", subreddit: "LocalLLaMA", title: "Dup", score: 999, permalink: "/r/LocalLLaMA/comments/ok1/running/" } },
        ],
      },
    },
    { minScore: 20, includeStickied: false, query: "agent" },
  );

  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, "ok1");
  assert.equal(posts[0].url, "https://www.reddit.com/r/LocalLLaMA/comments/ok1/running/", "unsafe url must fall back to permalink");
  assert.equal(posts[0].publishedAt, new Date(1764500000 * 1000).toISOString());
});

test("reddit plugin: redditRequestJson uses oauth host with token, retries 503/429, wraps 401/403/404/non-JSON, and blocks SSRF", async () => {
  let capturedUrl = "";
  let capturedAuth = "";
  let attempts = 0;
  const ok = await redditRequestJson<{ ok: boolean }>("/r/LocalLLaMA/hot.json", {
    oauthToken: "tok_oauth_1",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      capturedUrl = String(input);
      capturedAuth = (init?.headers as Record<string, string>).authorization ?? "";
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ ok: true });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(ok.ok, true);
  assert.match(capturedUrl, /^https:\/\/oauth\.reddit\.com\/r\/LocalLLaMA\/hot\.json/);
  assert.equal(capturedAuth, "Bearer tok_oauth_1");

  await assert.rejects(
    () =>
      redditRequestJson("/r/private/hot.json", {
        subredditLabel: "private",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({}, 403)) as typeof fetch,
      }),
    (err: unknown) => err instanceof RedditApiError && err.status === 403 && /r\/private/.test(err.message),
  );

  await assert.rejects(
    () =>
      redditRequestJson("/r/nope/hot.json", {
        subredditLabel: "nope",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({}, 404)) as typeof fetch,
      }),
    (err: unknown) => err instanceof RedditApiError && err.status === 404 && /r\/nope/.test(err.message),
  );

  await assert.rejects(
    () =>
      redditRequestJson("/r/LocalLLaMA/hot.json", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("<html>blocked</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof RedditApiError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () =>
      redditRequestJson("/r/LocalLLaMA/hot.json", {
        baseUrl: "http://127.0.0.1:8080",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback url");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("reddit plugin: fetchRedditSourceItems, searchRedditPosts, and testRedditConnection build proper URLs and dedupe keys", async () => {
  const { store, dir } = tempStore();
  try {
    const urls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResp({
        data: {
          children: [
            {
              data: {
                id: "xyz99",
                subreddit: "LocalLLaMA",
                title: "DeepSeek-style Orchestrator Architecture",
                author: "builder",
                score: 210,
                num_comments: 44,
                selftext: "Real-time chat + worker queue.",
                permalink: "/r/LocalLLaMA/comments/xyz99/arch/",
                url: "https://example.com/arch",
                created_utc: 1764500000,
              },
            },
          ],
        },
      });
    }) as typeof fetch;
    const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

    const items = await fetchRedditSourceItems(
      { config: { subreddit: "r/LocalLLaMA", sort: "top", timeRange: "week", minScore: 50, maxItems: 5 } },
      {},
      opts,
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].externalId, "reddit:xyz99");
    assert.match(items[0].title, /\[r\/LocalLLaMA\] DeepSeek-style/);
    assert.match(urls[0], /\/r\/LocalLLaMA\/top\.json\?/);
    assert.match(urls[0], /t=week/);

    await searchRedditPosts({ query: "local agent", subreddit: "LocalLLaMA", sort: "top", timeRange: "month" }, opts);
    assert.match(urls[1], /\/r\/LocalLLaMA\/search\.json\?/);
    assert.match(urls[1], /restrict_sr=1/);

    const conn = await testRedditConnection({ store, config: { defaultSubreddit: "LocalLLaMA" } }, opts);
    assert.equal(conn.ok, true);
    assert.match(conn.message, /r\/LocalLLaMA/);
  } finally {
    cleanup(store, dir);
  }
});

test("reddit plugin: registry, secret masking, continuous volume default, prompt isolation, hot-disable, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("reddit")?.id, "reddit");
    assert.equal(sourceLabel("reddit", "Reddit"), "Reddit");

    const src = store.addSource({
      name: "r/LocalLLaMA",
      type: "reddit",
      config: { subreddit: "LocalLLaMA", sort: "hot", minScore: 20 },
    });
    assert.equal(defaultVolumePolicy([src.id], [src]).mode, "continuous");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("reddit", { config: { oauthToken: "reddit_secret_token" } });
    const view = plugins.view("reddit");
    const tok = view?.fields.find((f) => f.key === "oauthToken");
    assert.equal(tok?.hasValue, true);
    assert.equal(tok?.value, undefined);

    const redditPrompts = plugins.workerInstructionsFor("reddit", plugins.availableToolNames()).join("\n");
    assert.match(redditPrompts, /Reddit 社区插件/);
    assert.doesNotMatch(redditPrompts, /YouTube 频道插件|Hacker News 插件|GitHub 仓库动态插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /Reddit 社区插件/);

    const emptySearch = await executeTool(store, { allowedTools: ["reddit_search"] }, "reddit_search", { query: "  " });
    assert.equal(emptySearch.isError, true);
    assert.match(emptySearch.content[0].text, /关键词/);

    plugins.update("reddit", { enabled: false });
    await assert.rejects(plugins.fetchSource(src), /停用/);
    const blocked = await executeTool(store, { allowedTools: ["reddit_subreddit"] }, "reddit_subreddit", { subreddit: "LocalLLaMA" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    const monitor = store.addMonitor({ name: "Watch Reddit", intent: "local LLM news", sourceIds: [src.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [src.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["reddit_subreddit", "reddit_search"],
      }),
      monitor as any,
      [src as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("reddit plugin: POST /api/plugins/reddit/sources and POST /api/sources validate subreddit/sort and create sources", async () => {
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
    const missing = await fetch(`${base}/api/plugins/reddit/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Missing Sub" }),
    });
    assert.equal(missing.status, 400);

    const badSort = await fetch(`${base}/api/plugins/reddit/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad Sort", subreddit: "LocalLLaMA", sort: "controversial" }),
    });
    assert.equal(badSort.status, 400);

    const okPlugin = await fetch(`${base}/api/plugins/reddit/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "LocalLLaMA Top",
        subreddit: "LocalLLaMA",
        sort: "top",
        timeRange: "week",
        includeStickied: "false",
        maxItems: 50,
      }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "reddit");
    assert.equal(body1.source.config.subreddit, "LocalLLaMA");
    assert.equal(body1.source.config.includeStickied, false);
    assert.equal(body1.source.config.maxItems, 30);

    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ML Hot", type: "reddit", subreddit: "MachineLearning", minScore: 30 }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "reddit");
    assert.equal(body2.source.config.minScore, 30);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
