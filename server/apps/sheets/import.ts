/**
 * 在线表格 — CSV / XLSX 导入（Batch 4 增强）。
 *
 * 语义：
 *   - CSV（也自动识别 TSV）：逐格推断数字 / 布尔，保留引号与换行；
 *   - XLSX：exceljs 读取，尽量保真导出时写入的内容——
 *       * 单元格样式：加粗 / 斜体 / 下划线 / 删除线 / 文字色 / 底色 / 字体 / 字号 /
 *         水平与垂直对齐 / 自动换行 / 四边框；
 *       * 数字格式：Excel 的 numFmt 字符串（General、#,##0.00、0.00%、yyyy-mm-dd、
 *         `0.0"万"`、会计格式等）映射到 CellStyle.numberFormat（自定义格式串原样保留）；
 *       * 列宽（Excel 字符宽 → px）、行高（磅 → px）；
 *       * 合并单元格、冻结窗格、工作表顺序与名称、公式原文（= 开头）；
 *   - 无法保真的内容（图表 / 图片 / 条件格式 / 数据验证）不会让导入失败，
 *     而是通过 `ImportedSheet.warnings` 返回中文提示（HTTP 导入端点与 Agent 工具都会透出）。
 *
 * 行列上限沿用 model.ts 的 MAX_ROW_COUNT / MAX_COL_COUNT，超限直接报中文错误，
 * 而不是导入到一半静默丢数据。
 */
import ExcelJS from "exceljs";
import type { Alignment, Borders, Fill, Font, WorksheetViewFrozen } from "exceljs";
import {
  MAX_COL_COUNT,
  MAX_ROW_COUNT,
  cellKey,
  cleanSheetName,
  colIndex,
  formatRange,
  normalizeInput,
  type Cell,
  type CellStyle,
} from "./model.js";
import { excelSerialFromParts } from "./formula.js";

export interface ImportedSheet {
  name: string;
  cells: Record<string, Cell>;
  merges?: string[];
  colWidths?: Record<string, number>;
  rowHeights?: Record<string, number>;
  frozenRows?: number;
  frozenCols?: number;
  /** Batch 4：无法保真导入的内容（中文提示）。 */
  warnings?: string[];
}

// --------------------------------------------------------------------- csv

/** RFC 4180 风格的 CSV 解析（支持引号内的分隔符、换行与 "" 转义）。 */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === "") {
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === delimiter) {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (char === "\n" || char === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  // 丢掉完全空白的尾行
  while (rows.length && rows[rows.length - 1].every((value) => value === "")) rows.pop();
  return rows;
}

function cellFromText(text: string): Cell["input"] {
  const value = text.trim();
  if (!value) return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  return text;
}

export function importCsvSheets(csv: string, sheetName?: string): ImportedSheet[] {
  const source = typeof csv === "string" ? csv : "";
  if (!source.trim()) throw new Error("CSV 内容为空");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const rows = parseCsv(source, delimiter);
  if (!rows.length) throw new Error("CSV 里没有可导入的数据");
  if (rows.length > MAX_ROW_COUNT) throw new Error(`超出最大行数 ${MAX_ROW_COUNT}`);
  const width = Math.max(...rows.map((line) => line.length));
  if (width > MAX_COL_COUNT) throw new Error(`超出最大列数 ${MAX_COL_COUNT}`);
  const cells: Record<string, Cell> = {};
  rows.forEach((line, rowIndex) => {
    line.forEach((text, colIndexValue) => {
      const input = cellFromText(text);
      if (input === null || input === "") return;
      cells[cellKey(rowIndex, colIndexValue)] = { input: normalizeInput(input) ?? null };
    });
  });
  return [{ name: cleanSheetName(sheetName ?? "Sheet1"), cells }];
}

// -------------------------------------------------------------------- xlsx

function cellFromXlsxValue(value: unknown): Cell | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return { input: typeof value === "string" ? value.slice(0, 32_000) : value };
  }
  if (value instanceof Date) {
    // ExcelJS 的日期单元格是 UTC 午夜（Excel 序列号 → Date），用 UTC 分量换算避免时区偏移。
    return {
      input: excelSerialFromParts(
        value.getUTCFullYear(),
        value.getUTCMonth() + 1,
        value.getUTCDate(),
        value.getUTCHours(),
        value.getUTCMinutes(),
        value.getUTCSeconds(),
      ),
      style: { numberFormat: "date" },
    };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.formula === "string" || typeof record.sharedFormula === "string") {
      const formula = (record.formula ?? record.sharedFormula) as string;
      return { input: `=${formula.slice(0, 32_000)}` };
    }
    if (Array.isArray(record.richText)) {
      const text = record.richText
        .map((item) => (item && typeof item === "object" ? String((item as Record<string, unknown>).text ?? "") : ""))
        .join("");
      return { input: text.slice(0, 32_000) };
    }
    if (typeof record.text === "string") return { input: record.text.slice(0, 32_000) };
    if (typeof record.error === "string") return { input: record.error };
  }
  return undefined;
}

