import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  clearDingtalkTokenCache,
  createDingtalkTodo,
  dingtalkAppPlugin,
  dingtalkTodoToSourceItem,
  fetchDingtalkAppSourceItems,
  fetchDingtalkTodos,
  formatDingtalkPriority,
  getDingtalkAccessToken,
  normalizeDingtalkPriority,
  normalizeDingtalkTodos,
  parseDingtalkUnionId,
  sendDingtalkRobotMessage,
  signDingtalkRobotUrl,
  testDingtalkAppConnection,
} from "../server/plugins/builtin/dingtalk-app.js";

function tempStore(prefix = "heron-dingtalk-"): { store: Store; dir: string } {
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

test("dingtalk_app plugin: unionId validation, priority helpers, and HMAC-SHA256 robot webhook signing", () => {
  assert.equal(parseDingtalkUnionId("union_123.abc-XYZ"), "union_123.abc-XYZ");
  assert.equal(parseDingtalkUnionId("  u01  "), "u01");
  assert.equal(parseDingtalkUnionId(""), undefined);
  assert.equal(parseDingtalkUnionId("../escape"), undefined);
  assert.equal(parseDingtalkUnionId("bad union"), undefined);
  assert.equal(parseDingtalkUnionId("a/b"), undefined);
  assert.equal(parseDingtalkUnionId("a".repeat(129)), undefined);

  assert.equal(normalizeDingtalkPriority(40), 40);
  assert.equal(normalizeDingtalkPriority(55), 40);
  assert.equal(normalizeDingtalkPriority(30), 30);
  assert.equal(normalizeDingtalkPriority(25), 20);
  assert.equal(normalizeDingtalkPriority(undefined), 20);
  assert.equal(normalizeDingtalkPriority(5), 10);

  assert.equal(formatDingtalkPriority(40), "紧急");
  assert.equal(formatDingtalkPriority(30), "较高");
  assert.equal(formatDingtalkPriority(20), "普通");
  assert.equal(formatDingtalkPriority(10), "较低");

  const ts = 1_764_580_000_000;
  const secret = "SEC_test_secret_key";
  const expectedSig = encodeURIComponent(
    crypto.createHmac("sha256", secret).update(`${ts}\n${secret}`, "utf8").digest("base64"),
  );

  const signedWithQuery = signDingtalkRobotUrl(
    "https://oapi.dingtalk.com/robot/send?access_token=abc123",
    secret,
    ts,
  );
  assert.equal(
    signedWithQuery,
    `https://oapi.dingtalk.com/robot/send?access_token=abc123&timestamp=${ts}&sign=${expectedSig}`,
  );

  const signedNoQuery = signDingtalkRobotUrl("https://oapi.dingtalk.com/robot/send", secret, ts);
  assert.equal(signedNoQuery, `https://oapi.dingtalk.com/robot/send?timestamp=${ts}&sign=${expectedSig}`);

  assert.equal(
    signDingtalkRobotUrl("https://oapi.dingtalk.com/robot/send?access_token=abc", "", ts),
    "https://oapi.dingtalk.com/robot/send?access_token=abc",
  );

  assert.throws(() => signDingtalkRobotUrl("ftp://oapi.dingtalk.com/robot/send", secret, ts), PluginHttpError);
});

test("dingtalk_app plugin: todo normalization, filtering, sorting, safe URL fallback, and dedupe keys", () => {
  const raw = {
    todoCards: [
      {
        taskId: "t-low",
        subject: "整理周报",
        description: "汇总本周进展",
        isDone: false,
        priority: 20,
        dueTime: 1_764_700_000, // epoch seconds -> auto-converted to ms
        modifiedTime: 1_764_600_000_000,
        detailUrl: { pcUrl: "javascript:alert(1)" },
      },
      {
        taskId: "t-urgent",
        subject: "生产发版审批",
        description: "v2.4 release",
        isDone: false,
        priority: 40,
        dueTime: "2026-12-02T10:00:00Z",
        modifiedTime: 1_764_610_000_000,
        detailUrl: { pcUrl: "https://todo.dingtalk.com/task/t-urgent" },
      },
      {
        taskId: "t-urgent",
        subject: "重复任务应去重",
        isDone: false,
        priority: 40,
      },
      {
        taskId: "t-done",
        subject: "已完成任务",
        isDone: true,
        priority: 40,
        modifiedTime: 1_764_620_000_000,
      },
      {
        taskId: "",
        subject: "缺少ID应忽略",
      },
    ],
  };

  const undone = normalizeDingtalkTodos(raw);
  assert.equal(undone.length, 2);
  assert.equal(undone[0].id, "t-urgent", "higher priority sorts first");
  assert.equal(undone[0].url, "https://todo.dingtalk.com/task/t-urgent");
  assert.equal(undone[0].dueTimeMs, Date.parse("2026-12-02T10:00:00Z"));
  assert.equal(undone[1].id, "t-low");
  assert.equal(undone[1].dueTimeMs, 1_764_700_000_000, "epoch seconds normalized to ms");
  assert.equal(undone[1].url, "https://todo.dingtalk.com/task/t-low", "unsafe URL falls back safely");

  const withDone = normalizeDingtalkTodos(raw, { onlyUndone: false, minPriority: 30 });
  assert.equal(withDone.length, 2);
  assert.ok(withDone.some((t) => t.id === "t-done"));

  const queried = normalizeDingtalkTodos(raw, { query: "release" });
  assert.equal(queried.length, 1);
  assert.equal(queried[0].id, "t-urgent");

  const item1 = dingtalkTodoToSourceItem(undone[0]);
  assert.equal(item1.externalId, "dingtalk:todo:t-urgent:1764610000000");
  assert.equal(item1.title, "[钉钉待办 · 紧急] 生产发版审批");
  assert.equal(item1.publishedAt, new Date(1_764_610_000_000).toISOString());

  const itemUpdated = dingtalkTodoToSourceItem({ ...undone[0], modifiedTimeMs: 1_764_610_099_000 });
  assert.notEqual(item1.externalId, itemUpdated.externalId, "modifiedTimeMs change updates dedupe key");
});

test("dingtalk_app plugin: OAuth2 token caching, 503/429 retry, HTTP/non-JSON/business errors, and SSRF rejection", async () => {
  clearDingtalkTokenCache();
  try {
    await assert.rejects(
      () => getDingtalkAccessToken({ appKey: "only-key", skipPublicUrlCheck: true }),
      (err: unknown) => err instanceof PluginHttpError && /appKey \/ appSecret/.test(err.message),
    );

    let tokenCalls = 0;
    const t0 = new Date("2026-12-01T00:00:00Z");
    const mockTokenFetch = (async () => {
      tokenCalls += 1;
      if (tokenCalls === 1) return new Response("unavailable", { status: 503 });
      if (tokenCalls === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ accessToken: `tok_${tokenCalls}`, expireIn: 300 });
    }) as typeof fetch;

    const first = await getDingtalkAccessToken({
      appKey: "ak_1",
      appSecret: "as_1",
      now: t0,
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: mockTokenFetch,
    });
    assert.equal(first, "tok_3");
    assert.equal(tokenCalls, 3);

    // Cached within (expireIn - 60s) window -> no additional HTTP request
    const cached = await getDingtalkAccessToken({
      appKey: "ak_1",
      appSecret: "as_1",
      now: new Date(t0.getTime() + 120_000),
      skipPublicUrlCheck: true,
      fetchImpl: (async () => {
        throw new Error("should have returned cached token");
      }) as typeof fetch,
    });
    assert.equal(cached, "tok_3");

    // Past expiry buffer (t0 + 250s > t0 + 300s - 60s) -> refreshes token
    const refreshed = await getDingtalkAccessToken({
      appKey: "ak_1",
      appSecret: "as_1",
      now: new Date(t0.getTime() + 250_000),
      skipPublicUrlCheck: true,
      fetchImpl: mockTokenFetch,
    });
    assert.equal(refreshed, "tok_4");
    assert.equal(tokenCalls, 4);

    // HTTP 401/403/404 errors
    for (const status of [401, 403, 404]) {
      clearDingtalkTokenCache();
      await assert.rejects(
        () =>
          getDingtalkAccessToken({
            appKey: "ak_err",
            appSecret: "as_err",
            skipPublicUrlCheck: true,
            fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
          }),
        (err: unknown) => err instanceof PluginHttpError && err.status === status,
      );
    }

    // Non-JSON response
    clearDingtalkTokenCache();
    await assert.rejects(
      () =>
        getDingtalkAccessToken({
          appKey: "ak_err",
          appSecret: "as_err",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("<html>bad</html>", { status: 200 })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
    );

    // Business error: missing accessToken
    clearDingtalkTokenCache();
    await assert.rejects(
      () =>
        getDingtalkAccessToken({
          appKey: "ak_err",
          appSecret: "as_err",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => jsonResp({ code: "InvalidClient", message: "bad secret" })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && /bad secret/.test(err.message),
    );

    // Business error on todo query
    clearDingtalkTokenCache();
    await assert.rejects(
      () =>
        fetchDingtalkTodos(
          { unionId: "u_alice" },
          {
            appKey: "ak_biz",
            appSecret: "as_biz",
            skipPublicUrlCheck: true,
            fetchImpl: (async (input: RequestInfo | URL) => {
              if (String(input).includes("/oauth2/accessToken")) {
                return jsonResp({ accessToken: "tok_ok", expireIn: 7200 });
              }
              return jsonResp({ code: "Forbidden.AccessDenied", message: "missing todo scope" });
            }) as typeof fetch,
          },
        ),
      (err: unknown) => err instanceof PluginHttpError && /Forbidden\.AccessDenied/.test(err.message),
    );

    // Business error on robot webhook (errcode !== 0)
    await assert.rejects(
      () =>
        sendDingtalkRobotMessage(
          { webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=t", text: "hi" },
          {
            skipPublicUrlCheck: true,
            fetchImpl: (async () => jsonResp({ errcode: 310000, errmsg: "sign not match" })) as typeof fetch,
          },
        ),
      (err: unknown) => err instanceof PluginHttpError && /310000/.test(err.message),
    );

    // SSRF loopback rejection on OAuth2 API base and robot webhook URL
    clearDingtalkTokenCache();
    await assert.rejects(
      () =>
        getDingtalkAccessToken({
          appKey: "ak",
          appSecret: "as",
          apiBaseUrl: "http://127.0.0.1:9999",
          fetchImpl: (async () => {
            throw new Error("fetch must not execute for loopback URL");
          }) as typeof fetch,
        }),
      /私网|内网|本地|回环|private|loopback/i,
    );
    await assert.rejects(
      () =>
        sendDingtalkRobotMessage(
          { webhookUrl: "http://127.0.0.1:9999/robot/send?access_token=x", text: "hi" },
          {
            fetchImpl: (async () => {
              throw new Error("fetch must not execute for loopback robot URL");
            }) as typeof fetch,
          },
        ),
      /私网|内网|本地|回环|private|loopback/i,
    );
  } finally {
    clearDingtalkTokenCache();
  }
});

test("dingtalk_app plugin: fetchDingtalkAppSourceItems, createDingtalkTodo, sendDingtalkRobotMessage, and testDingtalkAppConnection", async () => {
  clearDingtalkTokenCache();
  let robotReqUrl = "";
  let robotReqBody = "";

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    if (url.includes("/v1.0/oauth2/accessToken")) {
      return jsonResp({ accessToken: "dt_tok_live", expireIn: 7200 });
    }
    if (url.includes("/org/tasks/query")) {
      assert.equal(hdrs["x-acs-dingtalk-access-token"], "dt_tok_live");
      return jsonResp({
        todoCards: [
          {
            taskId: "task-900",
            subject: "复核季度预算",
            description: "周五前确认",
            isDone: false,
            priority: 30,
            modifiedTime: 1_764_610_000_000,
          },
        ],
      });
    }
    if (url.endsWith("/tasks")) {
      assert.equal(hdrs["x-acs-dingtalk-access-token"], "dt_tok_live");
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResp({
        id: "created-77",
        subject: parsed.subject,
        description: parsed.description,
        priority: parsed.priority,
        dueTime: parsed.dueTime,
        isDone: false,
      });
    }
    if (url.includes("/robot/send")) {
      robotReqUrl = url;
      robotReqBody = String(init?.body ?? "");
      return jsonResp({ errcode: 0, errmsg: "ok" });
    }
    return jsonResp({});
  }) as typeof fetch;

  const opts = { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: new Date(1_764_610_000_000) };

  const { store, dir } = tempStore();
  const prevSecret = process.env.DINGTALK_APP_SECRET;
  delete process.env.DINGTALK_APP_SECRET;
  try {
    await assert.rejects(
      () => fetchDingtalkAppSourceItems({ config: {} }, { appKey: "ak", appSecret: "as" }, opts),
      (err: unknown) => err instanceof PluginHttpError && /unionId/.test(err.message),
    );

    const items = await fetchDingtalkAppSourceItems(
      { config: { onlyUndone: true, maxItems: 10 } },
      { appKey: "ak", appSecret: "as", unionId: "u_owner" },
      opts,
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].externalId, "dingtalk:todo:task-900:1764610000000");
    assert.match(items[0].title, /复核季度预算/);

    const created = await createDingtalkTodo(
      {
        unionId: "u_owner",
        subject: "准备架构评审",
        description: "带上压测报告",
        dueTime: "2026-12-03T12:00:00Z",
        priority: 40,
      },
      { ...opts, appKey: "ak", appSecret: "as" },
    );
    assert.equal(created.id, "created-77");
    assert.equal(created.priority, 40);
    assert.equal(created.url, "https://todo.dingtalk.com/task/created-77");

    await assert.rejects(
      () =>
        createDingtalkTodo(
          { unionId: "u_owner", subject: "Bad due", dueTime: "not-a-timestamp" },
          { ...opts, appKey: "ak", appSecret: "as" },
        ),
      (err: unknown) => err instanceof PluginHttpError && /截止时间/.test(err.message),
    );

    const sent = await sendDingtalkRobotMessage(
      {
        webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=abc",
        secret: "SEC_123",
        msgType: "markdown",
        title: "每日简报",
        text: "### 重点事项\n- 发版完成",
        atAll: true,
      },
      opts,
    );
    assert.equal(sent.ok, true);
    assert.match(robotReqUrl, /&timestamp=1764610000000&sign=/);
    const sentPayload = JSON.parse(robotReqBody) as {
      msgtype: string;
      markdown: { title: string; text: string };
      at: { isAtAll: boolean };
    };
    assert.equal(sentPayload.msgtype, "markdown");
    assert.equal(sentPayload.markdown.title, "每日简报");
    assert.equal(sentPayload.at.isAtAll, true);

    // testDingtalkAppConnection: unconfigured, OAuth2, and robot-only (valid, invalid scheme, loopback SSRF)
    const unconfigured = await testDingtalkAppConnection({ config: {}, store }, opts);
    assert.equal(unconfigured.ok, false);

    const oauthOk = await testDingtalkAppConnection(
      { config: { appKey: "ak_123456", appSecret: "as_123", robotWebhookUrl: "https://oapi.dingtalk.com/robot/send" }, store },
      opts,
    );
    assert.equal(oauthOk.ok, true);
    assert.equal((oauthOk.detail as Record<string, unknown>)?.mode, "oauth2");
    assert.equal((oauthOk.detail as Record<string, unknown>)?.hasRobot, true);

    const robotOk = await testDingtalkAppConnection(
      { config: { robotWebhookUrl: "https://93.184.216.34/robot/send?access_token=ok" }, store },
    );
    assert.equal(robotOk.ok, true);
    assert.equal((robotOk.detail as Record<string, unknown>)?.mode, "robot_only");

    const robotBadScheme = await testDingtalkAppConnection({ config: { robotWebhookUrl: "ftp://example.com/hook" }, store });
    assert.equal(robotBadScheme.ok, false);

    const robotLoopback = await testDingtalkAppConnection({
      config: { robotWebhookUrl: "http://127.0.0.1:9999/robot/send" },
      store,
    });
    assert.equal(robotLoopback.ok, false);
    assert.match(robotLoopback.message, /私网|内网|本地|回环|private|loopback/i);
  } finally {
    clearDingtalkTokenCache();
    if (prevSecret !== undefined) process.env.DINGTALK_APP_SECRET = prevSecret;
    cleanup(store, dir);
  }
});

test("dingtalk_app plugin: secret masking (appSecret & robotSecret), hot-toggle gating, and all 3 tool execute paths", async () => {
  clearDingtalkTokenCache();
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [dingtalkAppPlugin]);
    assert.equal(plugins.view("dingtalk_app")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("dingtalk_todos", { store, pluginId: "dingtalk_app", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    const appSecret = "ding_super_secret_client_key_789";
    const robotSecret = "SEC_super_secret_robot_hmac_456";
    plugins.update("dingtalk_app", {
      enabled: true,
      config: {
        appKey: "ding_ak_tool_test",
        appSecret,
        unionId: "u_tool_tester",
        robotWebhookUrl: "https://93.184.216.34/robot/send?access_token=live",
        robotSecret,
        apiBaseUrl: "https://93.184.216.34",
      },
    });

    const view = plugins.view("dingtalk_app");
    assert.ok(view);
    const appSecretField = view.fields.find((f) => f.key === "appSecret");
    const robotSecretField = view.fields.find((f) => f.key === "robotSecret");
    assert.equal(appSecretField?.hasValue, true);
    assert.equal(appSecretField?.value, undefined);
    assert.equal(robotSecretField?.hasValue, true);
    assert.equal(robotSecretField?.value, undefined);
    const serialized = JSON.stringify(view);
    assert.equal(serialized.includes(appSecret), false);
    assert.equal(serialized.includes(robotSecret), false);
    assert.deepEqual(plugins.availableToolNames(), ["dingtalk_send", "dingtalk_todos", "dingtalk_create_todo"]);

    let capturedRobotUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1.0/oauth2/accessToken")) {
        return jsonResp({ accessToken: "dt_tool_tok", expireIn: 7200 });
      }
      if (url.includes("/org/tasks/query")) {
        return jsonResp({
          todoCards: [
            {
              taskId: "tool-task-1",
              subject: "检查告警规则",
              priority: 30,
              isDone: false,
              modifiedTime: 1_764_610_000_000,
            },
          ],
        });
      }
      if (url.endsWith("/tasks")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResp({
          id: "new-task-42",
          subject: body.subject,
          priority: body.priority,
          isDone: false,
        });
      }
      if (url.includes("/robot/send")) {
        capturedRobotUrl = url;
        return jsonResp({ errcode: 0, errmsg: "ok" });
      }
      return jsonResp({});
    }) as typeof fetch;

    const rSend = await plugins.executeTool(
      "dingtalk_send",
      { store, pluginId: "dingtalk_app", config: {} },
      { msgType: "markdown", title: "告警通知", text: "CPU 恢复正常", atAll: false },
    );
    assert.equal(rSend.isError, false);
    assert.match(rSend.content[0].text, /成功发送/);
    assert.match(capturedRobotUrl, /&timestamp=\d+&sign=/);

    const rTodos = await plugins.executeTool(
      "dingtalk_todos",
      { store, pluginId: "dingtalk_app", config: {} },
      { limit: 10 },
    );
    assert.equal(rTodos.isError, false);
    assert.match(rTodos.content[0].text, /检查告警规则/);

    const rCreate = await plugins.executeTool(
      "dingtalk_create_todo",
      { store, pluginId: "dingtalk_app", config: {} },
      { subject: "跟进客户反馈", priority: 40, dueTime: "2026-12-04T09:00:00Z" },
    );
    assert.equal(rCreate.isError, false);
    assert.match(rCreate.content[0].text, /跟进客户反馈/);
    assert.match(rCreate.content[0].text, /new-task-42/);

    const rBadCreate = await plugins.executeTool(
      "dingtalk_create_todo",
      { store, pluginId: "dingtalk_app", config: {} },
      { subject: "" },
    );
    assert.equal(rBadCreate.isError, true);

    plugins.update("dingtalk_app", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "dingtalk_send",
      { store, pluginId: "dingtalk_app", config: {} },
      { text: "should be blocked" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    clearDingtalkTokenCache();
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
