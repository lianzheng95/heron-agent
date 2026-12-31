import { skydivePlans } from "./skydive-plans.js";
import { visualPatterns } from "./skydive-patterns.js";
import type { Store } from "./store.js";
import { estimateCostUsd } from "./budget.js";
import { cnyPolicy } from "./test-spend.js";
import {
  activities,
  callFlash,
  parseActivity,
  parseInsight,
  type Transport,
  type FlashInput,
  type Evidence,
  type Insight,
} from "./skydive-flash.js";

const BILL = "skydive:flash:meter:v1",
  EVENTS = "skydive:flash:events:v1",
  NOTES = "skydive:flash:insights:v1";
const HOLD = 1_600_000; // ¥0.016 reserved per request
const ARCHIVE = "skydive:flash:charges:v1";
type Entry = {
  at: number;
  pass: "vision" | "summary";
  peak: number;
  usd: number;
  ms?: number;
  failed?: boolean;
};
type Meter = {
  day: string;
  entries: Entry[];
  rolled?: { count: number; peak: number; usd: number; first: number; last: number };
  blocked?: string;
  notice?: string;
};
type Note = { day: string; insight: Insight; through: number };
type CloudGrant = { mode?: string; id: string; connection?: string; adaptive?: boolean };
export type CloudContext = {
  current?: () => boolean;
  capped?: (reserve: number) => boolean;
  transport?: Transport;
};
const reserveUsd = estimateCostUsd("deepseek-flash", 6624, 320);
const jobs = new WeakMap<Store, AbortController>();
const load = <T>(store: Store, key: string, initial: T): T =>
  JSON.parse(store.db.getMeta(key) || "null") ?? initial;
const save = (store: Store, key: string, value: unknown) => store.db.setMeta(key, JSON.stringify(value));
const dayOf = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
function meter(store: Store, now: Date): Meter {
  const day = dayOf(now),
    old = load<Meter | null>(store, BILL, null);
  return old?.day === day ? old : { day, entries: [], blocked: old?.blocked };
}
function total(m: Meter) {
  return m.entries.reduce((n, r) => n + r.peak, m.rolled?.peak ?? 0);
}
export function flashCostSince(store: Store, since: string) {
  const m = load<Meter | null>(store, BILL, null);
  if (!m) return 0;
  const at = Date.parse(since);
  let cost = m.entries.reduce((n, e) => n + (e.at >= at ? e.usd : 0), 0);
  if (m.rolled && at <= m.rolled.last) {
    if (at <= m.rolled.first) cost += m.rolled.usd;
    else
      cost += load<[number, number][]>(store, ARCHIVE, []).reduce(
        (n, [time, usd]) => n + (time >= at ? usd : 0),
        0,
      );
  }
  return cost;
}

// Keep the hot meter small at one gate check per second. Retain the first
// frame, the last successful frame, the latest request and every summary.
function reserveEntry(store: Store, m: Meter) {
  store.db.transaction(() => {
    if (m.entries.length === 1 && !m.rolled) store.db.setMeta(ARCHIVE, "");
    if (m.entries.length > 192) {
      const frames = m.entries.filter((e) => e.pass === "vision");
      const success = frames
        .slice()
        .reverse()
        .find((e) => e.ms !== undefined && !e.failed);
      const archive = m.rolled ? load<[number, number][]>(store, ARCHIVE, []) : [];
      const keep = new Set([frames[0], frames.at(-1), success]);
      m.entries = m.entries.filter((e) => {
        if (e.pass === "summary" || keep.has(e)) return true;
        const r = (m.rolled ??= { count: 0, peak: 0, usd: 0, first: e.at, last: e.at });
        r.count++;
        r.peak += e.peak;
        r.usd += e.usd;
        r.last = Math.max(r.last, e.at);
        r.first = Math.min(r.first, e.at);
        archive.push([e.at, e.usd]);
        return false;
      });
      save(store, ARCHIVE, archive);
    }
    save(store, BILL, m);
  });
}

