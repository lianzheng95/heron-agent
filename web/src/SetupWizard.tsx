import { useEffect, useRef, useState } from "react";
import { applyTemplate, discoverOllamaModels, getTemplates, saveOwner, saveSettings } from "./api";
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

const STEP_LABELS = ["认识 Heron", "创建用户", "接入大脑", "主动任务", "开启工作区"] as const;

/** The Heron companion appears in every scene, with a pose and a line per step. */
const PET_SCENES: Record<WizardStep, { sprite: string; line: string }> = {
  1: { sprite: "/assets/pet/heron-idle.png", line: "你好呀，我是 Heron！接下来 3 分钟，我陪你把一切准备好。" },
  2: { sprite: "/assets/pet/heron-happy.png", line: "先给你建一个专属用户空间，你的对话、任务和记忆都会放在里面。" },
  3: { sprite: "/assets/pet/heron-thinking.png", line: "给我接上一颗大脑吧，云端、本地、演示模式都可以。" },
  4: { sprite: "/assets/pet/heron-thinking.png", line: "有什么想长期盯着的吗？勾上它，我就开始替你守着。" },
  5: { sprite: "/assets/pet/heron-happy.png", line: "都准备好啦！以后我会一直在桌面角落陪着你。" },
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

const PILLARS = [
  {
    icon: "☾",
    title: "全天候常驻",
    desc: "7×24 本地后台静默守护，关闭窗口依然在线监听与调度。",
  },
  {
    icon: "⚡",
    title: "主动替你做事",
    desc: "持续盯盘信息源、按时执行计划，重要产出直接推送到对话。",
  },
  {
    icon: "🧭",
    title: "个人专属智能体",
    desc: "绑定你的本地工作区，沉淀长期个人记忆，全部数据本地私有。",
  },
  {
    icon: "🧬",
    title: "越用越好用",
    desc: "双引擎自进化，持续吸取前沿能力并沉淀你的专属技能与习惯。",
  },
] as const;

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

  const [mode, setMode] = useState<"apikey" | "custom" | "ollama" | "demo">("apikey");
  const [provider, setProvider] = useState("deepseek");
  const [model, setModel] = useState("deepseek-chat");
  const [apiKey, setApiKey] = useState("");

  // Custom OpenAI-compatible provider draft right inside the wizard
  const [customName, setCustomName] = useState("自定义网关");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customModel, setCustomModel] = useState("");
  const [customKey, setCustomKey] = useState("");

  const [ollamaUrl, setOllamaUrl] = useState("http://127.0.0.1:11434");
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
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
    const s = bs.settings;
    setMode(s.demoMode ? "demo" : s.provider === "ollama" ? "ollama" : "apikey");
    if (s.provider && s.provider !== "ollama") setProvider(s.provider);
    if (s.model) setModel(s.model);
    if (s.ollamaBaseUrl) setOllamaUrl(s.ollamaBaseUrl);
    if (s.owner?.name) setOwnerName((prev) => prev || s.owner?.name || "");
    void getTemplates().then(setTemplates).catch(() => undefined);
  }, [bs]);

  const cloudProviders = (bs?.settings.providers ?? []).filter((p) => p.id !== "ollama");
  const currentProviderInfo = cloudProviders.find((p) => p.id === provider) ?? cloudProviders[0];
  const currentProviderModels = currentProviderInfo?.models ?? [];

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

  const handleProbeOllama = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await discoverOllamaModels(ollamaUrl);
      if (!res.reachable) {
        setError(`未检测到运行中的 Ollama 服务（${res.baseUrl}）`);
      } else if (res.models.length === 0) {
        setError("已连接 Ollama，但尚未拉取任何本地模型（请先执行 ollama pull qwen3）");
      } else {
        setOllamaModels(res.models);
        setModel(res.models[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "嗅探失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveModel = async (target: WizardStep = 4) => {
    setBusy(true);
    setError("");
    try {
      if (mode === "demo") {
        await saveSettings({ demoMode: true });
      } else if (mode === "ollama") {
        const chosenModel = model.trim() || ollamaModels[0] || "qwen3:14b";
        await saveSettings({
          provider: "ollama",
          model: chosenModel,
          ollamaBaseUrl: ollamaUrl.trim() || "http://127.0.0.1:11434",
          demoMode: false,
        });
      } else if (mode === "custom") {
        const cleanUrl = customBaseUrl.trim();
        const cleanModel = customModel.trim();
        if (!cleanUrl || !cleanModel) {
          setError("请填写自定义网关的 Base URL 与模型 ID（例如 https://api.example.com/v1 与 gpt-4.1）");
          setBusy(false);
          return;
        }
        const slug = `custom-${(customName.trim() || "gateway")
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "gateway"}`;
        const existing = bs?.settings.customProviders ?? [];
        const nextCustom: CustomProviderConfig = {
          id: slug,
          label: customName.trim() || "自定义网关",
          baseUrl: cleanUrl,
          models: [cleanModel],
        };
        const merged = [...existing.filter((cp) => cp.id !== slug), nextCustom];
        await saveSettings({
          customProviders: merged,
          provider: slug,
          model: cleanModel,
          ...(customKey.trim() ? { apiKey: customKey.trim() } : {}),
          demoMode: false,
        });
      } else {
        const cleanModel = model.trim() || currentProviderModels[0] || "deepseek-chat";
        if (!apiKey.trim() && !currentProviderInfo?.hasKey) {
          setError("请输入所选服务商的 API Key，或切换为「自定义网关 / 本地 Ollama / 离线演示模式」");
          setBusy(false);
          return;
        }
        await saveSettings({
          provider,
          model: cleanModel,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          demoMode: false,
        });
      }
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
    mode === "demo"
      ? "离线演示模式"
      : mode === "ollama"
        ? `本地 Ollama · ${model || ollamaModels[0] || "qwen3:14b"}`
        : mode === "custom"
          ? `${customName || "自定义网关"} · ${customModel}`
          : `${currentProviderInfo?.label ?? provider} · ${model || currentProviderModels[0] || ""}`;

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
                {step === 1 && "用 3 分钟，开启你的全天候个人智能体"}
                {step === 2 && (needsRegister ? "创建你的专属用户空间" : "确认你的用户空间")}
                {step === 3 && "接入你的大模型大脑"}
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

            {needsBootstrap && (
              <div className="wizard-loading">正在初始化你的用户空间…</div>
            )}

            {/* STEP 1: Brand Positioning & 3-minute promise, with the Heron companion */}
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
                    <h3>不是等你提问才醒来的聊天框，而是替你持续盯事、越用越懂你的个人智能体</h3>
                    <p>
                      只需 <strong>3 分钟</strong> 创建用户、接入模型与基础偏好，Heron 就能在你本地电脑上 7×24 运转起来。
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
                <div className="banner">
                  每个用户都拥有独立文件夹 <code>workspace/&lt;用户名&gt;/</code>：对话历史、任务结果、操作记录、任务断点、记忆与模型配置全部保存在里面，可随时在左下角切换或新建用户。
                </div>
              </div>
            )}

            {/* STEP 3: Expanded Providers + Combo Model Input + Custom Gateway */}
            {step === 3 && bs && (
              <div className="auto-form-stack">
                <div className="auto-creator-tabs" style={{ padding: 0 }}>
                  <button
                    type="button"
                    className={`filter-chip ${mode === "apikey" ? "active" : ""}`}
                    onClick={() => setMode("apikey")}
                  >
                    ☁️ 主流云端服务商
                  </button>
                  <button
                    type="button"
                    className={`filter-chip ${mode === "custom" ? "active" : ""}`}
                    onClick={() => setMode("custom")}
                  >
                    🌐 自定义网关 / 厂商
                  </button>
                  <button
                    type="button"
                    className={`filter-chip ${mode === "ollama" ? "active" : ""}`}
                    onClick={() => setMode("ollama")}
                  >
                    💻 本地 Ollama（免 Key）
                  </button>
                  <button
                    type="button"
                    className={`filter-chip ${mode === "demo" ? "active" : ""}`}
                    onClick={() => setMode("demo")}
                  >
                    ✨ 离线演示模式
                  </button>
                </div>

                {mode === "apikey" && (
                  <>
                    <div className="auto-form-grid">
                      <label className="field">
                        <span>模型服务商（共 {cloudProviders.length} 家内置厂商）</span>
                        <select
                          value={provider}
                          onChange={(e) => {
                            const nextProv = e.target.value;
                            setProvider(nextProv);
                            const first =
                              cloudProviders.find((p) => p.id === nextProv)?.models[0] ?? "";
                            if (first) setModel(first);
                          }}
                        >
                          {cloudProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                              {p.hasKey ? "（已配 Key）" : ""}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field">
                        <span>主力模型（支持直接输入任意最新模型 ID）</span>
                        <input
                          list="wizard-provider-models"
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                          placeholder={currentProviderModels[0] || "直接输入模型 ID…"}
                        />
                        <datalist id="wizard-provider-models">
                          {currentProviderModels.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                      </label>
                    </div>

                    {currentProviderModels.length > 0 && (
                      <div className="wizard-model-chips" aria-label="快捷选择推荐模型">
                        <span className="wizard-chip-label">快捷点选：</span>
                        {currentProviderModels.map((m) => (
                          <button
                            key={m}
                            type="button"
                            className={`wizard-model-chip ${model === m ? "active" : ""}`}
                            onClick={() => setModel(m)}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}

                    <label className="field">
                      <span>
                        API Key（仅存储在本机隔离目录，绝不上传第三方）
                      </span>
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          currentProviderInfo?.hasKey
                            ? "已检测到本机已保存 Key；留空将直接沿用"
                            : "sk-..."
                        }
                      />
                    </label>
                  </>
                )}

                {mode === "custom" && (
                  <>
                    <div className="auto-form-grid">
                      <label className="field">
                        <span>服务商名称</span>
                        <input
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          placeholder="例如：OneAPI / 公司网关 / Groq / 火山方舟"
                        />
                      </label>
                      <label className="field">
                        <span>模型 ID（任意名称均可）</span>
                        <input
                          value={customModel}
                          onChange={(e) => setCustomModel(e.target.value)}
                          placeholder="例如：deepseek-v3.2 / ep-xxxx / gpt-5.4"
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>OpenAI 兼容接口地址（Base URL）</span>
                      <input
                        value={customBaseUrl}
                        onChange={(e) => setCustomBaseUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                      />
                    </label>
                    <label className="field">
                      <span>API Key（如本地网关免 Key 可留空）</span>
                      <input
                        type="password"
                        value={customKey}
                        onChange={(e) => setCustomKey(e.target.value)}
                        placeholder="sk-..."
                      />
                    </label>
                  </>
                )}

                {mode === "ollama" && (
                  <>
                    <div className="ws-browser-path-row">
                      <input
                        value={ollamaUrl}
                        onChange={(e) => setOllamaUrl(e.target.value)}
                        placeholder="http://127.0.0.1:11434"
                      />
                      <button
                        type="button"
                        className="secondary-btn small"
                        disabled={busy}
                        onClick={() => void handleProbeOllama()}
                      >
                        嗅探本地模型
                      </button>
                    </div>
                    <label className="field">
                      <span>本地模型名称（可点选嗅探结果或手动输入）</span>
                      <input
                        list="wizard-ollama-models"
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder="例如 qwen3:14b 或 deepseek-r1:14b"
                      />
                      <datalist id="wizard-ollama-models">
                        {(ollamaModels.length > 0
                          ? ollamaModels
                          : ["qwen3:14b", "qwen2.5:14b", "deepseek-r1:14b", "llama3.3:latest"]
                        ).map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </label>
                  </>
                )}

                {mode === "demo" && (
                  <div className="banner">
                    开启演示模式后，无需配置任何 API Key 即可完整体验对话编排、主动任务、工作台交付与自进化面板。后续可随时在「系统设置」切换为真实大模型。
                  </div>
                )}
              </div>
            )}

            {/* STEP 4: Optional Proactive Task Templates */}
            {step === 4 && bs && (
              <div className="auto-form-stack">
                <p className="view-muted">
                  可选：勾选你感兴趣的主动任务模板，Heron 会自动装入「任务」栏并建立对应结果对话（也可以直接跳过，稍后随时配置）：
                </p>
                <div className="auto-template-grid">
                  {templates.slice(0, 6).map((tpl) => {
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

                <div className="banner">
                  提示：新建对话时可随时在对话框上方切换任意本地目录；用户配置、切换用户、自进化与监控台都在左下角的用户菜单里。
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
              {busy ? "保存中…" : "下一步 →"}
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
