/**
 * 在线演示前端类型——与服务端 `server/apps/slides/model.ts` 的内容模型保持一致。
 * HTTP 返回的 deck 已经过服务端规范化，因此这里使用「字段齐全」的内部形状。
 */
import type { OfficeItemSummary } from "../types";

export type SlideLayout =
  | "title"
  | "title_content"
  | "section"
  | "two_column"
  | "blank"
  | "quote"
  | "image_title"
  | "comparison";

export type SlideTransition = "none" | "fade" | "slide" | "zoom" | "push" | "wipe" | "cover";

// ------------------------------------------------- Batch 15：自定义版式
/** 自定义版式 key：`custom:<slug>`（对应服务端 `DeckContent.customLayouts` 的键）。 */
export type CustomLayoutId = `custom:${string}`;
/** 幻灯片版式 id：8 个内置版式 + 自定义版式。 */
export type SlideLayoutId = SlideLayout | CustomLayoutId;

/** 自定义版式上限 / key 规则（与服务端 model.ts 保持一致）。 */
export const CUSTOM_LAYOUT_PREFIX = "custom:" as const;
export const MAX_CUSTOM_LAYOUTS = 20;
export const MAX_CUSTOM_LAYOUT_NAME = 40;
export const CUSTOM_LAYOUT_KEY_PATTERN = /^custom:[a-z0-9][a-z0-9_-]{0,47}$/;

/** 自定义版式样式补丁允许的字段（背景 / 强调色继承 base 版式）。 */
export const CUSTOM_LAYOUT_STYLE_KEYS = ["titleStyle", "bodyStyle", "placeholders", "footerText"] as const;

export type ElementType = "text" | "image" | "shape" | "table" | "chart";
/** 形状库（Batch 2，32 种；与服务端 model.ts 的 SHAPE_KINDS 保持一致）。 */
export type ShapeKind =
  | "rect"
  | "roundRect"
  | "ellipse"
  | "triangle"
  | "rightTriangle"
  | "diamond"
  | "parallelogram"
  | "trapezoid"
  | "pentagon"
  | "hexagon"
  | "octagon"
  | "star5"
  | "star6"
  | "star8"
  | "heart"
  | "cloud"
  | "plus"
  | "minus"
  | "donut"
  | "line"
  | "arrow"
  | "leftArrow"
  | "upArrow"
  | "downArrow"
  | "doubleArrow"
  | "chevron"
  | "flowProcess"
  | "flowDecision"
  | "flowData"
  | "flowTerminator"
  | "flowDocument"
  | "flowPredefined";
/** 图表类型（Batch 2 新增 scatter / radar / combo）。 */
export type ChartType = "bar" | "line" | "pie" | "area" | "scatter" | "radar" | "combo";
export type TextAlign = "left" | "center" | "right";
export type VerticalAlign = "top" | "middle" | "bottom";

/** 元素动画（与服务端 `model.ts` 的 ANIMATION_* 常量保持一致）。 */
export type AnimationType =
  | "fade"
  | "slideIn"
  | "zoomIn"
  | "flyIn"
  | "pulse"
  | "grow"
  | "turn"
  | "color"
  | "exitFade"
  | "exitSlide"
  | "exitZoom";
export type AnimationDirection = "left" | "right" | "up" | "down";
/** 动画语义分组：进入 → 强调 → 退出（播放计划按此顺序）。 */
export type AnimationGroup = "enter" | "emphasis" | "exit";
/**
 * 动画起始方式（Batch 14）：
 * - `after`（默认）：上一动画结束后再等 `delayMs`；
 * - `with`：与上一动画同时开始（上一动画开始时间 + delayMs）。
 */
export type AnimationStartMode = "after" | "with";

export interface ElementAnimation {
  type: AnimationType;
  /** 仅滑入 / 飞入 / 滑出有方向；其余动画不保存。 */
  direction?: AnimationDirection;
  durationMs: number;
  delayMs: number;
  order: number;
  /** 缺省 = `after`；只有 `with` 才写字段（旧 deck 兼容）。 */
  startMode?: AnimationStartMode;
}

