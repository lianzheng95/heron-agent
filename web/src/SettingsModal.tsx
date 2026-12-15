import { useEffect, useMemo, useRef, useState } from "react";
import {
  deleteApiConnection,
  exportIdentity,
  getMemory,
  importIdentity,
  runBackup,
  saveApiConnection,
  saveMemory,
  saveOwner,
  saveSettings,
  updateControls,
  updateProfileProbeConfig,
} from "./api";
import { PetAvatarStudio } from "./PetAvatarStudio";
import { relativeTime } from "./shared/format";
import type { ApiConnectionView, Bootstrap, CustomProviderConfig } from "./types";

const CUSTOM_NEW_PROVIDER_VALUE = "__new_custom_openai__";
const VIDEO_CAPABLE_PROVIDER_IDS = new Set(["doubao", "google", "openai", "minimax"]);

const TIMEZONE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "Asia/Shanghai", label: "Asia/Shanghai (UTC+08:00)" },
  { value: "Asia/Hong_Kong", label: "Asia/Hong_Kong (UTC+08:00)" },
  { value: "Asia/Taipei", label: "Asia/Taipei (UTC+08:00)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (UTC+08:00)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (UTC+09:00)" },
  { value: "Asia/Seoul", label: "Asia/Seoul (UTC+09:00)" },
  { value: "Asia/Bangkok", label: "Asia/Bangkok (UTC+07:00)" },
  { value: "Asia/Dubai", label: "Asia/Dubai (UTC+04:00)" },
  { value: "Europe/London", label: "Europe/London (UTC+00:00)" },
  { value: "Europe/Berlin", label: "Europe/Berlin (UTC+01:00)" },
  { value: "Europe/Paris", label: "Europe/Paris (UTC+01:00)" },
  { value: "America/New_York", label: "America/New_York (UTC-05:00)" },
  { value: "America/Chicago", label: "America/Chicago (UTC-06:00)" },
  { value: "America/Denver", label: "America/Denver (UTC-07:00)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (UTC-08:00)" },
  { value: "Australia/Sydney", label: "Australia/Sydney (UTC+10:00)" },
  { value: "Pacific/Auckland", label: "Pacific/Auckland (UTC+12:00)" },
  { value: "UTC", label: "UTC (UTC+00:00)" },
];

function detectDefaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}

/** The built-in local runtime is provisioned server-side; users manage external API-key providers. */
function userSelectableProviders(providers: Bootstrap["settings"]["providers"]) {
  return providers.filter((item) => item.isCustom || !item.keyless);
}

