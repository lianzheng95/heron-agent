import { useEffect, useRef, useState } from "react";
import {
  activateApiConnection,
  deleteApiConnection,
  exportIdentity,
  importIdentity,
  runBackup,
  saveApiConnection,
  saveOwner,
  saveSettings,
  updateControls,
  updateProfileProbeConfig,
} from "./api";
import { relativeTime } from "./shared/format";
import type { ApiConnectionView, Bootstrap, CustomProviderConfig, ProfileProbeStatus } from "./types";
import { WorkspacePickerBar } from "./WorkspacePickerBar";
import { PetAvatarStudio } from "./PetAvatarStudio";

/** The built-in local runtime is provisioned server-side; users only manage external API-key providers. */
function userSelectableProviders(providers: Bootstrap["settings"]["providers"]) {
  return providers.filter((item) => item.isCustom || !item.keyless);
}

function ProfileProbeSettings({ status, refresh }: { status?: ProfileProbeStatus; refresh: () => void }) {
  const enabled = status?.enabled !== false;
  const currentK = status?.everyK ?? 5;
  const [enabledDraft, setEnabledDraft] = useState(enabled);
  const [kDraft, setKDraft] = useState(String(currentK));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    setEnabledDraft(enabled);
    setKDraft(String(currentK));
  }, [enabled, currentK]);

  const save = async (patch: { enabled?: boolean; everyK?: number }, msg: string) => {
    setBusy(true);
    try {
      await updateProfileProbeConfig(patch);
      setNote(msg);
      refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-block">
      <div className="settings-block-head">
        <strong>渐进画像询问</strong>
        <small>每 K 轮对话附带一个三选一问题。</small>
      </div>
      <div className="settings-row">
        <label>启用询问</label>
        <div className="settings-actions">
          <button
            type="button"
            className={`toggle ${enabledDraft ? "on" : ""}`}
            aria-pressed={enabledDraft}
            disabled={busy}
            onClick={() => {
              const next = !enabledDraft;
              setEnabledDraft(next);
              void save({ enabled: next }, next ? "已开启渐进询问" : "已关闭渐进询问");
            }}
          >
            <span />
          </button>
          <input
            type="number"
            min={2}
            max={50}
            value={kDraft}
            style={{ width: 80 }}
            disabled={busy || !enabledDraft}
            onChange={(e) => setKDraft(e.target.value)}
          />
          <span className="settings-note">轮 / 次</span>
          {Number(kDraft) !== currentK && Number(kDraft) >= 2 && (
            <button
              type="button"
              className="secondary-btn small"
              onClick={() => void save({ everyK: Number(kDraft) }, `已改为每 ${kDraft} 轮询问一次`)}
            >
              保存间隔
            </button>
          )}
        </div>
      </div>
      {status && (
        <div className="settings-note">
          累计回答 {status.answered} · 跳过 {status.skipped}
          {status.lastAskedAt ? ` · 最近询问 ${relativeTime(status.lastAskedAt)}` : ""}
          {note ? ` · ${note}` : ""}
        </div>
      )}
    </section>
  );
}

/** Section index shown on the left of the embedded 「用户配置」 page. */
const SETTINGS_SECTIONS = [
  { id: "connections", icon: "🔌", label: "API 连接" },
  { id: "settings-model", icon: "🧠", label: "模型与路由" },
  { id: "settings-identity", icon: "🧭", label: "工作区与身份" },
  { id: "settings-runtime", icon: "🛡️", label: "调度护栏与备份" },
  { id: "settings-probe", icon: "💬", label: "渐进画像询问" },
  { id: "settings-pet", icon: "🐦", label: "桌宠形象" },
] as const;

