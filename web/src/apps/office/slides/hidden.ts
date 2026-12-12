/**
 * 隐藏幻灯片——前端纯函数层（Batch 11，无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 与服务端 `Slide.hidden` 同一语义：
 * - 隐藏页只是 deck JSON 里的一个布尔字段（旧 deck 没有该字段完全兼容）；
 * - **放映 / 打印 / HTML 导出默认跳过隐藏页**，PPTX 导出写成 PowerPoint 隐藏页；
 * - 编辑器仍显示、可编辑、可排序隐藏页（缩略图带斜纹与眼睛图标）；
 * - 单页切换与「批量切换（多选缩略图）」都只改本地 deck，走既有 800ms 整稿 PATCH，
 *   revision 语义不变。
 */

/** 只需要 `hidden` 字段的页形状（Slide / 打印单元都能复用）。 */
export interface HiddenAwareSlide {
  hidden?: boolean;
}

/** 该页是否隐藏（只有显式 true 才算隐藏）。 */
export function isHiddenSlide(slide: HiddenAwareSlide | null | undefined): boolean {
  return slide?.hidden === true;
}

/** 可见页（保持原顺序）；放映 / 打印 / HTML 导出的唯一过滤口径。 */
export function visibleSlides<T extends HiddenAwareSlide>(slides: readonly T[]): T[] {
  return slides.filter((slide) => slide.hidden !== true);
}

/** 隐藏页（保持原顺序）。 */
export function hiddenSlides<T extends HiddenAwareSlide>(slides: readonly T[]): T[] {
  return slides.filter((slide) => slide.hidden === true);
}

/** 隐藏页数量（编辑器提示 / 按钮文案）。 */
export function hiddenSlideCount(slides: readonly HiddenAwareSlide[]): number {
  return slides.reduce((count, slide) => (slide.hidden === true ? count + 1 : count), 0);
}

/** 可见页数量（放映 / 打印的「第 X / N 页」分母）。 */
export function visibleSlideCount(slides: readonly HiddenAwareSlide[]): number {
  return slides.length - hiddenSlideCount(slides);
}

/**
 * 切换若干页的隐藏状态（返回新数组，不修改入参）：
 * - `hidden = true` → 写 `hidden: true`；
 * - `hidden = false` / 未传 → 删除字段（保持「缺省 = 显示」的规范化语义）；
 * - 未知页 id 忽略；没有任何变化时 `changed = false`（调用方据此跳过保存）。
 */
export function toggleSlidesHidden<T extends HiddenAwareSlide>(
  slides: readonly T[],
  slideIds: readonly string[],
  hidden = true,
): { slides: T[]; changed: boolean; affected: string[] } {
  const wanted = new Set(slideIds);
  const affected: string[] = [];
  let changed = false;
  const next = slides.map((slide) => {
    const id = (slide as { id?: string }).id;
    if (!id || !wanted.has(id)) return slide;
    const currentlyHidden = slide.hidden === true;
    if (hidden && !currentlyHidden) {
      changed = true;
      affected.push(id);
      return { ...slide, hidden: true };
    }
    if (!hidden && currentlyHidden) {
      changed = true;
      affected.push(id);
      const copy = { ...slide };
      delete copy.hidden;
      return copy;
    }
    return slide;
  });
  return { slides: changed ? next : [...slides], changed, affected };
}

/** 显示全部隐藏页（「显示全部隐藏页」按钮）。 */
export function showAllHiddenSlides<T extends HiddenAwareSlide>(
  slides: readonly T[],
): { slides: T[]; changed: boolean; affected: string[] } {
  const ids = hiddenSlides(slides)
    .map((slide) => (slide as { id?: string }).id)
    .filter((id): id is string => Boolean(id));
  return toggleSlidesHidden(slides, ids, false);
}

/**
 * 放映起始页在「可见页列表」里的下标：
 * - 当前页可见 → 它的可见页下标；
 * - 当前页隐藏 / 不存在 → 0（从第一张可见页开始放映）；
 * - 没有任何可见页 → -1（调用方应提示「所有幻灯片都已隐藏」并拒绝进入放映）。
 */
export function presentationStartIndex(slides: readonly HiddenAwareSlide[], activeSlideId: string): number {
  const visible = visibleSlides(slides);
  if (!visible.length) return -1;
  const index = visible.findIndex((slide) => (slide as { id?: string }).id === activeSlideId);
  return index < 0 ? 0 : index;
}

/** 缩略图隐藏角标的中文文案：`隐藏`（单个）或 `隐藏（3 页）`（概览按钮）。 */
export function hiddenBadgeLabel(count?: number): string {
  return typeof count === "number" && count > 1 ? `隐藏（${count} 页）` : "隐藏";
}

/** 眼睛图标：显示页 `👁`、隐藏页 `🚫`（静默回退成文字时也能看懂）。 */
export function hiddenEyeIcon(hidden: boolean): string {
  return hidden ? "🚫" : "👁";
}

/** 隐藏页的 `data-hidden` 标记值（undefined = 不输出属性，保持旧 HTML 结构）。 */
export function hiddenDataAttr(hidden: boolean | undefined): "1" | undefined {
  return hidden === true ? "1" : undefined;
}
