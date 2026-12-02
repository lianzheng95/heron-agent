/**
 * Append one line to a monitor's judging criteria. Used by the chat "write
 * back" flow and by group-level bulk edits, so it never duplicates a line and
 * never grows beyond the API limit (4000 chars).
 */
export function appendIntentLine(intent: string, text: string, max = 4_000): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!clean) return intent;
  if (intent.includes(clean)) return intent;
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 4_000;
  const line = `- 分组补充：${clean}`;
  const base = intent.trimEnd();
  if (!base) return line.slice(0, limit);
  const next = `${base}\n${line}`;
  if (next.length <= limit) return next;
  if (line.length >= limit) return line.slice(0, limit);
  const clippedBase = base.slice(0, Math.max(0, limit - line.length - 1)).trimEnd();
  return clippedBase ? `${clippedBase}\n${line}` : line;
}
