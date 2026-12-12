/**
 * 元素超链接 / 动作——前端纯函数层（Batch 10，无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 与服务端 `server/apps/slides/model.ts` 的 `ElementLink` 语义保持一致：
 * - `{kind:"slide", slideId}` 跳转到同一份演示的另一页；
 * - `{kind:"url", url}` 打开外部网页（只接受 http(s)）。
 *
 * 这里集中「链接摘要、URL 校验、数量上限、放映点击命中测试、HTML 锚点」等纯逻辑，
 * 属性面板 / 画布角标 / 放映模式与测试共用同一套实现。
 */
import type { DeckContent, ElementLink, Slide, SlideElement } from "./types";

/** 与服务端一致的上限：每页 ≤20 个带链接元素、全 deck ≤200 个、URL ≤2000 字符。 */
export const ELEMENT_LINK_LIMITS = {
  perSlide: 20,
  perDeck: 200,
  maxUrl: 2_000,
} as const;

/** 属性面板「链接」区的模式选项。 */
export type ElementLinkKind = "none" | "slide" | "url";

export const ELEMENT_LINK_KIND_OPTIONS: ReadonlyArray<{ id: ElementLinkKind; label: string }> = [
  { id: "none", label: "无链接" },
  { id: "slide", label: "跳转到某页" },
  { id: "url", label: "打开网址" },
];

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s"'<>]+$/i.test(value.trim());
}

/** 属性面板输入 → 可保存的 URL（非法返回 undefined，UI 据此给中文提示）。 */
export function normalizeLinkUrl(value: string | undefined | null): string | undefined {
  const text = (value ?? "").trim().slice(0, ELEMENT_LINK_LIMITS.maxUrl);
  if (!text || !isHttpUrl(text)) return undefined;
  return text;
}

/** 元素当前链接模式（无链接 / 跳页 / 网址）。 */
export function linkKindOf(link: ElementLink | undefined | null): ElementLinkKind {
  if (!link) return "none";
  return link.kind === "slide" ? "slide" : "url";
}

/** 链接的中文摘要（画布角标 title / 属性面板 / 测试共用）。 */
export function linkSummary(link: ElementLink | undefined | null, slides?: ReadonlyArray<Pick<Slide, "id">>): string {
  if (!link) return "无链接";
  if (link.kind === "url") return `打开网址：${link.url}`;
  if (slides) {
    const index = slides.findIndex((slide) => slide.id === link.slideId);
    if (index >= 0) return `跳转到第 ${index + 1} 页`;
  }
  return `跳转到幻灯片：${link.slideId}`;
}

/** 链接目标在 deck 中的页下标（0 起；不是跳页链接或目标不存在返回 -1）。 */
export function linkSlideIndex(deck: Pick<DeckContent, "slides">, link: ElementLink | undefined | null): number {
  if (!link || link.kind !== "slide") return -1;
  return deck.slides.findIndex((slide) => slide.id === link.slideId);
}

/** HTML 导出的页锚点 id（与服务端 `resolveHtmlLinkHref` 的 `#slide-N` 规则一致）。 */
export function slideAnchorId(slideIndex: number): string {
  return `slide-${slideIndex + 1}`;
}

/** 元素链接在 HTML 导出里的 href（跳页 → 页锚点；URL → 原样；无效返回 undefined）。 */
export function elementLinkHref(link: ElementLink | undefined | null, slides: ReadonlyArray<Pick<Slide, "id">>): string | undefined {
  if (!link) return undefined;
  if (link.kind === "url") return isHttpUrl(link.url) ? link.url.trim() : undefined;
  const index = slides.findIndex((slide) => slide.id === link.slideId);
  return index >= 0 ? `#${slideAnchorId(index)}` : undefined;
}

/** 画布角标文案：🔗 + 目标摘要。 */
export function linkBadgeText(link: ElementLink | undefined | null, slides?: ReadonlyArray<Pick<Slide, "id">>): string {
  if (!link) return "";
  return `🔗 ${linkSummary(link, slides)}`;
}

/**
 * 放映点击命中测试：点击点（画布像素坐标）落在哪个带链接元素上。
 * 按 z 从高到低命中（顶层元素；组合子元素链接在服务端会被剥离，因此不递归）。
 */
export function hitTestElementLink(slide: Pick<Slide, "elements">, x: number, y: number): ElementLink | undefined {
  let found: { z: number; link: ElementLink } | undefined;
  const visit = (elements: SlideElement[]): void => {
    for (const element of elements) {
      if (!element.link) continue;
      const inside = x >= element.x && x <= element.x + element.w && y >= element.y && y <= element.y + element.h;
      if (!inside) continue;
      if (!found || element.z >= found.z) found = { z: element.z, link: element.link };
    }
  };
  visit(slide.elements);
  return found?.link;
}

/** 元素是否带链接（数组角标判断用）。 */
export function linkedElementCount(elements: SlideElement[]): number {
  return elements.filter((element) => Boolean(element.link)).length;
}

/** deck 全稿链接数量（属性面板上限提示 / 测试用）。 */
export function deckLinkCount(deck: Pick<DeckContent, "slides">): number {
  return deck.slides.reduce((sum, slide) => sum + linkedElementCount(slide.elements), 0);
}
