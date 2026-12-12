/**
 * 在线表格 — Batch 16：打印设置与分页预览（纯函数，不依赖数据库 / Express）。
 *
 * 前端打印预览与 `GET /api/office/sheets/:id/print?sheetId=` 共用这里的计算结果：
 *   - `normalizePrintSetup`（model.ts）负责容错归一化；
 *   - `buildPrintPages(workbook, sheet, printSetup)` 按纸张尺寸 / 方向 / 页边距 / 缩放百分比
 *     估算每页可容纳的行列数，把打印区域切成多页切片，并标记每页重复的顶端标题行 /
 *     左端标题列、页码与总页数；
 *   - 打印区域缺省是本表的「已用区域」；`titles` 是每页重复的前 N 行 / 前 N 列；
 *   - 估算口径：默认列宽 100px ≈ 26.46mm、默认行高 26px ≈ 6.88mm（96dpi），
 *     缩放 "fit" 表示按页宽缩放到 100% 以内（不低于 50%）。
 *
 * 计算只做「分页草图」：真正的换行 / 文本溢出由浏览器在打印时处理，所以页数是一个
 * 稳定可测的估算值；这也是 Excel 打印预览与最终打印偶尔不一致的同类取舍。
 */
import {
  MAX_PRINT_PAGES,
  MAX_PRINT_TITLE_COLS,
  MAX_PRINT_TITLE_ROWS,
  PRINT_DEFAULT_SCALE,
  PRINT_MAX_AREA_COLS,
  PRINT_MAX_AREA_ROWS,
  PRINT_MAX_SCALE,
  PRINT_MIN_SCALE,
  colLabel,
  formatRange,
  normalizePrintSetup,
  parseSheetRange,
  usedBounds,
  type PrintMargins,
  type PrintOrientation,
  type PrintPaper,
  type PrintScale,
  type PrintSetup,
  type PrintTheme,
  type SheetTab,
  type WorkbookContent,
} from "./model.js";

/** 纸张物理尺寸（毫米，纵向；横向时宽高互换）。 */
export const PRINT_PAPER_SIZES_MM: Record<PrintPaper, { width: number; height: number }> = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
  a3: { width: 297, height: 420 },
};

