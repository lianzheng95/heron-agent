import { useState } from "react";
import type { Monitor, Source } from "./types";
import { deleteMonitor, cloneMonitor, downloadFile, getIntentHistory, replaceMonitor, restoreIntent, updateMonitor } from "./api";
import type { IntentHistoryEntry } from "./types";
import { formatCostEstimate, formatMonitorConfig, monitorConfigDocument, parseMonitorConfig } from "./monitor-config";
import { JsonView } from "./JsonView";
import { MonitorEditor } from "./MonitorEditor";
import { diffWords } from "./intent-diff";

const SOURCE_LABEL: Record<string, string> = {
  manual: "手动编辑",
  chat: "对话修改",
  import: "导入",
  restore: "恢复",
};

/** One readable line per aspect; the JSON below is for people who want it. */
function summaryParagraphs(monitor: Monitor, sources: Source[]): string[] {
  const names = monitor.sourceIds.map((id) => sources.find((source) => source.id === id)?.name ?? id);
  const channel = monitor.output?.channel ?? "local";
  const approval = monitor.output?.notify === "approval" ? "，发送前需要你点一下批准" : "";
  const cadence =
    monitor.volume.mode === "continuous"
      ? `有新内容就会分析，一批最多 ${monitor.volume.topK} 条`
      : monitor.volume.mode === "immediate"
        ? "每来一条都会处理"
        : `每 ${monitor.volume.minIntervalMinutes} 分钟最多处理 ${monitor.volume.topK} 条`;
  return [
    `「${monitor.name}」${monitor.enabled ? "正在运行" : "已暂停"}，关注 ${names.join("、") || "还没有订阅来源"}。${monitor.group ? `归在「${monitor.group}」这组里。` : ""}`,
    `${cadence}，${monitor.volume.maxTasksPerDay ? `每天最多 ${monitor.volume.maxTasksPerDay} 条` : "每日不限条数"}；${formatCostEstimate(monitor.volume)}。`,
    `每条内容值不值得看，不在这里判断，而是交给一次独立处理，按这段标准来：${monitor.intent}`,
    `处理时可以用 ${monitor.tools?.length ? monitor.tools.join("、") : "全部工具"}；结果${
      channel === "webhook" ? "会发到你配置的 webhook" : channel === "feishu" ? "会发到指定的飞书会话" : "会进应用内的结果列表"
    }${approval}。`,
    monitor.pending && monitor.pending.length > 0 ? `现在还有 ${monitor.pending.length} 条排着队等处理。` : "目前没有排队的条目。",
  ];
}

