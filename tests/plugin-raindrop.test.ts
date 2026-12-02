import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  createRaindropBookmark,
  fetchRaindropSourceItems,
  normalizeRaindropBookmarks,
  normalizeRaindropCollectionId,
  raindropPlugin,
  raindropRequestJson,
  testRaindropConnection,
  validateBookmarkLink,
} from "../server/plugins/builtin/raindrop.js";

function tempStore(prefix = "heron-raindrop-"): { store: Store; dir: string } {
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

test("raindrop plugin: collectionId clamping and link validation", () => {
  assert.equal(normalizeRaindropCollectionId(0), 0);
  assert.equal(normalizeRaindropCollectionId(-1), -1);
  assert.equal(normalizeRaindropCollectionId(-50), -1);
  assert.equal(normalizeRaindropCollectionId(123456), 123456);
  assert.equal(normalizeRaindropCollectionId("bad", 0), 0);

  assert.equal(validateBookmarkLink("https://example.com/article?a=1"), "https://example.com/article?a=1");
  assert.equal(validateBookmarkLink("http://example.org/"), "http://example.org/");
  assert.equal(validateBookmarkLink("javascript:alert(1)"), undefined);
  assert.equal(validateBookmarkLink("ftp://example.com/file"), undefined);
  assert.equal(validateBookmarkLink("not-a-url"), undefined);
});

test("raindrop plugin: normalizeRaindropBookmarks handles items/item envelopes, tag/search filters, dedupe, and unsafe URLs", () => {
  const bookmarks = normalizeRaindropBookmarks(
    {
      items: [
        {
          _id: 9001,
          title: "SQLite Internals",
          link: "https://example.com/sqlite",
          excerpt: "B-tree pages explained",
          note: "Read chapter 3",
          tags: ["db", "reading"],
          domain: "example.com",
          created: "2026-12-01T08:00:00Z",
          lastUpdate: "2026-12-01T09:00:00Z",
        },
        {
          _id: 9002,
          title: "Unsafe Link",
          link: "javascript:void(0)",
          tags: ["reading"],
          created: "2026-12-02T08:00:00Z",
        },
        {
          _id: 9001,
          title: "Duplicate",
          link: "https://example.com/sqlite",
          tags: ["reading"],
        },
      ],
    },
    { tag: "#reading" },
  );

  assert.equal(bookmarks.length, 2);
  assert.equal(bookmarks[0].id, "9002", "newer bookmark sorts first");
  assert.equal(bookmarks[0].link, "https://app.raindrop.io/my/0/item/9002", "unsafe link falls back safely");
  assert.equal(bookmarks[1].id, "9001");
  assert.equal(bookmarks[1].note, "Read chapter 3");

  const filtered = normalizeRaindropBookmarks(
    {
      items: [
        { _id: 1, title: "Rust Async", link: "https://rust-lang.org", tags: ["rust"] },
        { _id: 2, title: "CSS Grid", link: "https://mdn.dev", tags: ["css"] },
      ],
    },
    { search: "rust" },
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "1");
});

test("raindrop plugin: Bearer auth, 503/429 retry, 401/403/404/non-JSON errors, and SSRF loopback rejection", async () => {
  await assert.rejects(
    () => raindropRequestJson("/user", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Token/.test(err.message),
  );

  let attempts = 0;
  const user = await raindropRequestJson<{ user: { fullName: string } }>("/user", {
    token: "rd_tok_1",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs.authorization, "Bearer rd_tok_1");
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ user: { fullName: "Dana" } });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(user.user.fullName, "Dana");

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        raindropRequestJson("/user", {
          token: "rd_tok",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      raindropRequestJson("/user", {
        token: "rd_tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => raindropRequestJson("/user", { token: "rd_tok", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("raindrop plugin: fetchRaindropSourceItems, createRaindropBookmark, and testRaindropConnection", async () => {
  const seenUrls: string[] = [];
  let capturedPost: Record<string, unknown> | undefined;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    if (init?.method === "POST" && url.endsWith("/raindrop")) {
      capturedPost = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResp({
        item: {
          _id: 777,
          title: capturedPost.title ?? "Saved",
          link: capturedPost.link,
          tags: capturedPost.tags ?? [],
          note: capturedPost.note ?? "",
          created: "2026-12-01T10:00:00Z",
        },
      });
    }
    if (url.endsWith("/user")) {
      return jsonResp({ user: { fullName: "Grace Hopper", email: "grace@example.com" } });
    }
    return jsonResp({
      items: [
        {
          _id: 555,
          title: "Distributed Systems Notes",
          link: "https://example.com/dist",
          excerpt: "Raft consensus summary",
          tags: ["systems"],
          domain: "example.com",
          created: "2026-12-01T08:00:00Z",
        },
      ],
    });
  }) as typeof fetch;

  const items = await fetchRaindropSourceItems(
    { config: { collectionId: -1, search: "raft", tag: "systems", maxItems: 10 } },
    { token: "rd_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "raindrop:555");
  assert.match(seenUrls[0], /\/raindrops\/-1\?/);
  assert.match(seenUrls[0], /perpage=10/);

  const created = await createRaindropBookmark(
    {
      link: "https://example.com/new-post",
      title: "New Post",
      tags: ["#ai", "ml"],
      note: "Must read",
      collectionId: 42,
    },
    { token: "rd_ok", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(created.id, "777");
  assert.deepEqual(capturedPost?.tags, ["ai", "ml"]);
  assert.deepEqual(capturedPost?.collection, { $id: 42 });

  // Invalid link rejected before network
  await assert.rejects(
    () => createRaindropBookmark({ link: "javascript:alert(1)" }, { token: "rd_ok", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /http\(s\)/.test(err.message),
  );

  const { store, dir } = tempStore();
  try {
    const noTok = await testRaindropConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(noTok.ok, false);

    const okConn = await testRaindropConnection(
      { config: { token: "rd_ok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /Grace Hopper/);
  } finally {
    cleanup(store, dir);
  }
});

test("raindrop plugin: secret masking, hot-toggle gating, and tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [raindropPlugin]);
    assert.equal(plugins.view("raindrop")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("raindrop_bookmarks", { store, pluginId: "raindrop", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("raindrop", {
      enabled: true,
      config: {
        token: "raindrop_secret_tok",
        defaultCollectionId: 0,
        apiBaseUrl: "https://93.184.216.34/rest/v1",
      },
    });
    const view = plugins.view("raindrop");
    assert.ok(view);
    const tokField = view.fields.find((f) => f.key === "token");
    assert.equal(tokField?.hasValue, true);
    assert.equal(tokField?.value, undefined);
    assert.deepEqual(plugins.availableToolNames(), ["raindrop_bookmarks", "raindrop_add_bookmark"]);

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResp({
          item: { _id: 88, title: "Saved Link", link: "https://example.com/s", tags: ["saved"] },
        });
      }
      return jsonResp({
        items: [{ _id: 77, title: "Bookmarked Article", link: "https://example.com/a", tags: ["tech"] }],
      });
    }) as typeof fetch;

    const listRes = await plugins.executeTool(
      "raindrop_bookmarks",
      { store, pluginId: "raindrop", config: {} },
      { limit: 5 },
    );
    assert.equal(listRes.isError, false);
    assert.match(listRes.content[0].text, /Bookmarked Article/);

    const addRes = await plugins.executeTool(
      "raindrop_add_bookmark",
      { store, pluginId: "raindrop", config: {} },
      { link: "https://example.com/s", title: "Saved Link", tags: ["saved"] },
    );
    assert.equal(addRes.isError, false);
    assert.match(addRes.content[0].text, /Saved Link/);

    const badLink = await plugins.executeTool(
      "raindrop_add_bookmark",
      { store, pluginId: "raindrop", config: {} },
      { link: "file:///etc/passwd" },
    );
    assert.equal(badLink.isError, true);

    plugins.update("raindrop", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "raindrop_add_bookmark",
      { store, pluginId: "raindrop", config: {} },
      { link: "https://example.com/x" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
