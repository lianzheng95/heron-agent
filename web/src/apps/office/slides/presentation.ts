/**
 * 放映控制——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * Batch 3 起放映模式（含演讲者视图）支持：
 * - **B 黑屏**：黑屏遮罩盖住当前页，再按 B / 点击遮罩恢复；
 * - **L 激光笔**：鼠标移动时在幻灯片上留下红色圆点轨迹（有生命周期，自动淡出）；
 * - **计时**：角落累计放映时间，可隐藏（T）、可暂停（S）；
 * - **A 自动放映**（Batch 12）：按每页停留秒数自动翻页、循环 / 仅播一次，
 *   手动翻页或空格会暂停自动计时；状态机在 `autoplay.ts`；
 * - **Esc**：退出放映并清理黑屏/激光/计时状态。
 *
 * 这里集中键盘映射、控制状态、激光轨迹、计时文本与跨窗口同步状态的纯逻辑；
 * `presenter-view.tsx` 只负责渲染与事件绑定，测试直接覆盖本模块。
 */
import {
  createTimer,
  formatTimer,
  pauseTimer,
  startTimer,
  timerElapsedMs,
  type PresenterTimerState,
} from "./presenter";

// ------------------------------------------------------------------ 键盘映射

/** 放映快捷键（提示文案与测试共用；字母大小写不敏感）。 */
export const PRESENTATION_KEYS = {
  blackScreen: "b",
  laserPointer: "l",
  timer: "t",
  pause: "s",
  presenter: "p",
  notes: "n",
  /** Batch 9：切换观众窗口全屏。 */
  audienceFullscreen: "f",
  /** Batch 9：把观众窗口移到下一块屏幕（多屏时）。 */
  audienceScreen: "m",
  /** Batch 12：自动放映开关（HUD 每页停留秒数 / 循环同步显示）。 */
  autoPlay: "a",
  /** Batch 16：快捷键总览弹层（?）。 */
  shortcuts: "?",
  exit: "Escape",
} as const;

export const PRESENTATION_SHORTCUT_HINT =
  "← / → 翻页 · B 黑屏 · L 激光笔 · T 计时 · S 暂停计时 · A 自动放映 · P 演讲者视图 · N 备注 · F 观众窗口全屏 · M 移到下一屏 · ? 快捷键 · Esc 退出";

export type PresentationAction =
  | "next"
  | "previous"
  | "first"
  | "last"
  | "toggle-black-screen"
  | "toggle-laser-pointer"
  | "toggle-timer"
  | "toggle-pause"
  | "toggle-autoplay"
  | "toggle-presenter"
  | "toggle-notes"
  | "toggle-audience-fullscreen"
  | "move-audience-screen"
  | "toggle-shortcuts"
  | "exit"
  | "none";

