/**
 * 在线演示——版式引擎、内置主题与元素自动排布。
 *
 * 一页幻灯片 = 背景 + 一组绝对定位元素。版式（layout）决定初始元素的种类与位置：
 * 封面、标题和内容、章节页、双栏、空白、引用、图文、对比。主题提供配色与字体，
 * 版式元素只引用主题字段，因此换主题后整份演示的观感立即一致地改变。
 *
 * 约定：本模块输出的一定是 `SlideElement[]` 合法结构（几何已钳制、id 唯一），
 * 上层服务不再二次猜测。
 */
import { uid } from "../../clock.js";
import { cleanText, pickEnum, rawText } from "../util.js";
import {
  CANVAS,
  DEFAULT_FOOTER_PLACEHOLDER,
  DEFAULT_SIZE,
  DEFAULT_THEME,
  MAX_CUSTOM_LAYOUT_NAME,
  MAX_ELEMENTS_PER_SLIDE,
  MAX_FOOTER_TEXT,
  MAX_NOTES,
  PLACEHOLDER_ROLE_LABELS,
  SIZE_PRESETS,
  SLIDE_LAYOUTS,
  SLIDE_TRANSITIONS,
  effectiveLayoutPlaceholders,
  isCustomLayoutId,
  layoutBaseOf,
  makeParagraph,
  normalizeBackground,
  normalizeElement,
  normalizeElementList,
  normalizeParagraph,
  normalizeTheme,
  scalePlaceholderBox,
  transformElement,
  type Box,
  type CustomLayoutId,
  type DeckContent,
  type DeckCustomLayout,
  type DeckCustomLayouts,
  type DeckSize,
  type DeckTheme,
  type LayoutBodyStyle,
  type LayoutPlaceholder,
  type LayoutPlaceholderTextStyle,
  type LayoutTitleStyle,
  type PlaceholderRole,
  type Slide,
  type SlideElement,
  type SlideLayout,
  type SlideLayoutId,
  type SlideLayoutPlaceholders,
  type SlideLayoutStyle,
  type SlideTransition,
  type TextElement,
  type TextParagraph,
  type TextRun,
} from "./model.js";

// ------------------------------------------------------------------- 主题

function theme(partial: Partial<DeckTheme> & Pick<DeckTheme, "name">): DeckTheme {
  return normalizeTheme({ ...DEFAULT_THEME, ...partial });
}

/** 六套内置主题：晴空 / 墨黑 / 商务蓝 / 暖橙 / 森林 / 极简。字段齐全，可整体替换。 */
export const BUILTIN_THEMES: DeckTheme[] = [
  theme({
    name: "晴空",
    background: "#eef4fb",
    textColor: "#0f2740",
    accent: "#2f7cf6",
    accent2: "#7cc4ff",
    surface: "#ffffff",
    fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  }),
  theme({
    name: "墨黑",
    background: "#101418",
    textColor: "#f3f6f9",
    accent: "#f0b429",
    accent2: "#5b8def",
    surface: "#1b2129",
    fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  }),
  theme({
    name: "商务蓝",
    background: "#f7f9fd",
    textColor: "#0b1f3a",
    accent: "#1d4ed8",
    accent2: "#3b82f6",
    surface: "#ffffff",
    fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  }),
  theme({
    name: "暖橙",
    background: "#fff8f0",
    textColor: "#3b2314",
    accent: "#f5733a",
    accent2: "#ffb37a",
    surface: "#ffffff",
    fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  }),
  theme({
    name: "森林",
    background: "#f3f8f2",
    textColor: "#12291b",
    accent: "#2f855a",
    accent2: "#8fd19e",
    surface: "#ffffff",
    fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  }),
  theme({
    name: "极简",
    background: "#ffffff",
    textColor: "#111111",
    accent: "#333333",
    accent2: "#bdbdbd",
    surface: "#f5f5f5",
    fontFamily: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif',
  }),
];

export function listThemes(): DeckTheme[] {
  return BUILTIN_THEMES.map((item) => ({ ...item }));
}

export function findTheme(name: unknown): DeckTheme {
  const wanted = cleanText(name, 40);
  return { ...(BUILTIN_THEMES.find((item) => item.name === wanted) ?? DEFAULT_THEME) };
}

export const LAYOUT_LABELS: Record<SlideLayout, string> = {
  title: "封面",
  title_content: "标题和内容",
  section: "章节页",
  two_column: "双栏",
  blank: "空白",
  quote: "引用",
  image_title: "图文页",
  comparison: "对比页",
};

// ------------------------------------------------- Batch 15：自定义版式
//
// 自定义版式 = 内置版式（base）的克隆 + 可独立编辑的 name / 标题样式 / 正文样式 /
// 占位符 / 页脚文本。背景与强调色始终跟随 base 版式的布局样式（见 model.resolveLayoutStyle）。
// 这里的辅助函数负责「创建克隆」「中文标签」「列表」，HTTP / 工具 / 前端共用同一套语义。

