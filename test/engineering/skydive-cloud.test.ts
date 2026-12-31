import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Store } from "../../server/store.js";
import { PluginService } from "../../server/plugins/service.js";
import { BUILTIN_PLUGINS } from "../../server/plugins/registry.js";
import { WorkbenchService } from "../../server/workbench/service.js";
import { skydiveCommand, pruneSkydive } from "../../server/skydive.js";
import { ensureMemoryFiles, readProfile } from "../../server/memory.js";
import { flashCostSince, type CloudContext } from "../../server/skydive-cloud.js";
import {
  flashRequest,
  parseActivity,
  parseInsight,
  type FlashInput,
  type FlashResult,
  type Evidence,
} from "../../server/skydive-flash.js";

const require = createRequire(import.meta.url);
const { createObserver } = require("../../desktop/lib/skydive-vision.cjs");
const { createTracker } = require("../../desktop/lib/skydive.cjs");
const apps = ["code.exe"];
const image = "iVBORw0KGgoAAAAAAAAAAAAAAAAAAAAA";
const now = (day = 30, min = 0, sec = 0) => new Date(2026, 11, day, 9, min, sec);
const settle = () => new Promise<void>((done) => setImmediate(done));
const reply = (value: unknown): FlashResult => ({
  value,
  usage: { input: 386, hit: 0, output: 6, peak: 82000 },
  elapsedMs: 417,
});
const blank = { focus: "unknown", habit: "unknown", sequence: [] };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sky-cloud-test-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  ensureMemoryFiles(store);
  const board = new WorkbenchService(store).create({ scenarioId: "always-on" }).id;
  const plugins = new PluginService(store, BUILTIN_PLUGINS);
  plugins.update("skydive", { enabled: true });
  store.updateSettings({ demoMode: false, paused: false, apiConnections: [] });
  const calls: FlashInput[] = [];
  const context: CloudContext = {
    transport: async (input, key) => {
      assert.equal(key, "fixture-key");
      calls.push(input);
      return reply(input.pass === "vision" ? { activity: "debugging" } : blank);
    },
  };
  const cmd = (action: string, params: object = {}, at = now()) =>
    skydiveCommand(store, { action, board, ...params }, at, context) as any;
  const register = () =>
    store.upsertApiConnection({
      name: "fixture",
      provider: "deepseek",
      model: "deepseek-flash",
      apiKey: "fixture-key",
      makeActive: true,
    });
  const start = (mode = "flash") => ({ grant: cmd("start", { mode, apps }).grant, apps, mode });
  const sample = (g: { grant: string }, at = now(), extra: object = {}) =>
    cmd("sample", { grant: g.grant, run: "r1", app: apps[0], image, ...extra }, at);
  return { dir, store, board, plugins, cmd, context, calls, register, start, sample };
}

test("Flash requires a registered, pinned connection, a separate grant and a matching foreground application", async (t) => {
  const f = fixture(t);
  assert.equal(f.cmd("view").cloud.ready, false);
  assert.throws(() => f.start(), /DeepSeek/);
  const conn = f.register();
  for (const mode of ["app", "delta", "ocr"]) f.sample(f.start(mode));
  const g = f.start();
  assert.equal(f.cmd("gate", g).vision, true);
  f.sample(g, now(), { app: "unselected.exe" });
  f.sample(g, now(), { grant: "stale" });
  f.sample(g, now(), { run: undefined });
  f.context.current = () => false;
  f.sample(g);
  f.context.current = () => true;
  f.context.capped = (reserve) => reserve > 0;
  assert.match(f.cmd("gate", g).problem, /预算/);
  f.sample(g);
  f.context.capped = () => false;
  f.store.updateSettings({ paused: true });
  assert.equal(f.cmd("gate", g).vision, false);
  f.store.updateSettings({ paused: false, demoMode: true });
  f.sample(g);
  f.store.updateSettings({ demoMode: false });
  f.store.upsertApiConnection({
    name: "second",
    provider: "deepseek",
    model: "deepseek-flash",
    apiKey: "other-key",
    makeActive: true,
  });
  assert.equal(f.calls.length, 0);
  f.sample(g);
  await settle();
  assert.equal(f.calls.length, 1);
  f.store.deleteApiConnection(conn.id);
  assert.equal(f.cmd("gate", g, now(30, 5)).vision, false);
  assert.doesNotMatch(JSON.stringify(f.cmd("view")), /fixture-key|other-key|iVBOR/);
});

