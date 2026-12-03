import test from "node:test";
import assert from "node:assert/strict";
import { FeishuWatcher } from "../server/feishu-watch.js";
import type { FeishuClient, FeishuChat, FeishuMessage } from "../server/feishu.js";
import type { Store } from "../server/store.js";
import type { SourceItem } from "../server/types.js";

function fakeStore() {
  const meta = new Map<string, string>();
  const seen = new Set<string>();
  const store = {
    db: {
      getMeta: (key: string) => meta.get(key),
      setMeta: (key: string, value: string) => {
        meta.set(key, value);
      },
    },
    hasSeen: (_sourceId: string, key: string) => seen.has(key),
    recordSourcePoll: () => {},
  } as unknown as Store;
  return { store, meta, seen };
}

function message(overrides: Partial<FeishuMessage>): FeishuMessage {
  return {
    messageId: "om_1",
    chatId: "oc_1",
    createTime: Date.now(),
    msgType: "text",
    text: "hello",
    senderType: "user",
    ...overrides,
  };
}

function fakeClient(
  chats: FeishuChat[],
  messages: FeishuMessage[],
): FeishuClient & { calls: number } {
  const client = {
    calls: 0,
    async listChats() {
      return chats;
    },
    async listMessages() {
      client.calls += 1;
      return { messages, hasMore: false };
    },
  };
  return client as unknown as FeishuClient & { calls: number };
}

test("the watcher turns new chat messages into inbox items once", async () => {
  const { store, meta, seen } = fakeStore();
  const client = fakeClient([{ chatId: "oc_1", name: "运维群" }], [
    message({ messageId: "om_user", text: "线上挂了", createTime: 1_764_000_000_000 }),
    message({ messageId: "om_bot", senderType: "app", text: "已收到", createTime: 1_764_000_001_000 }),
  ]);
  const ingested: SourceItem[][] = [];
  const watcher = new FeishuWatcher(
    {
      store,
      client,
      sourceId: "src_feishu",
      ingest: (_id, items) => {
        ingested.push(items);
        for (const item of items) seen.add(item.externalId);
      },
    },
    { now: () => 1_764_000_100_000, lookbackMs: 10 * 60_000 },
  );

  const first = await watcher.pollOnce();
  assert.equal(first.newMessages, 1, "the bot's own message is not re-ingested");
  assert.equal(ingested.length, 1);
  assert.equal(ingested[0][0].externalId, "om_user");
  assert.match(ingested[0][0].abstract ?? "", /运维群/);
  assert.equal(meta.get("feishu:cursor:oc_1"), String(1_764_000_001_000 + 1));

  const second = await watcher.pollOnce();
  assert.equal(second.newMessages, 0, "dedupe uses the Feishu message id");
  assert.equal(ingested.length, 1);
});

test("an explicit chat allowlist skips discovery filtering surprises", async () => {
  const { store } = fakeStore();
  const chats = [
    { chatId: "oc_1", name: "要的" },
    { chatId: "oc_2", name: "不要的" },
  ];
  const client = fakeClient(chats, [message({ messageId: "om_a" })]);
  const polled: string[] = [];
  const original = client.listMessages.bind(client);
  (client as unknown as { listMessages: (chatId: string) => Promise<unknown> }).listMessages = async (chatId: string) => {
    polled.push(chatId);
    return original(chatId);
  };

  const watcher = new FeishuWatcher(
    { store, client, sourceId: "src_feishu", ingest: () => {} },
    { watchChats: ["oc_1"], now: () => Date.now() },
  );
  await watcher.pollOnce();
  assert.deepEqual(polled, ["oc_1"]);
});

test("a failing chat list is recorded instead of thrown", async () => {
  const { store, meta } = fakeStore();
  const client = {
    async listChats() {
      throw new Error("飞书接口错误 99991672：no permission");
    },
    async listMessages() {
      return { messages: [], hasMore: false };
    },
  } as unknown as FeishuClient;
  const watcher = new FeishuWatcher({ store, client, sourceId: "src_feishu", ingest: () => {} });
  const result = await watcher.pollOnce();
  assert.equal(result.newMessages, 0);
  assert.match(meta.get("feishu:last_error") ?? "", /99991672/);
  assert.equal(watcher.status().running, false, "pollOnce does not start the loop");
});
