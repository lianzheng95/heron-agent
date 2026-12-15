import type { Store } from "./store.js";
import type { AppSettings } from "./types.js";
import { localDay } from "./export.js";
import { previousLocalDay } from "./digest.js";
import { pushDigestEvent } from "./digest-push.js";
import { pushWeeklyEvent } from "./weekly-push.js";

/**
 * Scheduling for the daily digest / weekly report.
 *
 * v1.0.x replaced the old env-driven (`DIGEST_HOUR` / `WEEKLY_HOUR`, hourly
 * precision) push with the user's own settings: a "briefing" is enabled and
 * given a local clock time in the Tasks center, and Heron's tick calls
 * `runDueBriefings` which only does local date math until the configured
 * moment is reached. Persistence keys in the SQLite `meta` table make the push
 * idempotent across ticks, late wakeups and application restarts.
 */

/** Defaults for a fresh install: daily 09:00, weekly Monday 09:00. */
export const DEFAULT_DAILY_TIME = "09:00";
export const DEFAULT_WEEKLY_DAY = 1; // Monday (0 = Sunday … 6 = Saturday)
export const DEFAULT_WEEKLY_TIME = "09:00";

/** SQLite `meta` keys that remember the last pushed period (idempotency). */
export const BRIEFING_META_KEYS = {
  lastDailyKey: "briefing:last_daily_key",
  lastWeeklyKey: "briefing:last_weekly_key",
} as const;

export interface TimeOfDay {
  hour: number;
  minute: number;
  /** Normalised "HH:MM" (24h). */
  label: string;
}

export interface ResolvedBriefingSchedule {
  dailyEnabled: boolean;
  dailyTime: TimeOfDay;
  weeklyEnabled: boolean;
  weeklyDay: number;
  weeklyTime: TimeOfDay;
}

export type BriefingStepReason = "disabled" | "not_due" | "already_pushed" | "pushed" | "empty" | "error";

export interface BriefingRunStep {
  due: boolean;
  pushed: boolean;
  reason: BriefingStepReason;
  title?: string;
  /** The period the generated report covers (local YYYY-MM-DD). */
  date?: string;
  error?: string;
}

export interface BriefingRunResult {
  now: string;
  /** Local calendar day of this tick. */
  day: string;
  /** Local Monday (week start) of this tick. */
  week: string;
  daily: BriefingRunStep;
  weekly: BriefingRunStep;
}

function disabledStep(): BriefingRunStep {
  return { due: false, pushed: false, reason: "disabled" };
}

/** Parse "H:MM" / "HH:MM" into a local clock time; invalid input falls back. */
export function parseTimeOfDay(value: unknown, fallback = DEFAULT_DAILY_TIME): TimeOfDay {
  const raw = typeof value === "string" ? value.trim() : "";
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute, label: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
    }
  }
  const [fallbackHour, fallbackMinute] = fallback.split(":").map(Number);
  const hour = Number.isFinite(fallbackHour) ? Math.min(23, Math.max(0, fallbackHour)) : 9;
  const minute = Number.isFinite(fallbackMinute) ? Math.min(59, Math.max(0, fallbackMinute)) : 0;
  return { hour, minute, label: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

export function normaliseWeeklyDay(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_WEEKLY_DAY;
  return Math.max(0, Math.min(6, Math.round(parsed)));
}

/** Apply the documented defaults to whatever the settings store returned. */
export function resolveBriefingSchedule(settings: Partial<AppSettings> | undefined): ResolvedBriefingSchedule {
  return {
    dailyEnabled: Boolean(settings?.briefingDailyEnabled),
    dailyTime: parseTimeOfDay(settings?.briefingDailyTime, DEFAULT_DAILY_TIME),
    weeklyEnabled: Boolean(settings?.briefingWeeklyEnabled),
    weeklyDay: normaliseWeeklyDay(settings?.briefingWeeklyDay),
    weeklyTime: parseTimeOfDay(settings?.briefingWeeklyTime, DEFAULT_WEEKLY_TIME),
  };
}

export function localDayKey(now: Date): string {
  return localDay(now.toISOString());
}

/** Local Monday 00:00 for the week that contains `now`. */
export function localWeekStart(now: Date): Date {
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
  return new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 0, 0, 0, 0);
}

/** Local date of this week's Monday — used as the weekly idempotency bucket. */
export function localWeekKey(now: Date): string {
  return localDay(localWeekStart(now).toISOString());
}

