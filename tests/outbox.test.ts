import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { Store } from "../server/store.js";
import {
  approveOutbox,
  createMemoryNotifier,
  createNotifier,
  drainOutbox,
  listOutbox,
  outboxStats,
  recordTaskResult,
  rejectOutbox,
  type Notifier,
} from "../server/outbox.js";
import type { Task } from "../server/types.js";

function fixture(): { store: Store; dir: string; monitorId: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-outbox-"));
  const store = new Store(dir);
  const monitor = store.addMonitor({ name: "arXiv 摘要", intent: "i", sourceIds: ["arxiv-ai"] });
  return { store, dir, monitorId: monitor.id };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function doneTask(store: Store, monitorId: string, key: string, summary: string): Task {
  const task = store.insertTask({
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: key,
    title: `论文 ${key}`,
    url: `https://example.com/${key}`,
  })!;
  return store.updateTask(task.id, { status: "done", summary })!;
}

test("results from the same monitor inside the window are folded into one message", () => {
  const { store, dir, monitorId } = fixture();
  try {
    const now = new Date("2026-11-26T10:00:00.000Z");
    recordTaskResult(store, doneTask(store, monitorId, "a", "摘要 A"), { now, windowMs: 90_000 });
    recordTaskResult(store, doneTask(store, monitorId, "b", "摘要 B"), {
      now: new Date(now.getTime() + 30_000),
      windowMs: 90_000,
    });

    const messages = listOutbox(store);
    assert.equal(messages.length, 1, "one digest instead of two notifications");
    assert.equal(messages[0].title, "arXiv 摘要");
    assert.match(messages[0].body, /摘要 A/);
    assert.match(messages[0].body, /摘要 B/);
    assert.equal(messages[0].status, "draft");
  } finally {
    close(store, dir);
  }
});

test("results outside the aggregation window become separate messages", () => {
  const { store, dir, monitorId } = fixture();
  try {
    const now = new Date("2026-11-26T10:00:00.000Z");
    recordTaskResult(store, doneTask(store, monitorId, "a", "摘要 A"), { now, windowMs: 90_000 });
    recordTaskResult(store, doneTask(store, monitorId, "b", "摘要 B"), {
      now: new Date(now.getTime() + 10 * 60_000),
      windowMs: 90_000,
    });
    assert.equal(listOutbox(store).length, 2);
  } finally {
    close(store, dir);
  }
});

test("draining waits for the window, then delivers exactly once", async () => {
  const { store, dir, monitorId } = fixture();
  try {
    const now = new Date("2026-11-26T10:00:00.000Z");
    recordTaskResult(store, doneTask(store, monitorId, "a", "摘要 A"), { now, windowMs: 90_000 });
    const notifier = createMemoryNotifier();

    assert.deepEqual(await drainOutbox(store, notifier, { now, windowMs: 90_000 }), { sent: 0, failed: 0 });
    assert.equal(notifier.messages.length, 0, "nothing is sent before the window closes");

    const later = new Date(now.getTime() + 91_000);
    assert.deepEqual(await drainOutbox(store, notifier, { now: later, windowMs: 90_000 }), { sent: 1, failed: 0 });
    assert.equal(notifier.messages.length, 1);
    assert.match(notifier.messages[0].body, /摘要 A/);

    assert.deepEqual(await drainOutbox(store, notifier, { now: later, windowMs: 90_000 }), { sent: 0, failed: 0 });
    assert.equal(notifier.messages.length, 1, "delivery is not repeated");
    assert.equal(outboxStats(store).draft, 0);
  } finally {
    close(store, dir);
  }
});

test("a failing channel is retried and eventually marked failed", async () => {
  const { store, dir, monitorId } = fixture();
  try {
    const now = new Date("2026-11-26T10:00:00.000Z");
    recordTaskResult(store, doneTask(store, monitorId, "a", "摘要 A"), { now, windowMs: 0 });

    const broken: Notifier = {
      send() {
        throw new Error("channel down");
      },
    };

    let clock = now.getTime();
    const failing = async () => {
      const at = new Date(clock);
      const result = await drainOutbox(store, broken, { now: at, windowMs: 0 });
      clock += 2 * 60_000;
      // Simulate the retry delay having elapsed.
      store.db.run("UPDATE outbox SET next_attempt_at = ? WHERE status = 'draft'", new Date(clock).toISOString());
      return result;
    };

    assert.deepEqual(await failing(), { sent: 0, failed: 0 });
    assert.equal(listOutbox(store)[0].status, "draft");
    assert.equal(listOutbox(store)[0].attempts, 1);

    assert.deepEqual(await failing(), { sent: 0, failed: 0 });
    assert.equal(listOutbox(store)[0].attempts, 2);

    assert.deepEqual(await failing(), { sent: 0, failed: 1 });
    assert.equal(listOutbox(store)[0].status, "failed");
  } finally {
    close(store, dir);
  }
});

test("only done tasks with a summary produce outbox messages", () => {
  const { store, dir, monitorId } = fixture();
  try {
    const cancelled = store.insertTask({
      monitorId,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "x",
      title: "not relevant",
      url: "https://example.com/x",
    })!;
    store.updateTask(cancelled.id, { status: "cancelled", cancelReason: "not_relevant" });
    assert.equal(recordTaskResult(store, store.getTask(cancelled.id)!), undefined);
    assert.equal(listOutbox(store).length, 0);
  } finally {
    close(store, dir);
  }
});

test("approval policies park a message until a human approves or rejects it", async () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({
      name: "审批通道",
      intent: "i",
      sourceIds: ["arxiv-ai"],
      output: { channel: "local", notify: "approval" },
    });
    const task = doneTask(store, monitor.id, "a", "摘要 A");
    const record = recordTaskResult(store, task, { windowMs: 0 })!;
    assert.equal(record.status, "pending_approval");
    assert.equal(record.requiresApproval, true);

    const notifier = createMemoryNotifier();
    assert.deepEqual(await drainOutbox(store, notifier, { windowMs: 0 }), { sent: 0, failed: 0 });
    assert.equal(notifier.messages.length, 0, "parked messages are never sent automatically");

    const approved = approveOutbox(store, record.id)!;
    assert.equal(approved.status, "draft");
    assert.ok(approved.approvedAt);

    assert.deepEqual(await drainOutbox(store, notifier, { windowMs: 0 }), { sent: 1, failed: 0 });
    assert.equal(notifier.messages.length, 1);
    assert.equal(outboxStats(store).pendingApproval, 0);

    const second = recordTaskResult(store, doneTask(store, monitor.id, "b", "摘要 B"), { windowMs: 0 })!;
    const rejected = rejectOutbox(store, second.id)!;
    assert.equal(rejected.status, "rejected");
    assert.deepEqual(await drainOutbox(store, notifier, { windowMs: 0 }), { sent: 0, failed: 0 });
  } finally {
    close(store, dir);
  }
});

