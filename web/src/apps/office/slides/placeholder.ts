/**
 * 母版占位符内容继承——前端纯函数层（Batch 10，无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 与服务端 `server/apps/slides/layouts.ts` 同一套语义：
 * - `deck.layouts[layoutId].placeholders` 保存 title/body/footer 占位符的位置尺寸
 *   （960×540 设计画布 px；缺省用内置默认占位符）；
 * - 新建页 / 切换版式时按占位符创建或更新 title/body 文本元素（内容保留，位置/样式继承）；
 * - 带 `placeholder` 标记的元素在读取 / 保存时重新继承布局 titleStyle/bodyStyle；
 *   用户在属性面板显式改样式后编辑器移除标记（解除继承）；
 * - 删除占位符元素不会被自动重建（只有「新建页 / 切换版式」会补缺失角色）。
 */
import type {
  DeckContent,
  DeckSize,
  DeckTheme,
  LayoutBodyStyle,
  LayoutPlaceholder,
  LayoutPlaceholderTextStyle,
  LayoutTitleStyle,
  PlaceholderRole,
  Slide,
  SlideElement,
  SlideLayout,
  SlideLayoutId,
  SlideLayoutStyle,
  TextElement,
  TextParagraph,
  TextRun,
} from "./types";
import { layoutBase, resolveLayoutStyle } from "./custom-layouts";

/** 内置默认占位符（与 server/apps/slides/model.ts 的 DEFAULT_LAYOUT_PLACEHOLDERS 一致）。 */
export const DEFAULT_LAYOUT_PLACEHOLDERS: Readonly<
  Record<SlideLayout, { title: LayoutPlaceholder; body: LayoutPlaceholder }>
> = {
  title: {
    title: { x: 96, y: 196, w: 768, h: 150 },
    body: { x: 96, y: 350, w: 768, h: 96 },
  },
  title_content: {
    title: { x: 72, y: 48, w: 816, h: 80 },
    body: { x: 72, y: 168, w: 816, h: 320 },
  },
  section: {
    title: { x: 112, y: 190, w: 760, h: 120 },
    body: { x: 112, y: 322, w: 760, h: 96 },
  },
  two_column: {
    title: { x: 72, y: 48, w: 816, h: 80 },
    body: { x: 72, y: 168, w: 384, h: 324 },
  },
  blank: {
    title: { x: 72, y: 48, w: 816, h: 80 },
    body: { x: 72, y: 168, w: 816, h: 320 },
  },
  quote: {
    title: { x: 136, y: 140, w: 720, h: 220 },
    body: { x: 136, y: 382, w: 720, h: 64 },
  },
  image_title: {
    title: { x: 72, y: 112, w: 432, h: 160 },
    body: { x: 72, y: 300, w: 432, h: 180 },
  },
  comparison: {
    title: { x: 72, y: 44, w: 816, h: 76 },
    body: { x: 96, y: 224, w: 336, h: 228 },
  },
};

export const PLACEHOLDER_ROLE_LABELS: Readonly<Record<PlaceholderRole, string>> = {
  title: "标题占位符",
  body: "正文占位符",
  footer: "页脚占位符",
};

/**
 * Batch 11：内置默认页脚占位符（960×540 设计画布 px，与服务端
 * `DEFAULT_FOOTER_PLACEHOLDER` 保持一致）。footer 只在布局配置了 `footerText` /
 * `placeholders.footer` 时出现（`DEFAULT_LAYOUT_PLACEHOLDERS` 仍只含 title/body）。
 */
export const DEFAULT_FOOTER_PLACEHOLDER: Readonly<LayoutPlaceholder> = { x: 72, y: 492, w: 816, h: 32 };

/** Batch 11：某版式的有效页脚框（自定义 placeholders.footer 优先，否则内置默认页脚框）。 */
export function layoutFooterPlaceholder(deck: Pick<DeckContent, "layouts" | "customLayouts">, layout: SlideLayoutId): LayoutPlaceholder {
  return { ...(resolveLayoutStyle(deck, layout)?.placeholders?.footer ?? DEFAULT_FOOTER_PLACEHOLDER) };
}

/** Batch 11：某版式配置的页脚文本（空串 = 未配置）。 */
export function layoutFooterText(deck: Pick<DeckContent, "layouts" | "customLayouts">, layout: SlideLayoutId): string {
  return (resolveLayoutStyle(deck, layout)?.footerText ?? "").trim();
}

