/**
 * 在线文档导出：Markdown / HTML / DOCX。
 *
 * 导出文件会写一份到 `<user>/files/office-exports/`（只在该目录内，绝不把
 * 绝对路径回给客户端），同时把字节直接作为下载响应返回。HTML 与 DOCX 都
 * 对文本做转义、对颜色/链接做白名单收敛，导出内容不会反向引入脚本。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  PageNumber,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import katex from "katex";
import type { Store } from "../../store.js";
import { safeFileName } from "../util.js";
import { codeHighlightCss, highlightToHtmlInline } from "./highlight.js";
import type {
  DocBlock,
  DocContent,
  DocPageMargin,
  DocPageSize,
  DocPage,
  FootnoteNumbering,
  InlineSpan,
  Mention,
  TocEntry,
} from "./model.js";
import {
  MAX_HEADING_LEVEL,
  clampHeadingLevel,
  collectFootnotes,
  effectivePageSetup,
  extractToc,
  filterTocEntries,
  hasImageCrop,
  hasPageSetupContent,
  imageCropLabel,
  imageMaskLabel,
  normalizeDocContent,
  quoteContainerStyleOf,
  reminderLabel,
  replacePageVars,
  resolveDocPage,
  tableMergeGrid,
  tocConfigOf,
  tocEntryText,
  type TocConfig,
} from "./model.js";
import { blocksToMarkdown } from "./markdown.js";
import { renderMermaidSvg } from "./mermaid-svg.js";
import { UPLOAD_URL_PREFIX, readUploadedImageDataUrl, uploadNameFromUrl } from "./uploads.js";

const nodeRequire = createRequire(import.meta.url);

/** KaTeX 版本（测试 / 文档与导出 HTML 的 `data-katex-version` 都用它）。 */
export const KATEX_VERSION: string = typeof katex.version === "string" ? katex.version : "";

let katexCssCache: string | undefined;

/**
 * KaTeX 官方样式表（内联进导出的 HTML）：`<style>` 让单文件离线也能看到公式
 * 排版；CSS 里的 `url(fonts/...)` 字体不会随导出文件一起带走，缺失时浏览器
 * 回退到系统衬线字体（公式结构与上下标仍然可见）。读不到 KaTeX 包时返回空串，
 * 导出仍会包含 KaTeX 生成的 HTML（只是没有排版样式）。
 */
export function katexCss(): string {
  if (katexCssCache !== undefined) return katexCssCache;
  try {
    const cssPath = nodeRequire.resolve("katex/dist/katex.min.css");
    katexCssCache = fs.readFileSync(cssPath, "utf8");
  } catch {
    katexCssCache = "";
  }
  return katexCssCache;
}

/**
 * LaTeX → KaTeX HTML。`throwOnError: false` 让非法公式渲染为红色错误提示而不是
 * 让导出 / HTTP 500；`trust: false` 禁止 `\href`/`\includegraphics` 等注入面。
 */
export function renderEquationHtml(latex: string, displayMode = false): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      errorColor: "#d93026",
      trust: false,
      strict: "ignore",
      output: "html",
    });
  } catch {
    return `<code class="equation-fallback">${escapeHtml(latex)}</code>`;
  }
}

/** 导出是否真的需要内联 KaTeX 样式（没有公式的文档不膨胀 HTML）。 */
function contentHasEquation(content: DocContent): boolean {
  let found = false;
  const visitSpans = (spans: InlineSpan[] | undefined): void => {
    for (const span of spans ?? []) if (span.equation) found = true;
  };
  const visit = (blocks: DocBlock[]): void => {
    for (const block of blocks) {
      if (found) return;
      if (block.type === "equation") found = true;
      visitSpans(block.spans);
      if (block.children?.length) visit(block.children);
      if (block.columns?.length) for (const column of block.columns) visit(column);
    }
  };
  visit(content.blocks);
  return found;
}

/** 图片对齐（Batch 2）：默认居中。 */
function imageAlignOf(block: DocBlock): "left" | "center" | "right" {
  return block.align === "left" || block.align === "right" ? block.align : "center";
}

/** 图片宽度百分比（Batch 2）：1–100，缺省 100。 */
function imageWidthPercent(block: DocBlock): number {
  const width = Number(block.width);
  if (!Number.isFinite(width)) return 100;
  return Math.max(1, Math.min(100, Math.round(width)));
}

/**
 * 图片裁剪 / 蒙版的 HTML 框架样式（Batch 4）。
 *
 * 不读取图片内在尺寸（远程图片也拿不到），因此用「百分比」近似：
 *   - 左右裁剪：内层按 `100/(100-左右合计)` 放大，再用负 margin-left 偏移，
 *     容器 `overflow:hidden` 裁掉多余部分，左右两侧精确生效；
 *   - 上下裁剪：内层图片用 `clip-path: inset(上% 0 下%)` 裁剪；
 *   - 蒙版：容器 `clip-path`（圆角 `inset(0 round 14px)` / 圆形 `circle(50%)`）。
 *
 * 未设置裁剪且蒙版为矩形时返回 undefined（保持 Batch 2 的普通图片输出）。
 */
export interface ImageCropFrame {
  frameStyle: string;
  innerStyle: string;
  imgStyle: string;
}

function cropPercent(value: number): string {
  return String(Math.round(value * 100) / 100);
}

export function imageCropFrameStyle(block: DocBlock): ImageCropFrame | undefined {
  const crop = hasImageCrop(block.crop) ? block.crop! : undefined;
  const mask = block.mask && block.mask !== "rect" ? block.mask : undefined;
  if (!crop && !mask) return undefined;
  const width = imageWidthPercent(block);
  const frameParts = [
    `width:${width}%`,
    "max-width:100%",
    "display:inline-block",
    "overflow:hidden",
    "vertical-align:bottom",
    "line-height:0",
  ];
  if (mask === "rounded") frameParts.push("clip-path:inset(0 round 14px)");
  else if (mask === "circle") frameParts.push("clip-path:circle(50%)");
  let innerStyle: string;
  let imgStyle: string;
  if (crop) {
    const horizontal = 100 - crop.left - crop.right;
    const innerWidth = (100 / Math.max(1, horizontal)) * 100;
    const offset = (crop.left / Math.max(1, horizontal)) * 100;
    innerStyle = `width:${cropPercent(innerWidth)}%;margin-left:-${cropPercent(offset)}%`;
    imgStyle = `display:block;width:100%;max-width:none;clip-path:inset(${crop.top}% 0 ${crop.bottom}% 0)`;
  } else {
    innerStyle = "width:100%";
    imgStyle = "display:block;width:100%;max-width:none";
  }
  return { frameStyle: frameParts.join(";"), innerStyle, imgStyle };
}

/** 行内提及显示文本。 */
export function mentionText(mention: Mention): string {
  return mention.kind === "doc" ? `@${mention.title}` : `@${mention.name}`;
}

/** HTML/DOCX 导出需要的用户文件访问能力（本地图片内联/降级用）。 */
type ExportAssets = Pick<Store, "defaultFilesDir">;

/**
 * 纸张尺寸（mm）与页边距（mm）。DOCX 导出换算为 twips（1 inch = 1440 twips），
 * HTML 导出换算为 CSS px（96 dpi）；前端 `page.ts` 使用同一套数值，保证
 * 「编辑器画布宽度 = 打印纸张内容宽度 = DOCX section 宽度」。
 */
export const PAGE_SIZE_MM: Record<DocPageSize, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  A3: { width: 297, height: 420 },
  Letter: { width: 215.9, height: 279.4 },
};

export const PAGE_MARGIN_MM: Record<DocPageMargin, number> = {
  narrow: 12.7,
  normal: 25.4,
  wide: 38.1,
};

const MM_PER_INCH = 25.4;
const TWIPS_PER_INCH = 1440;

/** 页面内容宽度（mm）：纵向用纸张宽，横向用纸张高。 */
export function pageContentWidthMm(page: DocPage): number {
  const paper = PAGE_SIZE_MM[page.size];
  const base = page.orientation === "landscape" ? paper.height : paper.width;
  return Math.max(40, base - PAGE_MARGIN_MM[page.margin] * 2);
}

export function mmToTwips(mm: number): number {
  return Math.round((mm * TWIPS_PER_INCH) / MM_PER_INCH);
}

/** DOCX section 的纸张尺寸：始终传「纵向的宽高 + 方向」，由 docx 自动交换横排的 w/h。 */
export function docxPageSize(page: DocPage): { width: number; height: number } {
  const paper = PAGE_SIZE_MM[page.size];
  return { width: mmToTwips(paper.width), height: mmToTwips(paper.height) };
}

export function docxPageMargin(page: DocPage): number {
  return mmToTwips(PAGE_MARGIN_MM[page.margin]);
}

/** DOCX 导出只依赖这些行字段，避免把 service 拖进导出模块。 */
export interface DocRowLike {
  title: string;
  icon?: string | null;
  cover?: string | null;
  updatedAt?: string;
}

/**
 * blocks → markdown：先过一遍规范化，保证历史数据 / 外部输入不会让导出抛错。
 * `toc` 用于目录块过滤：docToMarkdown 会把正文标题整体降一级，但目录块的
 * levels 设置针对原文 1–4 级标题，因此要传入原始条目的层级。
 */
function blocksToMarkdownSafe(content: DocContent, toc?: TocEntry[]): string {
  return blocksToMarkdown(normalizeDocContent(content).content, toc ? { toc } : {});
}

export type ExportFormat = "md" | "html" | "docx";

export const EXPORT_DIR = "office-exports";

export const EXPORT_MIME: Record<ExportFormat, string> = {
  md: "text/markdown; charset=utf-8",
  html: "text/html; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const EXPORT_EXT: Record<ExportFormat, string> = {
  md: "md",
  html: "html",
  docx: "docx",
};

// ---------------------------------------------------------------- Markdown

/**
 * Markdown 导出不表达页面设置（页眉 / 页脚 / 页码是分页媒体概念）：
 * 导出工具与 HTTP 响应据此给中文提示，避免用户以为 Markdown 里丢了内容。
 */
export const MARKDOWN_PAGE_SETUP_NOTICE =
  "Markdown 导出不包含页眉 / 页脚 / 页码（页面设置在打印、HTML、DOCX 导出与编辑器打印时生效）";

