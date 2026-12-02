import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { Duplex } from "node:stream";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import {
  IMAP_PRESETS,
  ImapClient,
  ImapError,
  decodeMimeWords,
  fetchImapMailSourceItems,
  fetchImapMessages,
  imapMailPlugin,
  imapMessageToSourceItem,
  normalizeImapPreset,
  parseImapFetchResponses,
  quoteImapString,
  resolveImapConfig,
  runImapSession,
  sanitizeImapValue,
  testImapMailConnection,
  type ImapConnectFn,
} from "../server/plugins/builtin/imap-mail.js";

function tempStore(prefix = "heron-imap-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

type ImapCommandHandler = (
  tag: string,
  command: string,
  socket: MockImapDuplex,
) => string | string[] | void;

class MockImapDuplex extends Duplex {
  readonly receivedLines: string[] = [];
  private pending = "";
  private greetingSent = false;
  private readonly greeting: string;
  private readonly handler: ImapCommandHandler;

  constructor(handler: ImapCommandHandler, greeting = "* OK IMAP4rev1 Service Ready\r\n") {
    super();
    this.handler = handler;
    this.greeting = greeting;
  }

  setTimeout(_ms?: number): this {
    return this;
  }

  override _read(): void {
    if (!this.greetingSent) {
      this.greetingSent = true;
      if (this.greeting) {
        this.push(Buffer.from(this.greeting, "utf8"));
      }
    }
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
    this.pending += text;
    let idx: number;
    while ((idx = this.pending.indexOf("\r\n")) >= 0) {
      const line = this.pending.slice(0, idx);
      this.pending = this.pending.slice(idx + 2);
      this.receivedLines.push(line);
      const spaceIdx = line.indexOf(" ");
      const tag = spaceIdx > 0 ? line.slice(0, spaceIdx) : line;
      const command = spaceIdx > 0 ? line.slice(spaceIdx + 1) : "";
      const reply = this.handler(tag, command, this);
      if (typeof reply === "string") {
        this.push(Buffer.from(reply, "utf8"));
      } else if (Array.isArray(reply)) {
        for (const piece of reply) {
          this.push(Buffer.from(piece, "utf8"));
        }
      }
    }
    callback();
  }
}

function buildFetchLiteral(seq: number, uid: string, rawHeaders: string, rawBody: string): string {
  const hdrLen = Buffer.byteLength(rawHeaders, "utf8");
  const bodyLen = Buffer.byteLength(rawBody, "utf8");
  return `* ${seq} FETCH (UID ${uid} BODY[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)] {${hdrLen}}\r\n${rawHeaders} BODY[TEXT]<0> {${bodyLen}}\r\n${rawBody})\r\n`;
}

function makeStandardImapHandler(options: {
  exists?: number;
  searchUids?: string[];
  fetchPayloads?: Record<string, { headers: string; body: string }>;
  splitLiteralChunks?: boolean;
  loginOk?: boolean;
  selectOk?: boolean;
  searchOk?: boolean;
  fetchOk?: boolean;
} = {}): ImapCommandHandler {
  const exists = options.exists ?? 12;
  const searchUids = options.searchUids ?? ["101", "102"];
  const fetchPayloads = options.fetchPayloads ?? {};

  return (tag, cmd) => {
    if (cmd.startsWith("LOGIN ")) {
      if (options.loginOk === false) return `${tag} NO AUTHENTICATIONFAILED Invalid credentials\r\n`;
      return `${tag} OK LOGIN completed\r\n`;
    }
    if (cmd.startsWith("ID ")) {
      return `* ID ("name" "mock-imap")\r\n${tag} OK ID completed\r\n`;
    }
    if (cmd.startsWith("SELECT ")) {
      if (options.selectOk === false) return `${tag} NO Mailbox does not exist\r\n`;
      return `* ${exists} EXISTS\r\n* 2 RECENT\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`;
    }
    if (cmd.startsWith("UID SEARCH ")) {
      if (options.searchOk === false) return `${tag} BAD Invalid search syntax\r\n`;
      const uidLine = searchUids.length ? `* SEARCH ${searchUids.join(" ")}\r\n` : `* SEARCH\r\n`;
      return `${uidLine}${tag} OK UID SEARCH completed\r\n`;
    }
    if (cmd.startsWith("UID FETCH ")) {
      if (options.fetchOk === false) return `${tag} NO FETCH error\r\n`;
      const m = /^UID FETCH\s+([\d,]+)\s/.exec(cmd);
      const requested = (m?.[1] ?? "").split(",").filter(Boolean);
      const chunks: string[] = [];
      let seq = 1;
      for (const uid of requested) {
        const payload = fetchPayloads[uid];
        if (!payload) continue;
        const full = buildFetchLiteral(seq, uid, payload.headers, payload.body);
        if (options.splitLiteralChunks) {
          // Split across multiple TCP chunks including mid-literal
          const mid = Math.floor(full.length / 2);
          chunks.push(full.slice(0, mid), full.slice(mid));
        } else {
          chunks.push(full);
        }
        seq += 1;
      }
      chunks.push(`${tag} OK UID FETCH completed\r\n`);
      return chunks;
    }
    if (cmd === "LOGOUT") {
      return `* BYE Logging out\r\n${tag} OK LOGOUT completed\r\n`;
    }
    return `${tag} BAD Unsupported command\r\n`;
  };
}

test("imap_mail plugin: preset resolution, port clamping, and command-injection sanitization", () => {
  assert.equal(normalizeImapPreset("163"), "163");
  assert.equal(normalizeImapPreset("GMAIL"), "gmail");
  assert.equal(normalizeImapPreset("netease_ent"), "netease_ent");
  assert.equal(normalizeImapPreset("unknown-provider"), "163");
  assert.equal(IMAP_PRESETS["163"].sendImapId, true);
  assert.equal(IMAP_PRESETS.gmail.sendImapId, false);

  const cfg163 = resolveImapConfig({ preset: "163", username: "u@163.com", password: "pw" });
  assert.equal(cfg163.host, "imap.163.com");
  assert.equal(cfg163.port, 993);
  assert.equal(cfg163.mailbox, "INBOX");
  assert.equal(cfg163.sendImapId, true);

  const cfgGmail = resolveImapConfig({ preset: "gmail", username: "u@gmail.com", password: "pw", port: 99999 });
  assert.equal(cfgGmail.host, "imap.gmail.com");
  assert.equal(cfgGmail.port, 65535);
  assert.equal(cfgGmail.sendImapId, false);

  // Custom preset with a NetEase host auto-enables RFC 2971 ID handshake
  const cfgCustom126 = resolveImapConfig({
    preset: "custom",
    host: "imap.126.com",
    username: "u@126.com",
    password: "pw",
    mailbox: "Sent\r\nA9999 LOGOUT",
  });
  assert.equal(cfgCustom126.sendImapId, true);
  assert.equal(cfgCustom126.mailbox.includes("\r"), false);
  assert.equal(cfgCustom126.mailbox.includes("\n"), false);

  // Command injection sanitization and RFC 3501 quoting
  assert.equal(sanitizeImapValue("INBOX\r\nA999 LOGOUT\x00\x07\x7f"), "INBOX A999 LOGOUT");
  assert.equal(quoteImapString('a"b\\c\r\nINJECT'), '"a\\"b\\\\c INJECT"');
  assert.equal(quoteImapString("evil\r\nA9999 EXPUNGE\r\n").includes("\r"), false);
  assert.equal(quoteImapString("evil\r\nA9999 EXPUNGE\r\n").includes("\n"), false);
});

test("imap_mail plugin: RFC 2047 decoding, FETCH payload normalization, sorting, and dedupe keys", () => {
  const b64Part1 = Buffer.from("十二月", "utf8").toString("base64");
  const b64Part2 = Buffer.from("信用卡账单", "utf8").toString("base64");
  assert.equal(decodeMimeWords(`=?UTF-8?B?${b64Part1}?=  =?UTF-8?B?${b64Part2}?=`), "十二月信用卡账单");
  assert.equal(decodeMimeWords("=?UTF-8?Q?Alert:_Server_Down=21?="), "Alert: Server Down!");
  assert.equal(decodeMimeWords("=?UTF-8?Q?=E4=B8=AD=E6=96=87?="), "中文");
  assert.equal(decodeMimeWords("=?UNKNOWN-CHARSET-XYZ?B?" + Buffer.from("fallback", "utf8").toString("base64") + "?="), "fallback");
  assert.equal(decodeMimeWords("Plain ASCII Subject"), "Plain ASCII Subject");

  const subjB64 = Buffer.from("月度云服务账单", "utf8").toString("base64");
  const hdr1 = [
    "From: Cloud Billing <billing@cloud.example>",
    "To: alice@163.com",
    `Subject: =?UTF-8?B?${subjB64}?=`,
    "  (2026-12)",
    "Date: Tue, 01 Dec 2026 08:30:00 +0000",
    "Message-ID: <bill-2026-12@cloud.example>",
    "",
  ].join("\r\n");
  const body1 = "<html><body><h1>账单提醒</h1><p>应付金额：=\r\n¥128.00</p></body></html>";

  const hdr2 = [
    "From: ops@company.example",
    "Subject: =?UTF-8?Q?Deploy_OK=21?=",
    "Date: Tue, 01 Dec 2026 09:00:00 +0000",
    "",
  ].join("\r\n");
  const body2 = "Deployment completed successfully.";

  const untagged = [
    "* 2 RECENT",
    buildFetchLiteral(1, "101", hdr1, body1).trimEnd(),
    buildFetchLiteral(2, "105", hdr2, body2).trimEnd(),
    buildFetchLiteral(3, "101", hdr1, "duplicate uid ignored").trimEnd(),
  ];

  const msgs = parseImapFetchResponses(untagged, "INBOX");
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].uid, "105", "newest UID sorts first");
  assert.equal(msgs[0].subject, "Deploy OK!");
  assert.equal(msgs[0].messageId, undefined);

  assert.equal(msgs[1].uid, "101");
  assert.equal(msgs[1].messageId, "bill-2026-12@cloud.example");
  assert.equal(msgs[1].subject, "月度云服务账单 (2026-12)");
  assert.equal(msgs[1].date, "2026-12-01T08:30:00.000Z");
  assert.match(msgs[1].snippet, /账单提醒/);
  assert.doesNotMatch(msgs[1].snippet, /<h1>/);

  const itemWithMsgId = imapMessageToSourceItem(msgs[1]);
  assert.equal(itemWithMsgId.externalId, "imap:INBOX:bill-2026-12@cloud.example");
  assert.equal(itemWithMsgId.url, "imap://INBOX/101");
  assert.match(itemWithMsgId.title, /月度云服务账单/);

  const itemWithUidFallback = imapMessageToSourceItem(msgs[0]);
  assert.equal(itemWithUidFallback.externalId, "imap:INBOX:105");
});

