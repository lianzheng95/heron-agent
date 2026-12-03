import { useEffect, useMemo, useState } from "react";
import { cancelTask, downloadFile, getDigest, getEvents, getRelatedTasks, getWeeklyReport, reorderBookmarks, retryTask, routeEvents, setBookmark, updateMonitor } from "./api";
import { Markdown } from "./Markdown";
import { formatVolumePolicy } from "./monitor-config";
import { appendIntentNote, clusterTasks, filterTasks, focusTasks, savedClusters, savedTasks, sortSaved, unreadTasks } from "./thread-model";
import type { SavedSort } from "./thread-model";
import type { ChatSession, Digest, EventRecord, Monitor, MonitorOriginType, RelatedTask, Schedule, SearchResults, Session, Source, Task, TaskStatus, TaskTriggerKind, WeeklyReport } from "./types";
import type { BriefingPeriod, MonitorSubTab } from "./Sidebar";

const ORIGIN_TYPE_LABEL: Record<MonitorOriginType, string> = {
  chat: "对话创建",
  manual: "手动创建",
  onboarding: "首次引导",
  import: "配置导入",
  clone: "任务克隆",
  template: "模板创建",
};

const TRIGGER_KIND_LABEL: Record<TaskTriggerKind, string> = {
  monitor: "常驻监控",
  inbox_route: "收件箱分派",
  chat_oneoff: "对话派发",
  schedule: "定时计划",
  manual: "手动任务",
};

export interface ProvenanceTarget {
  id: string;
  monitorId?: string;
  monitorName?: string;
  sourceName?: string;
  triggerKind?: TaskTriggerKind;
  originChatSessionId?: string;
  scheduleId?: string;
  eventId?: string;
  provenanceTags?: string[];
}

