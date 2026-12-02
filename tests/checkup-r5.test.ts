import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store } from "../server/store.js";
import { fetchWechatItems, parseWechatArchive } from "../server/plugins/builtin/wechat.js";
import { fetchAlipayItems, parseAlipayCsv } from "../server/plugins/builtin/alipay.js";
import { parseArxivFeed } from "../server/plugins/builtin/arxiv.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS } from "../server/plugins/registry.js";
import { originGuard } from "../server/http.js";
import { buildExport } from "../server/export.js";
import { searchAll } from "../server/search.js";
import { claimNextTask, completeTask, reconcileTasks } from "../server/queue.js";
import { parseInlineTokens, parseMarkdownBlocks } from "../web/src/markdown-model.js";
import { rankPending } from "../server/volume.js";

function tempDir(prefix = "heron-r5-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function tempStore(prefix = "heron-r5-"): { store: Store; dir: string } {
  const dir = tempDir(prefix);
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("R5-01: WeChat parser supports bracketed [time] sender headers and scans newest archives past alphabetical cap", async () => {
  const parsed = parseWechatArchive({
    relativePath: "研发群.txt",
    text: "[2026-11-30 21:00:00] 张三\n明天上午十点评审\n\n[2026-11-30 21:05:00] 李四\n收到",
  });
  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[0].at, "2026-11-30 21:00:00");
  assert.equal(parsed.messages[0].sender, "张三");
  assert.equal(parsed.messages[0].text, "明天上午十点评审");
  assert.equal(parsed.messages[1].sender, "李四");

  const dir = tempDir("heron-r5-wx-");
  try {
    // Create 205 files alphabetically; make the alphabetically LAST file the newest by mtime.
    const oldTime = new Date("2026-01-01T00:00:00Z");
    const newTime = new Date("2026-11-30T12:00:00Z");
    for (let i = 0; i < 204; i += 1) {
      const file = path.join(dir, `a_${String(i).padStart(3, "0")}.txt`);
      fs.writeFileSync(file, `老消息 ${i}`, "utf8");
      fs.utimesSync(file, oldTime, oldTime);
    }
    const newest = path.join(dir, "z_newest.txt");
    fs.writeFileSync(newest, "张三: 最新关键通知", "utf8");
    fs.utimesSync(newest, newTime, newTime);

    const items = await fetchWechatItems({
      id: "src_wx",
      name: "微信",
      type: "wechat",
      config: { path: dir, maxItems: 3 },
    });
    assert.ok(items.length >= 1);
    assert.match(items[0].title, /z_newest/, "newest archive must not be dropped by alphabetical scan order");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R5-02: Alipay CSV parser ignores single-column preamble mentions, supports 交易号, and finds newest bills past 30 files", async () => {
  const csv = [
    "支付宝交易记录明细查询",
    "注：交易时间以北京时间为准，金额单位为人民币元",
    "交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易号,商家订单号,备注",
    "2026-11-30 10:00:00,餐饮美食,瑞幸咖啡,生椰拿铁,支出,¥18.50,余额宝,交易成功,202611300001,,",
  ].join("\n");
  const rows = parseAlipayCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].counterparty, "瑞幸咖啡");
  assert.equal(rows[0].amount, 18.5);
  assert.equal(rows[0].orderId, "202611300001");

  const dir = tempDir("heron-r5-ali-");
  try {
    const oldTime = new Date("2025-01-01T00:00:00Z");
    const recentIso = new Date(Date.now() - 3600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${recentIso.getFullYear()}-${pad(recentIso.getMonth() + 1)}-${pad(recentIso.getDate())} ${pad(recentIso.getHours())}:${pad(recentIso.getMinutes())}:00`;
    for (let i = 0; i < 35; i += 1) {
      const file = path.join(dir, `2023_${String(i).padStart(2, "0")}.csv`);
      fs.writeFileSync(
        file,
        "交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注\n2023-01-01 10:00:00,其他,旧商户,旧商品,支出,200.00,余额,交易成功,OLD1,,\n",
        "utf8",
      );
      fs.utimesSync(file, oldTime, oldTime);
    }
    const newestFile = path.join(dir, "2026_11_latest.csv");
    fs.writeFileSync(
      newestFile,
      `交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易号,商家订单号,备注\n${stamp},数码电器,苹果商店,Mac 配件,支出,599.00,余额宝,交易成功,NEW999,,\n`,
      "utf8",
    );
    const items = await fetchAlipayItems({
      id: "src_ali",
      name: "支付宝",
      type: "alipay",
      config: { path: dir, minAmount: 100 },
    });
    assert.equal(items.length, 1);
    assert.match(items[0].title, /599\.00/);
    assert.match(items[0].title, /苹果商店/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R5-03: arXiv XML parser unwraps attribute-bearing title and summary nodes without [object Object]", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>http://arxiv.org/abs/2611.12345v1</id>
        <published>2026-11-30T08:00:00Z</published>
        <title type="html">Agentic &lt;b&gt;Memory&lt;/b&gt; Systems</title>
        <summary type="text">A practical study of persistent memory.</summary>
        <link rel="alternate" type="text/html" href="https://arxiv.org/abs/2611.12345v1" />
      </entry>
    </feed>`;
  const items = parseArxivFeed(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "2611.12345v1");
  assert.equal(items[0].title, "Agentic Memory Systems");
  assert.equal(items[0].abstract, "A practical study of persistent memory.");
  assert.equal(items[0].url, "https://arxiv.org/abs/2611.12345v1");
});

test("R5-04: PluginService.update preserves secrets on blank patch, reverts empty number to default, and validates booleans/selects", () => {
  const { store, dir } = tempStore();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("feishu", {
      config: { appId: "cli_1", appSecret: "top-secret-xyz", watchEnabled: true, mode: "ws" },
    });
    // Blank secret must NOT wipe stored appSecret; string "false" must become false; invalid select falls back.
    plugins.update("feishu", {
      config: { appId: "cli_2", appSecret: "", watchEnabled: "false", mode: "bogus-mode" },
    });
    const cfg = plugins.config("feishu");
    assert.equal(cfg.appId, "cli_2");
    assert.equal(cfg.appSecret, "top-secret-xyz", "blank secret patch must keep existing secret");
    assert.equal(cfg.watchEnabled, false, 'string "false" must coerce to boolean false');
    assert.equal(cfg.mode, "auto", "invalid select option must fall back to field default");

    // Clearing a number field ("") must revert to field.default (24), not clamp Number("")=0 to min (1).
    plugins.update("evolution", { config: { intervalHours: 12 } });
    assert.equal(plugins.config("evolution").intervalHours, 12);
    plugins.update("evolution", { config: { intervalHours: "" } });
    assert.equal(plugins.config("evolution").intervalHours, 24);
  } finally {
    cleanup(store, dir);
  }
});

