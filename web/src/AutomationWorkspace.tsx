import { useEffect, useMemo, useState } from "react";
import {
  cancelTask,
  cloneMonitor,
  deleteAutomation,
  downloadFile,
  getFeishuChats,
  getIntentHistory,
  getPlugins,
  restoreIntent,
  retryTask,
  runAutomationNow,
  setBookmark,
  updateAutomation,
} from "./api";
import { InboxWorkspace } from "./InboxWorkspace";
import {
  CHANNEL_OPTIONS,
  channelLabel,
  folderBasename,
  frequencyLabel,
  statusWord,
  timeLabel,
} from "./shared/format";
import type { MonitorSubTab } from "./Sidebar";
import { filterTasks } from "./thread-model";
import type {
  ChatSession,
  FeishuChatSummary,
  IntentHistoryEntry,
  Monitor,
  MonitorOutputChannel,
  PluginView,
  Schedule,
  ScheduleFrequency,
  Session,
  Source,
  Task,
  TaskStatus,
  VolumeMode,
} from "./types";
import { WorkspacePickerBar } from "./WorkspacePickerBar";
import { ProvenanceChips, sessionGroups } from "./WorkspaceViews";

export type AutomationTab = "results" | "inbox" | "settings";

export interface AutomationWorkspaceProps {
  monitor?: Monitor;
  schedule?: Schedule;
  tasks: Task[];
  sessions: Session[];
  monitors: Monitor[];
  schedules: Schedule[];
  sources: Source[];
  chatSessions: ChatSession[];
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  initialTab?: AutomationTab;
  highlightEventId?: string;
  discussed: Set<string>;
  discussedSessions: Map<string, string>;
  onTabChange?: (tab: AutomationTab) => void;
  onSelectTask: (task: Task) => void;
  onDiscuss: (task: Task) => void;
  onStartTaskChat: (automationId: string, name: string, workspaceDir?: string) => void;
  onOpenChat: (chatId: string) => void;
  onOpenAutomation: (id: string, tab?: MonitorSubTab) => void;
  onDeleted: () => void;
  onChanged: () => Promise<void> | void;
}

