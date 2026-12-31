// Offline coverage probe. Use the same frozen shift for both observers.
// It exercises sampling only, never calls a provider or opens a real desktop.
import { createObserver } from "../../desktop/lib/skydive-vision.cjs";
import { skydivePlans } from "../../server/skydive-plans.ts";
import { cases, timeline } from "./cases.mjs";
import { capture } from "./replay.mjs";
import assert from "node:assert/strict";

const plan = skydivePlans.live;
const apps = ["chrome.exe", "excel.exe", "code.exe", "ms-teams.exe", "chrome.exe"];
const signal = new AbortController().signal;
const output = [];
for (const c of cases) {
  const day = 7;
  const baseline = new Set(capture(c, day, true).selected.map((s) => s.t));
  const counts = {
    id: c.id,
    visible: 0,
    old: 0,
    live: 0,
    brief: 0,
    oldBrief: 0,
    liveBrief: 0,
    paired: 0,
    calls: 0,
    summaries: 0,
  };
  let t,
    slot,
    front,
    readyAt = 0,
    nextSummary = Infinity;
  const observer = createObserver({
    foreground: () => front,
    now: () => t * 1000,
    readFrame: () => {
      if (t < slot.clear) return;
      // A new page or row each second. The timestamp verifies frame ordering.
      const pixels = Buffer.alloc(64);
      pixels.writeUInt32LE(t + 1);
      return { pixels, width: 4, height: 4 };
    },
    toPNG: (frame) => Buffer.from(frame.pixels),
  });
  for (slot of timeline(c, day)) {
    if (front?.hwnd !== slot.key + 1) {
      const app = apps[slot.key];
      front = { app, pid: 1 + apps.indexOf(app), hwnd: slot.key + 1 };
      observer.focus(front);
    }
    let old = false,
      live = false;
    for (t = slot.start; t < slot.end; t++) {
      if (baseline.has(t)) old = true;
      const summary = t >= nextSummary && counts.summaries < plan.summary;
      if (summary) {
        counts.summaries++;
        nextSummary = t + 60 * plan.minutes;
      }
      const vision = !summary && t >= readyAt && counts.calls < plan.vision;
      const r = await observer.sample(
        { apps, mode: "live", observe: counts.calls < plan.vision, vision },
        signal,
      );
      if (!r.image) continue;
      assert.ok(vision && t >= slot.clear);
      assert.equal(Buffer.from(r.image, "base64").readUInt32LE(), t + 1);
      if (r.previousImage) {
        const stamp = Buffer.from(r.previousImage, "base64").readUInt32LE() - 1;
        assert.ok(stamp < t && t - stamp < 5);
        counts.paired++;
      }
      live = true;
      if (!counts.calls) nextSummary = t + 60 * plan.minutes;
      readyAt = t + plan.seconds;
      counts.calls++;
    }
    if (slot.end <= slot.clear) continue;
    counts.visible++;
    counts.old += Number(old);
    counts.live += Number(live);
    if (slot.end - slot.start < 30) {
      counts.brief++;
      counts.oldBrief += Number(old);
      counts.liveBrief += Number(live);
    }
  }
  observer.reset();
  assert.ok(counts.calls <= plan.vision && counts.summaries <= plan.summary);
  assert.ok(counts.liveBrief > counts.oldBrief);
  output.push(counts);
}
const totals = {};
for (const key of Object.keys(output[0]).slice(1)) totals[key] = output.reduce((s, r) => s + r[key], 0);
console.table([...output, { id: "total", ...totals }]);
