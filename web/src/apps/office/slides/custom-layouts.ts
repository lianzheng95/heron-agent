/**
 * 自定义版式——前端纯函数层（Batch 15，无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 与服务端 `server/apps/slides/model.ts` 同一套语义：
 * - `DeckContent.customLayouts[custom:<slug>] = {name, base, titleStyle?, bodyStyle?,
 *   placeholders?, footerText?}`（≤20 个；base 必须是 8 个内置版式之一）；
 * - `Slide.layout` 可以是内置版式 id 或自定义版式 key；
 * - 自定义版式的**背景 / 强调色始终跟随 base 版式的布局样式**，其余字段可独立编辑；
 * - 删除自定义版式时使用它的页面回退到 base 版式（服务端一次事务完成）。
 *
 * 这里的「有效样式」`resolveLayoutStyle` 与后端 `resolveLayoutStyle` 完全同构，
 * 编辑器预览 / 布局面板 / 物化到页面都走它，避免前后端两套继承规则。
 */
import type {
  CustomLayoutId,
  DeckContent,
  DeckCustomLayout,
  DeckCustomLayouts,
  LayoutBodyStyle,
  LayoutPlaceholder,
  LayoutPlaceholderTextStyle,
  LayoutTitleStyle,
  Slide,
  SlideLayout,
  SlideLayoutId,
  SlideLayoutPlaceholders,
  SlideLayoutStyle,
} from "./types";
import { CUSTOM_LAYOUT_KEY_PATTERN, CUSTOM_LAYOUT_PREFIX, MAX_CUSTOM_LAYOUT_NAME, MAX_CUSTOM_LAYOUTS } from "./types";

/** 8 个内置版式的中文名（服务端 `LAYOUT_LABELS` 的前端副本，布局面板与下拉共用）。 */
export const BUILTIN_LAYOUT_LABELS: Readonly<Record<SlideLayout, string>> = {
  title: "封面",
  title_content: "标题和内容",
  section: "章节页",
  two_column: "双栏",
  blank: "空白",
  quote: "引用",
  image_title: "图文页",
  comparison: "对比页",
};

export const BUILTIN_LAYOUT_IDS: readonly SlideLayout[] = Object.keys(BUILTIN_LAYOUT_LABELS) as SlideLayout[];

/** 版式下拉选项（内置在前、自定义在后），`custom-layouts` / 布局面板 / 编辑器共用。 */
export interface LayoutOption {
  id: SlideLayoutId;
  label: string;
  /** 自定义版式的 base 内置版式（内置版式为 undefined）。 */
  base?: SlideLayout;
  custom: boolean;
}

/** 是否为 `custom:<slug>` 形式的自定义版式 key（不校验 key 是否真实存在）。 */
export function isCustomLayoutId(value: unknown): value is CustomLayoutId {
  return typeof value === "string" && value.startsWith(CUSTOM_LAYOUT_PREFIX) && value.length > CUSTOM_LAYOUT_PREFIX.length;
}

/** 严格规范化自定义版式 key（大小写归一为小写）；非法返回 undefined。 */
export function normalizeCustomLayoutKey(value: unknown): CustomLayoutId | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  return CUSTOM_LAYOUT_KEY_PATTERN.test(text) ? (text as CustomLayoutId) : undefined;
}