export function AutomationWorkspace({
  monitor,
  schedule,
  tasks,
  sessions,
  monitors,
  schedules,
  sources,
  chatSessions,
  defaultWorkspace,
  recentWorkspaces = [],
  initialTab = "results",
  highlightEventId,
  discussed,
  discussedSessions,
  onTabChange,
  onSelectTask,
  onDiscuss,
  onStartTaskChat,
  onOpenChat,
  onOpenAutomation,
  onDeleted,
  onChanged,
}: AutomationWorkspaceProps) {
  const isMonitor = Boolean(monitor);
  const item = monitor ?? schedule;
  const [tab, setTab] = useState<AutomationTab>(
    initialTab === "inbox" && !isMonitor ? "results" : initialTab,
  );
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  // Settings form state
  const [name, setName] = useState(monitor?.name ?? schedule?.name ?? schedule?.instruction.slice(0, 36) ?? "");
  const [group, setGroup] = useState(monitor?.group ?? schedule?.group ?? "");
  const [workspaceDir, setWorkspaceDir] = useState(monitor?.workspaceDir ?? schedule?.workspaceDir ?? defaultWorkspace);
  const [sourceIds, setSourceIds] = useState<string[]>(monitor?.sourceIds ?? []);
  const [intent, setIntent] = useState(monitor?.intent ?? "");
  const [volumeMode, setVolumeMode] = useState<VolumeMode>(monitor?.volume.mode ?? "continuous");
  const [instruction, setInstruction] = useState(schedule?.instruction ?? "");
  const [timeOfDay, setTimeOfDay] = useState(schedule?.timeOfDay ?? "09:00");
  const [frequency, setFrequency] = useState<ScheduleFrequency>(schedule?.frequency ?? "daily");
  const [weekday, setWeekday] = useState<number>(schedule?.weekday ?? 1);
  const [tools, setTools] = useState<string[]>(monitor?.tools ?? schedule?.tools ?? []);
  const [channel, setChannel] = useState<MonitorOutputChannel>(
    monitor?.output?.channel ?? schedule?.output?.channel ?? "local",
  );
  const [notifyMode, setNotifyMode] = useState<"always" | "approval">(
    monitor?.output?.notify ?? schedule?.output?.notify ?? "always",
  );
  const [webhookUrl, setWebhookUrl] = useState(monitor?.output?.webhookUrl ?? schedule?.output?.webhookUrl ?? "");
  const [chatId, setChatId] = useState(monitor?.output?.chatId ?? schedule?.output?.chatId ?? "");
  const [target, setTarget] = useState(monitor?.output?.target ?? schedule?.output?.target ?? "");

  const [history, setHistory] = useState<IntentHistoryEntry[]>([]);
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const [feishuChats, setFeishuChats] = useState<FeishuChatSummary[]>([]);

  useEffect(() => {
    setTab(initialTab === "inbox" && !isMonitor ? "results" : initialTab);
  }, [initialTab, isMonitor]);

  const [syncingMissing, setSyncingMissing] = useState(false);

  useEffect(() => {
    if (tab === "settings") {
      void getPlugins().then(setPlugins).catch(() => undefined);
      if (channel === "feishu") {
        void getFeishuChats().then(setFeishuChats).catch(() => undefined);
      }
      if (monitor) {
        void getIntentHistory(monitor.id).then(setHistory).catch(() => undefined);
      }
    }
  }, [tab, monitor?.id, channel]);

  useEffect(() => {
    if (item) {
      setSyncingMissing(false);
      return;
    }
    let cancelled = false;
    setSyncingMissing(true);
    Promise.resolve(onChanged())
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setSyncingMissing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item, onChanged]);

  useEffect(() => {
    if (!item) return;
    setName(monitor?.name ?? schedule?.name ?? schedule?.instruction.slice(0, 36) ?? "");
    setGroup(monitor?.group ?? schedule?.group ?? "");
    setWorkspaceDir(monitor?.workspaceDir ?? schedule?.workspaceDir ?? defaultWorkspace);
    setSourceIds(monitor?.sourceIds ?? []);
    setIntent(monitor?.intent ?? "");
    setVolumeMode(monitor?.volume.mode ?? "continuous");
    setInstruction(schedule?.instruction ?? "");
    setTimeOfDay(schedule?.timeOfDay ?? "09:00");
    setFrequency(schedule?.frequency ?? "daily");
    setWeekday(schedule?.weekday ?? 1);
    setTools(monitor?.tools ?? schedule?.tools ?? []);
    setChannel(monitor?.output?.channel ?? schedule?.output?.channel ?? "local");
    setNotifyMode(monitor?.output?.notify ?? schedule?.output?.notify ?? "always");
    setWebhookUrl(monitor?.output?.webhookUrl ?? schedule?.output?.webhookUrl ?? "");
    setChatId(monitor?.output?.chatId ?? schedule?.output?.chatId ?? "");
    setTarget(monitor?.output?.target ?? schedule?.output?.target ?? "");
  }, [item?.id, defaultWorkspace]);

  const scopedTasks = useMemo(() => {
    if (!item) return [];
    const base = isMonitor
      ? tasks.filter((t) => t.monitorId === item.id)
      : tasks.filter((t) => t.scheduleId === item.id);
    return [...base].sort((a, b) =>
      (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt),
    );
  }, [tasks, isMonitor, item]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: scopedTasks.length };
    for (const t of scopedTasks) map[t.status] = (map[t.status] ?? 0) + 1;
    return map;
  }, [scopedTasks]);

  const visibleTasks = useMemo(() => {
    const byStatus = statusFilter === "all" ? scopedTasks : scopedTasks.filter((t) => t.status === statusFilter);
    return filterTasks(byStatus, query);
  }, [scopedTasks, statusFilter, query]);

  const groups = useMemo(() => sessionGroups(visibleTasks, sessions), [visibleTasks, sessions]);

  if (!item) {
    return (
      <section className="workspace-view automation-view">
        <p className="view-muted">
          {syncingMissing ? "正在同步自动化任务…" : "该自动化任务不存在或已被删除。"}
        </p>
      </section>
    );
  }

  const switchTab = (next: AutomationTab) => {
    setTab(next);
    if (next === "results" || next === "inbox") {
      onTabChange?.(next);
    }
  };

  const flash = (text: string, error = false) => {
    setNotice({ text, error });
    window.setTimeout(() => setNotice(null), 3500);
  };

  const handleToggleEnabled = async () => {
    setBusy(true);
    try {
      await updateAutomation(item.id, { enabled: !item.enabled });
      await onChanged();
      flash(item.enabled ? "已暂停该自动化任务" : "已启用该自动化任务");
    } catch (err) {
      flash(err instanceof Error ? err.message : "操作失败", true);
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async () => {
    setBusy(true);
    try {
      const res = await runAutomationNow(item.id);
      await onChanged();
      if (res.kind === "schedule") {
        flash("已立即派发一次定时执行任务，稍后在「处理结果」查看产出");
      } else {
        flash(`已立即拉取 ${res.polled ?? 0} 个信息源，捕获 ${res.newEvents ?? 0} 条新事件`);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : "立即执行失败", true);
    } finally {
      setBusy(false);
    }
  };

  const handleClone = async () => {
    if (!monitor) return;
    setBusy(true);
    try {
      const copy = await cloneMonitor(monitor.id);
      await onChanged();
      onOpenAutomation(copy.id, "results");
      flash("已克隆自动化任务");
    } catch (err) {
      flash(err instanceof Error ? err.message : "克隆失败", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    const displayName = monitor?.name ?? schedule?.name ?? schedule?.instruction.slice(0, 30) ?? item.id;
    if (!window.confirm(`确认删除自动化任务「${displayName}」？已有历史结果仍会保留。`)) return;
    setBusy(true);
    try {
      await deleteAutomation(item.id);
      await onChanged();
      onDeleted();
    } catch (err) {
      flash(err instanceof Error ? err.message : "删除失败", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    setBusy(true);
    try {
      const output = {
        channel,
        notify: notifyMode,
        ...(channel === "webhook" && webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {}),
        ...(channel === "feishu" && chatId.trim() ? { chatId: chatId.trim() } : {}),
        ...(!["local", "webhook", "feishu"].includes(channel) && target.trim() ? { target: target.trim() } : {}),
      };
      if (monitor) {
        await updateAutomation(monitor.id, {
          name: name.trim(),
          group: group.trim(),
          workspaceDir,
          sourceIds,
          intent: intent.trim(),
          volume: {
            ...monitor.volume,
            mode: volumeMode,
          },
          tools,
          output,
        });
      } else if (schedule) {
        await updateAutomation(schedule.id, {
          name: name.trim(),
          group: group.trim(),
          workspaceDir,
          instruction: instruction.trim(),
          timeOfDay,
          frequency,
          weekday: frequency === "weekly" ? weekday : undefined,
          tools,
          output,
        });
      }
      await onChanged();
      flash("任务设置已保存，下一次触发立即生效");
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存失败", true);
    } finally {
      setBusy(false);
    }
  };

  const availableTools = plugins
    .filter((p) => p.enabled)
    .flatMap((p) =>
      p.tools.filter((t) => t.enabled).map((t) => ({ name: t.name, label: t.label, pluginName: p.name })),
    );

  const displayTitle = monitor ? monitor.name : schedule!.name || schedule!.instruction.slice(0, 42);
  const effectiveWs = item.workspaceDir || defaultWorkspace;

  return (
    <section className="workspace-view automation-view">
      <header className="view-head">
        <div>
          <div className="auto-head-badges">
            <span className="prov-chip">{isMonitor ? "📡 持续盯信息源" : "⏱ 定时主动执行"}</span>
            <span className={`thread-status ${item.enabled ? "done" : "cancelled"}`}>
              {item.enabled ? "运行中" : "已暂停"}
            </span>
            {item.group && <span className="prov-chip">分组：{item.group}</span>}
            <span className="prov-chip" title={effectiveWs}>
              📁 工作区：{folderBasename(effectiveWs)}
            </span>
            <span className="prov-chip">投递：{channelLabel(item.output?.channel)}</span>
          </div>
          <h1>{displayTitle}</h1>
          <p className="view-sub">
            {isMonitor
              ? monitor!.intent
              : `${frequencyLabel(schedule!.frequency, schedule!.weekday)} ${schedule!.timeOfDay} · 下次执行：${timeLabel(schedule!.nextAt)} · ${schedule!.instruction}`}
          </p>
        </div>

        <div className="view-actions">
          <button
            type="button"
            className="primary-btn small"
            onClick={() => onStartTaskChat(item.id, displayTitle, item.workspaceDir)}
            title="新建一段自动继承该任务工作区的对话"
          >
            💬 在此任务工作区对话
          </button>
          <button type="button" className="secondary-btn small" disabled={busy} onClick={() => void handleRunNow()}>
            ▶ 立即执行
          </button>
          <button type="button" className="secondary-btn small" disabled={busy} onClick={() => void handleToggleEnabled()}>
            {item.enabled ? "暂停" : "启用"}
          </button>
          {monitor && (
            <>
              <button type="button" className="ghost-btn small" disabled={busy} onClick={() => void handleClone()}>
                克隆
              </button>
              <button
                type="button"
                className="ghost-btn small"
                onClick={() =>
                  void downloadFile(
                    `/api/monitors/${encodeURIComponent(monitor.id)}/export`,
                    `${monitor.name}.json`,
                  )
                }
              >
                导出
              </button>
            </>
          )}
          <button type="button" className="ghost-btn small danger" disabled={busy} onClick={() => void handleDelete()}>
            删除
          </button>
        </div>
      </header>

      {notice && <div className={`banner ${notice.error ? "error" : ""}`}>{notice.text}</div>}

      <div className="result-status-bar auto-subtabs" role="tablist">
        <button
          type="button"
          className={`filter-chip ${tab === "results" ? "active" : ""}`}
          onClick={() => switchTab("results")}
        >
          处理结果 <span>{scopedTasks.length}</span>
        </button>
        {isMonitor && (
          <button
            type="button"
            className={`filter-chip ${tab === "inbox" ? "active" : ""}`}
            onClick={() => switchTab("inbox")}
          >
            收件箱
          </button>
        )}
        <button
          type="button"
          className={`filter-chip ${tab === "settings" ? "active" : ""}`}
          onClick={() => switchTab("settings")}
        >
          任务设置
        </button>
      </div>

      {tab === "results" && (
        <>
          <div className="thread-toolbar">
            <input
              className="thread-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索当前任务的标题或摘要…"
            />
            {([
              ["all", "全部"],
              ["done", "完成"],
              ["cancelled", "跳过"],
              ["failed", "失败"],
              ["running", "执行中"],
            ] as Array<[TaskStatus | "all", string]>).map(([st, label]) => (
              <button
                key={st}
                type="button"
                className={`filter-chip ${statusFilter === st ? "active" : ""}`}
                onClick={() => setStatusFilter(st)}
              >
                {label} <span>{counts[st] ?? 0}</span>
              </button>
            ))}
          </div>

          {visibleTasks.length === 0 ? (
            <div className="thread-empty">
              <p>{scopedTasks.length === 0 ? "还没有产出结果。" : "没有匹配当前筛选的结果。"}</p>
              <p className="view-muted">
                你可以点击右上角「▶ 立即执行」马上触发一次，或在「任务设置」中调整判断标准与工作区。
              </p>
            </div>
          ) : (
            <div className="results-list">
              {groups.map((grp) => (
                <section key={grp.key} className="session-group">
                  <header className="session-head">
                    <span className="session-title">{grp.label}</span>
                    <span className="session-meta">{grp.meta}</span>
                  </header>
                  {grp.tasks.map((task) => (
                    <div
                      key={task.id}
                      className="result-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectTask(task)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") onSelectTask(task);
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
                            hideMonitor={isMonitor}
                            onOpenMonitor={onOpenAutomation}
                            onOpenChat={onOpenChat}
                            onOpenInbox={() => isMonitor && switchTab("inbox")}
                          />
                          <span>{timeLabel(task.finishedAt ?? task.createdAt)}</span>
                        </span>
                        {task.summary && <span className="result-summary">{task.summary.slice(0, 160)}</span>}
                        {!task.summary && task.cancelReason && (
                          <span className="result-summary muted">跳过原因：{task.cancelReason}</span>
                        )}
                      </span>
                      <span className="result-actions">
                        <button
                          type="button"
                          className="text-btn ask-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDiscuss(task);
                          }}
                        >
                          追问
                        </button>
                        {["queued", "running"].includes(task.status) && (
                          <button
                            type="button"
                            className="text-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              void cancelTask(task.id).then(() => onChanged());
                            }}
                          >
                            取消
                          </button>
                        )}
                        {["failed", "cancelled"].includes(task.status) && (
                          <button
                            type="button"
                            className="text-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              void retryTask(task.id).then(() => onChanged());
                            }}
                          >
                            重试
                          </button>
                        )}
                      </span>
                      <button
                        type="button"
                        className={`bookmark-btn ${task.bookmarked ? "on" : ""}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void setBookmark(task.id, !task.bookmarked).then(() => onChanged());
                        }}
                      >
                        {task.bookmarked ? "★" : "☆"}
                      </button>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "inbox" && monitor && (
        <InboxWorkspace
          monitors={monitors}
          sources={sources}
          monitorId={monitor.id}
          initialEventId={highlightEventId}
          embedded
          onOpenMonitor={onOpenAutomation}
          onChanged={() => void onChanged()}
        />
      )}

      {tab === "settings" && (
        <div className="auto-settings-panel">
          <div className="auto-form-grid">
            <label className="field">
              <span>任务名称</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>分组</span>
              <input value={group} onChange={(e) => setGroup(e.target.value)} placeholder="未分组" />
            </label>
          </div>

          <div className="field">
            <span>任务专属本地工作区目录</span>
            <WorkspacePickerBar
              value={workspaceDir}
              defaultWorkspace={defaultWorkspace}
              recentWorkspaces={recentWorkspaces}
              compact
              onChange={setWorkspaceDir}
            />
          </div>

          {monitor ? (
            <>
              <div className="field">
                <span>绑定的信息源（{sourceIds.length}）</span>
                <div className="auto-source-pills">
                  {sources.map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      className={`filter-chip ${sourceIds.includes(src.id) ? "active" : ""}`}
                      onClick={() =>
                        setSourceIds((prev) =>
                          prev.includes(src.id) ? prev.filter((x) => x !== src.id) : [...prev, src.id],
                        )
                      }
                    >
                      {sourceIds.includes(src.id) ? "✓ " : ""}
                      {src.name}
                    </button>
                  ))}
                </div>
              </div>

              <label className="field">
                <span>筛选与总结标准（Intent）</span>
                <textarea rows={5} value={intent} onChange={(e) => setIntent(e.target.value)} />
              </label>

              <label className="field">
                <span>处理节奏</span>
                <select value={volumeMode} onChange={(e) => setVolumeMode(e.target.value as VolumeMode)}>
                  <option value="continuous">智能聚合（每 15 分钟批量挑选）</option>
                  <option value="immediate">实时响应（逐条立即执行）</option>
                  <option value="rate_limited">低频节流（每小时一批）</option>
                </select>
              </label>
            </>
          ) : (
            <>
              <div className="auto-form-grid">
                <label className="field">
                  <span>执行频率</span>
                  <select value={frequency} onChange={(e) => setFrequency(e.target.value as ScheduleFrequency)}>
                    <option value="daily">每天</option>
                    <option value="weekdays">工作日</option>
                    <option value="weekly">每周</option>
                    <option value="once">单次</option>
                  </select>
                </label>
                <label className="field">
                  <span>执行时间</span>
                  <input type="time" value={timeOfDay} onChange={(e) => setTimeOfDay(e.target.value)} />
                </label>
                {frequency === "weekly" && (
                  <label className="field">
                    <span>星期</span>
                    <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                      <option value={1}>周一</option>
                      <option value={2}>周二</option>
                      <option value={3}>周三</option>
                      <option value={4}>周四</option>
                      <option value={5}>周五</option>
                      <option value={6}>周六</option>
                      <option value={0}>周日</option>
                    </select>
                  </label>
                )}
              </div>
              <label className="field">
                <span>定时执行指令</span>
                <textarea rows={5} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
              </label>
            </>
          )}

          <div className="auto-form-grid">
            <label className="field">
              <span>投递通道</span>
              <select value={channel} onChange={(e) => setChannel(e.target.value)}>
                {CHANNEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>外发策略</span>
              <select
                value={notifyMode}
                onChange={(e) => setNotifyMode(e.target.value as "always" | "approval")}
              >
                <option value="always">直接投递</option>
                <option value="approval">先进入待审批队列</option>
              </select>
            </label>
          </div>

          {channel === "feishu" && (
            <label className="field">
              <span>飞书目标群 / 会话</span>
              {feishuChats.length > 0 ? (
                <select value={chatId} onChange={(e) => setChatId(e.target.value)}>
                  <option value="">使用飞书插件默认会话</option>
                  {feishuChats.map((c) => (
                    <option key={c.chatId} value={c.chatId}>
                      {c.name} ({c.chatId})
                    </option>
                  ))}
                </select>
              ) : (
                <input value={chatId} onChange={(e) => setChatId(e.target.value)} placeholder="留空使用默认会话" />
              )}
            </label>
          )}
          {channel === "webhook" && (
            <label className="field">
              <span>Webhook URL</span>
              <input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} />
            </label>
          )}
          {!["local", "feishu", "webhook"].includes(channel) && (
            <label className="field">
              <span>目标会话 ID（可选）</span>
              <input value={target} onChange={(e) => setTarget(e.target.value)} />
            </label>
          )}

          {availableTools.length > 0 && (
            <div className="field">
              <span>授权额外插件工具（已选 {tools.length}）</span>
              <div className="auto-source-pills">
                {availableTools.slice(0, 32).map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    className={`filter-chip ${tools.includes(t.name) ? "active" : ""}`}
                    onClick={() =>
                      setTools((prev) =>
                        prev.includes(t.name) ? prev.filter((x) => x !== t.name) : [...prev, t.name],
                      )
                    }
                  >
                    {tools.includes(t.name) ? "✓ " : ""}
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="auto-settings-actions">
            <button type="button" className="primary-btn" disabled={busy} onClick={() => void handleSaveSettings()}>
              {busy ? "保存中…" : "保存任务设置"}
            </button>
          </div>

          {monitor && history.length > 0 && (
            <section className="auto-history-block">
              <h3>判断标准历史版本（{history.length}）</h3>
              <div className="auto-history-list">
                {history.slice(0, 8).map((entry) => (
                  <div key={entry.id} className="auto-history-item">
                    <div>
                      <small>{timeLabel(entry.createdAt)} · 来源：{entry.source}</small>
                      <p>{entry.intent}</p>
                    </div>
                    <button
                      type="button"
                      className="secondary-btn small"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const restored = await restoreIntent(monitor.id, entry.id);
                          setIntent(restored.intent);
                          await onChanged();
                          flash("已回滚到该历史版本");
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      恢复此版本
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  );
}
