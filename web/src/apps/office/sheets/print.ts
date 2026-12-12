/**
 * 在线表格 — Batch 16：打印设置 / 打印预览的前端纯逻辑（不依赖 React，可单测）。
 *
 * 分页本身以服务端 `GET /api/office/sheets/:id/print?sheetId=` 的结果为准
 * （`buildPrintPages` 纯函数在 server/apps/sheets/print.ts）；这里只负责：
 *   - 打印设置的默认值合并、中文标签与摘要；
 *   - 打印区域输入校验（整表 / 当前选区 / 自定义 A1:D20）；
 *   - 打印预览缩略图的行列序列与截断；
 *   - 预览键盘翻页；
 *   - 动态 `@page` CSS（纸张 / 方向 / 页边距）；
 *   - 打印主题 class 与开关序列化。
 */
import type {
  ComputedCellValue,
  PrintMargins,
  PrintOrientation,
  PrintPageSlice,
  PrintPaper,
  PrintPreviewPayload,
  PrintScale,
  PrintSetup,
  PrintTheme,
  Selection,
  SheetTab,
} from "./types";
import { cellDisplayText, colLabel, formatRangeRange, parseRangeInput, selectionRect } from "./utils";

/** 顶部重复标题行 / 左端重复标题列上限（与服务端一致）。 */
export const PRINT_MAX_TITLE_ROWS = 20;
export const PRINT_MAX_TITLE_COLS = 10;
export const PRINT_MIN_SCALE = 50;
export const PRINT_MAX_SCALE = 200;
export const PRINT_DEFAULT_SCALE = 100;

/** 打印预览缩略图最多显示的行列数（超出用省略号，保持每页缩略图高度稳定）。 */
export const PRINT_THUMB_MAX_ROWS = 8;
export const PRINT_THUMB_MAX_COLS = 6;

export const PRINT_PAPER_OPTIONS: ReadonlyArray<{ value: PrintPaper; label: string }> = [
  { value: "a4", label: "A4" },
  { value: "letter", label: "Letter" },
  { value: "a3", label: "A3" },
];

export const PRINT_MARGIN_OPTIONS: ReadonlyArray<{ value: PrintMargins; label: string; hint: string }> = [
  { value: "normal", label: "常规", hint: "上下 19mm / 左右 17.8mm" },
  { value: "narrow", label: "窄", hint: "四周 6.4mm" },
  { value: "wide", label: "宽", hint: "四周 25.4mm" },
];

export const PRINT_ORIENTATION_OPTIONS: ReadonlyArray<{ value: PrintOrientation; label: string }> = [
  { value: "landscape", label: "横向" },
  { value: "portrait", label: "纵向" },
];

/** 缩放下拉：fit + 常见百分比（自定义百分比可通过数字输入框设置）。 */
export const PRINT_SCALE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "fit", label: "按页宽缩放" },
  { value: "50", label: "50%" },
  { value: "75", label: "75%" },
  { value: "100", label: "100%" },
  { value: "125", label: "125%" },
  { value: "150", label: "150%" },
  { value: "200", label: "200%" },
];

export const PRINT_THEME_OPTIONS: ReadonlyArray<{ value: PrintTheme; label: string; hint: string }> = [
  { value: "color", label: "彩色", hint: "保留单元格配色与表头底色" },
  { value: "gray", label: "灰阶", hint: "打印时整体转灰度，适合黑白打印机" },
  { value: "dark", label: "深色", hint: "深色表头 + 白底深字，打印仍清晰可读" },
];

/** 合并默认值后的打印设置（面板/打印区共用的完整形态）。 */
export interface ResolvedPrintSetup {
  area?: string;
  titles: { rows: number; cols: number };
  margins: PrintMargins;
  paper: PrintPaper;
  orientation: PrintOrientation;
  scale: PrintScale;
  theme: PrintTheme;
  gridlines: boolean;
  headers: boolean;
  pageNumbers: boolean;
}

export const PRINT_DEFAULT_SETUP: ResolvedPrintSetup = {
  titles: { rows: 0, cols: 0 },
  margins: "normal",
  paper: "a4",
  orientation: "landscape",
  scale: PRINT_DEFAULT_SCALE,
  theme: "color",
  gridlines: true,
  headers: true,
  pageNumbers: true,
};

