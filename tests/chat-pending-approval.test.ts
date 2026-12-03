import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import {
  approveAllOutbox,
  createMemoryNotifier,
  drainOutbox,
  listOutbox,
  notifyNow,
  outboxStats,
  rejectAllOutbox,
} from "../server/outbox.js";

function extractCssBlock(css: string, selectorPattern: RegExp): string {
  const match = css.match(selectorPattern);
  assert.ok(match, `expected CSS rule matching ${selectorPattern}`);
  return match[0];
}

test("every interactive child inside .composer-wrap opts back into pointer-events: auto", () => {
  const css = fs.readFileSync(path.resolve("web/src/styles.css"), "utf8");

  const composerWrap = extractCssBlock(css, /\.composer-wrap\s*\{[^}]+\}/);
  assert.match(composerWrap, /pointer-events:\s*none;/, ".composer-wrap lets scroll pass through backdrop");

  for (const selector of [
    /\.composer\s*\{[^}]+\}/,
    /\.composer-stats\s*\{[^}]+\}/,
    /\.chat-pending\s*\{[^}]+\}/,
    /\.home-context\s*\{[^}]+\}/,
    /\.home-starters\s*\{[^}]+\}/,
    /\.home-recent\s*\{[^}]+\}/,
    /\.mention-menu,\s*\.slash-hints\s*\{[^}]+\}/,
  ]) {
    const block = extractCssBlock(css, selector);
    assert.match(block, /pointer-events:\s*auto;/, `${selector} must set pointer-events: auto to stay clickable`);
  }
});

test("ChatPanel and App wire deterministic batch approve/reject without requiring an LLM turn", () => {
  const chatPanel = fs.readFileSync(path.resolve("web/src/ChatPanel.tsx"), "utf8");
  const app = fs.readFileSync(path.resolve("web/src/App.tsx"), "utf8");
  const ops = fs.readFileSync(path.resolve("web/src/OpsModal.tsx"), "utf8");

  assert.match(chatPanel, /onApproveAll\?:/);
  assert.match(chatPanel, /onRejectAll\?:/);
  assert.match(chatPanel, /runPendingDecision\("approve"\)/);
  assert.match(chatPanel, /runPendingDecision\("reject"\)/);
  assert.match(chatPanel, /disabled=\{pendingAction !== null \|\| \(!onApproveAll && streaming\)\}/);

  assert.match(app, /approveAllOutboxMessages/);
  assert.match(app, /rejectAllOutboxMessages/);
  assert.match(app, /onApproveAll=\{\(\) => handleBatchOutbox\(true\)\}/);
  assert.match(app, /onRejectAll=\{\(\) => handleBatchOutbox\(false\)\}/);

  assert.match(ops, /getOutbox\("pending_approval",\s*200\)/);
  assert.match(ops, /decideAll\(true\)/);
  assert.match(ops, /decideAll\(false\)/);
});

test("POST /api/outbox/approve-all and /api/outbox/reject-all atomically process >20 pending items", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-batch-outbox-"));
  const notifier = createMemoryNotifier();
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier, autoBackup: false, demoRunMs: 0 });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Seed 25 pending_approval messages + 1 normal draft so batch exceeding default limit=20 is verified
    for (let i = 1; i <= 25; i += 1) {
      notifyNow(store, {
        title: `待审消息 #${i}`,
        body: `内容 ${i}`,
        requiresApproval: true,
      });
    }
    const alreadyDraft = notifyNow(store, {
      title: "普通草稿",
      body: "无需审批",
      requiresApproval: false,
    });

    assert.equal(outboxStats(store).pendingApproval, 25);

    const approveRes = await fetch(`${baseUrl}/api/outbox/approve-all`, { method: "POST" });
    assert.equal(approveRes.status, 200);
    const approveJson = (await approveRes.json()) as {
      ok: boolean;
      count: number;
      stats: { draft: number; pendingApproval: number };
    };
    assert.equal(approveJson.ok, true);
    assert.equal(approveJson.count, 25);
    assert.equal(approveJson.stats.pendingApproval, 0);

    // Idempotent second call when nothing is pending
    const approveAgain = await fetch(`${baseUrl}/api/outbox/approve-all`, { method: "POST" });
    const approveAgainJson = (await approveAgain.json()) as { count: number };
    assert.equal(approveAgainJson.count, 0);

    // approve-all wakes the runtime, which may already drain part of the batch;
    // keep draining until nothing is left and count delivered rows in the DB.
    for (let round = 0; round < 5 && outboxStats(store).draft > 0; round += 1) {
      await drainOutbox(store, notifier, {
        now: new Date(Date.now() + 120_000),
        windowMs: 90_000,
      });
    }
    assert.equal(listOutbox(store, 200, "sent").length, 26, "all 25 approved messages + 1 existing draft delivered");
    assert.ok(listOutbox(store, 50, "sent").some((row) => row.id === alreadyDraft.id));

    // Seed another 5 pending_approval messages and reject all
    for (let i = 1; i <= 5; i += 1) {
      notifyNow(store, {
        title: `待拒消息 #${i}`,
        body: `拒绝内容 ${i}`,
        requiresApproval: true,
      });
    }
    assert.equal(outboxStats(store).pendingApproval, 5);

    const rejectRes = await fetch(`${baseUrl}/api/outbox/reject-all`, { method: "POST" });
    assert.equal(rejectRes.status, 200);
    const rejectJson = (await rejectRes.json()) as {
      ok: boolean;
      count: number;
      stats: { pendingApproval: number };
    };
    assert.equal(rejectJson.ok, true);
    assert.equal(rejectJson.count, 5);
    assert.equal(rejectJson.stats.pendingApproval, 0);
    assert.equal(listOutbox(store, 50, "rejected").length, 5);

    // Direct helper unit check
    notifyNow(store, { title: "单测批准", body: "ok", requiresApproval: true });
    assert.equal(approveAllOutbox(store), 1);
    notifyNow(store, { title: "单测拒绝", body: "no", requiresApproval: true });
    assert.equal(rejectAllOutbox(store), 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