export function MonitorConfigCard({
  monitor,
  sources,
  refresh,
  onOpenChat,
}: {
  monitor: Monitor;
  sources: Source[];
  refresh: () => void;
  onOpenChat?: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "json">("view");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<IntentHistoryEntry[] | null>(null);
  const [diffFor, setDiffFor] = useState<string | null>(null);

  const toggleHistory = async () => {
    if (busy) return;
    if (history) {
      setHistory(null);
      return;
    }
    setBusy(true);
    setError("");
    try {
      setHistory(await getIntentHistory(monitor.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (entryId: string) => {
    setBusy(true);
    setError("");
    try {
      await restoreIntent(monitor.id, entryId);
      setHistory(null);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const hasSourceError = monitor.sourceIds.some((id) => Boolean(sources.find((source) => source.id === id)?.lastError));

  const startEditing = () => {
    setError("");
    setMode("edit");
  };

  const startJson = () => {
    setDraft(formatMonitorConfig(monitor));
    setError("");
    setMode("json");
  };

  const cancelEditing = () => {
    setMode("view");
    setDraft("");
    setError("");
  };

  const saveJson = async () => {
    const parsed = parseMonitorConfig(draft, monitor, sources);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await replaceMonitor(monitor.id, parsed.config);
      setMode("view");
      setDraft("");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async () => {
    setBusy(true);    setError("");
    try {
      await updateMonitor(monitor.id, { enabled: !monitor.enabled });
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`删除关注任务「${monitor.name}」？`)) return;
    setBusy(true);
    setError("");
    try {
      await deleteMonitor(monitor.id);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const clone = async () => {
    setBusy(true);
    setError("");
    try {
      await cloneMonitor(monitor.id);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`monitor-card ${mode !== "view" ? "is-editing" : ""}`}>
      <div className="monitor-head">
        <div className="monitor-title">
          <div className="monitor-name">
            <span className={`source-health ${monitor.enabled ? "ok" : "off"}`} />
            {monitor.name}
          </div>
        </div>
        <div className="monitor-actions">
          <span className={`monitor-state ${monitor.enabled ? "on" : "off"}`}>{monitor.enabled ? "运行中" : "已暂停"}</span>
          <button
            className={`toggle ${monitor.enabled ? "on" : ""}`}
            onClick={toggle}
            disabled={busy}
            aria-label={monitor.enabled ? "暂停关注任务" : "启用关注任务"}
            title={monitor.enabled ? "暂停这个关注任务" : "启用这个关注任务"}
          >
            <span />
          </button>
          {mode === "view" && (
            <button className="text-btn" onClick={startEditing} disabled={busy}>
              编辑
            </button>
          )}
          {mode === "view" && (
            <button className="text-btn" onClick={() => void clone()} disabled={busy} title="复制一份同样的任务，改参数不影响原任务">
              克隆
            </button>
          )}
          {mode === "view" && (
            <button
              className="text-btn"
              disabled={busy}
              onClick={() => {
                setError("");
                void downloadFile(`/api/monitors/${encodeURIComponent(monitor.id)}/config`, `${monitor.name}.json`).catch(
                  (err: Error) => setError(`导出失败：${err.message}`),
                );
              }}
              title="导出为 JSON 配置，别人导入即可复用"
            >
              分享
            </button>
          )}
          <button className="text-btn danger" onClick={remove} disabled={busy}>
            删除
          </button>
        </div>
      </div>

      {mode === "edit" && (
        <MonitorEditor
          monitor={monitor}
          sources={sources}
          onCancel={cancelEditing}
          onOpenChat={onOpenChat ?? (() => undefined)}
          onSave={async (config) => {
            await replaceMonitor(monitor.id, config);
            setMode("view");
            refresh();
          }}
        />
      )}

      {mode === "json" && (
        <div className="config-editor-wrap">
          <textarea
            className="config-editor"
            aria-label={`${monitor.name} 的 JSON 配置`}
            spellCheck={false}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) setError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                cancelEditing();
                return;
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void saveJson();
              }
            }}
            rows={Math.min(24, Math.max(10, draft.split("\n").length + 1))}
            disabled={busy}
          />
          {error && (
            <div className="config-error" role="alert">
              <span>!</span>
              {error}
            </div>
          )}
          <div className="config-actions">
            <div className="config-hint">
              可编辑 <code>name</code> / <code>enabled</code> / <code>sourceIds</code> / <code>intent</code> /{" "}
              <code>volume</code> / <code>maxSummaryChars</code> / <code>tools</code> / <code>output</code>；<code>id</code>、<code>createdAt</code> 只读。
              ⌘/Ctrl+Enter 保存。
            </div>
            <button className="secondary-btn" onClick={cancelEditing} disabled={busy}>
              取消
            </button>
            <button className="primary-btn" onClick={() => void saveJson()} disabled={busy}>
              保存配置
            </button>
          </div>
        </div>
      )}

      {mode === "view" && (
        <>
          {error && (
            <div className="config-error" role="alert">
              <span>!</span>
              {error}
            </div>
          )}
          <div className={`monitor-summary-prose ${hasSourceError ? "has-error" : ""}`}>
            {summaryParagraphs(monitor, sources).map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
          <div className="monitor-policy">
            {monitor.pending && monitor.pending.length > 0 ? `已排队 ${monitor.pending.length} 条` : "没有排队"}
            {monitor.lastBatchAt && (
              <span className="monitor-pending">
                {" "}
                · 上次处理{" "}
                {new Date(monitor.lastBatchAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          </div>
          <div className="intent-history">
            <button className="text-btn" onClick={() => void toggleHistory()} disabled={busy}>
              {history ? "收起判断标准历史" : "判断标准历史"}
            </button>
            {history && (
              <ul className="intent-history-list">
                {history.length === 0 && <li className="view-muted">还没有历史版本。</li>}
                {history.map((entry, index) => {
                  const previous = history[index + 1];
                  return (
                    <li key={entry.id}>
                      <div className="intent-history-meta">
                        <span>{new Date(entry.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                        <span className="intent-history-source">{SOURCE_LABEL[entry.source] ?? entry.source}</span>
                      </div>
                      <p>{entry.intent}</p>
                      {previous && (
                        <button
                          className="text-btn intent-diff-toggle"
                          onClick={() => setDiffFor((current) => (current === entry.id ? null : entry.id))}
                        >
                          {diffFor === entry.id ? "收起改动" : "查看改动"}
                        </button>
                      )}
                      {previous && diffFor === entry.id && (
                        <div className="intent-diff">
                          {diffWords(previous.intent, entry.intent).map((part, partIndex) => (
                            <span key={partIndex} className={`diff-${part.type}`}>{part.text}</span>
                          ))}
                        </div>
                      )}
                      {entry.intent !== monitor.intent && (
                        <button className="text-btn" disabled={busy} onClick={() => void restore(entry.id)}>
                          恢复这个版本
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <details className="config-preview">
            <summary>原始配置</summary>
            <JsonView value={monitorConfigDocument(monitor)} className="monitor-config" />
            <div className="config-preview-actions">
              <button className="text-btn" onClick={startJson} disabled={busy}>
                JSON 编辑
              </button>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
