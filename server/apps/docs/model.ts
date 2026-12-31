/**
 * 在线文档内容模型（对标飞书文档的块模型）。
 *
 * 所有来自 HTTP / Agent 工具 / Markdown 导入的内容都必须先经过这里的
 * `normalizeDocContent()`：它会补齐缺失的 id/类型、截断超限文本、限制嵌套
 * 深度与块数量，并把颜色 / URL 收敛到安全集合。这样服务层与导出层可以
 * 假定手里的文档一定是「合法且可控大小」的，不需要在每个调用点重复防御。
 *
 * 该模块不触碰数据库，纯函数，便于单元测试。
 */
import { uid } from "../../clock.js";
import { cleanText, intValue, pickEnum, rawText } from "../util.js";

export const DOC_SCHEMA_VERSION = 1 as const;

/** 单文档块数量上限（含嵌套块）。 */
export const MAX_BLOCKS = 2_000;
/** 嵌套深度上限（顶层为 0）。 */
export const MAX_DEPTH = 6;
/** 单段文本（一个 block 的 spans 合计 / 代码块）上限。 */
export const MAX_BLOCK_TEXT = 20_000;
/** 单表格行列上限（Batch 1 收敛到 50 行 × 20 列，保证在线渲染与导出体积可控）。 */
export const MAX_TABLE_ROWS = 50;
export const MAX_TABLE_COLS = 20;
/** 单表格合并区域上限。 */
export const MAX_TABLE_MERGES = 400;
/** 单表格单元格样式条目上限（`cellStyles` 的 "r,c" 键）。 */
export const MAX_TABLE_CELL_STYLES = 400;
/** 表格列宽范围（px，>=24 保证可读）。 */
export const MIN_COL_WIDTH = 24;
export const MAX_COL_WIDTH = 800;
/** 文件 / 附件块字段上限。 */
export const MAX_FILE_NAME = 200;
export const MAX_FILE_MIME = 120;
export const MAX_FILE_SIZE = 20 * 1024 * 1024;
/** 内嵌网页 / 视频块 URL 上限。 */
export const MAX_EMBED_URL = 2_000;
/** 公式（块 / 行内）LaTeX 源码上限（Batch 2）。 */
export const MAX_EQUATION_LATEX = 2_000;
/** 新建公式块的默认 LaTeX（用户在编辑弹层里替换）。 */
export const DEFAULT_EQUATION_LATEX = "E = mc^2";
/** 图片说明文字上限（Batch 2）。 */
export const MAX_IMAGE_CAPTION = 300;
/**
 * 标题层级范围（Batch 15 从 H1–H4 扩到 H1–H6，对标飞书 / Word 的 1–6 级标题）。
 * 超过 6 的层级在规范化时收敛到 6，小于 1 / 非数字收敛到 1；旧文档（H1–H4）无需迁移。
 */
export const MAX_HEADING_LEVEL = 6;
export const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
export type HeadingLevel = (typeof HEADING_LEVELS)[number];

/** 把任意输入收敛成 1–6 的整数标题层级（缺省/非法 → 1，超上限 → 6）。 */
export function clampHeadingLevel(value: unknown): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) return 1;
  return Math.max(1, Math.min(MAX_HEADING_LEVEL, Math.trunc(numeric)));
}

/** 页眉 / 页脚纯文本上限（Batch 2 / Batch 15 的 pageSetup 复用同一上限）。 */
export const MAX_PAGE_TEXT = 200;
/** 页码起始页范围（Batch 15）：正整数，上限 9999；非法 / 缺省按 1 处理。 */
export const MAX_START_PAGE = 9999;
/** @文档 提及的标题 / @用户 提及的展示名上限（Batch 2）。 */
export const MAX_MENTION_TITLE = 200;
export const MAX_MENTION_NAME = 100;
/** 正文纯文本列上限（用于搜索的 text_content）。 */
export const MAX_TEXT_CONTENT = 200_000;
/**
 * 单条评论正文上限（Batch 7 从 2,000 提升到 4,000）：正文是「纯文本 + @提及 token」，
 * token 会被重新序列化（转义空格 / 括号 / 反斜杠），需要给转义留出余量。
 */
export const MAX_COMMENT = 4_000;
/**
 * 目录块最多列出的标题数。目录本身不存内容，由 heading 实时生成；给一个上限
 * 是为了避免超长文档把目录导出成几千行（在线渲染、Markdown/HTML/DOCX 共用）。
 */
export const MAX_TOC_ENTRIES = 200;

/**
 * 目录导航组件（table_of_contents）的显示设置（Batch 10）。
 *
 * 目录块本身仍然不保存条目内容（读取时从 heading 实时生成），只保存「怎么显示」：
 *   - levels：显示哪些标题层级，`TOC_LEVELS` 的子集，缺省 [1,2,3]；
 *   - hiddenHeadings：按标题文本隐藏的条目（≤30 条、单条 ≤200），缺省空；
 *   - showPageNumbers：HTML / 打印导出显示页码（前端预览显示序号），缺省 false；
 *   - style：条目样式 bullet（项目符号，缺省）/ numbered（数字编号）/ plain（无符号）。
 * 旧文档没有这些字段时按默认值处理，因此无需迁移；缺省值不会写回块数据。
 */
export const TOC_LEVELS = [1, 2, 3, 4, 5, 6] as const;
export type TocLevel = (typeof TOC_LEVELS)[number];
export const DEFAULT_TOC_LEVELS: readonly TocLevel[] = [1, 2, 3];
export const TOC_STYLES = ["bullet", "numbered", "plain"] as const;
export type TocStyle = (typeof TOC_STYLES)[number];
export const DEFAULT_TOC_STYLE: TocStyle = "bullet";
/** 隐藏标题列表上限（条数与单条文本长度）。 */
export const MAX_TOC_HIDDEN_HEADINGS = 30;
export const MAX_TOC_HIDDEN_HEADING_TEXT = 200;

/**
 * 页面树最大嵌套深度（Batch 3）：根页面为第 1 层，因此最多 5 层父子关系
 * （根 → 子 → 孙 → 曾孙 → 玄孙）。深度校验在 service 层做（需要查询其他文档），
 * 这里只导出常量供服务 / 测试 / 前端共用。
 */
export const MAX_PAGE_DEPTH = 5;

/** 父页面 id 的格式（与文档 id 一致）；非法值在规范化时丢弃（按根页面处理）。 */
const PARENT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** 把任意输入收敛成合法的父页面 id；空值 / 非法值 / 自身哨兵返回 undefined（根页面）。 */
export function sanitizeParentId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  if (!id || id === "root" || id === "null") return undefined;
  return PARENT_ID_RE.test(id) ? id : undefined;
}

/**
 * 同父级页面排序号（Batch 9）：`DocContent.treeOrder`。
 *
 * 只要求是有限数字（允许小数，前端拖拽「插到两个页面之间」用中点即可，不需要
 * 每次重排全部兄弟页面）。同父级按 treeOrder 升序，缺省（旧文档）按更新时间倒序；
 * 因此旧文档无需迁移。范围收敛到 ±1e9、保留 3 位小数，避免浮点噪声。
 */
export const MAX_TREE_ORDER = 1_000_000_000;

/** 排序号规范化：非法 / 非有限数字返回 undefined（保持旧文档「无排序号」语义）。 */
export function sanitizeTreeOrder(value: unknown): number | undefined {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) return undefined;
  const rounded = Math.round(numeric * 1000) / 1000;
  if (!Number.isFinite(rounded)) return undefined;
  return Math.max(-MAX_TREE_ORDER, Math.min(MAX_TREE_ORDER, rounded));
}

/**
 * 子页面列表块（Batch 3 / Batch 9）的显示设置：
 *   - showDepth：1（只显示直接子页面，缺省）/ 2（再显示一层孙页面）；
 *   - hideEmpty：没有子页面时隐藏整个块（缺省 false = 显示空态 + 新建按钮）。
 */
export const SUBPAGE_DEPTHS = [1, 2] as const;
export type SubpageShowDepth = (typeof SUBPAGE_DEPTHS)[number];
export const DEFAULT_SUBPAGE_DEPTH: SubpageShowDepth = 1;

/** 显示层级规范化：只接受 1 / 2，其它值回退缺省 1。 */
export function normalizeSubpageShowDepth(value: unknown): SubpageShowDepth {
  return value === 2 ? 2 : DEFAULT_SUBPAGE_DEPTH;
}

/** 读取块的显示层级（旧文档没有该字段 = 只显示直接子页面）。 */
export function subpageShowDepthOf(block: Pick<DocBlock, "showDepth"> | undefined): SubpageShowDepth {
  return normalizeSubpageShowDepth(block?.showDepth);
}

/** 读取块的「空态隐藏」设置（缺省 false）。 */
export function subpageHideEmptyOf(block: Pick<DocBlock, "hideEmpty"> | undefined): boolean {
  return block?.hideEmpty === true;
}

/** 分栏块栏数范围（含端点）：2–5 栏（Batch 1 从 4 扩到 5，对标飞书 Grid）。 */
export const MIN_COLUMNS = 2;
export const MAX_COLUMNS = 5;
/**
 * 分栏块内部子块的嵌套深度上限（栏内直接子块为 1）。超出部分截断；
 * 另外分栏块不允许再嵌套分栏块（内层分栏会降级为正文）。
 */
export const MAX_COLUMN_DEPTH = 4;

export type BlockType =
  | "paragraph"
  | "heading"
  | "bulleted_list"
  | "numbered_list"
  | "todo"
  | "quote"
  | "callout"
  | "code"
  | "divider"
  | "image"
  | "file"
  | "embed"
  | "table"
  | "toggle"
  | "bookmark"
  | "table_of_contents"
  | "columns"
  | "equation"
  | "subpage_list"
  | "quote_container";

export const BLOCK_TYPES: readonly BlockType[] = [
  "paragraph",
  "heading",
  "bulleted_list",
  "numbered_list",
  "todo",
  "quote",
  "callout",
  "code",
  "divider",
  "image",
  "file",
  "embed",
  "table",
  "toggle",
  "bookmark",
  "table_of_contents",
  "columns",
  "equation",
  "subpage_list",
  "quote_container",
];

// -------------------------------------------- 多段落引用容器（quote_container，Batch 16）

/**
 * 多段落引用容器（Batch 16）：飞书「引用容器」的本地实现。
 *
 * - `children: DocBlock[]`（**1–20** 个），只允许段落 / 无序列表 / 有序列表 / 待办 / 代码块，
 *   不允许嵌套 quote_container、不允许标题 / 图片 / 表格等结构块；
 * - `style?: "default" | "note" | "warning" | "tip"`（缺省 default，不写回，旧文档无需迁移）；
 * - `expanded?: boolean`（缺省展开；折叠是块数据，跨刷新保留，只影响在线渲染）；
 * - 容器自身没有行内文本，统计 / 搜索 / 大纲 / 目录都只看子块（子块不含标题，因此容器天然不进大纲）；
 * - 导出：HTML `<blockquote class="quote-container style-…">` 多子块、DOCX 左侧竖线 + 多段、
 *   Markdown 每行 `> ` 前缀（样式不保留）；目录块 / 演示 / 长图 / 只读态与编辑器共用同一套渲染规则。
 */
export const QUOTE_CONTAINER_STYLES = ["default", "note", "warning", "tip"] as const;
export type QuoteContainerStyle = (typeof QUOTE_CONTAINER_STYLES)[number];
export const DEFAULT_QUOTE_CONTAINER_STYLE: QuoteContainerStyle = "default";
/** 中文样式标签（前端 / 工具 / 文档共用）。 */
export const QUOTE_CONTAINER_STYLE_LABELS: Record<QuoteContainerStyle, string> = {
  default: "引用",
  note: "提示",
  warning: "警告",
  tip: "要点",
};
/** 单个容器最多子块数。 */
export const MAX_QUOTE_CONTAINER_CHILDREN = 20;
/** 容器允许的子块类型（顺序用于报错文案与前端菜单）。 */
export const QUOTE_CONTAINER_CHILD_TYPES = ["paragraph", "bulleted_list", "numbered_list", "todo", "code"] as const;
export type QuoteContainerChildType = (typeof QUOTE_CONTAINER_CHILD_TYPES)[number];

/** 是否允许作为引用容器的子块类型（嵌套容器 / 标题 / 表格等都不允许）。 */
export function isQuoteContainerChildType(type: unknown): type is QuoteContainerChildType {
  return typeof type === "string" && (QUOTE_CONTAINER_CHILD_TYPES as readonly string[]).includes(type);
}

/** 样式规范化：非法值回退 default（缺省不写回块数据）。 */
export function normalizeQuoteContainerStyle(value: unknown): QuoteContainerStyle {
  return pickEnum<QuoteContainerStyle>(value, QUOTE_CONTAINER_STYLES, DEFAULT_QUOTE_CONTAINER_STYLE);
}

/** 读取容器样式（旧块 / 非法值按 default 处理）。 */
export function quoteContainerStyleOf(block: Pick<DocBlock, "style"> | undefined): QuoteContainerStyle {
  return normalizeQuoteContainerStyle(block?.style);
}

/** 容器的中文可读说明（工具 / 编辑器标题用）：`提示 · 3 段`。 */
export function quoteContainerLabel(block: Pick<DocBlock, "style" | "children">): string {
  const style = QUOTE_CONTAINER_STYLE_LABELS[quoteContainerStyleOf(block)];
  return `${style} · ${block.children?.length ?? 0} 段`;
}

// ------------------------------------------------------------------ page setup

/**
 * 文档页面设置（Round 4）：纸张 / 方向 / 页边距。
 *
 * 全部字段有默认值，缺省即 A4 纵向 normal；旧文档没有 `page` 字段时按默认值
 * 处理，因此无需数据迁移。编辑器画布宽度、打印 `@page` 与 DOCX section 参数
 * 都从这一份设置派生。
 */
export type DocPageSize = "A4" | "A3" | "Letter";
export type DocPageOrientation = "portrait" | "landscape";
export type DocPageMargin = "narrow" | "normal" | "wide";

export interface DocPage {
  size: DocPageSize;
  orientation: DocPageOrientation;
  margin: DocPageMargin;
  /** 页眉纯文本（≤200，支持 `{title}` / `{page}` 变量；Batch 2）。 */
  header?: string;
  /** 页脚纯文本（≤200，支持 `{title}` / `{page}` 变量；Batch 2）。 */
  footer?: string;
}

export const DOC_PAGE_SIZES: readonly DocPageSize[] = ["A4", "A3", "Letter"];
export const DOC_PAGE_ORIENTATIONS: readonly DocPageOrientation[] = ["portrait", "landscape"];
export const DOC_PAGE_MARGINS: readonly DocPageMargin[] = ["narrow", "normal", "wide"];

export const DEFAULT_DOC_PAGE: DocPage = { size: "A4", orientation: "portrait", margin: "normal" };

function pickPageSize(value: unknown): DocPageSize {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (text === "a4") return "A4";
  if (text === "a3") return "A3";
  if (text === "letter") return "Letter";
  return DEFAULT_DOC_PAGE.size;
}

function pickPageOrientation(value: unknown): DocPageOrientation {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return DOC_PAGE_ORIENTATIONS.includes(text as DocPageOrientation)
    ? (text as DocPageOrientation)
    : DEFAULT_DOC_PAGE.orientation;
}

function pickPageMargin(value: unknown): DocPageMargin {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return DOC_PAGE_MARGINS.includes(text as DocPageMargin) ? (text as DocPageMargin) : DEFAULT_DOC_PAGE.margin;
}

/**
 * 规范化页眉 / 页脚文本：去控制字符、换行折叠为空格、截断到 200 字符；
 * 空串返回 undefined（不写入 page，旧文档保持无页眉页脚）。
 */
export function sanitizePageText(value: unknown): string | undefined {
  const text = rawText(value, MAX_PAGE_TEXT)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PAGE_TEXT);
  return text || undefined;
}

/** 页眉 / 页脚变量替换的上下文；`page` 缺省时 `{page}` 变量替换为空串。 */
export interface PageVars {
  title?: string;
  page?: string | number;
}

/**
 * 页眉 / 页脚变量替换（纯函数，前端 page.ts 有同一实现）：
 *   - `{title}` → 文档标题；
 *   - `{page}` → 当前页码（打印时由 CSS 分页媒体 / DOCX 页码域生成；
 *     静态模板里缺省替换为空串）；
 *   - 未知 `{...}` 占位符原样保留。
 */
export function replacePageVars(template: unknown, vars: PageVars = {}): string {
  if (typeof template !== "string" || !template) return "";
  return template.replace(/\{(title|page)\}/g, (_match, key: string) => {
    if (key === "title") return vars.title ?? "";
    return vars.page === undefined ? "" : String(vars.page);
  });
}

/**
 * 规范化页面设置：非对象返回 undefined（调用方视为「未设置」）；对象里的
 * 非法枚举值收敛到默认值，未知字段丢弃。永不抛错。
 */
export function normalizePage(raw: unknown): DocPage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const page: DocPage = {
    size: pickPageSize(value.size),
    orientation: pickPageOrientation(value.orientation),
    margin: pickPageMargin(value.margin),
  };
  const header = sanitizePageText(value.header);
  if (header) page.header = header;
  const footer = sanitizePageText(value.footer);
  if (footer) page.footer = footer;
  return page;
}

/** 读取页面设置：缺省/非法时补默认值（A4 / 纵向 / normal）。 */
export function resolveDocPage(raw: unknown): DocPage {
  return normalizePage(raw) ?? { ...DEFAULT_DOC_PAGE };
}

// ------------------------------------------------- page setup (Batch 15)

