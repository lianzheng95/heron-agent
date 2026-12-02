import test from "node:test";
import assert from "node:assert/strict";
import { FORBIDDEN_WORKER_ENV, workerEnv } from "../server/worker-env.js";
import { renderMetrics } from "../server/metrics.js";
import { errorHandler, originGuard } from "../server/http.js";

test("worker env forwards the provider key but no unrelated secrets", () => {
  const base = {
    PATH: "/usr/bin",
    HOME: "/home/user",
    DEEPSEEK_API_KEY: "sk-deepseek",
    ANTHROPIC_API_KEY: "sk-anthropic",
    GITHUB_TOKEN: "ghp_secret",
    ALWAYSON_ADMIN_TOKEN: "admin",
    LANG: "zh_CN.UTF-8",
    UNRELATED_SECRET: "nope",
  };

  const deepseek = workerEnv("deepseek", base);
  assert.equal(deepseek.DEEPSEEK_API_KEY, "sk-deepseek");
  assert.equal(deepseek.PATH, "/usr/bin");
  assert.equal(deepseek.UNRELATED_SECRET, undefined);
  for (const key of FORBIDDEN_WORKER_ENV) {
    assert.equal(deepseek[key], undefined, `${key} must not reach the worker`);
  }

  const anthropic = workerEnv("anthropic", { ...base, ANTHROPIC_AUTH_TOKEN: "oauth" });
  assert.equal(anthropic.ANTHROPIC_API_KEY, "sk-anthropic");
  assert.equal(anthropic.ANTHROPIC_AUTH_TOKEN, "oauth");
  assert.equal(anthropic.DEEPSEEK_API_KEY, undefined, "only the active provider key is forwarded");
});

test("metrics exposition carries the operational gauges", () => {
  const text = renderMetrics({
    version: "0.0.3",
    uptimeSec: 42,
    queue: { queued: 2, running: 1, failedLastHour: 0 },
    timers: { active: 3 },
    outbox: { draft: 1, pendingApproval: 4, sentLastHour: 5 },
    events: { total: 10, pending: 1 },
    runs: { lastHour: 2, costLastHourUsd: 0.0123 },
    toolCalls: { lastHour: 6, deniedLastHour: 1 },
    db: { path: "/tmp/x.db", sizeBytes: 2048, schemaVersion: 2 },
    backup: { dir: "/tmp/backups" },
    supervisor: { running: false },
    leases: [{ taskId: "t1", owner: "runtime:1", expiresAt: "2026-11-26T00:00:00.000Z" }],
  });
  assert.match(text, /alwayson_build_info\{version="0.0.3",schema="2"\} 1/);
  assert.match(text, /alwayson_queue_queued 2/);
  assert.match(text, /alwayson_outbox_pending_approval 4/);
  assert.match(text, /alwayson_cost_last_hour_usd 0\.0123/);
  assert.match(text, /alwayson_leases_active 1/);
});

function fakeReq(method: string, origin?: string) {
  return {
    method,
    path: "/api/monitors",
    get: (name: string) => (name.toLowerCase() === "origin" ? origin : undefined),
  } as never;
}

function fakeRes() {
  const state = { status: 0, body: undefined as unknown };
  return {
    state,
    status(code: number) {
      state.status = code;
      return this;
    },
    json(body: unknown) {
      state.body = body;
      return this;
    },
  } as never;
}

test("the origin guard blocks foreign browsers but allows local clients", () => {
  let nextCalled = 0;
  const next = () => {
    nextCalled += 1;
  };

  const evil = fakeRes();
  originGuard(fakeReq("POST", "https://evil.example"), evil, next);
  assert.equal((evil as unknown as { state: { status: number } }).state.status, 403);
  assert.equal(nextCalled, 0);

  originGuard(fakeReq("POST", "http://localhost:5173"), fakeRes(), next);
  originGuard(fakeReq("POST", "http://127.0.0.1:8787"), fakeRes(), next);
  originGuard(fakeReq("POST"), fakeRes(), next);
  assert.equal(nextCalled, 3);

  originGuard(fakeReq("GET", "https://evil.example"), fakeRes(), next);
  assert.equal(nextCalled, 4, "reads are not blocked by origin");
});

function errorRes() {
  const state = { status: 0, body: undefined as unknown };
  return {
    state,
    locals: { requestId: "test" },
    headersSent: false,
    status(code: number) {
      state.status = code;
      return this;
    },
    json(body: unknown) {
      state.body = body;
      return this;
    },
  } as never;
}

test("client body errors keep their 4xx status instead of becoming 500", () => {
  for (const [status, code] of [
    [400, "bad_request"],
    [413, "payload_too_large"],
    [415, "bad_request"],
  ] as const) {
    const res = errorRes();
    errorHandler(Object.assign(new Error("parse failed"), { status }), { method: "POST", path: "/api/hooks/x" } as never, res, (() => undefined) as never);
    assert.equal((res as unknown as { state: { status: number; body: { code: string } } }).state.status, status);
    assert.equal((res as unknown as { state: { body: { code: string } } }).state.body.code, code);
  }

  const server = errorRes();
  errorHandler(new Error("boom"), { method: "GET", path: "/api/x" } as never, server, (() => undefined) as never);
  assert.equal((server as unknown as { state: { status: number; body: { code: string } } }).state.status, 500);
  assert.equal((server as unknown as { state: { body: { code: string } } }).state.body.code, "internal");
});
