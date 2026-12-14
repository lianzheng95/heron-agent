import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chatWithPet, getAuthProfiles, getPetState, setCurrentUser } from "./api";
import { notifyPetChatSentiment, subscribePetChatSignals } from "./pet-chat-signals";
import PetAnimation, {
  getPetAnimationScene,
  isVideoPetAnimationScene,
  orderedPetAnimationScenes,
  petSceneCategoryId,
  shortPetSceneLabel,
  usePetAnimationManifest,
  type PetAnimationManifest,
  type PetAnimationScene,
} from "./PetAnimation";
import { PetAvatarStudio } from "./PetAvatarStudio";
import type { PetAction, PetState } from "./types";

interface PetChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  error?: boolean;
}

/**
 * Distinct mouse-interaction reactions layered over the 7 situational base actions.
 * Both default Heron sprites and custom uploaded images share the exact same wrapper.
 */
type InteractionReaction =
  | "hover-peek"
  | "click-jelly"
  | "click-star-hop"
  | "click-shy-wiggle"
  | "dblclick-flip"
  | "dragging"
  | "land-squash";

const CLICK_REACTIONS: Array<{ kind: InteractionReaction; particles: string[] }> = [
  { kind: "click-jelly", particles: ["♥", "♡", "♥"] },
  { kind: "click-star-hop", particles: ["✦", "★", "✨"] },
  { kind: "click-shy-wiggle", particles: ["♪", "✿", "♪"] },
];

/**
 * Server `PetAction` → generated animation scene id (manifest.scenes keys).
 * Scenes whose assets are not generated yet resolve to `null` and fall back to
 * the static sprite + CSS action, so the renderer never depends on a fixed count.
 * The 50-scene expansion maps each new agent action onto its same-named scene.
 */
const PET_ACTION_SCENE: Record<PetAction, string> = {
  idle: "idle",
  greeting: "greeting",
  working: "working",
  coding: "working",
  writing: "working",
  celebrate: "celebrate",
  care: "rest",
  observing: "thinking",
  sleeping: "rest",
  booking: "booking",
  thinking: "thinking",
  replying: "replying",
  search: "search",
  write_doc: "write_doc",
  code: "code",
  read_mail: "read_mail",
  monitor: "monitor",
  schedule_wait: "schedule_wait",
  task_failed: "task_failed",
  need_approval: "need_approval",
  retry: "retry",
  memory: "memory",
  evolve: "evolve",
  multitask: "multitask",
  night_watch: "night_watch",
};

/**
 * Agent actions whose scene should fall back to the `working` loop when its own
 * scene has not been generated yet (everything else falls back to `idle`). This
 * keeps the pet in a plausible state while the manifest keeps growing.
 */
const WORKING_FALLBACK_ACTIONS: ReadonlySet<PetAction> = new Set<PetAction>([
  "working",
  "coding",
  "writing",
  "search",
  "write_doc",
  "code",
  "read_mail",
  "monitor",
  "schedule_wait",
  "retry",
  "memory",
  "evolve",
  "multitask",
  "night_watch",
]);

/** Scene id for a server action: mapped scene → same-named scene → working/idle fallback. */
function resolveActionSceneId(manifest: PetAnimationManifest, action: PetAction): string {
  const mapped = PET_ACTION_SCENE[action];
  if (getPetAnimationScene(manifest, mapped)) return mapped;
  if (getPetAnimationScene(manifest, action)) return action;
  const preferredFallback = WORKING_FALLBACK_ACTIONS.has(action) ? "working" : "idle";
  if (getPetAnimationScene(manifest, preferredFallback)) return preferredFallback;
  return "idle";
}

/** One of the one-shot client-interaction scenes played over the base action. */
type PetShotSceneId =
  | "click"
  | "dblclick"
  | "context_menu"
  | "praise"
  | "scold"
  | "user_away"
  | "user_back"
  | "long_sit";

/** One-shot interaction scene queued by click / drag-release, cleared when it finishes. */
interface PetShotScene {
  id: string;
  key: number;
  fromFrame?: number;
  toFrame?: number;
}

/** Where the currently rendered animation came from (drives the onDone behaviour). */
type PetAnimationSource =
  | "shot"
  | "drag-loop"
  | "chat"
  | "preview"
  | "typing"
  | "hover"
  | "startup"
  | "leisure"
  | "base"
  | "base-fallback";

interface ActivePetAnimation {
  source: PetAnimationSource;
  scene: PetAnimationScene;
  loop: boolean;
  fromFrame?: number;
  toFrame?: number;
  oneShot: boolean;
  key: string;
}

/**
 * Manual scene preview shown in the companion drawer. `auto` follows the
 * environment-driven action (30s polling + SSE); any manifest scene id pins that
 * animation for review without touching the polling state.
 */
const PET_SCENE_STORAGE_KEY = "heron.pet.sceneMode";
/** Legacy CSS-preview values (pre-manifest `coding` / `writing` chips). */
const LEGACY_SCENE_STORAGE_MAP: Record<string, string> = { coding: "working", writing: "working" };
const PET_CHAT_REPLY_HOLD_MIN_MS = 2_500;

// ---------------------------------------------------------------- interactions
/** 连续活跃多久后提醒久坐（毫秒，可调）。 */
const LONG_SIT_THRESHOLD_MS = 90 * 60 * 1000;
/** 超过这个空闲时长就重置「连续活跃」计时（毫秒）。 */
const LONG_SIT_IDLE_RESET_MS = 5 * 60 * 1000;
/** 连续活跃计时器的检查粒度（毫秒）。 */
const LONG_SIT_CHECK_INTERVAL_MS = 30 * 1000;

// ------------------------------------------------------------- idle rotation
/** 闲时轮播的随机间隔下限（毫秒）。 */
const LEISURE_ROTATION_MIN_MS = 60 * 1000;
/** 闲时轮播的随机间隔上限（毫秒）。 */
const LEISURE_ROTATION_MAX_MS = 120 * 1000;
/** 最近播放过的闲时场景记忆数量：避免短时间内重复同一段动画。 */
const LEISURE_RECENT_MEMORY = 2;
/** 闲时轮播的时段偏好：场景未生成时自动退回任意 leisure 场景。 */
const LEISURE_PREFERRED_BY_HOUR: ReadonlyArray<{ from: number; to: number; sceneIds: readonly string[] }> = [
  { from: 5, to: 11, sceneIds: ["wake_stretch"] }, // 早晨：醒来伸懒腰
  { from: 11, to: 17, sceneIds: ["coffee"] }, // 下午：喝茶
  { from: 17, to: 22, sceneIds: ["window_gaze"] }, // 傍晚：望窗外
  { from: 22, to: 24, sceneIds: ["diary", "star_gaze"] }, // 夜间：写日记 / 看星星
  { from: 0, to: 5, sceneIds: ["diary", "star_gaze"] },
];

