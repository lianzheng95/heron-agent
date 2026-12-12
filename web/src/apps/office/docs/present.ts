/**
 * 文档演示模式（Batch 12）：纯函数层。
 *
 * 全屏放映是**纯前端能力**（不新增 HTTP 端点 / Agent 工具，也不写回正文），
 * 因此这里只放可在 Node 里直接单测的确定性逻辑：
 * - 分页：`buildDocSlides` 按标题层级（H1 必分页、H2 可选）或块数 / 估算高度
 *   自动分页；代码块 / 表格 / 图片 / 分栏等大块不拆分，超高时单独成页并按比例缩放；
 * - 缩放：`fitScale` 按可用宽高 / 设计尺寸计算整页 `transform: scale`；
 * - 翻页：`clampSlideIndex` / `moveSlideIndex` / `slideProgress` 页码与进度；
 * - 键盘：`presentKeyAction` 把按键映射为放映动作（→/空格/PageDown、←/PageUp、
 *   Home/End、Esc、F、?、P）；
 * - 自动播放：`createAutoplayState` / `startAutoplay` / `tickAutoplay` 等
 *   纯状态机（测试传假时间即可，不依赖真实计时器）；
 * - 脚注：`slideFootnotes` 只收集当前页引用到的脚注（页码每页重新从 1 编号）。
 *
 * React 组件在 `Present.tsx`，只负责把这里的返回值渲染成全屏遮罩 / HUD。
 */
import {
  buildTocEntries,
  clampHeadingLevel,
  filterTocEntries,
  footnoteNumbering,
  textOfSpans,
  tocConfigOf,
  type FootnoteNumbering,
} from "./model";
import type { DocBlock, DocContent, DocTocEntry } from "./types";

// ------------------------------------------------------------------ constants

/** 演示页设计尺寸（16:9，与常见投影 / 屏幕一致）；整页按可用空间等比缩放。 */
export const PRESENT_DESIGN_WIDTH = 1280;
export const PRESENT_DESIGN_HEIGHT = 720;
/** 设计页内边距（上下左右）与正文内容区高度。 */
export const PRESENT_PAGE_PADDING = 48;
export const PRESENT_CONTENT_HEIGHT = PRESENT_DESIGN_HEIGHT - PRESENT_PAGE_PADDING * 2;
/** 分页时相邻块的估算间距。 */
export const PRESENT_BLOCK_GAP = 12;
/** 单页最多块数（缺省 / 上限）。 */
export const PRESENT_MAX_BLOCKS = 10;
export const PRESENT_MAX_BLOCKS_LIMIT = 30;
/** 单页内容估算高度上限的收敛范围。 */
export const PRESENT_MIN_SLIDE_HEIGHT = 200;
export const PRESENT_MAX_SLIDE_HEIGHT = 2_000;
/** 单块超大时内容最小缩放比（再小就看不清了，宁可裁切/换页）。 */
export const PRESENT_MIN_CONTENT_SCALE = 0.3;
/** 自动播放可选间隔（秒）与缺省值。 */
export const AUTOPLAY_INTERVALS = [5, 10, 20] as const;
export const DEFAULT_AUTOPLAY_INTERVAL = 5;

/** 分页模式：按标题分页 / 自动分页（只按块数与估算高度）。 */
export const PRESENT_MODES = ["heading", "auto"] as const;
export type PresentMode = (typeof PRESENT_MODES)[number];
export const PRESENT_MODE_LABELS: Record<PresentMode, string> = {
  heading: "按标题分页",
  auto: "自动分页",
};

/** 大块类型：分页时不拆分、超高时单独成页并按比例缩放。 */
export const PRESENT_LARGE_BLOCK_TYPES = ["code", "table", "image", "columns", "embed", "file"] as const;

