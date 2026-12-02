import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { ingestItems, queryEvents, routeEventsToMonitor } from "../server/events.js";
import { ensureSourceTimers, listTimers, markTimerFired, scheduleFollowup } from "../server/timers.js";
import { runFeishuTool } from "../server/feishu-tools.js";
import { FeishuClient, FeishuError } from "../server/feishu.js";
import type { FeishuService } from "../server/feishu-service.js";
import { dueArchiveDate, exportDay, listArchives, pruneArchives } from "../server/archive.js";
import {
  EvolutionService,
  diffTargetPaths,
  evaluateWorktreeTestOutcome,
  resolveInside,
  type EvolutionProposal,
} from "../server/evolution.js";
import { inQuietHours, nextOccurrence } from "../server/schedules.js";

function tempStore(prefix = "heron-r10-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("R10-01: queryEvents sanitizes NaN limit/offset, isolates monitorId by (source_id, dedupe_key), and routeEventsToMonitor clears pending", () => {
  const { store, dir } = tempStore();
  try {
    const srcA = store.addSource({ name: "Feed A", type: "rss", config: { url: "https://a.example/rss" } });
    const srcB = store.addSource({ name: "Feed B", type: "rss", config: { url: "https://b.example/rss" } });
    const monA = store.addMonitor({
      name: "Monitor A",
      intent: "a",
      sourceIds: [srcA.id],
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 20 },
    });
    store.addMonitor({
      name: "Monitor B",
      intent: "b",
      sourceIds: [srcB.id],
      volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 },
    });

    // Both sources emit an item with the exact same dedupe_key ("shared-id").
    ingestItems(store, srcA, [{ externalId: "shared-id", title: "From A", url: "https://a.example/1" }]);
    ingestItems(store, srcB, [{ externalId: "shared-id", title: "From B", url: "https://b.example/1" }]);

    // Filtering by monA must only return Feed A's event, never Feed B's colliding dedupe_key.
    const pageA = queryEvents(store, { monitorId: monA.id, limit: Number.NaN, offset: Number.NaN });
    assert.equal(pageA.total, 1);
    assert.equal(pageA.events.length, 1);
    assert.equal(pageA.events[0].sourceId, srcA.id);
    assert.equal(pageA.events[0].title, "From A");

    // Manual routeEventsToMonitor must also remove the item from monA's pending buffer.
    assert.equal(store.listPending(monA.id).length, 1);
    const routed = routeEventsToMonitor(store, [pageA.events[0].id], monA.id);
    assert.equal(routed.created, 1);
    assert.equal(store.listPending(monA.id).length, 0);
  } finally {
    cleanup(store, dir);
  }
});

test("R10-02: timers guard NaN intervalMs/failureCount/fireAt, reject invalid followup dates, and survive corrupt payload_json", () => {
  const { store, dir } = tempStore();
  try {
    const rss = store.addSource({ name: "RSS", type: "rss", config: { url: "https://example.com/feed" } });
    store.addMonitor({ name: "Watch", intent: "i", sourceIds: [rss.id] });

    const now = new Date("2026-12-01T00:00:00.000Z");
    const ensured = ensureSourceTimers(store, now, Number.NaN);
    assert.equal(ensured.added, 1);
    const timer = listTimers(store).find((t) => t.key === `source:${rss.id}`);
    assert.ok(timer);
    assert.equal(timer.intervalMs, 45_000, "NaN intervalMs must fall back to 45_000ms");

    // Corrupt fireAt and NaN failureCount must not produce Invalid Date or crash markTimerFired.
    const fired = markTimerFired(
      store,
      { ...timer, fireAt: "not-a-date", jitterMs: Number.NaN },
      now,
      { failed: true, failureCount: Number.NaN },
    );
    assert.ok(Number.isFinite(Date.parse(fired.fireAt)));
    assert.equal(fired.missedCount, 0);

    // Invalid followup date must fail loudly instead of writing garbage fire_at.
    assert.throws(() => scheduleFollowup(store, { key: "bad_followup", fireAt: "not-a-date" }, now));

    // Corrupt payload_json in SQLite must not break listTimers().
    const valid = scheduleFollowup(store, { key: "good_followup", fireAt: "2026-12-01T01:00:00Z", payload: { ok: true } }, now);
    assert.equal(valid.fireAt, "2026-12-01T01:00:00.000Z");
    store.db.run("UPDATE timers SET payload_json = ? WHERE key = ?", "{corrupt-json", "good_followup");
    const listed = listTimers(store).find((t) => t.key === "good_followup");
    assert.ok(listed);
    assert.equal(listed.payload, undefined);
  } finally {
    cleanup(store, dir);
  }
});