// Only registered, built-in DeepSeek connections. Never fall through to another
// account, a custom provider, or the benchmark's credential.
export function flashConnection(store: Store, pin?: string) {
  const settings = store.getSettings();
  const list = (settings.apiConnections ?? []).filter((c) => c.provider === "deepseek");
  const connection = pin
    ? list.find((c) => c.id === pin)
    : (list.find((c) => c.id === settings.backgroundConnectionId?.split("::")[0]) ??
      list.find((c) => c.id === settings.activeConnectionId) ??
      (list.length === 1 ? list[0] : undefined));
  if (!connection) return;
  const key =
    store.config.connectionKeys?.[connection.id]?.trim() ||
    (list.length === 1 ? store.config.keys?.deepseek?.trim() : undefined);
  if (key) return { id: connection.id, key };
}

export function cancelCloud(store: Store) {
  jobs.get(store)?.abort();
  jobs.delete(store);
}
export function clearCloud(store: Store) {
  cancelCloud(store);
  store.db.setMeta(EVENTS, "");
  store.db.setMeta(NOTES, "");
  // The daily spend counter must survive clearing, pause and re-enabling.
}
export function pruneCloud(store: Store, earliest: string) {
  for (const key of [EVENTS, NOTES]) {
    const all = load<{ day: string }[]>(store, key, []);
    const fresh = all.filter((row) => row.day >= earliest);
    if (fresh.length !== all.length) save(store, key, fresh);
  }
}

export function cloudPlan(store: Store, grant: CloudGrant, now: Date, context: CloudContext) {
  const m = meter(store, now);
  const plan = grant.mode === "live" ? skydivePlans.live : skydivePlans.flash;
  const settings = store.getSettings();
  const key = grant.connection && flashConnection(store, grant.connection)?.key;
  const problem = !key
    ? "DeepSeek 连接不可用"
    : m.blocked === grant.id
      ? "DeepSeek 鉴权或余额异常，请检查连接并重新确认"
      : settings.paused || settings.demoMode
        ? "后台已暂停或处于演示模式"
        : context.capped?.(reserveUsd) || total(m) + HOLD > plan.dailyCny * cnyPolicy.units
          ? "已达预算上限"
          : undefined;
  if (problem || context.current?.() === false)
    return { vision: false, summary: false, observe: false, problem };
  const frames = m.entries.filter((e) => e.pass === "vision");
  const room = frames.length + (m.rolled?.count ?? 0) < plan.vision;
  const observe = grant.mode === "live" && room;
  if (jobs.has(store)) return { vision: false, summary: false, observe, problem };
  const summaries = m.entries.filter((e) => e.pass === "summary");
  const last = summaries.at(-1)?.at ?? 0;
  const at = now.getTime();
  const summary =
    summaries.length < plan.summary &&
    frames.some((e) => e.at > last && !e.failed && e.ms !== undefined) &&
    at - (last || frames[0]?.at || at) >= plan.minutes * 60000 &&
    load<Evidence[]>(store, EVENTS, []).some((e) => e.day === m.day);
  const vision = room && (!frames.length || at - frames.at(-1)!.at >= plan.seconds * 1000);
  return {
    vision: vision && !summary,
    summary,
    observe,
    problem: !room && !summary ? "已达今日识别次数上限" : undefined,
  };
}

