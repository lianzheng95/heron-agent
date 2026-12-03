import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { inQuietHours, nextOccurrence, parseTimeOfDay, startOfLocalDay } from "../server/schedules.js";
import { taskInstructionMessage, taskSystemPrompt } from "../server/core.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-sched-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("time of day parsing normalises and rejects nonsense", () => {
  assert.deepEqual(parseTimeOfDay("9:05"), { ok: true, value: "09:05", hour: 9, minute: 5 });
  assert.equal(parseTimeOfDay("23:59").ok, true);
  for (const bad of ["24:00", "9", "09:5", "noon", ""]) {
    assert.equal(parseTimeOfDay(bad).ok, false, `${bad} must be rejected`);
  }
});

test("a daily schedule fires today when the time is still ahead, otherwise tomorrow", () => {
  const early = new Date(2026, 10, 30, 8, 0);
  const sameDay = nextOccurrence({ timeOfDay: "09:00", frequency: "daily" }, early);
  assert.equal(sameDay.getDate(), 30);
  assert.equal(sameDay.getHours(), 9);

  const late = new Date(2026, 10, 30, 10, 0);
  const nextDay = nextOccurrence({ timeOfDay: "09:00", frequency: "daily" }, late);
  assert.equal(nextDay.getDate(), 1);
  assert.equal(nextDay.getMonth(), 11);
});

test("weekdays skips the weekend", () => {
  // 2026-11-28 is a Saturday.
  const saturday = new Date(2026, 10, 28, 12, 0);
  const next = nextOccurrence({ timeOfDay: "09:00", frequency: "weekdays" }, saturday);
  assert.equal(next.getDay(), 1, "next firing is a Monday");
  assert.equal(next.getDate(), 30);
});

test("weekly targets the requested weekday", () => {
  // 2026-11-28 is a Saturday; ask for Wednesday (3).
  const saturday = new Date(2026, 10, 28, 12, 0);
  const next = nextOccurrence({ timeOfDay: "09:00", frequency: "weekly", weekday: 3 }, saturday);
  assert.equal(next.getDay(), 3);
  assert.equal(next.getDate(), 2);
  assert.equal(next.getMonth(), 11);
});

test("quiet hours wrap across midnight", () => {
  const at = (hour: number, minute = 0) => new Date(2026, 10, 28, hour, minute);
  assert.equal(inQuietHours(at(23, 0), "22:00", "08:00"), true);
  assert.equal(inQuietHours(at(2, 0), "22:00", "08:00"), true);
  assert.equal(inQuietHours(at(12, 0), "22:00", "08:00"), false);
  assert.equal(inQuietHours(at(12, 0), "", ""), false, "no bounds means no quiet hours");
  assert.equal(inQuietHours(at(12, 0), "09:00", "13:00"), true);
});

test("a manual task carries its own instruction and priority", () => {
  const { store, dir } = fixture();
  try {
    const task = store.createManualTask({ instruction: "读一下这个链接，给出三条结论", url: "https://example.com/x" });
    assert.equal(task.instruction, "读一下这个链接，给出三条结论");
    assert.equal(task.priority, 10);
    assert.equal(task.monitorId, undefined);
    assert.equal(task.url, "https://example.com/x");
    assert.equal(task.status, "queued");
    const source = store.getSource(task.sourceId);
    assert.equal(source?.type, "manual");
    // Idempotent: a second task reuses the same synthetic source.
    store.createManualTask({ instruction: "再来一条" });
    assert.equal(store.listSources().filter((item) => item.type === "manual").length, 1);
  } finally {
    close(store, dir);
  }
});

test("a schedule becomes due, fires once, and advances", () => {
  const { store, dir } = fixture();
  try {
    const base = new Date(2026, 10, 30, 8, 0);
    const schedule = store.addSchedule({ instruction: "总结昨天的结果", timeOfDay: "09:00", frequency: "daily", now: base });
    assert.equal(store.dueSchedules(base).length, 0, "not yet due");

    const later = new Date(2026, 10, 30, 9, 1);
    assert.deepEqual(
      store.dueSchedules(later).map((item) => item.id),
      [schedule.id],
    );

    const fired = store.markScheduleFired(schedule.id, later);
    assert.ok(fired);
    assert.equal(fired.enabled, true);
    assert.ok(new Date(fired.nextAt).getTime() > later.getTime());
    assert.equal(store.dueSchedules(later).length, 0, "does not fire twice in the same minute");
  } finally {
    close(store, dir);
  }
});

test("a one-time schedule disables itself after firing", () => {
  const { store, dir } = fixture();
  try {
    const base = new Date(2026, 10, 30, 8, 0);
    const schedule = store.addSchedule({ instruction: "提醒我交周报", timeOfDay: "09:00", frequency: "once", now: base });
    const later = new Date(2026, 10, 30, 9, 5);
    const fired = store.markScheduleFired(schedule.id, later);
    assert.equal(fired?.enabled, false);
    assert.equal(store.dueSchedules(new Date(2027, 0, 1)).length, 0);
  } finally {
    close(store, dir);
  }
});

test("schedules validate their input and can be removed", () => {
  const { store, dir } = fixture();
  try {
    assert.throws(() => store.addSchedule({ instruction: "  ", timeOfDay: "09:00", frequency: "daily" }), /不能为空/);
    assert.throws(() => store.addSchedule({ instruction: "x", timeOfDay: "25:00", frequency: "daily" }), /HH:MM/);
    const schedule = store.addSchedule({ instruction: "x", timeOfDay: "09:00", frequency: "weekly", weekday: 9 });
    assert.equal(schedule.weekday, 6, "weekday is clamped");
    assert.equal(store.removeSchedule(schedule.id), true);
    assert.equal(store.removeSchedule(schedule.id), false);
  } finally {
    close(store, dir);
  }
});

test("a manual task treats the instruction as the user's own order, not as scraped content", () => {
  const prompt = taskSystemPrompt({
    source: { name: "手动任务", type: "manual" },
    instruction: "读一下 https://example.com 并给出三条结论",
  });
  assert.match(prompt, /用户的原话/);
  assert.doesNotMatch(prompt, /先判断这条是否真的符合/, "a one-off task is not a filter decision");
  assert.match(prompt, /直接完成用户原话里的要求/);

  const message = taskInstructionMessage({ instruction: "读一下 https://example.com", url: "https://example.com" });
  assert.match(message, /用户的要求：读一下/);
  assert.match(message, /https:\/\/example\.com/);
  assert.doesNotMatch(message, /不可信数据/, "the user's own request must not be framed as untrusted data");
});

test("the local day starts at midnight local time", () => {
  const start = startOfLocalDay(new Date(2026, 10, 30, 15, 30));
  assert.equal(start.getHours(), 0);
  assert.equal(start.getDate(), 30);
});