test("R5-05: originGuard rejects non-HTTP schemes even when hostname is localhost", async () => {
  const app = express();
  app.use(originGuard);
  app.post("/write", (_req, res) => res.json({ ok: true }));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}`;

    const badFile = await fetch(`${base}/write`, { method: "POST", headers: { origin: "file://localhost" } });
    assert.equal(badFile.status, 403);

    const badFtp = await fetch(`${base}/write`, { method: "POST", headers: { origin: "ftp://127.0.0.1" } });
    assert.equal(badFtp.status, 403);

    const okHttp = await fetch(`${base}/write`, { method: "POST", headers: { origin: "http://localhost:5173" } });
    assert.equal(okHttp.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("R5-06: buildExport safely falls back on NaN, zero, or negative days and invalid Date", () => {
  const { store, dir } = tempStore();
  try {
    const now = new Date("2026-11-30T10:00:00.000Z");
    const rNan = buildExport(store, { days: Number.NaN, now });
    const rZero = buildExport(store, { days: 0, now });
    const rNeg = buildExport(store, { days: -10, now });
    const rBadNow = buildExport(store, { days: 7, now: new Date("invalid") });

    assert.equal(rNan.rangeDays, 30);
    assert.equal(rZero.rangeDays, 30);
    assert.equal(rNeg.rangeDays, 30);
    assert.equal(rBadNow.rangeDays, 7);
    assert.match(rNan.markdown, /范围：最近 30 天/);
  } finally {
    cleanup(store, dir);
  }
});

test("R5-07: searchAll clamps negative, zero, NaN, and oversized limits to prevent unbounded SQLite scans", () => {
  const { store, dir } = tempStore();
  try {
    const monitor = store.addMonitor({ name: "M", intent: "i", sourceIds: ["arxiv-ai"] });
    for (let i = 0; i < 20; i += 1) {
      store.insertTask({
        monitorId: monitor.id,
        sourceId: "arxiv-ai",
        sourceName: "arXiv",
        externalId: `id_${i}`,
        title: `needle paper ${i}`,
        url: `https://example.com/${i}`,
      });
    }
    const neg = searchAll(store, "needle", -1);
    assert.equal(neg.tasks.length, 15, "negative limit must fall back to default 15 instead of SQLite unlimited");

    const zero = searchAll(store, "needle", 0);
    assert.equal(zero.tasks.length, 15);

    const nan = searchAll(store, "needle", Number.NaN);
    assert.equal(nan.tasks.length, 15);

    const small = searchAll(store, "needle", 3);
    assert.equal(small.tasks.length, 3);
  } finally {
    cleanup(store, dir);
  }
});