/** 新建页 / 切换版式时自动创建的角色（Batch 11 起 footer 由服务端按 footerText 创建）。 */
export const CREATED_PLACEHOLDER_ROLES: ReadonlyArray<"title" | "body"> = ["title", "body"];

/** 一个版式的有效占位符表：内置默认（按 base 版式）+ 该版式样式里的覆盖。 */
export function layoutPlaceholders(
  deck: Pick<DeckContent, "layouts" | "customLayouts">,
  layout: SlideLayoutId,
): { title: LayoutPlaceholder; body: LayoutPlaceholder; footer?: LayoutPlaceholder } {
  return placeholdersForStyle(resolveLayoutStyle(deck, layout), layoutBase(deck, layout));
}

/** 由「有效样式 + base 版式」计算占位符表（纯函数，前后端同构）。 */
export function placeholdersForStyle(
  style: SlideLayoutStyle | undefined,
  base: SlideLayout,
): { title: LayoutPlaceholder; body: LayoutPlaceholder; footer?: LayoutPlaceholder } {
  const defaults = DEFAULT_LAYOUT_PLACEHOLDERS[base];
  const plan: { title: LayoutPlaceholder; body: LayoutPlaceholder; footer?: LayoutPlaceholder } = {
    title: { ...(style?.placeholders?.title ?? defaults.title) },
    body: { ...(style?.placeholders?.body ?? defaults.body) },
  };
  if (style?.placeholders?.footer) plan.footer = { ...style.placeholders.footer };
  return plan;
}

/** 设计画布（960×540）占位符框 → 当前画布像素。 */
export function scalePlaceholderBox(
  box: LayoutPlaceholder,
  size: DeckSize = { width: 960, height: 540 },
): { x: number; y: number; w: number; h: number } {
  const sx = size.width / 960;
  const sy = size.height / 540;
  return {
    x: Math.round(box.x * sx),
    y: Math.round(box.y * sy),
    w: Math.round(box.w * sx),
    h: Math.round(box.h * sy),
  };
}

