import { useEffect, useMemo, useState } from "react";
import {
  cancelTask,
  cloneAutomation,
  deleteAutomation,
  downloadFile,
  getAutomationHistory,
  getPlugins,
  getShoppingSessions,
  loginShoppingSession,
  pollSource,
  restoreAutomationHistory,
  retryTask,
  setBookmark,
  updateAutomation,
  updateSource,
} from "./api";
import { InboxWorkspace } from "./InboxWorkspace";
import {
  channelLabel,
  frequencyLabel,
  statusWord,
  timeLabel,
} from "./shared/format";
import type { MonitorSubTab } from "./Sidebar";
import { filterTasks } from "./thread-model";
import type {
  ChatSession,
  IntentHistoryEntry,
  Monitor,
  MonitorOutput,
  MonitorOutputChannel,
  PluginView,
  Schedule,
  ScheduleFrequency,
  Session,
  ShoppingPlatform,
  ShoppingSessionsMap,
  Source,
  Task,
  TaskConfigSnapshot,
  TaskStatus,
  VolumeMode,
  VolumePolicy,
} from "./types";
import { WorkspacePickerBar } from "./WorkspacePickerBar";
import { ProvenanceChips, safeExternalUrl, sessionGroups } from "./WorkspaceViews";

const HISTORY_SOURCE_LABEL: Record<string, string> = {
  manual: "手动保存",
  chat: "会话修改",
  onboarding: "初始配置",
  template: "模板创建",
  clone: "克隆任务",
  import: "导入配置",
  restore: "历史恢复",
  evolution: "自进化更新",
};

const BUILTIN_TOOL_LABELS: Record<string, string> = {
  fetch_url: "网页正文抓取",
  web_search: "联网搜索",
  recall_memory: "长期记忆检索",
  remember_fact: "写入长期记忆",
  read_profile: "读取用户画像",
  read_workspace_file: "读取工作目录文件",
  write_workspace_file: "写入工作目录文件",
  list_workspace_files: "浏览工作目录",
};

function splitIntervalMinutes(totalMinutes?: number): { amount: number; unit: "minutes" | "hours" } {
  const safe = typeof totalMinutes === "number" && totalMinutes > 0 ? Math.round(totalMinutes) : 30;
  if (safe >= 60 && safe % 60 === 0) {
    return { amount: safe / 60, unit: "hours" };
  }
  return { amount: safe, unit: "minutes" };
}

function formatMonitorCadence(volume?: VolumePolicy): string {
  if (!volume || volume.mode === "immediate") return "实时响应";
  if (volume.mode === "rate_limited") {
    const mins = Math.max(1, Math.round(volume.minIntervalMinutes || 30));
    const unitText = mins >= 60 && mins % 60 === 0 ? `${mins / 60} 小时` : `${mins} 分钟`;
    return `触发响应（每 ${unitText}）`;
  }
  return "智能合并";
}

function formatDeliveryChannelReadonly(output?: MonitorOutput): string {
  const ch = output?.channel ?? "local";
  if (!ch || ch === "local") return "应用内通知";
  if (ch === "feishu") {
    return output?.chatId ? `通过飞书通知（会话 ID：${output.chatId}）` : "通过飞书通知（默认会话）";
  }
  if (ch === "webhook") {
    return output?.webhookUrl ? `通过 Webhook 通知（${output.webhookUrl}）` : "通过 Webhook 通知";
  }
  const label = channelLabel(ch);
  return output?.target ? `通过 ${label} 通知（会话 ID：${output.target}）` : `通过 ${label} 通知`;
}

