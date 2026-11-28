import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserRegistry, decodeUsernameHeader, validateUsername } from "../server/users.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-users-"));
}

function removeDir(dir: string): void {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      // Windows keeps SQLite handles for a moment after close.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

test("usernames: Chinese/letters/digits/_/- accepted; traversal and illegal names rejected", () => {
  for (const name of ["alice", "Alice_2", "user-b", "张三", "用户_1-2", "a".repeat(32)]) {
    const result = validateUsername(name);
    assert.equal(result.ok, true, `${name} should be accepted`);
  }
  // Surrounding whitespace is normalised away.
  assert.deepEqual(validateUsername("  张三  "), { ok: true, username: "张三" });

  for (const name of [
    "",
    "   ",
    "a".repeat(33),
    "../evil",
    "..\\evil",
    "a/b",
    "a\\b",
    "a b",
    "a:b",
    "a*b",
    "a?b",
    'a"b',
    "a<b",
    "a>b",
    "a|b",
    ".",
    "..",
    "CON",
    "lpt1",
    "张三/../x",
  ]) {
    assert.equal(validateUsername(name).ok, false, `${JSON.stringify(name)} should be rejected`);
  }
  assert.equal(validateUsername(42).ok, false);
});

test("x-user header: percent-decoded usernames work, malformed encodings are rejected", () => {
  assert.deepEqual(decodeUsernameHeader(encodeURIComponent("张三")), { ok: true, username: "张三" });
  assert.equal(decodeUsernameHeader(undefined).ok, false);
  assert.equal(decodeUsernameHeader("").ok, false);
  assert.equal(decodeUsernameHeader("%E0%A4%A").ok, false, "malformed percent-encoding");
  assert.equal(decodeUsernameHeader(encodeURIComponent("../evil")).ok, false, "encoded traversal");
});

test("user registry: per-user directories stay isolated and are rehydrated after restart", () => {
  const dir = tempDir();
  const registry = new UserRegistry(dir);
  try {
    assert.deepEqual(registry.loadExisting(), []);

    const first = registry.login("测试用户A");
    const second = registry.login("user-b");
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(first.created, true, "login of a new name creates it");
    assert.equal(second.created, true);
    assert.equal(first.instance.dir, path.join(dir, "users", "测试用户A"));
    assert.equal(second.instance.dir, path.join(dir, "users", "user-b"));

    // Logging in again mounts the same instance and does not recreate data.
    const again = registry.login("测试用户A");
    assert.equal(again.ok, true);
    if (again.ok) {
      assert.equal(again.created, false);
      assert.equal(again.instance, first.instance);
    }

    first.instance.store.addSource({ name: "A 专用来源", type: "demo", config: {} });
    first.instance.store.createChatSession("A 的对话");
    const hookSource = first.instance.store.addSource({
      name: "A webhook",
      type: "webhook",
      config: { secret: "test-secret" },
    });

    assert.equal(
      second.instance.store.listSources().some((source) => source.name === "A 专用来源"),
      false,
      "B must not see A's sources",
    );
    assert.equal(second.instance.store.listChatSessions().length, 1, "B keeps its own default chat session");
    assert.ok(fs.existsSync(path.join(first.instance.dir, "alwayson.db")));
    assert.ok(fs.existsSync(path.join(first.instance.dir, "memory", "PROFILE.md")));
    assert.equal(registry.findSourceOwner(hookSource.id)?.username, "测试用户A");

    // Traversal attempts never touch the filesystem outside data/users/.
    const evil = registry.login("../outside");
    assert.equal(evil.ok, false);
    assert.equal(fs.existsSync(path.join(dir, "outside")), false);
    assert.deepEqual(registry.list().sort(), ["user-b", "测试用户A"].sort());

    registry.shutdown();

    // Restart: the startup scan re-initialises every existing directory.
    const reloaded = new UserRegistry(dir);
    try {
      const names = reloaded.loadExisting();
      assert.ok(names.includes("测试用户A"), "Chinese user directory reloads");
      assert.ok(names.includes("user-b"));

      const restored = reloaded.find("测试用户A");
      assert.ok(restored);
      if (restored) {
        assert.ok(restored.store.listSources().some((source) => source.name === "A 专用来源"));
        assert.ok(restored.store.listChatSessions().some((session) => session.title === "A 的对话"));
      }
      assert.equal(reloaded.findSourceOwner(hookSource.id)?.username, "测试用户A");
      const relogin = reloaded.login("测试用户A");
      assert.equal(relogin.ok, true);
      if (relogin.ok) assert.equal(relogin.created, false, "existing user is not recreated");
    } finally {
      reloaded.shutdown();
    }
  } finally {
    registry.shutdown();
    removeDir(dir);
  }
});