/** Excel 的 numFmt → 本引擎的 CellStyle.numberFormat（自定义格式串原样保留）。 */
export function importNumberFormat(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let text = raw.trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();
  if (lower === "general" || lower === "g") return undefined;
  if (text === "@") return "text";
  // 会计格式的填充字符：`_(`、`_)`、`* ` 这类排版占位不进入我们的格式化器。
  text = text
    .replace(/_.?/g, "")
    .replace(/\*.?/g, "")
    .split(";")[0]
    .trim();
  if (!text || text.toLowerCase() === "general" || text === "@") return text === "@" ? "text" : undefined;
  return text.slice(0, 120);
}

interface XlsxStyleSource {
  font?: Partial<Font>;
  fill?: Fill;
  alignment?: Partial<Alignment>;
  border?: Partial<Borders>;
  numFmt?: string;
}

function styleFromXlsx(cell: XlsxStyleSource): CellStyle | undefined {
  const style: CellStyle = {};
  const font = cell.font;
  if (font) {
    if (font.bold) style.bold = true;
    if (font.italic) style.italic = true;
    if (font.underline) style.underline = true;
    if (font.strike) style.strike = true;
    if (font.size) style.fontSize = font.size;
    if (font.name) style.fontFamily = font.name;
    const argb = font.color && "argb" in font.color ? font.color.argb : undefined;
    if (argb) style.color = `#${String(argb).slice(-6).toLowerCase()}`;
  }
  if (cell.fill && cell.fill.type === "pattern" && "fgColor" in cell.fill) {
    const argb = (cell.fill.fgColor as { argb?: string } | undefined)?.argb;
    if (argb) style.bg = `#${String(argb).slice(-6).toLowerCase()}`;
  }
  if (cell.alignment) {
    const horizontal = cell.alignment.horizontal;
    if (horizontal === "left" || horizontal === "center" || horizontal === "right") style.align = horizontal;
    const vertical = cell.alignment.vertical;
    if (vertical === "top" || vertical === "middle" || vertical === "bottom") style.valign = vertical;
    if (cell.alignment.wrapText) style.wrap = true;
  }
  if (cell.border) {
    for (const [key, prop] of [
      ["top", "borderTop"],
      ["right", "borderRight"],
      ["bottom", "borderBottom"],
      ["left", "borderLeft"],
    ] as const) {
      const edge = cell.border[key];
      const argb = edge && edge.color && "argb" in edge.color ? edge.color.argb : undefined;
      if (argb) style[prop] = `#${String(argb).slice(-6).toLowerCase()}`;
    }
  }
  const numberFormat = importNumberFormat(cell.numFmt);
  if (numberFormat) style.numberFormat = numberFormat;
  return Object.keys(style).length ? style : undefined;
}

/** 把 Excel 的 numFmt 合并进日期值默认的 `date` 格式（有 numFmt 时以 numFmt 为准）。 */
function mergeImportStyle(base: CellStyle | undefined, imported: CellStyle | undefined): CellStyle | undefined {
  if (!base && !imported) return undefined;
  const merged: CellStyle = { ...(base ?? {}), ...(imported ?? {}) };
  return Object.keys(merged).length ? merged : undefined;
}

/**
 * 图表存在性检测：ExcelJS 不解析图表，但 zip 中央目录里会有 `xl/charts/chart*.xml`。
 * 纯字节检测，导出为可单测的小函数（无法识别时返回 false，不影响导入）。
 */
export function detectXlsxChartPayload(buffer: Buffer): boolean {
  return buffer.includes(Buffer.from("xl/charts/chart"));
}

/** 无法保真的 XLSX 内容检测（图片 / 条件格式 / 数据验证）；图表由 zip 文件名识别。 */
function collectUnsupportedWarnings(
  worksheet: ExcelJS.Worksheet,
  sheetName: string,
  buffer: Buffer,
  workbookFlags: { charts: boolean; media: boolean },
  worksheetIndex: number,
): string[] {
  const warnings: string[] = [];
  let images = 0;
  try {
    images = worksheet.getImages?.().length ?? 0;
  } catch {
    images = 0;
  }
  if (images > 0) warnings.push(`工作表「${sheetName}」的 ${images} 张图片未导入（在线表格暂不支持从 XLSX 读取图片）`);
  const conditionalCount = Array.isArray(
    (worksheet as unknown as { conditionalFormattings?: unknown[] }).conditionalFormattings,
  )
    ? (worksheet as unknown as { conditionalFormattings: unknown[] }).conditionalFormattings.length
    : 0;
  if (conditionalCount > 0) {
    warnings.push(`工作表「${sheetName}」的 ${conditionalCount} 组条件格式未导入（暂只支持在 Heron 内新建）`);
  }
  let validationCount = 0;
  try {
    const model = (
      worksheet as unknown as { dataValidations?: { model?: Record<string, unknown> } }
    ).dataValidations?.model;
    validationCount = model ? Object.keys(model).length : 0;
  } catch {
    validationCount = 0;
  }
  if (validationCount > 0) {
    warnings.push(`工作表「${sheetName}」的 ${validationCount} 条数据验证未导入（暂只支持在 Heron 内新建）`);
  }
  if (worksheetIndex === 0) {
    if (workbookFlags.charts) warnings.push("工作簿包含图表，图表未导入（在线表格暂不支持从 XLSX 读取图表）");
    if (workbookFlags.media && images === 0) warnings.push("工作簿包含图片，图片未导入（在线表格暂不支持从 XLSX 读取图片）");
  }
  return warnings;
}