export interface PresentationKeyInput {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * 把键盘事件映射成放映动作。带 Ctrl / Cmd / Alt 的组合键一律忽略（留给浏览器与
 * 编辑器快捷键）；字母大小写不敏感；未知按键返回 "none"。
 * Batch 16：`?`（Shift+/）映射到快捷键总览弹层。
 */
export function resolvePresentationKey(input: PresentationKeyInput): PresentationAction {
  if (!input || typeof input.key !== "string" || !input.key) return "none";
  if (input.ctrlKey || input.metaKey || input.altKey) return "none";
  const key = input.key;
  if (key === PRESENTATION_KEYS.exit) return "exit";
  if (key === PRESENTATION_KEYS.shortcuts || (key === "/" && input.shiftKey === true)) return "toggle-shortcuts";
  const letter = key.length === 1 ? key.toLowerCase() : "";
  if (letter === PRESENTATION_KEYS.blackScreen) return "toggle-black-screen";
  if (letter === PRESENTATION_KEYS.laserPointer) return "toggle-laser-pointer";
  if (letter === PRESENTATION_KEYS.timer) return "toggle-timer";
  if (letter === PRESENTATION_KEYS.pause) return "toggle-pause";
  if (letter === PRESENTATION_KEYS.autoPlay) return "toggle-autoplay";
  if (letter === PRESENTATION_KEYS.presenter) return "toggle-presenter";
  if (letter === PRESENTATION_KEYS.notes) return "toggle-notes";
  if (letter === PRESENTATION_KEYS.audienceFullscreen) return "toggle-audience-fullscreen";
  if (letter === PRESENTATION_KEYS.audienceScreen) return "move-audience-screen";
  if (key === "ArrowRight" || key === "ArrowDown" || key === "PageDown" || key === " " || key === "Enter") return "next";
  if (key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp" || key === "Backspace") return "previous";
  if (key === "Home") return "first";
  if (key === "End") return "last";
  return "none";
}

// -------------------------------------------------------------- 放映控制状态

export interface PresentationControls {
  /** 黑屏遮罩是否显示。 */
  blackScreen: boolean;
  /** 激光笔是否开启（开启后鼠标移动绘制红色轨迹）。 */
  laser: boolean;
  /** 是否显示角落计时（默认显示，可隐藏）。 */
  timerVisible: boolean;
  /** 计时是否处于暂停（冻结计时显示）。 */
  paused: boolean;
}

export const PRESENTATION_CONTROLS_DEFAULT: PresentationControls = {
  blackScreen: false,
  laser: false,
  timerVisible: true,
  paused: false,
};

export function createPresentationControls(): PresentationControls {
  return { ...PRESENTATION_CONTROLS_DEFAULT };
}

export function toggleBlackScreen(controls: PresentationControls): PresentationControls {
  return { ...controls, blackScreen: !controls.blackScreen };
}

export function toggleLaserPointer(controls: PresentationControls): PresentationControls {
  return { ...controls, laser: !controls.laser };
}

export function toggleTimerVisible(controls: PresentationControls): PresentationControls {
  return { ...controls, timerVisible: !controls.timerVisible };
}

export function togglePaused(controls: PresentationControls): PresentationControls {
  return { ...controls, paused: !controls.paused };
}

/** 把键盘动作套用到控制状态（翻页/退出等动作不改变控制状态）。 */
export function applyPresentationAction(controls: PresentationControls, action: PresentationAction): PresentationControls {
  switch (action) {
    case "toggle-black-screen":
      return toggleBlackScreen(controls);
    case "toggle-laser-pointer":
      return toggleLaserPointer(controls);
    case "toggle-timer":
      return toggleTimerVisible(controls);
    case "toggle-pause":
      return togglePaused(controls);
    default:
      return controls;
  }
}

// ------------------------------------------------------------------ 激光轨迹

/** 轨迹最多保留的点数（约 0.7 秒的鼠标移动）。 */
export const LASER_TRAIL_MAX = 32;
/** 每个红点的存活时间（毫秒），之后淡出消失。 */
export const LASER_TRAIL_TTL_MS = 700;

/** 激光点：坐标为幻灯片内的归一化位置（0–1，跨窗口同步无需知道画布像素）。 */
export interface LaserPoint {
  x: number;
  y: number;
  /** 产生时间（Date.now()）。 */
  at: number;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** 规范化一个激光点（归一化坐标 + 时间戳）；坐标非法（NaN/非数字）返回 undefined。 */
export function normalizeLaserPoint(input: { x: number; y: number; at?: number } | null | undefined, at = Date.now()): LaserPoint | undefined {
  if (!input || typeof input !== "object") return undefined;
  const rawX = Number(input.x);
  const rawY = Number(input.y);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return undefined;
  const timestamp = Number.isFinite(at) ? at : Date.now();
  return { x: clampUnit(rawX), y: clampUnit(rawY), at: timestamp };
}

/** 追加一个激光点并裁剪到 `max` 个（返回新数组，不修改入参）。 */
export function addLaserPoint(
  trail: readonly LaserPoint[],
  point: { x: number; y: number; at?: number },
  at = Date.now(),
  max = LASER_TRAIL_MAX,
): LaserPoint[] {
  const normalized = normalizeLaserPoint(point, point.at ?? at);
  const safeMax = Math.max(1, Math.min(200, Math.trunc(max)));
  if (!normalized) return trail.slice(-safeMax);
  return [...trail, normalized].slice(-safeMax);
}

/** 去掉超过 TTL 的旧点（`now` 之前 `ttlMs` 毫秒内产生的保留）。 */
export function pruneLaserTrail(trail: readonly LaserPoint[], now: number, ttlMs = LASER_TRAIL_TTL_MS): LaserPoint[] {
  const timestamp = Number.isFinite(now) ? now : 0;
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : LASER_TRAIL_TTL_MS;
  return trail.filter((point) => Number.isFinite(point.at) && timestamp - point.at <= ttl && timestamp - point.at >= 0);
}

/** 红点不透明度：越新越亮，超过 TTL 为 0。 */
export function laserTrailOpacity(point: LaserPoint, now: number, ttlMs = LASER_TRAIL_TTL_MS): number {
  const age = now - point.at;
  if (!Number.isFinite(age) || age < 0 || age >= ttlMs) return 0;
  return Math.max(0, 1 - age / ttlMs);
}

// ------------------------------------------------------------------ 放映计时

/** 进入放映时创建并启动的计时器（放映结束销毁，不写服务端数据）。 */
export function createPresentationTimer(now: number = Date.now()): PresenterTimerState {
  return startTimer(createTimer(), now);
}

/** 暂停 / 继续计时（冻结时显示保持不变）。 */
export function togglePresentationTimer(timer: PresenterTimerState, now: number = Date.now()): PresenterTimerState {
  return timer.running ? pauseTimer(timer, now) : startTimer(timer, now);
}

/** 放映角落的计时文本：MM:SS / H:MM:SS。 */
export function presentationTimerText(timer: PresenterTimerState, now: number = Date.now()): string {
  return formatTimer(timerElapsedMs(timer, now));
}

// ---------------------------------------------------------- 演讲者视图状态同步

/**
 * 跨窗口同步的放映状态（BroadcastChannel / postMessage 的 `state` 消息）。
 * 观众窗口据此显示黑屏遮罩与激光轨迹；计时状态用于演讲者控制台展示。
 */
export interface PresentationSyncState {
  blackScreen: boolean;
  laser: boolean;
  timerVisible: boolean;
  timerRunning: boolean;
  laserTrail: LaserPoint[];
}

export function presentationSyncState(
  controls: PresentationControls,
  timer: PresenterTimerState,
  trail: readonly LaserPoint[],
): PresentationSyncState {
  return {
    blackScreen: controls.blackScreen,
    laser: controls.laser,
    timerVisible: controls.timerVisible,
    timerRunning: timer.running,
    laserTrail: trail.slice(-LASER_TRAIL_MAX),
  };
}

/**
 * 校验并规范化来自其它窗口的同步状态（跨窗口数据不可信）：布尔字段只接受布尔值，
 * 轨迹点裁剪到 32 个并钳制到 0–1。非法输入返回 undefined（调用方忽略该消息）。
 */
export function sanitizePresentationSync(input: unknown): PresentationSyncState | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const trail = Array.isArray(record.laserTrail)
    ? record.laserTrail
        .map((point) =>
          point && typeof point === "object"
            ? normalizeLaserPoint(point as { x: number; y: number; at?: number }, Number((point as { at?: unknown }).at))
            : undefined,
        )
        .filter((point): point is LaserPoint => Boolean(point))
        .slice(-LASER_TRAIL_MAX)
    : [];
  return {
    blackScreen: record.blackScreen === true,
    laser: record.laser === true,
    timerVisible: record.timerVisible !== false,
    timerRunning: record.timerRunning === true,
    laserTrail: trail,
  };
}
