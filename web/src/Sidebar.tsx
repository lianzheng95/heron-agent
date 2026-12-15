import { useEffect, useMemo, useRef, useState } from "react";
import { relativeTime } from "./shared/format";
import {
  IconBrief,
  IconChat,
  IconChevron,
  IconClock,
  IconClose,
  IconComputer,
  IconDoc,
  IconEvolve,
  IconPencil,
  IconPin,
  IconPulse,
  IconSheet,
  IconSlides,
  IconStar,
  IconSwitch,
  IconTask,
  IconUser,
  IconWatch,
} from "./LineIcons";
import type { ChatSession, Monitor, Schedule, Session, Task, TaskStatus, UserProfileSummary } from "./types";

/** Office suite apps addressable from the rail. */
export type OfficeRailApp = "docs" | "sheets" | "slides";

export type WorkspaceView =
  | "chat"
  | "tasks"
  | "workbench"
  | "office"
  | "automation"
  | "monitor"
  | "inbox"
  | "results"
  | "briefing"
  | "saved"
  | "search"
  | "ops"
  | "life"
  | "plugins"
  | "evolution"
  | "settings"
  | "users";

export type MonitorSubTab = "results" | "inbox";
export type BriefingPeriod = "day" | "week";

const COLLAPSE_KEY = "alwayson:rail:collapsed";

function loadJson(key: string): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * Left rail, top to bottom (one entry per row, monochrome line icons):
 *   新会话
 *   新任务
 *   工作台
 *   收藏
 *   ── 会话列表 ──
 *   ── 任务列表 ──
 *   ── 简报 ──
 *   (bottom-aligned) 用户菜单：用户配置 / 切换用户 / 双引擎自进化 / 运行监控台
 */
