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
  HuggingFaceApiError,
  fetchHfDailyPapers,
  fetchHfHubEntries,
  fetchHuggingFaceSourceItems,
  hfRequestJson,
  normalizeHfDailyPapers,
  normalizeHfHubEntries,
  testHuggingFaceConnection,
} from "../server/plugins/builtin/huggingface.js";

function tempStore(prefix = "heron-hf-"): { store: Store; dir: string } {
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

test("huggingface plugin: normalizeHfDailyPapers and normalizeHfHubEntries sort, filter, dedupe, and honor mirror baseUrl", () => {
  const papers = normalizeHfDailyPapers(
    [
      {
        paper: {
          id: "2612.00001",
          title: "Low Score Paper",
          summary: "Agent benchmark",
          upvotes: 12,
        },
      },
      {
        publishedAt: "2026-12-01T01:00:00Z",
        numComments: 18,
        paper: {
          id: "2612.00002",
          title: "Training-Free Agent Evolution",
          summary: "Improves personal agents without gradient updates.",
          ai_summary: "Zero-gradient self-improvement for local agents.",
          upvotes: 145,
          authors: [{ name: "Alice" }, { name: "Bob" }],
          githubRepo: "https://github.com/acme/agent-evo",
        },
      },
      // Duplicate ID must be skipped.
      { paper: { id: "2612.00002", title: "Duplicate", upvotes: 999 } },
      {
        paper: {
          id: "2612.00003",
          title: "Super Popular Agent Memory",
          summary: "Memory hierarchy for always-on agents",
          upvotes: 210,
          githubRepo: "javascript:evil()",
        },
      },
    ],
    { query: "agent", minUpvotes: 50, limit: 10, baseUrl: "https://hf-mirror.com/" },
  );

  assert.equal(papers.length, 2);
  // Sorted by upvotes descending: 210 before 145.
  assert.equal(papers[0].id, "2612.00003");
  assert.equal(papers[0].url, "https://hf-mirror.com/papers/2612.00003");
  assert.equal(papers[0].githubRepo, undefined, "unsafe non-http githubRepo must be dropped");
  assert.equal(papers[1].id, "2612.00002");
  assert.equal(papers[1].githubRepo, "https://github.com/acme/agent-evo");
  assert.deepEqual(papers[1].authors, ["Alice", "Bob"]);

  const models = normalizeHfHubEntries(
    [
      { id: "Qwen/Qwen3-32B", likes: 920, downloads: 150000, pipeline_tag: "text-generation", library_name: "transformers", tags: ["llm", "qwen"] },
      { id: "tiny/low-likes", likes: 2, downloads: 10 },
    ],
    { kind: "models", minLikes: 100 },
  );
  assert.equal(models.length, 1);
  assert.equal(models[0].url, "https://huggingface.co/Qwen/Qwen3-32B");
  assert.equal(models[0].author, "Qwen");

  const datasets = normalizeHfHubEntries(
    [{ id: "open-r1/OpenR1-Math", likes: 400, downloads: 50000 }],
    { kind: "datasets" },
  );
  assert.equal(datasets[0].url, "https://huggingface.co/datasets/open-r1/OpenR1-Math");
});

test("huggingface plugin: hfRequestJson retries transient 503/429, wraps 401/403/non-JSON errors, and blocks SSRF private URLs", async () => {
  let attempts = 0;
  const recovered = await hfRequestJson<unknown[]>("/api/daily_papers", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("bad gateway", { status: 502 });
      if (attempts === 2) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp([]);
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.deepEqual(recovered, []);

  await assert.rejects(
    () =>
      hfRequestJson("/api/whoami-v2", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ error: "Invalid credentials" }, 401)) as typeof fetch,
      }),
    (err: unknown) => err instanceof HuggingFaceApiError && err.status === 401 && /Token 无效/.test(err.message),
  );

  await assert.rejects(
    () =>
      hfRequestJson("/api/models", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ error: "Gated repo" }, 403)) as typeof fetch,
      }),
    (err: unknown) => err instanceof HuggingFaceApiError && err.status === 403 && /403/.test(err.message),
  );

  await assert.rejects(
    () =>
      hfRequestJson("/api/daily_papers", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("<html>not json</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof HuggingFaceApiError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () =>
      hfRequestJson("/api/daily_papers", {
        apiBaseUrl: "http://127.0.0.1:8000",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback url");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("huggingface plugin: fetchHfDailyPapers validates calendar dates and fetchHuggingFaceSourceItems builds stable dedupe keys", async () => {
  const urls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/api/daily_papers")) {
      return jsonResp([
        {
          publishedAt: "2026-12-01T00:00:00Z",
          paper: { id: "2612.11111", title: "Local Always-On Agents", summary: "Details", upvotes: 88 },
        },
      ]);
    }
    if (url.includes("/api/models")) {
      return jsonResp([
        {
          id: "deepseek-ai/DeepSeek-V4",
          likes: 3500,
          downloads: 800000,
          pipeline_tag: "text-generation",
          lastModified: "2026-12-01T01:00:00Z",
        },
      ]);
    }
    return jsonResp([]);
  }) as typeof fetch;
  const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

  // Rolled-over calendar date must be rejected cleanly before fetching.
  await assert.rejects(
    () => fetchHfDailyPapers({ date: "2026-02-31" }, opts),
    (err: unknown) => err instanceof HuggingFaceApiError && /YYYY-MM-DD/.test(err.message),
  );

  const paperItems = await fetchHuggingFaceSourceItems({ config: { kind: "daily_papers", maxItems: 5 } }, {}, opts);
  assert.equal(paperItems.length, 1);
  assert.equal(paperItems[0].externalId, "hf:paper:2612.11111");
  assert.match(paperItems[0].title, /\[HF Paper\] Local Always-On Agents/);

  const modelItems = await fetchHuggingFaceSourceItems(
    { config: { kind: "models", author: "deepseek-ai", sort: "trending", maxItems: 5 } },
    {},
    opts,
  );
  assert.equal(modelItems.length, 1);
  assert.equal(modelItems[0].externalId, "hf:model:deepseek-ai/DeepSeek-V4");
  assert.match(urls[1], /\/api\/models\?/);
  assert.match(urls[1], /author=deepseek-ai/);
  assert.match(urls[1], /sort=trendingScore/);

  await fetchHfHubEntries({ kind: "models", query: "qwen", pipelineTag: "text-generation", sort: "likes", limit: 3 }, opts);
  assert.match(urls[2], /pipeline_tag=text-generation/);
  assert.match(urls[2], /sort=likes/);
});

