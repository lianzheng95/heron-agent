import { useEffect, useRef, useState } from "react";
import type { Bootstrap, MemoryDoc, MemoryEntry, ProfileProbeStatus } from "./types";
import {
  cancelFeishuVerification,
  deleteMemoryEntry,
  diagnoseFeishu,
  exportIdentity,
  getFeishuChats,
  getMemory,
  importIdentity,
  pollFeishu,
  saveFeishuConfig,
  saveOwner,
  saveSettings,
  startFeishuVerification,
  testFeishu,
  unbindOwnerIdentity,
  updateMemoryEntry,
  updateProfileProbeConfig,
} from "./api";

function relativeTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}
/**
 * "我的资料": everything the agent believes about its owner, editable.
 *
 * The interview records as it goes; this is the review surface. It reads the
 * same USER.md the prompts use, so editing here changes behaviour on the next
 * turn — and each change is versioned by the memory layer.
 */
function ProfileEditor({ refresh, reloadKey = 0 }: { refresh: () => void; reloadKey?: number }) {
  const [memory, setMemory] = useState<MemoryDoc | null>(null);
  const [editing, setEditing] = useState<{ dimension: string; line: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    try {
      setMemory(await getMemory());
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void load();
  }, [reloadKey]);

  const save = async () => {
    if (!editing || !editing.text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await updateMemoryEntry(editing.dimension, editing.line, editing.text.trim());
      setEditing(null);
      await load();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: MemoryEntry) => {
    setBusy(true);
    setError("");
    try {
      await deleteMemoryEntry(entry.dimension, entry.line);
      await load();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-block" id="profile-settings">
      <div className="settings-block-head">
        <strong>我的资料</strong>
        <small>Heron 记下的、关于你的事。改完下一条消息就生效；也可以在对话里说「记一下……」。</small>
      </div>
      {!memory && <div className="settings-note">读取中…</div>}
      {memory?.entries.length === 0 && <div className="settings-note">还没有任何记录。</div>}
      {memory?.dimensions.map((dimension) => {
        const entries = (memory.entries ?? []).filter((entry) => entry.dimension === dimension.id);
        if (!entries.length) return null;
        return (
          <div key={dimension.id} className="settings-subblock">
            <div className="settings-block-head">
              <strong>{dimension.title}</strong>
            </div>
            {entries.map((entry) => {
              const isEditing = editing?.dimension === entry.dimension && editing.line === entry.line;
              return isEditing ? (
                <div key={`${entry.dimension}:${entry.line}`} className="settings-entry">
                  <input
                    value={editing.text}
                    onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void save();
                      if (event.key === "Escape") setEditing(null);
                    }}
                    autoFocus
                  />
                  <div className="settings-actions">
                    <button className="text-btn" disabled={busy || !editing.text.trim()} onClick={() => void save()}>
                      保存
                    </button>
                    <button className="text-btn" onClick={() => setEditing(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={`${entry.dimension}:${entry.line}`} className="settings-entry">
                  <p>{entry.text}</p>
                  <div className="settings-actions">
                    <button
                      className="text-btn"
                      onClick={() => setEditing({ dimension: entry.dimension, line: entry.line, text: entry.text })}
                    >
                      编辑
                    </button>
                    <button className="text-btn danger" disabled={busy} onClick={() => void remove(entry)}>
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {error && <div className="config-error" role="alert">{error}</div>}
    </section>
  );
}

/** The agent has to know who it works for; this is the one place that says so. */
/**
 * Heron-level identity: what to call the owner and their timezone.
 *
 * App-specific names (what Feishu shows, how to prove that account is theirs)
 * live in that app's own block — this one deliberately says nothing about Feishu
 * so the two sections cannot restate each other.
 */
function OwnerSettings({
  bootstrap,
  refresh,
  onProfileChanged,
}: {
  bootstrap: Bootstrap;
  refresh: () => void;
  onProfileChanged?: () => void;
}) {
  const owner = bootstrap.settings.owner;
  const account = bootstrap.settings.account;
  const [name, setName] = useState(owner?.name ?? "");
  const [timezone, setTimezone] = useState(owner?.timezone ?? "");
  const [busy, setBusy] = useState<"" | "save" | "card" | "unbind">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const save = async () => {
    setBusy("save");
    setError("");
    try {
      await saveOwner({ name: name.trim(), timezone: timezone.trim() });
      setNote("已保存，之后的对话和任务都会按这个来。");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const exportCard = async () => {
    setBusy("card");
    setError("");
    try {
      const card = await exportIdentity();
      const blob = new Blob([JSON.stringify(card, null, 2)], { type: "application/json" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `heron-identity-${card.account.username}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      setNote("身份卡已导出（不含 API Key 与应用 Secret）。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const importCard = async (file: File) => {
    setBusy("card");
    setError("");
    try {
      const card = JSON.parse(await file.text()) as unknown;
      const imported = await importIdentity(card, true);
      setName(imported.name ?? "");
      setTimezone(imported.timezone ?? "");
      setNote("身份卡已导入：称呼、时区、绑定与画像都已覆盖。");
      onProfileChanged?.();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const removeBinding = async (kind: Parameters<typeof unbindOwnerIdentity>[0], id: string) => {
    if (busy) return;
    setBusy("unbind");
    setError("");
    try {
      await unbindOwnerIdentity(kind, id);
      setNote("已移除该外部身份绑定。");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const bindings = owner?.bindings ?? [];

  return (
    <section className="settings-block" id="owner-settings">
      <div className="settings-block-head">
        <strong>我是谁</strong>
        <small>Heron 层面的身份。飞书里的名字和验证在下面「飞书 / Lark」里。</small>
      </div>

      <div className="settings-row">
        <label htmlFor="owner-name">称呼</label>
        <input id="owner-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 老王" autoComplete="off" />
      </div>
      <div className="settings-row">
        <label htmlFor="owner-timezone">时区</label>
        <input
          id="owner-timezone"
          value={timezone}
          onChange={(event) => setTimezone(event.target.value)}
          placeholder="Asia/Shanghai（可留空，按本机时区）"
          autoComplete="off"
        />
      </div>
      <div className="settings-row">
        <label>本地账号</label>
        <span className="settings-value">
          {account ? `${account.username} · ${account.userId.slice(0, 12)}…` : "本地账号"}
        </span>
      </div>
      <div className="settings-row">
        <label>已绑定</label>
        <div className="settings-chips">
          {bindings.length === 0 && <span className="settings-note">还没有绑定外部身份</span>}
          {bindings.map((binding) => (
            <span key={`${binding.kind}:${binding.id}`} className="settings-chip">
              {binding.kind === "feishu" ? "飞书" : binding.kind === "email" ? "邮箱" : binding.kind}·
              {binding.displayName || binding.label || binding.id}
              <em>{binding.verified ? "已验证" : "未验证"}</em>
              <button
                className="text-btn"
                disabled={busy !== ""}
                onClick={() => void removeBinding(binding.kind, binding.id)}
              >
                移除
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="settings-actions">
        <button className="primary-btn" disabled={busy !== ""} onClick={() => void save()}>
          {busy === "save" ? "保存中…" : "保存"}
        </button>
        <button className="secondary-btn" disabled={busy !== ""} onClick={() => void exportCard()}>
          导出身份卡
        </button>
        <label className="secondary-btn settings-file">
            导入身份卡
          <input
            type="file"
            accept="application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importCard(file);
              event.target.value = "";
            }}
          />
        </label>
      </div>
      {note && <div className="settings-note">{note}</div>}
      {error && <div className="config-error" role="alert">{error}</div>}
    </section>
  );
}

/** Feishu is configured once and then runs as a standing capability. */
/**
 * Feishu connection + this person's Feishu identity, in one block.
 *
 * Credentials configure the app; the sub-block below binds the human behind it
 * (claim, then prove with a code) so Heron knows who "@me" is in a group.
 */
function FeishuSettings({ bootstrap, refresh }: { bootstrap: Bootstrap; refresh: () => void }) {
  const status = bootstrap.settings.feishu;
  const owner = bootstrap.settings.owner;
  const recent = bootstrap.settings.recentSender;
  const pending = bootstrap.settings.pendingVerify;
  const binding = owner?.bindings?.find((item) => item.kind === "feishu");

  const [appId, setAppId] = useState(status?.appId ?? "");
  const [secret, setSecret] = useState("");
  const [chatId, setChatId] = useState(status?.defaultChatId ?? "");
  const [mode, setMode] = useState<"auto" | "ws" | "poll">(status?.mode ?? "auto");
  const [chats, setChats] = useState<Array<{ chatId: string; name: string }> | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "chats" | "poll" | "diagnose" | "identity" | "">("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const run = async (kind: "save" | "test" | "chats" | "poll" | "diagnose" | "identity", work: () => Promise<string>) => {
    setBusy(kind);
    setError("");
    try {
      setMessage(await work());
    } catch (err) {
      setMessage("");
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const transport =
    status?.transport === "ws"
      ? status.connected
        ? "长连接已连接"
        : "长连接连接中"
      : status?.transport === "poll"
        ? `轮询中（${status.chats} 个会话）`
         : "监听已关闭";

  return (
    <section className="settings-block" id="feishu-settings">
      <div className="settings-block-head">
        <strong>飞书 / Lark</strong>
        <small>
          {status?.configured ? `已配置 ${status.appId ?? ""} · ${transport}` : "未配置：填开放平台「凭证与基础信息」里的 App ID / App Secret"}
        </small>
      </div>

      <div className="settings-row">
        <label htmlFor="feishu-app-id">App ID</label>
        <input id="feishu-app-id" value={appId} onChange={(event) => setAppId(event.target.value)} placeholder="cli_..." autoComplete="off" />
      </div>
      <div className="settings-row">
        <label htmlFor="feishu-secret">App Secret</label>
        <input
          id="feishu-secret"
          type="password"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          placeholder={status?.hasSecret ? "已保存；留空则不修改" : "App Secret"}
          autoComplete="off"
        />
      </div>
      <div className="settings-row">
        <label htmlFor="feishu-chat">默认会话</label>
        {chats && chats.length > 0 ? (
          <select id="feishu-chat" value={chatId} onChange={(event) => setChatId(event.target.value)}>
            <option value="">不设默认会话</option>
            {chats.map((chat) => (
              <option key={chat.chatId} value={chat.chatId}>
                {chat.name || chat.chatId}
              </option>
            ))}
          </select>
        ) : (
          <input
            id="feishu-chat"
            value={chatId}
            onChange={(event) => setChatId(event.target.value)}
            placeholder="oc_...（留空则用第一个会话）"
            autoComplete="off"
          />
        )}
      </div>
      <div className="settings-row">
        <label htmlFor="feishu-mode">事件传输</label>
        <select id="feishu-mode" value={mode} onChange={(event) => setMode(event.target.value as "auto" | "ws" | "poll")}>
          <option value="auto">自动（优先长连接，失败回退轮询）</option>
          <option value="ws">只用长连接</option>
          <option value="poll">只用轮询</option>
        </select>
      </div>

      <div className="settings-actions">
        <button
          className="primary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("save", async () => {
              const saved = await saveFeishuConfig({
                appId: appId.trim(),
                defaultChatId: chatId.trim(),
                mode,
                ...(secret.trim() ? { appSecret: secret.trim() } : {}),
              });
              setSecret("");
              refresh();
              return saved.configured ? "已保存，监听立即生效。" : "已保存；还需要 App ID 和 App Secret 才能连上。";
            })
          }
        >
          {busy === "save" ? "保存中…" : "保存配置"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("test", async () => {
              const result = await testFeishu();
              return result.ok
                 ? `连通：机器人「${result.bot ?? "?"}」，可见 ${result.chats ?? 0} 个会话。`
                 : `连接失败：${result.error ?? "未知错误"}`;
            })
          }
        >
          {busy === "test" ? "测试中…" : "测试连接"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("diagnose", async () => {
              const diagnosis = await diagnoseFeishu();
              return diagnosis.canReadMessages
                 ? `权限正常：机器人「${diagnosis.bot ?? "?"}」可以读消息（${diagnosis.chats} 个会话）。`
                 : `权限不足：${diagnosis.error ?? diagnosis.hint ?? "读不到消息"}`;
            })
          }
        >
          {busy === "diagnose" ? "检查中…" : "检查权限"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("chats", async () => {
              const list = await getFeishuChats();
              setChats(list);
              return list.length ? `读到 ${list.length} 个会话，选一个作为默认。` : "机器人还不在任何会话里。";
            })
          }
        >
          {busy === "chats" ? "读取中…" : "读取会话"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("poll", async () => {
              const result = await pollFeishu();
              refresh();
              return `已拉取 ${result.chats} 个会话，新增 ${result.newMessages} 条消息。`;
            })
          }
        >
          {busy === "poll" ? "拉取中…" : "立即拉取"}
        </button>
      </div>
      {message && <div className="settings-note">{message}</div>}
      {error && <div className="config-error" role="alert">{error}</div>}
      {status?.lastError && <div className="settings-note">最近错误：{status.lastError}</div>}

      <div className="settings-subblock">
        <div className="settings-block-head">
          <strong>我的飞书身份</strong>
          <small>绑定后 Heron 才知道群里哪句话是你说的、谁在 @ 你。</small>
        </div>
        <div className="settings-row">
          <label>当前绑定</label>
          <span className="settings-value">
            {binding
              ? `${binding.displayName || binding.label || binding.id} · ${binding.verified ? "已验证" : "未验证（仅认领）"}`
              : "未绑定"}
          </span>
        </div>
        {pending ? (
          <div className="settings-row">
            <label>验证码</label>
            <div className="settings-verify">
              <span className="settings-code">{pending.code}</span>
              <span className="settings-note">在飞书里私聊机器人，把这 6 位数字发过去（10 分钟内有效）</span>
              <button
                className="text-btn"
                onClick={async () => {
                  await cancelFeishuVerification();
                  refresh();
                }}
              >
                取消验证
              </button>
            </div>
          </div>
        ) : (
          <div className="settings-actions">
            {recent?.openId && !binding && (
              <button
                className="secondary-btn"
                disabled={busy !== ""}
                onClick={() =>
                  run("identity", async () => {
                    await saveOwner({ feishuOpenId: recent.openId, displayName: recent.name });
                    refresh();
                    return `已认领「${recent.name ?? recent.openId}」，建议再点「验证飞书身份」确认是你本人。`;
                  })
                }
              >
                {busy === "identity" ? "认领中…" : `认领最近发言人（${recent.name ?? "未知"}）`}
              </button>
            )}
            <button
              className="secondary-btn"
              disabled={busy !== ""}
              onClick={() =>
                run("identity", async () => {
                  const created = await startFeishuVerification();
                  refresh();
                  return `验证码 ${created.code} 已生成，10 分钟内有效。`;
                })
              }
            >
              验证飞书身份
            </button>
          </div>
        )}
        {binding && (
          <button
            className="text-btn danger"
            disabled={busy !== ""}
            onClick={() =>
              void run("identity", async () => {
                await unbindOwnerIdentity("feishu", binding.id);
                refresh();
                return "已解除飞书身份绑定。";
              })
            }
          >
            解除飞书绑定
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * "定时询问": every K user turns Heron asks one multiple-choice question about
 * the owner and folds the answer into 我的资料. The switch lives here so the
 * in-chat 关闭询问 button always has a documented way back.
 */
function ProfileProbeSettings({ status, refresh }: { status?: ProfileProbeStatus; refresh: () => void }) {
  const enabled = status?.enabled ?? true;
  const currentK = status?.everyK ?? 5;
  const [enabledDraft, setEnabledDraft] = useState(enabled);
  const [kDraft, setKDraft] = useState(String(currentK));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setEnabledDraft(enabled);
    setKDraft(String(currentK));
  }, [enabled, currentK]);

  const save = async (patch: { enabled?: boolean; everyK?: number }, message: string) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await updateProfileProbeConfig(patch);
      setNote(message);
      refresh();
    } catch (err) {
      setEnabledDraft(enabled);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const parsedK = Number(kDraft);
  const kValid = Number.isInteger(parsedK) && parsedK >= 2 && parsedK <= 50;
  const kDirty = kValid && parsedK !== currentK;

  return (
    <section className="settings-block" id="profile-probe-settings">
      <div className="settings-block-head">
        <strong>画像询问</strong>
        <small>每隔 K 轮对话问一个关于你的选择题，用来完善用户画像。答案只写进「我的资料」，也可以随时关掉。</small>
      </div>
      <div className="settings-row">
        <label>启用</label>
        <div className="settings-actions">
          <button
            type="button"
            className={`toggle ${enabledDraft ? "on" : ""}`}
            aria-pressed={enabledDraft}
            aria-label={enabledDraft ? "关闭画像询问" : "开启画像询问"}
            disabled={busy}
            onClick={() => {
              const next = !enabledDraft;
              setEnabledDraft(next);
              void save({ enabled: next }, next ? "已开启画像询问。" : "已关闭画像询问，之后可随时重新开启。");
            }}
          >
            <span />
          </button>
          <span className="settings-value">
            {enabledDraft ? "开启：合适的时候会问一个选择题" : "关闭：对话里不再出现询问"}
          </span>
          {!enabledDraft && (
            <button
              className="secondary-btn"
              disabled={busy}
              onClick={() => {
                setEnabledDraft(true);
                void save({ enabled: true }, "已重新开启画像询问。");
              }}
            >
              重新开启
            </button>
          )}
        </div>
      </div>
      <div className="settings-row">
        <label htmlFor="profile-probe-k">间隔 K</label>
        <div className="settings-actions">
          <input
            id="profile-probe-k"
            type="number"
            min={2}
            max={50}
            value={kDraft}
            onChange={(event) => setKDraft(event.target.value)}
            disabled={busy || !enabledDraft}
            style={{ width: 88 }}
          />
          <span className="settings-note">每隔 K 轮对话问一个关于你的选择题，用来完善用户画像（2–50，默认 5）。</span>
          {!kValid && kDraft.trim() !== "" && <span className="settings-note">K 需为 2–50 的整数。</span>}
          {kDirty && (
            <button
              className="secondary-btn"
              disabled={busy}
              onClick={() => void save({ everyK: parsedK }, `已改为每 ${parsedK} 轮询问一次。`)}
            >
              保存间隔
            </button>
          )}
        </div>
      </div>
      {status && status.enabled && !status.askable && (
        <div className="settings-note">
          当前没有可用模型，暂时无法生成问题{status.disabledReason ? `（${status.disabledReason}）` : ""}。
        </div>
      )}
      {status && !status.enabled && status.disabledReason && (
        <div className="settings-note">关闭原因：{status.disabledReason}</div>
      )}
      {status && (
        <div className="settings-note">
          已回答 {status.answered} · 已跳过 {status.skipped} · 已关闭 {status.dismissed}
          {status.lastAskedAt ? ` · 上次询问 ${relativeTime(status.lastAskedAt)}` : ""}
        </div>
      )}
      {note && <div className="settings-note">{note}</div>}
      {error && (
        <div className="config-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

export function SettingsModal({
  bootstrap,
  username,
  onClose,
  onLogout,
  onSwitchAccount,
  refresh,
  embedded = false,
  focus,
}: {
  bootstrap: Bootstrap;
  username: string;
  onClose: () => void;
  onLogout: () => void;
  onSwitchAccount: () => void;
  refresh: () => void;
  embedded?: boolean;
  focus?: "feishu";
}) {
  useEffect(() => {
    if (focus !== "feishu") return;
    const target = document.getElementById("feishu-settings");
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus]);
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState(bootstrap.settings.provider);
  const [model, setModel] = useState(bootstrap.settings.model);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [profileVersion, setProfileVersion] = useState(0);
  const lastSettingsRef = useRef({ provider: bootstrap.settings.provider, model: bootstrap.settings.model });
  useEffect(() => {
    const prev = lastSettingsRef.current;
    if (prev.provider === bootstrap.settings.provider && prev.model === bootstrap.settings.model) return;
    lastSettingsRef.current = { provider: bootstrap.settings.provider, model: bootstrap.settings.model };
    setProvider(bootstrap.settings.provider);
    setModel(bootstrap.settings.model);
  }, [bootstrap.settings.provider, bootstrap.settings.model]);
  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);
  const providerInfo =
    bootstrap.settings.providers.find((item) => item.id === provider) ??
    bootstrap.settings.providers[0];
  const isCurrentProvider = provider === bootstrap.settings.provider;
  const hasSavedKey = isCurrentProvider && bootstrap.settings.hasKey;

  const save = async () => {
    setBusy(true);
    setSaveError("");
    try {
      await saveSettings({ apiKey: apiKey.trim() || undefined, provider, model });
      onClose();
      refresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const clearSavedKey = async () => {
    if (busy) return;
    setBusy(true);
    setSaveError("");
    try {
      await saveSettings({ clearKey: true, provider });
      setApiKey("");
      refresh();
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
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
            <div className="modal-kicker">Settings</div>
            <h2>模型与运行</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body form-grid">
          <section className="settings-block">
            <div className="settings-block-head">
              <strong>当前用户</strong>
              <small>数据保存在本地 data/users/{username}/ 目录；退出后回到登录页。</small>
            </div>
            <div className="settings-row">
              <label>账号</label>
              <div className="settings-actions">
                <strong>{username}</strong>
                <button className="text-btn" onClick={onSwitchAccount}>
                  切换账号
                </button>
                <button className="text-btn danger" onClick={onLogout}>
                  退出登录
                </button>
              </div>
            </div>
          </section>
          <section className="settings-block">
            <div className="settings-block-head">
              <strong>模型</strong>
              <small>对话和后台任务都用它。Key 存在本地 data/config.json（已 gitignore），后续改用 OS Keychain。</small>
            </div>
            <div className="settings-row">
              <label htmlFor="settings-provider">Provider</label>
              <select
                id="settings-provider"
                value={provider}
                onChange={(event) => {
                  const next = bootstrap.settings.providers.find((item) => item.id === event.target.value);
                  setProvider(event.target.value);
                  if (next) setModel(next.models[0]);
                }}
              >
                {bootstrap.settings.providers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="settings-row">
              <label htmlFor="settings-key">{providerInfo?.label ?? provider} Key</label>
              <input
                id="settings-key"
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={hasSavedKey ? "已配置；留空则不修改" : provider === "deepseek" ? "sk-..." : "sk-ant-..."}
                autoComplete="off"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="settings-model">模型</label>
              <select id="settings-model" value={model} onChange={(event) => setModel(event.target.value)}>
                {(providerInfo?.models ?? bootstrap.settings.models).map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </div>
          </section>
          <OwnerSettings
            bootstrap={bootstrap}
            refresh={refresh}
            onProfileChanged={() => setProfileVersion((version) => version + 1)}
          />
          <ProfileEditor refresh={refresh} reloadKey={profileVersion} />
          <ProfileProbeSettings status={bootstrap.settings.profileProbe} refresh={refresh} />
          <FeishuSettings bootstrap={bootstrap} refresh={refresh} />
          {saveError && <div className="config-error" role="alert">保存失败：{saveError}</div>}
          <div className="modal-foot">
            {hasSavedKey && (
              <button
                className="text-btn danger"
                disabled={busy}
                onClick={() => void clearSavedKey()}
              >
                清除 Key
              </button>
            )}
            <div className="spacer" />
            <button className="secondary-btn" onClick={onClose}>
              取消
            </button>
            <button className="primary-btn" onClick={save} disabled={busy}>
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

