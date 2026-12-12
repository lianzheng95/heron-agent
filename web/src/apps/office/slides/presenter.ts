/**
 * 演讲者视图——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 演讲者视图由两个窗口组成：
 * - 观众窗口：全屏只显示当前页幻灯片；
 * - 演讲者控制台：当前页备注、计时器、下一页预览、进度（第 X / N 页）。
 *
 * 两个窗口通过 `BroadcastChannel`（优先）或 `window.postMessage`（兜底）同步页码与
 * 退出事件。这里定义消息协议、校验、计时器与翻页计算，React 组件与测试共用，
 * 避免 DOM 逻辑散落在组件里。
 */

/** 跨窗口消息通道名（BroadcastChannel）；postMessage 模式用同名字符串做消息标记。 */
export const PRESENTER_CHANNEL = "heron-slides-presenter";

/** 计时器刷新间隔（毫秒）。 */
export const PRESENTER_TIMER_TICK_MS = 500;

/** 观众窗口的 window.open features（无工具栏/地址栏，尽量像全屏放映）。 */
export const AUDIENCE_WINDOW_FEATURES = "popup=yes,width=1280,height=720,menubar=no,toolbar=no,location=no,status=no";

// ------------------------------------------------------------------ 计时器

export interface PresenterTimerState {
  /** 是否正在计时。 */
  running: boolean;
  /** 已累计的毫秒数（暂停时也保留）。 */
  elapsedMs: number;
  /** 本段计时的起点（Date.now()）；暂停/未开始时为 null。 */
  startedAt: number | null;
}

/** 新建一个未启动的计时器。 */
export function createTimer(): PresenterTimerState {
  return { running: false, elapsedMs: 0, startedAt: null };
}

function safeNow(now: number): number {
  return Number.isFinite(now) ? now : 0;
}

/** 开始/继续计时（已经在计时时幂等，不会重置）。 */
export function startTimer(state: PresenterTimerState, now: number = Date.now()): PresenterTimerState {
  if (state.running) return state;
  const timestamp = safeNow(now);
  return { running: true, elapsedMs: state.elapsedMs, startedAt: timestamp };
}

/** 暂停计时，把本段时长累计到 elapsedMs；未在计时时幂等。 */
export function pauseTimer(state: PresenterTimerState, now: number = Date.now()): PresenterTimerState {
  if (!state.running) return state;
  const timestamp = safeNow(now);
  const startedAt = state.startedAt ?? timestamp;
  return {
    running: false,
    elapsedMs: state.elapsedMs + Math.max(0, timestamp - startedAt),
    startedAt: null,
  };
}

/** 重置为 0 并停止（演讲结束或重新开始计时）。 */
export function resetTimer(): PresenterTimerState {
  return createTimer();
}

/** 当前计时器显示的毫秒数（运行中 = 已累计 + 本段实时时长）。 */
export function timerElapsedMs(state: PresenterTimerState, now: number = Date.now()): number {
  const base = Number.isFinite(state.elapsedMs) ? Math.max(0, state.elapsedMs) : 0;
  if (!state.running || state.startedAt === null) return base;
  return base + Math.max(0, safeNow(now) - state.startedAt);
}

/**
 * Batch 15：计时器按钮的启用 / 禁用状态与文案（演讲者控制台「开始 / 暂停继续 / 重置」）。
 * - `canStart`：未在计时（运行中幂等，无需重复点）；
 * - `canPause`：正在计时；
 * - `canReset`：有累计时间或正在计时（全零且未开始时重置没有意义）。
 */
export interface PresenterTimerButtons {
  running: boolean;
  elapsedMs: number;
  canStart: boolean;
  canPause: boolean;
  canReset: boolean;
  /** 开始按钮文案：未开始「开始」、暂停后「继续」、运行中「计时中」。 */
  startLabel: string;
  /** 暂停按钮文案：运行中「暂停」、暂停后「已暂停」。 */
  pauseLabel: string;
  /** 计时器状态文案：未开始 / 计时中 / 已暂停。 */
  stateLabel: string;
}

