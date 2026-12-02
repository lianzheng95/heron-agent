import { useEffect, useState } from "react";
import { downloadFile, getDigest, getWeekly, pushDigest, pushWeekly } from "./api";
import { Markdown } from "./Markdown";
import type { Digest } from "./types";

type Mode = "daily" | "weekly";

interface WeeklyView {
  markdown: string;
  start: string;
  end: string;
  done: number;
  cancelled: number;
  bookmarked: number;
  monitorCount: number;
  trend: string;
  sources: Array<{ label: string; done: number; cancelled: number }>;
  series: Array<{ start: string; end: string; label: string; done: number; cancelled: number }>;
}

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, "0")}-${`${now.getDate()}`.padStart(2, "0")}`;
}

/** Daily digest and weekly report in one modal. */
export function DigestModal({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("daily");
  const [digest, setDigest] = useState<Digest | null>(null);
  const [weekly, setWeekly] = useState<WeeklyView | null>(null);
  const [error, setError] = useState("");
  const [date, setDate] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const [weeksAgo, setWeeksAgo] = useState(1);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setNotice("");
    setError("");
    if (mode === "weekly") {
      setWeekly(null);
      void getWeekly(weeksAgo)
        .then((value) => !cancelled && setWeekly(value))
        .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
      return () => {
        cancelled = true;
      };
    }
    setDigest(null);
    void getDigest(date)
      .then((value) => !cancelled && setDigest(value))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [mode, date, weeksAgo]);

  const shift = (delta: number) => {
    if (!digest) return;
    const base = new Date(`${digest.date}T12:00:00`);
    base.setDate(base.getDate() + delta);
    const month = `${base.getMonth() + 1}`.padStart(2, "0");
    const day = `${base.getDate()}`.padStart(2, "0");
    setDate(`${base.getFullYear()}-${month}-${day}`);
  };
  const isToday = digest ? digest.date === localToday() : false;
  const markdown = mode === "weekly" ? weekly?.markdown : digest?.markdown;

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal digest-modal" role="dialog" aria-label={mode === "weekly" ? "周报" : "今日摘要"}>
        <div className="modal-head">
          <div>
            <div className="modal-kicker">DIGEST</div>
            <h2>{mode === "weekly" ? "周报" : "今日摘要"}</h2>
            <p className="modal-sub">
              {mode === "weekly" ? "上周所有关注任务的结果，按任务汇总成一条。" : "把今天完成和跳过的结果压成一条，方便快速过一遍。"}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>

        <div className="digest-modes">
          <button className={`filter-chip ${mode === "daily" ? "active" : ""}`} onClick={() => setMode("daily")}>日报</button>
          <button className={`filter-chip ${mode === "weekly" ? "active" : ""}`} onClick={() => setMode("weekly")}>周报</button>
        </div>

        <div className="modal-body digest-body">
          {error && <p className="view-error">{error}</p>}

          {mode === "daily" && !digest && !error && <p className="view-muted">正在整理今天的摘要…</p>}
          {mode === "daily" && digest && (
            <>
              <div className="digest-stats">
                <span><strong>{digest.done}</strong> 完成</span>
                <span><strong>{digest.cancelled}</strong> 跳过</span>
                <span><strong>{digest.monitorCount}</strong> 个关注任务</span>
                <div className="digest-day-nav">
                  <button className="text-btn" onClick={() => shift(-1)}>← 前一天</button>
                  <span className="view-muted">{digest.date}</span>
                  <button className="text-btn" onClick={() => shift(1)} disabled={isToday}>后一天 →</button>
                  {!isToday && <button className="text-btn" onClick={() => setDate(undefined)}>回到今天</button>}
                </div>
              </div>
              <div className="digest-markdown">
                <Markdown text={digest.markdown} />
              </div>
            </>
          )}

          {mode === "weekly" && !weekly && !error && <p className="view-muted">正在汇总上周的结果…</p>}
          {mode === "weekly" && weekly && (
            <>
              <div className="digest-stats">
                <span><strong>{weekly.done}</strong> 完成</span>
                <span><strong>{weekly.cancelled}</strong> 跳过</span>
                <span><strong>{weekly.bookmarked}</strong> 收藏</span>
                <span><strong>{weekly.monitorCount}</strong> 个关注任务</span>
                <div className="digest-day-nav">
                  <button className="text-btn" onClick={() => setWeeksAgo((value) => value + 1)}>← 更早</button>
                  <span className="view-muted">
                    {weeksAgo === 0 ? "本周进行中" : `${weekly.start} – ${weekly.end}`}
                  </span>
                  <button className="text-btn" onClick={() => setWeeksAgo((value) => Math.max(0, value - 1))} disabled={weeksAgo === 0}>
                    最近 →
                  </button>
                </div>
              </div>
              {weekly.sources.length > 0 && (
                <div className="weekly-sources">
                  {weekly.sources.map((source) => (
                    <span key={source.label} className="weekly-source-chip">
                      {source.label}
                      <strong>{source.done}</strong>
                      {source.cancelled > 0 && <em>跳过 {source.cancelled}</em>}
                    </span>
                  ))}
                </div>
              )}
              <div className="weekly-chart" role="img" aria-label="最近四周完成数">
                {weekly.series.map((point) => {
                  const tallest = Math.max(1, ...weekly.series.map((item) => item.done));
                  const height = Math.round((point.done / tallest) * 100);
                  return (
                    <div
                      key={point.start}
                      className="weekly-bar"
                      title={`${point.start} – ${point.end}：完成 ${point.done} · 跳过 ${point.cancelled}`}
                    >
                      <span className="weekly-bar-value">{point.done}</span>
                      <div className="weekly-bar-track">
                        <div className="weekly-bar-fill" style={{ height: `${Math.max(3, height)}%` }} />
                      </div>
                      <span className="weekly-bar-label">{point.label}</span>
                    </div>
                  );
                })}
              </div>
              <div className="weekly-trend">{weekly.trend}</div>
              <div className="digest-markdown">
                <Markdown text={weekly.markdown.replace(/^> 趋势：.*$/m, "").replace(/\n{3,}/g, "\n\n")} />
              </div>
            </>
          )}

          {notice && <p className="view-notice">{notice}</p>}
        </div>

        <div className="modal-foot">
          <button
            className="ghost-btn small"
            onClick={async () => {
              try {
                if (mode === "weekly") {
                  if (weeksAgo !== 1) {
                    setNotice("只有「上周」的周报会归档进收件箱；先点「最近 →」回到上周。");
                    return;
                  }
                  const result = await pushWeekly();
                  setNotice(result.created ? "周报已放进收件箱。" : "这周的周报已经在收件箱里了。");
                } else if (digest) {
                  const result = await pushDigest(digest.date);
                  setNotice(result.created ? "已放进收件箱：去「收件箱」就能看到这条摘要。" : "这条摘要已经在收件箱里了。");
                }
              } catch (err) {
                setNotice(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            放进收件箱
          </button>
          <button
            type="button"
            className="ghost-btn small"
            onClick={() => {
              const url =
                mode === "weekly"
                  ? `/api/weekly?format=md&weeks=${weeksAgo}`
                  : digest?.date
                    ? `/api/digest?format=md&date=${encodeURIComponent(digest.date)}`
                    : "/api/digest?format=md";
              const fallback =
                mode === "weekly"
                  ? `heron-weekly-${weekly?.start ?? weeksAgo}.md`
                  : `heron-digest-${digest?.date ?? localToday()}.md`;
              void downloadFile(url, fallback).catch((err) =>
                setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`),
              );
            }}
          >
            导出 Markdown
          </button>
          <button className="primary-btn small" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