/**
 * Batch 15：从内置版式克隆一个自定义版式定义。`style` 取 base 版式当前的布局样式
 * （缺省空对象），因此新建的自定义版式与 base 版式初始观感一致；之后可独立编辑。
 */
export function customLayoutFromBase(
  key: CustomLayoutId,
  name: string,
  base: SlideLayout,
  style?: SlideLayoutStyle,
): DeckCustomLayout {
  const definition: DeckCustomLayout = { name: cleanText(name, MAX_CUSTOM_LAYOUT_NAME), base };
  if (style?.titleStyle) definition.titleStyle = JSON.parse(JSON.stringify(style.titleStyle)) as LayoutTitleStyle;
  if (style?.bodyStyle) definition.bodyStyle = JSON.parse(JSON.stringify(style.bodyStyle)) as LayoutBodyStyle;
  if (style?.placeholders) {
    definition.placeholders = JSON.parse(JSON.stringify(style.placeholders)) as SlideLayoutPlaceholders;
  }
  if (style?.footerText) definition.footerText = style.footerText;
  return definition;
}

/** Batch 15：版式 id 的中文标签（自定义版式显示用户起的名字）。 */
export function layoutLabelOf(
  deck: Pick<DeckContent, "customLayouts">,
  layout: SlideLayoutId,
): string {
  if (isCustomLayoutId(layout)) {
    const custom = deck.customLayouts?.[layout];
    if (custom?.name) return custom.name;
    return LAYOUT_LABELS[layoutBaseOf(deck.customLayouts, layout)];
  }
  return LAYOUT_LABELS[layout] ?? layout;
}

/** Batch 15：编辑器版式下拉的选项（内置 8 + 自定义，顺序稳定：内置在前、自定义按定义顺序）。 */
export function layoutOptionsOf(
  deck: Pick<DeckContent, "customLayouts">,
): Array<{ id: SlideLayoutId; label: string; base?: SlideLayout; custom: boolean }> {
  const options: Array<{ id: SlideLayoutId; label: string; base?: SlideLayout; custom: boolean }> = SLIDE_LAYOUTS.map(
    (layout) => ({ id: layout, label: LAYOUT_LABELS[layout], custom: false }),
  );
  for (const [key, custom] of Object.entries(deck.customLayouts ?? {})) {
    options.push({ id: key as CustomLayoutId, label: custom.name, base: custom.base, custom: true });
  }
  return options;
}

export const TRANSITION_LABELS: Record<SlideTransition, string> = {
  none: "无",
  fade: "淡入淡出",
  slide: "推入",
  zoom: "缩放",
  push: "平移推入",
  wipe: "擦除",
  cover: "覆盖",
};

/** 一页的输入描述（新建页 / 新建演示 / 模板共用）。 */
export interface SlideSpec {
  layout?: unknown;
  title?: unknown;
  subtitle?: unknown;
  bullets?: unknown;
  notes?: unknown;
  background?: unknown;
  transition?: unknown;
  /** 图文页右侧图片（http(s) 或 data:image）。 */
  image?: unknown;
  /** 对比页左右栏标题与正文（缺省时把 bullets 对半分）。 */
  leftTitle?: unknown;
  rightTitle?: unknown;
  leftBullets?: unknown;
  rightBullets?: unknown;
  /** 派生版式之外追加的元素（缺坐标时自动排到内容下方）。 */
  elements?: unknown[];
}

export function specTitle(spec: SlideSpec): string {
  return cleanText(spec.title, 200);
}

export function bulletLines(value: unknown, max = 40): string[] {
  if (typeof value === "string") {
    return value
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*(?:[-•*·]|\d+[.)、])\s*/, "").trim())
      .filter(Boolean)
      .slice(0, max);
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => rawText(item, 2_000).trim())
    .filter(Boolean)
    .slice(0, max);
}

function splitHalf<T>(items: T[]): [T[], T[]] {
  const middle = Math.ceil(items.length / 2);
  return [items.slice(0, middle), items.slice(middle)];
}

// ------------------------------------------------------------- 元素构造

function element(raw: Record<string, unknown>, z: number): SlideElement {
  return normalizeElement({ ...raw, z }, z, { fallbackBox: { x: 72, y: 160, w: 400, h: 120 } });
}

function bar(x: number, y: number, w: number, h: number, fill: string, z = 0): SlideElement {
  return element({ type: "shape", shape: "rect", x, y, w, h, fill }, z);
}

function card(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  stroke: string,
  z = 0,
): SlideElement {
  return element({ type: "shape", shape: "roundRect", x, y, w, h, fill, stroke, strokeWidth: 1.5, radius: 18 }, z);
}