/** True once today's configured clock time has been reached. */
export function isDailyDue(now: Date, time: TimeOfDay): boolean {
  return now.getHours() * 60 + now.getMinutes() >= time.hour * 60 + time.minute;
}

/** The local moment this week's configured weekday+time occurs. */
export function weeklyDueMoment(now: Date, weekday: number, time: TimeOfDay): Date {
  const monday = localWeekStart(now);
  // Settings use the JS weekday convention (0 = Sunday … 6 = Saturday);
  // offset from Monday is (weekday + 6) % 7.
  const offset = (normaliseWeeklyDay(weekday) + 6) % 7;
  return new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset, time.hour, time.minute, 0, 0);
}

/** True once this week's configured weekday+time has been reached (late starts catch up). */
export function isWeeklyDue(now: Date, weekday: number, time: TimeOfDay): boolean {
  return now.getTime() >= weeklyDueMoment(now, weekday, time).getTime();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Push whichever briefing has become due at `now` (local clock).
 *
 * Cheap by design: reading the settings and doing pure date math is all that
 * happens on a regular tick; the report is built only after the configured
 * moment, and the `meta` keys make sure a given day/week is pushed at most
 * once — even if the process restarts or ticks repeatedly.
 *
 * @param store   Store whose settings/meta/tables are used.
 * @param now     Clock to evaluate (injectable for tests).
 * @param settings Optional pre-read settings (Runtime.tick already has them,
 *                 so passing them avoids one extra settings query per tick).
 */
export async function runDueBriefings(
  store: Store,
  now: Date = new Date(),
  settings?: AppSettings,
  beforeGenerate?: () => Promise<void>,
): Promise<BriefingRunResult> {
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const day = localDayKey(safeNow);
  const week = localWeekKey(safeNow);
  const schedule = resolveBriefingSchedule(settings ?? store.getSettings());
  const result: BriefingRunResult = {
    now: safeNow.toISOString(),
    day,
    week,
    daily: disabledStep(),
    weekly: disabledStep(),
  };
  let scanned = false;
  const ensureScannedOnce = async () => {
    if (scanned || !beforeGenerate) return;
    scanned = true;
    await beforeGenerate().catch(() => undefined);
  };

  // ------------------------------------------------------------- daily digest
  if (schedule.dailyEnabled) {
    if (!isDailyDue(safeNow, schedule.dailyTime)) {
      result.daily = { due: false, pushed: false, reason: "not_due" };
    } else {
      try {
        const lastKey = store.db.getMeta(BRIEFING_META_KEYS.lastDailyKey);
        if (lastKey === day) {
          result.daily = { due: true, pushed: false, reason: "already_pushed" };
        } else {
          await ensureScannedOnce();
          const yesterday = previousLocalDay(safeNow);
          const pushed = pushDigestEvent(store, safeNow, yesterday);
          store.db.setMeta(BRIEFING_META_KEYS.lastDailyKey, day);
          result.daily = {
            due: true,
            pushed: pushed.created,
            reason: pushed.created ? "pushed" : "empty",
            date: pushed.date,
            title: pushed.title,
          };
          if (pushed.created) console.log(`[briefing] daily ${pushed.title}`);
        }
      } catch (error) {
        result.daily = { due: true, pushed: false, reason: "error", error: errorMessage(error) };
        console.warn(`[briefing] daily push failed: ${errorMessage(error)}`);
      }
    }
  }

  // ------------------------------------------------------------ weekly report
  if (schedule.weeklyEnabled) {
    if (!isWeeklyDue(safeNow, schedule.weeklyDay, schedule.weeklyTime)) {
      result.weekly = { due: false, pushed: false, reason: "not_due" };
    } else {
      try {
        const lastKey = store.db.getMeta(BRIEFING_META_KEYS.lastWeeklyKey);
        if (lastKey === week) {
          result.weekly = { due: true, pushed: false, reason: "already_pushed" };
        } else {
          await ensureScannedOnce();
          const pushed = pushWeeklyEvent(store, safeNow);
          store.db.setMeta(BRIEFING_META_KEYS.lastWeeklyKey, week);
          result.weekly = {
            due: true,
            pushed: pushed.created,
            reason: pushed.created ? "pushed" : "empty",
            date: pushed.start,
            title: pushed.title,
          };
          if (pushed.created) console.log(`[briefing] weekly ${pushed.title}`);
        }
      } catch (error) {
        result.weekly = { due: true, pushed: false, reason: "error", error: errorMessage(error) };
        console.warn(`[briefing] weekly push failed: ${errorMessage(error)}`);
      }
    }
  }

  return result;
}
