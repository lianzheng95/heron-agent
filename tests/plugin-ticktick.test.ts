import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  DEFAULT_TICKTICK_CN_BASE,
  DEFAULT_TICKTICK_GLOBAL_BASE,
  createTickTickTask,
  fetchTickTickSourceItems,
  normalizeTickTickPriority,
  normalizeTickTickTasks,
  parseTickTickProjectId,
  resolveTickTickBaseUrl,
  testTickTickConnection,
  ticktickPlugin,
  ticktickRequestJson,
} from "../server/plugins/builtin/ticktick.js";

function tempStore(prefix = "heron-ticktick-"): { store: Store; dir: string } {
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

test("ticktick plugin: parsing, region URL resolution, and priority normalization", () => {
  assert.equal(parseTickTickProjectId("inbox12345"), "inbox12345");
  assert.equal(parseTickTickProjectId("64a1b2c3-d4e5_f6"), "64a1b2c3-d4e5_f6");
  assert.equal(parseTickTickProjectId("https://dida365.com/webapp/#p/64a1b2c3/tasks"), "64a1b2c3");
  assert.equal(parseTickTickProjectId("https://ticktick.com/webapp/#p/work_proj/tasks/t1"), "work_proj");
  assert.equal(parseTickTickProjectId(""), undefined);
  assert.equal(parseTickTickProjectId("../etc/passwd"), undefined);
  assert.equal(parseTickTickProjectId("bad id!"), undefined);

  assert.equal(resolveTickTickBaseUrl({ region: "cn" }), DEFAULT_TICKTICK_CN_BASE);
  assert.equal(resolveTickTickBaseUrl({ region: "global" }), DEFAULT_TICKTICK_GLOBAL_BASE);
  assert.equal(resolveTickTickBaseUrl({ apiBaseUrl: "https://custom.example.com/v1/" }), "https://custom.example.com/v1");

  assert.equal(normalizeTickTickPriority(0), 0);
  assert.equal(normalizeTickTickPriority(1), 1);
  assert.equal(normalizeTickTickPriority(2), 1);
  assert.equal(normalizeTickTickPriority(3), 3);
  assert.equal(normalizeTickTickPriority(4), 3);
  assert.equal(normalizeTickTickPriority(5), 5);
  assert.equal(normalizeTickTickPriority(99), 5);
});

test("ticktick plugin: normalizeTickTickTasks filters active status=0, handles due/overdue sorting, priority, query, dedupe, and safe URLs", () => {
  const fixedNow = new Date(2026, 11, 1, 14, 0, 0); // 2026-12-01 14:00 local

  const tasks = normalizeTickTickTasks(
    {
      project: { id: "proj-1", name: "Work" },
      tasks: [
        { id: "done-1", title: "Finished task", status: 2, priority: 5, dueDate: "2026-11-30" },
        {
          id: "today-med",
          title: "Prepare release checklist",
          content: "Verify docs and changelog",
          status: 0,
          priority: 3,
          tags: ["release"],
          dueDate: "2026-12-01",
        },
        {
          id: "overdue-high",
          title: "Renew TLS certificate",
          status: 0,
          priority: 5,
          tags: ["ops"],
          dueDate: "2026-11-29",
          url: "javascript:alert(1)",
        },
        {
          id: "future-high",
          title: "Next quarter OKR",
          status: 0,
          priority: 5,
          dueDate: "2026-12-20",
        },
        {
          id: "overdue-high",
          title: "Duplicate",
          status: 0,
          priority: 5,
          dueDate: "2026-11-29",
        },
      ],
    },
    { mode: "due", minPriority: 3, now: fixedNow, region: "cn" },
  );

  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].id, "overdue-high");
  assert.equal(tasks[0].isOverdue, true);
  assert.equal(tasks[0].url, "https://dida365.com/webapp/#p/proj-1/tasks/overdue-high");
  assert.equal(tasks[1].id, "today-med");
  assert.equal(tasks[1].isDueToday, true);

  const overdueOnly = normalizeTickTickTasks(
    [
      { id: "a", title: "Overdue item", status: 0, priority: 1, dueDate: "2026-11-28" },
      { id: "b", title: "Today item", status: 0, priority: 5, dueDate: "2026-12-01" },
    ],
    { mode: "overdue", now: fixedNow, region: "global" },
  );
  assert.equal(overdueOnly.length, 1);
  assert.equal(overdueOnly[0].id, "a");
  assert.match(overdueOnly[0].url, /^https:\/\/ticktick\.com\//);

  const queried = normalizeTickTickTasks(
    [
      { id: "q1", title: "Budget review", content: "Q4 numbers", status: 0, priority: 1 },
      { id: "q2", title: "Buy milk", status: 0, priority: 0 },
    ],
    { mode: "all", query: "q4", now: fixedNow },
  );
  assert.equal(queried.length, 1);
  assert.equal(queried[0].id, "q1");
});

