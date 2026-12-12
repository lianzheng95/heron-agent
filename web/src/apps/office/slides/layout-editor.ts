/**
 * 母版 / 布局编辑——前端纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 与服务端 `server/apps/slides/model.ts` 保持同一套语义：
 * - `deck.layouts[layoutId]` 保存每个版式的默认背景 / 标题样式 / 正文样式 / 强调色；
 * - 「应用到本页 / 同版式页 / 全部」把这些默认值**物化**到页面与元素上
 *   （元素级显式属性优先：只覆盖布局样式里给出的字段，其它保持不动）；
 * - 未设置布局样式时所有函数都是 no-op，旧 deck 完全兼容。
 */
import type {
  DeckContent,
  DeckTheme,
  LayoutBodyStyle,
  LayoutTitleStyle,
  Slide,
  SlideElement,
  SlideLayout,
  SlideLayoutId,
  SlideLayoutStyle,
  TextParagraph,
  TextRun,
} from "./types";
import { BUILTIN_LAYOUT_LABELS, resolveLayoutStyle } from "./custom-layouts";

export type LayoutApplyScope = "page" | "layout" | "all";

export const LAYOUT_APPLY_SCOPES: ReadonlyArray<{ id: LayoutApplyScope; label: string; hint: string }> = [
  { id: "page", label: "应用到本页", hint: "只把当前布局样式写到正在编辑的这一页" },
  { id: "layout", label: "应用到同版式页", hint: "写到所有使用该版式的页面" },
  { id: "all", label: "应用到全部", hint: "写到整份演示的所有页面" },
];

/** 8 个内置版式的中文名（Batch 15 起与 `custom-layouts.ts` 单一来源）。 */
export const LAYOUT_EDITOR_LABELS: Record<SlideLayout, string> = BUILTIN_LAYOUT_LABELS;

export const LAYOUT_EDITOR_IDS = Object.keys(LAYOUT_EDITOR_LABELS) as SlideLayout[];

/** 空布局样式（面板初始值）。 */
export function blankLayoutStyle(): SlideLayoutStyle {
  return {};
}

/**
 * 某个版式当前的有效布局样式（内置版式读 `deck.layouts`；自定义版式 = base 样式 +
 * 自定义覆盖，见 `custom-layouts.resolveLayoutStyle`）。未设置时返回空对象，方便面板双向绑定。
 */
export function layoutStyleOf(deck: Pick<DeckContent, "layouts" | "customLayouts">, layoutId: SlideLayoutId): SlideLayoutStyle {
  return resolveLayoutStyle(deck, layoutId) ?? {};
}

/** 样式里是否有任何有效字段。 */
export function hasLayoutStyle(style: SlideLayoutStyle | undefined | null): boolean {
  if (!style) return false;
  if (style.background) return true;
  if (style.accentColor) return true;
  if (style.footerText) return true;
  if (style.titleStyle && Object.keys(style.titleStyle).length) return true;
  if (style.bodyStyle && Object.keys(style.bodyStyle).length) return true;
  if (style.placeholders && Object.keys(style.placeholders).length) return true;
  return false;
}

function isEmptyStyleObject(value: unknown): boolean {
  return typeof value !== "object" || value === null || Object.keys(value as Record<string, unknown>).length === 0;
}

/**
 * 局部合并布局样式：字段传 null 清除；嵌套样式只更新给出的字段（传 null 清除该字段）；
 * 合并后为空的嵌套样式 / 整份样式会被移除。
 */
