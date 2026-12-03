import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../server/store.js";
import { Runtime, sanitizeSourceConfigForWorker } from "../server/runtime.js";
import { createChatAgent } from "../server/pi.js";
import { arxivPlugin, parseArxivFeed, testArxivConnection } from "../server/plugins/builtin/arxiv.js";
import { createMemoryNotifier } from "../server/outbox.js";

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function saveEnv(keys: string[]): Record<string, string | undefined> {
  const snapshot: Record<string, string | undefined> = {};
  for (const key of keys) snapshot[key] = process.env[key];
  return snapshot;
}

function restoreEnv(snapshot: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test("P0-R9-1: per-user API keys stay isolated from process.env and other users, and wire into Pi agents", () => {
  const envBackup = saveEnv([
    "DEEPSEEK_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_OAUTH_TOKEN",
  ]);
  const dirA = mkTempDir("heron-p0r9-alice-");
  const dirB = mkTempDir("heron-p0r9-bob-");

  try {
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_OAUTH_TOKEN;

    const storeA = new Store(dirA);
    const storeB = new Store(dirB);
    const runtimeA = new Runtime(storeA, { notifier: createMemoryNotifier(), autoBackup: false });

    // Alice saves her own DeepSeek key: must NOT mutate global process.env or leak to Bob.
    runtimeA.updateSettings({ provider: "deepseek", apiKey: "sk-alice-private-key" });
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined);
    assert.equal(storeA.apiKeyFor("deepseek"), "sk-alice-private-key");
    assert.equal(storeA.hasApiKey("deepseek"), true);
    assert.equal(storeB.hasApiKey("deepseek"), false);
    assert.equal(storeB.apiKeyFor("deepseek"), undefined);

    // Reloading Alice's store from disk also must NOT pollute global process.env.
    storeA.close();
    const storeAReloaded = new Store(dirA);
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined);
    assert.equal(storeAReloaded.apiKeyFor("deepseek"), "sk-alice-private-key");
    assert.equal(storeB.hasApiKey("deepseek"), false);

    // Clearing Alice's key must NOT wipe a server-level .env key used by Bob.
    process.env.DEEPSEEK_API_KEY = "sk-server-shared-key";
    const runtimeAReloaded = new Runtime(storeAReloaded, { notifier: createMemoryNotifier(), autoBackup: false });
    runtimeAReloaded.updateSettings({ clearKey: true });
    assert.equal(process.env.DEEPSEEK_API_KEY, "sk-server-shared-key");
    assert.equal(storeB.apiKeyFor("deepseek"), "sk-server-shared-key");

    // Anthropic auth token fallback works consistently between hasApiKey and apiKeyFor.
    process.env.ANTHROPIC_AUTH_TOKEN = "oauth-anthropic-token";
    assert.equal(storeB.hasApiKey("anthropic"), true);
    assert.equal(storeB.apiKeyFor("anthropic"), "oauth-anthropic-token");

    // createChatAgent wires apiKeyFor into Pi Agent's getApiKey callback.
    const { agent } = createChatAgent({
      getState: () => storeB.state,
      save: () => storeB.saveConfig(),
      createMonitor: () => {
        throw new Error("unused");
      },
      updateMonitor: () => undefined,
      addSource: () => {
        throw new Error("unused");
      },
      listPendingApprovals: () => [],
      decideApproval: () => undefined,
      readProfile: () => ({ profile: "" }),
      updateProfile: () => "",
      buildDigest: () => "",
      getTask: () => undefined,
      apiKeyFor: (provider) => (provider === "deepseek" ? "sk-scoped-chat-key" : undefined),
    });
    const getApiKey = (agent as unknown as { getApiKey?: (provider: string) => string | undefined }).getApiKey;
    assert.equal(typeof getApiKey, "function");
    assert.equal(getApiKey?.("deepseek"), "sk-scoped-chat-key");

    // Verify all other in-process Agent call sites wire getApiKey as well.
    for (const relPath of ["server/onboarding-llm.ts", "server/profile-probe.ts", "server/evolution.ts"]) {
      const source = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
      assert.match(source, /getApiKey:\s*\(provider:\s*string\)\s*=>\s*store\.apiKeyFor\(provider\)/);
    }

    storeAReloaded.close();
    storeB.close();
  } finally {
    restoreEnv(envBackup);
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test("P0-R9-2: sanitizeSourceConfigForWorker strips all credential fields while preserving safe config", () => {
  const safe = sanitizeSourceConfigForWorker({
    url: "https://example.com/feed.xml",
    query: "cat:cs.AI",
    maxItems: 10,
    mailbox: "INBOX",
    secret: "whsec_123",
    token: "tok_abc",
    accessToken: "acc_xyz",
    password: "p@ss",
    apiKey: "key_123",
    api_key: "key_456",
    appSecret: "app_sec",
    cookie: "sid=abc",
    authHeader: "Bearer xyz",
    privateKey: "mock-private-key-material",
  });

  assert.deepEqual(safe, {
    url: "https://example.com/feed.xml",
    query: "cat:cs.AI",
    maxItems: 10,
    mailbox: "INBOX",
  });
});

test("P0-R9-3: parseArxivFeed sanitizes non-http(s) URLs and arxivPlugin provides a working test hook", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>https://arxiv.org/abs/2601.00001v1</id>
    <title>Safe Paper With Safe Link</title>
    <summary>Clean summary</summary>
    <published>2026-01-01T00:00:00Z</published>
    <link rel="alternate" href="https://arxiv.org/abs/2601.00001v1" />
  </entry>
  <entry>
    <id>https://arxiv.org/abs/2601.00002v1</id>
    <title>Fallback To Safe Id</title>
    <summary>Link is malicious, id is https</summary>
    <link rel="alternate" href="javascript:alert(1)" />
  </entry>
  <entry>
    <id>javascript:alert(2)</id>
    <title>Fully Malicious Entry</title>
    <summary>Both link and id are unsafe</summary>
    <link rel="alternate" href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;" />
  </entry>
</feed>`;

  const items = parseArxivFeed(xml);
  assert.equal(items.length, 2);
  assert.equal(items[0].url, "https://arxiv.org/abs/2601.00001v1");
  assert.equal(items[1].url, "https://arxiv.org/abs/2601.00002v1");

  assert.equal(typeof arxivPlugin.test, "function");
  const okRes = await testArxivConnection(async () => ({ text: xml }));
  assert.equal(okRes.ok, true);
  assert.match(okRes.message, /Safe Paper With Safe Link/);

  const errRes = await testArxivConnection(async () => {
    throw new Error("timeout");
  });
  assert.equal(errRes.ok, false);
  assert.match(errRes.message, /timeout/);
});

test("P0-R9-4: WorkspaceViews renders ResultsWorkspace status bar, fixes MonitorWorkspace empty state, and syncs InboxWorkspace targetId", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "web", "src", "WorkspaceViews.tsx"), "utf8");
  const monitorSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "MonitorWorkspace.tsx"), "utf8");
  const inboxSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "InboxWorkspace.tsx"), "utf8");

  // ResultsWorkspace renders status filter bar using onStatusChange & counts + reset action
  assert.match(src, /aria-label="按状态筛选全部结果"/);
  assert.match(src, /onClick=\{\(\) => onStatusChange\(value\)\}/);
  assert.match(src, /counts\[value\] \?\? 0/);

  // MonitorWorkspace empty state handles statusFilter without dead empty-query prompt
  assert.match(monitorSrc, /当前筛选下没有结果。/);
  assert.match(monitorSrc, /清除搜索与筛选/);
  assert.match(monitorSrc, /重置筛选/);

  // InboxWorkspace reconciles effectiveTargetId, clears error on reload, and reloads immediately after handOff
  assert.match(inboxSrc, /const effectiveTargetId = useMemo\(/);
  assert.match(inboxSrc, /setError\(""\);\s*\r?\n\s*setEvents\(result\.events\)/);
  assert.match(inboxSrc, /setReloadTick\(\(tick\) => tick \+ 1\)/);
});
