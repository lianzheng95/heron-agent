import test from "node:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createObserver } from "../../desktop/lib/skydive-vision.cjs";
import { withFocus } from "../../desktop/lib/skydive-focus.cjs";
import { cases, timeline } from "./cases.mjs";
import { capture } from "./replay.mjs";

const read = (name) =>
  JSON.parse(
    fs.readFileSync(
      new URL("../../test/reports/v1.2.0/skydive-vision-20261230/" + name + ".json", import.meta.url),
      "utf8",
    ),
  );
test("Frozen tasks contain 21 full eight-hour shifts with no unapproved or occluded reads", () => {
  const plan = read("plan");
  assert.deepEqual(plan.cases, cases);
  for (const [index, c] of cases.entries()) {
    const days = Array.from({ length: 21 }, (_, i) => timeline(c, i + 1));
    assert.equal(createHash("sha256").update(JSON.stringify(days)).digest("hex"), plan.timeline[index]);
    for (const [i, slots] of days.entries()) {
      assert.equal(slots[0].start, 0);
      assert.equal(slots.at(-1).end, 28800);
      for (const adaptive of [false, true]) {
        const r = capture(c, i + 1, adaptive);
        assert.ok(r.selected.length <= 240);
        let pos = 0;
        for (const s of r.selected) {
          while (s.t >= slots[pos].end) pos++;
          assert.equal(s.scene, slots[pos].scene);
          assert.ok(s.t >= slots[pos].clear);
        }
      }
    }
  }
});
test("The production observer agrees with the planner across applications, including two windows of one process", async () => {
  const apps = ["chrome.exe", "code.exe", "winword.exe", "ms-teams.exe", "chrome.exe"];
  const signal = new AbortController().signal;
  for (const c of cases)
    for (const adaptive of [false, true]) {
      const day = 7;
      let front,
        slot,
        t = 0,
        onFocus,
        extra = -1,
        due = false,
        available = 0,
        summary = Infinity;
      const actual = [];
      const foreground = () => front;
      const observer = withFocus(
        createObserver({
          now: () => 1000 * t,
          foreground,
          readFrame: (hwnd) => {
            assert.equal(hwnd, front.hwnd);
            if (t < slot.clear) return;
            const pixels = Buffer.alloc(64);
            pixels.writeUInt32LE(t + 1);
            return { width: 4, height: 4, pixels };
          },
          toPNG: ({ pixels }) => Buffer.from(pixels),
        }),
        foreground,
        (fn) => {
          onFocus = fn;
          return () => {};
        },
      );
      observer.watch(apps, () => {
        extra = adaptive && due ? t + 2 : -1;
      });
      for (slot of timeline(c, day)) {
        const app = apps[slot.key];
        front = { hwnd: slot.key + 1, pid: apps.indexOf(app) + 1, app };
        onFocus(front.hwnd);
        for (; t < slot.end; t++) {
          if (t % 10 !== 0 && t !== extra) continue;
          if (extra <= t) extra = -1;
          const summarising = t >= summary;
          if (summarising) summary = t + 1800;
          due = !summarising && t >= available;
          const result = await observer.sample(
            { apps, fast: true, mode: "flash", adaptive, vision: due },
            signal,
          );
          if (result.delay) extra = t + result.delay / 1000;
          if (!result.image) continue;
          assert.ok(due);
          assert.equal(Buffer.from(result.image, "base64").readUInt32LE(), t + 1);
          actual.push(t);
          if (!Number.isFinite(summary)) summary = t + 1800;
          available = t + 120;
          due = false;
          extra = -1;
        }
      }
      assert.deepEqual(
        actual,
        capture(c, day, adaptive).selected.map((r) => r.t),
        c.id + " " + adaptive,
      );
    }
});
test("All paired requests are unique and metered, with invalid model responses retained", () => {
  const results = [...read("D"), ...read("H")];
  assert.equal(results.length, 792);
  assert.equal(new Set(results.map((r) => r.id)).size, 792);
  assert.ok(
    results.every((r) => r.input >= r.hit && r.peak === (r.input - r.hit) * 200 + r.hit * 4 + r.output * 800),
  );
  assert.ok(results.reduce((n, r) => n + r.peak, 0) <= 1e8);
  assert.equal(results.filter((r) => !r.prediction).length, 2);
  assert.doesNotMatch(JSON.stringify(results), /iVBOR|Bearer |data:image|apiKey/);
});
