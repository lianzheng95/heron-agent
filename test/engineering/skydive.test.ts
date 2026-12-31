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
import { workbenchScope } from "../../server/workbench/scope.js";
import { skydiveCommand, skydiveReport, canShareSkydive } from "../../server/skydive.js";
import { ensureMemoryFiles, readProfile, parseProfileEntries } from "../../server/memory.js";

const require = createRequire(import.meta.url);
const { createTracker } = require("../../desktop/lib/skydive.cjs");
const { createObserver, classify } = require("../../desktop/lib/skydive-vision.cjs");
const { readBoxes } = require("../../desktop/lib/open-skydive/ocr.cjs");
const { basenameOfPath, normalizeAppId } = require("../../desktop/lib/open-skydive/foreground.cjs");
const { diffFrame } = require("../../desktop/lib/open-skydive/frame-delta.cjs");
const apps = ["code.exe", "excel.exe"];
const when = (day: number, h = 9, m = 0, s = 0) => new Date(2026, 11, day, h, m, s);
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sky-test-"));
  const store = new Store(dir),
    plugins = new PluginService(store, BUILTIN_PLUGINS);
  ensureMemoryFiles(store);
  const service = new WorkbenchService(store);
  const board = service.create({ scenarioId: "always-on" }).id;
  const cmd = (action: string, params: object = {}, now = when(30)) =>
    skydiveCommand(store, { action, board, ...params }, now) as any;
  const start = (mode = "app") => {
    plugins.update("skydive", { enabled: true });
    const grant = cmd("start", { mode, apps }).grant;
    return { grant, apps, mode };
  };
  const sample = (grant: string, now: Date, app = "code.exe", other: object = {}) =>
    cmd("sample", { grant, app, run: "a", ...other }, now);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, plugins, service, board, cmd, start, sample, dir };
}

test("Skydive plugin is off by default, uses only authorized workbench and read tools", async (t) => {
  const { store, cmd, plugins, service, board, start } = fixture(t);
  const tool = (name = "skydive_activity", args = {}) =>
    plugins.executeTool(name, plugins.toolContext("skydive"), args);
  assert.equal(plugins.enabled("skydive"), false);
  assert.throws(() => cmd("start", { apps, mode: "app" }));
  const grant = start();
  assert.throws(() => cmd("start", { apps: ["password.exe"], mode: "app" }));
  assert.throws(() => cmd("start", { apps, mode: "raw" }));
  const scope = () =>
    workbenchScope(service.detail(board)!.scenario, plugins).tools.filter((n) => n.startsWith("skydive_"));
  assert.deepEqual(scope(), ["skydive_activity", "skydive_patterns"]);
  assert.equal((await tool()).isError, true);
  const denied = await tool("skydive_activity", { accessOnly:true });
  assert.equal(denied.isError, false);
  assert.match(JSON.stringify(denied.content), /未授权，不能读取/);
  assert.equal(cmd("view").sharing, false);
  assert.ok(!JSON.stringify(cmd("view")).includes(grant.grant));
  assert.equal(cmd("gate", { ...grant, mode: "ocr" }).active, false);
  cmd("share", { value: true });
  assert.equal(canShareSkydive(store), true);
  assert.equal((await tool()).isError, false);
  assert.equal((await tool("skydive_patterns")).isError, false);
  const probe = await tool("skydive_patterns", { accessOnly:true });
  assert.match(JSON.stringify(probe.content), /已授权。未访问任何活动记录/);
  assert.doesNotMatch(JSON.stringify(probe.content), /suggestions|temporary|validDays/);
  assert.equal((await tool("skydive_activity", { day: "bad" })).isError, true);
  plugins.update("skydive", { tools: { skydive_activity: false } });
  assert.equal((await tool()).isError, true);
  assert.deepEqual(scope(), ["skydive_patterns"]);
  service.update(board, { pluginIds: [] });
  assert.deepEqual(scope(), []);
  service.update(board, { pluginIds: ["skydive"] });
  assert.equal(cmd("gate", grant).active, false);
  assert.equal(canShareSkydive(store), false);
  const next = start();
  plugins.update("skydive", { enabled: false });
  plugins.update("skydive", { enabled: true });
  assert.equal(cmd("gate", next).active, false);
  const renewed = start();
  service.remove(board);
  assert.equal(cmd("gate", renewed).active, false);
  assert.throws(() => cmd("view"));
});

