import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  cleanSteamContents,
  fetchSteamAppDetails,
  fetchSteamNews,
  fetchSteamRecentGames,
  fetchSteamSourceItems,
  normalizeSteamAppDetails,
  normalizeSteamNews,
  normalizeSteamRecentGames,
  parseSteamAppId,
  parseSteamId64,
  steamPlugin,
  testSteamConnection,
} from "../server/plugins/builtin/steam.js";

const SAMPLE_APP_DETAILS = {
  "1245620": {
    success: true,
    data: {
      name: "ELDEN RING",
      is_free: false,
      short_description: "<p>Rise, Tarnished, and be guided by grace.</p>",
      release_date: { coming_soon: false, date: "2022 年 2 月 25 日" },
      price_overview: {
        currency: "CNY",
        initial: 29800,
        final: 17880,
        discount_percent: 40,
        initial_formatted: "¥ 298.00",
        final_formatted: "¥ 178.80",
      },
    },
  },
};

const SAMPLE_CS2_DETAILS = {
  "730": {
    success: true,
    data: {
      name: "Counter-Strike 2",
      is_free: true,
      short_description: "Competitive tactical shooter.",
      release_date: { coming_soon: false, date: "2012 年 8 月 21 日" },
    },
  },
};

const SAMPLE_NEWS = {
  appnews: {
    appid: 1245620,
    newsitems: [
      {
        gid: "510000123456",
        title: "Patch Notes 1.16",
        url: "https://store.steampowered.com/news/app/1245620/view/510000123456",
        author: "FromSoftware",
        feedlabel: "Community Announcements",
        contents: "[b]Balance adjustments[/b] [img]https://x.test/a.png[/img] <p>Fixed boss hitbox.</p>",
        date: 1764576000,
      },
      {
        gid: "510000123456",
        title: "Duplicate GID",
        url: "javascript:alert(1)",
        contents: "skip",
        date: 1764576000,
      },
    ],
  },
};

const SAMPLE_RECENT_GAMES = {
  response: {
    total_count: 1,
    games: [
      {
        appid: 1245620,
        name: "ELDEN RING",
        playtime_2weeks: 360,
        playtime_forever: 6000,
      },
    ],
  },
};

function tempStore(prefix = "heron-steam-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("steam plugin: parses AppIDs, SteamID64, cleans BBCode/HTML, and normalizes payloads", () => {
  assert.equal(parseSteamAppId("1245620"), 1245620);
  assert.equal(parseSteamAppId(730), 730);
  assert.equal(parseSteamAppId("https://store.steampowered.com/app/1245620/ELDEN_RING/"), 1245620);
  assert.equal(parseSteamAppId(""), undefined);
  assert.equal(parseSteamAppId("-5"), undefined);
  assert.equal(parseSteamAppId("../secret"), undefined);
  assert.equal(parseSteamAppId("https://store.steampowered.com/wishlist/"), undefined);

  assert.equal(parseSteamId64("76561198000000000"), "76561198000000000");
  assert.equal(parseSteamId64("12345"), undefined);
  assert.equal(parseSteamId64("7656119800000000a"), undefined);

  const cleaned = cleanSteamContents("[b]Hello[/b] [img]foo.png[/img] <p>World</p>");
  assert.equal(cleaned, "Hello World");

  const details = normalizeSteamAppDetails(SAMPLE_APP_DETAILS, 1245620);
  assert.equal(details.name, "ELDEN RING");
  assert.equal(details.discountPercent, 40);
  assert.equal(details.finalPrice, 17880);
  assert.equal(details.finalFormatted, "¥ 178.80");
  assert.equal(details.url, "https://store.steampowered.com/app/1245620/");

  const news = normalizeSteamNews(SAMPLE_NEWS, 1245620);
  assert.equal(news.length, 1, "duplicate gid must be skipped");
  assert.equal(news[0].gid, "510000123456");
  assert.match(news[0].contents, /Balance adjustments/);
  assert.doesNotMatch(news[0].contents, /\[b\]|\[img\]|<p>/);

  const recent = normalizeSteamRecentGames(SAMPLE_RECENT_GAMES);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].playtime2WeeksMinutes, 360);
});

