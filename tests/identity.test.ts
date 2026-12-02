import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { displayNameFor, cleanOwnerName, normalizeOwner, ownerPromptLine } from "../server/identity.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-identity-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("an old feishuOpenId becomes an unverified binding", () => {
  const owner = normalizeOwner({ name: "老王", feishuOpenId: "ou_abc" });
  assert.equal(owner.feishuOpenId, undefined, "the legacy field is dropped");
  assert.deepEqual(owner.bindings, [
    { kind: "feishu", id: "ou_abc", verified: false, method: "claim", at: new Date(0).toISOString() },
  ]);
});

test("names resolve app-first, then Heron, then the local username", () => {
  const account = { userId: "usr_1", username: "alice_dev", createdAt: "2026-11-01T00:00:00.000Z" };

  assert.equal(displayNameFor(account, {}), "alice_dev");
  assert.equal(displayNameFor(account, { name: "老王" }), "老王");
  assert.equal(
    displayNameFor(account, { name: "老王", bindings: [{ kind: "feishu", id: "ou_1", displayName: "张三", verified: false, at: "" }] }, "feishu"),
    "张三",
    "inside Feishu the Feishu name wins",
  );
  assert.equal(
    displayNameFor(account, { name: "老王", bindings: [{ kind: "feishu", id: "ou_1", verified: false, at: "" }] }, "feishu"),
    "老王",
    "a binding without a name falls back to the Heron name",
  );
});

test("a sentence answer becomes a name", () => {
  assert.equal(cleanOwnerName("你好，我叫林岚。"), "林岚");
  assert.equal(cleanOwnerName("我是老王"), "老王");
  assert.equal(cleanOwnerName(" 叫我 Leo "), "Leo");
  assert.equal(cleanOwnerName("「阿宝」"), "阿宝");
  assert.equal(cleanOwnerName("林岚"), "林岚");
});

test("the prompt tells the model when an app uses a different name", () => {
  const account = { userId: "usr_1", username: "alice_dev", createdAt: "" };
  const line = ownerPromptLine(account, {
    name: "老王",
    timezone: "Asia/Shanghai",
    bindings: [{ kind: "feishu", id: "ou_1", displayName: "张三", verified: false, at: "" }],
  });
  assert.match(line, /「老王」/);
  assert.match(line, /飞书里显示为「张三」/);
  assert.match(line, /Asia\/Shanghai/);
});

test("the store keeps one immutable userId and manages bindings", () => {
  const { store, dir } = fixture();
  try {
    const first = store.account.userId;
    assert.match(first, /^usr_/);
    assert.ok(fs.existsSync(path.join(dir, "account.json")));

    const bound = store.bindIdentity({ kind: "feishu", id: "ou_1", displayName: "张三", verified: false, method: "claim", at: "" });
    assert.equal(bound.bindings?.length, 1);
    assert.equal(store.owner.bindings?.[0].displayName, "张三");

    const replaced = store.bindIdentity({ kind: "feishu", id: "ou_1", displayName: "张三丰", verified: true, method: "code", at: "" });
    assert.equal(replaced.bindings?.length, 1, "rebinding the same id replaces instead of duplicating");
    assert.equal(replaced.bindings?.[0].verified, true);

    assert.equal(store.unbindIdentity("feishu").bindings?.length, 0);
    store.close();

    const reopened = new Store(dir);
    assert.equal(reopened.account.userId, first, "the account id survives a restart");
    reopened.close();
  } finally {
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});
