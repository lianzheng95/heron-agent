import { randomUUID } from "node:crypto";

/** Ids carry a prefix so logs and traces are readable at a glance. */
export function uid(prefix = "id"): string {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export function nowIso(date = new Date()): string {
  return date.toISOString();
}

export function isoIn(ms: number, from = new Date()): string {
  return new Date(from.getTime() + ms).toISOString();
}

/** Parse an ISO timestamp; tolerate garbage by falling back to `fallback`. */
export function parseIso(value: string | undefined | null, fallback = 0): number {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function isoFrom(ms: number): string {
  return new Date(ms).toISOString();
}
