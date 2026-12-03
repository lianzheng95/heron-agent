import { useCallback, useEffect, useRef, useState } from "react";
import {
  appendMemory,
  approveAllOutboxMessages,
  approveOutboxMessage,
  createSchedule,
  deleteMemoryEntry,
  deleteSchedule,
  getExports,
  getMemory,
  getOutbox,
  listMemoryRevisions,
  restoreMemoryRevision,
  getRuns,
  getRunTrace,
  getSourceHealth,
  getSystem,
  getToolCalls,
  listSchedules,
  rejectAllOutboxMessages,
  rejectOutboxMessage,
  runBackup,
  runExport,
  saveMemory,
  setScheduleEnabled,
  updateControls,
  updateMemoryEntry,
} from "./api";
import type { ArchiveFile, Bootstrap, MemoryDoc, OutboxMessage, RunRecord, Schedule, ScheduleFrequency, SourceHealth, SystemStatus, ToolCallRecord } from "./types";
import { MemoryRsiPanel } from "./MemoryRsiPanel";

type Tab = "overview" | "approvals" | "outbox" | "sources" | "memory" | "runs" | "tools";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "overview", label: "概览" },
  { id: "approvals", label: "待审批" },
  { id: "outbox", label: "消息" },
  { id: "sources", label: "来源" },
  { id: "memory", label: "画像" },
  { id: "runs", label: "运行与 trace" },
  { id: "tools", label: "工具记录" },
];

const WEEKDAY_OPTIONS = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 0, label: "周日" },
];

const OUTBOX_LABEL: Record<string, string> = {
  draft: "待发送",
  pending_approval: "待审批",
  sending: "发送中",
  sent: "已发送",
  failed: "失败",
  rejected: "已拒绝",
};

