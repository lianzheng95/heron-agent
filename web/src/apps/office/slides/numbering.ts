/**
 * 幻灯片编号 / 页脚页码变量——纯函数层（Batch 12，无 React / DOM 依赖）。
 *
 * 与服务端 `server/apps/slides/model.ts` 同名函数保持同一语义：
 * - `DeckContent.showSlideNumbers`（默认 false，旧 deck 兼容）= 放映 / 打印 / HTML / 编辑器画布是否显示页码；
 * - `DeckContent.slideNumberStart`（默认 1）= 全局编号起始；
 * - 布局 `footerText` 里的 `{page}` 在**放映 / 导出**时替换成当前页码（编辑器画布保留原文方便继续编辑）。
 *
 * 编辑器的「放映与页码」面板通过 `applyDeckSettings` 把这些 deck 级字段写进本地 deck，
 * 之后走既有 800ms 整稿 PATCH 自动保存（不新增端点、不新增工具）。
 */
import { clampAutoPlayInterval } from "./autoplay";
import type { DeckAutoPlay, DeckContent, Slide } from "./types";

/** 页脚文本里的页码变量（渲染 / 导出时替换成当前页码）。 */
export const PAGE_NUMBER_TOKEN = "{page}";

/** 页码起始编号范围（「编号起始」；默认 1）。 */
export const MIN_SLIDE_NUMBER_START = 1;
export const MAX_SLIDE_NUMBER_START = 999;

/** 该 deck 是否显示幻灯片编号（只有显式 true 才算开启；旧 deck 默认关闭）。 */
export function showSlideNumbers(deck: Pick<DeckContent, "showSlideNumbers"> | null | undefined): boolean {
  return deck?.showSlideNumbers === true;
}

/** 该 deck 的页码起始编号（缺省 / 非法回退 1）。 */
export function slideNumberStart(deck: Pick<DeckContent, "slideNumberStart"> | null | undefined): number {
  const parsed = Number(deck?.slideNumberStart);
  if (!Number.isFinite(parsed)) return MIN_SLIDE_NUMBER_START;
  return Math.min(MAX_SLIDE_NUMBER_START, Math.max(MIN_SLIDE_NUMBER_START, Math.round(parsed)));
}

/**
 * 第 `slideIndex` 页（0 起）的页码 = 起始编号 + 页序。
 * 放映 / 打印 / HTML 的调用方传入「实际输出页序」，隐藏页被跳过后页码按可见页连续。
 */
export function pageNumberAt(deck: Pick<DeckContent, "slideNumberStart"> | null | undefined, slideIndex: number): number {
  const index = Number.isFinite(slideIndex) ? Math.max(0, Math.trunc(slideIndex)) : 0;
  return slideNumberStart(deck) + index;
}

/** 把 `{page}` 全部替换成当前页码；没有变量时原样返回。 */
export function replacePageToken(text: string, pageNumber: number): string {
  if (typeof text !== "string" || !text.includes(PAGE_NUMBER_TOKEN)) return text;
  const number = Number.isFinite(pageNumber) ? Math.max(0, Math.round(pageNumber)) : 0;
  return text.split(PAGE_NUMBER_TOKEN).join(String(number));
}

/**
 * 渲染前把 footer 占位符元素里的 `{page}` 替换成当前页码（不修改入参）。
 * 没有需要替换的内容时返回**原对象**，避免每帧深拷贝。
 */
export function withPageTokens(slide: Slide, pageNumber: number): Slide {
  const needsToken = slide.elements.some(
    (element) =>
      element.type === "text" &&
      element.placeholder === "footer" &&
      element.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.text.includes(PAGE_NUMBER_TOKEN))),
  );
  if (!needsToken) return slide;
  const copy = JSON.parse(JSON.stringify(slide)) as Slide;
  for (const element of copy.elements) {
    if (element.type !== "text" || element.placeholder !== "footer") continue;
    for (const paragraph of element.paragraphs) {
      for (const run of paragraph.runs) run.text = replacePageToken(run.text, pageNumber);
    }
  }
  return copy;
}

/** 编辑器「放映与页码」面板的 deck 级设置补丁。 */
export interface DeckSettingsPatch {
  /** 显示 / 隐藏幻灯片编号；省略 = 不改。 */
  showSlideNumbers?: boolean;
  /** 起始编号；`null` = 清除（回退 1）。 */
  slideNumberStart?: number | null;
  /** 自动放映默认设置：局部合并；`null` = 清除全部默认设置。 */
  autoPlay?: Partial<DeckAutoPlay> | null;
}

/**
 * 把 deck 级设置补丁**原地**写入 deck（编辑器会先 cloneDeck，再调用本函数）。
 *
 * - `showSlideNumbers` 只写 true；false / 省略不写字段（规范形状 = 缺省关闭）；
 * - `slideNumberStart` 钳制 1–999，`null` 清除字段（回退 1）；
 * - `autoPlay` 与已有设置局部合并：`intervalSec` 钳制 1–120、布尔字段只接受布尔值；
 *   合并后没有任何合法字段时删除 `autoPlay` 字段（旧 deck 不凭空多空对象）。
 */
export function applyDeckSettings(deck: DeckContent, patch: DeckSettingsPatch): DeckContent {
  if ("showSlideNumbers" in patch) {
    if (patch.showSlideNumbers === true) deck.showSlideNumbers = true;
    else delete deck.showSlideNumbers;
  }
  if ("slideNumberStart" in patch) {
    if (patch.slideNumberStart === null || patch.slideNumberStart === undefined) {
      delete deck.slideNumberStart;
    } else {
      const parsed = Number(patch.slideNumberStart);
      if (Number.isFinite(parsed)) {
        deck.slideNumberStart = Math.min(MAX_SLIDE_NUMBER_START, Math.max(MIN_SLIDE_NUMBER_START, Math.round(parsed)));
      }
    }
  }
  if ("autoPlay" in patch) {
    if (patch.autoPlay === null || patch.autoPlay === undefined) {
      delete deck.autoPlay;
    } else {
      const next: DeckAutoPlay = { ...(deck.autoPlay ?? {}) };
      if (typeof patch.autoPlay.enabledByDefault === "boolean") next.enabledByDefault = patch.autoPlay.enabledByDefault;
      if (patch.autoPlay.intervalSec !== undefined) next.intervalSec = clampAutoPlayInterval(patch.autoPlay.intervalSec);
      if (patch.autoPlay.loop !== undefined) next.loop = patch.autoPlay.loop === true;
      if (Object.keys(next).length) deck.autoPlay = next;
      else delete deck.autoPlay;
    }
  }
  return deck;
}

/** 页码显示摘要（编辑器 / 工具输出）：`显示（起始 3）` 或 `关闭`。 */
export function slideNumberSummary(deck: Pick<DeckContent, "showSlideNumbers" | "slideNumberStart">): string {
  return showSlideNumbers(deck) ? `显示（起始 ${slideNumberStart(deck)}）` : "关闭";
}
