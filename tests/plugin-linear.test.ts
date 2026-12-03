import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  createLinearIssue,
  fetchLinearSourceItems,
  formatLinearPriority,
  linearGraphqlRequest,
  linearPlugin,
  normalizeLinearIssues,
  normalizeLinearPriority,
  parseLinearTeamId,
  parseLinearTeamKey,
  testLinearConnection,
} from "../server/plugins/builtin/linear.js";

function tempStore(prefix = "heron-linear-"): { store: Store; dir: string } {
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

test("linear plugin: input parsing and priority formatting", () => {
  assert.equal(parseLinearTeamKey("eng"), "ENG");
  assert.equal(parseLinearTeamKey("CORE_1"), "CORE_1");
  assert.equal(parseLinearTeamKey("bad team!"), undefined);
  assert.equal(parseLinearTeamKey(""), undefined);

  assert.equal(parseLinearTeamId("team-uuid-123"), "team-uuid-123");
  assert.equal(parseLinearTeamId("bad/id"), undefined);

  assert.equal(normalizeLinearPriority(1), 1);
  assert.equal(normalizeLinearPriority(99), 4);
  assert.equal(formatLinearPriority(1), "Urgent");
  assert.equal(formatLinearPriority(2), "High");
  assert.equal(formatLinearPriority(3), "Medium");
  assert.equal(formatLinearPriority(4), "Low");
  assert.equal(formatLinearPriority(0), "None");
});

test("linear plugin: normalizeLinearIssues handles assigned/team payloads, dedupe, query filter, and safe URL fallback", () => {
  const issues = normalizeLinearIssues(
    {
      viewer: {
        assignedIssues: {
          nodes: [
            {
              id: "id-1",
              identifier: "ENG-101",
              title: "Fix memory leak",
              description: "Worker RSS grows over time",
              priority: 1,
              state: { name: "In Progress" },
              assignee: { name: "Bob" },
              team: { key: "ENG" },
              dueDate: "2026-12-05",
              updatedAt: "2026-12-01T08:00:00Z",
              url: "javascript:alert(1)",
            },
            {
              id: "id-2",
              identifier: "ENG-102",
              title: "Add metrics dashboard",
              priority: 3,
              state: { name: "Todo" },
              updatedAt: "2026-12-02T09:00:00Z",
              url: "https://linear.app/acme/issue/ENG-102",
            },
            {
              id: "id-1-dup",
              identifier: "ENG-101",
              title: "Duplicate",
              priority: 1,
              updatedAt: "2026-12-01T08:00:00Z",
            },
          ],
        },
      },
    },
    {},
  );

  assert.equal(issues.length, 2);
  assert.equal(issues[0].identifier, "ENG-102", "most recently updated sorts first");
  assert.equal(issues[1].identifier, "ENG-101");
  assert.equal(issues[1].url, "https://linear.app/issue/ENG-101", "unsafe URL falls back safely");

  const filtered = normalizeLinearIssues(
    { issues: { nodes: [{ id: "3", identifier: "ENG-200", title: "OAuth refresh", updatedAt: "2026-12-01T00:00:00Z" }] } },
    { query: "oauth" },
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].identifier, "ENG-200");
});

