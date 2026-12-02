import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  extractAdfText,
  fetchJiraIssue,
  fetchJiraSourceItems,
  jiraPlugin,
  jiraRequestJson,
  normalizeJiraSearchIssues,
  normalizeJiraSiteUrl,
  parseJiraIssueKey,
  searchJiraIssues,
  testJiraConnection,
} from "../server/plugins/builtin/jira.js";

function tempStore(prefix = "heron-jira-"): { store: Store; dir: string } {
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

test("jira plugin: parseJiraIssueKey, normalizeJiraSiteUrl, and extractAdfText work accurately", () => {
  assert.equal(parseJiraIssueKey("proj-42"), "PROJ-42");
  assert.equal(parseJiraIssueKey("ENG_2-1009"), "ENG_2-1009");
  assert.equal(parseJiraIssueKey("123-45"), undefined);
  assert.equal(parseJiraIssueKey("../PROJ-1"), undefined);
  assert.equal(parseJiraIssueKey("PROJ"), undefined);

  assert.equal(normalizeJiraSiteUrl("https://acme.atlassian.net///"), "https://acme.atlassian.net");
  assert.equal(normalizeJiraSiteUrl("ftp://acme.atlassian.net"), undefined);
  assert.equal(normalizeJiraSiteUrl("not-a-url"), undefined);

  // Plain string fallback
  assert.equal(extractAdfText("Simple plain text description"), "Simple plain text description");

  // Recursive ADF extraction
  const adf = {
    type: "doc",
    version: 1,
    content: [
      {
        type: "heading",
        content: [{ type: "text", text: "Root Cause" }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Assigned to " },
          { type: "mention", attrs: { text: "@Alice" } },
          { type: "hardBreak" },
          { type: "text", text: "See " },
          { type: "inlineCard", attrs: { url: "https://example.com/spec" } },
        ],
      },
    ],
  };
  const extracted = extractAdfText(adf);
  assert.match(extracted, /Root Cause/);
  assert.match(extracted, /Assigned to @Alice/);
  assert.match(extracted, /https:\/\/example\.com\/spec/);
});

test("jira plugin: normalizeJiraSearchIssues builds canonical browse URLs and deduplicates", () => {
  const issues = normalizeJiraSearchIssues(
    {
      issues: [
        {
          key: "PROJ-42",
          fields: {
            summary: "Fix billing webhook retries",
            status: { name: "In Progress" },
            priority: { name: "High" },
            assignee: { displayName: "Jane Doe" },
            issuetype: { name: "Bug" },
            updated: "2026-12-01T08:15:00.000+0000",
            labels: ["payments", "urgent"],
            description: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Retry loop stalls on 503." }] }],
            },
          },
        },
        // Duplicate key skipped
        {
          key: "PROJ-42",
          fields: { summary: "Duplicate" },
        },
      ],
    },
    "https://acme.atlassian.net",
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].key, "PROJ-42");
  assert.equal(issues[0].url, "https://acme.atlassian.net/browse/PROJ-42");
  assert.equal(issues[0].description, "Retry loop stalls on 503.");
  assert.equal(issues[0].updated, "2026-12-01T08:15:00.000Z");
});

