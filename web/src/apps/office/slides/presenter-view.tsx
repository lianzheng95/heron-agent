/**
 * 演讲者视图组件（Round 6）。
 *
 * 两种形态：
 * 1. **独立观众窗口**：`window.open` 打开一个 popup，用 `createRoot` 把
 *    `AudienceApp` 挂到 popup 的 DOM 上，只渲染当前页幻灯片（无任何工具条）；
 *    主窗口渲染 `PresenterConsole`（备注 / 计时器 / 下一页预览 / 进度）。
 * 2. **同窗口三栏兜底**：弹窗被浏览器拦截时，主窗口退化为「幻灯片 + 控制台」
 *    的演示者布局，功能与独立窗口一致。
 *
 * 两个窗口通过 `BroadcastChannel`（优先）与 `window.postMessage`（兜底）同步页码；
 * 消息协议与校验在 `presenter.ts`（纯函数，可单测）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { FOCUSABLE_SELECTOR, focusTrapIndex, presentationLiveText } from "./a11y";
import { playbackPlan, scheduleAfterStep } from "./animation";
import {
  AUTO_PLAY_TICK_MS,
  autoPlayIntervalOptions,
  autoPlayProgress,
  autoPlayState,
  autoPlaySummary,
  formatAutoPlayProgress,
  isAutoPlayIntervalPreset,
  nextAutoPlayIndex,
  pauseAutoPlay,
  resetAutoPlayPage,
  restartAutoPlay,
  resumeAutoPlay,
  setAutoPlayInterval,
  stopAutoPlay,
  tickAutoPlay,
  toggleAutoPlay,
  toggleAutoPlayLoop,
  type AutoPlayRuntime,
} from "./autoplay";
import { SlideSurface } from "./element-view";
import { hitTestElementLink } from "./links";
import { pageNumberAt, showSlideNumbers } from "./numbering";
import {
  AUDIENCE_SCREEN_PREFERENCES,
  AUDIENCE_SCREEN_PREFERENCE_LABELS,
  PRESENTER_CHANNEL,
  PRESENTER_TIMER_TICK_MS,
  audienceScreenStatus,
  audienceWindowFeatures,
  chooseAudienceScreen,
  clampSlideIndex,
  createPresenterMessage,
  createTimer,
  formatTimer,
  nextScreenIndex,
  nextSlideIndex,
  normalizeAudienceScreens,
  pauseTimer,
  previousSlideIndex,
  progressLabel,
  resetTimer,
  resolvePresenterMessage,
  screensFromWindowScreen,
  startTimer,
  timerButtonState,
  timerElapsedMs,
  validatePresenterMessage,
  type AudienceScreen,
  type AudienceScreenPreference,
  type PresenterMessage,
  type PresenterTimerState,
} from "./presenter";
import {
  NOTES_FONT_DEFAULT,
  NOTES_FONT_LABELS,
  NOTES_FONT_OPTIONS,
  notesFontClass,
  notesPanelSummary,
  notesScrollSync,
  toggleNotesCollapsed,
  type NotesFontSize,
} from "./notes";
import {
  LASER_TRAIL_TTL_MS,
  PRESENTATION_SHORTCUT_HINT,
  addLaserPoint,
  createPresentationControls,
  createPresentationTimer,
  laserTrailOpacity,
  presentationSyncState,
  presentationTimerText,
  pruneLaserTrail,
  resolvePresentationKey,
  sanitizePresentationSync,
  toggleBlackScreen,
  toggleLaserPointer,
  togglePaused,
  toggleTimerVisible,
  type LaserPoint,
  type PresentationControls,
} from "./presentation";
import type { DeckContent } from "./types";
import { ShortcutOverlay } from "./shortcut-overlay";

/** 观众窗口的基础样式（slides.css 之外的兜底；会被主窗口样式覆盖/补充）。 */
const AUDIENCE_BASE_CSS = `
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
  #heron-audience-root { width: 100%; height: 100%; }
  .slides-audience { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; background: #000; }
  .slides-audience-scale { position: relative; box-shadow: 0 0 0 1px rgba(255,255,255,0.08); }
`;

/** 把主窗口的样式（Vite/打包后的 <style> 与 <link>）复制到观众窗口，保证画布渲染一致。 */
function copyStyles(target: Document): void {
  for (const node of Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))) {
    try {
      if (node.tagName === "STYLE") {
        const style = target.createElement("style");
        style.textContent = node.textContent ?? "";
        target.head.appendChild(style);
      } else if (node.tagName === "LINK") {
        const link = target.createElement("link");
        link.rel = "stylesheet";
        link.href = (node as HTMLLinkElement).href;
        target.head.appendChild(link);
      }
    } catch {
      // 单个样式节点复制失败不影响放映（AUDIENCE_BASE_CSS 仍能保证全屏布局）。
    }
  }
}

/** 观众窗口的 React 根；Presenter 用它更新/关闭观众视图。 */
export interface AudienceWindowMount {
  /** 卸载 React 根（不关闭窗口本身）。 */
  unmount: () => void;
}

/**
 * 把观众视图挂载到已打开的 popup 窗口。返回 null 表示挂载失败（调用方退化为同窗口）。
 * 必须传入由用户手势同步 `window.open` 得到的窗口；否则可能被拦截。
 */
export function mountAudienceWindow(
  popup: Window,
  deck: DeckContent,
  title: string,
  sessionId: string,
  startIndex: number,
): AudienceWindowMount | null {
  try {
    const doc = popup.document;
    doc.title = `${title} · 放映`;
    const base = doc.createElement("style");
    base.setAttribute("data-heron-audience", "1");
    base.textContent = AUDIENCE_BASE_CSS;
    doc.head.appendChild(base);
    copyStyles(doc);
    const container = doc.createElement("div");
    container.id = "heron-audience-root";
    doc.body.innerHTML = "";
    doc.body.appendChild(container);
    const root: Root = createRoot(container);
    root.render(
      <AudienceApp
        deck={deck}
        title={title}
        sessionId={sessionId}
        startIndex={startIndex}
        onExitRequest={() => {
          try {
            popup.close();
          } catch {
            // 窗口可能已经被用户关闭。
          }
        }}
      />,
    );
    return { unmount: () => root.unmount() };
  } catch {
    return null;
  }
}

/** 观众窗口的 window.open 名字（重复打开会复用同一个窗口）。 */
export const AUDIENCE_WINDOW_NAME = "heron-slides-audience";

/** 同步检测屏幕（window.screen 估计；screenDetails 的真实列表由 Presenter 异步补齐）。 */
export function detectAudienceScreens(): AudienceScreen[] {
  try {
    return screensFromWindowScreen(window.screen);
  } catch {
    return [];
  }
}

/** 把已打开的观众窗口移动到目标屏幕的可用区域（浏览器可能忽略跨界 moveTo，尽力而为）。 */
export function placeAudienceWindow(popup: Window | null, screen?: AudienceScreen | null): boolean {
  if (!popup || popup.closed || !screen) return false;
  const width = Math.round(screen.availWidth);
  const height = Math.round(screen.availHeight);
  try {
    popup.moveTo(Math.round(screen.availLeft), Math.round(screen.availTop));
  } catch {
    // 部分浏览器禁止脚本移动窗口；window.open 的 left/top features 仍是主要定位手段。
  }
  try {
    popup.resizeTo(width, height);
  } catch {
    // 同上。
  }
  try {
    // resizeTo 被忽略的环境（个别 Electron / 嵌入式 WebView）再尝试直写 outerWidth/outerHeight；
    // 标准里两者是只读 getter，写入会抛异常，统一吞掉（定位仍以 window.open features 为准）。
    const sized = popup as unknown as { outerWidth: number; outerHeight: number };
    if (sized.outerWidth !== width) sized.outerWidth = width;
    if (sized.outerHeight !== height) sized.outerHeight = height;
  } catch {
    // 只读属性 / 不支持时忽略。
  }
  return true;
}

/** 请求观众窗口全屏（尽量在用户手势内调用；返回 Promise 便于 UI 显示失败提示）。 */
export function requestAudienceFullscreen(popup: Window | null): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (!popup || popup.closed) {
        resolve(false);
        return;
      }
      const element = popup.document?.documentElement;
      if (!element || typeof element.requestFullscreen !== "function") {
        resolve(false);
        return;
      }
      const result = element.requestFullscreen();
      if (result && typeof result.then === "function") {
        result.then(() => resolve(true)).catch(() => resolve(false));
      } else {
        resolve(true);
      }
    } catch {
      resolve(false);
    }
  });
}

/** 退出观众窗口全屏（幂等）。 */
export function exitAudienceFullscreen(popup: Window | null): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (!popup || popup.closed) {
        resolve();
        return;
      }
      const doc = popup.document;
      if (!doc?.fullscreenElement) {
        resolve();
        return;
      }
      const result = doc.exitFullscreen();
      if (result && typeof result.then === "function") result.then(() => resolve()).catch(() => resolve());
      else resolve();
    } catch {
      resolve();
    }
  });
}

/** 观众窗口是否处于全屏（跨窗口读取可能抛异常，统一返回 false）。 */
export function audienceWindowFullscreen(popup: Window | null): boolean {
  try {
    return Boolean(popup && !popup.closed && popup.document?.fullscreenElement);
  } catch {
    return false;
  }
}

/**
 * 尝试打开观众窗口（必须由用户手势同步调用，例如按钮点击/按键处理）。
 * Batch 9：按屏幕偏好把窗口直接开到目标屏幕（features 带 left/top/width/height）。
 */
export function openAudienceWindow(title: string, preference: AudienceScreenPreference = "auto"): Window | null {
  try {
    const screens = detectAudienceScreens();
    const screen = chooseAudienceScreen(screens, preference);
    const popup = window.open("", AUDIENCE_WINDOW_NAME, audienceWindowFeatures(screen));
    if (!popup) return null;
    popup.document.title = `${title} · 放映`;
    placeAudienceWindow(popup, screen);
    popup.focus();
    return popup;
  } catch {
    return null;
  }
}

/** 用 BroadcastChannel（可用时）监听跨窗口消息；返回清理函数与发送函数。 */
export function watchPresenterChannel(
  onMessage: (message: PresenterMessage) => void,
): { post: (message: PresenterMessage) => void; stop: () => void } {
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(PRESENTER_CHANNEL) : null;
  const onWindowMessage = (event: MessageEvent): void => {
    // postMessage 兜底通道：只接受本协议消息。
    const message = validatePresenterMessage(event.data);
    if (message) onMessage(message);
  };
  if (channel) channel.onmessage = (event: MessageEvent) => {
    const message = validatePresenterMessage(event.data);
    if (message) onMessage(message);
  };
  window.addEventListener("message", onWindowMessage);
  return {
    post: (message) => {
      try {
        channel?.postMessage(message);
      } catch {
        // 通道关闭 / 被禁用时忽略。
      }
    },
    stop: () => {
      try {
        channel?.close();
      } catch {
        // ignore
      }
      window.removeEventListener("message", onWindowMessage);
    },
  };
}