/** Unified clickable provenance chips shown across results, briefings, saved items, and search. */
export function ProvenanceChips({
  item,
  monitors,
  chatSessions,
  schedules,
  discussed,
  discussedSessions,
  hideMonitor = false,
  onOpenMonitor,
  onOpenChat,
  onOpenInbox,
}: {
  item: ProvenanceTarget;
  monitors: Monitor[];
  chatSessions: ChatSession[];
  schedules?: Schedule[];
  discussed?: Set<string>;
  discussedSessions?: Map<string, string>;
  hideMonitor?: boolean;
  onOpenMonitor?: (id: string, tab?: MonitorSubTab) => void;
  onOpenChat?: (id: string) => void;
  onOpenInbox?: (monitorId?: string, eventId?: string) => void;
}) {
  const monitor = item.monitorId ? monitors.find((candidate) => candidate.id === item.monitorId) : undefined;
  const monitorLabel = item.monitorName ?? monitor?.name;
  const effectiveChatId = item.originChatSessionId ?? monitor?.originChatSessionId;
  const originChat = effectiveChatId ? chatSessions.find((session) => session.id === effectiveChatId) : undefined;
  const schedule = item.scheduleId ? schedules?.find((candidate) => candidate.id === item.scheduleId) : undefined;
  const discussedSessionId = discussedSessions?.get(item.id);
  const isDiscussed = Boolean(discussedSessionId || discussed?.has(item.id));
  const triggerLabel = item.triggerKind ? TRIGGER_KIND_LABEL[item.triggerKind] : undefined;

  return (
    <span className="provenance-bar" aria-label="来源标签">
      {!hideMonitor && item.monitorId && (
        <button
          type="button"
          className="prov-chip prov-monitor"
          title={`打开任务「${monitorLabel ?? item.monitorId}」`}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMonitor?.(item.monitorId!, "results");
          }}
        >
          任务：{monitorLabel ?? item.monitorId}
        </button>
      )}
      {!item.monitorId && (item.scheduleId || item.triggerKind === "schedule") && (
        <span
          className="prov-chip prov-schedule"
          title={schedule ? `${schedule.timeOfDay} (${schedule.frequency}) · ${schedule.instruction}` : "定时计划触发"}
        >
          计划{schedule ? `：${schedule.timeOfDay}` : ""}
        </span>
      )}
      {!item.monitorId && !item.scheduleId && triggerLabel && (
        <span className="prov-chip prov-trigger">{triggerLabel}</span>
      )}
      {effectiveChatId && (
        <button
          type="button"
          className="prov-chip prov-chat"
          title={`回溯上游对话：${originChat?.title ?? effectiveChatId}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpenChat?.(effectiveChatId);
          }}
        >
          对话：{originChat?.title ?? "原对话"}
        </button>
      )}
      {item.eventId && onOpenInbox && (
        <button
          type="button"
          className="prov-chip prov-inbox"
          title="查看上游收件箱条目"
          onClick={(event) => {
            event.stopPropagation();
            onOpenInbox(item.monitorId, item.eventId);
          }}
        >
          {item.triggerKind === "inbox_route" ? "收件箱分派" : "收件箱原文"}
        </button>
      )}
      {item.sourceName && <span className="prov-chip prov-source">来源：{item.sourceName}</span>}
      {isDiscussed &&
        (discussedSessionId && onOpenChat ? (
          <button
            type="button"
            className="prov-chip prov-discussed"
            title="跳回讨论过这条结果的对话"
            onClick={(event) => {
              event.stopPropagation();
              onOpenChat(discussedSessionId);
            }}
          >
            已讨论 ↗
          </button>
        ) : (
          <span className="prov-chip prov-discussed">已讨论</span>
        ))}
    </span>
  );
}


function safeExternalUrl(raw?: string): string | undefined {
  const clean = raw?.trim() ?? "";
  return /^https?:\/\//i.test(clean) ? clean : undefined;
}

function sessionLabel(session: Session, monitorName: string, stamp: string): string {
  return `${stamp} · ${session.title || monitorName}`;
}

/** Group tasks by the batch they were picked in (newest batch first). */
function sessionGroups(
  tasks: Task[],
  sessions: Session[],
): Array<{ key: string; session?: Session; tasks: Task[]; label: string; meta: string }> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const order: string[] = [];
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const key =
      task.sessionId && byId.has(task.sessionId)
        ? task.sessionId
        : !task.monitorId
          ? task.scheduleId || task.triggerKind === "schedule"
            ? "__schedule"
            : "__oneoff"
          : "__loose";
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(task);
  }
  return order.map((key) => {
    const session = byId.get(key);
    const list = groups.get(key)!;
    const stamp = new Date(session?.createdAt ?? list[0]?.createdAt ?? Date.now()).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const done = list.filter((task) => task.status === "done").length;
    const cancelled = list.filter((task) => task.status === "cancelled").length;
    const cost = session?.costUsd ?? 0;
    const fallbackLabel =
      key === "__schedule" ? "定时计划产出" : key === "__oneoff" ? "对话与手动任务" : "更早的结果";
    return {
      key,
      session,
      tasks: list,
      label: session ? sessionLabel(session, session.title, stamp) : fallbackLabel,
      meta: [
        `${list.length} 条`,
        done ? `${done} 完成` : "",
        cancelled ? `${cancelled} 跳过` : "",
        cost > 0 ? `${cost.toFixed(3)}` : "",
        session?.status === "running" ? "进行中" : "",
      ]
        .filter(Boolean)
        .join(" · "),
    };
  });
}

function stampOf(task: Task): number {
  const parsed = Date.parse(task.finishedAt ?? task.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** One-line chat conclusion plus a one-click "write back to criteria" action. */
function ChatNote({ note, onPromote }: { note: string; onPromote: () => Promise<void> }) {
  const [state, setState] = useState<"idle" | "saving" | "done">("idle");
  return (
    <span className="chat-note">
      对话结论：{note}
      <button
        className="text-btn note-promote"
        disabled={state !== "idle"}
        title="把这句话追加到该关注任务的判断标准，之后运行会带上"
        onClick={async (event) => {
          event.stopPropagation();
          event.preventDefault();
          setState("saving");
          try {
            await onPromote();
            setState("done");
          } catch {
            setState("idle");
          }
        }}
      >
        {state === "done" ? "已写回判断标准" : state === "saving" ? "写入中…" : "写回判断标准"}
      </button>
    </span>
  );
}

/** One search box over stored results and the inbox. */
export function SearchWorkspace({
  results,
  monitors,
  chatSessions,
  schedules,
  loading,
  onOpenMonitor,
  onOpenInbox,
  onOpenChat,
  onOpenResults,
}: {
  results: SearchResults;
  monitors: Monitor[];
  chatSessions: ChatSession[];
  schedules: Schedule[];
  loading: boolean;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
  onOpenInbox: (monitorId?: string, eventId?: string) => void;
  onOpenChat: (id: string) => void;
  onOpenResults: (status?: TaskStatus | "all", monitorFilter?: string) => void;
}) {
  return (
    <section className="workspace-view search-view">
      <header className="view-head">
        <div>
          <h1>搜索</h1>
          <p className="view-sub">
            {results.query ? `“${results.query}” 的对话、结果和收件箱` : "在顶部搜索框输入关键词，同时搜索对话、结果和收件箱。"}
          </p>
        </div>
      </header>

      {loading && <p className="view-muted">搜索中…</p>}
      {!loading && results.query && results.messages.length === 0 && results.tasks.length === 0 && results.events.length === 0 && (
        <div className="thread-empty">
          <p>没有匹配的内容。</p>
          <p className="view-muted">换个关键词试试，或直接在关注任务里搜索。</p>
        </div>
      )}

      {results.messages.length > 0 && (
        <section className="search-section">
          <h2>对话<span>{results.messages.length}</span></h2>
          {results.messages.map((message) => (
            <button key={message.id} className="search-row" onClick={() => onOpenChat(message.sessionId)}>
              <span className="search-kind">{message.role === "user" ? "你" : "Heron"}</span>
              <span className="result-main">
                <span className="result-title">{message.sessionTitle}</span>
                <span className="result-sub">{message.text.replace(/\s+/g, " ").slice(0, 120)}</span>
              </span>
            </button>
          ))}
        </section>
      )}

      {results.tasks.length > 0 && (
        <section className="search-section">
          <h2>结果<span>{results.tasks.length}</span></h2>
          {results.tasks.map((task) => (
            <div
              key={task.id}
              className="search-row"
              role="button"
              tabIndex={0}
              onClick={() => {
                if (task.monitorId) onOpenMonitor(task.monitorId, "results");
                else if (task.originChatSessionId) onOpenChat(task.originChatSessionId);
                else onOpenResults("all", "__standalone__");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  if (task.monitorId) onOpenMonitor(task.monitorId, "results");
                  else if (task.originChatSessionId) onOpenChat(task.originChatSessionId);
                  else onOpenResults("all", "__standalone__");
                }
              }}
            >
              <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
              <span className="result-main">
                <span className="result-title">{task.title}</span>
                <span className="result-sub">
                  <ProvenanceChips
                    item={task}
                    monitors={monitors}
                    chatSessions={chatSessions}
                    schedules={schedules}
                    onOpenMonitor={onOpenMonitor}
                    onOpenChat={onOpenChat}
                    onOpenInbox={onOpenInbox}
                  />
                  <span>{timeLabel(task.finishedAt ?? task.createdAt)}</span>
                </span>
              </span>
            </div>
          ))}
        </section>
      )}

      {results.events.length > 0 && (
        <section className="search-section">
          <h2>收件箱<span>{results.events.length}</span></h2>
          {results.events.map((event) => (
            <button key={event.id} className="search-row" onClick={() => onOpenInbox(undefined, event.id)}>
              <span className={`thread-status ${event.status}`}>{event.status === "new" ? "待处理" : event.status === "routed" ? "已分派" : "未匹配"}</span>
              <span className="result-main">
                <span className="result-title">{event.title}</span>
                <span className="result-sub">收件箱 · {timeLabel(event.receivedAt)}</span>
              </span>
            </button>
          ))}
        </section>
      )}
    </section>
  );
}

/** Saved view: everything the user starred, in one place. */
export function SavedWorkspace({
  tasks,
  monitors,
  chatSessions,
  schedules,
  discussed,
  discussedSessions,
  chatNotes,
  onOpenMonitor,
  onOpenChat,
  onOpenInbox,
  onChanged,
  onDiscuss,
}: {
  tasks: Task[];
  monitors: Monitor[];
  chatSessions: ChatSession[];
  schedules: Schedule[];
  discussed: Set<string>;
  discussedSessions: Map<string, string>;
  chatNotes: Map<string, string>;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
  onOpenChat: (id: string) => void;
  onOpenInbox: (monitorId?: string, eventId?: string) => void;
  onChanged: () => void;
  onDiscuss: (task: Task) => void;
}) {
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SavedSort>(() => {
    const stored = localStorage.getItem("alwayson:saved:sort");
    return stored === "recent" || stored === "oldest" || stored === "monitor" ? stored : "manual";
  });
  const saved = useMemo(() => savedTasks(tasks), [tasks]);
  const visible = useMemo(() => sortSaved(filterTasks(saved, query), sortMode), [saved, query, sortMode]);
  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "独立任务";

  const changeSort = (mode: SavedSort) => {
    setSortMode(mode);
    localStorage.setItem("alwayson:saved:sort", mode);
  };

  const move = async (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= visible.length) return;
    const ids = visible.map((task) => task.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      await reorderBookmarks(ids);
      onChanged();
    } catch {
      // next poll reconciles
    }
  };

  const unsave = async (task: Task) => {
    try {
      await setBookmark(task.id, false);
      onChanged();
    } catch {
      // next poll reconciles
    }
  };

  const [clustered, setClustered] = useState(false);
  const clusters = useMemo(() => savedClusters(visible), [visible]);

  const openSavedRow = (task: Task) => {
    if (task.monitorId) onOpenMonitor(task.monitorId, "results");
    else if (task.originChatSessionId) onOpenChat(task.originChatSessionId);
    else onDiscuss(task);
  };

  const renderRow = (task: Task, index: number, showMove: boolean) => (
    <div
      key={task.id}
      className={`result-row saved-row ${showMove ? "with-move" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => openSavedRow(task)}
      onKeyDown={(event) => {
        if (event.key === "Enter") openSavedRow(task);
      }}
    >
      <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
      <span className="result-main">
        <span className="result-title">{task.title}</span>
        <span className="result-sub">
          <ProvenanceChips
            item={task}
            monitors={monitors}
            chatSessions={chatSessions}
            schedules={schedules}
            discussed={discussed}
            discussedSessions={discussedSessions}
            onOpenMonitor={onOpenMonitor}
            onOpenChat={onOpenChat}
            onOpenInbox={onOpenInbox}
          />
          <span>{timeLabel(task.finishedAt ?? task.createdAt)}</span>
        </span>
        {task.summary && <span className="result-summary">{task.summary.slice(0, 140)}</span>}
        {chatNotes.get(task.id) && (
          <ChatNote
            note={chatNotes.get(task.id)!}
            onPromote={async () => {
              const monitor = monitors.find((item) => item.id === task.monitorId);
              if (!monitor) throw new Error("no monitor");
              await updateMonitor(monitor.id, { intent: appendIntentNote(monitor.intent, chatNotes.get(task.id)!) });
              onChanged();
            }}
          />
        )}
      </span>
      {showMove && (
        <span className="saved-move">
          <button
            className="bookmark-btn"
            aria-label="上移"
            title="上移"
            disabled={index === 0}
            onClick={(event) => {
              event.stopPropagation();
              void move(index, -1);
            }}
          >
            ↑
          </button>
          <button
            className="bookmark-btn"
            aria-label="下移"
            title="下移"
            disabled={index === visible.length - 1}
            onClick={(event) => {
              event.stopPropagation();
              void move(index, 1);
            }}
          >
            ↓
          </button>
        </span>
      )}
      <button
        className="text-btn ask-btn"
        onClick={(event) => {
          event.stopPropagation();
          onDiscuss(task);
        }}
      >
        问 Agent
      </button>
      <button
        className="bookmark-btn on"
        title="取消收藏"
        aria-label="取消收藏"
        onClick={(event) => {
          event.stopPropagation();
          void unsave(task);
        }}
      >
        ★
      </button>
    </div>
  );

  return (
    <section className="workspace-view saved-view">
      <header className="view-head">
        <div>
          <h1>收藏夹</h1>
          <p className="view-sub">你标了 ☆ 的高价值结果都在这里，点击任意来源标签可直接回溯上游任务或对话。</p>
        </div>
        <div className="view-actions">
          <button
            type="button"
            className="ghost-btn small"
            onClick={() => {
              void downloadFile("/api/export?format=md&bookmarked=1", "heron-bookmarks.md").catch((err) =>
                window.alert(`导出失败：${err instanceof Error ? err.message : String(err)}`),
              );
            }}
          >
            导出 Markdown
          </button>
          <button
            type="button"
            className="ghost-btn small"
            onClick={() => {
              void downloadFile("/api/export?format=json&bookmarked=1", "heron-bookmarks.json").catch((err) =>
                window.alert(`导出失败：${err instanceof Error ? err.message : String(err)}`),
              );
            }}
          >
            JSON
          </button>
        </div>
      </header>

      <div className="thread-toolbar">
        <input
          className="thread-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索收藏的标题或摘要…"
          aria-label="搜索收藏"
        />
        <select value={sortMode} onChange={(event) => changeSort(event.target.value as SavedSort)} aria-label="收藏排序">
          <option value="manual">手动排序</option>
          <option value="recent">最近收藏</option>
          <option value="oldest">最早收藏</option>
          <option value="monitor">按关注任务</option>
        </select>
        <button
          className={`ghost-btn small ${clustered ? "is-active" : ""}`}
          onClick={() => setClustered((value) => !value)}
        >
          {clustered ? "按列表" : "按主题合并"}
        </button>
        <span className="view-muted">{visible.length} 条</span>
      </div>

      {saved.length === 0 && (
        <div className="thread-empty">
          <p>还没有收藏。</p>
          <p className="view-muted">在任务的处理结果或简报里点 ☆，收藏的结果会出现在这里。</p>
        </div>
      )}
      {saved.length > 0 && visible.length === 0 && (
        <div className="thread-empty">
          <p>没有匹配「{query}」的收藏。</p>
          <button className="text-btn" onClick={() => setQuery("")}>清除搜索</button>
        </div>
      )}

      {!clustered && (
        <div className="saved-list">
          {visible.map((task, index) => renderRow(task, index, sortMode === "manual"))}
        </div>
      )}

      {clustered && (
        <div className="saved-list">
          {clusters.map((cluster) => (
            <section key={cluster.id} className="cluster">
              <header className="cluster-head">
                <span className="cluster-title">{cluster.title}</span>
                <span className="cluster-tags">
                  {cluster.monitors.map((id) => (
                    <span key={id} className="cluster-tag">{monitorName(id)}</span>
                  ))}
                  <span className="view-muted">{cluster.items.length} 条</span>
                </span>
              </header>
              {cluster.items.map((task) => renderRow(task, visible.indexOf(task), false))}
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

/** Merged view across monitors: one list, optionally merged by topic. */
export function ResultsWorkspace({
  tasks,
  sessions,
  monitors,
  schedules,
  chatSessions,
  status,
  initialMonitorFilter = "all",
  onStatusChange,
  discussed,
  discussedSessions,
  chatNotes,
  onOpenMonitor,
  onOpenChat,
  onOpenInbox,
  onChanged,
  onDiscuss,
}: {
  tasks: Task[];
  sessions: Session[];
  monitors: Monitor[];
  schedules: Schedule[];
  chatSessions: ChatSession[];
  status: TaskStatus | "all";
  initialMonitorFilter?: string;
  onStatusChange: (status: TaskStatus | "all") => void;
  discussed: Set<string>;
  discussedSessions: Map<string, string>;
  chatNotes: Map<string, string>;
  onOpenMonitor: (id: string, tab?: MonitorSubTab) => void;
  onOpenChat: (id: string) => void;
  onOpenInbox: (monitorId?: string, eventId?: string) => void;
  onChanged: () => void;
  onDiscuss: (task: Task) => void;
}) {
  const [query, setQuery] = useState("");
  const [monitorFilter, setMonitorFilter] = useState(initialMonitorFilter);
  const [clustered, setClustered] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [actionError, setActionError] = useState("");

  useEffect(() => {
    setMonitorFilter(initialMonitorFilter);
  }, [initialMonitorFilter]);

  const toggleBookmark = async (task: Task) => {
    setActionError("");
    try {
      await setBookmark(task.id, !task.bookmarked);
      onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };
  const cancel = async (task: Task) => {
    setActionError("");
    try {
      await cancelTask(task.id);
      onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };
  const retry = async (task: Task) => {
    setActionError("");
    try {
      await retryTask(task.id);
      onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };
  const bookmarkedCount = tasks.filter((task) => task.bookmarked).length;
  const counts = useMemo(() => {
    const base: Record<string, number> = { all: tasks.length };
    for (const task of tasks) base[task.status] = (base[task.status] ?? 0) + 1;
    return base;
  }, [tasks]);

  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "独立任务";
  const sorted = useMemo(
    () => [...tasks].sort((left, right) => stampOf(right) - stampOf(left)),
    [tasks],
  );
  const visible = useMemo(() => {
    const scoped =
      monitorFilter === "all"
        ? sorted
        : monitorFilter === "__standalone__"
          ? sorted.filter((task) => !task.monitorId)
          : sorted.filter((task) => task.monitorId === monitorFilter);
    const flagged = bookmarkedOnly ? scoped.filter((task) => task.bookmarked) : scoped;
    const byStatus = status === "all" ? flagged : flagged.filter((task) => task.status === status);
    return filterTasks(byStatus, query);
  }, [sorted, monitorFilter, query, bookmarkedOnly, status]);
  const clusters = useMemo(() => clusterTasks(visible), [visible]);
  const groups = useMemo(() => sessionGroups(visible, sessions), [visible, sessions]);

  const openTaskRow = (task: Task) => {
    if (task.monitorId) onOpenMonitor(task.monitorId, "results");
    else if (task.originChatSessionId) onOpenChat(task.originChatSessionId);
    else onDiscuss(task);
  };

  const renderItem = (task: Task) => (
    <div
      key={task.id}
      className="result-row"
      role="button"
      tabIndex={0}
      onClick={() => openTaskRow(task)}
      onKeyDown={(event) => {
        if (event.key === "Enter") openTaskRow(task);
      }}
    >
      <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
      <span className="result-main">
        <span className="result-title">{task.title}</span>
        <span className="result-sub">
          <ProvenanceChips
            item={task}
            monitors={monitors}
            chatSessions={chatSessions}
            schedules={schedules}
            discussed={discussed}
            discussedSessions={discussedSessions}
            onOpenMonitor={onOpenMonitor}
            onOpenChat={onOpenChat}
            onOpenInbox={onOpenInbox}
          />
          <span>{timeLabel(task.finishedAt ?? task.createdAt)}</span>
        </span>
        {task.summary && <span className="result-summary">{task.summary.slice(0, 140)}</span>}
        {chatNotes.get(task.id) && (
          <ChatNote
            note={chatNotes.get(task.id)!}
            onPromote={async () => {
              const monitor = monitors.find((item) => item.id === task.monitorId);
              if (!monitor) throw new Error("no monitor");
              await updateMonitor(monitor.id, { intent: appendIntentNote(monitor.intent, chatNotes.get(task.id)!) });
              onChanged();
            }}
          />
        )}
      </span>
      <span className="result-actions">
        <button
          className="text-btn ask-btn"
          onClick={(event) => {
            event.stopPropagation();
            onDiscuss(task);
          }}
          title="在对话里讨论这条结果"
        >
          问 Agent
        </button>
        {["queued", "running"].includes(task.status) && (
          <button
            className="text-btn"
            onClick={(event) => {
              event.stopPropagation();
              void cancel(task);
            }}
          >
            取消
          </button>
        )}
        {["failed", "cancelled"].includes(task.status) && (
          <button
            className="text-btn"
            onClick={(event) => {
              event.stopPropagation();
              void retry(task);
            }}
          >
            重试
          </button>
        )}
      </span>
      <button
        className={`bookmark-btn ${task.bookmarked ? "on" : ""}`}
        aria-label={task.bookmarked ? "取消收藏" : "收藏"}
        title={task.bookmarked ? "取消收藏" : "收藏"}
        onClick={(event) => {
          event.stopPropagation();
          void toggleBookmark(task);
        }}
      >
        {task.bookmarked ? "★" : "☆"}
      </button>
    </div>
  );

  return (
    <section className="workspace-view results-view">
      <header className="view-head">
        <div>
          <h1>{monitorFilter === "__standalone__" ? "定时与一次性任务" : "全部结果"}</h1>
          <p className="view-sub">
            {monitorFilter === "__standalone__"
              ? "对话直接派发的一次性任务与定时计划产出；每条都保留上游对话与计划来源标签。"
              : "跨任务汇总视图：可点击任意来源标签回溯到上游任务、收件箱或对话。"}
          </p>
        </div>
      </header>

      {monitorFilter === "__standalone__" && schedules.length > 0 && (
        <section className="schedule-strip" aria-label="已配置的定时计划">
          <div className="schedule-strip-head">定时计划（{schedules.length}）</div>
          <div className="schedule-strip-list">
            {schedules.map((schedule) => {
              const originChat = schedule.originChatSessionId
                ? chatSessions.find((session) => session.id === schedule.originChatSessionId)
                : undefined;
              return (
                <div key={schedule.id} className="schedule-strip-item">
                  <span className={`thread-status ${schedule.enabled ? "done" : "cancelled"}`}>
                    {schedule.enabled ? "启用" : "已暂停"}
                  </span>
                  <span className="schedule-strip-main">
                    <strong>{schedule.instruction}</strong>
                    <span className="view-muted">
                      {schedule.timeOfDay} · {schedule.frequency} · 下次 {timeLabel(schedule.nextAt)}
                    </span>
                  </span>
                  {schedule.originChatSessionId && (
                    <button
                      type="button"
                      className="prov-chip prov-chat"
                      onClick={() => onOpenChat(schedule.originChatSessionId!)}
                    >
                      对话：{originChat?.title ?? "原对话"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="thread-toolbar">
        <input
          className="thread-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索标题或摘要…"
          aria-label="搜索所有结果"
        />
        <select value={monitorFilter} onChange={(event) => setMonitorFilter(event.target.value)} aria-label="按关注任务筛选">
          <option value="all">全部任务</option>
          <option value="__standalone__">定时与一次性任务</option>
          {monitors.map((monitor) => (
            <option key={monitor.id} value={monitor.id}>{monitor.name}</option>
          ))}
        </select>
        <button
          className={`ghost-btn small ${clustered ? "is-active" : ""}`}
          onClick={() => setClustered((value) => !value)}
        >
          {clustered ? "按批次" : "按主题合并"}
        </button>
        <button
          className={`ghost-btn small ${bookmarkedOnly ? "is-active" : ""}`}
          onClick={() => setBookmarkedOnly((value) => !value)}
          title={bookmarkedOnly ? "显示全部结果" : "只看收藏的结果"}
        >
          只看收藏{bookmarkedCount > 0 ? `（${bookmarkedCount}）` : ""}
        </button>
        <span className="view-muted">{visible.length} 条</span>
      </div>

      <div className="result-status-bar" role="group" aria-label="按状态筛选全部结果">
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
            className={`filter-chip ${status === value ? "active" : ""}`}
            onClick={() => onStatusChange(value)}
          >
            {label}
            <span>{counts[value] ?? 0}</span>
          </button>
        ))}
      </div>

      {actionError && <div className="banner error">操作失败：{actionError}</div>}

      {visible.length === 0 && (
        <div className="thread-empty">
          <p>{tasks.length === 0 ? "还没有结果。" : "没有匹配的结果。"}</p>
          <p className="view-muted">结果来自所有关注任务；换个筛选或搜索词试试。</p>
          {tasks.length > 0 && (status !== "all" || monitorFilter !== "all" || bookmarkedOnly || query.trim()) && (
            <button
              className="text-btn"
              onClick={() => {
                onStatusChange("all");
                setMonitorFilter("all");
                setBookmarkedOnly(false);
                setQuery("");
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      )}

      {visible.length > 0 && clustered && (
        <div className="results-clusters">
          {clusters.map((cluster) => (
            <section key={cluster.id} className="cluster">
              <header className="cluster-head">
                <span className="cluster-title">{cluster.title}</span>
                <span className="cluster-tags">
                  {cluster.monitors.map((id) => <span key={id} className="cluster-tag">{monitorName(id)}</span>)}
                  <span className="view-muted">{cluster.items.length} 条</span>
                </span>
              </header>
              {cluster.items.map(renderItem)}
            </section>
          ))}
        </div>
      )}

      {visible.length > 0 && !clustered && (
        <div className="results-list">
          {groups.map((group) => (
            <section key={group.key} className="session-group">
              <header className="session-head">
                <span className="session-title">{group.label}</span>
                <span className="session-meta">{group.meta}</span>
              </header>
              {group.tasks.map(renderItem)}
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

function timeLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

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

function statusWord(status: Task["status"]): string {
  return { queued: "排队中", running: "处理中", waiting_user: "等待你", done: "已完成", cancelled: "已跳过", failed: "失败" }[status] ?? status;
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
  const names = monitor.sourceIds.map((id) => sources.find((source) => source.id === id)?.name ?? id);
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
          <p>{names.join("、") || "（没有来源）"}</p>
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
            {names.map((sourceName) => (
              <span key={sourceName} className="prov-chip prov-source">来源：{sourceName}</span>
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

const EVENT_STATUS: Record<EventRecord["status"], string> = {
  new: "等待处理",
  routed: "已分派",
  ignored: "未匹配",
};

/** Inbox: everything the sources produced, whether or not a monitor wanted it. */
export function InboxWorkspace({
  monitors,
  sources,
  monitorId,
  initialEventId,
  embedded = false,
  onOpenMonitor,
  onChanged,
}: {
  monitors: Monitor[];
  sources: Source[];
  monitorId?: string;
  initialEventId?: string;
  embedded?: boolean;
  onOpenMonitor?: (id: string, tab?: MonitorSubTab) => void;
  onChanged: () => void;
}) {
  const PAGE_SIZE = 10;
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<EventRecord | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | EventRecord["status"]>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [checked, setChecked] = useState<string[]>([]);
  const [targetId, setTargetId] = useState<string>(monitors.find((monitor) => monitor.enabled)?.id ?? monitors[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const effectiveTargetId = useMemo(() => {
    if (targetId && monitors.some((monitor) => monitor.id === targetId)) return targetId;
    return monitors.find((monitor) => monitor.enabled)?.id ?? monitors[0]?.id ?? "";
  }, [monitors, targetId]);

  useEffect(() => {
    if (effectiveTargetId !== targetId) setTargetId(effectiveTargetId);
  }, [effectiveTargetId, targetId]);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void getEvents({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        status: statusFilter === "all" ? undefined : statusFilter,
        sourceId: sourceFilter === "all" ? undefined : sourceFilter,
        monitorId,
      })
        .then((result) => {
          if (cancelled) return;
          setError("");
          setEvents(result.events);
          setTotal(result.total);
          setSelected((current) => {
            if (current) return result.events.find((item) => item.id === current.id) ?? null;
            if (initialEventId) return result.events.find((item) => item.id === initialEventId) ?? null;
            return null;
          });
        })
        .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    };
    load();
    const timer = window.setInterval(load, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [page, statusFilter, sourceFilter, monitorId, initialEventId, reloadTick]);

  useEffect(() => {
    setChecked([]);
  }, [page, statusFilter, sourceFilter, monitorId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const toggleChecked = (id: string) =>
    setChecked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  const allVisibleChecked = events.length > 0 && events.every((event) => checked.includes(event.id));
  const toggleAll = () => setChecked(allVisibleChecked ? [] : events.map((event) => event.id));

  const handOff = async () => {
    if (!checked.length || !effectiveTargetId) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await routeEvents(checked, effectiveTargetId);
      const monitor = monitors.find((item) => item.id === effectiveTargetId);
      setNotice({
        text: `已交给「${monitor?.name ?? effectiveTargetId}」：新增 ${result.created} 条${result.skipped ? `，跳过 ${result.skipped} 条重复` : ""}。`,
        error: false,
      });
      setChecked([]);
      setReloadTick((tick) => tick + 1);
      onChanged();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={embedded ? "inbox-embedded" : "workspace-view inbox-view"}>
      {!embedded && <header className="view-head">
        <div>
          <h1>{monitorId ? `收件箱 · ${monitors.find((item) => item.id === monitorId)?.name ?? ""}` : "收件箱"}</h1>
          <p className="view-sub">
            {monitorId
              ? "这个关注任务相关的条目都留在这里：已经交给它处理的、还在排队的，都能看到。"
              : "来源发现的所有内容都会先到这里，再决定交给哪些关注任务。"}
          </p>
        </div>
      </header>}

      <div className="inbox-toolbar">
        <div className="inbox-chips">
          {([
            { id: "all", label: "全部" },
            { id: "new", label: "未处理" },
            { id: "routed", label: "已分派" },
            { id: "ignored", label: "未匹配" },
          ] as const).map((chip) => (
            <button
              key={chip.id}
              className={`filter-chip ${statusFilter === chip.id ? "active" : ""}`}
              onClick={() => {
                setStatusFilter(chip.id as never);
                setPage(0);
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <label>
          来源
          <select
            value={sourceFilter}
            onChange={(event) => {
              setSourceFilter(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">全部</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>{source.name}</option>
            ))}
          </select>
        </label>
        <span className="view-muted">共 {total} 条</span>
        {checked.length > 0 && (
          <div className="inbox-bulk">
            <span>已选 {checked.length} 条</span>
            <select value={effectiveTargetId} onChange={(event) => setTargetId(event.target.value)} aria-label="交给哪个关注任务">
              {monitors.map((monitor) => (
                <option key={monitor.id} value={monitor.id}>
                  {monitor.name}{monitor.enabled ? "" : "（已暂停）"}
                </option>
              ))}
            </select>
            <button className="primary-btn small" onClick={() => void handOff()} disabled={busy || !effectiveTargetId || monitors.length === 0}>
              交给它处理
            </button>
            <button className="ghost-btn small" onClick={() => setChecked([])} disabled={busy}>清除</button>
          </div>
        )}
      </div>

      {notice && <div className={`view-notice ${notice.error ? "error" : ""}`}>{notice.text}</div>}
      {error && <div className="view-error">{error}</div>}
      {monitors.length === 0 && <div className="view-note">还没有关注任务。先在对话里建一个，再把内容交给它处理。</div>}

      <div className="inbox-body">
        <div className="inbox-list">
          {events.length > 0 && (
            <label className="inbox-selectall">
              <input type="checkbox" checked={allVisibleChecked} onChange={toggleAll} />
              全选本页 {events.length} 条
            </label>
          )}
          {total === 0 && <p className="view-muted">还没有收到任何内容。</p>}
          {total > 0 && events.length === 0 && <p className="view-muted">这一页没有内容，返回上一页看看。</p>}
          {events.map((event) => (
            <div key={event.id} className={`inbox-row ${selected?.id === event.id ? "active" : ""}`}>
              <input
                type="checkbox"
                className="inbox-check"
                checked={checked.includes(event.id)}
                onChange={() => toggleChecked(event.id)}
                aria-label={`选择 ${event.title}`}
              />
              <button className="inbox-open" onClick={() => setSelected(event)}>
                <span className={`thread-status ${event.status}`}>{EVENT_STATUS[event.status]}</span>
                <span className="inbox-title">{event.title}</span>
                <span className="inbox-time">{timeLabel(event.receivedAt)}</span>
              </button>
            </div>
          ))}
          {pageCount > 1 && (
            <div className="inbox-pagination">
              <button className="ghost-btn small" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>
                上一页
              </button>
              <span className="view-muted">第 {page + 1} / {pageCount} 页 · 共 {total} 条</span>
              <button
                className="ghost-btn small"
                disabled={page >= pageCount - 1}
                onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
              >
                下一页
              </button>
            </div>
          )}
        </div>
        <div className={`inbox-detail ${selected ? "is-open" : ""}`} role="dialog" aria-label="收件箱详情">
          {selected && (
            <>
              <div className="inbox-detail-head">
                <span className="view-muted">收件箱 · 单条详情</span>
                <button className="icon-btn" onClick={() => setSelected(null)} aria-label="关闭详情">
                  ×
                </button>
              </div>
              <h2>{selected.title}</h2>
              <p className="view-muted">
                {EVENT_STATUS[selected.status]} · {timeLabel(selected.receivedAt)} · 来源{" "}
                {sources.find((source) => source.id === selected.sourceId)?.name ?? selected.sourceId}
                {selected.routedCount > 0 ? ` · 已分派给 ${selected.routedCount} 个关注任务` : ""}
              </p>
              {selected.abstract && (
                <div className="inbox-abstract">
                  <Markdown text={selected.abstract} />
                </div>
              )}
              <p className="view-note">
                {selected.status === "ignored"
                  ? "这条没有交给任何关注任务：可能当时没有匹配的订阅，或内容被判定为无关。你可以勾选它，手动交给某个任务。"
                  : selected.status === "new"
                    ? "这条还在等待分派。"
                    : "这条已经进入对应关注任务的处理队列。"}
              </p>
              {selected.routedTasks && selected.routedTasks.length > 0 && (
                <div className="inbox-downstream">
                  <div className="inbox-downstream-head">下游处理结果</div>
                  <div className="provenance-bar">
                    {selected.routedTasks.map((ref) => (
                      <button
                        key={ref.taskId}
                        type="button"
                        className="prov-chip prov-monitor"
                        disabled={!ref.monitorId || !onOpenMonitor}
                        onClick={() => ref.monitorId && onOpenMonitor?.(ref.monitorId, "results")}
                      >
                        任务：{ref.monitorName ?? ref.monitorId ?? "独立任务"} · {statusWord(ref.status)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {safeExternalUrl(selected.url) && (
                <a className="primary-btn small" href={safeExternalUrl(selected.url)} target="_blank" rel="noreferrer noopener">
                  打开原文
                </a>
              )}
              </>
          )}
        </div>
      </div>
    </section>
  );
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

  const monitorParam = monitorFilter === "all" ? undefined : monitorFilter;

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

        <select value={monitorFilter} onChange={(event) => setMonitorFilter(event.target.value)} aria-label="按任务筛选简报">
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