export function SettingsModal({
  bootstrap,
  username,
  onClose,
  onOpenEvolutionMemory,
  onOpenWelcomeWizard,
  refresh,
  embedded = false,
  focus,
}: {
  bootstrap: Bootstrap;
  username: string;
  onClose: () => void;
  onLogout?: () => void;
  onSwitchAccount?: () => void;
  onOpenEvolutionMemory?: () => void;
  onOpenWelcomeWizard?: () => void;
  refresh: () => void;
  embedded?: boolean;
  focus?: string;
}) {
  const providers = userSelectableProviders(bootstrap.settings.providers);
  const [bgProvider, setBgProvider] = useState(() => {
    const saved = bootstrap.settings.backgroundProvider ?? "";
    return providers.some((item) => item.id === saved) ? saved : "";
  });
  const [bgModel, setBgModel] = useState(bootstrap.settings.backgroundModel ?? "");
  const [customProviders, setCustomProviders] = useState<CustomProviderConfig[]>(
    bootstrap.settings.customProviders ?? [],
  );
  const [newCpOpen, setNewCpOpen] = useState(false);
  const [cpDraft, setCpDraft] = useState({ id: "", label: "", baseUrl: "", apiKey: "", modelsText: "" });

  // Multi-API registry. Active switches write settings only: the next chat turn
  // re-reads them, so an in-flight reply is never interrupted.
  const connections = bootstrap.settings.apiConnections ?? [];
  const activeConnection =
    connections.find((item) => item.active) ??
    connections.find((item) => item.id === bootstrap.settings.activeConnectionId);
  const [connFormOpen, setConnFormOpen] = useState(false);
  const [connEditId, setConnEditId] = useState<string | undefined>(undefined);
  const [connName, setConnName] = useState("");
  const [connProvider, setConnProvider] = useState("");
  const [connModel, setConnModel] = useState("");
  const [connApiKey, setConnApiKey] = useState("");
  /** "form" | "activate:<id>" | "delete:<id>" | "key:<id>" | "endpoint" */
  const [connBusy, setConnBusy] = useState<string | null>(null);
  const [connError, setConnError] = useState("");

  const [defaultWorkspace, setDefaultWorkspace] = useState(bootstrap.settings.defaultWorkspace ?? "");
  const [ownerName, setOwnerName] = useState(bootstrap.settings.owner?.name ?? "");
  const [timezone, setTimezone] = useState(bootstrap.settings.owner?.timezone ?? "");

  const [paused, setPaused] = useState(Boolean(bootstrap.settings.paused));
  const [quietStart, setQuietStart] = useState(bootstrap.settings.quietStart ?? "");
  const [quietEnd, setQuietEnd] = useState(bootstrap.settings.quietEnd ?? "");
  const [dailyCostCapUsd, setDailyCostCapUsd] = useState(String(bootstrap.settings.dailyCostCapUsd ?? 0));

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [activeSection, setActiveSection] = useState<string>(SETTINGS_SECTIONS[0].id);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const navLockRef = useRef(0);

  // Highlight the section currently at the top of the scrolling body.
  useEffect(() => {
    const body = bodyRef.current;
    if (!embedded || !body) return;
    const onScroll = () => {
      if (Date.now() < navLockRef.current) return;
      const top = body.getBoundingClientRect().top;
      let current: string = SETTINGS_SECTIONS[0].id;
      for (const section of SETTINGS_SECTIONS) {
        const el = document.getElementById(section.id);
        if (el && el.getBoundingClientRect().top - top <= 96) current = section.id;
        else break;
      }
      setActiveSection(current);
    };
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, [embedded]);

  const jumpToSection = (id: string) => {
    navLockRef.current = Date.now() + 700;
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const jumpToConnections = () => jumpToSection("connections");

  // Deep-link support: the shell may pass a section id (e.g. the chat API
  // switcher's "manage connections" entry); scroll there after first render.
  useEffect(() => {
    if (!focus) return;
    const timer = window.setTimeout(() => {
      const target = document.getElementById(focus);
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      if (SETTINGS_SECTIONS.some((section) => section.id === focus)) setActiveSection(focus);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focus]);

  // bootstrap is the single source of truth after refresh(); keep the local
  // custom-endpoint list in sync with the server snapshot.
  useEffect(() => {
    setCustomProviders(bootstrap.settings.customProviders ?? []);
  }, [bootstrap.settings.customProviders]);

  const flash = (text: string, error = false) => {
    setNotice({ text, error });
    window.setTimeout(() => setNotice(null), 4000);
  };

  const connProviders = providers;
  const connProviderInfo = connProviders.find((item) => item.id === connProvider);
  const connModelOptions = connProviderInfo?.models ?? [];
  const connEditConnection = connEditId ? connections.find((item) => item.id === connEditId) : undefined;
  const bgProviderInfo = connProviders.find((item) => item.id === bgProvider);

  // ----------------------------------------------------- custom endpoints

  const handleAddCustomProvider = async () => {
    const slug = cpDraft.id.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
    const models = cpDraft.modelsText
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!slug || !cpDraft.baseUrl.trim() || models.length === 0) {
      flash("请填写端点 ID、Base URL 与至少一个模型名称", true);
      return;
    }
    const providerId = slug.startsWith("custom-") ? slug : `custom-${slug}`;
    const label = cpDraft.label.trim() || slug;
    // Keys belong to the connection credential store; they are never written
    // into customProviders (bootstrap exposes that list back to the browser).
    const next: CustomProviderConfig = {
      id: providerId,
      label,
      baseUrl: cpDraft.baseUrl.trim(),
      models,
    };
    const nextList = [...customProviders.filter((p) => p.id !== providerId), next];
    const apiKey = cpDraft.apiKey.trim();
    setConnBusy("endpoint");
    setConnError("");
    try {
      await saveSettings({ customProviders: nextList });
      setCustomProviders(nextList);
      await saveApiConnection({
        name: label,
        provider: providerId,
        model: models[0],
        ...(apiKey ? { apiKey } : {}),
        makeActive: true,
      });
      setCpDraft({ id: "", label: "", baseUrl: "", apiKey: "", modelsText: "" });
      setNewCpOpen(false);
      refresh();
      flash(`已添加「${label}」，下一轮对话生效`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "添加自定义端点失败";
      setConnError(message);
      flash(message, true);
    } finally {
      setConnBusy(null);
    }
  };

  const handleRemoveCustomProvider = async (cp: CustomProviderConfig) => {
    const related = connections.filter((connection) => connection.provider === cp.id);
    const extra = related.length > 0 ? `\n同时会删除使用该端点的 ${related.length} 个 API 连接。` : "";
    if (!window.confirm(`确定移除自定义端点「${cp.label}」吗？${extra}`)) return;
    setConnBusy("endpoint");
    setConnError("");
    try {
      const nextList = customProviders.filter((p) => p.id !== cp.id);
      await saveSettings({ customProviders: nextList });
      setCustomProviders(nextList);
      for (const connection of related) {
        try {
          await deleteApiConnection(connection.id);
        } catch {
          // The endpoint is already gone; a stale connection row is harmless.
        }
      }
      if (connEditId && related.some((connection) => connection.id === connEditId)) closeConnectionForm();
      refresh();
      flash(`已移除自定义端点「${cp.label}」`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "移除自定义端点失败";
      setConnError(message);
      flash(message, true);
    } finally {
      setConnBusy(null);
    }
  };

  // ------------------------------------------------------- API connections

  const openNewConnection = () => {
    const fallbackProvider =
      activeConnection && connProviders.some((item) => item.id === activeConnection.provider)
        ? activeConnection.provider
        : connProviders[0]?.id ?? "";
    const info = connProviders.find((item) => item.id === fallbackProvider);
    const options = info?.models ?? [];
    setConnEditId(undefined);
    setConnName("");
    setConnProvider(fallbackProvider);
    setConnModel(activeConnection?.provider === fallbackProvider ? activeConnection.model : options[0] ?? "");
    setConnApiKey("");
    setConnError("");
    setConnFormOpen(true);
  };

  const openEditConnection = (conn: ApiConnectionView) => {
    setConnEditId(conn.id);
    setConnName(conn.name);
    setConnProvider(conn.provider);
    setConnModel(conn.model);
    setConnApiKey("");
    setConnError("");
    setConnFormOpen(true);
  };

  const closeConnectionForm = () => {
    setConnFormOpen(false);
    setConnEditId(undefined);
    setConnName("");
    setConnModel("");
    setConnApiKey("");
  };

  const handleConnectionProviderChange = (nextId: string) => {
    setConnProvider(nextId);
    const info = connProviders.find((item) => item.id === nextId);
    const options = info?.models ?? [];
    setConnModel(options[0] ?? "");
  };

  const handleSaveConnection = async () => {
    const info = connProviders.find((item) => item.id === connProvider);
    if (!info) {
      setConnError("请选择服务商");
      return;
    }
    const model = connModel.trim() || info.models[0] || bootstrap.settings.model;
    if (!model) {
      setConnError("请填写模型 ID");
      return;
    }
    const apiKey = connApiKey.trim();
    setConnBusy("form");
    setConnError("");
    try {
      await saveApiConnection({
        ...(connEditId ? { id: connEditId } : {}),
        name: connName.trim() || info.label,
        provider: info.id,
        model,
        ...(apiKey ? { apiKey } : {}),
        makeActive: true,
      });
      closeConnectionForm();
      refresh();
      flash("已保存，下一轮对话生效");
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "保存 API 连接失败");
    } finally {
      setConnBusy(null);
    }
  };

  const handleActivateConnection = async (conn: ApiConnectionView) => {
    if (conn.active || connBusy) return;
    setConnBusy(`activate:${conn.id}`);
    setConnError("");
    try {
      await activateApiConnection(conn.id);
      refresh();
      flash(`已切换为「${conn.name}」，下一轮对话生效`);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "切换 API 连接失败");
    } finally {
      setConnBusy(null);
    }
  };

  const handleDeleteConnection = async (conn: ApiConnectionView) => {
    const activeNote = conn.active ? "当前连接会顺延到列表中的下一个连接。" : "";
    if (!window.confirm(`确定删除 API 连接「${conn.name}」吗？删除后需要重新注册才能使用该服务商。${activeNote}`)) return;
    setConnBusy(`delete:${conn.id}`);
    setConnError("");
    try {
      await deleteApiConnection(conn.id);
      if (connEditId === conn.id) closeConnectionForm();
      refresh();
      flash(`已删除 API 连接「${conn.name}」`);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "删除 API 连接失败");
    } finally {
      setConnBusy(null);
    }
  };

  const handleClearConnectionKey = async (conn: ApiConnectionView) => {
    if (!window.confirm(`确定清除「${conn.name}」已保存的 API Key 吗？`)) return;
    setConnBusy(`key:${conn.id}`);
    setConnError("");
    try {
      await saveApiConnection({
        id: conn.id,
        name: conn.name,
        provider: conn.provider,
        model: conn.model,
        clearKey: true,
        makeActive: false,
      });
      refresh();
      flash("已清除该连接保存的 API Key");
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "清除 API Key 失败");
    } finally {
      setConnBusy(null);
    }
  };

  /** Jump to the connection editor for a custom endpoint (creating one if none). */
  const handleEditCustomEndpoint = (cp: CustomProviderConfig) => {
    const existing = connections.find((connection) => connection.provider === cp.id);
    if (existing) {
      openEditConnection(existing);
    } else {
      setConnEditId(undefined);
      setConnName(cp.label);
      setConnProvider(cp.id);
      setConnModel(cp.models[0] ?? "");
      setConnApiKey("");
      setConnError("");
      setConnFormOpen(true);
    }
    jumpToConnections();
  };

  // ------------------------------------------------------------ main save

  const handleSaveMain = async () => {
    setBusy(true);
    try {
      // Provider/model/apiKey now live in the API-connections registry above.
      await saveSettings({
        backgroundProvider: bgProvider || "",
        backgroundModel: bgModel || "",
        customProviders,
        defaultWorkspace: defaultWorkspace || undefined,
      });
      await saveOwner({ name: ownerName.trim(), timezone: timezone.trim() });
      await updateControls({
        paused,
        quietStart,
        quietEnd,
        dailyCostCapUsd: Math.max(0, Number(dailyCostCapUsd) || 0),
      });
      refresh();
      flash("设置已保存");
      if (!embedded) onClose();
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存失败", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={embedded ? "embedded-view settings-embedded" : "modal-backdrop"}
      onMouseDown={embedded ? undefined : (event) => event.target === event.currentTarget && onClose()}
    >
      <div className={embedded ? "settings-shell" : "modal settings-modal"}>
        <div className="modal-head">
          <div>
            <div className="modal-kicker">USER CONFIGURATION</div>
            <h2>用户配置</h2>
            <p className="modal-sub">
              当前用户 <strong>{username}</strong>，数据保存在 workspace/{username}/。
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {onOpenWelcomeWizard && (
              <button type="button" className="secondary-btn small" onClick={onOpenWelcomeWizard}>
                ✨ 重看欢迎引导
              </button>
            )}
            {!embedded && (
              <button className="icon-btn" onClick={onClose} aria-label="关闭">
                ✕
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div className={`banner ${notice.error ? "error" : ""}`} style={{ margin: "0 24px 12px" }}>
            {notice.text}
          </div>
        )}

        <div className="modal-body form-grid settings-body" ref={bodyRef}>
          {embedded && (
            <nav className="settings-nav" aria-label="用户配置目录">
              <div className="settings-nav-title">配置目录</div>
              {SETTINGS_SECTIONS.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={`settings-nav-item ${activeSection === section.id ? "active" : ""}`}
                  onClick={() => jumpToSection(section.id)}
                >
                  <span aria-hidden>{section.icon}</span>
                  <span>{section.label}</span>
                </button>
              ))}
              <div className="settings-nav-user">
                <span className="settings-nav-avatar">{(username || "?").slice(0, 1).toUpperCase()}</span>
                <div>
                  <strong>{username}</strong>
                  <small>{bootstrap.settings.providerLabel} · {bootstrap.settings.model}</small>
                </div>
              </div>
            </nav>
          )}
          <div className="settings-cards">
          {/* 1. Multi-API connections: register / switch / edit the active model API */}
          <section className="settings-block settings-wide" id="connections">
            <div className="settings-block-head">
              <div className="api-conn-head">
                <strong>API 连接</strong>
                <span className={`api-conn-count ${activeConnection ? "active" : ""}`}>
                  {connections.length > 0 ? `共 ${connections.length} 个连接` : "未注册连接"}
                  {activeConnection ? ` · 当前使用「${activeConnection.name}」` : ""}
                </span>
              </div>
              <small>切换只写入设置，下一轮对话生效。</small>
            </div>

            {connError && <div className="api-conn-error">{connError}</div>}

            {connections.length === 0 ? (
              <div className="api-conn-empty">
                <span>
                  还没有注册任何 API 连接，当前对话沿用旧配置：{bootstrap.settings.providerLabel} ·{" "}
                  {bootstrap.settings.model}。
                </span>
              </div>
            ) : (
              <div className="api-conn-list">
                {connections.map((conn) => (
                  <div key={conn.id} className={`api-conn-card ${conn.active ? "active" : ""}`}>
                    <div className="api-conn-main">
                      <div className="api-conn-title">
                        <strong>{conn.name}</strong>
                        {conn.active && <span className="api-conn-badge">当前</span>}
                        <span className={`api-conn-key ${conn.hasKey ? "ok" : "warn"}`}>
                          {conn.hasKey ? "Key 已保存" : "无 Key"}
                        </span>
                      </div>
                      <div className="api-conn-meta">
                        <span>{conn.providerLabel}</span>
                        <span aria-hidden>·</span>
                        <code>{conn.model}</code>
                      </div>
                      {!conn.hasKey && (
                        <div className="api-conn-warn">尚未保存 API Key，调用模型可能失败。点「编辑」补填。</div>
                      )}
                    </div>
                    <div className="api-conn-actions">
                      <button
                        type="button"
                        className="secondary-btn small"
                        disabled={conn.active || connBusy !== null}
                        onClick={() => void handleActivateConnection(conn)}
                      >
                        {conn.active ? "使用中" : connBusy === `activate:${conn.id}` ? "切换中…" : "设为当前"}
                      </button>
                      <button
                        type="button"
                        className="ghost-btn small"
                        disabled={connBusy !== null}
                        onClick={() => openEditConnection(conn)}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="text-btn danger"
                        disabled={connBusy !== null}
                        onClick={() => void handleDeleteConnection(conn)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!connFormOpen ? (
              <div className="settings-actions">
                <button
                  type="button"
                  className="primary-btn small"
                  disabled={connBusy !== null}
                  onClick={openNewConnection}
                >
                  ＋ 注册新 API 连接
                </button>
              </div>
            ) : (
              <div className="api-conn-form">
                <div className="api-conn-form-head">
                  <strong>{connEditId ? "编辑 API 连接" : "注册新 API 连接"}</strong>
                </div>
                <div className="auto-form-grid">
                  <label className="field">
                    <span>连接名称</span>
                    <input
                      value={connName}
                      onChange={(e) => setConnName(e.target.value)}
                      placeholder={connProviderInfo?.label ?? "例如：主力 DeepSeek"}
                    />
                  </label>
                  <label className="field">
                    <span>服务商</span>
                    <select value={connProvider} onChange={(e) => handleConnectionProviderChange(e.target.value)}>
                      {connProviders.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                          {item.isCustom ? "（自定义端点）" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="auto-form-grid">
                  <label className="field">
                    <span>模型 ID</span>
                    <input
                      list="api-conn-model-options"
                      value={connModel}
                      onChange={(e) => setConnModel(e.target.value)}
                      placeholder="输入或选择模型 ID…"
                    />
                    <datalist id="api-conn-model-options">
                      {connModelOptions.map((id) => (
                        <option key={id} value={id} />
                      ))}
                    </datalist>
                  </label>
                  <label className="field">
                    <span>API Key</span>
                    <input
                      type="password"
                      value={connApiKey}
                      autoComplete="off"
                      onChange={(e) => setConnApiKey(e.target.value)}
                      placeholder={connEditConnection?.hasKey ? "留空保持已保存的 Key" : "输入 API Key"}
                    />
                  </label>
                </div>
                {connEditConnection?.hasKey && (
                  <div className="api-conn-keyhint">
                    <span className="settings-note">填写新 Key 会覆盖，留空不变。</span>
                    <button
                      type="button"
                      className="text-btn danger"
                      disabled={connBusy !== null}
                      onClick={() => void handleClearConnectionKey(connEditConnection)}
                    >
                      清除已保存的 Key
                    </button>
                  </div>
                )}
                <div className="settings-actions">
                  <button
                    type="button"
                    className="primary-btn small"
                    disabled={connBusy !== null}
                    onClick={() => void handleSaveConnection()}
                  >
                    {connBusy === "form" ? "保存中…" : "保存并启用"}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn small"
                    disabled={connBusy === "form"}
                    onClick={closeConnectionForm}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 2. Primary & Background Model Routing */}
          <section className="settings-block settings-wide" id="settings-model">
            <div className="settings-block-head">
              <strong>模型路由</strong>
              <small>主力对话使用当前 API 连接；后台任务可单独指定轻量模型。</small>
            </div>

            <div className="settings-split">
            <div className="settings-col">
            <div className="settings-row">
              <label>当前 API 连接</label>
              <div className="settings-actions api-conn-current">
                <span className="api-conn-current-text">
                  {activeConnection ? (
                    <>
                      <strong>{activeConnection.name}</strong>
                      <span>
                        {activeConnection.providerLabel} · {activeConnection.model}
                      </span>
                    </>
                  ) : (
                    <>
                      <strong>尚未注册</strong>
                      <span>
                        沿用旧配置：{bootstrap.settings.providerLabel} · {bootstrap.settings.model}
                      </span>
                    </>
                  )}
                </span>
                <button type="button" className="secondary-btn small" onClick={jumpToConnections}>
                  管理 API 连接 →
                </button>
              </div>
            </div>

            </div>

            <div className="settings-col">
            <div className="settings-row">
              <label>后台轻量模型</label>
              <div className="auto-form-grid" style={{ flex: 1 }}>
                <select
                  value={bgProvider}
                  onChange={(e) => {
                    const nextBg = e.target.value;
                    setBgProvider(nextBg);
                    const info = connProviders.find((p) => p.id === nextBg);
                    setBgModel(info?.models[0] ?? "");
                  }}
                >
                  <option value="">跟随主力模型（默认）</option>
                  {connProviders.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                {bgProvider && (
                  <>
                    <input
                      list="settings-bg-models"
                      value={bgModel}
                      onChange={(e) => setBgModel(e.target.value)}
                      placeholder="输入或选择后台模型 ID…"
                    />
                    <datalist id="settings-bg-models">
                      {(bgProviderInfo?.models ?? []).map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </>
                )}
              </div>
            </div>

            {/* Custom OpenAI-Compatible Endpoints */}
            <div style={{ marginTop: 10 }}>
              <div className="auto-field-head">
                <span className="settings-note">自定义 OpenAI 兼容端点</span>
                <button type="button" className="text-btn" onClick={() => setNewCpOpen((v) => !v)}>
                  {newCpOpen ? "收起" : "＋ 添加自定义端点"}
                </button>
              </div>
              {customProviders.length > 0 && (
                <div className="evo-commit-list" style={{ marginTop: 8 }}>
                  {customProviders.map((cp) => {
                    const endpointHasKey = connProviders.find((p) => p.id === cp.id)?.hasKey ?? false;
                    return (
                      <div key={cp.id} className="evo-commit-row">
                        <div>
                          <strong>{cp.label}</strong> <code>{cp.baseUrl}</code>
                          <small className="view-muted">
                            {" "}
                            · 模型：{cp.models.join(", ")} · Key：{endpointHasKey ? "已保存" : "未保存"}
                          </small>
                        </div>
                        <div className="api-conn-inline-actions">
                          <button
                            type="button"
                            className="text-btn"
                            disabled={connBusy !== null}
                            onClick={() => handleEditCustomEndpoint(cp)}
                          >
                            编辑 Key
                          </button>
                          <button
                            type="button"
                            className="text-btn danger"
                            disabled={connBusy !== null}
                            onClick={() => void handleRemoveCustomProvider(cp)}
                          >
                            移除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {newCpOpen && (
                <div className="evo-inline-editor" style={{ marginTop: 8 }}>
                  <div className="auto-form-grid">
                    <input
                      value={cpDraft.id}
                      onChange={(e) => setCpDraft({ ...cpDraft, id: e.target.value })}
                      placeholder="英文标识（如 siliconflow）"
                    />
                    <input
                      value={cpDraft.label}
                      onChange={(e) => setCpDraft({ ...cpDraft, label: e.target.value })}
                      placeholder="显示名称（如 硅基流动）"
                    />
                  </div>
                  <div className="auto-form-grid">
                    <input
                      value={cpDraft.baseUrl}
                      onChange={(e) => setCpDraft({ ...cpDraft, baseUrl: e.target.value })}
                      placeholder="Base URL (如 https://api.siliconflow.cn/v1)"
                    />
                    <input
                      type="password"
                      value={cpDraft.apiKey}
                      onChange={(e) => setCpDraft({ ...cpDraft, apiKey: e.target.value })}
                      placeholder="API Key（可留空）"
                    />
                  </div>
                  <input
                    value={cpDraft.modelsText}
                    onChange={(e) => setCpDraft({ ...cpDraft, modelsText: e.target.value })}
                    placeholder="支持的模型列表，用英文逗号分隔（如 Qwen/Qwen2.5-72B-Instruct）"
                  />
                  <div className="settings-actions">
                    <button
                      type="button"
                      className="secondary-btn small"
                      disabled={connBusy !== null}
                      onClick={() => void handleAddCustomProvider()}
                    >
                      {connBusy === "endpoint" ? "保存中…" : "保存端点并注册连接"}
                    </button>
                  </div>
                </div>
              )}
            </div>
            </div>
            </div>
          </section>

          {/* 3. Default Workspace & Owner Identity */}
          <section className="settings-block" id="settings-identity">
            <div className="settings-block-head">
              <strong>默认工作区与主人身份</strong>
            </div>
            <div className="field">
              <span>默认会话工作区目录</span>
              <WorkspacePickerBar
                value={defaultWorkspace}
                defaultWorkspace={bootstrap.settings.defaultWorkspace ?? ""}
                recentWorkspaces={bootstrap.settings.recentWorkspaces}
                compact
                onChange={setDefaultWorkspace}
              />
            </div>
            <div className="auto-form-grid" style={{ marginTop: 10 }}>
              <label className="field">
                <span>主人称呼</span>
                <input value={ownerName} onChange={(e) => setOwnerName(e.target.value)} placeholder="例如：Alex" />
              </label>
              <label className="field">
                <span>时区</span>
                <input value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Asia/Shanghai" />
              </label>
            </div>
            <div className="settings-actions" style={{ marginTop: 10 }}>
              {onOpenEvolutionMemory && (
                <button type="button" className="secondary-btn small" onClick={onOpenEvolutionMemory}>
                  前往维护 USER.md 画像与四层记忆 →
                </button>
              )}
              <button
                type="button"
                className="ghost-btn small"
                onClick={async () => {
                  const card = await exportIdentity();
                  const blob = new Blob([JSON.stringify(card, null, 2)], { type: "application/json" });
                  const href = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = href;
                  a.download = `heron-identity-${username}.json`;
                  a.click();
                  URL.revokeObjectURL(href);
                  flash("已导出身份与画像备份卡（不含密钥）");
                }}
              >
                导出身份画像卡
              </button>
              <label className="ghost-btn small" style={{ cursor: "pointer" }}>
                导入身份画像卡
                <input
                  type="file"
                  accept="application/json"
                  style={{ display: "none" }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const parsed = JSON.parse(await file.text());
                    await importIdentity(parsed, true);
                    refresh();
                    flash("已导入身份与画像备份卡");
                  }}
                />
              </label>
            </div>
          </section>

          {/* 4. Global Runtime Controls & Backup */}
          <section className="settings-block" id="settings-runtime">
            <div className="settings-block-head">
              <strong>全局调度护栏与数据备份</strong>
            </div>
            <div className="settings-row">
              <label>后台总开关</label>
              <div className="settings-actions">
                <button
                  type="button"
                  className={`toggle ${!paused ? "on" : ""}`}
                  aria-pressed={!paused}
                  onClick={() => setPaused((v) => !v)}
                >
                  <span />
                </button>
                <span className="settings-note">{paused ? "已全局暂停后台派发" : "后台常驻调度运行中"}</span>
              </div>
            </div>
            <div className="auto-form-grid">
              <label className="field">
                <span>免打扰开始时间</span>
                <input type="time" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} />
              </label>
              <label className="field">
                <span>免打扰结束时间</span>
                <input type="time" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} />
              </label>
              <label className="field">
                <span>每日花费上限（USD，0 为不限）</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={dailyCostCapUsd}
                  onChange={(e) => setDailyCostCapUsd(e.target.value)}
                />
              </label>
            </div>
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="secondary-btn small"
                onClick={async () => {
                  const b = await runBackup();
                  flash(`SQLite 在线备份完成：${b.path}`);
                }}
              >
                💾 立即备份本地 SQLite 数据库
              </button>
            </div>
          </section>

          <div className="settings-anchor" id="settings-probe">
            <ProfileProbeSettings status={bootstrap.settings.profileProbe} refresh={refresh} />
          </div>

          {/* 5. Companion Desktop Pet & Custom Avatar Studio */}
          <section className="settings-block" id="settings-pet">
            <PetAvatarStudio onSaved={() => flash("陪伴桌宠形象已更新并同步")} />
          </section>
          </div>
        </div>

        <div className="modal-foot settings-foot">
          <span className="settings-note">
            即时生效：API 连接、自定义端点、画像、桌宠；其余设置需保存。
          </span>
          <div className="spacer" />
          {!embedded && (
            <button className="secondary-btn" onClick={onClose}>
              关闭
            </button>
          )}
          <button className="primary-btn" onClick={() => void handleSaveMain()} disabled={busy}>
            {busy ? "保存中…" : "保存工作区与运行设置"}
          </button>
        </div>
      </div>
    </div>
  );
}