function textBox(
  x: number,
  y: number,
  w: number,
  h: number,
  paragraphs: TextParagraph[],
  z: number,
  fill?: string,
  placeholder?: PlaceholderRole,
): SlideElement {
  return element(
    {
      type: "text",
      x,
      y,
      w,
      h,
      paragraphs,
      ...(fill ? { style: { fill } } : {}),
      // Batch 10：版式引擎生成的标题/正文文本框带占位符标记，位置由下面的
      // `applyPlaceholderGeometry` 用母版占位符框覆盖（默认框与设计几何一致）。
      ...(placeholder ? { placeholder } : {}),
    },
    z,
  );
}

function titleParagraphs(title: string, size: number, color: string, bold = true): TextParagraph[] {
  return [
    normalizeParagraph({
      runs: [{ text: title, bold, size, color }],
    }),
  ];
}

function bulletParagraphs(lines: string[], theme: DeckTheme, size = 20): TextParagraph[] {
  const paragraphs = lines.map((line) =>
    normalizeParagraph({
      runs: [{ text: line, size, color: theme.textColor }],
      bullet: true,
      spaceAfter: 10,
      lineHeight: 1.4,
    }),
  );
  return paragraphs.length ? paragraphs : [normalizeParagraph({ runs: [] })];
}

// ------------------------------------------------ 布局（母版）默认样式应用

/** 把布局标题样式套到一组段落上（只覆盖样式里显式给出的字段）。 */
export function applyTitleStyle(paragraphs: TextParagraph[], style: LayoutTitleStyle | undefined): TextParagraph[] {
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

/** 把布局正文样式套到一组段落上（字号/颜色/对齐/行高）。 */
export function applyBodyStyle(paragraphs: TextParagraph[], style: LayoutBodyStyle | undefined): TextParagraph[] {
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

/**
 * 把布局的强调色写进元素：版式引擎生成的强调色短条 / 竖线 / 引用署名等都用
 * `theme.accent` 作填充或文字色，这里统一替换成布局 `accentColor`。
 */
export function applyLayoutAccent(elements: SlideElement[], theme: DeckTheme, accentColor: string | undefined): void {
  if (!accentColor || accentColor === theme.accent) return;
  const replaceColor = (value: string | undefined): string | undefined =>
    value && value.toLowerCase() === theme.accent.toLowerCase() ? accentColor : value;
  const visit = (element: SlideElement): void => {
    if (element.type === "text") {
      for (const paragraph of element.paragraphs) {
        for (const run of paragraph.runs) {
          const color = replaceColor(run.color);
          if (color) run.color = color;
        }
      }
    } else if (element.type === "shape") {
      const fill = replaceColor(element.fill);
      if (fill) element.fill = fill;
      const stroke = replaceColor(element.stroke);
      if (stroke) element.stroke = stroke;
    } else if (element.type === "group") {
      element.children.forEach(visit);
    }
  };
  elements.forEach(visit);
}

/** 找出页面里「标题元素」：第一个含文本的顶层 text 元素；其余含文本元素视为正文。 */
function textElementsOf(elements: SlideElement[]): Array<Extract<SlideElement, { type: "text" }>> {
  return elements.filter((element): element is Extract<SlideElement, { type: "text" }> => element.type === "text");
}

function hasText(element: SlideElement): boolean {
  if (element.type !== "text") return false;
  return element.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.text.trim().length > 0));
}

/**
 * 把布局样式套到一页幻灯片的顶层文本元素上：
 * - 第一个有文字的文本元素当作标题（套 titleStyle），其余文本元素当作正文（套 bodyStyle）；
 * - 强调色替换（accentColor）；
 * - 元素上已有的几何/字体等显式属性保持不变（只覆盖样式里给出的字段）。
 */
export function applyLayoutStyleToElements(
  elements: SlideElement[],
  style: SlideLayoutStyle | undefined,
  theme: DeckTheme,
): SlideElement[] {
  if (!style) return elements;
  const textElements = textElementsOf(elements);
  const title = textElements.find((element) => hasText(element)) ?? textElements[0];
  for (const element of textElements) {
    const isTitle = element === title;
    element.paragraphs = isTitle
      ? applyTitleStyle(element.paragraphs, style.titleStyle)
      : applyBodyStyle(element.paragraphs, style.bodyStyle);
  }
  applyLayoutAccent(elements, theme, style.accentColor);
  return elements;
}

/**
 * 切换版式时继承新布局的默认样式（元素级显式属性优先——只覆盖样式里给出的字段）。
 * 背景不需要复制到页面上：渲染 / 导出时通过 `resolveSlideBackground` 动态继承，
 * 这样以后继续编辑布局也能同步到没有自定义背景的页面。
 */
export function inheritLayoutStyle(slide: Slide, style: SlideLayoutStyle | undefined, theme: DeckTheme): Slide {
  if (!style) return slide;
  const elements = slide.elements.map((element) => JSON.parse(JSON.stringify(element)) as SlideElement);
  applyLayoutStyleToElements(elements, style, theme);
  return { ...slide, elements };
}