/**
 * 文档页面设置（Batch 15）：页眉 / 页脚文本 + 页码开关与起始页。
 *
 * 与 Round 4 / Batch 2 的 `DocPage`（纸张 / 方向 / 页边距 / 旧页眉页脚）分开存放：
 *   - `headerText` / `footerText`：纯文本 ≤200，支持 `{title}` / `{page}` 变量；
 *   - `showPageNumbers`：打印 / HTML / DOCX 是否显示页码（缺省 true，与旧打印行为一致）；
 *   - `startPage`：页码起始值 1–9999（缺省 1；HTML 打印用 `@page:first` 偏移，
 *     DOCX 写 `w:pgNumType` 起始页）。
 *
 * 一旦文档写入 `pageSetup`，页眉 / 页脚以它为准；`DocPage.header/footer` 只作为
 * 旧文档回退（见 `effectivePageSetup`）。旧文档没有该字段照常工作，无需迁移。
 */
export interface DocPageSetup {
  headerText?: string;
  footerText?: string;
  showPageNumbers?: boolean;
  startPage?: number;
}

/** 生效后的页面设置（所有字段都有确定值，导出 / 工具 / 前端共用）。 */
export interface ResolvedPageSetup {
  headerText?: string;
  footerText?: string;
  showPageNumbers: boolean;
  startPage: number;
}

export const DEFAULT_SHOW_PAGE_NUMBERS = true;
export const DEFAULT_START_PAGE = 1;
/** 页面设置的纯文本上限与 `MAX_PAGE_TEXT` 一致（200 字符）。 */
export const MAX_PAGE_SETUP_TEXT = MAX_PAGE_TEXT;

/** 起始页规范化：正整数，截断到 1–MAX_START_PAGE；非数字返回 undefined。 */
export function sanitizeStartPage(value: unknown): number | undefined {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) return undefined;
  return Math.max(1, Math.min(MAX_START_PAGE, Math.trunc(numeric)));
}

/**
 * 规范化 `DocContent.pageSetup`：页眉 / 页脚走与旧 page.header 相同的清洗
 * （去控制字符、换行折叠为空格、trim、≤200，空串丢弃）；`showPageNumbers`
 * 只接受 boolean（false 显式关闭）；`startPage` 收敛到 1–9999。
 * 全部字段缺省 / 非法时返回 undefined（不写入内容，旧文档保持无 pageSetup）。
 */
export function normalizePageSetup(raw: unknown): DocPageSetup | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const setup: DocPageSetup = {};
  const headerText = sanitizePageText(value.headerText);
  if (headerText) setup.headerText = headerText;
  const footerText = sanitizePageText(value.footerText);
  if (footerText) setup.footerText = footerText;
  if (typeof value.showPageNumbers === "boolean") setup.showPageNumbers = value.showPageNumbers;
  const startPage = sanitizeStartPage(value.startPage);
  if (startPage !== undefined && startPage !== DEFAULT_START_PAGE) setup.startPage = startPage;
  return Object.keys(setup).length ? setup : undefined;
}

/**
 * 读取生效的页面设置（纯函数）：有 `pageSetup` 时以它为准（页眉 / 页脚空值 =
 * 显式不显示），没有时回退到旧 `DocPage.header/footer`（Batch 2 文档），页码
 * 缺省显示、起始页 1。导出 / 打印 / 工具与编辑器都走这一份规则。
 */
export function effectivePageSetup(content: Pick<DocContent, "page" | "pageSetup"> | null | undefined): ResolvedPageSetup {
  const setup = content?.pageSetup;
  if (!setup || typeof setup !== "object") {
    return {
      headerText: sanitizePageText(content?.page?.header),
      footerText: sanitizePageText(content?.page?.footer),
      showPageNumbers: DEFAULT_SHOW_PAGE_NUMBERS,
      startPage: DEFAULT_START_PAGE,
    };
  }
  return {
    headerText: sanitizePageText(setup.headerText),
    footerText: sanitizePageText(setup.footerText),
    showPageNumbers: setup.showPageNumbers !== false,
    startPage: sanitizeStartPage(setup.startPage) ?? DEFAULT_START_PAGE,
  };
}

/**
 * 文档是否声明了页面设置内容（用于导出提示）：有 pageSetup，或旧 page.header/footer。
 * 注意：旧文档的 `page`（纸张 / 页边距）不算，因为它本来就是 Round 4 的常规设置。
 */
export function hasPageSetupContent(content: Pick<DocContent, "page" | "pageSetup"> | null | undefined): boolean {
  if (content?.pageSetup && typeof content.pageSetup === "object") return true;
  return Boolean(sanitizePageText(content?.page?.header) || sanitizePageText(content?.page?.footer));
}

/** 页面设置的一行中文摘要（工具 / 编辑器标题用）。 */
export function pageSetupLabel(setup: ResolvedPageSetup): string {
  const header = setup.headerText ? `页眉「${setup.headerText}」` : "无页眉";
  const footer = setup.footerText ? `页脚「${setup.footerText}」` : "无页脚";
  const pageNumbers = setup.showPageNumbers ? `页码显示（起始 ${setup.startPage}）` : "页码隐藏";
  return `${header} / ${footer} / ${pageNumbers}`;
}

export type Align = "left" | "center" | "right" | "justify";
const ALIGNS: readonly Align[] = ["left", "center", "right", "justify"];

/** 内嵌块类型：视频或普通网页。 */
export type EmbedKind = "video" | "web";
const EMBED_KINDS: readonly EmbedKind[] = ["video", "web"];

/** 表格单元格样式（颜色走与行内 span 相同的白名单校验）。 */
export interface TableCellStyle {
  bg?: string;
  color?: string;
  align?: Align;
}

export type CalloutTone =
  | "blue"
  | "green"
  | "yellow"
  | "red"
  | "purple"
  | "gray"
  | "cyan"
  | "teal"
  | "lime"
  | "orange"
  | "pink"
  | "indigo"
  | "brown"
  | "slate";
export const CALLOUT_TONES: readonly CalloutTone[] = [
  "blue",
  "green",
  "yellow",
  "red",
  "purple",
  "gray",
  "cyan",
  "teal",
  "lime",
  "orange",
  "pink",
  "indigo",
  "brown",
  "slate",
];

/** 图片对齐（Batch 2：只允许 left / center / right，justify 不适用于图片）。 */
export type ImageAlign = "left" | "center" | "right";
export const IMAGE_ALIGNS: readonly ImageAlign[] = ["left", "center", "right"];

/**
 * 图片裁剪（Batch 4）：四边各 0–90 的整数百分比。
 * 左右合计 / 上下合计各 ≤ 90，避免把图片裁到不可见；超限时收敛（右/下先缩）。
 */
export interface ImageCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 图片蒙版（Batch 4）：矩形（默认）/ 圆角 / 圆形。 */
export type ImageMask = "rect" | "rounded" | "circle";
export const IMAGE_MASKS: readonly ImageMask[] = ["rect", "rounded", "circle"];
export const IMAGE_MASK_LABELS: Record<ImageMask, string> = {
  rect: "矩形",
  rounded: "圆角",
  circle: "圆形",
};

export const MAX_IMAGE_CROP_EDGE = 90;
/** 相对两侧合计上限（左右 / 上下）。 */
export const MAX_IMAGE_CROP_SUM = 90;

function cropEdge(value: unknown): number | undefined {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return undefined;
  return Math.max(0, Math.min(MAX_IMAGE_CROP_EDGE, Math.round(numeric)));
}

/**
 * 规范化图片裁剪：缺省边按 0 处理；负数收敛到 0、超过 90 收敛到 90；
 * 左右 / 上下合计超过 90 时收缩后一侧；四边全 0 视为没有裁剪（返回 undefined）。
 */
export function sanitizeImageCrop(raw: unknown): ImageCrop | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const hasEdge = ["top", "right", "bottom", "left"].some((key) => key in value);
  if (!hasEdge) return undefined;
  const top = cropEdge(value.top) ?? 0;
  const bottom = cropEdge(value.bottom) ?? 0;
  let left = cropEdge(value.left) ?? 0;
  let right = cropEdge(value.right) ?? 0;
  if (left + right > MAX_IMAGE_CROP_SUM) right = Math.max(0, MAX_IMAGE_CROP_SUM - left);
  let topEdge = top;
  let bottomEdge = bottom;
  if (topEdge + bottomEdge > MAX_IMAGE_CROP_SUM) bottomEdge = Math.max(0, MAX_IMAGE_CROP_SUM - topEdge);
  if (!topEdge && !right && !bottomEdge && !left) return undefined;
  return { top: topEdge, right, bottom: bottomEdge, left };
}

/** 裁剪是否有效（至少一边 > 0）。 */
export function hasImageCrop(crop: ImageCrop | undefined): crop is ImageCrop {
  return Boolean(crop && (crop.top || crop.right || crop.bottom || crop.left));
}

/** 裁剪的中文可读说明（用于 DOCX 降级提示 / 工具返回）。 */
export function imageCropLabel(crop: ImageCrop | undefined): string {
  if (!hasImageCrop(crop)) return "";
  return `上 ${crop.top}% 右 ${crop.right}% 下 ${crop.bottom}% 左 ${crop.left}%`;
}

/** 蒙版的中文可读说明。 */
export function imageMaskLabel(mask: ImageMask | undefined): string {
  return mask ? IMAGE_MASK_LABELS[mask] : "矩形";
}

// ---------------------------------------------- 图片区域评论锚点（Batch 6）

/**
 * 图片区域评论锚点（Batch 6）：评论挂到某个 image 块显示的**一块矩形区域**上。
 *
 * `rect` 四值都是相对图片「显示区域」的比例（0–1）：`x/y` 是矩形左上角，
 * `w/h` 是宽高。前端框选时按图片显示像素换算成比例；服务端只保存比例，
 * 因此图片换宽度 / 缩放 / 换设备后标记仍然对齐（裁剪/蒙版不影响显示区域）。
 */
export interface ImageCommentRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ImageCommentAnchor {
  blockId: string;
  rect: ImageCommentRect;
}

/** 区域最小边长（相对比例）：更小的框没有可评论面积（服务端创建时收敛到该值）。 */
export const MIN_IMAGE_COMMENT_SIZE = 0.02;
/** 区域坐标保留 4 位小数（0.01% 精度，像素级框选足够且 JSON 不膨胀）。 */
const ANCHOR_PRECISION = 10_000;

function anchorUnit(raw: unknown): number | undefined {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return undefined;
  return Math.round(Math.max(0, Math.min(1, numeric)) * ANCHOR_PRECISION) / ANCHOR_PRECISION;
}

function anchorRound(value: number): number {
  return Math.round(value * ANCHOR_PRECISION) / ANCHOR_PRECISION;
}

/**
 * 规范化图片评论矩形（纯函数；前端 `web/src/apps/office/docs/model.ts` 同一套规则）：
 * - `x/y` 收敛到 0–1（超过 1 的贴边），并预留最小边长；
 * - `w/h` 收敛到 [MIN_IMAGE_COMMENT_SIZE, 1 与左上角剩余空间]；
 * - 任一值不是有限数字 → `undefined`（整个区域无效）。
 *
 * 「超界收敛」而不是拒绝：前端拖拽可能因取整略微越界，收敛后仍能表达用户意图；
 * 参数完全不是矩形（缺字段 / 字符串）才视为非法。
 */
export function sanitizeImageCommentRect(raw: unknown): ImageCommentRect | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const rawX = anchorUnit(value.x);
  const rawY = anchorUnit(value.y);
  const rawW = anchorUnit(value.w);
  const rawH = anchorUnit(value.h);
  if (rawX === undefined || rawY === undefined || rawW === undefined || rawH === undefined) return undefined;
  const x = Math.min(rawX, 1 - MIN_IMAGE_COMMENT_SIZE);
  const y = Math.min(rawY, 1 - MIN_IMAGE_COMMENT_SIZE);
  const w = Math.min(Math.max(rawW, MIN_IMAGE_COMMENT_SIZE), 1 - x);
  const h = Math.min(Math.max(rawH, MIN_IMAGE_COMMENT_SIZE), 1 - y);
  return { x: anchorRound(x), y: anchorRound(y), w: anchorRound(w), h: anchorRound(h) };
}

/**
 * 规范化图片评论锚点：`blockId` 只做 1–80 字符格式校验；「必须是当前文档存在
 * 且类型为 image 的块」由服务层在创建评论时校验（不存在 / 非图片块 → 400 拒绝，
 * 见 docs.md「评论线程模型」）。读取时只做格式解析，不校验块是否还存在。
 */
export function sanitizeImageCommentAnchor(raw: unknown): ImageCommentAnchor | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const blockId = cleanText(value.blockId, 80);
  const rect = sanitizeImageCommentRect(value.rect);
  if (!blockId || !rect) return undefined;
  return { blockId, rect };
}

/**
 * 解析数据库里的 `anchor_json`：旧评论为 NULL（兼容，返回 undefined）；坏 JSON /
 * 非法结构同样返回 undefined，不让一条坏数据把整个评论列表打挂。
 */