/** 放映帮助浮层里的快捷键（与 `presentKeyAction` 一一对应，测试可断言）。 */
export interface PresentHelpItem {
  keys: string;
  label: string;
}
export const PRESENT_HELP_ITEMS: readonly PresentHelpItem[] = [
  { keys: "→ / 空格 / PageDown", label: "下一页" },
  { keys: "← / PageUp", label: "上一页" },
  { keys: "Home / End", label: "第一页 / 最后一页" },
  { keys: "F", label: "切换全屏（浏览器全屏失败时保持遮罩演示）" },
  { keys: "P", label: "播放 / 暂停自动播放" },
  { keys: "?", label: "显示 / 隐藏本帮助" },
  { keys: "Esc", label: "先关闭帮助，再按一次退出演示" },
];

// -------------------------------------------------------------- block heights

const LINE_HEIGHT = 26;
const CHARS_PER_LINE = 44;
const HEADING_HEIGHTS = [52, 44, 38, 34, 31, 29] as const;
const CODE_LINE_HEIGHT = 22;

export interface PresentEstimateContext {
  /** 全文档目录条目：目录块按其显示设置估算高度（缺省按空目录）。 */
  tocEntries?: readonly DocTocEntry[];
  /** 兼容直接传整篇内容。 */
  content?: DocContent;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function intClamp(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = numberOr(value, fallback);
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function linesOf(text: string): number {
  return text ? Math.max(1, Math.ceil(text.length / CHARS_PER_LINE)) : 1;
}

/** 文本类块用于估算高度的纯文本（code 用 text、table 用单元格拼接）。 */
export function presentBlockText(block: DocBlock): string {
  if (block.type === "code") return block.text ?? "";
  if (block.type === "table") return (block.rows ?? []).map((row) => row.join(" ")).join(" ");
  if (block.type === "bookmark") return [block.title, block.description].filter(Boolean).join(" ");
  if (block.spans?.length) return textOfSpans(block.spans);
  return "";
}

function childrenHeight(children: readonly DocBlock[] | undefined, context: PresentEstimateContext): number {
  if (!children?.length) return 0;
  let sum = 0;
  for (let index = 0; index < children.length; index += 1) {
    sum += estimateBlockHeight(children[index]!, context);
    if (index > 0) sum += PRESENT_BLOCK_GAP;
  }
  return sum;
}

function headingLevelOf(block: DocBlock): number {
  if (block.type !== "heading") return 0;
  // Batch 15：演示分页与高度估算沿用 H1–H6（超出收敛到 6）。
  return clampHeadingLevel(block.level);
}

/** 标题块的纯文本（trim + 折叠空白），用于页标题 / 章节标题。 */
export function presentHeadingText(block: DocBlock | null | undefined): string {
  if (!block || block.type !== "heading") return "";
  return textOfSpans(block.spans).replace(/\s+/g, " ").trim();
}

/**
 * 单个块的估算布局高度（设计 px）。只用于分页决策，不要求与真实 DOM 像素一致：
 * 宁可略微高估（提前换页）也不让内容在放映时溢出被裁切。
 */
export function estimateBlockHeight(block: DocBlock, context: PresentEstimateContext = {}): number {
  const level = headingLevelOf(block);
  if (level) return HEADING_HEIGHTS[level - 1]!;
  switch (block.type) {
    case "paragraph":
      return linesOf(presentBlockText(block)) * LINE_HEIGHT + 8;
    case "bulleted_list":
    case "numbered_list":
    case "todo":
      return linesOf(presentBlockText(block)) * LINE_HEIGHT + 10;
    case "quote":
      return linesOf(presentBlockText(block)) * LINE_HEIGHT + 26;
    case "callout":
      return linesOf(presentBlockText(block)) * LINE_HEIGHT + 30;
    case "code":
      return 50 + linesOf(block.text ?? "") * CODE_LINE_HEIGHT;
    case "table":
      return 42 + Math.max(1, block.rows?.length ?? 1) * 34;
    case "image":
      return 348 + (block.caption ? 30 : 0);
    case "file":
      return 88;
    case "embed":
      return 420;
    case "quote_container":
      // Batch 16：引用容器高度 = 内边距 + 子块高度（折叠时不占子块高度）。
      return 24 + (block.expanded === false ? 0 : childrenHeight(block.children, context));
    case "columns": {
      const columns = block.columns ?? [];
      let tallest = 0;
      for (const column of columns) tallest = Math.max(tallest, childrenHeight(column, context));
      return 24 + tallest;
    }
    case "toggle":
      return 34 + (block.expanded === false ? 0 : childrenHeight(block.children, context));
    case "divider":
      return 24;
    case "bookmark":
      return 96;
    case "equation":
      return 96;
    case "subpage_list":
      return 72;
    case "table_of_contents": {
      const visible = filterTocEntries(buildDocTocEntries(context), tocConfigOf(block));
      return 76 + visible.length * 26;
    }
    default:
      return 40;
  }
}

function buildDocTocEntries(context: PresentEstimateContext): readonly DocTocEntry[] {
  if (context.tocEntries) return context.tocEntries;
  return context.content ? buildTocEntries(context.content) : [];
}

/** 一组块（一页）的估算内容高度：块高度之和 + 块间距。 */
export function estimateSlideHeight(
  blocks: readonly DocBlock[],
  context: PresentEstimateContext = {},
): number {
  let total = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    total += estimateBlockHeight(blocks[index]!, context);
    if (index > 0) total += PRESENT_BLOCK_GAP;
  }
  return total;
}

/**
 * 内容超过单页上限时的缩放比（1 = 不缩放；最小 `PRESENT_MIN_CONTENT_SCALE`）。
 * 代码块 / 表格 / 图片 / 分栏等大块单独成页后按此比例缩小以完整显示。
 */
export function presentContentScale(
  estimatedHeight: number,
  maxSlideHeight: number = PRESENT_CONTENT_HEIGHT,
): number {
  const height = numberOr(estimatedHeight, 0);
  const max = numberOr(maxSlideHeight, PRESENT_CONTENT_HEIGHT);
  if (height <= 0 || max <= 0 || height <= max) return 1;
  return round4(Math.max(PRESENT_MIN_CONTENT_SCALE, Math.min(1, max / height)));
}

export function isPresentLargeBlock(block: DocBlock | null | undefined): boolean {
  if (!block) return false;
  return (PRESENT_LARGE_BLOCK_TYPES as readonly string[]).includes(block.type);
}

// --------------------------------------------------------------------分页算法

export interface DocSlide {
  blocks: DocBlock[];
  /** 页标题：按标题分页时是该章节标题；自动分页时是页首标题（缺省回退文档标题）。 */
  title?: string;
  /** 页锚点：页标题 / 章节标题对应的 heading 块 id（用于 `data-anchor-block-id` 与调试）。 */
  anchorBlockId?: string;
  /** 本页内容估算高度（设计 px）。 */
  estimatedHeight: number;
  /** 本页内容缩放比（1 = 不缩放；超大单块成页时 < 1）。 */
  scale: number;
  /** 是否因为单个大块超过单页高度而单独成页（此时按 `scale` 缩放）。 */
  oversize?: boolean;
}

export interface PresentBuildOptions {
  /** 分页模式，缺省 `heading`（按标题分页）。 */
  mode?: PresentMode;
  /** 标题分页时的标题层级，缺省 `[1]`；勾选「同时按 H2 分页」时为 `[1, 2]`。 */
  splitLevels?: readonly number[];
  /** 单页最多块数（缺省 10，收敛到 1–30）。 */
  maxBlocksPerSlide?: number;
  /** 单页估算高度上限（缺省 624 = 设计页内容区高度，收敛到 200–2000）。 */
  maxSlideHeight?: number;
}

export interface NormalizedPresentBuildOptions {
  mode: PresentMode;
  splitLevels: number[];
  maxBlocksPerSlide: number;
  maxSlideHeight: number;
}

/** 标题层级规范化：只保留 1–6 的整数、去重、升序；空 / 非法输入回退 `[1]`。 */
export function normalizePresentSplitLevels(value: unknown): number[] {
  if (!Array.isArray(value)) return [1];
  const selected = new Set<number>();
  for (const item of value) {
    const numeric = typeof item === "string" && item.trim() ? Number(item) : item;
    if (typeof numeric !== "number" || !Number.isInteger(numeric)) continue;
    if (numeric >= 1 && numeric <= 6) selected.add(numeric);
  }
  return selected.size ? [...selected].sort((a, b) => a - b) : [1];
}

export function normalizePresentBuildOptions(options: PresentBuildOptions = {}): NormalizedPresentBuildOptions {
  return {
    mode: options.mode === "auto" ? "auto" : "heading",
    splitLevels: normalizePresentSplitLevels(options.splitLevels),
    maxBlocksPerSlide: intClamp(options.maxBlocksPerSlide, PRESENT_MAX_BLOCKS, 1, PRESENT_MAX_BLOCKS_LIMIT),
    maxSlideHeight: intClamp(options.maxSlideHeight, PRESENT_CONTENT_HEIGHT, PRESENT_MIN_SLIDE_HEIGHT, PRESENT_MAX_SLIDE_HEIGHT),
  };
}

function makeSlide(
  blocks: DocBlock[],
  title: string | undefined,
  anchorBlockId: string | undefined,
  context: PresentEstimateContext,
  options: NormalizedPresentBuildOptions,
): DocSlide {
  const estimatedHeight = estimateSlideHeight(blocks, context);
  return {
    blocks,
    ...(title ? { title } : {}),
    ...(anchorBlockId ? { anchorBlockId } : {}),
    estimatedHeight,
    scale: presentContentScale(estimatedHeight, options.maxSlideHeight),
  };
}

/**
 * 把文档内容切成演示页。
 *
 * 规则：
 * 1. `mode="heading"`（缺省）：标题层级在 `splitLevels` 内的 heading（缺省 H1）一定从新页开始；
 *    章节内容仍受「单页最多块数 / 估算高度」约束，超出时在块边界处继续分页（子页沿用章节标题）；
 *    勾选 H2 后 H2 也另起一页。
 * 2. `mode="auto"`：忽略标题层级，只按块数 / 估算高度自动分页；页首若是标题则作为 HUD 页标题。
 * 3. 代码块 / 表格 / 图片 / 分栏 / 文件 / 内嵌等大块**不拆分**：放得下就顺序排版；
 *    单个块就超过单页高度时单独成页，并按 `presentContentScale` 等比缩放。
 * 4. 空文档返回 1 页空页（UI 显示空态而不是 0 页）；`subpage_list` 块在演示中不渲染（运行时数据不可用）。
 *
 * 纯函数：不修改入参，返回的 `blocks` 是原 Block 对象的轻量视图（放映只读）。
 */
export function buildDocSlides(
  content: DocContent | readonly DocBlock[] | null | undefined,
  options: PresentBuildOptions = {},
): DocSlide[] {
  const normalized = normalizePresentBuildOptions(options);
  const source: readonly DocBlock[] = Array.isArray(content)
    ? content
    : ((content as DocContent | null | undefined)?.blocks ?? []);
  const blocks = source.filter((block): block is DocBlock => Boolean(block) && block.type !== "subpage_list");
  const tocEntries = buildTocEntries({ schema: 1, blocks: [...blocks] });
  const context: PresentEstimateContext = { tocEntries };

  const slides: DocSlide[] = [];
  let current: DocBlock[] = [];
  let pageTitle: string | undefined;
  let pageAnchor: string | undefined;
  let sectionTitle: string | undefined;
  let sectionAnchor: string | undefined;
  let height = 0;

  const resumeSectionTitle = (): void => {
    if (normalized.mode === "heading") {
      pageTitle = sectionTitle;
      pageAnchor = sectionAnchor;
    }
  };

  const flush = (): void => {
    if (!current.length) return;
    slides.push(makeSlide(current, pageTitle, pageAnchor, context, normalized));
    current = [];
    height = 0;
    pageTitle = undefined;
    pageAnchor = undefined;
    resumeSectionTitle();
  };

  for (const block of blocks) {
    const level = headingLevelOf(block);
    const startsSection = normalized.mode === "heading" && level > 0 && normalized.splitLevels.includes(level);
    if (startsSection && current.length) flush();
    if (startsSection) {
      sectionTitle = presentHeadingText(block) || undefined;
      sectionAnchor = block.id;
      pageTitle = sectionTitle;
      pageAnchor = sectionAnchor;
    }

    const singleHeight = estimateBlockHeight(block, context);
    if (isPresentLargeBlock(block) && singleHeight > normalized.maxSlideHeight) {
      // 大块超高：从当前页断开，单独成页 + 按比例缩放（绝不把一个块切成两页）。
      if (current.length) flush();
      const slide = makeSlide([block], pageTitle, pageAnchor, context, normalized);
      slide.oversize = true;
      slides.push(slide);
      pageTitle = undefined;
      pageAnchor = undefined;
      resumeSectionTitle();
      continue;
    }

    const nextHeight = height + singleHeight + (current.length ? PRESENT_BLOCK_GAP : 0);
    if (
      current.length > 0 &&
      (current.length + 1 > normalized.maxBlocksPerSlide || nextHeight > normalized.maxSlideHeight)
    ) {
      flush();
    }

    // 自动分页（或按标题分页模式下的非分页标题）：页首标题作为 HUD 页标题。
    if (!pageTitle && !pageAnchor && level > 0 && !startsSection) {
      pageTitle = presentHeadingText(block) || undefined;
      pageAnchor = pageTitle ? block.id : undefined;
    }

    current.push(block);
    height += singleHeight + (current.length > 1 ? PRESENT_BLOCK_GAP : 0);
  }
  flush();
  if (!slides.length) slides.push(makeSlide([], undefined, undefined, context, normalized));
  return slides;
}

// ----------------------------------------------------------------------缩放

export interface FitScaleOptions {
  /** 放映区域可用宽 / 高（CSS px，通常是窗口内尺寸）。 */
  availableWidth: number;
  availableHeight: number;
  /** 设计尺寸，缺省 1280 × 720。 */
  designWidth?: number;
  designHeight?: number;
  /** 四周留白（两侧都扣减）。 */
  padding?: number;
  /** 缩放收敛范围（缺省 0.2–2）。 */
  min?: number;
  max?: number;
}

/**
 * 整页等比缩放：取宽 / 高两个方向可用比例中较小者，再收敛到 `[min, max]`。
 * 可用尺寸为 0 / 负数 / 非数字时返回 `min`（调用方仍能渲染一个最小尺寸的页面）。
 */
export function fitScale(options: FitScaleOptions): number {
  const designWidth = Math.max(1, numberOr(options.designWidth, PRESENT_DESIGN_WIDTH));
  const designHeight = Math.max(1, numberOr(options.designHeight, PRESENT_DESIGN_HEIGHT));
  const padding = Math.max(0, numberOr(options.padding, 0));
  const min = Math.max(0.01, numberOr(options.min, 0.2));
  const max = Math.max(min, numberOr(options.max, 2));
  const availableWidth = Math.max(0, numberOr(options.availableWidth, 0) - padding * 2);
  const availableHeight = Math.max(0, numberOr(options.availableHeight, 0) - padding * 2);
  if (!availableWidth || !availableHeight) return round4(min);
  const scale = Math.min(availableWidth / designWidth, availableHeight / designHeight);
  return round4(Math.min(max, Math.max(min, scale)));
}

// ------------------------------------------------------------ 页码 / 进度 / 状态

export function clampSlideIndex(index: number, total: number): number {
  const count = Math.max(0, Math.trunc(numberOr(total, 0)));
  if (!count) return 0;
  return Math.min(count - 1, Math.max(0, Math.trunc(numberOr(index, 0))));
}

/** 翻页：`delta` 为正 = 往后；返回收敛后的页码下标（0 基）。 */
export function moveSlideIndex(index: number, delta: number, total: number): number {
  return clampSlideIndex(clampSlideIndex(index, total) + Math.trunc(numberOr(delta, 0)), total);
}

export interface SlideProgress {
  /** 收敛后的 0 基下标。 */
  index: number;
  /** 1 基页码（空文档为 0）。 */
  current: number;
  total: number;
  /** 进度百分比（0–100 整数）。 */
  percent: number;
}

export function slideProgress(index: number, total: number): SlideProgress {
  const count = Math.max(0, Math.trunc(numberOr(total, 0)));
  if (!count) return { index: 0, current: 0, total: 0, percent: 0 };
  const safe = clampSlideIndex(index, count);
  const current = safe + 1;
  return { index: safe, current, total: count, percent: Math.round((current / count) * 100) };
}

export function formatPresentCounter(index: number, total: number): string {
  const progress = slideProgress(index, total);
  return `${progress.current} / ${progress.total}`;
}

// ------------------------------------------------------------------- 键盘映射

export type PresentKeyAction =
  | "next"
  | "prev"
  | "first"
  | "last"
  | "exit"
  | "close-help"
  | "toggle-help"
  | "toggle-fullscreen"
  | "toggle-autoplay"
  | "none";

export interface PresentKeyInput {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  /** 帮助浮层是否打开：打开时 Esc 先关闭帮助，再按一次才退出演示。 */
  helpOpen?: boolean;
  /** 焦点在输入控件内时一律不拦截（防御性：放映界面本不应有输入框）。 */
  editable?: boolean;
}

/** 放映键盘映射（纯函数）：只处理放映动作，不拦浏览器 / 系统保留组合键。 */
export function presentKeyAction(input: PresentKeyInput): PresentKeyAction {
  if (!input || typeof input.key !== "string") return "none";
  if (input.editable) return "none";
  if (input.metaKey || input.ctrlKey || input.altKey) return "none";
  switch (input.key) {
    case "ArrowRight":
    case "PageDown":
    case " ":
    case "Spacebar":
      return "next";
    case "ArrowLeft":
    case "PageUp":
      return "prev";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "Escape":
      return input.helpOpen ? "close-help" : "exit";
    case "?":
      return "toggle-help";
    case "/":
      return input.shiftKey ? "toggle-help" : "none";
    case "f":
    case "F":
      return "toggle-fullscreen";
    case "p":
    case "P":
      return "toggle-autoplay";
    default:
      return "none";
  }
}

// ------------------------------------------------------------------- 自动播放

export interface AutoplayState {
  total: number;
  /** 当前页下标（0 基）。 */
  index: number;
  intervalMs: number;
  playing: boolean;
  /** 下一张的绝对时间戳（`nowMs` 同源，缺省 0 表示未启动）。 */
  nextAtMs: number;
}

/** 自动播放间隔规范化为 5 / 10 / 20 秒，非法值回退缺省 5 秒。 */
export function normalizeAutoplayInterval(value: unknown): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric === "number" && Number.isFinite(numeric)) {
    const whole = Math.trunc(numeric);
    if ((AUTOPLAY_INTERVALS as readonly number[]).includes(whole)) return whole;
  }
  return DEFAULT_AUTOPLAY_INTERVAL;
}

