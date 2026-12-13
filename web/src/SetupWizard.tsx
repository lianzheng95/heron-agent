import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { applyTemplate, getTemplates, saveApiConnection, saveOwner, saveSettings } from "./api";
import { HeronGlyph } from "./HeronGlyph";
import PetAnimation, { getPetAnimationScene, usePetAnimationManifest } from "./PetAnimation";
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

const STEP_TITLES: Record<WizardStep, string> = {
  1: "先认识一下",
  2: "建一个只属于你的空间",
  3: "把我接上模型",
  4: "先交给我几件事",
  5: "最后确认一下",
};

/**
 * Each step starts with one signature non-looping gesture and then settles into
 * the calm `idle` standby animation so the companion never loops her wake-up wave.
 */
const PET_SCENES: Record<WizardStep, { sceneId: string; sprite: string }> = {
  1: { sceneId: "greeting", sprite: "/assets/pet/heron-happy.png" },
  2: { sceneId: "typing_listen", sprite: "/assets/pet/heron-idle.png" },
  3: { sceneId: "thinking", sprite: "/assets/pet/heron-thinking.png" },
  4: { sceneId: "schedule_wait", sprite: "/assets/pet/heron-thinking.png" },
  5: { sceneId: "celebrate", sprite: "/assets/pet/heron-happy.png" },
};

const STEP_SPEECHES: Record<Exclude<WizardStep, 1>, string> = {
  2: "先给自己起个名字吧，往后你的对话、任务和记忆都收在这里。",
  3: "把模型接口和密钥填给我，我就能开口干活了。密钥只存在你这台电脑上。",
  4: "看看这四个不同领域的活儿，有没有想让我先盯上的？以后随时能改。",
  5: "都准备好了。以后有事喊我，没事我就在旁边安安静静待着。",
};

const INTRO_OPENING = "你好，我是 Heron。正式干活前，先花一分钟认识一下我吧。";
const INTRO_CLOSING = "我就介绍到这儿。花两分钟填一下配置，咱们开始吧。";

/**
 * Step 1 project differentiators:
 * - `angle`: macro dimension
 * - `title`: <= 6 chars short heading shown on the right
 * - `speech`: <= 50 chars natural first-person Chinese spoken on the left first
 * - `summary`: <= 20 chars objective one-line description landed on the right
 */
export const INTRO_ITEMS = [
  {
    angle: "Personal Agent",
    title: "越用越懂你",
    speech: "我是只服务你一个人的助理。相处久了，你的习惯和偏好我都会记牢，越用越顺手，记错了你随时能改。",
    summary: "自带长期记忆与个人档案，可随时查看修改",
  },
  {
    angle: "Always-On Agent",
    title: "全天持续紧盯",
    speech: "不用每次等你想起来才叫我。就算关掉窗口，我也会在后台 24 小时盯着你交代的事，有新动静主动找你。",
    summary: "后台全天常驻监控，定时执行任务与简报",
  },
  {
    angle: "交付与溯源",
    title: "不止于聊天",
    speech: "我不光能陪你聊思路，还能在工作台里直接写文档、算表格、做幻灯片，每条结果从哪来的都能查清楚。",
    summary: "内置办公套件与工作台，产出全程可溯源",
  },
  {
    angle: "自主演进",
    title: "持续自我进化",
    speech: "闲下来我还会自己查资料、在隔离分支里试新办法优化自己，做出靠谱的改进方案再拿给你拍板。",
    summary: "隔离分支探索自进化方案，经确认后合入",
  },
  {
    angle: "安全与隐私",
    title: "数据不出本机",
    speech: "我的服务只在这台电脑后台开启，你的聊天记录、文件、记忆和密钥全锁在本地硬盘里，绝不上传云端。",
    summary: "服务仅在本地运行，数据与密钥零云端上传",
  },
  {
    angle: "模型与生态",
    title: "模型工具自由",
    speech: "我不绑死哪家大模型，你接自己的接口随时都能换；五十多种常用工具插件也能按需开关，全由你定。",
    summary: "支持多模型接口切换，内置五十九款插件",
  },
  {
    angle: "开源项目",
    title: "开源社区共建",
    speech: "我的代码完全开源，底细都摊开给你看。用着有任何意见或建议，随时欢迎来社区提，一起把我打磨得更好。",
    summary: "MIT 协议完全开源，欢迎社区反馈与共建",
  },
] as const;