test("linear plugin: raw Authorization header (no Bearer), 503/429 retry, GraphQL errors, 401/403/404/non-JSON, and SSRF rejection", async () => {
  await assert.rejects(
    () => linearGraphqlRequest("{ viewer { id } }", {}, { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /API Key/.test(err.message),
  );

  let attempts = 0;
  const data = await linearGraphqlRequest<{ viewer: { id: string } }>(
    "{ viewer { id } }",
    {},
    {
      apiKey: "lin_api_raw_key",
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        attempts += 1;
        const hdrs = init?.headers as Record<string, string>;
        assert.equal(hdrs.authorization, "lin_api_raw_key", "Linear must send raw API key without Bearer");
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
        return jsonResp({ data: { viewer: { id: "u-1" } } });
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(data.viewer.id, "u-1");

  // GraphQL { errors: [...] } translated into PluginHttpError
  await assert.rejects(
    () =>
      linearGraphqlRequest(
        "{ viewer { id } }",
        {},
        {
          apiKey: "lin_api_key",
          skipPublicUrlCheck: true,
          fetchImpl: (async () =>
            jsonResp({ errors: [{ message: "Authentication required" }, { message: "Token revoked" }] })) as typeof fetch,
        },
      ),
    (err: unknown) =>
      err instanceof PluginHttpError && /Authentication required/.test(err.message) && /Token revoked/.test(err.message),
  );

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        linearGraphqlRequest(
          "{ viewer { id } }",
          {},
          {
            apiKey: "lin_api_key",
            skipPublicUrlCheck: true,
            fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
          },
        ),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      linearGraphqlRequest(
        "{ viewer { id } }",
        {},
        {
          apiKey: "lin_api_key",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
        },
      ),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => linearGraphqlRequest("{ viewer { id } }", {}, { apiKey: "lin_api_key", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("linear plugin: fetchLinearSourceItems, createLinearIssue, and testLinearConnection", async () => {
  let capturedBody: { query?: string; variables?: Record<string, unknown> } | undefined;

  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body)) as { query?: string; variables?: Record<string, unknown> };
    if (capturedBody.query?.includes("Viewer")) {
      return jsonResp({ data: { viewer: { id: "u1", name: "Lin", email: "lin@example.com" } } });
    }
    if (capturedBody.query?.includes("IssueCreate")) {
      return jsonResp({
        data: {
          issueCreate: {
            success: true,
            issue: {
              id: "iss-9",
              identifier: "ENG-99",
              title: "New bug",
              priority: 2,
              state: { name: "Backlog" },
              updatedAt: "2026-12-01T12:00:00Z",
              url: "https://linear.app/acme/issue/ENG-99",
            },
          },
        },
      });
    }
    return jsonResp({
      data: {
        viewer: {
          assignedIssues: {
            nodes: [
              {
                id: "iss-1",
                identifier: "ENG-42",
                title: "Ship plugin suite",
                priority: 1,
                state: { name: "In Progress" },
                assignee: { name: "Lin" },
                updatedAt: "2026-12-01T11:00:00.000Z",
                url: "https://linear.app/acme/issue/ENG-42",
              },
            ],
          },
        },
      },
    });
  }) as typeof fetch;

  const items = await fetchLinearSourceItems(
    { config: { mode: "assigned", maxItems: 10 } },
    { apiKey: "lin_api_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "linear:ENG-42:2026-12-01T11:00:00.000Z");
  assert.match(items[0].title, /\[Urgent\] \[In Progress\] ENG-42 Ship plugin suite/);

  // Team mode requires valid teamKey
  await assert.rejects(
    () =>
      fetchLinearSourceItems(
        { config: { mode: "team" } },
        { apiKey: "lin_api_ok" },
        { fetchImpl: mockFetch, skipPublicUrlCheck: true },
      ),
    (err: unknown) => err instanceof PluginHttpError && /teamKey/.test(err.message),
  );

  const created = await createLinearIssue(
    { teamId: "team-1", title: "New bug", description: "Steps to repro", priority: 2 },
    { apiKey: "lin_api_ok", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(created.identifier, "ENG-99");
  assert.equal((capturedBody?.variables?.input as Record<string, unknown>)?.teamId, "team-1");

  const { store, dir } = tempStore();
  try {
    const noKey = await testLinearConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(noKey.ok, false);

    const okConn = await testLinearConnection(
      { config: { apiKey: "lin_api_ok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /Lin/);
    assert.match(okConn.message, /lin@example\.com/);
  } finally {
    cleanup(store, dir);
  }
});

test("linear plugin: secret masking, hot-toggle gating, and tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [linearPlugin]);
    assert.equal(plugins.view("linear")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("linear_issues", { store, pluginId: "linear", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("linear", {
      enabled: true,
      config: {
        apiKey: "lin_api_secret_value",
        defaultTeamId: "team-eng-uuid",
        apiBaseUrl: "https://93.184.216.34/graphql",
      },
    });
    const view = plugins.view("linear");
    assert.ok(view);
    const keyField = view.fields.find((f) => f.key === "apiKey");
    assert.equal(keyField?.hasValue, true);
    assert.equal(keyField?.value, undefined);
    assert.deepEqual(plugins.availableToolNames(), ["linear_issues", "linear_create_issue"]);

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query?: string };
      if (body.query?.includes("IssueCreate")) {
        return jsonResp({
          data: {
            issueCreate: {
              success: true,
              issue: { id: "i2", identifier: "ENG-77", title: "Created Issue", priority: 2 },
            },
          },
        });
      }
      return jsonResp({
        data: {
          issues: {
            nodes: [{ id: "i1", identifier: "ENG-10", title: "Listed Issue", priority: 1, state: { name: "Todo" } }],
          },
        },
      });
    }) as typeof fetch;

    const listRes = await plugins.executeTool(
      "linear_issues",
      { store, pluginId: "linear", config: {} },
      { mode: "all" },
    );
    assert.equal(listRes.isError, false);
    assert.match(listRes.content[0].text, /ENG-10/);

    const addRes = await plugins.executeTool(
      "linear_create_issue",
      { store, pluginId: "linear", config: {} },
      { title: "Created Issue", priority: 2 },
    );
    assert.equal(addRes.isError, false);
    assert.match(addRes.content[0].text, /ENG-77/);

    const badCreate = await plugins.executeTool(
      "linear_create_issue",
      { store, pluginId: "linear", config: {} },
      { title: "   " },
    );
    assert.equal(badCreate.isError, true);

    plugins.update("linear", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "linear_create_issue",
      { store, pluginId: "linear", config: {} },
      { title: "Should fail" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
