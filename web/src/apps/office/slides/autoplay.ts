/**
 * 自动放映（Kiosk / auto-play）——纯函数层（Batch 12，无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 语义：
 * - deck 级 `DeckContent.autoPlay` 只是**默认设置**（进入放映时初始化）；
 * - 放映 HUD 里的开启 / 停留秒数 / 循环调整都是运行时状态，**不写库**；
 * - 计时器按页累计停留时长，达到 `intervalSec` 后自动翻页；
 * - 手动翻页 / 空格（放映里的下一页）会**暂停自动计时**，HUD 继续显示进度条与暂停标记；
 * - 隐藏页在进入放映前已被 `visibleSlides` 过滤，因此自动翻页天然跳过隐藏页；
 * - 最后一页：`loop=true` 回到第一页，`loop=false` 停止并标记 `finished`。
 *
 * 本模块只处理状态与文案，真实定时器/键盘绑定在 `presenter-view.tsx`。
 */
import type { DeckAutoPlay } from "./types";

/** HUD 下拉里的预设停留秒数；其余走「自定义」（1–120）。 */
export const AUTO_PLAY_INTERVAL_PRESETS = [3, 5, 10, 20] as const;

/** 每页停留秒数合法范围（与 `server/apps/slides/model.ts` 保持一致）。 */
export const MIN_AUTO_PLAY_INTERVAL = 1;
export const MAX_AUTO_PLAY_INTERVAL = 120;
export const DEFAULT_AUTO_PLAY_INTERVAL = 5;

/** 自动放映计时器的刷新间隔（毫秒）；进度条与 HUD 文案共用。 */
export const AUTO_PLAY_TICK_MS = 100;

/** 一次自动放映的运行时状态（进入放映时由 deck 设置初始化）。 */
export interface AutoPlayRuntime {
  /** 自动放映是否开启（HUD 按钮 / A 键切换）。 */
  enabled: boolean;
  /** 每页停留秒数（1–120）。 */
  intervalSec: number;
  /** 是否循环（false = 仅播一次，最后一页播完停止）。 */
  loop: boolean;
  /** 手动翻页 / 空格后暂停自动计时（进度冻结、HUD 显示「已暂停」）。 */
  paused: boolean;
  /** 当前页已停留的毫秒数（进入页面 / 手动调整后从 0 开始累计，封顶 interval）。 */
  elapsedMs: number;
  /** 仅播一次且在最后一页播完：自动放映结束（再开一次重置）。 */
  finished: boolean;
}

const MIN_ELAPSED_MS = 0;

/** 把任意输入钳制成合法的每页停留秒数（非法回退默认 5 秒）。 */
export function clampAutoPlayInterval(value: unknown): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return DEFAULT_AUTO_PLAY_INTERVAL;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_AUTO_PLAY_INTERVAL;
  return Math.min(MAX_AUTO_PLAY_INTERVAL, Math.max(MIN_AUTO_PLAY_INTERVAL, Math.round(parsed)));
}

/** HUD / 设置面板共用的停留秒数选项（3/5/10/20）。 */
export function autoPlayIntervalOptions(): number[] {
  return [...AUTO_PLAY_INTERVAL_PRESETS];
}

/** 是否落在预设秒数上（决定 HUD 下拉显示预设还是「自定义」）。 */
export function isAutoPlayIntervalPreset(value: unknown): boolean {
  return AUTO_PLAY_INTERVAL_PRESETS.includes(clampAutoPlayInterval(value) as (typeof AUTO_PLAY_INTERVAL_PRESETS)[number]);
}

/**
 * 由 deck 级设置初始化运行时状态（`DeckContent.autoPlay` 缺失 = 默认关闭 / 5 秒 / 循环）。
 * 旧 deck 完全兼容：没有该字段时只是「自动放映默认关闭」。
 */
export function autoPlayState(config?: DeckAutoPlay | null): AutoPlayRuntime {
  const intervalSec = clampAutoPlayInterval(config?.intervalSec);
  return {
    enabled: config?.enabledByDefault === true,
    intervalSec,
    loop: config?.loop !== false,
    paused: false,
    elapsedMs: MIN_ELAPSED_MS,
    finished: false,
  };
}

/** 开关自动放映（开启时重置进度与「已结束」标记；关闭时保留秒数/循环设置）。 */
export function toggleAutoPlay(state: AutoPlayRuntime): AutoPlayRuntime {
  return {
    ...state,
    enabled: !state.enabled,
    paused: false,
    elapsedMs: MIN_ELAPSED_MS,
    finished: false,
  };
}

/** 修改每页停留秒数（钳制到 1–120，并从 0 重新计时当前页）。 */
export function setAutoPlayInterval(state: AutoPlayRuntime, seconds: unknown): AutoPlayRuntime {
  return { ...state, intervalSec: clampAutoPlayInterval(seconds), elapsedMs: MIN_ELAPSED_MS, finished: false };
}