export function parseImageCommentAnchor(raw: unknown): ImageCommentAnchor | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  if (typeof raw === "object") return sanitizeImageCommentAnchor(raw);
  if (typeof raw !== "string") return undefined;
  try {
    return sanitizeImageCommentAnchor(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** 区域的中文可读描述（评论面板 / Agent 工具共用）：`区域 12%,20% · 30%×15%`。 */
export function imageCommentAnchorLabel(anchor: ImageCommentAnchor | undefined): string {
  if (!anchor) return "";
  const percent = (value: number) => Math.round(value * 100);
  const { x, y, w, h } = anchor.rect;
  return `区域 ${percent(x)}%,${percent(y)}% · ${percent(w)}%×${percent(h)}%`;
}

// ------------------------------------------------ 评论 @提及（Batch 7）

/**
 * 评论正文里的 @提及（Batch 7）。
 *
 * 评论正文是**纯文本**（不像正文块那样有行内 span 模型），@ 提及用占位 token 表达：
 * - `@{user:名字}`：提及本地用户；
 * - `@{doc:文档id:标题}`：提及文档（id 1–80 位 `[A-Za-z0-9_-]`，标题 ≤200）；
 * - `@{all}`：@所有人（Batch 8，无参数）。
 *
 * token 内的名字 / 标题会转义 `\` `}` `{` 空格与圆括号（`serializeCommentMention`），
 * 解析侧同时兼容手输的未转义空格（读到第一个未转义的 `}` 为止）。服务端在写入评论时
 * 统一规范化（非法 token 降级为纯文本、正文重新截断到 {@link MAX_COMMENT}），
 * 前端/Agent 读取时按同一套规则解析并渲染胶囊。提及**不触发通知**（本地单机无通知中心）。
 */
export type CommentMention =
  | { kind: "user"; name: string }
  | { kind: "doc"; id: string; title: string }
  | { kind: "all" };

/** 解析后的一段评论正文：纯文本或一个提及（前端渲染胶囊用）。 */
export type CommentBodyPart = { kind: "text"; text: string } | { kind: "mention"; mention: CommentMention };

/** `parseCommentMentions` 的返回：规范化后的正文 + 按出现顺序提取的提及 + 降级 token 数。 */
export interface CommentMentionParse {
  /** 规范化后的评论正文（合法 token 重新序列化，非法 token 原样保留为纯文本）。 */
  text: string;
  /** 按出现顺序提取的提及（重复出现保留重复项）。 */
  mentions: CommentMention[];
  /** 被降级为纯文本的 token 数（非法 / 超长 / 超出数量上限）。 */
  invalid: number;
}

/** 单条评论最多识别的提及数（超出部分降级为纯文本，避免 token 膨胀）。 */
export const MAX_COMMENT_MENTIONS = 50;
/** 评论提及的 @用户 展示名上限（与正文提及一致）。 */
export const MAX_COMMENT_MENTION_NAME = 100;
/** 评论提及的 @文档 标题上限（与正文提及一致）。 */
export const MAX_COMMENT_MENTION_TITLE = 200;
/** 单个 token 的原始内容长度上限（转义后仍可表达名字 100 + 标题 200 + id 80）。 */
export const MAX_COMMENT_MENTION_TOKEN = 600;
const COMMENT_MENTION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** 反转义 token 内容：`\x` → `x`（`\\` → `\`）。 */
function unescapeCommentMentionValue(raw: string): string {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length) {
      out += raw[index + 1];
      index += 1;
    } else {
      out += char;
    }
  }
  return out;
}

/** 序列化 token 值：转义 `\` `}` `{` 空格与圆括号，保证 token 以单个 `}` 收尾。 */
export function escapeCommentMentionValue(value: string): string {
  return value.replace(/[\\{} ()]/g, (char) => `\\${char}`);
}

/** 把一个提及序列化成正文里的占位 token（`@{user:…}` / `@{doc:id:标题}` / `@{all}`）。 */
export function serializeCommentMention(mention: CommentMention): string {
  if (mention.kind === "all") return "@{all}";
  if (mention.kind === "user") return `@{user:${escapeCommentMentionValue(mention.name)}}`;
  return `@{doc:${mention.id}:${escapeCommentMentionValue(mention.title)}}`;
}

/** token 值里的空白 / 控制字符收敛成单个空格并截断。 */
function normalizeCommentMentionValue(raw: string, max: number): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** 按第一个未转义的 `:` 拆分 token 内容（多段用于兼容标题里包含冒号）。 */
function splitCommentMentionToken(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length) {
      current += char + raw[index + 1];
      index += 1;
      continue;
    }
    if (char === ":") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/**
 * 解析单个 token 内容（`@{` 与 `}` 之间的部分）；非法返回 undefined。
 * 合法：`all`（@所有人）/ `user:<名字>` / `doc:<id>:<标题>`；名字 / 标题为空、id 格式非法、超长都算非法。
 */
export function parseCommentMentionToken(raw: string): CommentMention | undefined {
  const parts = splitCommentMentionToken(raw);
  const kind = unescapeCommentMentionValue(parts[0] ?? "").trim().toLowerCase();
  if (kind === "all") {
    // Batch 8：@所有人 不接收参数；`@{all:}` 允许（空的尾随冒号），其它内容算非法。
    return parts.slice(1).join(":").trim() ? undefined : { kind: "all" };
  }
  if (kind === "user") {
    const name = normalizeCommentMentionValue(unescapeCommentMentionValue(parts.slice(1).join(":")), MAX_COMMENT_MENTION_NAME);
    return name ? { kind: "user", name } : undefined;
  }
  if (kind === "doc") {
    const id = unescapeCommentMentionValue(parts[1] ?? "").trim();
    const title = normalizeCommentMentionValue(
      unescapeCommentMentionValue(parts.slice(2).join(":")),
      MAX_COMMENT_MENTION_TITLE,
    );
    if (!COMMENT_MENTION_ID_RE.test(id) || !title) return undefined;
    return { kind: "doc", id, title };
  }
  return undefined;
}

/** 扫描正文：合法 token → mention 片段，非法 / 未闭合 / 超限 token 原样保留为文本。 */
function scanCommentBody(body: unknown): { parts: CommentBodyPart[]; invalid: number } {
  const source = rawText(body, MAX_COMMENT * 4);
  const parts: CommentBodyPart[] = [];
  let invalid = 0;
  let mentionCount = 0;
  const pushText = (text: string): void => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === "text") last.text += text;
    else parts.push({ kind: "text", text });
  };
  let index = 0;
  while (index < source.length) {
    const start = source.indexOf("@{", index);
    if (start < 0) {
      pushText(source.slice(index));
      break;
    }
    pushText(source.slice(index, start));
    // 找到第一个未转义的 `}`；`\` 转义下一个字符。
    let cursor = start + 2;
    let closed = -1;
    while (cursor < source.length) {
      const char = source[cursor]!;
      if (char === "\\") {
        cursor += 2;
        continue;
      }
      if (char === "}") {
        closed = cursor;
        break;
      }
      cursor += 1;
    }
    const tokenRaw = closed >= 0 ? source.slice(start + 2, closed) : "";
    if (closed < 0 || tokenRaw.length > MAX_COMMENT_MENTION_TOKEN) {
      // 未闭合 / 超长：把 `@{` 当普通文本，继续扫描后面的内容。
      pushText("@{");
      invalid += 1;
      index = start + 2;
      continue;
    }
    const mention = parseCommentMentionToken(tokenRaw);
    if (!mention || mentionCount >= MAX_COMMENT_MENTIONS) {
      // 非法 token 降级为纯文本（原样保留，信息不丢）。
      pushText(source.slice(start, closed + 1));
      invalid += 1;
      index = closed + 1;
      continue;
    }
    mentionCount += 1;
    parts.push({ kind: "mention", mention });
    index = closed + 1;
  }
  return { parts, invalid };
}

/**
 * 服务端纯函数：解析并规范化评论正文（前端 `web/src/apps/office/docs/model.ts`
 * 的 `parseCommentMentions` / `commentBodyParts` 是同一套规则，测试逐项比对）。
 */
export function parseCommentMentions(body: unknown): CommentMentionParse {
  const { parts, invalid } = scanCommentBody(body);
  const mentions: CommentMention[] = [];
  const text = parts
    .map((part) => {
      if (part.kind === "text") return part.text;
      mentions.push(part.mention);
      return serializeCommentMention(part.mention);
    })
    .join("")
    .trim();
  return { text: text.length > MAX_COMMENT ? text.slice(0, MAX_COMMENT) : text, mentions, invalid };
}

/** 把评论正文拆成「纯文本 / 提及」片段（渲染胶囊用；非法 token 保留为纯文本）。 */
export function splitCommentBodyParts(body: unknown): CommentBodyPart[] {
  return scanCommentBody(body).parts;
}

/** 提及的可读文本：`@名字` / `@标题` / `@所有人`（Agent 工具列表 / 纯文本展示用）。 */
export function commentMentionLabel(mention: CommentMention): string {
  if (mention.kind === "all") return "@所有人";
  return mention.kind === "doc" ? `@${mention.title}` : `@${mention.name}`;
}

/** 评论正文 → 纯文本（合法 token 变成 `@名字` / `@标题` / `@所有人`，非法 token 原样保留）。 */
export function commentMentionsToPlainText(body: unknown): string {
  return scanCommentBody(body)
    .parts.map((part) => (part.kind === "text" ? part.text : commentMentionLabel(part.mention)))
    .join("")
    .trim();
}

// ---------------------------------------------- 评论富文本（Batch 14）

/**
 * 评论正文从「纯文本 + @提及 token」升级为**受限 Markdown 子集**（Batch 14）。
 *
 * 支持的标记（全部为**行内、同一行内闭合**，不做深层嵌套）：
 * - 加粗 `**文字**`、斜体 `*文字*`、删除线 `~~文字~~`、行内代码 `` `文字` ``；
 * - 链接 `[显示文字](https://example.com)`：URL 只允许 **http/https**（≤2048 字符），
 *   非法 URL / 未闭合按纯文本原样显示（并计入 `invalid`）；
 * - 换行保留为段落（渲染时按 `\n` 换行）；
 * - 反斜杠转义：`\*` `\~` `` \` `` `\[` `\]` `\(` `\)` `\{` `\}` `\\` 显示为字面字符；
 * - 与 @提及 token（`@{user:…}` / `@{doc:…}` / `@{all}`）共存：提及在加粗 / 斜体 /
 *   删除线**内部**会拆成独立提及片段（格式不包裹胶囊）；行内代码与链接文字里不解析提及。
 *
 * 解析取舍：
 * - 标记必须**在同一行内闭合**（跨行按纯文本处理）；未闭合 / 空内容标记按纯文本原样显示；
 * - 格式片段的内容**不再递归解析其它标记**（嵌套标记按字面量保留，满足“不做深层嵌套”）；
 * - 长度按**纯文本可见字符** ≤ {@link MAX_COMMENT}（Markdown 标记 / URL 不占可见长度；
 *   超长按可见字符截断，可能切断未闭合标记——截断处按纯文本显示）；
 * - `text` 是规范化后的 Markdown 原文（**存储保持 Markdown**，旧纯文本评论按单个 text
 *   片段解析，向后兼容）；`invalid` 统计降级为纯文本的构造数（非法提及 token +
 *   未闭合/非法格式 + 非法链接）。
 *
 * 前端 `web/src/apps/office/docs/model.ts` 的 `parseCommentRichText` 是同一套规则
 * （测试逐输入比对两边输出）；渲染只按片段生成 React 节点，不使用 innerHTML。
 */
export type CommentRichSegmentKind = "text" | "bold" | "italic" | "strike" | "code" | "link" | "mention";

/** 评论正文的一个富文本片段（前端按 kind 渲染；mention / link 使用附加字段）。 */
export interface CommentRichTextSegment {
  kind: CommentRichSegmentKind;
  /** 可见文本（mention 片段是 `@名字` / `@标题` / `@所有人`，link 片段是显示文字）。 */
  text: string;
  /** 仅 `kind === "link"`：已校验为 http/https 的 URL。 */
  url?: string;
  /** 仅 `kind === "mention"`：结构化提及。 */
  mention?: CommentMention;
}

/** `parseCommentRichText` 的返回：规范化 Markdown + 片段 + 提及 + 降级构造数。 */
export interface CommentRichTextParse {
  /** 规范化 / 截断后的 Markdown 原文（写入 `DocComment.body` 的就是它）。 */
  text: string;
  segments: CommentRichTextSegment[];
  mentions: CommentMention[];
  invalid: number;
}

/** 评论链接 URL 长度上限（防止超长 URL 撑爆正文 / 提示词）。 */
export const MAX_COMMENT_LINK_URL = 2048;
/** 评论原始输入长度上限（可见正文 ≤4000，但 Markdown / URL 允许一定冗余；超过直接 400）。 */
export const MAX_COMMENT_RAW = 8_000;

/** 反斜杠可以转义的字符集合（其余反斜杠按字面保留）。 */
function isCommentRichEscapable(char: string): boolean {
  return (
    char === "\\" ||
    char === "*" ||
    char === "~" ||
    char === "`" ||
    char === "[" ||
    char === "]" ||
    char === "(" ||
    char === ")" ||
    char === "{" ||
    char === "}"
  );
}

/** 链接 URL 校验：仅 http(s)、无空白 / 控制字符、长度 ≤ {@link MAX_COMMENT_LINK_URL}。 */
export function isCommentLinkUrl(url: string): boolean {
  if (url.length === 0 || url.length > MAX_COMMENT_LINK_URL) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  return !/[\u0000-\u001f\u007f\s<>"'`]/.test(url);
}

/** 匹配 `@{…}` 提及 token（`start` 必须指向 `@`）；返回 `mention` 与结束位置（`}` 之后）。 */
function matchCommentRichMention(
  source: string,
  start: number,
): { mention: CommentMention; end: number } | undefined {
  if (source[start] !== "@" || source[start + 1] !== "{") return undefined;
  let cursor = start + 2;
  let closed = -1;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "}") {
      closed = cursor;
      break;
    }
    cursor += 1;
  }
  if (closed < 0) return undefined;
  const tokenRaw = source.slice(start + 2, closed);
  if (tokenRaw.length > MAX_COMMENT_MENTION_TOKEN) return undefined;
  const mention = parseCommentMentionToken(tokenRaw);
  if (!mention) return undefined;
  return { mention, end: closed + 1 };
}

/**
 * 从 `from` 开始找同一行内第一个未转义的 `token`（用于格式标记闭合）。
 * 遇到换行返回 -1（标记必须同行闭合）。
 */
function findCommentRichClosing(source: string, from: number, token: string): number {
  let cursor = from;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\n") return -1;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (source.startsWith(token, cursor)) return cursor;
    cursor += 1;
  }
  return -1;
}

/** 格式片段的内容拆分：解码转义 + 把提及 token 拆成独立片段（不再解析其它标记）。 */
function splitCommentRichContent(raw: string): Array<{ text?: string; mention?: CommentMention }> {
  const pieces: Array<{ text?: string; mention?: CommentMention }> = [];
  let buffer = "";
  const flushText = (): void => {
    if (!buffer) return;
    const last = pieces[pieces.length - 1];
    if (last && last.text !== undefined) last.text += buffer;
    else pieces.push({ text: buffer });
    buffer = "";
  };
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length && isCommentRichEscapable(raw[index + 1]!)) {
      buffer += raw[index + 1];
      index += 2;
      continue;
    }
    if (char === "@" && raw[index + 1] === "{") {
      const match = matchCommentRichMention(raw, index);
      if (match) {
        flushText();
        pieces.push({ mention: match.mention });
        index = match.end;
        continue;
      }
    }
    buffer += char;
    index += 1;
  }
  flushText();
  return pieces;
}

/**
 * 匹配 `[文字](url)` 链接：`ok:true` 返回显示文字 / URL / 结束位置；
 * `ok:false` 表示「看起来是链接但非法」（非法 URL / 空文字 / 未闭合），整段降级纯文本。
 * `undefined` 表示当前 `[` 不是链接（没有 `](` 结构），按普通字符继续扫描。
 */
type CommentRichLinkMatch =
  | { ok: true; text: string; url: string; end: number }
  | { ok: false; literal: string; end: number }
  | undefined;

function matchCommentRichLink(source: string, start: number): CommentRichLinkMatch {
  if (source[start] !== "[") return undefined;
  // 链接显示文字：[ … ]（同一行、支持 \] 转义、不允许嵌套 [）
  let cursor = start + 1;
  let bracket = -1;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\n") return undefined;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "[") {
      // 嵌套的 [ 不是受支持的链接写法，降级为普通文字（不消耗）。
      return undefined;
    }
    if (char === "]") {
      bracket = cursor;
      break;
    }
    cursor += 1;
  }
  if (bracket < 0 || source[bracket + 1] !== "(") return undefined;
  const display = decodeCommentRichEscapes(source.slice(start + 1, bracket));
  // URL：( … )（同一行、支持 \) 转义、不允许空白）
  cursor = bracket + 2;
  let paren = -1;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (char === "\n") break;
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === ")") {
      paren = cursor;
      break;
    }
    cursor += 1;
  }
  if (paren < 0) {
    // 未闭合的 `](`：`[文字](` 整体按纯文本处理。
    return { ok: false, literal: source.slice(start, bracket + 2), end: bracket + 2 };
  }
  const literal = source.slice(start, paren + 1);
  const url = source.slice(bracket + 2, paren).trim();
  if (!display.trim() || !isCommentLinkUrl(url)) return { ok: false, literal, end: paren + 1 };
  return { ok: true, text: display, url, end: paren + 1 };
}