/** 稀疏 `PrintSetup` → 完整设置（缺省值：A4 横向、常规边距、100%、彩色、网格/行列标题/页码都开）。 */
export function resolvePrintSetup(setup?: PrintSetup | null): ResolvedPrintSetup {
  return {
    ...(setup?.area ? { area: setup.area } : {}),
    titles: {
      rows: clampPrintTitle(setup?.titles?.rows, PRINT_MAX_TITLE_ROWS),
      cols: clampPrintTitle(setup?.titles?.cols, PRINT_MAX_TITLE_COLS),
    },
    margins: setup?.margins ?? PRINT_DEFAULT_SETUP.margins,
    paper: setup?.paper ?? PRINT_DEFAULT_SETUP.paper,
    orientation: setup?.orientation ?? PRINT_DEFAULT_SETUP.orientation,
    scale: normalizePrintScale(setup?.scale),
    theme: setup?.theme ?? PRINT_DEFAULT_SETUP.theme,
    gridlines: setup?.gridlines !== false,
    headers: setup?.headers !== false,
    pageNumbers: setup?.pageNumbers !== false,
  };
}

/** 从完整设置生成可提交的稀疏 `PrintSetup`（默认值不落库，保持旧表兼容与 JSON 紧凑）。 */
export function compactPrintSetup(setup: ResolvedPrintSetup): PrintSetup {
  const compact: PrintSetup = {};
  if (setup.area) compact.area = setup.area;
  if (setup.titles.rows > 0 || setup.titles.cols > 0) compact.titles = { ...setup.titles };
  if (setup.margins !== PRINT_DEFAULT_SETUP.margins) compact.margins = setup.margins;
  if (setup.paper !== PRINT_DEFAULT_SETUP.paper) compact.paper = setup.paper;
  if (setup.orientation !== PRINT_DEFAULT_SETUP.orientation) compact.orientation = setup.orientation;
  if (setup.scale !== PRINT_DEFAULT_SETUP.scale) compact.scale = setup.scale;
  if (setup.theme !== PRINT_DEFAULT_SETUP.theme) compact.theme = setup.theme;
  if (setup.gridlines !== PRINT_DEFAULT_SETUP.gridlines) compact.gridlines = setup.gridlines;
  if (setup.headers !== PRINT_DEFAULT_SETUP.headers) compact.headers = setup.headers;
  if (setup.pageNumbers !== PRINT_DEFAULT_SETUP.pageNumbers) compact.pageNumbers = setup.pageNumbers;
  return compact;
}

function clampPrintTitle(value: unknown, max: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.min(max, Math.max(0, Math.trunc(numeric)));
}

/** 缩放值归一化：fit 或 50–200 的整数（非法值回退 100）。 */
export function normalizePrintScale(raw: unknown): PrintScale {
  if (raw === "fit") return "fit";
  const numeric = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(numeric)) return PRINT_DEFAULT_SCALE;
  return Math.min(PRINT_MAX_SCALE, Math.max(PRINT_MIN_SCALE, Math.round(numeric)));
}

// ------------------------------------------------------------------- labels

export function printPaperLabel(paper: PrintPaper): string {
  return PRINT_PAPER_OPTIONS.find((option) => option.value === paper)?.label ?? "A4";
}

export function printMarginLabel(margins: PrintMargins): string {
  return PRINT_MARGIN_OPTIONS.find((option) => option.value === margins)?.label ?? "常规";
}

export function printOrientationLabel(orientation: PrintOrientation): string {
  return orientation === "portrait" ? "纵向" : "横向";
}

export function printThemeLabel(theme: PrintTheme): string {
  return PRINT_THEME_OPTIONS.find((option) => option.value === theme)?.label ?? "彩色";
}

export function printScaleLabel(scale: PrintScale): string {
  return scale === "fit" ? "按页宽" : `${scale}%`;
}

/** 打印设置一行摘要，如「A4 横向 · 常规边距 · 100% · 彩色 · 网格线」。 */
export function printSetupSummary(setup?: PrintSetup | null): string {
  const resolved = resolvePrintSetup(setup);
  const parts = [
    `${printPaperLabel(resolved.paper)} ${printOrientationLabel(resolved.orientation)}`,
    `${printMarginLabel(resolved.margins)}边距`,
    printScaleLabel(resolved.scale),
    printThemeLabel(resolved.theme),
    resolved.gridlines ? "网格线" : "无网格线",
    resolved.headers ? "行列标题" : "无行列标题",
  ];
  return parts.join(" · ");
}

/** 重复标题摘要（没有标题时返回「无重复标题」）。 */
export function printTitlesSummary(setup?: PrintSetup | null): string {
  const titles = resolvePrintSetup(setup).titles;
  const parts: string[] = [];
  if (titles.rows > 0) parts.push(`顶端 ${titles.rows} 行`);
  if (titles.cols > 0) parts.push(`左端 ${titles.cols} 列`);
  return parts.length ? parts.join(" / ") : "无重复标题";
}

