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
  NotionApiError,
  fetchNotionSourceItems,
  normalizeNotionRecord,
  notionRequestJson,
  parseNotionId,
  readNotionPage,
  renderNotionBlocks,
  testNotionConnection,
} from "../server/plugins/builtin/notion.js";

const SAMPLE_UUID = "12345678-1234-1234-1234-123456789abc";
const SAMPLE_HEX = "12345678123412341234123456789abc";

function tempStore(prefix = "heron-notion-"): { store: Store; dir: string } {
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

test("notion plugin: parseNotionId extracts canonical UUID from bare hex, UUID, and Notion URLs ignoring ?v= view param", () => {
  assert.equal(parseNotionId(SAMPLE_HEX), SAMPLE_UUID);
  assert.equal(parseNotionId(SAMPLE_UUID.toUpperCase()), SAMPLE_UUID);
  assert.equal(
    parseNotionId(`https://www.notion.so/myworkspace/Project-Roadmap-${SAMPLE_HEX}?v=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`),
    SAMPLE_UUID,
  );
  assert.equal(parseNotionId(`https://heron.notion.site/${SAMPLE_HEX}?pvs=4`), SAMPLE_UUID);
  assert.equal(parseNotionId(""), undefined);
  assert.equal(parseNotionId("not-a-notion-id"), undefined);
});

test("notion plugin: normalizeNotionRecord & renderNotionBlocks format properties and Markdown blocks cleanly", () => {
  const record = normalizeNotionRecord({
    object: "page",
    id: SAMPLE_UUID,
    url: "https://www.notion.so/Roadmap-1234",
    created_time: "2026-11-29T08:00:00.000Z",
    last_edited_time: "2026-12-01T06:00:00.000Z",
    properties: {
      Name: { type: "title", title: [{ plain_text: "Heron v0.8 规划" }] },
      Status: { type: "status", status: { name: "进行中" } },
      Tags: { type: "multi_select", multi_select: [{ name: "AI" }, { name: "Plugin" }] },
      Due: { type: "date", date: { start: "2026-12-15" } },
      Priority: { type: "number", number: 1 },
      Done: { type: "checkbox", checkbox: false },
    },
  });
  assert.ok(record);
  assert.equal(record.title, "Heron v0.8 规划");
  assert.equal(record.properties.Status, "进行中");
  assert.equal(record.properties.Tags, "AI, Plugin");
  assert.equal(record.properties.Due, "2026-12-15");
  assert.equal(record.properties.Priority, "1");
  assert.equal(record.properties.Done, "否");

  const md = renderNotionBlocks([
    { type: "heading_1", heading_1: { rich_text: [{ plain_text: "目标" }] } },
    { type: "paragraph", paragraph: { rich_text: [{ plain_text: "连接更多信息源。" }] } },
    { type: "to_do", to_do: { checked: true, rich_text: [{ plain_text: "GitHub 插件" }] } },
    { type: "to_do", to_do: { checked: false, rich_text: [{ plain_text: "Notion 插件" }] } },
    { type: "code", code: { language: "ts", rich_text: [{ plain_text: "const x = 1;" }] } },
    { type: "divider", divider: {} },
  ]);
  assert.match(md, /# 目标/);
  assert.match(md, /- \[x\] GitHub 插件/);
  assert.match(md, /- \[ \] Notion 插件/);
  assert.match(md, /```ts\nconst x = 1;\n```/);
  assert.match(md, /---/);
});

test("notion plugin: notionRequestJson requires token, retries 503/429, wraps 401/403/404/non-JSON, and blocks SSRF", async () => {
  await assert.rejects(
    () => notionRequestJson("GET", "/v1/users/me", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof NotionApiError && /Token/.test(err.message),
  );

  let attempts = 0;
  let capturedVersion = "";
  const ok = await notionRequestJson<{ name: string }>("GET", "/v1/users/me", {
    token: "ntn_secret_1",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      capturedVersion = (init?.headers as Record<string, string>)["notion-version"] ?? "";
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("slow", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ name: "Heron Bot" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(ok.name, "Heron Bot");
  assert.equal(capturedVersion, "2022-06-28");

  await assert.rejects(
    () =>
      notionRequestJson("GET", "/v1/users/me", {
        token: "ntn_bad",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ message: "API token is invalid." }, 401)) as typeof fetch,
      }),
    (err: unknown) => err instanceof NotionApiError && err.status === 401 && /Token 无效/.test(err.message),
  );

  await assert.rejects(
    () =>
      notionRequestJson("POST", `/v1/databases/${SAMPLE_UUID}/query`, {
        token: "ntn_1",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ message: "forbidden" }, 403)) as typeof fetch,
      }),
    (err: unknown) => err instanceof NotionApiError && err.status === 403 && /Connections/.test(err.message),
  );

  await assert.rejects(
    () =>
      notionRequestJson("GET", `/v1/pages/${SAMPLE_UUID}`, {
        token: "ntn_1",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("<html>bad</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof NotionApiError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () =>
      notionRequestJson("GET", "/v1/users/me", {
        token: "ntn_1",
        apiBaseUrl: "http://127.0.0.1:8080",
        fetchImpl: (async () => {
          throw new Error("fetch must not execute for loopback url");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("notion plugin: fetchNotionSourceItems, readNotionPage, and testNotionConnection handle incremental dedupe & database mode", async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/v1/users/me")) {
      return jsonResp({ name: "Heron Integration", bot: { workspace_name: "Personal HQ" } });
    }
    if (url.endsWith("/v1/search")) {
      return jsonResp({
        results: [
          {
            object: "page",
            id: SAMPLE_UUID,
            url: "https://www.notion.so/Weekly-Plan",
            last_edited_time: "2026-12-01T05:30:00.000Z",
            properties: { Title: { type: "title", title: [{ plain_text: "本周计划" }] } },
          },
        ],
      });
    }
    if (url.includes(`/v1/databases/${SAMPLE_UUID}/query`)) {
      return jsonResp({
        results: [
          {
            object: "page",
            id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            url: "https://www.notion.so/Row-1",
            last_edited_time: "2026-12-01T06:00:00.000Z",
            properties: {
              Task: { type: "title", title: [{ plain_text: "上线 Notion 插件" }] },
              Status: { type: "status", status: { name: "Done" } },
            },
          },
        ],
      });
    }
    if (url.endsWith(`/v1/pages/${SAMPLE_UUID}`)) {
      return jsonResp({
        object: "page",
        id: SAMPLE_UUID,
        url: "https://www.notion.so/Weekly-Plan",
        properties: { Title: { type: "title", title: [{ plain_text: "本周计划" }] } },
      });
    }
    if (url.includes(`/v1/blocks/${SAMPLE_UUID}/children`)) {
      return jsonResp({
        results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "周二发布插件生态。" }] } }],
      });
    }
    return jsonResp({}, 404);
  }) as typeof fetch;
  const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

  // Recent mode produces edit-stamped dedupe key.
  const recent = await fetchNotionSourceItems({ config: { mode: "recent", maxItems: 5 } }, { token: "ntn_ok" }, opts);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].externalId, `notion:${SAMPLE_UUID}:2026-12-01T05:30:00.000Z`);
  assert.match(recent[0].title, /\[Notion\] 本周计划/);

  // Database mode requires databaseId.
  await assert.rejects(
    () => fetchNotionSourceItems({ config: { mode: "database" } }, { token: "ntn_ok" }, opts),
    /databaseId/,
  );

  const dbItems = await fetchNotionSourceItems(
    { config: { mode: "database", databaseId: `https://www.notion.so/Tasks-${SAMPLE_HEX}?v=999` } },
    { token: "ntn_ok" },
    opts,
  );
  assert.equal(dbItems.length, 1);
  assert.match(dbItems[0].title, /上线 Notion 插件/);
  assert.match(dbItems[0].abstract ?? "", /Status: Done/);

  const page = await readNotionPage(SAMPLE_HEX, { ...opts, token: "ntn_ok" });
  assert.equal(page.page.title, "本周计划");
  assert.match(page.content, /周二发布插件生态/);

  const conn = await testNotionConnection({ config: { token: "ntn_ok" } }, opts);
  assert.equal(conn.ok, true);
  assert.match(conn.message, /Heron Integration/);
  assert.match(conn.message, /Personal HQ/);
});

