import path from "node:path";
import type { Store } from "./store.js";
import type { TaskTriggerKind } from "./types.js";
import { localDay } from "./export.js";
import {
  activityKindLabel,
  journalFileForDate,
  listActivities,
  summarizeActivitiesByKind,
  type ActivityEntry,
  type ActivityKindCount,
} from "./activity-journal.js";

/**
 * A digest is a *briefing*, not a full-text dump: it keeps the numbers, the few
 * results worth reading, one-line references to the rest, and the personal
 * footprint. Full task bodies are quoted only in the highlight list (one
 * sentence each); everything else is a title + link the reader can open.
 */

export interface DigestItem {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  skipReason?: string;
  monitorId?: string;
  monitor?: string;
  source: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
  bookmarked?: boolean;
  finishedAt?: string;
  url: string;
}

/** Minimal shape shared by the daily and weekly generators for highlight picking. */
export interface HighlightInput {
  id: string;
  title: string;
  status: "done" | "cancelled";
  summary?: string;
  skipReason?: string;
  source: string;
  monitor?: string;
  monitorId?: string;
  bookmarked?: boolean;
  finishedAt?: string;
  url?: string;
}

/** One curated "must read" result. `point` is a single sentence (≤80 chars). */
export interface ReportHighlight {
  id: string;
  title: string;
  /** One-sentence gist, clipped to 80 characters. Never the full body. */
  point: string;
  source: string;
  monitor?: string;
  monitorId?: string;
  status: "done" | "cancelled";
  bookmarked: boolean;
  finishedAt?: string;
  url: string;
}

/** "Everything else" list: references only, no body copy. */
export interface ReportAppendixEntry {
  id: string;
  title: string;
  status: "done" | "cancelled";
  source: string;
  monitor?: string;
  monitorId?: string;
  url: string;
  finishedAt?: string;
  bookmarked: boolean;
}

/** Per-task / per-source statistics row used by both the JSON API and Markdown. */
export interface ReportSection {
  key: string;
  name: string;
  monitorId?: string;
  done: number;
  cancelled: number;
  total: number;
  bookmarked: number;
  /** Percentage of the report's total results, 0-100. */
  percent: number;
  /** Percentage of this section's results that finished, 0-100. */
  completionRate: number;
  /** Highest-signal title in this section (title only, no body). */
  bestTitle?: string;
  bestItemId?: string;
  bestUrl?: string;
}

export interface ReportComparison {
  currentDone: number;
  currentCancelled: number;
  currentTotal: number;
  currentCompletionRate: number;
  previousDone: number;
  previousCancelled: number;
  previousTotal: number;
  previousCompletionRate: number;
  deltaDone: number;
  deltaCancelled: number;
  /** Percentage-point change in completion rate. */
  rateDelta: number;
  /** Local date (daily) or week start (weekly) of the comparison period. */
  previousLabel: string;
  /** One readable sentence comparing this period with the previous one. */
  line: string;
}

export interface Digest {
  date: string;
  generatedAt: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  activityCount: number;
  journalPath: string;
  items: DigestItem[];
  activities: ActivityEntry[];
  allActivities?: ActivityEntry[];
  activityBreakdown?: ActivityKindCount[];
  /** One dense data sentence: counts, rate, task count, bookmarks, footprint. */
  summaryLine: string;
  completionRate: number;
  comparison: ReportComparison;
  /** 3-5 curated results; body text appears here only, one sentence each. */
  highlights: ReportHighlight[];
  /** Per-task statistics (the "按关注任务" section). */
  sections: ReportSection[];
  /** Per-source statistics; keeps the data angle even without monitors. */
  sourceSections: ReportSection[];
  /** Every item as title + link, ready for the collapsible appendix. */
  appendix: ReportAppendixEntry[];
  /** Done results that did not make the highlight cut (titles only in Markdown). */
  otherCount: number;
  markdown: string;
}

interface DigestRow {
  id: string;
  title: string;
  url: string;
  status: string;
  summary: string | null;
  cancel_reason: string | null;
  finished_at: string | null;
  source_name: string;
  monitor_id: string | null;
  monitor_name: string | null;
  trigger_kind: string | null;
  origin_chat_session_id: string | null;
  schedule_id: string | null;
  event_id: string | null;
  provenance_tags_json: string | null;
  bookmarked: number | null;
}

