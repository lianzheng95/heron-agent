import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchGitlabIssues,
  fetchGitlabMergeRequests,
  fetchGitlabPipelines,
  fetchGitlabSourceItems,
  gitlabPlugin,
  gitlabRequestJson,
  normalizeGitlabIssues,
  normalizeGitlabMergeRequests,
  normalizeGitlabPipelines,
  normalizeGitlabReleases,
  parseGitlabProject,
  testGitlabConnection,
} from "../server/plugins/builtin/gitlab.js";

function tempStore(prefix = "heron-gitlab-"): { store: Store; dir: string } {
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

test("gitlab plugin: parseGitlabProject validates numeric IDs, nested group paths, URLs, and rejects traversal", () => {
  assert.deepEqual(parseGitlabProject("12345"), { id: "12345", encodedId: "12345", display: "12345" });
  assert.deepEqual(parseGitlabProject("org/team/service"), {
    id: "org/team/service",
    encodedId: "org%2Fteam%2Fservice",
    display: "org/team/service",
  });
  assert.deepEqual(parseGitlabProject("https://gitlab.com/org/team/service/-/merge_requests"), {
    id: "org/team/service",
    encodedId: "org%2Fteam%2Fservice",
    display: "org/team/service",
  });
  assert.deepEqual(parseGitlabProject("https://gitlab.example.com/acme/web.git"), {
    id: "acme/web",
    encodedId: "acme%2Fweb",
    display: "acme/web",
  });

  assert.equal(parseGitlabProject(""), undefined);
  assert.equal(parseGitlabProject("single-segment"), undefined);
  assert.equal(parseGitlabProject("org/../secret"), undefined);
  assert.equal(parseGitlabProject("org/bad repo!"), undefined);
});

test("gitlab plugin: normalizers handle MRs, issues, pipelines, releases, and unsafe URLs", () => {
  const mrs = normalizeGitlabMergeRequests(
    [
      {
        id: 1001,
        iid: 42,
        title: "Add OAuth refresh",
        description: "Handles token expiry",
        state: "opened",
        draft: true,
        source_branch: "feat/oauth",
        target_branch: "main",
        author: { username: "alice" },
        labels: ["auth", "backend"],
        web_url: "javascript:alert(1)",
        updated_at: "2026-12-01T08:00:00Z",
      },
    ],
    { projectDisplay: "acme/api" },
  );
  assert.equal(mrs.length, 1);
  assert.equal(mrs[0].iid, 42);
  assert.equal(mrs[0].draft, true);
  assert.equal(mrs[0].webUrl, "https://gitlab.com/acme/api/-/merge_requests/42");

  const issues = normalizeGitlabIssues(
    [
      {
        id: 2001,
        iid: 19,
        title: "Memory leak in worker",
        state: "opened",
        author: { username: "bob" },
        assignees: [{ username: "carol" }],
        labels: ["bug"],
        web_url: "https://gitlab.com/acme/api/-/issues/19",
        updated_at: "2026-12-01T07:30:00Z",
      },
    ],
    { projectDisplay: "acme/api" },
  );
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].assignees, ["carol"]);

  const pipes = normalizeGitlabPipelines(
    [
      {
        id: 9090,
        status: "failed",
        ref: "main",
        sha: "abcdef1234567890",
        source: "push",
        web_url: "https://gitlab.com/acme/api/-/pipelines/9090",
        updated_at: "2026-12-01T09:00:00Z",
      },
    ],
    { projectDisplay: "acme/api" },
  );
  assert.equal(pipes.length, 1);
  assert.equal(pipes[0].sha, "abcdef123456");

  const rels = normalizeGitlabReleases(
    [
      {
        tag_name: "v1.4.0",
        name: "Release 1.4.0",
        description: "Changelog",
        author: { username: "release-bot" },
        _links: { self: "https://gitlab.com/acme/api/-/releases/v1.4.0" },
        released_at: "2026-11-30T10:00:00Z",
      },
    ],
    { projectDisplay: "acme/api" },
  );
  assert.equal(rels.length, 1);
  assert.equal(rels[0].tagName, "v1.4.0");
});

