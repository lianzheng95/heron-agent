import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addPluginSource,
  deleteSource,
  getPlugins,
  getShoppingSessions,
  listSources,
  loginShoppingSession,
  logoutShoppingSession,
  pollSource,
  reloadDynamicPlugins,
  revealWebhookEndpoint,
  testPlugin,
  updatePlugin,
  updateSource,
} from "./api";
import type {
  PluginCategory,
  PluginField,
  PluginSourceView,
  PluginToolRisk,
  PluginView,
  ShoppingPlatform,
  ShoppingSessionStatus,
  ShoppingSessionsMap,
  Source,
} from "./types";

const CATEGORY_ORDER: PluginCategory[] = ["source", "channel", "capability", "always-on"];

const CATEGORY_LABEL: Record<PluginCategory, string> = {
  source: "来源",
  channel: "通道",
  capability: "能力",
  "always-on": "常驻任务",
  core: "内置",
};

const STATUS_LABEL: Record<PluginView["status"], string> = {
  ready: "已启用",
  needs_setup: "需配置",
  disabled: "已停用",
};

const RISK_LABEL: Record<PluginToolRisk, string> = {
  read: "只读",
  write: "写入",
  external: "对外",
  dangerous: "危险",
};

const OBSERVE_LABEL: Record<PluginSourceView["observe"], string> = {
  poll: "轮询获取",
  push: "事件推送",
  none: "不自动获取",
};

/** One editable value per field: string for everything except booleans. */
type FieldDraft = Record<string, string | boolean>;

function draftFor(plugin: PluginView): FieldDraft {
  const draft: FieldDraft = {};
  for (const field of plugin.fields) {
    if (field.type === "boolean") {
      draft[field.key] = field.value === true;
    } else if (field.type === "string-list") {
      draft[field.key] = Array.isArray(field.value) ? field.value.join("\n") : "";
    } else if (field.secret || field.type === "password") {
      // Secrets and password fields are never sent to the browser, so start blank; blank means "keep".
      draft[field.key] = "";
    } else {
      draft[field.key] = field.value === undefined ? "" : String(field.value);
    }
  }
  return draft;
}

function sourceDraftFor(source?: PluginSourceView): FieldDraft {
  const draft: FieldDraft = {};
  for (const field of source?.sourceFields ?? []) {
    if (field.type === "boolean") draft[field.key] = field.default === true;
    else if (typeof field.default === "string" || typeof field.default === "number") draft[field.key] = String(field.default);
    else draft[field.key] = "";
  }
  return draft;
}

/** Only changed fields are PATCHed, so a blank secret can never erase a saved one. */
function buildConfigPatch(plugin: PluginView, draft: FieldDraft): { patch: Record<string, unknown>; dirty: string[] } {
  const patch: Record<string, unknown> = {};
  const dirty: string[] = [];
  for (const field of plugin.fields) {
    const next = draft[field.key];
    if (field.type === "boolean") {
      const value = next === true;
      if (value !== (field.value === true)) {
        patch[field.key] = value;
        dirty.push(field.key);
      }
      continue;
    }
    const text = typeof next === "string" ? next : "";
    if (field.type === "password" || field.secret) {
      if (text.trim()) {
        patch[field.key] = text;
        dirty.push(field.key);
      }
      continue;
    }
    if (field.type === "string-list") {
      const initial = Array.isArray(field.value) ? field.value.join("\n") : "";
      if (text !== initial) {
        patch[field.key] = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        dirty.push(field.key);
      }
      continue;
    }
    const initial = field.value === undefined ? "" : String(field.value);
    if (text !== initial) {
      if (field.type === "number") {
        if (text.trim() === "") {
          patch[field.key] = "";
        } else {
          const parsed = Number(text);
          if (!Number.isFinite(parsed)) continue;
          patch[field.key] = parsed;
        }
      } else {
        patch[field.key] = text;
      }
      dirty.push(field.key);
    }
  }
  return { patch, dirty };
}