function applyPlaceholderRoleStyle(
  element: TextElement,
  role: PlaceholderRole,
  style: SlideLayoutStyle | undefined,
): void {
  // Batch 11：footer 只套用 placeholders.footer.textStyle（页脚字号远小于正文）。
  const roleStyle: LayoutTitleStyle | LayoutBodyStyle | undefined =
    role === "title" ? style?.titleStyle : role === "body" ? style?.bodyStyle : undefined;
  const extra: LayoutPlaceholderTextStyle | undefined = style?.placeholders?.[role]?.textStyle;
  if (!roleStyle && !extra) return;
  element.paragraphs = element.paragraphs.map((paragraph): TextParagraph => {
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

/**
 * 整稿占位符样式继承（与服务端 normalizeDeck 的 applyPlaceholderInheritance 一致）：
 * 带标记的文本元素重新套用布局样式。编辑器在布局面板改样式时也调用它即时预览。
 */
export function applyPlaceholderInheritance(deck: DeckContent): void {
  for (const slide of deck.slides) {
    // Batch 15：自定义版式取「base 样式 + 自定义覆盖」的有效样式。
    const style = resolveLayoutStyle(deck, slide.layout);
    if (!style) continue;
    for (const element of slide.elements) {
      if (element.type !== "text" || !element.placeholder) continue;
      applyPlaceholderRoleStyle(element, element.placeholder, style);
    }
  }
}

function placeholderText(element: SlideElement): string {
  if (element.type !== "text") return "";
  return element.paragraphs
    .flatMap((paragraph) => paragraph.runs.map((run) => run.text))
    .join("")
    .trim();
}

let generatedIdSeed = 0;

function generatedElementId(slide: Slide, used: Set<string>): string {
  void slide;
  let candidate = "";
  do {
    generatedIdSeed += 1;
    candidate = `el_ph${Date.now().toString(36)}${generatedIdSeed.toString(36)}`;
  } while (used.has(candidate));
  return candidate;
}

/**
 * 切换版式时应用目标版式的占位符（保留内容）：
 * - 已有占位符元素的文本不动，只更新位置尺寸与布局样式；
 * - 旧 deck（无标记）把已有文本认领为 title/body 占位符；
 * - 缺少角色时创建一个空占位符文本元素（`请输入标题` / 空正文）；
 * - 其它元素完全不动。
 */
export function switchLayoutPlaceholders(
  slide: Slide,
  layout: SlideLayoutId,
  style: SlideLayoutStyle | undefined,
  size: DeckSize,
  deck: Pick<DeckContent, "layouts" | "customLayouts">,
): Slide {
  const plan = placeholdersForStyle(style, layoutBase(deck, layout));
  const elements = JSON.parse(JSON.stringify(slide.elements)) as SlideElement[];
  const used = new Set(elements.map((element) => element.id));
  let maxZ = 0;
  for (const element of elements) maxZ = Math.max(maxZ, element.z);
  const scaled = (role: "title" | "body"): { x: number; y: number; w: number; h: number } =>
    scalePlaceholderBox(plan[role], size);

  for (const role of CREATED_PLACEHOLDER_ROLES) {
    let target = elements.find((element) => element.type === "text" && element.placeholder === role) as
      | TextElement
      | undefined;
    const box = scaled(role);
    if (!target) {
      const candidates = elements.filter(
        (element): element is TextElement => element.type === "text" && !element.placeholder,
      );
      const withText = candidates.filter((element) => placeholderText(element).length > 0);
      const candidate = withText[0] ?? candidates[0];
      if (candidate) {
        candidate.placeholder = role;
        target = candidate;
      } else {
        const created: TextElement = {
          id: generatedElementId(slide, used),
          type: "text",
          x: box.x,
          y: box.y,
          w: box.w,
          h: box.h,
          rotation: 0,
          z: maxZ + 1,
          placeholder: role,
          paragraphs: [{ runs: [] }],
        };
        used.add(created.id);
        maxZ = created.z;
        elements.push(created);
        target = created;
      }
    }
    target.x = box.x;
    target.y = box.y;
    target.w = box.w;
    target.h = box.h;
  }
  for (const element of elements) {
    if (element.type === "text" && element.placeholder) applyPlaceholderRoleStyle(element, element.placeholder, style);
  }
  // Batch 11：已有页脚占位符跟随新版式的页脚框移动（文字内容保留，不重建、不改写）。
  const footer = elements.find((element) => element.type === "text" && element.placeholder === "footer") as
    | TextElement
    | undefined;
  if (footer) {
    const footerBox = scalePlaceholderBox(style?.placeholders?.footer ?? DEFAULT_FOOTER_PLACEHOLDER, size);
    footer.x = footerBox.x;
    footer.y = footerBox.y;
    footer.w = footerBox.w;
    footer.h = footerBox.h;
  }
  return { ...slide, layout, elements };
}

/** 用户显式改样式后解除占位符继承（编辑器在 patch 命中样式字段时调用）。 */
export function detachPlaceholder(element: SlideElement): void {
  if ("placeholder" in element) delete element.placeholder;
}

/** 这些 PATCH 字段被视为「用户显式改样式」，会解除占位符继承。 */
export const EXPLICIT_STYLE_PATCH_KEYS: ReadonlyArray<string> = ["style", "paragraphs"];

/** PATCH 是否包含显式样式修改（用于解除占位符继承）。 */
export function isExplicitStylePatch(patch: Record<string, unknown>): boolean {
  return EXPLICIT_STYLE_PATCH_KEYS.some((key) => patch[key] !== undefined);
}

/** 布局样式里是否有占位符配置（面板摘要用）。 */
export function hasLayoutPlaceholders(style: SlideLayoutStyle | undefined): boolean {
  return Boolean(style?.placeholders && Object.keys(style.placeholders).length);
}

/** 占位符配置的中文摘要。 */
export function layoutPlaceholderSummary(style: SlideLayoutStyle | undefined): string {
  if (!hasLayoutPlaceholders(style)) return "默认占位符";
  const roles = (["title", "body", "footer"] as const).filter((role) => style?.placeholders?.[role]);
  return `占位符：${roles.map((role) => PLACEHOLDER_ROLE_LABELS[role].replace("占位符", "")).join(" / ")}`;
}

/** 元素是否继承自母版占位符。 */
export function isPlaceholderElement(element: SlideElement): boolean {
  return Boolean(element.placeholder);
}