/** 解码格式内容 / 链接文字里的反斜杠转义（`\*` → `*`）。 */
function decodeCommentRichEscapes(raw: string): string {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length && isCommentRichEscapable(raw[index + 1]!)) {
      out += raw[index + 1];
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

/** 把格式内容拆成片段并套上指定 kind（提及片段保持 mention，不被格式包裹）。 */
function pushCommentRichFormatted(
  segments: CommentRichTextSegment[],
  content: string,
  kind: "bold" | "italic" | "strike",
): boolean {
  const pieces = splitCommentRichContent(content);
  const hasContent = pieces.some(
    (piece) => piece.mention !== undefined || (piece.text !== undefined && piece.text.length > 0),
  );
  if (!hasContent) return false;
  for (const piece of pieces) {
    if (piece.mention) {
      segments.push({ kind: "mention", text: commentMentionLabel(piece.mention), mention: piece.mention });
    } else if (piece.text) {
      segments.push({ kind, text: piece.text });
    }
  }
  return true;
}

/** 扫描规范化后的 Markdown：输出片段与降级构造数（未闭合 / 非法的标记按纯文本保留）。 */
function scanCommentRichSegments(source: string): { segments: CommentRichTextSegment[]; invalid: number } {
  const segments: CommentRichTextSegment[] = [];
  let invalid = 0;
  let mentionCount = 0;
  let buffer = "";
  const flushText = (): void => {
    if (!buffer) return;
    const last = segments[segments.length - 1];
    if (last && last.kind === "text") last.text += buffer;
    else segments.push({ kind: "text", text: buffer });
    buffer = "";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    // 1) 转义：`\*` 等显示为字面字符。
    if (char === "\\" && index + 1 < source.length && isCommentRichEscapable(source[index + 1]!)) {
      buffer += source[index + 1];
      index += 2;
      continue;
    }
    // 2) @提及 token（合法 → 胶囊片段；非法 / 未闭合由提及阶段计数，这里按普通文本）。
    if (char === "@" && source[index + 1] === "{") {
      const match = matchCommentRichMention(source, index);
      if (match && mentionCount < MAX_COMMENT_MENTIONS) {
        flushText();
        segments.push({ kind: "mention", text: commentMentionLabel(match.mention), mention: match.mention });
        mentionCount += 1;
        index = match.end;
        continue;
      }
      buffer += char;
      index += 1;
      continue;
    }
    // 3) 加粗 **…**
    if (char === "*" && source[index + 1] === "*") {
      const close = findCommentRichClosing(source, index + 2, "**");
      if (close > index + 2) {
        flushText();
        if (pushCommentRichFormatted(segments, source.slice(index + 2, close), "bold")) {
          index = close + 2;
          continue;
        }
      }
      invalid += 1;
      buffer += "**";
      index += 2;
      continue;
    }
    // 4) 删除线 ~~…~~
    if (char === "~" && source[index + 1] === "~") {
      const close = findCommentRichClosing(source, index + 2, "~~");
      if (close > index + 2) {
        flushText();
        if (pushCommentRichFormatted(segments, source.slice(index + 2, close), "strike")) {
          index = close + 2;
          continue;
        }
      }
      invalid += 1;
      buffer += "~~";
      index += 2;
      continue;
    }
    // 5) 行内代码 `…`（内容按字面量，不解析提及 / 转义）。
    if (char === "`") {
      const close = findCommentRichClosing(source, index + 1, "`");
      if (close > index + 1) {
        flushText();
        segments.push({ kind: "code", text: source.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
      invalid += 1;
      buffer += "`";
      index += 1;
      continue;
    }
    // 6) 链接 [文字](url)
    if (char === "[") {
      const link = matchCommentRichLink(source, index);
      if (link) {
        flushText();
        if (link.ok) {
          segments.push({ kind: "link", text: link.text, url: link.url });
          index = link.end;
          continue;
        }
        invalid += 1;
        buffer += link.literal;
        index = link.end;
        continue;
      }
      buffer += char;
      index += 1;
      continue;
    }
    // 7) 斜体 *…*（后面是空白时视为普通星号，避免把「2 * 3」误判为标记）。
    if (char === "*") {
      const next = source[index + 1];
      if (next === undefined || /\s/.test(next)) {
        buffer += char;
        index += 1;
        continue;
      }
      const close = findCommentRichClosing(source, index + 1, "*");
      if (close > index + 1) {
        flushText();
        if (pushCommentRichFormatted(segments, source.slice(index + 1, close), "italic")) {
          index = close + 1;
          continue;
        }
      }
      invalid += 1;
      buffer += char;
      index += 1;
      continue;
    }
    buffer += char;
    index += 1;
  }
  flushText();
  return { segments, invalid };
}

/** 片段的纯文本可见长度（mention 用 `@名字` 标签长度；Markdown 标记不计入）。 */
export function commentRichTextLength(segments: readonly CommentRichTextSegment[]): number {
  let length = 0;
  for (const segment of segments) length += segment.text.length;
  return length;
}

/**
 * 服务端纯函数：解析并规范化评论富文本。
 *
 * `text` 保持 Markdown 原文（旧纯文本评论照常解析为纯文本片段），长度按**纯文本可见字符**
 * 截断到 {@link MAX_COMMENT}；`segments` 供前端按片段安全渲染；`invalid` 是被降级为
 * 纯文本的构造数（非法提及 token + 未闭合/非法格式 + 非法链接）。
 */
export function parseCommentRichText(body: unknown): CommentRichTextParse {
  const mentionScan = scanCommentBody(body);
  let source = mentionScan.parts
    .map((part) => (part.kind === "mention" ? serializeCommentMention(part.mention) : part.text))
    .join("")
    .replace(/\u0000/g, "")
    .trim();
  // Markdown 标记 / URL 允许一定冗余，但拒绝异常大的输入（服务层会先按 MAX_COMMENT_RAW 拦截）。
  if (source.length > MAX_COMMENT * 2) source = source.slice(0, MAX_COMMENT * 2);
  let parsed = scanCommentRichSegments(source);
  let plainLength = commentRichTextLength(parsed.segments);
  let guard = 0;
  while (plainLength > MAX_COMMENT && source.length > 0 && guard < 8) {
    const overflow = plainLength - MAX_COMMENT;
    source = source.slice(0, Math.max(1, source.length - overflow)).trimEnd();
    parsed = scanCommentRichSegments(source);
    plainLength = commentRichTextLength(parsed.segments);
    guard += 1;
  }
  if (plainLength > MAX_COMMENT) {
    // 兜底：源文本长度 ≤ 可见长度上限时不可能再超（截断处标记按纯文本显示）。
    source = source.slice(0, MAX_COMMENT);
    parsed = scanCommentRichSegments(source);
  }
  const mentions: CommentMention[] = [];
  for (const segment of parsed.segments) {
    if (segment.mention) mentions.push(segment.mention);
  }
  return {
    text: source.trim(),
    segments: parsed.segments,
    mentions,
    invalid: mentionScan.invalid + parsed.invalid,
  };
}

/** 评论富文本 → 纯文本（合法 token → `@名字` / `@标题` / `@所有人`，格式标记剥掉）。 */
export function commentRichTextToPlainText(body: unknown): string {
  return parseCommentRichText(body)
    .segments.map((segment) => segment.text)
    .join("")
    .trim();
}

// ---------------------------------------------- 评论图片附件（Batch 8）

/** 单条评论最多图片附件数。 */
export const MAX_COMMENT_ATTACHMENTS = 4;
/** 单个评论图片附件的大小上限（5MB；上传端点本身允许 8MB，评论缩略图更严格）。 */
export const MAX_COMMENT_ATTACHMENT_SIZE = 5 * 1024 * 1024;
/** 评论图片附件允许的 MIME（与 `/api/office/uploads` 的图片白名单一致）。 */
export const COMMENT_ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type CommentAttachmentMime = (typeof COMMENT_ATTACHMENT_MIMES)[number];

/**
 * 评论图片附件（Batch 8）：评论线程上的图片缩略图列表（≤4 张、单张 ≤5MB）。
 *
 * `url` 只允许本应用上传读取地址 `/api/office/files/<name>.<ext>`；客户端传
 * `data:image/…;base64,…` 时由服务层先解码落盘（复用图片上传校验）再规范化成本地
 * URL —— 模型层保持纯函数，不做文件 I/O。
 */
export interface CommentAttachment {
  url: string;
  mime: CommentAttachmentMime;
  /** 解码后的字节数（1–5MB）。 */
  size: number;
  /** 展示名（≤200，仅用于评论缩略图的 alt / title，不参与 URL）。 */
  name: string;
}

const COMMENT_ATTACHMENT_URL_RE = /^\/api\/office\/files\/[A-Za-z0-9_-]{1,80}\.(png|jpe?g|webp|gif)$/i;
const COMMENT_ATTACHMENT_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const COMMENT_ATTACHMENT_MIME_BY_EXT: Record<string, CommentAttachmentMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** 按扩展名取评论附件 MIME（`jpg` 归一为 `image/jpeg`）；未知扩展名返回 undefined。 */
export function commentAttachmentMimeFromUrl(value: unknown): CommentAttachmentMime | undefined {
  if (typeof value !== "string") return undefined;
  const match = /\.([A-Za-z]{2,4})(?:[?#].*)?$/.exec(value.trim());
  return match ? COMMENT_ATTACHMENT_MIME_BY_EXT[match[1]!.toLowerCase()] : undefined;
}

/** 本地附件 URL 校验：只接受 `/api/office/files/<name>.<png|jpg|jpeg|webp|gif>`。 */
export function sanitizeCommentAttachmentUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const url = value.trim();
  return COMMENT_ATTACHMENT_URL_RE.test(url) ? url : undefined;
}

/**
 * 解析图片 data URL（纯函数，不做 I/O）：返回 `{dataUrl, mime, size}`，
 * `size` 按 base64 长度精确换算（去掉空白与 padding）。非图片 / 非法 / 空内容返回 undefined。
 */
export function parseCommentAttachmentDataUrl(
  value: unknown,
): { dataUrl: string; mime: CommentAttachmentMime; size: number } | undefined {
  if (typeof value !== "string") return undefined;
  const dataUrl = value.trim();
  const match = COMMENT_ATTACHMENT_DATA_URL_RE.exec(dataUrl);
  if (!match) return undefined;
  const base64 = match[2]!.replace(/\s+/g, "");
  if (!base64) return undefined;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const size = Math.floor((base64.length * 3) / 4) - padding;
  if (size <= 0) return undefined;
  return { dataUrl, mime: COMMENT_ATTACHMENT_MIME_BY_EXT[match[1]!.toLowerCase()]!, size };
}

/**
 * 规范化一个已经落盘的图片附件（纯函数）：url 必须是本地上传地址；MIME 缺省按扩展名推断、
 * 显式声明时必须与扩展名一致；size 必须是 1–5MB 的整数；name 清洗后为空时用文件名兜底。
 * 任何非法返回 undefined（服务层据此给带序号的 400 中文错误）。
 */
export function sanitizeCommentAttachment(raw: unknown): CommentAttachment | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const url = sanitizeCommentAttachmentUrl(value.url);
  if (!url) return undefined;
  const urlMime = commentAttachmentMimeFromUrl(url);
  if (!urlMime) return undefined;
  const declared = typeof value.mime === "string" ? value.mime.trim().toLowerCase() : "";
  if (declared && declared !== urlMime) return undefined;
  const rawSize = Number(value.size);
  if (!Number.isInteger(rawSize) || rawSize <= 0 || rawSize > MAX_COMMENT_ATTACHMENT_SIZE) return undefined;
  const name = sanitizeAttachmentName(value.name) || url.slice(url.lastIndexOf("/") + 1);
  return { url, mime: urlMime, size: rawSize, name: name.slice(0, MAX_FILE_NAME) };
}

/**
 * 解析数据库 `attachments_json`（旧评论 / 没有附件为 NULL → undefined；坏 JSON / 非法条目
 * 逐条容错，避免一条坏数据让整个评论列表打挂）。
 */
export function parseCommentAttachments(raw: unknown): CommentAttachment[] | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(value)) return undefined;
  const attachments: CommentAttachment[] = [];
  for (const item of value.slice(0, MAX_COMMENT_ATTACHMENTS)) {
    const attachment = sanitizeCommentAttachment(item);
    if (attachment) attachments.push(attachment);
  }
  return attachments.length ? attachments : undefined;
}

/** 附件中文摘要（评论面板 / Agent 工具展示用）：`2 张图片（1.2MB）`。 */
export function commentAttachmentsLabel(attachments: readonly CommentAttachment[] | undefined): string {
  if (!attachments?.length) return "";
  const total = attachments.reduce((sum, item) => sum + item.size, 0);
  const size = total >= 1024 * 1024 ? `${(total / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(total / 1024))}KB`;
  return `${attachments.length} 张图片（${size}）`;
}

/** 行内提及（Batch 2）：@文档（可点击打开）或 @用户（仅展示）。 */
export type Mention =
  | { kind: "doc"; id: string; title: string }
  | { kind: "user"; name: string };

/**
 * 行内脚注（Batch 5）：`text` 是脚注正文（≤500），`id` 用于稳定编号与定位。
 * 正文渲染为顺序编号的上标；文档末尾按出现顺序生成只读「脚注」区。
 * 脚注正文不进入纯文本 / 字数 / 搜索统计（与提及同理）。
 */
export interface Footnote {
  id: string;
  text: string;
}

/** 单个脚注正文上限。 */
export const MAX_FOOTNOTE_TEXT = 500;
/** 单文档脚注数量上限（超过的标记在规范化时丢弃，避免导出体积失控）。 */
export const MAX_FOOTNOTES = 500;
const FOOTNOTE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** 脚注 id 只允许 1–80 位字母/数字/下划线/连字符；非法返回 undefined。 */
export function sanitizeFootnoteId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return FOOTNOTE_ID_RE.test(id) ? id : undefined;
}

/**
 * 规范化脚注：text 去首尾空白后必须非空（空脚注没有意义，返回 undefined 让
 * 上层丢弃）；id 缺失/非法时生成新的 `fn_…`。永不抛错。
 */
export function normalizeFootnote(raw: unknown): Footnote | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const text = rawText(value.text, MAX_FOOTNOTE_TEXT).trim().slice(0, MAX_FOOTNOTE_TEXT);
  if (!text) return undefined;
  const id = sanitizeFootnoteId(value.id) ?? uid("fn");
  return { id: id.startsWith("fn_") ? id : `fn_${id}`, text };
}

/**
 * 行内日期提醒（Batch 5）：`at` 为本地墙钟 ISO 分钟串（`YYYY-MM-DDTHH:mm`，
 * 与 `<input type="datetime-local">` / Markdown 导出格式一致）；`text` ≤200；
 * `done` 表示已完成（过期标红只在未完成时生效）。与 `text` 互斥。
 */
export interface Reminder {
  at: string;
  text?: string;
  done?: boolean;
}

/** 提醒说明文字上限。 */
export const MAX_REMINDER_TEXT = 200;
/** 提醒时间最远可设到「未来 10 年」（更远的日期在规范化时丢弃）。 */
export const REMINDER_MAX_FUTURE_YEARS = 10;
/** 提醒时间允许的最早年份（避免明显脏数据进入导出）。 */
export const REMINDER_MIN_YEAR = 2_000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Date → 本地墙钟 ISO 分钟串 `YYYY-MM-DDTHH:mm`（服务端 / 前端 / Markdown 共用）。
 * 不做时区换算：文档里的提醒按用户本地时间展示与编辑，往返稳定。
 */
export function formatReminderAt(value: Date | number): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 规范化提醒时间：必须是可解析的日期字符串；年份 ≥2000；不得晚于「当前 +10 年」。
 * 过去时间允许（用于过期提醒展示），返回本地墙钟 ISO 分钟串；非法返回 undefined。
 */
export function sanitizeReminderAt(value: unknown, nowMs: number = Date.now()): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const time = Date.parse(value.trim());
  if (!Number.isFinite(time)) return undefined;
  const date = new Date(time);
  if (date.getFullYear() < REMINDER_MIN_YEAR) return undefined;
  const maxFuture = nowMs + REMINDER_MAX_FUTURE_YEARS * 365.25 * 24 * 60 * 60 * 1_000;
  if (time > maxFuture) return undefined;
  return formatReminderAt(date);
}

/** 规范化提醒：时间非法/超范围返回 undefined；文本折叠空白并截断到 200。 */
export function normalizeReminder(raw: unknown, nowMs: number = Date.now()): Reminder | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const at = sanitizeReminderAt(value.at, nowMs);
  if (!at) return undefined;
  const reminder: Reminder = { at };
  const text = rawText(value.text, MAX_REMINDER_TEXT)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_REMINDER_TEXT);
  if (text) reminder.text = text;
  if (value.done === true) reminder.done = true;
  return reminder;
}

/** 提醒是否已过期（已完成的提醒不算过期）。 */
export function reminderOverdue(reminder: Reminder, nowMs: number = Date.now()): boolean {
  if (reminder.done) return false;
  const time = Date.parse(reminder.at);
  return Number.isFinite(time) && time < nowMs;
}

/** 提醒的展示文案：`⏰ 2026-01-01 09:00 · 文本`（过期追加「已过期」）。 */
export function reminderLabel(reminder: Reminder, nowMs: number = Date.now()): string {
  const time = Date.parse(reminder.at);
  const clock = (Number.isFinite(time) ? formatReminderAt(new Date(time)) : reminder.at).replace("T", " ");
  const parts = [`⏰ ${clock}`];
  if (reminder.text) parts.push(reminder.text);
  if (reminder.done) parts.push("已完成");
  const label = parts.join(" · ");
  return reminderOverdue(reminder, nowMs) ? `${label}（已过期）` : label;
}

export interface InlineSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
  color?: string;
  bg?: string;
  /** 行内字号（px，12–32 整数，v1.0.5 对标飞书字号选择器）。 */
  fontSize?: number;
  link?: string;
  /**
   * 行内公式（Batch 2）：LaTeX 源码（≤2000）。与 `text` 互斥——
   * 公式 span 的 `text` 恒为空串，渲染时由 KaTeX 生成。
   */
  equation?: string;
  /**
   * 行内提及（Batch 2）：@文档 / @用户。与 `text` 互斥——
   * 提及 span 的 `text` 恒为空串，展示文案来自 `title` / `name`。
   * 提及不进入纯文本 / 字数 / 搜索结果，避免污染正文统计。
   */
  mention?: Mention;
  /** 行内脚注（Batch 5）：正文渲染为顺序编号上标，点击可编辑；与 `text` 互斥。 */
  footnote?: Footnote;
  /** 行内日期提醒（Batch 5）：正文渲染为胶囊，可切换完成；与 `text` 互斥。 */
  reminder?: Reminder;
}

export interface DocBlock {
  id: string;
  type: BlockType;
  align?: Align;
  indent?: number;
  spans?: InlineSpan[];
  children?: DocBlock[];
  /** heading 1-6（Batch 15 从 1-4 扩展） */
  level?: number;
  /** todo */
  checked?: boolean;
  /** code */
  language?: string;
  text?: string;
  /** callout */
  emoji?: string;
  tone?: CalloutTone;
  /** image / bookmark */
  src?: string;
  alt?: string;
  /** 图片显示宽度（Batch 2：1–100 的百分比）。 */
  width?: number;
  /** 图片说明文字（Batch 2：≤300，显示在图片下方；与 alt 可同时存在）。 */
  caption?: string;
  /** 图片裁剪（Batch 4）：四边百分比 0–90，左右/上下合计 ≤90。 */
  crop?: ImageCrop;
  /** 图片蒙版（Batch 4）：rect（默认）/ rounded / circle。 */
  mask?: ImageMask;
  /** 公式块 LaTeX 源码（Batch 2，仅 equation 块）。 */
  latex?: string;
  url?: string;
  title?: string;
  description?: string;
  /** file（文件 / 附件块）：本地上传 URL 或远程 http(s) 地址。 */
  name?: string;
  mime?: string;
  size?: number;
  /** embed（视频 / 内嵌网页块）：仅允许 http(s)，前端用沙箱 iframe 渲染。 */
  kind?: EmbedKind;
  /** table */
  header?: boolean;
  /** 首列是否渲染为表头列（Batch 1）。 */
  headerColumn?: boolean;
  rows?: string[][];
  colWidths?: number[];
  /** 单元格样式，键为 `"r,c"`（1 基，左上角为 "1,1"）。 */
  cellStyles?: Record<string, TableCellStyle>;
  /** 合并单元格，形如 `"A1:B2"`（左上角:右下角，行列均从 1 开始）；越界/重叠的合并会被丢弃。 */
  merges?: string[];
  /** toggle：是否展开；quote_container（Batch 16）：是否展开子块（缺省展开）。 */
  expanded?: boolean;
  /**
   * columns（分栏块）：2–5 栏，每栏是一组普通块；栏内不允许再嵌套 columns。
   * 空栏在规范化时补一个空段落，因此渲染/导出总能拿到至少一个块。
   */
  columns?: DocBlock[][];
  /** columns：每栏宽度比例（≥1 的整数，规范化后总和 100），缺省等宽。 */
  widthRatios?: number[];
  /**
   * subpage_list（子页面列表块，Batch 9）：显示层级 1（直接子页面，缺省）/ 2（再显示
   * 一层孙页面）。旧文档没有该字段时按 1 处理，无需迁移。
   */
  showDepth?: 1 | 2;
  /** subpage_list：没有子页面时隐藏整个块（缺省 false = 显示空态 + 新建按钮）。 */
  hideEmpty?: boolean;
  /**
   * table_of_contents（Batch 10）：显示哪些标题层级，`TOC_LEVELS` 的子集；
   * 缺省 [1,2,3]（旧目录块没有该字段时按默认值处理，不写回）。
   */
  levels?: number[];
  /** table_of_contents：按标题文本隐藏的目录条目（≤30 条，单条 ≤200）。 */
  hiddenHeadings?: string[];
  /** table_of_contents：HTML / 打印导出显示页码（前端预览显示序号），缺省 false。 */
  showPageNumbers?: boolean;
  /** table_of_contents：条目样式（缺省 bullet）。 */
  style?: TocStyle | QuoteContainerStyle;
  /**
   * quote_container（Batch 16）：显示风格（default / note / warning / tip），缺省 default
   * 不写回；`expanded`（折叠子块）复用上面的 toggle 字段，缺省展开。
   */
}

