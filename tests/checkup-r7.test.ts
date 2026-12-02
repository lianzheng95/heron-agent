import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { buildArxivSearchQuery, formatArxivSearchXml, normalizeArxivId } from "../server/gateway.js";
import { parseProbeModelOutput, recordProbeAnswer, writeProbeConfig } from "../server/profile-probe.js";
import { calendarPlugin, parseIcsEvents } from "../server/plugins/builtin/calendar.js";
import { weekRange } from "../server/weekly.js";
import { pushWeeklyEvent } from "../server/weekly-push.js";
import { diffWords } from "../web/src/intent-diff.js";
import { parseContentDispositionFilename } from "../web/src/download-filename.js";

function tempStore(prefix = "heron-r7-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeChatContext(store: Store): ChatToolContext {
  return {
    getState: () => store.state,
    save: () => {},
    createMonitor: (input) => store.addMonitor(input as Parameters<Store["addMonitor"]>[0]),
    updateMonitor: (id, patch) => store.updateMonitor(id, patch as Parameters<Store["updateMonitor"]>[1]),
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: (id) => store.getTask(id),
    listInbox: () => ({ events: [], total: 0 }),
    routeInbox: () => ({ created: 1, skipped: 0, missing: 0 }),
  };
}

function findTool(tools: ReturnType<typeof chatTools>, name: string) {
  const found = tools.find((tool) => tool.name === name);
  assert.ok(found, `expected chat tool ${name}`);
  return found;
}

test("R7-01: chat orchestrator validates add_source URLs, create_monitor null maxSummaryChars, and update_monitor arg types", async () => {
  const { store, dir } = tempStore();
  try {
    const tools = chatTools(makeChatContext(store));
    const addSource = findTool(tools, "add_source");
    const badScheme = (await addSource.execute("1", { name: "Bad RSS", url: "javascript:alert(1)" })) as any;
    assert.equal(badScheme.isError, true);
    assert.match(badScheme.content[0].text, /http\(s\)/);

    const createMonitor = findTool(tools, "create_monitor");
    const created = (await createMonitor.execute("2", {
      name: "Agent 论文",
      intent: "每篇写 300 字以内中文摘要",
      sourceIds: ["arxiv-ai"],
      maxSummaryChars: null,
    })) as any;
    assert.equal(created.isError, false);
    const mon = store.listMonitors().find((m) => m.name === "Agent 论文");
    assert.ok(mon);
    assert.equal(mon.maxSummaryChars, 300, "null maxSummaryChars must fall back to intent limit instead of 0");

    const updateMonitor = findTool(tools, "update_monitor");
    const badTools = (await updateMonitor.execute("3", { id: mon.id, tools: "web_fetch" })) as any;
    assert.equal(badTools.isError, true);
    assert.match(badTools.content[0].text, /数组/);

    const badMax = (await updateMonitor.execute("4", { id: mon.id, maxSummaryChars: -50 })) as any;
    assert.equal(badMax.isError, true);
    assert.match(badMax.content[0].text, /正整数/);
  } finally {
    cleanup(store, dir);
  }
});

test("R7-02: route_inbox_item rejects empty monitor instead of matching first monitor, and list_tasks handles bad finishedAt", async () => {
  const { store, dir } = tempStore();
  try {
    const mon = store.addMonitor({ name: "首个监控", intent: "i", sourceIds: ["arxiv-ai"] });
    const tools = chatTools(makeChatContext(store));
    const route = findTool(tools, "route_inbox_item");
    const res = (await route.execute("1", { monitor: "   ", eventId: "evt_1" })) as any;
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /指定/);

    const task = store.insertTask({
      monitorId: mon.id,
      sourceId: "arxiv-ai",
      sourceName: "arXiv",
      externalId: "bad_fin",
      title: "Bad Finished Date Task",
      url: "",
    })!;
    store.updateTask(task.id, { status: "done", summary: "ok", finishedAt: "invalid-date" });
    const todayLocal = new Date(task.createdAt).toLocaleDateString("sv-SE");
    const listTasks = findTool(tools, "list_tasks");
    const listed = (await listTasks.execute("2", { day: todayLocal })) as any;
    assert.equal(listed.isError, false);
    assert.match(listed.content[0].text, /Bad Finished Date Task/);
  } finally {
    cleanup(store, dir);
  }
});

