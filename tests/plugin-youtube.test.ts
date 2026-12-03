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
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  YoutubeFeedError,
  extractChannelIdFromHtml,
  fetchYoutubeSourceItems,
  parseYoutubeAtomFeed,
  parseYoutubeTarget,
  resolveFeedUrlForTarget,
  testYoutubeConnection,
  youtubeFetchText,
} from "../server/plugins/builtin/youtube.js";

const SAMPLE_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>AI Engineering Lab</title>
  <entry>
    <id>yt:video:dQw4w9WgXcQ</id>
    <yt:videoId>dQw4w9WgXcQ</yt:videoId>
    <title>Building Local Always-On Personal Agents</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"/>
    <author><name>AI Engineering Lab</name></author>
    <published>2026-12-01T02:00:00+00:00</published>
    <media:group>
      <media:description>Deep dive into plugin isolation and SQLite queues.</media:description>
      <media:community>
        <media:statistics views="123456"/>
      </media:community>
    </media:group>
  </entry>
  <entry>
    <id>yt:video:short123456</id>
    <yt:videoId>short123456</yt:videoId>
    <title>Quick Agent Tip #shorts</title>
    <link rel="alternate" href="https://www.youtube.com/shorts/short123456"/>
    <author><name>AI Engineering Lab</name></author>
    <published>2026-11-30T10:00:00+00:00</published>
    <media:group>
      <media:description>60s clip</media:description>
    </media:group>
  </entry>
