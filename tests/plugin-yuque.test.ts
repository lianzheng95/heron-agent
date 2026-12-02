import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchYuqueSourceItems,
  normalizeYuqueDocs,
  parseYuqueDocSlug,
  parseYuqueRepo,
  readYuqueDoc,
  searchYuqueDocs,
  testYuqueConnection,
  yuquePlugin,
  yuqueRequestJson,
} from "../server/plugins/builtin/yuque.js";

function tempStore(prefix = "heron-yuque-"): { store: Store; dir: string } {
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

test("yuque plugin: parseYuqueRepo and parseYuqueDocSlug validate inputs strictly", () => {
  assert.equal(parseYuqueRepo("team/docs"), "team/docs");
  assert.equal(parseYuqueRepo("/team-a/book_1/"), "team-a/book_1");
  assert.equal(parseYuqueRepo("https://www.yuque.com/team/docs"), "team/docs");
  assert.equal(parseYuqueRepo("https://www.yuque.com/team/docs/my-doc?singleDoc"), "team/docs");
  assert.equal(parseYuqueRepo("https://corp.yuque.com/eng/wiki/abc"), "eng/wiki");

  assert.equal(parseYuqueRepo(""), undefined);
  assert.equal(parseYuqueRepo("onlyone"), undefined);
  assert.equal(parseYuqueRepo("../secret/docs"), undefined);
  assert.equal(parseYuqueRepo("team/.."), undefined);
  assert.equal(parseYuqueRepo("team/docs/extra"), undefined);
  assert.equal(parseYuqueRepo("https://evil.example.com/team/docs"), undefined);

  assert.equal(parseYuqueDocSlug("arch-v2"), "arch-v2");
  assert.equal(parseYuqueDocSlug("https://www.yuque.com/team/docs/arch-v2"), "arch-v2");
  assert.equal(parseYuqueDocSlug(".."), undefined);
  assert.equal(parseYuqueDocSlug("a/b"), undefined);
});

test("yuque plugin: normalizeYuqueDocs handles repo docs, search results, keyword filter, dedupe, and safe URL fallback", () => {
  const docs = normalizeYuqueDocs(
    {
      data: [
        {
          id: 101,
          slug: "arch-design",
          title: "<b>Architecture</b> Design",
          description: "Core services overview",
          updated_at: "2026-12-01T08:00:00Z",
          word_count: 1200,
          url: "javascript:alert(1)",
          user: { name: "Alice" },
        },
        {
          id: 102,
          slug: "weekly-sync",
          title: "Weekly Sync",
          description: "Notes for sprint",
          updated_at: "2026-12-02T09:00:00Z",
          url: "/team/docs/weekly-sync",
        },
        {
          id: 101,
          slug: "arch-design",
          title: "Duplicate",
          updated_at: "2026-12-01T08:00:00Z",
        },
      ],
    },
    { repoNamespace: "team/docs" },
  );

  assert.equal(docs.length, 2);
  assert.equal(docs[0].id, "102", "most recently updated doc sorts first");
  assert.equal(docs[0].url, "https://www.yuque.com/team/docs/weekly-sync");
  assert.equal(docs[1].id, "101");
  assert.equal(docs[1].title, "Architecture Design");
  assert.equal(docs[1].url, "https://www.yuque.com/team/docs/arch-design", "unsafe URL falls back safely");

  const filtered = normalizeYuqueDocs(
    {
      data: [
        { target: { id: 201, slug: "rust-guide", title: "Rust Guide", updated_at: "2026-12-01T00:00:00Z" } },
        { target: { id: 202, slug: "go-guide", title: "Go Guide", updated_at: "2026-12-01T00:00:00Z" } },
      ],
    },
    { query: "rust", repoNamespace: "team/docs" },
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].slug, "rust-guide");
});

