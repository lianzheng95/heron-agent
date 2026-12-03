import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { findRelatedTasks } from "../server/related.js";
import { createMemoryNotifier } from "../server/outbox.js";

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("P0-R11-1: findRelatedTasks does not falsely match unrelated tasks with empty externalId as same_item", () => {
  const dir = mkTempDir("heron-p0r11-rel-");
  const store = new Store(dir);
  try {
    const manual1 = store.createManualTask({
      title: "今日北京天气与穿衣建议",
      instruction: "查一下北京今天天气",
    });
    store.updateTask(manual1.id, {
      status: "done",
      summary: "北京晴，12℃。",
      finishedAt: new Date("2026-12-01T08:00:00Z").toISOString(),
    });
    // Force empty external_id to mirror legacy/empty manual or webhook items.
    store.db.run("UPDATE tasks SET external_id = '' WHERE id = ?", manual1.id);

    const manual2 = store.createManualTask({
      title: "整理 React 19 升级风险清单",
      instruction: "列出 React 19 破坏性变更",
    });
    store.db.run("UPDATE tasks SET external_id = '' WHERE id = ?", manual2.id);

    const reloaded2 = store.getTask(manual2.id)!;
    const related = findRelatedTasks(store, reloaded2, 5);
    assert.equal(related.length, 0, "unrelated empty-externalId tasks must never match as same_item");

    // Non-empty matching externalId still resolves as same_item with score 1.
    const source = store.getSource("arxiv-ai")!;
    const t1 = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "arxiv:2612.00042",
      title: "Paper Alpha",
      url: "https://arxiv.org/abs/2612.00042",
    })!;
    store.updateTask(t1.id, {
      status: "done",
      summary: "Summary A",
      finishedAt: new Date("2026-12-01T09:00:00Z").toISOString(),
    });
    const t2 = store.insertTask({
      sourceId: source.id,
      sourceName: source.name,
      externalId: "arxiv:2612.00042",
      title: "Completely Different Title",
      url: "https://arxiv.org/abs/2612.00042",
    })!;
    const sameMatches = findRelatedTasks(store, t2, 5);
    assert.equal(sameMatches.length, 1);
    assert.equal(sameMatches[0].reason, "same_item");
    assert.equal(sameMatches[0].score, 1);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-R11-2: PUT /api/monitors/:id resets omitted tools and output to defaults instead of retaining stale values", async () => {
  const dir = mkTempDir("heron-p0r11-put-");
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const createRes = await fetch(`${base}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "重置测试",
        intent: "关注 AI Agent 进展",
        sourceIds: ["arxiv-ai"],
        tools: ["web_fetch"],
        output: { channel: "webhook", webhookUrl: "https://hooks.example.com/test", notify: "approval" },
      }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      monitor: { id: string; tools?: string[]; output?: { channel: string; notify: string; webhookUrl?: string } };
    };
    assert.deepEqual(created.monitor.tools, ["web_fetch"]);
    assert.equal(created.monitor.output?.channel, "webhook");
    assert.equal(created.monitor.output?.notify, "approval");

    // Full PUT replace omitting tools and output must reset them to unrestricted tools & default local output.
    const putRes = await fetch(`${base}/api/monitors/${encodeURIComponent(created.monitor.id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "重置测试",
        enabled: true,
        sourceIds: ["arxiv-ai"],
        intent: "关注 AI Agent 进展",
      }),
    });
    assert.equal(putRes.status, 200);
    const replaced = (await putRes.json()) as {
      monitor: { tools?: string[]; output?: { channel: string; notify: string; webhookUrl?: string } };
    };
    assert.equal(replaced.monitor.tools, undefined, "omitting tools in PUT should clear restricted tool bundle");
    assert.deepEqual(replaced.monitor.output, { channel: "local", notify: "always" });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-R11-3: OnboardingChat, OwnerSettings, ProfileEditor, and FeishuSettings handle errors and sync state", () => {
  const appSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "App.tsx"), "utf8");
  const onboardingSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "OnboardingChat.tsx"), "utf8");
  const settingsSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "SettingsModal.tsx"), "utf8");

  // OnboardingChat restores input on error and refreshes bootstrap onDone.
  assert.match(onboardingSrc, /catch \(err\) \{\s*setInput\(text\);\s*setError/);
  assert.match(appSrc, /setOnboardingDismissed\(true\);\s*setOnboardingOpen\(false\);\s*void refresh\(\);/);

  // OwnerSettings syncs timezone & notifies ProfileEditor via profileVersion; unbind has error handling.
  assert.match(settingsSrc, /setTimezone\(imported\.timezone \?\? ""\);/);
  assert.match(settingsSrc, /onProfileChanged\?\.\(\);/);
  assert.match(settingsSrc, /const removeBinding = async \(/);
  assert.match(settingsSrc, /reloadKey = 0/);
  assert.match(settingsSrc, /disabled=\{busy \|\| !editing\.text\.trim\(\)\}/);
  assert.match(settingsSrc, /return "已解除飞书身份绑定。";/);
});

test("P0-R11-4: MonitorsModal guards empty sourceIds and surfaces validation errors; MonitorConfigCard uses inline share error", () => {
  const modalSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "MonitorsModal.tsx"), "utf8");
  const cardSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "MonitorConfigCard.tsx"), "utf8");

  assert.match(modalSrc, /const selectableSources = useMemo\(/);
  assert.match(modalSrc, /const validMonitorSources = useMemo\(/);
  assert.match(modalSrc, /setSourceError\("请填写来源名称。"\)/);
  assert.match(modalSrc, /setSourceError\("请填写合法的 http\(s\):\/\/ 订阅地址。"\)/);
  assert.match(modalSrc, /setCalendarError\("请填写合法的 http\(s\):\/\/ ICS 订阅地址。"\)/);
  assert.match(cardSrc, /setError\(`导出失败：\$\{err\.message\}`\)/);
  assert.doesNotMatch(cardSrc, /window\.alert\(/);
});