/** 打印区域摘要：自定义区域或「整表（已用区域）」。 */
export function printAreaLabel(setup?: PrintSetup | null): string {
  return setup?.area ? setup.area : "整表（已用区域）";
}

/** 当前选区 → 打印区域文本（A1:B5）。 */
export function printAreaFromSelection(selection: Selection): string {
  return formatRangeRange(selectionRect(selection));
}

/**
 * 校验打印区域输入：空串 = 整表（合法，返回无 value）；非法返回中文错误。
 * 只接受本表内的矩形区域（允许整体 A1 单格）。
 */
export function parsePrintAreaInput(
  text: string,
  sheet?: SheetTab,
): { value?: string; area?: { startRow: number; endRow: number; startCol: number; endCol: number }; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return {};
  const parsed = parseRangeInput(trimmed, sheet);
  if (!parsed) return { error: "打印区域格式无效，例如 A1:D20（留空 = 整表）" };
  if (sheet && (parsed.startRow >= sheet.rowCount || parsed.startCol >= sheet.colCount)) {
    return { error: "打印区域超出工作表范围" };
  }
  const value = formatRangeRange(parsed);
  return { value, area: parsed };
}

// ---------------------------------------------------------------- thumbnails

/** 一页需要打印的绝对行号（重复标题行 + 主体行，升序去重）。 */
export function printPageRows(page: PrintPageSlice): number[] {
  const rows = new Set<number>(page.titleRows);
  for (let row = page.rowStart; row <= page.rowEnd; row += 1) rows.add(row);
  return [...rows].sort((left, right) => left - right);
}

/** 一页需要打印的绝对列号（重复标题列 + 主体列，升序去重）。 */
export function printPageCols(page: PrintPageSlice): number[] {
  const cols = new Set<number>(page.titleCols);
  for (let col = page.colStart; col <= page.colEnd; col += 1) cols.add(col);
  return [...cols].sort((left, right) => left - right);
}

/** 预览缩略图的行列序列（超出上限截断并标记 moreRows / moreCols）。 */
export function printPageThumbnail(page: PrintPageSlice): {
  rows: number[];
  cols: number[];
  moreRows: boolean;
  moreCols: boolean;
} {
  const rows = printPageRows(page);
  const cols = printPageCols(page);
  return {
    rows: rows.slice(0, PRINT_THUMB_MAX_ROWS),
    cols: cols.slice(0, PRINT_THUMB_MAX_COLS),
    moreRows: rows.length > PRINT_THUMB_MAX_ROWS,
    moreCols: cols.length > PRINT_THUMB_MAX_COLS,
  };
}

/** 缩略图列标题（A、B、C…）；`headers` 关闭时仍返回空数组由调用方决定是否渲染。 */
export function printPageColumnLabels(page: PrintPageSlice): string[] {
  return printPageCols(page).map((col) => colLabel(col));
}

/** 单元格显示文本（预览缩略图用；优先用服务端计算值里的 display，保持数字格式一致）。 */
export function printCellText(
  sheet: SheetTab | undefined,
  computed: Record<string, ComputedCellValue>,
  ref: string,
): string {
  if (!sheet) return "";
  const cell = sheet.cells[ref];
  const value = computed[ref];
  if (value) return value.error ?? value.display ?? (value.value === null ? "" : String(value.value));
  return cellDisplayText(cell, undefined);
}

/**
 * 预览键盘翻页：方向键 / PageUp/PageDown 逐页，Shift 一次 5 页，Home/End 跳到首/末页。
 * 不在列表中按的键返回当前页（调用方因此可以只在返回值变化时 preventDefault）。
 */
export function nextPrintPageIndex(current: number, pageCount: number, key: string, shift = false): number {
  if (pageCount <= 0) return 0;
  const index = Math.min(pageCount - 1, Math.max(0, current));
  const step = shift ? 5 : 1;
  if (key === "ArrowRight" || key === "ArrowDown" || key === "PageDown") {
    return Math.min(pageCount - 1, index + step);
  }
  if (key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp") {
    return Math.max(0, index - step);
  }
  if (key === "Home") return 0;
  if (key === "End") return pageCount - 1;
  return index;
}

/** 预览翻页提示文案：第 n / N 页（共 X 页）。 */
export function printPageStatusText(current: number, pageCount: number): string {
  if (pageCount <= 0) return "无打印页";
  return `第 ${Math.min(pageCount, current + 1)} / ${pageCount} 页`;
}

// --------------------------------------------------------------------- CSS

