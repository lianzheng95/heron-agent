import { useEffect, useRef, useState } from "react";
import { applyTemplate, getTemplates, saveOwner, saveSettings } from "./api";
import { HeronGlyph } from "./HeronGlyph";
import type { Bootstrap, CustomProviderConfig, MonitorTemplate } from "./types";

type WizardStep = 1 | 2 | 3 | 4 | 5;

export interface SetupWizardProps {
  /** Null while a brand-new user is being registered (no user space exists yet). */
  bootstrap: Bootstrap | null;
  /** First launch or "新建用户": step 2 registers a username before anything else. */
  registration?: boolean;
  currentUser?: string | null;
  /** `<workspace-root>/<username>` — shown on the final step. */
  userDir?: string | null;
  initialStep?: WizardStep;
  /**
   * Whether the wizard may be closed before a user has been registered. False only
   * on the very first launch (no user exists yet, so there is nothing to go back to).
   */
  canCancel?: boolean;
  onRegister?: (username: string) => Promise<void>;
  onComplete: () => Promise<void> | void;
  onDismiss: () => void;
}

const STEP_LABELS = ["认识 Heron", "创建用户", "连接模型", "主动任务", "开启工作区"] as const;

/** The Heron companion appears in every scene, with a pose and a line per step. */
const PET_SCENES: Record<WizardStep, { sprite: string; line: string }> = {
  1: {
    sprite: "/assets/pet/heron-idle.png",
    line: "你好呀，我是 Heron。以后我就住在桌面角落，替你盯着你在意的事。",
  },
  2: {
    sprite: "/assets/pet/heron-happy.png",
    line: "先给你建一个专属用户空间，你的对话、任务和记忆都会放在里面。",
  },
  3: {
    sprite: "/assets/pet/heron-thinking.png",
    line: "把你的模型 API 填给我吧，填完我就能开始替你干活了。",
  },
  4: {
    sprite: "/assets/pet/heron-thinking.png",
    line: "有什么想长期盯着的吗？勾上它，我就开始替你守着。",
  },
  5: {
    sprite: "/assets/pet/heron-happy.png",
    line: "都准备好啦！以后我会一直在桌面角落陪着你。",
  },
};

function WizardPet({ step, large = false }: { step: WizardStep; large?: boolean }) {
  const scene = PET_SCENES[step];
  return (
    <div className={`wizard-pet ${large ? "wizard-pet-large" : ""}`} key={`pet-${step}`}>
      <div className="wizard-pet-bubble">{scene.line}</div>
      <div className="wizard-pet-figure">
        <span className="wizard-pet-glow" aria-hidden />
        <img src={scene.sprite} alt="Heron" draggable={false} />
      </div>
    </div>
  );
}

/** Four one-line promises. Each description is deliberately short enough to stay on one line. */
const PILLARS = [
  { icon: "☾", title: "全天候常驻", desc: "关掉窗口也继续守着。" },
  { icon: "⚡", title: "主动替你做事", desc: "到点就做，有结果才找你。" },
  { icon: "🧭", title: "个人专属智能体", desc: "只认你，数据只在本机。" },
  { icon: "🧬", title: "越用越好用", desc: "记得越久，越懂你的习惯。" },
] as const;

/** One model-service draft: the four fields the user fills in by hand. */
interface ModelDraft {
  providerName: string;
  model: string;
  baseUrl: string;
  providerId: string;
  hasKey: boolean;
}

function emptyDraft(): ModelDraft {
  return { providerName: "", model: "", baseUrl: "", providerId: "", hasKey: false };
}

function customSlug(label: string): string {
  const ascii = label
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `custom-${ascii || "gateway"}`;
}

/**
 * Prefill the four manual fields from whatever the user already has, so an
 * upgrade or a "just my key changed" visit does not force retyping everything.
 */
function seedDraft(bootstrap: Bootstrap | null): ModelDraft {
  if (!bootstrap) return emptyDraft();
  const settings = bootstrap.settings;
  const custom = (settings.customProviders ?? []).find((cp) => cp.id === settings.provider);
  const builtin = (settings.providers ?? []).find((p) => p.id === settings.provider);
  const providerName = custom?.label ?? (settings.demoMode ? "" : builtin?.label ?? "");
  const baseUrl = custom?.baseUrl ?? builtin?.baseUrl ?? settings.ollamaBaseUrl ?? "";
  return {
    providerName,
    model: settings.model ?? "",
    baseUrl,
    providerId: settings.provider ?? "",
    hasKey: Boolean(settings.hasKey),
  };
}

