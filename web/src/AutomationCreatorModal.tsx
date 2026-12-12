import { useEffect, useState } from "react";
import {
  addPluginSource,
  applyTemplate,
  createAutomation,
  getFeishuChats,
  getPlugins,
  getTemplates,
  importMonitor,
} from "./api";
import { CHANNEL_OPTIONS } from "./shared/format";
import type {
  FeishuChatSummary,
  MonitorOutput,
  MonitorOutputChannel,
  MonitorTemplate,
  PluginView,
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
  const [group, setGroup] = useState("");
  const [workspaceDir, setWorkspaceDir] = useState(defaultWorkspace);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>(sources[0] ? [sources[0].id] : []);
  const [intent, setIntent] = useState("");
  const [volumeMode, setVolumeMode] = useState<VolumeMode>("continuous");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [frequency, setFrequency] = useState<ScheduleFrequency>("daily");
  const [weekday, setWeekday] = useState(1);
  const [instruction, setInstruction] = useState("");
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [channel, setChannel] = useState<MonitorOutputChannel>("local");
  const [notifyMode, setNotifyMode] = useState<"always" | "approval">("always");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [chatId, setChatId] = useState("");
  const [target, setTarget] = useState("");

  // Inline quick-create source
  const [quickSourceOpen, setQuickSourceOpen] = useState(sources.length === 0);
  const [quickPluginId, setQuickPluginId] = useState("rss");
  const [quickSourceName, setQuickSourceName] = useState("");
  const [quickSourceVal, setQuickSourceVal] = useState("");

  // Auxiliary data
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const [feishuChats, setFeishuChats] = useState<FeishuChatSummary[]>([]);
  const [templates, setTemplates] = useState<MonitorTemplate[]>([]);
  const [importText, setImportText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void getPlugins().then(setPlugins).catch(() => undefined);
    void getTemplates().then(setTemplates).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (channel !== "feishu") return;
    void getFeishuChats()
      .then(setFeishuChats)
      .catch(() => undefined);
  }, [channel]);

  const availableTools = plugins
    .filter((p) => p.enabled)
    .flatMap((p) =>
      p.tools
        .filter((t) => t.enabled)
        .map((t) => ({ name: t.name, label: t.label, pluginName: p.name })),
    );

  const toggleSource = (id: string) => {
    setSelectedSourceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolName) ? prev.filter((x) => x !== toolName) : [...prev, toolName],
    );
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
    channel,
    notify: notifyMode,
    ...(channel === "webhook" && webhookUrl.trim() ? { webhookUrl: webhookUrl.trim() } : {}),
    ...(channel === "feishu" && chatId.trim() ? { chatId: chatId.trim() } : {}),
    ...(!["local", "webhook", "feishu"].includes(channel) && target.trim() ? { target: target.trim() } : {}),
  });

  const handleSubmit = async () => {
    setError("");
    if (tab === "monitor") {
      if (!name.trim()) return setError("请填写任务名称");
      if (!selectedSourceIds.length) return setError("请至少勾选或新建一个信息源");
      if (!intent.trim()) return setError("请填写筛选与总结判断标准");
      setBusy(true);
      try {
        const res = await createAutomation({
          kind: "monitor",
          name: name.trim(),
          group: group.trim() || undefined,
          workspaceDir: workspaceDir || undefined,
          sourceIds: selectedSourceIds,
          intent: intent.trim(),
          volume: {
            mode: volumeMode,
            minIntervalMinutes: volumeMode === "immediate" ? 0 : volumeMode === "rate_limited" ? 60 : 15,
            topK: volumeMode === "immediate" ? 5 : 3,
            maxTasksPerDay: 30,
          },
          tools: selectedTools.length ? selectedTools : undefined,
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
      if (!instruction.trim()) return setError("请填写定时执行指令");
      setBusy(true);
      try {
        const res = await createAutomation({
          kind: "schedule",
          name: name.trim() || instruction.trim().slice(0, 36),
          group: group.trim() || undefined,
          workspaceDir: workspaceDir || undefined,
          instruction: instruction.trim(),
          timeOfDay,
          frequency,
          weekday: frequency === "weekly" ? weekday : undefined,
          tools: selectedTools.length ? selectedTools : undefined,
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
            <div className="modal-kicker">UNIFIED AUTOMATION</div>
            <h2>新建自动化任务</h2>
            <p className="modal-sub">把「持续盯信息源」与「按时间定时执行」统一收口，随时绑定专属工作区与投递通道。</p>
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
              <div className="auto-form-grid">
                <label className="field">
                  <span>任务名称</span>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={tab === "monitor" ? "例如：arXiv 自进化论文雷达" : "例如：每日早间 AI 简报"}
                  />
                </label>
                <label className="field">
                  <span>分组（可选）</span>
                  <input
                    value={group}
                    onChange={(e) => setGroup(e.target.value)}
                    placeholder="例如：学术前沿 / 团队日常"
                  />
                </label>
              </div>

              <div className="field">
                <span>绑定本地工作区目录（在此任务下新建对话或写入文件将自动使用该目录）</span>
                <WorkspacePickerBar
                  value={workspaceDir}
                  defaultWorkspace={defaultWorkspace}
                  recentWorkspaces={recentWorkspaces}
                  compact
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
                    <span>筛选与总结标准（Intent）</span>
                    <textarea
                      rows={4}
                      value={intent}
                      onChange={(e) => setIntent(e.target.value)}
                      placeholder="说明哪些内容值得留下、哪些直接跳过，以及总结时要重点回答的问题…"
                    />
                  </label>

                  <label className="field">
                    <span>触发节奏</span>
                    <select value={volumeMode} onChange={(e) => setVolumeMode(e.target.value as VolumeMode)}>
                      <option value="continuous">智能聚合（每 15 分钟挑最值得看的 Top 3）</option>
                      <option value="immediate">实时响应（每条新事件立即处理）</option>
                      <option value="rate_limited">低频节流（每小时最多一批，节省 Token）</option>
                    </select>
                  </label>
                </>
              ) : (
                <>
                  <div className="auto-form-grid">
                    <label className="field">
                      <span>执行频率</span>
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
                    <label className="field">
                      <span>执行时间（24 小时制）</span>
                      <input
                        type="time"
                        value={timeOfDay}
                        onChange={(e) => setTimeOfDay(e.target.value)}
                      />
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
                    <textarea
                      rows={4}
                      value={instruction}
                      onChange={(e) => setInstruction(e.target.value)}
                      placeholder="例如：汇总过去 24 小时所有自动化任务的高价值结果，结合当前工作区中的进度文档生成早报…"
                    />
                  </label>
                </>
              )}

              <div className="auto-form-grid">
                <label className="field">
                  <span>结果投递通道</span>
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
                    <option value="always">完成后直接投递</option>
                    <option value="approval">先进入待审批队列由我确认</option>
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
                    <input
                      value={chatId}
                      onChange={(e) => setChatId(e.target.value)}
                      placeholder="留空使用飞书默认会话，或填入 oc_xxx"
                    />
                  )}
                </label>
              )}

              {channel === "webhook" && (
                <label className="field">
                  <span>Webhook URL</span>
                  <input
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://example.com/webhook"
                  />
                </label>
              )}

              {!["local", "feishu", "webhook"].includes(channel) && (
                <label className="field">
                  <span>目标会话 / 频道 ID（可选，留空使用对应插件默认配置）</span>
                  <input
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    placeholder="例如 Telegram chat_id 或 Slack channel"
                  />
                </label>
              )}

              {availableTools.length > 0 && (
                <details className="auto-tools-details">
                  <summary>高级：授权 Worker 额外调用的插件工具（已选 {selectedTools.length} 个）</summary>
                  <div className="auto-source-pills" style={{ marginTop: "8px" }}>
                    {availableTools.slice(0, 32).map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        className={`filter-chip ${selectedTools.includes(t.name) ? "active" : ""}`}
                        onClick={() => toggleTool(t.name)}
                        title={`${t.pluginName} · ${t.name}`}
                      >
                        {selectedTools.includes(t.name) ? "✓ " : ""}
                        {t.label}
                      </button>
                    ))}
                  </div>
                </details>
              )}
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