export interface DeckTheme {
  name: string;
  background: string;
  textColor: string;
  accent: string;
  accent2: string;
  fontFamily: string;
  surface: string;
}

export interface DeckSize {
  width: number;
  height: number;
}

export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  size?: number;
  font?: string;
  link?: string;
}

export interface TextParagraph {
  runs: TextRun[];
  align?: TextAlign;
  level?: number;
  bullet?: boolean;
  spaceBefore?: number;
  spaceAfter?: number;
  lineHeight?: number;
}

export interface SlideBackground {
  type: "color" | "gradient" | "image";
  value: string;
}

/** 图片蒙版：矩形 / 圆角 / 圆形。 */
export type ImageMask = "rect" | "rounded" | "circle";

/** 图片裁剪：四边百分比（0–90，左右/上下合计 ≤ 90）。 */
export interface ImageCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

// ------------------------------------------------- 母版 / 布局默认样式（Round 6）

export interface LayoutTitleStyle {
  fontSize?: number;
  color?: string;
  bold?: boolean;
  align?: TextAlign;
}

export interface LayoutBodyStyle {
  fontSize?: number;
  color?: string;
  align?: TextAlign;
  lineHeight?: number;
}

/** Batch 10：占位符文字样式覆盖（布局 titleStyle/bodyStyle 之上再微调）。 */
export interface LayoutPlaceholderTextStyle {
  fontSize?: number;
  color?: string;
  bold?: boolean;
  align?: TextAlign;
  lineHeight?: number;
}

/** Batch 10：母版占位符位置尺寸（960×540 设计画布 px，应用时按画布等比缩放）。 */
export interface LayoutPlaceholder {
  x: number;
  y: number;
  w: number;
  h: number;
  textStyle?: LayoutPlaceholderTextStyle;
}

export type PlaceholderRole = "title" | "body" | "footer";

export interface SlideLayoutPlaceholders {
  title?: LayoutPlaceholder;
  body?: LayoutPlaceholder;
  footer?: LayoutPlaceholder;
}

/** Batch 10：元素级链接 / 动作（跳转到某页或打开网址）。 */
export type ElementLink =
  | { kind: "slide"; slideId: string }
  | { kind: "url"; url: string };

export interface SlideLayoutStyle {
  background?: SlideBackground;
  titleStyle?: LayoutTitleStyle;
  bodyStyle?: LayoutBodyStyle;
  accentColor?: string;
  /** Batch 10：每个版式的母版占位符位置尺寸（缺省用内置默认占位符）。 */
  placeholders?: SlideLayoutPlaceholders;
  /** Batch 11：母版页脚文本；配置后新建该版式的页面会自动创建 footer 占位符元素。 */
  footerText?: string;
}

export type DeckLayouts = Partial<Record<SlideLayout, SlideLayoutStyle>>;

/**
 * Batch 15：一个自定义版式（服务端 `DeckContent.customLayouts[key]`）。
 * 背景 / 强调色继承 `base` 版式的布局样式，其余字段可独立编辑。
 */
export interface DeckCustomLayout {
  name: string;
  base: SlideLayout;
  titleStyle?: LayoutTitleStyle;
  bodyStyle?: LayoutBodyStyle;
  placeholders?: SlideLayoutPlaceholders;
  footerText?: string;
}

/** 自定义版式表：key 为 `custom:<slug>`，最多 20 个。 */
export type DeckCustomLayouts = Record<string, DeckCustomLayout>;

export interface ElementBase {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  z: number;
  /** 入场动画：仅顶层元素生效（组合子元素不单独动画）。 */
  animation?: ElementAnimation;
  /** Batch 10：母版占位符标记（顶层文本元素；用户显式改样式后编辑器移除标记）。 */
  placeholder?: PlaceholderRole;
  /** Batch 10：元素级超链接 / 动作（跳转到某页或打开网址）。 */
  link?: ElementLink;
  /**
   * Batch 13：元素锁定（仅编辑保护）。锁定后画布不可拖动/缩放/旋转/双击编辑、
   * 不可删除，属性面板修改项禁用（可解锁）；放映/打印/导出不受影响。
   */
  locked?: boolean;
}