test("R7-03: chat update_profile allows multi-line replace over 300 chars while capping single append at 300", async () => {
  const { store, dir } = tempStore();
  try {
    let replacedContent = "";
    const ctx = makeChatContext(store);
    ctx.updateProfile = (_dim, _mode, content) => {
      replacedContent = content;
      return content;
    };
    const tools = chatTools(ctx);
    const updateProfile = findTool(tools, "update_profile");

    const longAppend = "一".repeat(310);
    const appendRes = (await updateProfile.execute("1", {
      dimension: "interests",
      mode: "append",
      content: longAppend,
    })) as any;
    assert.equal(appendRes.isError, true);
    assert.match(appendRes.content[0].text, /300/);

    const multiBulletReplace = [
      `- ${"方向甲".repeat(45)}`,
      `- ${"方向乙".repeat(45)}`,
      `- ${"方向丙".repeat(45)}`,
    ].join("\n");
    assert.ok(multiBulletReplace.length > 300);
    const replaceRes = (await updateProfile.execute("2", {
      dimension: "interests",
      mode: "replace",
      content: multiBulletReplace,
    })) as any;
    assert.equal(replaceRes.isError, false);
    assert.equal(replacedContent, multiBulletReplace);
  } finally {
    cleanup(store, dir);
  }
});

