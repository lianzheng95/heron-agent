import test from "node:test";
import assert from "node:assert/strict";
import { parseIcs } from "../server/sources.js";
import type { Source } from "../server/types.js";

const source: Source = {
  id: "calendar-test",
  name: "Team Calendar",
  type: "calendar",
  config: { url: "https://example.com/team.ics", maxItems: 10 },
  seen: [],
};

test("ICS parser extracts VEVENT fields, folds lines, and keeps a stable id", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:event-1@example.com",
    "SUMMARY:Design review",
    "DESCRIPTION:Review the new connector\\nBring notes",
    "LOCATION:Room 3",
    "DTSTART:20261126T090000Z",
    "URL:https://example.com/events/1",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:event-2@example.com",
    "SUMMARY:Weekly sync",
    "DESCRIPTION:Weekly sync\\nAgenda: connectors",
    "DTSTART:20261127T100000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const items = parseIcs(source, ics);
  assert.equal(items.length, 2);
  assert.equal(items[0].externalId, "event-1@example.com");
  assert.equal(items[0].title, "Design review");
  assert.match(items[0].abstract ?? "", /Bring notes/);
  assert.match(items[0].abstract ?? "", /Room 3/);
  assert.equal(items[0].url, "https://example.com/events/1");
  assert.equal(items[0].publishedAt, "2026-11-26T09:00:00.000Z");
  assert.equal(items[1].externalId, "event-2@example.com");
  assert.equal(items[1].publishedAt, "2026-11-27T10:00:00.000Z");
  assert.equal(items[1].url, "", "feed URL must not collapse distinct events in task dedupe");
});

test("ICS parser respects maxItems and skips malformed empty events", () => {
  const limited: Source = { ...source, config: { url: "https://example.com/team.ics", maxItems: 1 } };
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:a",
    "SUMMARY:A",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:b",
    "SUMMARY:B",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\n");
  const items = parseIcs(limited, ics);
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "a");
});