export function timerButtonState(state: PresenterTimerState, now: number = Date.now()): PresenterTimerButtons {
  const elapsedMs = timerElapsedMs(state, now);
  const running = state.running;
  const paused = !running && elapsedMs > 0;
  return {
    running,
    elapsedMs,
    canStart: !running,
    canPause: running,
    canReset: running || elapsedMs > 0,
    startLabel: running ? "计时中" : paused ? "继续" : "开始",
    pauseLabel: running ? "暂停" : "已暂停",
    stateLabel: running ? "计时中" : paused ? "已暂停" : "未开始",
  };
}

/**
 * 毫秒 → 计时器文本：`MM:SS`；超过 1 小时显示 `H:MM:SS`。
 * 负数/NaN 归零，分钟与秒永远两位补零。
 */
export function formatTimer(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(Number.isFinite(ms) ? ms / 1_000 : 0));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number): string => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

// ------------------------------------------------------------------ 翻页/进度

/** 把序号收敛到 [0, total-1]（total ≤ 0 时返回 0）。 */
export function clampSlideIndex(index: number, total: number): number {
  const last = Math.max(0, Math.floor(total) - 1);
  const parsed = Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.min(last, Math.max(0, parsed));
}

/** 下一页序号（到最后一页后保持不动，不会越界）。 */
export function nextSlideIndex(current: number, total: number): number {
  return clampSlideIndex(clampSlideIndex(current, total) + 1, total);
}

/** 上一页序号（第一页之前保持 0）。 */
export function previousSlideIndex(current: number, total: number): number {
  return clampSlideIndex(clampSlideIndex(current, total) - 1, total);
}

/** 是否还有下一页（用于禁用按钮）。 */
export function hasNextSlide(current: number, total: number): boolean {
  return clampSlideIndex(current, total) < Math.max(0, total - 1);
}

/** 下一页预览的序号；已是最后一页时返回 null（控制台显示「已是最后一页」）。 */
export function nextSlidePreviewIndex(current: number, total: number): number | null {
  return hasNextSlide(current, total) ? nextSlideIndex(current, total) : null;
}

/** 进度文案：`第 X / N 页`（1 起；total=0 时显示 `第 0 / 0 页`）。 */
export function progressLabel(current: number, total: number): string {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  if (!safeTotal) return "第 0 / 0 页";
  return `第 ${clampSlideIndex(current, safeTotal) + 1} / ${safeTotal} 页`;
}

// -------------------------------------------------------------- 跨窗口消息

export const PRESENTER_MESSAGE_TYPES = ["hello", "goto", "state", "exit"] as const;
export type PresenterMessageType = (typeof PRESENTER_MESSAGE_TYPES)[number];

/**
 * 放映控制状态的跨窗口载荷（Batch 3）：`state` 消息里携带黑屏 / 激光笔 / 计时
 * 状态，观众窗口据此同步显示黑屏遮罩与激光轨迹；计时状态用于演讲者控制台展示。
 * 字段全部可选，旧消息（没有该字段）完全兼容。
 */
export interface PresenterPresentationPayload {
  blackScreen?: boolean;
  laser?: boolean;
  timerVisible?: boolean;
  timerRunning?: boolean;
  /** 激光轨迹（幻灯片内归一化坐标 0–1，最多 32 个点）。 */
  laserTrail?: Array<{ x: number; y: number; at: number }>;
}

export const PRESENTER_LASER_TRAIL_MAX = 32;