/** 当前时段偏好的闲时场景 id（跨午夜时段也能命中）。 */
function preferredLeisureSceneIds(hour: number): string[] {
  for (const slot of LEISURE_PREFERRED_BY_HOUR) {
    const inRange = slot.from <= slot.to ? hour >= slot.from && hour < slot.to : hour >= slot.from || hour < slot.to;
    if (inRange) return [...slot.sceneIds];
  }
  return [];
}

/** Manifest 中 `leisure` 分类的所有已就绪场景（数据驱动，不假设数量）。 */
function leisurePetScenes(manifest: PetAnimationManifest | null): PetAnimationScene[] {
  if (!manifest) return [];
  return orderedPetAnimationScenes(manifest).filter(
    (scene) => petSceneCategoryId(manifest, scene) === "leisure",
  );
}

/**
 * 挑一个闲时场景：优先当前时段偏好 + 最近没播过；偏好场景还没生成时退回
 * 任意未重复的 leisure 场景，全都刚播过就允许随机重复。
 */
function pickLeisureScene(
  manifest: PetAnimationManifest | null,
  recentSceneIds: readonly string[],
): PetAnimationScene | null {
  const leisureScenes = leisurePetScenes(manifest);
  if (leisureScenes.length === 0) return null;
  const fresh = leisureScenes.filter((scene) => !recentSceneIds.includes(scene.id));
  const pool = fresh.length > 0 ? fresh : leisureScenes;
  const preferred = new Set(preferredLeisureSceneIds(new Date().getHours()));
  const preferredPool = pool.filter((scene) => preferred.has(scene.id));
  const candidates = preferredPool.length > 0 ? preferredPool : pool;
  return candidates[Math.floor(Math.random() * candidates.length)] ?? null;
}

function readStoredSceneMode(): string {
  try {
    const raw = window.localStorage.getItem(PET_SCENE_STORAGE_KEY);
    if (!raw || raw === "auto") return "auto";
    return LEGACY_SCENE_STORAGE_MAP[raw] ?? raw;
  } catch {
    // localStorage can be unavailable (privacy mode / file origin) — fall back to auto.
  }
  return "auto";
}

/** First looping scene suggested by `fallbackAction`, else idle; keeps one-shots from freezing the pet. */
function resolveFallbackSceneId(manifest: PetAnimationManifest, scene: PetAnimationScene): string | null {
  for (const action of scene.fallbackAction ?? []) {
    const candidate =
      getPetAnimationScene(manifest, (PET_ACTION_SCENE as Record<string, string>)[action] ?? action) ??
      getPetAnimationScene(manifest, action);
    if (candidate && candidate.id !== scene.id && candidate.loop) return candidate.id;
  }
  return getPetAnimationScene(manifest, "idle")?.id ?? null;
}

/** Frames 2-5 of the drag scene loop while the pointer moves (data-driven for shorter scenes). */
function dragLoopWindow(scene: PetAnimationScene): { fromFrame: number; toFrame: number } {
  const last = scene.frames.length - 1;
  if (last < 2) return { fromFrame: 0, toFrame: Math.max(0, last) };
  return { fromFrame: 1, toFrame: Math.min(4, Math.max(1, last - 1)) };
}

/**
 * The two 1s scene loops are pure CSS/SVG layered around the existing sprite
 * PNGs. `pet-scene-*` props with z-index 0 render behind the sprite image
 * (z-index 2) while props with z-index 3/4 render in front of it, so the same
 * wrapper can later host a 1s video/APNG asset without touching the layout
 * (no image-generation API is configured today, so everything stays offline).
 */