export function mergeLayoutStyle(current: SlideLayoutStyle | undefined, patch: Record<string, unknown>): SlideLayoutStyle {
  const style: SlideLayoutStyle = JSON.parse(JSON.stringify(current ?? {})) as SlideLayoutStyle;
  if ("background" in patch) {
    if (patch.background === null || patch.background === undefined) delete style.background;
    else style.background = patch.background as SlideLayoutStyle["background"];
  }
  if ("accentColor" in patch) {
    if (patch.accentColor === null || patch.accentColor === "") delete style.accentColor;
    else style.accentColor = String(patch.accentColor);
  }
  // Batch 11：母版页脚文本（null / 空串清除；新建页自动创建 footer 占位符元素）。
  if ("footerText" in patch) {
    if (patch.footerText === null || patch.footerText === undefined || patch.footerText === "") delete style.footerText;
    else style.footerText = String(patch.footerText).slice(0, 200);
  }
  if ("titleStyle" in patch) {
    if (patch.titleStyle === null) delete style.titleStyle;
    else {
      const next: LayoutTitleStyle = { ...(style.titleStyle ?? {}) };
      const raw = (patch.titleStyle ?? {}) as Record<string, unknown>;
      for (const key of ["fontSize", "color", "bold", "align"] as const) {
        if (!(key in raw)) continue;
        if (raw[key] === null || raw[key] === undefined) delete next[key];
        else (next as Record<string, unknown>)[key] = raw[key];
      }
      if (isEmptyStyleObject(next)) delete style.titleStyle;
      else style.titleStyle = next;
    }
  }
  if ("bodyStyle" in patch) {
    if (patch.bodyStyle === null) delete style.bodyStyle;
    else {
      const next: LayoutBodyStyle = { ...(style.bodyStyle ?? {}) };
      const raw = (patch.bodyStyle ?? {}) as Record<string, unknown>;
      for (const key of ["fontSize", "color", "align", "lineHeight"] as const) {
        if (!(key in raw)) continue;
        if (raw[key] === null || raw[key] === undefined) delete next[key];
        else (next as Record<string, unknown>)[key] = raw[key];
      }
      if (isEmptyStyleObject(next)) delete style.bodyStyle;
      else style.bodyStyle = next;
    }
  }
  if ("placeholders" in patch) {
    if (patch.placeholders === null) delete style.placeholders;
    else {
      // Batch 10：占位符按角色局部合并；角色传 null 移除，box 字段 null 恢复内置默认值。
      const next: NonNullable<SlideLayoutStyle["placeholders"]> = JSON.parse(
        JSON.stringify(style.placeholders ?? {}),
      ) as NonNullable<SlideLayoutStyle["placeholders"]>;
      const raw = (patch.placeholders ?? {}) as Record<string, unknown>;
      for (const role of ["title", "body", "footer"] as const) {
        if (!(role in raw)) continue;
        if (raw[role] === null) {
          delete next[role];
          continue;
        }
        const box = (raw[role] ?? {}) as Record<string, unknown>;
        const merged: Record<string, unknown> = { ...(next[role] ?? {}) };
        for (const key of ["x", "y", "w", "h", "textStyle"] as const) {
          if (!(key in box)) continue;
          if (box[key] === null || box[key] === undefined) delete merged[key];
          else merged[key] = box[key];
        }
        if (typeof merged.x !== "number" || typeof merged.y !== "number" || typeof merged.w !== "number" || typeof merged.h !== "number") {
          continue;
        }
        (next as Record<string, unknown>)[role] = merged;
      }
      if (isEmptyStyleObject(next)) delete style.placeholders;
      else style.placeholders = next;
    }
  }
  return style;
}

/** 布局样式的简短中文摘要（面板 / toast）。 */
export function layoutStyleSummary(style: SlideLayoutStyle | undefined): string {
  if (!hasLayoutStyle(style)) return "默认样式";
  const parts: string[] = [];
  if (style?.background) {
    parts.push(
      `背景${
        style.background.type === "color" ? ` ${style.background.value}` : style.background.type === "gradient" ? "渐变" : "图片"
      }`,
    );
  }
  if (style?.titleStyle && Object.keys(style.titleStyle).length) parts.push("标题样式");
  if (style?.bodyStyle && Object.keys(style.bodyStyle).length) parts.push("正文样式");
  if (style?.accentColor) parts.push(`强调色 ${style.accentColor}`);
  if (style?.placeholders && Object.keys(style.placeholders).length) parts.push("占位符位置");
  if (style?.footerText) parts.push("页脚文本");
  return parts.join("、");
}

/** 背景对象 → CSS（面板预览、画布/导出共用同一规则）。 */
export function backgroundToCss(background: SlideLayoutStyle["background"], theme: DeckTheme): string {
  if (!background) return theme.background;
  if (background.type === "image") return `#111 center / cover no-repeat url(${JSON.stringify(background.value)})`;
  return background.value;
}