function timeAgo(iso?: string): string {
  if (!iso) return "—";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "—";
  const diff = Date.now() - parsed;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(parsed).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function inFuture(iso?: string): string {
  if (!iso) return "—";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "—";
  const diff = parsed - Date.now();
  if (diff <= 0) return "即将";
  if (diff < 60_000) return `${Math.ceil(diff / 1000)} 秒后`;
  if (diff < 3_600_000) return `${Math.ceil(diff / 60_000)} 分钟后`;
  return `${(diff / 3_600_000).toFixed(1)} 小时后`;
}

function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

function short(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warn" | "ok" }) {
  return (
    <div className={`ops-stat ${tone ? `ops-stat-${tone}` : ""}`}>
      <div className="ops-stat-label">{label}</div>
      <div className="ops-stat-value">{value}</div>
      {hint && <div className="ops-stat-hint">{hint}</div>}
    </div>
  );
}

export function OpsModal({
  bootstrap,
  onClose,
  refresh,
  embedded = false,
  initialTab = "overview",
}: {
  bootstrap: Bootstrap;
  onClose: () => void;
  refresh: () => Promise<void> | void;
  embedded?: boolean;
  initialTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [system, setSystem] = useState<SystemStatus | undefined>(bootstrap.system);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [pendingOutbox, setPendingOutbox] = useState<OutboxMessage[]>([]);
  const [toolCalls, setToolCalls] = useState<ToolCallRecord[]>([]);
  const [memory, setMemory] = useState<MemoryDoc | null>(null);
  const [profileDraft, setProfileDraft] = useState("");
  const [revisions, setRevisions] = useState<Array<{ name: string; at: string; bytes: number }>>([]);
  const [addDraft, setAddDraft] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ dimension: string; line: number; text: string } | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [openTrace, setOpenTrace] = useState<{ id: string; text: string } | null>(null);
  const [archives, setArchives] = useState<ArchiveFile[]>([]);
  const [sourceHealth, setSourceHealth] = useState<SourceHealth[]>([]);
  const [archiveMeta, setArchiveMeta] = useState<{ dir: string; hour: number }>({ dir: "", hour: 9 });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [notifyEnabled, setNotifyEnabled] = useState(() => localStorage.getItem("alwayson:notify") === "1");
  const [schedules, setSchedules] = useState<Schedule[]>(bootstrap.state.schedules ?? []);
  const [scheduleDraft, setScheduleDraft] = useState({ instruction: "", time: "09:00", frequency: "daily" as ScheduleFrequency, weekday: 1 });
  const [controls, setControls] = useState({
    quietStart: bootstrap.settings.quietStart ?? "",
    quietEnd: bootstrap.settings.quietEnd ?? "",
    dailyCostCapUsd: String(bootstrap.settings.dailyCostCapUsd ?? 0),
  });

  const noticeTimerRef = useRef<number | undefined>(undefined);

  const flash = useCallback((text: string, error = false) => {
    setNotice({ text, error });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = undefined;
      setNotice(null);
    }, 4000);
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const [next, box, pendingBox, exported, nextSchedules] = await Promise.all([
        getSystem(),
        getOutbox(),
        getOutbox("pending_approval", 200),
        getExports(),
        listSchedules(),
      ]);
      setSystem(next);
      setOutbox(box.outbox);
      setPendingOutbox(pendingBox.outbox);
      setArchives(exported.files);
      setArchiveMeta({ dir: exported.dir, hour: exported.hour });
      setSchedules(nextSchedules);
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    }
  }, [flash]);

  const reloadTab = useCallback(
    async (activeTab: Tab) => {
      if (activeTab === "runs") {
        setRuns(await getRuns(30));
      } else if (activeTab === "tools") {
        setToolCalls(await getToolCalls(80));
      } else if (activeTab === "sources") {
        setSourceHealth(await getSourceHealth());
      }
    },
    [],
  );

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      void load();
      if (tab === "runs" || tab === "tools" || tab === "sources") {
        void reloadTab(tab).catch(() => undefined);
      }
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [load, reloadTab, tab]);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);

  const reloadMemory = useCallback(async () => {
    const [doc, revisionRows] = await Promise.all([getMemory(), listMemoryRevisions()]);
    setMemory(doc);
    setProfileDraft(doc.raw);
    setRevisions(revisionRows);
  }, []);

  useEffect(() => {
    if (tab === "memory") {
      void reloadMemory().catch((error) => flash(String(error), true));
    } else if (tab === "runs") {
      void getRuns(30).then(setRuns).catch((error) => flash(String(error), true));
    } else if (tab === "tools") {
      void getToolCalls(80).then(setToolCalls).catch((error) => flash(String(error), true));
    } else if (tab === "sources") {
      void getSourceHealth().then(setSourceHealth).catch((error) => flash(String(error), true));
    }
  }, [tab, reloadMemory]);

  const removeMemoryEntry = async (dimension: string, line: number) => {
    setBusy(true);
    try {
      await deleteMemoryEntry(dimension, line);
      await reloadMemory();
      flash("已删除这条记忆");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const addMemoryEntry = async (dimension: string) => {
    const content = (addDraft[dimension] ?? "").trim();
    if (!content) return;
    setBusy(true);
    try {
      await appendMemory(dimension, content);
      setAddDraft((current) => ({ ...current, [dimension]: "" }));
      await reloadMemory();
      flash("已添加，之后的任务都会看到");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const saveMemoryEntry = async () => {
    if (!editing || !editing.text.trim()) return;
    setBusy(true);
    try {
      await updateMemoryEntry(editing.dimension, editing.line, editing.text.trim());
      setEditing(null);
      await reloadMemory();
      flash("已更新这条记忆，之后的任务都会用新内容");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const restoreRevision = async (name: string) => {
    setBusy(true);
    try {
      await restoreMemoryRevision(name);
      await reloadMemory();
      refresh();
      flash("已恢复这个画像快照；恢复前的版本也保留在历史里。");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (id: string, approve: boolean) => {
    setBusy(true);
    try {
      if (approve) await approveOutboxMessage(id);
      else await rejectOutboxMessage(id);
      await load();
      await refresh();
      flash(approve ? "已批准，正在立即发送" : "已拒绝", false);
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const decideAll = async (approve: boolean) => {
    setBusy(true);
    try {
      const result = approve ? await approveAllOutboxMessages() : await rejectAllOutboxMessages();
      await load();
      await refresh();
      flash(
        approve
          ? `已全部批准（${result.count} 条），正在立即发送`
          : `已全部拒绝（${result.count} 条）`,
        false,
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const toggleNotifications = async () => {
    if (notifyEnabled) {
      localStorage.setItem("alwayson:notify", "0");
      setNotifyEnabled(false);
      return;
    }
    if (!("Notification" in window)) {
      flash("当前浏览器不支持桌面通知", true);
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      flash("浏览器未授予通知权限", true);
      return;
    }
    localStorage.setItem("alwayson:notify", "1");
    setNotifyEnabled(true);
    new Notification("Heron", { body: "任务完成时会在这里提醒你。" });
  };

  const save = async () => {
    setBusy(true);
    try {
      await saveMemory({ raw: profileDraft });
      await reloadMemory();
      refresh();
      flash("记忆已保存，下一次任务会带上新内容");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const saveControls = async (patch: {
    paused?: boolean;
    quietStart?: string;
    quietEnd?: string;
    dailyCostCapUsd?: number;
  }) => {
    setBusy(true);
    try {
      await updateControls(patch);
      await load();
      refresh();
      flash("已保存。");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const toggleSchedule = async (id: string, enabled: boolean) => {
    try {
      await setScheduleEnabled(id, enabled);
      await load();
      refresh();
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    }
  };

  const removeSchedule = async (id: string) => {
    try {
      await deleteSchedule(id);
      await load();
      refresh();
      flash("已删除这个计划。");
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    }
  };

  const addSchedule = async () => {
    const instruction = scheduleDraft.instruction.trim();
    if (!instruction) return;
    setBusy(true);
    try {
      const schedule = await createSchedule({
        instruction,
        timeOfDay: scheduleDraft.time,
        frequency: scheduleDraft.frequency,
        ...(scheduleDraft.frequency === "weekly" ? { weekday: scheduleDraft.weekday } : {}),
      });
      setScheduleDraft((current) => ({ ...current, instruction: "" }));
      await load();
      refresh();
      flash(`已添加：下次 ${inFuture(schedule.nextAt)}。`);
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const backup = async () => {    setBusy(true);
    try {
      const result = await runBackup();
      flash(`备份完成：${result.path}（${bytes(result.bytes)}）`);
      await load();
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const archive = async () => {
    setBusy(true);
    try {
      const result = await runExport();
      flash(`已导出 ${result.date}：${result.count} 条 → ${result.path}`);
      await load();
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const showTrace = async (id: string) => {
    if (openTrace?.id === id) {
      setOpenTrace(null);
      return;
    }
    try {
      const trace = await getRunTrace(id);
      setOpenTrace({ id, text: JSON.stringify(trace, null, 2) });
    } catch (error) {
      flash(error instanceof Error ? error.message : String(error), true);
    }
  };

  const pending = pendingOutbox;
  const failureCount = system?.queue.failedLastHour ?? 0;

  return (
    <div
      className={embedded ? "embedded-view ops-embedded" : "modal-backdrop"}
      onMouseDown={embedded ? undefined : (event) => event.target === event.currentTarget && onClose()}
    >
      <div className={embedded ? "ops-shell" : "modal ops-modal"}>
        <div className="modal-head">
          <div>
            <div className="modal-kicker">Operations</div>
            <h2>运行台</h2>
            <p className="modal-sub">
              队列、定时器、Outbox、Inbox、记忆与工具审计都在这里。数据来自 SQLite，刷新不影响正在运行的 worker。
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>

        <div className="ops-tabs" role="tablist">
          {TABS.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              className={`ops-tab ${tab === item.id ? "active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
              {item.id === "approvals" && pending.length > 0 && <span className="ops-badge">{pending.length}</span>}
            </button>
          ))}
        </div>

        {notice && <div className={`ops-notice ${notice.error ? "error" : ""}`}>{notice.text}</div>}

        <div className="modal-body ops-body">
          {tab === "overview" && (
            <>
              <div className="ops-grid">
                <Stat label="队列" value={`${system?.queue.queued ?? 0} 排队 / ${system?.queue.running ?? 0} 执行`} hint={`近一小时失败 ${failureCount}`} tone={failureCount ? "warn" : undefined} />
                <Stat label="定时器" value={`${system?.timers.active ?? 0} 个`} hint={`下次 ${inFuture(system?.timers.nextFireAt)}`} />
                <Stat label="Inbox" value={`${system?.events.pending ?? 0} 待路由`} hint={`共 ${system?.events.total ?? 0} 条`} />
                <Stat label="Outbox" value={`${system?.outbox.draft ?? 0} 待发`} hint={`${system?.outbox.pendingApproval ?? 0} 待审批 · 近一小时发送 ${system?.outbox.sentLastHour ?? 0}`} tone={(system?.outbox.pendingApproval ?? 0) > 0 ? "warn" : undefined} />
                <Stat label="近一小时成本" value={`$${(system?.runs.costLastHourUsd ?? 0).toFixed(4)}`} hint={`${system?.runs.lastHour ?? 0} 次 run`} />
                <Stat label="工具调用" value={`${system?.toolCalls.lastHour ?? 0} 次`} hint={`被拒绝 ${system?.toolCalls.deniedLastHour ?? 0}`} />
              </div>

              <div className="ops-row">
                <div className="ops-panel">
                  <h3>运行租约</h3>
                  {system?.leases.length ? (
                    <ul className="ops-list">
                      {system.leases.map((lease) => (
                        <li key={lease.taskId}>
                          <span className="ops-mono">{lease.taskId.slice(0, 14)}</span>
                          <span className="ops-muted">{lease.owner}</span>
                          <span className="ops-muted">到期 {inFuture(lease.expiresAt)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ops-empty">没有运行中的任务。worker 结束后不保留进程。</p>
                  )}
                </div>
                <div className="ops-panel">
                  <h3>运行环境</h3>
                  <ul className="ops-list">
                    <li><span>版本</span><span className="ops-mono">v{system?.version}</span></li>
                    <li><span>数据库</span><span className="ops-mono">{system ? bytes(system.db.sizeBytes) : "—"} · schema {system?.db.schemaVersion}</span></li>
                    <li><span>运行时长</span><span className="ops-mono">{Math.floor((system?.uptimeSec ?? 0) / 60)} 分钟</span></li>
                    <li><span>最近备份</span><span className="ops-mono">{timeAgo(system?.backup.lastAt)}</span></li>
                    <li>
                      <span>后台守护</span>
                      <span className="ops-mono">
                        {system?.supervisor.running ? `运行中（pid ${system.supervisor.pid}）` : "未启用（手动启动）"}
                      </span>
                    </li>
                    <li>
                      <span>自动存档</span>
                      <span className="ops-mono">每天 {archiveMeta.hour}:00 · 保留 {archives.length} 份</span>
                    </li>
                    <li>
                      <span>最近存档</span>
                      <span className="ops-mono ops-ellipsis" title={archiveMeta.dir}>{archives[0]?.name ?? "还没有"}</span>
                    </li>
                  </ul>
                  <div className="ops-actions">
                    <button className="primary-btn small" disabled={busy} onClick={() => void backup()}>立即备份</button>
                    <button className="ghost-btn small" disabled={busy} onClick={() => void archive()}>立即导出昨天</button>
                    <button className="ghost-btn small" onClick={() => void toggleNotifications()}>
                      {notifyEnabled ? "关闭桌面通知" : "开启桌面通知"}
                    </button>
                  </div>
                </div>
              </div>

              <div className="ops-row">
                <div className="ops-panel">
                  <h3>自动化控制</h3>
                  <ul className="ops-list">
                    <li>
                      <span>总开关</span>
                      <span className="ops-mono">{bootstrap.settings.paused ? "已暂停（不派发任何后台任务）" : "运行中"}</span>
                    </li>
                    <li>
                      <span>静默时段</span>
                      <span className="ops-actions">
                        <input
                          className="ops-input"
                          type="time"
                          value={controls.quietStart}
                          onChange={(event) => setControls((current) => ({ ...current, quietStart: event.target.value }))}
                        />
                        <span className="ops-muted">→</span>
                        <input
                          className="ops-input"
                          type="time"
                          value={controls.quietEnd}
                          onChange={(event) => setControls((current) => ({ ...current, quietEnd: event.target.value }))}
                        />
                      </span>
                    </li>
                    <li>
                      <span>每日花费上限</span>
                      <span className="ops-actions">
                        <span className="ops-muted">$</span>
                        <input
                          className="ops-input"
                          type="number"
                          min="0"
                          step="0.5"
                          value={controls.dailyCostCapUsd}
                          onChange={(event) => setControls((current) => ({ ...current, dailyCostCapUsd: event.target.value }))}
                        />
                      </span>
                    </li>
                  </ul>
                  <div className="ops-actions">
                    <button
                      className={bootstrap.settings.paused ? "primary-btn small" : "ghost-btn small"}
                      disabled={busy}
                      onClick={() => void saveControls({ paused: !bootstrap.settings.paused })}
                    >
                      {bootstrap.settings.paused ? "恢复后台任务" : "暂停后台任务"}
                    </button>
                    <button
                      className="ghost-btn small"
                      disabled={busy}
                      onClick={() =>
                        void saveControls({
                          quietStart: controls.quietStart,
                          quietEnd: controls.quietEnd,
                          dailyCostCapUsd: Math.max(0, Number(controls.dailyCostCapUsd) || 0),
                        })
                      }
                    >
                       保存静默与上限
                    </button>
                  </div>
                  <p className="ops-muted ops-hint">
                    暂停只停派发，不删任务；静默时段只压住通知，结果照常积累；上限为 0 表示不限制。
                  </p>
                </div>

                <div className="ops-panel">
                  <h3>计划任务</h3>
                  {schedules.length ? (
                    <ul className="ops-list">
                      {schedules.map((schedule) => (
                        <li key={schedule.id}>
                          <span className="ops-ellipsis" title={schedule.instruction}>
                            {schedule.instruction.slice(0, 40)}
                          </span>
                          <span className="ops-muted">
                            {schedule.timeOfDay} · {schedule.frequency}
                            {schedule.frequency === "weekly"
                              ? ` · ${WEEKDAY_OPTIONS.find((day) => day.value === (schedule.weekday ?? 1))?.label ?? "周一"}`
                              : ""}
                          </span>
                          <span className="ops-muted">{schedule.enabled ? `下次 ${inFuture(schedule.nextAt)}` : "已暂停"}</span>
                          <span className="ops-actions">
                            <button className="text-btn" onClick={() => void toggleSchedule(schedule.id, !schedule.enabled)}>
                              {schedule.enabled ? "暂停" : "启用"}
                            </button>
                            <button className="text-btn danger" onClick={() => void removeSchedule(schedule.id)}>
                              删除
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ops-empty">还没有计划任务。在对话里说“每天早上 9 点总结昨天的结果”就会出现在这里。</p>
                  )}
                  <div className="ops-schedule-form">
                    <input
                      className="ops-input wide"
                      placeholder="要做的事，例如：总结昨天的结果"
                      value={scheduleDraft.instruction}
                      onChange={(event) => setScheduleDraft((current) => ({ ...current, instruction: event.target.value }))}
                    />
                    <input
                      className="ops-input"
                      type="time"
                      value={scheduleDraft.time}
                      onChange={(event) => setScheduleDraft((current) => ({ ...current, time: event.target.value }))}
                    />
                    <select
                      className="ops-input"
                      value={scheduleDraft.frequency}
                      onChange={(event) =>
                        setScheduleDraft((current) => ({ ...current, frequency: event.target.value as ScheduleFrequency }))
                      }
                    >
                      <option value="once">一次</option>
                      <option value="daily">每天</option>
                      <option value="weekdays">工作日</option>
                      <option value="weekly">每周</option>
                    </select>
                    {scheduleDraft.frequency === "weekly" && (
                      <select
                        className="ops-input"
                        aria-label="每周日"
                        value={scheduleDraft.weekday}
                        onChange={(event) =>
                          setScheduleDraft((current) => ({ ...current, weekday: Number(event.target.value) }))
                        }
                      >
                        {WEEKDAY_OPTIONS.map((day) => (
                          <option key={day.value} value={day.value}>{day.label}</option>
                        ))}
                      </select>
                    )}
                    <button className="primary-btn small" disabled={busy || !scheduleDraft.instruction.trim()} onClick={() => void addSchedule()}>
                      添加
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === "approvals" && (
            <div className="ops-stack">
              {pending.length === 0 && (
                <p className="ops-empty">没有待审批的消息。关注任务选择了“发送前需要我审批”时，结果会停在这里等你决定。</p>
              )}
              {pending.length > 1 && (
                <div className="ops-actions">
                  <span className="ops-muted">共 {pending.length} 条待审批</span>
                  <button type="button" className="primary-btn small" disabled={busy} onClick={() => void decideAll(true)}>
                    全部批准
                  </button>
                  <button type="button" className="ghost-btn small" disabled={busy} onClick={() => void decideAll(false)}>
                    全部拒绝
                  </button>
                </div>
              )}
              {pending.map((message) => (
                <article key={message.id} className="ops-card">
                  <header>
                    <strong>{message.title}</strong>
                    <span className="ops-chip warn">待审批</span>
                  </header>
                  <pre className="ops-pre">{message.body}</pre>
                  <footer>
                    <span className="ops-muted">{message.channel}{message.target ? ` · ${message.target}` : ""}{message.replyTo ? " · 回复原消息" : ""} · {timeAgo(message.createdAt)}</span>
                    <div className="ops-actions">
                      <button type="button" className="primary-btn small" disabled={busy} onClick={() => void decide(message.id, true)}>批准发送</button>
                      <button type="button" className="ghost-btn small" disabled={busy} onClick={() => void decide(message.id, false)}>拒绝</button>
                    </div>
                  </footer>
                </article>
              ))}
            </div>
          )}

          {tab === "outbox" && (
            <div className="ops-stack">
              {outbox.length === 0 && <p className="ops-empty">还没有消息。结果会按关注任务聚合成一条。</p>}
              {outbox.map((message) => (
                <article key={message.id} className="ops-card">
                  <header>
                    <strong>{message.title}</strong>
                    <span className={`ops-chip ${message.status}`}>{OUTBOX_LABEL[message.status] ?? message.status}</span>
                  </header>
                  <pre className="ops-pre">{short(message.body, 400)}</pre>
                  {message.error && <div className="ops-error">{message.error}</div>}
                  <footer>
                    <span className="ops-muted">
                      {message.channel}{message.target ? ` · ${message.target}` : ""}{message.replyTo ? " · 回复原消息" : ""} · {timeAgo(message.createdAt)} · 尝试 {message.attempts}
                    </span>
                  </footer>
                </article>
              ))}
            </div>
          )}

          {tab === "sources" && (
            <div className="ops-stack">
              <p className="ops-muted">
                每个来源最近一次检查、近 7 天收到多少内容、累计产出多少任务。抓取异常会标红，悬停可看原因。
              </p>
              <table className="ops-table">
                <thead>
                  <tr><th>来源</th><th>类型</th><th>最近检查</th><th>近 7 天</th><th>累计任务</th><th>状态</th></tr>
                </thead>
                <tbody>
                  {sourceHealth.map((source) => (
                    <tr key={source.id}>
                      <td className="ops-ellipsis" title={source.name}>{source.name}</td>
                      <td className="ops-mono">{source.type}</td>
                      <td className="ops-muted">{timeAgo(source.lastCheckedAt)}</td>
                      <td className="ops-mono">{source.eventsRecent}</td>
                      <td className="ops-mono">{source.tasksTotal}</td>
                      <td>
                        {source.lastError ? (
                          <span className="ops-chip error" title={source.lastError}>
                            异常{source.consecutiveFailures ? ` ×${source.consecutiveFailures}` : ""}
                          </span>
                        ) : (
                          <span className="ops-chip ok">正常</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {sourceHealth.length === 0 && (
                    <tr><td colSpan={6} className="ops-empty">还没有来源。</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === "memory" && (
            <div className="ops-memory">
              <p className="ops-muted">
                画像只放五类长期信息。一次任务里的字数、频率、某条结论都不算偏好，它们属于对应关注任务的判断标准。
              </p>
              {(memory?.dimensions ?? []).map((dimension) => {
                const entries = (memory?.entries ?? []).filter((entry) => entry.dimension === dimension.id);
                return (
                  <section key={dimension.id} className="memory-card">
                    <h3>
                      {dimension.title}
                      <span className="ops-muted memory-hint">{dimension.hint}</span>
                    </h3>
                    {entries.length === 0 && <p className="ops-muted">还没有条目。</p>}
                    <ul className="memory-list">
                      {entries.map((entry) => (
                        <li key={entry.line}>
                          {editing && editing.dimension === dimension.id && editing.line === entry.line ? (
                            <>
                              <input
                                className="memory-edit"
                                value={editing.text}
                                autoFocus
                                onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveMemoryEntry();
                                  if (event.key === "Escape") setEditing(null);
                                }}
                              />
                              <button className="primary-btn small" disabled={busy} onClick={() => void saveMemoryEntry()}>保存</button>
                              <button className="text-btn" disabled={busy} onClick={() => setEditing(null)}>取消</button>
                            </>
                          ) : (
                            <>
                              <span>{entry.text}</span>
                              <button
                                className="text-btn"
                                disabled={busy}
                                onClick={() => setEditing({ dimension: dimension.id, line: entry.line, text: entry.text })}
                              >
                                编辑
                              </button>
                              <button
                                className="text-btn"
                                disabled={busy}
                                onClick={() => void removeMemoryEntry(dimension.id, entry.line)}
                              >
                                删除
                              </button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    <div className="memory-add">
                      <input
                        value={addDraft[dimension.id] ?? ""}
                        onChange={(event) => setAddDraft((current) => ({ ...current, [dimension.id]: event.target.value }))}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) void addMemoryEntry(dimension.id);
                        }}
                        placeholder="添加一条长期事实…"
                      />
                      <button
                        className="ghost-btn small"
                        disabled={busy || !(addDraft[dimension.id] ?? "").trim()}
                        onClick={() => void addMemoryEntry(dimension.id)}
                      >
                        添加
                      </button>
                    </div>
                  </section>
                );
              })}
              <MemoryRsiPanel
                onProfileUpdated={() => {
                  void reloadMemory().catch(() => undefined);
                  void load();
                }}
              />
              <details className="memory-raw">
                <summary>历史版本（{revisions.length}）</summary>
                {revisions.length === 0 && <p className="ops-muted">还没有可恢复的快照。</p>}
                <ul className="memory-list">
                  {revisions.slice(0, 10).map((revision) => (
                    <li key={revision.name}>
                      <span>
                        {revision.at ? new Date(revision.at).toLocaleString() : revision.name}
                        <span className="ops-muted"> · {revision.bytes} B</span>
                      </span>
                      <button className="text-btn" disabled={busy} onClick={() => void restoreRevision(revision.name)}>
                        恢复
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
              <details className="memory-raw">
                <summary>高级：直接编辑 USER.md</summary>
                <label className="ops-field">
                  <span>USER.md</span>
                  <textarea rows={12} value={profileDraft} onChange={(event) => setProfileDraft(event.target.value)} />
                </label>
                <div className="ops-actions">
                  <button className="primary-btn small" disabled={busy} onClick={() => void save()}>保存原文</button>
                  {memory && <span className="ops-muted ops-mono">{memory.root}</span>}
                </div>
              </details>
            </div>
          )}

          {tab === "runs" && (
            <div className="ops-stack">
              <p className="ops-muted">
                每次后台处理都写一份 trace：完整提示词、模型输出、工具调用和 token。出问题时先看这里。
              </p>
              <table className="ops-table">
                <thead>
                  <tr><th>时间</th><th>状态</th><th>结果</th><th>输入/输出</th><th>成本</th><th>trace</th></tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td className="ops-muted">{timeAgo(run.startedAt)}</td>
                      <td><span className={`ops-chip ${run.status === "completed" ? "ok" : run.status}`}>{run.status}</span></td>
                      <td className="ops-mono">{run.taskId.slice(0, 14)}</td>
                      <td className="ops-mono">{run.inputTokens} / {run.outputTokens}</td>
                      <td className="ops-mono">${run.costUsd.toFixed(4)}</td>
                      <td>
                        {run.tracePath ? (
                          <button className="text-btn" onClick={() => void showTrace(run.id)}>
                            {openTrace?.id === run.id ? "收起" : "查看"}
                          </button>
                        ) : (
                          <span className="ops-muted">→</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {runs.length === 0 && <tr><td colSpan={6} className="ops-empty">还没有运行记录。</td></tr>}
                </tbody>
              </table>
              {openTrace && <pre className="ops-pre trace-pre">{openTrace.text}</pre>}
            </div>
          )}

          {tab === "tools" && (
            <table className="ops-table">
              <thead>
                <tr><th>状态</th><th>工具</th><th>参数</th><th>耗时</th><th>时间</th></tr>
              </thead>
              <tbody>
                {toolCalls.map((call) => (
                  <tr key={call.id}>
                    <td><span className={`ops-chip ${call.status}`}>{call.status === "ok" ? "成功" : call.status === "denied" ? "拒绝" : "失败"}</span></td>
                    <td className="ops-mono">{call.name}</td>
                    <td className="ops-ellipsis ops-mono" title={call.args}>{short(call.args ?? "", 60)}</td>
                    <td className="ops-mono">{call.durationMs} ms</td>
                    <td className="ops-muted">{timeAgo(call.createdAt)}</td>
                  </tr>
                ))}
                {toolCalls.length === 0 && (
                  <tr><td colSpan={5} className="ops-empty">还没有工具调用。worker 的工具请求都会经过控制面并记录在这里。</td></tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <div className="modal-foot ops-foot">
          <span className="ops-muted">v{system?.version ?? bootstrap.server.version} · 数据目录由服务端 DATA_DIR 决定</span>
          <button className="ghost-btn small" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
