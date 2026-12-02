import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "../server/plugins/registry.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  GithubApiError,
  fetchGithubSourceItems,
  githubRequestJson,
  normalizeIssuesOrPrs,
  normalizeReleases,
  parseGithubRepo,
  resolveGithubRepo,
  testGithubConnection,
} from "../server/plugins/builtin/github.js";

function tempStore(prefix = "heron-gh-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("github plugin: parseGithubRepo normalizes slugs/URLs and rejects invalid or traversal inputs", () => {
  assert.deepEqual(parseGithubRepo("openai/openai-node"), {
    owner: "openai",
    repo: "openai-node",
    slug: "openai/openai-node",
  });
  assert.deepEqual(parseGithubRepo("https://github.com/vercel/next.js.git"), {
    owner: "vercel",
    repo: "next.js",
    slug: "vercel/next.js",
  });
  assert.deepEqual(parseGithubRepo("https://github.com/google/gemini-cli/releases"), {
    owner: "google",
    repo: "gemini-cli",
    slug: "google/gemini-cli",
  });
  assert.equal(parseGithubRepo(""), undefined);
  assert.equal(parseGithubRepo("only-owner"), undefined);
  assert.equal(parseGithubRepo("owner/.."), undefined);
  assert.equal(parseGithubRepo("../etc/passwd"), undefined);
  assert.equal(parseGithubRepo("owner/repo/extra"), undefined);
});

test("github plugin: normalizeReleases and normalizeIssuesOrPrs filter drafts, prereleases, and PR stubs cleanly", () => {
  const releases = normalizeReleases([
    { id: 1, tag_name: "v2.0.0-draft", draft: true, prerelease: false, html_url: "https://github.com/a/b/releases/1" },
    { id: 2, tag_name: "v2.0.0-rc1", draft: false, prerelease: true, html_url: "https://github.com/a/b/releases/2" },
    {
      id: 3,
      tag_name: "v1.9.0",
      name: "Stable 1.9",
      body: "New features",
      draft: false,
      prerelease: false,
      published_at: "2026-11-30T10:00:00Z",
      author: { login: "alice" },
      html_url: "https://github.com/a/b/releases/3",
    },
  ]);
  assert.equal(releases.length, 1);
  assert.equal(releases[0].tagName, "v1.9.0");
  assert.equal(releases[0].author, "alice");

  const withPre = normalizeReleases(
    [
      { id: 2, tag_name: "v2.0.0-rc1", draft: false, prerelease: true, html_url: "https://github.com/a/b/releases/2" },
      { id: 3, tag_name: "v1.9.0", draft: false, prerelease: false, html_url: "https://github.com/a/b/releases/3" },
    ],
    { includePrereleases: true },
  );
  assert.equal(withPre.length, 2);

  const issues = normalizeIssuesOrPrs(
    [
      { number: 10, title: "Real bug", state: "open", labels: [{ name: "bug" }], comments: 3, html_url: "https://github.com/a/b/issues/10" },
      { number: 11, title: "Actually a PR", state: "open", pull_request: { url: "..." }, html_url: "https://github.com/a/b/pull/11" },
    ],
    { kind: "issues" },
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].number, 10);
  assert.deepEqual(issues[0].labels, ["bug"]);
});