function applyTitleStyle(paragraphs: TextParagraph[], style: LayoutTitleStyle | undefined): TextParagraph[] {
  if (!style) return paragraphs;
  return paragraphs.map((paragraph) => {
    const next: TextParagraph = {
      ...paragraph,
      runs: paragraph.runs.map((run): TextRun => {
        const patched: TextRun = { ...run };
        if (style.fontSize !== undefined) patched.size = style.fontSize;
        if (style.color) patched.color = style.color;
        if (style.bold !== undefined) patched.bold = style.bold;
        return patched;
      }),
    };
    if (style.align) next.align = style.align;
    return next;
  });
}

function applyBodyStyle(paragraphs: TextParagraph[], style: LayoutBodyStyle | undefined): TextParagraph[] {
  if (!style) return paragraphs;
  return paragraphs.map((paragraph) => {
    const next: TextParagraph = {
      ...paragraph,
      runs: paragraph.runs.map((run): TextRun => {
        const patched: TextRun = { ...run };
        if (style.fontSize !== undefined) patched.size = style.fontSize;
        if (style.color) patched.color = style.color;
        return patched;
      }),
    };
    if (style.align) next.align = style.align;
    if (style.lineHeight !== undefined) next.lineHeight = style.lineHeight;
    return next;
  });
}

function replaceAccentColor(elements: SlideElement[], theme: DeckTheme, accentColor: string | undefined): void {
  if (!accentColor || accentColor === theme.accent) return;
  const replace = (value: string | undefined): string | undefined =>
    value && value.toLowerCase() === theme.accent.toLowerCase() ? accentColor : value;
  const visit = (element: SlideElement): void => {
    if (element.type === "text") {
      for (const paragraph of element.paragraphs) {
        for (const run of paragraph.runs) {
          const color = replace(run.color);
          if (color) run.color = color;
        }
      }
    } else if (element.type === "shape") {
      const fill = replace(element.fill);
      if (fill) element.fill = fill;
      const stroke = replace(element.stroke);
      if (stroke) element.stroke = stroke;
    } else if (element.type === "group") {
      element.children.forEach(visit);
    }
  };
  elements.forEach(visit);
}

/**
 * 把布局样式物化到一页：背景（有才覆盖）、第一个文本元素 = 标题、其余文本 = 正文、
 * 强调色替换。返回新对象，不修改入参。
 */
export function materializeLayoutStyle(slide: Slide, style: SlideLayoutStyle | undefined, theme: DeckTheme): Slide {
  if (!hasLayoutStyle(style)) return slide;
  const copy: Slide = JSON.parse(JSON.stringify(slide)) as Slide;
  if (style?.background) copy.background = { ...style.background };
  const textElements = copy.elements.filter(
    (element): element is Extract<SlideElement, { type: "text" }> => element.type === "text",
  );
  const title =
    textElements.find((element) => element.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.text.trim()))) ??
    textElements[0];
  for (const element of textElements) {
    element.paragraphs =
      element === title ? applyTitleStyle(element.paragraphs, style?.titleStyle) : applyBodyStyle(element.paragraphs, style?.bodyStyle);
  }
  replaceAccentColor(copy.elements, theme, style?.accentColor);
  return copy;
}

/** 「应用到本页 / 同版式页 / 全部」的目标页面判断。 */
export function isLayoutScopeTarget(
  slide: Slide,
  layoutId: SlideLayoutId,
  scope: LayoutApplyScope,
  activeSlideId?: string,
): boolean {
  if (scope === "all") return true;
  if (scope === "layout") return slide.layout === layoutId;
  return slide.id === activeSlideId;
}

/** 按作用域把布局样式物化到页面（返回新的 slides 数组）。 */
export function applyLayoutToSlides(
  slides: Slide[],
  layoutId: SlideLayoutId,
  scope: LayoutApplyScope,
  activeSlideId: string | undefined,
  style: SlideLayoutStyle | undefined,
  theme: DeckTheme,
): Slide[] {
  if (!hasLayoutStyle(style)) return slides;
  return slides.map((slide) =>
    isLayoutScopeTarget(slide, layoutId, scope, activeSlideId) ? materializeLayoutStyle(slide, style, theme) : slide,
  );
}
