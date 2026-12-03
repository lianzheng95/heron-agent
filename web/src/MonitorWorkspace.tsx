import { useEffect, useMemo, useState } from "react";
import { cancelTask, downloadFile, getRelatedTasks, retryTask, setBookmark, updateMonitor } from "./api";
import { InboxWorkspace } from "./InboxWorkspace";
import { formatVolumePolicy } from "./monitor-config";
import type { MonitorSubTab } from "./Sidebar";
import { appendIntentNote, focusTasks, unreadTasks } from "./thread-model";
import type { ChatSession, Monitor, MonitorOriginType, RelatedTask, Schedule, Session, Source, Task, TaskStatus } from "./types";
import { ChatNote, ProvenanceChips, safeExternalUrl, sessionGroups, statusWord, timeLabel } from "./WorkspaceViews";

const ORIGIN_TYPE_LABEL: Record<MonitorOriginType, string> = {
  chat: "对话创建",
  manual: "手动创建",
  onboarding: "首次引导",
  import: "配置导入",
  clone: "任务克隆",
  template: "模板创建",
};

function durationLabel(fromIso?: string): string {
  if (!fromIso) return "";
  const from = Date.parse(fromIso);
  if (!Number.isFinite(from)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - from) / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分钟`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

/** One monitor = one thread of results; each entry came from its own worker run. */
export function MonitorWorkspace({
  monitor,
  tasks,
  sessions,
  monitors,
  sources,
  chatSessions,
  schedules,
  initialTab = "results",
  highlightEventId,
  seenAt,
  discussed,
  discussedSessions,
  chatNotes,
  onTabChange,
  onOpenChat,
  onOpenMonitor,
  onToggle,
  onOpenSettings,
  onChanged,
  onDiscuss,
}: {
  monitor: Monitor;
  tasks: Task[];
  sessions: Session[];
  monitors: Monitor[];
  sources: Source[];
  chatSessions: ChatSession[];
  schedules: Schedule[];
  initialTab?: MonitorSubTab;
  highlightEventId?: string;
  seenAt?: string;
  discussed: Set<string>;
  discussedSessions: Map<string, string>;
  chatNotes: Map<string, string>;
  onTabChange?: (tab: MonitorSubTab) => void;
  onOpenChat: (id: string) => void;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
  onToggle: () => void;
  onOpenSettings: () => void;
  onChanged: () => void;
  onDiscuss: (task: Task) => void;
}) {
  const sourceEntries = monitor.sourceIds.map((id) => ({
    id,
    name: sources.find((source) => source.id === id)?.name ?? id,
  }));
  const originChat = monitor.originChatSessionId
    ? chatSessions.find((session) => session.id === monitor.originChatSessionId)
    : undefined;
  const results = [...tasks].filter((task) => task.monitorId === monitor.id).reverse();
  const latestResult = results[results.length - 1];
  const nextPollAt = sources
    .filter((source) => monitor.sourceIds.includes(source.id) && source.nextPollAt)
    .map((source) => source.nextPollAt!)
    .sort()[0];
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [tab, setTab] = useState<MonitorSubTab>(initialTab);
  const [focusedEventId, setFocusedEventId] = useState<string | undefined>(highlightEventId);
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (highlightEventId) {
      setFocusedEventId(highlightEventId);
      setTab("inbox");
    }
  }, [highlightEventId]);

  const switchTab = (next: MonitorSubTab) => {
    setTab(next);
    onTabChange?.(next);
  };
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: results.length };
    for (const task of results) counts[task.status] = (counts[task.status] ?? 0) + 1;
    return counts;
  }, [results]);
  // Freeze the "last seen" moment at mount: opening the thread immediately
  // marks it seen, and focus mode should still show what was new on arrival.
  const [baselineSeen] = useState(seenAt);
  const unread = useMemo(() => unreadTasks(results, baselineSeen).length, [results, baselineSeen]);
  const filtered = useMemo(() => {
    const scoped = statusFilter === "all" ? results : results.filter((task) => task.status === statusFilter);
    return focusTasks(scoped, baselineSeen, query, unreadOnly);
  }, [results, baselineSeen, query, unreadOnly, statusFilter]);
  const groups = useMemo(() => sessionGroups(filtered, sessions), [filtered, sessions]);
  const [related, setRelated] = useState<Record<string, RelatedTask[]>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const [actionError, setActionError] = useState("");

  const toggleRelated = async (taskId: string) => {
    if (openId === taskId) {
      setOpenId(null);
      return;
    }
    setOpenId(taskId);
    if (related[taskId]) return;
    try {
      const list = await getRelatedTasks(taskId);
      setRelated((current) => ({ ...current, [taskId]: list }));
    } catch {
      setRelated((current) => ({ ...current, [taskId]: [] }));
    }
  };

  return (
    <section className="workspace-view">
      <header className="view-head">
        <div>
          <h1>{monitor.name}</h1>
        </div>
        <div className="view-actions">
          <button
            className="ghost-btn small"
            onClick={() => {
              void downloadFile(`/api/export?format=md&monitorId=${encodeURIComponent(monitor.id)}`, `${monitor.name}.md`).catch(
                (error: Error) => setDownloadError(error.message),
              );
            }}
          >
            导出 Markdown
          </button>
          <button
            className="ghost-btn small"
            onClick={() => {
              void downloadFile(`/api/export?format=json&monitorId=${encodeURIComponent(monitor.id)}`, `${monitor.name}.json`).catch(
                (error: Error) => setDownloadError(error.message),
              );
            }}
          >
            JSON
          </button>
          <button className="ghost-btn small" onClick={onToggle}>{monitor.enabled ? "暂停" : "继续"}</button>
          <button className="ghost-btn small" onClick={onOpenSettings}>设置</button>
        </div>
      </header>
      {downloadError && <div className="banner error">导出失败：{downloadError}</div>}
      {actionError && <div className="banner error">操作失败：{actionError}</div>}

      <section className="task-overview">
        <div className="task-overview-row">
          <span>状态</span>
          <p>{monitor.enabled ? "运行中" : "已暂停"}</p>
        </div>
        <div className="task-overview-row">
          <span>来源</span>
          <p>{sourceEntries.map((entry) => entry.name).join("、") || "（没有来源）"}</p>
        </div>
        <div className="task-overview-row">
          <span>节奏</span>
          <p>
            {formatVolumePolicy(monitor.volume)}
            {monitor.maxSummaryChars ? ` · 每条 ≤${monitor.maxSummaryChars} 字` : ""}
          </p>
        </div>
        <div className="task-overview-row">
          <span>进度</span>
          <p>
            {new Date(monitor.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 开始
            · 已运行 {durationLabel(monitor.createdAt)}
            {latestResult
              ? ` · 上次处理 ${new Date(latestResult.finishedAt ?? latestResult.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
              : " · 还没有处理过内容"}
            {nextPollAt ? ` · 下次检查 ${new Date(nextPollAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : ""}
          </p>
        </div>
        <div className="task-overview-row">
          <span>来源链路</span>
          <div className="provenance-bar">
            <span className="prov-chip prov-trigger">
              {monitor.originType ? ORIGIN_TYPE_LABEL[monitor.originType] : "手动创建"}
            </span>
            {monitor.originChatSessionId && (
              <button
                type="button"
                className="prov-chip prov-chat"
                onClick={() => onOpenChat(monitor.originChatSessionId!)}
                title="跳回创建该任务的对话"
              >
                来自对话：{originChat?.title ?? "原对话"} ↗
              </button>
            )}
            {sourceEntries.map((entry) => (
              <span key={entry.id} className="prov-chip prov-source">来源：{entry.name}</span>
            ))}
          </div>
        </div>
        <div className="task-overview-row task-overview-intent">
          <span>判断标准</span>
          <p>{monitor.intent}</p>
        </div>
      </section>

      <div className="task-tabs" role="tablist">
        <button className={tab === "results" ? "active" : ""} onClick={() => switchTab("results")}>
          处理结果
        </button>
        <button className={tab === "inbox" ? "active" : ""} onClick={() => switchTab("inbox")}>
          收件箱
        </button>
      </div>

      <div className={`thread-toolbar ${tab === "inbox" ? "is-hidden" : ""}`}>
        <input
          className="thread-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索标题、摘要或跳过原因…"
          aria-label="搜索这个关注任务的结果"
        />
        <span className="view-muted">{filtered.length} 条</span>
      </div>

      <div className={`result-status-bar ${tab === "inbox" ? "is-hidden" : ""}`} role="group" aria-label="按状态筛选">
        <button className={`filter-chip ${unreadOnly ? "active" : ""}`} onClick={() => setUnreadOnly((value) => !value)}>
          未读结果
          <span>{unread}</span>
        </button>
        {([
          ["all", "全部"],
          ["done", "完成"],
          ["cancelled", "跳过"],
          ["failed", "失败"],
          ["queued", "排队"],
          ["running", "处理中"],
        ] as Array<[TaskStatus | "all", string]>).map(([value, label]) => (
          <button
            key={value}
            className={`filter-chip ${statusFilter === value ? "active" : ""}`}
            onClick={() => setStatusFilter(value)}
          >
            {label}
            <span>{statusCounts[value] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className={`thread ${tab === "inbox" ? "is-hidden" : ""}`}>
        {results.length === 0 && (
          <div className="thread-empty">
            <p>还没有结果。</p>
            <p className="view-muted">有新内容时会按批次处理，一批几条、大概花多少钱，都能在设置里看到。</p>
          </div>
        )}
        {results.length > 0 && filtered.length === 0 && (
          <div className="thread-empty">
            {unreadOnly && statusFilter === "all" && !query.trim() ? (
              <>
                <p>没有未读结果，{results.length} 条都已看过。</p>
                <button className="text-btn" onClick={() => setUnreadOnly(false)}>显示全部</button>
              </>
            ) : query.trim() ? (
              <>
                <p>没有匹配「{query.trim()}」的结果。</p>
                <button
                  className="text-btn"
                  onClick={() => {
                    setQuery("");
                    setUnreadOnly(false);
                    setStatusFilter("all");
                  }}
                >
                  清除搜索与筛选
                </button>
              </>
            ) : (
              <>
                <p>当前筛选下没有结果。</p>
                <button
                  className="text-btn"
                  onClick={() => {
                    setUnreadOnly(false);
                    setStatusFilter("all");
                    setQuery("");
                  }}
                >
                  重置筛选
                </button>
              </>
            )}
          </div>
        )}
        {groups.map((group) => (
          <section key={group.key} className="session-group">
            <header className="session-head">
              <span className="session-title">{group.label}</span>
              <span className="session-meta">{group.meta}</span>
            </header>
            {group.tasks.map((task) => (
              <article key={task.id} className={`thread-item thread-${task.status}`}>
                <div className="thread-meta">
                  <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
                  <span>{timeLabel(task.finishedAt ?? task.createdAt)}</span>
                  <ProvenanceChips
                    item={task}
                    monitors={monitors}
                    chatSessions={chatSessions}
                    schedules={schedules}
                    discussed={discussed}
                    discussedSessions={discussedSessions}
                    hideMonitor
                    onOpenMonitor={onOpenMonitor}
                    onOpenChat={onOpenChat}
                    onOpenInbox={(_monId, evtId) => {
                      setFocusedEventId(evtId);
                      switchTab("inbox");
                    }}
                  />
                </div>

                <section className="thread-block">
                  <h4>任务内容</h4>
                  <h3>{task.title}</h3>
                  <p>
                    {task.sourceName}
                    {safeExternalUrl(task.url) && (
                      <>
                        {" · "}
                        <a href={safeExternalUrl(task.url)} target="_blank" rel="noreferrer noopener">
                          原文
                        </a>
                      </>
                    )}
                  </p>
                </section>

                <section className="thread-block">
                  <h4>执行状态</h4>
                  <p>
                    {statusWord(task.status)}，{timeLabel(task.finishedAt ?? task.createdAt)}
                  </p>
                </section>

                <section className="thread-block">
                  <h4>详情</h4>
                  {task.summary && <p>{task.summary}</p>}
                  {task.cancelReason && <p className="view-muted">没有采用这条：{task.cancelReason}</p>}
                  {task.error && <p className="view-error">这次没有完成：{task.error}</p>}
                  {!task.summary && !task.cancelReason && !task.error && <p className="view-muted">没有更多内容。</p>}
                  {chatNotes.get(task.id) && (
                    <ChatNote
                      note={chatNotes.get(task.id)!}
                      onPromote={async () => {
                        await updateMonitor(monitor.id, { intent: appendIntentNote(monitor.intent, chatNotes.get(task.id)!) });
                        onChanged();
                      }}
                    />
                  )}
                </section>
                <div className="thread-actions">
                  <button className="text-btn" onClick={() => onDiscuss(task)}>问 Agent</button>
                  {["queued", "running"].includes(task.status) && (
                    <button
                      className="text-btn"
                      onClick={async () => {
                        setActionError("");
                        try {
                          await cancelTask(task.id);
                          onChanged();
                        } catch (error) {
                          setActionError(error instanceof Error ? error.message : String(error));
                        }
                      }}
                    >
                      取消
                    </button>
                  )}
                  {["failed", "cancelled"].includes(task.status) && (
                    <button
                      className="text-btn"
                      onClick={async () => {
                        setActionError("");
                        try {
                          await retryTask(task.id);
                          onChanged();
                        } catch (error) {
                          setActionError(error instanceof Error ? error.message : String(error));
                        }
                      }}
                    >
                      重试
                    </button>
                  )}
                  <button
                    className={`text-btn ${task.bookmarked ? "is-active" : ""}`}
                    onClick={async () => {
                      try {
                        await setBookmark(task.id, !task.bookmarked);
                        onChanged();
                      } catch {
                        // next poll will reconcile
                      }
                    }}
                  >
                    {task.bookmarked ? "★ 已收藏" : "☆ 收藏"}
                  </button>
                  <button className="text-btn" onClick={() => void toggleRelated(task.id)}>
                    {openId === task.id ? "收起相关历史" : "相关历史"}
                  </button>
                </div>
                {openId === task.id && (
                  <div className="thread-related">
                    {!related[task.id] && <p className="view-muted">正在查找…</p>}
                    {related[task.id]?.length === 0 && (
                      <p className="view-muted">没有找到相关的历史结果。相关的判断维度：同一篇内容、相似标题。</p>
                    )}
                    {related[task.id]?.map((item) => (
                      <div key={item.id} className="related-item">
                        <span className={`thread-status ${item.status}`}>{item.reason === "same_item" ? "同一内容" : "同主题"}</span>
                        <div>
                          <div className="related-title">{item.title}</div>
                          {item.summary && <div className="related-summary">{item.summary}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </section>
        ))}
      </div>

      {tab === "inbox" && (
        <InboxWorkspace
          monitors={monitors}
          sources={sources}
          monitorId={monitor.id}
          initialEventId={focusedEventId}
          embedded
          onOpenMonitor={onOpenMonitor}
          onChanged={onChanged}
        />
      )}
    </section>
  );
}
