/**
 * 文档页面设置（前端纯函数）。
 *
 * 与服务端 `server/apps/docs/model.ts` 的 DocPage 保持同一套枚举与默认值；
 * 这里额外提供「纸张 mm → CSS px / @page 字符串」的换算，让编辑器画布宽度、
 * 打印 @page 与 DOCX 导出的 section 参数完全一致：
 *
 *   编辑器画布内容宽度 = 纸张宽度(mm) - 2×页边距(mm) → CSS px（96dpi）
 *   打印 @page         = 纸张 + 方向 + 页边距（mm），底部多留 8mm 给页脚
 *   DOCX section       = 同一纸张尺寸（twips）与页边距
 *
 * 本模块不依赖 React / DOM，可直接被测试导入。
 */
import type { CSSProperties } from "react";
import type { DocContent, DocPage, DocPageMargin, DocPageOrientation, DocPageSetup, DocPageSize } from "./types";

export const DEFAULT_DOC_PAGE: DocPage = { size: "A4", orientation: "portrait", margin: "normal" };

/** 页眉 / 页脚纯文本上限（与服务端 MAX_PAGE_TEXT / MAX_PAGE_SETUP_TEXT 一致）。 */
export const MAX_PAGE_TEXT = 200;
/** 页码起始页上限（与服务端 MAX_START_PAGE 一致）。 */
export const MAX_START_PAGE = 9999;
export const DEFAULT_SHOW_PAGE_NUMBERS = true;
export const DEFAULT_START_PAGE = 1;

/** 页眉 / 页脚变量替换上下文：page 缺省时 `{page}` 替换为空串。 */
export interface PageVars {
  title?: string;
  page?: string | number;
}

/** 规范化页眉 / 页脚文本（服务端 sanitizePageText 的前端等价实现）。 */
export function sanitizePageText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PAGE_TEXT);
  return text || undefined;
}

/**
 * 页眉 / 页脚变量替换（纯函数，与服务端 model.ts 的 replacePageVars 完全一致）：
 * `{title}` → 文档标题；`{page}` → 页码（打印时由 @page 边距盒 / DOCX 页码域生成，
 * 静态模板里缺省替换为空串）；未知 `{...}` 原样保留。
 */
export function replacePageVars(template: unknown, vars: PageVars = {}): string {
  if (typeof template !== "string" || !template) return "";
  return template.replace(/\{(title|page)\}/g, (_match, key: string) => {
    if (key === "title") return vars.title ?? "";
    return vars.page === undefined ? "" : String(vars.page);
  });
}

/** 纸张尺寸（mm）。与服务端 export.ts 的 PAGE_SIZE_MM 完全一致。 */
export const PAGE_SIZE_MM: Record<DocPageSize, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  A3: { width: 297, height: 420 },
  Letter: { width: 215.9, height: 279.4 },
};

/** 页边距（mm）：窄 0.5 英寸 / 常规 1 英寸 / 宽 1.5 英寸。 */
export const PAGE_MARGIN_MM: Record<DocPageMargin, number> = {
  narrow: 12.7,
  normal: 25.4,
  wide: 38.1,
};

export const DOC_PAGE_SIZE_OPTIONS: Array<{ value: DocPageSize; label: string }> = [
  { value: "A4", label: "A4（210 × 297 mm）" },
  { value: "A3", label: "A3（297 × 420 mm）" },
  { value: "Letter", label: "Letter（216 × 279 mm）" },
];

export const DOC_PAGE_ORIENTATION_OPTIONS: Array<{ value: DocPageOrientation; label: string }> = [
  { value: "portrait", label: "纵向" },
  { value: "landscape", label: "横向" },
];

export const DOC_PAGE_MARGIN_OPTIONS: Array<{ value: DocPageMargin; label: string }> = [
  { value: "narrow", label: "窄（12.7 mm）" },
  { value: "normal", label: "常规（25.4 mm）" },
  { value: "wide", label: "宽（38.1 mm）" },
];

const MM_PER_INCH = 25.4;
const CSS_PX_PER_INCH = 96;

/** 服务端/旧文档里的 page 可能是任意 JSON：非法值收敛到默认值。 */
export function resolveDocPage(raw: unknown): DocPage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_DOC_PAGE };
  const value = raw as Record<string, unknown>;
  const size = value.size;
  const orientation = value.orientation;
  const margin = value.margin;
  const page: DocPage = {
    size: size === "A4" || size === "A3" || size === "Letter" ? size : DEFAULT_DOC_PAGE.size,
    orientation: orientation === "landscape" ? "landscape" : "portrait",
    margin:
      margin === "narrow" || margin === "wide"
        ? margin
        : margin === "normal"
          ? "normal"
          : DEFAULT_DOC_PAGE.margin,
  };
  const header = sanitizePageText(value.header);
  if (header) page.header = header;
  const footer = sanitizePageText(value.footer);
  if (footer) page.footer = footer;
  return page;
}

