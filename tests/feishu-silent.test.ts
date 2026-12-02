import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { FeishuService } from "../server/feishu-service.js";
import type { FeishuClient } from "../server/feishu.js";

function fixture(mode: "auto" | "ws") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-silent-"));
  const store = new Store(dir);
  store.config.feishu = { appId: "cli_test", appSecret: "secret", mode, defaultChatId: "oc_1" };
  store.saveConfig();
  return { store, dir };
}

function clientWithNewMessage(): FeishuClient {
  return {
    appId: "cli_test",
    async listChats() {
      return [{ chatId: "oc_1", name: "群" }];
    },
    async listMessages() {
      // A human message that arrived after the socket came up.
      return {
        messages: [{ messageId: "om_new", chatId: "oc_1", createTime: Date.now(), msgType: "text", text: "在吗", senderType: "user" }],
        hasMore: false,
      };
    },
  } as unknown as FeishuClient;
}

function wsFactoryOk() {
  return {
    connected: true,
    async start() {
      return true;
    },
    async stop() {},
  };
}

test("auto mode falls back to polling when the socket stays silent", async () => {
  const { store, dir } = fixture("auto");
  try {
    const service = new FeishuService(store, () => {}, { clientFactory: clientWithNewMessage, wsFactory: wsFactoryOk });
    service.start();
    await service.whenSettled();
    assert.equal(service.status().transport, "ws");

    // One observation is not proof yet.
    assert.equal(await service.checkSilentSocket(), false);
    assert.equal(service.status().transport, "ws");

    assert.equal(await service.checkSilentSocket(), true, "two strikes switch the transport");
    assert.equal(service.status().transport, "poll");
    assert.match(service.status().lastError ?? "", /长连接已连接但收不到事件/);
    service.stop();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ws mode explains the silence instead of silently polling", async () => {
  const { store, dir } = fixture("ws");
  try {
    const service = new FeishuService(store, () => {}, { clientFactory: clientWithNewMessage, wsFactory: wsFactoryOk });
    service.start();
    await service.whenSettled();
    await service.checkSilentSocket();
    await service.checkSilentSocket();

    assert.equal(service.status().transport, "ws", "the user pinned the socket; do not override");
    assert.match(service.status().lastError ?? "", /事件订阅/);
    assert.match(service.status().lastError ?? "", /不会自动回退/);
    service.stop();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a quiet chat is not treated as a silent socket", async () => {
  const { store, dir } = fixture("auto");
  try {
    const client = {
      appId: "cli_test",
      async listChats() {
        return [{ chatId: "oc_1", name: "群" }];
      },
      async listMessages() {
        return { messages: [], hasMore: false };
      },
    } as unknown as FeishuClient;
    const service = new FeishuService(store, () => {}, { clientFactory: () => client, wsFactory: wsFactoryOk });
    service.start();
    await service.whenSettled();
    assert.equal(await service.checkSilentSocket(), false);
    assert.equal(await service.checkSilentSocket(), false);
    assert.equal(service.status().transport, "ws", "no messages means no evidence of a problem");
    service.stop();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
