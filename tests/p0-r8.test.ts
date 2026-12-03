import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS } from "../server/plugins/registry.js";
import { executeTool } from "../server/gateway.js";
import { parseRssItems } from "../server/plugins/builtin/rss.js";
import { parseIcsEvents } from "../server/plugins/builtin/calendar.js";
import { parseInlineTokens, parseMarkdownBlocks } from "../web/src/markdown-model.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0-r8-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("P0-R8-01: web_search and github_search_code honor per-user plugin config keys without needing .env", async () => {
  const { store, dir } = tempStore();
  const prevTavily = process.env.TAVILY_API_KEY;
  const prevBrave = process.env.BRAVE_API_KEY;
  const prevGh = process.env.GITHUB_TOKEN;
  const prevFetch = globalThis.fetch;
  delete process.env.TAVILY_API_KEY;
  delete process.env.BRAVE_API_KEY;
  delete process.env.GITHUB_TOKEN;

  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("web", { config: { tavilyApiKey: "tvly_user_key_1" } });
    // Store token only on github plugin -> research/github_search_code must reuse it automatically
    plugins.update("github", { config: { token: "ghp_shared_user_token" } });

    const webTest = await plugins.test("web");
    assert.equal(webTest?.ok, true);
    assert.match(webTest?.message ?? "", /Tavily/);

    const researchTest = await plugins.test("research");
    assert.equal(researchTest?.ok, true);
    assert.match(researchTest?.message ?? "", /均已就绪/);

    const seen: Array<{ url: string; auth?: string; body?: string }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({
        url,
        auth: headers.authorization ?? headers.Authorization,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url.includes("api.tavily.com")) {
        return new Response(
          JSON.stringify({ results: [{ title: "Heron Docs", url: "https://example.com", content: "Local-first AI" }] }),
          { status: 200 },
        );
      }
      if (url.includes("api.github.com/search/code")) {
        return new Response(
          JSON.stringify({ items: [{ repository: { full_name: "heron/agent" }, path: "server/pi.ts", html_url: "https://github.com/heron/agent" }] }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const searchRes = await executeTool(store, { allowedTools: ["web_search"] }, "web_search", {
      query: "Heron agent",
    });
    assert.equal(searchRes.isError, false);
    assert.match(searchRes.content[0].text, /Heron Docs/);
    assert.ok(seen.some((req) => req.url.includes("tavily.com") && req.body?.includes("tvly_user_key_1")));

    const ghRes = await executeTool(store, { allowedTools: ["github_search_code"] }, "github_search_code", {
      query: "Heron memory",
    });
    assert.equal(ghRes.isError, false);
    assert.match(ghRes.content[0].text, /heron\/agent/);
    assert.ok(seen.some((req) => req.url.includes("api.github.com/search/code") && req.auth === "Bearer ghp_shared_user_token"));
  } finally {
    globalThis.fetch = prevFetch;
    if (prevTavily !== undefined) process.env.TAVILY_API_KEY = prevTavily;
    if (prevBrave !== undefined) process.env.BRAVE_API_KEY = prevBrave;
    if (prevGh !== undefined) process.env.GITHUB_TOKEN = prevGh;
    cleanup(store, dir);
  }
});

test("P0-R8-02: Markdown parser renders safe http(s) links and fenced code blocks while neutralizing javascript: links", () => {
  const tokens = parseInlineTokens(
    "阅读 [arXiv 原文](https://arxiv.org/abs/2612.0001) 与 [恶意链接](javascript:alert(1)) 及 `[代码内](https://x.com)` 和 **加粗**",
  );
  const links = tokens.filter((t) => t.type === "link");
  assert.equal(links.length, 1);
  assert.equal(links[0].text, "arXiv 原文");
  assert.equal(links[0].href, "https://arxiv.org/abs/2612.0001");
  assert.ok(tokens.some((t) => t.type === "text" && t.text.includes("[恶意链接](javascript:alert(1))")));
  assert.ok(tokens.some((t) => t.type === "code" && t.text === "[代码内](https://x.com)"));
  assert.ok(tokens.some((t) => t.type === "bold" && t.text === "加粗"));

  const blocks = parseMarkdownBlocks("# 示例\n\n```ts\nconst x = 1;\nconsole.log(x);\n```\n\n- 完成");
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[0], { type: "heading", text: "示例" });
  assert.deepEqual(blocks[1], { type: "code", lang: "ts", code: "const x = 1;\nconsole.log(x);" });
  assert.deepEqual(blocks[2], { type: "list", ordered: false, items: ["完成"] });
});

test("P0-R8-04: RSS and Calendar ICS parsers sanitize javascript:/data: URLs while preserving http(s)", () => {
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Feed</title>
  <item><guid>id-1</guid><title>Evil</title><link>javascript:alert(1)</link><description>Bad</description></item>
  <item><guid>id-2</guid><title>Good</title><link>https://example.com/ok</link><description>Ok</description></item>
</channel></rss>`;
  const rssItems = parseRssItems(rss, 5);
  assert.equal(rssItems.length, 2);
  assert.equal(rssItems[0].url, "");
  assert.equal(rssItems[0].externalId, "id-1");
  assert.equal(rssItems[1].url, "https://example.com/ok");

  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:ev-1",
    "SUMMARY:Evil Meeting",
    "DTSTART:20261203T090000Z",
    "URL:javascript:alert(1)",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:ev-2",
    "SUMMARY:Safe Meeting",
    "DTSTART:20261203T100000Z",
    "URL:https://meet.example.com/room",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = parseIcsEvents(ics);
  assert.equal(events.length, 2);
  assert.equal(events[0].url, "");
  assert.equal(events[1].url, "https://meet.example.com/room");
});
