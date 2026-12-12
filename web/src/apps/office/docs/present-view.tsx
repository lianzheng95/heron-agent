/**
 * 文档演示模式（Batch 12）：全屏只读分页放映组件。
 *
 * - 入口在编辑器顶栏「演示」（`data-testid="docs-present"`）：点击时先 flush 保存当前
 *   文档，再由本组件接管全屏。
 * - 优先调用 `requestFullscreen()`；浏览器 / Electron 拒绝时保持固定全屏遮罩
 *   （不改任何数据，不弹错误），Esc / ✕ / 「退出演示」都能回到编辑器。
 * - 页面用 `StaticBlocks` 只读渲染（无编辑控件、无评论标记），目录块按全文档标题
 *   动态生成，脚注区只显示当前页引用到的脚注。
 * - 分页 / 缩放 / 键盘 / 自动播放的确定性逻辑全部在 `present.ts`（Node 可单测）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { StaticBlocks } from "./blocks";
import {
  AUTOPLAY_INTERVALS,
  DEFAULT_AUTOPLAY_INTERVAL,
  PRESENT_DESIGN_HEIGHT,
  PRESENT_DESIGN_WIDTH,
  PRESENT_HELP_ITEMS,
  PRESENT_MODE_LABELS,
  PRESENT_MODES,
  buildDocSlides,
  clampSlideIndex,
  createAutoplayState,
  fitScale,
  formatPresentCounter,
  normalizeAutoplayInterval,
  normalizePresentSplitLevels,
  presentKeyAction,
  presentTocEntries,
  seekAutoplay,
  setAutoplayInterval,
  slideFootnotes,
  slideProgress,
  tickAutoplay,
  toggleAutoplay,
  type AutoplayState,
  type PresentMode,
} from "./present";
import type { DocContent } from "./types";

export interface DocPresenterProps {
  title: string;
  content: DocContent;
  onClose: () => void;
}

/** 顶栏 / 底栏 HUD 占用的高度（配合 `fitScale` 计算整页缩放）。 */
const PRESENT_HUD_RESERVE = 132;
/** 左右翻页按钮 + 间距占用的宽度（避免缩放后的页面被按钮挤到裁切）。 */
const PRESENT_NAV_RESERVE = 140;
const PRESENT_STAGE_PADDING = 32;

