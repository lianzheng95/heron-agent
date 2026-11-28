import test from "node:test";
import assert from "node:assert/strict";
import { buildRailRows, groupRailRows, lastActivityAt, totalUnread, unreadCount } from "../web/src/sidebar-model.js";
import type { Monitor, Task } from "../web/src/types.js";

function monitor(id: string, name: string, extras: Partial<Monitor> = {}): Monitor {
  return {
    id,
    name,
    intent: "i",
    sourceIds: ["arxiv-ai"],
    enabled: true,
    createdAt: "2026-11-26T00:00:00.000Z",
    volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 },
    ...extras,
  };
}

function task(id: string, monitorId: string, status: Task["status"], finishedAt?: string): Task {
  return {
    id,
    monitorId,
    sourceId: "arxiv-ai",
    sourceName: "arXiv",
    externalId: id,
    title: `task ${id}`,
    url: "https://example.com",
    status,
    createdAt: finishedAt ?? "2026-11-26T00:00:00.000Z",
    finishedAt,
  };
}

test("unread counts only finished results after the last visit", () => {
  const tasks = [
    task("a", "m1", "done", "2026-11-26T10:00:00.000Z"),
    task("b", "m1", "done", "2026-11-26T11:00:00.000Z"),
    task("c", "m1", "cancelled", "2026-11-26T12:00:00.000Z"),
    task("d", "m2", "done", "2026-11-26T12:00:00.000Z"),
  ];
  assert.equal(unreadCount(tasks, "m1", "2026-11-26T10:30:00.000Z"), 1);
  assert.equal(unreadCount(tasks, "m1"), 2, "no visit yet counts everything finished");
  assert.equal(unreadCount(tasks, "m2", "2026-11-26T13:00:00.000Z"), 0);
});

test("last activity uses the newest finished timestamp", () => {
  const tasks = [
    task("a", "m1", "done", "2026-11-26T10:00:00.000Z"),
    task("b", "m1", "failed", "2026-11-26T12:00:00.000Z"),
    task("c", "m2", "done", "2026-11-26T09:00:00.000Z"),
  ];
  assert.equal(lastActivityAt(tasks, "m1"), "2026-11-26T12:00:00.000Z");
  assert.equal(lastActivityAt(tasks, "m2"), "2026-11-26T09:00:00.000Z");
  assert.equal(lastActivityAt(tasks, "missing"), undefined);
});

test("rail rows put unread first, then recent activity, then name", () => {
  const monitors = [monitor("m1", "乙"), monitor("m2", "甲"), monitor("m3", "丙")];
  const tasks = [
    task("a", "m1", "done", "2026-11-26T10:00:00.000Z"),
    task("b", "m2", "done", "2026-11-26T12:00:00.000Z"),
    task("c", "m3", "done", "2026-11-26T08:00:00.000Z"),
  ];
  const seen = { m2: "2026-11-26T13:00:00.000Z" };
  const rows = buildRailRows(monitors, tasks, seen);
  assert.deepEqual(rows.map((row) => row.id), ["m1", "m3", "m2"], "unread first, then newest, then read");

  assert.equal(totalUnread(rows), 2);
  assert.equal(rows[0].unread, 1);
  assert.equal(rows[0].lastActivityAt, "2026-11-26T10:00:00.000Z");
});

test("rows carry enabled and pending state for the rail", () => {
  const rows = buildRailRows(
    [
      monitor("m1", "A", { enabled: false, pending: [{ externalId: "x" } as never, { externalId: "y" } as never] }),
    ],
    [],
    {},
  );
  assert.equal(rows[0].enabled, false);
  assert.equal(rows[0].pending, 2);
  assert.equal(rows[0].unread, 0);
});

test("rows are grouped by monitor group, ungrouped last", () => {
  const monitors = [
    monitor("m1", "A", { group: "运维" }),
    monitor("m2", "B", { group: "论文" }),
    monitor("m3", "C"),
    monitor("m4", "D", { group: "论文" }),
  ];
  const rows = buildRailRows(monitors, [], {});
  const groups = groupRailRows(rows);
  const named = groups.filter((group) => group.group).map((group) => group.group);
  assert.ok(named.includes("论文") && named.includes("运维"), `named groups present: ${named.join(",")}`);
  assert.equal(groups[groups.length - 1].group, "", "ungrouped bucket stays last");
  assert.deepEqual(groups.find((group) => group.group === "论文")!.rows.map((row) => row.id).sort(), ["m2", "m4"]);
  assert.deepEqual(groups.find((group) => group.group === "")!.rows.map((row) => row.id), ["m3"]);

  const unreadRows = buildRailRows(
    monitors,
    [
      task("a", "m1", "done", "2026-11-26T10:00:00.000Z"),
      task("b", "m2", "done", "2026-11-26T11:00:00.000Z"),
      task("c", "m2", "done", "2026-11-26T12:00:00.000Z"),
    ],
    {},
  );
  const grouped = groupRailRows(unreadRows);
  assert.equal(grouped.find((group) => group.group === "论文")?.unread, 2);
  assert.equal(grouped.find((group) => group.group === "运维")?.unread, 1);
});