/** Source-instance form values; empty strings are omitted so plugin defaults win. */
function buildSourceBody(fields: PluginField[], draft: FieldDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const field of fields) {
    const value = draft[field.key];
    if (field.type === "boolean") {
      body[field.key] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) continue;
    if (field.type === "number") {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) body[field.key] = parsed;
      continue;
    }
    body[field.key] = text;
  }
  return body;
}

function runtimeLine(runtime?: Record<string, unknown>): string {
  if (!runtime) return "";
  const parts: string[] = [];
  if (typeof runtime.transport === "string") {
    const transport = runtime.transport;
    parts.push(`传输：${transport === "ws" ? "长连接" : transport === "poll" ? "轮询" : "未启动"}`);
  }
  if (typeof runtime.connected === "boolean") parts.push(runtime.connected ? "已连接" : "未连接");
  if (runtime.watching === true) parts.push("监听中");
  if (typeof runtime.chats === "number") parts.push(`${runtime.chats} 个会话`);
  if (typeof runtime.lastPollAt === "string" && runtime.lastPollAt) parts.push("最近轮询过");
  if (typeof runtime.lastError === "string" && runtime.lastError) parts.push(`错误：${runtime.lastError}`);
  if (!parts.length) {
    for (const [key, value] of Object.entries(runtime)) {
      if (value === null || value === undefined || typeof value === "object") continue;
      parts.push(`${key}=${String(value)}`);
      if (parts.length >= 4) break;
    }
  }
  return parts.join(" · ");
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API is unavailable outside a secure context; fall back.
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function PluginFieldInput({
  field,
  idPrefix,
  value,
  hasValue,
  disabled,
  onChange,
  onClearSecret,
}: {
  field: PluginField;
  idPrefix: string;
  value: string | boolean;
  hasValue?: boolean;
  disabled?: boolean;
  onChange: (value: string | boolean) => void;
  onClearSecret?: () => void;
}) {
  const id = `${idPrefix}-${field.key}`;
  const hint = field.hint ? <small className="plugin-field-hint">{field.hint}</small> : null;
  const writeOnly = field.type === "password" || Boolean(field.secret);
  if (field.type === "boolean") {
    return (
      <label className="plugin-check" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{field.label}</span>
        {hint}
      </label>
    );
  }
  const textValue = typeof value === "string" ? value : "";
  return (
    <div className="plugin-field">
      <label htmlFor={id}>
        {field.label}
        {field.required && <em className="plugin-required">必填</em>}
        {writeOnly && hasValue && onClearSecret && (
          <button
            type="button"
            className="text-btn"
            style={{ marginLeft: "8px" }}
            disabled={disabled}
            onClick={onClearSecret}
            title="清除已保存的凭据"
          >
            清除已存凭据
          </button>
        )}
      </label>
      {field.type === "select" ? (
        <select id={id} value={textValue} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          {!field.required && <option value="">（使用默认）</option>}
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.type === "textarea" || field.type === "string-list" ? (
        <textarea
          id={id}
          rows={3}
          value={textValue}
          disabled={disabled}
          placeholder={field.type === "string-list" ? field.placeholder ?? "每行一个" : field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          id={id}
          type={writeOnly ? "password" : field.type === "number" ? "number" : "text"}
          step={field.type === "number" ? "any" : undefined}
          value={textValue}
          min={field.type === "number" ? field.min : undefined}
          max={field.type === "number" ? field.max : undefined}
          disabled={disabled}
          autoComplete={writeOnly ? "new-password" : "off"}
          placeholder={writeOnly && hasValue ? "已保存（留空则不修改）" : field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {hint}
    </div>
  );
}

function PluginCard({
  plugin,
  sources,
  shoppingSession,
  onShoppingSessionsChanged,
  onChanged,
  reload,
  refresh,
}: {
  plugin: PluginView;
  sources: Source[];
  shoppingSession?: ShoppingSessionStatus;
  onShoppingSessionsChanged: (sessions: ShoppingSessionsMap) => void;
  onChanged: (plugin: PluginView) => void;
  reload: () => Promise<void>;
  refresh: () => void;
}) {
  const [draft, setDraft] = useState<FieldDraft>(() => draftFor(plugin));
  const [busy, setBusy] = useState<"" | "save" | "toggle" | "test" | "tool" | "source" | "login">("");
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState("");
  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceDraft, setSourceDraft] = useState<FieldDraft>(() => sourceDraftFor(plugin.source));
  const [sourceType, setSourceType] = useState<string>(() => plugin.source?.types[0] ?? "");
  const [sourceName, setSourceName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [copied, setCopied] = useState(false);
  const [editingSource, setEditingSource] = useState<{ id: string; name: string; target: string } | null>(null);
  const pluginSources = useMemo(
    () => (plugin.source ? sources.filter((s) => plugin.source!.types.includes(s.type)) : []),
    [plugin.source, sources],
  );

  const { patch, dirty } = useMemo(() => buildConfigPatch(plugin, draft), [plugin, draft]);
  const fieldsSignature = useMemo(
    () => JSON.stringify(plugin.fields.map((f) => [f.key, f.hasValue, f.value])),
    [plugin.fields],
  );
  const lastSyncedRef = useRef(fieldsSignature);
  const dirtyCountRef = useRef(dirty.length);
  dirtyCountRef.current = dirty.length;
  useEffect(() => {
    if (lastSyncedRef.current === fieldsSignature) return;
    lastSyncedRef.current = fieldsSignature;
    if (dirtyCountRef.current === 0) {
      setDraft(draftFor(plugin));
    }
  }, [fieldsSignature, plugin]);
  useEffect(() => {
    if (!plugin.enabled) setSourceOpen(false);
  }, [plugin.enabled]);
  useEffect(() => {
    const types = plugin.source?.types ?? [];
    if (types.length && !types.some((t) => t === sourceType)) {
      setSourceType(types[0]);
    }
  }, [plugin.source?.types, sourceType]);
  const runtime = runtimeLine(plugin.runtime);
  const enabledTools = plugin.tools.filter((tool) => tool.enabled).length;
  const missingSourceFields = (plugin.source?.sourceFields ?? []).filter((field) => {
    if (!field.required) return false;
    const value = sourceDraft[field.key];
    return field.type === "boolean" ? value !== true : typeof value !== "string" || value.trim() === "";
  });
  const sourceLabel = plugin.source ? `${plugin.source.label} · 已添加 ${plugin.source.sourceCount} 个来源 · ${OBSERVE_LABEL[plugin.source.observe]}` : "";

  const flash = (ok: boolean, text: string) => {
    setFeedback({ ok, text });
    setError("");
  };

  const run = async (kind: typeof busy, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setFeedback(null);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const saveConfig = () =>
    run("save", async () => {
      if (!dirty.length) return;
      const next = await updatePlugin(plugin.id, { config: patch });
      onChanged(next);
      setDraft(draftFor(next));
      flash(true, `已保存配置（${dirty.length} 项）。`);
      refresh();
    });

  const toggleEnabled = () =>
    run("toggle", async () => {
      const next = await updatePlugin(plugin.id, { enabled: !plugin.enabled });
      onChanged(next);
      flash(true, next.enabled ? "已启用。" : "已停用。");
      refresh();
    });

  const runTest = () =>
    run("test", async () => {
      if (dirty.length > 0) {
        const saved = await updatePlugin(plugin.id, { config: patch });
        onChanged(saved);
        setDraft(draftFor(saved));
        refresh();
      }
      const result = await testPlugin(plugin.id);
      flash(result.ok, result.message || (result.ok ? "连接成功。" : "连接失败。"));
      await reload();
    });

  const toggleTool = (name: string, enabled: boolean) =>
    run("tool", async () => {
      const next = await updatePlugin(plugin.id, { tools: { [name]: enabled } });
      onChanged(next);
      refresh();
    });

  const clearSecret = (key: string, label: string) =>
    run("save", async () => {
      const next = await updatePlugin(plugin.id, { clearSecrets: [key] });
      onChanged(next);
      setDraft(draftFor(next));
      flash(true, `已清除「${label}」。`);
      refresh();
    });

  const addSource = () =>
    run("source", async () => {
      if (!plugin.source) return;
      const body = buildSourceBody(plugin.source.sourceFields, sourceDraft);
      if (sourceName.trim()) body.name = sourceName.trim();
      if (plugin.source.types.length > 1 && sourceType) body.type = sourceType;
      const result = await addPluginSource(plugin.id, body);
      setEndpoint(result.endpoint ?? "");
      setCopied(false);
      setSourceOpen(false);
      setSourceDraft(sourceDraftFor(plugin.source));
      setSourceName("");
      flash(
        true,
        result.endpoint ? "来源已添加。" : "来源已添加，下一轮轮询就会开始抓取。",
      );
      await reload();
      refresh();
    });

  const copyEndpoint = async () => {
    const ok = await copyToClipboard(endpoint);
    setCopied(ok);
  };

  const shoppingPlatform: ShoppingPlatform | null =
    plugin.id === "jd" || plugin.id === "taobao" ? plugin.id : null;
  const shoppingPlatformLabel = shoppingPlatform === "jd" ? "京东" : "淘宝 / 天猫";

  const handleShoppingLogin = () => {
    if (!shoppingPlatform) return;
    void run("login", async () => {
      const res = await loginShoppingSession(shoppingPlatform, 120_000);
      onShoppingSessionsChanged(res.sessions);
      flash(res.connected, res.message);
      await reload();
      refresh();
    });
  };

  const handleShoppingLogout = () => {
    if (!shoppingPlatform) return;
    void run("login", async () => {
      const nextSessions = await logoutShoppingSession(shoppingPlatform);
      onShoppingSessionsChanged(nextSessions);
      flash(true, `已清除本机${shoppingPlatformLabel}抢购浏览器登录态。`);
      await reload();
      refresh();
    });
  };

  return (
    <article className="plugin-card" aria-label={plugin.name}>
      <header className="plugin-card-head">
        <span className="plugin-icon" aria-hidden>
          {plugin.icon}
        </span>
        <div className="plugin-title">
          <div className="plugin-name-row">
            <h3>{plugin.name}</h3>
            <span className={`plugin-status ${plugin.status}`}>{STATUS_LABEL[plugin.status]}</span>
            {plugin.dynamic && <span className="prov-chip">🧩 动态热加载</span>}
            <span className="plugin-version">v{plugin.version}</span>
          </div>
          <p className="plugin-desc">{plugin.description}</p>
          {plugin.value && <p className="plugin-value">{plugin.value}</p>}
        </div>
        <div className="plugin-switch">
          {plugin.locked ? (
            <span className="plugin-locked">内置 · 常显</span>
          ) : (
            <button
              type="button"
              className={`toggle ${plugin.enabled ? "on" : ""}`}
              aria-pressed={plugin.enabled}
              aria-label={plugin.enabled ? `停用${plugin.name}` : `启用${plugin.name}`}
              title={plugin.enabled ? "停用" : "启用"}
              disabled={busy !== ""}
              onClick={() => void toggleEnabled()}
            >
              <span />
            </button>
          )}
        </div>
      </header>

      {plugin.status === "needs_setup" && plugin.setupHint && <p className="plugin-setup-hint">{plugin.setupHint}</p>}
      {plugin.status === "needs_setup" && plugin.missingFields.length > 0 && (
        <p className="plugin-missing">还缺：{plugin.missingFields.join("、")}</p>
      )}
      {runtime && <p className="plugin-runtime">{runtime}</p>}

      {shoppingPlatform && (
        <div className="shopping-session-box" data-testid={`shopping-session-card-${shoppingPlatform}`}>
          <div className="shopping-session-head">
            <strong>本机浏览器抢购会话（{shoppingPlatformLabel}）</strong>
            <span
              className={`shopping-badge ${shoppingSession?.connected ? "ok" : "warn"}`}
              data-testid={`shopping-session-badge-${shoppingPlatform}`}
            >
              {shoppingSession?.connected
                ? `已连接${shoppingSession.accountHint ? ` · ${shoppingSession.accountHint}` : ""}`
                : "未扫码登录"}
            </span>
          </div>
          <p className="shopping-session-hint">
            {shoppingSession?.connected
              ? "已持久保存在本机隔离目录：无需填写下方联盟 AppKey/Secret，即可直接免 Key 搜索单品、每 30 秒持续紧盯无货加货并在有货瞬间自动安全加入购物车。"
              : "抢购盯加货与免 Key 搜单品无需申请联盟开发者密钥：点击下方按钮弹出本机浏览器，用手机 App 扫码一次即可持久保持连接（Cookie 仅存本机，绝不上传）。"}
          </p>
          <div className="shopping-session-actions">
            <button
              type="button"
              className="primary-btn small"
              data-testid={`shopping-login-btn-${shoppingPlatform}`}
              disabled={busy !== ""}
              onClick={handleShoppingLogin}
            >
              {busy === "login"
                ? "⏳ 请在弹出的浏览器窗口扫码…"
                : shoppingSession?.connected
                  ? `🔄 重新扫码刷新${shoppingPlatform === "jd" ? "京东" : "淘宝/天猫"}登录态`
                  : `🔑 弹出浏览器扫码登录${shoppingPlatform === "jd" ? "京东" : "淘宝/天猫"}`}
            </button>
            {shoppingSession?.connected && Boolean(shoppingSession.profileDir) && (
              <button
                type="button"
                className="ghost-btn small"
                data-testid={`shopping-logout-btn-${shoppingPlatform}`}
                disabled={busy !== ""}
                onClick={handleShoppingLogout}
              >
                退出本机登录态
              </button>
            )}
          </div>
        </div>
      )}

      {plugin.fields.length > 0 && (
        <div className="plugin-fields">
          {plugin.fields.map((field) => (
            <PluginFieldInput
              key={field.key}
              field={field}
              idPrefix={`plugin-${plugin.id}`}
              value={draft[field.key] ?? false}
              hasValue={field.hasValue}
              disabled={busy === "save"}
              onChange={(value) => setDraft((current) => ({ ...current, [field.key]: value }))}
              onClearSecret={
                field.secret || field.type === "password"
                  ? () => void clearSecret(field.key, field.label)
                  : undefined
              }
            />
          ))}
        </div>
      )}

      <div className="plugin-actions">
        {dirty.length > 0 && (
          <button className="primary-btn small" disabled={busy !== ""} onClick={() => void saveConfig()}>
            {busy === "save" ? "保存中…" : `保存配置（${dirty.length}）`}
          </button>
        )}
        {plugin.canTest !== false && (
          <button className="secondary-btn small" disabled={busy !== ""} onClick={() => void runTest()}>
            {busy === "test" ? "测试中…" : dirty.length > 0 ? "保存并测试" : "测试连接"}
          </button>
        )}
        {plugin.source && (
          <button
            className="secondary-btn small"
            disabled={busy !== "" || !plugin.enabled}
            title={plugin.enabled ? "添加一个来源实例" : "先启用插件才能添加来源"}
            onClick={() => {
              setError("");
              setSourceOpen((current) => {
                if (!current) {
                  // A fresh source gets its own callback URL; drop the old one.
                  setEndpoint("");
                  setCopied(false);
                }
                return !current;
              });
            }}
          >
            {sourceOpen ? "取消添加" : "添加来源"}
          </button>
        )}
      </div>

      {feedback && (
        <div className={`plugin-feedback ${feedback.ok ? "ok" : "fail"}`} role="status">
          {feedback.text}
        </div>
      )}
      {error && (
        <div className="config-error" role="alert">
          {error}
        </div>
      )}

      {plugin.source && <p className="plugin-source-meta">{sourceLabel}</p>}

      {pluginSources.length > 0 && (
        <div className="plugin-source-instances">
          {pluginSources.map((src) => {
            const isEditing = editingSource?.id === src.id;
            const currentTarget = String(
              src.config.productUrl ||
                src.config.url ||
                src.config.query ||
                src.config.keyword ||
                src.config.path ||
                "",
            );
            const isRushShopping =
              (src.type === "jd" || src.type === "taobao") && (src.config.mode ?? "rush") === "rush";
            return isEditing ? (
              <div key={src.id} className="plugin-source-edit-row">
                <input
                  value={editingSource.name}
                  onChange={(e) => setEditingSource({ ...editingSource, name: e.target.value })}
                  placeholder="来源名称"
                />
                <input
                  value={editingSource.target}
                  onChange={(e) => setEditingSource({ ...editingSource, target: e.target.value })}
                  placeholder={src.type === "jd" || src.type === "taobao" ? "商品单品 URL 或检索词" : "URL / 检索词 / 路径"}
                />
                <button
                  type="button"
                  className="primary-btn small"
                  disabled={busy !== ""}
                  onClick={() =>
                    void run("source", async () => {
                      const patchBody: Record<string, unknown> = { name: editingSource.name.trim() };
                      const trimmedTarget = editingSource.target.trim();
                      if (src.type === "jd" || src.type === "taobao") {
                        if (/^https?:\/\//i.test(trimmedTarget) || src.config.productUrl !== undefined) {
                          patchBody.productUrl = trimmedTarget;
                        } else if (trimmedTarget) {
                          patchBody.keyword = trimmedTarget;
                        }
                      } else if (src.config.url !== undefined) patchBody.url = trimmedTarget;
                      else if (src.config.query !== undefined) patchBody.query = trimmedTarget;
                      else if (src.config.path !== undefined) patchBody.path = trimmedTarget;
                      await updateSource(src.id, patchBody);
                      setEditingSource(null);
                      await reload();
                      refresh();
                      flash(true, "信息源配置已更新");
                    })
                  }
                >
                  保存
                </button>
                <button type="button" className="text-btn" onClick={() => setEditingSource(null)}>
                  取消
                </button>
              </div>
            ) : (
              <div key={src.id} className="plugin-source-instance-row">
                <span className={`rail-dot ${src.lastError ? "" : "on"}`} title={src.lastError || "运行正常"} />
                <div className="plugin-source-instance-copy">
                  <strong>{src.name}</strong>
                  {currentTarget && <small>{currentTarget}</small>}
                  {isRushShopping && (
                    <small>
                      ⚡ 每 {Number(src.config.pollSeconds) || 30}s 盯加货 · 已巡检 {Number(src.config.rushCheckCount) || 0} 次
                      {src.config.lastRushDetail ? ` · ${String(src.config.lastRushDetail)}` : ""}
                    </small>
                  )}
                  {src.lastError && <small className="danger-text">异常：{src.lastError}</small>}
                </div>
                <div className="plugin-source-instance-ops">
                  {src.endpoint && (
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() =>
                        void (async () => {
                          try {
                            // List/bootstrap responses mask the token; reveal it
                            // only for an explicit copy action.
                            const full = await revealWebhookEndpoint(src.id);
                            const ok = await copyToClipboard(full);
                            flash(ok, ok ? `已复制「${src.name}」的 Webhook 回调地址` : "复制失败，请手动查看");
                          } catch {
                            flash(false, "读取回调地址失败，请稍后重试");
                          }
                        })()
                      }
                    >
                      复制回调
                    </button>
                  )}
                  {plugin.source?.observe === "poll" && (
                    <button
                      type="button"
                      className="text-btn"
                      disabled={busy !== ""}
                      onClick={() =>
                        void run("source", async () => {
                          const r = await pollSource(src.id);
                          await reload();
                          refresh();
                          flash(true, `已拉取「${src.name}」：抓取 ${r.fetched ?? 0} 条，新增事件 ${r.newEvents ?? 0} 条`);
                        })
                      }
                    >
                      拉取
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() =>
                      setEditingSource({ id: src.id, name: src.name, target: currentTarget })
                    }
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="text-btn danger"
                    disabled={busy !== ""}
                    onClick={() => {
                      if (!window.confirm(`确认删除信息源「${src.name}」？`)) return;
                      void run("source", async () => {
                        await deleteSource(src.id);
                        await reload();
                        refresh();
                        flash(true, `已删除信息源「${src.name}」`);
                      });
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {plugin.source && sourceOpen && (
        <div className="plugin-source-form">
          {plugin.source.types.length > 1 && (
            <div className="plugin-field">
              <label htmlFor={`plugin-${plugin.id}-source-type`}>来源类型</label>
              <select
                id={`plugin-${plugin.id}-source-type`}
                value={sourceType}
                disabled={busy === "source"}
                onChange={(event) => setSourceType(event.target.value)}
              >
                {plugin.source.types.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="plugin-field">
            <label htmlFor={`plugin-${plugin.id}-source-name`}>来源名称</label>
            <input
              id={`plugin-${plugin.id}-source-name`}
              value={sourceName}
              placeholder={`默认：${plugin.source.label}`}
              onChange={(event) => setSourceName(event.target.value)}
            />
          </div>
          {plugin.source.sourceFields.map((field) => (
            <PluginFieldInput
              key={field.key}
              field={field}
              idPrefix={`plugin-${plugin.id}-source`}
              value={sourceDraft[field.key] ?? false}
              disabled={busy === "source"}
              onChange={(value) => setSourceDraft((current) => ({ ...current, [field.key]: value }))}
            />
          ))}
          <div className="plugin-source-form-actions">
            <button
              className="primary-btn small"
              disabled={busy !== "" || missingSourceFields.length > 0}
              title={missingSourceFields.length > 0 ? `先填写：${missingSourceFields.map((field) => field.label).join("、")}` : undefined}
              onClick={() => void addSource()}
            >
              {busy === "source" ? "添加中…" : "添加"}
            </button>
            <button className="text-btn" disabled={busy !== ""} onClick={() => setSourceOpen(false)}>
              取消
            </button>
            {missingSourceFields.length > 0 && (
              <span className="plugin-field-hint">还缺：{missingSourceFields.map((field) => field.label).join("、")}</span>
            )}
          </div>
        </div>
      )}

      {endpoint && (
        <div className="plugin-endpoint">
          <div className="plugin-endpoint-head">
            <span>回调地址</span>
            <button className="text-btn" onClick={() => void copyEndpoint()}>
              {copied ? "已复制" : "复制"}
            </button>
          </div>
          <code>{endpoint}</code>
          <small>填到对方平台的 Webhook 配置里。</small>
        </div>
      )}

      {plugin.tools.length > 0 && (
        <details className="plugin-tools">
          <summary>
            工具权限 <span>{enabledTools}/{plugin.tools.length}</span>
          </summary>
          <div className="plugin-tool-list">
            {plugin.tools.map((tool) => (
              <label key={tool.name} className="plugin-tool" title={tool.description}>
                <input
                  type="checkbox"
                  checked={tool.enabled}
                  disabled={busy !== "" || !plugin.enabled}
                  onChange={(event) => void toggleTool(tool.name, event.target.checked)}
                />
                <span className="plugin-tool-name">{tool.label}</span>
                <span className={`risk-badge ${tool.risk}`}>{RISK_LABEL[tool.risk]}</span>
              </label>
            ))}
          </div>
        </details>
      )}
    </article>
  );
}

function groupPlugins(plugins: PluginView[]): Array<{ category: PluginCategory; plugins: PluginView[] }> {
  const groups: Array<{ category: PluginCategory; plugins: PluginView[] }> = [];
  const builtin = plugins.filter((plugin) => plugin.locked || plugin.category === "core");
  for (const category of CATEGORY_ORDER) {
    const items = plugins.filter((plugin) => !plugin.locked && plugin.category === category);
    if (items.length) groups.push({ category, plugins: items });
  }
  if (builtin.length) groups.push({ category: "core", plugins: builtin });
  return groups;
}

/**
 * The plugin manager: one card per capability, grouped by what the plugin is
 * for. Every change is hot-pluggable — saving, enabling or toggling a tool only
 * touches that plugin, and the rest of the agent keeps running.
 */
export function PluginsView({ refresh }: { refresh: () => void }) {
  const [plugins, setPlugins] = useState<PluginView[] | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [shoppingSessions, setShoppingSessions] = useState<ShoppingSessionsMap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<PluginCategory | "all">("all");
  const [statusFilter, setStatusFilter] = useState<PluginView["status"] | "all">("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [next, nextSources, nextSessions] = await Promise.all([
        getPlugins(),
        listSources().catch(() => [] as Source[]),
        getShoppingSessions().catch(() => null),
      ]);
      setPlugins(next);
      setSources(nextSources);
      if (nextSessions) setShoppingSessions(nextSessions);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const update = (plugin: PluginView) => {
    setPlugins((current) => current?.map((item) => (item.id === plugin.id ? plugin : item)) ?? current);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (plugins ?? []).filter((plugin) => {
      if (categoryFilter !== "all") {
        const effectiveCat: PluginCategory = plugin.locked ? "core" : plugin.category;
        if (effectiveCat !== categoryFilter) return false;
      }
      if (statusFilter !== "all" && plugin.status !== statusFilter) return false;
      if (q) {
        const hay = [
          plugin.id,
          plugin.name,
          plugin.description,
          ...(plugin.source?.types ?? []),
          ...plugin.tools.flatMap((t) => [t.name, t.label]),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [plugins, query, categoryFilter, statusFilter]);

  const groups = useMemo(() => groupPlugins(filtered), [filtered]);
  const hasFilter = Boolean(query.trim() || categoryFilter !== "all" || statusFilter !== "all");

  return (
    <section className="workspace-view plugins-view">
      <header className="view-head">
        <div>
          <h1>插件</h1>
        </div>
        <div className="view-actions">
          <button
            className="ghost-btn small"
            disabled={loading}
            onClick={() =>
              void reloadDynamicPlugins().then((r) => {
                setPlugins(r.plugins);
                refresh();
              })
            }
          >
            ↻ 热重载动态插件
          </button>
          <button className="secondary-btn" disabled={loading} onClick={() => void load()}>
            {loading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </header>

      {plugins && plugins.length > 0 && (
        <div className="plugins-toolbar">
          <input
            className="plugins-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`搜索 ${plugins.length} 个插件（名称、ID、工具，如 高德 / IMAP / Todoist）…`}
            aria-label="搜索插件"
          />
          <div className="plugins-chips" role="group" aria-label="按分类筛选">
            {(["all", ...CATEGORY_ORDER, "core"] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                className={`filter-chip ${categoryFilter === cat ? "active" : ""}`}
                onClick={() => setCategoryFilter(cat)}
              >
                {cat === "all" ? `全部 (${plugins.length})` : CATEGORY_LABEL[cat]}
              </button>
            ))}
          </div>
          <div className="plugins-chips" role="group" aria-label="按状态筛选">
            {(["all", "ready", "needs_setup", "disabled"] as const).map((st) => (
              <button
                key={st}
                type="button"
                className={`filter-chip ${statusFilter === st ? "active" : ""}`}
                onClick={() => setStatusFilter(st)}
              >
                {st === "all" ? "全部状态" : STATUS_LABEL[st]}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <div className="view-error">{error}</div>}
      {loading && !plugins && <p className="view-muted">正在读取插件…</p>}
      {!loading && plugins?.length === 0 && <p className="view-muted">还没有可用的插件。</p>}
      {!loading && plugins && plugins.length > 0 && filtered.length === 0 && (
        <div className="plugins-empty">
          <p className="view-muted">没有符合当前筛选条件的插件。</p>
          {hasFilter && (
            <button
              type="button"
              className="secondary-btn small"
              onClick={() => {
                setQuery("");
                setCategoryFilter("all");
                setStatusFilter("all");
              }}
            >
              清空筛选
            </button>
          )}
        </div>
      )}

      {groups.map((group) => (
        <section key={group.category} className="plugin-group">
          <h2 className="plugin-group-head">
            {CATEGORY_LABEL[group.category]}
            <span>{group.plugins.length}</span>
          </h2>
          <div className="plugin-grid">
            {group.plugins.map((plugin) => (
              <PluginCard
                key={plugin.id}
                plugin={plugin}
                sources={sources}
                shoppingSession={
                  plugin.id === "jd"
                    ? shoppingSessions?.jd
                    : plugin.id === "taobao"
                      ? shoppingSessions?.taobao
                      : undefined
                }
                onShoppingSessionsChanged={setShoppingSessions}
                onChanged={update}
                reload={load}
                refresh={refresh}
              />
            ))}
          </div>
        </section>
      ))}
    </section>
  );
}
