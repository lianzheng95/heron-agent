import { useEffect, useMemo, useState } from "react";
import {
  cancelTask,
  downloadFile,
  getBookmarks,
  reorderBookmarks,
  retryTask,
  setBookmark,
  setChatMessageBookmark,
  updateMonitor,
} from "./api";
import { appendIntentNote, clusterTasks, filterTasks, savedClusters, savedTasks, sortSaved } from "./thread-model";
import type { SavedSort } from "./thread-model";
import type {
  BookmarkedChatMessage,
  ChatSession,
  Monitor,
  Schedule,
  SearchOfficeHit,
  SearchResults,
  Session,
  Task,
  TaskStatus,
  TaskTriggerKind,
} from "./types";
import type { MonitorSubTab } from "./Sidebar";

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


export function safeExternalUrl(raw?: string): string | undefined {
  const clean = raw?.trim() ?? "";
  return /^https?:\/\//i.test(clean) ? clean : undefined;
}

function sessionLabel(session: Session, monitorName: string, stamp: string): string {
  return `${stamp} · ${session.title || monitorName}`;
}

/** Group tasks by the batch they were picked in (newest batch first). */
export function sessionGroups(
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

/** One-line chat conclusion plus an optional one-click "write back to criteria" action. */
export function ChatNote({ note, onPromote }: { note: string; onPromote?: () => Promise<void> }) {
  const [state, setState] = useState<"idle" | "saving" | "done">("idle");
  return (
    <span className="chat-note">
      对话结论：{note}
      {onPromote && (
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
      )}
    </span>
  );
}

/** 办公套件三个应用在全局搜索分区里的短名 / 兜底图标。 */
const SEARCH_OFFICE_APP_LABEL: Record<string, string> = { docs: "文档", sheets: "表格", slides: "演示" };
const SEARCH_OFFICE_APP_ICON: Record<string, string> = { docs: "📄", sheets: "📊", slides: "🖼️" };

/** 全局搜索「办公套件」分区的一行（渲染所需的最小数据）。 */
export interface SearchOfficeRow {
  /** 稳定 key：`<app>:<id>`（同时用于去重）。 */
  key: string;
  app: SearchOfficeHit["app"];
  id: string;
  title: string;
  icon: string;
  /** 应用短名，如「文档」。 */
  appLabel: string;
  /** 正文摘要（服务端 preview / snippet，压缩空白后截断）。 */
  summary: string;
  updatedAt: string;
}

/**
 * 把 `/api/search` 的 `results.office` 整理成「办公套件」分区行：过滤坏数据、
 * 按 `app:id` 去重、补默认图标与应用名。纯函数，便于单测。
 */
export function searchOfficeRows(results: SearchResults | null | undefined): SearchOfficeRow[] {
  const hits = results?.office;
  if (!Array.isArray(hits)) return [];
  const rows: SearchOfficeRow[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    if (!hit || typeof hit.id !== "string" || !hit.id || typeof hit.title !== "string" || !hit.title.trim()) continue;
    const key = `${hit.app}:${hit.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const summary = (hit.preview || hit.snippet || "").replace(/\s+/g, " ").trim().slice(0, 120);
    rows.push({
      key,
      app: hit.app,
      id: hit.id,
      title: hit.title,
      icon: hit.icon || SEARCH_OFFICE_APP_ICON[hit.app] || "📄",
      appLabel: SEARCH_OFFICE_APP_LABEL[hit.app] ?? String(hit.app),
      summary,
      updatedAt: typeof hit.updatedAt === "string" ? hit.updatedAt : "",
    });
  }
  return rows;
}

/**
 * 点击办公命中后的跳转目标：复用 App.tsx 既有的 office 状态
 * （`officeApp` / `officeItemId`，由 hash 路由同步为 `#/office/<app>/<id>`）。
 */
export function officeSearchTarget(row: Pick<SearchOfficeRow, "app" | "id">): {
  officeApp: SearchOfficeHit["app"];
  officeItemId: string;
} {
  return { officeApp: row.app, officeItemId: row.id };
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
  onSelectTask,
  onOpenOffice,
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
  onSelectTask?: (task: Task) => void;
  /** 打开办公套件命中项（Batch 12）：写入 officeApp/officeItemId 并切到 office 视图。 */
  onOpenOffice?: (row: SearchOfficeRow) => void;
}) {
  const officeRows = searchOfficeRows(results);
  return (
    <section className="workspace-view search-view">
      <header className="view-head">
        <div>
          <h1>搜索</h1>
          <p className="view-sub">
            {results.query
              ? `“${results.query}” 的对话、结果、收件箱和办公套件`
              : "在顶部搜索框输入关键词，同时搜索对话、结果、收件箱和办公套件。"}
          </p>
        </div>
      </header>

      {loading && <p className="view-muted">搜索中…</p>}
      {!loading &&
        results.query &&
        results.messages.length === 0 &&
        results.tasks.length === 0 &&
        results.events.length === 0 &&
        officeRows.length === 0 && (
          <div className="thread-empty">
            <p>没有匹配的内容。</p>
            <p className="view-muted">换个关键词试试，或直接在关注任务里搜索。</p>
          </div>
        )}

      {officeRows.length > 0 && (
        <section className="search-section" data-testid="search-office-section" aria-label="办公套件搜索结果">
          <h2>
            办公套件<span>{officeRows.length}</span>
          </h2>
          {officeRows.map((row) => (
            <button
              key={row.key}
              type="button"
              className="search-row"
              data-testid="search-office-row"
              title={`打开${row.appLabel}「${row.title}」`}
              onClick={() => onOpenOffice?.(row)}
            >
              <span className="search-kind" aria-hidden>
                {row.icon}
              </span>
              <span className="result-main">
                <span className="result-title">{row.title}</span>
                <span className="result-sub">
                  <span>{row.appLabel}</span>
                  <span>{timeLabel(row.updatedAt)}</span>
                  {row.summary && <span>{row.summary}</span>}
                </span>
              </span>
            </button>
          ))}
        </section>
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
                if (onSelectTask) onSelectTask(task);
                else if (task.monitorId) onOpenMonitor(task.monitorId, "results");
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
  onSelectTask,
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
  onSelectTask?: (task: Task) => void;
}) {
  const [query, setQuery] = useState("");
  const [savedScope, setSavedScope] = useState<"all" | "messages" | "tasks">("all");
  const [bookmarkedMessages, setBookmarkedMessages] = useState<BookmarkedChatMessage[]>([]);
  const [sortMode, setSortMode] = useState<SavedSort>(() => {
    const stored = localStorage.getItem("alwayson:saved:sort");
    return stored === "recent" || stored === "oldest" || stored === "monitor" ? stored : "manual";
  });

  useEffect(() => {
    let cancelled = false;
    void getBookmarks()
      .then((res) => {
        if (!cancelled) setBookmarkedMessages(res.messages ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [tasks]);

  const saved = useMemo(() => savedTasks(tasks), [tasks]);
  const visible = useMemo(() => sortSaved(filterTasks(saved, query), sortMode), [saved, query, sortMode]);
  const visibleMessages = useMemo(() => {
    const cleanQ = query.trim().toLowerCase();
    if (!cleanQ) return bookmarkedMessages;
    return bookmarkedMessages.filter(
      (msg) =>
        msg.text.toLowerCase().includes(cleanQ) ||
        msg.sessionTitle.toLowerCase().includes(cleanQ) ||
        (msg.taskCard?.title ?? "").toLowerCase().includes(cleanQ),
    );
  }, [bookmarkedMessages, query]);
  // Deduplicate tasks that are already represented as bookmarked chat task-result messages
  const messageTaskIds = useMemo(
    () => new Set(bookmarkedMessages.map((m) => m.taskCard?.taskId).filter(Boolean)),
    [bookmarkedMessages],
  );
  const standaloneSavedTasks = useMemo(
    () => visible.filter((t) => !messageTaskIds.has(t.id)),
    [visible, messageTaskIds],
  );
  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "独立任务";

  const unsaveMessage = async (msg: BookmarkedChatMessage) => {
    try {
      await setChatMessageBookmark(msg.id, false);
      setBookmarkedMessages((prev) => prev.filter((item) => item.id !== msg.id));
      onChanged();
    } catch {
      // ignore
    }
  };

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
    if (onSelectTask) onSelectTask(task);
    else if (task.monitorId) onOpenMonitor(task.monitorId, "results");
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
            onPromote={
              monitors.some((item) => item.id === task.monitorId)
                ? async () => {
                    const monitor = monitors.find((item) => item.id === task.monitorId);
                    if (!monitor) return;
                    await updateMonitor(monitor.id, { intent: appendIntentNote(monitor.intent, chatNotes.get(task.id)!) });
                    onChanged();
                  }
                : undefined
            }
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

  const totalCount =
    savedScope === "messages"
      ? visibleMessages.length
      : savedScope === "tasks"
        ? visible.length
        : visibleMessages.length + standaloneSavedTasks.length;

  return (
    <section className="workspace-view saved-view">
      <header className="view-head">
        <div>
          <h1>收藏</h1>
          <p className="view-sub">
            你在对话中收藏的任意消息（包括任务推送到对话中的执行结果）都会汇集于此，点击即可直接跳回原对话上下文。
          </p>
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

      <div className="tasks-hub-tabs" role="tablist" aria-label="收藏分类">
        <button
          type="button"
          className={`filter-chip ${savedScope === "all" ? "active" : ""}`}
          onClick={() => setSavedScope("all")}
        >
          全部收藏 <span>{bookmarkedMessages.length + standaloneSavedTasks.length}</span>
        </button>
        <button
          type="button"
          className={`filter-chip ${savedScope === "messages" ? "active" : ""}`}
          onClick={() => setSavedScope("messages")}
        >
          💬 对话与任务消息 <span>{bookmarkedMessages.length}</span>
        </button>
        {saved.length > 0 && (
          <button
            type="button"
            className={`filter-chip ${savedScope === "tasks" ? "active" : ""}`}
            onClick={() => setSavedScope("tasks")}
          >
            ⚡ 任务结果卡片 <span>{saved.length}</span>
          </button>
        )}
      </div>

      <div className="thread-toolbar">
        <input
          className="thread-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索收藏的对话消息、任务标题或摘要…"
          aria-label="搜索收藏"
        />
        {savedScope === "tasks" && (
          <>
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
          </>
        )}
        <span className="view-muted">{totalCount} 条</span>
      </div>

      {bookmarkedMessages.length === 0 && saved.length === 0 && (
        <div className="thread-empty">
          <p>还没有收藏内容。</p>
          <p className="view-muted">在对话消息（包含任务推送到对话中的执行结果）下方点击「☆ 收藏」，即可沉淀到这里随时查阅。</p>
        </div>
      )}

      {(bookmarkedMessages.length > 0 || saved.length > 0) && totalCount === 0 && (
        <div className="thread-empty">
          <p>没有匹配「{query}」的收藏。</p>
          <button className="text-btn" onClick={() => setQuery("")}>清除搜索</button>
        </div>
      )}

      {(savedScope === "all" || savedScope === "messages") && visibleMessages.length > 0 && (
        <div className="saved-list">
          {visibleMessages.map((msg) => (
            <div
              key={msg.id}
              className="result-row saved-row saved-message-row"
              role="button"
              tabIndex={0}
              onClick={() => msg.sessionId && onOpenChat(msg.sessionId)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && msg.sessionId) onOpenChat(msg.sessionId);
              }}
            >
              <span className={`thread-status ${msg.taskCard ? msg.taskCard.status : "done"}`}>
                {msg.taskCard ? "任务结果" : msg.role === "user" ? "我" : "Heron"}
              </span>
              <span className="result-main">
                <span className="result-title">
                  {msg.taskCard ? msg.taskCard.title : msg.text.replace(/\s+/g, " ").slice(0, 72)}
                </span>
                <span className="result-sub">
                  {msg.sessionId && (
                    <button
                      type="button"
                      className="prov-chip prov-chat"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenChat(msg.sessionId!);
                      }}
                    >
                      对话：{msg.sessionTitle}
                    </button>
                  )}
                  {msg.taskCard?.sourceName && (
                    <span className="prov-chip prov-source">来源：{msg.taskCard.sourceName}</span>
                  )}
                  <span>收藏于 {timeLabel(msg.bookmarkedAt ?? msg.createdAt)}</span>
                </span>
                <span className="result-summary">{msg.text.replace(/\s+/g, " ").slice(0, 220)}</span>
              </span>
              <button
                type="button"
                className="text-btn ask-btn"
                onClick={(event) => {
                  event.stopPropagation();
                  if (msg.sessionId) onOpenChat(msg.sessionId);
                }}
              >
                打开原对话 ↗
              </button>
              <button
                type="button"
                className="bookmark-btn on"
                title="取消收藏"
                aria-label="取消收藏"
                onClick={(event) => {
                  event.stopPropagation();
                  void unsaveMessage(msg);
                }}
              >
                ★
              </button>
            </div>
          ))}
        </div>
      )}

      {(savedScope === "all" ? standaloneSavedTasks.length > 0 : savedScope === "tasks" && visible.length > 0) && (
        <>
          {!clustered && (
            <div className="saved-list" style={{ marginTop: savedScope === "all" && visibleMessages.length > 0 ? 12 : 0 }}>
              {(savedScope === "all" ? standaloneSavedTasks : visible).map((task, index) =>
                renderRow(task, index, savedScope === "tasks" && sortMode === "manual"),
              )}
            </div>
          )}

          {clustered && savedScope === "tasks" && (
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
        </>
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
  onSelectTask,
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
  onSelectTask?: (task: Task) => void;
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

  const effectiveMonitorFilter =
    monitorFilter === "all" || monitorFilter === "__standalone__" || monitors.some((m) => m.id === monitorFilter)
      ? monitorFilter
      : "all";

  const monitorName = (id?: string) => monitors.find((monitor) => monitor.id === id)?.name ?? "独立任务";
  const sorted = useMemo(
    () => [...tasks].sort((left, right) => stampOf(right) - stampOf(left)),
    [tasks],
  );
  const visible = useMemo(() => {
    const scoped =
      effectiveMonitorFilter === "all"
        ? sorted
        : effectiveMonitorFilter === "__standalone__"
          ? sorted.filter((task) => !task.monitorId)
          : sorted.filter((task) => task.monitorId === effectiveMonitorFilter);
    const flagged = bookmarkedOnly ? scoped.filter((task) => task.bookmarked) : scoped;
    const byStatus = status === "all" ? flagged : flagged.filter((task) => task.status === status);
    return filterTasks(byStatus, query);
  }, [sorted, effectiveMonitorFilter, query, bookmarkedOnly, status]);
  const clusters = useMemo(() => clusterTasks(visible), [visible]);
  const groups = useMemo(() => sessionGroups(visible, sessions), [visible, sessions]);

  const openTaskRow = (task: Task) => {
    if (onSelectTask) onSelectTask(task);
    else if (task.monitorId) onOpenMonitor(task.monitorId, "results");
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
            onPromote={
              monitors.some((item) => item.id === task.monitorId)
                ? async () => {
                    const monitor = monitors.find((item) => item.id === task.monitorId);
                    if (!monitor) return;
                    await updateMonitor(monitor.id, { intent: appendIntentNote(monitor.intent, chatNotes.get(task.id)!) });
                    onChanged();
                  }
                : undefined
            }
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
          <h1>{effectiveMonitorFilter === "__standalone__" ? "定时与一次性任务" : "全部结果"}</h1>
          <p className="view-sub">
            {effectiveMonitorFilter === "__standalone__"
              ? "对话直接派发的一次性任务与定时计划产出；每条都保留上游对话与计划来源标签。"
              : "跨任务汇总视图：可点击任意来源标签回溯到上游任务、收件箱或对话。"}
          </p>
        </div>
      </header>

      {effectiveMonitorFilter === "__standalone__" && schedules.length > 0 && (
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
        <select value={effectiveMonitorFilter} onChange={(event) => setMonitorFilter(event.target.value)} aria-label="按关注任务筛选">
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
          {tasks.length > 0 && (status !== "all" || effectiveMonitorFilter !== "all" || bookmarkedOnly || query.trim()) && (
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

export function timeLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function statusWord(status: Task["status"]): string {
  return { queued: "排队中", running: "处理中", waiting_user: "等待你", done: "已完成", cancelled: "已跳过", failed: "失败" }[status] ?? status;
}
