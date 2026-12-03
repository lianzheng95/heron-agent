import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { Store } from "../server/store.js";
import { approveOutbox, drainOutbox, recordTaskResult } from "../server/outbox.js";
import {
  clearDingtalkTokenCache,
  dingtalkAppPlugin,
  getDingtalkAccessToken,
} from "../server/plugins/builtin/dingtalk-app.js";
import {
  clearWecomTokenCache,
  fetchWecomSchedules,
  getWecomAccessToken,
  sendWecomAppMessage,
  wecomAppPlugin,
} from "../server/plugins/builtin/wecom-app.js";
import { ImapClient, ImapError, decodeMimeWords } from "../server/plugins/builtin/imap-mail.js";
import { parseCaldavReportXml, parseIcsEvents } from "../server/plugins/builtin/caldav.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("p0-r15: DingTalk & WeCom token caches isolate rotated secrets, redact access_token errors, and clear on onConfigChanged", async () => {
  clearDingtalkTokenCache();
  clearWecomTokenCache();

  // 1. DingTalk secret rotation must not reuse stale token cached under same appKey
  let dingCalls = 0;
  const dingFetch: typeof fetch = (async (_url, init) => {
    dingCalls += 1;
    const parsed = JSON.parse(String(init?.body ?? "{}")) as { appSecret?: string };
    return new Response(
      JSON.stringify({ accessToken: `dt-tok-${parsed.appSecret}`, expireIn: 7200 }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const t1 = await getDingtalkAccessToken({
    appKey: "ding_app_1",
    appSecret: "secret-v1",
    fetchImpl: dingFetch,
    skipPublicUrlCheck: true,
  });
  const t2 = await getDingtalkAccessToken({
    appKey: "ding_app_1",
    appSecret: "secret-v2",
    fetchImpl: dingFetch,
    skipPublicUrlCheck: true,
  });
  assert.equal(t1, "dt-tok-secret-v1");
  assert.equal(t2, "dt-tok-secret-v2");
  assert.equal(dingCalls, 2);

  // onConfigChanged purges DingTalk cache
  assert.equal(typeof dingtalkAppPlugin.onConfigChanged, "function");
  const dir = makeTempDir("heron-p0-r15-cache-");
  const store = new Store(dir);
  try {
    await dingtalkAppPlugin.onConfigChanged!({ store, pluginId: "dingtalk_app", config: {} });
    await getDingtalkAccessToken({
      appKey: "ding_app_1",
      appSecret: "secret-v2",
      fetchImpl: dingFetch,
      skipPublicUrlCheck: true,
    });
    assert.equal(dingCalls, 3, "onConfigChanged must clear DingTalk token cache");

    // 2. WeCom secrets sharing identical 8-char prefix must NOT collide in cache
    let wecomCalls = 0;
    const wecomFetch: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.includes("/cgi-bin/gettoken")) {
        wecomCalls += 1;
        const secret = new URL(url).searchParams.get("corpsecret") ?? "";
        return new Response(
          JSON.stringify({ errcode: 0, access_token: `wc-live-tok-${secret}`, expires_in: 7200 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`network failure contacting ${url}`);
    }) as typeof fetch;

    const w1 = await getWecomAccessToken({
      corpId: "ww123",
      corpSecret: "shared88_old_secret",
      fetchImpl: wecomFetch,
      skipPublicUrlCheck: true,
    });
    const w2 = await getWecomAccessToken({
      corpId: "ww123",
      corpSecret: "shared88_new_secret",
      fetchImpl: wecomFetch,
      skipPublicUrlCheck: true,
    });
    assert.equal(w1, "wc-live-tok-shared88_old_secret");
    assert.equal(w2, "wc-live-tok-shared88_new_secret");
    assert.equal(wecomCalls, 2);

    // Error paths on message/send & schedule/get_by_calendar must redact live access_token
    await assert.rejects(
      () =>
        sendWecomAppMessage(
          { agentId: 1000001, content: "hello" },
          {
            corpId: "ww123",
            corpSecret: "shared88_new_secret",
            fetchImpl: wecomFetch,
            maxRetries: 0,
            skipPublicUrlCheck: true,
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes("wc-live-tok-shared88_new_secret"), false);
        assert.equal(err.message.includes("[REDACTED]"), true);
        return true;
      },
    );

    await assert.rejects(
      () =>
        fetchWecomSchedules(
          { calId: "cal_1" },
          {
            corpId: "ww123",
            corpSecret: "shared88_new_secret",
            fetchImpl: wecomFetch,
            maxRetries: 0,
            skipPublicUrlCheck: true,
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes("wc-live-tok-shared88_new_secret"), false);
        assert.equal(err.message.includes("[REDACTED]"), true);
        return true;
      },
    );

    assert.equal(typeof wecomAppPlugin.onConfigChanged, "function");
    await wecomAppPlugin.onConfigChanged!({ store, pluginId: "wecom_app", config: {} });
    await getWecomAccessToken({
      corpId: "ww123",
      corpSecret: "shared88_new_secret",
      fetchImpl: wecomFetch,
      skipPublicUrlCheck: true,
    });
    assert.equal(wecomCalls, 3, "onConfigChanged must clear WeCom token cache");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    clearDingtalkTokenCache();
    clearWecomTokenCache();
  }
});

test("p0-r15: IMAP client bounds socket buffer against OOM flood and normalizes utf8/gb2312 RFC 2047 charsets", async () => {
  // 1. UTF8 alias & GB2312 MIME word decoding
  const utf8B64 = Buffer.from("网易邮箱通知", "utf8").toString("base64");
  assert.equal(decodeMimeWords(`=?UTF8?B?${utf8B64}?=`), "网易邮箱通知");
  // GB18030 bytes for "中文" (0xD6 0xD0 0xCE 0xC4) tagged as GB2312
  const gbB64 = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]).toString("base64");
  assert.equal(decodeMimeWords(`=?GB2312?B?${gbB64}?=`), "中文");

  // 2. Oversized stream without CRLF must abort with BUFFER_OVERFLOW
  const stream = new PassThrough();
  const client = new ImapClient({
    timeoutMs: 2_000,
    skipPublicUrlCheck: true,
    connectImpl: async () => {
      setImmediate(() => {
        // Flood > 4 MiB with no CRLF
        const big = Buffer.alloc(1024 * 1024, 0x41);
        for (let i = 0; i < 5; i += 1) {
          if (stream.destroyed) break;
          stream.write(big);
        }
      });
      return stream;
    },
  });

  await assert.rejects(
    () => client.connect("imap.example.com", 993),
    (err: unknown) => err instanceof ImapError && err.code === "BUFFER_OVERFLOW",
  );
  assert.equal(stream.destroyed, true);
});