const PAPER_CSS: Record<PrintPaper, string> = { a4: "A4", letter: "Letter", a3: "A3" };
const MARGIN_CSS: Record<PrintMargins, string> = {
  normal: "19mm 17.8mm",
  narrow: "6.4mm",
  wide: "25.4mm",
};

/**
 * 动态 `@page` 样式：纸张 / 方向 / 页边距。sheet.css 里保留一份 `@page A4 landscape`
 * 作为降级默认值；这里渲染在 body 末尾，打印时后者覆盖前者。
 */
export function buildPrintPageCss(setup?: PrintSetup | null): string {
  const resolved = resolvePrintSetup(setup);
  return `@page { size: ${PAPER_CSS[resolved.paper]} ${resolved.orientation}; margin: ${MARGIN_CSS[resolved.margins]}; }`;
}

/** 打印主题 class（打印区/预览缩略图共用）。 */
export function printThemeClass(theme: PrintTheme): string {
  return `sh-print-theme-${theme}`;
}

/** 打印区附加 class：网格线 / 行列标题 / 主题。 */
export function printAreaClassNames(setup?: PrintSetup | null): string {
  const resolved = resolvePrintSetup(setup);
  return [
    "sh-print-area",
    printThemeClass(resolved.theme),
    resolved.gridlines ? "sh-print-grid" : "sh-print-no-grid",
    resolved.headers ? "sh-print-headers" : "sh-print-no-headers",
  ].join(" ");
}

/** 打印区 CSS 变量：缩放百分比（打印时按比例放大/缩小字号）。 */
export function printAreaStyle(setup?: PrintSetup | null): { "--sh-print-scale": string } {
  const resolved = resolvePrintSetup(setup);
  // fit 的实际缩放由服务端预览给出；打印区自身按 100% 排版，避免二次缩放。
  const percent = resolved.scale === "fit" ? 100 : resolved.scale;
  return { "--sh-print-scale": String(percent / 100) };
}

// --------------------------------------------------------------- preview bits

/** 打印预览摘要：纸张/方向/缩放/每页行列/总页数。 */
export function printPreviewSummary(preview: PrintPreviewPayload): string {
  const parts = [
    `${printPaperLabel(preview.paper)} ${printOrientationLabel(preview.orientation)}`,
    printScaleLabel(preview.scale === "fit" ? "fit" : preview.scalePercent),
    `${printMarginLabel(preview.margins)}边距`,
    `每页约 ${preview.rowsPerPage} 行 × ${preview.colsPerPage} 列`,
    `共 ${preview.pageCount} 页（${preview.rowPages} × ${preview.colPages}）`,
  ];
  return parts.join(" · ");
}

/** 预览警告文本（多条用「；」连接）；没有警告返回空串。 */
export function printPreviewWarnings(preview: PrintPreviewPayload | null): string {
  return preview?.warnings?.length ? preview.warnings.join("；") : "";
}

/** 是否自定义过打印设置（面板「重置」按钮的高亮判断）。 */
export function printSetupIsCustomised(setup?: PrintSetup | null): boolean {
  const resolved = resolvePrintSetup(setup);
  return (
    Boolean(resolved.area) ||
    resolved.titles.rows > 0 ||
    resolved.titles.cols > 0 ||
    resolved.margins !== PRINT_DEFAULT_SETUP.margins ||
    resolved.paper !== PRINT_DEFAULT_SETUP.paper ||
    resolved.orientation !== PRINT_DEFAULT_SETUP.orientation ||
    resolved.scale !== PRINT_DEFAULT_SETUP.scale ||
    resolved.theme !== PRINT_DEFAULT_SETUP.theme ||
    resolved.gridlines !== PRINT_DEFAULT_SETUP.gridlines ||
    resolved.headers !== PRINT_DEFAULT_SETUP.headers ||
    resolved.pageNumbers !== PRINT_DEFAULT_SETUP.pageNumbers
  );
}

/** 缩放下拉当前值（数字百分比不在预设列表时返回 "custom"）。 */
export function printScaleSelectValue(setup?: PrintSetup | null): string {
  const scale = resolvePrintSetup(setup).scale;
  if (scale === "fit") return "fit";
  return PRINT_SCALE_OPTIONS.some((option) => option.value === String(scale)) ? String(scale) : "custom";
}

/** 下拉选中值 → PrintScale（"custom" 返回 undefined，表示保留数字输入框的值）。 */
export function printScaleFromSelect(value: string): PrintScale | undefined {
  if (value === "fit") return "fit";
  const numeric = Number(value);
  return Number.isFinite(numeric) ? normalizePrintScale(numeric) : undefined;
}