export interface AudienceAppProps {
  deck: DeckContent;
  title: string;
  sessionId: string;
  startIndex: number;
  onExitRequest: () => void;
}

/**
 * 观众窗口内容：全屏只显示当前页，不显示备注/进度/按钮。
 * 监听页码消息（BroadcastChannel / postMessage）并跟随演讲者翻页；Esc 请求退出。
 */
export function AudienceApp({ deck, title, sessionId, startIndex, onExitRequest }: AudienceAppProps) {
  const total = deck.slides.length;
  const [index, setIndex] = useState(() => clampSlideIndex(startIndex, total));
  const [size, setSize] = useState({ width: window.innerWidth || 1280, height: window.innerHeight || 720 });
  /** Batch 3：从演讲者窗口同步过来的放映控制状态（黑屏 / 激光笔）。 */
  const [presentation, setPresentation] = useState<{ blackScreen: boolean; laser: boolean; trail: LaserPoint[] }>({
    blackScreen: false,
    laser: false,
    trail: [],
  });
  const indexRef = useRef(index);
  indexRef.current = index;
  /** Batch 10：观众窗口里的幻灯片缩放框（点击链接按它换算画布坐标）。 */
  const scaleRef = useRef<HTMLDivElement | null>(null);
  const audienceSource = `${sessionId}:audience`;
  const presenterSource = `${sessionId}:presenter`;

  useEffect(() => {
    const watcherRef: { current: null | { post: (message: PresenterMessage) => void } } = { current: null };
    const send = (message: PresenterMessage): void => {
      watcherRef.current?.post(message);
      try {
        window.opener?.postMessage(message, "*");
      } catch {
        // 跨窗口引用失效时忽略。
      }
    };
    const onMessage = (message: PresenterMessage): void => {
      if (message.source === audienceSource) return; // 忽略自己发出的消息
      // 放映控制状态（黑屏 / 激光轨迹）与页码分开处理：state 消息会同时携带两者。
      const sync = message.presentation ? sanitizePresentationSync(message.presentation) : undefined;
      if (sync) {
        setPresentation({ blackScreen: sync.blackScreen, laser: sync.laser, trail: sync.laserTrail });
      }
      const resolved = resolvePresenterMessage(message, audienceSource);
      if (!resolved) return;
      if (resolved.action === "exit") {
        onExitRequest();
        return;
      }
      if (message.source && message.source !== presenterSource) return;
      setIndex(clampSlideIndex(resolved.index, total));
    };
    const watcher = watchPresenterChannel(onMessage);
    watcherRef.current = watcher;
    try {
      window.opener?.postMessage(createPresenterMessage("hello", { source: audienceSource }), "*");
    } catch {
      // ignore
    }
    const onResize = (): void => setSize({ width: window.innerWidth || 1280, height: window.innerHeight || 720 });
    // Batch 10：观众窗口点击带链接元素 → 跳页（广播回演讲者窗口）或打开网址；
    // 键盘翻页逻辑不受影响（点击只处理命中链接的元素）。
    const onLinkClick = (event: MouseEvent): void => {
      const frame = scaleRef.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const currentSlide = deck.slides[clampSlideIndex(indexRef.current, total)];
      if (!currentSlide) return;
      const x = ((event.clientX - rect.left) / rect.width) * deck.size.width;
      const y = ((event.clientY - rect.top) / rect.height) * deck.size.height;
      const link = hitTestElementLink(currentSlide, x, y);
      if (!link) return;
      event.stopPropagation();
      event.preventDefault();
      if (link.kind === "url") {
        window.open(link.url, "_blank", "noopener,noreferrer");
        return;
      }
      const target = deck.slides.findIndex((entry) => entry.id === link.slideId);
      if (target < 0) return;
      setIndex(target);
      send(createPresenterMessage("goto", { index: target, total, source: audienceSource }));
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        send(createPresenterMessage("exit", { source: audienceSource }));
        onExitRequest();
        return;
      }
      // Batch 9：观众窗口自己也能按 F 切换全屏（这里的按键是真实用户手势，成功率最高）。
      if (event.key.length === 1 && event.key.toLowerCase() === "f") {
        event.preventDefault();
        try {
          if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
          else void document.documentElement.requestFullscreen().catch(() => undefined);
        } catch {
          // 浏览器不支持 / 被策略拒绝时忽略。
        }
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        const next = nextSlideIndex(indexRef.current, total);
        setIndex(next);
        send(createPresenterMessage("goto", { index: next, total, source: audienceSource }));
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        const previous = previousSlideIndex(indexRef.current, total);
        setIndex(previous);
        send(createPresenterMessage("goto", { index: previous, total, source: audienceSource }));
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKeyDown);
    scaleRef.current?.addEventListener("click", onLinkClick);
    return () => {
      watcher.stop();
      watcherRef.current = null;
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKeyDown);
      scaleRef.current?.removeEventListener("click", onLinkClick);
    };
  }, [audienceSource, deck, onExitRequest, presenterSource, sessionId, total]);

  const slide = deck.slides[clampSlideIndex(index, total)];
  const scale = useMemo(() => {
    if (!slide) return 1;
    return Math.max(0.05, Math.min(size.width / deck.size.width, size.height / deck.size.height));
  }, [deck.size.height, deck.size.width, size.height, size.width, slide]);

  if (!slide) return null;
  const animatedIds = new Set(slide.elements.filter((element) => element.animation).map((element) => element.id));
  return (
    <div className="slides-audience" data-testid="slides-audience" aria-label={`${title} 放映`}>
      <div
        className="slides-audience-scale"
        ref={scaleRef}
        style={{ width: deck.size.width * scale, height: deck.size.height * scale, overflow: "hidden" }}
      >
        <div
          key={slide.id}
          className={`slides-transition-wrap slide-trans-${slide.transition}`}
          style={{ width: deck.size.width, height: deck.size.height, transform: `scale(${scale})`, transformOrigin: "top left" }}
        >
          <SlideSurface
            slide={slide}
            theme={deck.theme}
            width={deck.size.width}
            height={deck.size.height}
            animation={{ started: animatedIds, playKey: index }}
            pageNumber={pageNumberAt(deck, clampSlideIndex(index, total))}
            showPageNumber={showSlideNumbers(deck)}
          />
        </div>
        {presentation.laser && (
          <div className="slides-laser-pointer" data-testid="slides-audience-laser" aria-hidden>
            {presentation.trail.map((point, pointIndex) => (
              <span
                className="slides-laser-dot"
                data-testid="slides-audience-laser-dot"
                key={`${point.at}-${pointIndex}`}
                style={{
                  left: `${point.x * 100}%`,
                  top: `${point.y * 100}%`,
                  opacity: laserTrailOpacity(point, Date.now(), LASER_TRAIL_TTL_MS),
                }}
              />
            ))}
          </div>
        )}
        {presentation.blackScreen && <div className="slides-black-screen" data-testid="slides-audience-black" aria-label="黑屏中" />}
      </div>
    </div>
  );
}

export interface PresenterPresentationBridge {
  controls: PresentationControls;
  /** 放映计时文本（MM:SS / H:MM:SS）。 */
  clockText: string;
  onToggleBlackScreen: () => void;
  onToggleLaserPointer: () => void;
  onToggleTimerVisible: () => void;
  onTogglePause: () => void;
  /** Batch 12：自动放映状态（演讲者控制台同步显示进度与暂停/结束状态）。 */
  autoPlay?: PresenterAutoPlayBridge;
}

/** Batch 12：自动放映状态桥（Presenter → PresenterConsole）。 */
export interface PresenterAutoPlayBridge {
  enabled: boolean;
  intervalSec: number;
  loop: boolean;
  paused: boolean;
  finished: boolean;
  /** 当前页停留进度 0–1。 */
  progress: number;
  /** 进度文案（`2.4 / 5 秒（48%）`）。 */
  progressText: string;
  /** 状态摘要（开关 / 秒数 / 循环 / 计时中）。 */
  summary: string;
  onToggle: () => void;
  onIntervalChange: (seconds: number) => void;
  onToggleLoop: () => void;
}

/** Batch 9：演讲者多屏 / 观众窗口状态（Presenter → PresenterConsole）。 */
export interface AudienceScreenBridge {
  /** 检测到的屏幕列表（可能只有 window.screen 估计的 1–2 块）。 */
  screens: AudienceScreen[];
  /** 观众窗口当前所在屏幕（未定位到时 undefined）。 */
  screen?: AudienceScreen;
  preference: AudienceScreenPreference;
  /** window = 独立观众窗口；inline = 弹窗被拦截后的同窗口演示者布局。 */
  mode: "window" | "inline";
  fullscreen: boolean;
  /** 最近一次屏幕切换 / 全屏尝试的中文提示（失败原因等）。 */
  hint: string;
  onPreferenceChange: (preference: AudienceScreenPreference) => void;
  onToggleFullscreen: () => void;
  onMoveToNextScreen: () => void;
}

export interface PresenterConsoleProps {
  deck: DeckContent;
  index: number;
  timer: PresenterTimerState;
  now: number;
  mode: "window" | "inline";
  onStartTimer: () => void;
  onPauseTimer: () => void;
  onResetTimer: () => void;
  onPrev: () => void;
  onNext: () => void;
  onExit: () => void;
  /** Batch 3：放映控制状态（黑屏 / 激光笔 / 计时 / 暂停），与主窗口同步。 */
  presentation?: PresenterPresentationBridge;
  /** Batch 9：观众窗口屏幕 / 全屏 / 多屏状态。 */
  audienceScreen?: AudienceScreenBridge;
}

/**
 * 演讲者控制台：当前页备注、计时器（开始/暂停/重置）、下一页预览与进度。
 * 独立窗口模式下显示在主窗口；弹窗被拦截时作为同窗口兜底布局的侧栏。
 */