export interface TextElement extends ElementBase {
  type: "text";
  paragraphs: TextParagraph[];
  style?: { fill?: string; padding?: number; valign?: VerticalAlign };
}

export interface ImageElement extends ElementBase {
  type: "image";
  src: string;
  fit: "cover" | "contain";
  radius: number;
  opacity: number;
  /** Round 6：四边裁剪百分比（缺失 = 不裁剪）。 */
  crop?: ImageCrop;
  /** Round 6：蒙版形状（缺省 rect）。 */
  mask?: ImageMask;
}

export interface ShapeElement extends ElementBase {
  type: "shape";
  shape: ShapeKind;
  fill?: string;
  stroke?: string;
  strokeWidth: number;
  radius: number;
  /** v1.0.5 对标飞书演示：形状内嵌文本。 */
  text?: string;
  textColor?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  align?: TextAlign;
}

export interface TableElement extends ElementBase {
  type: "table";
  rows: string[][];
  header: boolean;
  colWidths?: number[];
  /** Batch 4：合并单元格（锚点 r/c + rowspan/colspan）。 */
  merges?: TableMerge[];
  style?: {
    fontSize?: number;
    headerBg?: string;
    borderColor?: string;
    /** Batch 2：body 单元格水平对齐。 */
    align?: TextAlign;
    /** Batch 2：body 单元格背景色（表头仍用 headerBg）。 */
    cellBg?: string;
  };
}

/** 表格合并单元格（与 server/apps/slides/model.ts 的 TableMerge 保持一致）。 */
export interface TableMerge {
  r: number;
  c: number;
  rowspan: number;
  colspan: number;
}

export interface ChartSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface ChartElement extends ElementBase {
  type: "chart";
  chartType: ChartType;
  data: { labels: string[]; series: ChartSeries[] };
  title?: string;
  /** Batch 2 图表配置：是否显示图例（缺省 = 多系列自动显示）。 */
  legend?: boolean;
  /** Batch 2 图表配置：是否显示数值标签。 */
  dataLabels?: boolean;
  /** Batch 2 图表配置：调色板（按系列顺序）。 */
  colors?: string[];
  xAxisTitle?: string;
  yAxisTitle?: string;
}

/** 组合元素：自身 x/y/w/h 为子元素包围盒，children 使用绝对画布坐标。 */
export interface GroupElement extends ElementBase {
  type: "group";
  children: SlideElement[];
}

export type SlideElement = TextElement | ImageElement | ShapeElement | TableElement | ChartElement | GroupElement;

export interface Slide {
  id: string;
  /** 内置版式 id 或 `custom:<slug>` 自定义版式 key（Batch 15）。 */
  layout: SlideLayoutId;
  background?: SlideBackground;
  notes: string;
  transition: SlideTransition;
  /** Batch 11：隐藏幻灯片（放映 / 打印 / HTML 导出默认跳过；PPTX 导出为隐藏页）。 */
  hidden?: boolean;
  elements: SlideElement[];
}

/** 幻灯片分节（Batch 4）：节内 slideIds 有序、每页最多属于一节。 */
export interface DeckSection {
  id: string;
  name: string;
  slideIds: string[];
}

/**
 * Batch 12：自动放映（Kiosk / auto-play）deck 级默认设置。
 * 旧服务端没有该字段时按「默认关闭 / 5 秒/页 / 循环」处理；放映 HUD 的临时调整不写库。
 */
export interface DeckAutoPlay {
  /** 进入放映时是否默认开启自动放映（默认 false）。 */
  enabledByDefault?: boolean;
  /** 每页停留秒数（1–120，默认 5）。 */
  intervalSec?: number;
  /** 是否循环播放（false = 仅播一次，最后一页播完停止）。 */
  loop?: boolean;
}

