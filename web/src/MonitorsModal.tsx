import { useEffect, useMemo, useState } from "react";
import type { ChangeEvent } from "react";
import type { Bootstrap, MonitorTemplate, Source } from "./types";
import {
  addCalendarSource,
  addRssSource,
  addWebhookSource,
  applyTemplate,
  createMonitor,
  getTemplates,
  importMonitor,
  type WebhookPlatform,
} from "./api";
import { MonitorConfigCard } from "./MonitorConfigCard";
import { JsonView } from "./JsonView";

/**
 * Every user-configurable push source has a callback URL, not only the generic
 * "webhook" type. Keep this list aligned with `isPushSourceType()` in
 * server/connectors.ts (digest/manual are internal and never listed here).
 */
const PUSH_SOURCE_OPTIONS: Array<{ id: Source["type"]; label: string }> = [
  { id: "webhook", label: "Generic" },
  { id: "feishu", label: "Feishu" },
  { id: "slack", label: "Slack" },
  { id: "email", label: "Email" },
  { id: "wecom", label: "WeCom" },
  { id: "dingtalk", label: "DingTalk" },
  { id: "ruliu", label: "Ruliu" },
];
const PUSH_SOURCE_TYPES = new Set<Source["type"]>(PUSH_SOURCE_OPTIONS.map((option) => option.id));
const pushSourceLabel = (type: Source["type"]): string =>
  PUSH_SOURCE_OPTIONS.find((option) => option.id === type)?.label ?? type;

