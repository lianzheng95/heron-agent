import { useEffect, useMemo, useState } from "react";
import { cancelTask, downloadFile, getEvents, getRelatedTasks, reorderBookmarks, retryTask, routeEvents, setBookmark, updateMonitor } from "./api";
import { Markdown } from "./Markdown";
import { formatVolumePolicy } from "./monitor-config";
import { appendIntentNote, clusterTasks, filterTasks, focusTasks, groupTasksByDay, savedClusters, savedTasks, sortSaved, unreadTasks } from "./thread-model";
import type { SavedSort } from "./thread-model";
import type { EventRecord, Monitor, RelatedTask, SearchResults, Session, Source, Task, TaskStatus } from "./types";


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
    const key = task.sessionId && byId.has(task.sessionId) ? task.sessionId : "__loose";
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
    return {
      key,
      session,
      tasks: list,
      label: session ? sessionLabel(session, session.title, stamp) : "更早的结果",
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
  loading,
  onOpenMonitor,
  onOpenInbox,
  onOpenChat,
}: {
  results: SearchResults;
  monitors: Monitor[];
  loading: boolean;
  onOpenMonitor: (id: string) => void;
  onOpenInbox: () => void;
  onOpenChat: (id: string) => void;
}) {
  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "未分配";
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
      {!loading && results.query && results.tasks.length === 0 && results.events.length === 0 && (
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
              <span className="search-kind">{message.role === "user" ? "你" : "AO"}</span>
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
            <button
              key={task.id}
              className="search-row"
              onClick={() => task.monitorId && onOpenMonitor(task.monitorId)}
              disabled={!task.monitorId}
            >
              <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
              <span className="result-main">
                <span className="result-title">{task.title}</span>
                <span className="result-sub">
                  {monitorName(task.monitorId)} · {task.sourceName} · {timeLabel(task.finishedAt ?? task.createdAt)}
                </span>
              </span>
            </button>
          ))}
        </section>
      )}

      {results.events.length > 0 && (
        <section className="search-section">
          <h2>收件箱<span>{results.events.length}</span></h2>
          {results.events.map((event) => (
            <button key={event.id} className="search-row" onClick={onOpenInbox}>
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
  discussed,
  chatNotes,
  onOpenMonitor,
  onChanged,
  onDiscuss,
}: {
  tasks: Task[];
  monitors: Monitor[];
  discussed: Set<string>;
  chatNotes: Map<string, string>;
  onOpenMonitor: (id: string) => void;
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
  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "未分配";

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

  const renderRow = (task: Task, index: number, showMove: boolean) => (
    <div
      key={task.id}
      className={`result-row saved-row ${showMove ? "with-move" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => task.monitorId && onOpenMonitor(task.monitorId)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && task.monitorId) onOpenMonitor(task.monitorId);
      }}
    >
      <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
      <span className="result-main">
        <span className="result-title">{task.title}</span>
        <span className="result-sub">
          {monitorName(task.monitorId)} · {task.sourceName} · {timeLabel(task.finishedAt ?? task.createdAt)}
          {discussed.has(task.id) && <span className="discussed-chip">已讨论</span>}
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
          <p className="view-sub">你标了 ☆ 的结果都在这里，按时间倒序，方便稍后集中看。</p>
        </div>
        <div className="view-actions">
          <a className="ghost-btn small" href="/api/export?format=md&bookmarked=1" download>
            导出 Markdown
          </a>
          <a className="ghost-btn small" href="/api/export?format=json&bookmarked=1" download>
            JSON
          </a>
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
          <p className="view-muted">在「全部结果」或关注任务里点 ☆，收藏的结果会出现在这里。</p>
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
        {visible.map((task, index) => (
          <div
            key={task.id}
            className={`result-row saved-row ${sortMode === "manual" ? "with-move" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => task.monitorId && onOpenMonitor(task.monitorId)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && task.monitorId) onOpenMonitor(task.monitorId);
            }}
          >
            <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
            <span className="result-main">
              <span className="result-title">{task.title}</span>
              <span className="result-sub">
                {monitorName(task.monitorId)} · {task.sourceName} · {timeLabel(task.finishedAt ?? task.createdAt)}
                {discussed.has(task.id) && <span className="discussed-chip">已讨论</span>}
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
            {sortMode === "manual" && (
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
        ))}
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
  status,
  onStatusChange,
  discussed,
  chatNotes,
  onOpenMonitor,
  onChanged,
  onDiscuss,
}: {
  tasks: Task[];
  sessions: Session[];
  monitors: Monitor[];
  status: TaskStatus | "all";
  onStatusChange: (status: TaskStatus | "all") => void;
  discussed: Set<string>;
  chatNotes: Map<string, string>;
  onOpenMonitor: (id: string) => void;
  onChanged: () => void;
  onDiscuss: (task: Task) => void;
}) {
  const [query, setQuery] = useState("");
  const [monitorFilter, setMonitorFilter] = useState("all");
  const [clustered, setClustered] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);

  const toggleBookmark = async (task: Task) => {
    try {
      await setBookmark(task.id, !task.bookmarked);
      onChanged();
    } catch {
      // the list refreshes on the next poll
    }
  };
  const cancel = async (task: Task) => {
    await cancelTask(task.id);
    onChanged();
  };
  const retry = async (task: Task) => {
    await retryTask(task.id);
    onChanged();
  };
  const bookmarkedCount = tasks.filter((task) => task.bookmarked).length;
  const counts = useMemo(() => {
    const base: Record<string, number> = { all: tasks.length };
    for (const task of tasks) base[task.status] = (base[task.status] ?? 0) + 1;
    return base;
  }, [tasks]);

  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "未分配";
  const sorted = useMemo(
    () => [...tasks].sort((left, right) => stampOf(right) - stampOf(left)),
    [tasks],
  );
  const visible = useMemo(() => {
    const scoped = monitorFilter === "all" ? sorted : sorted.filter((task) => task.monitorId === monitorFilter);
    const flagged = bookmarkedOnly ? scoped.filter((task) => task.bookmarked) : scoped;
    const byStatus = status === "all" ? flagged : flagged.filter((task) => task.status === status);
    return filterTasks(byStatus, query);
  }, [sorted, monitorFilter, query, bookmarkedOnly, status]);
  const clusters = useMemo(() => clusterTasks(visible), [visible]);
  const groups = useMemo(() => sessionGroups(visible, sessions), [visible, sessions]);

  const renderItem = (task: Task) => (
    <div
      key={task.id}
      className="result-row"
      role="button"
      tabIndex={0}
      onClick={() => task.monitorId && onOpenMonitor(task.monitorId)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && task.monitorId) onOpenMonitor(task.monitorId);
      }}
    >
      <span className={`thread-status ${task.status}`}>{statusWord(task.status)}</span>
      <span className="result-main">
        <span className="result-title">{task.title}</span>
        <span className="result-sub">
          {monitorName(task.monitorId)} · {task.sourceName} · {timeLabel(task.finishedAt ?? task.createdAt)}
          {discussed.has(task.id) && <span className="discussed-chip">已讨论</span>}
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
          <h1>全部结果</h1>
          <p className="view-sub">按处理批次分组：一次观察里的几条结果放在一起，能看到这轮花了多少、成了几条。</p>
        </div>
      </header>

      <div className="thread-toolbar">
        <input
          className="thread-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索标题或摘要…"
          aria-label="搜索所有结果"
        />
        <select value={monitorFilter} onChange={(event) => setMonitorFilter(event.target.value)} aria-label="按关注任务筛选">
          <option value="all">全部关注任务</option>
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

      {visible.length === 0 && (
        <div className="thread-empty">
          <p>{tasks.length === 0 ? "还没有结果。" : "没有匹配的结果。"}</p>
          <p className="view-muted">结果来自所有关注任务；换个筛选或搜索词试试。</p>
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
  seenAt,
  discussed,
  chatNotes,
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
  seenAt?: string;
  discussed: Set<string>;
  chatNotes: Map<string, string>;
  onToggle: () => void;
  onOpenSettings: () => void;
  onChanged: () => void;
  onDiscuss: (task: Task) => void;
}) {
  const names = monitor.sourceIds.map((id) => sources.find((source) => source.id === id)?.name ?? id);
  const results = [...tasks].filter((task) => task.monitorId === monitor.id).reverse();
  const latestResult = results[results.length - 1];
  const nextPollAt = sources
    .filter((source) => monitor.sourceIds.includes(source.id) && source.nextPollAt)
    .map((source) => source.nextPollAt!)
    .sort()[0];
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [tab, setTab] = useState<"results" | "inbox">("results");
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");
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
        <div className="task-overview-row task-overview-intent">
          <span>判断标准</span>
          <p>{monitor.intent}</p>
        </div>
      </section>

      <div className="task-tabs" role="tablist">
        <button className={tab === "results" ? "active" : ""} onClick={() => setTab("results")}>
          处理结果
        </button>
        <button className={tab === "inbox" ? "active" : ""} onClick={() => setTab("inbox")}>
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
            {unreadOnly ? (
              <>
                <p>没有未读结果，{results.length} 条都已看过。</p>
                <button className="text-btn" onClick={() => setUnreadOnly(false)}>显示全部</button>
              </>
            ) : (
              <>
                <p>没有匹配「{query}」的结果。</p>
                <button className="text-btn" onClick={() => setQuery("")}>清除搜索</button>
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
                  {discussed.has(task.id) && <span className="discussed-chip">已讨论</span>}
                </div>

                <section className="thread-block">
                  <h4>任务内容</h4>
                  <h3>{task.title}</h3>
                  <p>
                    {task.sourceName}
                    {task.url && <> · <a href={task.url} target="_blank" rel="noreferrer">原文</a></>}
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
                        await cancelTask(task.id);
                        onChanged();
                      }}
                    >
                      取消
                    </button>
                  )}
                  {["failed", "cancelled"].includes(task.status) && (
                    <button
                      className="text-btn"
                      onClick={async () => {
                        await retryTask(task.id);
                        onChanged();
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
          embedded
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
  embedded = false,
  onChanged,
}: {
  monitors: Monitor[];
  sources: Source[];
  monitorId?: string;
  embedded?: boolean;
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
          setEvents(result.events);
          setTotal(result.total);
          setSelected((current) =>
            current ? result.events.find((item) => item.id === current.id) ?? null : null,
          );
        })
        .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    };
    load();
    const timer = window.setInterval(load, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [page, statusFilter, sourceFilter, monitorId]);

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
    if (!checked.length || !targetId) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await routeEvents(checked, targetId);
      const monitor = monitors.find((item) => item.id === targetId);
      setNotice({
        text: `已交给「${monitor?.name ?? targetId}」：新增 ${result.created} 条${result.skipped ? `，跳过 ${result.skipped} 条重复` : ""}。`,
        error: false,
      });
      setChecked([]);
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
            <select value={targetId} onChange={(event) => setTargetId(event.target.value)} aria-label="交给哪个关注任务">
              {monitors.map((monitor) => (
                <option key={monitor.id} value={monitor.id}>
                  {monitor.name}{monitor.enabled ? "" : "（已暂停）"}
                </option>
              ))}
            </select>
            <button className="primary-btn small" onClick={() => void handOff()} disabled={busy || !targetId || monitors.length === 0}>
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
              {selected.url && (
                <a className="primary-btn small" href={selected.url} target="_blank" rel="noreferrer">打开原文</a>
              )}
              </>
          )}
        </div>
      </div>
    </section>
  );
}