export interface DeckContent {
  schema: 1;
  size: DeckSize;
  theme: DeckTheme;
  /** Round 6：按版式 id 的母版默认样式；未设置时为 undefined（旧 deck 兼容）。 */
  layouts?: DeckLayouts;
  /** Batch 15：自定义版式（最多 20 个；旧 deck 没有该字段完全兼容）。 */
  customLayouts?: DeckCustomLayouts;
  /** Batch 4：幻灯片分节；旧 deck 没有该字段完全兼容。 */
  sections?: DeckSection[];
  /** Batch 12：是否显示幻灯片编号（默认 false，旧 deck 兼容）。 */
  showSlideNumbers?: boolean;
  /** Batch 12：页码起始编号（1–999，默认 1）。 */
  slideNumberStart?: number;
  /** Batch 12：自动放映默认设置（旧 deck 兼容）。 */
  autoPlay?: DeckAutoPlay;
  slides: Slide[];
}

/** 列表/详情的演示摘要：`revision` 为乐观并发版本（每次写入 +1）。 */
export interface DeckItemSummary extends OfficeItemSummary {
  /** 乐观并发版本；写入成功后服务端返回新值，自动保存用它做 expectedRevision。 */
  revision: number;
  meta?: { slides?: number; theme?: string; elements?: number };
}

export interface DeckDetailResponse {
  ok: boolean;
  revision: number;
  item: DeckItemSummary;
  deck: DeckContent;
}

export interface DeckMutationResponse {
  ok: boolean;
  item: DeckItemSummary;
  deck: DeckContent;
  /** 本次写入后的新 revision（409 冲突时不存在）。 */
  revision: number;
}

export interface DeckCreateResponse extends DeckMutationResponse {
  id: string;
}

/** Batch 7：PPTX 导入统计（服务端 `stats`）。 */
export interface DeckImportStats {
  /** 导入页数（受 60 页上限约束）。 */
  slides: number;
  /** 有页面切换的页数。 */
  transitions: number;
  /** 还原到元素上的动画数量。 */
  animations: number;
  /** 还原的分节数量。 */
  sections: number;
}

/** PPTX 导入结果：在新建响应上附带后端解析出的跳过项警告与导入统计。 */
export interface DeckImportResponse extends DeckCreateResponse {
  warnings: string[];
  bytes?: number;
  stats?: DeckImportStats;
}

/** 删除 / 移入回收站等只回 item 的写响应。 */
export interface DeckTrashResponse {
  ok: boolean;
  item: DeckItemSummary;
  trashed?: boolean;
  deleted?: boolean;
  revision: number;
}

export interface SlideMutationResponse extends DeckMutationResponse {
  slide: Slide;
  index: number;
}

export interface ElementMutationResponse extends DeckMutationResponse {
  elements?: SlideElement[];
  element?: SlideElement;
  slideId: string;
}

export interface GroupMutationResponse extends DeckMutationResponse {
  group: GroupElement;
  slideId: string;
}

export interface UngroupMutationResponse extends DeckMutationResponse {
  elements: SlideElement[];
  slideId: string;
}

/** 母版 / 布局样式写响应（PATCH/DELETE /:id/layouts/:layoutId）。 */
export interface LayoutMutationResponse extends DeckMutationResponse {
  layoutId: SlideLayoutId;
  layout: SlideLayoutStyle | null;
  layoutSummary: string;
  /** Batch 15：更新自定义版式时返回定义与 base 版式。 */
  customLayout?: DeckCustomLayout;
  baseLayout?: SlideLayout;
}

/** Batch 15：创建自定义版式的响应（POST /:id/layouts）。 */
export interface CustomLayoutCreateResponse extends DeckMutationResponse {
  layoutId: CustomLayoutId;
  customLayout: DeckCustomLayout;
  layoutSummary: string;
}

/** Batch 15：删除自定义版式的响应（DELETE /:id/layouts/custom:<slug>）。 */
export interface CustomLayoutDeleteResponse extends DeckMutationResponse {
  layoutId: CustomLayoutId;
  deleted: true;
  name: string;
  baseLayout: SlideLayout;
  fallbackSlideIds: string[];
  layoutSummary: string;
}

export interface LayoutMeta {
  id: SlideLayoutId;
  label: string;
  /** 自定义版式的基础内置版式（内置版式为 undefined）。 */
  base?: SlideLayout;
  /** 是否为自定义版式。 */
  custom?: boolean;
}

export interface TransitionMeta {
  id: SlideTransition;
  label: string;
}

