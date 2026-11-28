import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { buildRailRows, groupRailRows, totalUnread } from "./sidebar-model";
import type { ChatSession, Monitor, Session, Task, TaskStatus } from "./types";

export type WorkspaceView = "chat" | "monitor" | "inbox" | "results" | "saved" | "search" | "ops" | "settings";

const COLLAPSE_KEY = "alwayson:rail:collapsed";
const GROUP_COLLAPSE_KEY = "alwayson:rail:groups";

function chatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function loadJson(key: string): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function Sidebar({
  view,
  activeMonitorId,
  monitors,
  tasks,
  sessions,
  chatSessions,
  activeChatId,
  resultCounts,
  inboxCount,
  seen,
  onSelectChat,
  onPinChat,
  onSelectMonitor,
  onSelectInbox,
  onSelectResults,
  onSelectSaved,
  onToggleGroup,
  onBulkIntent,
  onNewMonitor,
  onNewChat,
  onOpenOps,
  onOpenDigest,
  onOpenSettings,
}: {
  view: WorkspaceView;
  activeMonitorId?: string;
  monitors: Monitor[];
  tasks: Task[];
  sessions: Session[];
  chatSessions: ChatSession[];
  activeChatId?: string;
  resultCounts: Record<string, number>;
  inboxCount: number;
  seen: Record<string, string>;
  onSelectChat: (id: string) => void;
  onNewChat: () => void;
  onPinChat: (id: string, pinned: boolean) => void;
  onSelectMonitor: (id: string) => void;
  onSelectInbox: (monitorId?: string) => void;
  onSelectResults: (status?: TaskStatus | "all") => void;
  onSelectSaved: () => void;
  onToggleGroup: (ids: string[], enabled: boolean) => void;
  onBulkIntent: (ids: string[], text: string) => Promise<void>;
  onNewMonitor: () => void;
  onOpenOps: () => void;
  onOpenDigest: () => void;
  onOpenSettings: () => void;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadJson(COLLAPSE_KEY));
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => loadJson(GROUP_COLLAPSE_KEY));
  const [intentGroup, setIntentGroup] = useState<string | null>(null);
  const [intentDraft, setIntentDraft] = useState("");
  const [intentBusy, setIntentBusy] = useState(false);
  const rows = useMemo(() => buildRailRows(monitors, tasks, seen), [monitors, tasks, seen]);
  const unread = totalUnread(rows);
  const savedTasks = useMemo(() => tasks.filter((task) => task.bookmarked).reverse(), [tasks]);
  const savedCount = savedTasks.length;
  const recentSessions = useMemo(() => [...sessions].slice(-3).reverse(), [sessions]);
  const groups = useMemo(() => groupRailRows(rows), [rows]);
  const showGroupHeads = groups.length > 1 || groups.some((entry) => entry.group);

  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed));
  }, [collapsed]);

  useEffect(() => {
    localStorage.setItem(GROUP_COLLAPSE_KEY, JSON.stringify(collapsedGroups));
  }, [collapsedGroups]);

  const toggleSection = (key: string) => setCollapsed((current) => ({ ...current, [key]: !current[key] }));
  const toggleGroup = (key: string) => setCollapsedGroups((current) => ({ ...current, [key]: !current[key] }));

  const saveGroupIntent = async (ids: string[]) => {
    const text = intentDraft.trim();
    if (!text) return;
    setIntentBusy(true);
    try {
      await onBulkIntent(ids, text);
      setIntentGroup(null);
      setIntentDraft("");
    } finally {
      setIntentBusy(false);
    }
  };

  const sectionHead = (key: string, label: string, badge?: ReactNode, action?: ReactNode) => (
    <div className="rail-heading">
      <button
        className={`rail-toggle ${collapsed[key] ? "collapsed" : ""}`}
        onClick={() => toggleSection(key)}
        aria-expanded={!collapsed[key]}
      >
        <span className="rail-caret" aria-hidden />
        <span className="rail-heading-text">{label}</span>
        {badge}
      </button>
      {action}
    </div>
  );

  return (
    <aside className="rail" aria-label="工作区">
      <nav className="rail-top">
        <div className="rail-section">
          {sectionHead(
            "chats",
            "对话",
            null,
            <button className="rail-add" onClick={onNewChat} aria-label="新建对话" title="新建对话">＋</button>,
          )}
          {!collapsed.chats && (
            <div className="rail-list">
              {chatSessions.length === 0 && <p className="rail-empty">还没有对话。</p>}
              {chatSessions.map((session) => (
                <div key={session.id} className="rail-chat-row">
                  <button
                    className={`rail-item rail-chat ${view === "chat" && activeChatId === session.id ? "active" : ""}`}
                    onClick={() => onSelectChat(session.id)}
                    title={session.title}
                  >
                    <span className="rail-icon" aria-hidden>{session.pinned ? "⌖" : "◍"}</span>
                    <span className="rail-label">
                      <span className="rail-name">{session.title}</span>
                      <span className="rail-sub">{chatTime(session.updatedAt)}</span>
                    </span>
                  </button>
                  <button
                    className={`rail-pin ${session.pinned ? "on" : ""}`}
                    title={session.pinned ? "取消置顶" : "置顶对话"}
                    aria-label={session.pinned ? "取消置顶" : "置顶对话"}
                    onClick={() => onPinChat(session.id, !session.pinned)}
                  >
                    {session.pinned ? "已置顶" : "置顶"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        
      </nav>

      {/* Views that used to be reachable only by code paths nobody called. */}
      <div className="rail-section">
        <button
          className={`rail-item ${view === "results" ? "active" : ""}`}
          onClick={() => onSelectResults("all")}
          title="所有关注任务产生的结果"
        >
          <span className="rail-icon" aria-hidden>≡</span>
          <span className="rail-label">
            <span className="rail-name">全部结果</span>
            <span className="rail-sub">{resultCounts.all} 条</span>
          </span>
        </button>
        <button
          className={`rail-item ${view === "inbox" ? "active" : ""}`}
          onClick={() => onSelectInbox()}
          title="来源收到、还没分派的内容"
        >
          <span className="rail-icon" aria-hidden>▤</span>
          <span className="rail-label">
            <span className="rail-name">收件箱</span>
            <span className="rail-sub">{inboxCount} 条</span>
          </span>
          {inboxCount > 0 && <span className="rail-badge">{inboxCount}</span>}
        </button>
      </div>

      <div className="rail-section">
        {sectionHead(
          "monitors",
          "任务",
          unread > 0 ? <span className="rail-badge">{unread}</span> : null,
          <button className="rail-add" onClick={onNewMonitor} aria-label="新建关注任务" title="新建关注任务">
            ＋
          </button>,
        )}
        {!collapsed.monitors && (
          <div className="rail-list">
            {groups.map((entry) => (
              <div key={entry.group || "__ungrouped"} className="rail-group">
                {showGroupHeads && (
                  <div className="rail-group-head">
                    <button
                      className={`rail-group-toggle ${collapsedGroups[entry.group] ? "collapsed" : ""}`}
                      onClick={() => toggleGroup(entry.group)}
                      aria-expanded={!collapsedGroups[entry.group]}
                    >
                      <span className="rail-caret" aria-hidden />
                      <span className="rail-group-name">{entry.group || "未分组"}</span>
                      {entry.unread > 0 && <span className="rail-count">{entry.unread}</span>}
                    </button>
                    {entry.group && (
                      <button
                        className="rail-group-action"
                        title={entry.rows.some((row) => row.enabled) ? "暂停整组" : "启用整组"}
                        aria-label={entry.rows.some((row) => row.enabled) ? "暂停整组" : "启用整组"}
                        onClick={() => onToggleGroup(entry.rows.map((row) => row.id), !entry.rows.some((row) => row.enabled))}
                      >
                        {entry.rows.some((row) => row.enabled) ? "⏸" : "▶"}
                      </button>
                    )}
                    {entry.group && (
                      <button
                        className="rail-group-action"
                        title="批量补充判断标准"
                        aria-label="批量补充判断标准"
                        onClick={() => {
                          setIntentGroup((current) => (current === entry.group ? null : entry.group));
                          setIntentDraft("");
                        }}
                      >
                        ✎
                      </button>
                    )}
                  </div>
                )}
                {entry.group && intentGroup === entry.group && (
                  <div className="rail-group-intent">
                    <input
                      value={intentDraft}
                      onChange={(event) => setIntentDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void saveGroupIntent(entry.rows.map((row) => row.id));
                        if (event.key === "Escape") setIntentGroup(null);
                      }}
                      placeholder="给整组补充一句判断标准…"
                      maxLength={300}
                      autoFocus
                    />
                    <div className="rail-group-intent-actions">
                      <button
                        className="text-btn"
                        disabled={intentBusy || !intentDraft.trim()}
                        onClick={() => void saveGroupIntent(entry.rows.map((row) => row.id))}
                      >
                        保存到整组
                      </button>
                      <button className="text-btn" onClick={() => setIntentGroup(null)}>取消</button>
                    </div>
                  </div>
                )}
                {!collapsedGroups[entry.group] &&
                  entry.rows.map((row) => {
                    const active = activeMonitorId === row.id && (view === "monitor" || view === "inbox");
                    return (
                      <div key={row.id} className="rail-task">
                        <button
                          className={`rail-item rail-monitor ${active ? "active" : ""}`}
                          onClick={() => onSelectMonitor(row.id)}
                          title={row.name}
                        >
                          <span className={`rail-dot ${!row.enabled ? "paused" : row.pending ? "busy" : "live"}`} aria-hidden />
                          <span className="rail-label">
                            <span className="rail-name">{row.name}</span>
                            <span className="rail-sub">
                              {row.enabled ? "运行中" : "已暂停"}
                              {row.pending ? ` · 排队 ${row.pending}` : ""}
                            </span>
                          </span>
                          {row.unread > 0 && <span className="rail-badge">{row.unread}</span>}
                        </button>
                      </div>
                    );
                  })}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rail-section">
        {sectionHead("saved", "收藏", savedCount > 0 ? <span className="rail-count">{savedCount}</span> : null)}
        {!collapsed.saved && (
          <div className="rail-list">
            {savedTasks.length === 0 && <p className="rail-empty">还没有收藏的结果</p>}
            {savedTasks.slice(0, 6).map((task) => (
              <button
                key={task.id}
                className="rail-item rail-saved"
                onClick={() => task.monitorId && onSelectMonitor(task.monitorId)}
                title={task.title}
              >
                <span className="rail-icon" aria-hidden>★</span>
                <span className="rail-label">
                  <span className="rail-name">{task.title}</span>
                  <span className="rail-sub">
                    {monitors.find((monitor) => monitor.id === task.monitorId)?.name ?? "未分配"}
                  </span>
                </span>
              </button>
            ))}
            {savedCount > 6 && (
              <button className="text-btn rail-more" onClick={onSelectSaved}>
                查看全部 {savedCount} 条
              </button>
            )}
          </div>
        )}
      </div>

      <div className="rail-foot">
        <button className="rail-item rail-quiet" onClick={onOpenDigest}>
          <span className="rail-icon" aria-hidden>☰</span>
          <span className="rail-label">今日摘要</span>
        </button>
        <button className={`rail-item rail-quiet ${view === "ops" ? "active" : ""}`} onClick={onOpenOps}>
          <span className="rail-icon" aria-hidden>▤</span>
          <span className="rail-label">运行台</span>
        </button>
        <button className={`rail-item rail-quiet ${view === "settings" ? "active" : ""}`} onClick={onOpenSettings}>
          <span className="rail-icon" aria-hidden>⚙</span>
          <span className="rail-label">设置</span>
        </button>
      </div>
    </aside>
  );
}