/** 布局样式的中文摘要（HTTP / 工具返回与 UI 面板共用）。 */
export function layoutStyleSummary(style: SlideLayoutStyle | undefined): string {
  if (!style) return "默认样式";
  const parts: string[] = [];
  if (style.background) parts.push(`背景 ${style.background.type === "color" ? style.background.value : style.background.type}`);
  if (style.titleStyle) parts.push("标题样式");
  if (style.bodyStyle) parts.push("正文样式");
  if (style.accentColor) parts.push(`强调色 ${style.accentColor}`);
  if (style.placeholders) parts.push("占位符位置");
  if (style.footerText) parts.push("页脚文本");
  return parts.length ? parts.join("、") : "默认样式";
}

/** Batch 15：自定义版式的中文摘要（`基于「封面」` + 已覆盖的样式字段）。 */
export function customLayoutSummary(layout: DeckCustomLayout): string {
  const base = LAYOUT_LABELS[layout.base] ?? layout.base;
  const parts: string[] = [];
  if (layout.titleStyle) parts.push("标题样式");
  if (layout.bodyStyle) parts.push("正文样式");
  if (layout.placeholders) parts.push("占位符位置");
  if (layout.footerText) parts.push("页脚文本");
  return `基于「${base}」${parts.length ? `· ${parts.join("、")}` : "· 跟随基础版式样式"}`;
}

// -------------------------------------------------------------- 版式引擎

export interface LayoutContext {
  title: string;
  subtitle: string;
  bullets: string[];
  image?: string;
  leftTitle: string;
  rightTitle: string;
  leftBullets: string[];
  rightBullets: string[];
}

export function layoutContext(spec: SlideSpec): LayoutContext {
  const bullets = bulletLines(spec.bullets);
  const subtitle = cleanText(spec.subtitle, 400) || (bullets.length ? bullets[0] : "");
  const [leftDefault, rightDefault] = splitHalf(bullets);
  return {
    title: specTitle(spec),
    subtitle,
    bullets,
    image: typeof spec.image === "string" ? spec.image : undefined,
    leftTitle: cleanText(spec.leftTitle, 120) || "要点 A",
    rightTitle: cleanText(spec.rightTitle, 120) || "要点 B",
    leftBullets: bulletLines(spec.leftBullets).length ? bulletLines(spec.leftBullets) : leftDefault,
    rightBullets: bulletLines(spec.rightBullets).length ? bulletLines(spec.rightBullets) : rightDefault,
  };
}

/** 内置画布尺寸预设（HTTP /themes 与编辑器下拉共用）。 */
export function sizeCatalog(): Array<{ id: string; label: string; width: number; height: number }> {
  return SIZE_PRESETS.map((item) => ({ ...item }));
}

/**
 * 版式元素按画布尺寸等比缩放：版式引擎以 960×540 为「设计画布」编写，
 * 输出时 x/w 乘宽比、y/h 乘高比、字号与描边取两个比例中较小者，
 * 因此 4:3 / 16:10 / 自定义尺寸下版式仍然铺满内容区且不会越界。
 */
function scaleLayoutElements(elements: SlideElement[], size: DeckSize): SlideElement[] {
  if (size.width === DEFAULT_SIZE.width && size.height === DEFAULT_SIZE.height) return elements;
  const sx = size.width / DEFAULT_SIZE.width;
  const sy = size.height / DEFAULT_SIZE.height;
  return elements.map((element, index) =>
    normalizeElement(transformElement(element, { sx, sy }), index, {
      size,
      fallbackBox: { x: 0, y: 0, w: 100, h: 40 },
    }),
  );
}

