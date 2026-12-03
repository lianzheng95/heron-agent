import type { ScheduleFrequency } from "./types.js";

/**
 * Local wall-clock scheduling for user-defined work.
 *
 * The tick never reasons about time zones: a schedule stores "HH:MM" plus a
 * frequency, and the next instant is precomputed once and kept in `nextAt`.
 */

const TIME_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export interface ParsedTime {
  ok: boolean;
  error?: string;
  /** Normalised "HH:MM". */
  value?: string;
  hour?: number;
  minute?: number;
}

export function parseTimeOfDay(raw: unknown): ParsedTime {
  const text = String(raw ?? "").trim();
  const match = TIME_PATTERN.exec(text);
  if (!match) return { ok: false, error: "时间要写成 HH:MM（24 小时制），例如 09:30" };
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return { ok: true, value: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`, hour, minute };
}

export function parseFrequency(raw: unknown): { ok: boolean; error?: string; value?: ScheduleFrequency } {
  const text = String(raw ?? "").trim().toLowerCase();
  const allowed: ScheduleFrequency[] = ["once", "daily", "weekdays", "weekly"];
  if (!allowed.includes(text as ScheduleFrequency)) {
    return { ok: false, error: "频率只能是 once / daily / weekdays / weekly" };
  }
  return { ok: true, value: text as ScheduleFrequency };
}

function atLocal(from: Date, hour: number, minute: number): Date {
  const next = new Date(from);
  next.setHours(hour, minute, 0, 0);
  return next;
}

function addDays(from: Date, days: number): Date {
  const next = new Date(from);
  next.setDate(next.getDate() + days);
  return next;
}

/**
 * The first instant strictly after `from` that matches the schedule.
 * `weekly` uses JavaScript weekday numbering (0 = Sunday).
 */
export function nextOccurrence(
  input: { timeOfDay: string; frequency: ScheduleFrequency; weekday?: number },
  from = new Date(),
): Date {
  if (!Number.isFinite(from.getTime())) throw new Error("基准时间无效");
  const parsed = parseTimeOfDay(input.timeOfDay);
  if (!parsed.ok) throw new Error(parsed.error);
  const { hour, minute } = parsed as { hour: number; minute: number };

  switch (input.frequency) {
    case "once":
    case "daily": {
      const today = atLocal(from, hour, minute);
      return today.getTime() > from.getTime() ? today : addDays(today, 1);
    }
    case "weekdays": {
      let candidate = atLocal(from, hour, minute);
      for (let step = 0; step < 8; step += 1) {
        const day = candidate.getDay();
        const isWeekday = day >= 1 && day <= 5;
        if (isWeekday && candidate.getTime() > from.getTime()) return candidate;
        candidate = addDays(atLocal(from, hour, minute), step + 1);
      }
      return candidate;
    }
    case "weekly": {
      const raw = input.weekday === undefined ? 1 : Number(input.weekday);
      if (!Number.isFinite(raw)) throw new Error("weekday 必须是 0-6 的整数（0=周日..6=周六）");
      const target = ((Math.trunc(raw) % 7) + 7) % 7;
      let candidate = atLocal(from, hour, minute);
      for (let step = 0; step < 8; step += 1) {
        if (candidate.getDay() === target && candidate.getTime() > from.getTime()) return candidate;
        candidate = addDays(atLocal(from, hour, minute), step + 1);
      }
      return candidate;
    }
    default:
      throw new Error(`未知频率：${String(input.frequency)}`);
  }
}

/** Is `now` inside the local quiet window? Empty bounds mean "no quiet hours". */
export function inQuietHours(now: Date, quietStart: string, quietEnd: string): boolean {
  if (!Number.isFinite(now.getTime())) return false;
  const start = parseTimeOfDay(quietStart);
  const end = parseTimeOfDay(quietEnd);
  if (!start.ok || !end.ok) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  const startMin = (start.hour ?? 0) * 60 + (start.minute ?? 0);
  const endMin = (end.hour ?? 0) * 60 + (end.minute ?? 0);
  if (startMin === endMin) return false;
  // Window may wrap midnight (22:00 → 08:00).
  return startMin < endMin ? minutes >= startMin && minutes < endMin : minutes >= startMin || minutes < endMin;
}

/** UTC instant of the last local midnight, for "today's spend". */
export function startOfLocalDay(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}