test("p0-r15: Outbox caps aggregated body under 3600 chars & avoids merging into approved/failing drafts; CalDAV handles malformed entities safely", async () => {
  const dir = makeTempDir("heron-p0-r15-outbox-");
  const store = new Store(dir);
  try {
    const src = store.addSource({ name: "RSS", type: "rss", config: { url: "https://example.com/rss" } });
    const mon = store.addMonitor({
      name: "Feishu Brief",
      intent: "summarize",
      sourceIds: [src.id],
      output: { channel: "feishu", chatId: "oc_test", notify: "auto" },
    });

    const baseTime = new Date("2026-12-02T05:00:00Z");
    const makeDoneTask = (idx: number, summary: string) => {
      const t = store.insertTask({
        sourceId: src.id,
        sourceName: src.name,
        monitorId: mon.id,
        externalId: `item-${idx}`,
        title: `Task ${idx}`,
        url: `https://example.com/${idx}`,
      })!;
      return store.updateTask(t.id, { status: "done", summary })!;
    };

    // 1. Aggregation respects 3600-char cap (never creates >4000-char Feishu failure bomb)
    const big1 = makeDoneTask(1, "A".repeat(2_000));
    const big2 = makeDoneTask(2, "B".repeat(2_000));
    const rec1 = recordTaskResult(store, big1, { now: baseTime, windowMs: 90_000 })!;
    const rec2 = recordTaskResult(store, big2, { now: new Date(baseTime.getTime() + 5_000), windowMs: 90_000 })!;
    assert.notEqual(rec1.id, rec2.id, "must start a fresh outbox row instead of exceeding 3600-char limit");
    assert.ok(rec1.body.length <= 3_600);
    assert.ok(rec2.body.length <= 3_600);

    // 2. Never merge new task into a draft that already failed once (attempts > 0)
    const small1 = makeDoneTask(3, "first short item");
    const draft1 = recordTaskResult(store, small1, { now: new Date(baseTime.getTime() + 200_000), windowMs: 90_000 })!;
    await drainOutbox(
      store,
      {
        send: async () => {
          throw new Error("transient failure");
        },
      },
      { now: new Date(baseTime.getTime() + 300_000), windowMs: 90_000 },
    );
    const small2 = makeDoneTask(4, "second short item");
    const draft2 = recordTaskResult(store, small2, { now: new Date(baseTime.getTime() + 210_000), windowMs: 90_000 })!;
    assert.notEqual(draft2.id, draft1.id, "must not merge fresh task into an already-failing draft");

    // 3. Never merge into an already-approved draft
    store.updateMonitor(mon.id, { output: { channel: "feishu", chatId: "oc_test", notify: "approval" } });
    const appTask = makeDoneTask(5, "needs approval");
    const pending = recordTaskResult(store, appTask, { now: new Date(baseTime.getTime() + 400_000), windowMs: 90_000 })!;
    const approved = approveOutbox(store, pending.id, new Date(baseTime.getTime() + 401_000))!;
    store.updateMonitor(mon.id, { output: { channel: "feishu", chatId: "oc_test", notify: "auto" } });
    const autoTask = makeDoneTask(6, "auto follow-up");
    const freshAuto = recordTaskResult(store, autoTask, { now: new Date(baseTime.getTime() + 402_000), windowMs: 90_000 })!;
    assert.notEqual(freshAuto.id, approved.id, "must not merge into an already-approved draft");

    // 4. CalDAV malformed numeric XML entities must never throw RangeError
    const malformedXml = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response><D:propstat><D:prop><C:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
UID:bad-entity-1
DTSTART:20261202T090000Z
SUMMARY:Check &#99999999; &amp; &#x110000; &amp; &#xD800; &#x2713;
END:VEVENT
END:VCALENDAR</C:calendar-data></D:prop></D:propstat></D:response>
</D:multistatus>`;
    const parsed = parseCaldavReportXml(malformedXml);
    assert.equal(parsed.length, 1);
    assert.match(parsed[0].summary, /✓/);
    assert.match(parsed[0].summary, /&#99999999;/);

    // UTC Z timestamp parses to exact UTC ISO while floating timestamp uses local wall clock
    const utcEvents = parseIcsEvents("BEGIN:VEVENT\r\nUID:u1\r\nDTSTART:20261202T090000Z\r\nSUMMARY:UTC\r\nEND:VEVENT\r\n");
    assert.equal(utcEvents[0].startIso, "2026-12-02T09:00:00.000Z");
    const floatingEvents = parseIcsEvents("BEGIN:VEVENT\r\nUID:f1\r\nDTSTART:20261202T090000\r\nSUMMARY:Local\r\nEND:VEVENT\r\n");
    assert.equal(floatingEvents[0].startIso, new Date(2026, 11, 2, 9, 0, 0).toISOString());
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("p0-r15: ProfileProbeSettings rolls back optimistic toggle on error & SettingsModal syncs external updates and Escape", () => {
  const source = fs.readFileSync(path.resolve("web/src/SettingsModal.tsx"), "utf8");
  assert.match(source, /await updateProfileProbeConfig\(patch\);[\s\S]*?catch \(err\) \{\s*setEnabledDraft\(enabled\);/);
  assert.match(source, /lastSettingsRef\.current/);
  assert.match(source, /if \(embedded\) return;[\s\S]*?event\.key === "Escape"/);
  assert.match(source, /await saveSettings\(\{ clearKey: true, provider \}\);\s*setApiKey\(""\);/);
});