/** 按版式生成初始元素；先按 960×540 设计画布生成，再按实际画布尺寸等比缩放。 */
export function createLayoutElements(
  layout: SlideLayout,
  spec: SlideSpec,
  theme: DeckTheme,
  size: DeckSize = DEFAULT_SIZE,
  layoutStyle?: SlideLayoutStyle,
): SlideElement[] {
  const context = layoutContext(spec);
  const elements: SlideElement[] = [];
  const text = theme.textColor;
  const accent = theme.accent;

  switch (layout) {
    case "title": {
      elements.push(bar(96, 176, 64, 8, accent, 0));
      elements.push(textBox(96, 196, 768, 150, titleParagraphs(context.title || "请输入标题", 52, text), 1, undefined, "title"));
      const subtitle = context.subtitle || (context.bullets[1] ?? "");
      elements.push(
        textBox(
          96,
          350,
          768,
          96,
          subtitle
            ? [
                normalizeParagraph({
                  runs: [{ text: subtitle, size: 22, color: text }],
                  spaceAfter: 4,
                }),
              ]
            : [normalizeParagraph({ runs: [] })],
          2,
          undefined,
          "body",
        ),
      );
      break;
    }
    case "title_content": {
      elements.push(textBox(72, 48, 816, 80, titleParagraphs(context.title, 34, text), 1, undefined, "title"));
      elements.push(bar(72, 136, 88, 5, accent, 0));
      elements.push(textBox(72, 168, 816, 320, bulletParagraphs(context.bullets, theme), 2, undefined, "body"));
      break;
    }
    case "section": {
      elements.push(bar(72, 196, 12, 148, accent, 0));
      elements.push(textBox(112, 190, 760, 120, titleParagraphs(context.title, 46, text), 1, undefined, "title"));
      const subtitle = context.subtitle || (context.bullets[1] ?? "");
      elements.push(
        textBox(
          112,
          322,
          760,
          96,
          subtitle
            ? [normalizeParagraph({ runs: [{ text: subtitle, size: 22, color: text }] })]
            : [normalizeParagraph({ runs: [] })],
          2,
          undefined,
          "body",
        ),
      );
      break;
    }
    case "two_column": {
      elements.push(textBox(72, 48, 816, 80, titleParagraphs(context.title, 32, text), 1, undefined, "title"));
      elements.push(bar(72, 136, 88, 5, accent, 0));
      elements.push(textBox(72, 168, 384, 324, bulletParagraphs(context.leftBullets, theme, 18), 2, undefined, "body"));
      elements.push(bar(480, 168, 2, 324, theme.accent2, 0));
      elements.push(textBox(504, 168, 384, 324, bulletParagraphs(context.rightBullets, theme, 18), 2));
      break;
    }
    case "blank": {
      break;
    }
    case "quote": {
      elements.push(bar(96, 152, 8, 132, accent, 0));
      elements.push(
        textBox(
          136,
          140,
          720,
          220,
          [
            normalizeParagraph({
              runs: [{ text: context.title || "在这里写一句引用", size: 32, italic: true, color: text }],
            }),
          ],
          1,
          undefined,
          "title",
        ),
      );
      const attribution = context.subtitle || (context.bullets[1] ?? "");
      elements.push(
        textBox(
          136,
          382,
          720,
          64,
          [
            normalizeParagraph({
              align: "right",
              runs: [{ text: attribution, size: 18, color: theme.accent }],
            }),
          ],
          2,
          undefined,
          "body",
        ),
      );
      break;
    }
    case "image_title": {
      elements.push(bar(72, 92, 64, 6, accent, 0));
      elements.push(textBox(72, 112, 432, 160, titleParagraphs(context.title, 38, text), 1, undefined, "title"));
      elements.push(textBox(72, 300, 432, 180, bulletParagraphs(context.bullets, theme, 18), 2, undefined, "body"));
      elements.push(card(536, 56, 368, 428, theme.surface, theme.accent2, 0));
      if (context.image) {
        elements.push(
          element(
            { type: "image", src: context.image, x: 552, y: 72, w: 336, h: 396, fit: "cover", radius: 12 },
            1,
          ),
        );
      }
      break;
    }
    case "comparison": {
      elements.push(textBox(72, 44, 816, 76, titleParagraphs(context.title, 30, text), 1, undefined, "title"));
      elements.push(card(72, 144, 384, 330, theme.surface, theme.accent, 0));
      elements.push(card(504, 144, 384, 330, theme.surface, theme.accent2, 0));
      elements.push(
        textBox(96, 164, 336, 52, [normalizeParagraph({ runs: [{ text: context.leftTitle, bold: true, size: 22, color: theme.accent }] })], 1),
      );
      elements.push(
        textBox(96, 224, 336, 228, bulletParagraphs(context.leftBullets, theme, 16), 2, undefined, "body"),
      );
      elements.push(
        textBox(528, 164, 336, 52, [normalizeParagraph({ runs: [{ text: context.rightTitle, bold: true, size: 22, color: accent }] })], 1),
      );
      elements.push(
        textBox(528, 224, 336, 228, bulletParagraphs(context.rightBullets, theme, 16), 2),
      );
      break;
    }
    default: {
      elements.push(textBox(72, 168, 816, 320, bulletParagraphs(context.bullets, theme), 1));
      break;
    }
  }
  applyLayoutStyleToElements(elements, layoutStyle, theme);
  // Batch 10：把母版占位符框（960×540 设计像素）写到带标记的标题/正文元素上，
  // 再按实际画布等比缩放，因此占位符位置在 4:3 / 16:10 / 自定义尺寸下同样成立。
  applyPlaceholderGeometry(elements, layout, layoutStyle);
  // Batch 11：布局配置了 footerText 时，新建页自动创建页脚占位符文本元素
  // （位置取 placeholders.footer 或内置默认页脚框，随画布等比缩放）。
  const footer = elements.length < MAX_ELEMENTS_PER_SLIDE ? createFooterPlaceholderElement(layoutStyle, theme, elements.length) : undefined;
  if (footer) elements.push(footer);
  return scaleLayoutElements(elements.slice(0, MAX_ELEMENTS_PER_SLIDE), size);
}

