import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  buildVEventIcs,
  caldavPlugin,
  createCaldavEvent,
  escapeIcsText,
  fetchCaldavEvents,
  fetchCaldavSourceItems,
  parseCaldavReportXml,
  parseCaldavUid,
  parseIcsEvents,
  testCaldavConnection,
  unescapeIcsText,
  validateCaldavUrl,
} from "../server/plugins/builtin/caldav.js";

function tempStore(prefix = "heron-caldav-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("caldav plugin: URL/UID validation and CRLF-safe ICS escaping/unescaping", () => {
  assert.equal(validateCaldavUrl("https://caldav.icloud.com/123/calendars/home/"), "https://caldav.icloud.com/123/calendars/home");
  assert.equal(validateCaldavUrl("ftp://caldav.example.com/cal"), undefined);
  assert.equal(validateCaldavUrl("not-a-url"), undefined);

  assert.equal(parseCaldavUid("evt-2026_01@heron.local"), "evt-2026_01@heron.local");
  assert.equal(parseCaldavUid("../escape"), undefined);
  assert.equal(parseCaldavUid("bad uid!"), undefined);

  // Prevent CRLF injection in VEVENT properties
  const malicious = "Meeting\r\nATTENDEE:mailto:evil@example.com\nLine2;a,b\\c";
  const escaped = escapeIcsText(malicious);
  assert.equal(escaped.includes("\r"), false);
  assert.equal(escaped.includes("\n"), false);
  assert.equal(escaped, "Meeting\\nATTENDEE:mailto:evil@example.com\\nLine2\\;a\\,b\\\\c");
  assert.equal(
    unescapeIcsText(escaped),
    "Meeting\nATTENDEE:mailto:evil@example.com\nLine2;a,b\\c",
  );

  const ics = buildVEventIcs({
    uid: "u-1",
    summary: "Sync\r\nX-INJECTED:1",
    start: new Date("2026-12-01T10:00:00Z"),
    end: new Date("2026-12-01T11:00:00Z"),
    location: "Room A, Floor 2",
    description: "Line 1\nLine 2; details",
  });
  assert.doesNotMatch(ics, /\r\nX-INJECTED:/);
  assert.match(ics, /SUMMARY:Sync\\nX-INJECTED:1\r\n/);
  assert.match(ics, /LOCATION:Room A\\, Floor 2\r\n/);
});