export function SetupWizard({
  bootstrap,
  registration = false,
  currentUser,
  userDir,
  initialStep = 1,
  canCancel = true,
  onRegister,
  onComplete,
  onDismiss,
}: SetupWizardProps) {
  const [step, setStep] = useState<WizardStep>(initialStep);
  const [direction, setDirection] = useState<"forward" | "backward">("forward");
  const [username, setUsername] = useState("");
  /** Set once step 2 has created the user; from then on the wizard edits that user. */
  const [registeredAs, setRegisteredAs] = useState<string | null>(null);
  const needsRegister = registration && !registeredAs;
  // While a new user is being registered, never seed the forms from the previous
  // user's bootstrap — only the freshly created user space counts.
  const bs = needsRegister ? null : bootstrap;
  const activeUser = registeredAs ?? currentUser;

  // Step 3 is a single hand-filled form: service name, model id, base URL, API key.
  const [model, setModel] = useState("");
  const [providerName, setProviderName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const seedRef = useRef<ModelDraft>(emptyDraft());

  const [ownerName, setOwnerName] = useState("");
  const [templates, setTemplates] = useState<MonitorTemplate[]>([]);
  const [selectedTplIds, setSelectedTplIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const initializedRef = useRef(false);

  // The user space (and its bootstrap) only exists after registration; seed the
  // model form once it arrives.
  useEffect(() => {
    if (!bs || initializedRef.current) return;
    initializedRef.current = true;
    const seed = seedDraft(bootstrap);
    seedRef.current = seed;
    setProviderName(seed.providerName);
    setModel(seed.model);
    setBaseUrl(seed.baseUrl);
    if (bs.settings.owner?.name) setOwnerName((prev) => prev || bs.settings.owner?.name || "");
    void getTemplates().then(setTemplates).catch(() => undefined);
  }, [bs, bootstrap]);

  const goToStep = (next: WizardStep) => {
    setError("");
    setDirection(next >= step ? "forward" : "backward");
    setStep(next);
  };

  const handleRegister = async (target: WizardStep = 3) => {
    if (!needsRegister) {
      goToStep(target);
      return;
    }
    const clean = username.trim();
    if (!clean) {
      setError("请输入用户名");
      return;
    }
    if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(clean)) {
      setError("用户名只能包含中文、字母、数字、下划线和短横线，最多 32 个字符");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onRegister?.(clean);
      setRegisteredAs(clean);
      goToStep(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建用户失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveModel = async (target: WizardStep = 4) => {
    setBusy(true);
    setError("");
    try {
      const cleanModel = model.trim();
      const cleanBase = baseUrl.trim().replace(/\/+$/, "");
      const cleanKey = apiKey.trim();
      const label = providerName.trim() || "我的模型服务";
      const seed = seedRef.current;
      if (!cleanModel) {
        setError("请填写主力模型 ID（例如 deepseek-chat）");
        return;
      }
      if (!cleanBase) {
        setError("请填写 Base URL（服务商提供的 OpenAI 兼容接口地址）");
        return;
      }
      if (!/^https?:\/\//i.test(cleanBase)) {
        setError("Base URL 需要以 http:// 或 https:// 开头");
        return;
      }

      // Nothing was changed and the current provider already holds a key:
      // keep the existing provider registration instead of re-creating it.
      const unchanged =
        label === seed.providerName && cleanBase === seed.baseUrl && cleanModel === seed.model;
      if (!cleanKey && unchanged && seed.hasKey) {
        await saveSettings({ model: cleanModel, demoMode: false });
        goToStep(target);
        return;
      }
      if (!cleanKey) {
        setError("请填写 API Key（只保存在本机，不会上传）");
        return;
      }

      // User-filled services are registered as OpenAI-compatible custom providers,
      // so any endpoint the provider really supports works without a catalog.
      const existing = (bs?.settings.customProviders ?? []).find(
        (cp) => cp.id === seed.providerId || cp.label === label,
      );
      let id = existing?.id ?? customSlug(label);
      if (!existing) {
        const taken = new Set((bs?.settings.customProviders ?? []).map((cp) => cp.id));
        let suffix = 1;
        while (taken.has(id)) {
          id = `${customSlug(label)}-${suffix}`;
          suffix += 1;
        }
      }
      const nextCustom: CustomProviderConfig = {
        id,
        label,
        baseUrl: cleanBase,
        models: [cleanModel],
      };
      const merged = [...(bs?.settings.customProviders ?? []).filter((cp) => cp.id !== id), nextCustom];
      await saveSettings({
        customProviders: merged,
        provider: id,
        model: cleanModel,
        apiKey: cleanKey,
        demoMode: false,
      });
      goToStep(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存模型配置失败");
    } finally {
      setBusy(false);
    }
  };

  const handleFinish = async () => {
    setBusy(true);
    setError("");
    try {
      for (const tplId of selectedTplIds) {
        await applyTemplate(tplId).catch(() => undefined);
      }
      if (ownerName.trim()) {
        await saveOwner({ name: ownerName.trim() });
      }
      await onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : "完成初始化失败");
    } finally {
      setBusy(false);
    }
  };

  const configuredSummary =
    providerName.trim() && model.trim()
      ? `${providerName.trim()} · ${model.trim()}`
      : model.trim()
        ? `自定义服务 · ${model.trim()}`
        : "尚未配置模型，可稍后在「用户配置」里填写";

  const closable = !needsRegister || canCancel;
  const closeLabel = needsRegister ? "取消创建" : step >= 3 ? "稍后配置" : "关闭";
  const needsBootstrap = step >= 3 && !bs;

  /**
   * Clicking a step label: going back is always allowed; going forward runs the same
   * validation/saving as the "下一步" button of each step it passes, so nothing typed
   * is lost and no user-less step can be reached.
   */
  const jumpTo = (target: WizardStep) => {
    if (busy || target === step) return;
    if (target < step) {
      goToStep(target);
      return;
    }
    if (needsRegister && target >= 3) {
      if (step === 2) {
        void handleRegister(target);
      } else {
        goToStep(2);
        setError("请先填写用户名并创建用户，再进入后续步骤");
      }
      return;
    }
    if (step === 3 && target > 3) {
      void handleSaveModel(target);
      return;
    }
    goToStep(target);
  };

  useEffect(() => {
    if (!closable) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closable, busy, onDismiss]);

  return (
    <div className="modal-backdrop wizard-backdrop" role="presentation">
      <div className="modal setup-wizard-modal" role="dialog" aria-modal="true" aria-label="欢迎使用 Heron">
        <div className="modal-head wizard-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div className="brand-glyph wizard-brand-pulse">
              <HeronGlyph />
            </div>
            <div>
              <div className="modal-kicker">WELCOME TO HERON · STEP {step} / 5</div>
              <h2>
                {step === 1 && "用 3 分钟，把 Heron 安顿在你电脑里"}
                {step === 2 && (needsRegister ? "创建你的专属用户空间" : "确认你的用户空间")}
                {step === 3 && "连接你自己的模型 API"}
                {step === 4 && "挑选你想先交给 Heron 的主动任务"}
                {step === 5 && "最后一步：确认你的工作区"}
              </h2>
            </div>
          </div>
          {closable && (
            <button
              type="button"
              className="wizard-close-btn"
              disabled={busy}
              onClick={onDismiss}
              title={`${closeLabel}（Esc）`}
              aria-label={closeLabel}
            >
              <span>{closeLabel}</span>
              <span className="wizard-close-x" aria-hidden>
                ✕
              </span>
            </button>
          )}
        </div>

        {/* Animated 5-step progress stepper */}
        <div className="wizard-stepper wizard-stepper-5" aria-label="引导进度">
          {STEP_LABELS.map((label, idx) => {
            const num = (idx + 1) as WizardStep;
            const state = step === num ? "current" : step > num ? "done" : "upcoming";
            return (
              <button
                type="button"
                key={label}
                className={`wizard-step-pill ${state}`}
                disabled={busy}
                aria-current={step === num ? "step" : undefined}
                title={step === num ? `当前：${label}` : num < step ? `返回「${label}」` : `前往「${label}」`}
                onClick={() => jumpTo(num)}
              >
                <span className="wizard-step-num">{step > num ? "✓" : num}</span>
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="modal-body wizard-body">
          {error && <div className="banner error">{error}</div>}

          <div
            key={step}
            className={`wizard-stage ${direction === "forward" ? "wizard-slide-next" : "wizard-slide-prev"}`}
          >
            {step > 1 && <WizardPet step={step} />}

            {needsBootstrap && <div className="wizard-loading">正在初始化你的用户空间…</div>}

            {/* STEP 1: a short, human introduction — no "not X but Y" copy. */}
            {step === 1 && (
              <div className="wizard-hero-stage">
                <div className="wizard-hero-banner">
                  <div className="wizard-hero-orb wizard-hero-orb-pet" aria-hidden>
                    <div className="wizard-hero-ring" />
                    <div className="wizard-hero-ring delay" />
                    <img className="wizard-hero-pet" src="/assets/pet/heron-idle.png" alt="" draggable={false} />
                  </div>
                  <div className="wizard-hero-copy">
                    <span className="wizard-eyebrow">HERON · ALWAYS-ON PERSONAL AGENT</span>
                    <h3>你好，我是 Heron。接下来三分钟，把我安顿在你的电脑里。</h3>
                    <p>
                      创建用户、连接模型、挑几件要我盯着的事。配置完成后，关掉窗口我也会留在后台，继续替你看着。
                    </p>
                    <div className="wizard-pet-hello">{PET_SCENES[1].line}</div>
                  </div>
                </div>

                <div className="wizard-pillar-grid">
                  {PILLARS.map((item, index) => (
                    <div
                      key={item.title}
                      className="wizard-pillar-card"
                      style={{ animationDelay: `${120 + index * 90}ms` }}
                    >
                      <span className="wizard-pillar-icon" aria-hidden>
                        {item.icon}
                      </span>
                      <div>
                        <strong>{item.title}</strong>
                        <p>{item.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* STEP 2: Register the user space */}
            {step === 2 && (
              <div className="auto-form-stack">
                {needsRegister ? (
                  <label className="field">
                    <span>用户名（将作为你的专属文件夹名，支持中文 / 字母 / 数字 / _ -）</span>
                    <input
                      autoFocus
                      value={username}
                      maxLength={32}
                      onChange={(e) => setUsername(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleRegister();
                      }}
                      placeholder="例如：alex 或 小王"
                    />
                  </label>
                ) : (
                  <div className="wizard-summary-box">
                    <div className="wizard-summary-row">
                      <span>当前用户</span>
                      <strong>{activeUser}</strong>
                    </div>
                    {registeredAs && (
                      <div className="wizard-summary-row">
                        <span>状态</span>
                        <strong>✓ 用户空间已创建，可继续下一步</strong>
                      </div>
                    )}
                  </div>
                )}
                <label className="field">
                  <span>希望 Heron 怎么称呼你？（可选）</span>
                  <input
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="例如：Alex / 产品架构师"
                  />
                </label>
                <div className="banner wizard-banner-line">
                  每个用户都有独立文件夹 <code>workspace/&lt;用户名&gt;/</code>
                  ：对话、任务、记忆和模型配置都在里面，可随时在左下角切换或新建用户。
                </div>
              </div>
            )}

            {/* STEP 3: one hand-filled form — service, model, base URL, API key. */}
            {step === 3 && bs && (
              <div className="auto-form-stack">
                <div className="wizard-model-grid">
                  <label className="field">
                    <span>模型服务商</span>
                    <input
                      value={providerName}
                      onChange={(e) => setProviderName(e.target.value)}
                      placeholder="例如 DeepSeek / OpenAI / 通义千问 / 公司网关"
                    />
                  </label>
                  <label className="field">
                    <span>主力模型</span>
                    <input
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder="例如 deepseek-chat / gpt-5.4 / qwen3-max"
                    />
                  </label>
                </div>
                <label className="field">
                  <span>Base URL（OpenAI 兼容接口地址，以服务商文档为准）</span>
                  <input
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span>API Key</span>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      seedRef.current.hasKey
                        ? "已在本机保存 Key；不修改可留空"
                        : "sk-…（只保存在本机，不会上传）"
                    }
                  />
                </label>
                <div className="banner wizard-banner-line">
                  这四个字段都由你自己填写。Heron 不内置任何模型额度，只把配置保存在本机；填错了随时可以在「用户配置」里改。
                </div>
              </div>
            )}

            {/* STEP 4: Optional Proactive Task Templates */}
            {step === 4 && bs && (
              <div className="auto-form-stack">
                <p className="view-muted">
                  可选：勾选你感兴趣的主动任务模板，Heron 会自动装入「任务」栏并建立对应结果对话（也可以直接跳过，稍后随时配置）：
                </p>
                <div className="auto-template-grid">
                  {templates.slice(0, 4).map((tpl) => {
                    const checked = selectedTplIds.includes(tpl.id);
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        className={`auto-template-card selectable ${checked ? "selected" : ""}`}
                        onClick={() =>
                          setSelectedTplIds((prev) =>
                            prev.includes(tpl.id) ? prev.filter((x) => x !== tpl.id) : [...prev, tpl.id],
                          )
                        }
                      >
                        <div>
                          <strong>
                            {checked ? "✓ " : ""}
                            {tpl.title}
                          </strong>
                          <p>{tpl.description}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="view-muted" style={{ margin: 0, fontSize: 12 }}>
                  更多模板可随时在「任务中心 → 新建任务」里添加，不会影响已有配置。
                </p>
              </div>
            )}

            {/* STEP 5: Workspace Confirmation */}
            {step === 5 && bs && (
              <div className="auto-form-stack">
                <div className="wizard-summary-box">
                  <div className="wizard-summary-row">
                    <span>用户</span>
                    <strong>
                      {activeUser}
                      {ownerName.trim() ? ` · 称呼「${ownerName.trim()}」` : ""}
                    </strong>
                  </div>
                  <div className="wizard-summary-row">
                    <span>已就绪引擎</span>
                    <strong>{configuredSummary}</strong>
                  </div>
                  <div className="wizard-summary-row">
                    <span>首发主动任务</span>
                    <strong>
                      {selectedTplIds.length > 0 ? `已选 ${selectedTplIds.length} 个模板` : "稍后按需在「任务」或对话中开启"}
                    </strong>
                  </div>
                  {userDir && (
                    <div className="wizard-summary-row">
                      <span>用户目录</span>
                      <code>{userDir}</code>
                    </div>
                  )}
                  <div className="wizard-summary-row">
                    <span>默认工作区</span>
                    <code>{bs.settings.defaultWorkspace || "files"}</code>
                  </div>
                </div>

                <div className="banner wizard-banner-line">
                  提示：新建对话时可随时在对话框里切换任意本地目录；用户配置、切换用户、自进化与监控台都在左下角的用户菜单里。
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-foot wizard-foot">
          {step > 1 ? (
            <button
              type="button"
              className="secondary-btn"
              disabled={busy}
              onClick={() => goToStep((step - 1) as WizardStep)}
            >
              ← 上一步
            </button>
          ) : (
            <span className="view-muted">预计耗时 3 分钟 · 全部配置本地保存</span>
          )}

          {step === 1 && (
            <button type="button" className="primary-btn" onClick={() => goToStep(2)}>
              开启 3 分钟配置 →
            </button>
          )}
          {step === 2 && (
            <button type="button" className="primary-btn" disabled={busy} onClick={() => void handleRegister()}>
              {busy ? "正在创建…" : needsRegister ? "创建用户，下一步 →" : "下一步 →"}
            </button>
          )}
          {step === 3 && (
            <button
              type="button"
              className="primary-btn"
              disabled={busy || !bs}
              onClick={() => void handleSaveModel()}
            >
              {busy ? "保存中…" : "保存并继续 →"}
            </button>
          )}
          {step === 4 && (
            <button type="button" className="primary-btn" onClick={() => goToStep(5)}>
              {selectedTplIds.length > 0 ? `选好了（${selectedTplIds.length} 个），下一步 →` : "跳过，下一步 →"}
            </button>
          )}
          {step === 5 && (
            <button type="button" className="primary-btn" disabled={busy || !bs} onClick={() => void handleFinish()}>
              {busy ? "正在进入…" : "开启我的 Heron →"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