/**
 * Batch 10：用母版占位符框覆盖版式引擎生成的标题/正文文本几何。
 * 默认占位符与版式引擎几何一致，因此未自定义占位符时视觉不变。
 */
export function applyPlaceholderGeometry(
  elements: SlideElement[],
  layout: SlideLayout,
  style: SlideLayoutStyle | undefined,
): void {
  const plan = effectiveLayoutPlaceholders(layout, style?.placeholders);
  for (const element of elements) {
    if (element.type !== "text" || !element.placeholder) continue;
    const box = plan[element.placeholder as "title" | "body"];
    if (!box) continue;
    element.x = box.x;
    element.y = box.y;
    element.w = box.w;
    element.h = box.h;
  }
}

// --------------------------------------------------- 母版页脚占位符（Batch 11）

/**
 * Batch 11：某版式的有效页脚框（960×540 设计画布 px）：
 * 布局 `placeholders.footer` 优先，否则用内置默认页脚框（底部安全区）。
 */
export function layoutFooterPlaceholder(style: SlideLayoutStyle | undefined): LayoutPlaceholder {
  return { ...(style?.placeholders?.footer ?? DEFAULT_FOOTER_PLACEHOLDER) };
}

/** Batch 11：某版式配置的页脚文本（空串 = 不创建页脚占位符元素）。 */
export function layoutFooterText(style: SlideLayoutStyle | undefined): string {
  return cleanText(style?.footerText, MAX_FOOTER_TEXT);
}

/**
 * Batch 11：按布局 `footerText` 创建一个 `placeholder:"footer"` 文本元素
 * （960×540 设计画布坐标；由版式引擎统一缩放）。没有配置 footerText 时返回 undefined。
 * 这是「新建页自动创建页脚占位符元素」的唯一入口（切换版式只更新已有页脚的位置）。
 */
export function createFooterPlaceholderElement(
  style: SlideLayoutStyle | undefined,
  theme: DeckTheme,
  z = 100,
): TextElement | undefined {
  const text = layoutFooterText(style);
  if (!text) return undefined;
  const box = layoutFooterPlaceholder(style);
  const extra = style?.placeholders?.footer?.textStyle;
  const run: TextRun = {
    text,
    size: extra?.fontSize ?? 14,
    color: extra?.color ?? theme.textColor,
    ...(extra?.bold !== undefined ? { bold: extra.bold } : {}),
  };
  const paragraph: TextParagraph = normalizeParagraph({
    runs: [run],
    align: extra?.align ?? "center",
    ...(extra?.lineHeight !== undefined ? { lineHeight: extra.lineHeight } : {}),
  });
  return element(
    {
      type: "text",
      placeholder: "footer",
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      paragraphs: [paragraph],
    },
    z,
  ) as TextElement;
}

/** 占位符元素的一套文字样式（标题/正文布局样式 + 占位符 textStyle 覆盖）。 */
function applyPlaceholderRoleStyle(
  element: TextElement,
  role: PlaceholderRole,
  style: SlideLayoutStyle | undefined,
): void {
  // Batch 11：footer 只套用 placeholders.footer.textStyle，不套 bodyStyle（页脚字号小得多）。
  const roleStyle =
    role === "title" ? style?.titleStyle : role === "body" ? style?.bodyStyle : undefined;
  const extra: LayoutPlaceholderTextStyle | undefined = style?.placeholders?.[role]?.textStyle;
  if (!roleStyle && !extra) return;
  element.paragraphs = element.paragraphs.map((paragraph) => {
    const next: TextParagraph = {
      ...paragraph,
      runs: paragraph.runs.map((run): TextRun => {
        const patched: TextRun = { ...run };
        if (roleStyle?.fontSize !== undefined) patched.size = roleStyle.fontSize;
        if (roleStyle?.color) patched.color = roleStyle.color;
        if ("bold" in (roleStyle ?? {}) && (roleStyle as LayoutTitleStyle).bold !== undefined) {
          patched.bold = (roleStyle as LayoutTitleStyle).bold;
        }
        if (extra?.fontSize !== undefined) patched.size = extra.fontSize;
        if (extra?.color) patched.color = extra.color;
        if (extra?.bold !== undefined) patched.bold = extra.bold;
        return patched;
      }),
    };
    if (roleStyle?.align) next.align = roleStyle.align;
    if ("lineHeight" in (roleStyle ?? {}) && (roleStyle as LayoutBodyStyle).lineHeight !== undefined) {
      next.lineHeight = (roleStyle as LayoutBodyStyle).lineHeight;
    }
    if (extra?.align) next.align = extra.align;
    if (extra?.lineHeight !== undefined) next.lineHeight = extra.lineHeight;
    return next;
  });
}