</feed>`;

function tempStore(prefix = "heron-yt-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("youtube plugin: parseYoutubeTarget parses channel IDs, playlists, handles, and URLs cleanly", () => {
  assert.deepEqual(parseYoutubeTarget("UC_x5XG1OV2P6uZZ5FSM9Ttw"), {
    kind: "channel",
    id: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
  });
  assert.deepEqual(parseYoutubeTarget("https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw/videos"), {
    kind: "channel",
    id: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
  });
  assert.deepEqual(parseYoutubeTarget("https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw"), {
    kind: "channel",
    id: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
  });
  assert.deepEqual(parseYoutubeTarget("https://www.youtube.com/playlist?list=PLOU2XLYxmsILe6_eGvDN3ncZENh3dekdh"), {
    kind: "playlist",
    id: "PLOU2XLYxmsILe6_eGvDN3ncZENh3dekdh",
  });
  assert.deepEqual(parseYoutubeTarget("@AndrejKarpathy"), { kind: "handle", handle: "@AndrejKarpathy" });
  assert.deepEqual(parseYoutubeTarget("https://www.youtube.com/@GoogleDevelopers/streams"), {
    kind: "handle",
    handle: "@GoogleDevelopers",
  });
  assert.equal(parseYoutubeTarget(""), undefined);
  assert.equal(parseYoutubeTarget("not-a-valid-channel"), undefined);
});

test("youtube plugin: parseYoutubeAtomFeed extracts videos, filters Shorts/query, and rejects non-Atom payloads", () => {
  const all = parseYoutubeAtomFeed(SAMPLE_ATOM);
  assert.equal(all.channelTitle, "AI Engineering Lab");
  assert.equal(all.videos.length, 2);
  assert.equal(all.videos[0].videoId, "dQw4w9WgXcQ");
  assert.equal(all.videos[0].views, 123456);
  assert.equal(all.videos[0].isShort, false);
  assert.equal(all.videos[1].isShort, true);

  const noShorts = parseYoutubeAtomFeed(SAMPLE_ATOM, { excludeShorts: true });
  assert.equal(noShorts.videos.length, 1);
  assert.equal(noShorts.videos[0].videoId, "dQw4w9WgXcQ");

  const queried = parseYoutubeAtomFeed(SAMPLE_ATOM, { query: "sqlite" });
  assert.equal(queried.videos.length, 1);
  assert.equal(queried.videos[0].videoId, "dQw4w9WgXcQ");

  assert.throws(() => parseYoutubeAtomFeed("<html><body>not atom</body></html>"), YoutubeFeedError);
});

test("youtube plugin: youtubeFetchText retries 503/429, handles 404, resolves @handle HTML, and blocks SSRF loopback", async () => {
  let attempts = 0;
  const okText = await youtubeFetchText("https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
      return new Response(SAMPLE_ATOM, { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.match(okText, /AI Engineering Lab/);

  await assert.rejects(
    () =>
      youtubeFetchText("https://www.youtube.com/feeds/videos.xml?channel_id=UC_missing00000000000000", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("Not Found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof YoutubeFeedError && err.status === 404,
  );

  // @handle resolution extracts channelId from HTML page.
  assert.equal(
    extractChannelIdFromHtml('<script>var yt = {"channelId":"UC_x5XG1OV2P6uZZ5FSM9Ttw"};</script>'),
    "UC_x5XG1OV2P6uZZ5FSM9Ttw",
  );
  const resolved = await resolveFeedUrlForTarget("@GoogleDevelopers", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () =>
      new Response('<link rel="canonical" href="https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw">', {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(resolved.feedUrl, "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw");

  // SSRF guard rejects loopback baseUrl before any network call.
  await assert.rejects(
    () =>
      youtubeFetchText("http://127.0.0.1:8080/feeds/videos.xml", {
        fetchImpl: (async () => {
          throw new Error("fetch must not execute for loopback url");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("youtube plugin: fetchYoutubeSourceItems builds stable yt: dedupe keys and testYoutubeConnection checks source fallback", async () => {
  const { store, dir } = tempStore();
  try {
    const mockFetch = (async () => new Response(SAMPLE_ATOM, { status: 200 })) as typeof fetch;
    const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

    const items = await fetchYoutubeSourceItems(
      { config: { target: "UC_x5XG1OV2P6uZZ5FSM9Ttw", excludeShorts: true, maxItems: 5 } },
      {},
      opts,
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].externalId, "yt:dQw4w9WgXcQ");
    assert.match(items[0].title, /\[YouTube\] Building Local Always-On Personal Agents/);
    assert.match(items[0].abstract ?? "", /123,456/);

    // No defaultTarget and no youtube source -> informative ok=false.
    const emptyTest = await testYoutubeConnection({ store, config: {} }, opts);
    assert.equal(emptyTest.ok, false);
    assert.match(emptyTest.message, /还没有配置/);

    // Adding a youtube source lets testYoutubeConnection probe it automatically.
    store.addSource({ name: "AI Lab", type: "youtube", config: { target: "UC_x5XG1OV2P6uZZ5FSM9Ttw" } });
    const okTest = await testYoutubeConnection({ store, config: {} }, opts);
    assert.equal(okTest.ok, true);
    assert.match(okTest.message, /AI Engineering Lab/);
  } finally {
    cleanup(store, dir);
  }
});

test("youtube plugin: registry, weekly label, prompt isolation, hot-disable gating, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("youtube")?.id, "youtube");
    assert.equal(sourceLabel("youtube", "YT"), "YouTube");

    const ytSource = store.addSource({
      name: "AI Channel",
      type: "youtube",
      config: { target: "UC_x5XG1OV2P6uZZ5FSM9Ttw" },
    });

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const ytPrompts = plugins.workerInstructionsFor("youtube", plugins.availableToolNames()).join("\n");
    assert.match(ytPrompts, /YouTube 频道插件/);
    assert.doesNotMatch(ytPrompts, /GitHub 仓库动态插件|Hacker News 插件|Hugging Face 插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /YouTube 频道插件/);

    // Invalid target passed to tool fails cleanly without crashing.
    const badTool = await executeTool(
      store,
      { allowedTools: ["youtube_channel_videos"] },
      "youtube_channel_videos",
      { target: "bad-target" },
    );
    assert.equal(badTool.isError, true);
    assert.match(badTool.content[0].text, /格式无效/);

    // Disabling youtube plugin blocks fetchSource and executeTool immediately.
    plugins.update("youtube", { enabled: false });
    await assert.rejects(plugins.fetchSource(ytSource), /停用/);
    const blocked = await executeTool(
      store,
      { allowedTools: ["youtube_channel_videos"] },
      "youtube_channel_videos",
      { target: "UC_x5XG1OV2P6uZZ5FSM9Ttw" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    // Frontend Monitor JSON config accepts youtube_channel_videos.
    const monitor = store.addMonitor({ name: "Watch YT", intent: "new AI talks", sourceIds: [ytSource.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [ytSource.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["youtube_channel_videos"],
      }),
      monitor as any,
      [ytSource as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("youtube plugin: POST /api/plugins/youtube/sources and POST /api/sources validate required target and clamp options", async () => {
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
    // Missing required target -> 400.
    const missing = await fetch(`${base}/api/plugins/youtube/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "No Target" }),
    });
    assert.equal(missing.status, 400);

    // Valid creation via plugin endpoint (clamps maxItems to 15 and parses excludeShorts).
    const okPlugin = await fetch(`${base}/api/plugins/youtube/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Karpathy",
        target: "@AndrejKarpathy",
        excludeShorts: "true",
        maxItems: 40,
      }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "youtube");
    assert.equal(body1.source.config.target, "@AndrejKarpathy");
    assert.equal(body1.source.config.excludeShorts, true);
    assert.equal(body1.source.config.maxItems, 15);

    // Valid creation via generic /api/sources endpoint.
    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Google Dev",
        type: "youtube",
        target: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
        query: "Gemini",
      }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "youtube");
    assert.equal(body2.source.config.query, "Gemini");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