export interface DocContent {
  schema: 1;
  blocks: DocBlock[];
  /** 页面设置（纸张 / 方向 / 页边距 + 旧页眉页脚）；旧文档缺省 A4 / 纵向 / normal。 */
  page?: DocPage;
  /** 页面设置（Batch 15）：页眉 / 页脚文本 + 页码开关与起始页；旧文档没有该字段照常工作。 */
  pageSetup?: DocPageSetup;
  /**
   * 父页面 id（Batch 3 页面树 / 子页面）：指向另一篇文档的 id。
   * 这里只做格式规范化；是否存在、环、深度上限由服务层校验，非法时按根页面处理。
   * 旧文档没有该字段即为根页面，无需数据迁移。
   */
  parentId?: string;
  /**
   * 文档级元信息（Batch 4）：锁定状态与图标展示偏好。
   * 旧文档没有该字段时视为未锁定、默认图标尺寸/位置，无需数据迁移。
   */
  meta?: DocMeta;
  /**
   * 同父级页面排序号（Batch 9 页面树拖拽排序）：同父级按 treeOrder 升序，缺省
   * （旧文档）按更新时间倒序。格式只做数值规范化；成环 / 深度等校验在服务层。
   */
  treeOrder?: number;
}

/** 图标尺寸（Batch 4）：小 / 中 / 大（默认中）。 */
export type DocIconSize = "sm" | "md" | "lg";
export const DOC_ICON_SIZES: readonly DocIconSize[] = ["sm", "md", "lg"];
/** 图标位置（Batch 4）：标题左侧（默认）/ 标题上方。 */
export type DocIconPosition = "left" | "top";
export const DOC_ICON_POSITIONS: readonly DocIconPosition[] = ["left", "top"];

/**
 * 整篇 AI 翻译来源（Batch 11）：`DocContent.meta.translatedFrom`。
 *
 * 翻译端点 / `docs_translate` 生成的是**新文档副本**：新文档本身不写标题前缀或
 * 「译文」字样（标题保持正常），只在这里记录「译自哪篇原文 + 目标语言 + 时间」，
 * 文档列表据此显示「译文」徽标。旧文档没有该字段照常工作，无需迁移。
 */
export const DOC_TRANSLATION_TARGETS = ["zh", "en"] as const;
export type DocTranslationTarget = (typeof DOC_TRANSLATION_TARGETS)[number];

export interface DocTranslationMeta {
  /** 原文文档 id（与文档 id 同一格式）。 */
  sourceDocId: string;
  /** 目标语言：简体中文 / 英文。 */
  target: DocTranslationTarget;
  /** 翻译完成时间（ISO 字符串）。 */
  translatedAt: string;
}

/**
 * 规范化翻译来源元信息：sourceDocId 必须像文档 id、target 必须是 zh/en、
 * translatedAt 必须可解析；任何一项非法都整体丢弃（不写半份元信息）。
 */
export function normalizeDocTranslationMeta(raw: unknown): DocTranslationMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const sourceDocId = typeof value.sourceDocId === "string" ? value.sourceDocId.trim() : "";
  if (!sourceDocId || sourceDocId.length > 80 || !PARENT_ID_RE.test(sourceDocId)) return undefined;
  const target = pickEnum<DocTranslationTarget>(value.target, DOC_TRANSLATION_TARGETS, "" as DocTranslationTarget);
  if (!target) return undefined;
  const translatedAt = typeof value.translatedAt === "string" ? value.translatedAt.trim() : "";
  if (!translatedAt || translatedAt.length > 40 || !Number.isFinite(Date.parse(translatedAt))) return undefined;
  return { sourceDocId, target, translatedAt };
}

/**
 * 文档级元信息（Batch 4 / Batch 11）。
 *
 * `lock` 是「防误改只读态」：锁定后服务端拒绝正文写操作（403 `locked`），
 * 但评论 / 版本 / 导出 / 复制 / 解锁仍然可用（这些不是正文写，或由显式
 * `locked:false` / `forceUnlock:true` 走元信息通道）。`iconSize` / `iconPosition`
 * 只影响编辑器标题区的图标展示（默认「标题左侧 + 中号」）。`translatedFrom`
 * （Batch 11）标记「这篇文档是整篇 AI 翻译生成的副本」及其原文来源。
 */
export interface DocMeta {
  lock?: boolean;
  iconSize?: DocIconSize;
  iconPosition?: DocIconPosition;
  translatedFrom?: DocTranslationMeta;
}

/** 规范化 `DocContent.meta`：只保留合法枚举；lock=false / 全部缺省时返回 undefined。 */
export function normalizeDocMeta(raw: unknown): DocMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const meta: DocMeta = {};
  if (value.lock === true) meta.lock = true;
  const iconSize = pickEnum<DocIconSize>(value.iconSize, DOC_ICON_SIZES, "" as DocIconSize);
  if (iconSize) meta.iconSize = iconSize;
  const iconPosition = pickEnum<DocIconPosition>(value.iconPosition, DOC_ICON_POSITIONS, "" as DocIconPosition);
  if (iconPosition) meta.iconPosition = iconPosition;
  const translatedFrom = normalizeDocTranslationMeta(value.translatedFrom);
  if (translatedFrom) meta.translatedFrom = translatedFrom;
  return Object.keys(meta).length ? meta : undefined;
}

/** 文档是否处于锁定只读态（服务层写操作守卫使用）。 */
export function isDocLocked(content: DocContent | null | undefined): boolean {
  return content?.meta?.lock === true;
}

/** 清除锁定标记（forceUnlock 写入前调用；保持其它 meta 字段）。 */
export function clearDocLock(content: DocContent): void {
  if (!content.meta) return;
  delete content.meta.lock;
  if (!Object.keys(content.meta).length) delete content.meta;
}

export interface NormalizeResult {
  content: DocContent;
  /** 规范化过程中发生的截断/丢弃，中文描述，用于工具层把真实情况告诉用户。 */
  warnings: string[];
}

export function emptyContent(): DocContent {
  return { schema: DOC_SCHEMA_VERSION, blocks: [] };
}

const BLOCK_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const LINK_SCHEME_RE = /^(https?:\/\/|mailto:|#)/i;
const IMAGE_DATA_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const FUNCTIONAL_COLOR_RE = /^(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)$/i;
const SAFE_COLOR_NAMES = new Set([
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "gray",
  "grey",
  "black",
  "white",
  "teal",
  "pink",
  "brown",
]);

export const MIN_SPAN_FONT_SIZE = 12;
export const MAX_SPAN_FONT_SIZE = 32;

/** 行内字号规范化：只接受 12–32 的整数像素值；缺省 / 越界返回 undefined。 */
export function sanitizeFontSize(value: unknown): number | undefined {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) return undefined;
  const px = Math.round(numeric);
  if (px < MIN_SPAN_FONT_SIZE || px > MAX_SPAN_FONT_SIZE) return undefined;
  return px;
}

/** 颜色只接受 CSS 安全子集，避免 `url()`/`expression()` 之类注入到 HTML 导出。 */
export function sanitizeColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const color = value.trim();
  if (!color || color.length > 40) return undefined;
  if (HEX_COLOR_RE.test(color)) return color;
  if (FUNCTIONAL_COLOR_RE.test(color)) return color;
  if (SAFE_COLOR_NAMES.has(color.toLowerCase())) return color.toLowerCase();
  return undefined;
}

/** 链接只允许 http(s) / mailto / 页内锚点；其余（如 javascript:）直接丢弃。 */
export function sanitizeLink(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const link = value.trim().slice(0, 2_000);
  if (!link) return undefined;
  return LINK_SCHEME_RE.test(link) ? link : undefined;
}

/** 图片地址允许 http(s)、本地绝对路径和受支持的 data URL。 */
export function sanitizeImageSrc(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const src = value.trim().slice(0, 200_000);
  if (!src) return undefined;
  if (/^https?:\/\//i.test(src)) return src;
  // 拒绝 `//evil.com` 这种协议相对地址：它既不是本地路径也不是显式 http(s)。
  if (src.startsWith("//")) return undefined;
  if (src.startsWith("/") || src.startsWith("./")) return src;
  if (IMAGE_DATA_RE.test(src)) return src;
  return undefined;
}

/**
 * 文件 / 附件块地址：只允许 http(s) 远程地址或本应用受保护的上传读取端点
 * `/api/office/files/<name>`；拒绝 data: / javascript: / file: 等协议。
 */
const UPLOAD_FILE_PATH_RE = /^\/api\/office\/files\/[A-Za-z0-9_-]{1,80}\.[A-Za-z0-9]{1,8}$/i;
const SAFE_MIME_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,60}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,60}$/;

export function sanitizeFileSrc(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const src = value.trim().slice(0, 2_000);
  if (!src) return undefined;
  if (UPLOAD_FILE_PATH_RE.test(src)) return src;
  if (/^https?:\/\/[^\s<>"']+$/i.test(src)) return src;
  return undefined;
}

/** MIME 只接受 `type/subtype` 形式（用于展示与导出头，不用于安全判定）。 */
export function sanitizeMime(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const mime = value.trim().toLowerCase().slice(0, MAX_FILE_MIME);
  return SAFE_MIME_RE.test(mime) ? mime : undefined;
}

/** 附件显示名：仅作展示 / 导出文字；取路径 basename 并去掉控制字符。 */
export function sanitizeAttachmentName(value: unknown): string {
  return rawText(value, MAX_FILE_NAME)
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FILE_NAME) ?? "";
}

const LATEX_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * 公式 LaTeX 源码（Batch 2）：去掉不可打印控制字符、把换行折叠为空格，
 * 截断到 2000 字符；空串返回 undefined（调用方据此丢弃 / 降级）。
 * 只做体积与字符安全约束，不解析 LaTeX 语义 —— 非法语法由 KaTeX 渲染时
 * 以错误提示呈现（导出也不会抛错）。
 */
export function sanitizeLatex(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const latex = value
    .replace(LATEX_CONTROL_RE, " ")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, MAX_EQUATION_LATEX);
  return latex || undefined;
}

const MENTION_DOC_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * 规范化行内提及（Batch 2）：
 *   - `doc`：id 只允许 1–80 位字母/数字/下划线/连字符（文档 id 格式），
 *     title 截断到 200；id 非法返回 undefined（调用方降级为 `@title` 文本）；
 *   - `user`：name 截断到 100，空名返回 undefined。
 * 提及只校验格式、不校验文档是否存在（文档可能稍后被删除/恢复，导出仍然可用）。
 */
export function normalizeMention(raw: unknown): Mention | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const kind = typeof value.kind === "string" ? value.kind.trim().toLowerCase() : "";
  if (kind === "doc") {
    const id = typeof value.id === "string" ? value.id.trim().slice(0, 80) : "";
    const title = rawText(value.title, MAX_MENTION_TITLE).trim().slice(0, MAX_MENTION_TITLE);
    if (!MENTION_DOC_ID_RE.test(id)) return undefined;
    return { kind: "doc", id, title: title || "文档" };
  }
  if (kind === "user") {
    const name = rawText(value.name, MAX_MENTION_NAME).trim().slice(0, MAX_MENTION_NAME);
    if (!name) return undefined;
    return { kind: "user", name };
  }
  return undefined;
}

/** 提及的展示文本（`@标题` / `@用户名`），用于降级文本与导出。 */
export function mentionLabel(mention: Mention): string {
  return mention.kind === "doc" ? `@${mention.title}` : `@${mention.name}`;
}

/**
 * 内嵌块 URL：只允许显式 http(s)，拒绝 javascript:/data:/file:、协议相对地址
 * 与包含空白/引号/尖括号的注入尝试（长度上限 MAX_EMBED_URL）。
 */
export function sanitizeEmbedUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const url = value.trim();
  if (!url || url.length > MAX_EMBED_URL) return undefined;
  if (!/^https?:\/\/[^\s<>"']+$/i.test(url)) return undefined;
  return url;
}

/** 列宽数组：长度对齐列数，单列 24–800px（缺省 120px）。 */
export function normalizeTableColWidths(raw: unknown, colCount: number): number[] | undefined {
  if (!Array.isArray(raw) || !raw.length || colCount < 1) return undefined;
  const widths = raw.slice(0, colCount).map((width) => intValue(width, 120, MIN_COL_WIDTH, MAX_COL_WIDTH));
  while (widths.length < colCount) widths.push(120);
  return widths;
}

const CELL_STYLE_KEY_RE = /^([1-9]\d{0,2}),([1-9]\d{0,2})$/;

/** 单元格样式：键必须是范围内的 "r,c"；非法颜色/对齐被丢弃；条目上限 400。 */
export function normalizeTableCellStyles(
  raw: unknown,
  rowCount: number,
  colCount: number,
): Record<string, TableCellStyle> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const accepted: Record<string, TableCellStyle> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_TABLE_CELL_STYLES) break;
    const match = CELL_STYLE_KEY_RE.exec(key.trim());
    if (!match) continue;
    const row = Number(match[1]);
    const col = Number(match[2]);
    if (row > rowCount || col > colCount) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const input = value as Record<string, unknown>;
    const style: TableCellStyle = {};
    const bg = sanitizeColor(input.bg);
    if (bg) style.bg = bg;
    const color = sanitizeColor(input.color);
    if (color) style.color = color;
    const align = pickEnum<Align>(input.align, ALIGNS, "" as Align);
    if (align) style.align = align;
    if (!style.bg && !style.color && !style.align) continue;
    accepted[`${row},${col}`] = style;
    count += 1;
  }
  return count ? accepted : undefined;
}

/**
 * 分栏宽度比例：输入按栏数截断/补齐（缺省 1），每项收敛到 1–99 后归一化为
 * 总和 100 的整数比例（最大余数法，保证 ≥1 且总和恒为 100）。
 */
export function normalizeColumnRatios(raw: unknown, count: number): number[] | undefined {
  if (!Array.isArray(raw) || !raw.length || count < 1) return undefined;
  const bases = raw.slice(0, count).map((value) => intValue(value, 1, 1, 99));
  while (bases.length < count) bases.push(1);
  const total = bases.reduce((sum, value) => sum + value, 0);
  const ratios = bases.map((value) => Math.max(1, Math.round((value / total) * 100)));
  let sum = ratios.reduce((acc, value) => acc + value, 0);
  let guard = 0;
  while (sum !== 100 && guard < 50) {
    guard += 1;
    if (sum > 100) {
      let index = 0;
      for (let cursor = 1; cursor < ratios.length; cursor += 1) if (ratios[cursor] > ratios[index]) index = cursor;
      if (ratios[index] <= 1) break;
      ratios[index] -= 1;
      sum -= 1;
    } else {
      let index = 0;
      for (let cursor = 1; cursor < ratios.length; cursor += 1) if (ratios[cursor] < ratios[index]) index = cursor;
      ratios[index] += 1;
      sum += 1;
    }
  }
  return ratios;
}

// ---------------------------------------------------------- table merge ranges