export function createAutoplayState(
  total: number,
  intervalSeconds: number = DEFAULT_AUTOPLAY_INTERVAL,
  index = 0,
  nowMs = 0,
): AutoplayState {
  const count = Math.max(0, Math.trunc(numberOr(total, 0)));
  return {
    total: count,
    index: clampSlideIndex(index, count),
    intervalMs: normalizeAutoplayInterval(intervalSeconds) * 1_000,
    playing: false,
    nextAtMs: numberOr(nowMs, 0),
  };
}

/** 开始播放：在最后一页按播放会从第一页重新开始；空文档不播放。 */
export function startAutoplay(state: AutoplayState, nowMs = 0): AutoplayState {
  if (state.total <= 0) return { ...state, playing: false };
  if (state.playing) return state;
  const index = state.index >= state.total - 1 ? 0 : state.index;
  return { ...state, index, playing: true, nextAtMs: numberOr(nowMs, 0) + state.intervalMs };
}

export function pauseAutoplay(state: AutoplayState): AutoplayState {
  return { ...state, playing: false };
}

/** 手动翻页时同步自动播放位置并重新计时（避免刚翻页就立刻跳走）。 */
export function seekAutoplay(state: AutoplayState, index: number, nowMs = 0): AutoplayState {
  const nextIndex = clampSlideIndex(index, state.total);
  const next: AutoplayState = { ...state, index: nextIndex };
  if (state.playing) next.nextAtMs = numberOr(nowMs, 0) + state.intervalMs;
  return next;
}