/** 页边距预设（毫米）：常规 / 窄 / 宽，对齐 Excel 的 0.75"、0.25"、1"。 */
export const PRINT_MARGIN_PRESETS_MM: Record<PrintMargins, { top: number; right: number; bottom: number; left: number }> = {
  normal: { top: 19, right: 17.8, bottom: 19, left: 17.8 },
  narrow: { top: 6.4, right: 6.4, bottom: 6.4, left: 6.4 },
  wide: { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
};

/** 估算用的单元格物理尺寸（默认列宽 100px、行高 26px，96dpi ≈ 0.2646mm/px）。 */
export const PRINT_COL_WIDTH_MM = 26.46;
export const PRINT_ROW_HEIGHT_MM = 6.88;

export const PRINT_DEFAULT_PAPER: PrintPaper = "a4";
export const PRINT_DEFAULT_ORIENTATION: PrintOrientation = "landscape";
export const PRINT_DEFAULT_MARGINS: PrintMargins = "normal";
export const PRINT_DEFAULT_THEME: PrintTheme = "color";

/** 一页的分页切片（行列均为 0-based 绝对坐标，[start,end] 闭区间）。 */
export interface PrintPageSlice {
  /** 1 起的页码（与 pageLabel 一致）。 */
  pageIndex: number;
  /** 主体数据起始行（不含每页重复的标题行）。 */
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
  /** 主体数据区域文本，如 B2:H20。 */
  range: string;
  /** 本页顶端重复的标题行（绝对行号，升序）。 */
  titleRows: number[];
  /** 本页左端重复的标题列（绝对列号，升序）。 */
  titleCols: number[];
  /** 重复标题块（行 × 列）的矩形区域；没有标题时为 undefined。 */
  headerRange?: string;
  /** 中文页码文本：第 n / N 页。 */
  pageLabel: string;
}

/** 打印分页预览结果（HTTP 直接返回这个结构 + revision）。 */
export interface PrintPages {
  sheetId: string;
  sheetName: string;
  /** 归一化后的打印设置（稀疏；未设置的字段不出现）。 */
  printSetup: PrintSetup;
  /** 打印区域（含重复标题的完整外框），如 A1:H20。 */
  area: string;
  paper: PrintPaper;
  orientation: PrintOrientation;
  margins: PrintMargins;
  theme: PrintTheme;
  scale: PrintScale;
  /** 实际生效的缩放百分比（fit 会换算成 50–100 的整数）。 */
  scalePercent: number;
  gridlines: boolean;
  headers: boolean;
  pageNumbers: boolean;
  titleRowCount: number;
  titleColCount: number;
  /** 主体数据行列数（不含重复标题）。 */
  bodyRows: number;
  bodyCols: number;
  rowsPerPage: number;
  colsPerPage: number;
  rowPages: number;
  colPages: number;
  /** 总页数（可能大于 pages.length，见 truncated）。 */
  pageCount: number;
  pages: PrintPageSlice[];
  /** 打印区域被裁剪 / 页数超过上限 / fit 到下限等需要提示的情况。 */
  truncated: boolean;
  warnings: string[];
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function paperSize(paper: PrintPaper, orientation: PrintOrientation): { width: number; height: number } {
  const size = PRINT_PAPER_SIZES_MM[paper] ?? PRINT_PAPER_SIZES_MM[PRINT_DEFAULT_PAPER];
  return orientation === "landscape" ? { width: size.height, height: size.width } : { width: size.width, height: size.height };
}

/**
 * 解析打印区域（缺省 = 已用区域），并裁剪到 2000 行 × 200 列上限。
 * 返回 0-based 闭区间与裁剪 warnings。
 */
export function resolvePrintArea(sheet: SheetTab, setup?: PrintSetup): {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
  area: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  let startRow = 0;
  let startCol = 0;
  let endRow = 0;
  let endCol = 0;
  const rawArea = setup?.area;
  const parsed = rawArea
    ? parseSheetRange(rawArea, {
        rowCount: sheet.rowCount,
        colCount: sheet.colCount,
        sheetNames: [sheet.name],
        defaultSheet: sheet.name,
        allowWholeColumn: false,
        allowWholeRow: false,
      })
    : undefined;
  if (parsed?.ok) {
    startRow = parsed.range.startRow;
    startCol = parsed.range.startCol;
    endRow = Math.min(parsed.range.endRow, sheet.rowCount - 1);
    endCol = Math.min(parsed.range.endCol, sheet.colCount - 1);
  } else {
    const used = usedBounds(sheet);
    endRow = Math.min(used.maxRow, sheet.rowCount - 1);
    endCol = Math.min(used.maxCol, sheet.colCount - 1);
  }
  if (endRow < startRow) endRow = startRow;
  if (endCol < startCol) endCol = startCol;
  if (endRow - startRow + 1 > PRINT_MAX_AREA_ROWS) {
    endRow = startRow + PRINT_MAX_AREA_ROWS - 1;
    warnings.push(`打印区域超过 ${PRINT_MAX_AREA_ROWS} 行，预览只计算前 ${PRINT_MAX_AREA_ROWS} 行`);
  }
  if (endCol - startCol + 1 > PRINT_MAX_AREA_COLS) {
    endCol = startCol + PRINT_MAX_AREA_COLS - 1;
    warnings.push(`打印区域超过 ${PRINT_MAX_AREA_COLS} 列，预览只计算前 ${PRINT_MAX_AREA_COLS} 列`);
  }
  return {
    startRow,
    endRow,
    startCol,
    endCol,
    area: formatRange({ startRow, startCol, endRow, endCol }),
    warnings,
  };
}

/**
 * 计算打印分页（纯函数，可单测）。
 *
 * - `printSetup` 显式传入时优先；不传/undefined 时用 `sheet.printSetup`；两者都空 = 默认设置。
 * - 返回每页的分页切片（页码 / 主体区域 / 重复标题行与列）、每页行列数、总页数与 warnings。
 */
export function buildPrintPages(
  workbook: WorkbookContent,
  sheet: SheetTab,
  printSetup?: PrintSetup,
): PrintPages {
  // workbook 参数保留给未来跨表打印（连续打印多张工作表）扩展；当前分页只依赖单表。
  void workbook;
  const normalized = normalizePrintSetup(printSetup ?? sheet.printSetup, sheet) ?? {};
  const warnings: string[] = [];
  const areaInfo = resolvePrintArea(sheet, normalized);
  warnings.push(...areaInfo.warnings);
  const { startRow, startCol, endRow, endCol } = areaInfo;

  const requestedTitleRows = normalized.titles?.rows ?? 0;
  const requestedTitleCols = normalized.titles?.cols ?? 0;
  const areaRows = endRow - startRow + 1;
  const areaCols = endCol - startCol + 1;
  // 重复标题至少给主体留 1 行/1 列，否则整页都是表头（Excel 也不允许全页标题）。
  const titleRowCount = Math.max(0, Math.min(requestedTitleRows, areaRows - 1, MAX_PRINT_TITLE_ROWS));
  const titleColCount = Math.max(0, Math.min(requestedTitleCols, areaCols - 1, MAX_PRINT_TITLE_COLS));
  if (requestedTitleRows > titleRowCount) {
    warnings.push(`顶端标题行最多重复 ${titleRowCount} 行（区域共 ${areaRows} 行），已收敛`);
  }
  if (requestedTitleCols > titleColCount) {
    warnings.push(`左端标题列最多重复 ${titleColCount} 列（区域共 ${areaCols} 列），已收敛`);
  }

  const bodyRowStart = startRow + titleRowCount;
  const bodyColStart = startCol + titleColCount;
  const bodyRows = Math.max(1, endRow - bodyRowStart + 1);
  const bodyCols = Math.max(1, endCol - bodyColStart + 1);

  const paper = normalized.paper ?? PRINT_DEFAULT_PAPER;
  const orientation = normalized.orientation ?? PRINT_DEFAULT_ORIENTATION;
  const margins = normalized.margins ?? PRINT_DEFAULT_MARGINS;
  const theme = normalized.theme ?? PRINT_DEFAULT_THEME;
  const size = paperSize(paper, orientation);
  const margin = PRINT_MARGIN_PRESETS_MM[margins];
  const printableWidth = Math.max(10, size.width - margin.left - margin.right);
  const printableHeight = Math.max(10, size.height - margin.top - margin.bottom);

  // 缩放：数字百分比直接用；"fit" 按页宽缩放到 ≤100%（不低于 50%，低于下限时给 warning）。
  const scaleInput: PrintScale = normalized.scale ?? PRINT_DEFAULT_SCALE;
  let scalePercent = PRINT_DEFAULT_SCALE;
  if (scaleInput === "fit") {
    const contentWidth = bodyCols * PRINT_COL_WIDTH_MM;
    // 必须向下取整，保证「按页宽缩放」后整行真的放得下一页（四舍五入会多出 0.5% 溢出）。
    scalePercent = Math.max(PRINT_MIN_SCALE, Math.min(100, Math.floor((printableWidth / Math.max(1, contentWidth)) * 100)));
    if (scalePercent === PRINT_MIN_SCALE && contentWidth * (PRINT_MIN_SCALE / 100) > printableWidth) {
      warnings.push(`内容宽度超过页宽，「按页宽缩放」已到下限 ${PRINT_MIN_SCALE}%，将分成多页显示`);
    }
  } else {
    scalePercent = clampInt(scaleInput, PRINT_MIN_SCALE, PRINT_MAX_SCALE);
  }

  const scaledColWidth = (PRINT_COL_WIDTH_MM * scalePercent) / 100;
  const scaledRowHeight = (PRINT_ROW_HEIGHT_MM * scalePercent) / 100;
  let colsPerPage = Math.max(1, Math.min(bodyCols, Math.floor(printableWidth / scaledColWidth)));
  let rowsPerPage = Math.max(1, Math.min(bodyRows, Math.floor(printableHeight / scaledRowHeight)));
  // 极端情况下（超窄纸张 / 200% 缩放）至少每页 1 行 1 列。
  colsPerPage = Math.max(1, colsPerPage);
  rowsPerPage = Math.max(1, rowsPerPage);

  const colPages = Math.max(1, Math.ceil(bodyCols / colsPerPage));
  const rowPages = Math.max(1, Math.ceil(bodyRows / rowsPerPage));
  const pageCount = rowPages * colPages;
  const titleRows = Array.from({ length: titleRowCount }, (_, index) => startRow + index);
  const titleCols = Array.from({ length: titleColCount }, (_, index) => startCol + index);
  const headerRange =
    titleRowCount > 0 || titleColCount > 0
      ? formatRange({
          startRow: startRow,
          endRow: startRow + Math.max(0, titleRowCount - 1),
          startCol: startCol,
          endCol: startCol + Math.max(0, titleColCount - 1),
        })
      : undefined;

  const pages: PrintPageSlice[] = [];
  for (let rowPage = 0; rowPage < rowPages && pages.length < MAX_PRINT_PAGES; rowPage += 1) {
    for (let colPage = 0; colPage < colPages && pages.length < MAX_PRINT_PAGES; colPage += 1) {
      const pageRowStart = bodyRowStart + rowPage * rowsPerPage;
      const pageColStart = bodyColStart + colPage * colsPerPage;
      const pageRowEnd = Math.min(endRow, pageRowStart + rowsPerPage - 1);
      const pageColEnd = Math.min(endCol, pageColStart + colsPerPage - 1);
      const pageIndex = pages.length + 1;
      pages.push({
        pageIndex,
        rowStart: pageRowStart,
        rowEnd: pageRowEnd,
        colStart: pageColStart,
        colEnd: pageColEnd,
        range: formatRange({ startRow: pageRowStart, startCol: pageColStart, endRow: pageRowEnd, endCol: pageColEnd }),
        titleRows: [...titleRows],
        titleCols: [...titleCols],
        ...(headerRange ? { headerRange } : {}),
        pageLabel: `第 ${pageIndex} / ${pageCount} 页`,
      });
    }
  }
  if (pageCount > pages.length) {
    warnings.push(`分页预览超过 ${MAX_PRINT_PAGES} 页，只返回前 ${MAX_PRINT_PAGES} 页（共 ${pageCount} 页）`);
  }

  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    printSetup: normalized,
    area: areaInfo.area,
    paper,
    orientation,
    margins,
    theme,
    scale: scaleInput,
    scalePercent,
    gridlines: normalized.gridlines !== false,
    headers: normalized.headers !== false,
    pageNumbers: normalized.pageNumbers !== false,
    titleRowCount,
    titleColCount,
    bodyRows,
    bodyCols,
    rowsPerPage,
    colsPerPage,
    rowPages,
    colPages,
    pageCount,
    pages,
    truncated: warnings.length > 0,
    warnings,
  };
}

/** 打印区域列标签（A、B、…），供前端预览缩略图的列标题使用。 */
export function printColumnLabels(page: PrintPageSlice): string[] {
  return [...page.titleCols, ...Array.from({ length: page.colEnd - page.colStart + 1 }, (_, index) => page.colStart + index)]
    .sort((left, right) => left - right)
    .map((index) => colLabel(index));
}

/** 打印页的行号（1 起），供前端预览缩略图使用。 */
export function printRowNumbers(page: PrintPageSlice): number[] {
  return [
    ...page.titleRows,
    ...Array.from({ length: page.rowEnd - page.rowStart + 1 }, (_, index) => page.rowStart + index),
  ].sort((left, right) => left - right).map((index) => index + 1);
}

// 便于前端/测试直接引用同一套上限（原样从 model.ts 再导出）。
export {
  MAX_PRINT_PAGES,
  PRINT_MAX_AREA_COLS,
  PRINT_MAX_AREA_ROWS,
  PRINT_MAX_SCALE,
  PRINT_MIN_SCALE,
} from "./model.js";
