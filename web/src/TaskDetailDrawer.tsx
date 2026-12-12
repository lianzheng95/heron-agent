import { useEffect, useState } from "react";
import { cancelTask, getRelatedTasks, getRunTrace, getTaskCheckpoint, getTaskDetail, retryTask, setBookmark } from "./api";
import { Markdown } from "./Markdown";
import { folderBasename, statusWord, timeLabel } from "./shared/format";
import type { ChatSession, Monitor, RelatedTask, RunRecord, Schedule, Task, TaskCheckpointView } from "./types";
import { createWorkbenchArtifact } from "./workbench-api";
import type { WorkbenchSummary } from "./workbench-types";
import { ProvenanceChips, safeExternalUrl } from "./WorkspaceViews";

export interface TaskDetailDrawerProps {
  taskId: string | null;
  fallbackTask?: Task;
  monitors: Monitor[];
  schedules: Schedule[];
  chatSessions: ChatSession[];
  workbenches?: WorkbenchSummary[];
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onDiscuss: (task: Task) => void;
  onOpenAutomation: (id: string) => void;
  onOpenChat: (id: string) => void;
  onOpenInbox: (monitorId?: string, eventId?: string) => void;
  onChanged: () => void;
}

export function TaskDetailDrawer({
  taskId,
  fallbackTask,
  monitors,
  schedules,
  chatSessions,
  workbenches = [],
  onClose,
  onSelectTask,
  onDiscuss,
  onOpenAutomation,
  onOpenChat,
  onOpenInbox,
  onChanged,
}: TaskDetailDrawerProps) {
  const [task, setTask] = useState<Task | null>(fallbackTask ?? null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [related, setRelated] = useState<RelatedTask[]>([]);
  const [checkpoint, setCheckpoint] = useState<TaskCheckpointView | null>(null);
  const [traceText, setTraceText] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveWbId, setSaveWbId] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!taskId) {
      setTask(null);
      return;
    }
    if (fallbackTask && fallbackTask.id === taskId) {
      setTask(fallbackTask);
    }
    let cancelled = false;
    setLoading(true);
    setNotice("");
    Promise.all([
      getTaskDetail(taskId),
      getRelatedTasks(taskId).catch(() => [] as RelatedTask[]),
      getTaskCheckpoint(taskId).catch(() => null),
    ])
      .then(([detail, rel, cp]) => {
        if (cancelled) return;
        setTask(detail.task);
        setRuns(detail.runs ?? []);
        setRelated(rel);
        setCheckpoint(cp);
      })
      .catch(() => {
        // keep fallback task if detail fetch fails
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, fallbackTask]);

  useEffect(() => {
    if (!taskId || !task || (task.status !== "running" && task.status !== "queued")) return;
    const timer = window.setInterval(() => {
      void getTaskCheckpoint(taskId)
        .then((cp) => setCheckpoint(cp))
        .catch(() => undefined);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [taskId, task]);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [taskId, onClose]);

  if (!taskId) return null;

  const externalHref = safeExternalUrl(task?.url);

  const toggleStar = async () => {
    if (!task || busy) return;
    setBusy(true);
    try {
      const updated = await setBookmark(task.id, !task.bookmarked);
      setTask(updated);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async () => {
    if (!task || busy) return;
    setBusy(true);
    try {
      await retryTask(task.id);
      setNotice("已重新加入执行队列");
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!task || busy) return;
    setBusy(true);
    try {
      await cancelTask(task.id);
      setNotice("已取消该任务");
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const loadRunTrace = async (runId: string) => {
    if (traceText[runId]) {
      setTraceText((prev) => {
        const copy = { ...prev };
        delete copy[runId];
        return copy;
      });
      return;
    }
    try {
      const trace = await getRunTrace(runId);
      setTraceText((prev) => ({ ...prev, [runId]: JSON.stringify(trace, null, 2) }));
    } catch (err) {
      setTraceText((prev) => ({ ...prev, [runId]: err instanceof Error ? err.message : "读取 Trace 失败" }));
    }
  };

  const saveToWorkbench = async () => {
    if (!task?.summary || !saveWbId) return;
    setBusy(true);
    try {
      await createWorkbenchArtifact(saveWbId, {
        kind: "markdown",
        title: task.title.slice(0, 100),
        markdown: task.summary,
      });
      setNotice("已沉淀到工作台交付物画布");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        className="task-drawer"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="任务结果详情"
      >
        <header className="task-drawer-head">
          <div className="task-drawer-meta">
            {task && <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>}
            {task && <span>{timeLabel(task.finishedAt ?? task.createdAt)}</span>}
            {task?.workspaceDir && (
              <span className="ws-picker-tag" title={task.workspaceDir}>
                📁 {folderBasename(task.workspaceDir)}
              </span>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭抽屉">
            ✕
          </button>
        </header>

        <div className="task-drawer-body">
          {loading && !task && <p className="view-muted">正在加载任务详情…</p>}
          {task && (
            <>
              <h2 className="task-drawer-title">{task.title}</h2>
              <div className="task-drawer-prov">
                <ProvenanceChips
                  item={task}
                  monitors={monitors}
                  chatSessions={chatSessions}
                  schedules={schedules}
                  onOpenMonitor={(id) => {
                    onClose();
                    onOpenAutomation(id);
                  }}
                  onOpenChat={(id) => {
                    onClose();
                    onOpenChat(id);
                  }}
                  onOpenInbox={(monId, evId) => {
                    onClose();
                    onOpenInbox(monId, evId);
                  }}
                />
                {externalHref && (
                  <a
                    className="prov-chip"
                    href={externalHref}
                    target="_blank"
                    rel="noreferrer"
                  >
                    打开原文 ↗
                  </a>
                )}
              </div>

              <div className="task-drawer-actions">
                <button type="button" className="primary-btn small" onClick={() => { onClose(); onDiscuss(task); }}>
                  💬 在对话中深入追问
                </button>
                <button type="button" className="secondary-btn small" disabled={busy} onClick={() => void toggleStar()}>
                  {task.bookmarked ? "★ 已收藏" : "☆ 收藏结果"}
                </button>
                {["failed", "cancelled"].includes(task.status) && (
                  <button type="button" className="secondary-btn small" disabled={busy} onClick={() => void handleRetry()}>
                    ↻ 重新执行
                  </button>
                )}
                {["queued", "running"].includes(task.status) && (
                  <button type="button" className="secondary-btn small" disabled={busy} onClick={() => void handleCancel()}>
                    ✕ 取消执行
                  </button>
                )}
              </div>

              {notice && <div className="banner">{notice}</div>}

              {checkpoint && (
                <section className="task-drawer-section">
                  <h3>执行进度与断点</h3>
                  <div className="task-checkpoint-box">
                    <span className={`thread-status ${checkpoint.status === "interrupted" ? "waiting_user" : checkpoint.status === "cancelled" ? "cancelled" : checkpoint.status === "failed" ? "failed" : checkpoint.status === "done" ? "done" : "running"}`}>
                      {checkpoint.status === "running"
                        ? "运行中"
                        : checkpoint.status === "interrupted"
                          ? "已中断 · 将从断点续跑"
                          : checkpoint.status === "done"
                            ? "已完成"
                            : checkpoint.status === "cancelled"
                              ? "已取消"
                              : "已失败"}
                    </span>
                    <span>已完成 <strong>{checkpoint.steps}</strong> 步</span>
                    {checkpoint.lastTool && (
                      <span>
                        最近工具：<code>{checkpoint.lastTool}</code>
                        {checkpoint.lastToolAt ? ` · ${timeLabel(checkpoint.lastToolAt)}` : ""}
                      </span>
                    )}
                    {checkpoint.resumedFrom && (
                      <span className="prov-chip">
                        ↻ 已从第 {checkpoint.resumedFrom.steps} 步断点恢复（第 {checkpoint.attempt} 次尝试）
                      </span>
                    )}
                  </div>
                </section>
              )}

              {task.instruction && (
                <section className="task-drawer-section">
                  <h3>执行指令</h3>
                  <p className="task-drawer-quote">{task.instruction}</p>
                </section>
              )}

              {task.summary ? (
                <section className="task-drawer-section">
                  <h3>交付摘要与结论</h3>
                  <div className="task-drawer-markdown">
                    <Markdown text={task.summary} />
                  </div>
                </section>
              ) : task.cancelReason ? (
                <section className="task-drawer-section">
                  <h3>跳过原因</h3>
                  <p className="view-muted">{task.cancelReason}</p>
                </section>
              ) : task.error ? (
                <section className="task-drawer-section">
                  <h3>失败详情</h3>
                  <div className="banner error">{task.error}</div>
                </section>
              ) : task.abstract ? (
                <section className="task-drawer-section">
                  <h3>原始摘要</h3>
                  <p className="view-muted">{task.abstract}</p>
                </section>
              ) : (
                <p className="view-muted">任务正在排队或执行中，完成后会自动刷新摘要。</p>
              )}

              {task.summary && workbenches.length > 0 && (
                <section className="task-drawer-section">
                  <h3>沉淀到专业工作台</h3>
                  <div className="task-drawer-wb-row">
                    <select value={saveWbId} onChange={(e) => setSaveWbId(e.target.value)}>
                      <option value="">选择目标工作台…</option>
                      {workbenches.map((wb) => (
                        <option key={wb.id} value={wb.id}>
                          {wb.scenarioIcon} {wb.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="secondary-btn small"
                      disabled={!saveWbId || busy}
                      onClick={() => void saveToWorkbench()}
                    >
                      保存为工作台产物
                    </button>
                  </div>
                </section>
              )}

              {runs.length > 0 && (
                <section className="task-drawer-section">
                  <h3>运行指标与 Trace（{runs.length}）</h3>
                  <div className="task-drawer-runs">
                    {runs.map((run) => (
                      <div key={run.id} className="task-run-card">
                        <div className="task-run-row">
                          <strong>{run.model ?? "默认模型"}</strong>
                          <span>{run.steps} 步</span>
                          <span>{run.inputTokens + run.outputTokens} tokens</span>
                          <span>${run.costUsd.toFixed(4)}</span>
                          <button type="button" className="text-btn" onClick={() => void loadRunTrace(run.id)}>
                            {traceText[run.id] ? "收起 Trace" : "查看 Trace"}
                          </button>
                        </div>
                        {traceText[run.id] && <pre className="trace-pre">{traceText[run.id]}</pre>}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {related.length > 0 && (
                <section className="task-drawer-section">
                  <h3>关联历史结果</h3>
                  <div className="task-drawer-related">
                    {related.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="search-row"
                        onClick={() => onSelectTask(item.id)}
                      >
                        <span className={`thread-status ${item.status}`}>{statusWord(item.status)}</span>
                        <span className="result-main">
                          <span className="result-title">{item.title}</span>
                          {item.summary && <span className="result-sub">{item.summary.slice(0, 90)}</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