/** 切换循环 / 仅播一次。 */
export function toggleAutoPlayLoop(state: AutoPlayRuntime): AutoPlayRuntime {
  return { ...state, loop: !state.loop, finished: false };
}

/** 手动翻页 / 空格时暂停自动计时（进度冻结，HUD 显示暂停）。 */
export function pauseAutoPlay(state: AutoPlayRuntime): AutoPlayRuntime {
  if (!state.enabled || state.paused) return state;
  return { ...state, paused: true };
}

/** 「继续」自动计时（暂停后从当前进度继续）。 */
export function resumeAutoPlay(state: AutoPlayRuntime): AutoPlayRuntime {
  if (!state.paused) return state;
  return { ...state, paused: false, finished: false };
}

/** 重新开始自动放映（仅播一次播完后）：保留秒数 / 循环设置，进度归零。 */
export function restartAutoPlay(state: AutoPlayRuntime): AutoPlayRuntime {
  return { ...state, enabled: true, paused: false, elapsedMs: MIN_ELAPSED_MS, finished: false };
}

/** 进入新页：进度归零（播放状态、开关与循环设置保留）。 */
export function resetAutoPlayPage(state: AutoPlayRuntime): AutoPlayRuntime {
  if (!state.elapsedMs && !state.finished) return state;
  return { ...state, elapsedMs: MIN_ELAPSED_MS, finished: false };
}

/** 累计停留时间（达到 interval 后封顶，便于进度条显示 100%）。 */
export function tickAutoPlay(state: AutoPlayRuntime, deltaMs: number): AutoPlayRuntime {
  if (!state.enabled || state.paused || state.finished) return state;
  const delta = Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0;
  const cap = state.intervalSec * 1000;
  if (delta === 0 || state.elapsedMs >= cap) return state;
  return { ...state, elapsedMs: Math.min(cap, state.elapsedMs + delta) };
}

/** 仅播一次播完最后一页：停止计时并标记 finished。 */
export function stopAutoPlay(state: AutoPlayRuntime): AutoPlayRuntime {
  if (state.finished) return state;
  return { ...state, elapsedMs: state.intervalSec * 1000, finished: true, paused: false };
}

/** 当前页停留进度（0–1，用于进度条宽度）。 */
export function autoPlayProgress(state: AutoPlayRuntime): number {
  const cap = Math.max(1, state.intervalSec * 1000);
  const value = Number.isFinite(state.elapsedMs) ? state.elapsedMs : 0;
  return Math.min(1, Math.max(0, value / cap));
}

/**
 * 自动计时的进度文案：`2.4 / 5 秒（48%）`；结束时显示 `5 / 5 秒（100%）`。
 * HUD 与演讲者控制台共用，测试直接覆盖文本格式。
 */
export function formatAutoPlayProgress(state: AutoPlayRuntime): string {
  const cap = Math.max(1, state.intervalSec * 1000);
  const elapsed = Math.min(cap, Math.max(0, Number.isFinite(state.elapsedMs) ? state.elapsedMs : 0));
  const seconds = Math.round((elapsed / 1000) * 10) / 10;
  const percent = Math.round((elapsed / cap) * 100);
  return `${seconds} / ${state.intervalSec} 秒（${percent}%）`;
}

/** 状态摘要（HUD title / 演讲者控制台）：`自动放映：开 · 5 秒/页 · 循环 · 已暂停`。 */
export function autoPlaySummary(state: AutoPlayRuntime): string {
  const status = state.finished ? "已结束" : state.paused ? "已暂停" : state.enabled ? "计时中" : "关闭";
  return `自动放映：${state.enabled ? "开" : "关"} · ${state.intervalSec} 秒/页 · ${state.loop ? "循环" : "仅播一次"} · ${status}`;
}

/**
 * 自动翻页后的下一页下标：
 * - 正常前进到 `currentIndex + 1`；
 * - 最后一页：`loop=true` 回到 0，`loop=false` 返回 null（调用方停止自动放映）；
 * - `total <= 0` 或非法页数返回 null；当前下标越界时按边界钳制。
 * 隐藏页不需要在函数内处理：放映使用 `visibleSlides(...)` 过滤后的 deck，页码天然连续。
 */
export function nextAutoPlayIndex(currentIndex: number, total: number, loop: boolean): number | null {
  const pageCount = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  if (pageCount <= 0) return null;
  const current = Number.isFinite(currentIndex) ? Math.min(pageCount - 1, Math.max(0, Math.trunc(currentIndex))) : 0;
  if (current < pageCount - 1) return current + 1;
  return loop ? 0 : null;
}