export function Sidebar({
  view,
  collapsed = false,
  activeAutomationId,
  briefingPeriod,
  briefingDailyEnabled = false,
  briefingWeeklyEnabled = false,
  monitors,
  tasks,
  schedules,
  chatSessions,
  activeChatId,
  workbenchChats,
  savedCount = 0,
  currentProfile,
  officeApp,
  onOpenOffice,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onOpenWorkbenchCatalog,
  onPinChat,
  onSelectAutomation,
  onSelectBriefing,
  onSelectSaved,
  onNewAutomation,
  onNewChat,
  onOpenOps,
  onOpenPlugins,
  onOpenEvolution,
  onOpenSettings,
  onOpenUsers,
}: {
  view: WorkspaceView;
  /** Fold the entire rail away (driven by the title-bar sidebar toggle). */
  collapsed?: boolean;
  activeAutomationId?: string;
  briefingPeriod: BriefingPeriod;
  briefingDailyEnabled?: boolean;
  briefingWeeklyEnabled?: boolean;
  monitors: Monitor[];
  tasks: Task[];
  schedules: Schedule[];
  sessions: Session[];
  chatSessions: ChatSession[];
  activeChatId?: string;
  workbenchChats: Record<string, { name: string; icon: string; scenarioName: string }>;
  resultCounts: Record<string, number>;
  inboxCount: number;
  seen: Record<string, string>;
  savedCount?: number;
  currentProfile?: string;
  profiles?: UserProfileSummary[];
  /** Active office suite app when `view === "office"`. */
  officeApp?: OfficeRailApp;
  onOpenOffice?: (app: OfficeRailApp) => void;
  onSelectChat: (id: string) => void;
  onRenameChat?: (id: string, title: string) => void;
  onDeleteChat?: (id: string) => void;
  onOpenWorkbenchCatalog: () => void;
  onNewChat: () => void;
  onPinChat: (id: string, pinned: boolean) => void;
  onSelectAutomation: (id: string) => void;
  onSelectInbox?: (monitorId?: string) => void;
  onSelectResults?: (status?: TaskStatus | "all", monitorFilter?: string) => void;
  onSelectBriefing: (period: BriefingPeriod) => void;
  onSelectSaved: () => void;
  onOpenSavedTask?: (task: Task) => void;
  onNewAutomation: () => void;
  onOpenOps: () => void;
  onOpenPlugins?: () => void;
  onOpenEvolution: () => void;
  /** 用户配置（原「模型与系统设置」）。 */
  onOpenSettings: () => void;
  /** 切换 / 新建 / 删除用户。 */
  onOpenUsers: () => void;
}) {
  const [sectionCollapsed, setSectionCollapsed] = useState<Record<string, boolean>>(() => loadJson(COLLAPSE_KEY));
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const footerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!userMenuOpen) return;
    const close = (event: MouseEvent) => {
      if (footerRef.current && !footerRef.current.contains(event.target as Node)) setUserMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [userMenuOpen]);

  const toggleSection = (key: string) => {
    setSectionCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next));
      return next;
    });
  };

  // Ordinary and workbench conversations live here; auto-spawned task result
  // feeds stay exclusively in the Tasks section below so they are not duplicated.
  const conversationList = useMemo(() => {
    return chatSessions
      .filter((s) => !(s.automationId && /^任务\s*·/.test(s.title)))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [chatSessions]);

  const taskEntries = useMemo(() => {
    return [
      ...monitors.map((m) => ({
        id: m.id,
        kind: "monitor" as const,
        name: m.name,
        enabled: m.enabled,
        sub: m.enabled ? "持续关注" : "已暂停",
      })),
      ...schedules.map((s) => ({
        id: s.id,
        kind: "schedule" as const,
        name: s.name || s.instruction.slice(0, 22),
        enabled: s.enabled,
        sub: s.timeOfDay,
      })),
    ];
  }, [monitors, schedules]);

  const runningByAutomation = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tasks) {
      if (t.status !== "running" && t.status !== "queued") continue;
      const key = t.monitorId ?? t.scheduleId;
      if (key) map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [tasks]);

  const totalSaved = savedCount || tasks.filter((t) => t.bookmarked).length;
  const userMenuViews: WorkspaceView[] = ["settings", "plugins", "users", "evolution", "ops"];

  const menuAction = (fn: () => void) => () => {
    setUserMenuOpen(false);
    fn();
  };

  // The rail keeps its data and DOM while folded; `inert` keeps the hidden
  // controls out of the tab order and the accessibility tree.
  return (
    <aside
      className={`rail rail-v3${collapsed ? " is-collapsed" : ""}`}
      aria-label="主导航"
      inert={collapsed ? true : undefined}
    >
      <div className="rail-scroll">
        {/* 1. Primary entries — one per row: 新会话 · 新任务 · 工作台 · 收藏 */}
        <nav className="rail-primary-list" aria-label="快捷入口">
          <button type="button" className="rail-line-btn" onClick={onNewChat} title="开始一段新会话">
            <IconChat size={17} className="rail-line-ico" />
            <span className="rail-line-label">新会话</span>
          </button>
          <button type="button" className="rail-line-btn" onClick={onNewAutomation} title="新建一个主动任务">
            <IconTask size={17} className="rail-line-ico" />
            <span className="rail-line-label">新任务</span>
          </button>
          <button
            type="button"
            className={`rail-line-btn ${view === "workbench" ? "active" : ""}`}
            onClick={onOpenWorkbenchCatalog}
            title="专业工作台"
          >
            <IconComputer size={17} className="rail-line-ico" />
            <span className="rail-line-label">工作台</span>
          </button>
          <button
            type="button"
            className={`rail-line-btn ${view === "saved" ? "active" : ""}`}
            onClick={onSelectSaved}
            title="收藏的对话与结果"
          >
            <IconStar size={17} className="rail-line-ico" />
            <span className="rail-line-label">收藏</span>
            {totalSaved > 0 && <span className="rail-line-count">{totalSaved}</span>}
          </button>
        </nav>

        <div className="rail-divider" role="separator" />

        {/* 2. 会话列表 */}
        <section className="rail-section">
          <div className="rail-head">
            <button type="button" className="rail-toggle" onClick={() => toggleSection("chats")}>
              <IconChevron size={12} className={`rail-chevron ${sectionCollapsed.chats ? "" : "open"}`} />
              <span>会话</span>
              <span className="rail-count">{conversationList.length}</span>
            </button>
          </div>

          {!sectionCollapsed.chats && (
            <div className="rail-list">
              {conversationList.length === 0 && (
                <button type="button" className="rail-empty-btn" onClick={onNewChat}>
                  还没有会话
                </button>
              )}
              {conversationList.slice(0, 30).map((session) => {
                const wb = workbenchChats[session.id];
                const active = activeChatId === session.id && (view === "chat" || view === "workbench");
                if (renamingId === session.id) {
                  return (
                    <div key={session.id} className="rail-rename-row">
                      <input
                        value={renameText}
                        autoFocus
                        onChange={(e) => setRenameText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && renameText.trim()) {
                            onRenameChat?.(session.id, renameText.trim());
                            setRenamingId(null);
                          } else if (e.key === "Escape") {
                            setRenamingId(null);
                          }
                        }}
                        onBlur={() => {
                          if (renameText.trim() && renameText.trim() !== session.title) {
                            onRenameChat?.(session.id, renameText.trim());
                          }
                          setRenamingId(null);
                        }}
                      />
                    </div>
                  );
                }
                const displaySessionTitle =
                  session.title === "新对话" ? "新会话" : session.title;
                return (
                  <div key={session.id} className={`rail-chat-row ${active ? "active" : ""}`}>
                    <button
                      type="button"
                      className={`rail-item ${active ? "active" : ""}`}
                      onClick={() => onSelectChat(session.id)}
                      title={wb ? `工作台 · ${wb.scenarioName}` : displaySessionTitle}
                    >
                      <span className="rail-ico" aria-hidden>
                        {wb ? <IconComputer size={14} /> : session.automationId ? <IconTask size={14} /> : <IconChat size={14} />}
                      </span>
                      <span className="rail-label">{wb ? wb.name : displaySessionTitle}</span>
                      <span className="rail-time">{relativeTime(session.updatedAt)}</span>
                    </button>
                    <div className="rail-row-ops">
                      <button
                        type="button"
                        className="rail-op-btn"
                        title={session.pinned ? "取消置顶" : "置顶"}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPinChat(session.id, !session.pinned);
                        }}
                      >
                        <IconPin size={13} className={session.pinned ? "is-on" : ""} />
                      </button>
                      {onRenameChat && !wb && (
                        <button
                          type="button"
                          className="rail-op-btn"
                          title="重命名"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenamingId(session.id);
                            setRenameText(displaySessionTitle);
                          }}
                        >
                          <IconPencil size={13} />
                        </button>
                      )}
                      {onDeleteChat && !wb && (
                        <button
                          type="button"
                          className="rail-op-btn danger"
                          title="删除会话"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (window.confirm(`删除会话「${displaySessionTitle}」？`)) {
                              onDeleteChat(session.id);
                            }
                          }}
                        >
                          <IconClose size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="rail-divider" role="separator" />

        {/* 4. 任务列表 */}
        <section className="rail-section">
          <div className="rail-head">
            <button type="button" className="rail-toggle" onClick={() => toggleSection("tasks")}>
              <IconChevron size={12} className={`rail-chevron ${sectionCollapsed.tasks ? "" : "open"}`} />
              <span>任务</span>
              <span className="rail-count">{taskEntries.length}</span>
            </button>
          </div>

          {!sectionCollapsed.tasks && (
            <div className="rail-list">
              {taskEntries.length === 0 ? (
                <button type="button" className="rail-empty-btn" onClick={onNewAutomation}>
                  还没有任务
                </button>
              ) : (
                taskEntries.slice(0, 20).map((item) => {
                  const isActive =
                    (view === "automation" || view === "monitor") && activeAutomationId === item.id;
                  const running = runningByAutomation.get(item.id) ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`rail-monitor ${isActive ? "active" : ""} ${!item.enabled ? "paused" : ""}`}
                      onClick={() => onSelectAutomation(item.id)}
                      title={`打开任务「${item.name}」`}
                    >
                      <span className={`rail-dot ${item.enabled ? "on" : ""} ${running ? "busy" : ""}`} aria-hidden />
                      <span className="rail-ico" aria-hidden>
                        {item.kind === "monitor" ? <IconWatch size={14} /> : <IconClock size={14} />}
                      </span>
                      <span className="rail-label">{item.name}</span>
                      <span className="rail-time">{running ? `执行中 ${running}` : item.sub}</span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>

        <div className="rail-divider" role="separator" />

        {/* 4. 办公应用 — the office suite (online docs / sheets / slides). */}
        <section className="rail-section">
          <div className="rail-head">
            <button type="button" className="rail-toggle" onClick={() => toggleSection("office")}>
              <IconChevron size={12} className={`rail-chevron ${sectionCollapsed.office ? "" : "open"}`} />
              <span>办公应用</span>
              <span className="rail-count">3</span>
            </button>
          </div>
          {!sectionCollapsed.office && (
            <div className="rail-primary-list">
              <button
                type="button"
                className={`rail-line-btn ${view === "office" && officeApp === "docs" ? "active" : ""}`}
                onClick={() => onOpenOffice?.("docs")}
                title="在线文档：块级写作、评论、版本与导出"
              >
                <IconDoc size={17} className="rail-line-ico" />
                <span className="rail-line-label">在线文档</span>
              </button>
              <button
                type="button"
                className={`rail-line-btn ${view === "office" && officeApp === "sheets" ? "active" : ""}`}
                onClick={() => onOpenOffice?.("sheets")}
                title="在线表格：公式、格式、图表与 Excel 兼容"
              >
                <IconSheet size={17} className="rail-line-ico" />
                <span className="rail-line-label">在线表格</span>
              </button>
              <button
                type="button"
                className={`rail-line-btn ${view === "office" && officeApp === "slides" ? "active" : ""}`}
                onClick={() => onOpenOffice?.("slides")}
                title="在线演示：版式化幻灯片，可导出 PPTX"
              >
                <IconSlides size={17} className="rail-line-ico" />
                <span className="rail-line-label">在线演示</span>
              </button>
            </div>
          )}
        </section>

        <div className="rail-divider" role="separator" />

        {/* 5. 简报 — one entry per cadence; each opens like a conversation. */}
        <section className="rail-section">
          <div className="rail-head">
            <button type="button" className="rail-toggle" onClick={() => toggleSection("briefing")}>
              <IconChevron size={12} className={`rail-chevron ${sectionCollapsed.briefing ? "" : "open"}`} />
              <span>简报</span>
              <span className="rail-count">2</span>
            </button>
          </div>
          {!sectionCollapsed.briefing && (
            <div className="rail-list">
              <button
                type="button"
                className={`rail-item ${view === "briefing" && briefingPeriod === "day" ? "active" : ""}`}
                onClick={() => onSelectBriefing("day")}
                title="打开每日简报"
              >
                <span className="rail-ico" aria-hidden>
                  <IconBrief size={14} />
                </span>
                <span className="rail-label">每日简报</span>
                <span className={`rail-time ${briefingDailyEnabled ? "" : "is-off"}`}>
                  {briefingDailyEnabled ? "已开启" : "未开启"}
                </span>
              </button>
              <button
                type="button"
                className={`rail-item ${view === "briefing" && briefingPeriod === "week" ? "active" : ""}`}
                onClick={() => onSelectBriefing("week")}
                title="打开每周简报"
              >
                <span className="rail-ico" aria-hidden>
                  <IconBrief size={14} />
                </span>
                <span className="rail-label">每周简报</span>
                <span className={`rail-time ${briefingWeeklyEnabled ? "" : "is-off"}`}>
                  {briefingWeeklyEnabled ? "已开启" : "未开启"}
                </span>
              </button>
            </div>
          )}
        </section>
      </div>

      {/* 6. Bottom-aligned user menu */}
      <div className="rail-footer" ref={footerRef}>
        {userMenuOpen && (
          <div className="rail-user-menu" role="menu">
            <div className="rail-user-menu-head">
              <strong>{currentProfile}</strong>
            </div>
            <button type="button" role="menuitem" className="rail-user-menu-item" onClick={menuAction(onOpenSettings)}>
              <IconUser size={15} />
              <span>用户配置</span>
            </button>
            {onOpenPlugins && (
              <button type="button" role="menuitem" className="rail-user-menu-item" onClick={menuAction(onOpenPlugins)}>
                <IconWatch size={15} />
                <span>插件与平台连接</span>
              </button>
            )}
            <button type="button" role="menuitem" className="rail-user-menu-item" onClick={menuAction(onOpenUsers)}>
              <IconSwitch size={15} />
              <span>切换用户</span>
            </button>
            <div className="rail-user-menu-sep" />
            <button type="button" role="menuitem" className="rail-user-menu-item" onClick={menuAction(onOpenEvolution)}>
              <IconEvolve size={15} />
              <span>双引擎自进化</span>
            </button>
            <button type="button" role="menuitem" className="rail-user-menu-item" onClick={menuAction(onOpenOps)}>
              <IconPulse size={15} />
              <span>运行监控台</span>
            </button>
          </div>
        )}
        <button
          type="button"
          className={`rail-profile-btn ${userMenuViews.includes(view) ? "active" : ""}`}
          onClick={() => setUserMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={userMenuOpen}
          title="用户配置 · 切换用户 · 自进化 · 监控台"
        >
          <span className="rail-profile-avatar">{(currentProfile || "?").slice(0, 1).toUpperCase()}</span>
          <span className="rail-profile-copy">
            <strong>{currentProfile}</strong>
          </span>
          <IconChevron size={12} className={`rail-chevron up ${userMenuOpen ? "open" : ""}`} />
        </button>
      </div>
    </aside>
  );
}
