import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  clearWebpageDiffCache,
  computeTextDiff,
  extractReadableWebText,
  fetchWebpageDiffSourceItems,
  fetchWebpageSnapshot,
  parseMonitoredUrl,
  testWebpageDiffConnection,
  webpageDiffExternalId,
  webpageDiffPlugin,
} from "../server/plugins/builtin/webpage-diff.js";

const SAMPLE_HTML_V1 = `<!doctype html>
<html>
  <head>
    <title>Heron Cloud Pricing</title>
    <style>body { color: #333; }</style>
    <script>console.log("analytics 12345");</script>
  </head>
  <body>
    <header><nav><a href="/">Home</a><a href="/docs">Docs</a></nav></header>
    <main>
      <h1>Plans</h1>
      <p>Free Tier: $0 per month</p>
      <p>Pro Tier: $19 per month</p>
      <p>Updated at 2026-12-01 10:00:00 (visitors: 1024)</p>
    </main>
    <footer>Copyright 2026</footer>
  </body>
</html>`;

const SAMPLE_HTML_V1_NUMBERS_ONLY = SAMPLE_HTML_V1
  .replace("2026-12-01 10:00:00", "2026-12-02 15:30:45")
  .replace("1024", "2048");

const SAMPLE_HTML_V2 = SAMPLE_HTML_V1.replace("Pro Tier: $19 per month", "Pro Tier: $29 per month with Priority Support");

function tempStore(prefix = "heron-webdiff-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("webpage_diff plugin: URL validation, boilerplate stripping, focusKeyword, ignoreNumbers, SHA-256 fingerprint, and line diff", () => {
  assert.equal(parseMonitoredUrl("https://example.com/pricing#section"), "https://example.com/pricing");
  assert.equal(parseMonitoredUrl("ftp://example.com/file"), undefined);
  assert.equal(parseMonitoredUrl("not-a-url"), undefined);

  const extracted = extractReadableWebText(SAMPLE_HTML_V1);
  assert.equal(extracted.title, "Heron Cloud Pricing");
  assert.match(extracted.text, /Pro Tier: \$19 per month/);
  assert.doesNotMatch(extracted.text, /analytics|Home|Copyright|color:/);

  // ignoreNumbers yields identical fingerprint when only timestamps/counters change
  const a = extractReadableWebText(SAMPLE_HTML_V1, { ignoreNumbers: true });
  const b = extractReadableWebText(SAMPLE_HTML_V1_NUMBERS_ONLY, { ignoreNumbers: true });
  const idA = webpageDiffExternalId("https://example.com/pricing", a.fingerprintText);
  const idB = webpageDiffExternalId("https://example.com/pricing", b.fingerprintText);
  assert.equal(idA.externalId, idB.externalId);
  assert.match(idA.externalId, /^webdiff:[0-9a-f]{10}:[0-9a-f]{12}$/);

  // focusKeyword narrows extracted section
  const focused = extractReadableWebText(SAMPLE_HTML_V1, { focusKeyword: "Pro Tier" });
  assert.equal(focused.keywordMatched, true);
  assert.match(focused.text, /Pro Tier: \$19 per month/);

  const missingKw = extractReadableWebText(SAMPLE_HTML_V1, { focusKeyword: "Enterprise SLA" });
  assert.equal(missingKw.keywordMatched, false);
  assert.equal(missingKw.text, "");

  // Unified-style diff
  const diff = computeTextDiff(
    "Plans\nFree Tier: $0\nPro Tier: $19",
    "Plans\nFree Tier: $0\nPro Tier: $29",
  );
  assert.match(diff, /^- Pro Tier: \$19$/m);
  assert.match(diff, /^\+ Pro Tier: \$29$/m);
});