test("Vision samples are throttled, summaries are deidentified and recurring suggestions require three eligible days and confirmation", async (t) => {
  const f = fixture(t);
  f.register();
  const g = f.start();
  const before = readProfile(f.store);
  for (let day = 28; day <= 30; day++) {
    for (let tick = 0; tick <= 120; tick++) {
      const at = now(day, 0, tick * 10);
      const sent = tick === 0 || tick === 12 || tick === 24;
      f.sample(g, at, { image: sent ? image : undefined, title: "private-value" });
      if (sent) await settle();
      if (tick === 1) assert.equal(f.cmd("gate", g, at).vision, false);
    }
    assert.equal(f.cmd("gate", g, now(day, 29, 59)).summary, false);
    assert.equal(f.cmd("gate", g, now(day, 30)).summary, true);
    f.sample(g, now(day, 30));
    await settle();
    const report = f.cmd("view", {}, now(day, 31));
    assert.equal(report.cloud.vision, 3);
    assert.equal(report.cloud.summary, 1);
    assert.equal(report.daily.digest.focus, "排查故障");
    assert.deepEqual(report.daily.observations, [{ name: "排查故障", count: 3 }]);
    assert.equal(
      report.suggestions.some((s: any) => s.id === "visual-debugging"),
      day === 30,
    );
    assert.equal(report.sharing, false);
  }
  assert.equal(readProfile(f.store), before);
  assert.equal(f.calls.length, 12);
  const summary = f.calls.at(-1)!;
  assert.equal(summary.pass, "summary");
  assert.doesNotMatch(JSON.stringify(summary), /iVBOR|private-value|code.exe|fixture-key/);
  if (summary.pass === "summary")
    assert.deepEqual(summary.events, [{ day: "2026-12-30", hour: 9, activity: "debugging", count: 3 }]);
  assert.ok(flashCostSince(f.store, now().toISOString()) > 0);
  f.cmd("save", { suggestion: "visual-debugging" });
  assert.match(readProfile(f.store), /排查故障/);
  pruneSkydive(f.store, now(61));
  assert.equal(f.store.db.getMeta("skydive:flash:events:v1"), "[]");
  assert.equal(f.store.db.getMeta("skydive:flash:insights:v1"), "[]");
});

