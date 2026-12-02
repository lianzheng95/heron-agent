import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchPodcastEpisodes,
  fetchPodcastSourceItems,
  formatPodcastDuration,
  normalizeItunesPodcastResults,
  parsePodcastFeedUrl,
  parsePodcastRssFeed,
  podcastEpisodeExternalId,
  podcastPlugin,
  searchPodcasts,
  testPodcastConnection,
} from "../server/plugins/builtin/podcast.js";

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>AI Engineering FM</title>
    <link>https://93.184.216.34/podcast</link>
    <itunes:author>Jane Doe</itunes:author>
    <item>
      <title><![CDATA[EP 42: Local-First Personal Agents & Plugins]]></title>
      <guid isPermaLink="false">ep-42-unique-guid</guid>
      <link>https://93.184.216.34/podcast/ep42</link>
      <pubDate>Tue, 01 Dec 2026 08:00:00 GMT</pubDate>
      <enclosure url="https://93.184.216.34/audio/ep42.mp3" length="45000000" type="audio/mpeg"/>
      <itunes:duration>3665</itunes:duration>
      <itunes:summary><![CDATA[<p>Deep dive into <b>SQLite queues</b> &amp; isolated workers.</p><script>evil()</script>]]></itunes:summary>
    </item>
    <item>
      <title>EP 41: Browser Automation Patterns</title>
      <link>https://93.184.216.34/podcast/ep41</link>
      <pubDate>Mon, 23 Nov 2026 08:00:00 GMT</pubDate>
      <enclosure url="https://93.184.216.34/audio/ep41.mp3" length="30000000" type="audio/mpeg"/>
      <itunes:duration>48:12</itunes:duration>
      <description><![CDATA[<div>Testing webview sandboxes.</div>]]></description>
    </item>
    <item>
      <title>Duplicate EP 42</title>
      <guid>ep-42-unique-guid</guid>
      <enclosure url="https://93.184.216.34/audio/ep42-dup.mp3" type="audio/mpeg"/>
    </item>
  </channel>