test("webhook channel POSTs the digest to the configured URL", async () => {
  const { store, dir } = fixture();
  const received: Array<{ body: string; contentType?: string }> = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += String(chunk);
    });
    req.on("end", () => {
      received.push({ body, contentType: req.headers["content-type"] });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  try {
    const monitor = store.addMonitor({
      name: "Webhook 通道",
      intent: "i",
      sourceIds: ["arxiv-ai"],
      output: { channel: "webhook", webhookUrl: `http://127.0.0.1:${address.port}/hook`, notify: "always" },
    });
    const task = doneTask(store, monitor.id, "a", "摘要 A");
    recordTaskResult(store, task, { windowMs: 0 });

    const notifier = createNotifier({ dir, fetchImpl: fetch });
    assert.deepEqual(await drainOutbox(store, notifier, { windowMs: 0 }), { sent: 1, failed: 0 });
    assert.equal(received.length, 1);
    assert.match(received[0].contentType ?? "", /application\/json/);
    const payload = JSON.parse(received[0].body) as { text: string; title: string };
    assert.match(payload.text, /摘要 A/);
    assert.equal(payload.title, "Webhook 通道");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    close(store, dir);
  }
});

test("a failing webhook delivery is retried and then marked failed", async () => {
  const { store, dir } = fixture();
  try {
    const monitor = store.addMonitor({
      name: "坏通道",
      intent: "i",
      sourceIds: ["arxiv-ai"],
      output: { channel: "webhook", webhookUrl: "http://127.0.0.1:1/hook", notify: "always" },
    });
    recordTaskResult(store, doneTask(store, monitor.id, "a", "摘要 A"), { windowMs: 0 });

    const notifier = createNotifier({ dir });
    const first = await drainOutbox(store, notifier, { windowMs: 0 });
    assert.deepEqual(first, { sent: 0, failed: 0 });
    assert.equal(listOutbox(store)[0].attempts, 1);
    assert.ok((listOutbox(store)[0].error ?? "").length > 0, "the delivery error is recorded");
  } finally {
    close(store, dir);
  }
});

test("a Feishu result replies in the thread of the message that triggered it", async () => {
  const { store, dir, monitorId } = fixture();
  try {
    store.updateMonitor(monitorId, {
      output: { channel: "feishu", notify: "always", chatId: "oc_9" },
    });
    const now = new Date("2026-11-26T10:00:00.000Z");
    const message = recordTaskResult(store, doneTask(store, monitorId, "om_abc123", "扫雷小游戏可以这样写"), {
      now,
      windowMs: 0,
    });
    assert.equal(message?.channel, "feishu");
    assert.equal(message?.target, "oc_9");
    assert.equal(message?.replyTo, "om_abc123", "the outbox remembers which message to answer");

    const sent: Array<{ channel: string; target?: string; replyTo?: string }> = [];
    await drainOutbox(
      store,
      {
        send(item) {
          sent.push({ channel: item.channel, target: item.target, replyTo: item.replyTo });
        },
      } as Notifier,
      { now: new Date(now.getTime() + 1000), windowMs: 0 },
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0].replyTo, "om_abc123", "delivery asks for a threaded reply");
  } finally {
    close(store, dir);
  }
});

test("non-Feishu sources never set a reply target", () => {
  const { store, dir, monitorId } = fixture();
  try {
    store.updateMonitor(monitorId, {
      output: { channel: "feishu", notify: "always", chatId: "oc_9" },
    });
    const message = recordTaskResult(store, doneTask(store, monitorId, "arxiv:2611.00001", "论文摘要"), {
      now: new Date("2026-11-26T10:00:00.000Z"),
      windowMs: 0,
    });
    assert.equal(message?.replyTo, undefined, "only Feishu message ids become reply targets");
  } finally {
    close(store, dir);
  }
});
