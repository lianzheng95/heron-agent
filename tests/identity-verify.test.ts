import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { FeishuService } from "../server/feishu-service.js";
import { ingestItems } from "../server/events.js";
import type { FeishuClient, FeishuMessage } from "../server/feishu.js";
import type { FeishuWsOptions, FeishuWsTransport } from "../server/feishu-ws.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-verify-"));
  const store = new Store(dir);
  store.config.feishu = { appId: "cli_test", appSecret: "secret", mode: "ws" };
  store.saveConfig();
  return { store, dir };
}

function fakeClient(): FeishuClient {
  return {
    appId: "cli_test",
    async userName() {
      return "张三";
    },
    async listChats() {
      return [];
    },
  } as unknown as FeishuClient;
}

function startService(store: Store) {
  let captured: FeishuWsOptions | undefined;
  const service = new FeishuService(
    store,
    (sourceId, items) => {
      const source = store.getSource(sourceId);
      if (source) ingestItems(store, source, items);
    },
    {
    clientFactory: fakeClient,
    wsFactory: (options) => {
      captured = options;
      return {
        connected: true,
        async start() {
          options.onReady?.();
          return true;
        },
        async stop() {},
      } as FeishuWsTransport;
    },
  });
  service.start();
  return { service, options: () => captured };
}

function message(overrides: Partial<FeishuMessage>): FeishuMessage {
  return {
    messageId: "om_1",
    chatId: "oc_1",
    createTime: Date.now(),
    msgType: "text",
    text: "hello",
    senderType: "user",
    senderId: "ou_new",
    senderName: "张三",
    ...overrides,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a verification code sent from Feishu proves and binds that account", async () => {
  const { store, dir } = fixture();
  try {
    const { service, options } = startService(store);
    await service.whenSettled();
    const pending = service.startVerification();
    assert.match(pending.code, /^\d{6}$/);
    assert.equal(service.pendingVerification()?.code, pending.code);

    options()?.onMessage?.(message({ text: `  ${pending.code}  `, senderId: "ou_owner" }));
    await tick();

    const binding = store.owner.bindings?.[0];
    assert.ok(binding, "the binding is created from the message itself");
    assert.equal(binding?.kind, "feishu");
    assert.equal(binding?.id, "ou_owner", "the open_id comes from the sender, not from the user");
    assert.equal(binding?.verified, true);
    assert.equal(binding?.method, "code");
    assert.equal(binding?.displayName, "张三");
    assert.equal(service.pendingVerification(), undefined, "the code is consumed");
    assert.equal(store.db.count("events"), 0, "a verification message is not content");

    service.stop();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a wrong code does not bind anything and still flows into the inbox", async () => {
  const { store, dir } = fixture();
  try {
    const { service, options } = startService(store);
    await service.whenSettled();
    const pending = service.startVerification();

    options()?.onMessage?.(message({ messageId: "om_other", text: "123456", senderId: "ou_stranger" }));
    await tick();

    assert.equal(store.owner.bindings?.length ?? 0, 0, "a guess that misses the code binds nothing");
    assert.equal(store.db.count("events"), 1, "it is ordinary content instead");
    assert.equal(service.pendingVerification()?.code, pending.code, "the code stays valid until it expires or is cancelled");

    service.cancelVerification();
    assert.equal(service.pendingVerification(), undefined);
    service.stop();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("diagnose reports a missing read scope instead of a silent zero", async () => {
  const { store, dir } = fixture();
  try {
    const service = new FeishuService(store, () => {}, {
      clientFactory: () =>
        ({
          appId: "cli_test",
          async botInfo() {
            return { name: "Heron-Agent" };
          },
          async listChats() {
            return [{ chatId: "oc_1", name: "HeronAgent 测试群" }];
          },
          async listMessages() {
            throw new Error("飞书接口错误 230027：（缺少读群消息的权限：加 im:message.group_msg）");
          },
        }) as unknown as FeishuClient,
      wsFactory: () => ({
        connected: false,
        async start() {
          return false;
        },
        async stop() {},
      }),
    });

    const diagnosis = await service.diagnose();
    assert.equal(diagnosis.canReadMessages, false);
    assert.equal(diagnosis.chats, 1);
    assert.equal(diagnosis.bot, "Heron-Agent");
    assert.match(diagnosis.error ?? "", /im:message\.group_msg/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an expired code is dropped instead of being honoured later", async () => {  const { store, dir } = fixture();
  try {
    const { service } = startService(store);
    await service.whenSettled();
    service.startVerification();
    store.db.setMeta("feishu:verify", JSON.stringify({ code: "111111", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() - 1000).toISOString() }));
    assert.equal(service.pendingVerification(), undefined);
    assert.equal(store.db.getMeta("feishu:verify"), "", "an expired entry is cleared");
    service.stop();
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