test("huggingface plugin: testHuggingFaceConnection checks authenticated whoami and public daily_papers", async () => {
  const authed = await testHuggingFaceConnection(
    { config: { token: "hf_secret_abc" } },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        assert.match(String(input), /\/api\/whoami-v2$/);
        assert.equal((init?.headers as Record<string, string>).authorization, "Bearer hf_secret_abc");
        return jsonResp({ name: "heron-researcher" });
      }) as typeof fetch,
    },
  );
  assert.equal(authed.ok, true);
  assert.match(authed.message, /heron-researcher/);

  const pub = await testHuggingFaceConnection(
    { config: {} },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () =>
        jsonResp([{ paper: { id: "2612.99999", title: "Star Paper", summary: "S", upvotes: 300 } }])) as typeof fetch,
    },
  );
  assert.equal(pub.ok, true);
  assert.match(pub.message, /Star Paper/);
  assert.match(pub.message, /300/);
});

test("huggingface plugin: registry, secret masking, continuous volume default, prompt isolation, hot-disable, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("huggingface")?.id, "huggingface");
    assert.equal(sourceLabel("huggingface", "HF"), "Hugging Face");

    const hfSource = store.addSource({
      name: "HF Daily Papers",
      type: "huggingface",
      config: { kind: "daily_papers", minUpvotes: 30 },
    });
    assert.equal(defaultVolumePolicy([hfSource.id], [hfSource]).mode, "continuous");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("huggingface", { config: { token: "hf_never_leak" } });
    const view = plugins.view("huggingface");
    const tokenField = view?.fields.find((f) => f.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined);

    const hfPrompts = plugins.workerInstructionsFor("huggingface", plugins.availableToolNames()).join("\n");
    assert.match(hfPrompts, /Hugging Face 插件/);
    assert.doesNotMatch(hfPrompts, /GitHub 仓库动态插件|Hacker News 插件|飞书/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /Hugging Face 插件/);

    // Invalid date passed to hf_daily_papers tool fails gracefully with isError=true.
    const badDate = await executeTool(store, { allowedTools: ["hf_daily_papers"] }, "hf_daily_papers", { date: "2026-13-45" });
    assert.equal(badDate.isError, true);
    assert.match(badDate.content[0].text, /YYYY-MM-DD/);

    // Disabling plugin blocks both fetchSource and executeTool immediately.
    plugins.update("huggingface", { enabled: false });
    await assert.rejects(plugins.fetchSource(hfSource), /停用/);
    const blocked = await executeTool(store, { allowedTools: ["hf_search_models"] }, "hf_search_models", { query: "qwen" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    const monitor = store.addMonitor({ name: "Watch HF", intent: "open models", sourceIds: [hfSource.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [hfSource.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["hf_daily_papers", "hf_search_models"],
      }),
      monitor as any,
      [hfSource as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("huggingface plugin: POST /api/plugins/huggingface/sources and POST /api/sources validate and create sources", async () => {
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
    // Invalid kind -> 400.
    const badKind = await fetch(`${base}/api/plugins/huggingface/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad", kind: "spaces" }),
    });
    assert.equal(badKind.status, 400);

    // Valid creation via plugin endpoint.
    const okPlugin = await fetch(`${base}/api/plugins/huggingface/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "HF Daily", kind: "daily_papers", minUpvotes: 25, maxItems: 50 }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "huggingface");
    assert.equal(body1.source.config.kind, "daily_papers");
    assert.equal(body1.source.config.minUpvotes, 25);
    assert.equal(body1.source.config.maxItems, 30);

    // Valid creation via generic /api/sources endpoint.
    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Qwen Models", type: "huggingface", kind: "models", author: "Qwen", sort: "lastModified" }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "huggingface");
    assert.equal(body2.source.config.author, "Qwen");
    assert.equal(body2.source.config.sort, "lastModified");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
