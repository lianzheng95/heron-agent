import { useEffect, useMemo, useState } from "react";
import { downloadFile, getDigest, getWeeklyReport } from "./api";
import { ProvenanceChips } from "./WorkspaceViews";
import type { ChatSession, Digest, Monitor, Schedule, Task, WeeklyReport } from "./types";
import type { BriefingPeriod, MonitorSubTab } from "./Sidebar";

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

/** First-class Briefing workspace: Daily Digest + Weekly Report with clickable provenance chips. */
export function BriefingWorkspace({
  period,
  onPeriodChange,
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
}: {
  period: BriefingPeriod;
  onPeriodChange: (period: BriefingPeriod) => void;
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
}) {
  const today = localDayString(new Date());
  const [date, setDate] = useState(today);
  const [weeksAgo, setWeeksAgo] = useState(0);
  const [monitorFilter, setMonitorFilter] = useState("all");
  const [digest, setDigest] = useState<Digest | null>(null);
  const [weekly, setWeekly] = useState<WeeklyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const effectiveMonitorFilter =
    monitorFilter !== "all" && monitors.some((monitor) => monitor.id === monitorFilter) ? monitorFilter : "all";
  const monitorParam = effectiveMonitorFilter === "all" ? undefined : effectiveMonitorFilter;

  useEffect(() => {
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
  }, [period, date, weeksAgo, monitorParam]);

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

  const weekLabel = weeksAgo === 0 ? "本周" : weeksAgo === 1 ? "上周" : `${weeksAgo} 周前`;
  const maxDaily = Math.max(1, ...(weekly?.daily ?? []).map((point) => point.done + point.cancelled));
  const maxSeries = Math.max(1, ...(weekly?.series ?? []).map((point) => point.done + point.cancelled));
  const bookmarkedWeeklyItems = useMemo(
    () => (weekly?.groups ?? []).flatMap((group) => group.items.filter((item) => item.bookmarked)),
    [weekly],
  );

  return (
    <section className="workspace-view briefing-view">
      <header className="view-head">
        <div>
          <h1>{period === "day" ? "日报 · 每日摘要" : "周报 · 每周汇总"}</h1>
          <p className="view-sub">
            {period === "day"
              ? "按天沉淀所有任务的产出与跳过记录，每条均可点击来源标签回溯原任务或原对话。"
              : "按自然周汇总成果、精选收藏、来源分布与周环比趋势，方便每周复盘。"}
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
              日报
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={period === "week"}
              className={`ghost-btn small ${period === "week" ? "is-active" : ""}`}
              onClick={() => onPeriodChange("week")}
            >
              周报
            </button>
          </div>
          <button type="button" className="ghost-btn small" disabled={!markdown} onClick={() => void copyMarkdown()}>
            {copied ? "已复制" : "复制 Markdown"}
          </button>
          <button type="button" className="ghost-btn small" disabled={!markdown} onClick={exportMarkdown}>
            导出 .md
          </button>
        </div>
      </header>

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
              {weekly && <span className="view-muted"> · {weekly.start} ~ {weekly.end}</span>}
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
            <option key={monitor.id} value={monitor.id}>{monitor.name}</option>
          ))}
        </select>
      </div>

      {error && <div className="banner error">{error}</div>}
      {loading && <p className="view-muted">正在生成{period === "day" ? "日报" : "周报"}…</p>}

      {!loading && period === "day" && digest && (
        <div className="briefing-body">
          <div className="briefing-kpis">
            <div className="briefing-kpi"><span>完成</span><strong>{digest.done}</strong></div>
            <div className="briefing-kpi"><span>跳过</span><strong>{digest.cancelled}</strong></div>
            <div className="briefing-kpi"><span>涉及任务</span><strong>{digest.monitorCount}</strong></div>
            <div className="briefing-kpi"><span>收藏</span><strong>{digest.bookmarked ?? 0}</strong></div>
          </div>

          {digest.items.length === 0 ? (
            <div className="thread-empty">
              <p>{digest.date} 还没有完成的结果。</p>
              <p className="view-muted">任务在后台持续运行，或者可以翻看前一天或切换到周报。</p>
            </div>
          ) : (
            <div className="briefing-list">
              {digest.items.map((item) => (
                <article key={item.id} className="result-row briefing-row">
                  <span className={`thread-status ${item.status}`}>{statusWord(item.status)}</span>
                  <div className="result-main">
                    <div className="result-title">
                      {item.bookmarked ? "★ " : ""}
                      {item.title}
                    </div>
                    <div className="result-sub">
                      <ProvenanceChips
                        item={{
                          id: item.id,
                          monitorId: item.monitorId,
                          monitorName: item.monitor,
                          sourceName: item.source,
                          triggerKind: item.triggerKind,
                          originChatSessionId: item.originChatSessionId,
                          scheduleId: item.scheduleId,
                          eventId: item.eventId,
                          provenanceTags: item.provenanceTags,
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
                      <span>{timeLabel(item.finishedAt)}</span>
                    </div>
                    {(item.summary || item.skipReason) && (
                      <div className="result-summary">{item.summary ?? `已跳过：${item.skipReason}`}</div>
                    )}
                  </div>
                  <div className="result-actions">
                    <button type="button" className="text-btn ask-btn" onClick={() => discussById(item.id, item.title)}>
                      问 Agent
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {!loading && period === "week" && weekly && (
        <div className="briefing-body">
          <div className="briefing-kpis">
            <div className="briefing-kpi"><span>本周完成</span><strong>{weekly.done}</strong></div>
            <div className="briefing-kpi"><span>跳过</span><strong>{weekly.cancelled}</strong></div>
            <div className="briefing-kpi"><span>活跃任务</span><strong>{weekly.monitorCount}</strong></div>
            <div className="briefing-kpi"><span>收藏精选</span><strong>{weekly.bookmarked}</strong></div>
            {typeof weekly.costUsd === "number" && weekly.costUsd > 0 && (
              <div className="briefing-kpi"><span>运行花费</span><strong>${weekly.costUsd.toFixed(3)}</strong></div>
            )}
          </div>

          <div className="briefing-trend">
            <strong>周报趋势：</strong>
            <span>{weekly.trend}</span>
          </div>

          <div className="briefing-charts">
            {weekly.daily && weekly.daily.length > 0 && (
              <section className="briefing-card">
                <h3>本周每日产出（周一 – 周日）</h3>
                <div className="briefing-bars">
                  {weekly.daily.map((point) => {
                    const total = point.done + point.cancelled;
                    const heightPct = Math.round((total / maxDaily) * 100);
                    return (
                      <div key={point.date} className="briefing-bar-col" title={`${point.date}：完成 ${point.done} · 跳过 ${point.cancelled}`}>
                        <span className="briefing-bar-num">{total || ""}</span>
                        <div className="briefing-bar-track">
                          <div className="briefing-bar-fill" style={{ height: `${Math.max(total ? 12 : 4, heightPct)}%` }} />
                        </div>
                        <span className="briefing-bar-label">{point.label}</span>
                      </div>
                    );
                  })}
                </div>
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
                      <div key={point.start} className="briefing-bar-col" title={`${point.start} ~ ${point.end}：完成 ${point.done} · 跳过 ${point.cancelled}`}>
                        <span className="briefing-bar-num">{point.done}</span>
                        <div className="briefing-bar-track">
                          <div className="briefing-bar-fill is-accent" style={{ height: `${Math.max(total ? 12 : 4, heightPct)}%` }} />
                        </div>
                        <span className="briefing-bar-label">{point.label}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {weekly.sources.length > 0 && (
            <div className="briefing-sources">
              <span className="view-muted">按来源分布：</span>
              {weekly.sources.map((src) => (
                <span key={src.label} className="prov-chip prov-source">
                  {src.label} · 完成 {src.done}{src.cancelled ? ` / 跳过 ${src.cancelled}` : ""}
                </span>
              ))}
            </div>
          )}

          {bookmarkedWeeklyItems.length > 0 && (
            <section className="briefing-section">
              <h2>★ 本周精选收藏（{bookmarkedWeeklyItems.length}）</h2>
              <div className="briefing-list">
                {bookmarkedWeeklyItems.map((item) => (
                  <article key={item.id} className="result-row briefing-row">
                    <span className="thread-status done">精选</span>
                    <div className="result-main">
                      <div className="result-title">{item.title}</div>
                      <div className="result-sub">
                        <ProvenanceChips
                          item={{
                            id: item.id,
                            monitorId: item.monitorId,
                            monitorName: item.monitor,
                            sourceName: item.sourceName,
                            triggerKind: item.triggerKind,
                            originChatSessionId: item.originChatSessionId,
                            scheduleId: item.scheduleId,
                            eventId: item.eventId,
                            provenanceTags: item.provenanceTags,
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
                      </div>
                      {item.summary && <div className="result-summary">{item.summary}</div>}
                    </div>
                    <button type="button" className="text-btn ask-btn" onClick={() => discussById(item.id, item.title)}>
                      问 Agent
                    </button>
                  </article>
                ))}
              </div>
            </section>
          )}

          {weekly.groups.length === 0 ? (
            <div className="thread-empty">
              <p>这一周还没有结果。</p>
              <p className="view-muted">可以翻看「上一周」，或在对话里给 Heron 布置新的关注任务。</p>
            </div>
          ) : (
            weekly.groups.map((group) => (
              <section key={group.name} className="briefing-section">
                <header className="session-head">
                  <span className="session-title">
                    {group.monitorId ? (
                      <button type="button" className="text-btn" onClick={() => onOpenMonitor(group.monitorId!, "results")}>
                        {group.name} ↗
                      </button>
                    ) : (
                      group.name
                    )}
                  </span>
                  <span className="session-meta">
                    完成 {group.done} · 跳过 {group.cancelled}
                    {group.bookmarked > 0 ? ` · 收藏 ${group.bookmarked}` : ""}
                  </span>
                </header>
                <div className="briefing-list">
                  {group.items.map((item) => (
                    <article key={item.id} className="result-row briefing-row">
                      <span className={`thread-status ${item.status}`}>{statusWord(item.status)}</span>
                      <div className="result-main">
                        <div className="result-title">
                          {item.bookmarked ? "★ " : ""}
                          {item.title}
                        </div>
                        <div className="result-sub">
                          <ProvenanceChips
                            item={{
                              id: item.id,
                              monitorId: item.monitorId,
                              monitorName: item.monitor,
                              sourceName: item.sourceName,
                              triggerKind: item.triggerKind,
                              originChatSessionId: item.originChatSessionId,
                              scheduleId: item.scheduleId,
                              eventId: item.eventId,
                              provenanceTags: item.provenanceTags,
                            }}
                            monitors={monitors}
                            chatSessions={chatSessions}
                            schedules={schedules}
                            discussed={discussed}
                            discussedSessions={discussedSessions}
                            hideMonitor={Boolean(group.monitorId)}
                            onOpenMonitor={onOpenMonitor}
                            onOpenChat={onOpenChat}
                            onOpenInbox={onOpenInbox}
                          />
                          <span>{timeLabel(item.finishedAt)}</span>
                        </div>
                        {item.summary && <div className="result-summary">{item.summary}</div>}
                      </div>
                      <button type="button" className="text-btn ask-btn" onClick={() => discussById(item.id, item.title)}>
                        问 Agent
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      )}
    </section>
  );
}

