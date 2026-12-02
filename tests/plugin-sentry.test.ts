import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchSentryIssueDetail,
  fetchSentryIssues,
  fetchSentrySourceItems,
  normalizeSentryEventSummary,
  normalizeSentryIssues,
  parseSentryIssueId,
  parseSentrySlug,
  sentryPlugin,
  sentryRequestJson,
  testSentryConnection,
} from "../server/plugins/builtin/sentry.js";

function tempStore(prefix = "heron-sentry-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("sentry plugin: parseSentrySlug and parseSentryIssueId reject traversal and malformed IDs", () => {
  assert.equal(parseSentrySlug("my-org_1.prod"), "my-org_1.prod");
  assert.equal(parseSentrySlug("backend-api"), "backend-api");
  assert.equal(parseSentrySlug(""), undefined);
  assert.equal(parseSentrySlug(".."), undefined);
  assert.equal(parseSentrySlug("org/../other"), undefined);
  assert.equal(parseSentrySlug("org/proj"), undefined);
  assert.equal(parseSentrySlug("bad slug!"), undefined);

  assert.equal(parseSentryIssueId("123456789"), "123456789");
  assert.equal(parseSentryIssueId("abc123"), undefined);
  assert.equal(parseSentryIssueId("../123"), undefined);
});

test("sentry plugin: normalizeSentryIssues filters minEvents & level, deduplicates, and sanitizes URLs", () => {
  const issues = normalizeSentryIssues(
    [
      {
        id: "5001",
        shortId: "API-12",
        title: "TypeError: Cannot read properties of undefined",
        culprit: "server/auth.ts in verifyToken",
        level: "error",
        status: "unresolved",
        count: "45",
        userCount: 12,
        permalink: "https://sentry.io/organizations/acme/issues/5001/",
        firstSeen: "2026-11-30T00:00:00Z",
        lastSeen: "2026-12-01T08:00:00Z",
      },
      {
        id: "5002",
        shortId: "API-13",
        title: "Low count warning",
        level: "warning",
        status: "unresolved",
        count: "2",
        userCount: 1,
        permalink: "javascript:alert(1)",
      },
      {
        id: "5003",
        shortId: "API-14",
        title: "Fatal crash",
        level: "fatal",
        status: "unresolved",
        count: "100",
        userCount: 40,
        permalink: "javascript:evil()",
      },
      // Duplicate ID
      {
        id: "5003",
        shortId: "API-14",
        title: "Dup",
        level: "fatal",
        count: "100",
      },
    ],
    { minEvents: 10, level: "all" },
  );
  assert.equal(issues.length, 2);
  assert.equal(issues[0].id, "5001");
  assert.equal(issues[0].count, 45);
  assert.equal(issues[1].id, "5003");
  assert.equal(issues[1].permalink, "https://sentry.io/issues/5003/");

  const fatalOnly = normalizeSentryIssues(
    [
      { id: "1", level: "error", count: 50 },
      { id: "2", level: "fatal", count: 50 },
    ],
    { level: "fatal", minEvents: 10 },
  );
  assert.equal(fatalOnly.length, 1);
  assert.equal(fatalOnly[0].id, "2");

  const ev = normalizeSentryEventSummary({
    eventID: "evt999",
    message: "DB pool exhausted",
    release: { version: "v2.4.1" },
    tags: [
      { key: "environment", value: "production" },
      { key: "region", value: "us-east-1" },
    ],
    dateCreated: "2026-12-01T09:00:00Z",
  });
  assert.equal(ev?.eventId, "evt999");
  assert.equal(ev?.environment, "production");
  assert.equal(ev?.release, "v2.4.1");
});

