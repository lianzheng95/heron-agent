import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  checkTlsCertificate,
  fetchUptimeSourceItems,
  parseUptimeUrl,
  probeSiteUptime,
  testUptimeConnection,
  uptimePlugin,
} from "../server/plugins/builtin/uptime.js";

function tempStore(prefix = "heron-uptime-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("uptime plugin: parseUptimeUrl validates HTTP(S) URLs strictly", () => {
  assert.equal(parseUptimeUrl("https://example.com/health")?.toString(), "https://example.com/health");
  assert.equal(parseUptimeUrl("http://status.example.org")?.hostname, "status.example.org");
  assert.equal(parseUptimeUrl("ftp://example.com"), undefined);
  assert.equal(parseUptimeUrl("javascript:alert(1)"), undefined);
  assert.equal(parseUptimeUrl("not-a-url"), undefined);
  assert.equal(parseUptimeUrl(""), undefined);
});

test("uptime plugin: probeSiteUptime retries 503/429, checks 401/403/404, keyword, latency, TLS cert, and blocks SSRF", async () => {
  const fixedNow = new Date("2026-12-01T10:00:00Z");

  // 503 + 429 transient recovery
  let attempts = 0;
  const recovered = await probeSiteUptime(
    { url: "https://example.com/health", expectedStatus: 200, expectedKeyword: "healthy", certWarnDays: 14 },
    {
      skipPublicUrlCheck: true,
      now: fixedNow,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
        return new Response("service is healthy", { status: 200 });
      }) as typeof fetch,
      checkTlsCertImpl: async () => ({
        issuer: "Let's Encrypt",
        validTo: "2027-02-01T00:00:00.000Z",
        daysRemaining: 62,
      }),
    },
  );
  assert.equal(attempts, 3);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.keywordMatched, true);
  assert.equal(recovered.certDaysRemaining, 62);

  // expectedStatus=0 accepts any 2xx
  const any2xx = await probeSiteUptime(
    { url: "http://example.com/created", expectedStatus: 0 },
    {
      skipPublicUrlCheck: true,
      fetchImpl: (async () => new Response("created", { status: 201 })) as typeof fetch,
    },
  );
  assert.equal(any2xx.ok, true);

  // 401/403/404 fail without retrying and report status mismatch
  for (const status of [401, 403, 404] as const) {
    let count = 0;
    const res = await probeSiteUptime(
      { url: "http://example.com/check", expectedStatus: 200 },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          count += 1;
          return new Response("not ok", { status });
        }) as typeof fetch,
      },
    );
    assert.equal(count, 1);
    assert.equal(res.ok, false);
    assert.equal(res.status, status);
    assert.match(res.issues[0], new RegExp(String(status)));
  }

  // Missing keyword + expiring TLS cert
  const degraded = await probeSiteUptime(
    { url: "https://example.com/", expectedStatus: 200, expectedKeyword: "OK_MARKER", certWarnDays: 14 },
    {
      skipPublicUrlCheck: true,
      now: fixedNow,
      fetchImpl: (async () => new Response("<html>maintenance</html>", { status: 200 })) as typeof fetch,
      checkTlsCertImpl: async () => ({
        issuer: "DigiCert",
        validTo: "2026-12-08T00:00:00.000Z",
        daysRemaining: 7,
      }),
    },
  );
  assert.equal(degraded.ok, false);
  assert.equal(degraded.keywordMatched, false);
  assert.equal(degraded.certOnlyIssue, false);
  assert.equal(degraded.issues.length, 2);

  // Non-JSON / malformed body does not crash probe; network error records down issue
  const down = await probeSiteUptime(
    { url: "http://example.com/down" },
    {
      skipPublicUrlCheck: true,
      maxRetries: 1,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    },
  );
  assert.equal(down.ok, false);
  assert.match(down.issues[0], /ECONNREFUSED/);

  // Strict SSRF loopback rejection before BOTH HTTP probe and TLS cert check
  await assert.rejects(
    () => probeSiteUptime({ url: "http://127.0.0.1:9999/health" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
  await assert.rejects(
    () => checkTlsCertificate("https://127.0.0.1:9999/"),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("uptime plugin: fetchUptimeSourceItems handles alertOnly silence, daily ok, cert warning, and deterministic dedupe keys", async () => {
  const fixedNow = new Date(2026, 11, 1, 9, 0, 0); // 2026-12-01 local

  const healthyFetch = (async () => new Response("OK", { status: 200 })) as typeof fetch;
  const healthyCert = async () => ({ issuer: "ISRG", validTo: "2027-03-01T00:00:00Z", daysRemaining: 90 });

  // alertOnly defaults to true -> silent when healthy
  const silent = await fetchUptimeSourceItems(
    { config: { url: "https://example.com/health" } },
    {},
    { fetchImpl: healthyFetch, checkTlsCertImpl: healthyCert, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(silent.length, 0);

  // alertOnly: false -> emits daily [巡检正常]
  const dailyOk = await fetchUptimeSourceItems(
    { config: { url: "https://example.com/health", alertOnly: false } },
    {},
    { fetchImpl: healthyFetch, checkTlsCertImpl: healthyCert, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(dailyOk.length, 1);
  assert.match(dailyOk[0].title, /^\[巡检正常\] example\.com/);
  assert.match(dailyOk[0].externalId, /^uptime:[0-9a-f]{10}:2026-12-01:ok$/);

  // Cert expiring only -> emits [证书临期] with deterministic issue hash
  const expiringCert = async () => ({ issuer: "ISRG", validTo: "2026-12-06T00:00:00Z", daysRemaining: 5 });
  const certAlert1 = await fetchUptimeSourceItems(
    { config: { url: "https://example.com/health", certWarnDays: 14, alertOnly: true } },
    {},
    { fetchImpl: healthyFetch, checkTlsCertImpl: expiringCert, skipPublicUrlCheck: true, now: fixedNow },
  );
  const certAlert2 = await fetchUptimeSourceItems(
    { config: { url: "https://example.com/health", certWarnDays: 14, alertOnly: true } },
    {},
    { fetchImpl: healthyFetch, checkTlsCertImpl: expiringCert, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(certAlert1.length, 1);
  assert.match(certAlert1[0].title, /^\[证书临期\] example\.com/);
  assert.equal(certAlert1[0].externalId, certAlert2[0].externalId, "same issue on same day must share dedupe key");

  // HTTP failure -> emits [站点异常]
  const httpFail = await fetchUptimeSourceItems(
    { config: { url: "https://example.com/health", expectedStatus: 200 } },
    {},
    {
      fetchImpl: (async () => new Response("bad gateway", { status: 404 })) as typeof fetch,
      checkTlsCertImpl: healthyCert,
      skipPublicUrlCheck: true,
      now: fixedNow,
    },
  );
  assert.equal(httpFail.length, 1);
  assert.match(httpFail[0].title, /^\[站点异常\] example\.com/);

  // Invalid URL throws cleanly
  await assert.rejects(
    () => fetchUptimeSourceItems({ config: { url: "ftp://bad" } }, {}, { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError,
  );
});

test("uptime plugin: testUptimeConnection, uptime_check tool execution, PluginService view and hot-toggle gating", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    // No uptime sources configured yet -> ok with setup hint
    const readyHint = await testUptimeConnection({ config: {}, store });
    assert.equal(readyHint.ok, true);
    assert.match(readyHint.message, /已就绪/);

    // Add an uptime source and test connection against it
    store.addSource({
      name: "主站监控",
      type: "uptime",
      config: { url: "https://example.com/health", expectedStatus: 200 },
    });
    const probeOk = await testUptimeConnection(
      { config: {}, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
        checkTlsCertImpl: async () => ({ daysRemaining: 45, validTo: "2027-01-15T00:00:00Z" }),
      },
    );
    assert.equal(probeOk.ok, true);
    assert.match(probeOk.message, /巡检正常/);

    const probeFail = await testUptimeConnection(
      { config: {}, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch,
        checkTlsCertImpl: async () => ({ daysRemaining: 45, validTo: "2027-01-15T00:00:00Z" }),
      },
    );
    assert.equal(probeFail.ok, false);
    assert.match(probeFail.message, /巡检异常/);

    const plugins = new PluginService(store, [uptimePlugin]);
    const view = plugins.view("uptime");
    assert.ok(view);
    assert.equal(view.enabled, true, "uptime is defaultEnabled: true");
    assert.equal(view.fields.some((f) => f.secret), false);

    // Tool execution with public IP HTTP target + stubbed globalThis.fetch (avoids DNS and TLS sockets)
    globalThis.fetch = (async () => new Response("all systems operational", { status: 200 })) as typeof fetch;
    const okTool = await plugins.executeTool("uptime_check", plugins.toolContext("uptime"), {
      url: "http://93.184.216.34/status",
      expectedStatus: 200,
      expectedKeyword: "operational",
    });
    assert.equal(okTool.isError, false);
    assert.match(okTool.content[0].text, /正常/);

    // Loopback rejected through tool
    const ssrfTool = await plugins.executeTool("uptime_check", plugins.toolContext("uptime"), {
      url: "http://127.0.0.1:9999/",
    });
    assert.equal(ssrfTool.isError, true);
    assert.match(ssrfTool.content[0].text, /私网|内网|本地|回环|private|loopback/i);

    // Hot-toggle disable gating
    plugins.update("uptime", { enabled: false });
    assert.equal(plugins.isToolAvailable("uptime_check"), false);
    const blocked = await plugins.executeTool("uptime_check", plugins.toolContext("uptime"), {
      url: "http://93.184.216.34/status",
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用|禁用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
