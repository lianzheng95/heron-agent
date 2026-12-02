import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchOpenReviewPapers,
  fetchScholarFeedsSourceItems,
  normalizeOpenReviewNotes,
  normalizePubMedSummaries,
  scholarFeedsPlugin,
  searchPubMedArticles,
  testScholarFeedsConnection,
  unwrapOpenReviewValue,
} from "../server/plugins/builtin/scholar-feeds.js";

const SAMPLE_OPENREVIEW = {
  notes: [
    {
      id: "orNote123",
      forum: "orForum123",
      cdate: 1764576000000,
      invitations: ["ICLR.cc/2026/Conference/-/Submission"],
      content: {
        title: { value: "Persistent Memory Architectures for Personal Agents" },
        abstract: { value: "We study long-horizon episodic memory in local-first agent systems." },
        authors: { value: ["Alice Zhang", "Bob Li"] },
        keywords: { value: ["LLM Agents", "Memory"] },
        venue: { value: "ICLR 2026 Oral" },
      },
    },
    {
      id: "orNote123",
      forum: "orForum123",
      content: { title: { value: "Duplicate" } },
    },
    {
      id: "orNote456",
      forum: "orForum456",
      cdate: 1764489600000,
      content: {
        title: "Legacy V1 Format Paper",
        abstract: "Plain string abstract without v2 value envelope.",
        authors: ["Carol Wu"],
        venue: "NeurIPS 2025",
      },
    },
  ],
};

const SAMPLE_PUBMED_SEARCH = {
  esearchresult: {
    idlist: ["39876543", "39876544"],
  },
};

const SAMPLE_PUBMED_SUMMARY = {
  result: {
    uids: ["39876543", "39876544"],
    "39876543": {
      uid: "39876543",
      title: "CRISPR base editing restores metabolic homeostasis in vivo.",
      authors: [{ name: "Chen Y" }, { name: "Wang L" }],
      fulljournalname: "Nature Biotechnology",
      source: "Nat Biotechnol",
      pubdate: "2026 Nov 18",
      articleids: [{ idtype: "doi", value: "10.1038/s41587-026-0001-x" }],
    },
    "39876544": {
      uid: "39876544",
      title: "Single-cell foundation models for clinical genomics.",
      authors: [{ name: "Patel R" }],
      source: "Cell",
      pubdate: "2026 Nov",
    },
  },
};

