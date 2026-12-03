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
import { connectorById } from "../server/connectors.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { defaultVolumePolicy } from "../server/volume.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  TodoistApiError,
  createTodoistTask,
  fetchTodoistSourceItems,
  isValidIsoDate,
  normalizeTodoistTasks,
  parseTodoistProjectId,
  testTodoistConnection,
  todoistRequestJson,
} from "../server/plugins/builtin/todoist.js";

function tempStore(prefix = "heron-todoist-"): { store: Store; dir: string } {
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

test("todoist plugin: parseTodoistProjectId and isValidIsoDate validate inputs strictly", () => {
  assert.equal(parseTodoistProjectId("2203306141"), "2203306141");
  assert.equal(parseTodoistProjectId("6cV9x_AbC1"), "6cV9x_AbC1");
  assert.equal(parseTodoistProjectId("https://app.todoist.com/app/project/work-2203306141"), "2203306141");
  assert.equal(parseTodoistProjectId("https://app.todoist.com/app/project/2203306141"), "2203306141");
  assert.equal(parseTodoistProjectId(""), undefined);
  assert.equal(parseTodoistProjectId("../secret"), undefined);
  assert.equal(parseTodoistProjectId("https://app.todoist.com/app/today"), undefined);
  assert.equal(parseTodoistProjectId("bad project!"), undefined);

  assert.equal(isValidIsoDate("2026-12-01"), true);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2026-02-29"), false);
  assert.equal(isValidIsoDate("2026-02-31"), false);
  assert.equal(isValidIsoDate("2026-13-01"), false);
  assert.equal(isValidIsoDate("tomorrow"), false);
});

test("todoist plugin: normalizeTodoistTasks handles v2 arrays, v1 envelopes, overdue sorting, filtering, dedupe, and unsafe URLs", () => {
  const fixedNow = new Date(2026, 11, 1, 14, 0, 0); // 2026-12-01 14:00 local

  const tasks = normalizeTodoistTasks(
    [
      {
        id: "t-done",
        content: "Already finished",
        is_completed: true,
        priority: 4,
        due: { date: "2026-11-30" },
      },
      {
        id: "t-today-p2",
        content: "Review Heron release notes",
        description: "Check changelog before tagging",
        priority: 3,
        labels: ["work", "release"],
        due: { date: "2026-12-01", string: "today" },
        url: "https://app.todoist.com/app/task/t-today-p2",
        created_at: "2026-11-28T09:00:00Z",
      },
      {
        id: "t-overdue-p1",
        content: "Submit quarterly budget",
        priority: 4,
        labels: ["work"],
        due: { date: "2026-11-29", string: "Nov 29" },
        url: "javascript:alert(1)",
        created_at: "2026-11-20T09:00:00Z",
      },
      {
        id: "t-future",
        content: "Plan next year roadmap",
        priority: 4,
        labels: ["work"],
        due: { date: "2026-12-10" },
      },
      // Duplicate id must be skipped
      {
        id: "t-overdue-p1",
        content: "Dup",
        priority: 4,
        due: { date: "2026-11-29" },
      },
    ],
    { mode: "due", minPriority: 3, label: "@work", now: fixedNow },
  );

  assert.equal(tasks.length, 2, "completed, future, and duplicate tasks must be excluded");
  assert.equal(tasks[0].id, "t-overdue-p1", "overdue task must sort ahead of due-today task");
  assert.equal(tasks[0].isOverdue, true);
  assert.equal(tasks[0].url, "https://app.todoist.com/app/task/t-overdue-p1", "unsafe URL must fall back safely");
  assert.equal(tasks[1].id, "t-today-p2");
  assert.equal(tasks[1].isDueToday, true);

  // API v1 `{ results: [...] }` envelope
  const v1 = normalizeTodoistTasks(
    { results: [{ id: "v1-1", content: "Sync team OKR", priority: 2, labels: ["ops"] }] },
    { mode: "all", query: "okr", now: fixedNow },
  );
  assert.equal(v1.length, 1);
  assert.equal(v1[0].id, "v1-1");
});

test("todoist plugin: todoistRequestJson enforces token, preserves X-Request-Id across POST retries, wraps 401/404/non-JSON, and blocks SSRF", async () => {
  await assert.rejects(
    () => todoistRequestJson("/tasks", { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof TodoistApiError && /尚未配置 Todoist API Token/.test(err.message),
  );

  let attempts = 0;
  const seenReqIds = new Set<string>();
  const created = await todoistRequestJson<{ id: string }>("/tasks", {
    token: "tok_todoist_1",
    method: "POST",
    body: { content: "Buy coffee" },
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs.authorization, "Bearer tok_todoist_1");
      assert.ok(hdrs["x-request-id"], "POST must include X-Request-Id for idempotency");
      seenReqIds.add(hdrs["x-request-id"]);
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ id: "9001" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(seenReqIds.size, 1, "retried POST must reuse the exact same X-Request-Id");
  assert.equal(created.id, "9001");

  await assert.rejects(
    () =>
      todoistRequestJson("/projects", {
        token: "bad_tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof TodoistApiError && err.status === 401 && /Token 无效/.test(err.message),
  );

  await assert.rejects(
    () =>
      todoistRequestJson("/tasks?project_id=missing", {
        token: "tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof TodoistApiError && err.status === 404,
  );

  await assert.rejects(
    () =>
      todoistRequestJson("/tasks", {
        token: "tok",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not json", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof TodoistApiError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF check must reject loopback/private base URLs.
  await assert.rejects(
    () => todoistRequestJson("/projects", { token: "tok", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("todoist plugin: fetchTodoistSourceItems, createTodoistTask, and testTodoistConnection work end-to-end", async () => {
  const fixedNow = new Date(2026, 11, 1, 10, 0, 0);
  const seenUrls: string[] = [];
  let capturedPostBody: Record<string, unknown> | undefined;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    if (init?.method === "POST" && url.endsWith("/tasks")) {
      capturedPostBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResp({
        id: "new-42",
        content: capturedPostBody.content,
        priority: capturedPostBody.priority ?? 1,
        due: capturedPostBody.due_date ? { date: capturedPostBody.due_date } : undefined,
        labels: capturedPostBody.labels ?? [],
      });
    }
    if (url.endsWith("/projects")) {
      return jsonResp([
        { id: "101", name: "Inbox", is_inbox_project: true },
        { id: "202", name: "Engineering" },
      ]);
    }
    return jsonResp([
      {
        id: "task-1",
        content: "Pay cloud invoice",
        priority: 4,
        labels: ["finance"],
        due: { date: "2026-11-30", string: "Nov 30" },
        created_at: "2026-11-25T08:00:00Z",
      },
    ]);
  }) as typeof fetch;

  const items = await fetchTodoistSourceItems(
    { config: { mode: "due", minPriority: 3, maxItems: 10 } },
    { token: "tok_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "todoist:task-1:2026-11-30");
  assert.match(items[0].title, /^\[已逾期\] \[P1 \(紧急\)\] Pay cloud invoice/);
  assert.match(seenUrls[0], /filter=today\+%7C\+overdue|filter=today%20%7C%20overdue/);

  // Project mode missing projectId fails cleanly
  await assert.rejects(
    () =>
      fetchTodoistSourceItems(
        { config: { mode: "project" } },
        { token: "tok_ok" },
        { fetchImpl: mockFetch, skipPublicUrlCheck: true },
      ),
    (err: unknown) => err instanceof TodoistApiError && /项目 ID/.test(err.message),
  );

  // Create task with dueDate, priority, project URL, and labels
  const created = await createTodoistTask(
    {
      content: "Ship v0.8 plugin docs",
      dueDate: "2026-12-05",
      priority: 3,
      projectId: "https://app.todoist.com/app/project/eng-202",
      labels: ["@docs", "release"],
    },
    { token: "tok_ok", fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(created.id, "new-42");
  assert.equal(capturedPostBody?.project_id, "202");
  assert.equal(capturedPostBody?.due_date, "2026-12-05");
  assert.deepEqual(capturedPostBody?.labels, ["docs", "release"]);

  // Invalid dueDate rejected before network
  await assert.rejects(
    () => createTodoistTask({ content: "Bad date", dueDate: "2026-02-31" }, { token: "tok_ok", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof TodoistApiError && /YYYY-MM-DD/.test(err.message),
  );

  // Connection tests
  const { store, dir } = tempStore();
  try {
    const noTok = await testTodoistConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(noTok.ok, false);
    assert.match(noTok.message, /Token/);

    const okConn = await testTodoistConnection(
      { config: { token: "tok_ok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /共 2 个项目/);
    assert.match(okConn.message, /Engineering/);
  } finally {
    cleanup(store, dir);
  }
});

test("todoist plugin: registry, default-disabled, secret masking, immediate volume, prompt isolation, hot-toggle, and Monitor JSON parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.ok(BUILTIN_PLUGINS.some((plugin) => plugin.id === "todoist"));
    assert.equal(pluginForSourceType("todoist")?.id, "todoist");
    assert.equal(connectorById("todoist")?.auth, "token");
    assert.equal(sourceLabel("todoist", "Todoist 待办"), "Todoist");

    const source = store.addSource({
      name: "Todoist 到期提醒",
      type: "todoist",
      config: { mode: "due", minPriority: 2, maxItems: 15 },
    });
    const policy = defaultVolumePolicy([source.id], store.listSources());
    assert.equal(policy.mode, "immediate", "personal tasks/deadlines should default to immediate delivery");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    // Token-authenticated plugin starts disabled by default until user enables & configures it.
    assert.equal(plugins.view("todoist")?.enabled, false);
    await assert.rejects(() => plugins.fetchSource(source), /已停用|禁用/);
    const disabledTool = await executeTool(store, { allowedTools: ["todoist_tasks"] }, "todoist_tasks", {});
    assert.equal(disabledTool.isError, true);
    assert.match(disabledTool.content[0].text, /停用|禁用/);

    // Enable and store secret token
    plugins.update("todoist", {
      enabled: true,
      config: { token: "todoist_secret_pat", defaultProjectId: "2203306141" },
    });
    const view = plugins.view("todoist");
    assert.ok(view);
    const tokenField = view.fields.find((f) => f.key === "token");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined);

    // workerInstructionsFor isolation
    const todoistPrompts = plugins.workerInstructionsFor("todoist", plugins.availableToolNames()).join("\n");
    assert.match(todoistPrompts, /Todoist 待办插件/);
    assert.doesNotMatch(todoistPrompts, /Notion 页面|V2EX 社区插件|GitHub 仓库动态插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /Todoist 待办插件/);

    // Tool input validation executes cleanly through gateway
    const badAdd = await executeTool(store, { allowedTools: ["todoist_add_task"] }, "todoist_add_task", {
      content: "   ",
    });
    assert.equal(badAdd.isError, true);
    assert.match(badAdd.content[0].text, /非空标题/);

    const badProj = await executeTool(store, { allowedTools: ["todoist_tasks"] }, "todoist_tasks", {
      projectId: "../bad",
    });
    assert.equal(badProj.isError, true);
    assert.match(badProj.content[0].text, /项目 ID/);

    // Monitor JSON editor accepts both todoist tools
    const monitor = store.addMonitor({ name: "Todoist 每日逾期跟进", intent: "提醒高优与逾期任务", sourceIds: [source.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [source.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: policy,
        tools: ["todoist_tasks", "todoist_add_task"],
      }),
      monitor as any,
      [source as any],
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config.tools, ["todoist_tasks", "todoist_add_task"]);
    }

    // Re-disabling blocks tool and strips instructions
    plugins.update("todoist", { enabled: false });
    assert.doesNotMatch(plugins.workerInstructionsFor("todoist", plugins.availableToolNames()).join("\n"), /Todoist 待办插件/);
    const blockedAdd = await executeTool(store, { allowedTools: ["todoist_add_task"] }, "todoist_add_task", {
      content: "Should fail",
    });
    assert.equal(blockedAdd.isError, true);
    assert.match(blockedAdd.content[0].text, /停用|禁用/);
  } finally {
    cleanup(store, dir);
  }
});

test("todoist plugin: HTTP endpoints POST /api/plugins/todoist/sources and POST /api/sources validate and clamp fields", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 0. Disabled plugin returns 409 until enabled
    const disabledRes = await fetch(`${base}/api/plugins/todoist/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Todoist 未启用", mode: "due" }),
    });
    assert.equal(disabledRes.status, 409);

    // Enable plugin via HTTP
    const enableRes = await fetch(`${base}/api/plugins/todoist`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, config: { token: "tok_http_test" } }),
    });
    assert.equal(enableRes.status, 200);

    // 1. Plugin endpoint clamps minPriority (1..4) and maxItems (1..50)
    const res1 = await fetch(`${base}/api/plugins/todoist/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Todoist 工程项目",
        mode: "project",
        projectId: "2203306141",
        minPriority: 9,
        maxItems: 200,
      }),
    });
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "todoist");
    assert.equal(body1.source.config.mode, "project");
    assert.equal(body1.source.config.projectId, "2203306141");
    assert.equal(body1.source.config.minPriority, 4, "minPriority must clamp to max 4");
    assert.equal(body1.source.config.maxItems, 50, "maxItems must clamp to max 50");

    // 2. Generic /api/sources endpoint
    const res2 = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "todoist",
        name: "Todoist 逾期告警",
        mode: "overdue",
        label: "urgent",
      }),
    });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "todoist");
    assert.equal(body2.source.config.mode, "overdue");
    assert.equal(body2.source.config.label, "urgent");

    // 3. Invalid mode rejected with 400
    const resBad = await fetch(`${base}/api/plugins/todoist/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "无效模式",
        mode: "archived_forever",
      }),
    });
    assert.equal(resBad.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