function timeLabel(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function shortText(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function ModalIcon({ name }: { name: "plus" | "close" }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (name === "close") {
    return (
      <svg viewBox="0 0 24 24" {...common}>
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" {...common}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function MonitorsModal({
  bootstrap,
  onClose,
  refresh,
  onOpenChat,
  onOpenFeishu,
}: {
  bootstrap: Bootstrap;
  onClose: () => void;
  refresh: () => void;
  onOpenChat: () => void;
  onOpenFeishu: () => void;
}) {
  const selectableSources = useMemo(
    () => bootstrap.state.sources.filter((source) => source.type !== "digest"),
    [bootstrap.state.sources],
  );
  const [monitorName, setMonitorName] = useState("");
  const [monitorIntent, setMonitorIntent] = useState("");
  const [monitorSources, setMonitorSources] = useState<string[]>(() =>
    selectableSources[0] ? [selectableSources[0].id] : [],
  );
  const validMonitorSources = useMemo(
    () => monitorSources.filter((id) => Boolean(id) && selectableSources.some((source) => source.id === id)),
    [monitorSources, selectableSources],
  );
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [webhookName, setWebhookName] = useState("");
  const [createError, setCreateError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [webhookPlatform, setWebhookPlatform] = useState<WebhookPlatform>("webhook");
  const [webhookError, setWebhookError] = useState("");
  const [copiedWebhookId, setCopiedWebhookId] = useState<string | null>(null);
  const [calendarName, setCalendarName] = useState("");
  const [calendarUrl, setCalendarUrl] = useState("");
  const [calendarError, setCalendarError] = useState("");
  const [templates, setTemplates] = useState<MonitorTemplate[]>([]);
  const [templateNotice, setTemplateNotice] = useState("");
  const [importNotice, setImportNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const webhookSources = bootstrap.state.sources.filter(
    (source) => PUSH_SOURCE_TYPES.has(source.type) && !source.config?.watch,
  );
  const previewVolume = validMonitorSources.some(
    (id) => bootstrap.state.sources.find((source) => source.id === id)?.type === "arxiv",
  )
    ? { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 }
    : { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 50 };

  const create = async () => {
    if (!monitorName.trim() || !monitorIntent.trim() || !validMonitorSources.length) return;
    setBusy(true);
    setCreateError("");
    try {
      await createMonitor(monitorName.trim(), monitorIntent.trim(), validMonitorSources);
      setMonitorName("");
      setMonitorIntent("");
      refresh();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const addSource = async () => {
    if (!sourceName.trim()) {
      setSourceError("请填写来源名称。");
      return;
    }
    if (!/^https?:\/\//i.test(sourceUrl.trim())) {
      setSourceError("请填写合法的 http(s):// 订阅地址。");
      return;
    }
    setBusy(true);
    setSourceError("");
    try {
      await addRssSource(sourceName.trim(), sourceUrl.trim());
      setSourceName("");
      setSourceUrl("");
      refresh();
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const webhookUrl = (source: Source) => {
    const base = `${bootstrap.server.webhookBaseUrl}/api/hooks/${encodeURIComponent(source.id)}`;
    return source.config.secret ? `${base}?token=${encodeURIComponent(source.config.secret)}` : base;
  };

  const copyWebhook = async (source: Source) => {
    try {
      await navigator.clipboard?.writeText(webhookUrl(source));
      setCopiedWebhookId(source.id);
      setTimeout(() => setCopiedWebhookId((current) => (current === source.id ? null : current)), 1800);
    } catch {
      // clipboard permission may be denied in non-secure contexts
    }
  };

  const addWebhook = async () => {
    if (!webhookName.trim()) return;
    setBusy(true);
    setWebhookError("");
    try {
      await addWebhookSource(webhookName.trim(), webhookSecret.trim() || undefined, webhookPlatform);
      setWebhookName("");
      setWebhookSecret("");
      refresh();
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const addCalendar = async () => {
    if (!calendarName.trim()) {
      setCalendarError("请填写日历来源名称。");
      return;
    }
    if (!/^https?:\/\//i.test(calendarUrl.trim())) {
      setCalendarError("请填写合法的 http(s):// ICS 订阅地址。");
      return;
    }
    setBusy(true);
    setCalendarError("");
    try {
      await addCalendarSource(calendarName.trim(), calendarUrl.trim());
      setCalendarName("");
      setCalendarUrl("");
      refresh();
    } catch (error) {
      setCalendarError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void getTemplates()
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, []);

  const useTemplate = async (id: string) => {
    setBusy(true);
    setTemplateNotice("");
    try {
      const result = await applyTemplate(id);
      setTemplateNotice(`已创建「${result.monitor.name}」，现在开始关注了。`);
      refresh();
    } catch (error) {
      setTemplateNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 256 * 1024) {
      setImportNotice("文件太大（上限 256 KB）。");
      return;
    }
    setBusy(true);
    setImportNotice("");
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const result = await importMonitor(parsed.bundle ?? parsed);
      setImportNotice(`已导入「${result.monitor.name}」，可在列表里查看或编辑。`);
      refresh();
    } catch (error) {
      setImportNotice(`导入失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal monitors-modal">
        <div className="modal-head">
          <div>
            <div className="modal-kicker">关注任务</div>
            <h2>关注任务</h2>
            <p className="modal-sub">每个任务独立启停，状态会保留；来源只是底层连接，不需要单独维护。</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <ModalIcon name="close" />
          </button>
        </div>

        <div className="modal-body">
          <div className="config-note">
            每个关注任务都有自己的开关和状态，修改会保留到下次打开应用。先用一句话说明它在做什么；需要改细节点「编辑」，习惯直接改配置的展开「原始配置」。
          </div>
          <div className="monitor-list">
            {bootstrap.state.monitors.length === 0 ? (
              <div className="monitor-empty">还没有关注任务。用下面的表单，或在对话里说一句你要关注什么。</div>
            ) : (
              bootstrap.state.monitors.map((monitor) => (
                <MonitorConfigCard
                  key={monitor.id}
                  monitor={monitor}
                  sources={bootstrap.state.sources}
                  refresh={refresh}
                  onOpenChat={onOpenChat}
                />
              ))
            )}
          </div>
          {templates.length > 0 && (
            <div className="template-section">
              <div className="form-title">快速开始</div>
              <p className="form-hint">常用任务已经配好来源和判断标准，一键创建后还可以再编辑。</p>
              {templateNotice && <div className="view-notice">{templateNotice}</div>}
              <div className="template-grid" id="template-grid">
                {templates.map((template) => (
                  <article key={template.id} className="template-card">
                    <header>
                      <strong>{template.title}</strong>
                      <span className="template-tags">{template.tags.join(" · ")}</span>
                    </header>
                    <p>{template.description}</p>
                    <footer>
                      <span className="view-muted">{template.source.type === "arxiv" ? "arXiv" : "RSS"} · {template.source.name}</span>
                      <button className="ghost-btn small" disabled={busy} onClick={() => void useTemplate(template.id)}>
                        一键创建
                      </button>
                    </footer>
                  </article>
                ))}
              </div>
            </div>
          )}

          <div className="form-card import-card">
            <div className="form-title">导入分享的配置</div>
            <p className="form-hint">
              别人用「分享」导出的 JSON 文件，选进来就能复刻一个关注任务（只带配置，不带历史结果）。
            </p>
            <div className="form-row">
              <input type="file" accept="application/json,.json" onChange={(event) => void importFile(event)} disabled={busy} />
            </div>
            {importNotice && <div className="view-notice">{importNotice}</div>}
          </div>

          <div className="form-card">
            <div className="form-title">新建关注任务</div>
            <div className="form-hint">
              写清楚“关注什么、怎么判断、结果要什么样子”。默认有新内容就分析，每次最多 5 条；每条结果约 $0.003，每次条数随时可以改。
            </div>
            <div className="form-grid">
              <input placeholder="名称，例如 高引 + 开源代码" value={monitorName} onChange={(event) => setMonitorName(event.target.value)} />
              <textarea
                placeholder="你要什么？例如：只关注办公场景的 agent 论文，讲清动机/方法/结果；不相关就跳过。"
                value={monitorIntent}
                onChange={(event) => setMonitorIntent(event.target.value)}
                rows={3}
              />
              <div className="check-list">
                {bootstrap.state.sources.length === 0 ? (
                  <div className="check-empty">还没有来源。展开下方「添加 RSS / Atom 来源」先接入一个。</div>
                ) : (
                  selectableSources.map((source) => (
                    <label
                      key={source.id}
                      className={`check-item source-check ${source.lastError ? "has-error" : ""}`}
                      title={source.lastError ? shortText(source.lastError, 160) : `上次检查：${source.lastChecked ? timeLabel(source.lastChecked) : "尚未检查"}`}
                    >
                      <input
                        type="checkbox"
                        checked={monitorSources.includes(source.id)}
                        onChange={(event) => {
                          setMonitorSources((current) =>
                            event.target.checked ? [...current, source.id] : current.filter((id) => id !== source.id),
                          );
                        }}
                      />
                      <span className={`source-health ${source.lastError ? "error" : "ok"}`} />
                      {source.name}
                      {source.lastError && <span className="source-error-chip">异常</span>}
                    </label>
                  ))
                )}
              </div>
              {bootstrap.state.sources.some((source) => source.type === "feishu" && source.config.watch) ? (
                <div className="form-hint">
                  飞书已接入：来源「飞书（实时监听）」在上面的勾选里，勾上就能盯着群里新消息。
                </div>
              ) : (
                <div className="form-hint">
                  想让 Heron 盯着飞书群的消息？
                  <button type="button" className="link-btn" onClick={onOpenFeishu}>
                    接入飞书机器人
                  </button>
                  （填 App ID / Secret 就行，长连接收事件，不需要公网地址）
                </div>
              )}
              <details className="config-preview">
                <summary>预览 config</summary>
                <JsonView
                  value={{
                    id: "<created automatically>",
                    name: monitorName.trim() || "<name>",
                    enabled: true,
                    sourceIds: validMonitorSources,
                    intent: monitorIntent.trim() || "<intent>",
                    createdAt: "<created automatically>",
                    volume: previewVolume,
                  }}
                  className="monitor-config"
                />
              </details>
              <button
                className="primary-btn"
                onClick={create}
                disabled={busy || !monitorName.trim() || !monitorIntent.trim() || !validMonitorSources.length}
              >
                <ModalIcon name="plus" /> 创建关注任务
              </button>
              {createError && <div className="config-error" role="alert">{createError}</div>}
            </div>
            <details className="source-add">
              <summary>添加 RSS / Atom 来源</summary>
              <div className="source-add-body">
                <div className="form-row">
                  <input placeholder="名称，例如 Hugging Face Blog" value={sourceName} onChange={(event) => setSourceName(event.target.value)} />
                  <input placeholder="https://…/feed.xml" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} />
                  <button className="primary-btn" onClick={addSource} disabled={busy}>
                    <ModalIcon name="plus" /> 添加
                  </button>
                </div>
                <div className="form-hint">来源是底层连接；更多信息源（高德、IMAP 邮箱、GitHub、Todoist、汇率、Steam 等 46 个插件）可在左侧「插件」页一键接入。</div>
                {sourceError && <div className="config-error" role="alert">{sourceError}</div>}
              </div>
            </details>
            <details className="source-add">
              <summary>添加 Calendar（ICS）来源</summary>
              <div className="source-add-body">
                <div className="form-row">
                  <input placeholder="名称，例如 团队日历" value={calendarName} onChange={(event) => setCalendarName(event.target.value)} />
                  <input placeholder="https://…/calendar.ics" value={calendarUrl} onChange={(event) => setCalendarUrl(event.target.value)} />
                  <button className="primary-btn" onClick={addCalendar} disabled={busy}>
                    <ModalIcon name="plus" /> 添加
                  </button>
                </div>
                <div className="form-hint">公开或私密 ICS 订阅地址；事件会自动进入关注任务的处理流程。</div>
                {calendarError && <div className="config-error" role="alert">{calendarError}</div>}
              </div>
            </details>
            <details className="source-add">
              <summary>添加 Webhook / 应用事件来源</summary>
              <div className="source-add-body">
                <div className="form-row">
                  <input placeholder="名称，例如 飞书机器人事件" value={webhookName} onChange={(event) => setWebhookName(event.target.value)} />
                  <select
                    className="webhook-platform"
                    value={webhookPlatform}
                    onChange={(event) => setWebhookPlatform(event.target.value as WebhookPlatform)}
                    aria-label="Webhook 平台格式"
                  >
                    <option value="webhook">Generic</option>
                    <option value="feishu">Feishu</option>
                    <option value="slack">Slack</option>
                    <option value="email">Email</option>
                    <option value="wecom">WeCom</option>
                    <option value="dingtalk">DingTalk</option>
                    <option value="ruliu">Ruliu</option>
                  </select>
                  <input
                    placeholder="Token（可选；飞书验证 token 可填这里，留空自动生成）"
                    value={webhookSecret}
                    onChange={(event) => setWebhookSecret(event.target.value)}
                  />
                  <button className="primary-btn" onClick={addWebhook} disabled={busy || !webhookName.trim()}>
                    <ModalIcon name="plus" /> 生成 Webhook 地址
                  </button>
                </div>
                <div className="form-hint">
                  JSON POST。预设支持飞书/Slack/Email/WeCom/DingTalk/Ruliu；实时 IMAP 邮箱、高德、钉钉/企业微信/Telegram/Slack 双向应用等可在左侧「插件」页直接接入。外部服务推送需配置 PUBLIC_BASE_URL。
                </div>
                {webhookError && <div className="config-error" role="alert">{webhookError}</div>}
                {webhookSources.length > 0 && (
                  <div className="webhook-list">
                    {webhookSources.map((source) => (
                      <div className="webhook-row" key={source.id}>
                        <div className="webhook-name">
                          {source.name}
                          <span className="webhook-kind">{pushSourceLabel(source.type)}</span>
                        </div>
                        <code className="webhook-url">{webhookUrl(source)}</code>
                        <button
                          className="text-btn"
                          onClick={() => void copyWebhook(source)}
                        >
                          {copiedWebhookId === source.id ? "已复制" : "复制"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {webhookSources.some((source) => source.type !== "webhook") && (
                  <div className="form-hint">
                    平台型来源（Feishu / Slack / WeCom / DingTalk / Ruliu / Email）同样使用上面的地址：填到对应开放平台的事件订阅里。
                    地址默认是本机 127.0.0.1，外部服务访问需要配置 PUBLIC_BASE_URL 或隧道。
                  </div>
                )}
              </div>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}
