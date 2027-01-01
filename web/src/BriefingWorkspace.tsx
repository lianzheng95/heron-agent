import { useEffect, useMemo, useState } from "react";
import { downloadFile, getDigest, getWeeklyReport, saveSettings, scanActivities } from "./api";
import { ProvenanceChips } from "./WorkspaceViews";
import type { ActivityEntry, ActivityKind, ChatSession, Digest, Monitor, Schedule, Task, WeeklyReport } from "./types";
import type { BriefingPeriod, MonitorSubTab } from "./Sidebar";

/**
 * Briefing V2 — the daily digest / weekly report surface.
 *
 * The server now emits a layered briefing (overview sentence, 3-5 (weekly 5-8)
 * "highlights" with one-sentence gists, per-task statistics, an appendix of
 * references only). This view renders those layers instead of dumping every
 * task summary into one long list. The component's external props are kept
 * identical, so App.tsx can keep wiring it exactly as before.
 */

type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

interface BriefingComparison {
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
  rateDelta: number;
  previousLabel: string;
  line: string;
}

interface BriefingHighlight {
  id: string;
  title: string;
  point: string;
  source: string;
  monitor?: string;
  monitorId?: string;
  status: "done" | "cancelled";
  bookmarked: boolean;
  finishedAt?: string;
  url: string;
}

interface BriefingSection {
  key: string;
  name: string;
  monitorId?: string;
  done: number;
  cancelled: number;
  total: number;
  bookmarked: number;
  percent: number;
  completionRate: number;
  bestTitle?: string;
  bestItemId?: string;
  bestUrl?: string;
}

