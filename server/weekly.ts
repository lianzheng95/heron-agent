import type { Store } from "./store.js";
import { localDay } from "./export.js";

export interface WeeklyItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  bookmarked: boolean;
  finishedAt?: string;
}

export interface WeeklyMonitorGroup {
  name: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  items: WeeklyItem[];
}

export interface WeekPoint {
  start: string;
  end: string;
  label: string;
  done: number;
  cancelled: number;
}

export interface SourceSplit {
  label: string;
  done: number;
  cancelled: number;
}

export interface WeeklyReport {
  start: string;
  end: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  groups: WeeklyMonitorGroup[];
  /** Done/cancelled split by source kind (arXiv / RSS / alerts…). */
  sources: SourceSplit[];
  trend: string;
  /** Oldest first, for a small 4-week bar chart. */
  series: WeekPoint[];
  markdown: string;
  json: string;
}

/** Human bucket for a source type, so the weekly split stays short. */
export function sourceLabel(type: string, name: string): string {
  if (type === "arxiv") return "arXiv";
  if (type === "rss") return "RSS";
  if (type === "calendar") return "日历";
  if (type === "digest") return "摘要";
  if (["webhook", "feishu", "slack", "email", "wecom", "dingtalk", "ruliu"].includes(type)) return "告警 / 推送";
  return name;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "are", "was", "were", "have", "has", "not",
  "you", "your", "its", "into", "over", "via", "using", "towards", "toward", "about", "than", "can",
  "above", "more", "after", "before", "between", "during", "without", "within", "their", "there",
  "which", "while", "where", "when", "what", "will", "would", "should", "could", "been", "being", "also",
  "does", "under", "such", "each", "other", "these", "those", "some", "only", "just", "very", "make",
  "made", "many", "most", "much", "them", "then", "thus", "here", "however", "therefore", "based",
]);

function tokens(title: string): string[] {
  const out: string[] = [];
  for (const word of title.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []) {
    if (!STOP_WORDS.has(word)) out.push(word);
  }
  for (const run of title.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let index = 0; index + 2 <= run.length; index += 1) out.push(run.slice(index, index + 2));
  }
  return out;
}

function topTheme(titles: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const title of titles) {
    for (const token of new Set(tokens(title))) counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0];
  return best && best[1] >= 2 ? best[0] : undefined;
}

/** One sentence comparing this week with the week before. */
export function buildTrend(
  current: { done: number; cancelled: number; bookmarked: number; monitors: string[]; titles: string[] },
  previous: { done: number; cancelled: number; monitors: string[] },
): string {
  const parts: string[] = [];
  if (!current.done && !current.cancelled && !previous.done) {
    return "这周和上周都没有结果，暂时没有趋势。";
  }
  if (!previous.done && !previous.cancelled) {
    parts.push(`本周完成 ${current.done} 条（上周没有结果）`);
  } else {
    const delta = current.done - previous.done;
    parts.push(
      `本周完成 ${current.done} 条，${
        delta > 0 ? `比上周多 ${delta} 条` : delta < 0 ? `比上周少 ${-delta} 条` : "与上周持平"
      }`,
    );
  }
  const newMonitors = current.monitors.filter((name) => !previous.monitors.includes(name));
  if (newMonitors.length) parts.push(`新涉及：${newMonitors.slice(0, 2).join("、")}`);
  if (current.bookmarked > 0) parts.push(`收藏 ${current.bookmarked} 条`);
  const theme = topTheme(current.titles);
  if (theme) parts.push(`高频主题：${theme}`);
  return `${parts.join("；")}。`;
}

interface WeeklyRow {
  id: string;
  title: string;
  status: string;
  summary: string | null;
  bookmarked: number | null;
  finished_at: string | null;
  monitor_name: string | null;
  source_name: string;
  source_type: string;
}

/** Local Monday 00:00 of the week that ends yesterday (i.e. last week). */
export function lastWeekRange(now = new Date()): { start: Date; end: Date } {
  return weekRange(now, 1);
}

/** weeksAgo = 1 → last full week; 0 → the current week so far. */
export function weekRange(now = new Date(), weeksAgo = 1): { start: Date; end: Date } {
  const mondayOffset = (now.getDay() + 6) % 7; // Monday = 0
  const thisMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
  const end = new Date(thisMonday);
  end.setDate(end.getDate() - (weeksAgo - 1) * 7);
  const start = new Date(end);
  start.setDate(start.getDate() - 7);
  return { start, end };
}