test("R10-03: feishu-tools rejects empty sheet values [], checks unknown sheet actions first, blocks array fields/filter, and ignores blank limit", async () => {
  let receivedPageSize: number | undefined;
  let receivedFilter: unknown = "unset";
  let writeCalled = 0;

  const fakeClient = {
    listMessages: async (_chatId: string, opts: { pageSize?: number }) => {
      receivedPageSize = opts.pageSize;
      return { messages: [], hasMore: false };
    },
    searchBitableRecords: async (_app: string, _tbl: string, opts: { pageSize?: number; filter?: unknown }) => {
      receivedPageSize = opts.pageSize;
      receivedFilter = opts.filter;
      return { records: [], hasMore: false };
    },
    writeSheetRange: async () => {
      writeCalled += 1;
    },
    updateBitableRecord: async () => {
      throw new Error("should not be called with array fields");
    },
    createBitableRecords: async () => {
      throw new Error("should not be called with malformed records");
    },
  };
  const fakeService = {
    client: () => fakeClient,
    config: () => ({ defaultChatId: "oc_1" }),
  } as unknown as FeishuService;

  // Empty values [] must be rejected (not vacuously turned into [[]]).
  const emptyWrite = await runFeishuTool(fakeService, "feishu_sheet", {
    action: "write",
    spreadsheetToken: "sht_1",
    range: "s1!A1:B2",
    values: [],
  });
  assert.equal(emptyWrite.isError, true);
  assert.equal(writeCalled, 0);

  // Unknown sheet action must report unknown action even when values is omitted.
  const badAction = await runFeishuTool(fakeService, "feishu_sheet", {
    action: "delete",
    spreadsheetToken: "sht_1",
    range: "s1!A1:B2",
  });
  assert.equal(badAction.isError, true);
  assert.match(badAction.content[0].text, /不认识的 sheet action/);

  // Empty string / null limit must fall back to 20 instead of clamping Number("") === 0 to 1.
  await runFeishuTool(fakeService, "feishu_read_messages", { chatId: "oc_1", limit: "" });
  assert.equal(receivedPageSize, 20);

  // Array filter must be ignored; array fields / non-object records must be rejected.
  await runFeishuTool(fakeService, "feishu_bitable", {
    action: "search",
    appToken: "app_1",
    tableId: "tbl_1",
    limit: null,
    filter: ["not-a-filter"],
  });
  assert.equal(receivedPageSize, 20);
  assert.equal(receivedFilter, undefined);

  const badUpdate = await runFeishuTool(fakeService, "feishu_bitable", {
    action: "update",
    appToken: "app_1",
    tableId: "tbl_1",
    recordId: "rec_1",
    fields: ["bad"],
  });
  assert.equal(badUpdate.isError, true);

  const badCreate = await runFeishuTool(fakeService, "feishu_bitable", {
    action: "create",
    appToken: "app_1",
    tableId: "tbl_1",
    records: ["bad"],
  });
  assert.equal(badCreate.isError, true);
});

test("R10-04: FeishuClient wraps non-JSON token errors into FeishuError, guards NaN expire/create_time, and honours injectable clock in userName", async () => {
  // 1) Non-JSON 502 on tenantToken throws FeishuError instead of SyntaxError.
  const badClient = new FeishuClient(
    { appId: "cli_1", appSecret: "sec_1" },
    {
      fetchImpl: (async () => new Response("<html>502 Bad Gateway</html>", { status: 502 })) as typeof fetch,
    },
  );
  await assert.rejects(() => badClient.tenantToken(), (err: unknown) => err instanceof FeishuError && err.status === 502);

  // 2) NaN expire still caches token; userName honours injectable clock; listMessages guards NaN create_time/startTime.
  let nowMs = 1_764_000_000_000;
  let tokenCalls = 0;
  let userCalls = 0;
  let capturedUrl = "";
  const client = new FeishuClient(
    { appId: "cli_1", appSecret: "sec_1" },
    {
      now: () => nowMs,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("tenant_access_token")) {
          tokenCalls += 1;
          return new Response(JSON.stringify({ code: 0, tenant_access_token: "tok_1", expire: "not-a-number" }));
        }
        if (url.includes("/contact/v3/users/")) {
          userCalls += 1;
          return new Response(JSON.stringify({ code: 0, data: { user: { name: `User-${userCalls}` } } }));
        }
        capturedUrl = url;
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              items: [
                {
                  message_id: "om_1",
                  chat_id: "oc_1",
                  create_time: "bad-ts",
                  msg_type: "text",
                  body: { content: JSON.stringify({ text: "hi" }) },
                },
              ],
            },
          }),
        );
      }) as typeof fetch,
    },
  );

  assert.equal(await client.tenantToken(), "tok_1");
  assert.equal(await client.tenantToken(), "tok_1");
  assert.equal(tokenCalls, 1, "NaN expire must fall back to default TTL and cache the token");

  assert.equal(await client.userName("ou_1"), "User-1");
  assert.equal(await client.userName("ou_1"), "User-1");
  assert.equal(userCalls, 1);
  // Advance injectable clock past 6 hours -> cache expires cleanly.
  nowMs += 7 * 60 * 60_000;
  assert.equal(await client.userName("ou_1"), "User-2");
  assert.equal(userCalls, 2);

  const msgs = await client.listMessages("oc_1", { startTime: Number.NaN, endTime: Number.NaN });
  assert.equal(msgs.messages[0].createTime, 0);
  assert.equal(capturedUrl.includes("NaN"), false);
});

