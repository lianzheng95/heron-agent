import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { buildUserApp } from "../server/user-app.js";
import { errorHandler, notFound, originGuard, requestContext } from "../server/http.js";
import { createMemoryNotifier } from "../server/outbox.js";
import {
  PluginHttpError,
  fetchWithSafeRedirects,
  isValidIsoDate,
  localDayString,
  pluginRequestText,
  readBoundedResponseText,
  safeIsoFromMs,
  safeIsoFromSec,
} from "../server/plugins/http-kit.js";
import { buildPluginSourceConfig } from "../server/plugins/source-config.js";
import { FORBIDDEN_WORKER_ENV, workerEnv } from "../server/worker-env.js";
import { appendProfileEntry, readProfile, replaceProfileSection, type ProfileDimension } from "../server/memory.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r5-"));
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false, demoRunMs: 0 });
  return { store, runtime, dir };
}

function cleanup(store: Store, runtime: Runtime, dir: string): void {
  runtime.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface TurnRecord {
  turn: number;
  user: string;
  tool?: string;
  output: string;
  isError: boolean;
}

function createConversationDriver(store: Store, runtime: Runtime, title: string) {
  const session = store.createChatSession(title);
  const ctx: ChatToolContext = {
    getState: () => store.state,
    save: () => store.saveConfig(),
    createMonitor: (input) =>
      store.addMonitor({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
        intentSource: "chat",
      }),
    updateMonitor: (id, patch) => store.updateMonitor(id, patch),
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: readProfile(store) }),
    updateProfile: (dimension, mode, content) =>
      mode === "replace"
        ? replaceProfileSection(store, dimension as ProfileDimension, content)
        : appendProfileEntry(store, dimension as ProfileDimension, content),
    buildDigest: () => "digest",
    getTask: (id) => store.getTask(id),
  };
  const tools = new Map(chatTools(ctx).map((t) => [t.name, t]));
  const turns: TurnRecord[] = [];

  async function say(userText: string, toolName?: string, args?: Record<string, unknown>): Promise<TurnRecord> {
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "user", text: userText, createdAt: nowIso() });
    let output = "已记录";
    let isError = false;
    if (toolName) {
      const t = tools.get(toolName);
      assert.ok(t, `tool ${toolName} must exist`);
      const res = (await t.execute(uid("tc"), args ?? {})) as {
        content: Array<{ type: string; text: string }>;
        details?: { isError?: boolean };
        isError?: boolean;
      };
      output = res.content.map((c) => c.text).join("\n");
      isError = Boolean(res.isError || res.details?.isError);
    }
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text: output, createdAt: nowIso() });
    const record: TurnRecord = { turn: turns.length + 1, user: userText, tool: toolName, output, isError };
    turns.push(record);
    return record;
  }

  return { session, turns, say };
}

