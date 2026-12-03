import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { listOutbox, recordTaskResult } from "../server/outbox.js";
import { FeishuWatcher } from "../server/feishu-watch.js";
import type { FeishuChat, FeishuClient, FeishuMessage } from "../server/feishu.js";
import { messageFromEvent } from "../server/feishu-ws.js";
import { parseTurn } from "../server/onboarding-llm.js";
import { normalizeEvolutionConfig, parseTestCounts } from "../server/evolution.js";
import { decideRestart } from "../server/supervisor.js";
import { appendIntentLine } from "../server/intent-note.js";
import { appendIntentNote } from "../web/src/thread-model.js";
import { buildRailRows, lastActivityAt, unreadCount } from "../web/src/sidebar-model.js";
import type { Monitor as WebMonitor, Task as WebTask } from "../web/src/types.js";
import { UserRegistry, validateUsername } from "../server/users.js";

function tempDir(prefix = "heron-r6-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function tempStore(prefix = "heron-r6-"): { store: Store; dir: string } {
  const dir = tempDir(prefix);
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("R6-01: outbox keeps distinct Feishu reply_to threads separate and clamps listOutbox limit", () => {
  const { store, dir } = tempStore();
  try {
    const monitor = store.addMonitor({
      name: "飞书值守",
      intent: "按线程回复",
      sourceIds: ["arxiv-ai"],
      output: { channel: "feishu", chatId: "oc_team", notify: "always" },
    });
    const now = new Date("2026-11-30T10:00:00.000Z");
    const t1 = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "飞书",
      externalId: "om_alice_1",
      title: "Alice 的问题",
      url: "",
    })!;
    const t2 = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "飞书",
      externalId: "om_bob_2",
      title: "Bob 的问题",
      url: "",
    })!;
    const done1 = store.updateTask(t1.id, { status: "done", summary: "给 Alice 的回复" })!;
    const done2 = store.updateTask(t2.id, { status: "done", summary: "给 Bob 的回复" })!;

    recordTaskResult(store, done1, { now, windowMs: 90_000 });
    recordTaskResult(store, done2, { now: new Date(now.getTime() + 10_000), windowMs: 90_000 });

    const rows = listOutbox(store, -1);
    assert.equal(rows.length, 2, "distinct Feishu reply_to threads must never merge into one outbox row");
    assert.deepEqual(new Set(rows.map((row) => row.replyTo)), new Set(["om_alice_1", "om_bob_2"]));
    assert.equal(listOutbox(store, 1).length, 1);
  } finally {
    cleanup(store, dir);
  }
});

test("R6-02: FeishuWatcher avoids cursor drift on empty polls, guards NaN createTime, and clears stale errors on recovery", async () => {
  const meta = new Map<string, string>();
  const store = {
    db: {
      getMeta: (key: string) => meta.get(key),
      setMeta: (key: string, value: string) => {
        meta.set(key, value);
      },
    },
    hasSeen: () => false,
    owner: {},
    account: { userId: "usr_1", username: "local", createdAt: "2026-11-30T00:00:00.000Z" },
  } as unknown as Store;

  let clock = 1_764_000_100_000;
  let failOnce = true;
  let messages: FeishuMessage[] = [];
  const chats: FeishuChat[] = [{ chatId: "oc_1", name: "研发群" }];
  const client = {
    async listChats() {
      if (failOnce) {
        failOnce = false;
        throw new Error("temporary network blip");
      }
      return chats;
    },
    async listMessages() {
      return { messages, hasMore: false };
    },
  } as unknown as FeishuClient;

  const watcher = new FeishuWatcher(
    { store, client, sourceId: "src_feishu", ingest: () => {} },
    { now: () => clock, lookbackMs: 60_000, chatCacheMs: 1_000, watchChats: ["oc_1"] },
  );

  // First poll fails -> error recorded.
  await watcher.pollOnce();
  assert.match(watcher.status().lastError ?? "", /temporary network blip/);

  // Second poll succeeds with 0 messages -> error cleared and cursor initialized without +1ms drift.
  await watcher.pollOnce();
  assert.equal(watcher.status().lastError, undefined, "stale error must clear after a clean poll");
  const initialCursor = meta.get("feishu:cursor:oc_1");
  assert.equal(initialCursor, String(clock - 60_000));

  // Third empty poll -> cursor must NOT drift forward.
  clock += 15_000;
  await watcher.pollOnce();
  assert.equal(meta.get("feishu:cursor:oc_1"), initialCursor);

  // Poll with malformed NaN createTime -> cursor must NEVER become "NaN".
  messages = [
    {
      messageId: "om_nan",
      chatId: "oc_1",
      createTime: Number.NaN,
      msgType: "text",
      text: "hi",
      senderType: "user",
    },
  ];
  await watcher.pollOnce();
  assert.equal(meta.get("feishu:cursor:oc_1"), initialCursor);
});

