import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { buildDeadlineResult, normalizeCancelReason } from "../server/task-worker.js";
import { readOnboarding } from "../server/onboarding.js";

async function startTestServer(prefix = "heron-r8-"): Promise<{
  store: Store;
  runtime: Runtime;
  dir: string;
  base: string;
  close: () => Promise<void>;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const store = new Store(dir);
  const runtime = new Runtime(store);
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  return {
    store,
    runtime,
    dir,
    base,
    close: async () => {
      runtime.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("R8-01: POST /api/identity/import validates profile before mutating owner and returns 400 on malformed profile", async () => {
  const srv = await startTestServer();
  try {
    srv.store.setOwner({ name: "原主人" });
    const resp = await fetch(`${srv.base}/api/identity/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        includeProfile: true,
        card: {
          version: 1,
          owner: { name: "被篡改的新主人" },
          profile: "# broken profile missing all five sections",
        },
      }),
    });
    assert.equal(resp.status, 400, "invalid profile in identity card must return 400, not 500");
    assert.equal(srv.store.owner.name, "原主人", "failed import must not partially mutate owner");
  } finally {
    await srv.close();
  }
});

test("R8-02: POST /api/controls rejects invalid quiet hours with 400 and wakes runtime when resuming from pause", async () => {
  const srv = await startTestServer();
  try {
    const bad = await fetch(`${srv.base}/api/controls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quietStart: "25:99", quietEnd: "08:00" }),
    });
    assert.equal(bad.status, 400);

    let woke = 0;
    const origWake = srv.runtime.wake.bind(srv.runtime);
    srv.runtime.wake = ((ids?: string[]) => {
      woke += 1;
      return origWake(ids);
    }) as typeof srv.runtime.wake;

    await fetch(`${srv.base}/api/controls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(woke, 0);

    const resumed = await fetch(`${srv.base}/api/controls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paused: false, quietStart: "23:00", quietEnd: "07:00" }),
    });
    assert.equal(resumed.status, 200);
    assert.equal(woke, 1, "resuming from pause should wake runtime immediately");
    assert.equal(srv.store.getSettings().quietStart, "23:00");
  } finally {
    await srv.close();
  }
});

test("R8-03: POST and PATCH /api/monitors deduplicate sourceIds, support group/maxSummaryChars on POST, and reject empty sourceIds on PATCH", async () => {
  const srv = await startTestServer();
  try {
    const created = await fetch(`${srv.base}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "AI 监控",
        intent: "关注大模型",
        sourceIds: ["arxiv-ai", "arxiv-ai"],
        group: "研究",
        maxSummaryChars: 250,
      }),
    });
    assert.equal(created.status, 200);
    const body = (await created.json()) as { monitor: { id: string; sourceIds: string[]; group?: string; maxSummaryChars?: number } };
    assert.deepEqual(body.monitor.sourceIds, ["arxiv-ai"]);
    assert.equal(body.monitor.group, "研究");
    assert.equal(body.monitor.maxSummaryChars, 250);

    const emptyPatch = await fetch(`${srv.base}/api/monitors/${body.monitor.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceIds: [] }),
    });
    assert.equal(emptyPatch.status, 400, "PATCH /api/monitors/:id must reject empty sourceIds");
  } finally {
    await srv.close();
  }
});

test("R8-04: GET /api/outbox validates status filter and POST /api/tasks/:id/retry refreshes parent session status", async () => {
  const srv = await startTestServer();
  try {
    const badOutbox = await fetch(`${srv.base}/api/outbox?status=invalid_state`);
    assert.equal(badOutbox.status, 400);

    const okOutbox = await fetch(`${srv.base}/api/outbox?status=pending_approval`);
    assert.equal(okOutbox.status, 200);

    const monitor = srv.store.addMonitor({ name: "重试监控", intent: "i", sourceIds: ["arxiv-ai"] });
    const task = srv.store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "retry_1",
      title: "Failed Task",
      url: "",
    })!;
    const session = srv.store.createSession({ monitorId: monitor.id, title: "批次", taskIds: [task.id] });
    srv.store.assignTasksToSession([task.id], session.id);
    srv.store.updateTask(task.id, { status: "failed", error: "network" });
    srv.store.refreshSession(session.id);
    assert.equal(srv.store.getSession(session.id)?.status, "partial");

    const retried = await fetch(`${srv.base}/api/tasks/${task.id}/retry`, { method: "POST" });
    assert.equal(retried.status, 200);
    assert.equal(srv.store.getSession(session.id)?.status, "running", "retrying a task must refresh parent session back to running");
  } finally {
    await srv.close();
  }
});