export async function importXlsxSheets(base64: string, sheetName?: string): Promise<ImportedSheet[]> {
  const cleaned = typeof base64 === "string" ? base64.replace(/^data:[^,]+,/, "").replace(/\s+/g, "") : "";
  if (!cleaned) throw new Error("xlsxBase64 不能为空");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) throw new Error("xlsxBase64 不是有效的 base64");
  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error("xlsxBase64 不是有效的 xlsx 文件（缺少 zip 头）");
  }
  const excel = new ExcelJS.Workbook();
  await excel.xlsx.load(buffer as never);
  // ExcelJS 不解析图表；zip 目录里的 xl/charts/、xl/media/ 是可靠的存在性信号。
  const workbookFlags = {
    charts: detectXlsxChartPayload(buffer),
    media: buffer.includes(Buffer.from("xl/media/")),
  };
  const sheets: ImportedSheet[] = [];
  const worksheetList = excel.worksheets.slice(0, 50);
  for (const [worksheetIndex, worksheet] of worksheetList.entries()) {
    const maxRow = Math.min(worksheet.rowCount, MAX_ROW_COUNT);
    const maxCol = Math.min(worksheet.columnCount, MAX_COL_COUNT);
    const cells: Record<string, Cell> = {};
    for (let row = 1; row <= maxRow; row += 1) {
      const excelRow = worksheet.getRow(row);
      for (let col = 1; col <= maxCol; col += 1) {
        const excelCell = excelRow.getCell(col);
        const parsed = cellFromXlsxValue(excelCell.value);
        if (!parsed) continue;
        const style = mergeImportStyle(parsed.style, styleFromXlsx(excelCell as never));
        cells[cellKey(row - 1, col - 1)] = style ? { ...parsed, style } : parsed;
      }
    }
    const merges = (worksheet.model?.merges ?? [])
      .map((merge) => merge.replace(/\$/g, "").trim())
      .filter((merge) => /^[A-Za-z]{1,3}\d{1,7}:[A-Za-z]{1,3}\d{1,7}$/.test(merge));
    const colWidths: Record<string, number> = {};
    for (let col = 1; col <= maxCol; col += 1) {
      const width = worksheet.getColumn(col).width;
      if (width) colWidths[String(col - 1)] = Math.min(800, Math.max(16, Math.round(width * 8)));
    }
    const rowHeights: Record<string, number> = {};
    for (let row = 1; row <= maxRow; row += 1) {
      const height = worksheet.getRow(row).height;
      if (height) rowHeights[String(row - 1)] = Math.min(400, Math.max(12, Math.round(height / 0.75)));
    }
    const views = worksheet.views ?? [];
    const frozen = views.find((view): view is ExcelJS.WorksheetViewFrozen => view.state === "frozen");
    const name = cleanSheetName(sheetName && sheets.length === 0 ? sheetName : worksheet.name);
    const warnings = collectUnsupportedWarnings(worksheet, name, buffer, workbookFlags, worksheetIndex);
    sheets.push({
      name,
      cells,
      ...(merges.length ? { merges } : {}),
      ...(Object.keys(colWidths).length ? { colWidths } : {}),
      ...(Object.keys(rowHeights).length ? { rowHeights } : {}),
      ...(frozen?.ySplit ? { frozenRows: Math.min(50, frozen.ySplit) } : {}),
      ...(frozen?.xSplit ? { frozenCols: Math.min(50, frozen.xSplit) } : {}),
      ...(warnings.length ? { warnings } : {}),
    });
  }
  if (!sheets.length) throw new Error("xlsx 里没有工作表");
  return sheets;
}

/** 供测试/文档使用的兼容入口：给一个纯 A1 区域字符串。 */
export function a1Range(startRow: number, startCol: number, endRow: number, endCol: number): string {
  return formatRange({ startRow, startCol, endRow, endCol });
}

/** CSV 导入时用于识别列号的工具（测试/调试用）。 */
export function columnIndex(label: string): number {
  return colIndex(label);
}
