import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  clearWecomTokenCache,
  fetchWecomAppSourceItems,
  fetchWecomSchedules,
  getWecomAccessToken,
  mapWecomError,
  normalizeWecomSchedules,
  sendWecomAppMessage,
  sendWecomRobotMessage,
  testWecomAppConnection,
  wecomAppPlugin,
} from "../server/plugins/builtin/wecom-app.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-wecom-"));
  return { store: new Store(dir), dir };
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("wecom_app plugin: mapWecomError and normalizeWecomSchedules filter, sort, and deduplicate", () => {
  assert.match(mapWecomError(40001, "invalid credential"), /corpSecret 无效/);
  assert.match(mapWecomError(60020, "not allow"), /可信 IP/);
  assert.match(mapWecomError(93000, "invalid webhook"), /机器人/);

  const now = new Date("2026-12-01T10:00:00Z");
  const nowSec = Math.floor(now.getTime() / 1000);
  const list = normalizeWecomSchedules(
    {
      schedule_list: [
        { schedule_id: "s-past", summary: "已结束周会", start_time: nowSec - 7200, end_time: nowSec - 3600 },
        { schedule_id: "s-2", summary: "架构评审", location: "3F-A", organizer: "alice", start_time: nowSec + 7200, end_time: nowSec + 10800 },
        { schedule_id: "s-1", summary: "产品评审", location: "2F-B", organizer: "bob", start_time: nowSec + 1800, end_time: nowSec + 3600 },
        { schedule_id: "s-1", summary: "重复日程", start_time: nowSec + 1800, end_time: nowSec + 3600 },
      ],
    },
    { upcomingOnly: true, query: "评审", now, calId: "cal-1" },
  );
  assert.equal(list.length, 2);
  assert.equal(list[0].scheduleId, "s-1");
  assert.equal(list[1].scheduleId, "s-2");
});

test("wecom_app plugin: token caching, 503/429 retry, secret redaction, errcode errors, and SSRF guard", async () => {
  clearWecomTokenCache();
  let calls = 0;
  const mockFetch = (async () => {
    calls += 1;
    if (calls === 1) return new Response("unavailable", { status: 503 });
    if (calls === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
    return jsonResp({ errcode: 0, errmsg: "ok", access_token: "wecom_tok_1", expires_in: 7200 });
  }) as typeof fetch;

  const t1 = await getWecomAccessToken({
    corpId: "ww123",
    corpSecret: "top_secret_wecom",
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: mockFetch,
  });
  assert.equal(t1, "wecom_tok_1");
  assert.equal(calls, 3);

  // Cache hit
  const t2 = await getWecomAccessToken({
    corpId: "ww123",
    corpSecret: "top_secret_wecom",
    skipPublicUrlCheck: true,
    fetchImpl: mockFetch,
  });
  assert.equal(t2, "wecom_tok_1");
  assert.equal(calls, 3);

  // Secret must be redacted from error messages
  clearWecomTokenCache();
  await assert.rejects(
    () =>
      getWecomAccessToken({
        corpId: "ww123",
        corpSecret: "super_secret_xyz",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("bad super_secret_xyz", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && !err.message.includes("super_secret_xyz"),
  );

  // Non-JSON error
  await assert.rejects(
    () =>
      getWecomAccessToken({
        corpId: "ww123",
        corpSecret: "sec",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>err</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF loopback guard
  await assert.rejects(
    () => getWecomAccessToken({ corpId: "ww123", corpSecret: "sec", apiBaseUrl: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
  await assert.rejects(
    () => sendWecomRobotMessage({ webhookUrl: "http://127.0.0.1:9999/hook", content: "hi" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("wecom_app plugin: fetchWecomAppSourceItems, sendWecomAppMessage, sendWecomRobotMessage, and testWecomAppConnection", async () => {
  clearWecomTokenCache();
  const now = new Date("2026-12-01T10:00:00Z");
  const startSec = Math.floor(now.getTime() / 1000) + 3600;
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/cgi-bin/gettoken")) {
      return jsonResp({ errcode: 0, access_token: "tok_ok", expires_in: 7200 });
    }
    if (url.includes("/cgi-bin/oa/schedule/get_by_calendar")) {
      return jsonResp({
        errcode: 0,
        schedule_list: [{ schedule_id: "sch-9", summary: "项目复盘", start_time: startSec, end_time: startSec + 1800 }],
      });
    }
    if (url.includes("/cgi-bin/message/send")) {
      return jsonResp({ errcode: 0, errmsg: "ok", msgid: "msg-77" });
    }
    return jsonResp({ errcode: 0, errmsg: "ok" });
  }) as typeof fetch;

  const items = await fetchWecomAppSourceItems(
    { config: { calId: "cal-1", maxItems: 10 } },
    { corpId: "ww_ok", corpSecret: "sec_ok" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, `wecom:sched:sch-9:${startSec}`);

  const sent = await sendWecomAppMessage(
    { content: "周报已生成", agentId: 1000002, msgType: "markdown" },
    { corpId: "ww_ok", corpSecret: "sec_ok", fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(sent.msgid, "msg-77");

  const robot = await sendWecomRobotMessage(
    { webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k1", content: "告警测试" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(robot.ok, true);

  const { store, dir } = tempStore();
  try {
    const okApp = await testWecomAppConnection(
      { config: { corpId: "ww_ok", corpSecret: "sec_ok" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okApp.ok, true);

    const okRobot = await testWecomAppConnection(
      { config: { robotWebhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k1" }, store },
      { skipPublicUrlCheck: true },
    );
    assert.equal(okRobot.ok, true);

    const missing = await testWecomAppConnection({ config: {}, store }, { skipPublicUrlCheck: true });
    assert.equal(missing.ok, false);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("wecom_app plugin: secret masking, tool validation, and hot-toggle gating", async () => {
  const { store, dir } = tempStore();
  try {
    const plugins = new PluginService(store, [wecomAppPlugin]);
    assert.equal(plugins.view("wecom_app")?.enabled, false);
    plugins.update("wecom_app", { enabled: true, config: { corpId: "ww1", corpSecret: "hidden_sec" } });
    const secField = plugins.view("wecom_app")?.fields.find((f) => f.key === "corpSecret");
    assert.equal(secField?.hasValue, true);
    assert.equal(secField?.value, undefined);

    const ctx = { store, pluginId: "wecom_app", config: plugins.config("wecom_app") };
    const badSend = await wecomAppPlugin.tools.find((t) => t.name === "wecom_send_message")!.execute!(ctx, { content: " " });
    assert.equal(badSend.isError, true);
    const badSched = await wecomAppPlugin.tools.find((t) => t.name === "wecom_schedules")!.execute!(ctx, {});
    assert.equal(badSched.isError, true);
    const badRobot = await wecomAppPlugin.tools.find((t) => t.name === "wecom_robot_send")!.execute!(ctx, { content: "hi" });
    assert.equal(badRobot.isError, true);

    // Hot-disable blocks fetchSource
    const src = store.addSource({ name: "企微日程", type: "wecom_app", config: { calId: "cal-1" } });
    plugins.update("wecom_app", { enabled: false });
    await assert.rejects(() => plugins.fetchSource(src), /停用|禁用/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
