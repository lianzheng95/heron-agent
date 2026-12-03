import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchReadwiseSourceItems,
  normalizeReadwiseHighlights,
  normalizeReadwiseLocation,
  normalizeReadwiseMode,
  normalizeReadwiseReaderItems,
  readwisePlugin,
  readwiseRequestJson,
  testReadwiseConnection,
} from "../server/plugins/builtin/readwise.js";

function tempStore(prefix = "heron-readwise-"): { store: Store; dir: string } {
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

test("readwise plugin: mode and location normalization", () => {
  assert.equal(normalizeReadwiseMode("highlights"), "highlights");
  assert.equal(normalizeReadwiseMode("reader"), "reader");
  assert.equal(normalizeReadwiseMode("unknown"), "highlights");

  assert.equal(normalizeReadwiseLocation("all"), "all");
  assert.equal(normalizeReadwiseLocation("new"), "new");
  assert.equal(normalizeReadwiseLocation("later"), "later");
  assert.equal(normalizeReadwiseLocation("feed"), "feed");
  assert.equal(normalizeReadwiseLocation("archive"), "archive");
  assert.equal(normalizeReadwiseLocation("invalid"), "new");
});

test("readwise plugin: normalizeReadwiseHighlights and normalizeReadwiseReaderItems handle dedupe, tags, filters, and safe URLs", () => {
  const highlights = normalizeReadwiseHighlights(
    {
      results: [
        {
          id: 1001,
          text: "Simplicity is prerequisite for reliability.",
          note: "Dijkstra quote",
          book_id: 42,
          url: "javascript:alert(1)",
          tags: [{ name: "engineering" }, "classic"],
          highlighted_at: "2026-12-01T08:00:00Z",
          updated: "2026-12-01T09:00:00Z",
        },
        {
          id: 1002,
          text: "Premature optimization is the root of all evil.",
          note: "",
          book_id: 43,
          url: "https://readwise.io/open/1002",
          tags: [{ name: "perf" }],
          highlighted_at: "2026-12-02T08:00:00Z",
        },
        {
          id: 1001,
          text: "Duplicate",
        },
      ],
    },
    {},
  );

  assert.equal(highlights.length, 2);
  assert.equal(highlights[0].id, "1002", "newer highlight sorts first");
  assert.equal(highlights[1].id, "1001");
  assert.deepEqual(highlights[1].tags, ["engineering", "classic"]);
  assert.equal(highlights[1].url, "https://readwise.io/open/1001", "unsafe URL falls back safely");

  const readerItems = normalizeReadwiseReaderItems(
    {
      results: [
        {
          id: "doc-1",
          title: "Designing Data-Intensive Applications",
          author: "Martin Kleppmann",
          source_url: "https://dataintensive.net/",
          summary: "Overview of storage engines",
          category: "article",
          location: "new",
          saved_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "doc-2",
          title: "Archived Piece",
          location: "archive",
          saved_at: "2026-12-02T10:00:00Z",
        },
        {
          id: "doc-1",
          title: "Dup",
          location: "new",
        },
      ],
    },
    { location: "new", query: "storage" },
  );

  assert.equal(readerItems.length, 1);
  assert.equal(readerItems[0].id, "doc-1");
  assert.equal(readerItems[0].url, "https://dataintensive.net/");
});

test("readwise plugin: Token auth header, 503/429 retry, 401/403/404/non-JSON errors, and SSRF loopback rejection", async () => {
  await assert.rejects(
    () => readwiseRequestJson("/api/v2/highlights/", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Token/.test(err.message),
  );

  let attempts = 0;
  const payload = await readwiseRequestJson<{ results: unknown[] }>("/api/v2/highlights/", {
    token: "rw_tok_1",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs.authorization, "Token rw_tok_1");
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ results: [] });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.deepEqual(payload.results, []);

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        readwiseRequestJson("/api/v2/highlights/", {
          token: "rw_tok",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      readwiseRequestJson("/api/v2/highlights/", {
        token: "rw_tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => readwiseRequestJson("/api/v2/highlights/", { token: "rw_tok", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("readwise plugin: fetchReadwiseSourceItems (highlights & reader modes) and testReadwiseConnection (HTTP 204)", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    const hdrs = init?.headers as Record<string, string>;
    assert.equal(hdrs.authorization, "Token rw_ok");
    if (url.endsWith("/api/v2/auth/")) {
      return new Response(null, { status: 204 });
    }
    if (url.includes("/api/v3/list/")) {
      return jsonResp({
        results: [
          {
            id: "rdr-9",
            title: "How LLMs Reason",
            author: "Jane Doe",
            source_url: "https://example.com/llm",
            summary: "Chain-of-thought breakdown",
            category: "article",
            location: "later",
            saved_at: "2026-12-01T12:00:00Z",
          },
        ],
      });
    }
    return jsonResp({
      results: [
        {
          id: 501,
          text: "Make illegal states unrepresentable.",
          note: "Great TypeScript principle",
          book_id: 12,
          url: "https://readwise.io/open/501",
          tags: [{ name: "types" }],
          highlighted_at: "2026-12-01T08:00:00Z",
        },
      ],
    });
  }) as typeof fetch;

  const hlItems = await fetchReadwiseSourceItems(
    { config: { mode: "highlights", maxItems: 10 } },
    { token: "rw_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(hlItems.length, 1);
  assert.equal(hlItems[0].externalId, "readwise:hl:501");
  assert.match(hlItems[0].title, /^\[划线\] Make illegal states/);

  const readerItems = await fetchReadwiseSourceItems(
    { config: { mode: "reader", location: "later", maxItems: 10 } },
    { token: "rw_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(readerItems.length, 1);
  assert.equal(readerItems[0].externalId, "readwise:reader:rdr-9");
  assert.match(seenUrls[1], /\/api\/v3\/list\/\?location=later/);

  const { store, dir } = tempStore();
  try {
    const noTok = await testReadwiseConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(noTok.ok, false);

    const okConn = await testReadwiseConnection(
      { config: { token: "rw_ok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /HTTP 204/);
    assert.equal(okConn.detail?.status, 204);
  } finally {
    cleanup(store, dir);
  }
});

test("readwise plugin: secret masking, hot-toggle gating, and tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [readwisePlugin]);
    assert.equal(plugins.view("readwise")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("readwise_highlights", { store, pluginId: "readwise", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("readwise", {
      enabled: true,
      config: {
        token: "readwise_secret_token",
        apiBaseUrl: "https://93.184.216.34",
      },
    });
    const view = plugins.view("readwise");
    assert.ok(view);
    const tokField = view.fields.find((f) => f.key === "token");
    assert.equal(tokField?.hasValue, true);
    assert.equal(tokField?.value, undefined);
    assert.deepEqual(plugins.availableToolNames(), ["readwise_highlights", "readwise_reader_list"]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v3/list/")) {
        return jsonResp({
          results: [
            {
              id: "r1",
              title: "Reader Essay",
              author: "Author A",
              source_url: "https://example.com/essay",
              location: "new",
            },
          ],
        });
      }
      return jsonResp({
        results: [
          {
            id: 88,
            text: "Knowledge compounds over time.",
            note: "Review monthly",
            url: "https://readwise.io/open/88",
          },
        ],
      });
    }) as typeof fetch;

    const hlRes = await plugins.executeTool(
      "readwise_highlights",
      { store, pluginId: "readwise", config: {} },
      { limit: 5 },
    );
    assert.equal(hlRes.isError, false);
    assert.match(hlRes.content[0].text, /Knowledge compounds/);

    const rdrRes = await plugins.executeTool(
      "readwise_reader_list",
      { store, pluginId: "readwise", config: {} },
      { location: "new" },
    );
    assert.equal(rdrRes.isError, false);
    assert.match(rdrRes.content[0].text, /Reader Essay/);

    plugins.update("readwise", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "readwise_reader_list",
      { store, pluginId: "readwise", config: {} },
      {},
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
