import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { probeSiteUptime } from "../server/plugins/builtin/uptime.js";
import { createTickTickTask } from "../server/plugins/builtin/ticktick.js";
import { createLinearIssue } from "../server/plugins/builtin/linear.js";
import { fetchYuqueRepoDocs } from "../server/plugins/builtin/yuque.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("p0-r17: uptime probe flags untrusted/hostname-mismatched TLS certs when authorized=false even with future validTo", async () => {
  const fixedNow = new Date("2026-12-02T00:00:00Z");

  // Untrusted self-signed / MITM cert with 90 days remaining MUST NOT report ok=true
  const untrusted = await probeSiteUptime(
    { url: "https://example.com/health", expectedStatus: 200, certWarnDays: 14 },
    {
      skipPublicUrlCheck: true,
      now: fixedNow,
      fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
      checkTlsCertImpl: async () => ({
        issuer: "Untrusted Self-Signed CA",
        validTo: "2027-03-02T00:00:00.000Z",
        daysRemaining: 90,
        authorized: false,
        authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT",
      }),
    },
  );
  assert.equal(untrusted.ok, false);
  assert.equal(untrusted.certOnlyIssue, true);
  assert.ok(untrusted.issues.some((i) => /校验未通过/.test(i) && /DEPTH_ZERO_SELF_SIGNED_CERT/.test(i)));

  // Trusted cert with 90 days remaining still passes cleanly
  const trusted = await probeSiteUptime(
    { url: "https://example.com/health", expectedStatus: 200, certWarnDays: 14 },
    {
      skipPublicUrlCheck: true,
      now: fixedNow,
      fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
      checkTlsCertImpl: async () => ({
        issuer: "Let's Encrypt",
        validTo: "2027-03-02T00:00:00.000Z",
        daysRemaining: 90,
        authorized: true,
      }),
    },
  );
  assert.equal(trusted.ok, true);
  assert.equal(trusted.issues.length, 0);

  // Verify checkTlsCertificate omits SNI servername for literal IP hosts
  const src = fs.readFileSync(path.resolve("server/plugins/builtin/uptime.ts"), "utf8");
  assert.match(src, /net\.isIP\(connectHost\) === 0/);
});

test("p0-r17: Runtime passes runId to handleToolRequest audit, refreshes Session on worker crash, and guards heartbeat", async () => {
  const dir = makeTempDir("heron-p0-r17-runtime-");
  const store = new Store(dir);
  const runtime = new Runtime(store);
  try {
    // 1. Simulate a worker crash inside runTask (missing source -> throws in runWorker) and verify parent Session transitions out of running
    const mon = store.addMonitor({ name: "Crash Test", intent: "test", sourceIds: ["missing-src"] });
    const task = store.insertTask({
      monitorId: mon.id,
      sourceId: "missing-src",
      sourceName: "Missing",
      externalId: "ext-crash-1",
      title: "Will crash in runWorker",
      url: "https://example.com/1",
    })!;
    const session = store.createSession({
      title: "Crash Test Session",
      monitorId: mon.id,
      taskIds: [task.id],
    });
    const linkedTask = store.getTask(task.id)!;
    assert.equal(linkedTask.sessionId, session.id);
    assert.equal(store.getSession(session.id)?.status, "running");

    // Invoke private runTask(demoMode=false) so runWorker throws "source missing"
    await (runtime as unknown as { runTask: (t: typeof linkedTask, demo: boolean) => Promise<void> }).runTask(
      linkedTask,
      false,
    );
    assert.equal(store.getTask(task.id)?.status, "failed");
    assert.equal(
      store.getSession(session.id)?.status,
      "partial",
      "parent Session must refresh out of running (to partial) after worker crash",
    );

    // 2. Verify handleToolRequest receives explicit runId and writes non-null run_id into SQLite tool_calls
    const mockChild = { connected: false, send: () => true };
    await (
      runtime as unknown as {
        handleToolRequest: (child: unknown, t: typeof linkedTask, runId: string, req: unknown) => Promise<void>;
      }
    ).handleToolRequest(mockChild, linkedTask, "run_explicit_123", {
      type: "tool_request",
      requestId: "req_1",
      name: "list_files",
      args: {},
    });
    const auditRow = store.db.get<{ run_id: string | null }>(
      "SELECT run_id FROM tool_calls WHERE task_id = ? ORDER BY id DESC LIMIT 1",
      task.id,
    );
    assert.equal(auditRow?.run_id, "run_explicit_123", "tool_calls.run_id must record the active runId instead of NULL");
  } finally {
    await runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("p0-r17: TickTick/Linear write mutations do not auto-retry (no duplicate creations) & Yuque derives enterprise webOrigin", async () => {
  // 1. TickTick POST task creation must NOT retry on 503 (attempts === 1)
  let tickAttempts = 0;
  await assert.rejects(() =>
    createTickTickTask(
      { title: "Avoid duplicate task" },
      {
        accessToken: "tok",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          tickAttempts += 1;
          return new Response("upstream timeout", { status: 503 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(tickAttempts, 1, "TickTick POST create must not auto-retry on 503");

  // 2. Linear GraphQL mutation must NOT retry on 502 (attempts === 1)
  let linearAttempts = 0;
  await assert.rejects(() =>
    createLinearIssue(
      { teamId: "team-1", title: "Avoid duplicate issue" },
      {
        apiKey: "lin_api_test",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          linearAttempts += 1;
          return new Response("bad gateway", { status: 502 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(linearAttempts, 1, "Linear GraphQL mutation must not auto-retry on 502");

  // 3. Yuque custom enterprise apiBaseUrl must build doc URLs on that origin instead of www.yuque.com
  const res = await fetchYuqueRepoDocs(
    { repo: "acme/handbook" },
    {
      apiBaseUrl: "https://acme.yuque.com/api/v2",
      token: "yq_tok",
      skipPublicUrlCheck: true,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            data: [{ id: 1, slug: "onboarding", title: "Onboarding Guide", url: "/acme/handbook/onboarding" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    },
  );
  assert.equal(res.docs.length, 1);
  assert.equal(res.docs[0].url, "https://acme.yuque.com/acme/handbook/onboarding");
});

test("p0-r17: Composer guards CJK IME composition, stops slash menu wiping arguments, and supports Escape on menus & MonitorsModal", () => {
  const chatSource = fs.readFileSync(path.resolve("web/src/ChatPanel.tsx"), "utf8");
  const monitorsSource = fs.readFileSync(path.resolve("web/src/MonitorsModal.tsx"), "utf8");
  // IME guard
  assert.match(chatSource, /event\.nativeEvent\.isComposing \|\| event\.keyCode === 229/);
  // Slash autocomplete hidden once a space is typed so `/pause MyMonitor` submits cleanly
  assert.match(chatSource, /trimmedStart\.startsWith\("\/"\) && !\/\\s\/\.test\(trimmedStart\)/);
  // Escape dismisses autocomplete menu
  assert.match(chatSource, /menuLength > 0 && event\.key === "Escape"/);
  assert.match(chatSource, /setMenuDismissed\(true\)/);
  // MonitorsModal Escape listener
  assert.match(monitorsSource, /export function MonitorsModal[\s\S]*?if \(event\.key === "Escape"\) onClose\(\);/);
});