export interface ThemeCatalog {
  themes: DeckTheme[];
  layouts: LayoutMeta[];
  transitions: TransitionMeta[];
  sizes: SizePreset[];
}

/** 画布尺寸预设（16:9 / 4:3 / 16:10），custom 表示自定义宽高。 */
export interface SizePreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

export const CANVAS_SIZE_LIMITS = {
  minWidth: 480,
  maxWidth: 1920,
  minHeight: 360,
  maxHeight: 1200,
  minAspect: 0.8,
  maxAspect: 2.4,
} as const;

export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  tagline: string;
  theme: string;
  /** Batch 3：模板分类 id（business/tech/education/creative/minimal/data）。 */
  category?: TemplateCategoryId;
  /** Batch 3：分类中文名（与 category 配套，旧服务端可能缺省）。 */
  categoryLabel?: string;
  slideCount: number;
  layouts: string[];
}

export type TemplateCategoryId = "business" | "tech" | "education" | "creative" | "minimal" | "data";

/** 模板分类元数据（`GET /api/office/slides/templates` 的 categories 字段）。 */
export interface TemplateCategory {
  id: TemplateCategoryId;
  label: string;
  description: string;
  /** 该分类下的模板数量。 */
  templateCount: number;
}

/** 模板目录：列表页按分类分组展示。 */
export interface TemplateCatalog {
  templates: TemplateSummary[];
  categories: TemplateCategory[];
}

/** 没有分类字段的旧模板 / 旧服务端回退到「其他」分组。 */
export const TEMPLATE_FALLBACK_CATEGORY = "other" as const;

/** 列表模板选择器等宽分组用的稳定排序（分类优先级）。 */
export const TEMPLATE_CATEGORY_ORDER: readonly TemplateCategoryId[] = [
  "business",
  "tech",
  "education",
  "creative",
  "minimal",
  "data",
];

/** 新建演示时选择模板 / 空白。 */
export interface CreateDeckInput {
  title?: string;
  template?: string;
  theme?: string;
  slides?: Array<Record<string, unknown>>;
  folderId?: string;
}

/**
 * 自动保存状态：
 * - saved/dirty/saving/error 为常规状态；
 * - refreshed 表示检测到 409（内容已在别处更新）后已自动重新加载最新版本。
 */
export type SaveState = "saved" | "saving" | "dirty" | "error" | "refreshed";

/** 画布元素补丁：位置/尺寸与各类型字段的任意子集。 */
export type ElementPatch = Partial<Record<string, unknown>>;

export interface GuideLines {
  vertical?: number[];
  horizontal?: number[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 新增元素类型（工具栏按钮 / 形状选择器）。 */
export type InsertableElementKind =
  | "text"
  | "rect"
  | "ellipse"
  | "arrow"
  | "line"
  | "image"
  | "table"
  | "chart"
  | ShapeKind;

// ------------------------------------------------- 演示 AI 助手（Batch 8）

/** AI 动作（与服务端 `server/apps/slides/ai.ts` 的 SLIDES_AI_ACTIONS 一致）。 */
export type SlidesAiAction = "outline" | "notes" | "designTips" | "summary";

/** 大纲的一页（服务端已解析；前端追加为新页面时直接使用）。 */
export interface SlidesAiOutlinePage {
  title: string;
  bullets: string[];
  layout: SlideLayout;
}

/** `POST /api/office/slides/:id/ai` 请求体。 */
export interface SlideAiRequest {
  action: SlidesAiAction;
  /** notes / designTips：当前页（缺省第一页）。outline 可忽略。 */
  slideId?: string;
  /** outline：主题 / 背景描述。 */
  topic?: string;
  /** outline：期望页数（1–20）。 */
  pages?: number;
  /** outline：页数上限。 */
  maxPages?: number;
  /** 额外要求（≤500 字）。 */
  instruction?: string;
}

/** AI 响应：outline 带结构化 slides，其余动作只有 text。 */
export interface SlideAiResponse {
  ok: boolean;
  action: SlidesAiAction;
  text: string;
  model: string;
  slides?: SlidesAiOutlinePage[];
  /** 本次上下文所针对的页 id（notes / designTips）。 */
  slideId?: string;
}