test("caldav plugin: parseIcsEvents and parseCaldavReportXml unfold lines, skip nested VALARM, unescape text, sort, and deduplicate", () => {
  const sampleReportXml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/dav/cal/evt-2.ics</D:href>
    <D:propstat>
      <D:prop>
        <C:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:evt-2
DTSTART;TZID=Asia/Shanghai:20261202T090000
DTEND;TZID=Asia/Shanghai:20261202T100000
SUMMARY:Architecture Review\\, Q4
  Continued Title
LOCATION:Room 301\\; Building B
DESCRIPTION:Agenda:\\n1. Storage\\n2. Sync
BEGIN:VALARM
ACTION:DISPLAY
SUMMARY:ALARM SUMMARY MUST BE IGNORED
DESCRIPTION:ALARM DESC MUST BE IGNORED
TRIGGER:-PT15M
END:VALARM
END:VEVENT
END:VCALENDAR</C:calendar-data>
      </D:prop>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/cal/evt-1.ics</D:href>
    <D:propstat>
      <D:prop>
        <C:calendar-data><![CDATA[BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:evt-1
DTSTART;VALUE=DATE:20261201
SUMMARY:Team Offsite
END:VEVENT
BEGIN:VEVENT
UID:evt-1
DTSTART;VALUE=DATE:20261201
SUMMARY:Duplicate Should Be Ignored
END:VEVENT
END:VCALENDAR]]></C:calendar-data>
      </D:prop>
    </D:propstat>
  </D:response>
</D:multistatus>`;

  const events = parseCaldavReportXml(sampleReportXml);
  assert.equal(events.length, 2);
  assert.equal(events[0].uid, "evt-1", "earlier event sorts first");
  assert.equal(events[0].isAllDay, true);
  assert.equal(events[0].startIso, "2026-12-01");

  assert.equal(events[1].uid, "evt-2");
  assert.equal(events[1].summary, "Architecture Review, Q4 Continued Title");
  assert.equal(events[1].location, "Room 301; Building B");
  assert.equal(events[1].description, "Agenda:\n1. Storage\n2. Sync");

  const direct = parseIcsEvents("BEGIN:VEVENT\r\nUID:d1\r\nDTSTART:20261203T080000Z\r\nSUMMARY:Direct\r\nEND:VEVENT\r\n");
  assert.equal(direct.length, 1);
  assert.equal(direct[0].uid, "d1");

  const filtered = parseCaldavReportXml(sampleReportXml, { query: "room 301" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].uid, "evt-2");
});

test("caldav plugin: Basic Auth, REPORT headers, 503/429 retry, 401/403/404 errors, and SSRF loopback rejection", async () => {
  await assert.rejects(
    () => fetchCaldavEvents({}, { calendarUrl: "https://caldav.example.com/cal", username: "u", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /密码/.test(err.message),
  );

  let attempts = 0;
  const fixedNow = new Date("2026-12-01T00:00:00Z");
  const events = await fetchCaldavEvents(
    { daysAhead: 7 },
    {
      calendarUrl: "https://caldav.example.com/dav/cal",
      username: "alice",
      password: "app-password",
      now: fixedNow,
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        attempts += 1;
        assert.equal(init?.method, "REPORT");
        const hdrs = init?.headers as Record<string, string>;
        assert.equal(hdrs.authorization, `Basic ${Buffer.from("alice:app-password").toString("base64")}`);
        assert.equal(hdrs.depth, "1");
        assert.match(hdrs["content-type"], /application\/xml/);
        assert.match(String(init?.body), /<C:time-range start="20261201T000000Z" end="20261208T000000Z"\/>/);
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
        return new Response(
          `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:propstat><D:prop><C:calendar-data>BEGIN:VEVENT\r\nUID:ok-1\r\nDTSTART:20261202T100000Z\r\nSUMMARY:Standup\r\nEND:VEVENT</C:calendar-data></D:prop></D:propstat></D:response></D:multistatus>`,
          { status: 207 },
        );
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(events.length, 1);
  assert.equal(events[0].uid, "ok-1");

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        fetchCaldavEvents(
          {},
          {
            calendarUrl: "https://caldav.example.com/dav/cal",
            username: "alice",
            password: "pw",
            skipPublicUrlCheck: true,
            fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
          },
        ),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  // SSRF loopback rejection
  await assert.rejects(
    () =>
      fetchCaldavEvents(
        {},
        {
          calendarUrl: "http://127.0.0.1:9999/dav/cal",
          username: "alice",
          password: "pw",
        },
      ),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("caldav plugin: fetchCaldavSourceItems, createCaldavEvent (PUT), and testCaldavConnection (PROPFIND)", async () => {
  let putUrl = "";
  let putBody = "";
  let putContentType = "";
  let propfindDepth = "";

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const hdrs = init?.headers as Record<string, string>;
    if (init?.method === "PROPFIND") {
      propfindDepth = hdrs.depth;
      return new Response(
        `<D:multistatus xmlns:D="DAV:"><D:response><D:propstat><D:prop><D:displayname>Work Calendar</D:displayname></D:prop></D:propstat></D:response></D:multistatus>`,
        { status: 207 },
      );
    }
    if (init?.method === "PUT") {
      putUrl = url;
      putBody = String(init.body ?? "");
      putContentType = hdrs["content-type"];
      return new Response("", { status: 201 });
    }
    return new Response(
      `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:propstat><D:prop><C:calendar-data>BEGIN:VEVENT\r\nUID:sprint-9\r\nDTSTART:20261202T140000Z\r\nDTEND:20261202T150000Z\r\nSUMMARY:Sprint Demo\r\nLOCATION:Zoom\r\nEND:VEVENT</C:calendar-data></D:prop></D:propstat></D:response></D:multistatus>`,
      { status: 207 },
    );
  }) as typeof fetch;

  const items = await fetchCaldavSourceItems(
    { config: { daysAhead: 14, maxItems: 10 } },
    { calendarUrl: "https://caldav.example.com/dav/work", username: "bob", password: "secret" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: new Date("2026-12-01T00:00:00Z") },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "caldav:sprint-9:20261202T140000Z");
  assert.equal(items[0].url, "https://caldav.example.com/dav/work/sprint-9.ics");
  assert.match(items[0].title, /Sprint Demo/);

  const created = await createCaldavEvent(
    {
      uid: "demo-uid-1",
      summary: "Design Sync",
      start: "2026-12-03T09:00:00Z",
      end: "2026-12-03T10:30:00Z",
      location: "Room 402",
      description: "Bring sketches",
    },
    {
      calendarUrl: "https://caldav.example.com/dav/work",
      username: "bob",
      password: "secret",
      fetchImpl: mockFetch,
      skipPublicUrlCheck: true,
    },
  );
  assert.equal(created.url, "https://caldav.example.com/dav/work/demo-uid-1.ics");
  assert.equal(putUrl, "https://caldav.example.com/dav/work/demo-uid-1.ics");
  assert.match(putContentType, /text\/calendar/);
  assert.match(putBody, /BEGIN:VCALENDAR\r\n/);
  assert.match(putBody, /UID:demo-uid-1\r\n/);
  assert.match(putBody, /SUMMARY:Design Sync\r\n/);

  // End before start rejected
  await assert.rejects(
    () =>
      createCaldavEvent(
        { summary: "Bad range", start: "2026-12-03T10:00:00Z", end: "2026-12-03T09:00:00Z" },
        { calendarUrl: "https://caldav.example.com/dav/work", username: "bob", password: "secret", skipPublicUrlCheck: true },
      ),
    (err: unknown) => err instanceof PluginHttpError && /结束时间/.test(err.message),
  );

  const { store, dir } = tempStore();
  try {
    const missing = await testCaldavConnection({ config: { calendarUrl: "https://caldav.example.com/dav/work" }, store });
    assert.equal(missing.ok, false);

    const okConn = await testCaldavConnection(
      { config: { calendarUrl: "https://caldav.example.com/dav/work", username: "bob", password: "secret" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(okConn.ok, true);
    assert.equal(propfindDepth, "0");
    assert.match(okConn.message, /Work Calendar/);
  } finally {
    cleanup(store, dir);
  }
});

test("caldav plugin: secret masking, hot-toggle gating, and tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [caldavPlugin]);
    assert.equal(plugins.view("caldav")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool("caldav_events", { store, pluginId: "caldav", config: {} }, {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    plugins.update("caldav", {
      enabled: true,
      config: {
        calendarUrl: "https://93.184.216.34/dav/calendars/alice/home",
        username: "alice",
        password: "super_secret_caldav_password",
      },
    });
    const view = plugins.view("caldav");
    assert.ok(view);
    const pwField = view.fields.find((f) => f.key === "password");
    assert.equal(pwField?.hasValue, true);
    assert.equal(pwField?.value, undefined);
    assert.deepEqual(plugins.availableToolNames(), ["caldav_events", "caldav_create_event"]);

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") {
        return new Response("", { status: 201 });
      }
      return new Response(
        `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:propstat><D:prop><C:calendar-data>BEGIN:VEVENT\r\nUID:cal-1\r\nDTSTART:20261204T090000Z\r\nSUMMARY:All Hands\r\nEND:VEVENT</C:calendar-data></D:prop></D:propstat></D:response></D:multistatus>`,
        { status: 207 },
      );
    }) as typeof fetch;

    const listRes = await plugins.executeTool(
      "caldav_events",
      { store, pluginId: "caldav", config: {} },
      { daysAhead: 7 },
    );
    assert.equal(listRes.isError, false);
    assert.match(listRes.content[0].text, /All Hands/);

    const addRes = await plugins.executeTool(
      "caldav_create_event",
      { store, pluginId: "caldav", config: {} },
      { summary: "Dentist Appointment", start: "2026-12-05T15:00:00Z", location: "Clinic" },
    );
    assert.equal(addRes.isError, false);
    assert.match(addRes.content[0].text, /Dentist Appointment/);

    const badAdd = await plugins.executeTool(
      "caldav_create_event",
      { store, pluginId: "caldav", config: {} },
      { summary: "Bad", start: "not-a-date" },
    );
    assert.equal(badAdd.isError, true);

    plugins.update("caldav", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "caldav_create_event",
      { store, pluginId: "caldav", config: {} },
      { summary: "Blocked", start: "2026-12-05T15:00:00Z" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
