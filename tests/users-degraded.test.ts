import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserRegistry } from "../server/users.js";

test("boot records user directories that cannot be opened", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-users-"));
  const registry = new UserRegistry(dir);
  try {
    const badDir = path.join(dir, "users", "bad-user");
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, "alwayson.db"), "THIS IS NOT SQLITE\n".repeat(20));

    const loaded = registry.loadExisting();
    assert.deepEqual(loaded, []);
    assert.deepEqual(registry.failures(), ["bad-user"]);
    assert.deepEqual(registry.list(), []);
    // The getter returns a copy; callers cannot mutate the registry state.
    registry.failures().push("nope");
    assert.deepEqual(registry.failures(), ["bad-user"]);
  } finally {
    registry.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows can keep the failed SQLite handle briefly; the temp dir is disposable.
    }
  }
});

test("a user directory with state but no database is refused, not recreated empty", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-users-lost-"));
  const registry = new UserRegistry(dir);
  try {
    const lostDir = path.join(dir, "users", "lost-user");
    fs.mkdirSync(path.join(lostDir, "memory"), { recursive: true });
    fs.writeFileSync(path.join(lostDir, "config.json"), JSON.stringify({ provider: "deepseek" }));
    fs.writeFileSync(path.join(lostDir, "memory", "USER.md"), "# profile\n");

    const loaded = registry.loadExisting();
    assert.deepEqual(loaded, []);
    assert.deepEqual(registry.failures(), ["lost-user"]);
    assert.throws(() => registry.login("lost-user"), /数据库缺失/);
    assert.equal(fs.existsSync(path.join(lostDir, "alwayson.db")), false, "no empty DB is created");

    // A genuinely empty directory is still a normal registration.
    const fresh = registry.login("fresh-user");
    assert.equal(fresh.ok, true);
    assert.equal(fs.existsSync(path.join(dir, "users", "fresh-user", "alwayson.db")), true);
  } finally {
    registry.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may keep a failed SQLite handle briefly.
    }
  }
});

test("a corrupt database gets a recovery hint instead of a raw SQLite error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-users-corrupt-"));
  const registry = new UserRegistry(dir);
  try {
    const badDir = path.join(dir, "users", "corrupt-user");
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, "alwayson.db"), "NOT SQLITE\n".repeat(100));
    const loaded = registry.loadExisting();
    assert.deepEqual(loaded, []);
    assert.deepEqual(registry.failures(), ["corrupt-user"]);
    assert.throws(() => registry.login("corrupt-user"), /无法打开|备份/);
  } finally {
    registry.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may keep the failed SQLite handle briefly.
    }
  }
});