test("R5-08: reconcileTasks refreshes parent session on lease expiry and completeTask never resurrects cancelled tasks", () => {
  const { store, dir } = tempStore();
  try {
    const monitor = store.addMonitor({ name: "长时监控", intent: "i", sourceIds: ["arxiv-ai"] });
    const task = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "exp_1",
      title: "Expired Lease Task",
      url: "https://example.com/1",
    })!;
    const session = store.createSession({ monitorId: monitor.id, title: "长时监控批次", taskIds: [task.id] });
    store.assignTasksToSession([task.id], session.id);
    const claimed = claimNextTask(store, "runtime:1", { leaseMs: 10_000 })!;
    assert.equal(claimed.sessionId, session.id);
    store.refreshSession(session.id);
    assert.equal(store.getSession(session.id)?.status, "running");

    // Simulate worker death on final attempt.
    store.updateTask(claimed.id, {
      attempts: 3,
      leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const rec = reconcileTasks(store, new Date(), 3);
    assert.equal(rec.failed, 1);
    assert.equal(
      store.getSession(session.id)?.status,
      "partial",
      "parent session must refresh from running to partial after lease expiry fails its only task",
    );

    // Cancelled task must not be overwritten by a late worker result.
    const t2 = store.insertTask({
      monitorId: monitor.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "cancel_race",
      title: "Cancelled Mid-flight",
      url: "https://example.com/2",
    })!;
    claimNextTask(store, "runtime:1", { leaseMs: 10_000 });
    store.updateTask(t2.id, { status: "cancelled", cancelReason: "monitor_deleted" });
    const after = completeTask(store, t2.id, { status: "done", summary: "late summary" });
    assert.equal(after?.status, "cancelled");
    assert.equal(store.getTask(t2.id)?.status, "cancelled");
    assert.equal(store.getTask(t2.id)?.summary, undefined);
  } finally {
    cleanup(store, dir);
  }
});

test("R5-09: Markdown parser separates adjacent unordered/ordered lists and preserves ** inside inline code", () => {
  const blocks = parseMarkdownBlocks("- alpha\n- beta\n1. one\n2. two\n- tail");
  assert.deepEqual(blocks, [
    { type: "list", ordered: false, items: ["alpha", "beta"] },
    { type: "list", ordered: true, items: ["one", "two"] },
    { type: "list", ordered: false, items: ["tail"] },
  ]);

  const tokens = parseInlineTokens("用 `a ** b` 和 `c ** d` 以及 **重点**");
  assert.deepEqual(tokens, [
    { type: "text", text: "用 " },
    { type: "code", text: "a ** b" },
    { type: "text", text: " 和 " },
    { type: "code", text: "c ** d" },
    { type: "text", text: " 以及 " },
    { type: "bold", text: "重点" },
  ]);
});

test("R5-10: rankPending falls back to discoveredAt when publishedAt is malformed", () => {
  const ranked = rankPending([
    {
      sourceId: "s1",
      sourceName: "RSS",
      externalId: "old_valid",
      title: "Old Item",
      url: "https://example.com/old",
      publishedAt: "2026-10-01T00:00:00.000Z",
      discoveredAt: "2026-10-01T00:01:00.000Z",
    },
    {
      sourceId: "s1",
      sourceName: "RSS",
      externalId: "new_bad_pub",
      title: "Fresh Item with Bad Date",
      url: "https://example.com/new",
      publishedAt: "not-a-valid-date",
      discoveredAt: "2026-11-30T10:00:00.000Z",
    },
  ]);
  assert.equal(ranked[0].externalId, "new_bad_pub");
  assert.equal(ranked[1].externalId, "old_valid");
});