function sanitizePresentationPayload(raw: unknown): PresenterPresentationPayload | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const payload: PresenterPresentationPayload = {};
  if (typeof record.blackScreen === "boolean") payload.blackScreen = record.blackScreen;
  if (typeof record.laser === "boolean") payload.laser = record.laser;
  if (typeof record.timerVisible === "boolean") payload.timerVisible = record.timerVisible;
  if (typeof record.timerRunning === "boolean") payload.timerRunning = record.timerRunning;
  if (Array.isArray(record.laserTrail)) {
    const trail: Array<{ x: number; y: number; at: number }> = [];
    for (const point of record.laserTrail) {
      if (!point || typeof point !== "object") continue;
      const candidate = point as Record<string, unknown>;
      const x = Number(candidate.x);
      const y = Number(candidate.y);
      const at = Number(candidate.at);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      trail.push({
        x: Math.min(1, Math.max(0, x)),
        y: Math.min(1, Math.max(0, y)),
        at: Number.isFinite(at) ? at : 0,
      });
    }
    payload.laserTrail = trail.slice(-PRESENTER_LASER_TRAIL_MAX);
  }
  return payload;
}

export interface PresenterMessage {
  /** heron-slides-presenter 协议标记，避免和其它 postMessage 混淆。 */
  channel: typeof PRESENTER_CHANNEL;
  type: PresenterMessageType;
  /** 目标/当前页码（0 起）；hello/exit 可为空。 */
  index?: number;
  /** 总页数（state 用；goto 可带用于校验）。 */
  total?: number;
  /** 发送方窗口 id（用于忽略自己发出的消息）。 */
  source?: string;
  /** 发送时间戳（Date.now()），用于过滤/调试。 */
  ts: number;
  /** 放映控制状态（Batch 3，仅 state 消息使用）。 */
  presentation?: PresenterPresentationPayload;
}

export interface PresenterMessageInput {
  index?: number;
  total?: number;
  source?: string;
  ts?: number;
  presentation?: PresenterPresentationPayload;
}

function cleanSource(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, 80);
  return text || undefined;
}

/** 构造一条协议消息（统一补 channel / ts）。 */
export function createPresenterMessage(
  type: PresenterMessageType,
  input: PresenterMessageInput = {},
): PresenterMessage {
  const message: PresenterMessage = {
    channel: PRESENTER_CHANNEL,
    type,
    ts: Number.isFinite(input.ts) ? Number(input.ts) : Date.now(),
  };
  if (input.index !== undefined) message.index = clampSlideIndex(input.index, input.total ?? Number.MAX_SAFE_INTEGER);
  if (input.total !== undefined) message.total = Math.max(0, Math.trunc(input.total));
  const source = cleanSource(input.source);
  if (source) message.source = source;
  const presentation = sanitizePresentationPayload(input.presentation);
  if (presentation) message.presentation = presentation;
  return message;
}

/**
 * 校验并规范化一条消息（跨窗口数据不可信：类型/页码/时间戳/来源都要检查）。
 * 返回 null 表示不是本协议消息或结构非法，调用方应忽略。
 */
export function validatePresenterMessage(raw: unknown): PresenterMessage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.channel !== PRESENTER_CHANNEL) return null;
  const type = record.type;
  if (typeof type !== "string" || !(PRESENTER_MESSAGE_TYPES as readonly string[]).includes(type)) return null;
  const totalRaw = record.total;
  const total =
    typeof totalRaw === "number" && Number.isFinite(totalRaw) ? Math.max(0, Math.trunc(totalRaw)) : undefined;
  const indexRaw = record.index;
  if ((type === "goto" || type === "state") && (typeof indexRaw !== "number" || !Number.isFinite(indexRaw))) {
    return null;
  }
  const ts = record.ts;
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  const message: PresenterMessage = { channel: PRESENTER_CHANNEL, type: type as PresenterMessageType, ts };
  if (typeof indexRaw === "number" && Number.isFinite(indexRaw)) {
    message.index = clampSlideIndex(indexRaw, total ?? Number.MAX_SAFE_INTEGER);
  }
  if (total !== undefined) message.total = total;
  const source = cleanSource(record.source);
  if (source) message.source = source;
  const presentation = sanitizePresentationPayload(record.presentation);
  if (presentation) message.presentation = presentation;
  return message;
}

/** 序列化成 postMessage 可用的 JSON 字符串（BroadcastChannel 也可直接用对象）。 */
export function encodePresenterMessage(message: PresenterMessage): string {
  return JSON.stringify(message);
}

