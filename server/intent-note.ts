/**
 * Append one line to a monitor's judging criteria. Used by the chat "write
 * back" flow and by group-level bulk edits, so it never duplicates a line and
 * never grows beyond the API limit (4000 chars).
 */
export function appendIntentLine(intent: string, text: string, max = 4_000): string {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!clean) return intent;
  if (intent.includes(clean)) return intent;
  const line = `- 分组补充：${clean}`;
  const base = intent.trimEnd();
  const next = `${base}\n${line}`;
  if (next.length <= max) return next;
  return `${base.slice(0, Math.max(0, max - line.length - 2))}\n${line}`;
}