/** 生成一个不与现有 key 冲突的自定义版式 key（`custom:lay_<随机>`）。 */
export function createCustomLayoutKey(existing: ReadonlySet<string> = new Set<string>()): CustomLayoutId {
  let candidate = "";
  do {
    candidate = `${CUSTOM_LAYOUT_PREFIX}lay_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  } while (existing.has(candidate));
  return candidate as CustomLayoutId;
}

/** 自定义版式 / 内置版式 → 基础（内置）版式；未知 custom key 兜底 title_content。 */
export function layoutBase(deck: Pick<DeckContent, "customLayouts">, layout: SlideLayoutId): SlideLayout {
  if (!isCustomLayoutId(layout)) return layout;
  const custom = deck.customLayouts?.[layout];
  return custom && BUILTIN_LAYOUT_LABELS[custom.base] ? custom.base : "title_content";
}

/** 该 deck 里是否存在此版式 id（内置 8 或已定义的自定义版式）。 */
export function isKnownLayoutId(deck: Pick<DeckContent, "customLayouts">, layout: unknown): layout is SlideLayoutId {
  if (typeof layout !== "string") return false;
  if (!isCustomLayoutId(layout)) return (BUILTIN_LAYOUT_IDS as readonly string[]).includes(layout);
  return Boolean(deck.customLayouts?.[layout]);
}

/** 版式 id 的中文标签（自定义版式显示用户起的名字）。 */
export function layoutLabel(deck: Pick<DeckContent, "customLayouts">, layout: SlideLayoutId): string {
  if (isCustomLayoutId(layout)) {
    const custom = deck.customLayouts?.[layout];
    if (custom?.name) return custom.name;
    return BUILTIN_LAYOUT_LABELS[layoutBase(deck, layout)];
  }
  return BUILTIN_LAYOUT_LABELS[layout] ?? layout;
}

/** 版式下拉选项：8 个内置 + deck 里的全部自定义版式（按定义顺序）。 */
export function layoutOptions(deck: Pick<DeckContent, "customLayouts">): LayoutOption[] {
  const options: LayoutOption[] = BUILTIN_LAYOUT_IDS.map((layout) => ({
    id: layout,
    label: BUILTIN_LAYOUT_LABELS[layout],
    custom: false,
  }));
  for (const [key, custom] of Object.entries(deck.customLayouts ?? {})) {
    options.push({ id: key as CustomLayoutId, label: custom.name, base: custom.base, custom: true });
  }
  return options;
}

/**
 * 某个版式 id 的**有效布局样式**（与服务端 `resolveLayoutStyle` 同构）：
 * - 内置版式：`deck.layouts[id]`；
 * - 自定义版式：base 样式的背景 / 强调色 + 自定义版式的 titleStyle / bodyStyle /
 *   placeholders / footerText（未设置的字段回退 base）。
 */
export function resolveLayoutStyle(
  deck: Pick<DeckContent, "layouts" | "customLayouts">,
  layout: SlideLayoutId,
): SlideLayoutStyle | undefined {
  if (!isCustomLayoutId(layout)) return deck.layouts?.[layout];
  const custom = deck.customLayouts?.[layout];
  if (!custom) return undefined;
  const base = deck.layouts?.[custom.base] ?? {};
  const style: SlideLayoutStyle = {};
  if (base.background) style.background = { ...base.background };
  if (base.accentColor) style.accentColor = base.accentColor;
  const titleStyle = custom.titleStyle ?? base.titleStyle;
  if (titleStyle) style.titleStyle = { ...titleStyle };
  const bodyStyle = custom.bodyStyle ?? base.bodyStyle;
  if (bodyStyle) style.bodyStyle = { ...bodyStyle };
  const placeholders = custom.placeholders ?? base.placeholders;
  if (placeholders) style.placeholders = JSON.parse(JSON.stringify(placeholders)) as SlideLayoutPlaceholders;
  const footerText = custom.footerText ?? base.footerText;
  if (footerText) style.footerText = footerText;
  return Object.keys(style).length ? style : undefined;
}

/** 自定义版式的使用统计（列表显示「使用 N 页」）。 */
export interface CustomLayoutUsage {
  key: CustomLayoutId;
  name: string;
  base: SlideLayout;
  baseLabel: string;
  slideCount: number;
}

/** 列出 deck 里的自定义版式及使用页数（按定义顺序）。 */
export function customLayoutUsage(deck: Pick<DeckContent, "customLayouts" | "slides">): CustomLayoutUsage[] {
  const counts = new Map<string, number>();
  for (const slide of deck.slides) counts.set(slide.layout, (counts.get(slide.layout) ?? 0) + 1);
  return Object.entries(deck.customLayouts ?? {}).map(([key, layout]) => ({
    key: key as CustomLayoutId,
    name: layout.name,
    base: layout.base,
    baseLabel: BUILTIN_LAYOUT_LABELS[layout.base] ?? layout.base,
    slideCount: counts.get(key) ?? 0,
  }));
}

/** 名称校验：返回中文错误（合法返回 undefined）。 */
export function customLayoutNameError(deck: Pick<DeckContent, "customLayouts">, name: string, exceptKey?: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return "自定义版式需要名称（1–40 字）";
  if (trimmed.length > MAX_CUSTOM_LAYOUT_NAME) return `自定义版式名称最多 ${MAX_CUSTOM_LAYOUT_NAME} 字`;
  const duplicated = Object.entries(deck.customLayouts ?? {}).some(
    ([key, layout]) => key !== exceptKey && layout.name === trimmed,
  );
  return duplicated ? `自定义版式名称已存在：${trimmed}` : undefined;
}

/** 创建校验：返回中文错误（合法返回 undefined）。 */
export function customLayoutCreateError(
  deck: Pick<DeckContent, "customLayouts">,
  input: { name?: string; base?: unknown },
): string | undefined {
  const existing = Object.keys(deck.customLayouts ?? {}).length;
  if (existing >= MAX_CUSTOM_LAYOUTS) return `自定义版式最多 ${MAX_CUSTOM_LAYOUTS} 个`;
  const nameError = customLayoutNameError(deck, input.name ?? "");
  if (nameError) return nameError;
  if (typeof input.base !== "string" || !(BUILTIN_LAYOUT_IDS as readonly string[]).includes(input.base)) {
    return "基础版式无效：必须是 8 个内置版式之一";
  }
  return undefined;
}

/** 自定义版式定义的中文摘要（面板列表 / toast）。 */
export function customLayoutSummary(layout: DeckCustomLayout | undefined): string {
  if (!layout) return "自定义版式";
  const baseLabel = BUILTIN_LAYOUT_LABELS[layout.base] ?? layout.base;
  const parts: string[] = [];
  if (layout.titleStyle) parts.push("标题样式");
  if (layout.bodyStyle) parts.push("正文样式");
  if (layout.placeholders) parts.push("占位符位置");
  if (layout.footerText) parts.push("页脚文本");
  return `基于「${baseLabel}」${parts.length ? ` · ${parts.join("、")}` : " · 跟随基础版式样式"}`;
}

function isEmptyObject(value: unknown): boolean {
  return typeof value !== "object" || value === null || Object.keys(value as Record<string, unknown>).length === 0;
}

/**
 * 局部合并自定义版式样式（编辑器本地编辑用；与服务端严格合并语义一致）：
 * 只允许 titleStyle / bodyStyle / placeholders / footerText，传 null 清除；背景 / 强调色忽略。
 * 返回新对象，不修改入参。
 */
export function mergeCustomLayoutStyle(
  current: DeckCustomLayout,
  patch: Record<string, unknown>,
): DeckCustomLayout {
  const next: DeckCustomLayout = JSON.parse(JSON.stringify(current)) as DeckCustomLayout;
  if ("titleStyle" in patch) {
    if (patch.titleStyle === null) delete next.titleStyle;
    else {
      const merged: LayoutTitleStyle = { ...(next.titleStyle ?? {}) };
      const raw = (patch.titleStyle ?? {}) as Record<string, unknown>;
      for (const key of ["fontSize", "color", "bold", "align"] as const) {
        if (!(key in raw)) continue;
        if (raw[key] === null || raw[key] === undefined) delete merged[key];
        else (merged as Record<string, unknown>)[key] = raw[key];
      }
      if (isEmptyObject(merged)) delete next.titleStyle;
      else next.titleStyle = merged;
    }
  }
  if ("bodyStyle" in patch) {
    if (patch.bodyStyle === null) delete next.bodyStyle;
    else {
      const merged: LayoutBodyStyle = { ...(next.bodyStyle ?? {}) };
      const raw = (patch.bodyStyle ?? {}) as Record<string, unknown>;
      for (const key of ["fontSize", "color", "align", "lineHeight"] as const) {
        if (!(key in raw)) continue;
        if (raw[key] === null || raw[key] === undefined) delete merged[key];
        else (merged as Record<string, unknown>)[key] = raw[key];
      }
      if (isEmptyObject(merged)) delete next.bodyStyle;
      else next.bodyStyle = merged;
    }
  }
  if ("placeholders" in patch) {
    if (patch.placeholders === null) delete next.placeholders;
    else {
      const merged: SlideLayoutPlaceholders = JSON.parse(JSON.stringify(next.placeholders ?? {})) as SlideLayoutPlaceholders;
      const raw = (patch.placeholders ?? {}) as Record<string, unknown>;
      for (const role of ["title", "body", "footer"] as const) {
        if (!(role in raw)) continue;
        if (raw[role] === null) {
          delete merged[role];
          continue;
        }
        const box = (raw[role] ?? {}) as Record<string, unknown>;
        const target: LayoutPlaceholder = merged[role] ?? { x: 0, y: 0, w: 100, h: 100 };
        for (const key of ["x", "y", "w", "h"] as const) {
          if (!(key in box)) continue;
          if (box[key] === null || box[key] === undefined) continue;
          target[key] = Math.round(Number(box[key]) || target[key]);
        }
        const textStyle = box.textStyle;
        if (textStyle === null) delete target.textStyle;
        else if (textStyle && typeof textStyle === "object") {
          const mergedStyle: LayoutPlaceholderTextStyle = { ...(target.textStyle ?? {}) };
          for (const key of ["fontSize", "color", "bold", "align", "lineHeight"] as const) {
            const rawValue = (textStyle as Record<string, unknown>)[key];
            if (rawValue === undefined) continue;
            if (rawValue === null) delete mergedStyle[key];
            else (mergedStyle as unknown as Record<string, unknown>)[key] = rawValue;
          }
          if (isEmptyObject(mergedStyle)) delete target.textStyle;
          else target.textStyle = mergedStyle;
        }
        merged[role] = target;
      }
      if (isEmptyObject(merged)) delete next.placeholders;
      else next.placeholders = merged;
    }
  }
  if ("footerText" in patch) {
    if (patch.footerText === null || patch.footerText === undefined || patch.footerText === "") delete next.footerText;
    else next.footerText = String(patch.footerText).slice(0, 200);
  }
  return next;
}

/** 用自定义版式样式补丁更新 `deck.customLayouts`（返回新 deck，不修改入参）。 */
export function applyCustomLayoutStylePatch(
  deck: DeckContent,
  key: CustomLayoutId,
  patch: Record<string, unknown>,
): boolean {
  const current = deck.customLayouts?.[key];
  if (!current) return false;
  deck.customLayouts = { ...(deck.customLayouts ?? {}), [key]: mergeCustomLayoutStyle(current, patch) };
  return true;
}

/** 把整份 deck 里所有使用某自定义版式的页面替换为另一个版式 id（删除版式时前端兜底用）。 */
export function fallbackSlides(slides: Slide[], fromLayout: SlideLayoutId, toLayout: SlideLayoutId): Slide[] {
  return slides.map((slide) => (slide.layout === fromLayout ? { ...slide, layout: toLayout } : slide));
}

/** 自定义版式数量（顶栏 / 工具摘要）。 */
export function customLayoutCount(deck: Pick<DeckContent, "customLayouts">): number {
  return Object.keys(deck.customLayouts ?? {}).length;
}

/** 某个自定义版式的定义。 */
export function customLayoutOf(
  deck: Pick<DeckContent, "customLayouts">,
  key: SlideLayoutId,
): DeckCustomLayout | undefined {
  return isCustomLayoutId(key) ? deck.customLayouts?.[key] : undefined;
}

/** 已知自定义版式的 key 集合（创建时生成不冲突 key 用）。 */
export function customLayoutKeys(deck: Pick<DeckContent, "customLayouts">): Set<string> {
  return new Set(Object.keys(deck.customLayouts ?? {}));
}

/** 自定义版式表的深拷贝（整稿 PATCH 前构造新状态用）。 */
export function cloneCustomLayouts(layouts: DeckCustomLayouts | undefined): DeckCustomLayouts | undefined {
  return layouts ? (JSON.parse(JSON.stringify(layouts)) as DeckCustomLayouts) : undefined;
}