function oneLine(text: string | null | undefined, max = 100): string {
  if (!text) return "";
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function weekRows(store: Store, start: Date, end: Date): WeeklyRow[] {
  return store.db.all<WeeklyRow>(
    `SELECT t.id, t.title, t.status, t.summary, t.bookmarked, t.finished_at,
            t.source_name, COALESCE(s.type, 'unknown') AS source_type, m.name AS monitor_name
       FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
       LEFT JOIN sources s ON s.id = t.source_id
      WHERE t.status IN ('done', 'cancelled')
        AND t.finished_at >= ? AND t.finished_at < ?
      ORDER BY t.finished_at DESC`,
    start.toISOString(),
    end.toISOString(),
  );
}

/** Weekly counts for the last N weeks including the current (partial) week. */
export function buildWeeklySeries(store: Store, now = new Date(), weeks = 4): WeekPoint[] {
  const points: WeekPoint[] = [];
  for (let offset = Math.max(0, weeks - 1); offset >= 0; offset -= 1) {
    const { start, end } = weekRange(now, offset);
    const rows = weekRows(store, start, end);
    points.push({
      start: localDay(start.toISOString()),
      end: localDay(new Date(end.getTime() - 1).toISOString()),
      label: offset === 0 ? "本周" : `${start.getMonth() + 1}/${start.getDate()}`,
      done: rows.filter((row) => row.status === "done").length,
      cancelled: rows.filter((row) => row.status !== "done").length,
    });
  }
  return points;
}

export function buildWeeklyReport(store: Store, now = new Date(), weeksAgo = 1): WeeklyReport {
  const { start, end } = weekRange(now, weeksAgo);
  const rows = weekRows(store, start, end);

  const groups = new Map<string, WeeklyMonitorGroup>();
  let done = 0;
  let cancelled = 0;
  let bookmarked = 0;
  for (const row of rows) {
    const name = row.monitor_name ?? row.source_name;
    const group = groups.get(name) ?? { name, done: 0, cancelled: 0, bookmarked: 0, items: [] };
    const item: WeeklyItem = {
      id: row.id,
      title: row.title,
      status: row.status === "done" ? "done" : "cancelled",
      summary: row.summary ? oneLine(row.summary) : undefined,
      bookmarked: Boolean(row.bookmarked),
      finishedAt: row.finished_at ?? undefined,
    };
    group.items.push(item);
    if (item.status === "done") group.done += 1;
    else group.cancelled += 1;
    if (item.bookmarked) group.bookmarked += 1;
    groups.set(name, group);
  }
  for (const row of rows) {
    if (row.status === "done") done += 1;
    else cancelled += 1;
    if (row.bookmarked) bookmarked += 1;
  }

  const ordered = [...groups.values()].sort((left, right) => right.done - left.done || left.name.localeCompare(right.name));

  const split = new Map<string, SourceSplit>();
  for (const row of rows) {
    const label = sourceLabel(row.source_type, row.source_name);
    const entry = split.get(label) ?? { label, done: 0, cancelled: 0 };
    if (row.status === "done") entry.done += 1;
    else entry.cancelled += 1;
    split.set(label, entry);
  }
  const sources = [...split.values()].sort((left, right) => right.done - left.done || left.label.localeCompare(right.label));

  const previousRange = weekRange(now, weeksAgo + 1);
  const previousRows = weekRows(store, previousRange.start, previousRange.end);
  const trend = buildTrend(
    {
      done,
      cancelled,
      bookmarked,
      monitors: ordered.map((group) => group.name),
      titles: rows.filter((row) => row.status === "done").map((row) => row.title),
    },
    {
      done: previousRows.filter((row) => row.status === "done").length,
      cancelled: previousRows.filter((row) => row.status !== "done").length,
      monitors: [...new Set(previousRows.map((row) => row.monitor_name ?? row.source_name))],
    },
  );

  const startDay = start.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  const endDay = new Date(end.getTime() - 86_400_000).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  const lines = [
    `# 周报 · ${startDay} – ${endDay}`,
    "",
    `完成 ${done} 条 · 跳过 ${cancelled} 条 · 关注任务 ${ordered.length} 个${bookmarked ? ` · 收藏 ${bookmarked} 条` : ""}`,
    "",
    `> 趋势：${trend}`,
    "",
    ...(sources.length
      ? [`**按来源**：${sources.map((source) => `${source.label} 完成 ${source.done}${source.cancelled ? ` · 跳过 ${source.cancelled}` : ""}`).join(" ｜ ")}`, ""]
      : []),
  ];
  if (!rows.length) lines.push("这一周没有结果。", "");
  for (const group of ordered) {
    lines.push(`## ${group.name}（完成 ${group.done} · 跳过 ${group.cancelled}）`, "");
    for (const item of group.items.slice(0, 5)) {
      const tail = item.status === "done" ? item.summary : undefined;
      lines.push(`- ${item.bookmarked ? "★ " : ""}**${item.title}**${tail ? ` — ${tail}` : ""}`);
    }
    lines.push("");
  }

  const report: WeeklyReport = {
    start: localDay(start.toISOString()),
    end: localDay(new Date(end.getTime() - 1).toISOString()),
    generatedAt: now.toISOString(),
    done,
    cancelled,
    bookmarked,
    monitorCount: ordered.length,
    groups: ordered,
    sources,
    trend,
    series: buildWeeklySeries(store, now, 4),
    markdown: `${lines.join("\n").trimEnd()}\n`,
    json: "",
  };
  report.json = JSON.stringify(
    {
      start: report.start,
      end: report.end,
      generatedAt: report.generatedAt,
      done: report.done,
      cancelled: report.cancelled,
      bookmarked: report.bookmarked,
      monitorCount: report.monitorCount,
      trend: report.trend,
      sources: report.sources,
      series: report.series,
      groups: report.groups,
    },
    null,
    2,
  );
  return report;
}
