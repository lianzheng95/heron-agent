import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchSlackHistory,
  fetchSlackSourceItems,
  mapSlackError,
  normalizeSlackMessages,
  parseSlackChannelId,
  postSlackMessage,
  searchSlackMessages,
  slackApiCall,
  slackAppPlugin,
  testSlackConnection,
} from "../server/plugins/builtin/slack-app.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-slack-"));
  return { store: new Store(dir), dir };
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("slack_app plugin: parseSlackChannelId, mapSlackError, and normalizeSlackMessages filter bots/keywords/dupes", () => {
  assert.equal(parseSlackChannelId("C01234567"), "C01234567");
  assert.equal(parseSlackChannelId("g98765432"), "G98765432");
  assert.equal(parseSlackChannelId("invalid!"), undefined);
  assert.equal(parseSlackChannelId("C12"), undefined);

  assert.match(mapSlackError("invalid_auth"), /Token 无效/);
  assert.match(mapSlackError("not_in_channel"), /加入目标频道/);
  assert.match(mapSlackError("missing_scope"), /Scope/);

  const msgs = normalizeSlackMessages(
    [
      { ts: "1764500001.000100", bot_id: "B1", text: "Deploy alert from bot" },
      { ts: "1764500002.000200", user: "U1", text: "Deploy alert: prod latency spike" },
      { ts: "1764500002.000200", user: "U1", text: "Dup ts" },
      { ts: "1764500003.000300", user: "U2", text: "Lunch?" },
    ],
    "C01234567",
    { includeBots: false, query: "deploy" },
  );
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].ts, "1764500002.000200");
  assert.equal(msgs[0].user, "U1");
  assert.ok(msgs[0].publishedAt);
});

test("slack_app plugin: slackApiCall retries 503/429, translates ok:false errors, handles 401/non-JSON, and blocks SSRF", async () => {
  let attempts = 0;
  const auth = await slackApiCall("auth.test", {
    botToken: "xoxb-test",
    method: "POST",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ ok: true, team: "HeronHQ", user: "heronbot" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(auth.team, "HeronHQ");

  await assert.rejects(
    () =>
      slackApiCall("conversations.history", {
        botToken: "xoxb-bad",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp({ ok: false, error: "not_in_channel" })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /加入目标频道/.test(err.message),
  );

  await assert.rejects(
    () =>
      slackApiCall("auth.test", {
        botToken: "xoxb-bad",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>err</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF loopback guard
  await assert.rejects(
    () => slackApiCall("auth.test", { botToken: "xoxb-test", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("slack_app plugin: fetchSlackSourceItems, searchSlackMessages, postSlackMessage, testSlackConnection, secret masking, and hot-toggle", async () => {
  const seenAuths: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenAuths.push((init?.headers as Record<string, string>)?.authorization ?? "");
    if (url.includes("auth.test")) return jsonResp({ ok: true, team: "Acme", user: "heron" });
    if (url.includes("conversations.history")) {
      return jsonResp({
        ok: true,
        messages: [{ ts: "1764501000.000500", user: "U99", text: "Release 0.8 checklist ready" }],
      });
    }
    if (url.includes("search.messages")) {
      return jsonResp({
        ok: true,
        messages: {
          matches: [{ ts: "1764501000.000500", username: "alice", text: "Release 0.8", channel: { id: "C01234567" } }],
        },
      });
    }
    if (url.includes("chat.postMessage")) {
      return jsonResp({ ok: true, channel: "C01234567", ts: "1764501234.000100" });
    }
    return jsonResp({ ok: true });
  }) as typeof fetch;

  const items = await fetchSlackSourceItems(
    { config: { channelId: "C01234567", maxItems: 10 } },
    { botToken: "xoxb-1" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "slack:C01234567:1764501000.000500");

  const searchRes = await searchSlackMessages(
    { query: "Release" },
    { botToken: "xoxb-1", userToken: "xoxp-user", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(searchRes.length, 1);
  assert.equal(seenAuths[1], "Bearer xoxp-user", "search.messages should prefer userToken");

  const posted = await postSlackMessage(
    { channelId: "C01234567", text: "Done", threadTs: "1764501000.000500" },
    { botToken: "xoxb-1", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(posted.ts, "1764501234.000100");

  const { store, dir } = tempStore();
  try {
    const conn = await testSlackConnection(
      { config: { botToken: "xoxb-1" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(conn.ok, true);
    assert.match(conn.message, /Acme/);

    const plugins = new PluginService(store, [slackAppPlugin]);
    plugins.update("slack_app", { enabled: true, config: { botToken: "xoxb-secret", userToken: "xoxp-secret" } });
    const view = plugins.view("slack_app");
    assert.equal(view?.fields.find((f) => f.key === "botToken")?.value, undefined);
    assert.equal(view?.fields.find((f) => f.key === "botToken")?.hasValue, true);
    assert.equal(view?.fields.find((f) => f.key === "userToken")?.value, undefined);

    const ctx = { store, pluginId: "slack_app", config: plugins.config("slack_app") };
    const badHist = await slackAppPlugin.tools.find((t) => t.name === "slack_history")!.execute!(ctx, {});
    assert.equal(badHist.isError, true);
    const badSearch = await slackAppPlugin.tools.find((t) => t.name === "slack_search")!.execute!(ctx, { query: " " });
    assert.equal(badSearch.isError, true);
    const badPost = await slackAppPlugin.tools.find((t) => t.name === "slack_post_message")!.execute!(ctx, { text: "hi" });
    assert.equal(badPost.isError, true);

    // Hot-disable blocks fetchSource
    const src = store.addSource({ name: "Slack", type: "slack_app", config: { channelId: "C01234567" } });
    plugins.update("slack_app", { enabled: false });
    await assert.rejects(() => plugins.fetchSource(src), /停用|禁用/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