function rushStockBadge(state?: string): { label: string; tone: "ok" | "warn" | "neutral" } {
  switch (state) {
    case "in_stock":
      return { label: "🎉 已检测到现货 · 触发自动加购", tone: "ok" };
    case "out_of_stock":
      return { label: "📦 当前无货/售罄 · 静默高频盯加货中", tone: "neutral" };
    case "pre_sale":
      return { label: "⏰ 预约/待开抢 · 持续盯放货中", tone: "neutral" };
    case "login_required":
      return { label: "🔒 待扫码连接平台登录态", tone: "warn" };
    case "rate_limited":
      return { label: "🛡️ 平台频控拦截 · 待扫码验证或下轮重试", tone: "warn" };
    case "unknown":
      return { label: "🔍 已连通 · 持续复核库存中", tone: "neutral" };
    default:
      return { label: "⏳ 等待首轮加货巡检", tone: "neutral" };
  }
}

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
  const [descExpanded, setDescExpanded] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  // Settings form state
  const initialInterval = splitIntervalMinutes(monitor?.volume.minIntervalMinutes);
  const [name, setName] = useState(monitor?.name ?? schedule?.name ?? schedule?.instruction.slice(0, 36) ?? "");
  const [workspaceDir, setWorkspaceDir] = useState(monitor?.workspaceDir ?? schedule?.workspaceDir ?? defaultWorkspace);
  const [intent, setIntent] = useState(monitor?.intent ?? "");
  const [volumeMode, setVolumeMode] = useState<VolumeMode>(monitor?.volume.mode ?? "continuous");
  const [freqAmount, setFreqAmount] = useState<number>(initialInterval.amount);
  const [freqUnit, setFreqUnit] = useState<"minutes" | "hours">(initialInterval.unit);
  const [instruction, setInstruction] = useState(schedule?.instruction ?? "");
  const [timeOfDay, setTimeOfDay] = useState(schedule?.timeOfDay ?? "09:00");
  const [frequency, setFrequency] = useState<ScheduleFrequency>(schedule?.frequency ?? "daily");
  const [weekday, setWeekday] = useState<number>(schedule?.weekday ?? 1);
  const [notifyMode, setNotifyMode] = useState<"always" | "approval">(
    monitor?.output?.notify ?? schedule?.output?.notify ?? "always",
  );

  const [history, setHistory] = useState<IntentHistoryEntry[]>([]);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const rushSources = useMemo(
    () =>
      monitor
        ? sources.filter(
            (source) =>
              monitor.sourceIds.includes(source.id) &&
              (source.type === "jd" || source.type === "taobao") &&
              (source.config.mode ?? "rush") === "rush",
          )
        : [],
    [sources, monitor],
  );
  const rushSignature = useMemo(
    () =>
      rushSources
        .map((s) => `${s.id}:${s.config.rushCheckCount ?? 0}:${s.config.rushSessionConnected ?? ""}`)
        .join("|"),
    [rushSources],
  );
  const [shoppingSessions, setShoppingSessions] = useState<ShoppingSessionsMap | null>(null);
  const [rushBusy, setRushBusy] = useState<string>("");
  const [editingRushSourceId, setEditingRushSourceId] = useState<string | null>(null);
  const [rushUrlDraft, setRushUrlDraft] = useState<string>("");

  useEffect(() => {
    if (!rushSources.length) return;
    let cancelled = false;
    void getShoppingSessions()
      .then((s) => {
        if (!cancelled) setShoppingSessions(s);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [rushSources.length, rushSignature]);

  useEffect(() => {
    setTab(initialTab === "inbox" && !isMonitor ? "results" : initialTab);
  }, [initialTab, isMonitor]);

  const [syncingMissing, setSyncingMissing] = useState(false);

  useEffect(() => {
    if (tab === "settings" && item) {
      void getPlugins().then(setPlugins).catch(() => undefined);
      void getAutomationHistory(item.id).then(setHistory).catch(() => undefined);
    }
  }, [tab, item?.id]);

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
    const nextInterval = splitIntervalMinutes(monitor?.volume.minIntervalMinutes);
    setDescExpanded(false);
    setExpandedHistoryId(null);
    setName(monitor?.name ?? schedule?.name ?? schedule?.instruction.slice(0, 36) ?? "");
    setWorkspaceDir(monitor?.workspaceDir ?? schedule?.workspaceDir ?? defaultWorkspace);
    setIntent(monitor?.intent ?? "");
    setVolumeMode(monitor?.volume.mode ?? "continuous");
    setFreqAmount(nextInterval.amount);
    setFreqUnit(nextInterval.unit);
    setInstruction(schedule?.instruction ?? "");
    setTimeOfDay(schedule?.timeOfDay ?? "09:00");
    setFrequency(schedule?.frequency ?? "daily");
    setWeekday(schedule?.weekday ?? 1);
    setNotifyMode(monitor?.output?.notify ?? schedule?.output?.notify ?? "always");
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
      flash(item.enabled ? "已停止该任务" : "已开始运行该任务");
    } catch (err) {
      flash(err instanceof Error ? err.message : "操作失败", true);
    } finally {
      setBusy(false);
    }
  };

  const handleClone = async () => {
    setBusy(true);
    try {
      const copy = await cloneAutomation(item.id);
      await onChanged();
      onOpenAutomation(copy.id, "results");
      flash("已克隆任务（默认处于已停止状态）");
    } catch (err) {
      flash(err instanceof Error ? err.message : "克隆失败", true);
    } finally {
      setBusy(false);
    }
  };

  const handleExportResults = () => {
    const param = isMonitor
      ? `monitorId=${encodeURIComponent(item.id)}`
      : `scheduleId=${encodeURIComponent(item.id)}`;
    const safeName = (monitor ? monitor.name : schedule!.name || "定时任务").replace(/[\\/:*?"<>|]+/g, "-");
    void downloadFile(`/api/export?format=md&${param}`, `${safeName}-结果.md`).catch((err: unknown) => {
      flash(err instanceof Error ? err.message : "导出结果失败", true);
    });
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
      const existingOutput = monitor?.output ?? schedule?.output;
      const existingChannel: MonitorOutputChannel = existingOutput?.channel ?? "local";
      const output: MonitorOutput = {
        channel: existingChannel,
        notify: notifyMode,
        ...(existingOutput?.webhookUrl ? { webhookUrl: existingOutput.webhookUrl } : {}),
        ...(existingOutput?.chatId ? { chatId: existingOutput.chatId } : {}),
        ...(existingOutput?.target ? { target: existingOutput.target } : {}),
      };
      if (monitor) {
        const computedMinutes =
          volumeMode === "rate_limited"
            ? Math.max(1, Math.min(10_080, Math.round((Number(freqAmount) || 1) * (freqUnit === "hours" ? 60 : 1))))
            : monitor.volume.minIntervalMinutes;
        await updateAutomation(monitor.id, {
          name: name.trim(),
          workspaceDir,
          intent: intent.trim(),
          volume: {
            ...monitor.volume,
            mode: volumeMode,
            minIntervalMinutes: computedMinutes,
          },
          output,
        });
      } else if (schedule) {
        await updateAutomation(schedule.id, {
          name: name.trim(),
          workspaceDir,
          instruction: instruction.trim(),
          timeOfDay,
          frequency,
          weekday: frequency === "weekly" ? weekday : undefined,
          output,
        });
      }
      await onChanged();
      const refreshedHistory = await getAutomationHistory(item.id).catch(() => history);
      setHistory(refreshedHistory);
      flash("任务配置已保存");
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存失败", true);
    } finally {
      setBusy(false);
    }
  };

  const toolLabelMap = useMemo(() => {
    const map = new Map<string, string>(Object.entries(BUILTIN_TOOL_LABELS));
    for (const p of plugins) {
      for (const t of p.tools) {
        map.set(t.name, t.label || t.name);
      }
    }
    return map;
  }, [plugins]);

  const sourceNameMap = useMemo(() => new Map(sources.map((s) => [s.id, s.name])), [sources]);

  const formatToolsReadonly = (toolIds?: string[]): string => {
    if (!toolIds || toolIds.length === 0) {
      return "由 Heron 根据任务内容自动调度所需工具";
    }
    return toolIds.map((id) => toolLabelMap.get(id) ?? id).join(" · ");
  };

  const formatSourcesReadonly = (ids?: string[], fallbackNames?: string[]): string => {
    if (!isMonitor && (!ids || ids.length === 0)) {
      return "按定时计划主动触发，无需外部订阅源";
    }
    if (fallbackNames && fallbackNames.length > 0) {
      return fallbackNames.join(" · ");
    }
    const names = (ids ?? []).map((sid) => sourceNameMap.get(sid) ?? sid).filter(Boolean);
    return names.length > 0 ? names.join(" · ") : "按任务内容自动匹配信息源";
  };

  const renderSnapshotDetails = (entry: IntentHistoryEntry) => {
    const snap: TaskConfigSnapshot | undefined = entry.snapshot;
    const isSchedSnap = snap?.kind === "schedule" || (!isMonitor && snap?.kind !== "monitor");
    const snapCadence = isSchedSnap
      ? `${frequencyLabel(snap?.frequency ?? schedule?.frequency, snap?.weekday ?? schedule?.weekday)} ${
          snap?.timeOfDay ?? schedule?.timeOfDay ?? ""
        }`.trim()
      : formatMonitorCadence(snap?.volume ?? monitor?.volume);
    const snapContent = snap?.intent ?? snap?.instruction ?? entry.intent;
    const snapSources = isSchedSnap
      ? "按定时计划主动触发，无需外部订阅源"
      : formatSourcesReadonly(snap?.sourceIds ?? monitor?.sourceIds, snap?.sourceNames);
    const snapTools = formatToolsReadonly(snap?.tools ?? monitor?.tools ?? schedule?.tools);
    const snapOutput = snap?.output ?? monitor?.output ?? schedule?.output;

    return (
      <dl className="auto-history-detail">
        <div className="auto-history-detail-row">
          <dt>任务名称</dt>
          <dd>{snap?.name || displayTitle}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>工作目录</dt>
          <dd>{snap?.workspaceDir || defaultWorkspace || "默认工作目录"}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>任务内容</dt>
          <dd>{snapContent}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>处理节奏</dt>
          <dd>{snapCadence}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>信息源</dt>
          <dd>{snapSources}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>关联工具</dt>
          <dd>{snapTools}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>通知方式</dt>
          <dd>{formatDeliveryChannelReadonly(snapOutput)}</dd>
        </div>
        <div className="auto-history-detail-row">
          <dt>外发策略</dt>
          <dd>{snapOutput?.notify === "approval" ? "审批后投递" : "直接投递"}</dd>
        </div>
      </dl>
    );
  };

  const displayTitle = monitor ? monitor.name : schedule!.name || schedule!.instruction.slice(0, 42);
  const fullDescription = isMonitor
    ? monitor!.intent
    : `${frequencyLabel(schedule!.frequency, schedule!.weekday)} ${schedule!.timeOfDay} 执行 · ${schedule!.instruction}`;
  const descChars = Array.from(fullDescription);
  const isLongDesc = descChars.length > 100;
  const visibleDescription =
    !isLongDesc || descExpanded ? fullDescription : `${descChars.slice(0, 100).join("")}…`;

  return (
    <section className="workspace-view automation-view">
      {/* 1. Top-most action bar */}
      <div className="auto-top-bar" role="toolbar" aria-label="任务操作">
        <button
          type="button"
          className={`secondary-btn small ${tab === "settings" ? "is-active" : ""}`}
          aria-pressed={tab === "settings"}
          onClick={() => switchTab(tab === "settings" ? "results" : "settings")}
        >
          {tab === "settings" ? "← 返回结果" : "任务配置"}
        </button>
        <button
          type="button"
          className="secondary-btn small"
          onClick={() => onStartTaskChat(item.id, displayTitle, item.workspaceDir)}
          title="在当前任务工作区内开启一段新会话"
        >
          在任务内新会话
        </button>
        <button
          type="button"
          className={`auto-toggle-btn small ${item.enabled ? "is-pause" : "is-start"}`}
          disabled={busy}
          onClick={() => void handleToggleEnabled()}
        >
          {item.enabled ? "暂停" : "开始"}
        </button>
        <button
          type="button"
          className="secondary-btn small"
          disabled={busy}
          onClick={() => void handleClone()}
          title="复制当前任务配置，新任务默认处于已停止状态"
        >
          克隆任务
        </button>
        <button
          type="button"
          className="secondary-btn small"
          disabled={busy}
          onClick={handleExportResults}
        >
          导出结果
        </button>
        <button
          type="button"
          className="auto-delete-btn small"
          disabled={busy}
          onClick={() => void handleDelete()}
        >
          删除任务
        </button>
      </div>

      {/* 2. Task title + single status capsule (+ collapsible 100-char description on results view only) */}
      <header className="auto-desc-block">
        <div className="auto-title-row">
          <h1>{displayTitle}</h1>
          <span className={`auto-state-pill ${item.enabled ? "is-running" : "is-stopped"}`}>
            {item.enabled ? "进行中" : "已停止"}
          </span>
        </div>
        {tab !== "settings" && (
          <p className="auto-desc-copy">
            <span>{visibleDescription}</span>
            {isLongDesc && (
              <button
                type="button"
                className="auto-desc-expand"
                aria-expanded={descExpanded}
                onClick={() => setDescExpanded((prev) => !prev)}
              >
                {descExpanded ? "收起" : "展开"}
              </button>
            )}
          </p>
        )}
      </header>

      {notice && <div className={`banner ${notice.error ? "error" : ""}`}>{notice.text}</div>}

      {tab !== "settings" && rushSources.length > 0 && (
        <section className="shopping-session-box" data-testid="monitor-rush-panel">
          <div className="shopping-session-head">
            <strong>⚡ 常驻抢购 · 平台连接与实时盯加货状态</strong>
            <span className="shopping-badge neutral">无货静默蹲守 · 放货自动加购提醒（严禁自动支付）</span>
          </div>
          <div className="monitor-rush-panel">
            {rushSources.map((src) => {
              const platform = src.type as ShoppingPlatform;
              const platformLabel = platform === "jd" ? "京东" : "淘宝 / 天猫";
              const session = platform === "jd" ? shoppingSessions?.jd : shoppingSessions?.taobao;
              const isConnected = Boolean(session?.connected || src.config.rushSessionConnected);
              const stockBadge = rushStockBadge(
                typeof src.config.lastRushStockState === "string"
                  ? src.config.lastRushStockState
                  : !isConnected
                    ? "login_required"
                    : undefined,
              );
              const safeProductHref =
                typeof src.config.productUrl === "string" && src.config.productUrl.trim()
                  ? safeExternalUrl(src.config.productUrl.trim())
                  : undefined;
              const targetFallback =
                [src.config.shopName, src.config.keyword].filter(Boolean).join(" · ") || src.name;
              return (
                <div key={src.id} className="monitor-rush-card" data-testid={`monitor-rush-card-${platform}`}>
                  <div className="monitor-rush-card-head">
                    <div className="monitor-rush-badges">
                      <strong>{platformLabel} · {src.name}</strong>
                      <span
                        className={`shopping-badge ${isConnected ? "ok" : "warn"}`}
                        data-testid={`monitor-rush-conn-${platform}`}
                      >
                        {isConnected
                          ? `已连接登录态${session?.accountHint ? ` (${session.accountHint})` : ""}`
                          : "未扫码连接"}
                      </span>
                      <span
                        className={`shopping-badge ${stockBadge.tone}`}
                        data-testid={`monitor-rush-stock-${platform}`}
                      >
                        {stockBadge.label}
                      </span>
                    </div>
                    <div className="shopping-session-actions">
                      <button
                        type="button"
                        className={
                          !isConnected || src.config.lastRushStockState === "rate_limited"
                            ? "primary-btn small"
                            : "ghost-btn small"
                        }
                        data-testid={`monitor-rush-login-btn-${platform}`}
                        disabled={rushBusy !== ""}
                        onClick={() => {
                          if (rushBusy) return;
                          setRushBusy(`login:${platform}`);
                          const verifyTarget =
                            src.config.lastRushStockState === "rate_limited" ? safeProductHref : undefined;
                          void loginShoppingSession(platform, 120_000, verifyTarget)
                            .then(async (res) => {
                              setShoppingSessions(res.sessions);
                              flash(res.message, !res.connected);
                              await onChanged();
                            })
                            .catch((err: unknown) => {
                              flash(err instanceof Error ? err.message : "扫码连接失败", true);
                            })
                            .finally(() => setRushBusy(""));
                        }}
                      >
                        {rushBusy === `login:${platform}`
                          ? "⏳ 请在弹出窗口完成扫码/验证…"
                          : src.config.lastRushStockState === "rate_limited"
                            ? "🛡️ 打开网页手动验证恢复"
                            : isConnected
                              ? "🔄 重新扫码"
                              : `🔑 扫码登录${platform === "jd" ? "京东" : "淘宝"}`}
                      </button>
                      <button
                        type="button"
                        className="ghost-btn small"
                        data-testid={`monitor-rush-bind-btn-${platform}`}
                        disabled={rushBusy !== ""}
                        onClick={() => {
                          if (editingRushSourceId === src.id) {
                            setEditingRushSourceId(null);
                          } else {
                            setEditingRushSourceId(src.id);
                            setRushUrlDraft(typeof src.config.productUrl === "string" ? src.config.productUrl : "");
                          }
                        }}
                      >
                        {editingRushSourceId === src.id ? "取消" : safeProductHref ? "修改单品链接" : "🔗 粘贴单品链接"}
                      </button>
                      <button
                        type="button"
                        className="secondary-btn small"
                        data-testid={`monitor-rush-poll-btn-${platform}`}
                        disabled={rushBusy !== ""}
                        onClick={() => {
                          if (rushBusy) return;
                          setRushBusy(`poll:${src.id}`);
                          void pollSource(src.id)
                            .then(async (r) => {
                              flash(
                                r.newEvents
                                  ? `🎉 检测到「${src.name}」加货/状态命中，已触发加购提醒！`
                                  : `已完成「${src.name}」实时加货巡检（无货期间保持静默不刷屏）。`,
                              );
                              await onChanged();
                            })
                            .catch((err: unknown) => {
                              flash(err instanceof Error ? err.message : "巡检失败", true);
                            })
                            .finally(() => setRushBusy(""));
                        }}
                      >
                        {rushBusy === `poll:${src.id}` ? "巡检中…" : "🔄 立即查加货"}
                      </button>
                    </div>
                  </div>
                  {editingRushSourceId === src.id && (
                    <div className="plugin-source-edit-row" data-testid={`monitor-rush-url-editor-${platform}`}>
                      <input
                        value={rushUrlDraft}
                        onChange={(e) => setRushUrlDraft(e.target.value)}
                        placeholder={
                          platform === "jd"
                            ? "粘贴京东单品页或手机京东分享链接（如 https://item.jd.com/10170210531182.html）"
                            : "粘贴淘宝/天猫单品链接（如 https://detail.tmall.com/item.htm?id=...）"
                        }
                      />
                      <button
                        type="button"
                        className="primary-btn small"
                        data-testid={`monitor-rush-url-save-${platform}`}
                        disabled={rushBusy !== "" || !rushUrlDraft.trim()}
                        onClick={() => {
                          const raw = rushUrlDraft.trim();
                          if (!raw) return;
                          setRushBusy(`bind:${src.id}`);
                          void updateSource(src.id, { productUrl: raw, resetSeen: true })
                            .then(async () => {
                              setEditingRushSourceId(null);
                              await pollSource(src.id).catch(() => undefined);
                              flash(`已锁定「${src.name}」单品链接并启动每 30 秒加货巡检。`);
                              await onChanged();
                            })
                            .catch((err: unknown) => {
                              flash(err instanceof Error ? err.message : "单品链接保存失败", true);
                            })
                            .finally(() => setRushBusy(""));
                        }}
                      >
                        保存并立即查库存
                      </button>
                    </div>
                  )}
                  <p className="monitor-rush-meta">
                    {safeProductHref ? (
                      <>
                        已锁定单品：
                        <a href={safeProductHref} target="_blank" rel="noreferrer">
                          {typeof src.config.lastRushTitle === "string" && src.config.lastRushTitle.trim()
                            ? src.config.lastRushTitle
                            : safeProductHref}
                        </a>
                        {typeof src.config.lastRushPrice === "number" && src.config.lastRushPrice > 0
                          ? `（¥${src.config.lastRushPrice}）`
                          : ""}
                      </>
                    ) : (
                      <>目标商品：{targetFallback}（扫码连接后首轮巡检免 Key 自动搜索并锁定单品链接）</>
                    )}
                  </p>
                  <p className="monitor-rush-meta">
                    每 {Number(src.config.pollSeconds) || 30} 秒自动查加货 · 已累计巡检{" "}
                    <strong>{Number(src.config.rushCheckCount) || 0}</strong> 次
                    {typeof src.config.lastRushCheckAt === "string" && src.config.lastRushCheckAt
                      ? ` · 最近检查 ${new Date(src.config.lastRushCheckAt).toLocaleTimeString("zh-CN", {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}`
                      : ""}
                    {typeof src.config.lastRushDetail === "string" && src.config.lastRushDetail
                      ? ` · ${src.config.lastRushDetail}`
                      : ""}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {tab !== "settings" && isMonitor && (
        <div className="result-status-bar auto-subtabs" role="tablist">
          <button
            type="button"
            className={`filter-chip ${tab === "results" ? "active" : ""}`}
            onClick={() => switchTab("results")}
          >
            处理结果 <span>{scopedTasks.length}</span>
          </button>
          <button
            type="button"
            className={`filter-chip ${tab === "inbox" ? "active" : ""}`}
            onClick={() => switchTab("inbox")}
          >
            收件箱
          </button>
        </div>
      )}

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
          <div className="auto-config-row">
            <label className="auto-config-label" htmlFor="auto-cfg-name">
              任务名称
            </label>
            <div className="auto-config-value">
              <input
                id="auto-cfg-name"
                className="auto-clean-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          </div>

          <div className="auto-config-row">
            <span className="auto-config-label">工作目录</span>
            <div className="auto-config-value">
              <WorkspacePickerBar
                value={workspaceDir}
                defaultWorkspace={defaultWorkspace}
                recentWorkspaces={recentWorkspaces}
                onChange={setWorkspaceDir}
              />
            </div>
          </div>

          <div className="auto-config-row">
            <label className="auto-config-label" htmlFor="auto-cfg-content">
              任务内容
            </label>
            <div className="auto-config-value">
              {monitor ? (
                <textarea
                  id="auto-cfg-content"
                  className="auto-clean-textarea"
                  rows={4}
                  value={intent}
                  onChange={(e) => setIntent(e.target.value)}
                />
              ) : (
                <textarea
                  id="auto-cfg-content"
                  className="auto-clean-textarea"
                  rows={4}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                />
              )}
            </div>
          </div>

          {monitor ? (
            <>
              <div className="auto-config-row">
                <span className="auto-config-label">处理节奏</span>
                <div className="auto-config-value">
                  <div className="auto-seg-group" role="radiogroup" aria-label="处理节奏">
                    {(
                      [
                        ["immediate", "实时响应"],
                        ["rate_limited", "触发响应"],
                        ["continuous", "智能合并"],
                      ] as Array<[VolumeMode, string]>
                    ).map(([modeKey, modeLabel]) => (
                      <button
                        key={modeKey}
                        type="button"
                        role="radio"
                        aria-checked={volumeMode === modeKey}
                        className={`auto-seg-btn ${volumeMode === modeKey ? "is-active" : ""}`}
                        onClick={() => setVolumeMode(modeKey)}
                      >
                        {modeLabel}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {volumeMode === "rate_limited" && (
                <div className="auto-config-row">
                  <span className="auto-config-label">触发频率</span>
                  <div className="auto-config-value auto-freq-line">
                    <span className="auto-freq-prefix">每</span>
                    <input
                      type="number"
                      min={1}
                      max={freqUnit === "hours" ? 168 : 10_080}
                      className="auto-freq-input"
                      aria-label="触发频率数值"
                      value={freqAmount}
                      onChange={(e) => setFreqAmount(Math.max(1, Number(e.target.value) || 1))}
                    />
                    <select
                      className="auto-freq-unit"
                      aria-label="触发频率单位"
                      value={freqUnit}
                      onChange={(e) => setFreqUnit(e.target.value as "minutes" | "hours")}
                    >
                      <option value="minutes">分钟</option>
                      <option value="hours">小时</option>
                    </select>
                    <div className="auto-freq-presets" aria-label="常用频率">
                      {[
                        { label: "5 分钟", amount: 5, unit: "minutes" as const },
                        { label: "15 分钟", amount: 15, unit: "minutes" as const },
                        { label: "30 分钟", amount: 30, unit: "minutes" as const },
                        { label: "1 小时", amount: 1, unit: "hours" as const },
                        { label: "6 小时", amount: 6, unit: "hours" as const },
                      ].map((preset) => {
                        const active = freqAmount === preset.amount && freqUnit === preset.unit;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            className={`auto-freq-chip ${active ? "is-active" : ""}`}
                            onClick={() => {
                              setFreqAmount(preset.amount);
                              setFreqUnit(preset.unit);
                            }}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="auto-config-row">
                <span className="auto-config-label">处理节奏</span>
                <div className="auto-config-value">
                  <div className="auto-seg-group" role="radiogroup" aria-label="执行频率">
                    {(
                      [
                        ["daily", "每天"],
                        ["weekdays", "工作日"],
                        ["weekly", "每周"],
                        ["once", "单次"],
                      ] as Array<[ScheduleFrequency, string]>
                    ).map(([freqKey, freqLabel]) => (
                      <button
                        key={freqKey}
                        type="button"
                        role="radio"
                        aria-checked={frequency === freqKey}
                        className={`auto-seg-btn ${frequency === freqKey ? "is-active" : ""}`}
                        onClick={() => setFrequency(freqKey)}
                      >
                        {freqLabel}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {frequency === "weekly" && (
                <div className="auto-config-row">
                  <label className="auto-config-label" htmlFor="auto-cfg-weekday">
                    执行星期
                  </label>
                  <div className="auto-config-value">
                    <select
                      id="auto-cfg-weekday"
                      className="auto-clean-select"
                      value={weekday}
                      onChange={(e) => setWeekday(Number(e.target.value))}
                    >
                      <option value={1}>周一</option>
                      <option value={2}>周二</option>
                      <option value={3}>周三</option>
                      <option value={4}>周四</option>
                      <option value={5}>周五</option>
                      <option value={6}>周六</option>
                      <option value={0}>周日</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="auto-config-row">
                <label className="auto-config-label" htmlFor="auto-cfg-time">
                  执行时间
                </label>
                <div className="auto-config-value">
                  <input
                    id="auto-cfg-time"
                    type="time"
                    className="auto-clean-time"
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value)}
                  />
                </div>
              </div>
            </>
          )}

          <div className="auto-config-row">
            <span className="auto-config-label">信息源</span>
            <div className="auto-config-value auto-config-readonly">
              {formatSourcesReadonly(monitor?.sourceIds)}
            </div>
          </div>

          <div className="auto-config-row">
            <span className="auto-config-label">关联工具</span>
            <div className="auto-config-value auto-config-readonly">
              {formatToolsReadonly(monitor?.tools ?? schedule?.tools)}
            </div>
          </div>

          <div className="auto-config-row">
            <span className="auto-config-label">通知方式</span>
            <div className="auto-config-value auto-config-readonly">
              {formatDeliveryChannelReadonly(monitor?.output ?? schedule?.output)}
            </div>
          </div>

          <div className="auto-config-row">
            <span className="auto-config-label">外发策略</span>
            <div className="auto-config-value">
              <div className="auto-seg-group" role="radiogroup" aria-label="外发策略">
                <button
                  type="button"
                  role="radio"
                  aria-checked={notifyMode === "always"}
                  className={`auto-seg-btn ${notifyMode === "always" ? "is-active" : ""}`}
                  onClick={() => setNotifyMode("always")}
                >
                  直接投递
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={notifyMode === "approval"}
                  className={`auto-seg-btn ${notifyMode === "approval" ? "is-active" : ""}`}
                  onClick={() => setNotifyMode("approval")}
                >
                  审批后投递
                </button>
              </div>
            </div>
          </div>

          <div className="auto-settings-actions">
            <button type="button" className="primary-btn" disabled={busy} onClick={() => void handleSaveSettings()}>
              {busy ? "保存中…" : "保存任务配置"}
            </button>
          </div>

          {history.length > 0 && (
            <section className="auto-history-block">
              <h3>历史配置版本</h3>
              <div className="auto-history-list">
                {history.slice(0, 12).map((entry) => {
                  const isExpanded = expandedHistoryId === entry.id;
                  const sourceText = HISTORY_SOURCE_LABEL[entry.source] ?? entry.source;
                  return (
                    <div key={entry.id} className="auto-history-item">
                      <div className="auto-history-head">
                        <div className="auto-history-summary">
                          <span className="auto-history-meta">
                            {timeLabel(entry.createdAt)} · {sourceText}
                          </span>
                          <p className="auto-history-preview">{entry.intent}</p>
                        </div>
                        <div className="auto-history-actions">
                          <button
                            type="button"
                            className="secondary-btn small"
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedHistoryId((prev) => (prev === entry.id ? null : entry.id))
                            }
                          >
                            {isExpanded ? "收起详细配置" : "查看详细配置"}
                          </button>
                          <button
                            type="button"
                            className="secondary-btn small"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                const restored = await restoreAutomationHistory(item.id, entry.id);
                                if (restored.monitor) {
                                  const nextInt = splitIntervalMinutes(restored.monitor.volume.minIntervalMinutes);
                                  setName(restored.monitor.name);
                                  setWorkspaceDir(restored.monitor.workspaceDir ?? defaultWorkspace);
                                  setIntent(restored.monitor.intent);
                                  setVolumeMode(restored.monitor.volume.mode);
                                  setFreqAmount(nextInt.amount);
                                  setFreqUnit(nextInt.unit);
                                  setNotifyMode(restored.monitor.output?.notify ?? "always");
                                } else if (restored.schedule) {
                                  setName(restored.schedule.name ?? restored.schedule.instruction.slice(0, 36));
                                  setWorkspaceDir(restored.schedule.workspaceDir ?? defaultWorkspace);
                                  setInstruction(restored.schedule.instruction);
                                  setFrequency(restored.schedule.frequency);
                                  setTimeOfDay(restored.schedule.timeOfDay);
                                  setWeekday(restored.schedule.weekday ?? 1);
                                  setNotifyMode(restored.schedule.output?.notify ?? "always");
                                }
                                await onChanged();
                                const nextHistory = await getAutomationHistory(item.id).catch(() => history);
                                setHistory(nextHistory);
                                flash("已恢复到该历史配置版本");
                              } catch (err) {
                                flash(err instanceof Error ? err.message : "恢复失败", true);
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            恢复此版本
                          </button>
                        </div>
                      </div>
                      {isExpanded && renderSnapshotDetails(entry)}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  );
}
