import { createSampling, SETTLE } from "../../desktop/lib/skydive-sampling.cjs";
import { timeline, date, checkpoints } from "./cases.mjs";
import { visualPatterns } from "../../server/skydive-patterns.ts";
import assert from "node:assert/strict";

// Replay wall time, never capture a desktop. Each useful update has fresh
// content (e.g. row/selection changed) and inherits its representative
// class prediction. A 1 s transport models the single in-flight constraint.
export function capture(c, d, adaptive, offset = 0) {
  const sampler = createSampling();
  let key,
    next = offset,
    extra = -1,
    due = false,
    blocked = 0,
    delayed = 0,
    summary = Infinity,
    summaries = 0;
  const selected = [];
  for (const slot of timeline(c, d)) {
    if (slot.key !== key) {
      key = slot.key;
      if (adaptive) {
        sampler.focus(key, slot.start * 1000);
        extra = due ? slot.start + SETTLE / 1000 : -1;
      }
    }
    for (let t = slot.start; t < slot.end; t++) {
      if (t % 10 !== 0 && t !== extra) continue;
      if (extra <= t) extra = -1;
      if (t >= summary && summaries < 16) {
        summaries++;
        summary = t + 1800;
        due = false;
        extra = -1;
        continue;
      }
      if (t < next || selected.length >= 240) continue;
      due = true;
      if (adaptive) {
        const result = sampler.decide(key, t * 1000);
        if (result.delay) extra = t + result.delay / 1000;
        if (result.deferred) delayed++;
        if (!result.capture) continue;
      }
      if (t < slot.clear) {
        blocked++;
        if (adaptive) {
          const delay = sampler.missed();
          if (delay) extra = t + delay / 1000;
        }
        continue;
      }
      assert.ok(!selected.length || t - selected.at(-1).t >= 120);
      selected.push({ t, scene: slot.scene, hour: 9 + Math.floor(t / 3600) });
      if (adaptive) sampler.sent(key);
      if (!Number.isFinite(summary)) summary = t + 1800;
      due = false;
      next = t + 120;
      extra = -1;
    }
  }
  return { selected, blocked, delayed };
}
const cache = new Map();
export function replay(c, arm, labels = c.stages.map((s) => s.label), offset = 0) {
  let frames = 0,
    correct = 0,
    blocked = 0,
    delayed = 0;
  const events = [],
    weeks = [],
    opportunities = [];
  for (let d = 1; d <= 21; d++) {
    const id = c.id + arm + d + "-" + offset;
    if (!cache.has(id)) cache.set(id, capture(c, d, arm === "new", offset));
    const plan = cache.get(id);
    blocked += plan.blocked;
    delayed += plan.delayed;
    const daily = new Map(),
      hits = [0, 0, 0],
      recognised = [0, 0, 0];
    const predictions = typeof labels === "function" ? labels(d) : labels;
    for (const { hour, scene } of plan.selected) {
      const activity = predictions[scene] ?? "unknown";
      const gold = c.stages[scene].label;
      const match = activity === gold;
      frames++;
      if (match) correct++;
      if (scene < 6) {
        hits[scene % 3]++;
        if (match) recognised[scene % 3]++;
      }
      const key = hour + "/" + activity;
      if (!daily.has(key)) daily.set(key, { day: date(d), hour, activity, count: 0 });
      daily.get(key).count++;
    }
    events.push(...daily.values());
    for (let r = 0; r < 3; r++)
      opportunities.push({
        day: d,
        role: r,
        label: c.stages[r].label,
        hits: hits[r],
        correct: recognised[r],
        blind: c.blocked === r,
      });
    if (checkpoints.includes(d)) {
      const days = Array.from({ length: 7 }, (_, i) => date(d - 6 + i));
      const { suggestions } = visualPatterns(events, days);
      weeks.push({
        day: d,
        actual: suggestions.map((s) => s.id.slice(7)).sort(),
        events: [...daily.values()].slice(-48),
      });
    }
  }
  return { frames, correct, blocked, delayed, weeks, opportunities };
}