test("webpage_diff plugin: retries 503/429, handles 401/404, enforces bounded body size, and blocks SSRF loopback", async () => {
  let attempts = 0;
  const snap = await fetchWebpageSnapshot(
    "https://93.184.216.34/pricing",
    {},
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("rate limited", { status: 429, headers: { "retry-after": "1" } });
        return new Response(SAMPLE_HTML_V1, {
          status: 200,
          headers: { etag: '"v1-etag"', "last-modified": "Tue, 01 Dec 2026 10:00:00 GMT" },
        });
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(snap.title, "Heron Cloud Pricing");
  assert.equal(snap.etag, '"v1-etag"');
  assert.equal(snap.truncated, false);

  // Oversized response gets truncated cleanly at maxBytes
  const hugeBody = `<title>Big</title><p>${"A".repeat(4096)}</p>`;
  const bounded = await fetchWebpageSnapshot(
    "https://93.184.216.34/huge",
    {},
    {
      skipPublicUrlCheck: true,
      maxBytes: 1024,
      fetchImpl: (async () => new Response(hugeBody, { status: 200 })) as typeof fetch,
    },
  );
  assert.equal(bounded.truncated, true);

  await assert.rejects(
    () =>
      fetchWebpageSnapshot("https://93.184.216.34/private", {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("login required", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 401,
  );

  await assert.rejects(
    () =>
      fetchWebpageSnapshot("https://93.184.216.34/404", {}, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 404,
  );

  // SSRF loopback rejection before fetch runs
  await assert.rejects(
    () =>
      fetchWebpageSnapshot("http://127.0.0.1:9999/admin", {}, {
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("webpage_diff plugin: conditional ETag/304, change detection diff, tool execute, testConnection, and hot-disable", async () => {
  clearWebpageDiffCache();
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    let stage: "v1" | "304" | "v2" = "v1";
    let lastReqHeaders: Record<string, string> = {};

    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      lastReqHeaders = (init?.headers as Record<string, string>) ?? {};
      if (stage === "304") {
        return new Response(null, { status: 304, headers: { etag: '"v1-etag"' } });
      }
      if (stage === "v2") {
        return new Response(SAMPLE_HTML_V2, { status: 200, headers: { etag: '"v2-etag"' } });
      }
      return new Response(SAMPLE_HTML_V1, {
        status: 200,
        headers: { etag: '"v1-etag"', "last-modified": "Tue, 01 Dec 2026 10:00:00 GMT" },
      });
    }) as typeof fetch;

    // 1st poll: baseline snapshot emitted
    const first = await fetchWebpageDiffSourceItems(
      { config: { url: "https://93.184.216.34/pricing" } },
      { userAgent: "heron-test-bot/1.0" },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(first.length, 1);
    assert.match(first[0].externalId, /^webdiff:[0-9a-f]{10}:[0-9a-f]{12}$/);
    assert.match(first[0].title, /\[网页基线\] Heron Cloud Pricing/);
    assert.equal(lastReqHeaders["user-agent"], "heron-test-bot/1.0");

    // 2nd poll: sends If-None-Match and receives 304 -> no new items
    stage = "304";
    const second = await fetchWebpageDiffSourceItems(
      { config: { url: "https://93.184.216.34/pricing" } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(second.length, 0);
    assert.equal(lastReqHeaders["if-none-match"], '"v1-etag"');

    // 3rd poll: content changes -> emits new externalId with diff summary
    stage = "v2";
    const third = await fetchWebpageDiffSourceItems(
      { config: { url: "https://93.184.216.34/pricing" } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(third.length, 1);
    assert.notEqual(third[0].externalId, first[0].externalId);
    assert.match(third[0].title, /\[网页变更\] Heron Cloud Pricing/);
    assert.match(third[0].abstract ?? "", /- Pro Tier: \$19 per month/);
    assert.match(third[0].abstract ?? "", /\+ Pro Tier: \$29 per month/);

    // testWebpageDiffConnection: ready when no source configured, probes URL once source added
    const readyTest = await testWebpageDiffConnection({ config: {}, store });
    assert.equal(readyTest.ok, true);
    assert.match(readyTest.message, /已就绪/);

    store.addSource({
      name: "Pricing",
      type: "webpage_diff",
      config: { url: "https://93.184.216.34/pricing" },
    });
    const probeTest = await testWebpageDiffConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(probeTest.ok, true);
    assert.match(probeTest.message, /Heron Cloud Pricing/);

    // Tool execution via PluginService + hot-toggle disable
    const plugins = new PluginService(store, [webpageDiffPlugin]);
    globalThis.fetch = mockFetch;

    const snapRes = await plugins.executeTool(
      "webpage_snapshot",
      { store, pluginId: "webpage_diff", config: plugins.config("webpage_diff") },
      { url: "https://93.184.216.34/pricing", focusKeyword: "Pro Tier" },
    );
    assert.equal(snapRes.isError, false);
    assert.match(snapRes.content[0].text, /Heron Cloud Pricing/);
    assert.match(snapRes.content[0].text, /SHA-256 指纹/);
    assert.match(snapRes.content[0].text, /ETag.*"v2-etag"/);

    // Loopback URL via tool is blocked by SSRF guard
    const ssrfRes = await plugins.executeTool(
      "webpage_snapshot",
      { store, pluginId: "webpage_diff", config: plugins.config("webpage_diff") },
      { url: "http://127.0.0.1:9999/secret" },
    );
    assert.equal(ssrfRes.isError, true);
    assert.match(ssrfRes.content[0].text, /私网|内网|本地|回环|private|loopback/i);

    // Hot-toggle disable gating
    plugins.update("webpage_diff", { enabled: false });
    assert.equal(plugins.isToolAvailable("webpage_snapshot"), false);
    const blocked = await plugins.executeTool(
      "webpage_snapshot",
      { store, pluginId: "webpage_diff", config: plugins.config("webpage_diff") },
      { url: "https://93.184.216.34/pricing" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);
  } finally {
    globalThis.fetch = originalFetch;
    clearWebpageDiffCache();
    cleanup(store, dir);
  }
});