/** 表格合并矩形（行列均从 1 开始，end 含端点）。 */
export interface TableMergeRect {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

const MERGE_RANGE_RE = /^([A-Za-z]{1,2})([1-9]\d{0,2}):([A-Za-z]{1,2})([1-9]\d{0,2})$/;

/** 列标签 → 1 基列号（A=1、Z=26、AA=27）；非法返回 0。 */
export function columnLabelToIndex(label: string): number {
  const upper = label.trim().toUpperCase();
  if (!/^[A-Z]{1,2}$/.test(upper)) return 0;
  let index = 0;
  for (const char of upper) index = index * 26 + (char.charCodeAt(0) - 64);
  return index;
}

/** 1 基列号 → 列标签（1=A、27=AA）；越界返回空串。 */
export function columnIndexToLabel(index: number): string {
  if (!Number.isInteger(index) || index < 1 || index > 702) return "";
  let label = "";
  let cursor = index;
  while (cursor > 0) {
    const remainder = (cursor - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    cursor = Math.floor((cursor - 1) / 26);
  }
  return label;
}

/** 解析 `"A1:B2"`；格式非法、起点在终点之后或单格（A1:A1）返回 undefined。 */
export function parseTableMerge(raw: unknown): TableMergeRect | undefined {
  if (typeof raw !== "string") return undefined;
  const match = MERGE_RANGE_RE.exec(raw.trim());
  if (!match) return undefined;
  const startCol = columnLabelToIndex(match[1]);
  const startRow = Number(match[2]);
  const endCol = columnLabelToIndex(match[3]);
  const endRow = Number(match[4]);
  if (!startRow || !startCol || !endRow || !endCol) return undefined;
  if (endRow < startRow || endCol < startCol) return undefined;
  if (endRow === startRow && endCol === startCol) return undefined;
  return { startRow, startCol, endRow, endCol };
}

export function formatTableMerge(rect: TableMergeRect): string {
  return `${columnIndexToLabel(rect.startCol)}${rect.startRow}:${columnIndexToLabel(rect.endCol)}${rect.endRow}`;
}

export interface MergeNormalizeResult {
  merges: string[];
  /** 被丢弃的原始值（用于 warnings，说明为什么无效）。 */
  dropped: string[];
}

/**
 * 规范化表格合并列表：校验格式、越界、单格与相互重叠，输出规范的大写形式。
 * 纯函数；越界/重叠一律拒绝而不是截断，避免导出的表格结构与编辑器不一致。
 */
export function normalizeTableMerges(raw: unknown, rowCount: number, colCount: number): MergeNormalizeResult {
  if (!Array.isArray(raw) || !raw.length || rowCount < 1 || colCount < 1) return { merges: [], dropped: [] };
  const accepted: TableMergeRect[] = [];
  const dropped: string[] = [];
  const occupied = new Set<string>();
  for (const item of raw.slice(0, MAX_TABLE_MERGES)) {
    const rect = parseTableMerge(item);
    if (!rect) {
      dropped.push(String(item).slice(0, 40));
      continue;
    }
    if (rect.endRow > rowCount || rect.endCol > colCount) {
      dropped.push(formatTableMerge(rect));
      continue;
    }
    const cells: string[] = [];
    let overlap = false;
    for (let row = rect.startRow; row <= rect.endRow; row += 1) {
      for (let col = rect.startCol; col <= rect.endCol; col += 1) {
        const key = `${row}:${col}`;
        if (occupied.has(key)) overlap = true;
        cells.push(key);
      }
    }
    if (overlap) {
      dropped.push(formatTableMerge(rect));
      continue;
    }
    for (const key of cells) occupied.add(key);
    accepted.push(rect);
  }
  accepted.sort((a, b) => a.startRow - b.startRow || a.startCol - b.startCol);
  return { merges: accepted.map(formatTableMerge), dropped };
}

/** 一个可见单元格的渲染信息；`covered` 为 true 表示被左上角的合并单元格覆盖。 */
export interface TableCellGridInfo {
  rowSpan: number;
  colSpan: number;
  covered: boolean;
}

/**
 * 把合并列表展开成与 rows 同形的网格（导出/编辑器渲染共用）：
 * 左上角单元格带 rowSpan/colSpan，其余被覆盖单元格 `covered: true`。
 */
export function tableMergeGrid(rowCount: number, colCount: number, merges: readonly string[] | undefined): TableCellGridInfo[][] {
  const grid: TableCellGridInfo[][] = Array.from({ length: Math.max(0, rowCount) }, () =>
    Array.from({ length: Math.max(0, colCount) }, () => ({ rowSpan: 1, colSpan: 1, covered: false })),
  );
  for (const raw of merges ?? []) {
    const rect = parseTableMerge(raw);
    if (!rect || rect.endRow > rowCount || rect.endCol > colCount) continue;
    const cell = grid[rect.startRow - 1]?.[rect.startCol - 1];
    if (!cell || cell.covered || cell.rowSpan !== 1 || cell.colSpan !== 1) continue;
    cell.rowSpan = rect.endRow - rect.startRow + 1;
    cell.colSpan = rect.endCol - rect.startCol + 1;
    for (let row = rect.startRow; row <= rect.endRow; row += 1) {
      for (let col = rect.startCol; col <= rect.endCol; col += 1) {
        if (row === rect.startRow && col === rect.startCol) continue;
        const covered = grid[row - 1]?.[col - 1];
        if (covered) covered.covered = true;
      }
    }
  }
  return grid;
}


export function blockId(value: unknown): string {
  if (typeof value === "string" && BLOCK_ID_RE.test(value)) return value;
  return uid("blk");
}

/**
 * 行内片段 → 纯文本：公式按 LaTeX 源码计入（搜索 / 字数统计包含公式），
 * 提及不计入（避免 @标题 / @用户名 污染正文统计，标题文本仍保存在 span 里）。
 */
function textOf(spans: InlineSpan[] | undefined): string {
  return (spans ?? []).map((span) => span.equation ?? span.text).join("");
}

function normalizeSpan(raw: unknown): InlineSpan | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  // 公式 / 提及 / 脚注 / 提醒与 text 互斥：合法时 text 恒为空串。
  const equation = sanitizeLatex(value.equation);
  if (equation) return { text: "", equation };
  const mention = normalizeMention(value.mention);
  if (mention) return { text: "", mention };
  const footnote = normalizeFootnote(value.footnote);
  if (footnote) return { text: "", footnote };
  const reminder = normalizeReminder(value.reminder);
  if (reminder) return { text: "", reminder };
  const text = rawText(value.text, MAX_BLOCK_TEXT);
  if (!text) return undefined;
  const span: InlineSpan = { text };
  if (value.bold === true) span.bold = true;
  if (value.italic === true) span.italic = true;
  if (value.underline === true) span.underline = true;
  if (value.strike === true) span.strike = true;
  if (value.code === true) span.code = true;
  if (value.highlight === true) span.highlight = true;
  const color = sanitizeColor(value.color);
  if (color) span.color = color;
  const bg = sanitizeColor(value.bg);
  if (bg) span.bg = bg;
  const fontSize = sanitizeFontSize(value.fontSize);
  if (fontSize) span.fontSize = fontSize;
  const link = sanitizeLink(value.link);
  if (link) span.link = link;
  return span;
}

/** 提及字段非法时的降级文本 span（保留可读的 `@标题`，不丢信息）。 */
function degradedMentionSpan(raw: unknown): InlineSpan | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const wrapper = raw as Record<string, unknown>;
  const mentionRaw = wrapper.mention;
  const value =
    mentionRaw && typeof mentionRaw === "object" && !Array.isArray(mentionRaw)
      ? (mentionRaw as Record<string, unknown>)
      : wrapper;
  const kind = typeof value.kind === "string" ? value.kind.trim().toLowerCase() : "";
  const title =
    kind === "doc"
      ? rawText(value.title, MAX_MENTION_TITLE).trim()
      : rawText(value.name, MAX_MENTION_NAME).trim();
  return title ? { text: `@${title}` } : undefined;
}

export function normalizeSpans(raw: unknown, max = MAX_BLOCK_TEXT): InlineSpan[] {
  if (!Array.isArray(raw)) return [];
  const spans: InlineSpan[] = [];
  let length = 0;
  for (const item of raw) {
    const span = normalizeSpan(item) ?? degradedMentionSpan(item);
    if (!span) continue;
    const remaining = max - length;
    if (remaining <= 0) break;
    const spanLength = span.equation?.length ?? span.text.length;
    if (spanLength > remaining) {
      if (span.equation) span.equation = span.equation.slice(0, remaining);
      else span.text = span.text.slice(0, remaining);
      spans.push(span);
      break;
    }
    spans.push(span);
    length += spanLength;
  }
  return spans;
}

function normalizeTableRows(raw: unknown): string[][] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows: string[][] = [];
  for (const row of raw.slice(0, MAX_TABLE_ROWS)) {
    if (!Array.isArray(row)) continue;
    const cells: string[] = [];
    for (const cell of row.slice(0, MAX_TABLE_COLS)) {
      if (cell === null || cell === undefined) cells.push("");
      else if (typeof cell === "string") cells.push(rawText(cell, 5_000));
      else if (typeof cell === "number" || typeof cell === "boolean") cells.push(String(cell));
      else cells.push("");
    }
    rows.push(cells);
  }
  // 表格行宽对齐到最大列数：合并用的 A1:B2 坐标、HTML/DOCX 导出和编辑器
  // 渲染都需要一个矩形网格，避免参差行在导出时错位。
  if (rows.length) {
    const width = Math.max(...rows.map((row) => row.length));
    for (const row of rows) while (row.length < width) row.push("");
  }
  return rows;
}

interface NormalizeState {
  count: number;
  warnings: string[];
  truncatedBlocks: boolean;
  truncatedDepth: boolean;
  truncatedColumnDepth: boolean;
}

/** 分栏块的空白栏占位段落（空栏补空段落，保证渲染/导出有可编辑块）。 */
function emptyParagraphBlock(): DocBlock {
  return { id: uid("blk"), type: "paragraph" };
}

/** 把任意（未规范化的）块里的可读文本抽出来，用于内层分栏降级为正文。 */
function rawBlockText(raw: unknown): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  const value = raw as Record<string, unknown>;
  const parts: string[] = [];
  const spans = normalizeSpans(value.spans);
  if (spans.length) parts.push(textOf(spans));
  if (typeof value.text === "string") parts.push(rawText(value.text, MAX_BLOCK_TEXT));
  if (typeof value.latex === "string") parts.push(sanitizeLatex(value.latex) ?? "");
  if (typeof value.caption === "string") parts.push(rawText(value.caption, MAX_IMAGE_CAPTION));
  if (typeof value.name === "string") parts.push(rawText(value.name, MAX_FILE_NAME));
  if (typeof value.url === "string") parts.push(sanitizeEmbedUrl(value.url) ?? rawText(value.url, 500));
  if (Array.isArray(value.rows)) {
    parts.push(...value.rows.filter(Array.isArray).map((row: unknown[]) => row.map((cell) => String(cell ?? "")).join(" | ")));
  }
  if (Array.isArray(value.children)) parts.push(...value.children.map(rawBlockText));
  if (Array.isArray(value.columns)) {
    for (const column of value.columns) {
      if (Array.isArray(column)) parts.push(...column.map(rawBlockText));
    }
  }
  return parts.filter((part) => part.trim()).join(" ");
}

function normalizeBlock(
  raw: unknown,
  depth: number,
  state: NormalizeState,
  /** 位于分栏块内部时的嵌套层级（栏内直接子块为 1）；undefined 表示不在分栏内。 */
  columnDepth?: number,
): DocBlock | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  if (state.count >= MAX_BLOCKS) {
    state.truncatedBlocks = true;
    return undefined;
  }
  state.count += 1;
  const value = raw as Record<string, unknown>;
  const type = pickEnum<BlockType>(value.type, BLOCK_TYPES, "paragraph");
  const block: DocBlock = { id: blockId(value.id), type };
  const align = pickEnum<Align>(value.align, ALIGNS, "" as Align);
  if (align) block.align = align;
  const indent = intValue(value.indent, 0, 0, 8);
  if (indent > 0) block.indent = indent;

  // Tool callers may supply plain text for a rich-text block. Explicit spans,
  // including an empty array used to clear a block, remain authoritative.
  const spans = value.spans === undefined && typeof value.text === "string" ? [{ text: value.text }] : value.spans;
  switch (type) {
    case "heading":
      block.level = intValue(value.level, 1, 1, MAX_HEADING_LEVEL);
      block.spans = normalizeSpans(spans);
      break;
    case "code": {
      const source = typeof value.text === "string" ? value.text : textOf(normalizeSpans(value.spans));
      block.text = rawText(source, MAX_BLOCK_TEXT);
      block.language = rawText(value.language, 40).trim().toLowerCase() || "text";
      break;
    }
    case "divider":
      break;
    case "image": {
      const src = sanitizeImageSrc(value.src);
      if (!src) return undefined;
      block.src = src;
      block.alt = rawText(value.alt, 500);
      // Batch 2：宽度改成 1–100 的百分比（旧文档里的 px 宽度按同名字段收敛到 100%）。
      const rawWidth = value.width;
      if (typeof rawWidth === "number" && Number.isFinite(rawWidth) && rawWidth > 0) {
        block.width = Math.max(1, Math.min(100, Math.round(rawWidth)));
      }
      const caption = rawText(value.caption, MAX_IMAGE_CAPTION).trim();
      if (caption) block.caption = caption;
      const imageAlign = pickEnum<ImageAlign>(value.align, IMAGE_ALIGNS, "" as ImageAlign);
      if (imageAlign) block.align = imageAlign;
      else delete block.align;
      // Batch 4：裁剪 / 蒙版（未知 mask 丢弃；crop 全 0 也丢弃）。
      const crop = sanitizeImageCrop(value.crop);
      if (crop) block.crop = crop;
      const mask = pickEnum<ImageMask>(value.mask, IMAGE_MASKS, "" as ImageMask);
      if (mask) block.mask = mask;
      break;
    }
    case "equation": {
      const latex = sanitizeLatex(value.latex);
      if (!latex) {
        state.warnings.push("公式块缺少有效的 LaTeX 源码，已忽略");
        return undefined;
      }
      block.latex = latex;
      break;
    }
    case "table": {
      const rows = normalizeTableRows(value.rows);
      if (!rows || !rows.length) return undefined;
      const colCount = rows[0].length;
      block.rows = rows;
      block.header = value.header !== false;
      block.headerColumn = value.headerColumn === true;
      const colWidths = normalizeTableColWidths(value.colWidths, colCount);
      if (colWidths) block.colWidths = colWidths;
      const cellStyles = normalizeTableCellStyles(value.cellStyles, rows.length, colCount);
      if (cellStyles) block.cellStyles = cellStyles;
      if (Array.isArray(value.merges) && value.merges.length) {
        const normalized = normalizeTableMerges(value.merges, rows.length, rows[0].length);
        if (normalized.merges.length) block.merges = normalized.merges;
        if (normalized.dropped.length) {
          state.warnings.push(
            `表格有 ${normalized.dropped.length} 处合并区域无效（越界、重叠或格式错误），已忽略：${normalized.dropped.slice(0, 3).join("、")}`,
          );
        }
      }
      break;
    }
    case "file": {
      const url = sanitizeFileSrc(value.url ?? value.src);
      if (!url) return undefined;
      const name = sanitizeAttachmentName(value.name);
      block.url = url;
      block.name = name || "附件";
      block.mime = sanitizeMime(value.mime) ?? "application/octet-stream";
      block.size = intValue(value.size, 0, 0, MAX_FILE_SIZE);
      break;
    }
    case "embed": {
      const url = sanitizeEmbedUrl(value.url);
      if (!url) return undefined;
      block.url = url;
      block.kind = pickEnum<EmbedKind>(value.kind, EMBED_KINDS, "web");
      block.title = rawText(value.title, 300).trim();
      break;
    }
    case "toggle": {
      block.expanded = value.expanded !== false;
      block.spans = normalizeSpans(spans);
      if (depth >= MAX_DEPTH) {
        state.truncatedDepth = true;
      } else if (columnDepth !== undefined && columnDepth >= MAX_COLUMN_DEPTH) {
        state.truncatedColumnDepth = true;
      } else {
        const children: DocBlock[] = [];
        for (const child of Array.isArray(value.children) ? value.children : []) {
          const normalized = normalizeBlock(
            child,
            depth + 1,
            state,
            columnDepth === undefined ? undefined : columnDepth + 1,
          );
          if (normalized) children.push(normalized);
        }
        if (children.length) block.children = children;
      }
      break;
    }
    case "todo":
      block.checked = value.checked === true;
      block.spans = normalizeSpans(spans);
      break;
    case "callout":
      block.emoji = rawText(value.emoji, 16).trim() || "💡";
      block.tone = pickEnum<CalloutTone>(value.tone, CALLOUT_TONES, "blue");
      block.spans = normalizeSpans(spans);
      break;
    case "bookmark": {
      const url = sanitizeLink(value.url);
      if (!url) return undefined;
      block.url = url;
      block.title = rawText(value.title, 500);
      block.description = rawText(value.description, 1_000);
      break;
    }
    case "columns": {
      // 分栏块不允许嵌套：栏内再出现 columns 时把内层内容降级为一段正文，文字不丢。
      if (columnDepth !== undefined) {
        state.warnings.push("分栏块不能嵌套在内层分栏里，内层分栏已降级为正文");
        const text = rawBlockText({ columns: value.columns }).trim().slice(0, MAX_BLOCK_TEXT);
        block.type = "paragraph";
        block.spans = normalizeSpans(text ? [{ text }] : []);
        break;
      }
      const rawColumns = Array.isArray(value.columns) ? value.columns : [];
      if (!rawColumns.length) {
        // 没有栏内容的分栏块没有意义，直接丢弃（调用方会收到 warning）。
        state.warnings.push("分栏块缺少栏内容，已忽略");
        return undefined;
      }
      // 分栏子块会增加一层嵌套：位于最大深度的分栏块无法容纳子块，直接丢弃并提示。
      if (depth >= MAX_DEPTH) {
        state.truncatedDepth = true;
        return undefined;
      }
      if (rawColumns.length > MAX_COLUMNS) {
        state.warnings.push(`分栏最多 ${MAX_COLUMNS} 栏，多余的栏已忽略`);
      }
      const columns: DocBlock[][] = [];
      for (const rawColumn of rawColumns.slice(0, MAX_COLUMNS)) {
        const columnBlocks: DocBlock[] = [];
        for (const child of Array.isArray(rawColumn) ? rawColumn : []) {
          const normalized = normalizeBlock(child, depth + 1, state, 1);
          if (normalized) columnBlocks.push(normalized);
        }
        if (!columnBlocks.length) {
          // 空栏补一个空段落：编辑器/导出永远能拿到可编辑的块。
          if (state.count < MAX_BLOCKS) {
            state.count += 1;
            columnBlocks.push(emptyParagraphBlock());
          } else {
            state.truncatedBlocks = true;
          }
        }
        columns.push(columnBlocks);
      }
      while (columns.length < MIN_COLUMNS) {
        if (state.count >= MAX_BLOCKS) {
          state.truncatedBlocks = true;
          break;
        }
        state.count += 1;
        columns.push([emptyParagraphBlock()]);
      }
      if (!columns.length) return undefined;
      block.columns = columns;
      // 宽度比例：按最终栏数规范化（总和 100）；未提供时保持等宽（undefined）。
      const ratios = normalizeColumnRatios(value.widthRatios, columns.length);
      if (ratios) block.widthRatios = ratios;
      break;
    }
    case "quote_container": {
      // Batch 16：多段落引用容器。children 1–20 个，只允许段落 / 列表 / 待办 / 代码块；
      // 不允许嵌套容器（内层直接丢弃，文字已不在容器语义里）；空容器整体丢弃。
      const style = normalizeQuoteContainerStyle(value.style);
      if (style !== DEFAULT_QUOTE_CONTAINER_STYLE) block.style = style;
      if (value.expanded === false) block.expanded = false;
      if (depth >= MAX_DEPTH) {
        state.truncatedDepth = true;
        return undefined;
      }
      const rawChildren = Array.isArray(value.children) ? value.children : [];
      if (!rawChildren.length) {
        state.warnings.push("引用容器缺少子块，已忽略");
        return undefined;
      }
      if (rawChildren.length > MAX_QUOTE_CONTAINER_CHILDREN) {
        state.warnings.push(`引用容器最多 ${MAX_QUOTE_CONTAINER_CHILDREN} 个子块，多余的已忽略`);
      }
      const children: DocBlock[] = [];
      let nested = 0;
      let unsupported = 0;
      for (const rawChild of rawChildren.slice(0, MAX_QUOTE_CONTAINER_CHILDREN)) {
        const rawType =
          rawChild && typeof rawChild === "object" && !Array.isArray(rawChild)
            ? (rawChild as Record<string, unknown>).type
            : undefined;
        if (rawType === "quote_container") {
          nested += 1;
          continue;
        }
        if (!isQuoteContainerChildType(rawType)) {
          unsupported += 1;
          continue;
        }
        const normalized = normalizeBlock(
          rawChild,
          depth + 1,
          state,
          columnDepth === undefined ? undefined : columnDepth + 1,
        );
        if (normalized && isQuoteContainerChildType(normalized.type)) children.push(normalized);
        else unsupported += 1;
      }
      if (nested > 0) state.warnings.push(`引用容器不支持嵌套，${nested} 个内层引用容器已忽略`);
      if (unsupported > 0) {
        state.warnings.push(
          `引用容器只支持段落 / 列表 / 待办 / 代码块，${unsupported} 个其它类型子块已忽略`,
        );
      }
      if (!children.length) {
        state.warnings.push("引用容器缺少有效子块，已忽略");
        return undefined;
      }
      block.children = children;
      break;
    }
    case "table_of_contents":
      // 目录块没有自有内容：渲染与导出时从文档 heading 实时生成。
      // 未知字段（包括调用方误传的 spans/rows）在这里被丢弃，只保留 id/type。
      // Batch 10：保留目录显示设置（levels / hiddenHeadings / showPageNumbers / style），
      // 缺省值不写回（旧目录块保持零配置 = 现有行为）。
      Object.assign(
        block,
        tocFieldsFromConfig(
          tocConfigOf({
            levels: value.levels as number[] | undefined,
            hiddenHeadings: value.hiddenHeadings as string[] | undefined,
            showPageNumbers: value.showPageNumbers as boolean | undefined,
            style: value.style as TocStyle | undefined,
          }),
        ),
      );
      break;
    case "subpage_list":
      // 子页面列表块（Batch 3）同样没有自有内容：渲染/导出时从 page tree 实时生成，
      // 未知字段被丢弃，只保留 id/type（以及通用 align/indent）。
      // Batch 9：保留显示设置 showDepth（1/2）与 hideEmpty（旧文档缺省按 1 / false）。
      if (value.showDepth === 2) block.showDepth = 2;
      if (value.hideEmpty === true) block.hideEmpty = true;
      break;
    case "paragraph":
    case "quote":
    case "bulleted_list":
    case "numbered_list":
    default:
      block.spans = normalizeSpans(spans);
      break;
  }
  return block;
}