test("R10-05: pruneArchives protects archives against NaN/negative keep and dueArchiveDate guards NaN hour & invalid Date", () => {
  const { store, dir } = tempStore();
  try {
    const outDir = path.join(dir, "exports");
    exportDay(store, "2026-11-28", outDir);
    exportDay(store, "2026-11-29", outDir);
    exportDay(store, "2026-11-30", outDir);
    assert.equal(listArchives(outDir).length, 3);

    // NaN keep previously evaluated files.slice(NaN) === files.slice(0) and wiped every archive!
    assert.equal(pruneArchives(outDir, Number.NaN), 0);
    assert.equal(listArchives(outDir).length, 3);

    // Non-positive keep retains at least 1 newest archive.
    assert.equal(pruneArchives(outDir, 0), 2);
    assert.deepEqual(
      listArchives(outDir).map((f) => f.name),
      ["digest-2026-11-30.md"],
    );

    assert.equal(dueArchiveDate(new Date("invalid"), 2, new Set()), null);
    // NaN hour falls back to 1 (01:00), so 00:30 local time must NOT trigger early archival.
    const earlyMorning = new Date(2026, 10, 30, 0, 30, 0, 0);
    assert.equal(dueArchiveDate(earlyMorning, Number.NaN, new Set()), null);
    const afterOne = new Date(2026, 10, 30, 2, 0, 0, 0);
    assert.equal(dueArchiveDate(afterOne, Number.NaN, new Set()), "2026-11-29");
  } finally {
    cleanup(store, dir);
  }
});

test("R10-06: Store.pruneBackups guards NaN/negative keep and Store.pruneRetention preserves bookmarked tasks and guards NaN options", () => {
  const { store, dir } = tempStore();
  try {
    const backupDir = path.join(dir, "backups");
    store.backupTo(backupDir, new Date("2026-11-28T00:00:00Z"));
    store.backupTo(backupDir, new Date("2026-11-29T00:00:00Z"));
    store.backupTo(backupDir, new Date("2026-11-30T00:00:00Z"));

    assert.equal(store.pruneBackups(backupDir, Number.NaN), 0);
    assert.equal(fs.readdirSync(backupDir).length, 3);
    assert.equal(store.pruneBackups(backupDir, -5), 2);
    assert.equal(fs.readdirSync(backupDir).length, 1);

    const mon = store.addMonitor({ name: "M", intent: "i", sourceIds: ["arxiv-ai"] });
    const oldSaved = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "old_saved",
      title: "Saved Paper",
      url: "",
      status: "done",
    })!;
    const oldUnstarred = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "old_drop",
      title: "Unstarred Paper",
      url: "",
      status: "done",
    })!;
    store.setBookmarked(oldSaved.id, true);
    const ancient = "2020-01-01T00:00:00.000Z";
    store.db.run("UPDATE tasks SET created_at = ? WHERE id IN (?, ?)", ancient, oldSaved.id, oldUnstarred.id);

    // NaN / negative days must fall back cleanly instead of throwing RangeError or wiping fresh rows.
    const pruned = store.pruneRetention(
      { taskDays: Number.NaN, eventDays: -10, chatKeep: Number.NaN },
      new Date("2026-12-01T00:00:00.000Z"),
    );
    assert.equal(pruned.tasks, 1);
    assert.ok(store.getTask(oldSaved.id), "bookmarked task must survive retention pruning");
    assert.equal(store.getTask(oldUnstarred.id), undefined);
  } finally {
    cleanup(store, dir);
  }
});