</rss>`;

const SAMPLE_ITUNES_JSON = {
  resultCount: 2,
  results: [
    {
      collectionName: "AI Engineering FM",
      artistName: "Jane Doe",
      feedUrl: "https://93.184.216.34/feed.xml",
      primaryGenreName: "Technology",
      trackCount: 42,
      collectionViewUrl: "https://podcasts.apple.com/podcast/id123456",
    },
    {
      collectionName: "No Feed Show",
      artistName: "Skip Me",
    },
  ],
};

function tempStore(prefix = "heron-podcast-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("podcast plugin: input validation, duration formatting, RSS & iTunes normalization, and dedupe keys", () => {
  assert.equal(parsePodcastFeedUrl("https://feeds.example.com/show.xml"), "https://feeds.example.com/show.xml");
  assert.equal(parsePodcastFeedUrl("http://feeds.example.com/rss"), "http://feeds.example.com/rss");
  assert.equal(parsePodcastFeedUrl("ftp://feeds.example.com/rss"), undefined);
  assert.equal(parsePodcastFeedUrl("javascript:alert(1)"), undefined);
  assert.equal(parsePodcastFeedUrl(""), undefined);

  assert.equal(formatPodcastDuration("3665"), "1:01:05");
  assert.equal(formatPodcastDuration("125"), "2:05");
  assert.equal(formatPodcastDuration("48:12"), "48:12");

  const shows = normalizeItunesPodcastResults(SAMPLE_ITUNES_JSON, 10);
  assert.equal(shows.length, 1);
  assert.equal(shows[0].title, "AI Engineering FM");
  assert.equal(shows[0].author, "Jane Doe");
  assert.equal(shows[0].feedUrl, "https://93.184.216.34/feed.xml");
  assert.equal(shows[0].genre, "Technology");
  assert.equal(shows[0].episodeCount, 42);

  const parsed = parsePodcastRssFeed(SAMPLE_RSS);
  assert.equal(parsed.channelTitle, "AI Engineering FM");
  assert.equal(parsed.episodes.length, 2, "duplicate guid must be deduplicated");
  assert.equal(parsed.episodes[0].title, "EP 42: Local-First Personal Agents & Plugins");
  assert.equal(parsed.episodes[0].duration, "1:01:05");
  assert.equal(parsed.episodes[0].audioUrl, "https://93.184.216.34/audio/ep42.mp3");
  assert.equal(parsed.episodes[0].audioType, "audio/mpeg");
  assert.match(parsed.episodes[0].shownotes, /SQLite queues & isolated workers/);
  assert.doesNotMatch(parsed.episodes[0].shownotes, /<p>|<b>|<script>|evil/);

  // Dedupe key stability: guid-based and audioUrl-fallback
  const id1 = podcastEpisodeExternalId(parsed.episodes[0]);
  const id2 = podcastEpisodeExternalId({ ...parsed.episodes[0], title: "Renamed" });
  assert.match(id1, /^podcast:[0-9a-f]{24}$/);
  assert.equal(id1, id2);

  const audioFallbackId = podcastEpisodeExternalId(parsed.episodes[1]);
  assert.match(audioFallbackId, /^podcast:[0-9a-f]{24}$/);
  assert.notEqual(id1, audioFallbackId);

  // Keyword filter works on title & shownotes
  const filtered = parsePodcastRssFeed(SAMPLE_RSS, { query: "sqlite" });
  assert.equal(filtered.episodes.length, 1);
  assert.equal(filtered.episodes[0].guid, "ep-42-unique-guid");

  // Non-RSS XML fails cleanly
  assert.throws(() => parsePodcastRssFeed("<html><body>not rss</body></html>"), PluginHttpError);
});

test("podcast plugin: retries 503/429, handles 401/404/non-JSON, and blocks SSRF loopback", async () => {
  let attempts = 0;
  const shows = await searchPodcasts(
    "AI",
    { limit: 5 },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
        return new Response(JSON.stringify(SAMPLE_ITUNES_JSON), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(shows.length, 1);

  await assert.rejects(
    () =>
      searchPodcasts("AI", {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 401,
  );

  await assert.rejects(
    () =>
      fetchPodcastEpisodes("https://93.184.216.34/missing.xml", {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 404,
  );

  await assert.rejects(
    () =>
      searchPodcasts("AI", {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF loopback rejection before fetch executes
  await assert.rejects(
    () =>
      searchPodcasts("AI", {}, {
        itunesApiBase: "http://127.0.0.1:9999",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );

  await assert.rejects(
    () =>
      fetchPodcastEpisodes("http://127.0.0.1:9999/feed.xml", {}, {
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("podcast plugin: fetchPodcastSourceItems, testPodcastConnection, tools execute, and hot-disable gating", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/search?")) {
        return new Response(JSON.stringify(SAMPLE_ITUNES_JSON), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(SAMPLE_RSS, {
        status: 200,
        headers: { "content-type": "application/rss+xml" },
      });
    }) as typeof fetch;

    const items = await fetchPodcastSourceItems(
      { config: { feedUrl: "https://93.184.216.34/feed.xml", maxItems: 5 } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(items.length, 2);
    assert.match(items[0].externalId, /^podcast:[0-9a-f]{24}$/);
    assert.match(items[0].title, /^\[播客\] EP 42:/);
    assert.match(items[0].abstract ?? "", /1:01:05/);

    // testPodcastConnection probes iTunes API when no source configured
    const searchProbe = await testPodcastConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(searchProbe.ok, true);
    assert.match(searchProbe.message, /AI Engineering FM/);

    // Adding a podcast source makes testPodcastConnection probe that RSS feed
    store.addSource({
      name: "AI FM",
      type: "podcast",
      config: { feedUrl: "https://93.184.216.34/feed.xml" },
    });
    const feedProbe = await testPodcastConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(feedProbe.ok, true);
    assert.match(feedProbe.message, /EP 42/);

    // Test tools execute via PluginService with public literal IP (no DNS) and stubbed fetch
    const plugins = new PluginService(store, [podcastPlugin]);
    plugins.update("podcast", { config: { itunesApiBase: "https://93.184.216.34" } });
    globalThis.fetch = mockFetch;

    const searchRes = await plugins.executeTool(
      "podcast_search",
      { store, pluginId: "podcast", config: plugins.config("podcast") },
      { query: "AI", limit: 3 },
    );
    assert.equal(searchRes.isError, false);
    assert.match(searchRes.content[0].text, /AI Engineering FM/);

    const epRes = await plugins.executeTool(
      "podcast_episodes",
      { store, pluginId: "podcast", config: plugins.config("podcast") },
      { limit: 2 },
    );
    assert.equal(epRes.isError, false);
    assert.match(epRes.content[0].text, /EP 42/);

    // Empty query validation fails cleanly
    const badSearch = await plugins.executeTool(
      "podcast_search",
      { store, pluginId: "podcast", config: plugins.config("podcast") },
      { query: "   " },
    );
    assert.equal(badSearch.isError, true);

    // Hot-toggle disable gating
    assert.equal(plugins.isToolAvailable("podcast_search"), true);
    plugins.update("podcast", { enabled: false });
    assert.equal(plugins.isToolAvailable("podcast_search"), false);
    assert.equal(plugins.isToolAvailable("podcast_episodes"), false);
    const blocked = await plugins.executeTool(
      "podcast_search",
      { store, pluginId: "podcast", config: plugins.config("podcast") },
      { query: "AI" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