async function startServer(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// R5-S01: HTTP security middleware — headers, originGuard CSRF, notFound & errorHandler
// ============================================================================
test("R5-S01 (10+ turns): HTTP security headers, originGuard CSRF, notFound & errorHandler status mapping", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1kb" }));
  app.use(requestContext);
  app.use(originGuard);
  app.get("/api/ping", (_req, res) => res.json({ ok: true }));
  app.post("/api/write", (req, res) => res.json({ ok: true, echo: req.body }));
  app.get("/api/boom", () => {
    throw new Error("internal boom");
  });
  app.use(notFound);
  app.use(errorHandler);
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "HTTP 安全中间件与错误处理");

    const t1 = await driver.say("GET 请求返回基线安全头与 x-request-id（R5 修复）");
    const r1 = await fetch(`${srv.baseUrl}/api/ping`);
    assert.equal(r1.status, 200);
    assert.ok(r1.headers.get("x-request-id"));
    assert.equal(r1.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r1.headers.get("x-frame-options"), "DENY");
    assert.equal(r1.headers.get("referrer-policy"), "no-referrer");

    const t2 = await driver.say("本机 localhost Origin 的 POST 写请求放行");
    const r2 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:5173" },
      body: JSON.stringify({ a: 1 }),
    });
    assert.equal(r2.status, 200);

    const t3 = await driver.say("本机 127.0.0.1 与 [::1] Origin 的写请求放行");
    const r3 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:8787" },
      body: JSON.stringify({ b: 2 }),
    });
    assert.equal(r3.status, 200);

    const t4 = await driver.say("第三方网站 Origin 的 POST 写请求被 CSRF 门禁拒绝（403）");
    const r4 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example.com" },
      body: JSON.stringify({ hack: true }),
    });
    assert.equal(r4.status, 403);
    assert.equal(((await r4.json()) as { code: string }).code, "bad_origin");

    const t5 = await driver.say("畸形 Origin（如 null）被拒绝（403）");
    const r5 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "null" },
      body: JSON.stringify({}),
    });
    assert.equal(r5.status, 403);

    const t6 = await driver.say("非 HTTP 协议 Origin（file://）被拒绝（403）");
    const r6 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "file://localhost" },
      body: JSON.stringify({}),
    });
    assert.equal(r6.status, 403);

    const t7 = await driver.say("非 JSON 格式请求体返回 400 bad_request 而不暴露堆栈");
    const r7 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-valid-json",
    });
    assert.equal(r7.status, 400);
    assert.equal(((await r7.json()) as { code: string }).code, "bad_request");

    const t8 = await driver.say("超出体积限制请求体返回 413 payload_too_large");
    const r8 = await fetch(`${srv.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ big: "x".repeat(4096) }),
    });
    assert.equal(r8.status, 413);
    assert.equal(((await r8.json()) as { code: string }).code, "payload_too_large");

    const t9 = await driver.say("未注册路由返回结构化 404 not_found");
    const r9 = await fetch(`${srv.baseUrl}/api/does-not-exist`);
    assert.equal(r9.status, 404);
    assert.equal(((await r9.json()) as { code: string }).code, "not_found");

    const t10 = await driver.say("未捕获异常返回 500 internal 且隐藏内部错误信息");
    const r10 = await fetch(`${srv.baseUrl}/api/boom`);
    assert.equal(r10.status, 500);
    const body10 = (await r10.json()) as { code: string; error: string };
    assert.equal(body10.code, "internal");
    assert.ok(!body10.error.includes("internal boom"));
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S02: http-kit fetchWithSafeRedirects — cross-origin header strip, POST->GET cleanup & bounded reads
// ============================================================================
test("R5-S02 (10+ turns): fetchWithSafeRedirects credential stripping, POST->GET cleanup & bounded reads", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "安全重定向与有界响应读取");

    const seenCalls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: unknown }> = [];
    const mockRedirectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenCalls.push({ url, method: init?.method, headers: { ...headers }, body: init?.body });
      if (url === "https://origin-a.example.com/submit") {
        return new Response(null, { status: 303, headers: { location: "https://origin-b.example.com/result" } });
      }
      return new Response("final-ok", { status: 200 });
    }) as typeof fetch;

    const t1 = await driver.say("跨源 303 重定向剥离 Authorization/x-subscription-token/proxy-authorization 并降级 POST→GET（R5 修复）");
    const res = await fetchWithSafeRedirects("https://origin-a.example.com/submit", {
      method: "POST",
      headers: {
        authorization: "Bearer secret_1",
        "x-subscription-token": "brave_secret",
        "proxy-authorization": "Basic xyz",
        "content-type": "application/json",
        "content-length": "12",
        "x-trace": "keep-me",
      },
      body: '{"ok":true}',
      timeoutMs: 5_000,
      providerLabel: "Test",
      fetchImpl: mockRedirectFetch,
      skipPublicUrlCheck: true,
    });
    assert.equal(res.finalUrl, "https://origin-b.example.com/result");
    assert.equal(seenCalls.length, 2);

    const t2 = await driver.say("验证第二跳敏感凭据头已全部剥离");
    const hop2 = seenCalls[1];
    assert.equal(hop2.headers?.authorization, undefined);
    assert.equal(hop2.headers?.["x-subscription-token"], undefined);
    assert.equal(hop2.headers?.["proxy-authorization"], undefined);
    assert.equal(hop2.headers?.["x-trace"], "keep-me");

    const t3 = await driver.say("验证 POST→GET 降级后 content-type/content-length 与 body 均已清空");
    assert.equal(hop2.method, "GET");
    assert.equal(hop2.body, undefined);
    assert.equal(hop2.headers?.["content-type"], undefined);
    assert.equal(hop2.headers?.["content-length"], undefined);

    const t4 = await driver.say("同源重定向保留 authorization 凭据");
    seenCalls.length = 0;
    const sameOriginFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenCalls.push({ url, method: init?.method, headers: { ...((init?.headers ?? {}) as Record<string, string>) } });
      if (url.endsWith("/old")) return new Response(null, { status: 301, headers: { location: "/new" } });
      return new Response("same-ok", { status: 200 });
    }) as typeof fetch;
    await fetchWithSafeRedirects("https://origin-a.example.com/old", {
      headers: { authorization: "Bearer keep_same_origin" },
      timeoutMs: 5_000,
      providerLabel: "Test",
      fetchImpl: sameOriginFetch,
      skipPublicUrlCheck: true,
    });
    assert.equal(seenCalls[1].headers?.authorization, "Bearer keep_same_origin");

    const t5 = await driver.say("超过 maxRedirects 限制时抛明确中文错误");
    const loopFetch = (async () => new Response(null, { status: 302, headers: { location: "https://loop.example.com/next" } })) as typeof fetch;
    await assert.rejects(
      () =>
        fetchWithSafeRedirects("https://loop.example.com/start", {
          timeoutMs: 5_000,
          maxRedirects: 2,
          providerLabel: "Loop",
          fetchImpl: loopFetch,
          skipPublicUrlCheck: true,
        }),
      /重定向次数过多/,
    );

    const t6 = await driver.say("重定向响应缺少 Location 头时明确报错");
    const noLocFetch = (async () => new Response(null, { status: 302 })) as typeof fetch;
    await assert.rejects(
      () =>
        fetchWithSafeRedirects("https://example.com/noloc", {
          timeoutMs: 5_000,
          providerLabel: "NoLoc",
          fetchImpl: noLocFetch,
          skipPublicUrlCheck: true,
        }),
      /缺少 Location/,
    );

    const t7 = await driver.say("maxRedirects=0 时直接返回 3xx 响应不跟随");
    const noFollow = await fetchWithSafeRedirects("https://example.com/r", {
      timeoutMs: 5_000,
      maxRedirects: 0,
      providerLabel: "NoFollow",
      fetchImpl: loopFetch,
      skipPublicUrlCheck: true,
    });
    assert.equal(noFollow.response.status, 302);

    const t8 = await driver.say("readBoundedResponseText 正常读取小于上限的流式响应");
    const small = await readBoundedResponseText(new Response("hello heron"), 1024);
    assert.equal(small.text, "hello heron");
    assert.equal(small.truncated, false);

    const t9 = await driver.say("readBoundedResponseText 超过上限时安全截断并标记 truncated=true");
    const big = await readBoundedResponseText(new Response("Z".repeat(2000)), 512);
    assert.equal(big.truncated, true);
    assert.equal(Buffer.byteLength(big.text, "utf8"), 512);

    const t10 = await driver.say("重定向目标指向 127.0.0.1 时 SSRF 检查拦截");
    const ssrfRedirect = (async () =>
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8787/api/health" } })) as typeof fetch;
    await assert.rejects(
      () =>
        fetchWithSafeRedirects("https://public.example.com/redir", {
          timeoutMs: 5_000,
          providerLabel: "SSRF",
          fetchImpl: ssrfRedirect,
          skipPublicUrlCheck: false,
        }),
      /拒绝访问/,
    );
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S03: http-kit pluginRequestText retries, auth errors & date/epoch helpers
// ============================================================================
test("R5-S03 (10+ turns): pluginRequestText retry/backoff, 401/403/429 errors & date helpers", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "插件网络重试与日期工具");

    let attempts = 0;
    const sleeps: number[] = [];
    const flaky503 = (async () => {
      attempts += 1;
      if (attempts < 3) return new Response("unavailable", { status: 503 });
      return new Response("recovered-payload", { status: 200 });
    }) as typeof fetch;

    const t1 = await driver.say("503 瞬态故障按指数退避重试 2 次后成功恢复");
    const ok503 = await pluginRequestText("https://api.example.com/data", {
      providerLabel: "Flaky",
      maxRetries: 2,
      fetchImpl: flaky503,
      sleepImpl: async (ms) => { sleeps.push(ms); },
      skipPublicUrlCheck: true,
    });
    assert.equal(ok503.text, "recovered-payload");
    assert.deepEqual(sleeps, [300, 600]);

    const t2 = await driver.say("429 限流遵守 Retry-After 后重试成功");
    let count429 = 0;
    const sleeps429: number[] = [];
    const ok429 = await pluginRequestText("https://api.example.com/rate", {
      providerLabel: "Rate",
      maxRetries: 1,
      fetchImpl: (async () => {
        count429 += 1;
        return count429 === 1
          ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } })
          : new Response("ok-after-429", { status: 200 });
      }) as typeof fetch,
      sleepImpl: async (ms) => { sleeps429.push(ms); },
      skipPublicUrlCheck: true,
    });
    assert.equal(ok429.text, "ok-after-429");
    assert.deepEqual(sleeps429, [2000]);

    const t3 = await driver.say("持续 429 超过重试上限抛出明确限流错误");
    await assert.rejects(
      () =>
        pluginRequestText("https://api.example.com/rate", {
          providerLabel: "Rate",
          maxRetries: 0,
          fetchImpl: (async () => new Response("rate", { status: 429 })) as typeof fetch,
          sleepImpl: async () => undefined,
          skipPublicUrlCheck: true,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === 429,
    );

    const t4 = await driver.say("401 返回凭据无效提示且不浪费重试");
    let count401 = 0;
    await assert.rejects(
      () =>
        pluginRequestText("https://api.example.com/auth", {
          providerLabel: "Auth",
          maxRetries: 2,
          fetchImpl: (async () => { count401 += 1; return new Response("bad key", { status: 401 }); }) as typeof fetch,
          sleepImpl: async () => undefined,
          skipPublicUrlCheck: true,
        }),
      /凭据无效/,
    );
    assert.equal(count401, 1);

    const t5 = await driver.say("403 返回拒绝访问提示");
    await assert.rejects(
      () =>
        pluginRequestText("https://api.example.com/forbid", {
          providerLabel: "Forbid",
          maxRetries: 0,
          fetchImpl: (async () => new Response("forbidden", { status: 403 })) as typeof fetch,
          skipPublicUrlCheck: true,
        }),
      /拒绝访问/,
    );

    const t6 = await driver.say("验证 isValidIsoDate 识别闰年与拦截非法滚动日期");
    assert.equal(isValidIsoDate("2024-02-29"), true);
    assert.equal(isValidIsoDate("2026-02-29"), false);
    assert.equal(isValidIsoDate("2026-02-31"), false);
    assert.equal(isValidIsoDate("2026-12-03"), true);

    const t7 = await driver.say("验证 safeIsoFromMs 防范超范围 epoch 抛出 RangeError");
    assert.equal(safeIsoFromMs(undefined), undefined);
    assert.equal(safeIsoFromMs(-100), undefined);
    assert.equal(safeIsoFromMs(1e20), undefined);
    assert.ok(safeIsoFromMs(1700000000000)?.startsWith("2023-"));

    const t8 = await driver.say("验证 safeIsoFromSec 正常转换与非法值返回 undefined");
    assert.ok(safeIsoFromSec(1700000000)?.startsWith("2023-"));
    assert.equal(safeIsoFromSec(Number.NaN), undefined);

    const t9 = await driver.say("验证 localDayString 对无效 Date 安全回退今天而不输出 NaN-NaN-NaN（R5 修复）");
    assert.match(localDayString(new Date("invalid")), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(localDayString(new Date(2026, 11, 3)), "2026-12-03");

    const t10 = await driver.say("验证通过 list_sources 确认无副作用", "list_sources");
    assert.equal(t10.isError, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S04: buildPluginSourceConfig validation — number/boolean/select/SSRF URL hardening
// ============================================================================
test("R5-S04 (10+ turns): buildPluginSourceConfig number-type guard, clamping, select & SSRF URL refusal", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "插件来源配置字段校验");
    const fields = [
      { key: "endpoint", label: "订阅地址", type: "url" as const, required: true },
      { key: "threshold", label: "阈值", type: "number" as const, min: 0.5, max: 100, default: 7.15 },
      { key: "alertOnly", label: "仅提醒", type: "boolean" as const, default: false },
      {
        key: "mode",
        label: "模式",
        type: "select" as const,
        default: "hot",
        options: [
          { value: "hot", label: "热门" },
          { value: "new", label: "最新" },
        ],
      },
    ];

    const t1 = await driver.say("合法小数阈值、公网 URL 与选项全部通过");
    const ok = buildPluginSourceConfig(fields, {
      endpoint: "https://api.example.com/v1",
      threshold: 7.25,
      alertOnly: "true",
      mode: "new",
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.config.threshold, 7.25);
      assert.equal(ok.config.alertOnly, true);
      assert.equal(ok.config.mode, "new");
    }

    const t2 = await driver.say("数字字段拒绝布尔值 true/false（R5 修复）");
    const badBoolNum = buildPluginSourceConfig(fields, { endpoint: "https://example.com", threshold: true });
    assert.equal(badBoolNum.ok, false);

    const t3 = await driver.say("数字字段拒绝数组与对象（R5 修复）");
    const badArrNum = buildPluginSourceConfig(fields, { endpoint: "https://example.com", threshold: [] });
    assert.equal(badArrNum.ok, false);

    const t4 = await driver.say("数字字段超界自动裁剪到 [min, max]");
    const clamped = buildPluginSourceConfig(fields, { endpoint: "https://example.com", threshold: 9999 });
    assert.equal(clamped.ok, true);
    if (clamped.ok) assert.equal(clamped.config.threshold, 100);

    const t5 = await driver.say("布尔字符串 'false'/'0'/'no' 正确转换为 false");
    for (const val of ["false", "0", "no", ""]) {
      const res = buildPluginSourceConfig(fields, { endpoint: "https://example.com", alertOnly: val });
      assert.equal(res.ok, true);
      if (res.ok) assert.equal(res.config.alertOnly, false);
    }

    const t6 = await driver.say("URL 字段拒绝内网回环 127.0.0.1 与 localhost（R5 修复）");
    assert.equal(buildPluginSourceConfig(fields, { endpoint: "http://127.0.0.1:8080/hook" }).ok, false);
    assert.equal(buildPluginSourceConfig(fields, { endpoint: "http://localhost/internal" }).ok, false);

    const t7 = await driver.say("URL 字段拒绝云元数据 169.254.169.254 与非 http 协议");
    assert.equal(buildPluginSourceConfig(fields, { endpoint: "http://169.254.169.254/latest/meta-data/" }).ok, false);
    assert.equal(buildPluginSourceConfig(fields, { endpoint: "file:///etc/passwd" }).ok, false);

    const t8 = await driver.say("select 字段拒绝不在枚举内的值");
    const badSel = buildPluginSourceConfig(fields, { endpoint: "https://example.com", mode: "rising" });
    assert.equal(badSel.ok, false);

    const t9 = await driver.say("缺少必填字段返回 missing_field");
    const missing = buildPluginSourceConfig(fields, {});
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, "missing_field");

    const t10 = await driver.say("省略可选字段时自动填入声明的默认值");
    const defaults = buildPluginSourceConfig(fields, { endpoint: "https://example.com" });
    assert.equal(defaults.ok, true);
    if (defaults.ok) {
      assert.equal(defaults.config.threshold, 7.15);
      assert.equal(defaults.config.alertOnly, false);
      assert.equal(defaults.config.mode, "hot");
    }
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S05: workerEnv secret isolation & Anthropic overrideKey auth-token scrubbing
// ============================================================================
test("R5-S05 (10+ turns): workerEnv strips unrelated secrets and prevents host auth token shadowing overrideKey", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Worker 环境变量最小权限隔离");
    const hostileHostEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      TZ: "Asia/Shanghai",
      DEEPSEEK_API_KEY: "ds-host-key",
      ANTHROPIC_API_KEY: "ant-host-key",
      ANTHROPIC_AUTH_TOKEN: "ant-host-auth-token",
      ANTHROPIC_OAUTH_TOKEN: "ant-host-oauth-token",
      GITHUB_TOKEN: "ghp_forbidden",
      ALWAYSON_ADMIN_TOKEN: "admin_forbidden",
      WEBHOOK_SECRET: "wh_forbidden",
      SLACK_SIGNING_SECRET: "slack_forbidden",
      FEISHU_ENCRYPT_KEY: "fs_forbidden",
    };

    const t1 = await driver.say("deepseek worker 只拿到 DEEPSEEK_API_KEY，不泄漏任何禁止环境变量");
    const dsEnv = workerEnv("deepseek", hostileHostEnv);
    assert.equal(dsEnv.DEEPSEEK_API_KEY, "ds-host-key");
    assert.equal(dsEnv.ANTHROPIC_API_KEY, undefined);
    for (const key of FORBIDDEN_WORKER_ENV) assert.equal(dsEnv[key], undefined);

    const t2 = await driver.say("deepseek worker 传入 overrideKey 覆盖宿主 DEEPSEEK_API_KEY");
    const dsOverride = workerEnv("deepseek", hostileHostEnv, "  ds-user-key  ");
    assert.equal(dsOverride.DEEPSEEK_API_KEY, "ds-user-key");

    const t3 = await driver.say("anthropic worker 无 overrideKey 时保留宿主 ANTHROPIC_AUTH_TOKEN");
    const antDefault = workerEnv("anthropic", hostileHostEnv);
    assert.equal(antDefault.ANTHROPIC_AUTH_TOKEN, "ant-host-auth-token");
    assert.equal(antDefault.DEEPSEEK_API_KEY, undefined);

    const t4 = await driver.say("anthropic worker 显式传入 overrideKey 时清除宿主 AUTH/OAUTH token（R5 修复）");
    const antOverride = workerEnv("anthropic", hostileHostEnv, "sk-ant-user-personal");
    assert.equal(antOverride.ANTHROPIC_API_KEY, "sk-ant-user-personal");
    assert.equal(antOverride.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(antOverride.ANTHROPIC_OAUTH_TOKEN, undefined);

    const t5 = await driver.say("确认 OS 基础变量 PATH 与 TZ 均正确传递");
    assert.equal(antOverride.PATH, "/usr/bin");
    assert.equal(antOverride.TZ, "Asia/Shanghai");

    const t6 = await driver.say("空字符串 overrideKey 不覆盖宿主密钥");
    const antBlank = workerEnv("anthropic", hostileHostEnv, "   ");
    assert.equal(antBlank.ANTHROPIC_API_KEY, "ant-host-key");
    assert.equal(antBlank.ANTHROPIC_AUTH_TOKEN, "ant-host-auth-token");

    const t7 = await driver.say("未知 provider 自动回退到默认 deepseek 隔离策略");
    const fallback = workerEnv("unknown-provider", hostileHostEnv);
    assert.equal(fallback.DEEPSEEK_API_KEY, "ds-host-key");
    assert.equal(fallback.GITHUB_TOKEN, undefined);

    const t8 = await driver.say("确认所有 FORBIDDEN_WORKER_ENV 均未泄漏到任何 provider 环境");
    for (const key of FORBIDDEN_WORKER_ENV) {
      assert.equal(antOverride[key], undefined);
      assert.equal(fallback[key], undefined);
    }

    const t9 = await driver.say("写入用户偏好确认会话正常", "update_profile", {
      dimension: "boundaries",
      mode: "append",
      content: "Worker 禁止继承无关凭据环境变量",
    });
    assert.equal(t9.isError, false);

    const t10 = await driver.say("读取画像验证已落盘", "read_profile");
    assert.match(t10.output, /禁止继承无关凭据/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S06: End-to-end buildUserApp REST API — bootstrap, controls, monitors, search & briefings
// ============================================================================
test("R5-S06 (10+ turns): buildUserApp HTTP API bootstrap, controls, monitors, search & daily/weekly briefings", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(requestContext);
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "UserApp 核心 REST 联调");

    const t1 = await driver.say("GET /api/bootstrap 返回状态与安全头");
    const bRes = await fetch(`${srv.baseUrl}/api/bootstrap`);
    assert.equal(bRes.status, 200);
    assert.equal(bRes.headers.get("x-frame-options"), "DENY");
    const bJson = (await bRes.json()) as { state: { sources: Array<{ id: string }> } };
    assert.ok(bJson.state.sources.length >= 1);

    const t2 = await driver.say("POST /api/controls 校验非法静默时间返回 400");
    const badCtrl = await fetch(`${srv.baseUrl}/api/controls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quietStart: "99:99" }),
    });
    assert.equal(badCtrl.status, 400);

    const t3 = await driver.say("POST /api/controls 设置静默时段与每日消费上限（非零极小值向上取整到 0.01）");
    const okCtrl = await fetch(`${srv.baseUrl}/api/controls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quietStart: "23:00", quietEnd: "07:30", dailyCostCapUsd: 0.001, paused: false }),
    });
    assert.equal(okCtrl.status, 200);
    const ctrlJson = (await okCtrl.json()) as { settings: { dailyCostCapUsd: number; quietStart: string } };
    assert.equal(ctrlJson.settings.dailyCostCapUsd, 0.01);
    assert.equal(ctrlJson.settings.quietStart, "23:00");

    const t4 = await driver.say("POST /api/monitors 创建新监控并验证返回 originType=manual");
    const srcId = bJson.state.sources[0].id;
    const mRes = await fetch(`${srv.baseUrl}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "HTTP 联调监控", intent: "追踪系统架构文章", sourceIds: [srcId], group: "架构" }),
    });
    assert.equal(mRes.status, 200);
    const mon = ((await mRes.json()) as { monitor: { id: string; originType: string } }).monitor;
    assert.equal(mon.originType, "manual");

    const t5 = await driver.say("POST /api/monitors/bulk-intent 批量补充意图");
    const bulkRes = await fetch(`${srv.baseUrl}/api/monitors/bulk-intent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [mon.id], text: "附带架构优缺点对比" }),
    });
    assert.equal(bulkRes.status, 200);
    assert.equal(((await bulkRes.json()) as { updated: string[] }).updated.length, 1);

    const t6 = await driver.say("POST /api/monitors/bulk-enabled 批量暂停");
    const pauseRes = await fetch(`${srv.baseUrl}/api/monitors/bulk-enabled`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [mon.id], enabled: false }),
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(store.getMonitor(mon.id)?.enabled, false);

    const t7 = await driver.say("GET /api/search 搜索刚创建的监控关键词并命中对话消息");
    const sRes = await fetch(`${srv.baseUrl}/api/search?q=${encodeURIComponent("批量暂停")}`);
    assert.equal(sRes.status, 200);
    const sJson = (await sRes.json()) as { results: { messages: Array<{ text: string }> } };
    assert.ok(sJson.results.messages.some((m) => m.text.includes("批量暂停")));

    const t8 = await driver.say("GET /api/digest 返回今日 JSON 摘要");
    const dRes = await fetch(`${srv.baseUrl}/api/digest`);
    assert.equal(dRes.status, 200);
    assert.ok(((await dRes.json()) as { digest: { date: string } }).digest.date);

    const t9 = await driver.say("GET /api/weekly?weeks=0 返回本周周报");
    const wRes = await fetch(`${srv.baseUrl}/api/weekly?weeks=0`);
    assert.equal(wRes.status, 200);
    assert.ok(((await wRes.json()) as { report: { start: string } }).report.start);

    const t10 = await driver.say("POST /api/memory/rsi/record 与 /recall 通过 HTTP 端到端闭环");
    const recRes = await fetch(`${srv.baseUrl}/api/memory/rsi/record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "偏好 Rust 编写底层网络代理", dimension: "interests", sourceKind: "observation" }),
    });
    assert.equal(recRes.status, 200);
    const rclRes = await fetch(`${srv.baseUrl}/api/memory/rsi/recall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "Rust 网络代理", limit: 5 }),
    });
    assert.equal(rclRes.status, 200);
    assert.match(await rclRes.text(), /Rust/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S07: End-to-end buildUserApp webhook ingress — auth modes, challenge, encrypted refusal & hot-unplug
// ============================================================================
test("R5-S07 (10+ turns): buildUserApp /api/hooks/:sourceId auth, challenge, encrypted refusal & plugin disable", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "Webhook HTTP 入口端到端测试");

    const t1 = await driver.say("POST /api/sources 创建带密钥的通用 webhook 来源");
    const createRes = await fetch(`${srv.baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "CI Hook", type: "webhook", secret: "hook_secret_r5" }),
    });
    assert.equal(createRes.status, 200);
    const hookSrc = ((await createRes.json()) as { source: { id: string } }).source;

    const t2 = await driver.say("错误密钥调用 /api/hooks/:id 返回 401");
    const badAuth = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-alwayson-token": "wrong" },
      body: JSON.stringify({ title: "Nope" }),
    });
    assert.equal(badAuth.status, 401);

    const t3 = await driver.say("通过 x-alwayson-token 请求头成功推送事件");
    const okHdr = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-alwayson-token": "hook_secret_r5" },
      body: JSON.stringify({ title: "Build #101", text: "All green" }),
    });
    assert.equal(okHdr.status, 200);
    assert.equal(((await okHdr.json()) as { accepted: number }).accepted, 1);

    const t4 = await driver.say("通过 Authorization: Bearer 头成功完成 challenge 握手");
    const okChal = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer hook_secret_r5" },
      body: JSON.stringify({ challenge: "verify_me_123" }),
    });
    assert.equal(okChal.status, 200);
    assert.equal(((await okChal.json()) as { challenge: string }).challenge, "verify_me_123");

    const t5 = await driver.say("通过 query ?token= 拒绝纯加密 Feishu 负载并返回清晰中文提示");
    const encRes = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}?token=hook_secret_r5`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ encrypt: "ciphertext_blob" }),
    });
    assert.equal(encRes.status, 400);
    assert.equal(((await encRes.json()) as { code: string }).code, "encrypted_payload_unsupported");

    const t6 = await driver.say("无法识别任何有效条目的空负载返回 400");
    const emptyRes = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}?token=hook_secret_r5`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ foo: "bar" }),
    });
    assert.equal(emptyRes.status, 400);

    const t7 = await driver.say("未知 sourceId 返回 404");
    const missRes = await fetch(`${srv.baseUrl}/api/hooks/src_missing`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "x" }),
    });
    assert.equal(missRes.status, 404);

    const t8 = await driver.say("热停用 webhook 插件后立即返回 409 停止接收入站推送");
    runtime.updatePlugin("webhook", { enabled: false });
    const disRes = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}?token=hook_secret_r5`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Blocked" }),
    });
    assert.equal(disRes.status, 409);

    const t9 = await driver.say("重新启用 webhook 插件后立即恢复接收");
    runtime.updatePlugin("webhook", { enabled: true });
    const recRes = await fetch(`${srv.baseUrl}/api/hooks/${hookSrc.id}?token=hook_secret_r5`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Resumed Event", text: "Back online" }),
    });
    assert.equal(recRes.status, 200);

    const t10 = await driver.say("通过 list_sources 确认 CI Hook 来源状态完好", "list_sources");
    assert.match(t10.output, /CI Hook/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S08: End-to-end buildUserApp task, bookmark reorder, export & journal APIs
// ============================================================================
test("R5-S08 (10+ turns): buildUserApp tasks, cancel/retry, bookmarks reorder, export & history journal API", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "任务收藏导出与历史日志 API");

    const t1 = await driver.say("POST /api/tasks 拒绝非 http(s) url");
    const badUrl = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "读文件", url: "file:///etc/hosts" }),
    });
    assert.equal(badUrl.status, 400);

    const t2 = await driver.say("POST /api/tasks 创建两个手动一次性任务并写入每日历史日志");
    const c1 = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "整理 Q4 架构复盘" }),
    });
    const c2 = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "梳理数据库索引方案" }),
    });
    const task1 = ((await c1.json()) as { task: { id: string } }).task;
    const task2 = ((await c2.json()) as { task: { id: string } }).task;

    const t3 = await driver.say("POST /api/tasks/:id/cancel 取消排队中任务 1，再取消终态返回 400");
    const can1 = await fetch(`${srv.baseUrl}/api/tasks/${task1.id}/cancel`, { method: "POST" });
    assert.equal(can1.status, 200);
    const canAgain = await fetch(`${srv.baseUrl}/api/tasks/${task1.id}/cancel`, { method: "POST" });
    assert.equal(canAgain.status, 400);

    const t4 = await driver.say("POST /api/tasks/:id/retry 重试已取消任务 1 回到 queued");
    const ret1 = await fetch(`${srv.baseUrl}/api/tasks/${task1.id}/retry`, { method: "POST" });
    assert.equal(ret1.status, 200);
    assert.equal(store.getTask(task1.id)?.status, "queued");

    const t5 = await driver.say("标记两个任务完成并通过 HTTP 接口收藏它们");
    store.updateTask(task1.id, { status: "done", summary: "Q4 复盘结论", finishedAt: nowIso() });
    store.updateTask(task2.id, { status: "done", summary: "索引优化结论", finishedAt: nowIso() });
    const bm1 = await fetch(`${srv.baseUrl}/api/tasks/${task1.id}/bookmark`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: true }),
    });
    const bm2 = await fetch(`${srv.baseUrl}/api/tasks/${task2.id}/bookmark`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: true }),
    });
    assert.equal(bm1.status, 200);
    assert.equal(bm2.status, 200);

    const t6 = await driver.say("POST /api/bookmarks/reorder 反转收藏顺序并验证 rank 持久化");
    const reord = await fetch(`${srv.baseUrl}/api/bookmarks/reorder`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [task2.id, task1.id] }),
    });
    assert.equal(reord.status, 200);
    assert.equal(store.getTask(task2.id)?.bookmarkRank, 1);
    assert.equal(store.getTask(task1.id)?.bookmarkRank, 2);

    const t7 = await driver.say("GET /api/export?format=md&bookmarked=1 导出带溯源的收藏 Markdown");
    const expMd = await fetch(`${srv.baseUrl}/api/export?format=md&bookmarked=1`);
    assert.equal(expMd.status, 200);
    const mdText = await expMd.text();
    assert.match(mdText, /Q4 复盘结论/);
    assert.match(mdText, /溯源：手动创建/);

    const t8 = await driver.say("GET /api/export?format=json 返回结构化 JSON 导出");
    const expJson = await fetch(`${srv.baseUrl}/api/export?format=json`);
    assert.equal(expJson.status, 200);
    assert.equal(((await expJson.json()) as { count: number }).count, 2);

    const t9 = await driver.say("GET /api/memory/journal 查询落盘每日历史日志包含创建与收藏记录");
    const jRes = await fetch(`${srv.baseUrl}/api/memory/journal`);
    assert.equal(jRes.status, 200);
    const jJson = (await jRes.json()) as { content: string };
    assert.match(jJson.content, /整理 Q4 架构复盘/);
    assert.match(jJson.content, /收藏结果/);

    const t10 = await driver.say("GET /api/memory/journal?date=../USER 拒绝路径穿越返回 400");
    const jBad = await fetch(`${srv.baseUrl}/api/memory/journal?date=../USER`);
    assert.equal(jBad.status, 400);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S09: End-to-end buildUserApp template/clone/import journal provenance & SSRF refusal
// ============================================================================
test("R5-S09 (10+ turns): buildUserApp template/clone/import journal coverage & SSRF refusal on /api/sources", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "模板克隆导入与来源 SSRF 联调");

    const t1 = await driver.say("POST /api/sources 拒绝指向 127.0.0.1 的 RSS 来源（R3 修复端到端验证）");
    const badRss = await fetch(`${srv.baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Evil RSS", type: "rss", url: "http://127.0.0.1:8787/api/health" }),
    });
    assert.equal(badRss.status, 400);

    const t2 = await driver.say("POST /api/sources 拒绝指向 169.254.169.254 的 calendar 来源");
    const badCal = await fetch(`${srv.baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Evil Cal", type: "calendar", url: "http://169.254.169.254/cal.ics" }),
    });
    assert.equal(badCal.status, 400);

    const t3 = await driver.say("POST /api/templates/agent-papers/apply 一键应用模板并写入历史日志");
    const tplRes = await fetch(`${srv.baseUrl}/api/templates/agent-papers/apply`, { method: "POST" });
    assert.equal(tplRes.status, 200);
    const tplMon = ((await tplRes.json()) as { monitor: { id: string; originType: string; name: string } }).monitor;
    assert.equal(tplMon.originType, "template");

    const t4 = await driver.say("POST /api/monitors/:id/clone 克隆模板监控并记录克隆溯源");
    const cloneRes = await fetch(`${srv.baseUrl}/api/monitors/${tplMon.id}/clone`, { method: "POST" });
    assert.equal(cloneRes.status, 200);
    const clonedMon = ((await cloneRes.json()) as { monitor: { id: string; originType: string } }).monitor;
    assert.equal(clonedMon.originType, "clone");

    const t5 = await driver.say("GET /api/monitors/:id/config 导出可移植配置 JSON");
    const cfgRes = await fetch(`${srv.baseUrl}/api/monitors/${tplMon.id}/config`);
    assert.equal(cfgRes.status, 200);
    const bundle = (await cfgRes.json()) as Record<string, any>;

    const t6 = await driver.say("POST /api/monitors/import 正常导入配置并标记 originType=import");
    const impRes = await fetch(`${srv.baseUrl}/api/monitors/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...bundle, monitor: { ...bundle.monitor, name: "导入的 Agent 监控" } }),
    });
    assert.equal(impRes.status, 200);
    assert.equal(((await impRes.json()) as { monitor: { originType: string } }).monitor.originType, "import");

    const t7 = await driver.say("POST /api/monitors/import 拒绝携带私网 RSS URL 的配置包");
    const badImp = await fetch(`${srv.baseUrl}/api/monitors/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...bundle,
        sources: [{ name: "SSRF", type: "rss", config: { url: "http://localhost:9000/secret.xml" } }],
      }),
    });
    assert.equal(badImp.status, 400);

    const t8 = await driver.say("GET /api/memory/journal 核对模板/克隆/导入全部落盘历史日志");
    const jRes = await fetch(`${srv.baseUrl}/api/memory/journal`);
    const jText = ((await jRes.json()) as { content: string }).content;
    assert.match(jText, /模板创建关注任务/);
    assert.match(jText, /复制关注任务/);
    assert.match(jText, /导入关注任务/);

    const t9 = await driver.say("GET /api/monitors/:id/history 返回意图版本历史");
    const histRes = await fetch(`${srv.baseUrl}/api/monitors/${tplMon.id}/history`);
    assert.equal(histRes.status, 200);
    assert.ok(((await histRes.json()) as { history: unknown[] }).history.length >= 1);

    const t10 = await driver.say("通过 list_monitors 核对三个不同来源的任务全部存在", "list_monitors");
    assert.match(t10.output, /导入的 Agent 监控/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R5-S10: Frontend modular architecture & UX invariants across extracted components
// ============================================================================
test("R5-S10 (10+ turns): Frontend modular boundaries, stale monitorFilter guard & UX invariants", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "前端模块化架构与交互不变式");
    const readWeb = (name: string) => fs.readFileSync(path.resolve("web/src", name), "utf8");

    const t1 = await driver.say("验证 App.tsx 已大幅瘦身到 1400 行以内");
    const appSrc = readWeb("App.tsx");
    assert.ok(appSrc.split(/\r?\n/).length < 1400);

    const t2 = await driver.say("验证 ChatPanel.tsx 独立存在且不含死变量 slashHint");
    const chatSrc = readWeb("ChatPanel.tsx");
    assert.match(chatSrc, /export function ChatPanel/);
    assert.doesNotMatch(chatSrc, /\bslashHint\b/);

    const t3 = await driver.say("验证 MonitorsModal.tsx 独立存在且提供 Webhook 复制成功反馈");
    const monitorsSrc = readWeb("MonitorsModal.tsx");
    assert.match(monitorsSrc, /export function MonitorsModal/);
    assert.match(monitorsSrc, /copiedWebhookId === source\.id \? "已复制" : "复制"/);

    const t4 = await driver.say("验证 SettingsModal.tsx 独立存在并封装 ProfileEditor/OwnerSettings/FeishuSettings/ProfileProbeSettings");
    const settingsSrc = readWeb("SettingsModal.tsx");
    assert.match(settingsSrc, /export function SettingsModal/);
    assert.match(settingsSrc, /function ProfileEditor/);
    assert.match(settingsSrc, /function OwnerSettings/);
    assert.match(settingsSrc, /function FeishuSettings/);
    assert.match(settingsSrc, /function ProfileProbeSettings/);

    const t5 = await driver.say("验证 BriefingWorkspace.tsx 独立存在且防范删除监控后 monitorFilter 失效（R5 修复）");
    const briefingSrc = readWeb("BriefingWorkspace.tsx");
    assert.match(briefingSrc, /export function BriefingWorkspace/);
    assert.match(briefingSrc, /effectiveMonitorFilter/);

    const t6 = await driver.say("验证 WorkspaceViews.tsx 已移除 BriefingWorkspace 并清除无用 Digest/Weekly 导入");
    const wvSrc = readWeb("WorkspaceViews.tsx");
    assert.doesNotMatch(wvSrc, /export function BriefingWorkspace/);
    assert.doesNotMatch(wvSrc, /\bgetWeeklyReport\b/);

    const t7 = await driver.say("验证 LoginScreen.tsx 与 OnboardingChat.tsx 均独立且 OnboardingChat 保护中文输入法");
    assert.match(readWeb("LoginScreen.tsx"), /export function LoginScreen/);
    assert.match(readWeb("OnboardingChat.tsx"), /isComposing/);

    const t8 = await driver.say("验证死文件 DigestModal.tsx 保持已删除状态");
    assert.equal(fs.existsSync(path.resolve("web/src/DigestModal.tsx")), false);

    const t9 = await driver.say("验证 App.tsx 正确导入所有 6 个独立前端模块");
    for (const mod of ["./ChatPanel", "./MonitorsModal", "./SettingsModal", "./BriefingWorkspace", "./LoginScreen", "./OnboardingChat"]) {
      assert.ok(appSrc.includes(mod), `App.tsx should import ${mod}`);
    }

    const t10 = await driver.say("通过 list_monitors 结束架构巡检对话", "list_monitors");
    assert.equal(t10.isError, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});