/** 切换间隔：正在播放时从当前时刻重新计时。 */
export function setAutoplayInterval(
  state: AutoplayState,
  intervalSeconds: number,
  nowMs = 0,
): AutoplayState {
  const intervalMs = normalizeAutoplayInterval(intervalSeconds) * 1_000;
  const next: AutoplayState = { ...state, intervalMs };
  if (state.playing) next.nextAtMs = numberOr(nowMs, 0) + intervalMs;
  return next;
}

/** 播放 / 暂停切换（HUD 按钮与 P 键共用）。 */
export function toggleAutoplay(state: AutoplayState, nowMs = 0): AutoplayState {
  return state.playing ? pauseAutoplay(state) : startAutoplay(state, nowMs);
}

export interface AutoplayTickResult {
  state: AutoplayState;
  /** 本次 tick 是否前进了一页。 */
  advanced: boolean;
  /** 是否播放到最后一页并因此停止。 */
  finished: boolean;
}

/**
 * 计时器 tick（纯函数，测试传假 `nowMs`）：未播放 / 未到点返回原状态；
 * 到点且还有下一页则前进一页并重新计时；到最后一页则停止播放。
 */
export function tickAutoplay(state: AutoplayState, nowMs: number): AutoplayTickResult {
  if (!state.playing || state.total <= 0) return { state, advanced: false, finished: false };
  const now = numberOr(nowMs, 0);
  if (now < state.nextAtMs) return { state, advanced: false, finished: false };
  if (state.index >= state.total - 1) {
    return { state: { ...state, playing: false, nextAtMs: now }, advanced: false, finished: true };
  }
  const nextIndex = state.index + 1;
  const advancedState: AutoplayState = {
    ...state,
    index: nextIndex,
    nextAtMs: now + state.intervalMs,
  };
  if (nextIndex >= state.total - 1) {
    return { state: { ...advancedState, playing: false }, advanced: true, finished: true };
  }
  return { state: advancedState, advanced: true, finished: false };
}

// ------------------------------------------------------------------ 脚注 / 目录

/**
 * 当前演示页引用的脚注（按页内阅读顺序 1..n 重新编号）：只显示本页用到的脚注，
 * 与 `StaticBlocks` 传入本页 blocks 时内部计算的上标编号一致。
 */
export function slideFootnotes(blocks: readonly DocBlock[] | null | undefined): FootnoteNumbering {
  return footnoteNumbering({ schema: 1, blocks: blocks ? [...blocks] : [] });
}

/** 全文档目录条目：演示时目录块按全文档生成（而不是只看当前页的标题）。 */
export function presentTocEntries(content: DocContent | null | undefined): DocTocEntry[] {
  if (!content) return [];
  return buildTocEntries(content);
}