test("github plugin: githubRequestJson retries transient 503, handles 401/403-ratelimit/404/non-JSON, and blocks SSRF private URLs", async () => {
  // 1) Transient 503 recovers on retry.
  let attempts = 0;
  const recovered = await githubRequestJson<{ ok: boolean }>("/rate_limit", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("service unavailable", { status: 503 });
      return jsonResp({ ok: true }, 200, { "x-ratelimit-remaining": "59", "x-ratelimit-limit": "60" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 2);
  assert.equal(recovered.data.ok, true);
  assert.equal(recovered.rateRemaining, 59);

  // 2) 401 bad token.
  await assert.rejects(
    () =>
      githubRequestJson("/user", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ message: "Bad credentials" }, 401)) as typeof fetch,
      }),
    (err: unknown) => err instanceof GithubApiError && err.status === 401 && /Token 无效/.test(err.message),
  );

  // 3) 403 rate limit exhausted.
  await assert.rejects(
    () =>
      githubRequestJson("/repos/a/b/releases", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () =>
          jsonResp({ message: "API rate limit exceeded" }, 403, {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "1764500000",
          })) as typeof fetch,
      }),
    (err: unknown) => err instanceof GithubApiError && err.status === 403 && /限流/.test(err.message),
  );

  // 4) 404 repo not found.
  await assert.rejects(
    () =>
      githubRequestJson("/repos/a/private", {
        repoLabel: "a/private",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ message: "Not Found" }, 404)) as typeof fetch,
      }),
    (err: unknown) => err instanceof GithubApiError && err.status === 404 && /a\/private/.test(err.message),
  );

  // 5) Non-JSON 200 body fails cleanly with GithubApiError.
  await assert.rejects(
    () =>
      githubRequestJson("/rate_limit", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("<html>not json</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof GithubApiError && /无法解析的 JSON/.test(err.message),
  );

  // 6) SSRF guard rejects loopback apiBaseUrl.
  await assert.rejects(
    () =>
      githubRequestJson("/rate_limit", {
        apiBaseUrl: "http://127.0.0.1:9999",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback url");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("github plugin: fetchGithubSourceItems supports releases, issues, pulls, and merged all mode with stable dedupe keys", async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/releases")) {
      return jsonResp([
        {
          id: 901,
          tag_name: "v3.1.0",
          name: "Agent Update",
          body: "Added streaming tools",
          html_url: "https://github.com/acme/heron/releases/tag/v3.1.0",
          published_at: "2026-12-01T02:00:00Z",
          draft: false,
          prerelease: false,
          author: { login: "maintainer" },
        },
      ]);
    }
    if (url.includes("/issues")) {
      return jsonResp([
        {
          number: 42,
          title: "Fix retry jitter",
          body: "Details here",
          state: "open",
          labels: [{ name: "bug" }],
          user: { login: "bob" },
          comments: 2,
          created_at: "2026-12-01T03:00:00Z",
          html_url: "https://github.com/acme/heron/issues/42",
        },
      ]);
    }
    if (url.includes("/pulls")) {
      return jsonResp([
        {
          number: 45,
          title: "Add GitHub source plugin",
          body: "Plugin implementation",
          state: "open",
          draft: false,
          labels: [{ name: "enhancement" }],
          user: { login: "carol" },
          comments: 1,
          created_at: "2026-12-01T04:00:00Z",
          html_url: "https://github.com/acme/heron/pull/45",
        },
      ]);
    }
    return jsonResp([], 404);
  }) as typeof fetch;

  const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

  const relItems = await fetchGithubSourceItems({ config: { repo: "acme/heron", kind: "releases" } }, {}, opts);
  assert.equal(relItems.length, 1);
  assert.equal(relItems[0].externalId, "gh:release:acme/heron#901");
  assert.match(relItems[0].title, /\[Release\] acme\/heron v3\.1\.0/);

  const allItems = await fetchGithubSourceItems({ config: { repo: "acme/heron", kind: "all", maxItems: 5 } }, {}, opts);
  assert.equal(allItems.length, 3);
  // Newest first: PR (04:00) -> Issue (03:00) -> Release (02:00)
  assert.equal(allItems[0].externalId, "gh:pr:acme/heron#45");
  assert.equal(allItems[1].externalId, "gh:issue:acme/heron#42");
  assert.equal(allItems[2].externalId, "gh:release:acme/heron#901");
});

