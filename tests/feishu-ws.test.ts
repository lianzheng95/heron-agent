import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { FeishuService } from "../server/feishu-service.js";
import { messageFromEvent } from "../server/feishu-ws.js";
import { ingestItems } from "../server/events.js";
import type { FeishuClient } from "../server/feishu.js";
import type { FeishuWsOptions, FeishuWsTransport } from "../server/feishu-ws.js";
import type { SourceItem } from "../server/types.js";

function fixture(configure: (store: Store) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-feishu-ws-"));
  const store = new Store(dir);
  configure(store);
  return { store, dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function fakeClient(): FeishuClient {
  return {
    appId: "cli_test",
    async listChats() {
      return [];
    },
    async listMessages() {
      return { messages: [], hasMore: false };
    },
    async botInfo() {
      return { name: "测试机器人" };
    },
    async sendText() {
      return "om_x";
    },
  } as unknown as FeishuClient;
}

test("a long-connection event maps into the same message shape as polling", () => {
  const message = messageFromEvent({
    message: {
      message_id: "om_1",
      chat_id: "oc_1",
      create_time: "1764000000000",
      msg_type: "post",
      content: JSON.stringify({ title: "周报", content: [[{ tag: "text", text: "第一段" }]] }),
    },
    sender: { sender_type: "user", sender_id: { open_id: "ou_1" } },
  });
  assert.equal(message?.messageId, "om_1");
  assert.equal(message?.chatId, "oc_1");
  assert.equal(message?.createTime, 1_764_000_000_000);
  assert.equal(message?.text, "周报\n第一段");
  assert.equal(message?.senderType, "user");
  assert.equal(messageFromEvent({}), undefined);
});

test("the long connection becomes the transport and feeds the inbox", async () => {
  const { store, dir } = fixture((instance) => {
    instance.config.feishu = { appId: "cli_test", appSecret: "secret", mode: "auto" };
    instance.saveConfig();
  });
  const ingested: SourceItem[][] = [];
  let captured: FeishuWsOptions | undefined;
  let stopped = false;
  try {
    const service = new FeishuService(
      store,
      (sourceId, items) => {
        ingested.push(items);
        // Real ingest path: this is what records `source_seen` for dedupe.
        const source = store.getSource(sourceId);
        if (source) ingestItems(store, source, items);
      },
      {
        clientFactory: fakeClient,
        wsFactory: (options) => {
          captured = options;
          const transport: FeishuWsTransport & { connected: boolean } = {
            connected: false,
            async start() {
              transport.connected = true;
              options.onReady?.();
              return true;
            },
            async stop() {
              stopped = true;
              transport.connected = false;
            },
          };
          return transport;
        },
      },
    );
    service.start();
    await service.whenSettled();

    const status = service.status();
    assert.equal(status.transport, "ws");
    assert.equal(status.connected, true);
    assert.equal(status.watching, true);

    captured?.onMessage({
      messageId: "om_live",
      chatId: "oc_1",
      createTime: Date.now(),
      msgType: "text",
      text: "线上告警了",
      senderType: "user",
    });
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0][0].externalId, "om_live");
    assert.ok(service.status().lastEventAt, "the event time is recorded");

    // Duplicate delivery of the same message id is dropped.
    captured?.onMessage({
      messageId: "om_live",
      chatId: "oc_1",
      createTime: Date.now(),
      msgType: "text",
      text: "线上告警了",
      senderType: "user",
    });
    assert.equal(ingested.length, 1);

    // The bot's own message never re-enters the inbox.
    captured?.onMessage({
      messageId: "om_bot",
      chatId: "oc_1",
      createTime: Date.now(),
      msgType: "text",
      text: "已收到",
      senderType: "app",
    });
    assert.equal(ingested.length, 1);

    service.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(stopped, true, "stopping the service closes the socket");
    assert.equal(service.status().transport, "off");
  } finally {
    close(store, dir);
  }
});

test("auto mode falls back to polling when the socket cannot connect", async () => {
  const { store, dir } = fixture((instance) => {
    instance.config.feishu = { appId: "cli_test", appSecret: "secret", mode: "auto" };
    instance.saveConfig();
  });
  try {
    const service = new FeishuService(store, () => {}, {
      clientFactory: fakeClient,
      wsFactory: () => ({
        connected: false,
        async start() {
          return false;
        },
        async stop() {},
      }),
    });
    service.start();
    await service.whenSettled();

    const status = service.status();
    assert.equal(status.transport, "poll");
    assert.equal(status.watching, true);
    assert.match(status.lastError ?? "", /长连接/);
    service.stop();
  } finally {
    close(store, dir);
  }
});

test("ws mode reports the failure instead of silently polling", async () => {
  const { store, dir } = fixture((instance) => {
    instance.config.feishu = { appId: "cli_test", appSecret: "secret", mode: "ws" };
    instance.saveConfig();
  });
  try {
    const service = new FeishuService(store, () => {}, {
      clientFactory: fakeClient,
      wsFactory: () => ({
        connected: false,
        async start() {
          return false;
        },
        async stop() {},
      }),
    });
    service.start();
    await service.whenSettled();
    assert.equal(service.status().transport, "off");
    assert.equal(service.status().watching, false);
    assert.ok(service.status().lastError);
    service.stop();
  } finally {
    close(store, dir);
  }
});