test("steam plugin: retries 503/429, handles 401/404/non-JSON, scrubs apiKey in errors, and blocks SSRF loopback", async () => {
  let attempts = 0;
  const details = await fetchSteamAppDetails(
    1245620,
    { countryCode: "cn" },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("rate limited", { status: 429, headers: { "retry-after": "1" } });
        return jsonResp(SAMPLE_APP_DETAILS);
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(details.name, "ELDEN RING");

  await assert.rejects(
    () =>
      fetchSteamNews(1245620, {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 401,
  );

  await assert.rejects(
    () =>
      fetchSteamAppDetails(999999, {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp({ "999999": { success: false } })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 404,
  );

  await assert.rejects(
    () =>
      fetchSteamAppDetails(1245620, {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>oops</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // Recent games error must NEVER leak Steam Web API key
  await assert.rejects(
    () =>
      fetchSteamRecentGames(
        { steamId: "76561198000000000" },
        {
          apiKey: "STEAM_SECRET_KEY_XYZ",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("Forbidden for key=STEAM_SECRET_KEY_XYZ", { status: 403 })) as typeof fetch,
        },
      ),
    (err: unknown) =>
      err instanceof PluginHttpError &&
      !err.message.includes("STEAM_SECRET_KEY_XYZ") &&
      !(err.bodySnippet ?? "").includes("STEAM_SECRET_KEY_XYZ"),
  );

  // SSRF loopback rejection
  await assert.rejects(
    () =>
      fetchSteamAppDetails(1245620, {}, {
        storeApiBase: "http://127.0.0.1:9999",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("steam plugin: fetchSteamSourceItems, testSteamConnection, tools execute, secret masking, and hot-disable", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("appids=1245620")) return jsonResp(SAMPLE_APP_DETAILS);
      if (url.includes("appids=730")) return jsonResp(SAMPLE_CS2_DETAILS);
      if (url.includes("GetNewsForApp")) return jsonResp(SAMPLE_NEWS);
      if (url.includes("GetRecentlyPlayedGames")) return jsonResp(SAMPLE_RECENT_GAMES);
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    // Discount watch mode: 40% >= 20% emits deal item with exact dedupe key
    const deals = await fetchSteamSourceItems(
      { config: { appId: "1245620", watch: "discount", minDiscountPct: 20, alertOnly: true } },
      { countryCode: "cn" },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(deals.length, 1);
    assert.equal(deals[0].externalId, "steam:deal:1245620:40:17880");
    assert.match(deals[0].title, /-40%/);

    // Threshold higher than current discount + alertOnly=true -> empty
    const noDeals = await fetchSteamSourceItems(
      { config: { appId: "1245620", watch: "discount", minDiscountPct: 50, alertOnly: true } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(noDeals.length, 0);

    // News watch mode -> dedupe key steam:news:<appId>:<gid>
    const newsItems = await fetchSteamSourceItems(
      { config: { appId: "https://store.steampowered.com/app/1245620/ELDEN_RING/", watch: "news", maxItems: 5 } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(newsItems.length, 1);
    assert.equal(newsItems[0].externalId, "steam:news:1245620:510000123456");

    // testSteamConnection probes CS2 (730) when no source configured
    const cs2Probe = await testSteamConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(cs2Probe.ok, true);
    assert.match(cs2Probe.message, /Counter-Strike 2/);

    // PluginService: secret masking + all 3 tools execute + hot-toggle disable
    const plugins = new PluginService(store, [steamPlugin]);
    plugins.update("steam", {
      config: {
        apiKey: "STEAM_SECRET_PAT_777",
        steamId: "76561198000000000",
        countryCode: "cn",
        storeApiBase: "https://93.184.216.34",
        webApiBase: "https://93.184.216.34",
      },
    });
    const view = plugins.view("steam");
    assert.ok(view);
    const apiKeyField = view.fields.find((f) => f.key === "apiKey");
    assert.equal(apiKeyField?.hasValue, true);
    assert.equal(apiKeyField?.value, undefined, "Steam apiKey must be masked in PluginView");

    globalThis.fetch = mockFetch;
    const detailsRes = await plugins.executeTool(
      "steam_app_details",
      { store, pluginId: "steam", config: plugins.config("steam") },
      { appId: "1245620" },
    );
    assert.equal(detailsRes.isError, false);
    assert.match(detailsRes.content[0].text, /ELDEN RING/);
    assert.match(detailsRes.content[0].text, /-40%/);

    const newsRes = await plugins.executeTool(
      "steam_news",
      { store, pluginId: "steam", config: plugins.config("steam") },
      { appId: "1245620", limit: 3 },
    );
    assert.equal(newsRes.isError, false);
    assert.match(newsRes.content[0].text, /Patch Notes 1\.16/);

    const recentRes = await plugins.executeTool(
      "steam_recent_games",
      { store, pluginId: "steam", config: plugins.config("steam") },
      {},
    );
    assert.equal(recentRes.isError, false);
    assert.match(recentRes.content[0].text, /ELDEN RING/);
    assert.match(recentRes.content[0].text, /6\.0 小时/);

    // Hot-toggle disable gating
    plugins.update("steam", { enabled: false });
    assert.equal(plugins.isToolAvailable("steam_app_details"), false);
    assert.equal(plugins.isToolAvailable("steam_news"), false);
    assert.equal(plugins.isToolAvailable("steam_recent_games"), false);
    const blocked = await plugins.executeTool(
      "steam_app_details",
      { store, pluginId: "steam", config: plugins.config("steam") },
      { appId: "1245620" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