test("Skydive bounds intervals, deduplicates ticks, splits midnight and never stores titles, free text or samples", (t) => {
  const { store, start, sample, cmd } = fixture(t);
  const { grant } = start("ocr");
  sample(grant, when(29, 23, 59, 55), "code.exe", { title: "secret text", kind: "secret text" });
  sample(grant, when(30, 0, 0, 5), "code.exe", { changed: true, kind: "表格" });
  sample(grant, when(30, 0, 0, 6));
  sample(grant, when(30, 0, 0, 15), "excel.exe");
  sample(grant, when(30, 0, 0, 25), "private.exe");
  sample(grant, when(30, 0, 0, 35));
  sample(grant, when(30, 1));
  sample(grant, when(30, 1, 0, 10), "code.exe", { run: "b" });
  const r = cmd("view");
  assert.equal(r.daily.hours[0], 15);
  assert.equal(r.daily.seconds, 15);
  assert.equal(r.daily.switches, 1);
  assert.equal(r.daily.kinds[0].name, "表格");
  assert.equal(cmd("view", { day: "2026-12-29" }).daily.changes, 1);
  assert.equal(r.week.seconds, 20);
  const rows = store.db.all("SELECT * FROM skydive_hours");
  assert.doesNotMatch(JSON.stringify(rows), /secret text|private.exe|title/);
  assert.throws(() => cmd("view", { day: "2026-11-31" }));
  assert.throws(() => cmd("view", { day: "2026-12-31" }));
  skydiveReport(store, undefined, when(60));
  assert.equal(store.db.all("SELECT * FROM skydive_hours").length, 0);
});

test("Skydive seven-day profile requires repeated evidence and explicit approval, respects dismissal and clear", (t) => {
  const { store, start, sample, cmd } = fixture(t);
  const { grant } = start();
  const before = readProfile(store);
  for (let day = 28; day <= 30; day++) {
    for (let i = 0; i <= 120; i++)
      sample(grant, when(day, 9, 0, i * 10), "code.exe", { kind: "会议", changed: true });
    if (day < 30) assert.equal(cmd("view").suggestions.length, 0);
  }
  const report = cmd("view");
  assert.equal(report.week.changes, 0);
  assert.equal(report.validDays, 3);
  assert.equal(report.suggestions.length, 2);
  assert.ok(!report.suggestions.some((s: any) => s.id.startsWith("style")));
  assert.equal(report.daily.timeline[0].top.name, "开发");
  assert.deepEqual(report.suggestions[0].days, ["2026-12-30", "2026-12-29", "2026-12-28"]);
  assert.equal(readProfile(store), before);
  assert.throws(() => cmd("save", { suggestion: "invented" }));
  cmd("dismiss", { suggestion: "period-上午" });
  assert.equal(cmd("view").suggestions.length, 1);
  assert.throws(() => cmd("save", { suggestion: "period-上午" }));
  for (let i = 0; i < 2; i++) cmd("save", { suggestion: "kind-开发" });
  assert.equal(parseProfileEntries(readProfile(store)).length, 1);
  assert.equal(cmd("view").suggestions[0].saved, true);
  cmd("share", { value: true });
  const cleared = cmd("clear");
  assert.equal(cleared.week.seconds, 0);
  assert.equal(cleared.sharing, false);
  assert.equal(sample(grant, when(30, 10)).active, false);
  assert.equal(parseProfileEntries(readProfile(store)).length, 1);
});

test("Skydive account, old grant, and duplicate board boundaries", (t) => {
  const a = fixture(t),
    b = fixture(t);
  const first = a.start(),
    next = a.start();
  b.start();
  assert.equal(b.cmd("gate", next).active, false);
  assert.equal(a.cmd("gate", first).active, false);
  a.cmd("pause", first);
  const copy = a.service.duplicate(a.board);
  a.service.remove(copy.id);
  assert.equal(a.cmd("gate", next).active, true);
  a.cmd("pause", next);
  assert.equal(a.cmd("gate", next).active, false);
});

test("Open Skydive adapters normalize paths, reject invalid frames and collapse OCR to categories", () => {
  assert.equal(basenameOfPath(normalizeAppId("win32", " C:/Users/Example/Code.EXE ")), "code.exe");
  assert.throws(() => diffFrame(null, { width: 1, height: 2, pixels: Buffer.alloc(4) }));
  const one = { width: 32, height: 32, pixels: Buffer.alloc(4096) };
  const two = { ...one, pixels: Buffer.from(one.pixels) };
  two.pixels[0] = 1;
  assert.equal(diffFrame(one, one).kind, "unchanged");
  assert.equal(diffFrame(one, two, { tileSize: 8 }).kind, "delta");
  const boxes = readBoxes(
    "1\t1\t0\t0\t0\t0\t0\t0\t100\t100\t-1\n5\t1\t1\t1\t1\t1\t1\t1\t20\t10\t90\tMute\n5\t1\t1\t1\t1\t2\t22\t1\t20\t10\t91\tParticipants",
  );
  assert.equal(classify(boxes), "会议");
  assert.equal(classify([{ text: "personal email" }]), undefined);
});