function tempStore(prefix = "heron-scholar-"): { store: Store; dir: string } {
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

test("scholar_feeds plugin: unwraps OpenReview v2 envelopes, normalizes PubMed summaries, and validates inputs", () => {
  assert.equal(unwrapOpenReviewValue({ value: "Hello" }), "Hello");
  assert.equal(unwrapOpenReviewValue("Plain"), "Plain");

  const papers = normalizeOpenReviewNotes(SAMPLE_OPENREVIEW);
  assert.equal(papers.length, 2, "duplicate note id must be skipped");
  assert.equal(papers[0].id, "orNote123");
  assert.equal(papers[0].title, "Persistent Memory Architectures for Personal Agents");
  assert.deepEqual(papers[0].authors, ["Alice Zhang", "Bob Li"]);
  assert.deepEqual(papers[0].keywords, ["LLM Agents", "Memory"]);
  assert.equal(papers[0].venue, "ICLR 2026 Oral");
  assert.equal(papers[0].url, "https://openreview.net/forum?id=orForum123");
  assert.equal(papers[1].title, "Legacy V1 Format Paper");

  const iclrOnly = normalizeOpenReviewNotes(SAMPLE_OPENREVIEW, { venue: "ICLR" });
  assert.equal(iclrOnly.length, 1);
  assert.equal(iclrOnly[0].id, "orNote123");

  const articles = normalizePubMedSummaries(SAMPLE_PUBMED_SUMMARY, ["39876543", "39876544"]);
  assert.equal(articles.length, 2);
  assert.equal(articles[0].pmid, "39876543");
  assert.equal(articles[0].title, "CRISPR base editing restores metabolic homeostasis in vivo");
  assert.equal(articles[0].journal, "Nature Biotechnology");
  assert.deepEqual(articles[0].authors, ["Chen Y", "Wang L"]);
  assert.equal(articles[0].url, "https://pubmed.ncbi.nlm.nih.gov/39876543/");
  assert.equal(articles[0].doi, "10.1038/s41587-026-0001-x");
});

test("scholar_feeds plugin: retries 503/429, handles 401/404/non-JSON, scrubs PubMed API key, and blocks SSRF loopback", async () => {
  let attempts = 0;
  const papers = await fetchOpenReviewPapers(
    { query: "memory" },
    {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
        return jsonResp(SAMPLE_OPENREVIEW);
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(papers.length, 2);

  await assert.rejects(
    () =>
      fetchOpenReviewPapers({ query: "llm" }, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 401,
  );

  await assert.rejects(
    () =>
      fetchOpenReviewPapers({ query: "llm" }, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && err.status === 404,
  );

  await assert.rejects(
    () =>
      fetchOpenReviewPapers({ query: "llm" }, {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>bad</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // PubMed API key must never leak in error messages
  await assert.rejects(
    () =>
      searchPubMedArticles("CRISPR", {}, {
        pubmedApiKey: "secret_ncbi_key_999",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("invalid api_key=secret_ncbi_key_999", { status: 400 })) as typeof fetch,
      }),
    (err: unknown) =>
      err instanceof PluginHttpError &&
      !err.message.includes("secret_ncbi_key_999") &&
      !(err.bodySnippet ?? "").includes("secret_ncbi_key_999"),
  );

  // SSRF loopback rejection
  await assert.rejects(
    () =>
      fetchOpenReviewPapers({ query: "llm" }, {
        openreviewApiBase: "http://127.0.0.1:9999",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );

  await assert.rejects(
    () =>
      searchPubMedArticles("CRISPR", {}, {
        pubmedApiBase: "http://127.0.0.1:9999",
        fetchImpl: (async () => {
          throw new Error("fetch must not run for loopback");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("scholar_feeds plugin: fetchScholarFeedsSourceItems, testScholarFeedsConnection, tools, secret masking, and hot-disable", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const seenUrls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes("/notes")) return jsonResp(SAMPLE_OPENREVIEW);
      if (url.includes("esearch.fcgi")) return jsonResp(SAMPLE_PUBMED_SEARCH);
      if (url.includes("esummary.fcgi")) return jsonResp(SAMPLE_PUBMED_SUMMARY);
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const orItems = await fetchScholarFeedsSourceItems(
      { config: { provider: "openreview", query: "memory", venue: "ICLR.cc/2026/Conference/-/Submission", maxItems: 5 } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(orItems.length, 1);
    assert.equal(orItems[0].externalId, "scholar:openreview:orNote123");
    assert.equal(orItems[0].url, "https://openreview.net/forum?id=orForum123");
    assert.match(seenUrls[0], /\/notes\?invitation=/);

    const pmItems = await fetchScholarFeedsSourceItems(
      { config: { provider: "pubmed", query: "CRISPR", maxItems: 5 } },
      { pubmedApiKey: "my_ncbi_key" },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(pmItems.length, 2);
    assert.equal(pmItems[0].externalId, "scholar:pubmed:39876543");
    assert.equal(pmItems[0].url, "https://pubmed.ncbi.nlm.nih.gov/39876543/");
    assert.ok(seenUrls.some((u) => u.includes("api_key=my_ncbi_key")));

    // testScholarFeedsConnection probes OpenReview by default
    const orConn = await testScholarFeedsConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(orConn.ok, true);
    assert.match(orConn.message, /OpenReview/);

    // When a PubMed source exists, probes PubMed
    store.addSource({ name: "Bio", type: "scholar_feeds", config: { provider: "pubmed", query: "CRISPR" } });
    const pmConn = await testScholarFeedsConnection(
      { config: {}, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(pmConn.ok, true);
    assert.match(pmConn.message, /PubMed/);

    // PluginService: secret masking + tools execute + hot-toggle disable gating
    const plugins = new PluginService(store, [scholarFeedsPlugin]);
    plugins.update("scholar_feeds", {
      config: {
        openreviewApiBase: "https://93.184.216.34",
        pubmedApiBase: "https://93.184.216.34",
        pubmedApiKey: "ncbi_secret_token_abc",
      },
    });
    const view = plugins.view("scholar_feeds");
    assert.ok(view);
    const keyField = view.fields.find((f) => f.key === "pubmedApiKey");
    assert.equal(keyField?.hasValue, true);
    assert.equal(keyField?.value, undefined, "pubmedApiKey secret must be masked in PluginView");

    globalThis.fetch = mockFetch;
    const orTool = await plugins.executeTool(
      "openreview_papers",
      { store, pluginId: "scholar_feeds", config: plugins.config("scholar_feeds") },
      { query: "memory" },
    );
    assert.equal(orTool.isError, false);
    assert.match(orTool.content[0].text, /Persistent Memory Architectures/);

    const pmTool = await plugins.executeTool(
      "pubmed_search",
      { store, pluginId: "scholar_feeds", config: plugins.config("scholar_feeds") },
      { query: "CRISPR" },
    );
    assert.equal(pmTool.isError, false);
    assert.match(pmTool.content[0].text, /CRISPR base editing/);

    // Validation error
    const emptyOr = await plugins.executeTool(
      "openreview_papers",
      { store, pluginId: "scholar_feeds", config: plugins.config("scholar_feeds") },
      {},
    );
    assert.equal(emptyOr.isError, true);

    // Hot-toggle disable gating
    plugins.update("scholar_feeds", { enabled: false });
    assert.equal(plugins.isToolAvailable("openreview_papers"), false);
    assert.equal(plugins.isToolAvailable("pubmed_search"), false);
    const blocked = await plugins.executeTool(
      "pubmed_search",
      { store, pluginId: "scholar_feeds", config: plugins.config("scholar_feeds") },
      { query: "CRISPR" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