/** 当前文档是否有 Markdown 无法表达的页面设置内容（有则导出时提示）。 */
export function pageSetupExportNotice(content: DocContent): string {
  return hasPageSetupContent(content) ? MARKDOWN_PAGE_SETUP_NOTICE : "";
}

/**
 * 导出 Markdown：标题作为一级标题（Batch 4：带图标 emoji 前缀 + 封面注释），正文标题整体降一级。
 * Batch 15：正文标题支持 H1–H6，降级后最高 H6（H6 保持 H6，避免出现非法的 7 个 `#`）。
 */
export function docToMarkdown(
  row: Pick<DocRowLike, "title" | "icon" | "cover">,
  content: DocContent,
): string {
  const shifted: DocContent = {
    schema: 1,
    blocks: content.blocks.map((block) =>
      block.type === "heading" ? { ...block, level: Math.min(MAX_HEADING_LEVEL, (block.level ?? 1) + 1) } : block,
    ),
  };
  // 目录块过滤按原文标题层级（标题在 Markdown 里整体降一级只是显示规则）。
  const originalToc = extractToc(normalizeDocContent(content).content);
  const body = blocksToMarkdownSafe(shifted, originalToc);
  const title = row.title.trim() || "未命名文档";
  // Batch 4：图标写成标题前缀（emoji），封面写成 Markdown 注释（不污染正文渲染）。
  const icon = row.icon?.trim();
  const heading = icon ? `# ${icon} ${title}` : `# ${title}`;
  const cover = row.cover?.trim();
  const coverComment = cover ? `<!-- 封面：${cover} -->\n` : "";
  return `${coverComment}${heading}\n\n${body}`.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

// -------------------------------------------------------------------- HTML

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function spanStyle(span: InlineSpan): string {
  const styles: string[] = [];
  if (span.color) styles.push(`color:${span.color}`);
  if (span.bg) styles.push(`background:${span.bg}`);
  if (span.fontSize) styles.push(`font-size:${span.fontSize}px`);
  return styles.join(";");
}

/** 附件大小的人类可读形式（用于 HTML / DOCX 导出的说明文字）。 */
export function formatFileSize(size: number | undefined): string {
  if (!size || !Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function spansToHtml(spans: InlineSpan[] | undefined, footnotes?: FootnoteNumbering): string {
  if (!spans?.length) return "";
  const parts: string[] = [];
  for (const span of spans) {
    // 行内公式：内联 KaTeX HTML（不依赖外部 CSS 也可读，样式表单独内联）。
    if (span.equation) {
      parts.push(
        `<span class="equation-inline" data-equation="${escapeHtml(span.equation)}">${renderEquationHtml(span.equation, false)}</span>`,
      );
      continue;
    }
    // 行内脚注（Batch 5）：上标编号链接 → 文末脚注列表；编号按正文出现顺序。
    if (span.footnote) {
      const number = footnotes?.byId.get(span.footnote.id) ?? 1;
      parts.push(
        `<sup class="footnote-ref" data-footnote-id="${escapeHtml(span.footnote.id)}"><a href="#fn-${number}" id="fnref-${number}">[${number}]</a></sup>`,
      );
      continue;
    }
    // 行内日期提醒（Batch 5）：胶囊；过期未完成标红、已完成置灰。
    if (span.reminder) {
      const classes = ["reminder"];
      if (reminderLabel(span.reminder).includes("已过期")) classes.push("overdue");
      if (span.reminder.done) classes.push("done");
      parts.push(
        `<span class="${classes.join(" ")}" data-reminder="1" data-reminder-at="${escapeHtml(span.reminder.at)}" data-reminder-done="${span.reminder.done ? "1" : "0"}">${escapeHtml(reminderLabel(span.reminder))}</span>`,
      );
      continue;
    }
    // 行内提及：@文档 输出链接胶囊（保留 mention:doc:<id> 标记），@用户 输出胶囊 span。
    if (span.mention) {
      const mention = span.mention;
      if (mention.kind === "doc") {
        parts.push(
          `<a class="mention mention-doc" href="mention:doc:${escapeHtml(mention.id)}" data-mention="doc" data-doc-id="${escapeHtml(mention.id)}" title="打开文档：${escapeHtml(mention.title)}">${escapeHtml(mentionText(mention))}</a>`,
        );
      } else {
        parts.push(
          `<span class="mention mention-user" data-mention="user" data-user="${escapeHtml(mention.name)}">${escapeHtml(mentionText(mention))}</span>`,
        );
      }
      continue;
    }
    const text = escapeHtml(span.text).replace(/\n/g, "<br>");
    let html = text;
    const style = spanStyle(span);
    if (span.bold) html = `<strong>${html}</strong>`;
    if (span.italic) html = `<em>${html}</em>`;
    if (span.underline) html = `<u>${html}</u>`;
    if (span.strike) html = `<s>${html}</s>`;
    if (span.highlight) html = `<mark>${html}</mark>`;
    if (span.code) html = `<code>${html}</code>`;
    if (style) html = `<span style="${style}">${html}</span>`;
    if (span.link) {
      html = `<a href="${escapeHtml(span.link)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
    }
    parts.push(html);
  }
  return parts.join("");
}

function alignStyle(block: DocBlock, indent: number): string {
  const styles: string[] = [];
  if (block.align) styles.push(`text-align:${block.align}`);
  if (indent > 0) styles.push(`margin-left:${indent * 22}px`);
  return styles.length ? ` style="${styles.join(";")}"` : "";
}

const CALLOUT_COLORS: Record<string, string> = {
  blue: "#e8f0ff",
  green: "#e7f6ec",
  yellow: "#fdf5e3",
  red: "#fdecec",
  purple: "#f2ecfd",
  gray: "#f2f4f6",
  cyan: "#e6f7fb",
  teal: "#e6f7f4",
  lime: "#f1f9e6",
  orange: "#fff1e6",
  pink: "#fdeaf3",
  indigo: "#eceefe",
  brown: "#f5eee8",
  slate: "#edf1f5",
};

/** HTML 导出上下文：heading id ↔ 目录 anchor 映射 + 目录条目 + 脚注编号 + 子页面树。 */
interface HtmlContext {
  anchors: Map<string, string>;
  toc: TocEntry[];
  /** Batch 5：脚注编号表（正文上标与文末脚注列表共用）。 */
  footnotes: FootnoteNumbering;
  /** Batch 9：当前文档的子页面树（subpage_list 块按 showDepth / hideEmpty 渲染）。 */
  subpages: ExportSubpageNode[];
}

/** HTML 导出需要的子页面节点（`DocSubpageNode` 的最小子集，避免导出层依赖数据库）。 */
export interface ExportSubpageNode {
  id?: string;
  title?: string;
  icon?: string;
  children?: ExportSubpageNode[];
}

/** `docToHtml` / `exportDoc` 的可选导出上下文（当前用于 subpage_list 块）。 */
export interface DocExportOptions {
  subpages?: ExportSubpageNode[];
  filename?:string;
  requestedCopy?:(bytes:Buffer)=>ReturnType<import("../requested-copy.js").SaveRequestedCopy>;
}

/** 子页面列表块（Batch 9）：按块上的 showDepth / hideEmpty 渲染一层或两层页面。 */
function subpagesToHtml(block: DocBlock, subpages: ExportSubpageNode[]): string {
  const list = subpages ?? [];
  if (!list.length) {
    // 没有子页面：hideEmpty=true 时不输出任何内容（空态隐藏设置）。
    if (block.hideEmpty === true) return "";
    return `<div class="subpages subpages-empty" data-subpages="1"><div class="subpages-title">子页面</div><p class="subpages-hint">暂无子页面。</p></div>`;
  }
  const depth = block.showDepth === 2 ? 2 : 1;
  const renderLevel = (items: ExportSubpageNode[], level: number): string => {
    const entries = items
      .map((item) => {
        const children = depth > 1 ? item.children ?? [] : [];
        const nested = children.length ? renderLevel(children, level + 1) : "";
        return `<li class="subpages-item"><span class="subpages-item-title">${escapeHtml(item.title || "未命名页面")}</span>${nested}</li>`;
      })
      .join("");
    return `<ul class="subpages-list subpages-level-${level}">${entries}</ul>`;
  };
  return `<div class="subpages" data-subpages="1" data-depth="${depth}"><div class="subpages-title">子页面</div>${renderLevel(list, 1)}</div>`;
}

/** 文末脚注区（HTML）：编号列表 + 回到正文标记；没有脚注时返回空串。 */
function footnotesToHtml(footnotes: FootnoteNumbering): string {
  if (!footnotes.list.length) return "";
  const items = footnotes.list
    .map(
      (footnote) =>
        `<li id="fn-${footnote.number}" value="${footnote.number}"><span class="footnote-text">${escapeHtml(footnote.text)}</span> <a class="footnote-back" href="#fnref-${footnote.number}" title="回到正文">↩</a></li>`,
    )
    .join("");
  return `<section class="doc-footnotes" aria-label="脚注"><h2 class="doc-footnotes-title">脚注</h2><ol class="doc-footnotes-list">${items}</ol></section>`;
}

/**
 * HTML 目录块（Batch 10）：按块上的目录设置过滤层级 / 隐藏标题，并渲染样式与页码。
 * - 缺省配置输出与旧版完全一致（`<nav class="toc" aria-label="本文目录">` + `<ol>`）；
 * - numbered → 有序列表（默认视觉）；bullet → 无序列表；plain → 无符号列表；
 * - showPageNumbers → 打印时用 CSS `target-counter()` 显示目标标题所在页码（Chrome /
 *   Paged.js 等支持分页媒体 target-counter 的渲染器；不支持的浏览器只是不显示页码）。
 */
function tocToHtml(block: DocBlock, toc: TocEntry[]): string {
  const config: TocConfig = tocConfigOf(block);
  const entries = filterTocEntries(toc, config);
  const title = `<div class="toc-title">本文目录</div>`;
  // 缺省输出保持旧标记（旧文档 / 既有测试兼容），非缺省样式才加 data-style。
  const styleAttr = config.style === "bullet" ? "" : ` data-style="${config.style}"`;
  const levelAttr =
    config.levels.join(",") === "1,2,3" ? "" : ` data-levels="${config.levels.join(",")}"`;
  const pageAttr = config.showPageNumbers ? ` data-page-numbers="1"` : "";
  const navOpen = `<nav class="toc" aria-label="本文目录"${styleAttr}${levelAttr}${pageAttr}>`;
  if (!entries.length) {
    const emptyText = toc.length
      ? "当前目录设置下没有可显示的标题，调整层级或隐藏项后会自动更新。"
      : "还没有标题，添加标题后自动生成目录。";
    return `${navOpen}${title}<p class="toc-empty">${emptyText}</p></nav>`;
  }
  // 目录层级按最浅显示标题归一（正文标题在 HTML 里整体降一级，目录仍从 1 级开始缩进）。
  const baseLevel = Math.min(...entries.map((entry) => entry.level));
  const items = entries
    .map((entry) => {
      const level = Math.min(MAX_HEADING_LEVEL, Math.max(1, entry.level - baseLevel + 1));
      return `<li class="toc-level-${level}"><a href="#${escapeHtml(entry.anchor)}">${escapeHtml(tocEntryText(entry))}</a></li>`;
    })
    .join("");
  if (config.style === "bullet") {
    return `${navOpen}${title}<ul class="toc-list">${items}</ul></nav>`;
  }
  return `${navOpen}${title}<ol class="toc-list">${items}</ol></nav>`;
}

/**
 * 图片 HTML（Batch 2 / Batch 4）：普通图片保持 Batch 2 的输出；有裁剪 / 蒙版时
 * 用「容器 + overflow/clip-path + 内层百分比放大偏移」结构保留裁剪与蒙版。
 */
function imageHtml(
  src: string,
  alt: string,
  figureStyle: string,
  widthStyle: string,
  captionHtml: string,
  block: DocBlock,
): string {
  const frame = imageCropFrameStyle(block);
  if (!frame) {
    return `<figure style="${figureStyle}"><img src="${src}" alt="${alt}"${widthStyle} loading="lazy">${captionHtml}</figure>`;
  }
  const img = `<img src="${src}" alt="${alt}" loading="lazy" style="${frame.imgStyle}">`;
  return `<figure class="image-cropped" style="${figureStyle}"><div class="img-crop" style="${frame.frameStyle}"><div class="img-crop-inner" style="${frame.innerStyle}">${img}</div></div>${captionHtml}</figure>`;
}

function blockToHtml(
  block: DocBlock,
  depth: number,
  listState: { ordered: number[] },
  assets: ExportAssets | undefined,
  context: HtmlContext,
): string {
  const indent = block.indent ?? 0;
  const style = alignStyle(block, indent);
  switch (block.type) {
    case "heading": {
      // Batch 15：H1–H6；文档标题本身是 h1，因此正文标题整体降一级并收敛到 h6。
      const level = Math.min(MAX_HEADING_LEVEL, clampHeadingLevel(block.level) + 1);
      const anchor = context.anchors.get(block.id);
      const idAttr = anchor ? ` id="${escapeHtml(anchor)}"` : "";
      return `<h${level}${idAttr}${style}>${spansToHtml(block.spans, context.footnotes)}</h${level}>`;
    }
    case "bulleted_list":
      return `<div class="list-item"${style}><span class="list-mark">•</span><span>${spansToHtml(block.spans, context.footnotes)}</span></div>`;
    case "numbered_list": {
      listState.ordered[indent] = (listState.ordered[indent] ?? 0) + 1;
      for (let index = indent + 1; index < listState.ordered.length; index += 1) listState.ordered[index] = 0;
      return `<div class="list-item"${style}><span class="list-mark">${listState.ordered[indent]}.</span><span>${spansToHtml(block.spans, context.footnotes)}</span></div>`;
    }
    case "todo":
      return `<div class="todo-item${block.checked ? " checked" : ""}"${style}><span class="todo-box" aria-hidden="true">${block.checked ? "☑" : "☐"}</span><span>${spansToHtml(block.spans, context.footnotes)}</span></div>`;
    case "quote":
      return `<blockquote${style}>${spansToHtml(block.spans, context.footnotes).replace(/\n/g, "<br>")}</blockquote>`;
    case "callout":
      return `<div class="callout" style="background:${CALLOUT_COLORS[block.tone ?? "blue"] ?? CALLOUT_COLORS.blue}"${indent > 0 ? ` data-indent="${indent}"` : ""}><span class="callout-emoji">${escapeHtml(block.emoji ?? "💡")}</span><div>${spansToHtml(block.spans, context.footnotes)}</div></div>`;
    case "code": {
      if ((block.language ?? "").trim().toLowerCase() === "mermaid") {
        const rendered = renderMermaidSvg(block.text ?? "");
        return `<figure class="mermaid-diagram" data-language="mermaid">${rendered.svg}</figure>`;
      }
      return `<pre class="code" data-language="${escapeHtml(block.language ?? "text")}"><code>${highlightToHtmlInline(block.text ?? "", block.language)}</code></pre>`;
    }
    case "divider":
      return "<hr>";
    case "equation":
      return `<div class="equation-block" data-equation="${escapeHtml(block.latex ?? "")}">${renderEquationHtml(block.latex ?? "", true)}</div>`;
    case "image": {
      const src = block.src ?? "";
      if (!src) return "";
      const alt = escapeHtml(block.alt ?? "");
      const align = imageAlignOf(block);
      const width = imageWidthPercent(block);
      const caption = block.caption ?? "";
      // Batch 2：宽度百分比 + 对齐 + 说明文字；说明优先于 alt 显示在 figcaption。
      const figureStyle = `text-align:${align}`;
      const widthStyle = ` style="width:${width}%;max-width:100%"`;
      const captionHtml = caption || alt ? `<figcaption>${escapeHtml(caption || alt)}</figcaption>` : "";
      // 本地上传图片：能读到文件就内联成 data URL（导出 HTML 单文件可离线看）；
      // 读不到时降级为链接 + 替代文本，绝不输出半截地址。
      if (src.startsWith(UPLOAD_URL_PREFIX)) {
        const local = assets ? readUploadedImageDataUrl(assets, src) : undefined;
        if (!local) {
          return `<figure style="${figureStyle}"><a href="${escapeHtml(src)}" target="_blank" rel="noopener noreferrer">${alt || "本地图片"}</a><figcaption>${alt || "图片"}（本地图片文件不可读，已降级为链接）</figcaption></figure>`;
        }
        return imageHtml(local.dataUrl, alt, figureStyle, widthStyle, captionHtml, block);
      }
      return imageHtml(escapeHtml(src), alt, figureStyle, widthStyle, captionHtml, block);
    }
    case "file": {
      const url = block.url ?? "";
      if (!url) return "";
      const name = block.name || "附件";
      const meta = [block.mime && block.mime !== "application/octet-stream" ? block.mime : "", formatFileSize(block.size)].filter(Boolean).join(" · ");
      return `<div class="file"><span class="file-icon" aria-hidden="true">📎</span><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(name)}</a>${meta ? `<span class="file-meta">${escapeHtml(meta)}</span>` : ""}</div>`;
    }
    case "embed": {
      const url = block.url ?? "";
      if (!url) return "";
      const kindLabel = block.kind === "video" ? "内嵌视频" : "内嵌网页";
      const title = block.title || kindLabel;
      return `<div class="embed" data-kind="${escapeHtml(block.kind ?? "web")}"><div class="embed-frame"><iframe src="${escapeHtml(url)}" title="${escapeHtml(title)}" loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation" allowfullscreen></iframe></div><p class="embed-caption">${escapeHtml(title)}</p></div>`;
    }
    case "table": {
      const rows = block.rows ?? [];
      if (!rows.length) return "";
      const header = block.header !== false;
      const headerColumn = block.headerColumn === true;
      const cols = Math.max(...rows.map((row) => row.length), 1);
      const grid = tableMergeGrid(rows.length, cols, block.merges);
      const widths = block.colWidths?.length === cols ? block.colWidths : undefined;
      const colgroup = widths
        ? `<colgroup>${widths.map((width) => `<col style="width:${Math.max(24, Math.min(800, width))}px">`).join("")}</colgroup>`
        : "";
      const cellStyleAttr = (rowIndex: number, colIndex: number): string => {
        const style = block.cellStyles?.[`${rowIndex + 1},${colIndex + 1}`];
        if (!style) return "";
        const parts: string[] = [];
        if (style.bg) parts.push(`background:${style.bg}`);
        if (style.color) parts.push(`color:${style.color}`);
        if (style.align) parts.push(`text-align:${style.align}`);
        return parts.length ? ` style="${parts.join(";")}"` : "";
      };
      const renderRow = (row: string[], rowIndex: number): string => {
        const cells: string[] = [];
        for (let col = 0; col < row.length; col += 1) {
          const info = grid[rowIndex]?.[col];
          if (info?.covered) continue;
          const isHeaderCell = (header && rowIndex === 0) || (headerColumn && col === 0);
          const tag = isHeaderCell ? "th" : "td";
          const spanAttr = `${info && info.colSpan > 1 ? ` colspan="${info.colSpan}"` : ""}${
            info && info.rowSpan > 1 ? ` rowspan="${info.rowSpan}"` : ""
          }`;
          cells.push(`<${tag}${spanAttr}${cellStyleAttr(rowIndex, col)}>${escapeHtml(row[col])}</${tag}>`);
        }
        return `<tr>${cells.join("")}</tr>`;
      };
      const head = header ? rows[0] : undefined;
      const bodyStart = header ? 1 : 0;
      const tableStyle = [alignStyle(block, indent).replace(/^ style="|"$/g, ""), widths ? "table-layout:fixed" : ""]
        .filter(Boolean)
        .join(";");
      return `<table${tableStyle ? ` style="${tableStyle}"` : ""}>${colgroup}${head ? `<thead>${renderRow(head, 0)}</thead>` : ""}<tbody>${rows
        .slice(bodyStart)
        .map((row, offset) => renderRow(row, bodyStart + offset))
        .join("")}</tbody></table>`;
    }
    case "toggle": {
      const children = (block.children ?? [])
        .map((child) => blockToHtml(child, depth + 1, listState, assets, context))
        .join("\n");
      return `<details${block.expanded ? " open" : ""}${style}><summary>${spansToHtml(block.spans, context.footnotes)}</summary><div class="toggle-body">${children}</div></details>`;
    }
    case "quote_container": {
      // Batch 16：多段落引用容器 → `<blockquote class="quote-container style-…">` + 多个子块。
      const style = quoteContainerStyleOf(block);
      const children = (block.children ?? [])
        .map((child) => blockToHtml(child, depth + 1, listState, assets, context))
        .filter(Boolean)
        .join("\n");
      if (!children) return "";
      return `<blockquote class="quote-container style-${style}" data-style="${style}">${children}</blockquote>`;
    }
    case "columns": {
      // 分栏：用 flex 并排；栏内结构（列表/表格/代码/图片等）完整保留。
      // widthRatios 输出为每栏的 flex-grow（无比例时等宽 flex:1）。
      const columns = block.columns ?? [];
      if (!columns.length) return "";
      const ratios = block.widthRatios?.length === columns.length ? block.widthRatios : undefined;
      const cells = columns
        .map((column, columnIndex) => {
          const inner = column
            .map((child) => blockToHtml(child, depth + 1, listState, assets, context))
            .join("\n");
          const flex = ratios ? ` style="flex:${Math.max(1, ratios[columnIndex] ?? 1)} 1 0"` : "";
          return `<div class="column"${flex}>${inner}</div>`;
        })
        .join("");
      return `<div class="columns" data-columns="${columns.length}"${ratios ? ` data-ratios="${ratios.join(",")}"` : ""}>${cells}</div>`;
    }
    case "bookmark": {
      const url = block.url ?? "";
      return `<div class="bookmark"${style}><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
        block.title || url,
      )}</a>${block.description ? `<p>${escapeHtml(block.description)}</p>` : ""}</div>`;
    }
    case "table_of_contents":
      // 目录块按 heading 实时生成可点击锚点，并遵循块上的层级 / 隐藏 / 样式 / 页码设置。
      return tocToHtml(block, context.toc);
    case "subpage_list":
      // 子页面列表块（Batch 9）：按 showDepth（1/2 层）与 hideEmpty（空态隐藏）渲染。
      return subpagesToHtml(block, context.subpages);
    default:
      return `<p${style}>${spansToHtml(block.spans, context.footnotes)}</p>`;
  }
}

/**
 * 生成一份独立、可打印、自适应浅色/深色的 HTML 文档（本地图片在有 assets 时内联）。
 * 标题 id 与目录块链接共用 `extractToc` 的 anchor 规则。
 */
export function docToHtml(
  row: Pick<DocRowLike, "title" | "icon" | "cover" | "updatedAt">,
  content: DocContent,
  assets?: ExportAssets,
  options: DocExportOptions = {},
): string {
  const toc = extractToc(content);
  // Batch 5：脚注编号一次算好，正文上标与文末脚注区共用。
  const footnotes = collectFootnotes(content);
  const context: HtmlContext = {
    anchors: new Map(toc.map((entry) => [entry.blockId, entry.anchor])),
    toc,
    footnotes,
    subpages: options.subpages ?? [],
  };
  const footnoteHtml = footnotesToHtml(footnotes);
  const listState = { ordered: [] as number[] };
  const body = content.blocks
    .map((block) => {
      const html = blockToHtml(block, 0, listState, assets, context);
      if (block.type !== "numbered_list") {
        for (let index = 0; index < listState.ordered.length; index += 1) {
          if (index >= (block.indent ?? 0)) listState.ordered[index] = 0;
        }
      }
      return html;
    })
    .filter(Boolean)
    .join("\n");
  const title = escapeHtml(row.title || "未命名文档");
  const icon = row.icon ? `<span class="doc-icon">${escapeHtml(row.icon)}</span>` : "";
  // Batch 4：封面（渐变 / 纯色用 background；http(s) 图片用 <img> 保证按比例裁切；
  // 编辑器上传的本地封面在能读到文件时内联为 data URL，读不到时退回受保护读取地址）。
  const cover = row.cover?.trim();
  const localCover = cover && cover.startsWith(UPLOAD_URL_PREFIX) ? (assets ? readUploadedImageDataUrl(assets, cover) : undefined) : undefined;
  const coverSrc = localCover?.dataUrl ?? cover ?? "";
  const coverHtml = !cover
    ? ""
    : /^https?:\/\//i.test(cover) || localCover
      ? `<div class="doc-cover"><img src="${escapeHtml(coverSrc)}" alt="封面"></div>`
      : cover.startsWith(UPLOAD_URL_PREFIX)
        ? `<div class="doc-cover"><img src="${escapeHtml(cover)}" alt="封面"></div>`
        : `<div class="doc-cover" style="background:${escapeHtml(cover)}"></div>`;
  // 页面设置：画布内容宽度与打印 @page 与编辑器/ DOCX 保持一致。
  const page = resolveDocPage(content.page);
  const contentWidthPx = Math.round((pageContentWidthMm(page) * 96) / MM_PER_INCH);
  const marginMm = PAGE_MARGIN_MM[page.margin];
  // Batch 15：页眉 / 页脚 / 页码以 pageSetup 为准（旧文档回退 page.header/footer）；
  // {title} 在这里替换，{page} 由 @page 边距盒页码承接。
  const setup = effectivePageSetup(content);
  const headerText = setup.headerText ? replacePageVars(setup.headerText, { title: row.title }) : "";
  const footerText = setup.footerText ? replacePageVars(setup.footerText, { title: row.title }) : "";
  // 页码：显式关闭时不产页码边距盒；起始页用 @page:first 的 counter-reset 偏移。
  const pageNumberCss = setup.showPageNumbers
    ? `@page { @bottom-center {
    content: "第 " counter(page) " 页 / 共 " counter(pages) " 页";
    color: #646a73;
    font-size: 9pt;
  } }`
    : "";
  const startPageCss = setup.showPageNumbers && setup.startPage > 1
    ? `@page:first { counter-reset: page ${setup.startPage - 1}; }`
    : "";
  // 公式样式表只在文档真的有公式时内联，避免无公式的导出件变大。
  const mathCss = contentHasEquation(content) ? katexCss() : "";
  const bodyClasses = [headerText ? "has-header" : "", footerText ? "has-footer" : ""].filter(Boolean).join(" ");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
@page { size: ${page.size} ${page.orientation}; margin: ${marginMm}mm;
  ${pageNumberCss}
}
${startPageCss}
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #f7f8fa; color: #1f2329; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
main { max-width: ${contentWidthPx}px; margin: 0 auto; padding: 56px 32px 96px; background: #fff; min-height: 100vh; }
.doc-title { display: flex; align-items: center; gap: 10px; margin: 0 0 8px; font-size: 32px; line-height: 1.3; letter-spacing: -0.01em; }
.doc-icon { font-size: 30px; }
.doc-meta { margin: 0 0 36px; color: #8f959e; font-size: 12.5px; }
p { margin: 10px 0; line-height: 1.75; font-size: 15px; }
h2, h3, h4, h5, h6 { margin: 26px 0 10px; line-height: 1.35; }
h2 { font-size: 24px; } h3 { font-size: 20px; } h4 { font-size: 17px; } h5 { font-size: 15px; } h6 { font-size: 13.5px; }
.list-item, .todo-item { display: flex; gap: 8px; align-items: baseline; margin: 5px 0; line-height: 1.75; font-size: 15px; }
.list-mark { flex: 0 0 auto; min-width: 18px; color: #646a73; }
.todo-box { flex: 0 0 auto; color: #3370ff; }
.todo-item.checked { color: #8f959e; text-decoration: line-through; }
blockquote { margin: 12px 0; padding: 4px 16px; border-left: 3px solid #d0d3d6; color: #4e5560; }
/* 多段落引用容器（Batch 16）：左侧竖线 + 背景 + 多种语气配色，子块保持原块类型渲染。 */
.quote-container { margin: 14px 0; padding: 10px 16px; border-left: 3px solid #d0d3d6; border-radius: 0 8px 8px 0; background: #fafbfc; color: #1f2329; break-inside: avoid; }
.quote-container > *:first-child { margin-top: 0; }
.quote-container > *:last-child { margin-bottom: 0; }
.quote-container.style-note { border-left-color: #3370ff; background: #f2f6ff; }
.quote-container.style-warning { border-left-color: #d97706; background: #fff8ec; }
.quote-container.style-tip { border-left-color: #16a34a; background: #f1fbf4; }
.callout { display: flex; gap: 10px; margin: 14px 0; padding: 12px 16px; border-radius: 8px; }
.callout-emoji { flex: 0 0 auto; }
.equation-block { margin: 16px 0; text-align: center; overflow-x: auto; }
.equation-inline { display: inline; }
.equation-fallback { color: #d93026; font-family: "SFMono-Regular", Consolas, monospace; }
.mention { display: inline-block; padding: 0 6px; border-radius: 999px; background: #e8f0ff; color: #245bdb; text-decoration: none; font-size: 0.95em; line-height: 1.7; }
.mention-user { background: #eef1f5; color: #4e5560; }
.code { margin: 14px 0; padding: 14px 16px; border-radius: 8px; background: #f5f6f7; border: 1px solid #e4e7eb; overflow-x: auto; font-size: 13px; line-height: 1.6; font-family: "SFMono-Regular", Consolas, monospace; }
.mermaid-diagram { margin: 16px 0; padding: 16px; border-radius: 10px; background: #fafbfc; border: 1px solid #e4e7eb; text-align: center; overflow-x: auto; }
.mermaid-diagram svg { max-width: 100%; height: auto; }
code { font-family: "SFMono-Regular", Consolas, monospace; background: #f2f3f5; border-radius: 4px; padding: 1px 5px; font-size: 0.92em; }
pre code { background: none; padding: 0; }
${codeHighlightCss()}
.file { display: flex; align-items: center; gap: 10px; margin: 12px 0; padding: 10px 14px; border: 1px solid #e4e7eb; border-radius: 8px; background: #fafbfc; }
.file a { color: #3370ff; text-decoration: none; font-weight: 550; word-break: break-all; }
.file a:hover { text-decoration: underline; }
.file-meta { color: #8f959e; font-size: 12px; }
.embed { margin: 14px 0; }
.embed-frame { position: relative; width: 100%; aspect-ratio: 16 / 9; border-radius: 10px; overflow: hidden; border: 1px solid #e4e7eb; background: #000; }
.embed-frame iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
.embed-caption { margin: 6px 0 0; color: #8f959e; font-size: 12.5px; text-align: center; }
hr { margin: 22px 0; border: 0; border-top: 1px solid #e4e7eb; }
table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px; }
th, td { border: 1px solid #e4e7eb; padding: 8px 12px; text-align: left; vertical-align: top; }
th { background: #f5f6f7; font-weight: 600; }
img { max-width: 100%; border-radius: 8px; }
figure { margin: 16px 0; }
figure img { display: inline-block; vertical-align: bottom; }
figcaption { margin-top: 6px; color: #8f959e; font-size: 12.5px; text-align: center; }
.img-crop { line-height: 0; }
.img-crop-inner { display: block; }
.img-crop-inner img { border-radius: 0; }
.doc-cover { position: relative; height: 180px; margin: 0 0 20px; border-radius: 12px; background-size: cover; background-position: center; overflow: hidden; }
.doc-cover img { width: 100%; height: 100%; object-fit: cover; display: block; border-radius: 0; }
details { margin: 12px 0; padding: 8px 12px; border: 1px solid #e4e7eb; border-radius: 8px; }
summary { cursor: pointer; font-weight: 550; }
.toggle-body { padding-top: 6px; }
.columns { display: flex; align-items: flex-start; gap: 18px; margin: 16px 0; }
.columns > .column { flex: 1 1 0; min-width: 0; }
.columns > .column > *:first-child { margin-top: 0; }
.bookmark { margin: 14px 0; padding: 12px 16px; border: 1px solid #e4e7eb; border-radius: 8px; }
.bookmark a { color: #3370ff; text-decoration: none; font-weight: 550; }
.bookmark p { margin: 4px 0 0; color: #646a73; font-size: 13px; }
.toc { margin: 18px 0 24px; padding: 14px 18px; border: 1px solid #e4e7eb; border-radius: 10px; background: #fafbfc; break-inside: avoid; }
.toc-title { margin-bottom: 8px; color: #646a73; font-size: 12.5px; font-weight: 600; letter-spacing: 0.04em; }
.toc-list { margin: 0; padding-left: 20px; }
.toc-list li { margin: 3px 0; font-size: 14px; line-height: 1.6; }
.toc-list a { color: #3370ff; text-decoration: none; }
.toc-list a:hover { text-decoration: underline; }
.toc-list li.toc-level-2 { margin-left: 14px; }
.toc-list li.toc-level-3 { margin-left: 28px; font-size: 13.5px; }
.toc-list li.toc-level-4 { margin-left: 42px; font-size: 13px; }
.toc-list li.toc-level-5 { margin-left: 56px; font-size: 12.5px; }
.toc-list li.toc-level-6 { margin-left: 70px; font-size: 12.5px; }
.toc[data-style="numbered"] .toc-list, .toc[data-style="plain"] .toc-list { list-style: none; }
.toc[data-style="numbered"] .toc-list { counter-reset: toc-item; }
.toc[data-style="numbered"] .toc-list li { counter-increment: toc-item; }
.toc[data-style="numbered"] .toc-list li::before { content: counter(toc-item) ". "; color: #646a73; }
.toc[data-style="plain"] .toc-list li::before { content: none; }
.toc-empty { margin: 0; color: #8f959e; font-size: 13px; }
/* 子页面列表块（Batch 9）：按 showDepth 渲染 1 / 2 层，hideEmpty 时整块不输出。 */
.subpages { margin: 16px 0; padding: 12px 16px; border: 1px solid #e4e7eb; border-radius: 10px; background: #fafbfc; break-inside: avoid; }
.subpages-title { margin-bottom: 6px; color: #646a73; font-size: 12.5px; font-weight: 600; letter-spacing: 0.04em; }
.subpages-list { margin: 0; padding-left: 18px; }
.subpages-list .subpages-list { margin: 4px 0 4px 6px; padding-left: 12px; border-left: 1px dashed #d0d3d6; }
.subpages-item { margin: 3px 0; font-size: 14px; line-height: 1.6; }
.subpages-item-title { color: #1f2329; }
.subpages-level-2 { list-style: circle; }
.subpages-hint { margin: 0; color: #8f959e; font-size: 13px; }
h2[id], h3[id], h4[id], h5[id], h6[id] { scroll-margin-top: 16px; }
mark { background: #fff3b0; color: inherit; border-radius: 3px; padding: 0 2px; }
a { color: #3370ff; }
/* 脚注（Batch 5）：正文上标 + 文末编号列表。 */
.footnote-ref { font-size: 0.72em; line-height: 0; vertical-align: super; }
.footnote-ref a { color: #3370ff; text-decoration: none; }
.doc-footnotes { margin: 40px 0 8px; padding-top: 14px; border-top: 1px solid #e4e7eb; }
.doc-footnotes-title { margin: 0 0 8px; font-size: 15px; }
.doc-footnotes-list { margin: 0; padding-left: 24px; color: #4e5560; }
.doc-footnotes-list li { margin: 4px 0; font-size: 13.5px; line-height: 1.7; }
.footnote-back { color: #8f959e; text-decoration: none; font-size: 12px; }
/* 日期提醒（Batch 5）：胶囊；过期未完成标红、已完成置灰删除线。 */
.reminder { display: inline-block; padding: 0 8px; border-radius: 999px; background: #eef6ff; color: #245bdb; font-size: 0.92em; line-height: 1.7; border: 1px solid #cfe2ff; }
.reminder.overdue { background: #fdecec; color: #c0392b; border-color: #f5c2c0; }
.reminder.done { background: #f2f4f6; color: #8f959e; border-color: #e4e7eb; text-decoration: line-through; }
/* 页眉 / 页脚：屏幕上隐藏，打印时固定定位在每页顶部 / 底部重复出现。 */
.doc-page-header, .doc-page-footer { display: none; }
@media (prefers-color-scheme: dark) {
  body { background: #0b0d10; color: #eceff2; }
  main { background: #111418; }
  .doc-meta, figcaption, .todo-item.checked, .list-mark { color: #8b95a1; }
  blockquote { border-color: #2e353d; color: #a2abb5; }
  .quote-container { background: #171b20; border-color: #2e353d; color: #eceff2; }
  .quote-container.style-note { background: #141c2e; border-left-color: #4c7dff; }
  .quote-container.style-warning { background: #241d10; border-left-color: #e0a63a; }
  .quote-container.style-tip { background: #10231a; border-left-color: #34c37a; }
  .code { background: #171b20; border-color: #1e2328; }
  code { background: #1f242a; }
  hr, th, td, details, .bookmark { border-color: #1e2328; }
  th { background: #171b20; }
  .file { background: #171b20; border-color: #1e2328; }
  .file-meta { color: #8b95a1; }
  .embed-frame { border-color: #1e2328; }
  .callout { background: #1a1f26 !important; }
  .toc { background: #171b20; border-color: #1e2328; }
  .toc-title, .toc-empty { color: #8b95a1; }
  .toc-list a { color: #9db4c9; }
  .subpages { background: #171b20; border-color: #1e2328; }
  .subpages-title, .subpages-hint { color: #8b95a1; }
  .subpages-item-title { color: #eceff2; }
  .subpages-list .subpages-list { border-color: #1e2328; }
  mark { background: #5b4a00; }
  a, .bookmark a { color: #9db4c9; }
  .mention { background: #1d2a44; color: #9db4c9; }
  .mention-user { background: #22282f; color: #a2abb5; }
  .doc-footnotes { border-color: #1e2328; }
  .doc-footnotes-list { color: #a2abb5; }
  .reminder { background: #1d2a44; color: #9db4c9; border-color: #2e4a77; }
  .reminder.overdue { background: #3a1d1d; color: #f0a8a2; border-color: #5a2a28; }
  .reminder.done { background: #22282f; color: #8b95a1; border-color: #2e353d; }
}
@media print {
  body { background: #fff; }
  main { max-width: none; padding: 0; }
  body.has-header main { padding-top: 16mm; }
  body.has-footer main { padding-bottom: 16mm; }
  .doc-page-header {
    display: block;
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    padding: 0 0 2mm;
    border-bottom: 1px solid #e4e7eb;
    color: #646a73;
    font-size: 9pt;
    line-height: 1.4;
  }
  .doc-page-footer {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 2mm 0 0;
    border-top: 1px solid #e4e7eb;
    color: #646a73;
    font-size: 9pt;
    line-height: 1.4;
  }
  /* 目录页码（Batch 10）：分页媒体里用 target-counter 读取目标标题所在页码。 */
  .toc[data-page-numbers="1"] .toc-list a::after {
    content: " " target-counter(attr(href), page);
    color: #646a73;
    font-size: 12px;
    margin-left: 4px;
  }
}
</style>
${mathCss ? `<style>/* KaTeX ${KATEX_VERSION} */\n${mathCss}\n</style>` : ""}
</head>
<body class="${bodyClasses}" data-page-setup="${setup.headerText || setup.footerText ? "1" : "0"}" data-page-numbers="${setup.showPageNumbers ? "1" : "0"}" data-start-page="${setup.startPage}">
<main>
${coverHtml}
<header>
<h1 class="doc-title">${icon}${title}</h1>
<p class="doc-meta">Heron 在线文档 · 更新于 ${escapeHtml(row.updatedAt ?? "")}</p>
</header>
${body}
${footnoteHtml}
</main>
${headerText ? `<header class="doc-page-header">${escapeHtml(headerText)}</header>` : ""}
${footerText ? `<footer class="doc-page-footer">${escapeHtml(footerText)}</footer>` : ""}
</body>
</html>
`;
}

// -------------------------------------------------------------------- DOCX

function docxColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.slice(1).toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(text)) {
    const [r, g, b] = text.slice(1).split("");
    return `${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(text);
  if (rgb) {
    return rgb
      .slice(1, 4)
      .map((part) => Math.min(255, Number(part)).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  }
  return undefined;
}

/**
 * 行内 spans → DOCX runs。
 *
 * Batch 5：脚注降级为上标编号（正文）+ 文末编号列表（docToDocx 追加）；
 * 日期提醒降级为胶囊样式的纯文本（`⏰ 时间 · 文本`，过期/完成带中文标注）。
 */
function runsFromSpans(spans: InlineSpan[] | undefined, footnotes?: FootnoteNumbering): Array<TextRun | ExternalHyperlink> {
  const runs: Array<TextRun | ExternalHyperlink> = [];
  for (const span of spans ?? []) {
    // 行内公式：DOCX 降级为纯文本 LaTeX（Cambria Math 斜体近似公式观感）。
    if (span.equation) {
      runs.push(new TextRun({ text: span.equation, italics: true, font: "Cambria Math" }));
      continue;
    }
    // 行内脚注：上标编号（正文），正文脚注列表在文末统一输出。
    if (span.footnote) {
      const number = footnotes?.byId.get(span.footnote.id) ?? 1;
      runs.push(new TextRun({ text: String(number), superScript: true, color: "0563C1" }));
      continue;
    }
    // 行内日期提醒：纯文本胶囊降级。
    if (span.reminder) {
      const overdue = reminderLabel(span.reminder).includes("已过期");
      runs.push(
        new TextRun({
          text: reminderLabel(span.reminder),
          ...(span.reminder.done ? { color: "8F959E", strike: true } : overdue ? { color: "C0392B" } : { color: "245BDB" }),
        }),
      );
      continue;
    }
    // 行内提及：@文档 保留为链接（mention:doc:<id>），@用户 纯文本。
    if (span.mention) {
      const mention = span.mention;
      const label = mentionText(mention);
      if (mention.kind === "doc") {
        runs.push(
          new ExternalHyperlink({
            link: `mention:doc:${mention.id}`,
            children: [new TextRun({ text: label, color: "0563C1", underline: {} })],
          }),
        );
      } else {
        runs.push(new TextRun({ text: label, color: "4E5560" }));
      }
      continue;
    }
    if (!span.text) continue;
    const color = docxColor(span.color);
    const lines = span.text.split("\n");
    const textRuns = lines.map(
      (line, index) =>
        new TextRun({
          text: line,
          ...(index > 0 ? { break: 1 } : {}),
          ...(span.bold ? { bold: true } : {}),
          ...(span.italic ? { italics: true } : {}),
          ...(span.underline ? { underline: {} } : {}),
          ...(span.strike ? { strike: true } : {}),
          ...(span.highlight ? { highlight: "yellow" as const } : {}),
          ...(span.code
            ? { font: "Consolas", shading: { type: ShadingType.CLEAR, fill: "F2F2F2", color: "auto" } }
            : {}),
          ...(span.fontSize ? { size: Math.max(16, Math.round(span.fontSize * 1.5)) } : {}),
          ...(color ? { color } : {}),
        }),
    );
    if (span.link) {
      runs.push(new ExternalHyperlink({ link: span.link, children: textRuns }));
    } else {
      runs.push(...textRuns);
    }
  }
  return runs;
}

/** DOCX 标题样式：H1–H6（Batch 15 从 4 级扩到 6 级，Word 原生 Heading1–6）。 */
const DOCX_HEADING_LEVELS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

function headingFor(level: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  return DOCX_HEADING_LEVELS[clampHeadingLevel(level) - 1]!;
}

function alignmentOf(block: DocBlock): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  switch (block.align) {
    case "center":
      return AlignmentType.CENTER;
    case "right":
      return AlignmentType.RIGHT;
    case "justify":
      return AlignmentType.JUSTIFIED;
    case "left":
      return AlignmentType.LEFT;
    default:
      return undefined;
  }
}

/** 无边框表格：分栏导出用（Word 里表现为并排的两/三/四栏）。 */
const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: "auto" } as const;
const NO_TABLE_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
} as const;

/** 计算 DOCX 单元格底色（十六进制、无 `#`）。 */
function docxCellShading(block: DocBlock, rowIndex: number, colIndex: number): string | undefined {
  const style = block.cellStyles?.[`${rowIndex + 1},${colIndex + 1}`];
  return style?.bg ? docxColor(style.bg) : undefined;
}

/** 计算 DOCX 单元格文字颜色 / 对齐（与 HTML 导出一致）。 */
function docxCellText(block: DocBlock, rowIndex: number, colIndex: number): { color?: string; alignment?: (typeof AlignmentType)[keyof typeof AlignmentType] } {
  const style = block.cellStyles?.[`${rowIndex + 1},${colIndex + 1}`];
  return {
    ...(style?.color ? { color: docxColor(style.color) } : {}),
    ...(style?.align ? { alignment: alignmentFor(style.align) } : {}),
  };
}

function alignmentFor(align: DocBlock["align"]): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  switch (align) {
    case "center":
      return AlignmentType.CENTER;
    case "right":
      return AlignmentType.RIGHT;
    case "justify":
      return AlignmentType.JUSTIFIED;
    case "left":
      return AlignmentType.LEFT;
    default:
      return undefined;
  }
}

/** 像素 → twips（96dpi：1px = 15 twips），用于 DOCX 表格列宽。 */
function pxToTwips(px: number): number {
  return Math.max(1, Math.round(px * (TWIPS_PER_INCH / 96)));
}

function tableFromRows(
  rows: string[][],
  header: boolean,
  colWidths?: number[],
  merges?: string[],
  headerColumn = false,
  tableBlock?: DocBlock,
): Table {
  const colCount = Math.max(...rows.map((row) => row.length), 1);
  const grid = tableMergeGrid(rows.length, colCount, merges);
  const widths = colWidths?.length === colCount ? colWidths : undefined;
  const cellStyles = tableBlock;
  const docxRows = rows.map((row, rowIndex) => {
    const isHeaderRow = header && rowIndex === 0;
    const cells: TableCell[] = [];
    for (let cellIndex = 0; cellIndex < row.length; cellIndex += 1) {
      const info = grid[rowIndex]?.[cellIndex];
      if (info?.covered) continue;
      const isHeader = isHeaderRow || (headerColumn && cellIndex === 0);
      const textStyle = cellStyles ? docxCellText(cellStyles, rowIndex, cellIndex) : {};
      const bg = cellStyles ? docxCellShading(cellStyles, rowIndex, cellIndex) : undefined;
      cells.push(
        new TableCell({
          // 合并单元格：横向用 columnSpan（OOXML `<w:gridSpan>`），纵向用 rowSpan
          // （`<w:vMerge>` 的 restart 端）。被覆盖的单元格直接省略，Word 会按合并填充。
          ...(info && info.colSpan > 1 ? { columnSpan: info.colSpan } : {}),
          ...(info && info.rowSpan > 1 ? { rowSpan: info.rowSpan } : {}),
          ...(widths?.[cellIndex] ? { width: { size: pxToTwips(widths[cellIndex]), type: WidthType.DXA } } : {}),
          ...(bg
            ? { shading: { type: ShadingType.CLEAR, fill: bg, color: "auto" } }
            : isHeader
              ? { shading: { type: ShadingType.CLEAR, fill: "F2F4F6", color: "auto" } }
              : {}),
          children: [
            new Paragraph({
              ...(textStyle.alignment ? { alignment: textStyle.alignment } : {}),
              children: [
                new TextRun({
                  text: row[cellIndex],
                  bold: isHeader || isHeaderRow,
                  ...(textStyle.color ? { color: textStyle.color } : {}),
                }),
              ],
            }),
          ],
        }),
      );
    }
    return new TableRow({ tableHeader: isHeaderRow, children: cells });
  });
  return new Table({
    rows: docxRows,
    width: { size: 100, type: WidthType.PERCENTAGE },
    ...(widths ? { layout: TableLayoutType.FIXED } : {}),
  });
}

interface DocxContext {
  listState: { ordered: number[] };
  depth: number;
  toc: TocEntry[];
  /** Batch 5：脚注编号表（正文上标编号）。 */
  footnotes: FootnoteNumbering;
}

function blockToDocx(block: DocBlock, context: DocxContext): Array<Paragraph | Table> {
  const listState = context.listState;
  const indent = block.indent ?? 0;
  const baseIndent = context.depth * 360 + indent * 360;
  const alignment = alignmentOf(block);
  const base = {
    ...(alignment ? { alignment } : {}),
    ...(baseIndent > 0 ? { indent: { left: baseIndent } } : {}),
  };
  switch (block.type) {
    case "heading":
      return [
        new Paragraph({
          heading: headingFor(block.level ?? 1),
          ...base,
          children: runsFromSpans(block.spans, context.footnotes),
          spacing: { before: 240, after: 120 },
        }),
      ];
    case "bulleted_list":
      return [new Paragraph({ ...base, bullet: { level: Math.min(4, indent) }, children: runsFromSpans(block.spans, context.footnotes) })];
    case "numbered_list": {
      listState.ordered[indent] = (listState.ordered[indent] ?? 0) + 1;
      for (let index = indent + 1; index < listState.ordered.length; index += 1) listState.ordered[index] = 0;
      return [
        new Paragraph({
          ...base,
          children: [new TextRun({ text: `${listState.ordered[indent]}. ` }), ...runsFromSpans(block.spans, context.footnotes)],
        }),
      ];
    }
    case "todo":
      return [
        new Paragraph({
          ...base,
          children: [new TextRun({ text: block.checked ? "☑ " : "☐ " }), ...runsFromSpans(block.spans, context.footnotes)],
        }),
      ];
    case "quote":
      return [
        new Paragraph({
          ...base,
          indent: { left: baseIndent + 360 },
          border: { left: { style: BorderStyle.SINGLE, size: 12, color: "D0D5DD", space: 8 } },
          children: runsFromSpans(block.spans, context.footnotes),
        }),
      ];
    case "callout": {
      const CALLOUT_DOCX_FILLS: Record<string, string> = {
        blue: "E8F0FF",
        green: "E7F6EC",
        yellow: "FDF5E3",
        red: "FDECEC",
        purple: "F2ECFD",
        gray: "F2F4F6",
        cyan: "E6F7FB",
        teal: "E6F7F4",
        lime: "F1F9E6",
        orange: "FFF1E6",
        pink: "FDEAF3",
        indigo: "ECEEFE",
        brown: "F5EEE8",
        slate: "EDF1F5",
      };
      const fill = CALLOUT_DOCX_FILLS[block.tone ?? "blue"] ?? "E8F0FF";
      return [
        new Paragraph({
          ...base,
          shading: { type: ShadingType.CLEAR, fill, color: "auto" },
          children: [new TextRun({ text: `${block.emoji ?? "💡"} ` }), ...runsFromSpans(block.spans, context.footnotes)],
          spacing: { before: 120, after: 120 },
        }),
      ];
    }
    case "code":
      return [
        new Paragraph({
          ...base,
          shading: { type: ShadingType.CLEAR, fill: "F5F6F7", color: "auto" },
          children: [
            new TextRun({
              text: block.text ?? "",
              font: "Consolas",
              size: 18,
              ...(block.text?.includes("\n") ? {} : {}),
            }),
          ],
          spacing: { before: 120, after: 120 },
        }),
      ];
    case "divider":
      return [
        new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "D0D5DD" } },
          children: [],
        }),
      ];
    case "equation":
      // 公式块：DOCX 降级为居中的纯文本 LaTeX（不渲染公式，保留源码可读/可复制）。
      return [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: block.latex ?? "", italics: true, font: "Cambria Math" })],
          spacing: { before: 120, after: 120 },
        }),
      ];
    case "image": {
      const label = block.alt?.trim() || "图片";
      const align = imageAlignOf(block);
      const width = imageWidthPercent(block);
      const children: Array<TextRun | ExternalHyperlink> = [new TextRun({ text: "🖼 " })];
      if (block.src && /^https?:\/\//i.test(block.src)) {
        children.push(
          new ExternalHyperlink({
            link: block.src,
            children: [new TextRun({ text: label, underline: {}, color: "0563C1" })],
          }),
        );
      } else if (block.src && uploadNameFromUrl(block.src)) {
        // DOCX 不嵌入本地图片（不解析图片尺寸、不把用户文件写进导出包）：
        // 给出可读提示，HTML 导出会内联真实图片。远程图片仍是可点击链接。
        children.push(new TextRun({ text: `${label}（本地图片：${block.src}，在线打开文档可查看原图）` }));
      } else {
        children.push(new TextRun({ text: label }));
      }
      // Batch 2：DOCX 用段落对齐表达居中/左/右；宽度无法嵌入图片，写入可读提示。
      children.push(new TextRun({ text: `（宽度 ${width}%）`, color: "8F959E", size: 18 }));
      // Batch 4：裁剪 / 蒙版在 DOCX 里无法真实作用在图片上（不嵌入图片），
      // 保留宽度/对齐/说明并给出可读的裁剪降级说明。
      const cropNote = hasImageCrop(block.crop) ? `裁剪：${imageCropLabel(block.crop)}` : "";
      const maskNote = block.mask && block.mask !== "rect" ? `蒙版：${imageMaskLabel(block.mask)}` : "";
      const degradeNote = [cropNote, maskNote].filter(Boolean).join("；");
      if (degradeNote) {
        children.push(
          new TextRun({
            text: `（${degradeNote}；DOCX 不支持图片裁剪，已按原图导出）`,
            color: "8F959E",
            size: 18,
          }),
        );
      }
      const output: Array<Paragraph | Table> = [
        new Paragraph({
          ...base,
          alignment:
            align === "left" ? AlignmentType.LEFT : align === "right" ? AlignmentType.RIGHT : AlignmentType.CENTER,
          children,
          spacing: { before: 120, after: block.caption ? 40 : 120 },
        }),
      ];
      if (block.caption) {
        output.push(
          new Paragraph({
            alignment:
              align === "left" ? AlignmentType.LEFT : align === "right" ? AlignmentType.RIGHT : AlignmentType.CENTER,
            children: [new TextRun({ text: block.caption, italics: true, color: "8F959E", size: 18 })],
            spacing: { after: 120 },
          }),
        );
      }
      return output;
    }
    case "table": {
      const rows = block.rows ?? [];
      if (!rows.length) return [];
      return [tableFromRows(rows, block.header !== false, block.colWidths, block.merges, block.headerColumn === true, block)];
    }
    case "file": {
      const label = block.name || "附件";
      const size = formatFileSize(block.size);
      const meta = [block.mime && block.mime !== "application/octet-stream" ? block.mime : "", size].filter(Boolean).join(" · ");
      const children: Array<TextRun | ExternalHyperlink> = [new TextRun({ text: "📎 " })];
      if (block.url && /^https?:\/\//i.test(block.url)) {
        children.push(
          new ExternalHyperlink({
            link: block.url,
            children: [new TextRun({ text: label, underline: {}, color: "0563C1" })],
          }),
        );
      } else {
        // 本地附件 URL 只能在线打开：给出可读名称与地址提示，不把用户文件写进导出包。
        children.push(new TextRun({ text: `${label}（本地附件：${block.url ?? ""}，在线打开文档可下载）` }));
      }
      if (meta) children.push(new TextRun({ text: ` ${meta}`, color: "8F959E", size: 18 }));
      return [new Paragraph({ ...base, children, spacing: { before: 120, after: 120 } })];
    }
    case "embed": {
      const kindLabel = block.kind === "video" ? "🎬 内嵌视频" : "🌐 内嵌网页";
      const title = block.title || block.url || "";
      const children: Array<TextRun | ExternalHyperlink> = [new TextRun({ text: `${kindLabel}：` })];
      if (block.url && /^https?:\/\//i.test(block.url)) {
        children.push(
          new ExternalHyperlink({
            link: block.url,
            children: [new TextRun({ text: title, underline: {}, color: "0563C1" })],
          }),
        );
      } else {
        children.push(new TextRun({ text: title }));
      }
      return [new Paragraph({ ...base, children, spacing: { before: 120, after: 120 } })];
    }
    case "toggle": {
      const output: Array<Paragraph | Table> = [
        new Paragraph({
          ...base,
          children: [new TextRun({ text: block.expanded === false ? "▸ " : "▾ ", bold: true }), ...runsFromSpans(block.spans, context.footnotes)],
          spacing: { before: 160, after: 60 },
        }),
      ];
      const childContext: DocxContext = { listState: { ordered: [] }, depth: context.depth + 1, toc: context.toc, footnotes: context.footnotes };
      for (const child of block.children ?? []) output.push(...blockToDocx(child, childContext));
      return output;
    }
    case "quote_container": {
      // Batch 16：多段落引用容器 → 多个「左侧竖线 + 底色」段落（Word 无容器语义）。
      // 子块只允许段落 / 列表 / 待办 / 代码，逐段写入同样式，保持多段结构；
      // 子块的内联样式（粗 / 斜 / 链接 / 公式 / 脚注上标）继续由 runsFromSpans 保留。
      const style = quoteContainerStyleOf(block);
      const borderColor =
        style === "note" ? "3370FF" : style === "warning" ? "D97706" : style === "tip" ? "16A34A" : "D0D5DD";
      const fill = style === "note" ? "F2F6FF" : style === "warning" ? "FFF8EC" : style === "tip" ? "F1FBF4" : "FAFBFC";
      const children = block.children ?? [];
      const output: Array<Paragraph | Table> = [];
      let orderedIndex = 0;
      for (const child of children) {
        let prefix = "";
        if (child.type === "bulleted_list") prefix = "• ";
        else if (child.type === "todo") prefix = child.checked ? "☑ " : "☐ ";
        else if (child.type === "numbered_list") {
          orderedIndex += 1;
          prefix = `${orderedIndex}. `;
        }
        const runs: Array<TextRun | ExternalHyperlink> =
          child.type === "code"
            ? [new TextRun({ text: child.text ?? "", font: "Consolas", size: 18 })]
            : [...(prefix ? [new TextRun({ text: prefix })] : []), ...runsFromSpans(child.spans, context.footnotes)];
        output.push(
          new Paragraph({
            ...(alignment ? { alignment } : {}),
            indent: { left: baseIndent + 360 },
            shading: { type: ShadingType.CLEAR, fill, color: "auto" },
            border: { left: { style: BorderStyle.SINGLE, size: 12, color: borderColor, space: 8 } },
            children: runs,
            spacing: { before: 40, after: 40 },
          }),
        );
      }
      return output;
    }
    case "columns": {
      // DOCX 没有分栏语义：用「无边框表格 + 每栏一个单元格」实现并排，
      // 栏内结构（段落/列表/表格/代码等）放在单元格里；widthRatios 写成单元格百分比宽度。
      const columns = block.columns ?? [];
      if (!columns.length) return [];
      const ratios = block.widthRatios?.length === columns.length ? block.widthRatios : undefined;
      const cells = columns.map((column, columnIndex) => {
        const childContext: DocxContext = { listState: { ordered: [] }, depth: context.depth + 1, toc: context.toc, footnotes: context.footnotes };
        const cellChildren: Array<Paragraph | Table> = [];
        for (const child of column) cellChildren.push(...blockToDocx(child, childContext));
        if (!cellChildren.length) {
          cellChildren.push(new Paragraph({ children: [new TextRun({ text: "" })] }));
        }
        return new TableCell({
          ...(ratios ? { width: { size: Math.max(1, ratios[columnIndex] ?? 1), type: WidthType.PERCENTAGE } } : {}),
          children: cellChildren,
        });
      });
      const table = new Table({
        rows: [new TableRow({ children: cells })],
        width: { size: 100, type: WidthType.PERCENTAGE },
        layout: TableLayoutType.FIXED,
        borders: NO_TABLE_BORDERS,
      });
      return [table];
    }
    case "table_of_contents": {
      // DOCX 目录：带标题文字的普通段落列表（按标题级别缩进）；不写 Word 域，
      // 避免打开文档时出现「需要更新域」提示。锚点跳转仅在 HTML/Markdown 导出提供。
      // Batch 10：遵循块的层级 / 隐藏标题 / 条目样式设置（DOCX 无法预知分页，不写页码）。
      const config = tocConfigOf(block);
      const entries = filterTocEntries(context.toc, config);
      const output: Array<Paragraph | Table> = [
        new Paragraph({
          ...base,
          children: [new TextRun({ text: "本文目录", bold: true })],
          spacing: { before: 160, after: 80 },
        }),
      ];
      if (!entries.length) {
        output.push(
          new Paragraph({
            ...base,
            children: [new TextRun({ text: context.toc.length ? "（当前目录设置下没有可显示的标题）" : "（暂无标题）", color: "8F959E" })],
          }),
        );
        return output;
      }
      const tocBaseLevel = Math.min(...entries.map((entry) => entry.level));
      entries.forEach((entry, index) => {
        const left = baseIndent + Math.min(3, Math.max(0, entry.level - tocBaseLevel)) * 240;
        const prefix = config.style === "numbered" ? `${index + 1}. ` : config.style === "plain" ? "" : "• ";
        output.push(
          new Paragraph({
            children: [new TextRun({ text: `${prefix}${tocEntryText(entry)}` })],
            ...(left > 0 ? { indent: { left } } : {}),
          }),
        );
      });
      return output;
    }
    case "bookmark": {
      const children: Array<TextRun | ExternalHyperlink> = [new TextRun({ text: "🔖 " })];
      if (block.url && /^https?:\/\//i.test(block.url)) {
        children.push(
          new ExternalHyperlink({
            link: block.url,
            children: [new TextRun({ text: block.title || block.url, underline: {}, color: "0563C1" })],
          }),
        );
      } else {
        children.push(new TextRun({ text: block.title || block.url || "书签" }));
      }
      return [
        new Paragraph({ ...base, children }),
        ...(block.description
          ? [new Paragraph({ ...base, children: [new TextRun({ text: block.description, color: "646A73", size: 20 })] })]
          : []),
      ];
    }
    default:
      return [new Paragraph({ ...base, children: runsFromSpans(block.spans, context.footnotes) })];
  }
}

/**
 * DOCX 页眉 / 页脚段落：`{title}` 替换为标题，`{page}` 写成 Word 页码域
 * （`w:fldSimple`/PAGE），打开 Word 时显示真实页码；没有 `{page}` 时不写域。
 * Batch 15：`pageNumbers:true` 且模板没有 `{page}` 时，在页脚末尾追加「第 N 页」
 * 页码域（页面设置 showPageNumbers 生效）。
 */
function headerFooterParagraph(template: string, title: string, options: { pageNumbers?: boolean } = {}): Paragraph {
  const children: TextRun[] = [];
  const parts = template.split("{page}");
  parts.forEach((part, index) => {
    if (index > 0) children.push(new TextRun({ children: [PageNumber.CURRENT] }));
    const text = replacePageVars(part, { title });
    if (text) children.push(new TextRun({ text }));
  });
  if (options.pageNumbers && !template.includes("{page}")) {
    if (children.length) children.push(new TextRun({ text: " · " }));
    children.push(new TextRun({ text: "第 " }));
    children.push(new TextRun({ children: [PageNumber.CURRENT] }));
    children.push(new TextRun({ text: " 页" }));
  }
  if (!children.length) children.push(new TextRun({ text: "" }));
  return new Paragraph({ alignment: AlignmentType.CENTER, children, spacing: { before: 60, after: 60 } });
}

/** 生成 DOCX 字节。 */
export async function docToDocx(row: Pick<DocRowLike, "title" | "icon" | "updatedAt">, content: DocContent): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];
  if (row.icon) {
    children.push(new Paragraph({ children: [new TextRun({ text: row.icon, size: 36 })] }));
  }
  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: row.title || "未命名文档" })],
    }),
  );
  children.push(
    new Paragraph({
      children: [new TextRun({ text: `Heron 在线文档 · 更新于 ${row.updatedAt ?? ""}`, color: "8F959E", size: 18 })],
      spacing: { after: 240 },
    }),
  );
  const listState = { ordered: [] as number[] };
  const toc = extractToc(content);
  // Batch 5：脚注编号一次算好（正文上标 + 文末列表共用）；Word 无原生脚注，降级为文末列表。
  const footnotes = collectFootnotes(content);
  for (const block of content.blocks) {
    children.push(...blockToDocx(block, { listState, depth: 0, toc, footnotes }));
    if (block.type !== "numbered_list") {
      for (let index = 0; index < listState.ordered.length; index += 1) {
        if (index >= (block.indent ?? 0)) listState.ordered[index] = 0;
      }
    }
  }
  if (footnotes.list.length) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: "脚注", bold: true })],
        spacing: { before: 280, after: 80 },
      }),
    );
    children.push(
      new Paragraph({
        children: [new TextRun({ text: "（Word 导出降级：以下为文末编号列表，点击编号无法回跳正文）", color: "8F959E", size: 18 })],
        spacing: { after: 100 },
      }),
    );
    for (const footnote of footnotes.list) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: `${footnote.number}. `, bold: true }), new TextRun({ text: footnote.text })],
          spacing: { after: 40 },
        }),
      );
    }
  }
  // 页面设置写入 DOCX section：纸张尺寸 / 方向 / 页边距 + 页眉页脚（Batch 2 / Batch 15）。
  const page = resolveDocPage(content.page);
  const pageSize = docxPageSize(page);
  const margin = docxPageMargin(page);
  const setup = effectivePageSetup(content);
  const header = setup.headerText;
  const footer = setup.footerText;
  const showPageNumbers = setup.showPageNumbers;
  const hasFooter = Boolean(footer) || showPageNumbers;
  const docTitle = row.title || "未命名文档";
  const document = new Document({
    creator: "Heron",
    title: docTitle,
    description: "由 Heron 在线文档导出",
    sections: [
      {
        properties: {
          page: {
            size: { width: pageSize.width, height: pageSize.height, orientation: page.orientation },
            margin: {
              top: margin,
              right: margin,
              bottom: margin,
              left: margin,
              ...(header ? { header: Math.round(margin / 2) } : {}),
              ...(hasFooter ? { footer: Math.round(margin / 2) } : {}),
            },
            // Batch 15：起始页码（1 = Word 默认，不写；>1 写 w:pgNumType/@w:start）。
            ...(showPageNumbers && setup.startPage > 1 ? { pageNumbers: { start: setup.startPage } } : {}),
          },
        },
        ...(header
          ? { headers: { default: new Header({ children: [headerFooterParagraph(header, docTitle)] }) } }
          : {}),
        ...(hasFooter
          ? {
              footers: {
                default: new Footer({
                  children: [headerFooterParagraph(footer ?? "", docTitle, { pageNumbers: showPageNumbers })],
                }),
              },
            }
          : {}),
        children,
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(document));
}

// --------------------------------------------------------------- file output

export interface ExportedFile {
  filename: string;
  reused?:boolean;
  relativePath: string;
  mime: string;
  format: ExportFormat;
  buffer: Buffer;
}

function timestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** 导出文件名：`<安全标题>-<时间戳>.<ext>`（中文保留，由下载头做 RFC5987 编码）。 */
export function exportFilename(title: string, format: ExportFormat, date = new Date()): string {
  const base = safeFileName(title, "文档").slice(0, 60) || "文档";
  return `${base}-${timestamp(date)}.${EXPORT_EXT[format]}`;
}

function pruneExports(dir: string, keep = 200): void {
  try {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(dir, entry.name);
        return { file, mtime: fs.statSync(file).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const entry of entries.slice(keep)) {
      try {
        fs.rmSync(entry.file, { force: true });
      } catch {
        // 清理失败不影响导出
      }
    }
  } catch {
    // 目录不存在 / 无权限时静默
  }
}

/** 把导出字节写入 `<user>/files/office-exports/`，返回相对路径（不含绝对路径）。 */
export function writeExportFile(
  store: Pick<Store, "defaultFilesDir">,
  filename: string,
  buffer: Buffer,
  mode:"unique"|"exact"="unique",
): { relativePath: string; absolutePath: string } {
  if(path.basename(filename)!==filename||/[\\/]/.test(filename))throw Error("导出文件名非法");
  const dir = path.join(store.defaultFilesDir(), EXPORT_DIR);
  fs.mkdirSync(dir, { recursive: true });
  if(fs.lstatSync(dir).isSymbolicLink())throw Error("导出目录不可为链接");
  if(mode==="exact"&&fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()).length>=200)
    throw Error("导出目录已满，请先整理已有文件");
  const {name,ext}=path.parse(filename);
  for(let i=1;i<=201;i++){
    const unique=i===1?filename:name+"-"+i+ext;
    const absolutePath=path.join(dir,unique);
    try{fs.writeFileSync(absolutePath,buffer,{flag:"wx"});}
    catch(err){
      if((err as NodeJS.ErrnoException).code!=="EEXIST")throw err;
      if(mode==="exact")throw Error("指定文件名已存在，未覆盖，请核对文件或指定其他名称");
      continue;
    }
    if(mode==="unique")pruneExports(dir);
    return {relativePath:EXPORT_DIR+"/"+unique,absolutePath};
  }
  throw Error("导出目录同名文件过多");
}

// Only a basename for the bytes the Office tool actually generated.
// Keep the fixed directory, type, no-overwrite and symlink checks.
export function exportBasename(value:unknown,format:string){
  if(value===undefined)return;
  if(typeof value!=="string"||value.trim()!==value||value.startsWith(".")||Buffer.byteLength(value)>200||
    !/^(?:docx|xlsx|pptx)$/.test(format)||!value.toLowerCase().endsWith("."+format)||
    /[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)||
    /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*\./i.test(value))
    throw Error("请提供与导出格式匹配的 Office 文件名，不含路径或特殊字符");
  return value;
}

export type ExportResult = { ok: true; file: ExportedFile; saved:boolean } | { ok: false; error: string };

/** 统一导出入口：生成 + 落盘（路由与 Agent 工具共用）。 */
export async function exportDoc(
  store: Pick<Store, "defaultFilesDir">,
  row: Pick<DocRowLike, "title" | "icon" | "cover" | "updatedAt">,
  content: DocContent,
  formatInput: unknown,
  options: DocExportOptions = {},
): Promise<ExportResult> {
  const format = formatInput === "html" || formatInput === "docx" || formatInput === "md" ? formatInput : undefined;
  if (!format) return { ok: false, error: "不支持的导出格式：可选 md / html / docx" };
  let buffer: Buffer;
  try {
    if (format === "md") buffer = Buffer.from(docToMarkdown(row, content), "utf8");
    else if (format === "html") buffer = Buffer.from(docToHtml(row, content, store, options), "utf8");
    else buffer = await docToDocx(row, content);
  } catch (error) {
    return { ok: false, error: `生成${format.toUpperCase()}失败：${error instanceof Error ? error.message : String(error)}` };
  }
  let filename:string;
  try{filename=exportBasename(options.filename,format)??exportFilename(row.title,format);}
  catch{return {ok:false,error:"自定义文件名仅支持 .docx，须使用合法文件名且不含路径"};}
  if(options.requestedCopy&&format==="docx"&&options.filename===undefined){
    try{
      const copy=options.requestedCopy(buffer);
      return {ok:true,saved:true,file:{...copy,filename:path.basename(copy.relativePath),mime:EXPORT_MIME[format],format}};
    }catch{return {ok:false,error:"无法按指定文件名保存，未覆盖旧文件。请检查权限、版本、同名文件及导出目录容量。"};}
  }
  let relativePath = "";
  try {
    relativePath = writeExportFile(store, filename, buffer).relativePath;
  } catch {
    // 落盘失败不影响下载；只是工具层拿不到文件路径。
  }
  return {
    ok: true,
    saved:!!relativePath,
    file: { filename:relativePath?path.basename(relativePath):filename, relativePath, mime: EXPORT_MIME[format], format, buffer },
  };
}
