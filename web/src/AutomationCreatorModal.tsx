import { useEffect, useState } from "react";
import {
  addPluginSource,
  applyTemplate,
  createAutomation,
  getTemplates,
  importMonitor,
} from "./api";
import type {
  MonitorOutput,
  MonitorTemplate,
  ScheduleFrequency,
  Source,
  VolumeMode,
} from "./types";
import { WorkspacePickerBar } from "./WorkspacePickerBar";

type CreatorTab = "monitor" | "schedule" | "template" | "import";

export interface AutomationCreatorModalProps {
  sources: Source[];
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  initialTab?: CreatorTab;
  onClose: () => void;
  onCreated: (createdId: string) => void;
  onChanged: () => Promise<void> | void;
}

export function AutomationCreatorModal({
  sources,
  defaultWorkspace,
  recentWorkspaces = [],
  initialTab = "monitor",
  onClose,
  onCreated,
  onChanged,
}: AutomationCreatorModalProps) {
  const [tab, setTab] = useState<CreatorTab>(initialTab);
  const [name, setName] = useState("");
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspace);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>(sources[0] ? [sources[0].id] : []);
  const [intent, setIntent] = useState("");
  const [volumeMode, setVolumeMode] = useState<VolumeMode>("continuous");
  const [freqAmount, setFreqAmount] = useState<number>(30);
  const [freqUnit, setFreqUnit] = useState<"minutes" | "hours">("minutes");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [frequency, setFrequency] = useState<ScheduleFrequency>("daily");
  const [weekday, setWeekday] = useState(1);
  const [instruction, setInstruction] = useState("");
  const [notifyMode, setNotifyMode] = useState<"always" | "approval">("always");

  // Inline quick-create source
  const [quickSourceOpen, setQuickSourceOpen] = useState(sources.length === 0);
  const [quickPluginId, setQuickPluginId] = useState("rss");
  const [quickSourceName, setQuickSourceName] = useState("");
  const [quickSourceVal, setQuickSourceVal] = useState("");

  // Auxiliary data
  const [templates, setTemplates] = useState<MonitorTemplate[]>([]);
  const [importText, setImportText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void getTemplates().then(setTemplates).catch(() => undefined);
  }, []);

  const toggleSource = (id: string) => {
    setSelectedSourceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleQuickCreateSource = async () => {
    if (!quickSourceName.trim() || !quickSourceVal.trim()) {
      setError("请填写信息源名称与地址/关键词");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const payload: Record<string, unknown> = { name: quickSourceName.trim() };
      if (quickPluginId === "arxiv" || quickPluginId === "github" || quickPluginId === "hackernews") {
        payload.query = quickSourceVal.trim();
      } else {
        payload.url = quickSourceVal.trim();
      }
      const res = await addPluginSource(quickPluginId, payload);
      await onChanged();
      setSelectedSourceIds((prev) => [...prev, res.source.id]);
      setQuickSourceName("");
      setQuickSourceVal("");
      setQuickSourceOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加信息源失败");
    } finally {
      setBusy(false);
    }
  };

  const buildOutput = (): MonitorOutput => ({
    channel: "local",
    notify: notifyMode,
  });

  const handleSubmit = async () => {
    setError("");
    if (tab === "monitor") {
      if (!name.trim()) return setError("请填写任务名称");
      if (!selectedSourceIds.length) return setError("请至少勾选或新建一个信息源");
      if (!intent.trim()) return setError("请填写任务内容");
      setBusy(true);
      try {
        const computedMinutes =
          volumeMode === "immediate"
            ? 1
            : volumeMode === "rate_limited"
              ? Math.max(1, Math.min(10_080, Math.round((Number(freqAmount) || 1) * (freqUnit === "hours" ? 60 : 1))))
              : 15;
        const res = await createAutomation({
          kind: "monitor",
          name: name.trim(),
          workspaceDir: workspaceDir || undefined,
          sourceIds: selectedSourceIds,
          intent: intent.trim(),
          volume: {
            mode: volumeMode,
            minIntervalMinutes: computedMinutes,
            topK: volumeMode === "immediate" ? 5 : 3,
            maxTasksPerDay: 30,
          },
          output: buildOutput(),
        });
        await onChanged();
        if (res.monitor) onCreated(res.monitor.id);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "创建失败");
      } finally {
        setBusy(false);
      }
      return;
    }

    if (tab === "schedule") {
      if (!instruction.trim()) return setError("请填写任务内容");
      setBusy(true);
      try {
        const res = await createAutomation({
          kind: "schedule",
          name: name.trim() || instruction.trim().slice(0, 36),
          workspaceDir: workspaceDir || undefined,
          instruction: instruction.trim(),
          timeOfDay,
          frequency,
          weekday: frequency === "weekly" ? weekday : undefined,
          output: buildOutput(),
        });
        await onChanged();
        if (res.schedule) onCreated(res.schedule.id);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "创建失败");
      } finally {
        setBusy(false);
      }
      return;
    }

    if (tab === "import") {
      if (!importText.trim()) return setError("请粘贴配置 JSON");
      setBusy(true);
      try {
        const parsed = JSON.parse(importText);
        const res = await importMonitor(parsed);
        await onChanged();
        onCreated(res.monitor.id);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "JSON 解析或导入失败");
      } finally {
        setBusy(false);
      }
    }
  };

  const handleApplyTemplate = async (tplId: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await applyTemplate(tplId);
      await onChanged();
      onCreated(res.monitor.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "启用模板失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal auto-creator-modal"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="新建自动化任务"
      >
        <div className="modal-head">
          <div>
                        <h2>新建自动化任务</h2>
            <p className="modal-sub">盯信息源，或按时间定时执行。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>

        <div className="auto-creator-tabs" role="tablist">
          <button
            type="button"
            className={`filter-chip ${tab === "monitor" ? "active" : ""}`}
            onClick={() => setTab("monitor")}
          >
            📡 持续盯信息源
          </button>
          <button
            type="button"
            className={`filter-chip ${tab === "schedule" ? "active" : ""}`}
            onClick={() => setTab("schedule")}
          >
            ⏱ 按时间定时执行
          </button>
          <button
            type="button"
            className={`filter-chip ${tab === "template" ? "active" : ""}`}
            onClick={() => setTab("template")}
          >
            ✨ 预置模板（{templates.length}）
          </button>
          <button
            type="button"
            className={`filter-chip ${tab === "import" ? "active" : ""}`}
            onClick={() => setTab("import")}
          >
            📦 导入配置
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="banner error">{error}</div>}

          {(tab === "monitor" || tab === "schedule") && (
            <div className="auto-form-stack">
              <label className="field">
                <span>任务名称</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tab === "monitor" ? "例如：悦荔旗舰店荔枝冰酒盯货" : "例如：每日早间重点简报"}
                />
              </label>

              <div className="field">
                <span>工作目录</span>
                <WorkspacePickerBar
                  value={workspaceDir}
                  defaultWorkspace={defaultWorkspace}
                  recentWorkspaces={recentWorkspaces}
                  onChange={setWorkspaceDir}
                />
              </div>

              {tab === "monitor" ? (
                <>
                  <div className="field">
                    <div className="auto-field-head">
                      <span>监听的信息源（已选 {selectedSourceIds.length} 个）</span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => setQuickSourceOpen((v) => !v)}
                      >
                        {quickSourceOpen ? "收起新建信息源" : "＋ 快速添加新信息源"}
                      </button>
                    </div>
                    {sources.length > 0 && (
                      <div className="auto-source-pills">
                        {sources.map((src) => (
                          <button
                            key={src.id}
                            type="button"
                            className={`filter-chip ${selectedSourceIds.includes(src.id) ? "active" : ""}`}
                            onClick={() => toggleSource(src.id)}
                          >
                            {selectedSourceIds.includes(src.id) ? "✓ " : ""}
                            {src.name} <small>({src.type})</small>
                          </button>
                        ))}
                      </div>
                    )}
                    {quickSourceOpen && (
                      <div className="auto-quick-source">
                        <select value={quickPluginId} onChange={(e) => setQuickPluginId(e.target.value)}>
                          <option value="rss">RSS / Atom 订阅</option>
                          <option value="arxiv">arXiv 论文检索</option>
                          <option value="hackernews">Hacker News 关键词</option>
                          <option value="github">GitHub 仓库动态</option>
                        </select>
                        <input
                          value={quickSourceName}
                          onChange={(e) => setQuickSourceName(e.target.value)}
                          placeholder="来源名称（如 OpenAI Blog）"
                        />
                        <input
                          value={quickSourceVal}
                          onChange={(e) => setQuickSourceVal(e.target.value)}
                          placeholder={
                            quickPluginId === "rss"
                              ? "RSS URL (https://...)"
                              : "检索词或 owner/repo"
                          }
                        />
                        <button
                          type="button"
                          className="secondary-btn small"
                          disabled={busy}
                          onClick={() => void handleQuickCreateSource()}
                        >
                          添加并勾选
                        </button>
                      </div>
                    )}
                  </div>

                  <label className="field">
                    <span>任务内容</span>
                    <textarea
                      rows={4}
                      value={intent}
                      onChange={(e) => setIntent(e.target.value)}
                      placeholder="说明要关注什么、满足哪些条件时提醒你，以及整理结果时重点关注的内容…"
                    />
                  </label>

                  <label className="field">
                    <span>处理节奏</span>
                    <select value={volumeMode} onChange={(e) => setVolumeMode(e.target.value as VolumeMode)}>
                      <option value="immediate">实时响应（有新动态立刻处理）</option>
                      <option value="rate_limited">触发响应（按自定义频率汇总）</option>
                      <option value="continuous">智能合并（自动合并突发批次）</option>
                    </select>
                  </label>

                  {volumeMode === "rate_limited" && (
                    <div className="field">
                      <span>触发频率</span>
                      <div className="auto-freq-line">
                        <span className="auto-freq-prefix">每</span>
                        <input
                          type="number"
                          min={1}
                          max={freqUnit === "hours" ? 168 : 10_080}
                          className="auto-freq-input"
                          value={freqAmount}
                          onChange={(e) => setFreqAmount(Math.max(1, Number(e.target.value) || 1))}
                        />
                        <select
                          className="auto-freq-unit"
                          value={freqUnit}
                          onChange={(e) => setFreqUnit(e.target.value as "minutes" | "hours")}
                        >
                          <option value="minutes">分钟</option>
                          <option value="hours">小时</option>
                        </select>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <label className="field">
                    <span>处理节奏</span>
                    <select
                      value={frequency}
                      onChange={(e) => setFrequency(e.target.value as ScheduleFrequency)}
                    >
                      <option value="daily">每天</option>
                      <option value="weekdays">工作日（周一至周五）</option>
                      <option value="weekly">每周指定星期</option>
                      <option value="once">单次执行</option>
                    </select>
                  </label>

                  {frequency === "weekly" && (
                    <label className="field">
                      <span>执行星期</span>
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

                  <label className="field">
                    <span>执行时间</span>
                    <input
                      type="time"
                      value={timeOfDay}
                      onChange={(e) => setTimeOfDay(e.target.value)}
                    />
                  </label>

                  <label className="field">
                    <span>任务内容</span>
                    <textarea
                      rows={4}
                      value={instruction}
                      onChange={(e) => setInstruction(e.target.value)}
                      placeholder="例如：汇总过去 24 小时所有任务的高价值结果，生成一页早报…"
                    />
                  </label>
                </>
              )}

              <div className="field">
                <span>通知方式</span>
                <div className="auto-config-readonly">应用内通知</div>
              </div>

              <label className="field">
                <span>外发策略</span>
                <select
                  value={notifyMode}
                  onChange={(e) => setNotifyMode(e.target.value as "always" | "approval")}
                >
                  <option value="always">直接投递</option>
                  <option value="approval">审批后投递</option>
                </select>
              </label>
            </div>
          )}

          {tab === "template" && (
            <div className="auto-template-grid">
              {templates.map((tpl) => (
                <article key={tpl.id} className="auto-template-card">
                  <div>
                    <strong>{tpl.title}</strong>
                    <p>{tpl.description}</p>
                    <div className="provenance-bar">
                      <span className="prov-chip">来源：{tpl.source.name}</span>
                      {tpl.tags.map((tag) => (
                        <span key={tag} className="prov-chip">#{tag}</span>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="primary-btn small"
                    disabled={busy}
                    onClick={() => void handleApplyTemplate(tpl.id)}
                  >
                    一键启用
                  </button>
                </article>
              ))}
            </div>
          )}

          {tab === "import" && (
            <label className="field">
              <span>粘贴导出的自动化任务 JSON 配置包</span>
              <textarea
                rows={10}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder='{"monitor": { ... }, "sources": [ ... ]}'
              />
            </label>
          )}
        </div>

        {tab !== "template" && (
          <div className="modal-foot">
            <button type="button" className="secondary-btn" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="button" className="primary-btn" onClick={() => void handleSubmit()} disabled={busy}>
              {busy ? "创建中…" : tab === "monitor" ? "创建持续盯盘任务" : tab === "schedule" ? "创建定时执行任务" : "导入并启用"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