/** 纸张方向后的内容宽度（mm）：纵向取纸张宽，横向取纸张高，再减去左右页边距。 */
export function pageContentWidthMm(page: DocPage): number {
  const paper = PAGE_SIZE_MM[page.size];
  const paperWidth = page.orientation === "landscape" ? paper.height : paper.width;
  return Math.max(40, paperWidth - PAGE_MARGIN_MM[page.margin] * 2);
}

/** 内容宽度（CSS px，96dpi）：编辑器画布用它，打印宽度与 DOCX 内容宽度一致。 */
export function pageContentWidthPx(page: DocPage): number {
  return Math.round((pageContentWidthMm(page) * CSS_PX_PER_INCH) / MM_PER_INCH);
}

/** 页边距（mm，0.1mm 精度，供 @page 与 CSS 变量使用）。 */
export function pageMarginMm(page: DocPage): number {
  return Math.round(PAGE_MARGIN_MM[page.margin] * 10) / 10;
}

/**
 * 编辑器根的 CSS 变量：`--doc-page-width` 控制画布内容宽度，
 * `--doc-page-margin` 供缩进/参考线使用（docs.css 中消费）。
 */
export function pageStyleVars(page: DocPage): CSSProperties {
  return {
    "--doc-page-width": `${pageContentWidthPx(page)}px`,
    "--doc-page-margin": `${pageMarginMm(page)}mm`,
  } as CSSProperties;
}

/**
 * 打印 @page：纸张尺寸/方向/页边距随页面设置变化。
 * 底部额外留 8mm 给打印页脚（.doc-print-footer 固定在页脚）。
 */
export function pagePrintCss(page: DocPage): string {
  const margin = pageMarginMm(page);
  const bottom = Math.round((margin + 8) * 10) / 10;
  return `@page { size: ${page.size} ${page.orientation}; margin: ${margin}mm ${margin}mm ${bottom}mm; }`;
}

/** 供 UI 显示的一行摘要，如「A4 · 纵向 · 常规」。 */
export function pageLabel(page: DocPage): string {
  const size = DOC_PAGE_SIZE_OPTIONS.find((option) => option.value === page.size)?.value ?? page.size;
  const orientation = page.orientation === "landscape" ? "横向" : "纵向";
  const margin = DOC_PAGE_MARGIN_OPTIONS.find((option) => option.value === page.margin)?.label.replace(/（.*）/, "") ?? page.margin;
  return `${size} · ${orientation} · ${margin}`;
}

// --------------------------------------------------- 页眉页脚 / 页码（Batch 15）

/** 生效后的页面设置（所有字段都有确定值，与服务端 ResolvedPageSetup 一致）。 */
export interface ResolvedPageSetup {
  headerText?: string;
  footerText?: string;
  showPageNumbers: boolean;
  startPage: number;
}

/** 起始页规范化：正整数，收敛到 1–9999；非法返回 undefined。 */
export function sanitizeStartPage(value: unknown): number | undefined {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) return undefined;
  return Math.max(1, Math.min(MAX_START_PAGE, Math.trunc(numeric)));
}

/**
 * 规范化页面设置（与服务端 normalizePageSetup 同一规则）：页眉 / 页脚 ≤200、
 * 空串丢弃；showPageNumbers 只接受 boolean；startPage 收敛到 1–9999，等于 1 不写入。
 * 全部字段为空 / 非法时返回 undefined（旧文档保持无 pageSetup）。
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
 * 读取生效页面设置（与服务端 effectivePageSetup 一致）：
 *   - 有 `pageSetup` 时以它为准（页眉 / 页脚缺省 = 不显示）；
 *   - 旧文档（没有 pageSetup）回退 `page.header/footer`，页码缺省显示、起始页 1。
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

/** 页面设置的一行中文摘要（顶栏 tooltip / 测试共用）。 */
export function pageSetupLabel(setup: ResolvedPageSetup): string {
  const header = setup.headerText ? "页眉" : "无页眉";
  const footer = setup.footerText ? "页脚" : "无页脚";
  const pageNumbers = setup.showPageNumbers ? `页码 ${setup.startPage} 起` : "无页码";
  return [header, footer, pageNumbers].join(" · ");
}

/**
 * 打印时覆盖 `@page` 边距盒的附加 CSS（Batch 15）：
 *   - 关闭页码：`@page { @bottom-center { content: none } }` 覆盖 docs.css 的默认页码；
 *   - 起始页 >1：`@page:first { counter-reset: page N-1 }` 让第一页从 N 开始计数。
 * 没有额外设置时返回空串（保持 Batch 2 打印行为）。
 */
export function pageSetupPrintCss(setup: ResolvedPageSetup): string {
  const rules: string[] = [];
  if (!setup.showPageNumbers) {
    rules.push(`@page { @bottom-center { content: none; } }`);
  } else if (setup.startPage > 1) {
    rules.push(`@page:first { counter-reset: page ${setup.startPage - 1}; }`);
  }
  return rules.join("\n");
}