export function PresenterConsole({
  deck,
  index,
  timer,
  now,
  mode,
  onStartTimer,
  onPauseTimer,
  onResetTimer,
  onPrev,
  onNext,
  onExit,
  presentation,
  audienceScreen,
}: PresenterConsoleProps) {
  const total = deck.slides.length;
  const slide = deck.slides[clampSlideIndex(index, total)];
  const nextIndex = index + 1 < total ? index + 1 : null;
  const nextSlide = nextIndex === null ? null : deck.slides[nextIndex];
  const previewWidth = 232;
  const previewScale = previewWidth / Math.max(1, deck.size.width);
  const elapsed = timerElapsedMs(timer, now);
  // Batch 15：计时器按钮状态（开始 / 暂停继续 / 重置）与备注视图增强（字号 / 折叠 / 滚动同步）。
  const timerButtons = timerButtonState(timer, now);
  const [notesFont, setNotesFont] = useState<NotesFontSize>(NOTES_FONT_DEFAULT);
  const [notesCollapsed, setNotesCollapsed] = useState(false);
  const notesBodyRef = useRef<HTMLDivElement | null>(null);
  const previousNotesSlideRef = useRef<string | undefined>(undefined);
  const slideId = slide?.id;
  useEffect(() => {
    const node = notesBodyRef.current;
    const sync = notesScrollSync(previousNotesSlideRef.current, slideId, node?.scrollTop ?? 0);
    if (node && sync.changed) node.scrollTop = sync.scrollTop;
    previousNotesSlideRef.current = slideId;
  }, [slideId, notesCollapsed]);
  const screenStatus = audienceScreen
    ? audienceScreenStatus({
        screens: audienceScreen.screens,
        screen: audienceScreen.screen,
        preference: audienceScreen.preference,
        mode: audienceScreen.mode,
        fullscreen: audienceScreen.fullscreen,
      })
    : "";
  return (
    <aside className="slides-presenter-console" data-testid="slides-presenter-console" aria-label="演讲者控制台">
      <header className="slides-presenter-console-head">
        <strong>演讲者视图</strong>
        <span className="slides-presenter-progress" data-testid="slides-presenter-progress">
          {progressLabel(index, total)}
        </span>
        <span className="office-hint slides-presenter-mode">{mode === "window" ? "观众窗口放映中" : "同窗口演示者布局"}</span>
      </header>

      {/* Batch 16：屏幕阅读器 live region——换页 / 自动放映状态变化时礼貌播报。 */}
      <p
        className="slides-sr-only"
        data-testid="slides-presenter-live"
        aria-live="polite"
        aria-atomic="true"
      >
        {presentationLiveText({ index, total, autoPlaySummary: presentation?.autoPlay?.summary })}
      </p>

      {audienceScreen && (
        <section className="slides-presenter-audience-screen" aria-label="观众窗口屏幕">
          <header>
            <h4>观众窗口</h4>
            <span
              className="slides-presenter-audience-status"
              data-testid="slides-audience-screen"
              data-screen-mode={audienceScreen.mode}
              data-screen-count={audienceScreen.screens.length}
              data-screen-index={audienceScreen.screen?.index ?? -1}
              data-screen-fullscreen={audienceScreen.fullscreen ? "1" : "0"}
              title="观众窗口当前所在屏幕与状态（F 全屏，M 移到下一屏）"
            >
              {screenStatus}
            </span>
          </header>
          <div className="slides-presenter-audience-actions">
            <label className="slides-presenter-audience-field" title="把观众窗口放到哪块屏幕">
              <span>屏幕</span>
              <select
                className="office-select"
                data-testid="slides-audience-screen-select"
                aria-label="观众窗口屏幕"
                value={audienceScreen.preference}
                onChange={(event) => audienceScreen.onPreferenceChange(event.target.value as AudienceScreenPreference)}
              >
                {AUDIENCE_SCREEN_PREFERENCES.map((preference) => (
                  <option key={preference} value={preference}>
                    {AUDIENCE_SCREEN_PREFERENCE_LABELS[preference]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={`office-btn ghost ${audienceScreen.fullscreen ? "active" : ""}`}
              data-testid="slides-audience-fullscreen"
              title="观众窗口全屏 / 退出全屏（F）"
              aria-label="切换观众窗口全屏"
              aria-pressed={audienceScreen.fullscreen}
              onClick={audienceScreen.onToggleFullscreen}
            >
              {audienceScreen.fullscreen ? "退出全屏" : "全屏"}
            </button>
            <button
              type="button"
              className="office-btn ghost"
              data-testid="slides-audience-screen-next"
              title="把观众窗口移到下一块屏幕（M）"
              aria-label="观众窗口移到下一屏"
              disabled={audienceScreen.screens.length <= 1}
              onClick={audienceScreen.onMoveToNextScreen}
            >
              移到下一屏
            </button>
          </div>
          <p className="office-hint slides-presenter-audience-hint" data-testid="slides-audience-screen-hint">
            {audienceScreen.hint ||
              (audienceScreen.screens.length > 1
                ? `检测到 ${audienceScreen.screens.length} 块屏幕：F 全屏 · M 移到下一屏`
                : "单屏：观众窗口会跟随当前屏幕；浏览器不支持多屏检测时只显示估计结果")}
          </p>
        </section>
      )}

      <section className="slides-presenter-timer-panel" data-testid="slides-presenter-timer-panel" data-state={timer.running ? "running" : timerButtons.elapsedMs > 0 ? "paused" : "idle"}>
        <div className="slides-presenter-timer" data-testid="slides-presenter-timer" aria-live="off" data-running={timer.running ? "1" : "0"}>
          {formatTimer(elapsed)}
        </div>
        <span className="office-hint slides-presenter-timer-state" data-testid="slides-presenter-timer-state">
          {timerButtons.stateLabel}
        </span>
        <div className="slides-presenter-timer-actions">
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-presenter-timer-start"
            aria-label="开始/继续计时"
            title="开始/继续计时"
            onClick={onStartTimer}
            disabled={!timerButtons.canStart}
          >
            ▶ {timerButtons.startLabel}
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-presenter-timer-pause"
            aria-label="暂停计时"
            title="暂停计时"
            onClick={onPauseTimer}
            disabled={!timerButtons.canPause}
          >
            ⏸ {timerButtons.pauseLabel}
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-presenter-timer-reset"
            aria-label="重置计时器"
            title="重置计时器（暂停并归零）"
            onClick={onResetTimer}
            disabled={!timerButtons.canReset}
          >
            ↺ 重置
          </button>
        </div>
      </section>

      <section
        className={`slides-presenter-notes-panel ${notesCollapsed ? "collapsed" : ""}`}
        data-testid="slides-presenter-notes"
        aria-label="当前页备注"
        data-collapsed={notesCollapsed ? "1" : "0"}
        data-notes-font={notesFont}
      >
        <header className="slides-presenter-notes-head">
          <h4 data-testid="slides-presenter-notes-title">
            {notesPanelSummary({ collapsed: notesCollapsed, font: notesFont, hasNotes: Boolean(slide?.notes.trim()) })}
          </h4>
          <label className="slides-presenter-notes-font-field" title="备注字号（小 / 中 / 大）">
            <span className="office-hint">字号</span>
            <select
              className="office-select"
              data-testid="slides-notes-font"
              aria-label="备注字号"
              value={notesFont}
              onChange={(event) => setNotesFont(event.target.value as NotesFontSize)}
            >
              {NOTES_FONT_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {NOTES_FONT_LABELS[option.id]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-presenter-notes-toggle"
            aria-label={notesCollapsed ? "展开备注" : "收起备注"}
            aria-expanded={!notesCollapsed}
            title={notesCollapsed ? "展开当前页备注" : "收起当前页备注"}
            onClick={() => setNotesCollapsed((value) => toggleNotesCollapsed(value))}
          >
            {notesCollapsed ? "展开" : "收起"}
          </button>
        </header>
        {!notesCollapsed && (
          <div
            className={`slides-presenter-notes-body ${notesFontClass(notesFont)}`}
            data-testid="slides-presenter-notes-body"
            data-font-size={notesFont}
            ref={notesBodyRef}
          >
            <p>{slide?.notes.trim() || "（这一页还没有备注）"}</p>
          </div>
        )}
      </section>

      <section className="slides-presenter-next-panel" data-testid="slides-presenter-next" aria-label="下一页预览">
        <h4>下一页预览</h4>
        {nextSlide ? (
          <div
            className="slides-presenter-next-frame"
            style={{ width: previewWidth, height: Math.round(deck.size.height * previewScale) }}
          >
            <div
              style={{
                width: deck.size.width,
                height: deck.size.height,
                transform: `scale(${previewScale})`,
                transformOrigin: "top left",
              }}
            >
              <SlideSurface slide={nextSlide} theme={deck.theme} width={deck.size.width} height={deck.size.height} />
            </div>
          </div>
        ) : (
          <p className="office-hint">已是最后一页</p>
        )}
      </section>

      {presentation && (
        <section className="slides-presenter-presentation" data-testid="slides-presenter-presentation" aria-label="放映控制">
          <header>
            <h4>放映控制</h4>
            <span className="office-hint" data-testid="slides-presenter-controls-state">
              {presentation.controls.blackScreen ? "黑屏中" : "画面正常"} · 激光笔{presentation.controls.laser ? "开" : "关"} · 计时
              {presentation.controls.timerVisible ? `显示 ${presentation.clockText}` : "已隐藏"} ·
              {presentation.controls.paused ? "已暂停" : "计时中"}
            </span>
          </header>
          <div className="slides-presenter-presentation-actions">
            <button
              type="button"
              className={`office-btn ghost ${presentation.controls.blackScreen ? "active" : ""}`}
              data-testid="slides-presenter-black"
              title="黑屏（B）"
              aria-label="切换黑屏"
              aria-pressed={presentation.controls.blackScreen}
              onClick={presentation.onToggleBlackScreen}
            >
              {presentation.controls.blackScreen ? "恢复画面" : "黑屏"}
            </button>
            <button
              type="button"
              className={`office-btn ghost ${presentation.controls.laser ? "active" : ""}`}
              data-testid="slides-presenter-laser"
              title="激光笔（L）"
              aria-label="切换激光笔"
              aria-pressed={presentation.controls.laser}
              onClick={presentation.onToggleLaserPointer}
            >
              激光笔
            </button>
            <button
              type="button"
              className={`office-btn ghost ${presentation.controls.timerVisible ? "active" : ""}`}
              data-testid="slides-presenter-timer-toggle"
              title="显示/隐藏放映计时（T）"
              aria-label="显示或隐藏放映计时"
              aria-pressed={presentation.controls.timerVisible}
              onClick={presentation.onToggleTimerVisible}
            >
              计时
            </button>
            <button
              type="button"
              className={`office-btn ghost ${presentation.controls.paused ? "active" : ""}`}
              data-testid="slides-presenter-pause"
              title="暂停/继续放映计时（S）"
              aria-label="暂停或继续放映计时"
              aria-pressed={presentation.controls.paused}
              onClick={presentation.onTogglePause}
            >
              {presentation.controls.paused ? "继续计时" : "暂停计时"}
            </button>
            <span className="slides-presenter-present-clock" data-testid="slides-presenter-present-timer">
              {presentation.clockText}
            </span>
          </div>
          {/* Batch 12：自动放映状态同步（HUD / A 键的临时调整实时显示在控制台）。 */}
          {presentation.autoPlay && (
            <div
              className={`slides-presenter-autoplay ${presentation.autoPlay.paused ? "paused" : ""} ${presentation.autoPlay.finished ? "finished" : ""}`}
              data-testid="slides-presenter-autoplay"
              data-enabled={presentation.autoPlay.enabled ? "1" : "0"}
              data-paused={presentation.autoPlay.paused ? "1" : "0"}
              data-finished={presentation.autoPlay.finished ? "1" : "0"}
            >
              <span className="office-hint" data-testid="slides-presenter-autoplay-state">
                {presentation.autoPlay.summary}
              </span>
              {presentation.autoPlay.enabled && (
                <>
                  <div
                    className="slides-autoplay-progress"
                    data-testid="slides-presenter-autoplay-progress"
                    role="progressbar"
                    aria-label="自动放映当前页停留进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(presentation.autoPlay.progress * 100)}
                  >
                    <span className="slides-autoplay-progress-fill" style={{ width: `${Math.round(presentation.autoPlay.progress * 100)}%` }} />
                  </div>
                  <span className="office-hint" data-testid="slides-presenter-autoplay-text">
                    {presentation.autoPlay.progressText}
                  </span>
                </>
              )}
              {presentation.autoPlay.enabled && (
                <>
                  <select
                    className="office-select"
                    data-testid="slides-presenter-autoplay-interval"
                    aria-label="自动放映每页停留秒数"
                    value={String(presentation.autoPlay.intervalSec)}
                    onChange={(event) => presentation.autoPlay?.onIntervalChange(Number(event.target.value))}
                  >
                    {autoPlayIntervalOptions().map((seconds) => (
                      <option key={seconds} value={seconds}>
                        {seconds} 秒/页
                      </option>
                    ))}
                    {!isAutoPlayIntervalPreset(presentation.autoPlay.intervalSec) && (
                      <option value={presentation.autoPlay.intervalSec}>{presentation.autoPlay.intervalSec} 秒/页</option>
                    )}
                  </select>
                  <button
                    type="button"
                    className="office-btn ghost"
                    data-testid="slides-presenter-autoplay-loop"
                    title="循环播放 / 仅播一次（与放映 HUD 同步）"
                    aria-label="切换循环播放或仅播一次"
                    aria-pressed={presentation.autoPlay.loop}
                    onClick={presentation.autoPlay.onToggleLoop}
                  >
                    {presentation.autoPlay.loop ? "循环" : "仅播一次"}
                  </button>
                </>
              )}
              <button
                type="button"
                className={`office-btn ghost ${presentation.autoPlay.enabled ? "active" : ""}`}
                data-testid="slides-presenter-autoplay-toggle"
                title="自动放映开关（A）：临时调整不写库"
                aria-label="切换自动放映"
                aria-pressed={presentation.autoPlay.enabled}
                onClick={presentation.autoPlay.onToggle}
              >
                {presentation.autoPlay.enabled
                  ? presentation.autoPlay.finished
                    ? "重新自动放映"
                    : presentation.autoPlay.paused
                      ? "继续自动放映"
                      : "关闭自动放映"
                  : "开启自动放映"}
              </button>
            </div>
          )}
        </section>
      )}

      <footer className="slides-presenter-console-actions">
        <button type="button" className="office-btn ghost" title="上一页（←）" aria-label="上一页" onClick={onPrev}>
          ← 上一页
        </button>
        <button type="button" className="office-btn ghost" title="下一页（→ / 空格）" aria-label="下一页" onClick={onNext} disabled={nextIndex === null}>
          下一页 →
        </button>
        <button type="button" className="office-btn ghost danger" title="退出放映（Esc）" aria-label="退出放映" onClick={onExit}>
          退出放映
        </button>
      </footer>
    </aside>
  );
}

// ============================================================ 放映 / 演讲者视图

export interface PresenterProps {
  deck: DeckContent;
  startIndex: number;
  onExit: () => void;
  /** 演示标题（观众窗口标题 / 控制台展示）。 */
  title?: string;
  /** 初始是否打开演讲者视图（编辑器顶栏「演讲者视图」按钮进入时为 true）。 */
  presenterMode?: boolean;
  /** 编辑器按钮同步 `window.open` 得到的观众窗口；null 表示没有/被拦截。 */
  audienceWindow?: Window | null;
  /** Batch 5：放映 HUD 里的录制入口（由编辑器注入，与顶栏共用同一个录制会话）。 */
  recordControls?: ReactNode;
}

function makeSessionId(): string {
  const cryptoApi = typeof crypto !== "undefined" ? crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `heron-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

/**
 * 放映模式组件：全屏幻灯片 + 键盘翻页 + 动画时间轴；按 P 打开演讲者视图。
 * 演讲者视图的观众窗口由 `mountAudienceWindow` 挂载，主窗口渲染 `PresenterConsole`。
 */
export function Presenter({ deck, startIndex, onExit, title = "在线演示", presenterMode = false, audienceWindow = null, recordControls = null }: PresenterProps) {
  const [index, setIndex] = useState(() => Math.max(0, Math.min(deck.slides.length - 1, startIndex)));
  const [showNotes, setShowNotes] = useState(false);
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  /** 已经「开始播放」的动画步数（0 = 都还没出现）。 */
  const [startedCount, setStartedCount] = useState(0);
  /** 变化时让 SlideSurface 重新挂载，重启动画。 */
  const [playKey, setPlayKey] = useState(0);
  /** 演讲者视图是否打开（独立观众窗口或同窗口兜底）。 */
  const [presenterOpen, setPresenterOpen] = useState(presenterMode);
  /** 独立观众窗口；为 null 时演讲者视图退化为同窗口布局。 */
  const [audienceWin, setAudienceWin] = useState<Window | null>(audienceWindow);
  /** 演讲计时器（打开演讲者视图自动开始）。 */
  const [timer, setTimer] = useState<PresenterTimerState>(() => startTimer(createTimer()));
  const [now, setNow] = useState(() => Date.now());
  /** Batch 3：放映控制状态（黑屏 / 激光笔 / 计时 / 暂停）与放映计时。 */
  const [controls, setControls] = useState<PresentationControls>(() => createPresentationControls());
  const [presentTimer, setPresentTimer] = useState<PresenterTimerState>(() => createPresentationTimer());
  const [laserTrail, setLaserTrail] = useState<LaserPoint[]>([]);
  /**
   * Batch 12：自动放映运行时状态（进入放映时用 deck.autoPlay 初始化）。
   * HUD 的开启 / 停留秒数 / 循环调整只改这里，不写库；演讲者控制台同步显示。
   */
  const [autoPlay, setAutoPlay] = useState<AutoPlayRuntime>(() => autoPlayState(deck.autoPlay));
  /** Batch 9：观众窗口多屏状态（屏幕列表 / 偏好 / 手动序号 / 全屏 / 提示）。 */
  const [screens, setScreens] = useState<AudienceScreen[]>(() => detectAudienceScreens());
  const [screenPreference, setScreenPreference] = useState<AudienceScreenPreference>("auto");
  /** M 键 / 手动切换后的屏幕序号；null = 按偏好自动选择。 */
  const [screenOverride, setScreenOverride] = useState<number | null>(null);
  const [audienceFullscreen, setAudienceFullscreen] = useState(false);
  const [screenHint, setScreenHint] = useState("");
  /**
   * Batch 16：快捷键总览弹层（? 打开；Esc 关闭并把焦点还给触发控件）。
   * 弹层渲染在 Portal 里，放映快捷键的 window capture 监听要给它让路。
   */
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** v1.0.5：放映网格概览（G 键或 HUD 按钮）与画笔批注（W 键开关，C 键清空）。 */
  const [gridOpen, setGridOpen] = useState(false);
  const [penActive, setPenActive] = useState(false);
  const [penColor, setPenColor] = useState("#ef4444");
  const [penStrokes, setPenStrokes] = useState<Record<string, Array<{ color: string; points: Array<{ x: number; y: number }> }>>>({});
  const activePenStrokeRef = useRef<Array<{ x: number; y: number }> | null>(null);
  const [hostFullscreen, setHostFullscreen] = useState(() => Boolean(typeof document !== "undefined" && document.fullscreenElement));
  /** HUD 容器（焦点陷阱 / 进入放映时的初始焦点）。 */
  const hudRef = useRef<HTMLDivElement | null>(null);
  /** 打开快捷键弹层前的焦点元素（关闭后还原）。 */
  const shortcutsTriggerRef = useRef<HTMLElement | null>(null);

  const startedRef = useRef(0);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  /** 幻灯片实际缩放框（激光笔按它换算归一化坐标）。 */
  const slideFrameRef = useRef<HTMLDivElement | null>(null);
  const indexRef = useRef(index);
  indexRef.current = index;
  const total = deck.slides.length;
  const slide = deck.slides[index];
  const plan = useMemo(() => playbackPlan(slide ?? { elements: [] }), [slide]);
  /** Batch 9：观众窗口目标屏幕（手动序号优先，否则按偏好自动选择）。 */
  const chosenScreen = useMemo<AudienceScreen | undefined>(() => {
    if (screenOverride !== null && screens.length) {
      const clamped = Math.min(screens.length - 1, Math.max(0, screenOverride));
      return screens[clamped];
    }
    return chooseAudienceScreen(screens, screenPreference);
  }, [screenOverride, screenPreference, screens]);

  const sessionIdRef = useRef(makeSessionId());
  const presenterSource = `${sessionIdRef.current}:presenter`;
  const audienceSource = `${sessionIdRef.current}:audience`;
  const audienceRef = useRef<Window | null>(audienceWindow);
  const audienceMountRef = useRef<AudienceWindowMount | null>(null);
  const channelRef = useRef<{ post: (message: PresenterMessage) => void } | null>(null);
  const exitRef = useRef<() => void>(() => {});

  // ------------------------------------------------------- 无障碍（Batch 16）
  /** 容器内可见、可聚焦的控件（与 `shortcut-overlay.tsx` / 画布同一套选择器）。 */
  const hudControls = (): HTMLElement[] => {
    const container = hudRef.current;
    if (!container) return [];
    return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (node) => node.offsetParent !== null || node === document.activeElement,
    );
  };
  /** 把焦点移到 HUD 的第一个控件（进入放映 / 关闭演讲者视图后）。 */
  const focusHudFirst = useCallback(() => {
    requestAnimationFrame(() => {
      hudControls()[0]?.focus({ preventScroll: true });
    });
  }, []);
  /** HUD 内 Tab / Shift+Tab 循环（焦点陷阱：不把焦点丢到放映画布或浏览器地址栏）。 */
  const onHudKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Tab") return;
    const controls = hudControls();
    if (!controls.length) return;
    event.preventDefault();
    const current = document.activeElement instanceof HTMLElement ? controls.indexOf(document.activeElement) : -1;
    const next = focusTrapIndex(current, controls.length, event.shiftKey);
    controls[next]?.focus({ preventScroll: true });
  };
  /** `?`：记录触发焦点后打开快捷键总览。 */
  const openShortcuts = useCallback(() => {
    shortcutsTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setShortcutsOpen(true);
  }, []);
  /** 关闭快捷键总览：焦点还给触发控件（找不到时回到 HUD 第一个控件）。 */
  const closeShortcuts = useCallback(() => {
    const trigger = shortcutsTriggerRef.current;
    shortcutsTriggerRef.current = null;
    setShortcutsOpen(false);
    requestAnimationFrame(() => {
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
      else focusHudFirst();
    });
  }, [focusHudFirst]);

  // 进入放映：键盘用户从 HUD 第一个控件开始（视觉焦点由 :focus-visible 高亮）。
  useEffect(() => {
    focusHudFirst();
  }, [focusHudFirst]);

  // v1.0.5：普通放映进入时尽力请求原生全屏，并同步 fullscreenchange 状态。
  useEffect(() => {
    const onFsChange = (): void => setHostFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    if (!presenterMode && !document.fullscreenElement) {
      try {
        void document.documentElement.requestFullscreen?.().catch(() => undefined);
      } catch {
        // ignore if blocked by browser gesture policy
      }
    }
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
    };
  }, [presenterMode]);

  const toggleHostFullscreen = useCallback(() => {
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => undefined);
      } else {
        void document.documentElement.requestFullscreen?.().catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Batch 9：检测多屏。先用 window.screen 估计；Window Management API 的
  // screenDetails 可用（用户已授权）时换成真实屏幕列表，并监听 screenschange。
  useEffect(() => {
    let cancelled = false;
    setScreens(detectAudienceScreens());
    const details = (
      window as unknown as {
        screenDetails?: {
          screens?: unknown;
          getScreenDetails?: () => Promise<{ screens?: unknown }>;
          addEventListener?: (type: string, listener: () => void) => void;
          removeEventListener?: (type: string, listener: () => void) => void;
        };
      }
    ).screenDetails;
    if (!details) return;
    const apply = (raw: unknown): void => {
      const next = normalizeAudienceScreens(raw);
      if (!cancelled && next.length) setScreens(next);
    };
    if (details.screens) apply(details.screens);
    if (typeof details.getScreenDetails === "function") {
      details
        .getScreenDetails()
        .then((detail) => apply(detail?.screens))
        .catch(() => {
          // 多屏权限被拒绝时保留 window.screen 的估计结果（功能继续可用）。
        });
    }
    const onScreensChange = (): void => apply(details.screens);
    details.addEventListener?.("screenschange", onScreensChange);
    return () => {
      cancelled = true;
      details.removeEventListener?.("screenschange", onScreensChange);
    };
  }, []);

  // 偏好 / 手动屏幕变化：把已打开的观众窗口移动到目标屏幕（moveTo 不需要用户手势）。
  useEffect(() => {
    const popup = audienceRef.current;
    if (!presenterOpen || !popup || popup.closed || !chosenScreen) return;
    placeAudienceWindow(popup, chosenScreen);
  }, [chosenScreen, presenterOpen]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(stage);
    return () => observer.disconnect();
    // presenterOpen / audienceWin 变化会让 stage 重新挂载（独立窗口 ↔ 同窗口兜底），需要重新观察。
  }, [presenterOpen, audienceWin]);

  // 进入 / 切换页面：清理上一页动画，按时间轴自动开始播放（delay + duration）。
  const clearTimers = useCallback((): void => {
    timersRef.current.forEach((timerItem) => clearTimeout(timerItem));
    timersRef.current = [];
  }, []);

  const scheduleSteps = useCallback(
    (entries: Array<{ index: number; atMs: number }>): void => {
      clearTimers();
      for (const entry of entries) {
        timersRef.current.push(
          setTimeout(() => {
            if (startedRef.current <= entry.index) {
              startedRef.current = entry.index + 1;
              setStartedCount(startedRef.current);
            }
          }, Math.max(0, entry.atMs)),
        );
      }
    },
    [clearTimers],
  );

  useEffect(() => {
    startedRef.current = 0;
    setStartedCount(0);
    setPlayKey((value) => value + 1);
    if (!plan.steps.length) {
      clearTimers();
      return clearTimers;
    }
    scheduleSteps(plan.steps.map((step, stepIndex) => ({ index: stepIndex, atMs: step.startMs })));
    return clearTimers;
  }, [clearTimers, index, plan, scheduleSteps]);

  /** Batch 12：手动翻页 / 空格 / 观众窗口反翻页会暂停自动计时（HUD 显示暂停与进度）。 */
  const pauseAuto = useCallback(() => {
    setAutoPlay((state) => pauseAutoPlay(state));
  }, []);

  const goBack = useCallback(() => {
    pauseAuto();
    setIndex((current) => Math.max(0, current - 1));
  }, [pauseAuto]);

  const advance = useCallback((): boolean => {
    const started = startedRef.current;
    if (started < plan.steps.length) {
      startedRef.current = started + 1;
      setStartedCount(started + 1);
      clearTimers();
      // Batch 14：手动播放下一项后，剩余步骤按绝对时间差重新排程，
      // 「同时」的步骤会立刻跟上（不会被退化成串行）。
      const entries = scheduleAfterStep(plan.steps, started);
      if (entries.length) scheduleSteps(entries);
      return true;
    }
    if (index < total - 1) {
      pauseAuto();
      setIndex(index + 1);
      return true;
    }
    return false;
  }, [clearTimers, index, pauseAuto, plan.steps, scheduleSteps, total]);

  // ------------------------------------------------- 自动放映（Batch 12）
  /** 自动计时：每 100ms 累计当前页停留时长（暂停 / 关闭 / 已结束时不动）。 */
  useEffect(() => {
    if (!autoPlay.enabled || autoPlay.paused || autoPlay.finished) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const delta = Math.max(0, now - last);
      last = now;
      setAutoPlay((state) => tickAutoPlay(state, delta));
    }, AUTO_PLAY_TICK_MS);
    return () => clearInterval(timer);
  }, [autoPlay.enabled, autoPlay.paused, autoPlay.finished]);

  /** 停留秒数到点：按循环 / 仅播一次决定下一页或停止（隐藏页已在进入放映时过滤）。 */
  useEffect(() => {
    if (!autoPlay.enabled || autoPlay.paused || autoPlay.finished) return;
    if (autoPlay.elapsedMs < autoPlay.intervalSec * 1000) return;
    const next = nextAutoPlayIndex(indexRef.current, total, autoPlay.loop);
    if (next === null) {
      setAutoPlay((state) => stopAutoPlay(state));
      return;
    }
    setIndex(next);
    setNow(Date.now());
    setAutoPlay((state) => resetAutoPlayPage(state));
  }, [autoPlay, total]);

  const changeAutoPlayInterval = useCallback((seconds: number) => {
    setAutoPlay((state) => setAutoPlayInterval(state, seconds));
  }, []);
  const toggleAutoPlayEnabled = useCallback(() => {
    // 暂停（手动翻页 / 空格）后再按 A：继续计时；仅播一次播完后按 A：重新开始；
    // 其余情况按开关语义开启 / 关闭。
    setAutoPlay((state) => (state.paused ? resumeAutoPlay(state) : state.finished ? restartAutoPlay(state) : toggleAutoPlay(state)));
    setNow(Date.now());
  }, []);
  const toggleAutoPlayLoopMode = useCallback(() => {
    setAutoPlay((state) => toggleAutoPlayLoop(state));
  }, []);

  // ------------------------------------------------------- 演讲者视图 / 跨窗口
  const broadcast = useCallback((message: PresenterMessage): void => {
    channelRef.current?.post(message);
    const popup = audienceRef.current;
    if (!popup || popup.closed) return;
    try {
      popup.postMessage(message, "*");
    } catch {
      // 观众窗口已关闭时忽略。
    }
  }, []);

  const closePresenter = useCallback(
    (options: { closeWindow?: boolean } = {}) => {
      broadcast(createPresenterMessage("exit", { source: presenterSource }));
      audienceMountRef.current?.unmount();
      audienceMountRef.current = null;
      const popup = audienceRef.current;
      if (options.closeWindow !== false && popup && !popup.closed) {
        try {
          popup.close();
        } catch {
          // ignore
        }
      }
      audienceRef.current = null;
      setAudienceWin(null);
      setPresenterOpen(false);
      // Batch 16：关闭演讲者视图后焦点回到放映 HUD（观众窗口模式重新出现）。
      requestAnimationFrame(() => {
        hudControls()[0]?.focus({ preventScroll: true });
      });
    },
    [broadcast, presenterSource],
  );

  const openPresenter = useCallback(() => {
    const existing = audienceRef.current;
    const popup = existing && !existing.closed ? existing : openAudienceWindow(title, screenPreference);
    if (popup) {
      audienceRef.current = popup;
      setAudienceWin(popup);
      placeAudienceWindow(popup, chooseAudienceScreen(screens, screenPreference));
    }
    setPresenterOpen(true);
    setTimer((state) => startTimer(state));
    setNow(Date.now());
    // Batch 16：打开演讲者视图后把焦点放进控制台，键盘用户无需再猜焦点在哪。
    requestAnimationFrame(() => {
      const consolePanel = document.querySelector<HTMLElement>('[data-testid="slides-presenter-console"]');
      consolePanel?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus({ preventScroll: true });
    });
  }, [screenPreference, screens, title]);

  const exitPresentation = useCallback(() => {
    // Esc / 退出按钮：清理黑屏、激光轨迹、放映计时与自动放映状态，避免泄漏到下一次放映。
    setControls(createPresentationControls());
    setLaserTrail([]);
    setPenActive(false);
    setGridOpen(false);
    setPresentTimer(createPresentationTimer());
    setAutoPlay((state) => ({
      ...state,
      enabled: false,
      paused: false,
      elapsedMs: 0,
      finished: false,
    }));
    if (typeof document !== "undefined" && document.fullscreenElement) {
      try {
        void document.exitFullscreen?.().catch(() => undefined);
      } catch {
        // ignore
      }
    }
    closePresenter({ closeWindow: true });
    onExit();
  }, [closePresenter, onExit]);
  exitRef.current = exitPresentation;

  // 跨窗口消息：观众窗口翻页 / 退出会同步回演讲者窗口。
  useEffect(() => {
    const watcher = watchPresenterChannel((message) => {
      if (message.source !== audienceSource) return;
      const resolved = resolvePresenterMessage(message, presenterSource);
      if (!resolved) return;
      if (resolved.action === "exit") {
        exitRef.current();
        return;
      }
      // 观众窗口方向键翻页同样属于手动翻页：暂停自动计时。
      pauseAuto();
      setIndex(clampSlideIndex(resolved.index, total));
    });
    channelRef.current = watcher;
    return () => {
      watcher.stop();
      channelRef.current = null;
    };
  }, [audienceSource, pauseAuto, presenterSource, total]);

  // 页码变化 → 广播给观众窗口（独立窗口时由它自己的 React 根更新）。
  useEffect(() => {
    if (!presenterOpen) return;
    broadcast(createPresenterMessage("goto", { index, total, source: presenterSource }));
    setNow(Date.now());
  }, [broadcast, index, presenterOpen, presenterSource, total]);

  // 打开/关闭演讲者视图时挂载/卸载观众窗口里的 React 根。
  useEffect(() => {
    if (!presenterOpen) return;
    const popup = audienceRef.current;
    if (!popup || popup.closed) return;
    const mount = mountAudienceWindow(popup, deck, title, sessionIdRef.current, indexRef.current);
    if (!mount) {
      // 挂载失败（窗口已失效等）：退化为同窗口布局。
      audienceRef.current = null;
      setAudienceWin(null);
      return;
    }
    audienceMountRef.current = mount;
    return () => {
      mount.unmount();
      audienceMountRef.current = null;
    };
  }, [audienceWin, deck, presenterOpen, title]);

  // 观众窗口被用户关闭：自动退化为同窗口演示者布局（放映继续）。
  // Batch 9：同时同步观众窗口的全屏状态（用户在观众窗口里按 F/F11 也能反映到控制台）。
  useEffect(() => {
    if (!presenterOpen || !audienceWin) return;
    const interval = setInterval(() => {
      if (audienceWin.closed) {
        audienceMountRef.current?.unmount();
        audienceMountRef.current = null;
        audienceRef.current = null;
        setAudienceWin(null);
        setAudienceFullscreen(false);
        return;
      }
      setAudienceFullscreen(audienceWindowFullscreen(audienceWin));
    }, 1_000);
    return () => clearInterval(interval);
  }, [audienceWin, presenterOpen]);

  // ------------------------------------------------------ 演讲者多屏（Batch 9）
  const changeScreenPreference = useCallback((preference: AudienceScreenPreference) => {
    setScreenPreference(preference);
    setScreenOverride(null);
    setScreenHint("");
  }, []);

  /** F：切换观众窗口全屏（在真实用户手势内请求 requestFullscreen，失败给中文提示）。 */
  const toggleAudienceFullscreen = useCallback(() => {
    const popup = audienceRef.current;
    if (!popup || popup.closed) {
      setScreenHint("观众窗口没有打开：按 P 打开演讲者视图后再试");
      return;
    }
    setScreenHint("");
    if (!audienceWindowFullscreen(popup)) {
      void requestAudienceFullscreen(popup).then((ok) => {
        setAudienceFullscreen(ok);
        if (!ok) setScreenHint("浏览器阻止了跨窗口全屏：可在观众窗口内按 F 或 F11 重试");
      });
      return;
    }
    void exitAudienceFullscreen(popup).then(() => {
      setAudienceFullscreen(false);
      setScreenHint("");
    });
  }, []);

  /** M：把观众窗口移到下一块屏幕（多屏时循环；单屏给出中文提示）。 */
  const moveAudienceScreen = useCallback(() => {
    const popup = audienceRef.current;
    if (!popup || popup.closed) {
      setScreenHint("观众窗口没有打开：按 P 打开演讲者视图后再试");
      return;
    }
    if (screens.length <= 1) {
      setScreenHint("未检测到多块屏幕：观众窗口保持在当前屏幕");
      return;
    }
    const currentIndex = chosenScreen ? Math.max(0, screens.findIndex((screen) => screen.index === chosenScreen.index)) : 0;
    const next = nextScreenIndex(currentIndex, screens.length);
    setScreenOverride(next);
    placeAudienceWindow(popup, screens[next]);
    setScreenHint(`观众窗口已移到${screens[next]?.isPrimary ? "主屏" : "副屏"}`);
  }, [chosenScreen, screens]);

  // 演讲计时器：运行中每 500ms 刷新显示。
  useEffect(() => {
    if (!presenterOpen || !timer.running) return;
    const interval = setInterval(() => setNow(Date.now()), PRESENTER_TIMER_TICK_MS);
    return () => clearInterval(interval);
  }, [presenterOpen, timer.running]);

  // ------------------------------------------------- 放映控制（Batch 3）
  /** 放映计时：从进入放映开始累计；暂停（S）时冻结显示。 */
  const presentationClock = presentationTimerText(presentTimer, now);
  const togglePresentPause = useCallback(() => {
    setPresentTimer((state) => {
      const next = state.running ? pauseTimer(state, Date.now()) : startTimer(state, Date.now());
      return next;
    });
    setControls((state) => togglePaused(state));
    setNow(Date.now());
  }, []);
  const togglePresentBlack = useCallback(() => setControls((state) => toggleBlackScreen(state)), []);
  const togglePresentLaser = useCallback(() => setControls((state) => toggleLaserPointer(state)), []);
  const togglePresentTimer = useCallback(() => setControls((state) => toggleTimerVisible(state)), []);

  // 放映计时运行中：每 500ms 刷新角落计时（暂停时不再刷新）。
  useEffect(() => {
    if (!presentTimer.running) return;
    const interval = setInterval(() => setNow(Date.now()), PRESENTER_TIMER_TICK_MS);
    return () => clearInterval(interval);
  }, [presentTimer.running]);

  // 激光笔轨迹：鼠标移动时追加归一化坐标点；每 120ms 清理过期点并刷新淡出。
  useEffect(() => {
    if (!controls.laser) {
      setLaserTrail([]);
      return;
    }
    const onPointerMove = (event: PointerEvent): void => {
      const frame = slideFrameRef.current;
      let x: number;
      let y: number;
      if (frame) {
        const rect = frame.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        x = (event.clientX - rect.left) / rect.width;
        y = (event.clientY - rect.top) / rect.height;
      } else {
        // 独立观众窗口模式：主窗口没有幻灯片预览，按窗口比例映射（观众窗口按比例绘制）。
        x = event.clientX / Math.max(1, window.innerWidth);
        y = event.clientY / Math.max(1, window.innerHeight);
      }
      setLaserTrail((trail) => addLaserPoint(trail, { x, y }, Date.now()));
    };
    window.addEventListener("pointermove", onPointerMove);
    const cleanup = setInterval(() => {
      setLaserTrail((trail) => pruneLaserTrail(trail, Date.now()));
      setNow(Date.now());
    }, 120);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      clearInterval(cleanup);
    };
  }, [controls.laser]);

  // 放映控制状态（黑屏/激光/计时）同步给演讲者视图与观众窗口。
  useEffect(() => {
    if (!presenterOpen) return;
    const timeout = setTimeout(() => {
      broadcast(
        createPresenterMessage("state", {
          index: indexRef.current,
          total,
          source: presenterSource,
          presentation: presentationSyncState(controls, presentTimer, laserTrail),
        }),
      );
    }, 40);
    return () => clearTimeout(timeout);
  }, [broadcast, controls, laserTrail, presentTimer, presenterOpen, presenterSource, total]);

  // 组件卸载（例如编辑器关闭）：关闭观众窗口，避免留下失联的放映窗口。
  useEffect(
    () => () => {
      broadcast(createPresenterMessage("exit", { source: sessionIdRef.current }));
      audienceMountRef.current?.unmount();
      audienceMountRef.current = null;
      const popup = audienceRef.current;
      if (popup && !popup.closed) {
        try {
          popup.close();
        } catch {
          // ignore
        }
      }
    },
    [broadcast],
  );

  // ---------------------------------------------------------------- 键盘
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Batch 16：快捷键总览打开时只处理「关闭」，其余放映快捷键让路（弹层自己处理 Tab / Esc）。
      if (shortcutsOpen) {
        const overlayAction = resolvePresentationKey(event);
        if (overlayAction === "exit" || overlayAction === "toggle-shortcuts") {
          event.preventDefault();
          event.stopPropagation();
          closeShortcuts();
        }
        return;
      }
      if (gridOpen) {
        if (event.key === "Escape" || event.key.toLowerCase() === "g") {
          event.preventDefault();
          event.stopPropagation();
          setGridOpen(false);
        }
        return;
      }
      const action = resolvePresentationKey(event);
      if (action === "none") {
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
          const lower = event.key.length === 1 ? event.key.toLowerCase() : "";
          if (lower === "g") {
            event.preventDefault();
            setGridOpen((prev) => !prev);
            return;
          }
          if (lower === "w") {
            event.preventDefault();
            setPenActive((prev) => !prev);
            return;
          }
          if (lower === "c" && slide) {
            event.preventDefault();
            setPenStrokes((prev) => ({ ...prev, [slide.id]: [] }));
            return;
          }
        }
        // Batch 16：焦点陷阱——Tab 永远在 HUD 控件内循环（焦点不在 HUD 时先拉回来）。
        // 演讲者控制台内部保留原生 Tab 顺序（控制台控件较多，不能被 HUD 陷阱吞掉）。
        if (event.key === "Tab" && hudRef.current) {
          const active = document.activeElement;
          const consolePanel = document.querySelector<HTMLElement>('[data-testid="slides-presenter-console"]');
          if (consolePanel && active instanceof Node && consolePanel.contains(active)) return;
          event.preventDefault();
          const controls = hudControls();
          const current = active instanceof HTMLElement ? controls.indexOf(active) : -1;
          const next = focusTrapIndex(current, controls.length, event.shiftKey);
          controls[next]?.focus({ preventScroll: true });
        }
        return;
      }
      event.preventDefault();
      switch (action) {
        case "exit":
          exitPresentation();
          return;
        case "toggle-shortcuts":
          openShortcuts();
          return;
        case "toggle-black-screen":
          setControls((state) => toggleBlackScreen(state));
          return;
        case "toggle-laser-pointer":
          setControls((state) => toggleLaserPointer(state));
          return;
        case "toggle-timer":
          setControls((state) => toggleTimerVisible(state));
          return;
        case "toggle-pause":
          setPresentTimer((state) => (state.running ? pauseTimer(state, Date.now()) : startTimer(state, Date.now())));
          setControls((state) => togglePaused(state));
          setNow(Date.now());
          return;
        case "toggle-autoplay":
          // Batch 12：A 键开关自动放映；状态文案 / 进度条由 HUD 与演讲者控制台同步。
          toggleAutoPlayEnabled();
          return;
        case "toggle-presenter":
          if (presenterOpen) closePresenter({ closeWindow: true });
          else openPresenter();
          return;
        case "toggle-notes":
          setShowNotes((value) => !value);
          return;
        case "toggle-audience-fullscreen":
          toggleAudienceFullscreen();
          return;
        case "move-audience-screen":
          moveAudienceScreen();
          return;
        case "next":
          // 手动翻页（含空格）先暂停自动计时，再播放动画 / 翻页。
          pauseAuto();
          advance();
          return;
        case "previous":
          goBack();
          return;
        case "first":
          pauseAuto();
          setIndex(0);
          return;
        case "last":
          pauseAuto();
          setIndex(total - 1);
          return;
        default:
          return;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [advance, closePresenter, closeShortcuts, exitPresentation, goBack, gridOpen, moveAudienceScreen, openPresenter, openShortcuts, pauseAuto, presenterOpen, shortcutsOpen, slide, toggleAudienceFullscreen, toggleAutoPlayEnabled, total]);

  // ---------------------------------------------------------------- 渲染
  const canvasWidth = deck.size.width;
  const canvasHeight = deck.size.height;
  const scale = useMemo(() => {
    const paddingX = presenterOpen && !audienceWin ? 420 : 96;
    const paddingY = showNotes ? 220 : 120;
    return Math.max(0.05, Math.min((size.width - paddingX) / canvasWidth, (size.height - paddingY) / canvasHeight, 1.35));
  }, [size.width, size.height, showNotes, canvasWidth, canvasHeight, presenterOpen, audienceWin]);

  const startedIds = useMemo(
    () => new Set(plan.steps.slice(0, startedCount).map((step) => step.elementId)),
    [plan, startedCount],
  );

  if (!slide) return null;

  const pendingAnimations = Math.max(0, plan.steps.length - startedCount);
  const canGoNext = pendingAnimations > 0 || index < total - 1;
  /** Batch 12：deck 开启页码显示时，放映 / 观众窗口 / 演讲者控制台共享同一口径。 */
  const slideShowsNumbers = showSlideNumbers(deck);
  /**
   * Batch 10：放映时点击带链接元素——跳页链接直接切页（页内动画/控制台同步），
   * URL 链接 `window.open` 新窗口；stopPropagation 保证不影响既有翻页/控制逻辑。
   */
  const onStageLinkClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (controls.blackScreen || penActive) return;
    const frame = slideFrameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((event.clientX - rect.left) / rect.width) * canvasWidth;
    const y = ((event.clientY - rect.top) / rect.height) * canvasHeight;
    const link = hitTestElementLink(slide, x, y);
    if (!link) {
      pauseAuto();
      advance();
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    if (link.kind === "url") {
      window.open(link.url, "_blank", "noopener,noreferrer");
      return;
    }
    const target = deck.slides.findIndex((entry) => entry.id === link.slideId);
    if (target < 0) return;
    pauseAuto();
    setIndex(target);
    setNow(Date.now());
  };
  // 黑屏遮罩与激光轨迹渲染在幻灯片缩放框内（坐标按画布归一化）。
  const presentationOverlay = (
    <>
      {controls.blackScreen && (
        <div
          className="slides-black-screen"
          data-testid="slides-black-screen"
          role="presentation"
          title="黑屏中，按 B 或点击恢复"
          onClick={togglePresentBlack}
        />
      )}
      {controls.laser && (
        <div className="slides-laser-pointer" data-testid="slides-laser-pointer" aria-hidden>
          {laserTrail.map((point, pointIndex) => (
            <span
              className="slides-laser-dot"
              data-testid="slides-laser-dot"
              key={`${point.at}-${pointIndex}`}
              style={{
                left: `${point.x * 100}%`,
                top: `${point.y * 100}%`,
                opacity: laserTrailOpacity(point, now, LASER_TRAIL_TTL_MS),
              }}
            />
          ))}
        </div>
      )}
    </>
  );
  const currentPenStrokes = penStrokes[slide.id] ?? [];
  const slideStage = (
    <div
      className={`slides-presenter-scale ${penActive ? "is-pen-active" : ""}`}
      ref={slideFrameRef}
      style={{ width: canvasWidth * scale, height: canvasHeight * scale }}
      onClick={onStageLinkClick}
    >
      <div
        key={slide.id}
        className={`slides-transition-wrap slide-trans-${slide.transition}`}
        style={{ width: canvasWidth, height: canvasHeight, transform: `scale(${scale})`, transformOrigin: "top left" }}
      >
        <SlideSurface
          slide={slide}
          theme={deck.theme}
          width={canvasWidth}
          height={canvasHeight}
          animation={{ started: startedIds, playKey }}
          pageNumber={pageNumberAt(deck, index)}
          showPageNumber={slideShowsNumbers}
        />
      </div>
      {(currentPenStrokes.length > 0 || penActive) && (
        <svg
          className="slides-pen-layer"
          data-testid="slides-present-pen-layer"
          viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            zIndex: 10035,
            pointerEvents: penActive ? "auto" : "none",
            cursor: penActive ? "crosshair" : "default",
          }}
          onPointerDown={(event) => {
            if (!penActive || event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const pt = {
              x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * canvasWidth,
              y: ((event.clientY - rect.top) / Math.max(1, rect.height)) * canvasHeight,
            };
            activePenStrokeRef.current = [pt];
            setPenStrokes((prev) => ({
              ...prev,
              [slide.id]: [...(prev[slide.id] ?? []), { color: penColor, points: [pt] }],
            }));
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!penActive || !activePenStrokeRef.current) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const pt = {
              x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * canvasWidth,
              y: ((event.clientY - rect.top) / Math.max(1, rect.height)) * canvasHeight,
            };
            activePenStrokeRef.current.push(pt);
            const snapshot = [...activePenStrokeRef.current];
            setPenStrokes((prev) => {
              const list = [...(prev[slide.id] ?? [])];
              if (list.length) list[list.length - 1] = { color: penColor, points: snapshot };
              return { ...prev, [slide.id]: list };
            });
          }}
          onPointerUp={() => {
            activePenStrokeRef.current = null;
          }}
          onPointerCancel={() => {
            activePenStrokeRef.current = null;
          }}
        >
          {currentPenStrokes.map((stroke, idx) => (
            <polyline
              key={idx}
              fill="none"
              stroke={stroke.color}
              strokeWidth={3.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={stroke.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
            />
          ))}
        </svg>
      )}
      {presentationOverlay}
    </div>
  );
  const presentationHud = (
    <div
      className="slides-present-hud"
      data-testid="slides-present-hud"
      role="toolbar"
      aria-label="放映控制"
      ref={hudRef}
      onKeyDown={onHudKeyDown}
    >
      {/* Batch 16：屏幕阅读器礼貌播报当前页 / 自动放映状态（视觉上只在屏幕阅读器可读）。 */}
      <span
        className="slides-sr-only"
        data-testid="slides-present-live"
        aria-live="polite"
        aria-atomic="true"
      >
        {presentationLiveText({ index, total, autoPlaySummary: autoPlaySummary(autoPlay) })}
      </span>
      {controls.timerVisible && (
        <span className="slides-present-timer" data-testid="slides-present-timer" title="放映计时（T 显示/隐藏，S 暂停/继续）">
          ⏱ {presentationClock}
        </span>
      )}
      <button
        type="button"
        className={`office-btn ghost ${controls.blackScreen ? "active" : ""}`}
        data-testid="slides-present-black"
        title="黑屏（B）"
        aria-label="切换黑屏"
        aria-pressed={controls.blackScreen}
        onClick={togglePresentBlack}
      >
        {controls.blackScreen ? "恢复画面" : "黑屏"}
      </button>
      <button
        type="button"
        className={`office-btn ghost ${controls.laser ? "active" : ""}`}
        data-testid="slides-present-laser"
        title="激光笔（L）：鼠标移动显示红色轨迹"
        aria-label="切换激光笔"
        aria-pressed={controls.laser}
        onClick={togglePresentLaser}
      >
        激光笔
      </button>
      <button
        type="button"
        className={`office-btn ghost ${penActive ? "active" : ""}`}
        data-testid="slides-present-pen-toggle"
        title="画笔批注（W 开关，C 清除本页笔迹）"
        aria-label="切换画笔批注"
        aria-pressed={penActive}
        onClick={() => setPenActive((prev) => !prev)}
      >
        ✒ 画笔
      </button>
      {penActive && (
        <span className="slides-present-pen-tools">
          {["#ef4444", "#3b82f6", "#facc15"].map((c) => (
            <button
              key={c}
              type="button"
              className={`slides-pen-swatch ${penColor === c ? "active" : ""}`}
              style={{ background: c }}
              title={`画笔颜色 ${c}`}
              onClick={() => setPenColor(c)}
            />
          ))}
          <button
            type="button"
            className="office-btn ghost"
            title="清空本页笔迹（C）"
            onClick={() => setPenStrokes((prev) => ({ ...prev, [slide.id]: [] }))}
          >
            清笔迹
          </button>
        </span>
      )}
      <button
        type="button"
        className={`office-btn ghost ${gridOpen ? "active" : ""}`}
        data-testid="slides-present-grid-toggle"
        title="幻灯片网格概览（G）"
        aria-label="打开幻灯片网格概览"
        aria-pressed={gridOpen}
        onClick={() => setGridOpen((prev) => !prev)}
      >
        ☷ 概览
      </button>
      {!presenterOpen && (
        <button
          type="button"
          className={`office-btn ghost ${hostFullscreen ? "active" : ""}`}
          data-testid="slides-present-fullscreen"
          title="切换浏览器全屏"
          aria-label="切换全屏"
          aria-pressed={hostFullscreen}
          onClick={toggleHostFullscreen}
        >
          {hostFullscreen ? "退出全屏" : "⛶ 全屏"}
        </button>
      )}
      <button
        type="button"
        className={`office-btn ghost ${controls.timerVisible ? "active" : ""}`}
        data-testid="slides-present-timer-toggle"
        title="显示/隐藏放映计时（T）"
        aria-label="显示或隐藏放映计时"
        aria-pressed={controls.timerVisible}
        onClick={togglePresentTimer}
      >
        计时
      </button>
      <button
        type="button"
        className={`office-btn ghost ${controls.paused ? "active" : ""}`}
        data-testid="slides-present-pause"
        title="暂停/继续放映计时（S）"
        aria-label="暂停或继续放映计时"
        aria-pressed={controls.paused}
        onClick={togglePresentPause}
      >
        {controls.paused ? "▶ 继续" : "⏸ 暂停"}
      </button>
      {/* Batch 12：自动放映（A 开关；每页停留秒数 / 循环 / 仅播一次；临时调整不写库）。 */}
      <button
        type="button"
        className={`office-btn ghost ${autoPlay.enabled ? "active" : ""}`}
        data-testid="slides-present-autoplay"
        title={autoPlaySummary(autoPlay)}
        aria-label="切换自动放映"
        aria-pressed={autoPlay.enabled}
        onClick={toggleAutoPlayEnabled}
      >
        {autoPlay.enabled ? (autoPlay.finished ? "重新自动放映" : autoPlay.paused ? "继续自动放映" : "自动放映中") : "自动放映"}
      </button>
      {autoPlay.enabled && (
        <span
          className={`slides-present-autoplay ${autoPlay.paused ? "paused" : ""} ${autoPlay.finished ? "finished" : ""}`}
          data-testid="slides-present-autoplay-panel"
          data-enabled="1"
          data-paused={autoPlay.paused ? "1" : "0"}
          data-finished={autoPlay.finished ? "1" : "0"}
        >
          <label className="slides-present-autoplay-field" title="每页停留秒数（3/5/10/20 或自定义 1–120）">
            <span className="office-hint">每页</span>
            <select
              className="office-select slides-present-autoplay-select"
              data-testid="slides-present-autoplay-interval"
              aria-label="自动放映每页停留秒数"
              value={isAutoPlayIntervalPreset(autoPlay.intervalSec) ? String(autoPlay.intervalSec) : "custom"}
              onChange={(event) => {
                if (event.target.value === "custom") return;
                changeAutoPlayInterval(Number(event.target.value));
              }}
            >
              {autoPlayIntervalOptions().map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} 秒
                </option>
              ))}
              <option value="custom">自定义</option>
            </select>
          </label>
          <input
            type="number"
            className="office-input slides-present-autoplay-input"
            data-testid="slides-present-autoplay-custom"
            aria-label="自定义每页停留秒数（1–120）"
            title="自定义每页停留秒数（1–120）"
            min={1}
            max={120}
            step={1}
            value={autoPlay.intervalSec}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (Number.isFinite(parsed)) changeAutoPlayInterval(parsed);
            }}
          />
          <button
            type="button"
            className={`office-btn ghost ${autoPlay.loop ? "active" : ""}`}
            data-testid="slides-present-autoplay-loop"
            title={autoPlay.loop ? "循环播放：最后一页后回到第一页" : "仅播一次：最后一页播完停止"}
            aria-label="切换循环播放或仅播一次"
            aria-pressed={autoPlay.loop}
            onClick={toggleAutoPlayLoopMode}
          >
            {autoPlay.loop ? "循环" : "仅播一次"}
          </button>
          <span
            className="slides-autoplay-progress"
            data-testid="slides-present-autoplay-progress"
            role="progressbar"
            aria-label="自动放映当前页停留进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(autoPlayProgress(autoPlay) * 100)}
            title={formatAutoPlayProgress(autoPlay)}
          >
            <span className="slides-autoplay-progress-fill" style={{ width: `${Math.round(autoPlayProgress(autoPlay) * 100)}%` }} />
          </span>
          <span className="office-hint slides-present-autoplay-text" data-testid="slides-present-autoplay-progress-text">
            {autoPlay.finished ? "自动放映结束" : autoPlay.paused ? `已暂停 · ${formatAutoPlayProgress(autoPlay)}` : formatAutoPlayProgress(autoPlay)}
          </span>
        </span>
      )}
      {recordControls}
      {/* Batch 16：快捷键总览入口（键盘 ?；鼠标用户也能打开）。 */}
      <button
        type="button"
        className="office-btn ghost"
        data-testid="slides-present-shortcuts"
        title="快捷键总览（?）"
        aria-label="打开快捷键总览"
        aria-haspopup="dialog"
        aria-expanded={shortcutsOpen}
        onClick={openShortcuts}
      >
        ⌨ 快捷键
      </button>
    </div>
  );
  const presentationBridge = {
    controls,
    clockText: presentationClock,
    onToggleBlackScreen: togglePresentBlack,
    onToggleLaserPointer: togglePresentLaser,
    onToggleTimerVisible: togglePresentTimer,
    onTogglePause: togglePresentPause,
    // Batch 12：演讲者控制台同步自动放映开关 / 秒数 / 循环 / 暂停 / 进度。
    autoPlay: {
      enabled: autoPlay.enabled,
      intervalSec: autoPlay.intervalSec,
      loop: autoPlay.loop,
      paused: autoPlay.paused,
      finished: autoPlay.finished,
      progress: autoPlayProgress(autoPlay),
      progressText: formatAutoPlayProgress(autoPlay),
      summary: autoPlaySummary(autoPlay),
      onToggle: toggleAutoPlayEnabled,
      onIntervalChange: changeAutoPlayInterval,
      onToggleLoop: toggleAutoPlayLoopMode,
    },
  };
  /** Batch 9：观众窗口屏幕 / 全屏 / 多屏状态交给控制台展示与操作。 */
  const audienceScreenBridge: AudienceScreenBridge = {
    screens,
    screen: chosenScreen,
    preference: screenPreference,
    mode: audienceWin ? "window" : "inline",
    fullscreen: audienceFullscreen,
    hint: screenHint,
    onPreferenceChange: changeScreenPreference,
    onToggleFullscreen: toggleAudienceFullscreen,
    onMoveToNextScreen: moveAudienceScreen,
  };
  const consoleProps = {
    deck,
    index,
    timer,
    now,
    onStartTimer: () => setTimer((state) => startTimer(state)),
    onPauseTimer: () => setTimer((state) => pauseTimer(state)),
    onResetTimer: () => {
      setTimer(resetTimer());
      setNow(Date.now());
    },
    onPrev: () => {
      pauseAuto();
      setIndex(previousSlideIndex(index, total));
      setNow(Date.now());
    },
    onNext: () => {
      // Batch 12：控制台「下一页」也是手动翻页，暂停自动计时。
      pauseAuto();
      advance();
      setNow(Date.now());
    },
    onExit: exitPresentation,
    presentation: presentationBridge,
    audienceScreen: audienceScreenBridge,
  };

  // 独立观众窗口模式：主窗口只渲染演讲者控制台（观众窗口里是纯幻灯片）。
  if (presenterOpen && audienceWin) {
    return (
      <div className="slides-presenter slides-presenter-console-window" role="dialog" aria-modal="false" aria-label="演讲者视图" data-testid="slides-presenter-view">
        <PresenterConsole {...consoleProps} mode="window" />
        <p className="slides-presenter-hint">{PRESENTATION_SHORTCUT_HINT}</p>
        {shortcutsOpen && <ShortcutOverlay onClose={closeShortcuts} />}
      </div>
    );
  }

  // 同窗口兜底：幻灯片 + 演讲者控制台并排（三栏演示者布局）。
  if (presenterOpen) {
    return (
      <div className="slides-presenter slides-presenter-inline" role="dialog" aria-modal="true" aria-label="放映模式（演讲者视图）" data-testid="slides-presenter-view">
        <div className="slides-presenter-stage" ref={stageRef}>
          {slideStage}
          {presentationHud}
        </div>
        <PresenterConsole {...consoleProps} mode="inline" />
        <p className="slides-presenter-hint">{PRESENTATION_SHORTCUT_HINT}</p>
        {shortcutsOpen && <ShortcutOverlay onClose={closeShortcuts} />}
      </div>
    );
  }

  return (
    <div className="slides-presenter" role="dialog" aria-modal="true" aria-label="放映模式" data-testid="slides-presenter-view">
      <div className="slides-presenter-stage" ref={stageRef}>
        {slideStage}
        {presentationHud}
      </div>
      <footer className="slides-presenter-bar">
        <div className="slides-presenter-progress">
          <button type="button" className="office-btn ghost" onClick={goBack} disabled={index === 0} aria-label="上一页" title="上一页（←，重新播放该页动画）">
            ←
          </button>
          <span className="slides-presenter-count">
            {index + 1} / {total}
          </span>
          <button type="button" className="office-btn ghost" onClick={() => advance()} disabled={!canGoNext} aria-label="下一页" title="下一页（→ / 空格；有未播放动画时先播放动画）">
            →
          </button>
          {plan.steps.length > 0 && (
            <span className="slides-presenter-animation" data-testid="slides-presenter-animation" title="本页动画播放进度">
              动画 {Math.min(startedCount, plan.steps.length)} / {plan.steps.length}
            </span>
          )}
        </div>
        <div className="slides-presenter-actions">
          <button type="button" className="office-btn ghost" onClick={openPresenter} data-testid="slides-presenter-toggle" title="演讲者视图（P）：备注/计时器/下一页" aria-label="打开演讲者视图" aria-haspopup="dialog" aria-expanded={presenterOpen}>
            演讲者视图
          </button>
          <button type="button" className="office-btn ghost" onClick={() => setShowNotes((value) => !value)} title="显示/隐藏演讲者备注（N）" aria-label="显示演讲者备注" aria-pressed={showNotes}>
            {showNotes ? "隐藏备注" : "备注"}
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="slides-presenter-shortcuts"
            onClick={openShortcuts}
            title="快捷键总览（?）"
            aria-label="打开快捷键总览"
            aria-haspopup="dialog"
            aria-expanded={shortcutsOpen}
          >
            ⌨ 快捷键
          </button>
          <button type="button" className="office-btn ghost" onClick={exitPresentation} title="退出放映（Esc）" aria-label="退出放映">
            退出放映
          </button>
        </div>
      </footer>
      {showNotes && (
        <aside className="slides-presenter-notes" aria-label="演讲者备注">
          <strong>演讲者备注</strong>
          <p>{slide.notes.trim() || "这一页还没有备注。"}</p>
        </aside>
      )}
      <p className="slides-presenter-hint">{PRESENTATION_SHORTCUT_HINT}</p>
      {gridOpen && (
        <div
          className="slides-present-grid-backdrop"
          data-testid="slides-present-grid"
          role="dialog"
          aria-modal="true"
          aria-label="幻灯片网格概览"
          onClick={() => setGridOpen(false)}
        >
          <div className="slides-present-grid-modal" onClick={(event) => event.stopPropagation()}>
            <header className="slides-present-grid-head">
              <strong>幻灯片概览（共 {total} 页 · 按 G 或 Esc 关闭）</strong>
              <button type="button" className="office-btn ghost" onClick={() => setGridOpen(false)}>
                关闭
              </button>
            </header>
            <div className="slides-present-grid-items">
              {deck.slides.map((entry, entryIdx) => {
                const thumbW = 216;
                const thumbScale = thumbW / Math.max(1, canvasWidth);
                const thumbH = Math.round(canvasHeight * thumbScale);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`slides-present-grid-card ${entryIdx === index ? "active" : ""}`}
                    onClick={() => {
                      pauseAuto();
                      setIndex(entryIdx);
                      setGridOpen(false);
                    }}
                  >
                    <div className="slides-present-grid-thumb" style={{ width: thumbW, height: thumbH }}>
                      <div
                        style={{
                          width: canvasWidth,
                          height: canvasHeight,
                          transform: `scale(${thumbScale})`,
                          transformOrigin: "top left",
                        }}
                      >
                        <SlideSurface slide={entry} theme={deck.theme} width={canvasWidth} height={canvasHeight} />
                      </div>
                    </div>
                    <span className="slides-present-grid-index">第 {entryIdx + 1} 页</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {shortcutsOpen && <ShortcutOverlay onClose={closeShortcuts} />}
    </div>
  );
}

/** 计时器/翻页纯函数在 `presenter.ts`；这里 re-export 便于调试。 */
export { clampSlideIndex, nextSlideIndex, previousSlideIndex, timerElapsedMs };