test("R6-03: Feishu WS messageFromEvent rejects blank ids, guards NaN createTime, and falls back senderId", () => {
  assert.equal(messageFromEvent({ message: { message_id: "   ", content: '{"text":"hi"}' } }), undefined);
  const msg = messageFromEvent({
    message: {
      message_id: " om_42 ",
      chat_id: "oc_1",
      create_time: "not-a-timestamp",
      msg_type: "text",
      content: JSON.stringify({ text: "测试消息" }),
    },
    sender: {
      sender_type: "user",
      sender_id: { user_id: "uid_99" },
    },
  });
  assert.ok(msg);
  assert.equal(msg.messageId, "om_42");
  assert.equal(msg.createTime, 0);
  assert.equal(msg.senderId, "uid_99");
});

test("R6-04: onboarding parseTurn extracts valid JSON even when prose contains extra braces", () => {
  const reply = [
    "收到！根据你的背景 {研发/AI}，我整理了如下信息：",
    '{"dimension":"identity","note":"全栈工程师，关注个人 AI 助手","nextQuestion":"平时最想让 Heron 帮你盯哪些信息源？"}',
    "补充说明：{以上仅供系统内部记录}",
  ].join("\n");
  const turn = parseTurn(reply);
  assert.ok(turn);
  assert.equal(turn.dimension, "identity");
  assert.equal(turn.note, "全栈工程师，关注个人 AI 助手");
  assert.equal(turn.nextQuestion, "平时最想让 Heron 帮你盯哪些信息源？");
});

test("R6-05: evolution config handles empty numeric strings and parseTestCounts reads Node 24 spec summary", () => {
  const cfg = normalizeEvolutionConfig({ intervalHours: "", maxProposals: null });
  assert.equal(cfg.intervalHours, 24);
  assert.equal(cfg.maxProposals, 10);

  const node24Output = [
    "✔ first test (1.2ms)",
    "  ✔ nested subtest (0.5ms)",
    "✖ broken test (2.0ms)",
    "ℹ tests 3",
    "ℹ suites 0",
    "ℹ pass 2",
    "ℹ fail 1",
    "✖ failing tests:",
    "✖ broken test (2.0ms)",
  ].join("\n");
  const counts = parseTestCounts(node24Output);
  assert.deepEqual(counts, { passed: 2, failed: 1, ok: false });

  const allPass = parseTestCounts("ℹ tests 420\nℹ pass 420\nℹ fail 0\n");
  assert.deepEqual(allPass, { passed: 420, failed: 0, ok: true });
});

test("R6-06: supervisor decideRestart guards negative or NaN attempt/ranMs against spin loops", () => {
  const nanDecision = decideRestart({
    code: 1,
    signal: null,
    stopping: false,
    attempt: Number.NaN,
    ranMs: Number.NaN,
  });
  assert.equal(nanDecision.restart, true);
  assert.equal(nanDecision.delayMs, 500);
  assert.equal(nanDecision.nextAttempt, 1);

  const negDecision = decideRestart({
    code: 1,
    signal: null,
    stopping: false,
    attempt: -10,
    ranMs: -500,
  });
  assert.equal(negDecision.delayMs, 500);
  assert.equal(negDecision.nextAttempt, 1);
});

