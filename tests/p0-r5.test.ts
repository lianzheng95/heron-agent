import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { SafeFetchError } from "../server/net.js";
import {
  fetchWithSafeRedirects,
  pluginRequestText,
  PluginHttpError,
} from "../server/plugins/http-kit.js";
import { probeSiteUptime } from "../server/plugins/builtin/uptime.js";
import { fetchWebpageSnapshot } from "../server/plugins/builtin/webpage-diff.js";
import { executeTool } from "../server/gateway.js";
import { listMemoryItems, recallMemories } from "../server/memory-rsi.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0-r5-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("P0-R5-01a: pluginRequestText, probeUptime, and fetchWebpageSnapshot block 302 SSRF redirects to loopback/metadata IPs", async () => {
  const seenUrls: string[] = [];
  const redirectToLoopback: typeof fetch = async (input) => {
    const u = String(input);
    seenUrls.push(u);
    if (u.startsWith("https://93.184.216.34")) {
      return new Response("", { status: 302, headers: { location: "http://127.0.0.1:8080/internal" } });
    }
    return new Response("SECRET_INTERNAL", { status: 200 });
  };

  // Use a public literal IP (93.184.216.34) so assertPublicUrl passes hop 0 offline without DNS,
  // then rejects hop 1 (127.0.0.1) via SafeFetchError BEFORE calling fetch a second time!
  await assert.rejects(
    () =>
      pluginRequestText("https://93.184.216.34/start", {
        providerLabel: "测试插件",
        fetchImpl: redirectToLoopback,
        maxRetries: 0,
      }),
    (err: unknown) => err instanceof SafeFetchError,
  );
  assert.deepEqual(seenUrls, ["https://93.184.216.34/start"]);

  seenUrls.length = 0;
  await assert.rejects(
    () =>
      probeSiteUptime(
        { url: "https://93.184.216.34/health" },
        { fetchImpl: redirectToLoopback, maxRetries: 0 },
      ),
    (err: unknown) => err instanceof SafeFetchError,
  );
  assert.deepEqual(seenUrls, ["https://93.184.216.34/health"]);

  seenUrls.length = 0;
  await assert.rejects(
    () =>
      fetchWebpageSnapshot(
        "https://93.184.216.34/page",
        {},
        { fetchImpl: redirectToLoopback, maxRetries: 0 },
      ),
    (err: unknown) => err instanceof SafeFetchError,
  );
  assert.deepEqual(seenUrls, ["https://93.184.216.34/page"]);
});

test("P0-R5-01b: fetchWithSafeRedirects strips sensitive headers cross-origin, enforces redirect cap, and pluginRequestText bounds body size", async () => {
  const capturedHeaders: Array<Record<string, string>> = [];
  const crossOriginMock: typeof fetch = async (input, init) => {
    const u = String(input);
    const hdrs = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
    );
    capturedHeaders.push(hdrs);
    if (u === "https://a.example/step1") {
      return new Response("", { status: 302, headers: { location: "https://b.example/step2" } });
    }
    return new Response("x".repeat(5000), { status: 200 });
  };

  const res = await pluginRequestText("https://a.example/step1", {
    providerLabel: "跨源测试",
    headers: {
      Authorization: "Bearer super-secret-token",
      Cookie: "sid=abc",
      "X-Custom-Safe": "keep-me",
    },
    maxBytes: 1024,
    fetchImpl: crossOriginMock,
    skipPublicUrlCheck: true,
    maxRetries: 0,
  });

  assert.equal(capturedHeaders.length, 2);
  assert.equal(capturedHeaders[0]["authorization"], "Bearer super-secret-token");
  assert.equal(capturedHeaders[1]["authorization"], undefined, "Authorization must be stripped on cross-origin redirect");
  assert.equal(capturedHeaders[1]["cookie"], undefined, "Cookie must be stripped on cross-origin redirect");
  assert.equal(capturedHeaders[1]["x-custom-safe"], "keep-me");
  assert.equal(res.text.length, 1024, "response body must be bounded to maxBytes");

  // Redirect loop protection
  const loopMock: typeof fetch = async () =>
    new Response("", { status: 302, headers: { location: "https://loop.example/next" } });
  await assert.rejects(
    () =>
      fetchWithSafeRedirects("https://loop.example/start", {
        timeoutMs: 5000,
        maxRedirects: 2,
        providerLabel: "循环测试",
        fetchImpl: loopMock,
        skipPublicUrlCheck: true,
      }),
    (err: unknown) => err instanceof PluginHttpError && /重定向次数过多/.test(err.message),
  );
});

test("P0-R5-04: worker remember persists monitorId affinity and archives superseded natural-language Memory RSI rows", async () => {
  const { store, dir } = tempStore();
  try {
    const first = await executeTool(
      store,
      { allowedTools: ["remember"], monitorId: "mon_briefing" },
      "remember",
      { dimension: "output", content: "偏好每天早上 8 点推送简报，不超过 200 字" },
    );
    assert.equal(first.isError, false);

    const items1 = listMemoryItems(store, { monitorId: "mon_briefing", status: "active" });
    assert.equal(items1.length, 1);
    assert.equal(items1[0].monitorId, "mon_briefing");

    // Verify monitor-scoped recall picks up deterministic exact affinity
    const scoped = recallMemories(store, {
      query: "简报安排",
      monitorId: "mon_briefing",
      recordTrace: false,
    });
    assert.ok(scoped.results.length >= 1);
    assert.ok(scoped.results[0].breakdown.exact >= 0.55);

    // Supersede the preference with a natural-language correction containing no entity keys
    const second = await executeTool(
      store,
      { allowedTools: ["remember"], monitorId: "mon_briefing" },
      "remember",
      { dimension: "output", content: "改为每天早上 9 点推送简报，不超过 200 字" },
    );
    assert.equal(second.isError, false);
    assert.match(second.content[0].text, /已用新说法替换旧记录/);

    const activeNow = listMemoryItems(store, { status: "active" });
    assert.ok(!activeNow.some((m) => m.content.includes("8 点")), "superseded old preference must be archived");
    assert.ok(activeNow.some((m) => m.content.includes("9 点")), "new replacement preference must be active");
  } finally {
    cleanup(store, dir);
  }
});