function placeholderTextContent(element: SlideElement): string {
  if (element.type !== "text") return "";
  return element.paragraphs
    .flatMap((paragraph) => paragraph.runs.map((run) => run.text))
    .join("")
    .trim();
}

/**
 * Batch 10：切换版式时应用目标版式的占位符（保留内容）。
 *
 * - 已有 `placeholder` 标记的标题/正文元素：**内容不动**，只更新为新版式占位符的位置
 *   尺寸并重新继承布局样式（这就是「切换版式保留内容」）；
 * - 旧 deck（没有占位符标记）：把第一个有文字的文本元素认作标题占位符、下一个认作
 *   正文占位符，同样只挪位置不改文字；
 * - 仍然缺少的角色（例如从空白页切到内容页）：自动创建一个空占位符文本元素；
 * - 其它元素（装饰条、图片、表格、图表…）完全不动；删除过的占位符元素不会被重建，
 *   除非切换版式时该角色本身缺失（删除后读取/保存/自动保存都不会自动重建）。
 */
export function switchLayoutPlaceholders(
  slide: Slide,
  layout: SlideLayoutId,
  style: SlideLayoutStyle | undefined,
  size: DeckSize = DEFAULT_SIZE,
  customLayouts?: DeckCustomLayouts,
): Slide {
  const plan = effectiveLayoutPlaceholders(layout, style?.placeholders, customLayouts);
  const elements = JSON.parse(JSON.stringify(slide.elements)) as SlideElement[];
  const usedIds = new Set<string>();
  let maxZ = 0;
  for (const element of elements) {
    usedIds.add(element.id);
    maxZ = Math.max(maxZ, element.z);
  }
  const scaled = (role: "title" | "body"): Box => scalePlaceholderBox(plan[role], size);
  const roleElement = (role: PlaceholderRole): SlideElement | undefined =>
    elements.find((element) => element.type === "text" && element.placeholder === role);

  for (const role of ["title", "body"] as const) {
    let target = roleElement(role);
    const box = scaled(role);
    if (!target) {
      // 先尝试把已有文本元素「认领」为占位符（保留文字），否则创建一个空占位符。
      const candidates = elements.filter(
        (element): element is TextElement => element.type === "text" && !element.placeholder,
      );
      const withText = candidates.filter((element) => placeholderTextContent(element).length > 0);
      const candidate = withText[0] ?? candidates[0];
      if (candidate) {
        candidate.placeholder = role;
        target = candidate;
      } else {
        const created = normalizeElement(
          {
            type: "text",
            placeholder: role,
            paragraphs: [normalizeParagraph({ runs: [] })],
            ...box,
            z: maxZ + 1,
          },
          elements.length,
          { size, fallbackBox: box, usedIds },
        );
        maxZ = created.z;
        elements.push(created);
        target = created;
      }
    }
    target.x = box.x;
    target.y = box.y;
    target.w = box.w;
    target.h = box.h;
    if (target.type === "text") applyPlaceholderRoleStyle(target, role, style);
  }
  // 已有占位符元素同样重新继承新版式样式（标题/正文样式 + 占位符 textStyle）。
  for (const element of elements) {
    if (element.type !== "text" || !element.placeholder) continue;
    applyPlaceholderRoleStyle(element, element.placeholder, style);
  }
  // Batch 11：已有页脚占位符元素跟随新版式的页脚框移动（文字内容保留，不改写）。
  const footerElement = roleElement("footer");
  if (footerElement) {
    const footerBox = scalePlaceholderBox(layoutFooterPlaceholder(style), size);
    footerElement.x = footerBox.x;
    footerElement.y = footerBox.y;
    footerElement.w = footerBox.w;
    footerElement.h = footerBox.h;
  }
  return { ...slide, layout, elements: normalizeElementList(elements, size, new Set()) };
}

/** 版式占位符的中文摘要（布局面板 / 工具返回）。 */
export function layoutPlaceholderSummary(style: SlideLayoutStyle | undefined): string {
  if (!style?.placeholders) return "默认占位符";
  const roles = Object.keys(style.placeholders).filter(
    (role): role is PlaceholderRole => (PLACEHOLDER_ROLE_LABELS as Record<string, string>)[role] !== undefined,
  );
  return roles.length ? `占位符：${roles.map((role) => PLACEHOLDER_ROLE_LABELS[role].replace("占位符", "")).join(" / ")}` : "默认占位符";
}

/**
 * 插入元素缺少坐标时的自动排布：先在内容区找一个不与已有元素重叠的网格位置；
 * 页面排满时沿底部向右下逐级错开，保证多个自动元素不会完全叠在一起。
 */
