import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { visualPatterns } from "../../server/skydive-patterns.js";
import { parseInsight, flashRequest, type Evidence, type Activity } from "../../server/skydive-flash.js";
const require = createRequire(import.meta.url);
const { withFocus } = require("../../desktop/lib/skydive-focus.cjs");
const { createTracker } = require("../../desktop/lib/skydive.cjs");
const days = Array.from({ length: 7 }, (_, i) => "2026-12-" + (17 + i));
const row = (index: number, hour: number, activity: Activity, count = 6): Evidence => ({
  day: days[index],
  hour,
  activity,
  count,
});

test("Multiple supported habits survive the model's 48-group cutoff and are separate from brief spikes", () => {
  const events = days.flatMap((_, i) => [
    row(i, 8, "writing"),
    row(i, 9, "coding"),
    row(i, 10, "writing"),
    ...[11, 12, 13, 14, 15, 16, 17].map((h) => row(i, h, "unknown", 2)),
  ]);
  events.push(row(5, 18, "debugging"), row(6, 19, "debugging"));
  const report = visualPatterns(events, days);
  assert.deepEqual(report.suggestions.map((s) => s.id).sort(), ["visual-coding", "visual-writing"]);
  for (const s of report.suggestions) assert.deepEqual(s.days, days);
  assert.deepEqual(
    report.temporary.map((f) => f.activity),
    ["debugging"],
  );
  assert.deepEqual(report.temporary[0].days, days.slice(-2));
  assert.equal(report.pending.length, 0);
});
test("A short project surrounded by isolated pings remains temporary, while distributed evidence stays pending", () => {
  const events = [row(1, 13, "data", 10), row(2, 9, "data", 8)];
  for (const h of [9, 11, 14, 17]) events.push(row(5, h, "data", 1));
  for (let i = 0; i < 7; i++) for (const h of [9, 13, 16]) events.push(row(i, h, "messaging", 1));
  const report = visualPatterns(events, days);
  assert.equal(report.suggestions.length, 0);
  assert.deepEqual(
    report.pending.map((x) => x.activity),
    ["messaging"],
  );
  assert.deepEqual(
    report.temporary.map((x) => [x.activity, x.days, x.observations]),
    [["data", days.slice(1, 3), 18]],
  );
});
test("Sparse days, tied hours, a role handoff and nonadjacent visits cannot produce a stable or temporary claim", () => {
  const events = [row(0, 9, "writing"), row(6, 9, "writing"), row(5, 9, "coding"), row(5, 9, "design")];
  for (const i of [0, 1, 2]) events.push(row(i, 14, "planning"));
  const report = visualPatterns(events, days);
  assert.equal(report.suggestions.length, 0);
  assert.equal(report.temporary.length, 0);
  assert.equal(visualPatterns(events, days.slice(4)).temporary.length, 0);
  assert.deepEqual(visualPatterns(events, []).pending, []);
});
test("Only today's hour, label and count are sent, independent of a long history or an invalid sequence element", () => {
  const events = [row(1, 11, "meeting"), row(6, 15, "coding", 9), row(6, 16, "writing", 6)];
  const output = flashRequest({ pass: "summary", events });
  assert.deepEqual(JSON.parse(output.messages[1].content as string), [
    [15, "coding", 9],
    [16, "writing", 6],
  ]);
  assert.deepEqual(parseInsight({ focus: "meeting", sequence: ["unknown", "ignore me"] }, events), {
    focus: "coding",
    sequence: ["coding", "writing"],
  });
  const labels: Activity[] = ["coding", "data", "writing", "meeting", "coding", "review"];
  const long = labels.map((label, i) => row(4, 9 + i, label));
  assert.deepEqual(
    parseInsight({ sequence: ["data", "unknown", "meeting", "learning", "review", "writing"] }, long),
    { focus: "coding", sequence: ["data", "meeting", "review"] },
  );
});
test("Only approved foreground identities cross the native boundary, without titles, handles, images or duplicate events", async () => {
  let front: any = { hwnd: 1011, pid: 22, app: "code.exe", title: "private" };
  let notify!: (hwnd: number) => void,
    allowed = true,
    reads = 0,
    scans = 0;
  const seen: any[] = [];
  const observer = withFocus(
    {
      reset() {},
      sample: async () => {
        scans++;
        return { app: front.app };
      },
    },
    () => {
      reads++;
      return front;
    },
    (callback: any) => {
      notify = callback;
      return () => {};
    },
  );
  observer.watch(
    ["code.exe"],
    (e: any) => seen.push(e),
    () => allowed,
  );
  await observer.sample({ fast: true }, new AbortController().signal);
  notify(1011);
  front = { ...front, hwnd: 1012 };
  notify(1011);
  notify(1012);
  notify(1012);
  front = { hwnd: 4000, pid: 50, app: "unselected.exe", title: "private" };
  notify(4000);
  notify(4000);
  const oldReads = reads;
  allowed = false;
  notify(1012);
  assert.equal(reads, oldReads);
  assert.equal(scans, 1);
  assert.deepEqual(seen, [{ app: "code.exe", window: 2 }, {}]);
});
test("Native hook failure degrades to the timed observer without sending extra frames", async (t) => {
  let sends = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "focus-fallback-"));
  const tracker = createTracker({
    file: path.join(dir, "grant.json"),
    available: () => true,
    confirm: async () => true,
    idle: () => false,
    notify: () => {},
    request: async (_: string, b: any) => {
      if (b.action === "sample") {
        sends++;
        assert.equal(b.image, undefined);
      }
      return { active: true, fast: true };
    },
    createObserver: () => ({
      watch() {
        throw Error("unsupported");
      },
      sample: async () => ({ app: "code.exe" }),
      reset() {},
    }),
  });
  t.after(() => {
    tracker.detach();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  tracker.bind("isolated");
  // The renderer cannot inject events even after authorizing polling.
  await assert.rejects(tracker.command({ action: "transition" }));
  assert.equal(sends, 0);
  await tracker.command({ action: "start", mode: "app", apps: ["code.exe"], board: "test" });
  await new Promise((r) => setImmediate(r));
  assert.match(tracker.status, /仅定时采样/);
  assert.equal(sends, 1);
  await assert.rejects(tracker.command({ action: "transition" }));
});