export function DocPresenter({ title, content, onClose }: DocPresenterProps) {
  const [mode, setMode] = useState<PresentMode>("heading");
  // Batch 15：分页层级可勾选 H2 / H3（H1 恒分页），统一由 normalizePresentSplitLevels 收敛。
  const [splitLevels, setSplitLevels] = useState<number[]>([1]);
  const splitH2 = splitLevels.includes(2);
  const splitH3 = splitLevels.includes(3);
  const [index, setIndex] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [autoplay, setAutoplay] = useState<AutoplayState>(() =>
    createAutoplayState(1, DEFAULT_AUTOPLAY_INTERVAL),
  );
  const [viewport, setViewport] = useState(() => ({
    width: typeof window === "undefined" ? PRESENT_DESIGN_WIDTH : window.innerWidth,
    height: typeof window === "undefined" ? PRESENT_DESIGN_HEIGHT : window.innerHeight,
  }));
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const slides = useMemo(
    () => buildDocSlides(content, { mode, splitLevels }),
    [content, mode, splitLevels],
  );
  const tocEntries = useMemo(() => presentTocEntries(content), [content]);

  // 定时器 / 键盘监听闭包里读最新的 slides / index / autoplay / helpOpen。
  const slidesRef = useRef(slides);
  slidesRef.current = slides;
  const indexRef = useRef(index);
  indexRef.current = index;
  const autoplayRef = useRef(autoplay);
  autoplayRef.current = autoplay;
  const helpOpenRef = useRef(helpOpen);
  helpOpenRef.current = helpOpen;

  const total = slides.length;
  const safeIndex = clampSlideIndex(index, total);
  const slide = slides[safeIndex];
  const progress = slideProgress(safeIndex, total);
  const footnotes = useMemo(() => slideFootnotes(slide?.blocks ?? []), [slide]);

  // ------------------------------------------------------------ viewport / scale
  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 演示期间锁定页面滚动，避免滚轮把背后的编辑器一起滚动（遮罩是 body 下的 portal）。
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const scale = fitScale({
    availableWidth: viewport.width - PRESENT_NAV_RESERVE,
    availableHeight: viewport.height - PRESENT_HUD_RESERVE,
    padding: PRESENT_STAGE_PADDING,
    min: 0.2,
    max: 1.8,
  });

  // 切换分页模式 / H2 后页数可能变化：收敛页码并同步自动播放总数。
  useEffect(() => {
    setIndex((value) => clampSlideIndex(value, slidesRef.current.length));
    setAutoplay((prev) => ({
      ...prev,
      total: slidesRef.current.length,
      index: clampSlideIndex(prev.index, slidesRef.current.length),
    }));
  }, [slides.length]);

  // ---------------------------------------------------------------- 全屏切换
  const requestFullscreen = useCallback(async () => {
    const element = overlayRef.current;
    if (!element || typeof element.requestFullscreen !== "function") return;
    try {
      await element.requestFullscreen();
    } catch {
      // 浏览器 / Electron 拒绝全屏时继续用固定遮罩演示（不打断用户）。
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    void requestFullscreen();
  }, [requestFullscreen]);

  useEffect(() => {
    void requestFullscreen();
    const onChange = () => setFullscreen(document.fullscreenElement === overlayRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [requestFullscreen]);

  const close = useCallback(() => {
    if (typeof document !== "undefined" && document.fullscreenElement === overlayRef.current) {
      void document.exitFullscreen().catch(() => undefined);
    }
    onClose();
  }, [onClose]);

  // ------------------------------------------------------------------ 翻页
  const goTo = useCallback((target: number) => {
    const clamped = clampSlideIndex(target, slidesRef.current.length);
    setIndex(clamped);
    setAutoplay((prev) => seekAutoplay(prev, clamped, Date.now()));
  }, []);
  const next = useCallback(() => goTo(indexRef.current + 1), [goTo]);
  const prev = useCallback(() => goTo(indexRef.current - 1), [goTo]);

  const changeMode = useCallback((nextMode: PresentMode) => {
    setMode(nextMode);
    setIndex(0);
    setAutoplay((current) => ({ ...current, index: 0, playing: false }));
  }, []);

  const changeSplitH2 = useCallback((enabled: boolean) => {
    setSplitLevels((prev) => normalizePresentSplitLevels(enabled ? [...prev, 2] : prev.filter((level) => level !== 2)));
    setIndex(0);
    setAutoplay((current) => ({ ...current, index: 0, playing: false }));
  }, []);

  const changeSplitH3 = useCallback((enabled: boolean) => {
    setSplitLevels((prev) => normalizePresentSplitLevels(enabled ? [...prev, 3] : prev.filter((level) => level !== 3)));
    setIndex(0);
    setAutoplay((current) => ({ ...current, index: 0, playing: false }));
  }, []);

  // --------------------------------------------------------------- 自动播放
  const togglePlay = useCallback(() => {
    setAutoplay((prev) =>
      toggleAutoplay(
        { ...prev, total: slidesRef.current.length, index: indexRef.current },
        Date.now(),
      ),
    );
  }, []);

  const changeInterval = useCallback((seconds: number) => {
    setAutoplay((prev) => setAutoplayInterval(prev, normalizeAutoplayInterval(seconds), Date.now()));
  }, []);

  useEffect(() => {
    if (!autoplay.playing) return;
    const timer = window.setInterval(() => {
      const result = tickAutoplay(autoplayRef.current, Date.now());
      autoplayRef.current = result.state;
      setAutoplay(result.state);
      if (result.advanced) setIndex(result.state.index);
    }, 250);
    return () => window.clearInterval(timer);
  }, [autoplay.playing]);

  // ----------------------------------------------------------------- 键盘映射
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const action = presentKeyAction({
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        helpOpen: helpOpenRef.current,
      });
      if (action === "none") return;
      event.preventDefault();
      event.stopPropagation();
      switch (action) {
        case "next":
          next();
          break;
        case "prev":
          prev();
          break;
        case "first":
          goTo(0);
          break;
        case "last":
          goTo(slidesRef.current.length - 1);
          break;
        case "exit":
          close();
          break;
        case "close-help":
          setHelpOpen(false);
          break;
        case "toggle-help":
          setHelpOpen((value) => !value);
          break;
        case "toggle-fullscreen":
          toggleFullscreen();
          break;
        case "toggle-autoplay":
          togglePlay();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [close, goTo, next, prev, toggleFullscreen, togglePlay]);

  if (typeof document === "undefined") return null;

  const intervalSeconds = Math.round(autoplay.intervalMs / 1_000);
  const pageTitle = slide?.title || title || "未命名文档";

  return createPortal(
    <div
      className="doc-present-overlay"
      data-testid="docs-present-overlay"
      data-mode={mode}
      data-split-h2={splitH2 ? "1" : "0"}
      data-split-levels={splitLevels.join(",")}
      data-playing={autoplay.playing ? "1" : "0"}
      data-fullscreen={fullscreen ? "1" : "0"}
      role="dialog"
      aria-modal="true"
      aria-label={`演示：${pageTitle}`}
      ref={overlayRef}
    >
      <header className="doc-present-hud doc-present-hud-top" data-testid="docs-present-hud">
        <div className="doc-present-hud-left">
          <span className="doc-present-badge" data-testid="docs-present-mode-badge">
            {PRESENT_MODE_LABELS[mode]}
          </span>
          <span className="doc-present-title" data-testid="docs-present-title" title={pageTitle}>
            {pageTitle}
          </span>
        </div>
        <div className="doc-present-hud-center" data-testid="docs-present-counter" aria-live="polite">
          {formatPresentCounter(safeIndex, total)}
        </div>
        <div className="doc-present-hud-actions">
          <div className="doc-present-modes" role="group" aria-label="分页模式">
            {PRESENT_MODES.map((value) => (
              <button
                key={value}
                type="button"
                className={`doc-present-btn doc-present-mode${mode === value ? " active" : ""}`}
                data-testid={`docs-present-mode-${value}`}
                aria-pressed={mode === value}
                title={PRESENT_MODE_LABELS[value]}
                onClick={() => changeMode(value)}
              >
                {PRESENT_MODE_LABELS[value]}
              </button>
            ))}
            <label className="doc-present-h2" title="按标题分页时同时以 H2 另起一页">
              <input
                type="checkbox"
                data-testid="docs-present-split-h2"
                checked={splitH2}
                disabled={mode === "auto"}
                onChange={(event) => changeSplitH2(event.target.checked)}
              />
              H2 分页
            </label>
            <label className="doc-present-h2" title="按标题分页时同时以 H3 另起一页">
              <input
                type="checkbox"
                data-testid="docs-present-split-h3"
                checked={splitH3}
                disabled={mode === "auto"}
                onChange={(event) => changeSplitH3(event.target.checked)}
              />
              H3 分页
            </label>
          </div>
          <button
            type="button"
            className={`doc-present-btn${helpOpen ? " active" : ""}`}
            data-testid="docs-present-help"
            aria-pressed={helpOpen}
            title="快捷键帮助（?）"
            onClick={() => setHelpOpen((value) => !value)}
          >
            ?
          </button>
          <button
            type="button"
            className="doc-present-btn"
            data-testid="docs-present-fullscreen"
            title="全屏切换（F）"
            aria-pressed={fullscreen}
            onClick={toggleFullscreen}
          >
            {fullscreen ? "⤢" : "⛶"}
          </button>
          <button
            type="button"
            className="doc-present-btn doc-present-close"
            data-testid="docs-present-close"
            title="退出演示（Esc）"
            onClick={close}
          >
            ✕
          </button>
        </div>
      </header>

      <div className="doc-present-stage" data-testid="docs-present-stage">
        <button
          type="button"
          className="doc-present-nav-btn prev"
          data-testid="docs-present-prev"
          aria-label="上一页"
          title="上一页（← / PageUp）"
          disabled={safeIndex <= 0}
          onClick={prev}
        >
          ‹
        </button>
        <div
          className="doc-present-frame"
          style={{ width: PRESENT_DESIGN_WIDTH * scale, height: PRESENT_DESIGN_HEIGHT * scale }}
        >
          <section
            className="doc-present-page"
            data-testid="docs-present-page"
            data-slide-index={safeIndex + 1}
            data-anchor-block-id={slide?.anchorBlockId}
            data-oversize={slide?.oversize ? "1" : "0"}
            style={{
              width: PRESENT_DESIGN_WIDTH,
              height: PRESENT_DESIGN_HEIGHT,
              transform: `scale(${scale})`,
            }}
          >
            <div className="doc-present-page-body" data-testid="docs-present-body">
              <div
                className={`doc-present-scaler${slide && slide.scale < 1 ? " scaled" : ""}`}
                data-scale={slide?.scale ?? 1}
                style={slide && slide.scale < 1 ? { transform: `scale(${slide.scale})` } : undefined}
              >
                <StaticBlocks blocks={slide?.blocks ?? []} tocEntries={tocEntries} />
              </div>
            </div>
            {footnotes.list.length ? (
              <footer className="doc-present-footnotes" data-testid="docs-present-footnotes" aria-label="本页脚注">
                <ol>
                  {footnotes.list.map((footnote) => (
                    <li key={footnote.id} value={footnote.number}>
                      <span>{footnote.text}</span>
                    </li>
                  ))}
                </ol>
              </footer>
            ) : null}
          </section>
        </div>
        <button
          type="button"
          className="doc-present-nav-btn next"
          data-testid="docs-present-next"
          aria-label="下一页"
          title="下一页（→ / 空格 / PageDown）"
          disabled={safeIndex >= total - 1}
          onClick={next}
        >
          ›
        </button>
      </div>

      <footer className="doc-present-hud doc-present-hud-bottom">
        <div className="doc-present-progress" data-testid="docs-present-progress-bar" role="progressbar" aria-label="演示进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
          <span className="doc-present-progress-fill" data-testid="docs-present-progress" style={{ width: `${progress.percent}%` }} />
        </div>
        <div className="doc-present-hud-bottom-row">
          <div className="doc-present-autoplay">
            <button
              type="button"
              className={`doc-present-btn${autoplay.playing ? " active" : ""}`}
              data-testid="docs-present-autoplay-toggle"
              aria-pressed={autoplay.playing}
              title="播放 / 暂停自动播放（P）"
              onClick={togglePlay}
            >
              {autoplay.playing ? "⏸ 暂停" : "▶ 自动播放"}
            </button>
            <select
              className="doc-present-interval"
              data-testid="docs-present-autoplay-interval"
              aria-label="自动播放间隔"
              value={intervalSeconds}
              onChange={(event) => changeInterval(Number(event.target.value))}
            >
              {AUTOPLAY_INTERVALS.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} 秒 / 页
                </option>
              ))}
            </select>
            <span className="doc-present-autoplay-state" data-testid="docs-present-autoplay-state" role="status" aria-live="polite">
              {autoplay.playing ? `播放中 · ${intervalSeconds} 秒/页` : "自动播放已关闭"}
            </span>
          </div>
          <span className="doc-present-hint">→ 下一页 · ← 上一页 · F 全屏 · ? 帮助 · Esc 退出</span>
        </div>
      </footer>

      {helpOpen ? (
        <div className="doc-present-help" data-testid="docs-present-help-panel" role="dialog" aria-label="演示快捷键">
          <div className="doc-present-help-head">
            <strong>演示快捷键</strong>
            <button
              type="button"
              className="doc-present-btn"
              data-testid="docs-present-help-close"
              onClick={() => setHelpOpen(false)}
            >
              关闭
            </button>
          </div>
          <dl className="doc-present-help-list">
            {PRESENT_HELP_ITEMS.map((item) => (
              <div key={item.keys} className="doc-present-help-row">
                <dt>
                  <kbd>{item.keys}</kbd>
                </dt>
                <dd>{item.label}</dd>
              </div>
            ))}
          </dl>
          <p className="doc-present-help-hint">按 ? 或 Esc 关闭帮助；再按一次 Esc 退出演示。</p>
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