function CodingScene() {
  return (
    <div className="pet-scene pet-scene-coding" aria-hidden="true">
      <span className="pet-scene-glow pet-scene-glow-coding" />
      <div className="pet-scene-monitor">
        <svg viewBox="0 0 118 96" role="presentation" focusable="false">
          <defs>
            <linearGradient id="pet-scene-screen-fill" x1="0" y1="0" x2="0.6" y2="1">
              <stop offset="0%" stopColor="#16425f" />
              <stop offset="100%" stopColor="#061c2c" />
            </linearGradient>
            <linearGradient id="pet-scene-bezel-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fbfeff" />
              <stop offset="100%" stopColor="#d9eaf6" />
            </linearGradient>
          </defs>
          <rect
            className="pet-scene-monitor-bezel"
            x="3"
            y="3"
            width="112"
            height="74"
            rx="10"
            fill="url(#pet-scene-bezel-fill)"
            stroke="#8fb4cd"
            strokeWidth="2.4"
          />
          <rect
            className="pet-scene-monitor-screen"
            x="10"
            y="9"
            width="98"
            height="58"
            rx="5"
            fill="url(#pet-scene-screen-fill)"
            stroke="#a9cbe0"
            strokeWidth="1.4"
          />
          <path className="pet-scene-monitor-glare" d="M15 12 L46 12 L22 64 L15 64 Z" fill="#e0f2fe" opacity="0.09" />
          <g className="pet-scene-code">
            {[
              { x: 16, y: 16, w: 46 },
              { x: 24, y: 23, w: 58 },
              { x: 24, y: 30, w: 34 },
              { x: 16, y: 37, w: 52 },
              { x: 24, y: 44, w: 62 },
              { x: 16, y: 51, w: 40 },
            ].map((line, index) => (
              <rect
                key={line.y}
                className="pet-scene-code-line"
                x={line.x}
                y={line.y}
                width={line.w}
                height={3.4}
                rx={1.7}
                fill={index % 3 === 0 ? "#7dd3fc" : index % 3 === 1 ? "#c7e6fa" : "#fcd9a3"}
                style={{ animationDelay: `${-(index * 0.14)}s` }}
              />
            ))}
          </g>
          <rect className="pet-scene-code-cursor" x="88" y="44" width="6" height="3.6" rx="1" fill="#7dd3fc" />
          <circle className="pet-scene-monitor-led" cx="59" cy="70.5" r="1.9" fill="#38bdf8" />
          <g className="pet-scene-monitor-stand">
            <path d="M54 77 L54 87 L64 87 L64 77 Z" fill="#dceaf5" stroke="#8fb4cd" strokeWidth="1.8" />
            <rect x="44" y="87" width="30" height="5" rx="2.5" fill="#e9f4fb" stroke="#8fb4cd" strokeWidth="1.8" />
          </g>
        </svg>
      </div>
      <div className="pet-scene-desk">
        <svg viewBox="0 0 336 46" role="presentation" focusable="false">
          <path
            className="pet-scene-desk-top"
            d="M6 8 H330 L324 22 H12 Z"
            fill="#f6fcff"
            stroke="#8fb4cd"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path
            className="pet-scene-desk-front"
            d="M12 22 H324 V42 H12 Z"
            fill="#e4f2fb"
            stroke="#8fb4cd"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path d="M12 32 H324" stroke="#c3dcec" strokeWidth="1.6" />
          <rect x="150" y="34.6" width="40" height="4.6" rx="2.3" fill="#c3dcec" />
          <path
            className="pet-scene-desk-highlight"
            d="M22 11 H318"
            stroke="#ffffff"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity="0.85"
          />
        </svg>
      </div>
      <div className="pet-scene-keyboard">
        <svg viewBox="0 0 108 36" role="presentation" focusable="false">
          <ellipse cx="54" cy="33" rx="46" ry="2.8" fill="#0f172a" opacity="0.16" />
          <rect x="4" y="4" width="100" height="27" rx="7" fill="#f8fdff" stroke="#8fb4cd" strokeWidth="2.2" />
          {Array.from({ length: 21 }, (_, index) => {
            const row = Math.floor(index / 7);
            const col = index % 7;
            return (
              <rect
                key={index}
                className="pet-scene-key"
                x={12 + col * 12.8}
                y={8.5 + row * 6.4}
                width={9.8}
                height={4.4}
                rx={1.5}
                fill={index === 10 ? "#9fd8f3" : "#d3e7f4"}
                stroke="#b6d3e5"
                strokeWidth="0.7"
                style={{ animationDelay: `${-(col * 0.045 + row * 0.11)}s` }}
              />
            );
          })}
        </svg>
      </div>
      <div className="pet-scene-mug">
        <svg viewBox="0 0 30 34" role="presentation" focusable="false">
          <path
            className="pet-scene-mug-steam pet-scene-mug-steam-a"
            d="M12 5 C9 8 15 10 12 14"
            fill="none"
            stroke="#bae6fd"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            className="pet-scene-mug-steam pet-scene-mug-steam-b"
            d="M19 4 C16 7 22 9 19 13"
            fill="none"
            stroke="#bae6fd"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M5 17 H22 V28 Q22 32 18 32 H9 Q5 32 5 28 Z"
            fill="#f3fbff"
            stroke="#8fb4cd"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M22 20 Q28 20 28 24 Q28 28 22 28" fill="none" stroke="#8fb4cd" strokeWidth="2" strokeLinecap="round" />
          <path d="M7 19 H20" stroke="#bae6fd" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}

function WritingScene() {
  return (
    <div className="pet-scene pet-scene-writing" aria-hidden="true">
      <span className="pet-scene-glow pet-scene-glow-writing" />
      <div className="pet-scene-paper">
        <svg viewBox="0 0 132 78" role="presentation" focusable="false">
          <path
            className="pet-scene-paper-sheet"
            d="M10 6 H100 L124 30 V70 H10 Z"
            fill="#fffdf7"
            stroke="#b9cfe0"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path d="M100 6 V30 H124" fill="#f1f8fc" stroke="#b9cfe0" strokeWidth="2" strokeLinejoin="round" />
          <g className="pet-scene-ink">
            <rect
              className="pet-scene-ink-line pet-scene-ink-title"
              x="22"
              y="15"
              width="58"
              height="4.2"
              rx="2.1"
              fill="#3f6f93"
            />
            {[0, 1, 2, 3].map((index) => (
              <rect
                key={index}
                className="pet-scene-ink-line"
                x="22"
                y={28 + index * 9}
                width={index % 2 === 0 ? 74 : 58}
                height="3.2"
                rx="1.6"
                fill="#6f97b3"
                style={{ animationDelay: `${-(index * 0.22 + 0.1)}s` }}
              />
            ))}
          </g>
        </svg>
      </div>
      <div className="pet-scene-pen">
        <svg viewBox="0 0 64 64" role="presentation" focusable="false">
          {/* A heron-feather quill: white/blue vane, gold nib — matches the chibi palette. */}
          <g transform="rotate(41 32 32)">
            <path
              className="pet-scene-pen-body"
              d="M32 3 C38 10 40 22 37 34 C35 41 32 46 32 46 C32 46 29 41 27 34 C24 22 26 10 32 3 Z"
              fill="#eef8fe"
              stroke="#7ea6c1"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            <path d="M32 7 V44" stroke="#9dbdd4" strokeWidth="1.5" strokeLinecap="round" />
            <path
              d="M32 14 L27 20 M32 22 L26 29 M32 30 L27 37 M32 14 L37 20 M32 22 L38 29 M32 30 L37 37"
              stroke="#b7d3e4"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
            <path
              className="pet-scene-pen-nib"
              d="M27 44 L32 58 L37 44 Z"
              fill="#f5c76a"
              stroke="#c08c2f"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </g>
          <circle className="pet-scene-ink-dot" cx="15" cy="52" r="2.2" fill="#2f6f9f" />
        </svg>
      </div>
    </div>
  );
}

export default function PetApp() {
  const [pet, setPet] = useState<PetState | null>(null);
  const [action, setAction] = useState<PetAction>("greeting");
  const [moodLabel, setMoodLabel] = useState("上线陪伴中");
  const [bubble, setBubble] = useState("你好呀～点我聊天，右键可以隐藏我 ✨");
  const [showBubble, setShowBubble] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [fallbackMenu, setFallbackMenu] = useState(false);
  const [chatHistory, setChatHistory] = useState<PetChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);

  const [hovered, setHovered] = useState(false);
  const [reaction, setReaction] = useState<{ kind: InteractionReaction; key: number; particles: string[] } | null>(null);
  const [sceneMode, setSceneMode] = useState<string>(readStoredSceneMode);
  /** Generated frame-animation manifest; `null` keeps the legacy static-sprite behaviour. */
  const manifest = usePetAnimationManifest();
  /** One-shot mouse interaction (click / double-click / drag landing) played over the base action. */
  const [shotScene, setShotScene] = useState<PetShotScene | null>(null);
  /**
   * Opening performance: the first time the pet window appears it wakes up and
   * waves (`greeting`) before falling back to whatever the environment reports.
   * Any mouse interaction / chat dismisses it early.
   */
  const [startupGreeting, setStartupGreeting] = useState(true);
  /** While the pointer drags the pet, loop the drag scene's airborne frames. */
  const [dragLooping, setDragLooping] = useState(false);
  /** Local echo of the server chat moment so the pet reacts before the next poll. */
  const [chatMoment, setChatMoment] = useState<{ scene: "thinking" | "replying"; key: number } | null>(null);
  /** Bumped by the preview "重播" button to restart a one-shot scene. */
  const [replayKey, setReplayKey] = useState(0);
  /** Scene shown after a base one-shot (greeting / booking) finishes; reset on action change. */
  const [fallbackSceneId, setFallbackSceneId] = useState<string | null>(null);
  /** Active animation whose frames failed to load → static sprite takes over again. */
  const [failedAnimationKey, setFailedAnimationKey] = useState<string | null>(null);
  /** 输入框获得焦点（或在输入中）时循环 `typing_listen`，失焦即恢复。 */
  const [typingActive, setTypingActive] = useState(false);
  /** 闲时轮播中的一次性 leisure 场景；播完/被交互打断后回到底层 idle。 */
  const [leisureShot, setLeisureShot] = useState<{ id: string; key: number } | null>(null);

  const dragRef = useRef<{ active: boolean; moved: boolean; lastX: number; lastY: number }>({
    active: false,
    moved: false,
    lastX: 0,
    lastY: 0,
  });
  const bubbleTimerRef = useRef<number | null>(null);
  const actionResetTimerRef = useRef<number | null>(null);
  const reactionTimerRef = useRef<number | null>(null);
  const singleClickTimerRef = useRef<number | null>(null);
  const shotSceneTimerRef = useRef<number | null>(null);
  const chatMomentTimerRef = useRef<number | null>(null);
  /** 闲时场景 onDone 未触发时的兜底清理计时器。 */
  const leisureSafetyTimerRef = useRef<number | null>(null);
  /** 最近播放过的闲时场景 id（避免短时间重复）。 */
  const recentLeisureIdsRef = useRef<string[]>([]);
  /** 连续活跃计时：本次活跃起点 / 最近一次用户输入时间 / 是否已提醒过久坐。 */
  const activeSinceRef = useRef(Date.now());
  const lastActivityAtRef = useRef(Date.now());
  const longSitNotifiedRef = useRef(false);
  const lastReactionIdx = useRef(-1);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const playReaction = useCallback((kind: InteractionReaction, particles: string[] = [], durationMs = 720) => {
    // A user gesture always wins over the opening performance.
    setStartupGreeting(false);
    if (reactionTimerRef.current) window.clearTimeout(reactionTimerRef.current);
    setReaction({ kind, key: Date.now(), particles });
    if (durationMs > 0) {
      reactionTimerRef.current = window.setTimeout(() => setReaction(null), durationMs);
    }
  }, []);

  const flashBubble = useCallback((text: string, nextAction?: PetAction, nextMood?: string, holdMs = 8500) => {
    setBubble(text);
    setShowBubble(true);
    if (nextAction) setAction(nextAction);
    if (nextMood) setMoodLabel(nextMood);
    if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = window.setTimeout(() => setShowBubble(false), holdMs);
  }, []);

  /**
   * Plays a one-shot interaction scene (only when its assets exist, otherwise the
   * CSS reactions stay). `fallbacks` are tried in order while later scenes in the
   * 50-scene manifest are still being generated, e.g. dblclick → click.
   */
  const playFrameScene = useCallback(
    (sceneId: PetShotSceneId | string, options?: { fromFrame?: number; toFrame?: number; fallbacks?: readonly string[] }) => {
      let scene = getPetAnimationScene(manifest, sceneId);
      for (const fallbackId of options?.fallbacks ?? []) {
        if (scene) break;
        scene = getPetAnimationScene(manifest, fallbackId);
      }
      if (!scene) return;
      if (shotSceneTimerRef.current) window.clearTimeout(shotSceneTimerRef.current);
      setShotScene({ id: scene.id, key: Date.now(), fromFrame: options?.fromFrame, toFrame: options?.toFrame });
      // Safety net: a one-shot whose onDone never fires must not pin the interaction slot.
      const lifetimeMs = Math.max(1_200, scene.totalMs || 0) + 1_500;
      shotSceneTimerRef.current = window.setTimeout(() => {
        shotSceneTimerRef.current = null;
        setShotScene(null);
      }, lifetimeMs);
    },
    [manifest],
  );

  const clearShotScene = useCallback(() => {
    if (shotSceneTimerRef.current) {
      window.clearTimeout(shotSceneTimerRef.current);
      shotSceneTimerRef.current = null;
    }
    setShotScene(null);
  }, []);

  const clearLeisureShot = useCallback(() => {
    if (leisureSafetyTimerRef.current !== null) {
      window.clearTimeout(leisureSafetyTimerRef.current);
      leisureSafetyTimerRef.current = null;
    }
    setLeisureShot(null);
  }, []);

  /** Shows a transient chat scene (thinking while sending, replying after the answer). */
  const showChatMoment = useCallback((scene: "thinking" | "replying", holdMs: number) => {
    if (chatMomentTimerRef.current) {
      window.clearTimeout(chatMomentTimerRef.current);
      chatMomentTimerRef.current = null;
    }
    setChatMoment({ scene, key: Date.now() });
    if (holdMs > 0) {
      chatMomentTimerRef.current = window.setTimeout(() => {
        chatMomentTimerRef.current = null;
        setChatMoment(null);
      }, holdMs);
    }
  }, []);

  const clearChatMoment = useCallback(() => {
    if (chatMomentTimerRef.current) {
      window.clearTimeout(chatMomentTimerRef.current);
      chatMomentTimerRef.current = null;
    }
    setChatMoment(null);
  }, []);

  const refreshPet = useCallback(
    async (announce = false) => {
      try {
        const profiles = await getAuthProfiles();
        const active = profiles.current || profiles.primary;
        if (active) setCurrentUser(active);
        if (profiles.needsRegistration) {
          setMoodLabel("等待首次配置");
          setBubble("欢迎来到 Heron！请先在主窗口完成首次用户注册与模型配置～");
          setShowBubble(true);
          return;
        }
        const state = await getPetState();
        setPet(state);
        setAction(state.action);
        setMoodLabel(state.moodLabel);
        if (announce) flashBubble(state.bubbleText, state.action, state.moodLabel, 9000);
      } catch {
        // backend still waking up
      }
    },
    [flashBubble],
  );

  // Subscribe to native right-click menu commands from Electron main process
  useEffect(() => {
    const off = window.heronDesktop?.onPetCommand?.((command) => {
      if (command === "open-chat") {
        setStudioOpen(false);
        setPanelOpen(true);
      } else if (command === "open-studio") {
        setStudioOpen(true);
        setPanelOpen(true);
      } else if (command === "show-greeting") {
        // Re-shown from the tray / topbar button: replay the opening performance.
        setStartupGreeting(true);
      }
    });
    return () => off?.();
  }, []);

  useEffect(() => {
    document.documentElement.dataset.mode = "pet";
    window.heronDesktop?.setPetIgnoreMouse?.(true);
    void refreshPet(true);

    const poll = window.setInterval(() => void refreshPet(false), 30_000);

    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/stream");
      es.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as { type?: string; data?: Record<string, unknown> };
          if (parsed.type === "pet_updated") {
            void refreshPet(true);
          } else if (parsed.type === "activity_updated") {
            if (!parsed.data?.coalesced) {
              const title = String(parsed.data?.title || "一条新的工作足迹");
              const source = String(parsed.data?.source || "工作区");
              playReaction("click-star-hop", ["⚡", "✦"], 700);
              flashBubble(`捕捉到 [${source}]：${title}，已记进你的本地足迹！`, "observing", "记录新足迹", 9500);
            }
            void refreshPet(false);
          } else if (parsed.type === "task_updated") {
            const status = String(parsed.data?.status || "");
            if (status === "done") {
              playReaction("click-star-hop", ["★", "✨", "✦"], 760);
              flashBubble("后台有一项任务刚跑出新结论，打开主窗口就能看 ✨", "celebrate", "任务完成", 9500);
              void refreshPet(false);
            } else if (status === "running") {
              setAction("working");
              setMoodLabel("后台执行任务中");
            }
          }
        } catch {
          // ignore malformed SSE packet
        }
      };
    } catch {
      // ignore SSE error
    }

    return () => {
      window.clearInterval(poll);
      es?.close();
      if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
      if (actionResetTimerRef.current) window.clearTimeout(actionResetTimerRef.current);
      if (reactionTimerRef.current) window.clearTimeout(reactionTimerRef.current);
      if (singleClickTimerRef.current) window.clearTimeout(singleClickTimerRef.current);
      if (shotSceneTimerRef.current) window.clearTimeout(shotSceneTimerRef.current);
      if (chatMomentTimerRef.current) window.clearTimeout(chatMomentTimerRef.current);
      if (leisureSafetyTimerRef.current !== null) window.clearTimeout(leisureSafetyTimerRef.current);
      delete document.documentElement.dataset.mode;
    };
  }, [flashBubble, playReaction, refreshPet]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatHistory, panelOpen, sending]);

  // Persist the drawer's scene preview choice; it stays purely client-side.
  useEffect(() => {
    try {
      window.localStorage.setItem(PET_SCENE_STORAGE_KEY, sceneMode);
    } catch {
      // ignore quota / privacy-mode failures
    }
  }, [sceneMode]);

  /**
   * Safety net for the opening performance: normally `onDone` dismisses it, but a
   * missing manifest frame or a failed preload must not keep the pet pinned on
   * the greeting scene forever.
   */
  useEffect(() => {
    if (!startupGreeting || !manifest) return;
    const greeting = getPetAnimationScene(manifest, "greeting");
    if (!greeting) {
      setStartupGreeting(false);
      return;
    }
    const timer = window.setTimeout(() => setStartupGreeting(false), (greeting.totalMs || 2200) + 1500);
    return () => window.clearTimeout(timer);
  }, [startupGreeting, manifest]);

  // A new environment action invalidates the one-shot fallback scene (greeting/booking finished).
  useEffect(() => {
    setFallbackSceneId(null);
  }, [action]);

  // Drop a persisted preview that the current manifest no longer offers (e.g. before generation finishes).
  useEffect(() => {
    if (!manifest || sceneMode === "auto") return;
    if (!manifest.scenes[sceneMode]) setSceneMode("auto");
  }, [manifest, sceneMode]);

  // ---------------------------------------------- client interaction scenes
  // 主窗口聊天里的表扬/批评词通过 BroadcastChannel + localStorage 跨窗口送达桌宠。
  useEffect(
    () =>
      subscribePetChatSignals((kind) => {
        playFrameScene(kind);
      }),
    [playFrameScene],
  );

  // 窗口失焦 → 用户离开；回来 → 打招呼。原生右键菜单等系统行为保持不变。
  useEffect(() => {
    const onWindowBlur = () => playFrameScene("user_away");
    const onWindowFocus = () => playFrameScene("user_back");
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [playFrameScene]);

  // 连续活跃 90 分钟 → long_sit（超过 5 分钟无输入则重新计时）。
  useEffect(() => {
    const markActivity = () => {
      lastActivityAtRef.current = Date.now();
    };
    window.addEventListener("pointermove", markActivity, { passive: true });
    window.addEventListener("pointerdown", markActivity, { passive: true });
    window.addEventListener("wheel", markActivity, { passive: true });
    window.addEventListener("keydown", markActivity);
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now - lastActivityAtRef.current > LONG_SIT_IDLE_RESET_MS) {
        activeSinceRef.current = now;
        longSitNotifiedRef.current = false;
        return;
      }
      if (longSitNotifiedRef.current || now - activeSinceRef.current < LONG_SIT_THRESHOLD_MS) return;
      longSitNotifiedRef.current = true;
      activeSinceRef.current = now;
      playFrameScene("long_sit", { fallbacks: ["rest"] });
    }, LONG_SIT_CHECK_INTERVAL_MS);
    return () => {
      window.removeEventListener("pointermove", markActivity);
      window.removeEventListener("pointerdown", markActivity);
      window.removeEventListener("wheel", markActivity);
      window.removeEventListener("keydown", markActivity);
      window.clearInterval(timer);
    };
  }, [playFrameScene]);

  // 输入框（聊天/预览面板）失焦或面板关闭时退出 typing_listen。
  useEffect(() => {
    if (!panelOpen || studioOpen) setTypingActive(false);
  }, [panelOpen, studioOpen]);

  // ------------------------------------------------ idle leisure rotation
  /** 只有「基础 action 为 idle 且没有任何交互」时才允许闲时轮播。 */
  const leisureEligible =
    pet?.avatarMode !== "custom" &&
    action === "idle" &&
    sceneMode === "auto" &&
    !panelOpen &&
    !studioOpen &&
    !hovered &&
    !dragLooping &&
    !shotScene &&
    !chatMoment &&
    !typingActive &&
    !startupGreeting;
  const leisureIdle = leisureShot === null;
  useEffect(() => {
    if (!leisureEligible) {
      // 用户交互 / 任务状态出现时立即打断正在播放的闲时场景。
      if (leisureShot) clearLeisureShot();
      return;
    }
    if (!leisureIdle) return;
    let cancelled = false;
    const delayMs =
      LEISURE_ROTATION_MIN_MS + Math.random() * (LEISURE_ROTATION_MAX_MS - LEISURE_ROTATION_MIN_MS);
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const scene = pickLeisureScene(manifest, recentLeisureIdsRef.current);
      if (!scene) return;
      recentLeisureIdsRef.current = [...recentLeisureIdsRef.current, scene.id].slice(-LEISURE_RECENT_MEMORY);
      const key = Date.now();
      setLeisureShot({ id: scene.id, key });
      // onDone 没触发（视频解码失败等）时的兜底：播完一轮就回 idle。
      if (leisureSafetyTimerRef.current !== null) window.clearTimeout(leisureSafetyTimerRef.current);
      leisureSafetyTimerRef.current = window.setTimeout(() => {
        leisureSafetyTimerRef.current = null;
        setLeisureShot((current) => (current?.key === key ? null : current));
      }, Math.max(1_500, scene.totalMs || 0) + 2_500);
    }, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [leisureEligible, leisureIdle, leisureShot, manifest, clearLeisureShot]);

  // Drag-to-move with sway while dragging, squash on landing, and click vs double-click split.
  // Frame animations mirror the same gestures: drag loops the airborne frames, release
  // plays the landing frame once, a plain click plays the one-shot "click" scene.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current.active) return;
      const dx = Math.round(e.screenX - dragRef.current.lastX);
      const dy = Math.round(e.screenY - dragRef.current.lastY);
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        if (!dragRef.current.moved) {
          playReaction("dragging", [], 0);
          setDragLooping(true);
        }
        dragRef.current.moved = true;
        dragRef.current.lastX = e.screenX;
        dragRef.current.lastY = e.screenY;
        window.heronDesktop?.movePetBy?.(dx, dy);
      }
    };
    const onUp = () => {
      if (!dragRef.current.active) return;
      const wasDrag = dragRef.current.moved;
      dragRef.current.active = false;
      dragRef.current.moved = false;
      setDragLooping(false);
      if (wasDrag) {
        const dragScene = getPetAnimationScene(manifest, "drag");
        if (dragScene && !isVideoPetAnimationScene(dragScene)) {
          const landingFrame = Math.max(0, dragScene.frames.length - 1);
          playFrameScene("drag", { fromFrame: landingFrame, toFrame: landingFrame });
        }
        // A video drag clip loops while the pointer moves and is cut while airborne;
        // replaying it on drop would lift her again, so the land-squash reaction is
        // what covers touch-down before the pet falls back to idle.
        playReaction("land-squash", ["✦"], 520);
        return;
      }
      // Rotate through 3 distinct click animations so repeated clicks never feel flat
      const idx = (lastReactionIdx.current + 1 + Math.floor(Math.random() * 2)) % CLICK_REACTIONS.length;
      lastReactionIdx.current = idx;
      const picked = CLICK_REACTIONS[idx]!;
      playReaction(picked.kind, picked.particles, 740);
      playFrameScene("click");

      if (singleClickTimerRef.current) window.clearTimeout(singleClickTimerRef.current);
      singleClickTimerRef.current = window.setTimeout(() => {
        singleClickTimerRef.current = null;
        setFallbackMenu(false);
        setPanelOpen((prev) => !prev);
        setShowBubble(true);
      }, 210);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [manifest, playFrameScene, playReaction]);

  const enterInteractive = () => {
    setStartupGreeting(false);
    window.heronDesktop?.setPetIgnoreMouse?.(false);
  };
  const leaveInteractive = () => {
    if (!dragRef.current.active) {
      window.heronDesktop?.setPetIgnoreMouse?.(true);
    }
  };

  const triggerTemporaryAction = (nextAction: PetAction, durationMs = 6000) => {
    setAction(nextAction);
    if (actionResetTimerRef.current) window.clearTimeout(actionResetTimerRef.current);
    if (nextAction !== "sleeping") {
      actionResetTimerRef.current = window.setTimeout(() => {
        setAction(pet?.action ?? "idle");
      }, durationMs);
    }
  };

  /**
   * Manual scene preview. Unlike the old CSS-only chips this no longer mutates
   * `action`: the environment keeps polling untouched and the preview only pins
   * which manifest scene is rendered, so switching back to 自动 is instant.
   */
  const selectSceneMode = (next: string) => {
    setSceneMode(next);
    setReplayKey(0);
    setFailedAnimationKey(null);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    // 原生右键菜单保持不变，同时补一帧 `context_menu` 交互动画（场景未生成时静默跳过）。
    playFrameScene("context_menu");
    if (window.heronDesktop?.showPetContextMenu) {
      void window.heronDesktop.showPetContextMenu();
    } else {
      setFallbackMenu((v) => !v);
    }
  };

  const hidePet = () => {
    setFallbackMenu(false);
    setPanelOpen(false);
    void window.heronDesktop?.togglePetWindow?.(false);
  };

  const handleSendChat = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    setInput("");
    setSending(true);
    setAction("working");
    setMoodLabel("正在思考…");
    // The pet starts "thinking" immediately; the server moment confirms/extends it via SSE.
    // Clear any in-flight click one-shot so the thinking pose is actually visible.
    clearShotScene();
    // 用户文字命中表扬/批评词 → 先给情绪反应（跨窗口也会送达主窗口的聊天）。
    notifyPetChatSentiment(text);
    showChatMoment("thinking", 120_000);
    const nextHistory = [...chatHistory, { id: `u_${Date.now()}`, role: "user" as const, text }];
    setChatHistory(nextHistory);
    try {
      const res = await chatWithPet(text);
      // Hold the replying loop for at least 2.5s, a little longer for longer answers.
      showChatMoment(
        "replying",
        Math.min(9_000, PET_CHAT_REPLY_HOLD_MIN_MS + res.reply.length * 30),
      );
      triggerTemporaryAction(res.action, 7000);
      playReaction("click-jelly", ["♥", "✨"], 680);
      flashBubble(res.reply, res.action, "回应中", 10_000);
      setChatHistory((prev) => [...prev.slice(-20), { id: `a_${Date.now()}`, role: "assistant", text: res.reply }]);
    } catch (err) {
      clearChatMoment();
      const msg = err instanceof Error ? err.message : "调用大模型失败，请检查「用户配置」中的模型与 API Key。";
      setAction("care");
      setMoodLabel("需要检查模型");
      setChatHistory((prev) => [...prev.slice(-20), { id: `e_${Date.now()}`, role: "assistant", text: msg, error: true }]);
    } finally {
      setSending(false);
    }
  };

  // ---------------------------------------------------------------- animation
  // Custom avatars and manifests without a matching scene keep the static
  // sprite + legacy CSS actions; every generated scene is layered on top.
  // Frame and video scenes share this path — PetAnimation picks the engine.
  const animationEnabled = pet?.avatarMode !== "custom";
  const baseScene = animationEnabled && manifest ? getPetAnimationScene(manifest, resolveActionSceneId(manifest, action)) : null;
  const fallbackScene =
    animationEnabled && fallbackSceneId ? getPetAnimationScene(manifest, fallbackSceneId) : null;
  const previewScene = animationEnabled && sceneMode !== "auto" ? getPetAnimationScene(manifest, sceneMode) : null;
  const hoverScene = animationEnabled && hovered ? getPetAnimationScene(manifest, "hover") : null;
  const typingScene = animationEnabled && typingActive ? getPetAnimationScene(manifest, "typing_listen") : null;
  const chatMomentScene = animationEnabled && chatMoment ? getPetAnimationScene(manifest, chatMoment.scene) : null;
  const shotDef = animationEnabled && shotScene ? getPetAnimationScene(manifest, shotScene.id) : null;
  const dragScene = animationEnabled && dragLooping ? getPetAnimationScene(manifest, "drag") : null;
  const leisureScene =
    animationEnabled && leisureEligible && leisureShot ? getPetAnimationScene(manifest, leisureShot.id) : null;
  /**
   * Opening performance: plays the wake-up-and-wave `greeting` one-shot before the
   * environment state takes over. Dismissed by any user gesture / chat (see
   * `setStartupGreeting(false)` in `playReaction` and `enterInteractive`).
   */
  const startupScene =
    animationEnabled && startupGreeting ? getPetAnimationScene(manifest, "greeting") : null;

  /**
   * Scene priority (highest first):
   * drag loop → click/dblclick/right-click/praise/scold/away-back/long-sit one-shot →
   * chat thinking/replying → manual preview chip → typing_listen loop →
   * hover loop → opening greeting → leisure rotation one-shot → one-shot fallback
   * (idle) → server action. One-shots call onDone and fall through to the next
   * layer, which is why interactions never permanently mask the environment state.
   */
  let activeAnimation: ActivePetAnimation | null = null;
  if (dragScene) {
    const window = isVideoPetAnimationScene(dragScene) ? null : dragLoopWindow(dragScene);
    activeAnimation = {
      source: "drag-loop",
      scene: dragScene,
      loop: true,
      fromFrame: window?.fromFrame,
      toFrame: window?.toFrame,
      oneShot: false,
      key: "drag-loop",
    };
  } else if (shotDef && shotScene) {
    activeAnimation = {
      source: "shot",
      scene: shotDef,
      loop: false,
      fromFrame: shotScene.fromFrame,
      toFrame: shotScene.toFrame,
      oneShot: true,
      key: `shot:${shotDef.id}:${shotScene.key}`,
    };
  } else if (chatMomentScene && chatMoment) {
    activeAnimation = {
      source: "chat",
      scene: chatMomentScene,
      loop: chatMomentScene.loop,
      oneShot: !chatMomentScene.loop,
      key: `chat:${chatMomentScene.id}:${chatMoment.key}`,
    };
  } else if (previewScene) {
    activeAnimation = {
      source: "preview",
      scene: previewScene,
      loop: previewScene.loop,
      oneShot: !previewScene.loop,
      key: `preview:${previewScene.id}:${replayKey}`,
    };
  } else if (typingScene) {
    activeAnimation = {
      source: "typing",
      scene: typingScene,
      // 「输入中」永远循环，失焦即离开该分支恢复底层状态。
      loop: true,
      oneShot: false,
      key: `typing:${typingScene.id}`,
    };
  } else if (hoverScene) {
    activeAnimation = {
      source: "hover",
      scene: hoverScene,
      loop: hoverScene.loop,
      oneShot: !hoverScene.loop,
      key: `hover:${hoverScene.id}`,
    };
  } else if (startupScene) {
    activeAnimation = {
      source: "startup",
      scene: startupScene,
      loop: false,
      oneShot: true,
      key: `startup:${startupScene.id}`,
    };
  } else if (leisureScene && leisureShot) {
    activeAnimation = {
      source: "leisure",
      scene: leisureScene,
      // 闲时轮播永远只播放一轮，播完整段就回 idle。
      loop: false,
      oneShot: true,
      key: `leisure:${leisureScene.id}:${leisureShot.key}`,
    };
  } else if (fallbackScene) {
    activeAnimation = {
      source: "base-fallback",
      scene: fallbackScene,
      loop: fallbackScene.loop,
      oneShot: !fallbackScene.loop,
      key: `fallback:${fallbackScene.id}`,
    };
  } else if (baseScene) {
    activeAnimation = {
      source: "base",
      scene: baseScene,
      loop: baseScene.loop,
      oneShot: !baseScene.loop,
      key: `base:${baseScene.id}`,
    };
  }
  // A failed scene load falls back to the legacy static sprite until the scene changes.
  const animPlaying = activeAnimation !== null && failedAnimationKey !== activeAnimation.key;

  const handleAnimationDone = () => {
    if (!activeAnimation) return;
    if (activeAnimation.source === "startup") {
      // Opening performance finished: fall through to the environment action.
      setStartupGreeting(false);
      return;
    }
    if (activeAnimation.source === "shot") {
      clearShotScene();
      return;
    }
    if (activeAnimation.source === "leisure") {
      // 闲时场景播完（或在兜底计时器里）回 idle，等待下一轮轮播。
      clearLeisureShot();
      return;
    }
    // Greeting / booking are one-shot base actions: after the final frame falls to a
    // looping scene (usually idle) so the pet never freezes on a still frame.
    if (activeAnimation.source === "base" && activeAnimation.oneShot && manifest) {
      setFallbackSceneId(resolveFallbackSceneId(manifest, activeAnimation.scene));
    }
  };

  const handleAnimationUnavailable = () => {
    if (activeAnimation) setFailedAnimationKey(activeAnimation.key);
  };

  const sceneOptions = useMemo(
    () =>
      orderedPetAnimationScenes(manifest).map((scene) => ({
        id: scene.id,
        label: shortPetSceneLabel(scene.label),
        hint: `${scene.trigger}${scene.loop ? " · 循环播放" : " · 播放一次"}`,
      })),
    [manifest],
  );
  const previewNeedsReplay = Boolean(previewScene && !previewScene.loop);

  // The environment action still drives the legacy CSS props / aura classes; a
  // manual preview now only swaps the frame animation, never the polled action.
  const effectiveAction: PetAction = action;
  const scene: "coding" | "writing" | null =
    effectiveAction === "coding" || effectiveAction === "writing" ? effectiveAction : null;
  const shownMoodLabel = chatMoment
    ? chatMoment.scene === "thinking"
      ? "正在思考…"
      : "回应中"
    : previewScene
      ? `场景预览 · ${shortPetSceneLabel(previewScene.label)}`
      : moodLabel;

  const spriteSrc =
    pet?.avatarMode === "custom" && pet.customAvatarUrl
      ? pet.customAvatarUrl
      : pet?.defaultSprites[effectiveAction] ?? pet?.defaultSprites.idle ?? "/assets/pet/heron-idle.png";

  const petName = pet?.name || "Heron";
  const activeReaction = reaction?.kind ?? (hovered ? "hover-peek" : undefined);

  return (
    <div className="pet-window-shell">
      {fallbackMenu && (
        <div className="pet-context-fallback" onMouseEnter={enterInteractive} onMouseLeave={leaveInteractive}>
          <button type="button" onClick={() => { setFallbackMenu(false); setStudioOpen(false); setPanelOpen(true); }}>
            和 {petName} 聊天
          </button>
          <button type="button" onClick={() => { setFallbackMenu(false); setStudioOpen(true); setPanelOpen(true); }}>
            更换形象
          </button>
          <button type="button" onClick={() => { setFallbackMenu(false); void window.heronDesktop?.showMainWindow?.(); }}>
            打开主窗口
          </button>
          <button type="button" className="danger" onClick={hidePet}>
            隐藏桌宠
          </button>
        </div>
      )}

      {panelOpen ? (
        <div
          className="pet-drawer"
          onMouseEnter={enterInteractive}
          onMouseLeave={leaveInteractive}
          onContextMenu={handleContextMenu}
        >
          <div className="pet-drawer-head">
            <div className="pet-drawer-title">
              <strong>{petName}</strong>
              <span className="pet-mood-pill">{shownMoodLabel}</span>
            </div>
            <div className="pet-drawer-tools">
              <button
                type="button"
                className="pet-tool-btn"
                title="自定义形象"
                onClick={() => setStudioOpen((v) => !v)}
              >
                {studioOpen ? "返回对话" : "换形象"}
              </button>
              <button
                type="button"
                className="pet-tool-btn"
                title="打开 Heron 主窗口"
                onClick={() => void window.heronDesktop?.showMainWindow?.()}
              >
                主窗口
              </button>
              <button
                type="button"
                className="pet-tool-btn"
                title="隐藏桌宠（可在托盘或主窗口顶部「桌宠」重新呼出）"
                onClick={hidePet}
              >
                隐藏
              </button>
              <button
                type="button"
                className="pet-tool-btn"
                title="收起对话面板"
                onClick={() => setPanelOpen(false)}
              >
                ✕
              </button>
            </div>
          </div>

          {studioOpen ? (
            <div className="pet-drawer-body">
              <PetAvatarStudio
                compact
                onSaved={(next) => {
                  setPet(next);
                  setStudioOpen(false);
                  playReaction("dblclick-flip", ["✨", "★", "✨"], 820);
                  flashBubble("新形象换好啦！试试点我或双击我看看反应 ✨", "celebrate", "焕然一新");
                }}
                onClose={() => setStudioOpen(false)}
              />
            </div>
          ) : (
            <>
              <div className="pet-stats-strip">
                <span>今日足迹 {pet?.todayStats.activitiesToday ?? 0}</span>
                <span>完成任务 {pet?.todayStats.doneToday ?? 0}</span>
                <span>运行中 {(pet?.todayStats as { runningTasks?: number } | undefined)?.runningTasks ?? pet?.todayStats.running ?? 0}</span>
              </div>

              {/* Data-driven scene preview: 自动 + every scene in manifest.order (no hardcoded count). */}
              <div className="pet-scene-switch" role="group" aria-label="桌宠场景预览">
                <span className="pet-scene-switch-label">场景</span>
                <button
                  type="button"
                  className={`pet-scene-chip${sceneMode === "auto" ? " active" : ""}`}
                  aria-pressed={sceneMode === "auto"}
                  title="跟随环境与鼠标交互自动切换动画"
                  onClick={() => selectSceneMode("auto")}
                >
                  自动
                </button>
                {sceneOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`pet-scene-chip${sceneMode === option.id ? " active" : ""}`}
                    aria-pressed={sceneMode === option.id}
                    title={option.hint}
                    onClick={() => selectSceneMode(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
                {previewNeedsReplay && (
                  <button
                    type="button"
                    className="pet-scene-replay"
                    title="重新播放这段一次性动画"
                    onClick={() => setReplayKey((key) => key + 1)}
                  >
                    重播
                  </button>
                )}
              </div>

              <div className="pet-chat-feed">
                {chatHistory.length === 0 ? (
                  <div className="pet-chat-empty">
                    <div className="pet-msg pet-msg-assistant">{pet?.bubbleText || bubble}</div>
                    <small>直接输入和大模型对话；我了解你的用户画像、长期任务和今日工作足迹。</small>
                  </div>
                ) : (
                  chatHistory.map((msg) => (
                    <div
                      key={msg.id}
                      className={`pet-msg pet-msg-${msg.role} ${msg.error ? "pet-msg-error" : ""}`}
                    >
                      {msg.text}
                    </div>
                  ))
                )}
                {sending && (
                  <div className="pet-msg pet-msg-assistant pet-msg-typing" aria-label="Heron 正在思考">
                    <span />
                    <span />
                    <span />
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              <form className="pet-chat-form" onSubmit={handleSendChat}>
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onFocus={() => setTypingActive(true)}
                  onBlur={() => setTypingActive(false)}
                  placeholder={`和 ${petName} 说点什么…`}
                  disabled={sending}
                />
                <button type="submit" disabled={sending || !input.trim()}>
                  {sending ? "思考中" : "发送"}
                </button>
              </form>
            </>
          )}
        </div>
      ) : showBubble && bubble ? (
        <div
          className="pet-floating-bubble"
          onMouseEnter={enterInteractive}
          onMouseLeave={leaveInteractive}
          onClick={() => setPanelOpen(true)}
          onContextMenu={handleContextMenu}
          title="点击展开对话 · 右键打开菜单"
        >
          <div className="pet-floating-bubble-meta">
            <span>{petName}</span>
            <span className="pet-mood-dot" />
            <span>{shownMoodLabel}</span>
          </div>
          <div className="pet-floating-bubble-text">{bubble}</div>
        </div>
      ) : null}

      <div
        className="pet-character-anchor"
        onMouseEnter={() => {
          enterInteractive();
          setHovered(true);
        }}
        onMouseLeave={() => {
          setHovered(false);
          leaveInteractive();
        }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          dragRef.current = {
            active: true,
            moved: false,
            lastX: e.screenX,
            lastY: e.screenY,
          };
        }}
        onDoubleClick={(e) => {
          e.preventDefault();
          if (singleClickTimerRef.current) {
            window.clearTimeout(singleClickTimerRef.current);
            singleClickTimerRef.current = null;
          }
          // 双击专用场景优先；新场景尚未生成时沿用原来的 click 反应。
          playFrameScene("dblclick", { fallbacks: ["click"] });
          playReaction("dblclick-flip", ["★", "✨", "✦", "★"], 860);
          flashBubble("哇～转圈起飞！有什么想交代给我的吗？", "celebrate", "元气满满", 6500);
        }}
        onContextMenu={handleContextMenu}
        title="单击展开对话 · 双击转圈互动 · 按住拖动 · 右键菜单（可隐藏）"
      >
        {/* No React key on the wrapper: remounting it would restart the frame
            animation on every reaction change. Particles are keyed individually
            so a new reaction still re-triggers their burst animation. */}
        <div
          className={`pet-reaction-wrap ${activeReaction ? `pet-react-${activeReaction}` : ""}${
            animPlaying ? " pet-anim-active" : ""
          }`}
        >
          {reaction?.particles.map((p, idx) => (
            <span key={`${reaction.key}-${idx}`} className={`pet-particle pet-particle-${idx}`} aria-hidden>
              {p}
            </span>
          ))}
          <div
            className={`pet-sprite-stage pet-action-${effectiveAction}${animPlaying ? " pet-anim-playing" : ""}`}
          >
            <span className="pet-aura" aria-hidden="true" />
            {/* Back + front props live in one wrapper; z-index decides the sprite layering. */}
            {scene === "coding" && <CodingScene />}
            {scene === "writing" && <WritingScene />}
            {animPlaying && activeAnimation && (
              <PetAnimation
                key={activeAnimation.key}
                scene={activeAnimation.scene}
                loop={activeAnimation.loop}
                fromFrame={activeAnimation.fromFrame}
                toFrame={activeAnimation.toFrame}
                onDone={handleAnimationDone}
                onUnavailable={handleAnimationUnavailable}
              />
            )}
            <img src={spriteSrc} alt={petName} className="pet-sprite-img" draggable={false} />
            <span className="pet-fx-badge" aria-hidden="true">
              {hovered && !reaction
                ? "✨"
                : effectiveAction === "working"
                  ? "🧊"
                  : effectiveAction === "coding"
                    ? "⌨"
                    : effectiveAction === "writing"
                      ? "✎"
                      : effectiveAction === "celebrate"
                        ? "✨"
                        : effectiveAction === "care"
                          ? "💛"
                          : effectiveAction === "sleeping"
                            ? "Zzz"
                            : effectiveAction === "observing"
                              ? "⚡"
                              : effectiveAction === "greeting"
                                ? "👋"
                                : ""}
            </span>
          </div>
        </div>
        <div className="pet-shadow-floor" aria-hidden="true" />
      </div>
    </div>
  );
}