export function nextElementBox(
  elements: SlideElement[],
  size: DeckSize = CANVAS,
  options: { w?: number; h?: number; x?: number } = {},
): Box {
  // 自动排布同样跟着画布比例缩放：边距/间距/默认尺寸按较小轴比例换算。
  const scale = Math.max(0.4, Math.min(size.width / CANVAS.width, size.height / CANVAS.height));
  const width = Math.max(24, Math.round((options.w ?? 400) * scale));
  const height = Math.max(24, Math.round((options.h ?? 120) * scale));
  const margin = Math.round(72 * Math.min(size.width / CANVAS.width, 1.6));
  const gap = Math.max(8, Math.round(16 * scale));
  const minY = Math.max(48, Math.round(120 * (size.height / CANVAS.height)));
  const maxY = Math.max(minY, size.height - Math.max(24, Math.round(36 * scale)) - height);
  const overlaps = (box: Box): boolean =>
    elements.some(
      (item) =>
        box.x < item.x + item.w + gap / 2 &&
        box.x + box.w + gap / 2 > item.x &&
        box.y < item.y + item.h + gap / 2 &&
        box.y + box.h + gap / 2 > item.y,
    );
  if (options.x !== undefined) {
    // 指定 x 时只沿垂直方向找空位。
    for (let y = minY; y <= maxY; y += height + gap) {
      const box = { x: options.x, y, w: width, h: height };
      if (!overlaps(box)) return box;
    }
  } else {
    const columns = Math.max(1, Math.floor((size.width - margin * 2 + gap) / (width + gap)));
    for (let y = minY; y <= maxY; y += height + gap) {
      for (let column = 0; column < columns; column += 1) {
        const box = { x: margin + column * (width + gap), y, w: width, h: height };
        if (!overlaps(box)) return box;
      }
    }
  }
  // 页面已经排满：按「底部网格」错开摆放，保证连续自动插入的元素不会互相叠住。
  const fit = (box: Box): Box => ({
    x: Math.min(Math.max(0, box.x), Math.max(0, size.width - box.w)),
    y: Math.min(Math.max(0, box.y), Math.max(0, size.height - box.h)),
    w: box.w,
    h: box.h,
  });
  const contentBottom = elements.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0);
  const contentY = Math.min(maxY, Math.max(minY, contentBottom + 24));
  const columns = Math.max(1, Math.floor((size.width - margin * 2 + gap) / (width + gap)));
  const rows = Math.max(1, Math.floor((maxY - minY + gap) / (height + gap)));
  const slot = elements.length;
  const column = slot % columns;
  const row = Math.floor(slot / columns) % rows;
  const x = margin + column * (width + gap);
  const y = Math.max(minY, contentY - row * (height + gap));
  return fit({ x, y, w: width, h: height });
}

/** 新建一页幻灯片（版式元素 + 追加元素 + 备注/背景/切换，可选继承布局默认样式）。 */
export function createSlide(
  spec: SlideSpec,
  theme: DeckTheme,
  index = 0,
  size: DeckSize = CANVAS,
  layoutStyle?: SlideLayoutStyle,
): Slide {
  void index;
  // The default content layout has no subtitle slot. Use the cover layout
  // for a title/subtitle pair unless a layout or body was supplied.
  const cover = spec.layout === undefined && cleanText(spec.subtitle, 400) && !bulletLines(spec.bullets).length;
  const layout = pickEnum(spec.layout, SLIDE_LAYOUTS, cover ? "title" : "title_content");
  const elements = createLayoutElements(layout, spec, theme, size, layoutStyle);
  const extras = Array.isArray(spec.elements) ? spec.elements.slice(0, MAX_ELEMENTS_PER_SLIDE) : [];
  const used = new Set(elements.map((item) => item.id));
  for (const raw of extras) {
    if (elements.length >= MAX_ELEMENTS_PER_SLIDE) break;
    const box = nextElementBox(elements, size);
    elements.push(normalizeElement(raw, elements.length, { fallbackBox: box, usedIds: used, size }));
  }
  const slide: Slide = {
    id: uid("sl"),
    layout,
    notes: rawText(spec.notes, MAX_NOTES).trim(),
    transition: pickEnum(spec.transition, SLIDE_TRANSITIONS, "none"),
    elements,
  };
  const background = normalizeBackground(spec.background);
  if (background) slide.background = background;
  return slide;
}

/** Agent/HTTP 里 layout 只给了中文标签时也接受。 */
export function resolveLayout(value: unknown): SlideLayout {
  const raw = cleanText(value, 40);
  const byLabel = (Object.entries(LAYOUT_LABELS) as Array<[SlideLayout, string]>).find(([, label]) => label === raw);
  if (byLabel) return byLabel[0];
  return pickEnum(raw, SLIDE_LAYOUTS, "title_content");
}

export function resolveTransition(value: unknown): SlideTransition {
  const raw = cleanText(value, 40);
  const byLabel = (Object.entries(TRANSITION_LABELS) as Array<[SlideTransition, string]>).find(([, label]) => label === raw);
  if (byLabel) return byLabel[0];
  return pickEnum(raw, SLIDE_TRANSITIONS, "none");
}