test("notion plugin: registry, secret masking, defaultEnabled=false, prompt isolation, hot-disable, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("notion")?.id, "notion");
    assert.equal(sourceLabel("notion", "Notion"), "Notion");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    assert.equal(plugins.enabled("notion"), false, "credential-gated notion plugin starts disabled");

    const blocked = await executeTool(store, { allowedTools: ["notion_search"] }, "notion_search", { query: "test" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("notion", { enabled: true, config: { token: "ntn_hidden_secret" } });
    const view = plugins.view("notion");
    const tokenField = view?.fields.find((f) => f.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined);

    const notionPrompts = plugins.workerInstructionsFor("notion", plugins.availableToolNames()).join("\n");
    assert.match(notionPrompts, /Notion 页面与数据库插件/);
    assert.doesNotMatch(notionPrompts, /Reddit 社区插件|GitHub 仓库动态插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /Notion 页面与数据库插件/);

    // Invalid pageId passed to tool returns graceful error.
    const badPage = await executeTool(
      store,
      { allowedTools: plugins.availableToolNames() },
      "notion_read_page",
      { pageId: "bad-id" },
    );
    assert.equal(badPage.isError, true);
    assert.match(badPage.content[0].text, /无效/);

    // Monitor JSON config accepts all 3 notion_* tools.
    const src = store.addSource({ name: "Notion Recent", type: "notion", config: { mode: "recent" } });
    const monitor = store.addMonitor({ name: "Watch Notion", intent: "project updates", sourceIds: [src.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [src.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["notion_search", "notion_read_page", "notion_query_database"],
      }),
      monitor as any,
      [src as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("notion plugin: POST /api/plugins/notion/sources and POST /api/sources enforce enabled state and mode validation", async () => {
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
    // Disabled by default -> 409.
    const disabled = await fetch(`${base}/api/plugins/notion/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Notion", mode: "recent" }),
    });
    assert.equal(disabled.status, 409);

    runtime.updatePlugin("notion", { enabled: true });

    // Invalid mode -> 400.
    const badMode = await fetch(`${base}/api/plugins/notion/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Notion", mode: "comments" }),
    });
    assert.equal(badMode.status, 400);

    // Valid creation via plugin endpoint.
    const okPlugin = await fetch(`${base}/api/plugins/notion/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Notion DB", mode: "database", databaseId: SAMPLE_UUID, maxItems: 50 }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "notion");
    assert.equal(body1.source.config.mode, "database");
    assert.equal(body1.source.config.databaseId, SAMPLE_UUID);
    assert.equal(body1.source.config.maxItems, 30);

    // Valid creation via generic /api/sources endpoint.
    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Notion Recent", type: "notion", mode: "recent", query: "Roadmap" }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "notion");
    assert.equal(body2.source.config.query, "Roadmap");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