/**
 * 把任意输入规范成 `DocContent`。永不抛错：非法块被丢弃、超限内容被截断，
 * 并把真实情况记录在 `warnings` 里（工具层会转述给用户）。
 */
export function normalizeDocContent(raw: unknown): NormalizeResult {
  const container = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  const inputBlocks = Array.isArray(raw)
    ? raw
    : Array.isArray(container?.blocks)
      ? (container?.blocks as unknown[])
      : [];
  const state: NormalizeState = {
    count: 0,
    warnings: [],
    truncatedBlocks: false,
    truncatedDepth: false,
    truncatedColumnDepth: false,
  };
  const blocks: DocBlock[] = [];
  const seenIds = new Set<string>();
  for (const item of inputBlocks) {
    const block = normalizeBlock(item, 0, state);
    if (!block) continue;
    if (seenIds.has(block.id)) block.id = uid("blk");
    seenIds.add(block.id);
    blocks.push(block);
  }
  if (state.truncatedBlocks) state.warnings.push(`块数量超过上限 ${MAX_BLOCKS}，多余内容已忽略`);
  if (state.truncatedDepth) state.warnings.push(`块嵌套超过 ${MAX_DEPTH} 层，深层子块已忽略`);
  if (state.truncatedColumnDepth) {
    state.warnings.push(`分栏内块嵌套超过 ${MAX_COLUMN_DEPTH} 层，深层子块已忽略`);
  }
  if (inputBlocks.length > blocks.length && !state.truncatedBlocks) {
    const dropped = inputBlocks.length - blocks.length;
    if (dropped > 0) state.warnings.push(`${dropped} 个无效块已忽略（缺少必要字段，例如图片缺少地址）`);
  }
  const page = normalizePage(container?.page);
  const content: DocContent = { schema: DOC_SCHEMA_VERSION, blocks };
  if (page) content.page = page;
  const pageSetup = normalizePageSetup(container?.pageSetup);
  if (pageSetup) content.pageSetup = pageSetup;
  const parentId = sanitizeParentId(container?.parentId);
  if (parentId) content.parentId = parentId;
  const treeOrder = sanitizeTreeOrder(container?.treeOrder);
  if (treeOrder !== undefined) content.treeOrder = treeOrder;
  const meta = normalizeDocMeta(container?.meta);
  if (meta) content.meta = meta;
  return { content, warnings: state.warnings };
}

/** 宽松解析：数据库里的历史 JSON / 外部输入损坏时回退为空文档。 */
export function readDocContent(raw: string | null | undefined): DocContent {
  if (!raw) return emptyContent();
  try {
    return normalizeDocContent(JSON.parse(raw)).content;
  } catch {
    return emptyContent();
  }
}

// --------------------------------------------------------------- block helpers

export function walkBlocks(blocks: DocBlock[], visit: (block: DocBlock, depth: number) => void, depth = 0): void {
  for (const block of blocks) {
    visit(block, depth);
    if (block.children?.length) walkBlocks(block.children, visit, depth + 1);
    if (block.columns?.length) {
      for (const column of block.columns) walkBlocks(column, visit, depth + 1);
    }
  }
}

/** 大纲条目：标题块在文档中的位置、级别与纯文本。 */
export interface OutlineEntry {
  blockId: string;
  level: number;
  text: string;
  /** 标题所在的嵌套层级（折叠块内 > 0），仅用于展示缩进。 */
  depth: number;
}

/**
 * 从块树提取文档大纲（只取 heading，按阅读顺序，包含折叠块内的标题）。
 * 纯函数：编辑器右侧大纲面板与 Agent 工具共用同一套提取规则，保证「所见即所得」。
 */
export function extractOutline(input: DocContent | DocBlock[] | null | undefined): OutlineEntry[] {
  const blocks = Array.isArray(input) ? input : input?.blocks ?? [];
  const outline: OutlineEntry[] = [];
  walkBlocks(blocks, (block, depth) => {
    if (block.type !== "heading") return;
    const level = clampHeadingLevel(block.level);
    outline.push({
      blockId: block.id,
      level,
      text: textOf(block.spans).trim(),
      depth,
    });
  });
  return outline;
}

// ------------------------------------------------------------ table of contents

/** 目录条目：由 heading 生成；anchor 与 HTML 导出 / Markdown 导出的链接目标一致。 */
export interface TocEntry {
  blockId: string;
  level: number;
  text: string;
  /** 页面锚点（不含 `#`），同一文档内唯一。 */
  anchor: string;
  /** 标题所在的嵌套层级（折叠块内 > 0）。 */
  depth: number;
}

/**
 * 标题文本 → 锚点基础形式：小写，字母/数字/CJK 之外的分隔符折叠成 `-`；
 * 空标题退回 `section`。anchor 是纯文本 slug（不含引号），可安全写入 HTML id
 * 与 Markdown 链接，因此 HTML / Markdown 两种导出天然一致。
 */
export function headingAnchorBase(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return base || "section";
}

/**
 * 从 heading 生成目录数据（在线目录块 / Markdown / HTML / DOCX 导出共用）。
 *
 * - 与 `extractOutline` 同一遍历顺序，因此目录条目顺序与右侧大纲一致；
 * - 重复/空标题会得到唯一 anchor（`-2`、`-3`…），保证 HTML id 不重复；
 * - 最多 `MAX_TOC_ENTRIES` 条，超长文档不会把目录导出成几千行。
 */
export function extractToc(
  input: DocContent | DocBlock[] | null | undefined,
  max = MAX_TOC_ENTRIES,
): TocEntry[] {
  const limit = intValue(max, MAX_TOC_ENTRIES, 1, MAX_TOC_ENTRIES);
  const used = new Set<string>();
  const entries: TocEntry[] = [];
  for (const entry of extractOutline(input)) {
    if (entries.length >= limit) break;
    const base = headingAnchorBase(entry.text);
    let anchor = base;
    let suffix = 1;
    while (used.has(anchor)) {
      suffix += 1;
      anchor = `${base}-${suffix}`;
    }
    used.add(anchor);
    entries.push({
      blockId: entry.blockId,
      level: entry.level,
      text: entry.text,
      anchor,
      depth: entry.depth,
    });
  }
  return entries;
}

/** 目录条目的纯文本（blockToPlainText / 空目录提示用）。 */
export function tocEntryText(entry: TocEntry): string {
  return entry.text || "（空标题）";
}

// -------------------------------------------- table of contents settings (Batch 10)

/**
 * 规范化后的目录块设置（全部字段都有确定值）：
 * 供在线渲染 / Markdown / HTML / DOCX 导出共用，保证四端过滤规则一致。
 */
export interface TocConfig {
  levels: number[];
  hiddenHeadings: string[];
  showPageNumbers: boolean;
  style: TocStyle;
}

/** 目录块设置的来源（DocBlock 只读子集，便于测试传最小对象）。 */
export type TocConfigSource = Pick<DocBlock, "levels" | "hiddenHeadings" | "showPageNumbers" | "style">;

/** 层级规范化：只保留 1–6 的整数、去重、升序；空/非法输入回退缺省 [1,2,3]。 */
export function normalizeTocLevels(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_TOC_LEVELS];
  const selected = new Set<number>();
  for (const item of value) {
    const numeric = typeof item === "string" && item.trim() ? Number(item) : item;
    if (typeof numeric !== "number" || !Number.isInteger(numeric)) continue;
    if (numeric >= 1 && numeric <= MAX_HEADING_LEVEL) selected.add(numeric);
  }
  if (!selected.size) return [...DEFAULT_TOC_LEVELS];
  return TOC_LEVELS.filter((level) => selected.has(level));
}

/**
 * 隐藏标题规范化：只接受字符串；去控制字符、去首尾空白、截断到 200、去重、
 * 最多 30 条（按首次出现顺序保留）。非法/空输入返回空数组。
 */
export function normalizeTocHiddenHeadings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = rawText(item, MAX_TOC_HIDDEN_HEADING_TEXT)
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, MAX_TOC_HIDDEN_HEADING_TEXT);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= MAX_TOC_HIDDEN_HEADINGS) break;
  }
  return result;
}

/** 条目样式规范化：非法值回退缺省 bullet。 */
export function normalizeTocStyle(value: unknown): TocStyle {
  return pickEnum<TocStyle>(value, TOC_STYLES, DEFAULT_TOC_STYLE);
}

/**
 * 读取目录块设置（旧块缺省 = 显示 [1,2,3] 级标题、不隐藏、无页码、项目符号样式）。
 * 返回值总是新数组，调用方可以安全修改。
 */
export function tocConfigOf(source: TocConfigSource | null | undefined): TocConfig {
  return {
    levels: normalizeTocLevels(source?.levels),
    hiddenHeadings: normalizeTocHiddenHeadings(source?.hiddenHeadings),
    showPageNumbers: source?.showPageNumbers === true,
    style: normalizeTocStyle(source?.style),
  };
}

/** 两个层级列表是否等价（用于判断是否需要把缺省值写回块数据）。 */
function sameTocLevels(levels: readonly number[], expected: readonly number[]): boolean {
  if (levels.length !== expected.length) return false;
  return levels.every((level, index) => level === expected[index]);
}

/**
 * 渲染 / 导出用的目录过滤（纯函数）：按 levels 保留标题层级、按 hiddenHeadings
 * 隐藏指定标题文本。hiddenHeadings 按规范化后的完整标题文本精确匹配（标题文本在
 * extractToc 里已经 trim 过），不存在的隐藏项会被忽略。保持输入顺序不变。
 */
export function filterTocEntries(entries: readonly TocEntry[], config: TocConfig): TocEntry[] {
  const levels = new Set(config.levels);
  const hidden = new Set(config.hiddenHeadings);
  return entries.filter((entry) => levels.has(entry.level) && !hidden.has(entry.text.trim()));
}

/**
 * 目录块设置 → 需要写回块数据的字段（缺省值不写回，旧块保持零配置）。
 * 供 normalizeBlock 与前端 withTocSettings 共用同一套「缺省省略」规则。
 */
export function tocFieldsFromConfig(
  config: TocConfig,
): Pick<DocBlock, "levels" | "hiddenHeadings" | "showPageNumbers" | "style"> {
  const fields: Pick<DocBlock, "levels" | "hiddenHeadings" | "showPageNumbers" | "style"> = {};
  if (!sameTocLevels(config.levels, DEFAULT_TOC_LEVELS)) fields.levels = [...config.levels];
  if (config.hiddenHeadings.length) fields.hiddenHeadings = [...config.hiddenHeadings];
  if (config.showPageNumbers) fields.showPageNumbers = true;
  if (config.style !== DEFAULT_TOC_STYLE) fields.style = config.style;
  return fields;
}

// ----------------------------------------------------------- footnotes (Batch 5)

/** 编号后的脚注条目（按正文出现顺序，1 基）。 */
export interface DocFootnote {
  number: number;
  id: string;
  text: string;
}

/** 文档脚注编号表：`byId` 供行内上标/导出取号，`list` 供文末脚注区渲染。 */
export interface FootnoteNumbering {
  byId: Map<string, number>;
  list: DocFootnote[];
}

/**
 * 按阅读顺序收集脚注（纯函数，服务端与前端各一份同规则实现）：
 * 块内 spans 顺序 → 折叠块子块 → 分栏栏内块；同一 id 只编号一次（首次出现为准），
 * 最多 `MAX_FOOTNOTES` 条。脚注正文不进入纯文本 / 字数 / 搜索。
 */
export function collectFootnotes(content: DocContent | DocBlock[] | null | undefined): FootnoteNumbering {
  const blocks = Array.isArray(content) ? content : content?.blocks ?? [];
  const byId = new Map<string, number>();
  const list: DocFootnote[] = [];
  walkBlocks(blocks, (block) => {
    for (const span of block.spans ?? []) {
      const footnote = span.footnote;
      if (!footnote || byId.has(footnote.id) || list.length >= MAX_FOOTNOTES) continue;
      const number = list.length + 1;
      byId.set(footnote.id, number);
      list.push({ number, id: footnote.id, text: footnote.text });
    }
  });
  return { byId, list };
}

export interface BlockLocation {
  block: DocBlock;
  siblings: DocBlock[];
  index: number;
  parent: DocBlock | undefined;
  depth: number;
}

/** 在块树里定位一个块（DFS；折叠块子块与分栏块栏内块都会被遍历）。 */
export function findBlock(blocks: DocBlock[], id: string, parent?: DocBlock, depth = 0): BlockLocation | undefined {
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.id === id) return { block, siblings: blocks, index, parent, depth };
    if (block.children?.length) {
      const nested = findBlock(block.children, id, block, depth + 1);
      if (nested) return nested;
    }
    if (block.columns?.length) {
      for (const column of block.columns) {
        const nested = findBlock(column, id, block, depth + 1);
        if (nested) return nested;
      }
    }
  }
  return undefined;
}

export function removeBlock(blocks: DocBlock[], id: string): { removed: DocBlock; parent: DocBlock | undefined } | undefined {
  const location = findBlock(blocks, id);
  if (!location) return undefined;
  location.siblings.splice(location.index, 1);
  return { removed: location.block, parent: location.parent };
}

/** 深拷贝块树并给每个块生成新 id（用于复制块 / 复制文档）。 */
export function cloneBlockTree(block: DocBlock): DocBlock {
  const copy: DocBlock = { ...block, id: uid("blk") };
  if (block.spans) {
    copy.spans = block.spans.map((span) => ({
      ...span,
      ...(span.mention ? { mention: { ...span.mention } } : {}),
    }));
  }
  if (block.rows) copy.rows = block.rows.map((row) => [...row]);
  if (block.colWidths) copy.colWidths = [...block.colWidths];
  if (block.widthRatios) copy.widthRatios = [...block.widthRatios];
  if (block.crop) copy.crop = { ...block.crop };
  if (block.cellStyles) {
    copy.cellStyles = Object.fromEntries(Object.entries(block.cellStyles).map(([key, style]) => [key, { ...style }]));
  }
  if (block.merges) copy.merges = [...block.merges];
  // Batch 10：目录块的显隐配置是数组，复制块 / 复制文档必须深拷贝，避免共享引用。
  if (block.levels) copy.levels = [...block.levels];
  if (block.hiddenHeadings) copy.hiddenHeadings = [...block.hiddenHeadings];
  if (block.children) copy.children = block.children.map(cloneBlockTree);
  if (block.columns) copy.columns = block.columns.map((column) => column.map(cloneBlockTree));
  return copy;
}

export function blockCount(content: DocContent): number {
  let count = 0;
  walkBlocks(content.blocks, () => {
    count += 1;
  });
  return count;
}

