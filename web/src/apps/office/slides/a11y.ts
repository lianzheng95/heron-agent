/**
 * 放映 / 演讲者视图 / 画布元素的**无障碍纯函数**（Batch 16）。
 *
 * 这个模块没有 React / DOM 依赖，Node 测试可直接 import；DOM 相关逻辑
 * （真实 querySelectorAll、focus()）留在 `presenter-view.tsx` / `canvas.tsx`
 * / `shortcut-overlay.tsx`，这里只提供可单测的规则：
 *
 * - `focusTrapIndex`：焦点陷阱 / Tab 循环的下标计算（HUD 控件、快捷键弹层）；
 * - `elementAriaLabel`：画布元素的 `aria-label`（类型 + 文本摘要 + 锁定状态）；
 * - `elementFocusOrder` / `nextElementFocusId`：元素 Tab 顺序（按 z 轴，即视觉前后）；
 * - `pageLiveText` / `presentationLiveText`：`aria-live="polite"` 播报文本
 *   （当前页 + 自动放映状态）；
 * - `FOCUSABLE_SELECTOR`：可聚焦控件选择器（HUD / 弹层用同一套）。
 *
 * 测试见 `tests/office-slides.test.ts` 的 Batch 16 小节。
 */
import { chartTypeLabel } from "./chart";
import { shapeLabel } from "./shapes";
import type { ElementType, SlideElement } from "./types";

/**
 * 标准可聚焦控件选择器（不含 `[disabled]` 与 `tabindex="-1"`）。
 * HUD 焦点陷阱、快捷键弹层、元素 Tab 循环共用；与 DOM 中的 `tabIndex` 语义一致。
 */
export const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/**
 * 焦点陷阱 / Tab 循环的下标：
 * - `count <= 0` 返回 -1（没有可聚焦控件）；
 * - 当前下标非法（-1 / 越界）时：向前 Tab 从最后一个开始，否则从第一个开始；
 * - 否则按方向循环（Shift+Tab 反向），始终落在 `[0, count)` 内。
 *
 * 用于 HUD 内 Tab 循环，以及快捷键弹层把焦点限制在弹层控件内。
 */
export function focusTrapIndex(current: number, count: number, shift = false): number {
  const total = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  if (total <= 0) return -1;
  const safeCurrent =
    Number.isFinite(current) && current >= 0 && current < total ? Math.trunc(current) : shift ? total : -1;
  const next = shift ? safeCurrent - 1 : safeCurrent + 1;
  return ((next % total) + total) % total;
}

/** 元素类型中文标签（aria-label 前缀）。 */
export const ELEMENT_TYPE_LABELS: Readonly<Record<ElementType, string>> = {
  text: "文本",
  image: "图片",
  shape: "形状",
  table: "表格",
  chart: "图表",
};

/** aria-label 里文本摘要的最大长度（超出截断并加省略号）。 */
export const ELEMENT_ARIA_TEXT_MAX = 32;

/** 从文本段落里取可读摘要（取第一段有内容的 run，压缩空白后截断）。 */
function textElementSummary(element: Extract<SlideElement, { type: "text" }>, max: number): string {
  const parts: string[] = [];
  for (const paragraph of element.paragraphs) {
    for (const run of paragraph.runs) {
      const text = typeof run.text === "string" ? run.text.replace(/\s+/g, " ").trim() : "";
      if (text) parts.push(text);
      if (parts.join(" ").length >= max) break;
    }
    if (parts.join(" ").length >= max) break;
  }
  const joined = parts.join(" ").trim();
  if (!joined) return "";
  return joined.length > max ? `${joined.slice(0, max)}…` : joined;
}

/**
 * 元素的无障碍标签：`文本元素「季度总结」 · 已锁定` / `表格元素（3 行 × 4 列）`。
 * 组合只描述自身（不递归展开子元素，避免标签过长）。
 */
export function elementAriaLabel(element: SlideElement): string {
  const label = elementAriaLabelCore(element);
  const locked = element.locked === true ? " · 已锁定" : "";
  const placeholder = element.placeholder ? ` · ${element.placeholder === "title" ? "标题" : element.placeholder === "body" ? "正文" : "页脚"}占位符` : "";
  return `${label}${placeholder}${locked}`;
}

function elementAriaLabelCore(element: SlideElement): string {
  if (element.type === "text") {
    const summary = textElementSummary(element, ELEMENT_ARIA_TEXT_MAX);
    return summary ? `文本元素「${summary}」` : "文本元素（空）";
  }
  if (element.type === "image") return "图片元素";
  if (element.type === "shape") return `形状元素（${shapeLabel(element.shape)}）`;
  if (element.type === "table") {
    const rows = Math.max(0, element.rows.length);
    const cols = rows ? Math.max(0, element.rows[0]?.length ?? 0) : 0;
    return `表格元素（${rows} 行 × ${cols} 列）`;
  }
  if (element.type === "chart") return `图表元素（${chartTypeLabel(element.chartType)}）`;
  return `组合元素（${element.children.length} 个子元素）`;
}

/**
 * 画布元素 Tab 顺序：按 z 轴升序（与画布渲染顺序一致），z 相同时保持数组顺序。
 * 返回新数组，不修改入参。
 */
export function elementFocusOrder(elements: readonly SlideElement[]): SlideElement[] {
  return elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => a.element.z - b.element.z || a.index - b.index)
    .map((entry) => entry.element);
}

/**
 * Tab / Shift+Tab 的下一个元素 id（在元素之间循环；空列表返回 undefined）。
 * 当前元素不在列表中（例如刚进入画布）时从第一个 / 最后一个开始。
 */
export function nextElementFocusId(
  elements: readonly SlideElement[],
  currentId: string | undefined,
  shift = false,
): string | undefined {
  const ordered = elementFocusOrder(elements);
  if (!ordered.length) return undefined;
  const current = currentId === undefined ? -1 : ordered.findIndex((element) => element.id === currentId);
  const index = focusTrapIndex(current, ordered.length, shift);
  return index >= 0 ? ordered[index]?.id : undefined;
}

/** 当前页播报文本：`第 3 / 10 页`（非法页数归零，与 `progressLabel` 口径一致）。 */
export function pageLiveText(index: number, total: number): string {
  const pageTotal = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  if (!pageTotal) return "第 0 / 0 页";
  const current = Number.isFinite(index) ? Math.min(pageTotal - 1, Math.max(0, Math.trunc(index))) : 0;
  return `第 ${current + 1} / ${pageTotal} 页`;
}

/**
 * 屏幕阅读器 live region 文本：当前页 + 自动放映状态（如 `第 3 / 10 页。自动放映：开 · 5 秒/页 · 循环 · 计时中`）。
 * `autoPlaySummary` 为空时不追加（未开启自动放映 / 旧调用方）。
 */
export function presentationLiveText(input: { index: number; total: number; autoPlaySummary?: string }): string {
  const page = pageLiveText(input.index, input.total);
  const summary = typeof input.autoPlaySummary === "string" ? input.autoPlaySummary.trim() : "";
  return summary ? `${page}。${summary}` : page;
}

/** 画布元素的键盘动作：Tab 在元素间移动、Enter/空格选中、（其余交给编辑器全局快捷键）。 */
export function canvasElementKeyAction(input: {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): "next-element" | "previous-element" | "activate" | "none" {
  if (!input || typeof input.key !== "string") return "none";
  if (input.ctrlKey || input.metaKey || input.altKey) return "none";
  if (input.key === "Tab") return input.shiftKey ? "previous-element" : "next-element";
  if (input.key === "Enter" || input.key === " ") return "activate";
  return "none";
}