test("ticktick plugin: HTTP retry on 503/429, error mapping on 401/403/404/non-JSON, and SSRF loopback rejection", async () => {
  await assert.rejects(
    () => ticktickRequestJson("/project", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /Access Token/.test(err.message),
  );

  let attempts = 0;
  const result = await ticktickRequestJson<Array<{ id: string }>>("/project", {
    accessToken: "tt_tok",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs.authorization, "Bearer tt_tok");
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp([{ id: "p1" }]);
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(result[0].id, "p1");

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        ticktickRequestJson("/project", {
          accessToken: "tt_tok",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      ticktickRequestJson("/project", {
        accessToken: "tt_tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>oops</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () => ticktickRequestJson("/project", { accessToken: "tt_tok", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("ticktick plugin: fetchTickTickSourceItems, createTickTickTask, and testTickTickConnection", async () => {
  const fixedNow = new Date(2026, 11, 1, 10, 0, 0);
  let capturedPostBody: Record<string, unknown> | undefined;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.endsWith("/task")) {
      capturedPostBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResp({
        id: "new-tt-1",
        projectId: capturedPostBody.projectId ?? "inbox",
        title: capturedPostBody.title,
        content: capturedPostBody.content ?? "",
        priority: capturedPostBody.priority ?? 0,
        dueDate: capturedPostBody.dueDate,
        status: 0,
      });
    }
    if (url.endsWith("/project")) {
      return jsonResp([
        { id: "p1", name: "工作" },
        { id: "p2", name: "生活" },
      ]);
    }
    return jsonResp({
      project: { id: "p1", name: "工作" },
      tasks: [
        {
          id: "t-1",
          projectId: "p1",
          title: "提交周报",
          status: 0,
          priority: 5,
          dueDate: "2026-11-30",
        },
        {
          id: "t-nodue",
          projectId: "p1",
          title: "整理书签",
          status: 0,
          priority: 1,
        },
      ],
    });
  }) as typeof fetch;

  const items = await fetchTickTickSourceItems(
    { config: { mode: "all", maxItems: 10 } },
    { accessToken: "tt_tok", defaultProjectId: "p1", region: "cn" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].externalId, "ticktick:t-1:2026-11-30");
  assert.match(items[0].title, /^\[已逾期\] \[优先级:高\] 提交周报/);
  assert.equal(items[1].externalId, "ticktick:t-nodue:nodue");

  await assert.rejects(
    () =>
      fetchTickTickSourceItems(
        { config: { mode: "due" } },
        { accessToken: "tt_tok" },
        { fetchImpl: mockFetch, skipPublicUrlCheck: true },
      ),
    (err: unknown) => err instanceof PluginHttpError && /projectId/.test(err.message),
  );

  const created = await createTickTickTask(
    {
      title: "部署新版本",
      content: "检查回滚预案",
      projectId: "p1",
      dueDate: "2026-12-05",
      priority: 5,
    },
    { accessToken: "tt_tok", fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(created.id, "new-tt-1");
  assert.equal(capturedPostBody?.priority, 5);
  assert.equal(capturedPostBody?.dueDate, "2026-12-05T23:59:59+0000");

  await assert.rejects(
    () => createTickTickTask({ title: "Bad date", dueDate: "2026-02-31" }, { accessToken: "tt_tok", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /截止时间/.test(err.message),
  );

  const { store, dir } = tempStore();
  try {
    const noTok = await testTickTickConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(noTok.ok, false);

    const okConn = await testTickTickConnection(
      { config: { accessToken: "tt_tok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /共 2 个清单/);
    assert.equal(okConn.detail?.projectCount, 2);
  } finally {
    cleanup(store, dir);
  }
});

test("ticktick plugin: secret masking, hot-toggle disable gating, and tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [ticktickPlugin]);
    assert.equal(plugins.view("ticktick")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    // Disabled plugin blocks tool execution
    const blocked = await plugins.executeTool("ticktick_tasks", { store, pluginId: "ticktick", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    // Enable with secret accessToken and public-IP mock endpoint
    plugins.update("ticktick", {
      enabled: true,
      config: {
        accessToken: "super_secret_ticktick_token",
        defaultProjectId: "p1",
        apiBaseUrl: "https://93.184.216.34/open/v1",
      },
    });
    const view = plugins.view("ticktick");
    assert.ok(view);
    assert.equal(view.enabled, true);
    const secretField = view.fields.find((f) => f.key === "accessToken");
    assert.equal(secretField?.hasValue, true);
    assert.equal(secretField?.value, undefined);
    assert.deepEqual(plugins.availableToolNames(), ["ticktick_tasks", "ticktick_add_task"]);

    // Validation errors in tool execute
    const badProj = await plugins.executeTool(
      "ticktick_tasks",
      { store, pluginId: "ticktick", config: {} },
      { projectId: "../bad" },
    );
    assert.equal(badProj.isError, true);

    const badTitle = await plugins.executeTool(
      "ticktick_add_task",
      { store, pluginId: "ticktick", config: {} },
      { title: "   " },
    );
    assert.equal(badTitle.isError, true);

    // End-to-end tool execute with mocked fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.endsWith("/task")) {
        return jsonResp({ id: "created-1", projectId: "p1", title: "Buy tea", priority: 3, status: 0 });
      }
      return jsonResp({
        project: { id: "p1", name: "Work" },
        tasks: [{ id: "t1", projectId: "p1", title: "Review PR", priority: 5, status: 0 }],
      });
    }) as typeof fetch;

    const listRes = await plugins.executeTool(
      "ticktick_tasks",
      { store, pluginId: "ticktick", config: {} },
      { mode: "all" },
    );
    assert.equal(listRes.isError, false);
    assert.match(listRes.content[0].text, /Review PR/);

    const addRes = await plugins.executeTool(
      "ticktick_add_task",
      { store, pluginId: "ticktick", config: {} },
      { title: "Buy tea", priority: 3 },
    );
    assert.equal(addRes.isError, false);
    assert.match(addRes.content[0].text, /Buy tea/);

    // Hot-toggle disable immediately gates both tools
    plugins.update("ticktick", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "ticktick_add_task",
      { store, pluginId: "ticktick", config: {} },
      { title: "Blocked" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