/** 一个块渲染成纯文本（text_content 用；列表带项目符号，表格用 | 分隔）。 */
export function blockToPlainText(block: DocBlock, depth = 0): string {
  const prefix = "  ".repeat(Math.min(depth, 8));
  const text = textOf(block.spans);
  switch (block.type) {
    case "heading":
      return `${prefix}${"#".repeat(block.level ?? 1)} ${text}`;
    case "bulleted_list":
      return `${prefix}• ${text}`;
    case "numbered_list":
      return `${prefix}1. ${text}`;
    case "todo":
      return `${prefix}${block.checked ? "☑" : "☐"} ${text}`;
    case "quote":
      return `${prefix}> ${text}`;
    case "callout":
      return `${prefix}${block.emoji ?? "💡"} ${text}`;
    case "code":
      return `${prefix}${block.text ?? ""}`;
    case "equation":
      // 公式按 LaTeX 源码计入纯文本 / 搜索 / 字数统计。
      return `${prefix}${block.latex ?? ""}`;
    case "divider":
      return `${prefix}---`;
    case "image": {
      const caption = block.caption ? ` ${block.caption}` : "";
      return `${prefix}[图片] ${block.alt ?? ""}${caption}${block.src ? ` ${block.src}` : ""}`.trimEnd();
    }
    case "file":
      return `${prefix}[附件] ${block.name ?? block.url ?? ""}`.trim();
    case "embed":
      return `${prefix}[内嵌${block.kind === "video" ? "视频" : "网页"}] ${block.title || block.url || ""}`.trim();
    case "bookmark":
      return `${prefix}[书签] ${block.title ?? block.url ?? ""}`.trim();
    case "table_of_contents":
      // 目录是派生内容（由 heading 生成），不计入正文纯文本与字数，避免重复统计。
      return "";
    case "subpage_list":
      // 子页面列表同样是派生内容（由页面树实时生成），不计入正文统计。
      return "";
    case "table": {
      const lines = (block.rows ?? []).map((row) => `${prefix}${row.join(" | ")}`);
      return lines.join("\n");
    }
    case "toggle": {
      const childText = (block.children ?? []).map((child) => blockToPlainText(child, depth + 1)).join("\n");
      return [`${prefix}${text}`, childText].filter(Boolean).join("\n");
    }
    case "quote_container": {
      // 引用容器自身没有文本：按子块顺序输出（extractText 不再单独递归，避免重复统计）。
      return (block.children ?? [])
        .map((child) => blockToPlainText(child, depth + 1))
        .filter(Boolean)
        .join("\n");
    }
    case "columns": {
      // 分栏块本身没有文本：按栏顺序输出栏内块的纯文本（extractText 会逐块递归）。
      return (block.columns ?? [])
        .map((column) => column.map((child) => blockToPlainText(child, depth + 1)).filter(Boolean).join("\n"))
        .filter(Boolean)
        .join("\n");
    }
    default:
      return `${prefix}${text}`;
  }
}

/** 搜索 / 预览 / 字数统计用的纯文本。 */
export function extractText(content: DocContent, max = MAX_TEXT_CONTENT): string {
  const parts: string[] = [];
  let size = 0;
  const appendBlock = (block: DocBlock, depth: number): void => {
    if (size >= max) return;
    // toggle 的摘要在 blockToPlainText 里会带上子块，这里避免子块被统计两次。
    if (block.type === "toggle") {
      const summary = blockToPlainText({ ...block, children: [] }, depth);
      if (summary) {
        parts.push(summary);
        size += summary.length + 1;
      }
      for (const child of block.children ?? []) appendBlock(child, depth + 1);
      return;
    }
    // 分栏块同理：逐栏逐块递归，保证 text_content / 字数包含全部分栏文字且不重复。
    if (block.type === "columns") {
      for (const column of block.columns ?? []) {
        for (const child of column) appendBlock(child, depth + 1);
      }
      return;
    }
    const line = blockToPlainText(block, depth);
    if (!line) return;
    parts.push(line);
    size += line.length + 1;
  };
  for (const block of content.blocks) appendBlock(block, 0);
  return parts.join("\n").slice(0, max);
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

/**
 * 字数统计：中日韩字符按字计，拉丁文按单词计——和飞书的字数口径一致，
 * 中英混排不会把整段英文算成一个「字」。
 */
export function countWords(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK_RE)?.length ?? 0;
  const words = text.match(WORD_RE)?.length ?? 0;
  return cjk + words;
}

export interface DocStats {
  words: number;
  chars: number;
  blocks: number;
  readingMinutes: number;
}

export function docStats(content: DocContent, text = extractText(content)): DocStats {
  const words = countWords(text);
  return {
    words,
    chars: [...text.replace(/\s/g, "")].length,
    blocks: blockCount(content),
    // 中文阅读速度约 300 字/分钟，取整并至少 1 分钟（有内容时）。
    readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / 300)),
  };
}

/** 统一从标题生成文档的纯文本预览（列表行用）。 */
export function previewOf(text: string, fallback = ""): string {
  const line = text
    .split("\n")
    .map((item) => item.replace(/^[#>*•☐☑\-\d.\s]+/, "").trim())
    .find((item) => item.length > 0);
  return (line ?? fallback).slice(0, 120);
}

/** 给 SDK 用的「块 -> 纯文本」摘要（版本预览、差异等）。 */
export function summarizeContent(content: DocContent, max = 400): string {
  const text = extractText(content, max * 2).replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 新建块的最小工厂；路由/工具/导入都会用到。 */export function newBlock(type: BlockType, input: Partial<DocBlock> = {}): DocBlock {
  const block: DocBlock = { id: blockId(input.id), type };
  if (type === "heading") block.level = intValue(input.level, 1, 1, MAX_HEADING_LEVEL);
  if (type === "code") {
    block.text = rawText(input.text, MAX_BLOCK_TEXT);
    block.language = rawText(input.language, 40).trim().toLowerCase() || "text";
  }
  if (type === "todo") block.checked = input.checked === true;
  if (type === "callout") {
    block.emoji = rawText(input.emoji, 16).trim() || "💡";
    block.tone = pickEnum<CalloutTone>(input.tone, CALLOUT_TONES, "blue");
  }
  if (type === "toggle") block.expanded = input.expanded !== false;
  if (type === "image") {
    block.src = sanitizeImageSrc(input.src) ?? "";
    block.alt = rawText(input.alt, 500);
    if (typeof input.width === "number" && Number.isFinite(input.width) && input.width > 0) {
      block.width = Math.max(1, Math.min(100, Math.round(input.width)));
    }
    const caption = rawText(input.caption, MAX_IMAGE_CAPTION).trim();
    if (caption) block.caption = caption;
    const imageAlign = pickEnum<ImageAlign>(input.align, IMAGE_ALIGNS, "" as ImageAlign);
    if (imageAlign) block.align = imageAlign;
    const crop = sanitizeImageCrop(input.crop);
    if (crop) block.crop = crop;
    const mask = pickEnum<ImageMask>(input.mask, IMAGE_MASKS, "" as ImageMask);
    if (mask) block.mask = mask;
  }
  if (type === "equation") {
    block.latex = sanitizeLatex(input.latex) ?? DEFAULT_EQUATION_LATEX;
  }
  if (type === "table") {
    block.header = input.header !== false;
    block.headerColumn = input.headerColumn === true;
    block.rows = input.rows?.length ? input.rows : [["", ""], ["", ""]];
    if (input.colWidths?.length) block.colWidths = [...input.colWidths];
    if (input.cellStyles && Object.keys(input.cellStyles).length) {
      block.cellStyles = Object.fromEntries(Object.entries(input.cellStyles).map(([key, style]) => [key, { ...style }]));
    }
    if (input.merges?.length) block.merges = [...input.merges];
  }
  if (type === "file") {
    block.url = sanitizeFileSrc(input.url ?? input.src) ?? "";
    block.name = sanitizeAttachmentName(input.name) || "附件";
    block.mime = sanitizeMime(input.mime) ?? "application/octet-stream";
    block.size = intValue(input.size, 0, 0, MAX_FILE_SIZE);
  }
  if (type === "embed") {
    block.url = sanitizeEmbedUrl(input.url) ?? "";
    block.kind = pickEnum<EmbedKind>(input.kind, EMBED_KINDS, "web");
    block.title = rawText(input.title, 300).trim();
  }
  if (type === "bookmark") {
    block.url = sanitizeLink(input.url) ?? "";
    block.title = rawText(input.title, 500);
    block.description = rawText(input.description, 1_000);
  }
  if (type === "columns") {
    // 分栏默认 2 栏，每栏一个空段落；调用方传 columns 时按其栏数收敛到 2-5 栏。
    const requested = Array.isArray(input.columns) ? input.columns.length : MIN_COLUMNS;
    const columnCount = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, requested));
    block.columns = Array.from({ length: columnCount }, () => [emptyParagraphBlock()]);
    const ratios = normalizeColumnRatios(input.widthRatios, columnCount);
    if (ratios) block.widthRatios = ratios;
  }
  if (type === "quote_container") {
    // Batch 16：默认一个空段落子块（空容器会被规范化丢弃）；传入 children 时深拷贝后交给
    // 末尾的 normalizeDocContent 统一校验类型 / 数量。
    const requested = Array.isArray(input.children)
      ? input.children.slice(0, MAX_QUOTE_CONTAINER_CHILDREN)
      : [];
    block.children = requested.length ? requested.map((child) => cloneBlockTree(child)) : [emptyParagraphBlock()];
    const style = normalizeQuoteContainerStyle(input.style);
    if (style !== DEFAULT_QUOTE_CONTAINER_STYLE) block.style = style;
    if (input.expanded === false) block.expanded = false;
  } else if (type === "table_of_contents") {
    // 目录块不保存条目内容（渲染时实时生成），Batch 10 起保存显示设置；
    // 缺省值省略，保证「无配置 = 旧行为」。
    Object.assign(
      block,
      tocFieldsFromConfig(
        tocConfigOf({
          levels: input.levels,
          hiddenHeadings: input.hiddenHeadings,
          showPageNumbers: input.showPageNumbers,
          style: input.style,
        }),
      ),
    );
  } else if (type === "subpage_list") {
    // 子页面列表块不保存任何内容字段（渲染时按 parentId 实时生成）。
  } else if (
    type !== "code" &&
    type !== "divider" &&
    type !== "image" &&
    type !== "file" &&
    type !== "embed" &&
    type !== "table" &&
    type !== "bookmark" &&
    type !== "columns" &&
    type !== "equation"
  ) {
    block.spans = normalizeSpans(input.spans);
  }
  if (input.align && type !== "image") block.align = pickEnum<Align>(input.align, ALIGNS, "left");
  if (typeof input.indent === "number") block.indent = intValue(input.indent, 0, 0, 8);
  // quote_container 的子块已在上面按白名单深拷贝 + 规范化处理，这里不再用原始 children 覆盖。
  if (type !== "quote_container" && input.children?.length) block.children = input.children.map(cloneBlockTree);
  const normalized = normalizeDocContent({ blocks: [block] }).content.blocks[0];
  if (normalized) return normalized;
  // 兜底：输入全部非法时也返回结构合法的块（引用容器至少带一个空段落，避免空容器再次被丢弃）。
  const fallback: DocBlock = { id: blockId(input.id), type };
  if (type === "quote_container") fallback.children = [emptyParagraphBlock()];
  return fallback;
}

/** 深拷贝并规范化一批块（用于插入 / 追加），保证 id 唯一且字段合法。 */
export function prepareBlocks(raw: unknown): DocBlock[] {
  return normalizeDocContent({ blocks: Array.isArray(raw) ? raw : [] }).content.blocks;
}

/** 一个块树包含的块数量（含自身与分栏内全部子块）。 */
export function countBlockTree(block: DocBlock): number {
  let count = 1;
  for (const child of block.children ?? []) count += countBlockTree(child);
  for (const column of block.columns ?? []) {
    for (const child of column) count += countBlockTree(child);
  }
  return count;
}

export type InsertResult = { ok: true; parentId?: string; index: number } | { ok: false; error: string };

/**
 * 把一批块插入块树的指定位置：
 *   - `afterId`：插到该块后面（同级）；
 *   - `index`（无 afterId 时）：插入根级指定下标，缺省追加到末尾。
 */
export function insertBlockList(
  blocks: DocBlock[],
  inserts: DocBlock[],
  options: { afterId?: string; index?: number } = {},
): InsertResult {
  if (!inserts.length) return { ok: false, error: "要插入的块为空" };
  if (options.afterId) {
    const location = findBlock(blocks, options.afterId);
    if (!location) return { ok: false, error: `after 指定的块不存在：${options.afterId}` };
    // Batch 16：after 指向引用容器内子块时，插入结果会落进容器，需要满足容器子块约束。
    if (location.parent?.type === "quote_container") {
      if (!inserts.every((block) => isQuoteContainerChildType(block.type))) {
        return { ok: false, error: "引用容器只支持段落、列表、待办与代码块" };
      }
      if ((location.parent.children?.length ?? 0) + inserts.length > MAX_QUOTE_CONTAINER_CHILDREN) {
        return { ok: false, error: `引用容器最多 ${MAX_QUOTE_CONTAINER_CHILDREN} 个子块` };
      }
    }
    location.siblings.splice(location.index + 1, 0, ...inserts);
    return { ok: true, parentId: location.parent?.id, index: location.index + 1 };
  }
  const index = intValue(options.index, blocks.length, 0, blocks.length);
  blocks.splice(index, 0, ...inserts);
  return { ok: true, index };
}

export type MoveResult = { ok: true; parentId?: string; index: number } | { ok: false; error: string };

/**
 * 移动一个块：`parentId` 指定新父块（追加为最后一个子块），`afterId` 指定同级
 * 参照块；都给时 afterId 必须是 parentId 的子块。禁止把块移动到自己的子树里。
 *
 * 分栏块的每一栏没有独立 id，因此分栏块不能作为 `parentId`：要把块放进某一栏，
 * 用 `afterId` 指向该栏里已有的块即可（插入位置就是该栏内）。
 */
export function moveBlockInTree(
  blocks: DocBlock[],
  blockId: string,
  options: { afterId?: string; parentId?: string } = {},
): MoveResult {
  const location = findBlock(blocks, blockId);
  if (!location) return { ok: false, error: `块不存在：${blockId}` };
  if (options.parentId) {
    if (options.parentId === blockId) return { ok: false, error: "块不能移动到自身内部" };
    const parentLocation = findBlock(blocks, options.parentId);
    if (!parentLocation) return { ok: false, error: `目标父块不存在：${options.parentId}` };
    if (parentLocation.block.type === "columns") {
      return { ok: false, error: "分栏块不能作为父块；请用 after 指向该栏内的块来移动" };
    }
    if (findBlock([location.block], options.parentId)) {
      return { ok: false, error: "块不能移动到自己的子块里" };
    }
    // Batch 16：引用容器只接受段落 / 列表 / 待办 / 代码块，且最多 20 个子块。
    if (parentLocation.block.type === "quote_container") {
      if (!isQuoteContainerChildType(location.block.type)) {
        return { ok: false, error: "引用容器只支持段落、列表、待办与代码块" };
      }
      const alreadyInside = location.parent?.id === parentLocation.block.id;
      if (!alreadyInside && (parentLocation.block.children?.length ?? 0) >= MAX_QUOTE_CONTAINER_CHILDREN) {
        return { ok: false, error: `引用容器最多 ${MAX_QUOTE_CONTAINER_CHILDREN} 个子块` };
      }
    }
    if (options.afterId && !findBlock(parentLocation.block.children ?? [], options.afterId)) {
      return { ok: false, error: "after 指定的块不在目标父块下" };
    }
  } else if (options.afterId) {
    if (options.afterId === blockId) return { ok: false, error: "块不能移动到自身后面" };
    if (findBlock([location.block], options.afterId)) {
      return { ok: false, error: "块不能移动到自己的子块后面" };
    }
    // Batch 16：after 指向引用容器内子块时，移动结果会落进容器，需要满足容器子块约束。
    const afterLocation = findBlock(blocks, options.afterId);
    if (afterLocation?.parent?.type === "quote_container") {
      if (!isQuoteContainerChildType(location.block.type)) {
        return { ok: false, error: "引用容器只支持段落、列表、待办与代码块" };
      }
      const alreadyInside = location.parent?.id === afterLocation.parent.id;
      if (!alreadyInside && (afterLocation.parent.children?.length ?? 0) >= MAX_QUOTE_CONTAINER_CHILDREN) {
        return { ok: false, error: `引用容器最多 ${MAX_QUOTE_CONTAINER_CHILDREN} 个子块` };
      }
    }
  }
  location.siblings.splice(location.index, 1);
  if (options.parentId) {
    const parentLocation = findBlock(blocks, options.parentId);
    if (!parentLocation) {
      // 理论上不会发生（上面校验过），稳妥起见放回根级。
      blocks.push(location.block);
      return { ok: true, index: blocks.length - 1 };
    }
    const children = parentLocation.block.children ?? (parentLocation.block.children = []);
    const insertAt = options.afterId
      ? (() => {
          const afterLocation = findBlock(children, options.afterId);
          return afterLocation ? afterLocation.index + 1 : children.length;
        })()
      : children.length;
    children.splice(insertAt, 0, location.block);
    return { ok: true, parentId: parentLocation.block.id, index: insertAt };
  }
  if (options.afterId) {
    const afterLocation = findBlock(blocks, options.afterId);
    if (!afterLocation) {
      blocks.push(location.block);
      return { ok: true, index: blocks.length - 1 };
    }
    afterLocation.siblings.splice(afterLocation.index + 1, 0, location.block);
    return { ok: true, parentId: afterLocation.parent?.id, index: afterLocation.index + 1 };
  }
  blocks.push(location.block);
  return { ok: true, index: blocks.length - 1 };
}

/** 原地替换一个块，保留 id（PATCH block 用）。 */
export function replaceBlockInTree(blocks: DocBlock[], blockId: string, next: DocBlock): boolean {
  const location = findBlock(blocks, blockId);
  if (!location) return false;
  next.id = blockId;
  location.siblings[location.index] = next;
  return true;
}