test("sentry plugin: Bearer auth, 503/429 retry, 401/403/404/non-JSON handling, and SSRF rejection", async () => {
  await assert.rejects(
    () => sentryRequestJson("/organizations/acme/projects/", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Token/.test(err.message),
  );

  let attempts = 0;
  const projects = await sentryRequestJson<Array<{ slug: string }>>("/organizations/acme/projects/", {
    authToken: "sntrys_token_1",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs.authorization, "Bearer sntrys_token_1");
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp([{ slug: "web" }]);
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(projects[0].slug, "web");

  for (const status of [401, 403, 404] as const) {
    await assert.rejects(
      () =>
        sentryRequestJson("/issues/999/", {
          authToken: "sntrys_tok",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      sentryRequestJson("/issues/999/", {
        authToken: "sntrys_tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>oops</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => sentryRequestJson("/issues/999/", { authToken: "sntrys_tok", apiBaseUrl: "http://127.0.0.1:9999/api/0" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("sentry plugin: fetchSentrySourceItems, fetchSentryIssues, and fetchSentryIssueDetail work end-to-end", async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/projects/acme/backend/issues/")) {
      return jsonResp([
        {
          id: "7001",
          shortId: "BE-701",
          title: "UnhandledPromiseRejection",
          culprit: "jobs/sync.ts",
          level: "error",
          status: "unresolved",
          count: "25",
          userCount: 6,
          permalink: "https://sentry.io/organizations/acme/issues/7001/",
          lastSeen: "2026-12-01T11:00:00Z",
        },
        {
          id: "7002",
          shortId: "BE-702",
          title: "Tiny warning",
          level: "warning",
          status: "unresolved",
          count: "2",
          userCount: 1,
        },
      ]);
    }
    if (url.endsWith("/issues/7001/")) {
      return jsonResp({
        id: "7001",
        shortId: "BE-701",
        title: "UnhandledPromiseRejection",
        culprit: "jobs/sync.ts",
        level: "error",
        status: "unresolved",
        count: "25",
        userCount: 6,
      });
    }
    if (url.endsWith("/issues/7001/events/latest/")) {
      return jsonResp({
        eventID: "abc123",
        message: "Connection reset by peer",
        release: { version: "1.9.0" },
        tags: [{ key: "environment", value: "prod" }],
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const items = await fetchSentrySourceItems(
    { config: { project: "backend", level: "error", minEvents: 10, maxItems: 10 } },
    { authToken: "sntrys_ok", organization: "acme" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "sentry:7001:unresolved");
  assert.match(items[0].title, /\[Sentry ERROR\] BE-701/);

  const detail = await fetchSentryIssueDetail("7001", {
    authToken: "sntrys_ok",
    fetchImpl: mockFetch,
    skipPublicUrlCheck: true,
  });
  assert.equal(detail.issue.shortId, "BE-701");
  assert.equal(detail.latestEvent?.environment, "prod");
  assert.equal(detail.latestEvent?.release, "1.9.0");

  // Direct fetchSentryIssues validation
  await assert.rejects(
    () => fetchSentryIssues({ organization: "../bad", project: "backend" }, { authToken: "tok", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError,
  );
});

test("sentry plugin: testSentryConnection, both tool executions, secret masking, and hot-toggle disable gating", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const missing = await testSentryConnection({ config: {}, store });
    assert.equal(missing.ok, false);

    const connOk = await testSentryConnection(
      { config: { authToken: "sntrys_ok", organization: "acme" }, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp([{ slug: "web" }, { slug: "api" }])) as typeof fetch,
      },
    );
    assert.equal(connOk.ok, true);
    assert.match(connOk.message, /共 2 个项目/);

    const plugins = new PluginService(store, [sentryPlugin]);
    assert.equal(plugins.view("sentry")?.enabled, false);
    const disabledRes = await plugins.executeTool("sentry_issues", plugins.toolContext("sentry"), {});
    assert.equal(disabledRes.isError, true);
    assert.match(disabledRes.content[0].text, /停用|禁用/);

    plugins.update("sentry", {
      enabled: true,
      config: {
        authToken: "sntrys_secret_value",
        organization: "acme",
        defaultProject: "backend",
        apiBaseUrl: "https://93.184.216.34/api/0",
      },
    });
    const view = plugins.view("sentry");
    assert.ok(view);
    const tokenField = view.fields.find((f) => f.key === "authToken");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined, "authToken must be masked in view");

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/projects/acme/backend/issues/")) {
        return jsonResp([
          {
            id: "8801",
            shortId: "BE-88",
            title: "Redis timeout",
            level: "fatal",
            status: "unresolved",
            count: 99,
            userCount: 15,
            permalink: "https://sentry.io/issues/8801/",
          },
        ]);
      }
      if (url.endsWith("/issues/8801/")) {
        return jsonResp({
          id: "8801",
          shortId: "BE-88",
          title: "Redis timeout",
          level: "fatal",
          status: "unresolved",
          count: 99,
          userCount: 15,
        });
      }
      if (url.endsWith("/issues/8801/events/latest/")) {
        return jsonResp({ eventID: "e1", message: "ETIMEDOUT", tags: [{ key: "environment", value: "prod" }] });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const listTool = await plugins.executeTool("sentry_issues", plugins.toolContext("sentry"), {});
    assert.equal(listTool.isError, false);
    assert.match(listTool.content[0].text, /BE-88/);

    const detailTool = await plugins.executeTool("sentry_issue_detail", plugins.toolContext("sentry"), {
      issueId: "8801",
    });
    assert.equal(detailTool.isError, false);
    assert.match(detailTool.content[0].text, /ETIMEDOUT/);

    const badDetail = await plugins.executeTool("sentry_issue_detail", plugins.toolContext("sentry"), {
      issueId: "../bad",
    });
    assert.equal(badDetail.isError, true);

    // Hot-toggle disable gating
    plugins.update("sentry", { enabled: false });
    assert.equal(plugins.isToolAvailable("sentry_issues"), false);
    assert.equal(plugins.isToolAvailable("sentry_issue_detail"), false);
    const blocked = await plugins.executeTool("sentry_issue_detail", plugins.toolContext("sentry"), {
      issueId: "8801",
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用|禁用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
