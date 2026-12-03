import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchTelegramSourceItems,
  fetchTelegramUpdates,
  normalizeTelegramUpdates,
  parseAllowedChatIds,
  parseTelegramChatId,
  sendTelegramMessage,
  telegramApiCall,
  telegramPlugin,
  testTelegramConnection,
} from "../server/plugins/builtin/telegram.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-tg-"));
  return { store: new Store(dir), dir };
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("telegram plugin: parseTelegramChatId, parseAllowedChatIds, and normalizeTelegramUpdates filter/dedupe/sort", () => {
  assert.equal(parseTelegramChatId("123456789"), "123456789");
  assert.equal(parseTelegramChatId("-1001234567890"), "-1001234567890");
  assert.equal(parseTelegramChatId("@heron_news"), "@heron_news");
  assert.equal(parseTelegramChatId("bad id!"), undefined);
  assert.equal(parseTelegramChatId("@ab"), undefined);

  const allowed = parseAllowedChatIds("1001, -100200、@my_chan, invalid!");
  assert.equal(allowed.has("1001"), true);
  assert.equal(allowed.has("-100200"), true);
  assert.equal(allowed.has("@my_chan"), true);
  assert.equal(allowed.size, 3);

  const msgs = normalizeTelegramUpdates(
    [
      {
        update_id: 10,
        message: {
          message_id: 1,
          date: 1764500000,
          chat: { id: 9999, type: "private", first_name: "Blocked" },
          from: { first_name: "Stranger" },
          text: "Alert ignored",
        },
      },
      {
        update_id: 11,
        channel_post: {
          message_id: 50,
          date: 1764500100,
          chat: { id: -100200, type: "channel", title: "Ops Channel", username: "my_chan" },
          caption: "Deploy alert v0.8",
        },
      },
      {
        update_id: 12,
        message: {
          message_id: 2,
          date: 1764500200,
          chat: { id: 1001, type: "private", first_name: "Alice" },
          from: { first_name: "Alice", username: "alice" },
          text: "Alert: server CPU high",
        },
      },
    ],
    { allowedChatIds: allowed, query: "alert" },
  );

  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].updateId, 12, "newest update must sort first");
  assert.equal(msgs[1].chatTitle, "Ops Channel");
});

test("telegram plugin: telegramApiCall retries 503/429, redacts botToken from errors, handles API errors, and blocks SSRF", async () => {
  const secretToken = "987654:AAH_SUPER_SECRET_TOKEN";
  let attempts = 0;
  const me = await telegramApiCall<{ username: string }>("getMe", undefined, {
    botToken: secretToken,
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("too many", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ ok: true, result: { id: 42, username: "heron_bot" } });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(me.username, "heron_bot");

  // Token must be redacted from 401/error messages
  await assert.rejects(
    () =>
      telegramApiCall("getMe", undefined, {
        botToken: secretToken,
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response(`Unauthorized for ${secretToken}`, { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 401 && !err.message.includes(secretToken),
  );

  // Telegram ok:false envelope
  await assert.rejects(
    () =>
      telegramApiCall("sendMessage", { chat_id: "1", text: "x" }, {
        botToken: secretToken,
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp({ ok: false, error_code: 400, description: "chat not found" })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /chat not found/.test(err.message),
  );

  // Non-JSON response
  await assert.rejects(
    () =>
      telegramApiCall("getMe", undefined, {
        botToken: secretToken,
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>err</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF loopback guard
  await assert.rejects(
    () => telegramApiCall("getMe", undefined, { botToken: secretToken, apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("telegram plugin: fetchTelegramSourceItems, sendTelegramMessage, testTelegramConnection, secret masking, and hot-toggle", async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/getMe")) return jsonResp({ ok: true, result: { id: 100, username: "heron_assistant_bot" } });
    if (url.endsWith("/sendMessage")) return jsonResp({ ok: true, result: { message_id: 777 } });
    return jsonResp({
      ok: true,
      result: [
        {
          update_id: 501,
          message: {
            message_id: 88,
            date: 1764505000,
            chat: { id: 12345, type: "private", first_name: "Owner" },
            from: { first_name: "Owner" },
            text: "请帮我盯一下今天的 arXiv",
          },
        },
      ],
    });
  }) as typeof fetch;

  const items = await fetchTelegramSourceItems(
    { config: { chatId: "12345", maxItems: 10 } },
    { botToken: "111:AAA" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "tg:12345:88");

  const sent = await sendTelegramMessage(
    { chatId: "12345", text: "每日摘要已送达", parseMode: "Markdown" },
    { botToken: "111:AAA", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(sent.messageId, "777");

  const { store, dir } = tempStore();
  try {
    const okConn = await testTelegramConnection(
      { config: { botToken: "111:AAA" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /@heron_assistant_bot/);

    const plugins = new PluginService(store, [telegramPlugin]);
    plugins.update("telegram", { enabled: true, config: { botToken: "secret_tg_tok" } });
    const tokField = plugins.view("telegram")?.fields.find((f) => f.key === "botToken");
    assert.equal(tokField?.hasValue, true);
    assert.equal(tokField?.value, undefined);

    // Tool input validation
    const ctx = { store, pluginId: "telegram", config: plugins.config("telegram") };
    const badUpd = await telegramPlugin.tools.find((t) => t.name === "telegram_updates")!.execute!(ctx, { chatId: "bad!" });
    assert.equal(badUpd.isError, true);
    const badSend = await telegramPlugin.tools.find((t) => t.name === "telegram_send_message")!.execute!(ctx, { text: "hi" });
    assert.equal(badSend.isError, true);

    // Hot-disable blocks fetchSource
    const src = store.addSource({ name: "TG", type: "telegram", config: {} });
    plugins.update("telegram", { enabled: false });
    await assert.rejects(() => plugins.fetchSource(src), /停用|禁用/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