interface CountRow {
  status: string;
  count: number;
}

function parseTags(raw: string | null | undefined): string[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed.map(String) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Collapse free-form text into a single readable sentence.
 * Strips markdown/link syntax and bare URLs so quotes stay short and clean.
 */
export function oneSentence(text: string | null | undefined, max = 80): string {
  if (!text) return "";
  let clean = text
    .replace(/\r?\n+/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\*\*|__/g, "")
    .replace(/[`>#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  const end = clean.search(/[。！？!?]/);
  if (end >= 0) clean = clean.slice(0, end + 1).trim();
  if (clean.length > max) clean = `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
  return clean;
}

/**
 * Clean single-line activity diff summary for Daily/Weekly Briefing bullets:
 * keeps `+lines / -lines`, `N 页 PPT`, and changed sections intact up to `max` chars
 * instead of chopping at the first `。` or 60 chars.
 */
export function formatActivityDiffSummary(text: string | null | undefined, max = 165): string {
  if (!text) return "";
  const clean = text
    .replace(/\r?\n+/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…` : clean;
}

/** Build a `git diff --shortstat`-style aggregate line across activity metadata. */
export function summarizeActivityDiffRollup(entries: ActivityEntry[]): string | undefined {
  let linesAdded = 0;
  let linesDeleted = 0;
  let gitCommits = 0;
  let localPpts = 0;
  let externalLocalCount = 0;
  // A working tree is a cumulative snapshot, not a new edit at each poll.
  // Keep only the latest snapshot per repository, and avoid counting its
  // tracked paths again through the file watcher. Untracked files still count.
  const snapshots=new Map<string,ActivityEntry>();
  for(const item of entries){
    const ref=item.targetRef;
    if(item.kind!=="workspace_fs"||!ref?.startsWith("git_wt:"))continue;
    const prev=snapshots.get(ref);
    if(!prev||item.occurredAt>prev.occurredAt)snapshots.set(ref,item);
  }
  const covered=new Set<string>();
  const normalize=(file:string)=>process.platform==="win32"?path.resolve(file).toLowerCase():path.resolve(file);
  let partial=false;
  for(const [ref,item] of snapshots){
    const files=item.metadata?.changedSections;
    if(!Array.isArray(files))continue;
    if(Number(item.metadata?.filesChanged)>files.length)partial=true;
    for(const file of files)if(typeof file==="string")covered.add(normalize(path.join(ref.slice(7),file)));
  }
  for (const entry of entries) {
    const ref=entry.targetRef;
    if(ref&&snapshots.has(ref)&&snapshots.get(ref)!==entry)continue;
    const file=ref?.startsWith("file:")?ref.slice(5):entry.metadata?.filePath;
    if(entry.kind==="workspace_fs"&&typeof file==="string"&&covered.has(normalize(file)))continue;
    if (entry.kind === "git_commit") gitCommits += 1;
    const meta = entry.metadata;
    if (!meta) continue;
    if (typeof meta.linesAdded === "number" && Number.isFinite(meta.linesAdded)) linesAdded += meta.linesAdded;
    if (typeof meta.linesDeleted === "number" && Number.isFinite(meta.linesDeleted)) linesDeleted += meta.linesDeleted;
    if (meta.category === "pptx" || entry.kind === "office_slide") localPpts += 1;
    if (meta.isExternalLocal === true) externalLocalCount += 1;
  }
  const parts: string[] = [];
  if (linesAdded > 0 || linesDeleted > 0) parts.push(`文本与代码差异累计 +${linesAdded} / -${linesDeleted} 行`+(partial?"（Git 文件清单不全，可能重叠）":""));
  if (gitCommits > 0) parts.push(`Git 提交 ${gitCommits} 次`);
  if (localPpts > 0) parts.push(`演示文稿/本地 PPT 演进 ${localPpts} 项`);
  if (externalLocalCount > 0) parts.push(`本机外部文档感知 ${externalLocalCount} 项`);
  return parts.length ? `变更汇总（Diff）：${parts.join(" · ")}` : undefined;
}

/** 0-100 completion percentage; a period without results reports 0. */
export function completionPercent(done: number, cancelled: number): number {
  const total = done + cancelled;
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

/**
 * One sentence comparing the report period with the period before it.
 * `periodWord` is "前一天" / "前一周"; the sentence always carries counts and
 * the completion-rate delta so Markdown and the UI card show the same data.
 */
export function buildComparisonLine(
  current: { done: number; cancelled: number },
  previous: { done: number; cancelled: number },
  periodWord: string,
): string {
  const currentTotal = current.done + current.cancelled;
  const previousTotal = previous.done + previous.cancelled;
  const currentRate = completionPercent(current.done, current.cancelled);
  const previousRate = completionPercent(previous.done, previous.cancelled);
  const deltaDone = current.done - previous.done;
  const rateDelta = currentRate - previousRate;
  if (previousTotal === 0) {
    return currentTotal === 0
      ? `${periodWord}也没有结果，暂时没有对比数据。`
      : `${periodWord}没有结果，本期完成 ${current.done} 条、完成率 ${currentRate}%。`;
  }
  const ratePart = rateDelta === 0 ? "完成率不变" : `完成率 ${signed(rateDelta)} 个百分点`;
  const directionPart =
    deltaDone > 0
      ? `完成量比${periodWord}多 ${deltaDone} 条（${ratePart}）`
      : deltaDone < 0
        ? `完成量比${periodWord}少 ${-deltaDone} 条（${ratePart}）`
        : `完成量与${periodWord}持平（${ratePart}）`;
  return `${directionPart}；${periodWord}完成 ${previous.done} 条、跳过 ${previous.cancelled} 条、完成率 ${previousRate}%。`;
}

/** Pick a small set of high-signal results: bookmarks first, then information density, one per source. */
export function selectHighlights(candidates: HighlightInput[], options: { max: number; min?: number } = { max: 5 }): ReportHighlight[] {
  const max = Math.max(0, Math.floor(options.max));
  const ranked = candidates
    .filter((candidate) => candidate.status === "done")
    .map((candidate) => ({ candidate, score: highlightScore(candidate) }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        (right.candidate.finishedAt ?? "").localeCompare(left.candidate.finishedAt ?? "") ||
        left.candidate.title.localeCompare(right.candidate.title),
    );
  const target = Math.max(Math.min(ranked.length, max), Math.min(options.min ?? 0, ranked.length));
  const picked: HighlightInput[] = [];
  const seenBuckets = new Set<string>();
  const bucketKey = (candidate: HighlightInput) => candidate.monitorId ?? candidate.monitor ?? candidate.source;
  // First pass: at most one highlight per task/source so the list stays varied.
  for (const entry of ranked) {
    if (picked.length >= target) break;
    const key = bucketKey(entry.candidate);
    if (seenBuckets.has(key)) continue;
    seenBuckets.add(key);
    picked.push(entry.candidate);
  }
  // Second pass: fill the remaining slots when there are fewer distinct sources.
  for (const entry of ranked) {
    if (picked.length >= target) break;
    if (picked.some((candidate) => candidate.id === entry.candidate.id)) continue;
    picked.push(entry.candidate);
  }
  return picked.map(toHighlight);
}

function highlightScore(candidate: HighlightInput): number {
  const point = oneSentence(candidate.summary, 80);
  let score = 0;
  if (candidate.bookmarked) score += 1000;
  score += Math.min(point.length, 80);
  if (candidate.summary) score += 25;
  if (candidate.url) score += 40;
  if (candidate.monitorId ?? candidate.monitor) score += 15;
  return score;
}

function toHighlight(candidate: HighlightInput): ReportHighlight {
  const point = oneSentence(candidate.summary, 80) || oneSentence(candidate.title, 80);
  return {
    id: candidate.id,
    title: candidate.title,
    point,
    source: candidate.source,
    status: candidate.status,
    bookmarked: Boolean(candidate.bookmarked),
    url: candidate.url ?? "",
    ...(candidate.monitor ? { monitor: candidate.monitor } : {}),
    ...(candidate.monitorId ? { monitorId: candidate.monitorId } : {}),
    ...(candidate.finishedAt ? { finishedAt: candidate.finishedAt } : {}),
  };
}

/** Build reference-only rows (title + link + status) for the appendix. */
export function buildAppendix(items: HighlightInput[]): ReportAppendixEntry[] {
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status,
    source: item.source,
    bookmarked: Boolean(item.bookmarked),
    url: item.url ?? "",
    ...(item.monitor ? { monitor: item.monitor } : {}),
    ...(item.monitorId ? { monitorId: item.monitorId } : {}),
    ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}),
  }));
}

/** One statistics row per bucket (task or source), sorted by volume. */
export function buildSections(
  items: HighlightInput[],
  bucketOf: (item: HighlightInput) => { key: string; name: string; monitorId?: string },
): ReportSection[] {
  const buckets = new Map<string, { key: string; name: string; monitorId?: string; rows: HighlightInput[] }>();
  for (const item of items) {
    const bucket = bucketOf(item);
    const entry = buckets.get(bucket.key) ?? { ...bucket, rows: [] };
    entry.rows.push(item);
    buckets.set(bucket.key, entry);
  }
  const total = items.length;
  return [...buckets.values()]
    .map((bucket) => {
      const done = bucket.rows.filter((row) => row.status === "done").length;
      const cancelled = bucket.rows.length - done;
      const bookmarked = bucket.rows.filter((row) => row.bookmarked).length;
      const best = [...bucket.rows]
        .filter((row) => row.status === "done")
        .sort((left, right) => highlightScore(right) - highlightScore(left))[0];
      return {
        key: bucket.key,
        name: bucket.name,
        done,
        cancelled,
        total: bucket.rows.length,
        bookmarked,
        percent: total > 0 ? Math.round((bucket.rows.length / total) * 100) : 0,
        completionRate: completionPercent(done, cancelled),
        ...(bucket.monitorId ? { monitorId: bucket.monitorId } : {}),
        ...(best ? { bestTitle: best.title, bestItemId: best.id, bestUrl: best.url ?? "" } : {}),
      } satisfies ReportSection;
    })
    .sort((left, right) => right.total - left.total || right.done - left.done || left.name.localeCompare(right.name));
}

/** Local (not UTC) calendar day before `now`, robust across DST boundaries. */
export function previousLocalDay(now: Date): string {
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  cursor.setDate(cursor.getDate() - 1);
  return localDay(cursor.toISOString());
}

/** Local calendar day of the day before the requested YYYY-MM-DD. */
function dayBefore(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const cursor = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
  cursor.setDate(cursor.getDate() - 1);
  return localDay(cursor.toISOString());
}

function countResults(
  store: Store,
  startIso: string,
  endIso: string,
  monitorId?: string,
): { done: number; cancelled: number } {
  const monitorClause = monitorId ? " AND t.monitor_id = ?" : "";
  const params: unknown[] = [startIso, endIso];
  if (monitorId) params.push(monitorId);
  const rows = store.db.all<CountRow>(
    `SELECT t.status AS status, COUNT(*) AS count
       FROM tasks t
      WHERE t.status IN ('done', 'cancelled')
        AND t.finished_at >= ? AND t.finished_at < ?${monitorClause}
      GROUP BY t.status`,
    ...params,
  );
  let done = 0;
  let cancelled = 0;
  for (const row of rows) {
    if (row.status === "done") done += Number(row.count);
    else cancelled += Number(row.count);
  }
  return { done, cancelled };
}

function timeLabel(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "／").replace(/\s+/g, " ").trim();
}

/** One day of results condensed into a short, readable briefing. */
export function buildDigest(store: Store, options: { date?: string; monitorId?: string; now?: Date } = {}): Digest {
  const now = options.now && Number.isFinite(options.now.getTime()) ? options.now : new Date();
  const date = (options.date ?? localDay(now.toISOString())).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error("日期格式应为 YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    Number.isNaN(start.getTime()) ||
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== day
  ) {
    throw new Error("日期无效，请提供合法的 YYYY-MM-DD 日期");
  }
  const end = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

  const monitorClause = options.monitorId ? " AND t.monitor_id = ?" : "";
  const params: unknown[] = [start.toISOString(), end.toISOString()];
  if (options.monitorId) params.push(options.monitorId);

  const rows = store.db.all<DigestRow>(
    `SELECT t.id, t.title, t.url, t.status, t.summary, t.cancel_reason, t.finished_at,
            t.source_name, t.monitor_id, m.name AS monitor_name, t.trigger_kind,
            t.origin_chat_session_id, t.schedule_id, t.event_id, t.provenance_tags_json, t.bookmarked
       FROM tasks t
       LEFT JOIN monitors m ON m.id = t.monitor_id
      WHERE t.status IN ('done', 'cancelled')
        AND t.finished_at >= ? AND t.finished_at < ?${monitorClause}
      ORDER BY t.finished_at ASC`,
    ...params,
  );

  const items: DigestItem[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status === "done" ? "done" : "cancelled",
    summary: row.summary ? oneSentence(row.summary, 160) : undefined,
    skipReason: row.cancel_reason ?? undefined,
    monitorId: row.monitor_id ?? undefined,
    monitor: row.monitor_name ?? undefined,
    source: row.source_name,
    triggerKind: (row.trigger_kind ?? undefined) as TaskTriggerKind | undefined,
    originChatSessionId: row.origin_chat_session_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
    eventId: row.event_id ?? undefined,
    provenanceTags: parseTags(row.provenance_tags_json),
    bookmarked: Boolean(row.bookmarked),
    finishedAt: row.finished_at ?? undefined,
    url: row.url,
  }));

  const done = items.filter((item) => item.status === "done").length;
  const cancelled = items.length - done;
  const bookmarked = items.filter((item) => item.bookmarked).length;

  const allActivities = listActivities(store, { date, limit: 300 });
  const activities = allActivities.slice(0, 8);
  const activityBreakdown = summarizeActivitiesByKind(allActivities);
  const journalPath = journalFileForDate(store, date);

  const highlightInputs: HighlightInput[] = items.map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status,
    summary: item.summary,
    skipReason: item.skipReason,
    source: item.source,
    bookmarked: item.bookmarked,
    url: item.url,
    ...(item.monitor ? { monitor: item.monitor } : {}),
    ...(item.monitorId ? { monitorId: item.monitorId } : {}),
    ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}),
  }));
  const highlights = selectHighlights(highlightInputs, { min: 3, max: 5 });
  const highlightedIds = new Set(highlights.map((highlight) => highlight.id));
  const otherDone = items.filter((item) => item.status === "done" && !highlightedIds.has(item.id));

  const sections = buildSections(highlightInputs, (item) => ({
    key: item.monitorId ?? `source:${item.source}`,
    name: item.monitor ?? `${item.source}（未归属任务）`,
    ...(item.monitorId ? { monitorId: item.monitorId } : {}),
  }));
  const sourceSections = buildSections(highlightInputs, (item) => ({ key: item.source, name: item.source }));
  const appendix = buildAppendix(highlightInputs);

  const previousDate = dayBefore(date);
  const previousStart = new Date(
    Number(previousDate.slice(0, 4)),
    Number(previousDate.slice(5, 7)) - 1,
    Number(previousDate.slice(8, 10)),
    0,
    0,
    0,
    0,
  );
  const previousEnd = new Date(previousStart.getFullYear(), previousStart.getMonth(), previousStart.getDate() + 1);
  const previous = countResults(store, previousStart.toISOString(), previousEnd.toISOString(), options.monitorId);
  const completionRate = completionPercent(done, cancelled);
  const comparison: ReportComparison = {
    currentDone: done,
    currentCancelled: cancelled,
    currentTotal: items.length,
    currentCompletionRate: completionRate,
    previousDone: previous.done,
    previousCancelled: previous.cancelled,
    previousTotal: previous.done + previous.cancelled,
    previousCompletionRate: completionPercent(previous.done, previous.cancelled),
    deltaDone: done - previous.done,
    deltaCancelled: cancelled - previous.cancelled,
    rateDelta: completionRate - completionPercent(previous.done, previous.cancelled),
    previousLabel: previousDate,
    line: buildComparisonLine({ done, cancelled }, previous, "前一天"),
  };
  const summaryLine =
    `完成 ${done} 条 · 跳过 ${cancelled} 条 · 完成率 ${items.length ? `${completionRate}%` : "—"} · ` +
    `涉及 ${sections.length} 个关注任务 · 收藏 ${bookmarked} 条 · 个人工作足迹 ${allActivities.length} 条`;

  const dayLabel = start.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" });
  const lines: string[] = [`# 今日摘要 · ${dayLabel}`, "", "## 概览", summaryLine, ""];
  if (!items.length && !activities.length) {
    lines.push("今天还没有结果或工作足迹。任务与动态感知在后台运行中，有新内容会自动出现在这里。", "");
  } else {
    lines.push(comparison.line, "");
  }

  lines.push(`## 今日重点${highlights.length ? `（${highlights.length}）` : ""}`, "");
  if (!highlights.length) {
    lines.push("今天没有可以提炼的重点结果。", "");
  } else {
    highlights.forEach((highlight, index) => {
      const flags = [highlight.bookmarked ? "★ 收藏" : "", highlight.monitor ? `任务：${highlight.monitor}` : ""].filter(Boolean);
      lines.push(`${index + 1}. ${flags.length ? `[${flags.join(" · ")}] ` : ""}**${highlight.title}**`);
      if (highlight.point) lines.push(`   要点：${highlight.point}`);
      const meta = [highlight.source, timeLabel(highlight.finishedAt)].filter(Boolean).join(" · ");
      const link = highlight.url ? `[详见原文](${highlight.url})` : "（无原文链接，详见任务）";
      lines.push(`   ${meta ? `${meta} · ` : ""}${link}`);
    });
    lines.push("");
  }

  lines.push(`## 按关注任务${sections.length ? `（${sections.length}）` : ""}`, "");
  if (!sections.length) {
    lines.push("今天没有产出。", "");
  } else {
    for (const section of sections) {
      const best = section.bestTitle ? ` · 今日最佳《${oneSentence(section.bestTitle, 40)}》` : "";
      lines.push(
        `- **${section.name}**：完成 ${section.done} · 跳过 ${section.cancelled} · 完成率 ${section.total ? `${section.completionRate}%` : "—"} · 占今日 ${section.percent}%${best}`,
      );
    }
    lines.push("");
  }

  if (otherDone.length) {
    lines.push(`## 其余产出（${otherDone.length} 条，仅标题）`, "");
    for (const item of otherDone) {
      lines.push(`- 《${item.title}》${item.source ? ` · ${item.source}` : ""}`);
    }
    lines.push("");
  }

  if (activities.length) {
    lines.push(`## 个人工作足迹（共 ${allActivities.length} 条，显示 ${activities.length} 条）`, "");
    if (activityBreakdown.length > 0) {
      lines.push(`分类分布：${activityBreakdown.map((item) => `${item.label} ${item.count}`).join(" · ")}`, "");
    }
    const diffRollup = summarizeActivityDiffRollup(allActivities);
    if (diffRollup) {
      lines.push(diffRollup, "");
    }
    for (const activity of activities) {
      const tail = activity.summary ? ` — ${formatActivityDiffSummary(activity.summary, 165)}` : "";
      lines.push(
        `- \`${timeLabel(activity.occurredAt)}\` [${activityKindLabel(activity.kind)} · ${activity.source}] **${activity.title}**${tail}`,
      );
    }
    lines.push("");
  }

  lines.push(`## 附录：全部条目（${items.length} 条，仅标题 + 链接）`, "");
  if (!appendix.length) {
    lines.push("- 无", "");
  } else {
    for (const entry of appendix) {
      const status = entry.status === "done" ? "完成" : "跳过";
      const meta = [status, entry.source, entry.monitor].filter(Boolean).join(" · ");
      const title = escapeCell(entry.title);
      lines.push(entry.url ? `- [${title}](${entry.url}) · ${meta}` : `- ${title} · ${meta}`);
    }
    lines.push("");
  }

  return {
    date,
    generatedAt: now.toISOString(),
    done,
    cancelled,
    bookmarked,
    monitorCount: sections.length,
    activityCount: allActivities.length,
    journalPath,
    items,
    activities,
    allActivities: allActivities.slice(0, 80),
    activityBreakdown,
    summaryLine,
    completionRate,
    comparison,
    highlights,
    sections,
    sourceSections,
    appendix,
    otherCount: otherDone.length,
    markdown: `${lines.join("\n").trimEnd()}\n`,
  };
}