test("gitlab plugin: PRIVATE-TOKEN auth, 503/429 retry, 401/403/404/non-JSON errors, and SSRF rejection", async () => {
  await assert.rejects(
    () => gitlabRequestJson("/user", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Token/.test(err.message),
  );

  let attempts = 0;
  const user = await gitlabRequestJson<{ username: string }>("/user", {
    token: "glpat_test_123",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs["PRIVATE-TOKEN"], "glpat_test_123");
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("too many", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ username: "devuser" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(user.username, "devuser");

  for (const status of [401, 403, 404] as const) {
    await assert.rejects(
      () =>
        gitlabRequestJson("/projects/acme%2Fapi/issues", {
          token: "glpat_test",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      gitlabRequestJson("/user", {
        token: "glpat_test",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => gitlabRequestJson("/user", { token: "glpat_test", apiBaseUrl: "http://127.0.0.1:9999/api/v4" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("gitlab plugin: fetchGitlabSourceItems covers all watch modes and deterministic dedupe keys", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes("/merge_requests")) {
      return jsonResp([
        {
          id: 1,
          iid: 12,
          title: "Refactor cache",
          state: "opened",
          source_branch: "refactor",
          target_branch: "main",
          author: { username: "alice" },
          web_url: "https://gitlab.com/acme/core/-/merge_requests/12",
          updated_at: "2026-12-01T10:00:00Z",
        },
      ]);
    }
    if (url.includes("/issues")) {
      return jsonResp([
        {
          id: 2,
          iid: 7,
          title: "Fix crash",
          state: "opened",
          web_url: "https://gitlab.com/acme/core/-/issues/7",
          updated_at: "2026-12-01T11:00:00Z",
        },
      ]);
    }
    if (url.includes("/pipelines")) {
      return jsonResp([
        {
          id: 555,
          status: "failed",
          ref: "main",
          sha: "1234567890ab",
          web_url: "https://gitlab.com/acme/core/-/pipelines/555",
          updated_at: "2026-12-01T12:00:00Z",
        },
      ]);
    }
    if (url.includes("/releases")) {
      return jsonResp([
        {
          tag_name: "v2.0.0",
          name: "v2.0.0",
          description: "Major release",
          released_at: "2026-12-01T06:00:00Z",
        },
      ]);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const mrItems = await fetchGitlabSourceItems(
    { config: { project: "acme/core", watch: "merge_requests", state: "opened" } },
    { token: "glpat_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(mrItems.length, 1);
  assert.equal(mrItems[0].externalId, "gitlab:merge_requests:acme/core:12:2026-12-01T10:00:00.000Z");
  assert.match(seenUrls[0], /projects\/acme%2Fcore\/merge_requests/);

  const issueItems = await fetchGitlabSourceItems(
    { config: { project: "acme/core", watch: "issues" } },
    { token: "glpat_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(issueItems[0].externalId, "gitlab:issues:acme/core:7:2026-12-01T11:00:00.000Z");

  const pipeItems = await fetchGitlabSourceItems(
    { config: { project: "acme/core", watch: "pipelines", state: "failed", query: "main" } },
    { token: "glpat_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(pipeItems[0].externalId, "gitlab:pipelines:acme/core:555:failed");
  assert.match(seenUrls[2], /status=failed/);
  assert.match(seenUrls[2], /ref=main/);

  const relItems = await fetchGitlabSourceItems(
    { config: { project: "acme/core", watch: "releases" } },
    { token: "glpat_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(relItems[0].externalId, "gitlab:releases:acme/core:v2.0.0:2026-12-01T06:00:00.000Z");

  // Direct fetch helper checks
  const directMr = await fetchGitlabMergeRequests("123", {
    token: "glpat_ok",
    fetchImpl: mockFetch,
    skipPublicUrlCheck: true,
  });
  assert.equal(directMr.items.length, 1);
  const directIssues = await fetchGitlabIssues("123", {
    token: "glpat_ok",
    fetchImpl: mockFetch,
    skipPublicUrlCheck: true,
  });
  assert.equal(directIssues.items.length, 1);
  const directPipes = await fetchGitlabPipelines("123", {
    token: "glpat_ok",
    fetchImpl: mockFetch,
    skipPublicUrlCheck: true,
  });
  assert.equal(directPipes.items.length, 1);
});

test("gitlab plugin: testGitlabConnection, all 3 tool executions, secret masking, and hot-toggle disable gating", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const noTok = await testGitlabConnection({ config: {}, store });
    assert.equal(noTok.ok, false);
    assert.match(noTok.message, /Token/);

    const okConn = await testGitlabConnection(
      { config: { token: "glpat_ok" }, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp({ username: "linus", name: "Linus" })) as typeof fetch,
      },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /@linus/);

    const plugins = new PluginService(store, [gitlabPlugin]);
    // Disabled by default
    assert.equal(plugins.view("gitlab")?.enabled, false);
    const disabledCall = await plugins.executeTool("gitlab_merge_requests", plugins.toolContext("gitlab"), {});
    assert.equal(disabledCall.isError, true);
    assert.match(disabledCall.content[0].text, /停用|禁用/);

    // Enable and store secret token
    plugins.update("gitlab", {
      enabled: true,
      config: {
        token: "glpat_super_secret",
        defaultProject: "acme/core",
        apiBaseUrl: "https://93.184.216.34/api/v4",
      },
    });
    const view = plugins.view("gitlab");
    assert.ok(view);
    const tokenField = view.fields.find((f) => f.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined, "secret token must be masked in plugin view");

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/merge_requests")) {
        return jsonResp([{ id: 1, iid: 3, title: "MR three", state: "opened", web_url: "https://gitlab.com/acme/core/-/merge_requests/3" }]);
      }
      if (url.includes("/issues")) {
        return jsonResp([{ id: 2, iid: 8, title: "Issue eight", state: "opened", web_url: "https://gitlab.com/acme/core/-/issues/8" }]);
      }
      if (url.includes("/pipelines")) {
        return jsonResp([{ id: 77, status: "failed", ref: "main", sha: "deadbeef", web_url: "https://gitlab.com/acme/core/-/pipelines/77" }]);
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const mrRes = await plugins.executeTool("gitlab_merge_requests", plugins.toolContext("gitlab"), {});
    assert.equal(mrRes.isError, false);
    assert.match(mrRes.content[0].text, /!3/);

    const issueRes = await plugins.executeTool("gitlab_issues", plugins.toolContext("gitlab"), {});
    assert.equal(issueRes.isError, false);
    assert.match(issueRes.content[0].text, /#8/);

    const pipeRes = await plugins.executeTool("gitlab_pipelines", plugins.toolContext("gitlab"), { status: "failed" });
    assert.equal(pipeRes.isError, false);
    assert.match(pipeRes.content[0].text, /#77/);

    // Hot-toggle disable gating
    plugins.update("gitlab", { enabled: false });
    assert.equal(plugins.isToolAvailable("gitlab_pipelines"), false);
    const blocked = await plugins.executeTool("gitlab_pipelines", plugins.toolContext("gitlab"), {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用|禁用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