/** 解析 JSON 字符串并校验（供 postMessage/文本通道使用）。 */
export function decodePresenterMessage(text: unknown): PresenterMessage | null {
  if (typeof text !== "string" || !text.trim()) return null;
  try {
    return validatePresenterMessage(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

/**
 * 处理收到的一条原始消息：自己发出的（source 相同）忽略；`goto` 更新页码；
 * `exit` 返回 exit 指令。返回 null 表示不需要动作。
 */
export function resolvePresenterMessage(
  raw: unknown,
  selfSource: string,
): { action: "goto"; index: number } | { action: "exit" } | null {
  const message = typeof raw === "string" ? decodePresenterMessage(raw) : validatePresenterMessage(raw);
  if (!message) return null;
  if (message.source && selfSource && message.source === selfSource) return null;
  if (message.type === "exit") return { action: "exit" };
  if (message.type === "goto" || message.type === "state") {
    return typeof message.index === "number" ? { action: "goto", index: message.index } : null;
  }
  return null;
}

/** 是否为「观众窗口已关闭」状态（window.closed 在跨窗口引用上可直接读）。 */
export function audienceWindowClosed(win: { closed: boolean } | null | undefined): boolean {
  return !win || win.closed === true;
}

// ------------------------------------------------------- 演讲者多屏（Batch 9）
//
// 演讲者视图可以检测多屏，把「观众窗口」放到指定屏幕并尽量全屏：
// - `screensFromWindowScreen(window.screen)`：不依赖权限的估计（`isExtended` + availLeft/availTop）；
// - `normalizeAudienceScreens(screenDetails.screens)`：Window Management API 的真实屏幕列表；
// - `chooseAudienceScreen(screens, preference)`：自动 / 主屏 / 副屏的选择；
// - `audienceWindowFeatures(screen, extra)`：window.open 的位置与尺寸；
// - `nextScreenIndex(current, count)`：M 键循环切换屏幕。

/** 观众窗口屏幕选择偏好：自动（优先副屏）/ 主屏 / 副屏。 */
export type AudienceScreenPreference = "auto" | "primary" | "secondary";

/** 下拉框顺序（自动 / 主屏 / 副屏）。 */
export const AUDIENCE_SCREEN_PREFERENCES: readonly AudienceScreenPreference[] = ["auto", "primary", "secondary"];

export const AUDIENCE_SCREEN_PREFERENCE_LABELS: Record<AudienceScreenPreference, string> = {
  auto: "自动（优先副屏）",
  primary: "主屏",
  secondary: "副屏",
};

/** 一块屏幕的可用区域（CSS 像素）；来自 `screenDetails.screens` 或 `window.screen` 的估计。 */
export interface AudienceScreen {
  /** 屏幕在列表里的稳定序号（0 起）。 */
  index: number;
  label: string;
  isPrimary: boolean;
  /** 虚拟桌面坐标（screenDetails 的 left/top，或 availLeft/availTop）。 */
  left: number;
  top: number;
  width: number;
  height: number;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

/** `window.screen` 的结构子集（避免依赖实验性 DOM 类型）。 */
export interface WindowScreenLike {
  width?: unknown;
  height?: unknown;
  availLeft?: unknown;
  availTop?: unknown;
  availWidth?: unknown;
  availHeight?: unknown;
  isExtended?: unknown;
}

/** `audienceWindowFeatures` 的额外选项。 */
export interface AudienceWindowExtra {
  /** 覆盖窗口宽（默认取屏幕可用宽）。 */
  width?: number;
  /** 覆盖窗口高（默认取屏幕可用高）。 */
  height?: number;
  /** `fullscreen=yes`（部分浏览器支持，全屏失败时仍可用 F 键重试）。 */
  fullscreen?: boolean;
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function positiveSize(value: unknown, fallback: number): number {
  const parsed = finiteNumber(value);
  return parsed !== undefined && parsed > 0 ? Math.round(parsed) : Math.round(fallback);
}

/**
 * 宽松解析真实屏幕列表（`screenDetails.screens` / 手工输入均可）：只保留宽高合法的项，
 * 缺 `avail*` 时用 `left/top/width/height` 兜底；没有任何主屏标记时把第一块当主屏。
 * 非法 / 空输入返回空数组。
 */
export function normalizeAudienceScreens(input: unknown): AudienceScreen[] {
  if (!Array.isArray(input)) return [];
  const screens: AudienceScreen[] = [];
  for (const raw of input.slice(0, 8)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const width = finiteNumber(record.width);
    const height = finiteNumber(record.height);
    const availWidth = finiteNumber(record.availWidth) ?? width;
    const availHeight = finiteNumber(record.availHeight) ?? height;
    const left = finiteNumber(record.left);
    const top = finiteNumber(record.top);
    const availLeft = finiteNumber(record.availLeft) ?? left ?? 0;
    const availTop = finiteNumber(record.availTop) ?? top ?? 0;
    const effectiveWidth = positiveSize(availWidth, 0);
    const effectiveHeight = positiveSize(availHeight, 0);
    if (!effectiveWidth || !effectiveHeight) continue;
    const label = typeof record.label === "string" ? record.label.trim().slice(0, 40) : "";
    screens.push({
      index: screens.length,
      label: label || `屏幕 ${screens.length + 1}`,
      isPrimary: record.isPrimary === true,
      left: Math.round(left ?? availLeft),
      top: Math.round(top ?? availTop),
      width: positiveSize(width, effectiveWidth),
      height: positiveSize(height, effectiveHeight),
      availLeft: Math.round(availLeft),
      availTop: Math.round(availTop),
      availWidth: effectiveWidth,
      availHeight: effectiveHeight,
    });
  }
  if (screens.length && !screens.some((screen) => screen.isPrimary)) screens[0].isPrimary = true;
  return screens;
}

/**
 * 从 `window.screen` 估计屏幕列表（`screenDetails` 不可用 / 未授权时的兜底）：
 * - 未扩展（`isExtended !== true`）→ 只有一块屏；
 * - 已扩展 → 主屏（0,0）+ 当前屏（按 availLeft/availTop 定位）；当前在主屏时副屏估计在右侧。
 *
 * 这是**估计值**：真实位置以 Window Management API 的 `screenDetails.screens` 为准。
 */
export function screensFromWindowScreen(
  screen: WindowScreenLike | null | undefined,
  options: { extended?: boolean } = {},
): AudienceScreen[] {
  const width = positiveSize(screen?.width, 1920);
  const height = positiveSize(screen?.height, 1080);
  const availWidth = positiveSize(screen?.availWidth, width);
  const availHeight = positiveSize(screen?.availHeight, height);
  const availLeft = Math.round(finiteNumber(screen?.availLeft) ?? 0);
  const availTop = Math.round(finiteNumber(screen?.availTop) ?? 0);
  const current: AudienceScreen = {
    index: 0,
    label: "主屏",
    isPrimary: availLeft === 0 && availTop === 0,
    left: availLeft,
    top: availTop,
    width,
    height,
    availLeft,
    availTop,
    availWidth,
    availHeight,
  };
  const extended = options.extended ?? screen?.isExtended === true;
  if (!extended) return [current];
  if (!current.isPrimary) {
    const primary: AudienceScreen = {
      index: 0,
      label: "主屏",
      isPrimary: true,
      left: 0,
      top: 0,
      width,
      height,
      availLeft: 0,
      availTop: 0,
      availWidth,
      availHeight,
    };
    current.index = 1;
    current.label = "副屏";
    return [primary, current];
  }
  const secondary: AudienceScreen = {
    index: 1,
    label: "副屏",
    isPrimary: false,
    left: availWidth,
    top: 0,
    width,
    height,
    availLeft: availWidth,
    availTop: 0,
    availWidth,
    availHeight,
  };
  current.label = "主屏";
  return [current, secondary];
}

/**
 * 按偏好选择观众窗口屏幕：
 * - `primary` → 带主屏标记的屏幕（没有标记时第一块）；
 * - `secondary` → 第一块非主屏（只有一块屏时回退主屏）；
 * - `auto` → 优先副屏（观众窗口不与演讲者控制台挤在同一块屏），否则主屏。
 * 空列表返回 undefined。
 */
export function chooseAudienceScreen(
  screens: readonly AudienceScreen[],
  preference: AudienceScreenPreference,
): AudienceScreen | undefined {
  if (!screens.length) return undefined;
  const primary = screens.find((screen) => screen.isPrimary) ?? screens[0];
  if (preference === "primary") return primary;
  const secondary = screens.find((screen) => !screen.isPrimary);
  if (preference === "secondary") return secondary ?? primary;
  return secondary ?? primary;
}

/** 下一块屏幕的序号（M 键循环）：数量 ≤1 或序号非法时回到 0。 */
export function nextScreenIndex(current: number, screenCount: number): number {
  const count = Number.isFinite(screenCount) ? Math.floor(screenCount) : 0;
  if (count <= 1) return 0;
  if (!Number.isFinite(current)) return 0;
  const normalized = ((Math.trunc(current) % count) + count) % count;
  return (normalized + 1) % count;
}

/**
 * 观众窗口的 `window.open` features：指定屏幕时带上 left/top/width/height，
 * 打开即尽量落在目标屏幕的可用区域；`extra` 可覆盖尺寸或请求 fullscreen。
 */
export function audienceWindowFeatures(screen?: AudienceScreen, extra: AudienceWindowExtra = {}): string {
  const width = Math.max(320, Math.round(extra.width ?? screen?.availWidth ?? 1280));
  const height = Math.max(240, Math.round(extra.height ?? screen?.availHeight ?? 720));
  const features = ["popup=yes", `width=${width}`, `height=${height}`];
  if (screen) {
    features.push(`left=${Math.round(screen.availLeft)}`, `top=${Math.round(screen.availTop)}`);
  }
  features.push("menubar=no", "toolbar=no", "location=no", "status=no", "resizable=yes");
  if (extra.fullscreen) features.push("fullscreen=yes");
  return features.join(",");
}

/** 屏幕的中文描述：`副屏 2/2 · 1920×1080`（单屏时省略序号）。 */
export function audienceScreenLabel(screen?: AudienceScreen, screens: readonly AudienceScreen[] = []): string {
  if (!screen) return "未检测到屏幕";
  const position = screens.findIndex((entry) => entry.index === screen.index);
  const ordinal = position >= 0 ? position + 1 : screen.index + 1;
  const role = screen.isPrimary ? "主屏" : "副屏";
  const total = screens.length > 1 ? ` ${ordinal}/${screens.length}` : "";
  return `${role}${total} · ${screen.availWidth}×${screen.availHeight}`;
}

export interface AudienceScreenStatusInput {
  screens: readonly AudienceScreen[];
  /** 当前观众窗口所在屏幕（未定位到时 undefined）。 */
  screen?: AudienceScreen;
  preference: AudienceScreenPreference;
  /** window = 独立观众窗口；inline = 被拦截后同窗口演示者布局。 */
  mode: "window" | "inline";
  fullscreen?: boolean;
}

/**
 * 演讲者控制台的状态文案（`data-testid="slides-audience-screen"` 的文本）：
 * 独立窗口 / 同窗口兜底 / 未检测到屏幕 / 当前屏幕 + 是否全屏。
 */
export function audienceScreenStatus(input: AudienceScreenStatusInput): string {
  if (input.mode === "inline") return "观众窗口被拦截：使用同窗口演示者布局";
  if (!input.screens.length) return "未检测到屏幕信息";
  if (!input.screen) return "观众窗口未定位到目标屏幕";
  const label = audienceScreenLabel(input.screen, input.screens);
  const single = input.screens.length <= 1 ? "单屏 · " : "观众窗口：";
  return `${single}${label}${input.fullscreen ? " · 全屏" : ""}`;
}