interface BriefingAppendixEntry {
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

interface BriefingSourceSplit {
  label: string;
  done: number;
  cancelled: number;
  total?: number;
  percent?: number;
  completionRate?: number;
}

interface BriefingThemes {
  topTheme?: string;
  keywords: string[];
  line: string;
}

type BriefingDigest = Digest & {
  summaryLine?: string;
  completionRate?: number;
  comparison?: BriefingComparison;
  highlights?: BriefingHighlight[];
  sections?: BriefingSection[];
  sourceSections?: BriefingSection[];
  appendix?: BriefingAppendixEntry[];
  otherCount?: number;
};

type BriefingWeekly = WeeklyReport & {
  summaryLine?: string;
  completionRate?: number;
  comparison?: BriefingComparison;
  highlights?: BriefingHighlight[];
  sourceDistribution?: BriefingSourceSplit[];
  taskDistribution?: BriefingSection[];
  themes?: BriefingThemes;
  rhythm?: string;
  appendix?: BriefingAppendixEntry[];
};

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** Default schedule for a fresh install; mirrors server/briefing-schedule.ts. */
const DEFAULT_DAILY_TIME = "09:00";
const DEFAULT_WEEKLY_DAY = 1;
const DEFAULT_WEEKLY_TIME = "09:00";

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function normaliseTime(value: string | undefined, fallback: string): string {
  return typeof value === "string" && TIME_PATTERN.test(value.trim()) ? value.trim() : fallback;
}

function normaliseWeekday(value: number | undefined): Weekday {
  return Number.isFinite(value) && (value as number) >= 0 && (value as number) <= 6
    ? (Math.round(value as number) as Weekday)
    : (DEFAULT_WEEKLY_DAY as Weekday);
}

function timeLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function clockLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** "M/D HH:MM" for weekly highlight lines. */
function dayClockLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getMonth() + 1}/${date.getDate()} ${clockLabel(iso)}`;
}

function statusWord(status: Task["status"]): string {
  return ({ queued: "排队", running: "处理中", waiting_user: "需要你", done: "已完成", cancelled: "已跳过", failed: "失败" })[status];
}

function localDayString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftLocalDay(day: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return localDayString(new Date());
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays);
  return localDayString(d);
}

function fallbackDigestSummary(digest: Digest): string {
  const rate = digest.done + digest.cancelled > 0 ? Math.round((digest.done / (digest.done + digest.cancelled)) * 100) : 0;
  return `完成 ${digest.done} 条 · 跳过 ${digest.cancelled} 条 · 完成率 ${rate}% · 涉及 ${digest.monitorCount} 个关注任务 · 收藏 ${digest.bookmarked ?? 0} 条`;
}

function fallbackWeeklySummary(weekly: WeeklyReport): string {
  const rate = weekly.done + weekly.cancelled > 0 ? Math.round((weekly.done / (weekly.done + weekly.cancelled)) * 100) : 0;
  return `完成 ${weekly.done} 条 · 跳过 ${weekly.cancelled} 条 · 完成率 ${rate}% · 活跃任务 ${weekly.monitorCount} 个 · 收藏 ${weekly.bookmarked} 条`;
}

const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  office_doc: "在线文档",
  office_sheet: "在线表格",
  office_slide: "在线演示",
  workbench: "工作台交付",
  automation: "任务与盯盘",
  bookmark: "重点收藏",
  memory: "画像与记忆",
  plugin: "插件与技能",
  feishu_doc: "飞书文档",
  feishu_chat: "飞书协作",
  workspace_fs: "本地工作区",
  git_commit: "代码提交",
  task_done: "任务产出",
  chat_note: "对话纪要",
  manual_note: "手动记录",
};

function isInternalHashUrl(url: string): boolean {
  return url.startsWith("#/");
}

function BriefingActionLink({
  url,
  className,
  style,
  children,
  internalLabel,
}: {
  url: string;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
  internalLabel?: React.ReactNode;
}) {
  if (isInternalHashUrl(url)) {
    return (
      <a
        href={url}
        className={className}
        style={style}
        onClick={(e) => {
          e.preventDefault();
          window.location.hash = url;
        }}
      >
        {internalLabel ?? children}
      </a>
    );
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className={className} style={style}>
      {children}
    </a>
  );
}

function renderActivityDiffChips(entry: ActivityEntry) {
  const meta = entry.metadata;
  if (!meta) return null;
  const chips: Array<{ key: string; label: string; tone?: "pos" | "neg" | "accent" | "neutral" }> = [];
  if (meta.isExternalLocal === true) {
    chips.push({ key: "ext", label: "💻 本机外部文件感知", tone: "accent" });
  }
  const added = typeof meta.linesAdded === "number" ? meta.linesAdded : undefined;
  const deleted = typeof meta.linesDeleted === "number" ? meta.linesDeleted : undefined;
  if ((added !== undefined && added > 0) || (deleted !== undefined && deleted > 0)) {
    chips.push({
      key: "lines",
      label: `diff +${added ?? 0} / -${deleted ?? 0} 行`,
      tone: (added ?? 0) >= (deleted ?? 0) ? "pos" : "neg",
    });
  }
  if (typeof meta.slideCount === "number") {
    const delta = typeof meta.slideDelta === "number" && meta.slideDelta !== 0
      ? ` (${meta.slideDelta > 0 ? `+${meta.slideDelta}` : meta.slideDelta} 页)`
      : "";
    chips.push({ key: "slides", label: `📊 ${meta.slideCount} 页幻灯片${delta}`, tone: "accent" });
  }
  if (typeof meta.wordDelta === "number" && meta.wordDelta !== 0) {
    chips.push({
      key: "words",
      label: `字数 ${meta.wordDelta > 0 ? `+${meta.wordDelta}` : meta.wordDelta}`,
      tone: meta.wordDelta > 0 ? "pos" : "neutral",
    });
  }
  if (typeof meta.cellDelta === "number" && meta.cellDelta !== 0) {
    chips.push({
      key: "cells",
      label: `单元格 ${meta.cellDelta > 0 ? `+${meta.cellDelta}` : meta.cellDelta}`,
      tone: "neutral",
    });
  }
  if (typeof meta.editCount === "number" && meta.editCount > 1) {
    chips.push({ key: "edits", label: `合并 ${meta.editCount} 次连续操作`, tone: "neutral" });
  }
  const sections = Array.isArray(meta.changedSections)
    ? (meta.changedSections as unknown[]).filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 3)
    : [];
  for (const [idx, sec] of sections.entries()) {
    chips.push({ key: `sec-${idx}`, label: `§ ${sec}`, tone: "neutral" });
  }
  if (!chips.length) return null;
  const bgFor = (tone?: string) =>
    tone === "pos"
      ? "rgba(22, 163, 74, 0.12)"
      : tone === "neg"
        ? "rgba(220, 38, 38, 0.12)"
        : tone === "accent"
          ? "rgba(37, 99, 235, 0.12)"
          : "var(--surface-2, rgba(128,128,128,0.12))";
  const colorFor = (tone?: string) =>
    tone === "pos"
      ? "#15803d"
      : tone === "neg"
        ? "#b91c1c"
        : tone === "accent"
          ? "var(--accent)"
          : "var(--muted)";
  return (
    <div
      data-testid="activity-diff-chips"
      style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 5 }}
    >
      {chips.map((c) => (
        <span
          key={c.key}
          style={{
            fontSize: 11,
            lineHeight: "17px",
            padding: "1px 7px",
            borderRadius: 999,
            background: bgFor(c.tone),
            color: colorFor(c.tone),
            fontWeight: 500,
          }}
        >
          {c.label}
        </span>
      ))}
    </div>
  );
}

function ActivityJournalSection({
  title,
  entries,
  totalCount,
  breakdown,
  scanning,
  scanMessage,
  onScanNow,
}: {
  title: string;
  entries: ActivityEntry[];
  totalCount?: number;
  breakdown?: Array<{ kind: ActivityKind; label: string; count: number }>;
  scanning: boolean;
  scanMessage: string;
  onScanNow: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [kindFilter, setKindFilter] = useState<ActivityKind | "all">("all");
  const filtered = kindFilter === "all" ? entries : entries.filter((item) => item.kind === kindFilter);
  const visible = expanded ? filtered : filtered.slice(0, 10);
  const effectiveTotal = totalCount ?? entries.length;
  const computedBreakdown =
    breakdown && breakdown.length > 0
      ? breakdown
      : (() => {
          const map = new Map<ActivityKind, number>();
          for (const e of entries) map.set(e.kind, (map.get(e.kind) ?? 0) + 1);
          return [...map.entries()].map(([kind, count]) => ({
            kind,
            label: ACTIVITY_KIND_LABELS[kind] ?? kind,
            count,
          }));
        })();

  return (
    <section className="activity-journal-card" data-testid="briefing-activity-journal">
      <div className="activity-journal-head">
        <div>
          <strong style={{ fontSize: 14.5 }}>
            {title}（{effectiveTotal}）
          </strong>
          <div className="view-muted" style={{ fontSize: 12, marginTop: 2 }}>
            自动感知并汇总系统内全部操作、类 git diff 文件与代码差异、以及未接入飞书时在本机新建/编辑的本地 PPT 与 Office 文档。
          </div>
        </div>
        <button type="button" className="secondary-btn small" disabled={scanning} onClick={onScanNow}>
          {scanning ? "同步中…" : "🔄 立即同步足迹"}
        </button>
      </div>
      {computedBreakdown.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          <button
            type="button"
            className={`secondary-btn small ${kindFilter === "all" ? "is-active" : ""}`}
            style={{
              padding: "2px 9px",
              fontSize: 11.5,
              borderColor: kindFilter === "all" ? "var(--accent)" : undefined,
              color: kindFilter === "all" ? "var(--accent)" : undefined,
            }}
            onClick={() => setKindFilter("all")}
          >
            全部 {effectiveTotal}
          </button>
          {computedBreakdown.map((b) => (
            <button
              key={b.kind}
              type="button"
              className={`secondary-btn small ${kindFilter === b.kind ? "is-active" : ""}`}
              style={{
                padding: "2px 9px",
                fontSize: 11.5,
                borderColor: kindFilter === b.kind ? "var(--accent)" : undefined,
                color: kindFilter === b.kind ? "var(--accent)" : undefined,
              }}
              onClick={() => setKindFilter((cur) => (cur === b.kind ? "all" : b.kind))}
            >
              {ACTIVITY_KIND_LABELS[b.kind] ?? b.label} {b.count}
            </button>
          ))}
        </div>
      )}
      {scanMessage && (
        <div className="view-muted" style={{ fontSize: 12, marginBottom: 10, color: "var(--accent)" }}>
          {scanMessage}
        </div>
      )}
      {filtered.length === 0 ? (
        <div className="view-muted" style={{ fontSize: 12.5 }}>
          该时间段暂无个人动态。
        </div>
      ) : (
        <>
          <div className="activity-journal-list">
            {visible.map((entry) => (
              <article key={entry.id} className="activity-journal-item" data-activity-kind={entry.kind}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                    <span className="activity-kind-badge">{ACTIVITY_KIND_LABELS[entry.kind] ?? entry.kind}</span>
                    {entry.title}
                  </div>
                  {entry.summary && (
                    <div className="view-muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                      {entry.summary}
                    </div>
                  )}
                  {renderActivityDiffChips(entry)}
                  <div className="view-muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                    来源：{entry.source} · {timeLabel(entry.occurredAt)}
                  </div>
                </div>
                {entry.url && (
                  <BriefingActionLink
                    url={entry.url}
                    className="text-btn"
                    style={{ whiteSpace: "nowrap" }}
                    internalLabel="进入查看 →"
                  >
                    打开原文档 ↗
                  </BriefingActionLink>
                )}
              </article>
            ))}
          </div>
          {filtered.length > 10 && (
            <div style={{ marginTop: 8 }}>
              <button type="button" className="text-btn" onClick={() => setExpanded((v) => !v)}>
                {expanded ? "收起部分足迹" : `展开全部 ${filtered.length} 条足迹 ▾`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function PlanPicker({
  period,
  dailyTime,
  weeklyDay,
  weeklyTime,
  onDailyTime,
  onWeeklyDay,
  onWeeklyTime,
}: {
  period: BriefingPeriod;
  dailyTime: string;
  weeklyDay: Weekday;
  weeklyTime: string;
  onDailyTime: (value: string) => void;
  onWeeklyDay: (value: Weekday) => void;
  onWeeklyTime: (value: string) => void;
}) {
  if (period === "day") {
    return (
      <label className="briefing2-pick-field">
        <span>每天更新时间</span>
        <input
          type="time"
          className="briefing2-time-input"
          value={dailyTime}
          onChange={(event) => onDailyTime(event.target.value)}
          aria-label="每日简报更新时间"
        />
      </label>
    );
  }
  return (
    <div className="briefing2-pick-group">
      <label className="briefing2-pick-field">
        <span>每周执行日</span>
        <select
          className="briefing2-select"
          value={weeklyDay}
          onChange={(event) => onWeeklyDay(Number(event.target.value) as Weekday)}
          aria-label="周报执行日"
        >
          {WEEKDAYS.map((label, index) => (
            <option key={label} value={index}>
              每{label}
            </option>
          ))}
        </select>
      </label>
      <label className="briefing2-pick-field">
        <span>更新时间</span>
        <input
          type="time"
          className="briefing2-time-input"
          value={weeklyTime}
          onChange={(event) => onWeeklyTime(event.target.value)}
          aria-label="周报更新时间"
        />
      </label>
    </div>
  );
}

export function OverviewCard({
  label,
  summaryLine,
  comparison,
  completionRate,
}: {
  label: string;
  summaryLine: string;
  comparison?: BriefingComparison;
  completionRate?: number;
}) {
  return (
    <section className="briefing2-overview">
      <div className="briefing2-overview-head">
        <h2>概览</h2>
        {typeof completionRate === "number" && (
          <span className="briefing2-rate" title="完成率 = 完成 /（完成 + 跳过）">
            <strong>{completionRate}%</strong> 完成率
          </span>
        )}
      </div>
      <p className="briefing2-summary-line">{summaryLine}</p>
      {comparison && (
        <div className="briefing2-compare">
          <div className="briefing2-compare-head">
            <span className="briefing2-compare-label">{label}对比</span>
            <span className={`briefing2-delta ${comparison.deltaDone > 0 ? "is-up" : comparison.deltaDone < 0 ? "is-down" : "is-flat"}`}>
              完成 {comparison.deltaDone > 0 ? "+" : ""}
              {comparison.deltaDone} 条
            </span>
            <span
              className={`briefing2-delta ${comparison.rateDelta > 0 ? "is-up" : comparison.rateDelta < 0 ? "is-down" : "is-flat"}`}
            >
              完成率 {comparison.rateDelta > 0 ? "+" : ""}
              {comparison.rateDelta} 个百分点
            </span>
          </div>
          <p className="briefing2-compare-line">{comparison.line}</p>
        </div>
      )}
    </section>
  );
}

export function HighlightCard({
  highlight,
  index,
  showDate,
  monitors,
  chatSessions,
  schedules,
  discussed,
  discussedSessions,
  onOpenMonitor,
  onOpenChat,
  onOpenInbox,
  onDiscuss,
}: {
  highlight: BriefingHighlight;
  index: number;
  showDate: boolean;
  monitors: Monitor[];
  chatSessions: ChatSession[];
  schedules: Schedule[];
  discussed: Set<string>;
  discussedSessions: Map<string, string>;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
  onOpenChat: (id: string) => void;
  onOpenInbox: (monitorId?: string, eventId?: string) => void;
  onDiscuss: (id: string, title: string) => void;
}) {
  return (
    <article className="briefing2-highlight">
      <span className="briefing2-highlight-rank" aria-hidden>
        {String(index + 1).padStart(2, "0")}
      </span>
      <div className="briefing2-highlight-main">
        <div className="briefing2-highlight-title">
          {highlight.bookmarked && (
            <span className="briefing2-star" title="收藏">
              ★
            </span>
          )}
          <span>{highlight.title}</span>
        </div>
        {highlight.point && <p className="briefing2-highlight-point">{highlight.point}</p>}
        <div className="briefing2-highlight-meta">
          <ProvenanceChips
            item={{
              id: highlight.id,
              monitorId: highlight.monitorId,
              monitorName: highlight.monitor,
              sourceName: highlight.source,
            }}
            monitors={monitors}
            chatSessions={chatSessions}
            schedules={schedules}
            discussed={discussed}
            discussedSessions={discussedSessions}
            onOpenMonitor={onOpenMonitor}
            onOpenChat={onOpenChat}
            onOpenInbox={onOpenInbox}
          />
          <span className="briefing2-highlight-time">
            {showDate ? dayClockLabel(highlight.finishedAt) : clockLabel(highlight.finishedAt) || timeLabel(highlight.finishedAt)}
          </span>
          {highlight.url && (
            <BriefingActionLink url={highlight.url} className="briefing2-link" internalLabel="进入查看 →">
              详见原文 ↗
            </BriefingActionLink>
          )}
        </div>
      </div>
      <div className="briefing2-highlight-actions">
        <button type="button" className="text-btn ask-btn" onClick={() => onDiscuss(highlight.id, highlight.title)}>
          问 Agent
        </button>
      </div>
    </article>
  );
}

export function SectionRow({
  section,
  label,
  onOpenMonitor,
}: {
  section: BriefingSection;
  label: string;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
}) {
  const rate = section.total > 0 ? `${section.completionRate}%` : "—";
  return (
    <div className="briefing2-row">
      <div className="briefing2-row-head">
        {section.monitorId ? (
          <button type="button" className="text-btn briefing2-row-name" onClick={() => onOpenMonitor(section.monitorId!, "results")}>
            {section.name} ↗
          </button>
        ) : (
          <span className="briefing2-row-name">{section.name}</span>
        )}
        <span className="briefing2-row-stats">
          完成 {section.done} · 跳过 {section.cancelled} · 完成率 {rate}
        </span>
      </div>
      <div className="briefing2-meter" aria-hidden>
        <span style={{ width: `${Math.max(2, Math.min(100, section.percent))}%` }} />
      </div>
      <div className="briefing2-row-sub">
        占{label} {section.percent}%{section.bookmarked > 0 ? ` · 收藏 ${section.bookmarked}` : ""}
        {section.bestTitle ? (
          <>
            {" · "}本期最佳{" "}
            {section.bestUrl ? (
              <BriefingActionLink url={section.bestUrl} className="briefing2-link">
                《{section.bestTitle}》
              </BriefingActionLink>
            ) : (
              <span>《{section.bestTitle}》</span>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

export function AppendixList({
  entries,
  highlightIds,
  emptyText,
}: {
  entries: BriefingAppendixEntry[];
  highlightIds: Set<string>;
  emptyText: string;
}) {
  if (!entries.length) return <p className="view-muted">{emptyText}</p>;
  return (
    <ul className="briefing2-appendix-list">
      {entries.map((entry) => (
        <li key={entry.id} className="briefing2-appendix-item">
          <span className={`briefing2-status ${entry.status}`}>{entry.status === "done" ? "完成" : "跳过"}</span>
          {entry.url ? (
            <BriefingActionLink url={entry.url} className="briefing2-appendix-link" internalLabel={`${entry.title} →`}>
              {entry.title} ↗
            </BriefingActionLink>
          ) : (
            <span className="briefing2-appendix-link">{entry.title}</span>
          )}
          {highlightIds.has(entry.id) && <span className="briefing2-inline-flag">重点</span>}
          <span className="briefing2-appendix-meta">
            {entry.source}
            {entry.monitor ? ` · ${entry.monitor}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** First-class Briefing workspace: Daily Digest + Weekly Report with clickable provenance chips. */
