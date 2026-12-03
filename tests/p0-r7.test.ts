import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { normalizeWebhookPayload } from "../server/webhook.js";
import { UserRegistry } from "../server/users.js";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("P0-R7-02: PATCH /api/plugins/:id supports revoking saved secrets via clearSecrets while keeping blank-patch safety", async () => {
  const dir = tempDir("heron-p0-r7-secret-");
  const store = new Store(dir);
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Save an optional secret (GitHub token) + non-secret field
    const r1 = await fetch(`${base}/api/plugins/github`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        config: { token: "ghp_secret_12345", apiBaseUrl: "https://api.github.com" },
      }),
    });
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as { plugin: { fields: Array<{ key: string; hasValue: boolean; value?: unknown }> } };
    const tokenField1 = j1.plugin.fields.find((f) => f.key === "token");
    assert.equal(tokenField1?.hasValue, true);
    assert.equal(tokenField1?.value, undefined, "secret value must never be returned");

    // 2. Blank patch still keeps existing secret
    const r2 = await fetch(`${base}/api/plugins/github`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ config: { token: "" } }),
    });
    assert.equal(r2.status, 200);
    const j2 = (await r2.json()) as { plugin: { fields: Array<{ key: string; hasValue: boolean }> } };
    assert.equal(j2.plugin.fields.find((f) => f.key === "token")?.hasValue, true);

    // 3. Explicit clearSecrets revokes the secret without touching non-secret fields
    const r3 = await fetch(`${base}/api/plugins/github`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clearSecrets: ["token", "apiBaseUrl"] }),
    });
    assert.equal(r3.status, 200);
    const j3 = (await r3.json()) as { plugin: { fields: Array<{ key: string; hasValue: boolean; value?: unknown }> } };
    assert.equal(j3.plugin.fields.find((f) => f.key === "token")?.hasValue, false);
    assert.equal(
      j3.plugin.fields.find((f) => f.key === "apiBaseUrl")?.value,
      "https://api.github.com",
      "clearSecrets must only remove secret/password fields",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-R7-03: normalizeWebhookPayload strips javascript:/data: XSS URLs across formats while keeping http(s)", () => {
  const generic = normalizeWebhookPayload(
    [
      { id: "1", title: "XSS attempt", url: "javascript:alert(document.cookie)", text: "click me" },
      { id: "2", title: "Data URI", url: "data:text/html,<script>alert(1)</script>", text: "hello" },
      { id: "3", title: "Safe link", url: "https://example.com/post/3", text: "ok" },
    ],
    "auto",
  );
  assert.equal(generic.length, 3);
  assert.equal(generic[0].url, "");
  assert.equal(generic[1].url, "");
  assert.equal(generic[2].url, "https://example.com/post/3");

  const feishu = normalizeWebhookPayload(
    {
      event: {
        message: {
          message_id: "om_xss_1",
          content: JSON.stringify({ text: "测试消息" }),
          link: "JAVASCRIPT:void(0)",
        },
      },
    },
    "feishu",
  );
  assert.equal(feishu.length, 1);
  assert.equal(feishu[0].url, "");
});

test("P0-R7-04: UserRegistry.shutdownAsync awaits Runtime.stop and releases SQLite handles cleanly", async () => {
  const dir = tempDir("heron-p0-r7-users-");
  const registry = new UserRegistry(dir);
  const res1 = registry.login("alice");
  const res2 = registry.login("bob");
  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);
  assert.equal(registry.list().length, 2);

  await registry.shutdownAsync();
  assert.equal(registry.list().length, 0);

  // Removing directory immediately succeeds on Windows only when all SQLite handles are closed.
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(fs.existsSync(dir), false);
});