test("jira plugin: supports Basic auth (Cloud) and Bearer PAT (Server/DC), retries 503/429, handles 401/403/404/non-JSON, and blocks SSRF", async () => {
  // Missing siteUrl / apiToken rejected
  await assert.rejects(
    () => jiraRequestJson("/rest/api/3/myself", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError,
  );
  await assert.rejects(
    () => jiraRequestJson("/rest/api/3/myself", { siteUrl: "https://acme.atlassian.net", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Token/.test(err.message),
  );

  // Cloud Basic auth + 503/429 retry
  let attempts = 0;
  const meCloud = await jiraRequestJson<{ displayName: string }>("/rest/api/3/myself", {
    siteUrl: "https://acme.atlassian.net",
    email: "alice@acme.com",
    apiToken: "cloud_tok",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      const expected = `Basic ${Buffer.from("alice@acme.com:cloud_tok").toString("base64")}`;
      assert.equal(hdrs.authorization, expected);
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("throttled", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ displayName: "Alice Cloud" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(meCloud.displayName, "Alice Cloud");

  // Server/DC Bearer PAT (email empty)
  await jiraRequestJson("/rest/api/3/myself", {
    siteUrl: "https://jira.company.com",
    apiToken: "dc_pat_secret",
    skipPublicUrlCheck: true,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs.authorization, "Bearer dc_pat_secret");
      return jsonResp({ displayName: "Server User" });
    }) as typeof fetch,
  });

  // 401/403/404 and non-JSON handling
  for (const status of [401, 403, 404] as const) {
    await assert.rejects(
      () =>
        jiraRequestJson("/rest/api/3/issue/PROJ-1", {
          siteUrl: "https://acme.atlassian.net",
          apiToken: "tok",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      jiraRequestJson("/rest/api/3/myself", {
        siteUrl: "https://acme.atlassian.net",
        apiToken: "tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF loopback rejection
  await assert.rejects(
    () => jiraRequestJson("/rest/api/3/myself", { siteUrl: "http://127.0.0.1:9999", apiToken: "tok" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("jira plugin: fetchJiraSourceItems, searchJiraIssues, and fetchJiraIssue work end-to-end", async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/rest/api/3/search")) {
      return jsonResp({
        issues: [
          {
            key: "OPS-101",
            fields: {
              summary: "Upgrade PostgreSQL cluster",
              status: { name: "In Review" },
              priority: { name: "Highest" },
              assignee: { displayName: "Bob" },
              issuetype: { name: "Task" },
              updated: "2026-12-01T12:00:00Z",
              description: "Run dry-run migration first.",
            },
          },
        ],
      });
    }
    if (url.endsWith("/rest/api/3/issue/OPS-101")) {
      return jsonResp({
        key: "OPS-101",
        fields: {
          summary: "Upgrade PostgreSQL cluster",
          status: { name: "In Review" },
          priority: { name: "Highest" },
          assignee: { displayName: "Bob" },
          updated: "2026-12-01T12:00:00Z",
          description: "Run dry-run migration first.",
          comment: {
            comments: [
              {
                author: { displayName: "Carol" },
                created: "2026-12-01T11:30:00Z",
                body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Looks good to merge." }] }] },
              },
            ],
          },
        },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const items = await fetchJiraSourceItems(
    { config: { jql: "project = OPS", maxItems: 10 } },
    { siteUrl: "https://acme.atlassian.net", email: "bob@acme.com", apiToken: "tok_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "jira:OPS-101:2026-12-01T12:00:00.000Z");
  assert.equal(items[0].url, "https://acme.atlassian.net/browse/OPS-101");
  assert.match(items[0].title, /\[OPS-101 · In Review\] Upgrade PostgreSQL cluster/);

  const detail = await fetchJiraIssue("ops-101", {
    siteUrl: "https://acme.atlassian.net",
    apiToken: "tok_ok",
    fetchImpl: mockFetch,
    skipPublicUrlCheck: true,
  });
  assert.equal(detail.key, "OPS-101");
  assert.equal(detail.comments.length, 1);
  assert.equal(detail.comments[0].body, "Looks good to merge.");

  // Invalid key rejected before network
  await assert.rejects(
    () => fetchJiraIssue("../bad", { siteUrl: "https://acme.atlassian.net", apiToken: "tok_ok", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError,
  );

  // Direct search check
  const direct = await searchJiraIssues(
    { jql: "project = OPS", maxResults: 5 },
    { siteUrl: "https://acme.atlassian.net", apiToken: "tok_ok", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(direct.length, 1);
});

test("jira plugin: testJiraConnection, both tool executions, secret masking, and hot-toggle disable gating", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const missing = await testJiraConnection({ config: {}, store });
    assert.equal(missing.ok, false);

    const connOk = await testJiraConnection(
      { config: { siteUrl: "https://acme.atlassian.net", email: "alice@acme.com", apiToken: "tok_ok" }, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp({ displayName: "Alice Lin" })) as typeof fetch,
      },
    );
    assert.equal(connOk.ok, true);
    assert.match(connOk.message, /Alice Lin/);

    const plugins = new PluginService(store, [jiraPlugin]);
    assert.equal(plugins.view("jira")?.enabled, false);
    const disabledRes = await plugins.executeTool("jira_search", plugins.toolContext("jira"), {});
    assert.equal(disabledRes.isError, true);
    assert.match(disabledRes.content[0].text, /停用|禁用/);

    plugins.update("jira", {
      enabled: true,
      config: {
        siteUrl: "https://93.184.216.34",
        email: "alice@acme.com",
        apiToken: "jira_secret_token",
      },
    });
    const view = plugins.view("jira");
    assert.ok(view);
    const tokenField = view.fields.find((f) => f.key === "apiToken");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined, "apiToken must be masked in plugin view");

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rest/api/3/search")) {
        return jsonResp({
          issues: [
            {
              key: "DEV-7",
              fields: {
                summary: "Ship plugin suite",
                status: { name: "Done" },
                priority: { name: "Medium" },
                updated: "2026-12-01T10:00:00Z",
              },
            },
          ],
        });
      }
      if (url.endsWith("/rest/api/3/issue/DEV-7")) {
        return jsonResp({
          key: "DEV-7",
          fields: {
            summary: "Ship plugin suite",
            status: { name: "Done" },
            description: "All checks green.",
          },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const searchTool = await plugins.executeTool("jira_search", plugins.toolContext("jira"), {});
    assert.equal(searchTool.isError, false);
    assert.match(searchTool.content[0].text, /DEV-7/);

    const issueTool = await plugins.executeTool("jira_issue", plugins.toolContext("jira"), { key: "dev-7" });
    assert.equal(issueTool.isError, false);
    assert.match(issueTool.content[0].text, /All checks green/);

    const badIssueTool = await plugins.executeTool("jira_issue", plugins.toolContext("jira"), { key: "invalid_key" });
    assert.equal(badIssueTool.isError, true);

    // Hot-toggle disable gating
    plugins.update("jira", { enabled: false });
    assert.equal(plugins.isToolAvailable("jira_search"), false);
    assert.equal(plugins.isToolAvailable("jira_issue"), false);
    const blocked = await plugins.executeTool("jira_issue", plugins.toolContext("jira"), { key: "DEV-7" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用|禁用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