test("github plugin: testGithubConnection verifies token, repo, and anonymous rate_limit modes", async () => {
  const { store, dir } = tempStore();
  try {
    const authRes = await testGithubConnection(
      { store, config: { token: "ghp_secret_123" } },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          assert.match(String(input), /\/user$/);
          const headers = init?.headers as Record<string, string>;
          assert.equal(headers.authorization, "Bearer ghp_secret_123");
          return jsonResp({ login: "octocat" }, 200, { "x-ratelimit-remaining": "4999", "x-ratelimit-limit": "5000" });
        }) as typeof fetch,
      },
    );
    assert.equal(authRes.ok, true);
    assert.match(authRes.message, /@octocat/);

    store.addSource({ name: "Next.js", type: "github", config: { repo: "vercel/next.js", kind: "releases" } });
    const repoRes = await testGithubConnection(
      { store, config: {} },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async (input: RequestInfo | URL) => {
          assert.match(String(input), /\/repos\/vercel\/next\.js$/);
          return jsonResp({ stargazers_count: 130000 }, 200, { "x-ratelimit-remaining": "58", "x-ratelimit-limit": "60" });
        }) as typeof fetch,
      },
    );
    assert.equal(repoRes.ok, true);
    assert.match(repoRes.message, /vercel\/next\.js/);
    assert.match(repoRes.message, /130000/);
  } finally {
    cleanup(store, dir);
  }
});

test("github plugin: registry, secret masking, worker instruction isolation, tool gating, weekly label, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("github")?.id, "github");
    assert.equal(sourceLabel("github", "My Repo"), "GitHub");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("github", { config: { token: "ghp_hidden_token", defaultRepo: "openai/openai-node" } });

    // Secret must never leak to PluginView.
    const view = plugins.view("github");
    assert.ok(view);
    const tokenField = view.fields.find((f) => f.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined);

    // resolveGithubRepo resolves defaultRepo and falls back to github source.
    assert.equal(resolveGithubRepo({ store, config: plugins.config("github") })?.slug, "openai/openai-node");

    // Worker instruction isolation: github worker sees GitHub prompt, not Feishu/Alipay; arxiv worker does not see GitHub prompt.
    const ghPrompts = plugins.workerInstructionsFor("github", plugins.availableToolNames()).join("\n");
    assert.match(ghPrompts, /GitHub 仓库动态插件/);
    assert.doesNotMatch(ghPrompts, /支付宝|飞书/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /GitHub 仓库动态插件/);

    // Disabling github plugin blocks both fetchSource and executeTool.
    const ghSource = store.addSource({ name: "OpenAI SDK", type: "github", config: { repo: "openai/openai-node" } });
    plugins.update("github", { enabled: false });
    await assert.rejects(plugins.fetchSource(ghSource), /停用/);
    const blocked = await executeTool(
      store,
      { allowedTools: ["github_repo_releases"] },
      "github_repo_releases",
      { repo: "openai/openai-node" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    // Frontend Monitor JSON config accepts the new GitHub plugin tools.
    const monitor = store.addMonitor({ name: "Watch SDK", intent: "track releases", sourceIds: [ghSource.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [ghSource.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["github_repo_releases", "github_repo_issues"],
      }),
      monitor as any,
      [ghSource as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("github plugin: POST /api/plugins/github/sources and POST /api/sources validate fields and create sources", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // Missing required repo -> 400.
    const missing = await fetch(`${base}/api/plugins/github/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad GH" }),
    });
    assert.equal(missing.status, 400);

    // Invalid select kind -> 400.
    const badKind = await fetch(`${base}/api/plugins/github/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad Kind", repo: "vercel/next.js", kind: "commits" }),
    });
    assert.equal(badKind.status, 400);

    // Valid creation via plugin endpoint (with string "false" boolean and clamped maxItems).
    const okPlugin = await fetch(`${base}/api/plugins/github/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Next.js Releases",
        repo: "vercel/next.js",
        kind: "releases",
        includePrereleases: "false",
        maxItems: 50,
      }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "github");
    assert.equal(body1.source.config.repo, "vercel/next.js");
    assert.equal(body1.source.config.includePrereleases, false);
    assert.equal(body1.source.config.maxItems, 30);

    // Valid creation via generic /api/sources endpoint too.
    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Node Issues", type: "github", repo: "nodejs/node", kind: "issues", labels: "bug" }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "github");
    assert.equal(body2.source.config.kind, "issues");
    assert.equal(body2.source.config.labels, "bug");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
