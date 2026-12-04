import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { buildRailRows, groupRailRows, totalUnread } from "./sidebar-model";
import type { ChatSession, Monitor, Schedule, Session, Task, TaskStatus } from "./types";

export type WorkspaceView =
  | "chat"
  | "workbench"
  | "monitor"
  | "inbox"
  | "results"
  | "briefing"
  | "saved"
  | "search"
  | "ops"
  | "plugins"
  | "evolution"
  | "settings";

export type MonitorSubTab = "results" | "inbox";
export type BriefingPeriod = "day" | "week";

const COLLAPSE_KEY = "alwayson:rail:collapsed";
const GROUP_COLLAPSE_KEY = "alwayson:rail:groups";
const TASK_EXPAND_KEY = "alwayson:rail:task_expanded";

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
  activeMonitorTab,
  resultMonitorFilter = "all",
  briefingPeriod,
  monitors,
  tasks,
  schedules,
  sessions: _sessions,
  chatSessions,
  activeChatId,
  workbenchChats,
  resultCounts,
  inboxCount,
  seen,
  onSelectChat,
  onOpenWorkbenchCatalog,
  onPinChat,
  onSelectMonitor,
  onSelectMonitorTab,
  onSelectInbox,
  onSelectResults,
  onSelectBriefing,
  onSelectSaved,
  onOpenSavedTask,
  onToggleGroup,
  onBulkIntent,
  onNewMonitor,
  onNewChat,
  onOpenOps,
  onOpenPlugins,
  onOpenEvolution,
  onOpenSettings,
}: {
  view: WorkspaceView;
  activeMonitorId?: string;
  activeMonitorTab: MonitorSubTab;
  resultMonitorFilter?: string;
  briefingPeriod: BriefingPeriod;
  monitors: Monitor[];
  tasks: Task[];
  schedules: Schedule[];
  sessions: Session[];
  chatSessions: ChatSession[];
  activeChatId?: string;
  /** Workbench metadata keyed by the workbench's dedicated chat session id. */
  workbenchChats: Record<string, { name: string; icon: string; scenarioName: string }>;
  resultCounts: Record<string, number>;
  inboxCount: number;
  seen: Record<string, string>;
  onSelectChat: (id: string) => void;
  onOpenWorkbenchCatalog: () => void;
  onNewChat: () => void;
  onPinChat: (id: string, pinned: boolean) => void;
  onSelectMonitor: (id: string) => void;
  onSelectMonitorTab: (id: string, tab: MonitorSubTab) => void;
  onSelectInbox: (monitorId?: string) => void;
  onSelectResults: (status?: TaskStatus | "all", monitorFilter?: string) => void;
  onSelectBriefing: (period: BriefingPeriod) => void;
  onSelectSaved: () => void;
  onOpenSavedTask: (task: Task) => void;
  onToggleGroup: (ids: string[], enabled: boolean) => void;
  onBulkIntent: (ids: string[], text: string) => Promise<void>;
  onNewMonitor: () => void;
  onOpenOps: () => void;
  onOpenPlugins: () => void;
  onOpenEvolution: () => void;
  onOpenSettings: () => void;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadJson(COLLAPSE_KEY));
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => loadJson(GROUP_COLLAPSE_KEY));
  const [expandedTasks, setExpandedTasks] = useState<Record<string, boolean>>(() => loadJson(TASK_EXPAND_KEY));
  const [intentGroup, setIntentGroup] = useState<string | null>(null);
  const [intentDraft, setIntentDraft] = useState("");
  const [intentBusy, setIntentBusy] = useState(false);
  const [intentError, setIntentError] = useState("");

  const rows = useMemo(() => buildRailRows(monitors, tasks, seen), [monitors, tasks, seen]);
  const unread = totalUnread(rows);
  const taskCountsByMonitor = useMemo(() => {
    const map = new Map<string, number>();
    for (const task of tasks) {
      if (!task.monitorId) continue;
      map.set(task.monitorId, (map.get(task.monitorId) ?? 0) + 1);
    }
    return map;
  }, [tasks]);
  const standaloneTasks = useMemo(
    () => tasks.filter((task) => !task.monitorId && !(task.provenanceTags ?? []).includes("workbench")),
    [tasks],
  );
  const savedTasks = useMemo(() => tasks.filter((task) => task.bookmarked).reverse(), [tasks]);
  const savedCount = savedTasks.length;
  const normalChatSessions = useMemo(
    () => chatSessions.filter((session) => !workbenchChats[session.id]),
    [chatSessions, workbenchChats],
  );
  const workbenchChatSessions = useMemo(
    () => chatSessions.filter((session) => Boolean(workbenchChats[session.id])),
    [chatSessions, workbenchChats],
  );
  const groups = useMemo(() => groupRailRows(rows), [rows]);
  const showGroupHeads = groups.length > 1 || groups.some((entry) => entry.group);

  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed));
  }, [collapsed]);

  useEffect(() => {
    localStorage.setItem(GROUP_COLLAPSE_KEY, JSON.stringify(collapsedGroups));
  }, [collapsedGroups]);

  useEffect(() => {
    localStorage.setItem(TASK_EXPAND_KEY, JSON.stringify(expandedTasks));
  }, [expandedTasks]);

  const toggleSection = (key: string) => setCollapsed((current) => ({ ...current, [key]: !current[key] }));
  const toggleGroup = (key: string) => setCollapsedGroups((current) => ({ ...current, [key]: !current[key] }));
  const toggleTaskNode = (id: string) =>
    setExpandedTasks((current) => ({ ...current, [id]: !isTaskExpanded(id, current) }));

  const isTaskExpanded = (id: string, stateMap: Record<string, boolean> = expandedTasks) => {
    if (id in stateMap) return stateMap[id];
    return view === "monitor" && activeMonitorId === id;
  };

  const saveGroupIntent = async (ids: string[]) => {
    const text = intentDraft.trim();
    if (!text) return;
    setIntentBusy(true);
    setIntentError("");
    try {
      await onBulkIntent(ids, text);
      setIntentGroup(null);
      setIntentDraft("");
    } catch (error) {
      setIntentError(error instanceof Error ? error.message : String(error));
    } finally {
      setIntentBusy(false);
    }
  };

  const savedOriginLabel = (task: Task): string => {
    if (task.monitorId) return monitors.find((monitor) => monitor.id === task.monitorId)?.name ?? "关注任务";
    if (task.triggerKind === "schedule" || task.scheduleId) return "定时计划";
    if (task.triggerKind === "chat_oneoff" || task.originChatSessionId) return "对话任务";
    return task.sourceName || "手动任务";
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

  const taskHeaderBadge = unread > 0 ? <span className="rail-badge">{unread}</span> : null;

  return (
    <aside className="rail" aria-label="工作区">
      <nav className="rail-primary" aria-label="核心工作区">
        {/* 对话 */}
        <div className="rail-section">
          {sectionHead(
            "chats",
            "对话",
            null,
            <button className="rail-add" onClick={onNewChat} aria-label="新建对话" title="新建对话">＋</button>,
          )}
          {!collapsed.chats && (
            <div className="rail-list">
              {normalChatSessions.length === 0 && workbenchChatSessions.length === 0 && (
                <p className="rail-empty">还没有对话。</p>
              )}
              {normalChatSessions.map((session) => (
                <div key={session.id} className="rail-chat-row">
                  <button
                    className={`rail-item rail-chat ${activeChatId === session.id ? "active" : ""}`}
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
              {workbenchChatSessions.length > 0 && (
                <>
                  <div className="rail-chat-subhead">工作台对话</div>
                  {workbenchChatSessions.map((session) => {
                    const workbench = workbenchChats[session.id];
                    return (
                      <div key={session.id} className="rail-chat-row">
                        <button
                          className={`rail-item rail-chat rail-workbench-chat ${activeChatId === session.id ? "active" : ""}`}
                          onClick={() => onSelectChat(session.id)}
                          title={`${workbench.scenarioName} · ${session.title}`}
                        >
                          <span className="rail-icon" aria-hidden>{workbench.icon}</span>
                          <span className="rail-label">
                            <span className="rail-name">{session.title}</span>
                            <span className="rail-sub">{workbench.scenarioName} · {chatTime(session.updatedAt)}</span>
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
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>

        {/* 2. 任务（每个任务下挂载各自的收件箱与处理结果） */}
        <div className="rail-section">
          {sectionHead(
            "monitors",
            "任务",
            taskHeaderBadge,
            <div className="rail-head-actions">
              {(resultCounts.all > 0 || inboxCount > 0) && (
                <button
                  className={`text-btn rail-head-link ${(view === "results" && resultMonitorFilter !== "__standalone__") || view === "inbox" ? "is-active" : ""}`}
                  onClick={() => onSelectResults("all", "all")}
                  title="查看所有任务的结果总览"
                >
                  全部
                </button>
              )}
              <button className="rail-add" onClick={onNewMonitor} aria-label="新建关注任务" title="新建关注任务">
                ＋
              </button>
            </div>,
          )}
          {!collapsed.monitors && (
            <div className="rail-list">
              {rows.length === 0 && standaloneTasks.length === 0 && schedules.length === 0 && (
                <p className="rail-empty">还没有任务，在对话里告诉我你想持续关注什么。</p>
              )}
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
                          onClick={() =>
                            onToggleGroup(
                              entry.rows.map((row) => row.id),
                              !entry.rows.some((row) => row.enabled),
                            )
                          }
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
                            setIntentError("");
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
                        <button
                          className="text-btn"
                          onClick={() => {
                            setIntentGroup(null);
                            setIntentError("");
                          }}
                        >
                          取消
                        </button>
                      </div>
                      {intentError && <div className="config-error" role="alert">{intentError}</div>}
                    </div>
                  )}
                  {!collapsedGroups[entry.group] &&
                    entry.rows.map((row) => {
                      const active = activeMonitorId === row.id && view === "monitor";
                      const expanded = isTaskExpanded(row.id);
                      const taskTotal = taskCountsByMonitor.get(row.id) ?? 0;
                      return (
                        <div key={row.id} className={`rail-task ${expanded ? "is-expanded" : ""}`}>
                          <div className="rail-task-row">
                            <button
                              type="button"
                              className={`rail-task-caret ${expanded ? "open" : ""}`}
                              aria-label={expanded ? `收起 ${row.name}` : `展开 ${row.name}`}
                              aria-expanded={expanded}
                              onClick={() => toggleTaskNode(row.id)}
                            >
                              <span className="rail-caret" aria-hidden />
                            </button>
                            <button
                              className={`rail-item rail-monitor ${active ? "active" : ""}`}
                              onClick={() => {
                                setExpandedTasks((current) => ({ ...current, [row.id]: true }));
                                onSelectMonitor(row.id);
                              }}
                              title={row.name}
                            >
                              <span className={`rail-dot ${!row.enabled ? "paused" : row.pending ? "busy" : "live"}`} aria-hidden />
                              <span className="rail-label">
                                <span className="rail-name">{row.name}</span>
                                <span className="rail-sub">
                                  {row.enabled ? "运行中" : "已暂停"}
                                  {row.pending ? ` · 排队 ${row.pending}` : taskTotal > 0 ? ` · ${taskTotal} 条结果` : ""}
                                </span>
                              </span>
                              {row.unread > 0 && <span className="rail-badge">{row.unread}</span>}
                            </button>
                          </div>
                          {expanded && (
                            <div className="rail-task-children" role="group" aria-label={`${row.name} 子项`}>
                              <button
                                className={`rail-subitem ${active && activeMonitorTab === "inbox" ? "active" : ""}`}
                                onClick={() => onSelectMonitorTab(row.id, "inbox")}
                                title={`${row.name} 的收件箱`}
                              >
                                <span className="rail-subitem-ico" aria-hidden>▤</span>
                                <span className="rail-subitem-name">收件箱</span>
                                {row.pending > 0 && <span className="rail-count">{row.pending}</span>}
                              </button>
                              <button
                                className={`rail-subitem ${active && activeMonitorTab === "results" ? "active" : ""}`}
                                onClick={() => onSelectMonitorTab(row.id, "results")}
                                title={`${row.name} 的处理结果`}
                              >
                                <span className="rail-subitem-ico" aria-hidden>≡</span>
                                <span className="rail-subitem-name">处理结果</span>
                                {row.unread > 0 ? (
                                  <span className="rail-badge">{row.unread}</span>
                                ) : taskTotal > 0 ? (
                                  <span className="rail-count">{taskTotal}</span>
                                ) : null}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              ))}

              {/* 独立任务（定时计划 & 一次性任务） */}
              {(standaloneTasks.length > 0 || schedules.length > 0) && (
                <div className="rail-task rail-task-standalone">
                  <button
                    className={`rail-item ${view === "results" && resultMonitorFilter === "__standalone__" ? "active" : ""}`}
                    onClick={() => onSelectResults("all", "__standalone__")}
                    title="对话派发的一次性任务与定时计划产出"
                  >
                    <span className="rail-icon" aria-hidden>⏱</span>
                    <span className="rail-label">
                      <span className="rail-name">定时与一次性任务</span>
                      <span className="rail-sub">
                        {schedules.length > 0 ? `${schedules.filter((s) => s.enabled).length} 个计划` : ""}
                        {schedules.length > 0 && standaloneTasks.length > 0 ? " · " : ""}
                        {standaloneTasks.length > 0 ? `${standaloneTasks.length} 条结果` : ""}
                      </span>
                    </span>
                  </button>
                </div>
              )}

              {/* 全局收件箱轻量入口（仅在无任务或有待分派条目时给直达通道） */}
              {inboxCount > 0 && (
                <button
                  className={`rail-subitem rail-inbox-all ${view === "inbox" ? "active" : ""}`}
                  onClick={() => onSelectInbox()}
                  title="查看全部信息源的收件箱"
                >
                  <span className="rail-subitem-ico" aria-hidden>▤</span>
                  <span className="rail-subitem-name">全部收件箱</span>
                  <span className="rail-count">{inboxCount}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* 3. 简报（日报 / 周报） */}
        <div className="rail-section">
          {sectionHead("briefing", "简报")}
          {!collapsed.briefing && (
            <div className="rail-list">
              <button
                className={`rail-item ${view === "briefing" && briefingPeriod === "day" ? "active" : ""}`}
                onClick={() => onSelectBriefing("day")}
                title="查看每日摘要（日报）"
              >
                <span className="rail-icon" aria-hidden>☰</span>
                <span className="rail-label">
                  <span className="rail-name">日报</span>
                  <span className="rail-sub">今日与按天汇总</span>
                </span>
              </button>
              <button
                className={`rail-item ${view === "briefing" && briefingPeriod === "week" ? "active" : ""}`}
                onClick={() => onSelectBriefing("week")}
                title="查看每周趋势与成果（周报）"
              >
                <span className="rail-icon" aria-hidden>▦</span>
                <span className="rail-label">
                  <span className="rail-name">周报</span>
                  <span className="rail-sub">本周进展与趋势</span>
                </span>
              </button>
            </div>
          )}
        </div>

        {/* 4. 收藏 */}
        <div className="rail-section">
          {sectionHead(
            "saved",
            "收藏",
            savedCount > 0 ? <span className="rail-count">{savedCount}</span> : null,
            savedCount > 0 ? (
              <button className="text-btn" onClick={onSelectSaved} title="打开收藏夹（可排序与导出）">
                全部
              </button>
            ) : null,
          )}
          {!collapsed.saved && (
            <div className="rail-list">
              {savedTasks.length === 0 && <p className="rail-empty">还没有收藏的结果</p>}
              {savedTasks.slice(0, 6).map((task) => (
                <button
                  key={task.id}
                  className="rail-item rail-saved"
                  onClick={() => onOpenSavedTask(task)}
                  title={task.title}
                >
                  <span className="rail-icon" aria-hidden>★</span>
                  <span className="rail-label">
                    <span className="rail-name">{task.title}</span>
                    <span className="rail-sub">{savedOriginLabel(task)}</span>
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
      </nav>

      {/* 第二层：Agent 能力（装备与大脑） */}
      <div className="rail-tier rail-capabilities" aria-label="Agent 能力">
        <div className="rail-tier-label">Agent 能力</div>
        <div className="rail-tier-row">
          <button className={`rail-item rail-quiet ${view === "workbench" ? "active" : ""}`} onClick={onOpenWorkbenchCatalog}>
            <span className="rail-icon" aria-hidden>🧰</span>
            <span className="rail-label">工作台</span>
          </button>
          <button className={`rail-item rail-quiet ${view === "plugins" ? "active" : ""}`} onClick={onOpenPlugins}>
            <span className="rail-icon" aria-hidden>🧩</span>
            <span className="rail-label">插件</span>
          </button>
          <button className={`rail-item rail-quiet ${view === "evolution" ? "active" : ""}`} onClick={onOpenEvolution}>
            <span className="rail-icon" aria-hidden>🧬</span>
            <span className="rail-label">自进化</span>
          </button>
        </div>
      </div>

      {/* 第三层：系统（运维与配置） */}
      <div className="rail-foot rail-system" aria-label="系统">
        <div className="rail-tier-label">系统</div>
        <div className="rail-tier-row">
          <button className={`rail-item rail-quiet ${view === "ops" ? "active" : ""}`} onClick={onOpenOps}>
            <span className="rail-icon" aria-hidden>▤</span>
            <span className="rail-label">运行台</span>
          </button>
          <button className={`rail-item rail-quiet ${view === "settings" ? "active" : ""}`} onClick={onOpenSettings}>
            <span className="rail-icon" aria-hidden>⚙</span>
            <span className="rail-label">设置</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