test("A pending image cannot queue more work or resurrect cleared, paused or revoked observations", async (t) => {
  for (const action of ["pause", "clear", "disable"]) {
    const f = fixture(t);
    f.register();
    const g = f.start();
    let finish!: (value: FlashResult) => void;
    let signal!: AbortSignal;
    let count = 0;
    f.context.transport = (_input, _key, sig) => {
      count++;
      signal = sig;
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    f.sample(g);
    f.sample(g, now(30, 3));
    assert.equal(count, 1);
    if (action === "disable") f.plugins.update("skydive", { enabled: false });
    else f.cmd(action, { grant: g.grant });
    assert.equal(signal.aborted, true);
    finish(reply({ activity: "coding" }));
    await settle();
    assert.deepEqual(f.cmd("view").daily.observations, []);
    assert.equal(f.cmd("view").cloud.peakCny, 0.016);
    assert.equal(f.cmd("gate", g).active, false);
  }
});

test("Authentication failure blocks cloud until renewed consent, preserving local usage and the daily cap", async (t) => {
  const f = fixture(t);
  f.register();
  const g = f.start();
  let attempts = 0;
  f.context.transport = async () => {
    attempts++;
    throw Error("DeepSeek HTTP 401");
  };
  f.sample(g);
  await settle();
  f.sample(g, now(30, 0, 10));
  f.sample(g, now(30, 4));
  assert.equal(attempts, 1);
  assert.equal(f.cmd("view").daily.seconds, 10);
  assert.equal(f.cmd("view").cloud.peakCny, 0);
  assert.match(f.cmd("gate", g, now(31)).problem, /鉴权/);
  const updated = f.start();
  f.context.transport = async () => {
    throw Error("timeout");
  };
  for (let i = 1; i <= 75; i++) {
    f.sample(updated, now(30, 2 * i));
    await settle();
  }
  assert.equal(f.cmd("view").cloud.peakCny, 1.2);
  f.cmd("clear");
  const next = f.start();
  assert.match(f.cmd("gate", next, now(30, 180)).problem, /预算/);
  assert.equal(f.cmd("gate", next, now(31)).vision, true);
});

test("Flash sends one low-detail PNG or bounded evidence, no tools, model text or extra fields", () => {
  const v = flashRequest({ pass: "vision", image });
  assert.equal(v.model, "deepseek-flash");
  assert.deepEqual(v.thinking, { type: "disabled" });
  assert.equal("tools" in v, false);
  assert.match(JSON.stringify(v), /data:image\/png;base64/);
  assert.match(JSON.stringify(v), /"detail":"low"/);
  assert.match(
    JSON.stringify(flashRequest({ pass: "vision", image, detail: "original" })),
    /"detail":"original"/,
  );
  assert.throws(() => flashRequest({ pass: "vision", image: "https://example.invalid" }));
  const e = { day: "2026-12-30", hour: 9, activity: "review" as const, count: 3, caption: "sensitive" };
  assert.doesNotMatch(
    JSON.stringify(flashRequest({ pass: "summary", events: Array(48).fill(e) })),
    /sensitive|image_url/,
  );
  assert.throws(() => flashRequest({ pass: "summary", events: Array(49).fill(e) }));
  assert.throws(() => parseActivity({ activity: "__proto__" }));
  assert.throws(() => parseActivity({ activity: "run command" }));
  assert.deepEqual(parseInsight({ ...blank, sequence: ["untrusted"] }, [e]), {
    focus: "review",
    sequence: ["review"],
  });
  assert.throws(() => parseInsight({ unrelated: "arbitrary text" }, [e]));
  const events: Evidence[] = [
    e,
    { ...e, activity: "design" },
    { ...e, hour: 10, activity: "meeting", count: 2 },
  ];
  assert.deepEqual(
    parseInsight(
      { focus: "design", sequence: ["coding", "review", "design", "meeting"], habit: "review" },
      events,
    ),
    { focus: "unknown", sequence: [] },
  );
  assert.deepEqual(parseInsight(blank, [{ ...e, activity: "unknown" }]), { focus: "unknown", sequence: [] });
});

test("Flash frame capture requires a server slot, clears buffers, skips identical images and drops focus races", async () => {
  let front = { hwnd: 1, pid: 1, app: apps[0] },
    reads = 0,
    race = false;
  let pixels = Buffer.alloc(1),
    png = Buffer.alloc(1);
  const watcher = createObserver({
    foreground: () => front,
    readFrame() {
      reads++;
      pixels = Buffer.alloc(16, reads <= 2 ? 1 : 2);
      return { width: 2, height: 2, pixels };
    },
    toPNG() {
      if (race) front = { ...front, hwnd: 2 };
      png = Buffer.from(image, "base64");
      return png;
    },
  });
  const sample = (vision: boolean) =>
    watcher.sample({ mode: "flash", apps, vision }, new AbortController().signal);
  assert.equal((await sample(false)).image, undefined);
  assert.equal(reads, 0);
  assert.equal((await sample(true)).image, image);
  assert.ok(!pixels.some(Boolean) && !png.some(Boolean));
  await sample(false);
  assert.equal((await sample(true)).image, undefined);
  race = true;
  assert.equal(await sample(true), undefined);
  assert.ok(!pixels.some(Boolean) && !png.some(Boolean));
  front = { ...front, app: "other.exe" };
  assert.equal(await sample(true), undefined);
  assert.equal(reads, 3);
});

test("Desktop always asks for explicit cloud consent and never forwards images from local modes", async (t) => {
  const f = fixture(t);
  f.register();
  let yes = false,
    warning = "";
  const tracker = createTracker({
    file: path.join(f.dir, "consent.json"),
    available: () => true,
    idle: () => false,
    notify: () => {},
    confirm: async (title: string, detail: string) => {
      warning = title + detail;
      return yes;
    },
    request: async (_name: string, body: any) => {
      if (body.action === "sample" && !body.grant) throw Error();
      return f.cmd(body.action, body);
    },
    createObserver: () => ({ reset() {}, sample: async () => ({ app: apps[0], image }) }),
  });
  t.after(() => tracker.detach());
  tracker.bind("Test");
  const start = (mode: string) => tracker.command({ action: "start", board: f.board, apps, mode });
  await start("flash");
  assert.match(warning, /截图/);
  assert.match(warning, /¥1.20/);
  assert.equal(tracker.active, false);
  yes = true;
  await start("app");
  await settle();
  assert.equal(f.calls.length, 0);
  await start("flash");
  await settle();
  assert.equal(f.calls.length, 1);
  assert.match(tracker.status, /云端/);
  assert.doesNotMatch(fs.readFileSync(path.join(f.dir, "consent.json"), "utf8"), /iVBOR|fixture-key/);
});

test("New grants count intra-app and sub-second transitions, never upload from a transition and cannot cross consent boundaries", async (t) => {
  const f = fixture(t);
  f.register();
  const legacy = f.start();
  const start = now().getTime();
  const emit = (grant: string, ms: number, app: string | undefined, window: number) =>
    f.cmd("transition", { grant, app, window, run: "x", image }, new Date(start + ms));
  assert.equal(emit(legacy.grant, 0, apps[0], 1).active, false);
  const { grant } = f.cmd("start", { mode: "flash", apps, fast: true });
  assert.equal(f.cmd("gate", { grant, mode: "flash", apps, adaptive: true }).adaptive, false);
  emit(grant, 0, apps[0], 1);
  emit(grant, 400, apps[0], 2);
  emit(grant, 500, apps[0], 2);
  emit(grant, 900, apps[0], 3);
  emit(grant, 1500, apps[0], 4);
  emit(grant, 2250, undefined, 5);
  emit(grant, 4200, "secret.exe", 6);
  emit(grant, 6000, apps[0], 7);
  emit(grant, 7000, undefined, 8);
  await settle();
  assert.equal(f.calls.length, 0);
  const report = f.cmd("view");
  assert.equal(report.cloud.vision, 0);
  assert.equal(report.daily.seconds, 3);
  assert.equal(report.daily.switches, 3);
  assert.doesNotMatch(JSON.stringify(report), /secret.exe|iVBOR/);
  f.cmd("pause", { grant });
  assert.equal(emit(grant, 8000, apps[0], 9).active, false);
  const next = f.cmd("start", { mode: "flash", apps, fast: true, adaptive: true });
  assert.equal(f.cmd("gate", { ...next, mode: "flash", apps }).adaptive, true);
  f.sample(next);
  await settle();
  assert.deepEqual(f.calls, [{ pass: "vision", image, detail: "original" }]);
});

test("The seven-day panel keeps every supported habit distinct from pending and temporary tasks; only eligible IDs enter memory", (t) => {
  const f = fixture(t);
  const before = readProfile(f.store);
  f.cmd("view");
  const rows: any[] = [];
  for (let d = 24; d <= 30; d++) {
    const day = "2026-12-" + d;
    f.store.db.run("INSERT INTO skydive_hours VALUES(?,?,?,?,?,?,?)", day, 9, "code.exe", "开发", 1800, 1, 0);
    for (const [hour, activity] of [
      [9, "coding"],
      [13, "data"],
    ])
      rows.push({ day, hour, activity, count: 6 });
    if (d === 29) rows.push({ day, hour: 15, activity: "review", count: 9 });
    if (d < 27) rows.push({ day, hour: 17, activity: "meeting", count: 3 });
  }
  f.store.db.setMeta("skydive:flash:events:v1", JSON.stringify(rows));
  const view = f.cmd("view");
  assert.deepEqual(
    view.suggestions.filter((x: any) => x.id.startsWith("visual-")).map((x: any) => x.id),
    ["visual-coding", "visual-data"],
  );
  assert.deepEqual(
    view.temporary.map((x: any) => x.activity),
    ["review"],
  );
  assert.deepEqual(
    view.pending.map((x: any) => x.activity),
    ["meeting"],
  );
  for (const id of ["visual-review", "visual-meeting"]) assert.throws(() => f.cmd("save", { suggestion: id }));
  assert.equal(readProfile(f.store), before);
  f.cmd("dismiss", { suggestion: "visual-data" });
  f.cmd("save", { suggestion: "visual-coding" });
  assert.match(readProfile(f.store), /编写代码/);
  assert.ok(!f.cmd("view").suggestions.some((x: any) => x.id === "visual-data"));
  f.cmd("clear");
  assert.deepEqual(f.cmd("view").temporary, []);
  assert.deepEqual(f.cmd("view").pending, []);
});

test("Live observation requires the current quote and explicit cost confirmation before any local or paid observation", async (t) => {
  const f = fixture(t);
  f.register();
  const live = f.cmd("view").plans.live;
  assert.equal(live.month, "预计每月 ¥44.33–427.81");
  assert.match(live.limit, /5760.*96.*¥36.00.*¥1080.00/);
  const request = { action: "start", board: f.board, apps, mode: "live", quote: "fake" };
  assert.throws(() => f.cmd("start", request), /费用/);
  const file = path.join(f.dir, "consent.json");
  let accepted = false,
    local = 0;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const tracker = createTracker({
    file,
    available: () => true,
    idle: () => false,
    notify: () => {},
    confirm: async (title: string, detail: string, warning: boolean) => {
      assert.ok(warning);
      assert.match(title, /高消费功能.*预计每月 ¥44.33–427.81/);
      assert.match(detail, /每天 8 小时.*每月 30 天/);
      assert.match(detail, /每日按高峰价限额 ¥36.00/);
      assert.match(detail, /1–2 张/);
      assert.equal(local, 0);
      return accepted;
    },
    request: async (_: string, b: any) => f.cmd(b.action, b),
    createObserver: () => ({
      reset() {},
      sample: async (cfg: any) => {
        local++;
        assert.equal(cfg.observe, true);
        return { app: apps[0], image };
      },
    }),
  });
  t.after(() => tracker.detach());
  tracker.bind("Synthetic");
  await tracker.command(request);
  await settle();
  assert.equal(local, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(fs.existsSync(file), false);
  accepted = true;
  await tracker.command(request);
  await settle();
  assert.equal(local, 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {});
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(local, 2);
  assert.equal(f.calls.length, 1);
  await tracker.pause();
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(local, 2);
});
test("Live plans allow local frames during cooldown, bound paired uploads, and summarize after five minutes", async (t) => {
  const f = fixture(t);
  f.register();
  const quote = f.cmd("view").plans.live.revision;
  const { grant } = f.cmd("start", { mode: "live", apps, quote, fast: true });
  const g = { mode: "live", grant, apps, quote };
  assert.equal(f.cmd("gate", { ...g, quote: "stale" }).active, false);
  assert.equal(f.cmd("gate", { ...g, mode: "flash" }).active, false);
  const earlier = image + "AAAA";
  f.sample(g, now(), { previousImage: earlier });
  await settle();
  const first = f.calls[0];
  assert.deepEqual(first, { pass: "vision", image, previousImage: earlier, detail: "original" });
  const payload = JSON.stringify(flashRequest(first));
  assert.ok(payload.includes(earlier) && payload.indexOf(earlier) < payload.lastIndexOf(image));
  assert.throws(() => flashRequest({ ...first, pass: "vision", image, previousImage: "https://wrong" }));
  assert.equal(f.cmd("gate", g, now(30, 0, 1)).observe, true);
  assert.equal(f.cmd("gate", g, now(30, 0, 4)).vision, false);
  assert.equal(f.cmd("gate", g, now(30, 0, 5)).vision, true);
  f.sample(g, now(30, 0, 4));
  f.sample(g, now(30, 0, 5), { previousImage: "invalid" });
  await settle();
  assert.equal(f.calls.length, 1);
  f.context.capped = () => true;
  assert.equal(f.cmd("gate", g, now(30, 0, 6)).observe, false);
  f.context.capped = () => false;
  assert.equal(f.cmd("gate", g, now(30, 5)).summary, true);
  f.sample(g, now(30, 5));
  await settle();
  assert.equal(f.calls[1].pass, "summary");
  assert.doesNotMatch(JSON.stringify(f.calls[1]), /iVBOR/);
  const old = f.start();
  assert.equal(f.cmd("gate", old, now(30, 6)).observe, false);
  f.sample(old, now(30, 6), { previousImage: earlier });
  await settle();
  assert.deepEqual(f.calls[2], { pass: "vision", image });
});
test("Compressed live metering keeps exact usage, daily caps and partial spend across clears", async (t) => {
  const f = fixture(t);
  f.register();
  const quote = f.cmd("view").plans.live.revision;
  const g = { ...f.cmd("start", { mode: "live", apps, quote }), mode: "live", apps, quote };
  for (let i = 0; i < 203; i++) {
    f.sample(g, now(30, 0, i * 5));
    await settle();
  }
  const report = f.cmd("view", {}, now(30, 18)).cloud;
  assert.equal(report.vision, 200);
  assert.equal(report.summary, 3);
  assert.equal(report.peakCny, (203 * 82000) / 1e8);
  const usd = flashCostSince(f.store, now().toISOString());
  assert.ok(
    usd > 0 && Math.abs(flashCostSince(f.store, now(30, 0, 500).toISOString()) - (usd * 103) / 203) < 1e-9,
  );
  const key = "skydive:flash:meter:v1";
  const m = JSON.parse(f.store.db.getMeta(key)!);
  assert.ok(m.rolled.count > 100 && m.entries.length < 30);
  m.rolled.peak = 36e8;
  f.store.db.setMeta(key, JSON.stringify(m));
  assert.equal(f.cmd("gate", g, now(30, 19)).observe, false);
  f.cmd("clear");
  const next = { ...g, ...f.cmd("start", { mode: "live", apps, quote }) };
  assert.match(f.cmd("gate", next, now(30, 19)).problem, /预算/);
  assert.equal(f.cmd("gate", next, now(31)).vision, true);
});