interface Step1Line {
  text: string;
  label: string;
  /** 0..6 for the 7 project traits; null for opening/closing lines. */
  traitIndex: number | null;
}

const STEP1_LINES: readonly Step1Line[] = [
  { text: INTRO_OPENING, label: "开场招呼", traitIndex: null },
  ...INTRO_ITEMS.map((item, idx) => ({
    text: item.speech,
    label: `${idx + 1}. ${item.title}`,
    traitIndex: idx,
  })),
  { text: INTRO_CLOSING, label: "准备开始", traitIndex: null },
];

function prefersReducedMotionNow(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Borderless companion stage shared by all five steps: a floating speech bubble
 * sits on top (with pointer tail facing Heron), transparent Heron stands below
 * at a fixed coordinate, and each step's gesture plays once before settling into `idle`.
 */
function WizardPetStage({
  step,
  speech,
  speaking = false,
  replayNonce = 0,
  onBubbleClick,
  bubbleFooter,
}: {
  step: WizardStep;
  speech: string;
  speaking?: boolean;
  replayNonce?: number;
  onBubbleClick?: () => void;
  bubbleFooter?: ReactNode;
}) {
  const manifest = usePetAnimationManifest();
  const [settledToIdle, setSettledToIdle] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    setSettledToIdle(false);
    setUnavailable(false);
  }, [step, replayNonce]);

  const stepScene = getPetAnimationScene(manifest, PET_SCENES[step].sceneId);
  const idleScene = getPetAnimationScene(manifest, "idle");
  const activeScene = settledToIdle ? (idleScene ?? stepScene) : stepScene;
  const shouldLoop = settledToIdle && Boolean(idleScene);

  // Warm the standby `idle` poster and clip while the initial gesture plays so
  // handing off from `greeting` -> `idle` never flashes an uncached frame.
  useEffect(() => {
    if (!idleScene) return;
    if (idleScene.poster) {
      const img = new Image();
      img.src = idleScene.poster;
      void img.decode?.().catch(() => undefined);
    }
    if (idleScene.webm) {
      void fetch(idleScene.webm, { cache: "force-cache" }).catch(() => undefined);
    }
  }, [idleScene]);

  return (
    <aside className="wizard-pet-stage" aria-label="Heron 桌宠">
      <div className="wizard-pet-speech-slot">
        <div
          className={`wizard-speech-bubble${onBubbleClick ? " is-clickable" : ""}`}
          onClick={onBubbleClick}
        >
          <p className="wizard-pet-speech" aria-live="polite">
            <span>{speech}</span>
            {speaking && <span className="wizard-speech-caret" aria-hidden="true" />}
          </p>
          {bubbleFooter ? (
            <div
              className="wizard-bubble-footer"
              onClick={(event) => event.stopPropagation()}
            >
              {bubbleFooter}
            </div>
          ) : null}
        </div>
      </div>
      <div className="wizard-pet-anim">
        {activeScene && !unavailable ? (
          <PetAnimation
            key={`${step}-${replayNonce}-${settledToIdle ? "idle" : "gesture"}`}
            scene={activeScene}
            loop={shouldLoop}
            onDone={() => {
              if (!settledToIdle) setSettledToIdle(true);
            }}
            onUnavailable={() => setUnavailable(true)}
          />
        ) : (
          <img className="wizard-pet-fallback" src={PET_SCENES[step].sprite} alt="" draggable={false} />
        )}
      </div>
    </aside>
  );
}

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
  const baseUrl = custom?.baseUrl ?? builtin?.baseUrl ?? "";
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

  // Step 1 user-paced conversation state:
  // - `lineIdx`: active sentence index in STEP1_LINES (0..8)
  // - `maxUnlockedIdx`: furthest sentence index reached (controls scrubber range)
  // - `revealedCount`: monotonically increasing count of right-hand traits (0..7);
  //   flipping backward in speech history NEVER hides already-revealed traits.
  const reducedInitial = prefersReducedMotionNow();
  const [lineIdx, setLineIdx] = useState<number>(() => (reducedInitial ? STEP1_LINES.length - 1 : 0));
  const [maxUnlockedIdx, setMaxUnlockedIdx] = useState<number>(() =>
    reducedInitial ? STEP1_LINES.length - 1 : 0,
  );
  const [revealedCount, setRevealedCount] = useState<number>(() =>
    reducedInitial ? INTRO_ITEMS.length : 0,
  );
  const [typedSpeech, setTypedSpeech] = useState<string>(() =>
    reducedInitial ? INTRO_CLOSING : INTRO_OPENING,
  );
  const [step1Speaking, setStep1Speaking] = useState<boolean>(false);
  const [petReplayNonce, setPetReplayNonce] = useState<number>(0);
  /** Tracks which sentence indices have already finished typing at least once. */
  const spokenLinesRef = useRef<Set<number>>(
    reducedInitial ? new Set(STEP1_LINES.map((_, idx) => idx)) : new Set(),
  );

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

  const completeCurrentLine = useCallback((idx: number) => {
    const entry = STEP1_LINES[idx];
    if (!entry) return;
    spokenLinesRef.current.add(idx);
    setTypedSpeech(entry.text);
    setStep1Speaking(false);
    if (entry.traitIndex !== null) {
      setRevealedCount((prev) => Math.max(prev, entry.traitIndex! + 1));
    }
  }, []);

  // Type out newly visited Step 1 lines; already-visited lines show instantly when reviewing.
  useEffect(() => {
    if (step !== 1) {
      setStep1Speaking(false);
      return;
    }
    const entry = STEP1_LINES[lineIdx];
    if (!entry) return;

    if (prefersReducedMotionNow() || spokenLinesRef.current.has(lineIdx)) {
      completeCurrentLine(lineIdx);
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;
    const chars = Array.from(entry.text);
    const charMs = 16;
    const started = performance.now();

    setStep1Speaking(true);
    setTypedSpeech("");

    const tick = (charCount: number) => {
      if (cancelled) return;
      setTypedSpeech(chars.slice(0, charCount).join(""));
      if (charCount >= chars.length) {
        completeCurrentLine(lineIdx);
        return;
      }
      const nextCount = charCount + 1;
      const delay = Math.max(4, started + nextCount * charMs - performance.now());
      timerId = window.setTimeout(() => tick(nextCount), delay);
    };

    timerId = window.setTimeout(() => tick(1), charMs);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [step, lineIdx, completeCurrentLine]);

  /** Click to finish typing the current sentence, or move to the next sentence. */
  const handleStep1Advance = () => {
    if (step1Speaking) {
      completeCurrentLine(lineIdx);
      return;
    }
    if (lineIdx < STEP1_LINES.length - 1) {
      const next = lineIdx + 1;
      setMaxUnlockedIdx((prev) => Math.max(prev, next));
      setLineIdx(next);
    }
  };

  /** Jump backward or forward along unlocked lines without hiding any right-hand traits. */
  const handleSelectLine = (targetIdx: number) => {
    if (targetIdx < 0 || targetIdx > maxUnlockedIdx) return;
    if (step1Speaking) {
      completeCurrentLine(lineIdx);
    }
    setLineIdx(targetIdx);
  };

  const finishIntroImmediately = (focusTraitIdx: number | null = null) => {
    for (let i = 0; i < STEP1_LINES.length; i += 1) {
      spokenLinesRef.current.add(i);
    }
    const targetLine = focusTraitIdx !== null ? focusTraitIdx + 1 : STEP1_LINES.length - 1;
    setMaxUnlockedIdx(STEP1_LINES.length - 1);
    setRevealedCount(INTRO_ITEMS.length);
    setStep1Speaking(false);
    setLineIdx(targetLine);
    setTypedSpeech(STEP1_LINES[targetLine]!.text);
  };

  const replayIntro = () => {
    spokenLinesRef.current.clear();
    setRevealedCount(0);
    setMaxUnlockedIdx(0);
    setLineIdx(0);
    setTypedSpeech("");
    setPetReplayNonce((n) => n + 1);
  };

  const goToStep = (next: WizardStep) => {
    if (step === 1 && next > 1) {
      // Unlock full review so returning to Step 1 shows all 7 traits intact.
      for (let i = 0; i < STEP1_LINES.length; i += 1) {
        spokenLinesRef.current.add(i);
      }
      setMaxUnlockedIdx(STEP1_LINES.length - 1);
      setRevealedCount(INTRO_ITEMS.length);
      setStep1Speaking(false);
    }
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
        setError("请填写主力模型 ID（例如 deepseek-flash）");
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

      // Match built-in providers when the Base URL points to their official API host
      // so registering e.g. DeepSeek unlocks all models of that provider instead of
      // locking the user into a single-model custom wrapper.
      const extractHost = (rawUrl: string) => {
        try {
          return new URL(rawUrl).hostname.toLowerCase();
        } catch {
          return "";
        }
      };
      const inputHost = extractHost(cleanBase);
      const builtinProviders = (bs?.settings.providers ?? []).filter((p) => !p.isCustom && !p.keyless);
      const matchedBuiltin = builtinProviders.find((p) => {
        const pHost = p.baseUrl ? extractHost(p.baseUrl) : "";
        if (pHost && inputHost && pHost === inputHost) return true;
        if (!pHost && inputHost === "api.openai.com" && p.id === "openai") return true;
        if (!pHost && inputHost === "api.anthropic.com" && p.id === "anthropic") return true;
        if (!pHost && inputHost === "generativelanguage.googleapis.com" && p.id === "google") return true;
        if (!pHost && inputHost === "api.x.ai" && p.id === "xai") return true;
        if (!pHost && inputHost === "api.mistral.ai" && p.id === "mistral") return true;
        if (!pHost && inputHost === "api.groq.com" && p.id === "groq") return true;
        return false;
      });

      if (matchedBuiltin) {
        const validBuiltinModel = matchedBuiltin.models.includes(cleanModel)
          ? cleanModel
          : matchedBuiltin.models[0] || "deepseek-flash";
        await saveApiConnection({
          name: matchedBuiltin.label,
          provider: matchedBuiltin.id,
          model: validBuiltinModel,
          apiKey: cleanKey,
          makeActive: true,
        });
        await saveSettings({
          provider: matchedBuiltin.id,
          model: validBuiltinModel,
          demoMode: false,
        });
        goToStep(target);
        return;
      }

      // Third-party / self-hosted OpenAI-compatible gateways are registered as custom providers
      // and simultaneously recorded in apiConnections.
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
        models: Array.from(new Set([...(existing?.models ?? []), cleanModel])),
      };
      const merged = [...(bs?.settings.customProviders ?? []).filter((cp) => cp.id !== id), nextCustom];
      await saveSettings({
        customProviders: merged,
        provider: id,
        model: cleanModel,
        apiKey: cleanKey,
        demoMode: false,
      });
      await saveApiConnection({
        name: label,
        provider: id,
        model: cleanModel,
        apiKey: cleanKey,
        makeActive: true,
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

  const activeSpeech = step === 1 ? typedSpeech : STEP_SPEECHES[step];
  const allTraitsSeen = revealedCount >= INTRO_ITEMS.length;
  const activeTraitIdx = step === 1 ? STEP1_LINES[lineIdx]?.traitIndex ?? null : null;
  const atLastLine = lineIdx >= STEP1_LINES.length - 1 && !step1Speaking;

  const step1BubbleFooter =
    step === 1 ? (
      <div className="wizard-speech-controls">
        <button
          type="button"
          className="wizard-speech-nav-btn"
          disabled={lineIdx <= 0}
          aria-label="上一句"
          title="向前翻看上一句"
          onClick={() => handleSelectLine(lineIdx - 1)}
        >
          ‹
        </button>

        <div className="wizard-speech-progress" role="group" aria-label="介绍台词进度">
          {STEP1_LINES.map((entry, idx) => {
            const unlocked = idx <= maxUnlockedIdx;
            const current = idx === lineIdx;
            return (
              <button
                key={entry.label}
                type="button"
                disabled={!unlocked}
                className={`wizard-speech-seg${current ? " is-current" : unlocked ? " is-unlocked" : ""}`}
                aria-label={`第 ${idx + 1} 句：${entry.label}`}
                aria-current={current ? "true" : undefined}
                title={unlocked ? entry.label : "点击「下一句」继续阅读"}
                onClick={() => handleSelectLine(idx)}
              />
            );
          })}
        </div>

        {!atLastLine ? (
          <button
            type="button"
            className="wizard-speech-next-btn"
            onClick={handleStep1Advance}
          >
            下一句 →
          </button>
        ) : (
          <span className="wizard-speech-done-tag">
            {lineIdx + 1}/{STEP1_LINES.length}
          </span>
        )}
      </div>
    ) : undefined;

  return (
    <div className="modal-backdrop wizard-backdrop" role="presentation">
      <div className="modal setup-wizard-modal" role="dialog" aria-modal="true" aria-label="欢迎使用 Heron">
        <div className="modal-head wizard-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div className="brand-glyph">
              <HeronGlyph />
            </div>
            <div>
              <div className="modal-kicker">第 {step} 步 / 共 5 步</div>
              <h2>欢迎使用 Heron</h2>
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

        {/* Clean 5-step progress bar */}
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
            {needsBootstrap && <div className="wizard-loading">正在初始化你的用户空间…</div>}

            <div className="wizard-split">
              <WizardPetStage
                step={step}
                speech={activeSpeech}
                speaking={step === 1 && step1Speaking}
                replayNonce={petReplayNonce}
                onBubbleClick={step === 1 && !atLastLine ? handleStep1Advance : undefined}
                bubbleFooter={step1BubbleFooter}
              />

              <div className="wizard-step-pane">
                <div className="wizard-step-head">
                  <h3>{STEP_TITLES[step]}</h3>
                  {step === 1 && (
                    <button
                      type="button"
                      className="wizard-intro-action"
                      onClick={() => (allTraitsSeen ? replayIntro() : finishIntroImmediately())}
                    >
                      {allTraitsSeen ? "重新播放" : "显示全部"}
                    </button>
                  )}
                </div>

                {/* STEP 1: each trait lands on the right as Heron speaks; backward review never removes revealed traits. */}
                {step === 1 && (
                  <div className="wizard-intro">
                    {revealedCount === 0 && (
                      <p className="wizard-intro-placeholder">
                        点击左侧对话框或「下一句」，听 Heron 逐条介绍自己的特点。
                      </p>
                    )}
                    <div className="wizard-intro-list">
                      {INTRO_ITEMS.slice(0, revealedCount).map((row, index) => {
                        const active = activeTraitIdx === index;
                        return (
                          <button
                            key={row.title}
                            type="button"
                            className={`wizard-intro-row ${active ? "is-active" : ""}`}
                            onClick={() => {
                              const targetLine = index + 1;
                              if (targetLine <= maxUnlockedIdx) {
                                handleSelectLine(targetLine);
                              } else {
                                finishIntroImmediately(index);
                              }
                            }}
                          >
                            <span className="wizard-intro-index" aria-hidden>
                              {String(index + 1).padStart(2, "0")}
                            </span>
                            <span className="wizard-intro-copy">
                              <span className="wizard-intro-title-line">
                                <strong>{row.title}</strong>
                                <span className="wizard-intro-angle">{row.angle}</span>
                              </span>
                              <span className="wizard-intro-summary">{row.summary}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* STEP 2: Register the user space */}
                {step === 2 && (
                  <div className="auto-form-stack">
                    {needsRegister ? (
                      <label className="field">
                        <span>用户名</span>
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
                      <span>怎么称呼你？（可选）</span>
                      <input
                        value={ownerName}
                        onChange={(e) => setOwnerName(e.target.value)}
                        placeholder="例如：Alex / 产品架构师"
                      />
                    </label>
                    <p className="wizard-hint">
                      你的对话、任务、记忆和模型配置都放在这台电脑的 workspace/&lt;用户名&gt;/ 里，左下角可以随时切换用户。
                    </p>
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
                          placeholder="例如 deepseek-flash / gpt-5.4 / qwen3-max"
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>Base URL</span>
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
                            ? "已在本机保存密钥；不修改可留空"
                            : "sk-…（只保存在本机，不会上传）"
                        }
                      />
                    </label>
                    <p className="wizard-hint">
                      都填你自己的，密钥只存在本机；写错了之后可以在「用户配置」里改。
                    </p>
                  </div>
                )}

                {/* STEP 4: Four cross-domain starter task templates */}
                {step === 4 && bs && (
                  <div className="auto-form-stack">
                    <p className="view-muted">涵盖前沿动态、电商盯货、换汇理财与出行比价，勾上就能开跑。</p>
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
                      更多模板可随时在「任务中心 → 新建任务」里添加，也可以直接在对话里口述创建任务。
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

                    <p className="wizard-hint">
                      以后想改工作区、模型或用户，都在左下角的用户菜单里。
                    </p>
                  </div>
                )}
              </div>
            </div>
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
            <span className="view-muted">所有配置只保存在本机</span>
          )}

          {step === 1 && (
            <button type="button" className="primary-btn" onClick={() => goToStep(2)}>
              知道了，开始 →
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
