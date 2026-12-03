import fs from "node:fs";
import path from "node:path";
import { buildDigest } from "./digest.js";
import { localDay } from "./export.js";
import type { Store } from "./store.js";

export interface ArchiveResult {
  path: string;
  bytes: number;
  count: number;
  date: string;
}

export interface ArchiveListEntry {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
}

export function archiveDir(store: Store): string {
  return path.join(store.dir, "exports");
}

/** Write one day's digest atomically to exports/digest-YYYY-MM-DD.md (idempotent). */
export function exportDay(store: Store, date: string, dir = archiveDir(store)): ArchiveResult {
  const digest = buildDigest(store, { date });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `digest-${digest.date}.md`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, digest.markdown, "utf8");
  fs.renameSync(tmp, file);
  return { path: file, bytes: Buffer.byteLength(digest.markdown), count: digest.items.length, date: digest.date };
}

export function listArchives(dir: string): ArchiveListEntry[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => /^digest-\d{4}-\d{2}-\d{2}\.md$/.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(dir, name));
      return { name, sizeBytes: stat.size, modifiedAt: stat.mtime.toISOString() };
    })
    .sort((left, right) => right.name.localeCompare(left.name));
}

/** Keep the newest N archives, delete older digest files. */
export function pruneArchives(dir: string, keep = 30): number {
  const files = listArchives(dir);
  const safeKeep = Number.isFinite(keep) ? Math.max(1, Math.floor(keep)) : 30;
  let removed = 0;
  for (const file of files.slice(safeKeep)) {
    fs.rmSync(path.join(dir, file.name), { force: true });
    removed += 1;
  }
  return removed;
}

/**
 * Which day should be archived now? Yesterday, once the configured local hour
 * has passed and that day has not been archived yet.
 */
export function dueArchiveDate(now: Date, hour: number, archivedDates: Set<string>): string | null {
  if (!Number.isFinite(now.getTime())) return null;
  const safeHour = Number.isFinite(hour) ? Math.max(0, Math.min(23, Math.floor(hour))) : 1;
  if (now.getHours() < safeHour) return null;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const date = localDay(yesterday.toISOString());
  return archivedDates.has(date) ? null : date;
}