// One in-flight request, no raw image queue, no retry. Reserve before dispatch,
// including failed/aborted calls whose final bill may be unknown.
export function runCloud(
  store: Store,
  g: CloudGrant,
  now: Date,
  image: string | undefined,
  context: CloudContext,
  live: () => boolean,
  previousImage?: string,
) {
  const plan = cloudPlan(store, g, now, context);
  if (!g.connection || !live() || (!plan.summary && (!plan.vision || !image))) return;
  const key = flashConnection(store, g.connection)?.key;
  if (!key) return;
  const day = dayOf(now);
  let input: FlashInput;
  if (plan.summary) {
    const events = load<Evidence[]>(store, EVENTS, [])
      .filter((e) => e.day === day)
      .slice(-48);
    if (!events.length || events.at(-1)?.day !== day) return;
    input = { pass: "summary", events };
  } else if (
    plan.vision &&
    typeof image === "string" &&
    image.length > 20 &&
    image.length <= 1_500_000 &&
    image.startsWith("iVBORw0KGgo")
  ) {
    if (
      g.mode === "live" &&
      previousImage !== undefined &&
      (typeof previousImage !== "string" ||
        previousImage.length > 1500000 ||
        previousImage.length <= 20 ||
        !previousImage.startsWith("iVBORw0KGgo"))
    )
      return;
    input = {
      pass: "vision",
      image,
      ...(g.adaptive || g.mode === "live" ? { detail: "original" as const } : {}),
      ...(g.mode === "live" && previousImage ? { previousImage } : {}),
    };
  } else return;
  const m = meter(store, now);
  const at = now.getTime();
  const entry: Entry = { at, pass: input.pass, peak: HOLD, usd: reserveUsd };
  m.entries.push(entry);
  reserveEntry(store, m);
  const controller = new AbortController();
  jobs.set(store, controller);
  const valid = () =>
    !controller.signal.aborted &&
    jobs.get(store) === controller &&
    context.current?.() !== false &&
    live() &&
    flashConnection(store, g.connection)?.key === key;
  const execute = async () => {
    try {
      const result = await (context.transport ?? callFlash)(input, key, controller.signal);
      if (!valid()) return;
      entry.peak = result.usage.peak;
      entry.usd = estimateCostUsd("deepseek-flash", result.usage.input, result.usage.output);
      entry.ms = result.elapsedMs;
      if (input.pass === "vision") {
        const activity = parseActivity(result.value);
        const events = load<Evidence[]>(store, EVENTS, []);
        const hour = now.getHours();
        const row = events.find((e) => e.day === day && e.hour === hour && e.activity === activity);
        if (row) row.count++;
        else events.push({ day, hour, activity, count: 1 });
        save(store, EVENTS, events);
      } else {
        const insight = parseInsight(result.value, input.events);
        const notes = load<Note[]>(store, NOTES, []).filter((n) => n.day !== day);
        notes.push({ day, insight, through: at });
        save(store, NOTES, notes);
      }
      m.notice = undefined;
    } catch (error) {
      if (!valid()) return;
      entry.failed = true;
      if (error instanceof Error && /^DeepSeek HTTP (401|402|403)$/.test(error.message)) {
        m.blocked = g.id;
        m.notice = "DeepSeek 鉴权或余额异常，请检查连接并重新确认";
        entry.peak = entry.usd = 0;
      } else m.notice = "DeepSeek 未返回有效结果，本地计时继续";
    } finally {
      if (jobs.get(store) === controller) {
        jobs.delete(store);
        if (load<Meter | null>(store, BILL, null)?.day === day) save(store, BILL, m);
      }
    }
  };
  void execute().catch(() => {
    /* store may close during a request */
  });
}

export function cloudReport(store: Store, now: Date, day: string, validDays: string[]) {
  const m = meter(store, now);
  const rows = load<Evidence[]>(store, EVENTS, []);
  const notes = load<Note[]>(store, NOTES, []);
  const note = notes.find((n) => n.day === day);
  const first = new Date(now);
  first.setDate(first.getDate() - 6);
  const patterns = visualPatterns(
    rows.filter((r) => r.day >= dayOf(first) && r.day <= dayOf(now)),
    validDays,
  );
  const counts = new Map<string, number>();
  for (const row of rows.filter((e) => e.day === day)) {
    const name = activities[row.activity];
    counts.set(name, (counts.get(name) ?? 0) + row.count);
  }
  const observations = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  const digest = note
    ? {
        focus: activities[note.insight.focus],
        sequence: note.insight.sequence.map((a) => activities[a]),
        through: note.through,
      }
    : undefined;
  return {
    ...patterns,
    observations,
    digest,
    status: {
      ready: !!flashConnection(store),
      unknown: rows.reduce((n, r) => n + (r.day === m.day && r.activity === "unknown" ? r.count : 0), 0),
      vision: (m.rolled?.count ?? 0) + m.entries.filter((e) => e.pass === "vision").length,
      summary: m.entries.filter((e) => e.pass === "summary").length,
      peakCny: total(m) / cnyPolicy.units,
      lastMs: m.entries.at(-1)?.ms,
      notice: m.notice,
    },
  };
}