test("Foreground gating precedes any capture, dedupes OCR, forgets pixels on exclusion and rejects focus races", async () => {
  let app = "code.exe",
    captures = 0,
    scans = 0,
    flip = false;
  const buffers: Buffer[] = [];
  const observer = createObserver({
    foreground: () => ({ app, hwnd: 1, pid: 2 }),
    readFrame: () => {
      captures++;
      if (flip) app = "denied.exe";
      const pixels = Buffer.alloc(16, 7);
      buffers.push(pixels);
      return { pixels, width: 2, height: 2 };
    },
    toPNG: () => Buffer.alloc(1),
    scan: async () => {
      scans++;
      return [{ text: "secret Mute Participants" }];
    },
  });
  const sample = (mode: string) => observer.sample({ apps, mode }, new AbortController().signal);
  assert.deepEqual(await sample("app"), { app });
  assert.equal(captures, 0);
  app = "denied.exe";
  assert.equal(await sample("ocr"), undefined);
  assert.equal(captures, 0);
  app = "code.exe";
  assert.deepEqual(await sample("ocr"), { app, changed: false, kind: "会议" });
  await sample("ocr");
  assert.equal(scans, 1);
  app = "denied.exe";
  await sample("ocr");
  assert.ok(buffers.every((buf) => buf.equals(Buffer.alloc(16))));
  app = "code.exe";
  flip = true;
  assert.equal(await sample("ocr"), undefined);
  assert.equal(scans, 1);
});

test("Desktop controller starts only after consent, restores on launch, respects idle, lock, switch and persistent tray pause", async (t) => {
  const f = fixture(t);
  f.plugins.update("skydive", { enabled: true });
  let idle = false,
    confirm = false,
    captures = 0;
  const file = path.join(f.dir, "consent.json");
  const create = () =>
    createTracker({
      file,
      request: async (user: string, body: object) => {
        assert.equal(user, "Alex");
        return skydiveCommand(f.store, body);
      },
      idle: () => idle,
      available: () => true,
      hasOCR: () => true,
      notify: () => {},
      confirm: async () => confirm,
      createObserver: () => ({
        sample: async () => {
          captures++;
          return { app: apps[0] };
        },
        reset: () => {},
      }),
    });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  let tracker = create();
  t.after(() => tracker.detach());
  tracker.bind("Alex");
  const input = { action: "start", board: f.board, apps, mode: "app" };
  await assert.rejects(tracker.command({ ...input, action: "sample" }));
  await tracker.command(input);
  assert.equal(captures, 0);
  confirm = true;
  await tracker.command(input);
  await tick();
  assert.equal(captures, 1);
  tracker.hold("lock", true);
  await tracker.poll();
  tracker.hold("sleep", true);
  tracker.hold("lock", false);
  await tracker.poll();
  tracker.hold("sleep", false);
  idle = true;
  await tracker.poll();
  assert.equal(captures, 1);
  idle = false;
  tracker.bind("Ben");
  await tracker.poll();
  assert.equal(captures, 1);
  tracker.detach();
  tracker = create();
  tracker.bind("Alex");
  await tick();
  assert.equal(captures, 2);
  await tracker.pause();
  tracker.bind(null);
  tracker.bind("Alex");
  await tick();
  assert.equal(tracker.active, false);
  assert.equal(captures, 2);
});

test("Revocation while an asynchronous screen operation is in flight discards its result", async (t) => {
  const f = fixture(t);
  let release: () => void = () => {},
    entered = false,
    sent = 0;
  const tracker = createTracker({
    file: path.join(f.dir, "consent.json"),
    available: () => true,
    idle: () => false,
    notify: () => {},
    confirm: async () => true,
    request: async (_user: string, body: { action: string }) => {
      if (body.action === "sample") sent++;
      return { grant: "ok", active: true };
    },
    createObserver: () => ({
      sample: async () => {
        entered = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { app: "code.exe" };
      },
      reset: () => {},
    }),
  });
  t.after(() => tracker.detach());
  tracker.bind("Alex");
  await tracker.command({ action: "start", board: f.board, apps, mode: "app" });
  assert.ok(entered);
  await tracker.pause();
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent, 0);
});