export function BriefingWorkspace({
  period,
  onPeriodChange,
  dailyEnabled = false,
  dailyTime = DEFAULT_DAILY_TIME,
  weeklyEnabled = false,
  weeklyDay = DEFAULT_WEEKLY_DAY,
  weeklyTime = DEFAULT_WEEKLY_TIME,
  monitors,
  chatSessions,
  schedules,
  tasks,
  discussed,
  discussedSessions,
  onOpenMonitor,
  onOpenChat,
  onOpenInbox,
  onDiscuss,
  onOpenTaskBriefingConfig,
  onSettingsChanged,
}: {
  period: BriefingPeriod;
  onPeriodChange: (period: BriefingPeriod) => void;
  dailyEnabled?: boolean;
  dailyTime?: string;
  weeklyEnabled?: boolean;
  weeklyDay?: number;
  weeklyTime?: string;
  monitors: Monitor[];
  chatSessions: ChatSession[];
  schedules: Schedule[];
  tasks: Task[];
  discussed: Set<string>;
  discussedSessions: Map<string, string>;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
  onOpenChat: (id: string) => void;
  onOpenInbox: (monitorId?: string, eventId?: string) => void;
  onDiscuss: (task: Task) => void;
  onOpenTaskBriefingConfig?: () => void;
  onSettingsChanged?: () => Promise<void> | void;
}) {
  const [enabling, setEnabling] = useState(false);
  const [savingPlan, setSavingPlan] = useState(false);
  const [planSaved, setPlanSaved] = useState("");
  const currentPeriodEnabled = period === "day" ? dailyEnabled : weeklyEnabled;
  const today = localDayString(new Date());
  const [date, setDate] = useState(today);
  const [weeksAgo, setWeeksAgo] = useState(0);
  const [monitorFilter, setMonitorFilter] = useState("all");
  const [digest, setDigest] = useState<Digest | null>(null);
  const [weekly, setWeekly] = useState<WeeklyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [scanningActivities, setScanningActivities] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  // Draft schedule values for the opt-in card / the "改时间" control.
  const [draftDailyTime, setDraftDailyTime] = useState(() => normaliseTime(dailyTime, DEFAULT_DAILY_TIME));
  const [draftWeeklyDay, setDraftWeeklyDay] = useState<Weekday>(() => normaliseWeekday(weeklyDay));
  const [draftWeeklyTime, setDraftWeeklyTime] = useState(() => normaliseTime(weeklyTime, DEFAULT_WEEKLY_TIME));

  const effectiveDailyTime = normaliseTime(dailyTime, DEFAULT_DAILY_TIME);
  const effectiveWeeklyDay = normaliseWeekday(weeklyDay);
  const effectiveWeeklyTime = normaliseTime(weeklyTime, DEFAULT_WEEKLY_TIME);

  useEffect(() => {
    setDraftDailyTime(normaliseTime(dailyTime, DEFAULT_DAILY_TIME));
  }, [dailyTime]);

  useEffect(() => {
    setDraftWeeklyDay(normaliseWeekday(weeklyDay));
  }, [weeklyDay]);

  useEffect(() => {
    setDraftWeeklyTime(normaliseTime(weeklyTime, DEFAULT_WEEKLY_TIME));
  }, [weeklyTime]);

  useEffect(() => {
    if (!planSaved) return;
    const timer = window.setTimeout(() => setPlanSaved(""), 2400);
    return () => window.clearTimeout(timer);
  }, [planSaved]);

  const effectiveMonitorFilter =
    monitorFilter !== "all" && monitors.some((monitor) => monitor.id === monitorFilter) ? monitorFilter : "all";
  const monitorParam = effectiveMonitorFilter === "all" ? undefined : effectiveMonitorFilter;

  useEffect(() => {
    if (!currentPeriodEnabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    if (period === "day") {
      void getDigest(date, monitorParam)
        .then((result) => {
          if (!cancelled) setDigest(result);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      void getWeeklyReport(weeksAgo, monitorParam)
        .then((result) => {
          if (!cancelled) setWeekly(result);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [period, date, weeksAgo, monitorParam, currentPeriodEnabled, reloadNonce]);

  useEffect(() => {
    if (!currentPeriodEnabled || typeof EventSource === "undefined") return;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      es = new EventSource("/api/stream");
      es.onmessage = (ev) => {
        try {
          const packet = JSON.parse(ev.data) as { type?: string };
          if (packet.type === "activity_updated" || packet.type === "task_updated") {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => setReloadNonce((n) => n + 1), 350);
          }
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore offline SSE errors
    }
    return () => {
      if (timer) clearTimeout(timer);
      es?.close();
    };
  }, [currentPeriodEnabled]);

  const handleScanActivities = async () => {
    setScanningActivities(true);
    setScanMessage("");
    try {
      const res = await scanActivities();
      setScanMessage(
        res.added > 0
          ? `已捕捉并落盘 ${res.added} 条新工作足迹${res.feishuError ? `（飞书提示：${res.feishuError}）` : ""}`
          : res.feishuError
            ? `工作区已是最新（飞书提示：${res.feishuError}）`
            : "工作足迹已是最新，没有未记录的新变更。",
      );
      setReloadNonce((n) => n + 1);
    } catch (err) {
      setScanMessage(err instanceof Error ? err.message : "同步工作足迹失败");
    } finally {
      setScanningActivities(false);
    }
  };

  const markdown = period === "day" ? digest?.markdown ?? "" : weekly?.markdown ?? "";

  const copyMarkdown = async () => {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const exportMarkdown = () => {
    const qs = new URLSearchParams({ format: "md" });
    if (monitorParam) qs.set("monitorId", monitorParam);
    if (period === "day") {
      qs.set("date", date);
      void downloadFile(`/api/digest?${qs.toString()}`, `heron-daily-${date}.md`).catch((err) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
    } else {
      qs.set("weeks", String(weeksAgo));
      void downloadFile(`/api/weekly?${qs.toString()}`, `heron-weekly-${weekly?.start ?? "report"}.md`).catch((err) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
    }
  };

  const discussById = (id: string, title: string) => {
    const found = tasks.find((t) => t.id === id);
    if (found) {
      onDiscuss(found);
      return;
    }
    onDiscuss({
      id,
      title,
      sourceId: "manual",
      sourceName: "简报",
      externalId: id,
      url: "",
      status: "done",
      createdAt: new Date().toISOString(),
    });
  };

  const savePlan = async () => {
    setSavingPlan(true);
    setError("");
    setPlanSaved("");
    try {
      if (period === "day") {
        const time = normaliseTime(draftDailyTime, DEFAULT_DAILY_TIME);
        await saveSettings({ briefingDailyEnabled: true, briefingDailyTime: time });
        setDraftDailyTime(time);
      } else {
        const time = normaliseTime(draftWeeklyTime, DEFAULT_WEEKLY_TIME);
        await saveSettings({
          briefingWeeklyEnabled: true,
          briefingWeeklyDay: draftWeeklyDay,
          briefingWeeklyTime: time,
        });
        setDraftWeeklyTime(time);
      }
      await onSettingsChanged?.();
      setPlanSaved("已保存计划时间");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存简报时间失败");
    } finally {
      setSavingPlan(false);
    }
  };

  const weekLabel = weeksAgo === 0 ? "本周" : weeksAgo === 1 ? "上周" : `${weeksAgo} 周前`;
  const maxDaily = Math.max(1, ...(weekly?.daily ?? []).map((point) => point.done + point.cancelled));
  const maxSeries = Math.max(1, ...(weekly?.series ?? []).map((point) => point.done + point.cancelled));

  const handleEnableNow = async () => {
    setEnabling(true);
    setError("");
    try {
      if (period === "day") {
        await saveSettings({
          briefingDailyEnabled: true,
          briefingDailyTime: normaliseTime(draftDailyTime, DEFAULT_DAILY_TIME),
        });
      } else {
        await saveSettings({
          briefingWeeklyEnabled: true,
          briefingWeeklyDay: draftWeeklyDay,
          briefingWeeklyTime: normaliseTime(draftWeeklyTime, DEFAULT_WEEKLY_TIME),
        });
      }
      await onSettingsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "开启简报任务失败");
    } finally {
      setEnabling(false);
    }
  };

  // ------------------------------------------------------------ derived report data
  const v2Digest = digest as BriefingDigest | null;
  const digestHighlights = (v2Digest?.highlights ?? []) as BriefingHighlight[];
  const digestSections = (v2Digest?.sections ?? []) as BriefingSection[];
  const digestAppendix = (v2Digest?.appendix ?? []) as BriefingAppendixEntry[];
  const digestSummaryLine = v2Digest?.summaryLine ?? (digest ? fallbackDigestSummary(digest) : "");
  const digestCompared = v2Digest?.comparison;
  const digestRate =
    typeof v2Digest?.completionRate === "number"
      ? v2Digest.completionRate
      : digest && digest.done + digest.cancelled > 0
        ? Math.round((digest.done / (digest.done + digest.cancelled)) * 100)
        : 0;
  const digestHighlightIds = useMemo(() => new Set(digestHighlights.map((item) => item.id)), [digestHighlights]);
  const digestOtherDone = useMemo(
    () => digestAppendix.filter((entry) => entry.status === "done" && !digestHighlightIds.has(entry.id)),
    [digestAppendix, digestHighlightIds],
  );

  const v2Weekly = weekly as BriefingWeekly | null;
  const weeklyHighlights = (v2Weekly?.highlights ?? []) as BriefingHighlight[];
  const weeklyTaskRows = (v2Weekly?.taskDistribution ?? []).length
    ? (v2Weekly!.taskDistribution as BriefingSection[])
    : ((weekly?.groups ?? []) as unknown as Array<{
        monitorId?: string;
        name: string;
        done: number;
        cancelled: number;
        bookmarked: number;
      }>).map((group) => ({
        key: group.monitorId ?? `group:${group.name}`,
        name: group.name,
        monitorId: group.monitorId,
        done: group.done,
        cancelled: group.cancelled,
        total: group.done + group.cancelled,
        bookmarked: group.bookmarked,
        percent: 0,
        completionRate: group.done + group.cancelled > 0 ? Math.round((group.done / (group.done + group.cancelled)) * 100) : 0,
      }));
  const weeklySources: BriefingSourceSplit[] = (v2Weekly?.sourceDistribution ?? []).length
    ? (v2Weekly!.sourceDistribution as BriefingSourceSplit[])
    : (weekly?.sources ?? []).map((source) => ({
        ...source,
        total: source.done + source.cancelled,
        percent: 0,
        completionRate: source.done + source.cancelled > 0 ? Math.round((source.done / (source.done + source.cancelled)) * 100) : 0,
      }));
  const weeklyThemes = v2Weekly?.themes;
  const weeklyRhythm = v2Weekly?.rhythm ?? "";
  const weeklySummaryLine = v2Weekly?.summaryLine ?? (weekly ? fallbackWeeklySummary(weekly) : "");
  const weeklyCompared = v2Weekly?.comparison;
  const weeklyRate =
    typeof v2Weekly?.completionRate === "number"
      ? v2Weekly.completionRate
      : weekly && weekly.done + weekly.cancelled > 0
        ? Math.round((weekly.done / (weekly.done + weekly.cancelled)) * 100)
        : 0;
  const weeklyAppendix = useMemo<BriefingAppendixEntry[]>(() => {
    if (v2Weekly?.appendix?.length) return v2Weekly.appendix as BriefingAppendixEntry[];
    return (weekly?.groups ?? []).flatMap((group) =>
      group.items.map((item) => ({
        id: item.id,
        title: item.title,
        status: item.status,
        source: item.sourceName ?? "未知来源",
        monitor: item.monitor,
        monitorId: item.monitorId,
        url: item.url ?? "",
        finishedAt: item.finishedAt,
        bookmarked: item.bookmarked,
      })),
    );
  }, [v2Weekly?.appendix, weekly?.groups]);
  const weeklyHighlightIds = useMemo(() => new Set(weeklyHighlights.map((item) => item.id)), [weeklyHighlights]);

  return (
    <section className="workspace-view briefing-view">
      <header className="view-head">
        <div>
          <h1>{period === "day" ? "日报 · 每日简报" : "周报 · 每周汇总"}</h1>
          <p className="view-sub">
            {currentPeriodEnabled
              ? period === "day"
                ? `每天 ${effectiveDailyTime} 自动更新`
                : `每${WEEKDAYS[effectiveWeeklyDay]} ${effectiveWeeklyTime} 自动更新`
              : "按需开启：选好时间，开启后到点自动汇总。"}
          </p>
        </div>
        <div className="view-actions">
          <div className="briefing-switch" role="tablist" aria-label="简报周期">
            <button
              type="button"
              role="tab"
              aria-selected={period === "day"}
              className={`ghost-btn small ${period === "day" ? "is-active" : ""}`}
              onClick={() => onPeriodChange("day")}
            >
              日报 {dailyEnabled ? "●" : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={period === "week"}
              className={`ghost-btn small ${period === "week" ? "is-active" : ""}`}
              onClick={() => onPeriodChange("week")}
            >
              周报 {weeklyEnabled ? "●" : ""}
            </button>
          </div>
          {onOpenTaskBriefingConfig && (
            <button type="button" className="secondary-btn small" onClick={onOpenTaskBriefingConfig}>
              ⚙ 简报开关配置
            </button>
          )}
          {currentPeriodEnabled && (
            <>
              <button type="button" className="ghost-btn small" disabled={!markdown} onClick={() => void copyMarkdown()}>
                {copied ? "已复制" : "复制 Markdown"}
              </button>
              <button type="button" className="ghost-btn small" disabled={!markdown} onClick={exportMarkdown}>
                导出 .md
              </button>
            </>
          )}
        </div>
      </header>

      {!currentPeriodEnabled ? (
        <div className="briefing-optin-card briefing2-optin">
          <div className="briefing-optin-icon" aria-hidden>
            {period === "day" ? "☀" : "▦"}
          </div>
          <h2>{period === "day" ? "每日简报任务尚未开启" : "每周汇总任务尚未开启"}</h2>
          <p className="view-muted">
            {period === "day"
              ? "选好每天汇总时间，开启后自动生成日报。"
              : "选好每周汇总日子，开启后自动生成周报。"}
          </p>
          <div className="briefing2-plan-picker">
            <PlanPicker
              period={period}
              dailyTime={draftDailyTime}
              weeklyDay={draftWeeklyDay}
              weeklyTime={draftWeeklyTime}
              onDailyTime={setDraftDailyTime}
              onWeeklyDay={setDraftWeeklyDay}
              onWeeklyTime={setDraftWeeklyTime}
            />
          </div>
          <p className="briefing2-hint">
            {period === "day" ? "默认 09:00，可自行调整" : "默认 周一 09:00，可自行调整"}
          </p>
          <div className="briefing-optin-actions">
            <button type="button" className="primary-btn" disabled={enabling} onClick={() => void handleEnableNow()}>
              {enabling
                ? "开启中…"
                : period === "day"
                  ? `开启每日简报（每天 ${normaliseTime(draftDailyTime, DEFAULT_DAILY_TIME)}）`
                  : `开启每周周报（每${WEEKDAYS[draftWeeklyDay]} ${normaliseTime(draftWeeklyTime, DEFAULT_WEEKLY_TIME)}）`}
            </button>
            {onOpenTaskBriefingConfig && (
              <button type="button" className="secondary-btn" onClick={onOpenTaskBriefingConfig}>
                前往「任务」自定义时间
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="thread-toolbar briefing-toolbar">
            {period === "day" ? (
              <div className="briefing-nav">
                <button type="button" className="ghost-btn small" onClick={() => setDate((current) => shiftLocalDay(current, -1))}>
                  ← 前一天
                </button>
                <input
                  type="date"
                  className="briefing-date"
                  value={date}
                  max={today}
                  onChange={(event) => event.target.value && setDate(event.target.value)}
                  aria-label="选择日报日期"
                />
                <button
                  type="button"
                  className="ghost-btn small"
                  disabled={date >= today}
                  onClick={() => setDate((current) => shiftLocalDay(current, 1))}
                >
                  后一天 →
                </button>
                {date !== today && (
                  <button type="button" className="text-btn" onClick={() => setDate(today)}>
                    回到今天
                  </button>
                )}
              </div>
            ) : (
              <div className="briefing-nav">
                <button type="button" className="ghost-btn small" onClick={() => setWeeksAgo((current) => Math.min(52, current + 1))}>
                  ← 上一周
                </button>
                <span className="briefing-week-pill">
                  <strong>{weekLabel}</strong>
                  {weekly && (
                    <span className="view-muted">
                      {" "}
                      · {weekly.start} ~ {weekly.end}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="ghost-btn small"
                  disabled={weeksAgo === 0}
                  onClick={() => setWeeksAgo((current) => Math.max(0, current - 1))}
                >
                  下一周 →
                </button>
                {weeksAgo !== 0 && (
                  <button type="button" className="text-btn" onClick={() => setWeeksAgo(0)}>
                    回到本周
                  </button>
                )}
              </div>
            )}

            <select value={effectiveMonitorFilter} onChange={(event) => setMonitorFilter(event.target.value)} aria-label="按任务筛选简报">
              <option value="all">全部任务</option>
              {monitors.map((monitor) => (
                <option key={monitor.id} value={monitor.id}>
                  {monitor.name}
                </option>
              ))}
            </select>

            <div className="briefing2-plan" role="group" aria-label="简报自动更新时间">
              <span className="briefing2-plan-label">
                ⏰{" "}
                {period === "day"
                  ? `每天 ${effectiveDailyTime} 自动更新`
                  : `每${WEEKDAYS[effectiveWeeklyDay]} ${effectiveWeeklyTime} 自动更新`}
              </span>
              <PlanPicker
                period={period}
                dailyTime={draftDailyTime}
                weeklyDay={draftWeeklyDay}
                weeklyTime={draftWeeklyTime}
                onDailyTime={setDraftDailyTime}
                onWeeklyDay={setDraftWeeklyDay}
                onWeeklyTime={setDraftWeeklyTime}
              />
              <button type="button" className="ghost-btn small" disabled={savingPlan} onClick={() => void savePlan()}>
                {savingPlan ? "保存中…" : "保存时间"}
              </button>
              {planSaved && <span className="briefing2-plan-saved">{planSaved}</span>}
            </div>
          </div>

          {error && <div className="banner error">{error}</div>}
          {loading && <p className="view-muted">正在生成{period === "day" ? "日报" : "周报"}…</p>}

          {!loading && period === "day" && digest && (
            <div className="briefing-body briefing2-body">
              <div className="briefing-kpis">
                <div className="briefing-kpi">
                  <span>完成</span>
                  <strong>{digest.done}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>跳过</span>
                  <strong>{digest.cancelled}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>完成率</span>
                  <strong>{digest.done + digest.cancelled > 0 ? `${digestRate}%` : "—"}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>涉及任务</span>
                  <strong>{digest.monitorCount}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>个人足迹</span>
                  <strong>{digest.activityCount ?? digest.activities?.length ?? 0}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>收藏</span>
                  <strong>{digest.bookmarked ?? 0}</strong>
                </div>
              </div>

              <OverviewCard
                label="较前一天"
                summaryLine={digestSummaryLine}
                comparison={digestCompared}
                completionRate={digest.done + digest.cancelled > 0 ? digestRate : undefined}
              />

              {digest.items.length === 0 ? (
                <div className="thread-empty">
                  <p>
                    {(digest.activityCount ?? digest.activities?.length ?? 0) > 0
                      ? `${digest.date} 暂无后台盯盘结果，已记录 ${digest.activityCount ?? digest.activities?.length ?? 0} 条 Heron 应用与工作足迹。`
                      : `${digest.date} 还没有完成的结果。`}
                  </p>
                </div>
              ) : null}

              {digestHighlights.length > 0 && (
                <section className="briefing2-panel">
                  <div className="briefing2-panel-head">
                    <h2>今日重点</h2>
                    <span className="briefing2-panel-count">{digestHighlights.length} 条精选</span>
                  </div>
                  <div className="briefing2-highlights">
                    {digestHighlights.map((highlight, index) => (
                      <HighlightCard
                        key={highlight.id}
                        highlight={highlight}
                        index={index}
                        showDate={false}
                        monitors={monitors}
                        chatSessions={chatSessions}
                        schedules={schedules}
                        discussed={discussed}
                        discussedSessions={discussedSessions}
                        onOpenMonitor={onOpenMonitor}
                        onOpenChat={onOpenChat}
                        onOpenInbox={onOpenInbox}
                        onDiscuss={discussById}
                      />
                    ))}
                  </div>
                </section>
              )}

              {digestSections.length > 0 && (
                <section className="briefing2-panel">
                  <div className="briefing2-panel-head">
                    <h2>按关注任务</h2>
                    <span className="briefing2-panel-count">{digestSections.length} 个任务</span>
                  </div>
                  <div className="briefing2-rows">
                    {digestSections.map((section) => (
                      <SectionRow key={section.key} section={section} label="今日" onOpenMonitor={onOpenMonitor} />
                    ))}
                  </div>
                </section>
              )}

              <ActivityJournalSection
                title="📌 今日个人工作足迹（办公应用 / 工作台 / 协作与工作区）"
                entries={digest.allActivities ?? digest.activities ?? []}
                totalCount={digest.activityCount ?? (digest.allActivities ?? digest.activities ?? []).length}
                breakdown={digest.activityBreakdown}
                scanning={scanningActivities}
                scanMessage={scanMessage}
                onScanNow={() => void handleScanActivities()}
              />

              {digestOtherDone.length > 0 && (
                <details className="briefing2-appendix">
                  <summary>其余产出（{digestOtherDone.length} 条，仅标题）</summary>
                  <AppendixList
                    entries={digestOtherDone}
                    highlightIds={digestHighlightIds}
                    emptyText="没有其余产出。"
                  />
                </details>
              )}

              <details className="briefing2-appendix">
                <summary>附录 · 全部 {digestAppendix.length} 条（仅标题 + 链接）</summary>
                <AppendixList entries={digestAppendix} highlightIds={digestHighlightIds} emptyText="今天没有条目。" />
              </details>
            </div>
          )}

          {!loading && period === "week" && weekly && (
            <div className="briefing-body briefing2-body">
              <div className="briefing-kpis">
                <div className="briefing-kpi">
                  <span>本周完成</span>
                  <strong>{weekly.done}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>跳过</span>
                  <strong>{weekly.cancelled}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>完成率</span>
                  <strong>{weekly.done + weekly.cancelled > 0 ? `${weeklyRate}%` : "—"}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>活跃任务</span>
                  <strong>{weekly.monitorCount}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>个人足迹</span>
                  <strong>{weekly.activityCount ?? weekly.activities?.length ?? 0}</strong>
                </div>
                <div className="briefing-kpi">
                  <span>收藏精选</span>
                  <strong>{weekly.bookmarked}</strong>
                </div>
                {typeof weekly.costUsd === "number" && weekly.costUsd > 0 && (
                  <div className="briefing-kpi">
                    <span>运行花费</span>
                    <strong>${weekly.costUsd.toFixed(3)}</strong>
                  </div>
                )}
              </div>

              <OverviewCard
                label="较前一周"
                summaryLine={weeklySummaryLine}
                comparison={weeklyCompared}
                completionRate={weekly.done + weekly.cancelled > 0 ? weeklyRate : undefined}
              />

              {weeklyHighlights.length > 0 && (
                <section className="briefing2-panel">
                  <div className="briefing2-panel-head">
                    <h2>本周重点</h2>
                    <span className="briefing2-panel-count">{weeklyHighlights.length} 条精选</span>
                  </div>
                  <div className="briefing2-highlights">
                    {weeklyHighlights.map((highlight, index) => (
                      <HighlightCard
                        key={highlight.id}
                        highlight={highlight}
                        index={index}
                        showDate
                        monitors={monitors}
                        chatSessions={chatSessions}
                        schedules={schedules}
                        discussed={discussed}
                        discussedSessions={discussedSessions}
                        onOpenMonitor={onOpenMonitor}
                        onOpenChat={onOpenChat}
                        onOpenInbox={onOpenInbox}
                        onDiscuss={discussById}
                      />
                    ))}
                  </div>
                </section>
              )}

              {weekly.groups.length === 0 ? (
                <div className="thread-empty">
                  <p>
                    {(weekly.activityCount ?? weekly.activities?.length ?? 0) > 0
                      ? `这一周暂无后台盯盘结果，已记录 ${weekly.activityCount ?? weekly.activities?.length ?? 0} 条 Heron 应用与工作足迹。`
                      : "这一周还没有结果。"}
                  </p>
                </div>
              ) : null}

              <section className="briefing2-panel">
                <div className="briefing2-panel-head">
                  <h2>趋势与主题</h2>
                </div>
                <div className="briefing2-trend">
                  <span className="briefing2-trend-label">趋势</span>
                  <p>{weekly.trend}</p>
                </div>
                {weeklyThemes && (
                  <div className="briefing2-themes">
                    <p className="briefing2-themes-line">{weeklyThemes.line}</p>
                    {weeklyThemes.keywords.length > 0 && (
                      <div className="briefing2-theme-chips">
                        {weeklyThemes.keywords.map((keyword) => (
                          <span key={keyword} className="briefing2-theme-chip">
                            {keyword}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>

              <div className="briefing-charts">
                {weekly.daily && weekly.daily.length > 0 && (
                  <section className="briefing-card">
                    <h3>本周每日产出</h3>
                    <div className="briefing-bars">
                      {weekly.daily.filter(point => point.date <= weekly.end).map((point) => {
                        const total = point.done + point.cancelled;
                        const heightPct = Math.round((total / maxDaily) * 100);
                        return (
                          <div
                            key={point.date}
                            className="briefing-bar-col"
                            title={`${point.date}：完成 ${point.done} · 跳过 ${point.cancelled}`}
                          >
                            <span className="briefing-bar-num">{total || ""}</span>
                            <div className="briefing-bar-track">
                              <div className="briefing-bar-fill" style={{ height: `${Math.max(total ? 12 : 4, heightPct)}%` }} />
                            </div>
                            <span className="briefing-bar-label">{point.label}</span>
                          </div>
                        );
                      })}
                    </div>
                    {weeklyRhythm && <p className="briefing2-rhythm">{weeklyRhythm}</p>}
                  </section>
                )}

                {weekly.series.length > 0 && (
                  <section className="briefing-card">
                    <h3>近 4 周节奏对比</h3>
                    <div className="briefing-bars">
                      {weekly.series.map((point) => {
                        const total = point.done + point.cancelled;
                        const heightPct = Math.round((total / maxSeries) * 100);
                        return (
                          <div
                            key={point.start}
                            className="briefing-bar-col"
                            title={`${point.start} ~ ${point.end}：完成 ${point.done} · 跳过 ${point.cancelled}`}
                          >
                            <span className="briefing-bar-num">{point.done}</span>
                            <div className="briefing-bar-track">
                              <div
                                className="briefing-bar-fill is-accent"
                                style={{ height: `${Math.max(total ? 12 : 4, heightPct)}%` }}
                              />
                            </div>
                            <span className="briefing-bar-label">{point.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>

              <section className="briefing2-panel">
                <div className="briefing2-panel-head">
                  <h2>来源与任务分布</h2>
                </div>
                {weeklyTaskRows.length > 0 && (
                  <div className="briefing2-rows">
                    {weeklyTaskRows.map((section) => (
                      <SectionRow key={section.key} section={section} label="本周" onOpenMonitor={onOpenMonitor} />
                    ))}
                  </div>
                )}
                {weeklySources.length > 0 && (
                  <div className="briefing2-source-grid">
                    {weeklySources.map((source) => {
                      const total = source.total ?? source.done + source.cancelled;
                      const percent = source.percent ?? 0;
                      return (
                        <div key={source.label} className="briefing2-source">
                          <div className="briefing2-source-head">
                            <span className="briefing2-source-label">{source.label}</span>
                            <span className="briefing2-source-num">
                              {source.done} <em>/</em> {total}
                            </span>
                            <span className="briefing2-source-pct">{percent}%</span>
                          </div>
                          <div className="briefing2-meter" aria-hidden>
                            <span style={{ width: `${Math.max(2, Math.min(100, percent))}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <ActivityJournalSection
                title="📌 本周个人工作足迹汇总（办公应用 / 工作台 / 协作与工作区）"
                entries={weekly.activities ?? []}
                totalCount={weekly.activityCount ?? (weekly.activities ?? []).length}
                breakdown={weekly.activityBreakdown}
                scanning={scanningActivities}
                scanMessage={scanMessage}
                onScanNow={() => void handleScanActivities()}
              />

              <details className="briefing2-appendix">
                <summary>附录清单 · 全部 {weeklyAppendix.length} 条（仅标题 + 链接）</summary>
                <AppendixList entries={weeklyAppendix} highlightIds={weeklyHighlightIds} emptyText="这一周没有条目。" />
              </details>
            </div>
          )}
        </>
      )}
    </section>
  );
}
