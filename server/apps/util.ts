/**
 * Shared validation/format helpers for the office apps.
 *
 * Keeping them in one place is what makes app modules agree on the boring
 * parts: how much text a request may carry, which strings are safe to persist,
 * and how numbers coming from JSON are clamped instead of trusted.
 */

/** Trim, strip NULs and hard-cap a user string. Returns "" for non-strings. */
export function cleanText(value: unknown, max = 2_000): string {
  if (typeof value !== "string") return "";
  // \u0000 is rejected by SQLite TEXT binding on some platforms and is never
  // meaningful in any of our content models.
  return value.replace(/\u0000/g, "").trim().slice(0, max);
}

/** Like cleanText but returns undefined for empty input (optional fields). */
export function cleanOptionalText(value: unknown, max = 2_000): string | undefined {
  const text = cleanText(value, max);
  return text || undefined;
}

/** Strings allowed to keep leading/trailing whitespace (inside rich content). */
export function rawText(value: unknown, max = 2_000): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").slice(0, max);
}

export function boolValue(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function intValue(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function numberValue(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

export function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const text = typeof value === "string" ? value.trim() : "";
  return (allowed as readonly string[]).includes(text) ? (text as T) : fallback;
}

/** Parse a JSON column defensively: a corrupt row must never crash a request. */
export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function stringifyJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** Path-safe, filesystem-safe slug for export filenames. */
export function safeFileName(name: string, fallback = "heron-office"): string {
  return (
    name
      .replace(/[\\/:*?"<>|\r\n\t]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || fallback
  );
}

/** Case-insensitive substring test that tolerates CJK (no word boundaries). */
export function textMatches(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/** Build a search snippet around the first hit in `text` (CJK-safe). */
export function snippetFor(text: string, query: string, radius = 60): string | undefined {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  const index = clean.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return clean.slice(0, radius * 2);
  const start = Math.max(0, index - radius);
  const end = Math.min(clean.length, index + query.length + radius);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

/** Coerce a JSON body into a plain object (arrays/null are rejected). */
export function objectBody(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Boolean-flag tri-state used by PATCH endpoints. */
export function optionalBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
