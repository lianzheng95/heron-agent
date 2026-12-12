import { useEffect, useMemo, useState } from "react";
import {
  deleteAutomation,
  ensureAutomationChat,
  runAutomationNow,
  saveSettings,
  updateAutomation,
} from "./api";
import { PluginsView } from "./PluginsView";
import { frequencyLabel, relativeTime } from "./shared/format";
import type { Bootstrap, ChatSession, Monitor, Schedule, Source } from "./types";

export type TasksHubTab = "list" | "briefing" | "plugins";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export interface TasksWorkspaceProps {
  bootstrap: Bootstrap;
  initialTab?: TasksHubTab;
  monitors: Monitor[];
  schedules: Schedule[];
  sources: Source[];
  chatSessions: ChatSession[];
  onTabChange?: (tab: TasksHubTab) => void;
  onNewAutomation: () => void;
  onOpenConfig: (automationId: string) => void;
  onOpenChat: (chatId: string) => void;
  onOpenBriefing: (period: "day" | "week") => void;
  onChanged: () => Promise<void> | void;
}

export function TasksWorkspace({
  bootstrap,
  initialTab = "list",
  monitors,
  schedules,
  sources,
  chatSessions,
  onTabChange,
  onNewAutomation,
  onOpenConfig,
  onOpenChat,
  onOpenBriefing,
  onChanged,
}: TasksWorkspaceProps) {
  const [tab, setTab] = useState<TasksHubTab>(initialTab);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "monitor" | "schedule">("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  // Briefing opt-in state synced from bootstrap.settings
  const [dailyEnabled, setDailyEnabled] = useState(Boolean(bootstrap.settings.briefingDailyEnabled));
  const [dailyTime, setDailyTime] = useState(bootstrap.settings.briefingDailyTime || "09:00");
  const [weeklyEnabled, setWeeklyEnabled] = useState(Boolean(bootstrap.settings.briefingWeeklyEnabled));
  const [weeklyDay, setWeeklyDay] = useState(
    typeof bootstrap.settings.briefingWeeklyDay === "number" ? bootstrap.settings.briefingWeeklyDay : 1,
  );
  const [weeklyTime, setWeeklyTime] = useState(bootstrap.settings.briefingWeeklyTime || "09:00");
  const [briefingBusy, setBriefingBusy] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setDailyEnabled(Boolean(bootstrap.settings.briefingDailyEnabled));
    setDailyTime(bootstrap.settings.briefingDailyTime || "09:00");
    setWeeklyEnabled(Boolean(bootstrap.settings.briefingWeeklyEnabled));
    setWeeklyDay(
      typeof bootstrap.settings.briefingWeeklyDay === "number" ? bootstrap.settings.briefingWeeklyDay : 1,
    );
    setWeeklyTime(bootstrap.settings.briefingWeeklyTime || "09:00");
  }, [
    bootstrap.settings.briefingDailyEnabled,
    bootstrap.settings.briefingDailyTime,
    bootstrap.settings.briefingWeeklyEnabled,
    bootstrap.settings.briefingWeeklyDay,
    bootstrap.settings.briefingWeeklyTime,
  ]);

  const switchTab = (next: TasksHubTab) => {
    setTab(next);
    onTabChange?.(next);
  };

  const flash = (text: string, error = false) => {
    setNotice({ text, error });
    window.setTimeout(() => setNotice(null), 4000);
  };

  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.id, s.name])), [sources]);
  const chatMap = useMemo(() => new Map(chatSessions.map((c) => [c.id, c])), [chatSessions]);

  const entries = useMemo(() => {
    const list = [
      ...monitors.map((m) => ({
        id: m.id,
        kind: "monitor" as const,
        name: m.name,
        enabled: m.enabled,
        group: m.group || "",
        description: m.intent,
        meta: m.sourceIds.map((sid) => sourceMap.get(sid) ?? sid).join(" · ") || "持续监听",
        originChatSessionId: m.originChatSessionId,
        createdAt: m.createdAt,
        lastAt: m.lastBatchAt,
      })),
      ...schedules.map((s) => ({
        id: s.id,
        kind: "schedule" as const,
        name: s.name || s.instruction.slice(0, 32),
        enabled: s.enabled,
        group: s.group || "",
        description: s.instruction,
        meta: `${frequencyLabel(s.frequency, s.weekday)} ${s.timeOfDay}`,
        originChatSessionId: s.originChatSessionId,
        createdAt: s.createdAt,
        lastAt: s.lastRunAt,
      })),
    ];
    const cleanQ = query.trim().toLowerCase();
    return list
      .filter((item) => (kindFilter === "all" ? true : item.kind === kindFilter))
      .filter((item) =>
        !cleanQ
          ? true
          : item.name.toLowerCase().includes(cleanQ) ||
            item.description.toLowerCase().includes(cleanQ) ||
            item.meta.toLowerCase().includes(cleanQ),
      )
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.createdAt.localeCompare(a.createdAt));
  }, [monitors, schedules, sourceMap, kindFilter, query]);

  const handleOpenResultChat = async (automationId: string) => {
    setBusyId(automationId);
    try {
      const session = await ensureAutomationChat(automationId);
      await onChanged();
      onOpenChat(session.id);
    } catch (err) {
      flash(err instanceof Error ? err.message : "打开任务关联对话失败", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (id: string, currentEnabled: boolean) => {
    setBusyId(id);
    try {
      await updateAutomation(id, { enabled: !currentEnabled });
      await onChanged();
      flash(currentEnabled ? "已暂停该任务" : "已启用该任务");
    } catch (err) {
      flash(err instanceof Error ? err.message : "切换状态失败", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (id: string) => {
    setBusyId(id);
    try {
      await runAutomationNow(id);
      await onChanged();
      flash("已立即触发执行，结果将直接推送至该任务的关联对话中");
    } catch (err) {
      flash(err instanceof Error ? err.message : "立即执行失败", true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`确认删除任务「${name}」？关联对话中的历史记录仍会保留。`)) return;
    setBusyId(id);
    try {
      await deleteAutomation(id);
      await onChanged();
      flash(`已删除任务「${name}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "删除失败", true);
    } finally {
      setBusyId(null);
    }
  };

  const saveBriefingPatch = async (
    patch: {
      briefingDailyEnabled?: boolean;
      briefingDailyTime?: string;
      briefingWeeklyEnabled?: boolean;
      briefingWeeklyDay?: number;
      briefingWeeklyTime?: string;
    },
    msg: string,
  ) => {
    setBriefingBusy(true);
    try {
      await saveSettings(patch);
      await onChanged();
      flash(msg);
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存简报任务设置失败", true);
    } finally {
      setBriefingBusy(false);
    }
  };

  const activeBriefingCount = (dailyEnabled ? 1 : 0) + (weeklyEnabled ? 1 : 0);

  return (
    <section className="workspace-view tasks-hub-view">
      <header className="view-head">
        <div>
          <h1>任务中心</h1>
          <p className="view-sub">
            这里只管理任务条目、简报开关与信息源插件。所有任务的执行结果均直接在对应的关联对话中呈现，不再重复堆叠结果列表。
          </p>
        </div>
        <div className="view-actions">
          <button type="button" className="primary-btn small" onClick={onNewAutomation}>
            ＋ 新建任务
          </button>
        </div>
      </header>

      <div className="tasks-hub-tabs" role="tablist" aria-label="任务中心分区">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "list"}
          className={`filter-chip ${tab === "list" ? "active" : ""}`}
          onClick={() => switchTab("list")}
        >
          ⚡ 任务条目 <span>{monitors.length + schedules.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "briefing"}
          className={`filter-chip ${tab === "briefing" ? "active" : ""}`}
          onClick={() => switchTab("briefing")}
        >
          📰 简报任务开关 <span>{activeBriefingCount}/2</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "plugins"}
          className={`filter-chip ${tab === "plugins" ? "active" : ""}`}
          onClick={() => switchTab("plugins")}
        >
          🔌 插件与信息源 <span>{sources.length}</span>
        </button>
      </div>

      {notice && <div className={`banner ${notice.error ? "error" : ""}`}>{notice.text}</div>}

      {/* TAB 1: Pure Task Entries List (No Results Clutter) */}
      {tab === "list" && (
        <div className="tasks-hub-panel">
          <div className="thread-toolbar">
            <input
              className="thread-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索任务名称、规则或信息源…"
              aria-label="搜索任务条目"
            />
            <div className="tasks-kind-filter">
              {(
                [
                  ["all", "全部"],
                  ["monitor", "持续盯盘"],
                  ["schedule", "定时计划"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`ghost-btn small ${kindFilter === key ? "is-active" : ""}`}
                  onClick={() => setKindFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="view-muted">共 {entries.length} 项任务</span>
          </div>

          {entries.length === 0 ? (
            <div className="thread-empty">
              <p>{monitors.length + schedules.length === 0 ? "还没有配置后台任务。" : "没有匹配的任务条目。"}</p>
              <p className="view-muted">
                你可以直接点击右上角「＋ 新建任务」，或者在对话中用自然语言让 Heron 帮你持续盯盘/定时执行；任务产出都会直接出现在关联对话中。
              </p>
              <button type="button" className="primary-btn small" onClick={onNewAutomation}>
                ＋ 创建第一个任务
              </button>
            </div>
          ) : (
            <div className="tasks-entry-list">
              {entries.map((entry) => {
                const linkedChat = entry.originChatSessionId ? chatMap.get(entry.originChatSessionId) : undefined;
                const isBusy = busyId === entry.id;
                return (
                  <article key={entry.id} className={`task-entry-card ${!entry.enabled ? "is-paused" : ""}`}>
                    <div className="task-entry-main">
                      <div className="task-entry-top">
                        <span className={`rail-dot ${entry.enabled ? "on" : ""}`} aria-hidden />
                        <span className="task-entry-kind">
                          {entry.kind === "monitor" ? "📡 持续盯盘" : "⏱ 定时计划"}
                        </span>
                        <strong className="task-entry-title">{entry.name}</strong>
                        {entry.group && <span className="task-entry-tag">{entry.group}</span>}
                        <span className={`thread-status ${entry.enabled ? "done" : "cancelled"}`}>
                          {entry.enabled ? "运行中" : "已暂停"}
                        </span>
                      </div>

                      <p className="task-entry-desc">{entry.description}</p>

                      <div className="task-entry-meta">
                        <span>{entry.meta}</span>
                        {entry.lastAt && <span>最近执行：{relativeTime(entry.lastAt)}</span>}
                        <span className="task-entry-chat-hint">
                          {linkedChat
                            ? `关联对话：${linkedChat.title}`
                            : "独立配置任务 · 点击查看结果将自动关联专属对话"}
                        </span>
                      </div>
                    </div>

                    <div className="task-entry-actions">
                      <button
                        type="button"
                        className="primary-btn small"
                        disabled={isBusy}
                        onClick={() => void handleOpenResultChat(entry.id)}
                        title="在关联对话中查看该任务的全部执行结果"
                      >
                        💬 {linkedChat ? "进入关联对话" : "启动结果对话"}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn small"
                        disabled={isBusy || !entry.enabled}
                        onClick={() => void handleRunNow(entry.id)}
                      >
                        ▶ 立即运行
                      </button>
                      <button
                        type="button"
                        className="ghost-btn small"
                        disabled={isBusy}
                        onClick={() => onOpenConfig(entry.id)}
                      >
                        ⚙ 配置
                      </button>
                      <button
                        type="button"
                        className={`toggle ${entry.enabled ? "on" : ""}`}
                        aria-pressed={entry.enabled}
                        aria-label={entry.enabled ? "暂停任务" : "启用任务"}
                        disabled={isBusy}
                        onClick={() => void handleToggle(entry.id, entry.enabled)}
                      >
                        <span />
                      </button>
                      <button
                        type="button"
                        className="text-btn danger"
                        disabled={isBusy}
                        onClick={() => void handleDelete(entry.id, entry.name)}
                      >
                        删除
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Opt-in Briefing Task Configuration */}
      {tab === "briefing" && (
        <div className="tasks-hub-panel">
          <div className="briefing-task-grid">
            <article className={`briefing-task-card ${dailyEnabled ? "enabled" : ""}`}>
              <div className="briefing-task-head">
                <div>
                  <span className="task-entry-kind">☀ 每日任务</span>
                  <h3>每日简报（日报）</h3>
                </div>
                <button
                  type="button"
                  className={`toggle ${dailyEnabled ? "on" : ""}`}
                  aria-pressed={dailyEnabled}
                  disabled={briefingBusy}
                  onClick={() => {
                    const next = !dailyEnabled;
                    setDailyEnabled(next);
                    void saveBriefingPatch(
                      { briefingDailyEnabled: next, briefingDailyTime: dailyTime },
                      next ? `已开启每日简报任务（每天 ${dailyTime} 自动更新）` : "已关闭每日简报任务",
                    );
                  }}
                >
                  <span />
                </button>
              </div>
              <p className="view-muted">
                开启后，Heron 将在每天指定时间自动汇总前一天各任务的产出、重点与来源脉络，并更新左侧「简报 → 日报」。
              </p>
              <p className="briefing2-hint">默认 09:00，可自行调整；到点自动汇总，错过会顺延补推一次。</p>
              <div className="briefing-task-controls">
                <label className="field" style={{ flex: 1 }}>
                  <span>每日更新时间</span>
                  <input
                    type="time"
                    value={dailyTime}
                    disabled={briefingBusy}
                    onChange={(e) => setDailyTime(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="secondary-btn small"
                  disabled={briefingBusy}
                  onClick={() =>
                    void saveBriefingPatch(
                      { briefingDailyEnabled: dailyEnabled, briefingDailyTime: dailyTime },
                      `已保存日报更新时间（${dailyTime}）`,
                    )
                  }
                >
                  保存时间
                </button>
                {dailyEnabled && (
                  <button
                    type="button"
                    className="primary-btn small"
                    onClick={() => onOpenBriefing("day")}
                  >
                    查看日报 →
                  </button>
                )}
              </div>
            </article>

            <article className={`briefing-task-card ${weeklyEnabled ? "enabled" : ""}`}>
              <div className="briefing-task-head">
                <div>
                  <span className="task-entry-kind">▦ 每周任务</span>
                  <h3>每周汇总（周报）</h3>
                </div>
                <button
                  type="button"
                  className={`toggle ${weeklyEnabled ? "on" : ""}`}
                  aria-pressed={weeklyEnabled}
                  disabled={briefingBusy}
                  onClick={() => {
                    const next = !weeklyEnabled;
                    setWeeklyEnabled(next);
                    void saveBriefingPatch(
                      {
                        briefingWeeklyEnabled: next,
                        briefingWeeklyDay: weeklyDay,
                        briefingWeeklyTime: weeklyTime,
                      },
                      next
                        ? `已开启每周汇总任务（每${WEEKDAYS[weeklyDay]} ${weeklyTime} 自动更新）`
                        : "已关闭每周汇总任务",
                    );
                  }}
                >
                  <span />
                </button>
              </div>
              <p className="view-muted">
                开启后，Heron 将按自然周汇总产出分布、近 4 周趋势对比与精选重点，并更新左侧「简报 → 周报」。
              </p>
              <p className="briefing2-hint">默认 周一 09:00，可自行调整；到点自动汇总上一自然周。</p>
              <div className="briefing-task-controls">
                <label className="field">
                  <span>每周执行日</span>
                  <select
                    value={weeklyDay}
                    disabled={briefingBusy}
                    onChange={(e) => setWeeklyDay(Number(e.target.value))}
                  >
                    {WEEKDAYS.map((label, idx) => (
                      <option key={label} value={idx}>
                        每{label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>更新时间</span>
                  <input
                    type="time"
                    value={weeklyTime}
                    disabled={briefingBusy}
                    onChange={(e) => setWeeklyTime(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="secondary-btn small"
                  disabled={briefingBusy}
                  onClick={() =>
                    void saveBriefingPatch(
                      {
                        briefingWeeklyEnabled: weeklyEnabled,
                        briefingWeeklyDay: weeklyDay,
                        briefingWeeklyTime: weeklyTime,
                      },
                      `已保存周报计划（每${WEEKDAYS[weeklyDay]} ${weeklyTime}）`,
                    )
                  }
                >
                  保存计划
                </button>
                {weeklyEnabled && (
                  <button
                    type="button"
                    className="primary-btn small"
                    onClick={() => onOpenBriefing("week")}
                  >
                    查看周报 →
                  </button>
                )}
              </div>
            </article>
          </div>
        </div>
      )}

      {/* TAB 3: Plugins & Sources merged inside Tasks */}
      {tab === "plugins" && (
        <div className="tasks-hub-plugins">
          <PluginsView refresh={() => void onChanged()} />
        </div>
      )}
    </section>
  );
}
