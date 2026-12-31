import test from "node:test";
import { skydivePlans } from "../../server/skydive-plans.js";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { createSampling } = require("../../desktop/lib/skydive-sampling.cjs");
const { createObserver } = require("../../desktop/lib/skydive-vision.cjs");
const { createTracker } = require("../../desktop/lib/skydive.cjs");

test("Delay a recurring foreground sample in favor of an underserved window, with a bounded wait", () => {
  const s = createSampling();
  s.focus("A", 0);
  assert.deepEqual(s.decide("A", 1000), { delay: 1000 });
  assert.ok(s.decide("A", 2000).capture);
  s.sent("A");
  s.focus("B", 42000);
  s.focus("A", 112000);
  assert.ok(s.decide("A", 122000).deferred);
  assert.ok(s.decide("A", 141999).deferred);
  assert.ok(s.decide("A", 142000).capture);
  s.sent("A");
  s.focus("B", 200000);
  assert.ok(s.decide("B", 262000).capture);
  assert.equal(s.missed(), 3000);
  assert.equal(s.missed(), undefined);
  s.sent("B");
  assert.equal(s.missed(), 3000);
});
test("Very short focus changes never authorize a frame, even at the fairness deadline", () => {
  const s = createSampling();
  for (let n = 0; n < 60; n++) assert.equal(s.decide(n, n * 500).delay, 2000);
  assert.ok(s.decide(59, 31500).capture);
});
test("A fresh foreground and gate are required after occlusion. Identical returns are suppressed and a reset clears the session", async () => {
  let clock = 0,
    covered = true,
    count = 0;
  const app = "code.exe";
  let front = { hwnd: 1, pid: 5, app };
  const pixels = Buffer.alloc(64, 255);
  const observer = createObserver({
    now: () => clock,
    foreground: () => front,
    readFrame: () => {
      count++;
      if (covered) return;
      pixels.fill(127);
      pixels[0] = 3;
      return { width: 4, height: 4, pixels };
    },
    toPNG: () => Buffer.from("fixture"),
  });
  const poll = (at: number, vision = true, adaptive = true) => {
    clock = at;
    return observer.sample({ apps: [app], mode: "flash", vision, adaptive }, new AbortController().signal);
  };
  assert.equal((await poll(0)).delay, 2000);
  assert.equal((await poll(2000)).delay, 3000);
  assert.equal((await poll(5000)).delay, undefined);
  assert.equal(count, 2);
  covered = false;
  assert.deepEqual(await poll(6000, false), { app });
  assert.equal(count, 2);
  assert.ok((await poll(10000)).image);
  assert.ok(pixels.every((v) => v === 0));
  front = { ...front, hwnd: 2 };
  clock = 11000;
  observer.focus(front);
  front = { ...front, hwnd: 1 };
  clock = 12000;
  observer.focus(front);
  assert.equal((await poll(130000)).duplicate, true);
  observer.reset();
  assert.equal((await poll(131000)).delay, 2000);
  assert.ok((await poll(133000)).image);
  front = { ...front, app: "excluded.exe" };
  assert.equal(await poll(260000), undefined);
  front = { ...front, app };
  assert.ok((await poll(270000, true, false)).image);
});
test("A same-process window switch during PNG encoding drops the stale frame and clears buffers", async () => {
  let time = 0,
    hwnd = 1;
  const pixels = Buffer.alloc(64, 1),
    png = Buffer.alloc(16, 1);
  pixels[0] = 0;
  const observer = createObserver({
    foreground: () => ({ hwnd, pid: 5, app: "code.exe" }),
    now: () => time,
    readFrame: () => ({ width: 4, height: 4, pixels }),
    toPNG: () => {
      hwnd++;
      return png;
    },
  });
  const poll = () =>
    observer.sample(
      { apps: ["code.exe"], mode: "flash", vision: true, adaptive: true },
      new AbortController().signal,
    );
  await poll();
  time = 2100;
  assert.equal(await poll(), undefined);
  assert.ok(pixels.every((v) => v === 0) && png.every((v) => v === 0));
});
test("A delayed check is coalesced, re-gated and cancelled on lock, exclusion and pause", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sky-vision-timer-"));
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const tick = async (n: number) => {
    t.mock.timers.tick(n);
    await new Promise((resolve) => setImmediate(resolve));
  };
  let gates = 0,
    captures = 0,
    ready = true;
  let emit!: (event: any) => void;
  const sent: any[] = [];
  const tracker = createTracker({
    file: path.join(dir, "grant.json"),
    available: () => true,
    confirm: async () => true,
    idle: () => false,
    notify: () => {},
    request: async (_: string, b: any) => {
      if (b.action === "gate") gates++;
      if (b.action === "sample" || b.action === "transition") sent.push(b);
      return {
        plans: skydivePlans,
        grant: "authorized",
        active: true,
        fast: true,
        adaptive: true,
        vision: ready,
      };
    },
    createObserver: () => ({
      watch: (_: string[], fn: any) => {
        emit = fn;
        return () => {};
      },
      reset() {},
      sample: async ({ vision, adaptive }: any) => {
        assert.ok(adaptive);
        if (vision) captures++;
        return { app: "code.exe", delay: 3000, warning: "unavailable" };
      },
    }),
  });
  t.after(() => {
    tracker.detach();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  tracker.bind("sample");
  await tracker.command({ action: "start", apps: ["code.exe"], mode: "flash", board: "sky" });
  await tick(0);
  assert.equal(gates, 1);
  assert.equal(captures, 1);
  emit({ app: "code.exe", window: 1 });
  await tick(1000);
  emit({ app: "code.exe", window: 2 });
  await tick(1500);
  assert.equal(gates, 1);
  ready = false;
  await tick(500);
  assert.equal(gates, 2);
  assert.equal(captures, 1);
  ready = true;
  await tick(7000);
  assert.equal(captures, 2);
  emit({});
  await tick(3500);
  assert.equal(captures, 2);
  emit({ app: "code.exe", window: 4 });
  tracker.hold("locked", true);
  await tick(3500);
  assert.equal(captures, 2);
  tracker.hold("locked", false);
  await tick(3000);
  assert.equal(captures, 3);
  const state = await tracker.command({ action: "view" });
  assert.equal(state.coverage[0].unavailable, 3);
  assert.equal(state.coverage[0].frames, 0);
  assert.ok(sent.every((b) => !("image" in b) && !("delay" in b)));
  await tracker.pause();
  await tick(6000);
  assert.equal(captures, 3);
  assert.deepEqual((await tracker.command({ action: "view" })).coverage, []);
});

test("Uniform protected frames are erased without encoding or assigning a label", async () => {
  let now = 0;
  const pixels = Buffer.alloc(400, 255);
  const observer = createObserver({
    foreground: () => ({ app: "code.exe", pid: 11, hwnd: 2 }),
    now: () => now,
    readFrame: () => ({ width: 10, height: 10, pixels }),
    toPNG: () => assert.fail("should not encode"),
  });
  const poll = () =>
    observer.sample(
      { apps: ["code.exe"], mode: "flash", vision: true, adaptive: true },
      new AbortController().signal,
    );
  await poll();
  now = 2000;
  const sample = await poll();
  assert.equal(sample.image, undefined);
  assert.equal(sample.unavailable, true);
  assert.equal(sample.delay, 3000);
  assert.ok(pixels.every((v) => v === 0));
});
test("A stale foreground from another approved window of the same app cannot inherit a delayed sample", async () => {
  const { withFocus } = require("../../desktop/lib/skydive-focus.cjs");
  let hwnd = 1;
  const observer = withFocus(
    {
      reset() {},
      async sample() {
        hwnd++;
        return { app: "code.exe", image: "fixture" };
      },
    },
    () => ({ hwnd, pid: 22, app: "code.exe" }),
    () => {},
  );
  const result = await observer.sample(
    { adaptive: true, fast: true, vision: true },
    new AbortController().signal,
  );
  assert.equal(result, undefined);
});

test("Live observation pairs only changed frames of one authorized client, in temporal order", async () => {
  let clock = 0,
    reads = 0,
    value = 1,
    front = { hwnd: 1, pid: 1, app: "code.exe" };
  const buffers: Buffer[] = [];
  const observer = createObserver({
    now: () => clock,
    foreground: () => front,
    readFrame: () => {
      reads++;
      const pixels = Buffer.alloc(256, value);
      pixels[0] = 0;
      buffers.push(pixels);
      return { width: 8, height: 8, pixels };
    },
    toPNG: ({ pixels }: any) => Buffer.from([pixels[1]]),
  });
  const poll = (t: number, vision: boolean, observe = true) => {
    clock = t;
    return observer.sample({ mode: "live", apps: ["code.exe"], vision, observe }, new AbortController().signal);
  };
  await poll(0, true, false);
  assert.equal(reads, 0);
  const first = await poll(1000, true);
  assert.equal(first.image, "AQ==");
  assert.ok(buffers[0].every((v) => v === 0));
  assert.equal((await poll(2000, false)).duplicate, true);
  value = 2;
  const waiting = await poll(3000, false);
  assert.equal(waiting.image, undefined);
  const pending = buffers.at(-1)!;
  assert.ok(pending.some(Boolean));
  value = 3;
  const pair = await poll(6000, true);
  assert.deepEqual([pair.previousImage, pair.image], ["Ag==", "Aw=="]);
  assert.ok(pending.every((v) => v === 0));
  value = 4;
  await poll(7000, false);
  front = { ...front, hwnd: 2 };
  observer.focus(front);
  assert.ok(buffers.at(-1)!.every((v) => v === 0));
  value = 5;
  const next = await poll(11000, true);
  assert.equal(next.previousImage, undefined);
  value = 6;
  await poll(12000, false);
  const beforeBlock = buffers.at(-1)!;
  await poll(13000, false, false);
  assert.ok(beforeBlock.every((v) => v === 0));
  value = 7;
  await poll(14000, false);
  value = 8;
  assert.equal((await poll(19000, true)).previousImage, undefined);
  value = 9;
  await poll(20000, false);
  front = { ...front, app: "private.exe" };
  assert.equal(await poll(21000, true), undefined);
  assert.ok(buffers.every((b) => b.every((v) => v === 0)));
});
test("The five second memory limit holds without another poll and manual stop wipes pending pixels", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pixels = Buffer.alloc(64);
  const observer = createObserver({
    foreground: () => ({ hwnd: 9, pid: 10, app: "code.exe" }),
    readFrame: () => {
      pixels[1] = 71;
      return { width: 4, height: 4, pixels };
    },
    toPNG: () => assert.fail("no encoding during cooldown"),
  });
  const read = () =>
    observer.sample(
      { mode: "live", apps: ["code.exe"], observe: true, vision: false },
      new AbortController().signal,
    );
  await read();
  t.mock.timers.tick(4999);
  assert.equal(pixels[1], 71);
  t.mock.timers.tick(1);
  assert.equal(pixels[1], 0);
  await read();
  observer.reset();
  assert.equal(pixels[1], 0);
});