test("R8-05: PATCH /api/chat/sessions/:id applies both pinned and title together and returns 400 on blank title", async () => {
  const srv = await startTestServer();
  try {
    const session = srv.store.createChatSession("初始标题");
    const both = await fetch(`${srv.base}/api/chat/sessions/${session.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true, title: "置顶并改名" }),
    });
    assert.equal(both.status, 200);
    const data = (await both.json()) as { session: { pinned: boolean; title: string } };
    assert.equal(data.session.pinned, true);
    assert.equal(data.session.title, "置顶并改名");

    const blankTitle = await fetch(`${srv.base}/api/chat/sessions/${session.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(blankTitle.status, 400, "blank title on existing session must return 400, not 404");
  } finally {
    await srv.close();
  }
});

test("R8-06: POST /api/feishu/config ignores blank appSecret and empty pollMs instead of wiping secret or clamping to 5s", async () => {
  const srv = await startTestServer();
  try {
    srv.store.config.feishu = { appId: "cli_old", appSecret: "real-secret-123", pollMs: 30_000, mode: "poll", watchEnabled: false };
    srv.store.saveConfig();

    const resp = await fetch(`${srv.base}/api/feishu/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ appId: "cli_new", appSecret: "", pollMs: "" }),
    });
    assert.equal(resp.status, 200);
    assert.equal(srv.store.config.feishu?.appId, "cli_new");
    assert.equal(srv.store.config.feishu?.appSecret, "real-secret-123", "blank appSecret must not erase existing secret");
    assert.equal(srv.store.config.feishu?.pollMs, 30_000, "empty pollMs must not coerce to 0 and clamp to 5000ms");
  } finally {
    await srv.close();
  }
});

test("R8-07: POST /api/onboarding preserves explicit arXiv field queries, saves timezone without name, and marks onboarding state done", async () => {
  const srv = await startTestServer();
  try {
    const resp = await fetch(`${srv.base}/api/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        timezone: "Asia/Shanghai",
        identity: "独立开发者",
        watch: { kind: "arxiv", target: "cat:cs.AI AND all:agent" },
      }),
    });
    assert.equal(resp.status, 200);
    assert.equal(srv.store.owner.timezone, "Asia/Shanghai");
    assert.equal(readOnboarding(srv.store)?.done, true, "POST /api/onboarding must sync onboarding:state.done = true");

    const arxivSources = srv.store.listSources().filter((s) => s.type === "arxiv" && s.name.includes("cat:cs.AI"));
    assert.equal(arxivSources.length, 1);
    assert.equal(arxivSources[0].config.query, "cat:cs.AI AND all:agent", "must not double-prefix with all:");
  } finally {
    await srv.close();
  }
});

test("R8-08: POST /api/hooks/:sourceId skips empty x-alwayson-token header and trims Bearer whitespace", async () => {
  const srv = await startTestServer();
  try {
    const src = srv.store.addSource({ name: "Webhook", type: "webhook", config: { secret: "sec_xyz_999" } });
    const resp = await fetch(`${srv.base}/api/hooks/${src.id}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-alwayson-token": "   ",
        authorization: "Bearer   sec_xyz_999  ",
      },
      body: JSON.stringify({ title: "部署完成", text: "v0.7.0 已上线" }),
    });
    assert.equal(resp.status, 200);
    const data = (await resp.json()) as { ok: boolean; accepted: number };
    assert.equal(data.ok, true);
    assert.equal(data.accepted, 1);
  } finally {
    await srv.close();
  }
});

test("R8-09: task-worker deadlineResult preserves budget steps/tokens/cost and normalizeCancelReason rejects blank reasons", () => {
  assert.equal(normalizeCancelReason("   "), "not_relevant");
  assert.equal(normalizeCancelReason(undefined), "not_relevant");
  assert.equal(normalizeCancelReason("  重复\n新闻  "), "重复 新闻");

  const withPartial = buildDeadlineResult("部分生成的摘要内容", 200, {
    steps: 4,
    costUsd: 0.0123456,
    inputTokens: 1500,
    outputTokens: 320,
  });
  assert.equal(withPartial.status, "done");
  assert.equal(withPartial.steps, 4);
  assert.equal(withPartial.costUsd, 0.012346);
  assert.equal(withPartial.inputTokens, 1500);
  assert.equal(withPartial.outputTokens, 320);

  const emptyTimedOut = buildDeadlineResult("   ", 200, {
    steps: 2,
    costUsd: 0.005,
    inputTokens: 800,
    outputTokens: 50,
  });
  assert.equal(emptyTimedOut.status, "failed");
  assert.equal(emptyTimedOut.costUsd, 0.005);
});

test("R8-10: Db.transaction supports nested savepoints cleanly and rolls back inner errors without breaking outer transaction", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-r8-db-"));
  const store = new Store(dir);
  try {
    store.db.transaction(() => {
      store.db.setMeta("outer_key", "kept");
      assert.throws(() => {
        store.db.transaction(() => {
          store.db.setMeta("inner_key", "should_rollback");
          throw new Error("inner boom");
        });
      }, /inner boom/);
      store.db.setMeta("after_inner", "still_alive");
    });
    assert.equal(store.db.getMeta("outer_key"), "kept");
    assert.equal(store.db.getMeta("inner_key"), undefined, "inner savepoint rollback must undo inner write");
    assert.equal(store.db.getMeta("after_inner"), "still_alive");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
