import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "../server/plugins/registry.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  decodeRfc2047,
  fetchMailArchiveSourceItems,
  parseEmlMessage,
  parseMboxMessages,
  scanMailArchiveFiles,
  testMailArchiveConnection,
} from "../server/plugins/builtin/mail-archive.js";

function tempEnv(prefix = "heron-mail-"): { store: Store; dir: string; mailDir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const mailDir = path.join(dir, "mail");
  fs.mkdirSync(mailDir, { recursive: true });
  return { store: new Store(dir), dir, mailDir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("mail_archive plugin: decodeRfc2047 decodes Base64, Quoted-Printable, and adjacent Chinese encoded words", () => {
  const b64Part1 = Buffer.from("十二月", "utf8").toString("base64");
  const b64Part2 = Buffer.from("云账单通知", "utf8").toString("base64");
  assert.equal(decodeRfc2047(`=?UTF-8?B?${b64Part1}?=  =?UTF-8?B?${b64Part2}?=`), "十二月云账单通知");
  assert.equal(decodeRfc2047("=?UTF-8?Q?Hello_World=21?="), "Hello World!");
  assert.equal(decodeRfc2047("Plain ASCII Subject"), "Plain ASCII Subject");
});

test("mail_archive plugin: parseEmlMessage extracts multipart MIME body, Base64/QP encodings, and attachment filenames", () => {
  const subjB64 = Buffer.from("AWS 账单明细", "utf8").toString("base64");
  const plainB64 = Buffer.from("本月账单总额 $42.50，请于 12 月 10 日前核对。", "utf8").toString("base64");
  const eml = [
    `From: Billing Team <billing@cloud.example>`,
    `To: owner@example.com`,
    `Subject: =?UTF-8?B?${subjB64}?=`,
    `Message-ID: <bill-2026-12@cloud.example>`,
    `Date: Mon, 30 Nov 2026 09:00:00 +0000`,
    `Content-Type: multipart/mixed; boundary="mix_b"`,
    ``,
    `--mix_b`,
    `Content-Type: multipart/alternative; boundary="alt_b"`,
    ``,
    `--alt_b`,
    `Content-Type: text/plain; charset="utf-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    plainB64,
    `--alt_b`,
    `Content-Type: text/html; charset="utf-8"`,
    ``,
    `<p>HTML fallback</p>`,
    `--alt_b--`,
    `--mix_b`,
    `Content-Type: application/pdf; name="invoice-2026-12.pdf"`,
    `Content-Disposition: attachment; filename="invoice-2026-12.pdf"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    `JVBERi0xLjQK`,
    `--mix_b--`,
  ].join("\r\n");

  const parsed = parseEmlMessage(eml, "invoice.eml");
  assert.ok(parsed);
  assert.equal(parsed.subject, "AWS 账单明细");
  assert.equal(parsed.from, "Billing Team <billing@cloud.example>");
  assert.equal(parsed.messageId, "bill-2026-12@cloud.example");
  assert.match(parsed.body, /\$42\.50/);
  assert.deepEqual(parsed.attachments, ["invoice-2026-12.pdf"]);

  // HTML-only email falls back to stripped HTML.
  const htmlOnly = [
    `From: news@example.com`,
    `Subject: Weekly Digest`,
    `Content-Type: text/html; charset=utf-8`,
    `Content-Transfer-Encoding: quoted-printable`,
    ``,
    `<h1>Top Story</h1><p>Hello=20World</p>`,
  ].join("\n");
  const htmlParsed = parseEmlMessage(htmlOnly, "digest.eml");
  assert.ok(htmlParsed);
  assert.match(htmlParsed.body, /Top Story/);
  assert.match(htmlParsed.body, /Hello World/);

  // Random non-email file is ignored cleanly.
  assert.equal(parseEmlMessage("just some plain text without email headers", "notes.eml"), undefined);
});

test("mail_archive plugin: parseMboxMessages splits multiple messages and unescapes >From lines", () => {
  const mbox = [
    `From alice@example.com Mon Nov 30 08:00:00 2026`,
    `From: Alice <alice@example.com>`,
    `Subject: First Mail`,
    `Message-ID: <m1@example.com>`,
    `Date: Mon, 30 Nov 2026 08:00:00 +0000`,
    ``,
    `Hello team,`,
    `>From here we ship v1.`,
    ``,
    `From bob@example.com Tue Dec 01 09:00:00 2026`,
    `From: Bob <bob@example.com>`,
    `Subject: Second Mail`,
    `Message-ID: <m2@example.com>`,
    `Date: Tue, 01 Dec 2026 09:00:00 +0000`,
    ``,
    `Meeting moved to 14:00.`,
  ].join("\n");

  const msgs = parseMboxMessages(mbox, "inbox.mbox");
  assert.equal(msgs.length, 2);
  // Newest chunk (Second Mail) parsed first.
  assert.equal(msgs[0].subject, "Second Mail");
  assert.equal(msgs[1].subject, "First Mail");
  assert.match(msgs[1].body, /From here we ship v1/);
  assert.notEqual(msgs[0].id, msgs[1].id);
});

test("mail_archive plugin: scanMailArchiveFiles handles directories, single mbox files, hidden dirs, and escaping symlinks", () => {
  const { store, dir, mailDir } = tempEnv();
  try {
    fs.mkdirSync(path.join(mailDir, ".hidden"), { recursive: true });
    fs.writeFileSync(path.join(mailDir, ".hidden", "skip.eml"), "From: a@b\nSubject: skip\n\nhi", "utf8");
    const mboxFile = path.join(mailDir, "archive.mbox");
    fs.writeFileSync(mboxFile, "From a@b Mon Nov 30 08:00:00 2026\nFrom: a@b\nSubject: ok\n\nhi", "utf8");
    fs.writeFileSync(path.join(mailDir, "ignore.txt"), "not mail", "utf8");

    const outside = path.join(dir, "secret.eml");
    fs.writeFileSync(outside, "From: s@s\nSubject: secret\n\nsecret", "utf8");
    try {
      fs.symlinkSync(outside, path.join(mailDir, "escape.eml"));
    } catch {
      // Symlink creation may require privilege on some Windows hosts.
    }

    const dirFiles = scanMailArchiveFiles(mailDir);
    assert.deepEqual(
      dirFiles.map((f) => f.relativePath),
      ["archive.mbox"],
    );

    const single = scanMailArchiveFiles(mboxFile);
    assert.equal(single.length, 1);
    assert.equal(single[0].kind, "mbox");

    assert.throws(() => scanMailArchiveFiles(path.join(mailDir, "ignore.txt")), /\.eml \/ \.mbox/);
  } finally {
    cleanup(store, dir);
  }
});

test("mail_archive plugin: source fetch, tools, connection test, prompt isolation, hot-disable, and monitor-config parity", async () => {
  const { store, dir, mailDir } = tempEnv();
  try {
    assert.equal(pluginForSourceType("mail_archive")?.id, "mail_archive");
    assert.equal(sourceLabel("mail_archive", "Mail"), "邮件归档");

    fs.writeFileSync(
      path.join(mailDir, "bill.eml"),
      [
        "From: Cloud Billing <billing@cloud.example>",
        "Subject: November Invoice",
        "Message-ID: <inv-1@cloud.example>",
        "Date: Mon, 30 Nov 2026 10:00:00 +0000",
        "",
        "Total due: $99.00",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(mailDir, "hr.eml"),
      [
        "From: HR <hr@company.example>",
        "Subject: Annual Review Schedule",
        "Message-ID: <hr-1@company.example>",
        "Date: Tue, 01 Dec 2026 02:00:00 +0000",
        "",
        "Please submit self-review by Friday.",
      ].join("\n"),
      "utf8",
    );

    // Sender & keyword filtering on source fetch.
    const filtered = fetchMailArchiveSourceItems({ config: { path: mailDir, sender: "billing@" } }, {});
    assert.equal(filtered.length, 1);
    assert.match(filtered[0].externalId, /^mail:[0-9a-f]{20}$/);
    assert.match(filtered[0].title, /November Invoice/);

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    assert.equal(plugins.enabled("mail_archive"), false);
    const blocked = await executeTool(store, { allowedTools: ["mail_recent"] }, "mail_recent", {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("mail_archive", { enabled: true });
    const src = store.addSource({ name: "Local Mail", type: "mail_archive", config: { path: mailDir } });

    const testRes = await testMailArchiveConnection({ store, config: plugins.config("mail_archive") });
    assert.equal(testRes.ok, true);
    assert.match(testRes.message, /Annual Review Schedule/);

    const recentRes = await executeTool(store, { allowedTools: plugins.availableToolNames() }, "mail_recent", { limit: 5 });
    assert.equal(recentRes.isError, false);
    assert.match(recentRes.content[0].text, /Annual Review Schedule/);
    assert.match(recentRes.content[0].text, /November Invoice/);

    const searchRes = await executeTool(store, { allowedTools: plugins.availableToolNames() }, "mail_search", {
      query: "$99.00",
    });
    assert.equal(searchRes.isError, false);
    assert.match(searchRes.content[0].text, /November Invoice/);

    const emptySearch = await executeTool(store, { allowedTools: plugins.availableToolNames() }, "mail_search", {});
    assert.equal(emptySearch.isError, true);

    const mailPrompts = plugins.workerInstructionsFor("mail_archive", plugins.availableToolNames()).join("\n");
    assert.match(mailPrompts, /本地邮件归档插件/);
    assert.doesNotMatch(mailPrompts, /Notion 页面与数据库插件|GitHub 仓库动态插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /本地邮件归档插件/);

    const monitor = store.addMonitor({ name: "Watch Mail", intent: "invoices & schedules", sourceIds: [src.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [src.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["mail_recent", "mail_search"],
      }),
      monitor as any,
      [src as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("mail_archive plugin: POST /api/plugins/mail_archive/sources and POST /api/sources enforce enabled state and required path", async () => {
  const { store, dir, mailDir } = tempEnv();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const disabled = await fetch(`${base}/api/plugins/mail_archive/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mail", path: mailDir }),
    });
    assert.equal(disabled.status, 409);

    runtime.updatePlugin("mail_archive", { enabled: true });

    const missing = await fetch(`${base}/api/plugins/mail_archive/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mail" }),
    });
    assert.equal(missing.status, 400);

    const okPlugin = await fetch(`${base}/api/plugins/mail_archive/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Takeout", path: mailDir, sender: "billing@", maxItems: 50 }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "mail_archive");
    assert.equal(body1.source.config.sender, "billing@");
    assert.equal(body1.source.config.maxItems, 30);

    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mail Generic", type: "mail_archive", path: mailDir, query: "Invoice" }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "mail_archive");
    assert.equal(body2.source.config.query, "Invoice");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