test("R10-07: evolution resolveInside blocks .env and nested .git/node_modules, and approve() rejects proposals targeting unsafe diff paths", async () => {
  const { store, dir } = tempStore();
  try {
    const repoRoot = path.join(dir, "repo");
    fs.mkdirSync(repoRoot, { recursive: true });

    assert.ok(resolveInside(repoRoot, ".env").error);
    assert.ok(resolveInside(repoRoot, ".env.local").error);
    assert.ok(resolveInside(repoRoot, "sub/.env.production").error);
    assert.ok(resolveInside(repoRoot, "web/node_modules/pkg/index.js").error);
    assert.ok(resolveInside(repoRoot, "sub/.git/config").error);
    assert.ok(resolveInside(repoRoot, ".env.example").abs);

    // Extracted diff paths catch unsafe targets even if proposal.files claims a benign file.
    const maliciousDiff = [
      "diff --git a/.env b/.env",
      "--- a/.env",
      "+++ b/.env",
      "@@ -1 +1 @@",
      "-KEY=old",
      "+KEY=pwned",
      "",
    ].join("\n");
    assert.deepEqual(diffTargetPaths(maliciousDiff), [".env"]);

    const service = new EvolutionService(store, { repoRoot: process.cwd() });
    const fakeProposal: EvolutionProposal = {
      id: "evo_unsafe_1",
      title: "Sneaky patch",
      summary: "claims benign file but diff edits .env",
      rationale: "test",
      status: "pending",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      source: { title: "t", url: "", method: "m" },
      branch: "evolution/evo_unsafe_1",
      baseCommit: "deadbeef",
      commit: "cafebabe",
      files: ["server/core.ts"],
      diff: maliciousDiff,
      tests: { ok: true, typecheck: true, passed: 1, failed: 0, log: "" },
      risk: "low",
    };
    (service as unknown as { saveProposal: (p: EvolutionProposal) => void }).saveProposal(fakeProposal);

    const decision = await service.approve("evo_unsafe_1");
    assert.equal(decision.ok, false);
    assert.equal(decision.applied, false);
    assert.match(decision.error ?? "", /不允许改动的路径/);
  } finally {
    cleanup(store, dir);
  }
});

test("R10-08: evaluateWorktreeTestOutcome returns false when node --test exits non-zero or times out with 0 parsed failures", () => {
  assert.equal(
    evaluateWorktreeTestOutcome({ typecheck: true, buildOk: true, testCommandOk: false, failed: 0 }),
    false,
    "crashing/timed-out test command with 0 parsed failures must NOT report ok=true",
  );
  assert.equal(
    evaluateWorktreeTestOutcome({ typecheck: true, buildOk: true, testCommandOk: true, failed: 1 }),
    false,
  );
  assert.equal(
    evaluateWorktreeTestOutcome({ typecheck: true, buildOk: true, testCommandOk: true, failed: 0 }),
    true,
  );
});

test("R10-09: nextOccurrence rejects invalid from Date cleanly instead of returning Invalid Date", () => {
  assert.throws(() => nextOccurrence({ timeOfDay: "09:30", frequency: "daily" }, new Date("invalid")), /基准时间无效/);
  assert.equal(inQuietHours(new Date("invalid"), "22:00", "08:00"), false);

  const valid = nextOccurrence({ timeOfDay: "09:30", frequency: "daily" }, new Date(2026, 11, 1, 8, 0, 0, 0));
  assert.equal(valid.getHours(), 9);
  assert.equal(valid.getMinutes(), 30);
});

test("R10-10: Store.createSession atomically links taskIds before refresh and reorderBookmarks deduplicates & counts actual updates", () => {
  const { store, dir } = tempStore();
  try {
    const mon = store.addMonitor({ name: "M", intent: "i", sourceIds: ["arxiv-ai"] });
    const t1 = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "s_1",
      title: "Task 1",
      url: "",
    })!;
    const t2 = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "s_2",
      title: "Task 2",
      url: "",
    })!;

    // createSession alone (without a separate assignTasksToSession) must immediately yield running + itemCount=2.
    const session = store.createSession({ monitorId: mon.id, title: mon.name, taskIds: [t1.id, t2.id] });
    assert.equal(session.status, "running");
    assert.equal(session.itemCount, 2);
    assert.deepEqual(session.taskIds, [t1.id, t2.id]);
    assert.equal(store.getTask(t1.id)?.sessionId, session.id);

    // Only bookmark t1 and t2; reorder with duplicates + nonexistent ID must assign contiguous ranks 1, 2 and return 2.
    store.setBookmarked(t1.id, true);
    store.setBookmarked(t2.id, true);
    const updated = store.reorderBookmarks(["missing_id", t2.id, t2.id, t1.id, ""]);
    assert.equal(updated, 2);
    assert.equal(store.getTask(t2.id)?.bookmarkRank, 1);
    assert.equal(store.getTask(t1.id)?.bookmarkRank, 2);
  } finally {
    cleanup(store, dir);
  }
});