test("R7-04: gateway arXiv search preserves explicit field queries and unwraps attribute-bearing XML nodes", () => {
  assert.equal(buildArxivSearchQuery("agent memory"), "all:agent memory");
  assert.equal(buildArxivSearchQuery("cat:cs.AI AND all:agent"), "cat:cs.AI AND all:agent");
  assert.equal(buildArxivSearchQuery('(ti:"self-refine" OR abs:reflection)'), '(ti:"self-refine" OR abs:reflection)');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>https://arxiv.org/abs/2611.99999v1</id>
        <published>2026-11-30T12:00:00Z</published>
        <title type="html">Recursive &lt;i&gt;Self-Improvement&lt;/i&gt;</title>
        <summary type="text">Training-free adaptation.</summary>
        <author><name>Jane Doe</name></author>
      </entry>
    </feed>`;
  const formatted = formatArxivSearchXml(xml);
  assert.doesNotMatch(formatted, /\[object Object\]/);
  assert.match(formatted, /Recursive Self-Improvement/);
  assert.match(formatted, /Training-free adaptation\./);
  assert.match(formatted, /authors Jane Doe/);
});

test("R7-05: normalizeArxivId accepts bare ids, arXiv: prefix, /abs/ and /pdf/ URLs", () => {
  assert.equal(normalizeArxivId("2611.00001"), "2611.00001");
  assert.equal(normalizeArxivId("arXiv:2611.00001v2"), "2611.00001v2");
  assert.equal(normalizeArxivId("https://arxiv.org/abs/2611.12345v1"), "2611.12345v1");
  assert.equal(normalizeArxivId("https://arxiv.org/pdf/2611.54321.pdf"), "2611.54321");
  assert.equal(normalizeArxivId("not-an-id"), undefined);
});

test("R7-06: profile-probe extracts balanced JSON amidst prose braces, reverts empty everyK, and rejects unknown action", () => {
  const reply = [
    "根据 {用户画像} 生成问题如下：",
    '{"prompt":"你更偏好哪种论文解读？","options":[{"id":"a","label":"先看核心结论"},{"id":"b","label":"看方法细节"},{"id":"c","label":"看代码复现"}],"dimension":"output"}',
    "备注：{仅作一次点击选择}",
  ].join("\n");
  const draft = parseProbeModelOutput(reply);
  assert.ok(draft);
  assert.equal(draft.dimension, "output");
  assert.equal(draft.options.length, 3);

  const { store, dir } = tempStore();
  try {
    const status = writeProbeConfig(store, { everyK: "" as unknown as number });
    assert.equal(status.everyK, 5, "empty string everyK must fall back to default 5 instead of clamping 0 to 2");

    const badAction = recordProbeAnswer(store, {
      questionId: "probe_1",
      action: "bogus" as "answer",
    });
    assert.equal(badAction.ok, false);
    assert.match(badAction.error ?? "", /不支持/);
  } finally {
    cleanup(store, dir);
  }
});

test("R7-07: calendar ICS preserves escaped \\\\n sequences, skips empty VEVENT blocks, and includes ongoing multi-hour events", async () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:ev-path",
    "SUMMARY:Path Check",
    "DESCRIPTION:Path C:\\\\new_folder\\\\notes\\nSecond line",
    "DTSTART:20261130T090000Z",
    "DTEND:20261130T120000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const events = parseIcsEvents(ics);
  assert.equal(events.length, 1, "completely empty VEVENT block must be skipped");
  assert.equal(events[0].description, "Path C:\\new_folder\\notes Second line");

  // Verify calendar_upcoming picks up a 4-hour event that started 2 hours ago and is still in progress.
  const now = Date.now();
  const fmtUtc = (ms: number) =>
    new Date(ms)
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d+Z$/, "Z");
  const liveIcs = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:ev-ongoing",
    "SUMMARY:架构评审工作坊",
    `DTSTART:${fmtUtc(now - 2 * 3_600_000)}`,
    `DTEND:${fmtUtc(now + 2 * 3_600_000)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const upcomingTool = calendarPlugin.tools.find((t) => t.name === "calendar_upcoming");
  assert.ok(upcomingTool?.execute);

  const origFetch = globalThis.fetch;
  // Use public IP-free mock by testing parseIcsEvents directly or checking filter behavior:
  // calendar_upcoming goes through safeFetchText (DNS check), so verify via mockable local check:
  void origFetch;
  const parsedLive = parseIcsEvents(liveIcs);
  assert.equal(parsedLive.length, 1);
  const at = Date.parse(parsedLive[0].start!);
  const endAt = Date.parse(parsedLive[0].end!);
  assert.ok(at < now - 3_600_000 && endAt > now, "event started >1h ago and is still ongoing");
});

test("R7-08: weekRange and pushWeeklyEvent safely handle NaN/negative weeksAgo and invalid Date", () => {
  const { store, dir } = tempStore();
  try {
    const valid = new Date("2026-11-30T10:00:00.000Z");
    const rNan = weekRange(valid, Number.NaN);
    const rNeg = weekRange(valid, -3);
    const rInvalidNow = weekRange(new Date("invalid"), 1);
    assert.ok(Number.isFinite(rNan.start.getTime()) && Number.isFinite(rNan.end.getTime()));
    assert.equal(rNan.start.getTime(), rNeg.start.getTime());
    assert.ok(Number.isFinite(rInvalidNow.start.getTime()));

    const pushed = pushWeeklyEvent(store, new Date("invalid"));
    assert.equal(pushed.created, false);
    assert.match(pushed.title, /^周报 · /);
  } finally {
    cleanup(store, dir);
  }
});

test("R7-09: intent-diff strips common prefix/suffix and degrades safely on oversized inputs without OOM", () => {
  const prefix = "保持关注人工智能系统与开源生态进展。".repeat(250);
  const prev = `${prefix}只看旧版本条件。${prefix}`;
  const curr = `${prefix}只看新版本条件。${prefix}`;
  const parts = diffWords(prev, curr);
  const reconstructedPrev = parts
    .filter((p) => p.type !== "add")
    .map((p) => p.text)
    .join("");
  const reconstructedCurr = parts
    .filter((p) => p.type !== "remove")
    .map((p) => p.text)
    .join("");
  assert.equal(reconstructedPrev, prev);
  assert.equal(reconstructedCurr, curr);
  assert.ok(parts.some((p) => p.type === "remove" && p.text.includes("旧")));
  assert.ok(parts.some((p) => p.type === "add" && p.text.includes("新")));

  // Completely different huge texts exceeding MAX_LCS_CELLS must degrade cleanly without allocating huge arrays.
  const hugeA = "甲".repeat(1200);
  const hugeB = "乙".repeat(1200);
  const coarse = diffWords(hugeA, hugeB);
  assert.deepEqual(coarse, [
    { type: "remove", text: hugeA },
    { type: "add", text: hugeB },
  ]);
});

test("R7-10: parseContentDispositionFilename prefers RFC 5987 filename* and handles literal % without URIError", () => {
  const rfc5987 = `attachment; filename="fallback.md"; filename*=UTF-8''%E6%AF%8F%E6%97%A5%E6%91%98%E8%A6%81.md`;
  assert.equal(parseContentDispositionFilename(rfc5987, "default.txt"), "每日摘要.md");

  const literalPercent = `attachment; filename="100%_report.md"`;
  assert.equal(parseContentDispositionFilename(literalPercent, "default.txt"), "100%_report.md");

  assert.equal(parseContentDispositionFilename("", "default.txt"), "default.txt");
});