test("yuque plugin: X-Auth-Token header, 503/429 retries, 401/403/404/non-JSON errors, and SSRF rejection", async () => {
  await assert.rejects(
    () => yuqueRequestJson("/user", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Token/.test(err.message),
  );

  let attempts = 0;
  const user = await yuqueRequestJson<{ data: { login: string } }>("/user", {
    token: "yq_tok_1",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs["x-auth-token"], "yq_tok_1");
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ data: { login: "alice" } });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(user.data.login, "alice");

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        yuqueRequestJson("/user", {
          token: "yq_tok",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      yuqueRequestJson("/user", {
        token: "yq_tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => yuqueRequestJson("/user", { token: "yq_tok", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("yuque plugin: fetchYuqueSourceItems, searchYuqueDocs, readYuqueDoc (8000-char cap), and testYuqueConnection", async () => {
  const longBody = "A".repeat(9_500);
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/user")) {
      return jsonResp({ data: { name: "张三", login: "zhangsan" } });
    }
    if (url.includes("/search?")) {
      assert.match(url, /type=doc/);
      return jsonResp({
        data: [{ id: 501, slug: "spec", title: "API Spec", url: "/team/docs/spec", updated_at: "2026-12-01T10:00:00Z" }],
      });
    }
    if (url.endsWith("/docs/long-doc")) {
      return jsonResp({
        data: {
          id: 900,
          slug: "long-doc",
          title: "Long Spec",
          body: longBody,
          updated_at: "2026-12-01T12:00:00Z",
        },
      });
    }
    return jsonResp({
      data: [
        {
          id: 301,
          slug: "roadmap",
          title: "2027 Roadmap",
          description: "Key milestones",
          updated_at: "2026-12-01T09:30:00.000Z",
        },
      ],
    });
  }) as typeof fetch;

  const items = await fetchYuqueSourceItems(
    { config: { repo: "team/docs", maxItems: 10 } },
    { token: "yq_tok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "yuque:301:2026-12-01T09:30:00.000Z");
  assert.equal(items[0].url, "https://www.yuque.com/team/docs/roadmap");

  const searchResults = await searchYuqueDocs(
    { query: "API", limit: 5 },
    { token: "yq_tok", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(searchResults.length, 1);
  assert.equal(searchResults[0].title, "API Spec");

  const detail = await readYuqueDoc(
    { repo: "team/docs", slug: "long-doc" },
    { token: "yq_tok", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(detail.body.length, 8_000);
  assert.equal(detail.truncated, true);

  const { store, dir } = tempStore();
  try {
    const noTok = await testYuqueConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(noTok.ok, false);

    const okConn = await testYuqueConnection(
      { config: { token: "yq_tok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /张三/);
    assert.match(okConn.message, /@zhangsan/);
  } finally {
    cleanup(store, dir);
  }
});

test("yuque plugin: secret masking, hot-toggle gating, and all 3 tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [yuquePlugin]);
    assert.equal(plugins.view("yuque")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("yuque_search", { store, pluginId: "yuque", config: {} }, { query: "test" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("yuque", {
      enabled: true,
      config: {
        token: "yuque_secret_token",
        defaultRepo: "team/docs",
        apiBaseUrl: "https://93.184.216.34/api/v2",
      },
    });
    const view = plugins.view("yuque");
    assert.ok(view);
    const tokenField = view.fields.find((f) => f.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined);
    assert.deepEqual(plugins.availableToolNames(), ["yuque_search", "yuque_read_doc", "yuque_repo_docs"]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/search?")) {
        return jsonResp({ data: [{ id: 1, slug: "s1", title: "Search Hit", updated_at: "2026-12-01T00:00:00Z" }] });
      }
      if (url.endsWith("/docs/d1")) {
        return jsonResp({ data: { id: 2, slug: "d1", title: "Doc One", body: "# Hello Yuque" } });
      }
      return jsonResp({ data: [{ id: 3, slug: "r1", title: "Repo Doc", updated_at: "2026-12-01T00:00:00Z" }] });
    }) as typeof fetch;

    const rSearch = await plugins.executeTool("yuque_search", { store, pluginId: "yuque", config: {} }, { query: "hit" });
    assert.equal(rSearch.isError, false);
    assert.match(rSearch.content[0].text, /Search Hit/);

    const rRead = await plugins.executeTool("yuque_read_doc", { store, pluginId: "yuque", config: {} }, { slug: "d1" });
    assert.equal(rRead.isError, false);
    assert.match(rRead.content[0].text, /# Hello Yuque/);

    const rRepo = await plugins.executeTool("yuque_repo_docs", { store, pluginId: "yuque", config: {} }, {});
    assert.equal(rRepo.isError, false);
    assert.match(rRepo.content[0].text, /Repo Doc/);

    // Invalid repo rejected cleanly
    const badRepo = await plugins.executeTool(
      "yuque_repo_docs",
      { store, pluginId: "yuque", config: {} },
      { repo: "../traversal" },
    );
    assert.equal(badRepo.isError, true);

    plugins.update("yuque", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool("yuque_read_doc", { store, pluginId: "yuque", config: {} }, { slug: "d1" });
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