test("Skydive patterns reflect repeated daily evidence even if a single outlier dominates totals", (t) => {
  const { store, cmd, start } = fixture(t);
  start();
  cmd("view");
  const insert = (day: number, app: string, kind: string, seconds: number, switches = 0, hour = 9) =>
    store.db.run(
      "INSERT INTO skydive_hours VALUES(?,?,?,?,?,?,?)",
      "2026-12-" + day,
      hour,
      app,
      kind,
      seconds,
      switches,
      0,
    );
  for (const day of [27, 28, 29]) {
    insert(day, "code.exe", "开发", 1000, 6);
    insert(day, "excel.exe", "表格", 100, 2);
    insert(day, "notepad.exe", "笔记", 100);
  }
  insert(30, "excel.exe", "表格", 3500, 0, 13);
  insert(30, "excel.exe", "表格", 3500, 0, 14);
  const ids = () => cmd("view").suggestions.map((s: any) => s.id);
  assert.deepEqual(ids(), ["kind-开发", "period-上午", "style-single"]);
  store.db.run("UPDATE skydive_hours SET seconds=400 WHERE day<'2026-12-30'");
  assert.deepEqual(ids(), ["period-上午", "style-multi"]);
  cmd("save", { suggestion: "style-multi" });
  assert.equal(parseProfileEntries(readProfile(store))[0].dimension, "identity");
  assert.equal(skydiveReport(store, undefined, when(37)).suggestions.length, 0);
});

test("Open Skydive OCR is optional, and an unavailable engine falls back without text", async () => {
  const frame = { pixels: Buffer.alloc(16, 42), width: 2, height: 2 };
  const observer = createObserver({
    foreground: () => ({ app: "code.exe", hwnd: 4, pid: 5 }),
    readFrame: () => frame,
    toPNG: () => Buffer.alloc(4),
    scan: async () => {
      throw Error("sensitive text");
    },
  });
  const result = await observer.sample({ apps, mode: "ocr" }, new AbortController().signal);
  assert.equal(result.app, "code.exe");
  assert.match(result.warning, /仅统计应用/);
  assert.doesNotMatch(JSON.stringify(result), /sensitive/);
  assert.ok(frame.pixels.equals(Buffer.alloc(16)));
});

test("Windows GDI adapter reads a synthetic memory DC and rejects clipped frames", {
  skip: process.platform !== "win32",
}, () => {
  const koffi = require("koffi");
  const gdi = koffi.load("gdi32.dll");
  const dc = gdi.func("uintptr_t CreateCompatibleDC(uintptr_t)")(0);
  const bitmap = gdi.func("uintptr_t CreateBitmap(int,int,uint32_t,uint32_t,void *)")(320, 200, 1, 1, null);
  const select = gdi.func("uintptr_t SelectObject(uintptr_t,uintptr_t)");
  const old = select(dc,bitmap);
  const paint = gdi.func("int PatBlt(uintptr_t,int,int,int,int,uint32_t)");
  let releases = 0;
  try {
    // All real GDI calls, substituting only the source. No screen or window DC.
    const user = { func(def:string) {
      if (def.includes("GetDCEx")) return () => dc;
      if (def.includes("ReleaseDC")) return () => { releases++; };
      if (def.includes("GetClientRect")) return (_hwnd:number, b:Buffer) => {
        b.writeInt32LE(320,8); b.writeInt32LE(200,12); return 1;
      };
      throw Error(def);
    }};
    const {openClientReader} = require("../../desktop/lib/skydive-vision.cjs");
    const read = openClientReader({ load: (name:string) => name==="user32.dll" ? user : gdi });
    assert.ok(paint(dc,0,0,320,200,0x00000042));
    const black = read(1,false);
    assert.equal(black.width,160);
    assert.equal(black.height,100);
    assert.ok(paint(dc,0,0,320,200,0x00FF0062));
    const white = read(1,false);
    assert.equal(diffFrame(black,white).kind,"full");
    assert.equal(white.pixels[0],255);
    assert.equal(black.pixels[0],0);
    gdi.func("int IntersectClipRect(uintptr_t,int,int,int,int)")(dc,0,0,80,80);
    assert.equal(read(1,true),undefined);
    assert.equal(releases,3);
  } finally {
    select(dc,old);
    gdi.func("int DeleteObject(uintptr_t)")(bitmap);
    gdi.func("int DeleteDC(uintptr_t)")(dc);
  }
});