test("imap_mail plugin: mock Duplex session (RFC 2971 ID handshake, chunked literals, injection neutralization, errors, SSRF)", async () => {
  const subjB64 = Buffer.from("验证码通知", "utf8").toString("base64");
  const payloads = {
    "201": {
      headers: `From: Security <sec@service.example>\r\nTo: me@163.com\r\nSubject: =?UTF-8?B?${subjB64}?=\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\nMessage-ID: <otp-201@service.example>\r\n\r\n`,
      body: "您的登录验证码为 849201，5 分钟内有效。",
    },
  };

  // 1) NetEase 163 preset sends RFC 2971 ID command right after LOGIN, handles split literal chunks, and neutralizes CRLF injection
  let lastSocket163: MockImapDuplex | undefined;
  const connect163: ImapConnectFn = async () => {
    lastSocket163 = new MockImapDuplex(
      makeStandardImapHandler({ exists: 5, searchUids: ["201"], fetchPayloads: payloads, splitLiteralChunks: true }),
    );
    return lastSocket163;
  };

  const msgs163 = await fetchImapMessages(
    {
      unseenOnly: true,
      fromFilter: "sec@service.example\r\nA9999 LOGOUT",
      subjectFilter: '验证码"测试',
      query: "849201",
      limit: 10,
    },
    { preset: "163", username: "me@163.com", password: "auth_code_163" },
    { connectImpl: connect163, skipPublicUrlCheck: true },
  );
  assert.equal(msgs163.length, 1);
  assert.equal(msgs163[0].subject, "验证码通知");
  assert.match(msgs163[0].snippet, /849201/);
  assert.ok(lastSocket163);
  assert.ok(
    lastSocket163.receivedLines.some((line) => line.includes('ID ("name" "heron-agent"')),
    "NetEase 163 must send RFC 2971 ID command",
  );
  // Ensure injected LOGOUT was NOT executed as a separate command before real LOGOUT
  const searchLine = lastSocket163.receivedLines.find((line) => line.includes("UID SEARCH"));
  assert.ok(searchLine);
  assert.match(searchLine, /FROM "sec@service\.example A9999 LOGOUT"/);
  assert.match(searchLine, /SUBJECT "验证码\\"测试"/);
  assert.equal(lastSocket163.receivedLines.filter((line) => line.endsWith(" LOGOUT")).length, 1);

  // 2) Gmail preset does NOT send RFC 2971 ID command
  let lastSocketGmail: MockImapDuplex | undefined;
  const connectGmail: ImapConnectFn = async () => {
    lastSocketGmail = new MockImapDuplex(makeStandardImapHandler({ exists: 3, searchUids: [] }));
    return lastSocketGmail;
  };
  const msgsGmail = await fetchImapMessages(
    { unseenOnly: false },
    { preset: "gmail", username: "me@gmail.com", password: "app_password" },
    { connectImpl: connectGmail, skipPublicUrlCheck: true },
  );
  assert.equal(msgsGmail.length, 0);
  assert.ok(lastSocketGmail);
  assert.equal(
    lastSocketGmail.receivedLines.some((line) => line.includes(" ID (")),
    false,
    "Gmail should not send NetEase ID command",
  );
  assert.equal(
    lastSocketGmail.receivedLines.some((line) => line.includes("UID FETCH")),
    false,
    "Empty UID SEARCH must skip UID FETCH",
  );

  // 3) Protocol and validation error handling
  await assert.rejects(
    () => runImapSession(resolveImapConfig({ preset: "163", username: "", password: "pw" }), async () => undefined),
    (err: unknown) => err instanceof ImapError && err.code === "MISSING_CONFIG",
  );
  await assert.rejects(
    () => new ImapClient({ skipPublicUrlCheck: true }).connect("bad host/path", 993),
    (err: unknown) => err instanceof ImapError && err.code === "INVALID_HOST",
  );
  await assert.rejects(
    () =>
      runImapSession(
        resolveImapConfig({ preset: "gmail", username: "u", password: "p" }),
        async () => undefined,
        {
          skipPublicUrlCheck: true,
          connectImpl: async () =>
            new MockImapDuplex((tag, cmd) => (cmd === "LOGOUT" ? `${tag} OK\r\n` : ""), "* BYE Server temporarily unavailable\r\n"),
        },
      ),
    (err: unknown) => err instanceof ImapError && err.code === "GREETING_ERROR",
  );
  await assert.rejects(
    () =>
      runImapSession(
        resolveImapConfig({ preset: "gmail", username: "u", password: "wrong" }),
        async () => undefined,
        {
          skipPublicUrlCheck: true,
          connectImpl: async () => new MockImapDuplex(makeStandardImapHandler({ loginOk: false })),
        },
      ),
    (err: unknown) => err instanceof ImapError && err.code === "AUTH_FAILED",
  );
  await assert.rejects(
    () =>
      fetchImapMessages(
        {},
        { preset: "gmail", username: "u", password: "p" },
        {
          skipPublicUrlCheck: true,
          connectImpl: async () => new MockImapDuplex(makeStandardImapHandler({ selectOk: false })),
        },
      ),
    (err: unknown) => err instanceof ImapError && err.code === "SELECT_FAILED",
  );
  await assert.rejects(
    () =>
      fetchImapMessages(
        {},
        { preset: "gmail", username: "u", password: "p" },
        {
          skipPublicUrlCheck: true,
          connectImpl: async () => new MockImapDuplex(makeStandardImapHandler({ searchOk: false })),
        },
      ),
    (err: unknown) => err instanceof ImapError && err.code === "SEARCH_FAILED",
  );
  await assert.rejects(
    () =>
      fetchImapMessages(
        {},
        { preset: "gmail", username: "u", password: "p" },
        {
          skipPublicUrlCheck: true,
          connectImpl: async () =>
            new MockImapDuplex(makeStandardImapHandler({ searchUids: ["1"], fetchOk: false })),
        },
      ),
    (err: unknown) => err instanceof ImapError && err.code === "FETCH_FAILED",
  );
  await assert.rejects(
    () =>
      runImapSession(
        resolveImapConfig({ preset: "gmail", username: "u", password: "p" }),
        async (client) => client.command("NOOP"),
        {
          skipPublicUrlCheck: true,
          connectImpl: async () =>
            new MockImapDuplex((tag, cmd) => {
              if (cmd.startsWith("LOGIN ") || cmd === "LOGOUT") return `${tag} OK\r\n`;
              return `* 1 FETCH (BODY[TEXT] {9999999}\r\n`;
            }),
        },
      ),
    (err: unknown) => err instanceof ImapError && err.code === "PROTOCOL_ERROR",
  );

  // 4) SSRF loopback rejection (127.0.0.1 and localhost blocked before connectImpl executes)
  for (const blockedHost of ["127.0.0.1", "localhost"]) {
    await assert.rejects(
      () =>
        new ImapClient({
          connectImpl: async () => {
            throw new Error("connectImpl must not execute for loopback host");
          },
        }).connect(blockedHost, 993),
      /私网|内网|本地|回环|private|loopback/i,
    );
  }
});

test("imap_mail plugin: fetchImapMailSourceItems and testImapMailConnection", async () => {
  const payloads = {
    "11": {
      headers: "From: a@example.com\r\nSubject: Older Mail\r\nDate: Mon, 30 Nov 2026 08:00:00 +0000\r\nMessage-ID: <m11@example.com>\r\n\r\n",
      body: "Old content",
    },
    "12": {
      headers: "From: b@example.com\r\nSubject: Newer Mail\r\nDate: Tue, 01 Dec 2026 08:00:00 +0000\r\nMessage-ID: <m12@example.com>\r\n\r\n",
      body: "Fresh content",
    },
  };
  const connectImpl: ImapConnectFn = async () =>
    new MockImapDuplex(makeStandardImapHandler({ exists: 42, searchUids: ["10", "11", "12"], fetchPayloads: payloads }));

  const items = await fetchImapMailSourceItems(
    { config: { mailbox: "INBOX", unseenOnly: true, maxItems: 2 } },
    { preset: "163", username: "user@163.com", password: "secret" },
    { connectImpl, skipPublicUrlCheck: true },
  );
  assert.equal(items.length, 2, "clamps to tail maxItems=2 (UIDs 11 and 12)");
  assert.equal(items[0].externalId, "imap:INBOX:m12@example.com");
  assert.equal(items[1].externalId, "imap:INBOX:m11@example.com");

  const { store, dir } = tempStore();
  const prevEnvPass = process.env.IMAP_PASSWORD;
  delete process.env.IMAP_PASSWORD;
  try {
    const missing = await testImapMailConnection({ config: { preset: "163", username: "user@163.com" }, store });
    assert.equal(missing.ok, false);
    assert.match(missing.message, /授权码|密码/);

    const okConn = await testImapMailConnection(
      { config: { preset: "163", username: "user@163.com", password: "secret" }, store },
      { connectImpl, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /INBOX 共 42 封邮件/);
    assert.equal((okConn.detail as Record<string, unknown>)?.sentImapId, true);

    const failConn = await testImapMailConnection(
      { config: { preset: "163", username: "user@163.com", password: "wrong" }, store },
      {
        connectImpl: async () => new MockImapDuplex(makeStandardImapHandler({ loginOk: false })),
        skipPublicUrlCheck: true,
      },
    );
    assert.equal(failConn.ok, false);
    assert.match(failConn.message, /登录失败/);
  } finally {
    if (prevEnvPass !== undefined) process.env.IMAP_PASSWORD = prevEnvPass;
    cleanup(store, dir);
  }
});

test("imap_mail plugin: secret masking, hot-toggle disable gating, and imap_recent/imap_search tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origTlsConnect = tls.connect;
  try {
    const plugins = new PluginService(store, [imapMailPlugin]);
    assert.equal(plugins.view("imap_mail")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("imap_recent", { store, pluginId: "imap_mail", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    const secretAuthCode = "imap_super_secret_auth_code_987";
    plugins.update("imap_mail", {
      enabled: true,
      config: {
        preset: "custom",
        host: "93.184.216.34",
        port: 993,
        username: "alice@example.com",
        password: secretAuthCode,
        mailbox: "INBOX",
      },
    });

    const view = plugins.view("imap_mail");
    assert.ok(view);
    const pwField = view.fields.find((f) => f.key === "password");
    assert.equal(pwField?.hasValue, true);
    assert.equal(pwField?.value, undefined);
    assert.equal(JSON.stringify(view).includes(secretAuthCode), false);
    assert.deepEqual(plugins.availableToolNames(), ["imap_recent", "imap_search"]);

    const payloads = {
      "301": {
        headers: "From: Stripe Billing <billing@stripe.com>\r\nTo: alice@example.com\r\nSubject: Invoice #2026-12\r\nDate: Tue, 01 Dec 2026 09:00:00 +0000\r\nMessage-ID: <inv-301@stripe.com>\r\n\r\n",
        body: "Your monthly invoice of $29.00 is ready.",
      },
    };
    let nextUids = ["301"];

    (tls as unknown as { connect: (_opts: unknown, cb?: () => void) => Duplex }).connect = (
      _opts: unknown,
      cb?: () => void,
    ) => {
      const sock = new MockImapDuplex(
        makeStandardImapHandler({ exists: 7, searchUids: nextUids, fetchPayloads: payloads }),
      );
      queueMicrotask(() => {
        sock.emit("secureConnect");
        cb?.();
      });
      return sock;
    };

    const recentRes = await plugins.executeTool(
      "imap_recent",
      { store, pluginId: "imap_mail", config: {} },
      { limit: 5 },
    );
    assert.equal(recentRes.isError, false);
    assert.match(recentRes.content[0].text, /Invoice #2026-12/);
    assert.match(recentRes.content[0].text, /billing@stripe\.com/);

    const searchRes = await plugins.executeTool(
      "imap_search",
      { store, pluginId: "imap_mail", config: {} },
      { from: "billing@stripe.com", subject: "Invoice" },
    );
    assert.equal(searchRes.isError, false);
    assert.match(searchRes.content[0].text, /IMAP 搜索结果/);
    assert.match(searchRes.content[0].text, /Invoice #2026-12/);

    nextUids = [];
    const emptyRecent = await plugins.executeTool("imap_recent", { store, pluginId: "imap_mail", config: {} }, {});
    assert.equal(emptyRecent.isError, false);
    assert.match(emptyRecent.content[0].text, /没有符合条件/);

    // Missing all search filters rejected cleanly without network call
    const emptyFilter = await plugins.executeTool("imap_search", { store, pluginId: "imap_mail", config: {} }, {});
    assert.equal(emptyFilter.isError, true);
    assert.match(emptyFilter.content[0].text, /至少提供/);

    plugins.update("imap_mail", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "imap_search",
      { store, pluginId: "imap_mail", config: {} },
      { query: "invoice" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    (tls as unknown as { connect: typeof tls.connect }).connect = origTlsConnect;
    cleanup(store, dir);
  }
});