test("R6-07: appendIntentLine and appendIntentNote handle empty base and tight max bounds cleanly", () => {
  const fromEmpty = appendIntentLine("   ", "只看有开源代码的论文");
  assert.equal(fromEmpty, "- 分组补充：只看有开源代码的论文");
  assert.ok(!fromEmpty.startsWith("\n"));

  const tight = appendIntentLine("原始很长的关注标准内容", "新增补充条件", 14);
  assert.ok(tight.length <= 14, `expected <= 14 chars, got ${tight.length}`);

  const noteFromEmpty = appendIntentNote("", "优先中文结论");
  assert.equal(noteFromEmpty, "- 对话补充：优先中文结论");

  const tightNote = appendIntentNote("很长很长的原始关注标准", "补充要点", 12);
  assert.ok(tightNote.length <= 12, `expected <= 12 chars, got ${tightNote.length}`);
});

test("R6-08: store.updateSettings sanitizes negative/Infinity dailyCostCapUsd and invalid quiet hours", () => {
  const { store, dir } = tempStore();
  try {
    const updated = store.updateSettings({
      dailyCostCapUsd: -12,
      quietStart: "25:99",
      quietEnd: "bad-time",
    });
    assert.equal(updated.dailyCostCapUsd, 0);
    assert.equal(updated.quietStart, "");
    assert.equal(updated.quietEnd, "");

    const inf = store.updateSettings({ dailyCostCapUsd: Number.POSITIVE_INFINITY, quietStart: "23:00", quietEnd: "07:30" });
    assert.equal(inf.dailyCostCapUsd, 0);
    assert.equal(inf.quietStart, "23:00");
    assert.equal(inf.quietEnd, "07:30");

    const reloaded = store.getSettings();
    assert.equal(reloaded.dailyCostCapUsd, 0);
    assert.equal(reloaded.quietStart, "23:00");
    assert.equal(reloaded.quietEnd, "07:30");
  } finally {
    cleanup(store, dir);
  }
});

test("R6-09: sidebar-model falls back to createdAt on invalid finishedAt and sorts same-name monitors deterministically", () => {
  const task: WebTask = {
    id: "t1",
    sourceId: "s1",
    sourceName: "arXiv",
    monitorId: "m1",
    externalId: "e1",
    title: "Paper",
    url: "",
    status: "done",
    createdAt: "2026-11-30T10:00:00.000Z",
    finishedAt: "not-a-date",
  };
  assert.equal(lastActivityAt([task], "m1"), "2026-11-30T10:00:00.000Z");
  assert.equal(unreadCount([task], "m1", "2026-11-30T09:00:00.000Z"), 1);

  const monitors: WebMonitor[] = [
    {
      id: "m_b",
      name: "同名关注",
      intent: "i",
      sourceIds: ["s1"],
      enabled: true,
      volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
      createdAt: "2026-11-30T00:00:00.000Z",
    },
    {
      id: "m_a",
      name: "同名关注",
      intent: "i",
      sourceIds: ["s1"],
      enabled: true,
      volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
      createdAt: "2026-11-30T00:00:00.000Z",
    },
  ];
  const rows = buildRailRows(monitors, [], {});
  assert.deepEqual(
    rows.map((r) => r.id),
    ["m_a", "m_b"],
  );
});

test("R6-10: validateUsername normalizes Unicode NFC and UserRegistry clears loadFailures after recovery login", () => {
  const nfd = "Cafe\u0301"; // "Café" in NFD decomposed form
  const check = validateUsername(nfd);
  assert.equal(check.ok, true);
  if (check.ok) assert.equal(check.username, "Caf\u00e9");

  const baseDir = tempDir("heron-r6-users-");
  const registry = new UserRegistry(baseDir);
  try {
    // Create a broken user directory (config.json without alwayson.db) so boot records a failure.
    const brokenDir = path.join(registry.usersRoot, "alice");
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, "config.json"), "{}", "utf8");

    registry.loadExisting();
    assert.deepEqual(registry.failures(), ["alice"]);

    // Restore a clean state (remove broken marker) and log in -> loadFailures must clear.
    fs.rmSync(path.join(brokenDir, "config.json"));
    const login = registry.login("alice");
    assert.equal(login.ok, true);
    assert.deepEqual(registry.failures(), [], "successful recovery login must clear prior boot load failure");
  } finally {
    registry.shutdown();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});