export function SettingsModal({
  bootstrap,
  username,
  userDir,
  onClose,
  onOpenWelcomeWizard,
  refresh,
  embedded = false,
  focus,
  theme = "system",
  onThemeChange,
  petVisible = false,
  onTogglePet,
}: {
  bootstrap: Bootstrap;
  username: string;
  userDir?: string;
  onClose: () => void;
  onLogout?: () => void;
  onSwitchAccount?: () => void;
  onOpenEvolutionMemory?: () => void;
  onOpenWelcomeWizard?: () => void;
  refresh: () => void;
  embedded?: boolean;
  focus?: string;
  /** Colour theme for the whole app ("system" | "light" | "dark"). */
  theme?: "system" | "light" | "dark";
  onThemeChange?: (theme: "system" | "light" | "dark") => void;
  /** Desktop companion pet window visibility (desktop shell only). */
  petVisible?: boolean;
  onTogglePet?: (visible: boolean) => void;
}) {
  const providers = userSelectableProviders(bootstrap.settings.providers);
  const allConnections = bootstrap.settings.apiConnections ?? [];

  /**
   * Configured API connections: every added connection with an active credential
   * renders as its own row (empty list when the user has not added any yet).
   */
  const configuredConnections = useMemo(
    () => allConnections.filter((conn) => conn.hasKey),
    [allConnections],
  );

  const hasVideoApiKey = useMemo(
    () =>
      configuredConnections.some(
        (conn) =>
          VIDEO_CAPABLE_PROVIDER_IDS.has(conn.provider) ||
          /seedance|video|视频|ark|volces|kling|可灵|runway|veo|sora/i.test(
            `${conn.name} ${conn.providerLabel}`,
          ),
      ),
    [configuredConnections],
  );

  // Notice banner
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const flash = (text: string, error = false) => {
    setNotice({ text, error });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4000);
  };

  useEffect(() => {
    if (embedded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [embedded, onClose]);

  useEffect(() => {
    if (!focus) return;
    const timer = window.setTimeout(() => {
      document.getElementById(focus)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [focus]);

  // ==================== Section 1: 用户画像（含渐进画像询问）
  const fallbackTz = useMemo(() => detectDefaultTimezone(), []);
  const [ownerName, setOwnerName] = useState(bootstrap.settings.owner?.name ?? "");
  const [timezone, setTimezone] = useState(bootstrap.settings.owner?.timezone || fallbackTz);
  const [profileRaw, setProfileRaw] = useState("");
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);

  const probeStatus = bootstrap.settings.profileProbe;
  const probeEnabled = probeStatus?.enabled !== false;
  const currentProbeK = probeStatus?.everyK ?? 5;
  const [probeEnabledDraft, setProbeEnabledDraft] = useState(probeEnabled);
  const [probeKDraft, setProbeKDraft] = useState(String(currentProbeK));
  const [probeBusy, setProbeBusy] = useState(false);

  useEffect(() => {
    setOwnerName(bootstrap.settings.owner?.name ?? "");
    setTimezone(bootstrap.settings.owner?.timezone || fallbackTz);
  }, [bootstrap.settings.owner?.name, bootstrap.settings.owner?.timezone, fallbackTz]);

  useEffect(() => {
    setProbeEnabledDraft(probeEnabled);
    setProbeKDraft(String(currentProbeK));
  }, [probeEnabled, currentProbeK]);

  const timezoneSelectOptions = useMemo(() => {
    if (!timezone || TIMEZONE_OPTIONS.some((opt) => opt.value === timezone)) {
      return TIMEZONE_OPTIONS;
    }
    return [{ value: timezone, label: timezone }, ...TIMEZONE_OPTIONS];
  }, [timezone]);

  const reloadProfileMemory = async () => {
    try {
      const doc = await getMemory();
      setProfileRaw(doc.raw ?? "");
      setProfileLoaded(true);
    } catch {
      setProfileLoaded(true);
    }
  };

  useEffect(() => {
    void reloadProfileMemory();
  }, [username]);

  const handleSaveProfile = async () => {
    setProfileBusy(true);
    try {
      await saveOwner({ name: ownerName.trim(), timezone: timezone.trim() });
      if (profileLoaded) {
        await saveMemory({ raw: profileRaw });
      }
      refresh();
      flash("用户画像已保存");
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存用户画像失败", true);
    } finally {
      setProfileBusy(false);
    }
  };

  const handleToggleProbe = async (nextEnabled: boolean) => {
    setProbeEnabledDraft(nextEnabled);
    setProbeBusy(true);
    try {
      await updateProfileProbeConfig({ enabled: nextEnabled });
      refresh();
      flash(nextEnabled ? "已开启渐进画像询问" : "已关闭渐进画像询问");
    } catch (err) {
      setProbeEnabledDraft(probeEnabled);
      flash(err instanceof Error ? err.message : "更新渐进询问状态失败", true);
    } finally {
      setProbeBusy(false);
    }
  };

  const handleSaveProbeInterval = async () => {
    if (!probeEnabledDraft) return;
    const parsed = Math.max(2, Math.min(50, Math.round(Number(probeKDraft) || 5)));
    setProbeKDraft(String(parsed));
    setProbeBusy(true);
    try {
      await updateProfileProbeConfig({ everyK: parsed });
      refresh();
      flash(`询问频率已更新为每 ${parsed} 轮会话一次`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存询问频率失败", true);
    } finally {
      setProbeBusy(false);
    }
  };

  // ==================== Section 2: API 连接
  const [customProviders, setCustomProviders] = useState<CustomProviderConfig[]>(
    bootstrap.settings.customProviders ?? [],
  );
  useEffect(() => {
    setCustomProviders(bootstrap.settings.customProviders ?? []);
  }, [bootstrap.settings.customProviders]);

  const [connFormOpen, setConnFormOpen] = useState(false);
  const [connEditId, setConnEditId] = useState<string | undefined>(undefined);
  const [connProvider, setConnProvider] = useState("");
  const [customLabel, setCustomLabel] = useState("");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [connApiKey, setConnApiKey] = useState("");
  const [showConnKey, setShowConnKey] = useState(false);
  const [connBusy, setConnBusy] = useState<string | null>(null);
  const [connError, setConnError] = useState("");

  const isAddingNewCustom = connProvider === CUSTOM_NEW_PROVIDER_VALUE;
  const connProviderInfo = providers.find((item) => item.id === connProvider);
  const editingConnection = useMemo(
    () => (connEditId ? allConnections.find((item) => item.id === connEditId) : undefined),
    [allConnections, connEditId],
  );

  const openNewConnection = (preferredProviderId?: string) => {
    const firstUnconfigured =
      providers.find((p) => !configuredConnections.some((c) => c.provider === p.id))?.id ??
      providers[0]?.id ??
      "";
    const chosenProvider =
      preferredProviderId && providers.some((p) => p.id === preferredProviderId)
        ? preferredProviderId
        : firstUnconfigured;
    setConnEditId(undefined);
    setConnProvider(chosenProvider);
    const matchedCp = customProviders.find((cp) => cp.id === chosenProvider);
    setCustomLabel(matchedCp?.label ?? "");
    setCustomBaseUrl(matchedCp?.baseUrl ?? "");
    setConnApiKey("");
    setShowConnKey(false);
    setConnError("");
    setConnFormOpen(true);
  };

  const openEditConnection = (conn: ApiConnectionView) => {
    setConnEditId(conn.id);
    setConnProvider(conn.provider);
    const matchedCp = customProviders.find((cp) => cp.id === conn.provider);
    setCustomLabel(matchedCp?.label ?? "");
    setCustomBaseUrl(matchedCp?.baseUrl ?? "");
    setConnApiKey("");
    setShowConnKey(false);
    setConnError("");
    setConnFormOpen(true);
  };

  const closeConnectionForm = () => {
    setConnFormOpen(false);
    setConnEditId(undefined);
    setCustomLabel("");
    setCustomBaseUrl("");
    setConnApiKey("");
    setShowConnKey(false);
    setConnError("");
  };

  const handleConnectionProviderChange = (nextId: string) => {
    setConnProvider(nextId);
    if (nextId === CUSTOM_NEW_PROVIDER_VALUE) {
      setCustomLabel("");
      setCustomBaseUrl("");
      return;
    }
    const matchedCp = customProviders.find((cp) => cp.id === nextId);
    setCustomLabel(matchedCp?.label ?? "");
    setCustomBaseUrl(matchedCp?.baseUrl ?? "");
  };

  const handleJumpToAddVideoApi = () => {
    openNewConnection("doubao");
    flash("请先配置视频生成模型的 API Key");
    window.setTimeout(() => {
      document.getElementById("connections")?.scrollIntoView({ behavior: "smooth", block: "start" });
      window.setTimeout(() => {
        (document.getElementById("ucfg-conn-key") as HTMLInputElement | null)?.focus();
      }, 220);
    }, 60);
  };

  const handleSaveConnection = async () => {
    const apiKey = connApiKey.trim();
    const isEditingSameProvider = Boolean(editingConnection && editingConnection.provider === connProvider);
    if (!apiKey && (!editingConnection?.hasKey || !isEditingSameProvider)) {
      setConnError(editingConnection && !isEditingSameProvider ? "切换大模型提供商时请输入新的 API Key" : "请输入 API Key");
      return;
    }

    setConnBusy("form");
    setConnError("");
    try {
      let targetProviderId = connProvider;
      let providerDisplayLabel = connProviderInfo?.label ?? connProvider;
      let defaultModelForProvider = connProviderInfo?.models?.[0] ?? "deepseek-flash";

      if (isAddingNewCustom) {
        const cleanUrl = customBaseUrl.trim();
        const cleanLabel = customLabel.trim();
        if (!cleanLabel) {
          setConnError("请填写服务商名称");
          setConnBusy(null);
          return;
        }
        if (!cleanUrl) {
          setConnError("请填写接口地址（Base URL）");
          setConnBusy(null);
          return;
        }
        const slugBase = cleanLabel
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "");
        const providerId = `custom-${slugBase || Date.now().toString(36)}`;
        const existingCp = customProviders.find((cp) => cp.id === providerId);
        const cpModels = existingCp?.models?.length ? existingCp.models : ["gpt-4o-mini"];
        const nextCp: CustomProviderConfig = {
          id: providerId,
          label: cleanLabel,
          baseUrl: cleanUrl,
          models: cpModels,
        };
        const nextList = [...customProviders.filter((cp) => cp.id !== providerId), nextCp];
        await saveSettings({ customProviders: nextList });
        setCustomProviders(nextList);
        targetProviderId = providerId;
        providerDisplayLabel = cleanLabel;
        defaultModelForProvider = cpModels[0]!;
      } else if (connProviderInfo?.isCustom && customBaseUrl.trim()) {
        const existingCp = customProviders.find((cp) => cp.id === connProvider);
        if (existingCp) {
          const updatedCp: CustomProviderConfig = {
            ...existingCp,
            ...(customLabel.trim() ? { label: customLabel.trim() } : {}),
            baseUrl: customBaseUrl.trim(),
          };
          const nextList = customProviders.map((cp) => (cp.id === updatedCp.id ? updatedCp : cp));
          await saveSettings({ customProviders: nextList });
          setCustomProviders(nextList);
          providerDisplayLabel = updatedCp.label;
        }
      } else if (!connProviderInfo) {
        setConnError("请选择大模型提供商");
        setConnBusy(null);
        return;
      }

      const nextModel =
        editingConnection && editingConnection.provider === targetProviderId
          ? editingConnection.model || defaultModelForProvider
          : defaultModelForProvider;

      await saveApiConnection({
        ...(editingConnection ? { id: editingConnection.id } : {}),
        name: providerDisplayLabel,
        provider: targetProviderId,
        model: nextModel,
        ...(apiKey ? { apiKey } : {}),
        makeActive: configuredConnections.length === 0,
      });
      closeConnectionForm();
      refresh();
      flash(editingConnection ? "API 连接已更新" : "已添加 API 连接");
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "保存 API 连接失败");
    } finally {
      setConnBusy(null);
    }
  };

  const handleDeleteConnection = async (conn: ApiConnectionView) => {
    if (!window.confirm(`确定删除「${conn.providerLabel}」这条 API 连接吗？`)) return;
    setConnBusy(`delete:${conn.id}`);
    setConnError("");
    try {
      await deleteApiConnection(conn.id);
      if (connEditId === conn.id) closeConnectionForm();
      refresh();
      flash(`已删除「${conn.providerLabel}」API 连接`);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : "删除 API 连接失败");
    } finally {
      setConnBusy(null);
    }
  };

  // ==================== Section 3: 模型路由（默认编排模型 / 默认执行模型）
  const modelRouteOptions = useMemo(() => {
    const providerCounts = new Map<string, number>();
    for (const conn of configuredConnections) {
      providerCounts.set(conn.provider, (providerCounts.get(conn.provider) ?? 0) + 1);
    }
    const opts: Array<{
      spec: string;
      connId: string;
      provider: string;
      providerLabel: string;
      model: string;
      label: string;
    }> = [];
    for (const conn of configuredConnections) {
      const pInfo = providers.find((p) => p.id === conn.provider);
      const models = pInfo?.models?.length ? pInfo.models : [conn.model];
      const hasMultipleSameProvider = (providerCounts.get(conn.provider) ?? 0) > 1;
      const prefix =
        hasMultipleSameProvider && conn.maskedKey
          ? `${conn.providerLabel} (${conn.maskedKey})`
          : conn.providerLabel;
      for (const modelId of models) {
        opts.push({
          spec: `${conn.id}::${modelId}`,
          connId: conn.id,
          provider: conn.provider,
          providerLabel: conn.providerLabel,
          model: modelId,
          label: `${prefix} · ${modelId}`,
        });
      }
    }
    return opts;
  }, [configuredConnections, providers]);

  const orchestratorRouteSpec = useMemo(() => {
    if (modelRouteOptions.length === 0) return "";
    const exact = modelRouteOptions.find(
      (opt) =>
        opt.connId === bootstrap.settings.activeConnectionId &&
        opt.model === bootstrap.settings.model,
    );
    if (exact) return exact.spec;
    const byProviderModel = modelRouteOptions.find(
      (opt) =>
        opt.provider === bootstrap.settings.provider &&
        opt.model === bootstrap.settings.model,
    );
    if (byProviderModel) return byProviderModel.spec;
    return modelRouteOptions[0]!.spec;
  }, [
    modelRouteOptions,
    bootstrap.settings.activeConnectionId,
    bootstrap.settings.provider,
    bootstrap.settings.model,
  ]);

  const resolvedWorkerRouteSpec = useMemo(() => {
    const explicit = bootstrap.settings.backgroundConnectionId?.trim() ?? "";
    if (explicit) {
      const exact = modelRouteOptions.find((opt) => opt.spec === explicit);
      if (exact) return exact.spec;
      const byConnAndModel = modelRouteOptions.find(
        (opt) =>
          opt.connId === explicit &&
          (!bootstrap.settings.backgroundModel || opt.model === bootstrap.settings.backgroundModel),
      );
      if (byConnAndModel) return byConnAndModel.spec;
    }
    if (bootstrap.settings.backgroundProvider) {
      const matched = modelRouteOptions.find(
        (opt) =>
          opt.provider === bootstrap.settings.backgroundProvider &&
          (!bootstrap.settings.backgroundModel || opt.model === bootstrap.settings.backgroundModel),
      );
      if (matched) return matched.spec;
    }
    return "";
  }, [
    modelRouteOptions,
    bootstrap.settings.backgroundConnectionId,
    bootstrap.settings.backgroundProvider,
    bootstrap.settings.backgroundModel,
  ]);

  const [routingBusy, setRoutingBusy] = useState(false);

  const handleOrchestratorRouteChange = async (nextSpec: string) => {
    if (!nextSpec || nextSpec === orchestratorRouteSpec) return;
    const opt = modelRouteOptions.find((item) => item.spec === nextSpec);
    if (!opt) return;
    setRoutingBusy(true);
    try {
      await saveSettings({
        activeConnectionId: opt.connId,
        provider: opt.provider,
        model: opt.model,
      });
      refresh();
      flash(`默认编排模型已设为「${opt.label}」`);
    } catch (err) {
      flash(err instanceof Error ? err.message : "更新默认编排模型失败", true);
    } finally {
      setRoutingBusy(false);
    }
  };

  const handleWorkerRouteChange = async (nextSpec: string) => {
    setRoutingBusy(true);
    try {
      if (!nextSpec) {
        await saveSettings({
          backgroundConnectionId: "",
          backgroundProvider: "",
          backgroundModel: "",
        });
        refresh();
        flash("默认执行模型已设为跟随默认编排模型");
      } else {
        const opt = modelRouteOptions.find((item) => item.spec === nextSpec);
        if (!opt) return;
        await saveSettings({
          backgroundConnectionId: opt.spec,
          backgroundProvider: opt.provider,
          backgroundModel: opt.model,
        });
        refresh();
        flash(`默认执行模型已设为「${opt.label}」`);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : "更新默认执行模型失败", true);
    } finally {
      setRoutingBusy(false);
    }
  };

  // ==================== Section 4: 全局调度护栏与数据备份
  const [paused, setPaused] = useState(Boolean(bootstrap.settings.paused));
  const [quietStart, setQuietStart] = useState(bootstrap.settings.quietStart ?? "");
  const [quietEnd, setQuietEnd] = useState(bootstrap.settings.quietEnd ?? "");
  const [dailyCostCapUsd, setDailyCostCapUsd] = useState(String(bootstrap.settings.dailyCostCapUsd ?? 0));
  const [runtimeBusy, setRuntimeBusy] = useState(false);

  useEffect(() => {
    setPaused(Boolean(bootstrap.settings.paused));
    setQuietStart(bootstrap.settings.quietStart ?? "");
    setQuietEnd(bootstrap.settings.quietEnd ?? "");
    setDailyCostCapUsd(String(bootstrap.settings.dailyCostCapUsd ?? 0));
  }, [
    bootstrap.settings.paused,
    bootstrap.settings.quietStart,
    bootstrap.settings.quietEnd,
    bootstrap.settings.dailyCostCapUsd,
  ]);

  const handleSaveRuntimeGuardrails = async () => {
    setRuntimeBusy(true);
    try {
      await updateControls({
        paused,
        quietStart,
        quietEnd,
        dailyCostCapUsd: Math.max(0, Number(dailyCostCapUsd) || 0),
      });
      refresh();
      flash("全局调度护栏已保存");
    } catch (err) {
      flash(err instanceof Error ? err.message : "保存调度护栏失败", true);
    } finally {
      setRuntimeBusy(false);
    }
  };

  const fixedWorkspaceDisplay =
    userDir || (bootstrap.settings.defaultWorkspace ?? "").replace(/[\\/]files$/i, "");

  return (
    <div
      className={embedded ? "embedded-view settings-embedded" : "modal-backdrop"}
      onMouseDown={embedded ? undefined : (event) => event.target === event.currentTarget && onClose()}
    >
      <div className={embedded ? "settings-shell settings-single-doc" : "modal settings-modal settings-single-doc"}>
        <header className="ucfg-page-head">
          <h1>用户配置</h1>
          {!embedded && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              ✕
            </button>
          )}
        </header>

        {notice && (
          <div
            className={`ucfg-floating-toast ${notice.error ? "is-error" : ""}`}
            role="status"
            aria-live="polite"
          >
            {notice.text}
          </div>
        )}

        <div className="ucfg-scroll">
          {/* 0. 注册后固定不变的用户名与工作目录 */}
          <section className="ucfg-section" id="settings-account" aria-label="账户固定信息">
            <div className="auto-config-row">
              <span className="auto-config-label">用户名</span>
              <div className="auto-config-value auto-config-readonly">{username}</div>
            </div>

            <div className="auto-config-row">
              <span className="auto-config-label">工作目录</span>
              <div className="auto-config-value auto-config-readonly">{fixedWorkspaceDisplay}</div>
            </div>
          </section>

          {/* 1. 第一部分：用户画像（含渐进画像询问） */}
          <section className="ucfg-section" id="settings-profile">
            <h2 className="ucfg-section-title">用户画像</h2>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-owner-name">
                我的称呼
              </label>
              <div className="auto-config-value">
                <input
                  id="ucfg-owner-name"
                  className="auto-clean-input"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="例如：Alex"
                />
              </div>
            </div>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-timezone">
                所在时区
              </label>
              <div className="auto-config-value">
                <select
                  id="ucfg-timezone"
                  className="auto-clean-input"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                >
                  {timezoneSelectOptions.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-profile-md">
                用户画像
              </label>
              <div className="auto-config-value ucfg-profile-stack">
                <textarea
                  id="ucfg-profile-md"
                  className="auto-clean-textarea"
                  rows={6}
                  value={profileRaw}
                  onChange={(e) => setProfileRaw(e.target.value)}
                  placeholder="记录你的关注领域、工作背景、表达偏好与判断边界…"
                />
                <div className="ucfg-inline-actions">
                  <button
                    type="button"
                    className="primary-btn small"
                    disabled={profileBusy}
                    onClick={() => void handleSaveProfile()}
                  >
                    {profileBusy ? "保存中…" : "保存用户画像"}
                  </button>
                  <label className="secondary-btn small" style={{ cursor: "pointer" }}>
                    导入用户画像
                    <input
                      type="file"
                      accept="application/json"
                      style={{ display: "none" }}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const parsed = JSON.parse(await file.text());
                          const imported = await importIdentity(parsed, true);
                          setOwnerName(imported.name ?? "");
                          if (imported.timezone) setTimezone(imported.timezone);
                          await reloadProfileMemory();
                          refresh();
                          flash("已导入用户画像");
                        } catch (err) {
                          flash(err instanceof Error ? err.message : "导入用户画像失败", true);
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-btn small"
                    onClick={async () => {
                      const card = await exportIdentity();
                      const blob = new Blob([JSON.stringify(card, null, 2)], { type: "application/json" });
                      const href = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = href;
                      a.download = `heron-profile-${username}.json`;
                      a.click();
                      URL.revokeObjectURL(href);
                      flash("已导出用户画像");
                    }}
                  >
                    导出用户画像
                  </button>
                </div>
              </div>
            </div>

            <div className="auto-config-row" id="settings-probe">
              <span className="auto-config-label">渐进画像询问</span>
              <div className="auto-config-value">
                <div className="auto-seg-group" role="radiogroup" aria-label="渐进画像询问">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={probeEnabledDraft}
                    disabled={probeBusy}
                    className={`auto-seg-btn ${probeEnabledDraft ? "is-active" : ""}`}
                    onClick={() => !probeEnabledDraft && void handleToggleProbe(true)}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!probeEnabledDraft}
                    disabled={probeBusy}
                    className={`auto-seg-btn ${!probeEnabledDraft ? "is-active" : ""}`}
                    onClick={() => probeEnabledDraft && void handleToggleProbe(false)}
                  >
                    关闭
                  </button>
                </div>
              </div>
            </div>

            <div className={`auto-config-row ${!probeEnabledDraft ? "is-disabled" : ""}`}>
              <label className="auto-config-label" htmlFor="ucfg-probe-k">
                询问频率
              </label>
              <div className="auto-config-value auto-freq-line">
                <span className="auto-freq-prefix">每</span>
                <input
                  id="ucfg-probe-k"
                  type="number"
                  min={2}
                  max={50}
                  className="auto-freq-input"
                  disabled={!probeEnabledDraft || probeBusy}
                  value={probeKDraft}
                  onChange={(e) => setProbeKDraft(e.target.value)}
                />
                <span className="auto-freq-prefix">轮会话询问一次</span>
                {Number(probeKDraft) !== currentProbeK && Number(probeKDraft) >= 2 && (
                  <button
                    type="button"
                    className="secondary-btn small"
                    disabled={!probeEnabledDraft || probeBusy}
                    onClick={() => void handleSaveProbeInterval()}
                  >
                    保存频率
                  </button>
                )}
                {probeStatus && (
                  <span className="ucfg-inline-hint">
                    累计回答 {probeStatus.answered} · 跳过 {probeStatus.skipped}
                    {probeStatus.lastAskedAt ? ` · 最近询问 ${relativeTime(probeStatus.lastAskedAt)}` : ""}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* 2. 第二部分：API 连接 */}
          <section className="ucfg-section" id="connections" data-testid="settings-api-connections">
            <h2 className="ucfg-section-title">API 连接</h2>

            {connError && <div className="api-conn-error">{connError}</div>}

            {(configuredConnections.length > 0 || (connFormOpen && !connEditId)) && (
              <div className="ucfg-conn-table" data-testid="api-conn-list">
                <div className="ucfg-conn-thead" aria-hidden="true">
                  <span>大模型提供商</span>
                  <span>API Key</span>
                  <span className="ucfg-conn-col-actions">操作</span>
                </div>

                {configuredConnections.map((conn) => {
                  const isEditingRow = connFormOpen && connEditId === conn.id;
                  if (isEditingRow) {
                    const keepExistingPlaceholder =
                      conn.provider === connProvider && conn.maskedKey
                        ? `当前：${conn.maskedKey}（输入新 Key 替换，留空保持不变）`
                        : "请输入新的 API Key";
                    return (
                      <div
                        key={conn.id}
                        className="ucfg-conn-row is-editing"
                        data-testid={`api-conn-row-${conn.id}`}
                      >
                        <div className="ucfg-conn-edit-main">
                          <div className="ucfg-conn-edit-cell">
                            <select
                              id="ucfg-conn-provider"
                              aria-label="大模型提供商"
                              className="auto-clean-input"
                              value={connProvider}
                              onChange={(e) => handleConnectionProviderChange(e.target.value)}
                            >
                              {providers.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.label}
                                </option>
                              ))}
                              <option value={CUSTOM_NEW_PROVIDER_VALUE}>＋ 新增自定义 OpenAI 兼容服务商…</option>
                            </select>
                          </div>

                          <div className="ucfg-conn-edit-cell ucfg-conn-key-input-wrap">
                            <input
                              id="ucfg-conn-key"
                              aria-label="API Key"
                              type={showConnKey ? "text" : "password"}
                              className="auto-clean-input"
                              value={connApiKey}
                              autoComplete="off"
                              onChange={(e) => setConnApiKey(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void handleSaveConnection();
                                if (e.key === "Escape") closeConnectionForm();
                              }}
                              placeholder={keepExistingPlaceholder}
                            />
                            <button
                              type="button"
                              className="text-btn ucfg-key-eye"
                              onClick={() => setShowConnKey((v) => !v)}
                              tabIndex={-1}
                            >
                              {showConnKey ? "隐藏" : "显示"}
                            </button>
                          </div>

                          <div className="ucfg-conn-ops">
                            <button
                              type="button"
                              className="primary-btn small"
                              data-testid="api-conn-save-btn"
                              disabled={connBusy !== null}
                              onClick={() => void handleSaveConnection()}
                            >
                              {connBusy === "form" ? "保存中…" : "保存"}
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

                        {(isAddingNewCustom || connProviderInfo?.isCustom) && (
                          <div className="ucfg-conn-custom-extra">
                            {isAddingNewCustom && (
                              <input
                                id="ucfg-custom-label"
                                className="auto-clean-input"
                                value={customLabel}
                                onChange={(e) => setCustomLabel(e.target.value)}
                                placeholder="服务商名称（如：硅基流动 / OpenRouter）"
                              />
                            )}
                            <input
                              id="ucfg-custom-url"
                              className="auto-clean-input"
                              value={customBaseUrl}
                              onChange={(e) => setCustomBaseUrl(e.target.value)}
                              placeholder="接口地址 Base URL（如 https://api.example.com/v1）"
                            />
                          </div>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={conn.id}
                      className="ucfg-conn-row"
                      data-testid="api-conn-row"
                      data-conn-id={conn.id}
                    >
                      <div className="ucfg-conn-provider-cell" data-testid="api-conn-provider">
                        <span className="ucfg-conn-provider-name">{conn.providerLabel}</span>
                      </div>
                      <div className="ucfg-conn-key-cell">
                        <code className="ucfg-conn-masked-key" data-testid="api-conn-masked-key">
                          {conn.maskedKey || "****"}
                        </code>
                      </div>
                      <div className="ucfg-conn-ops">
                        <button
                          type="button"
                          className="secondary-btn small"
                          data-testid="api-conn-edit-btn"
                          disabled={connBusy !== null}
                          onClick={() => openEditConnection(conn)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="text-btn danger"
                          data-testid="api-conn-delete-btn"
                          disabled={connBusy !== null}
                          onClick={() => void handleDeleteConnection(conn)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}

                {connFormOpen && !connEditId && (
                  <div className="ucfg-conn-row is-editing is-new" data-testid="api-conn-new-row">
                    <div className="ucfg-conn-edit-main">
                      <div className="ucfg-conn-edit-cell">
                        <select
                          id="ucfg-conn-provider"
                          aria-label="大模型提供商"
                          className="auto-clean-input"
                          value={connProvider}
                          onChange={(e) => handleConnectionProviderChange(e.target.value)}
                        >
                          {providers.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                          <option value={CUSTOM_NEW_PROVIDER_VALUE}>＋ 新增自定义 OpenAI 兼容服务商…</option>
                        </select>
                      </div>

                      <div className="ucfg-conn-edit-cell ucfg-conn-key-input-wrap">
                        <input
                          id="ucfg-conn-key"
                          aria-label="API Key"
                          type={showConnKey ? "text" : "password"}
                          className="auto-clean-input"
                          value={connApiKey}
                          autoFocus
                          autoComplete="off"
                          onChange={(e) => setConnApiKey(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleSaveConnection();
                            if (e.key === "Escape") closeConnectionForm();
                          }}
                          placeholder="输入 API Key"
                        />
                        <button
                          type="button"
                          className="text-btn ucfg-key-eye"
                          onClick={() => setShowConnKey((v) => !v)}
                          tabIndex={-1}
                        >
                          {showConnKey ? "隐藏" : "显示"}
                        </button>
                      </div>

                      <div className="ucfg-conn-ops">
                        <button
                          type="button"
                          className="primary-btn small"
                          data-testid="api-conn-save-btn"
                          disabled={connBusy !== null}
                          onClick={() => void handleSaveConnection()}
                        >
                          {connBusy === "form" ? "保存中…" : "保存"}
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

                    {(isAddingNewCustom || connProviderInfo?.isCustom) && (
                      <div className="ucfg-conn-custom-extra">
                        {isAddingNewCustom && (
                          <input
                            id="ucfg-custom-label"
                            className="auto-clean-input"
                            value={customLabel}
                            onChange={(e) => setCustomLabel(e.target.value)}
                            placeholder="服务商名称（如：硅基流动 / OpenRouter）"
                          />
                        )}
                        <input
                          id="ucfg-custom-url"
                          className="auto-clean-input"
                          value={customBaseUrl}
                          onChange={(e) => setCustomBaseUrl(e.target.value)}
                          placeholder="接口地址 Base URL（如 https://api.example.com/v1）"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {!(connFormOpen && !connEditId) && (
              <div className="ucfg-section-actions">
                <button
                  type="button"
                  className="secondary-btn small"
                  data-testid="api-conn-add-btn"
                  disabled={connBusy !== null}
                  onClick={() => openNewConnection()}
                >
                  ＋ 添加 API 连接
                </button>
              </div>
            )}
          </section>

          {/* 3. 第三部分：模型路由（默认编排模型 / 默认执行模型） */}
          <section className="ucfg-section" id="settings-model">
            <h2 className="ucfg-section-title">模型路由</h2>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-route-orchestrator">
                默认编排模型
              </label>
              <div className="auto-config-value">
                <select
                  id="ucfg-route-orchestrator"
                  className="auto-clean-input"
                  disabled={routingBusy || modelRouteOptions.length === 0}
                  value={orchestratorRouteSpec}
                  onChange={(e) => void handleOrchestratorRouteChange(e.target.value)}
                >
                  {modelRouteOptions.length === 0 ? (
                    <option value="">请先在上方添加 API 连接</option>
                  ) : (
                    modelRouteOptions.map((opt) => (
                      <option key={opt.spec} value={opt.spec}>
                        {opt.label}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-route-worker">
                默认执行模型
              </label>
              <div className="auto-config-value">
                <select
                  id="ucfg-route-worker"
                  className="auto-clean-input"
                  disabled={routingBusy || modelRouteOptions.length === 0}
                  value={resolvedWorkerRouteSpec}
                  onChange={(e) => void handleWorkerRouteChange(e.target.value)}
                >
                  <option value="">跟随默认编排模型</option>
                  {modelRouteOptions.map((opt) => (
                    <option key={opt.spec} value={opt.spec}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* 4. 第四部分：全局调度护栏与数据备份 */}
          <section className="ucfg-section" id="settings-runtime">
            <h2 className="ucfg-section-title">全局调度护栏与数据备份</h2>

            <div className="auto-config-row">
              <span className="auto-config-label">后台常驻调度</span>
              <div className="auto-config-value">
                <div className="auto-seg-group" role="radiogroup" aria-label="后台常驻调度">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!paused}
                    className={`auto-seg-btn ${!paused ? "is-active" : ""}`}
                    onClick={() => setPaused(false)}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={paused}
                    className={`auto-seg-btn ${paused ? "is-active" : ""}`}
                    onClick={() => setPaused(true)}
                  >
                    暂停
                  </button>
                </div>
              </div>
            </div>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-quiet-start">
                免打扰开始时间
              </label>
              <div className="auto-config-value">
                <input
                  id="ucfg-quiet-start"
                  type="time"
                  className="auto-clean-time"
                  value={quietStart}
                  onChange={(e) => setQuietStart(e.target.value)}
                />
              </div>
            </div>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-quiet-end">
                免打扰结束时间
              </label>
              <div className="auto-config-value">
                <input
                  id="ucfg-quiet-end"
                  type="time"
                  className="auto-clean-time"
                  value={quietEnd}
                  onChange={(e) => setQuietEnd(e.target.value)}
                />
              </div>
            </div>

            <div className="auto-config-row">
              <label className="auto-config-label" htmlFor="ucfg-cost-cap">
                每日花费上限（USD，0 为不限）
              </label>
              <div className="auto-config-value">
                <input
                  id="ucfg-cost-cap"
                  type="number"
                  min={0}
                  step={0.5}
                  className="auto-clean-input"
                  value={dailyCostCapUsd}
                  onChange={(e) => setDailyCostCapUsd(e.target.value)}
                />
              </div>
            </div>

            <div className="auto-config-row">
              <span className="auto-config-label">护栏配置保存</span>
              <div className="auto-config-value">
                <button
                  type="button"
                  className="primary-btn small"
                  disabled={runtimeBusy}
                  onClick={() => void handleSaveRuntimeGuardrails()}
                >
                  {runtimeBusy ? "保存中…" : "保存调度护栏"}
                </button>
              </div>
            </div>

            <div className="auto-config-row">
              <span className="auto-config-label">本地数据备份</span>
              <div className="auto-config-value">
                <button
                  type="button"
                  className="secondary-btn small"
                  onClick={async () => {
                    try {
                      const b = await runBackup();
                      flash(`SQLite 在线备份完成：${b.path}`);
                    } catch (err) {
                      flash(err instanceof Error ? err.message : "数据库备份失败", true);
                    }
                  }}
                >
                  立即备份本地 SQLite 数据库
                </button>
              </div>
            </div>
          </section>

          {/* 5. 第五部分：外观 */}
          <section className="ucfg-section" id="settings-appearance">
            <h2 className="ucfg-section-title">外观</h2>

            <div className="auto-config-row">
              <span className="auto-config-label">界面主题</span>
              <div className="auto-config-value">
                <div className="auto-seg-group" role="radiogroup" aria-label="界面主题">
                  {(["system", "light", "dark"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={theme === option}
                      className={`auto-seg-btn ${theme === option ? "is-active" : ""}`}
                      onClick={() => onThemeChange?.(option)}
                    >
                      {option === "system" ? "跟随系统" : option === "light" ? "浅色" : "深色"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {onOpenWelcomeWizard && (
              <div className="auto-config-row">
                <span className="auto-config-label">欢迎引导</span>
                <div className="auto-config-value">
                  <button type="button" className="secondary-btn small" onClick={onOpenWelcomeWizard}>
                    重新查看欢迎引导
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 6. 第六部分（最后）：桌宠 */}
          <section className="ucfg-section" id="settings-pet">
            <h2 className="ucfg-section-title">桌宠</h2>

            <div className="auto-config-row">
              <span className="auto-config-label">桌面陪伴窗口</span>
              <div className="auto-config-value ucfg-inline-actions">
                <div className="auto-seg-group" role="radiogroup" aria-label="桌面陪伴桌宠">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={petVisible}
                    disabled={!onTogglePet}
                    className={`auto-seg-btn ${petVisible ? "is-active" : ""}`}
                    onClick={() => !petVisible && onTogglePet?.(true)}
                  >
                    显示
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!petVisible}
                    disabled={!onTogglePet}
                    className={`auto-seg-btn ${!petVisible ? "is-active" : ""}`}
                    onClick={() => petVisible && onTogglePet?.(false)}
                  >
                    隐藏
                  </button>
                </div>
                {!onTogglePet && <span className="ucfg-inline-hint">仅桌面版可用</span>}
              </div>
            </div>

            <PetAvatarStudio
              singleColumn
              hasVideoApiKey={hasVideoApiKey}
              onRequireVideoApiKey={handleJumpToAddVideoApi}
              onSaved={() => flash("桌宠设置已保存")}
            />
          </section>
        </div>
      </div>
    </div>
  );
}
