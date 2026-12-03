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
import { ingestItems, listEvents, sanitizeEventUrl } from "../server/events.js";
import { chatTools } from "../server/pi.js";
import { createMemoryNotifier } from "../server/outbox.js";

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("P0-R13-1: MonitorEditor preserves continuous preset fields, guards NaN, and omits tools when all tools are selected", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "web", "src", "MonitorEditor.tsx"), "utf8");

  assert.match(src, /const clampInt = \(value: number, fallback: number, min: number, max: number\) =>/);
  assert.match(src, /tools:\s*tools\.length === TOOLS\.length \? \[\] : tools/);
  assert.match(
    src,
    /setCustom\(\(current\) => \(\{\s*\.\.\.\(current\.mode === "continuous" \? current : PRESETS\.continuous\),\s*topK: Number\(event\.target\.value\),/,
  );
  assert.match(
    src,
    /setCustom\(\(current\) => \(\{\s*\.\.\.\(current\.mode === "continuous" \? current : PRESETS\.continuous\),\s*maxTasksPerDay: Number\(event\.target\.value\),/,
  );
});

test("P0-R13-2: OpsModal clears flash timers, reloads memory after raw save, guards blank edits, and refreshes active live tabs", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "web", "src", "OpsModal.tsx"), "utf8");

  assert.match(src, /const noticeTimerRef = useRef<number \| undefined>\(undefined\);/);
  assert.match(src, /if \(noticeTimerRef\.current\) window\.clearTimeout\(noticeTimerRef\.current\);/);
  assert.match(src, /const \[next, box, pendingBox, exported, nextSchedules\] = await Promise\.all\(/);
  assert.match(src, /if \(tab === "runs" \|\| tab === "tools" \|\| tab === "sources"\)/);
  assert.match(src, /if \(!editing \|\| !editing\.text\.trim\(\)\) return;/);
  assert.match(src, /await saveMemory\(\{ raw: profileDraft \}\);\s*await reloadMemory\(\);\s*refresh\(\);/);
});

test("P0-R13-3: central inbox ingress and manual task endpoints neutralize dangerous URL schemes", async () => {
  assert.equal(sanitizeEventUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeEventUrl("DATA:text/html,<script>alert(1)</script>"), "");
  assert.equal(sanitizeEventUrl("vbscript:msgbox(1)"), "");
  assert.equal(sanitizeEventUrl("blob:https://example.com/123"), "");
  assert.equal(sanitizeEventUrl("https://example.com/ok"), "https://example.com/ok");
  assert.equal(sanitizeEventUrl("imap://INBOX/101"), "imap://INBOX/101");

  const dir = mkTempDir("heron-p0r13-url-");
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const source = store.getSource("arxiv-ai")!;
    ingestItems(store, source, [
      { externalId: "bad-1", title: "Bad URL Event", url: "javascript:alert(1)" },
      { externalId: "ok-1", title: "Good URL Event", url: "https://arxiv.org/abs/2612.00001" },
      { externalId: "imap-1", title: "IMAP Event", url: "imap://INBOX/42" },
    ]);
    const events = listEvents(store, 10);
    assert.equal(events.find((e) => e.dedupeKey === "bad-1")?.url, "");
    assert.equal(events.find((e) => e.dedupeKey === "ok-1")?.url, "https://arxiv.org/abs/2612.00001");
    assert.equal(events.find((e) => e.dedupeKey === "imap-1")?.url, "imap://INBOX/42");

    // POST /api/tasks rejects javascript: and file:// URLs, accepts https://.
    const badRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "阅读这个链接", url: "javascript:alert(1)" }),
    });
    assert.equal(badRes.status, 400);

    const fileRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "阅读本地文件", url: "file:///etc/passwd" }),
    });
    assert.equal(fileRes.status, 400);

    const goodRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "阅读报告", url: "https://example.com/report" }),
    });
    assert.equal(goodRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    runtime.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-R13-4: chat create_monitor, add_calendar_source, and create_task validate inputs before mutating state", async () => {
  const dir = mkTempDir("heron-p0r13-pi-");
  const store = new Store(dir);
  try {
    const tools = chatTools({
      getState: () => store.state,
      save: () => store.saveConfig(),
      createMonitor: (input) => store.addMonitor(input as any),
      updateMonitor: (id, patch) => store.updateMonitor(id, patch),
      addSource: (input) => store.addSource(input),
      listPendingApprovals: () => [],
      decideApproval: () => undefined,
      readProfile: () => ({ profile: "" }),
      updateProfile: () => "",
      buildDigest: () => "",
      getTask: (id) => store.getTask(id),
      createTask: (input) => store.createManualTask(input),
    });

    const addCal = tools.find((t) => t.name === "add_calendar_source")!;
    const createMon = tools.find((t) => t.name === "create_monitor")!;
    const createTask = tools.find((t) => t.name === "create_task")!;

    const emptyCal = (await addCal.execute("1", { name: "   ", url: "https://example.com/a.ics" })) as { isError?: boolean };
    assert.equal(emptyCal.isError, true);

    const initialSources = store.listSources().length;

    // Unknown tool in create_monitor must fail BEFORE creating an orphan inline source.
    const badToolMon = (await createMon.execute("2", {
      name: "新监控",
      intent: "关注最新进展",
      source: { type: "rss", name: "Orphan Feed", url: "https://example.com/feed.xml" },
      tools: ["hallucinated_tool"],
    })) as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(badToolMon.isError, true);
    assert.match(badToolMon.content[0].text, /未知工具/);
    assert.equal(store.listSources().length, initialSources, "failed create_monitor must not leave orphan source");

    // Blank name / intent rejected.
    const blankName = (await createMon.execute("3", {
      name: "  ",
      intent: "valid intent",
      sourceIds: ["arxiv-ai"],
    })) as { isError?: boolean };
    assert.equal(blankName.isError, true);

    // Duplicate sourceIds deduplicated cleanly.
    const dedupMon = (await createMon.execute("4", {
      name: "去重监控",
      intent: "关注大模型",
      sourceIds: ["arxiv-ai", "arxiv-ai"],
      tools: ["web_fetch", "web_fetch"],
    })) as { isError?: boolean };
    assert.equal(dedupMon.isError, false);
    const saved = store.listMonitors().find((m) => m.name === "去重监控")!;
    assert.deepEqual(saved.sourceIds, ["arxiv-ai"]);
    assert.deepEqual(saved.tools, ["web_fetch"]);

    // create_task rejects javascript: URL.
    const badTask = (await createTask.execute("5", {
      instruction: "检查链接",
      url: "javascript:alert(1)",
    })) as { isError?: boolean };
    assert.equal(badTask.isError, true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
