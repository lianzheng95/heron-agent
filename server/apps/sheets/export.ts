/**
 * 在线表格 — 导入与导出。
 *
 * 导出格式与语义：
 *   - xlsx：exceljs，保留公式（formula + 计算缓存值）、样式、合并、冻结、列宽行高；
 *     **Batch 8：图表由 `xlsx-charts.ts` 在 exceljs 产出 buffer 之后做 OOXML 后处理，
 *     写成 Excel 原生图表部件（chart/drawing/rels/Content-Type），可用 Excel 刷新数据；
 *     趋势线/数据表、漏斗/仪表盘/树状的降级、超过 50 个图表的截断会进 warnings；
 *     **Batch 11：透视表由 `xlsx-pivots.ts` 继续做 OOXML 后处理，写成 Excel 原生透视表
 *     （每表一个新工作表 + pivotCacheDefinition/pivotCacheRecords/pivotTable 部件，
 *     `refreshOnLoad=1`；计算字段无法原生映射、≤10 个透视表、≤5000 行缓存会进 warnings）；
 *   - csv / tsv：首个（或指定）工作表的「显示值」（公式已计算、按 numberFormat 渲染），
 *     CSV 带 UTF-8 BOM，方便 Windows Excel 直接打开中文；
 *   - html：自包含静态表格（内联样式、合并单元格），可直接分享/打印；
 *   - json：完整工作簿 + 计算值，适合脚本和 Agent 消费。
 *
 * 导入：
 *   - csv（也自动识别 TSV）：逐格推断数字 / 布尔 / 公式，保留引号与换行；
 *   - xlsxBase64：exceljs 读取公式、样式、合并、宽高、冻结窗格。
 *
 * 行列上限沿用 model.ts 的 MAX_ROW_COUNT / MAX_COL_COUNT，超限直接报中文错误，
 * 而不是导入到一半静默丢数据。
 */
import ExcelJS from "exceljs";
import type {
  Alignment,
  Borders,
  CellIsOperators,
  Comment as ExcelComment,
  ConditionalFormattingRule,
  Cvfo,
  DataValidation as ExcelDataValidation,
  Fill,
  Font,
  IconSetTypes,
  Style,
  WorksheetViewFrozen,
} from "exceljs";
import {
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  MAX_COL_COUNT,
  MAX_ROW_COUNT,
  cellKey,
  cleanSheetName,
  colIndex,
  colLabel,
  formatRange,
  groupLevel,
  normalizeInput,
  parseCellRef,
  parseSheetRange,
  rangeArea,
  sheetFilterConditions,
  sheetVisibilitySummary,
  usedBounds,
  type Cell,
  type CellRange,
  type CellStyle,
  type CFIconSetId,
  type CFThreshold,
  type ConditionalFormatRule,
  type DataValidation,
  type SheetTab,
  type SheetTableRange,
  type SheetTableStyleId,
  type WorkbookContent,
} from "./model.js";
import {
  createEvaluator,
  excelSerialFromParts,
  formatDisplayValue,
  isFormulaError,
} from "./formula.js";
import { SheetsError } from "./service.js";
import { postProcessXlsxCharts } from "./xlsx-charts.js";
import { postProcessXlsxPivots } from "./xlsx-pivots.js";
import { safeFileName } from "../util.js";

// ------------------------------------------------------------------- shared

export type SheetExportFormat = "xlsx" | "csv" | "tsv" | "html" | "json";

export interface ExportFile {
  buffer: Buffer;
  filename: string;
  mime: string;
  /**
   * 导出过程中被跳过/降级的内容（如 XLSX 趋势线/数据表、迷你图、筛选、非法条件格式规则、
   * 超过 50 个图表的截断、超过 10 个透视表的截断与计算字段降级），以及图表/透视表后处理
   * 失败时的回退说明。
   * HTTP 路由会放进 `X-Export-Warnings` 响应头，调用方 decode 后即可展示。
   */
  warnings?: string[];
}

const FORMAT_INFO: Record<SheetExportFormat, { ext: string; mime: string }> = {
  xlsx: { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  csv: { ext: "csv", mime: "text/csv; charset=utf-8" },
  tsv: { ext: "tsv", mime: "text/tab-separated-values; charset=utf-8" },
  html: { ext: "html", mime: "text/html; charset=utf-8" },
  json: { ext: "json", mime: "application/json; charset=utf-8" },
};

export function isSheetExportFormat(value: unknown): value is SheetExportFormat {
  return typeof value === "string" && value in FORMAT_INFO;
}

function textValue(value: unknown): string {
  if (isFormulaError(value)) return value.code;
  return formatDisplayValue(value as never);
}

function findExportSheet(workbook: WorkbookContent, sheetRef?: string): SheetTab {
  const sheet = sheetRef
    ? workbook.sheets.find((candidate) => candidate.id === sheetRef) ??
      workbook.sheets.find((candidate) => candidate.name.toLowerCase() === sheetRef.toLowerCase())
    : workbook.sheets[0];
  if (!sheet) throw new SheetsError(404, "invalid_sheet", `工作表不存在：${sheetRef ?? ""}`);
  return sheet;
}

/** CSV/TSV 字段转义。 */
function escapeDelimited(value: string, delimiter: string): string {
  if (value.includes('"') || value.includes(delimiter) || /[\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** 导出时使用的实际区域（含合并/表格格式/spill 溢出区域），空表返回一个空单元格。 */
function exportBounds(sheet: SheetTab, spillBounds?: { maxRow: number; maxCol: number }): { rows: number; cols: number } {
  const bounds = usedBounds(sheet);
  let maxRow = Math.max(bounds.maxRow, spillBounds?.maxRow ?? -1);
  let maxCol = Math.max(bounds.maxCol, spillBounds?.maxCol ?? -1);
  for (const table of sheet.tableRanges ?? []) {
    const parsed = parseSheetRange(table.range, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    maxRow = Math.max(maxRow, parsed.range.endRow);
    maxCol = Math.max(maxCol, parsed.range.endCol);
  }
  return { rows: Math.max(1, maxRow + 1), cols: Math.max(1, maxCol + 1) };
}

function displayAt(evaluator: ReturnType<typeof createEvaluator>, sheet: SheetTab, row: number, col: number): string {
  const ref = cellKey(row, col);
  return evaluator.describeCell(sheet, ref).display;
}

// --------------------------------------------------------------------- xlsx

const COLOR_HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/;

function toArgb(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const text = color.trim();
  if (COLOR_HEX.test(text)) {
    let hex = text.slice(1);
    if (hex.length === 3) hex = hex.split("").map((char) => char + char).join("");
    if (hex.length === 8) return hex.toUpperCase();
    return `FF${hex.toUpperCase()}`;
  }
  const rgb = COLOR_RGB.exec(text);
  if (rgb) {
    const [red, green, blue] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    const toHex = (value: number): string => Math.min(255, Math.max(0, value)).toString(16).padStart(2, "0");
    return `FF${toHex(red)}${toHex(green)}${toHex(blue)}`.toUpperCase();
  }
  return undefined;
}

// ------------------------------------------- xlsx: table ranges（Batch 3）

export interface TableStylePalette {
  headerBg: string;
  headerColor: string;
  bandBg: string;
  borderColor: string;
  /** dark 预设正文底色与文字色（其它预设正文透明 = 白底）。 */
  bodyBg?: string;
  bodyColor?: string;
}

/** 套用表格格式的 5 套预设（前端 sheets.css / utils.ts 使用同一组颜色）。 */
export const TABLE_STYLE_PALETTE: Record<SheetTableStyleId, TableStylePalette> = {
  blue: { headerBg: "#2f6fdd", headerColor: "#ffffff", bandBg: "#eef4ff", borderColor: "#a9c4f0" },
  green: { headerBg: "#1f9d63", headerColor: "#ffffff", bandBg: "#e9f7f0", borderColor: "#a9dcc4" },
  orange: { headerBg: "#e8872e", headerColor: "#ffffff", bandBg: "#fdf1e3", borderColor: "#f0c896" },
  gray: { headerBg: "#5b6570", headerColor: "#ffffff", bandBg: "#f1f3f5", borderColor: "#c5ccd3" },
  dark: {
    headerBg: "#1f2937",
    headerColor: "#ffffff",
    bandBg: "#374151",
    borderColor: "#111827",
    bodyBg: "#2b3442",
    bodyColor: "#f3f4f6",
  },
};

/**
 * 套用表格格式的单元格视觉（纯函数）：表头行/列底色加粗、隔行/隔列底色、整块边框。
 * 渲染与 XLSX 导出共用同一套规则（前端 utils.ts 的 tableRangeCellStyle 与之保持一致）。
 */
export function tableRangeCellStyle(table: SheetTableRange, rowOffset: number, colOffset: number): CellStyle {
  const palette = TABLE_STYLE_PALETTE[table.style] ?? TABLE_STYLE_PALETTE.blue;
  const style: CellStyle = {
    borderTop: palette.borderColor,
    borderRight: palette.borderColor,
    borderBottom: palette.borderColor,
    borderLeft: palette.borderColor,
  };
  const headerRow = table.headerRow !== false && rowOffset === 0;
  const headerColumn = table.headerColumn === true && colOffset === 0;
  if (headerRow || headerColumn) {
    style.bg = palette.headerBg;
    style.color = palette.headerColor;
    style.bold = true;
    return style;
  }
  const banded =
    (table.bandedRows !== false && rowOffset % 2 === 1) || (table.bandedColumns === true && colOffset % 2 === 1);
  if (banded) {
    style.bg = palette.bandBg;
  } else if (palette.bodyBg) {
    style.bg = palette.bodyBg;
  }
  // 深色预设的正文文字色（隔行/非隔行都保持浅色）。
  if (palette.bodyColor) style.color = palette.bodyColor;
  return style;
}

function mergeExcelStyles(base: Style | undefined, patch: Partial<Style>): Style {
  const current = (base ?? {}) as Style;
  return {
    ...current,
    ...patch,
    ...(current.font || patch.font ? { font: { ...(current.font ?? {}), ...(patch.font ?? {}) } } : {}),
    ...(current.border || patch.border ? { border: { ...(current.border ?? {}), ...(patch.border ?? {}) } } : {}),
    ...(patch.fill ? { fill: patch.fill } : {}),
  } as Style;
}

/** 把套用表格格式写成单元格样式（ExcelJS 没有 ListObject 写入能力，按样式还原视觉）。 */
function addTableRanges(worksheet: ExcelJS.Worksheet, sheet: SheetTab): void {
  for (const table of sheet.tableRanges ?? []) {
    const parsed = parseSheetRange(table.range, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    for (let row = parsed.range.startRow; row <= parsed.range.endRow; row += 1) {
      for (let col = parsed.range.startCol; col <= parsed.range.endCol; col += 1) {
        const visual = excelStyle(tableRangeCellStyle(table, row - parsed.range.startRow, col - parsed.range.startCol));
        if (!Object.keys(visual).length) continue;
        const excelCell = worksheet.getCell(row + 1, col + 1);
        excelCell.style = mergeExcelStyles(excelCell.style as Style | undefined, visual);
      }
    }
  }
}

/** 预设别名 → Excel 格式码（自定义格式串原样透传）。 */
const EXCEL_FORMAT_ALIASES: Record<string, string> = {
  integer: "0",
  decimal1: "0.0",
  decimal2: "0.00",
  thousands: "#,##0",
  thousands2: "#,##0.00",
  percent1: "0.0%",
  percent2: "0.00%",
  rmb: "¥#,##0",
  rmb2: "¥#,##0.00",
  shortdate: "m/d/yyyy",
  datetime: "yyyy-mm-dd hh:mm",
  time: "hh:mm:ss",
  wan: '0.0"万"',
};

/** numberFormat → Excel 内置格式码；自定义格式原样透传。 */
export function excelNumberFormat(format: string | undefined): string | undefined {
  if (!format) return undefined;
  const text = format.trim();
  const lower = text.toLowerCase();
  switch (lower) {
    case "general":
      return "General";
    case "text":
      return "@";
    case "number":
      return "#,##0.00";
    case "percent":
      return "0.00%";
    case "currency":
      return "¥#,##0.00";
    case "date":
      return "yyyy-mm-dd";
    default:
      return EXCEL_FORMAT_ALIASES[lower] ?? text;
  }
}

function excelStyle(style: CellStyle | undefined): Partial<Style> {
  if (!style) return {};
  const font: Partial<Font> = {};
  if (style.bold) font.bold = true;
  if (style.italic) font.italic = true;
  if (style.underline) font.underline = true;
  if (style.strike) font.strike = true;
  const color = toArgb(style.color);
  if (color) font.color = { argb: color };
  if (style.fontSize) font.size = style.fontSize;
  if (style.fontFamily) font.name = style.fontFamily;
  const fillColor = toArgb(style.bg);
  const fill: Fill | undefined = fillColor
    ? { type: "pattern", pattern: "solid", fgColor: { argb: fillColor } }
    : undefined;
  const alignment: Partial<Alignment> = {};
  if (style.align) alignment.horizontal = style.align;
  if (style.valign) alignment.vertical = style.valign;
  if (style.wrap) alignment.wrapText = true;
  const borderColor = (value: string | undefined): { style: "thin"; color: { argb: string } } | undefined => {
    const argb = toArgb(value);
    return argb ? { style: "thin", color: { argb } } : undefined;
  };
  const borders: Partial<Borders> = {};
  const top = borderColor(style.borderTop);
  const right = borderColor(style.borderRight);
  const bottom = borderColor(style.borderBottom);
  const left = borderColor(style.borderLeft);
  if (top) borders.top = top;
  if (right) borders.right = right;
  if (bottom) borders.bottom = bottom;
  if (left) borders.left = left;
  const result: Partial<Style> = {};
  if (Object.keys(font).length) result.font = font;
  if (fill) result.fill = fill;
  if (Object.keys(alignment).length) result.alignment = alignment;
  if (Object.keys(borders).length) result.border = borders;
  const numFmt = excelNumberFormat(style.numberFormat);
  if (numFmt) result.numFmt = numFmt;
  return result;
}

// ------------------------------------------- xlsx: conditional formats / DV

/** 条件格式只导出视觉样式（字体/颜色/边框），与模型里的白名单一致。 */
function conditionalExcelStyle(style: CellStyle | undefined): Partial<Style> | undefined {
  if (!style) return undefined;
  const visual: CellStyle = {};
  for (const key of [
    "bold",
    "italic",
    "underline",
    "strike",
    "color",
    "bg",
    "borderTop",
    "borderRight",
    "borderBottom",
    "borderLeft",
  ] as const) {
    if (style[key] !== undefined) (visual as Record<string, unknown>)[key] = style[key];
  }
  const excel = excelStyle(visual);
  return Object.keys(excel).length ? excel : undefined;
}

/** 比较值：数字字符串转数字（Excel 公式里数字比文本更稳）。 */
function conditionalValue(value: number | string | undefined): number | string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const text = value.trim();
  if (!text) return undefined;
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) {
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric;
  }
  return value;
}

function absoluteRangeRef(range: CellRange): string {
  const start = `$${colLabel(range.startCol)}$${range.startRow + 1}`;
  const end = `$${colLabel(range.endCol)}$${range.endRow + 1}`;
  return start === end ? start : `${start}:${end}`;
}

/** 阈值 → ExcelJS cfvo（数据条用 autoMin/autoMax，色阶/图标集用 min/max/percentile）。 */
function thresholdCfvo(threshold: CFThreshold | undefined, position: "min" | "mid" | "max"): Cvfo {
  if (!threshold) {
    if (position === "mid") return { type: "percentile", value: 50 };
    if (position === "min") return { type: "min" };
    return { type: "max" };
  }
  switch (threshold.type) {
    case "auto":
      if (position === "min") return { type: "autoMin" };
      if (position === "max") return { type: "autoMax" };
      return { type: "percentile", value: 50 };
    case "min":
      return { type: "min" };
    case "max":
      return { type: "max" };
    case "percent":
      return { type: "percent", value: threshold.value ?? 0 };
    case "percentile":
      return { type: "percentile", value: threshold.value ?? 0 };
    default:
      return { type: "num", value: threshold.value ?? 0 };
  }
}

const EXCEL_ICON_SETS: Record<CFIconSetId, IconSetTypes> = {
  arrows3: "3Arrows",
  traffic3: "3TrafficLights1",
  arrows4: "4Arrows",
  // Batch 9：5 箭头 / 5 星 / 3 旗标 / 4 交通灯（Excel 经典图标集全部支持）。
  arrows5: "5Arrows",
  ratings5: "5Rating",
  flags3: "3Flags",
  traffic4: "4TrafficLights",
};

/**
 * 单条条件格式规则 → ExcelJS 规则。返回 undefined 表示无法映射（调用方记 warning）。
 *   cellIs      → type:"cellIs" + operator + formulae
 *   textContains→ type:"containsText"（ExcelJS 会生成 SEARCH 公式）
 *   duplicate   → type:"expression"，公式 COUNTIF(区域, 左上角单元格)>1
 *   dataBar     → 数据条（min/max 阈值 + 正值色）；Batch 9：方向/实心/边框/负值色
 *                 写在 x14 扩展里（ExcelJS 只在 gradient=false 时写 x14，故这些设置会把
 *                 数据条按实心写入并在需要时给 warning）
 *   colorScale  → 2/3 色色阶
 *   iconSet     → 3/4/5 图标集（Excel 经典图标集）
 *   rank        → top10（Excel 原生的前/后 N 项；Batch 9 percent=true → 前/后 N%）
 *   custom      → expression（公式按应用区域左上角相对语义，Excel 原样识别）
 */
function mapConditionalRule(
  rule: ConditionalFormatRule,
  style: Partial<Style> | undefined,
  range: CellRange,
  priority: number,
  warnings: string[],
  sheetName: string,
): ConditionalFormattingRule | undefined {
  if (rule.type === "dataBar") {
    const color = toArgb(rule.positiveColor) ?? "FF638EC6";
    const negativeArgb = toArgb(rule.negativeColor);
    const differentNegative = negativeArgb !== undefined && negativeArgb !== color;
    const wantsExtras = rule.direction === "rtl" || rule.border === true || differentNegative;
    const solid = rule.barStyle === "solid" || wantsExtras;
    const mapping: Record<string, unknown> = {
      type: "dataBar",
      cfvo: [thresholdCfvo(rule.min, "min"), thresholdCfvo(rule.max, "max")],
      color: { argb: color },
      gradient: !solid,
      priority,
      ...(solid ? { border: rule.border === true } : {}),
      ...(solid ? { direction: rule.direction === "rtl" ? "rightToLeft" : "leftToRight" } : {}),
      ...(solid && negativeArgb
        ? { negativeBarColorSameAsPositive: !differentNegative, negativeFillColor: { argb: negativeArgb } }
        : {}),
    };
    if (solid && rule.barStyle !== "solid") {
      warnings.push(
        `工作表「${sheetName}」的数据条方向/边框/负值色需要 Excel 的 x14 扩展，已把该数据条按实心写入 XLSX（渐变改为纯色，方向与边框随扩展写入）。`,
      );
    }
    if (!solid && differentNegative) {
      warnings.push(
        `工作表「${sheetName}」的数据条负值颜色未写入 XLSX（ExcelJS 限制），已使用正值色为主色。`,
      );
    }
    return mapping as unknown as ConditionalFormattingRule;
  }
  if (rule.type === "colorScale") {
    const colors = (rule.colors?.length ? rule.colors : ["#f8696b", "#ffeb84", "#63be7b"]).map((item) => ({
      argb: toArgb(item) ?? "FF638EC6",
    }));
    const cfvo: Cvfo[] =
      colors.length >= 3
        ? [thresholdCfvo(rule.min, "min"), thresholdCfvo(rule.mid, "mid"), thresholdCfvo(rule.max, "max")]
        : [thresholdCfvo(rule.min, "min"), thresholdCfvo(rule.max, "max")];
    return { type: "colorScale", cfvo, color: colors, priority };
  }
  if (rule.type === "iconSet") {
    const iconSet = EXCEL_ICON_SETS[rule.iconSet ?? "arrows3"] ?? "3Arrows";
    const thresholds = rule.thresholds?.length ? rule.thresholds : [33, 67];
    const isNumber = rule.thresholdType === "number";
    const cfvo: Cvfo[] = [{ type: isNumber ? "num" : "percent", value: 0 }];
    for (const threshold of thresholds) {
      cfvo.push({ type: isNumber ? "num" : "percent", value: threshold });
    }
    return { type: "iconSet", iconSet, cfvo, showValue: true, priority };
  }
  if (rule.type === "rank") {
    return {
      type: "top10",
      rank: rule.rank ?? 10,
      // Batch 9：percent=true 表示「前/后 N%」。
      percent: rule.percent === true,
      bottom: rule.rankDirection === "bottom",
      priority,
      ...(style ? { style } : {}),
    };
  }
  if (!style) return undefined;
  if (rule.type === "cellIs") {
    if (!rule.operator) return undefined;
    const value1 = conditionalValue(rule.value1);
    if (value1 === undefined) return undefined;
    const needsSecond = rule.operator === "between" || rule.operator === "notBetween";
    const value2 = needsSecond ? conditionalValue(rule.value2) : undefined;
    if (needsSecond && value2 === undefined) return undefined;
    return {
      type: "cellIs",
      operator: rule.operator as CellIsOperators,
      formulae: needsSecond ? [value1, value2] : [value1],
      priority,
      style,
    };
  }
  if (rule.type === "textContains") {
    if (!rule.text) return undefined;
    return { type: "containsText", operator: "containsText", text: rule.text, priority, style };
  }
  if (rule.type === "duplicate") {
    // 相对引用左上角单元格：Excel 会把公式按区域逐格平铺，从而实现「重复值」高亮。
    const topLeft = cellKey(range.startRow, range.startCol);
    return {
      type: "expression",
      formulae: [`COUNTIF(${absoluteRangeRef(range)},${topLeft})>1`],
      priority,
      style,
    };
  }
  if (rule.type === "custom") {
    const formula = (rule.formula ?? "").replace(/^=/, "");
    if (!formula) return undefined;
    return { type: "expression", formulae: [formula], priority, style };
  }
  return undefined;
}

/** 把一张表的条件格式写进 worksheet；priority 从 1 开始稳定递增（数组顺序即优先级）。 */
function addConditionalFormats(
  worksheet: ExcelJS.Worksheet,
  sheet: SheetTab,
  warnings: string[],
): void {
  const formats = sheet.conditionalFormats ?? [];
  if (!formats.length) return;
  let priority = 1;
  for (const format of formats) {
    const parsed = parseSheetRange(format.range, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) {
      warnings.push(`工作表「${sheet.name}」的条件格式区域无效（${format.range}），已跳过`);
      continue;
    }
    const rules: ConditionalFormattingRule[] = [];
    for (const rule of format.rules) {
      const style = conditionalExcelStyle(rule.style);
      const mapped = mapConditionalRule(rule, style, parsed.range, priority, warnings, sheet.name);
      if (!mapped) {
        warnings.push(
          `工作表「${sheet.name}」的条件格式规则无法映射到 XLSX（${format.range} / ${String(rule.type)}），已跳过`,
        );
        continue;
      }
      priority += 1;
      rules.push(mapped);
    }
    if (rules.length) worksheet.addConditionalFormatting({ ref: format.range, rules });
  }
}

const DEFAULT_VALIDATION_ERROR = "输入值不符合数据验证规则";

function validationOperatorText(validation: DataValidation): string {
  const label: Record<string, string> = {
    greaterThan: "大于",
    lessThan: "小于",
    equal: "等于",
    between: "介于",
    notBetween: "不介于",
  };
  const name = label[validation.operator ?? "equal"] ?? "等于";
  if (validation.operator === "between" || validation.operator === "notBetween") {
    return `${name} ${validation.value1} 和 ${validation.value2}`;
  }
  return `${name} ${validation.value1}`;
}

/** 数据验证 → ExcelJS dataValidation；返回 undefined 表示无法映射（调用方记 warning）。 */
function mapDataValidation(validation: DataValidation): ExcelDataValidation | undefined {
  const error = validation.message || DEFAULT_VALIDATION_ERROR;
  if (validation.type === "list") {
    const options = validation.values ?? [];
    if (!options.length) return undefined;
    const formula = `"${options.join(",").replace(/"/g, '""')}"`;
    // Excel 的列表公式上限 255 字符，超长时 Excel 会拒绝打开文件。
    if (formula.length > 255) return undefined;
    return {
      type: "list",
      allowBlank: true,
      formulae: [formula],
      showErrorMessage: true,
      errorTitle: "输入无效",
      error,
    };
  }
  if (validation.type === "number") {
    const value1 = validation.value1;
    if (value1 === undefined || !Number.isFinite(value1)) return undefined;
    const needsSecond = validation.operator === "between" || validation.operator === "notBetween";
    const formulae: number[] = [value1];
    if (needsSecond) {
      const value2 = validation.value2;
      if (value2 === undefined || !Number.isFinite(value2)) return undefined;
      formulae.push(value2);
    }
    const integral = formulae.every((value) => Number.isInteger(value));
    return {
      type: integral ? "whole" : "decimal",
      operator: validation.operator ?? "equal",
      formulae,
      allowBlank: true,
      showErrorMessage: true,
      errorTitle: "输入无效",
      error,
    };
  }
  const value1 = validation.value1;
  if (value1 === undefined || !Number.isFinite(value1)) return undefined;
  const needsSecond = validation.operator === "between" || validation.operator === "notBetween";
  const formulae: number[] = [value1];
  if (needsSecond) {
    const value2 = validation.value2;
    if (value2 === undefined || !Number.isFinite(value2)) return undefined;
    formulae.push(value2);
  }
  return {
    type: "textLength",
    operator: validation.operator ?? "equal",
    formulae,
    allowBlank: true,
    showErrorMessage: true,
    errorTitle: "输入无效",
    error,
  };
}

const MAX_CELL_VALIDATIONS = 5_000;

/** 把数据验证写进 worksheet：小区域逐格写入，大区域用范围 key 直接注册（避免 5 万格遍历）。 */
function addDataValidations(worksheet: ExcelJS.Worksheet, sheet: SheetTab, warnings: string[]): void {
  for (const validation of sheet.validations ?? []) {
    const parsed = parseSheetRange(validation.range, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) {
      warnings.push(`工作表「${sheet.name}」的数据验证区域无效（${validation.range}），已跳过`);
      continue;
    }
    const model = mapDataValidation(validation);
    if (!model) {
      warnings.push(
        `工作表「${sheet.name}」的数据验证无法映射到 XLSX（${validation.range} / ${validation.type}），已跳过`,
      );
      continue;
    }
    const range = parsed.range;
    const area = rangeArea(range);
    if (area <= MAX_CELL_VALIDATIONS) {
      for (let row = range.startRow; row <= range.endRow; row += 1) {
        for (let col = range.startCol; col <= range.endCol; col += 1) {
          worksheet.getCell(row + 1, col + 1).dataValidation = model;
        }
      }
      continue;
    }
    // ExcelJS 没有公开的「范围级」API；它的内部集合支持用区域 key 注册，
    // 写出时会优化成单个 sqref（例如 A1:A50000），比逐格设置快几个数量级。
    const store = (worksheet as unknown as {
      dataValidations?: { add: (address: string, value: unknown) => void };
    }).dataValidations;
    if (!store) {
      warnings.push(
        `工作表「${sheet.name}」的数据验证区域过大（${validation.range}），已跳过`,
      );
      continue;
    }
    store.add(formatRange(range), model);
  }
}

function xlsxSheetName(name: string, used: Set<string>): string {
  let base = name.replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "工作表";
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let index = 2; index < 999; index += 1) {
    const suffix = `(${index})`;
    const candidate = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return `工作表${used.size + 1}`;
}

// ---------------------------------------------------- xlsx image writing

interface ExcelImageData {
  base64: string;
  extension: "png" | "jpeg" | "gif";
}

/** 解析 data:image/...;base64 图片；不支持的格式返回 undefined。 */
function parseImageDataUrl(url: string): ExcelImageData | undefined {
  const match = /^data:image\/(png|jpe?g|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  if (!match) return undefined;
  const kind = match[1].toLowerCase();
  const extension: ExcelImageData["extension"] = kind === "png" ? "png" : kind === "gif" ? "gif" : "jpeg";
  return { base64: match[2].replace(/\s+/g, ""), extension };
}

function pixelWidthOf(sheet: SheetTab, col: number): number {
  return sheet.colWidths?.[String(col)] ?? DEFAULT_COL_WIDTH;
}

function pixelHeightOf(sheet: SheetTab, row: number): number {
  return sheet.rowHeights?.[String(row)] ?? DEFAULT_ROW_HEIGHT;
}

/** 像素坐标 → Excel 的「列/行 + 比例偏移」锚点（近似映射，列宽/行高按 px 换算）。 */
function pixelAnchor(sheet: SheetTab, x: number, y: number): { col: number; row: number } {
  let col = 0;
  let remainingX = Math.max(0, x);
  while (col < MAX_COL_COUNT - 1) {
    const width = Math.max(1, pixelWidthOf(sheet, col));
    if (remainingX < width) break;
    remainingX -= width;
    col += 1;
  }
  let row = 0;
  let remainingY = Math.max(0, y);
  while (row < MAX_ROW_COUNT - 1) {
    const height = Math.max(1, pixelHeightOf(sheet, row));
    if (remainingY < height) break;
    remainingY -= height;
    row += 1;
  }
  return {
    col: col + remainingX / Math.max(1, pixelWidthOf(sheet, col)),
    row: row + remainingY / Math.max(1, pixelHeightOf(sheet, row)),
  };
}

/**
 * Batch 2：把浮动图片写入 XLSX（exceljs addImage，锚点近似映射到行列）。
 * 单元格内嵌图片 ExcelJS 写不了（Excel 的「嵌入单元格」是 x14 扩展），记 warning；
 * data URL 直接写，/api/office/files/ 上传地址由调用方提供的 resolveImage 解析，
 * 解析失败（远程 URL、文件缺失）也会记 warning 而不是让导出失败。
 */
function addSheetImages(
  excel: ExcelJS.Workbook,
  worksheet: ExcelJS.Worksheet,
  sheet: SheetTab,
  resolveImage: ((url: string) => string | undefined) | undefined,
  warnings: string[],
): void {
  const cellImages = sheet.cellImages ?? [];
  if (cellImages.length) {
    warnings.push(
      `工作表「${sheet.name}」的 ${cellImages.length} 张单元格图片未写入 XLSX（ExcelJS 不支持嵌入单元格图片），可用浮动图片或 JSON/HTML 导出保留。`,
    );
  }
  const floatingImages = sheet.floatingImages ?? [];
  if (!floatingImages.length) return;
  let written = 0;
  const skipped: string[] = [];
  for (const image of floatingImages) {
    let dataUrl: string | undefined = image.url;
    if (!dataUrl.startsWith("data:image/")) dataUrl = resolveImage?.(image.url);
    const parsed = dataUrl ? parseImageDataUrl(dataUrl) : undefined;
    if (!parsed) {
      skipped.push(`${image.id}${image.url.startsWith("http") ? "（远程 URL）" : ""}`);
      continue;
    }
    try {
      const imageId = excel.addImage({ base64: parsed.base64, extension: parsed.extension });
      worksheet.addImage(imageId, {
        tl: pixelAnchor(sheet, image.x, image.y),
        ext: { width: image.w, height: image.h },
        editAs: "oneCell",
      } as never);
      written += 1;
    } catch {
      skipped.push(image.id);
    }
  }
  if (skipped.length) {
    warnings.push(
      `工作表「${sheet.name}」的 ${skipped.length} 张浮动图片未写入 XLSX（${skipped.slice(0, 5).join("、")}${skipped.length > 5 ? " 等" : ""}；仅支持 data:image 或本地上传图片）。`,
    );
  }
  if (written) {
    // 成功写入时不产生 warning；行/列锚点按前端像素尺寸近似映射，保留在文档说明。
    void written;
  }
}

async function buildXlsx(
  workbook: WorkbookContent,
  resolveImage?: (url: string) => string | undefined,
): Promise<{ buffer: Buffer; warnings: string[] }> {
  const excel = new ExcelJS.Workbook();
  excel.creator = "Heron";
  excel.created = new Date();
  const evaluator = createEvaluator(workbook);
  const usedNames = new Set<string>();
  const warnings: string[] = [];
  for (const sheet of workbook.sheets) {
    const spillIndex = evaluator.getSpillIndex(sheet.id);
    const { rows, cols } = exportBounds(sheet, spillIndex);
    const worksheet = excel.addWorksheet(xlsxSheetName(sheet.name, usedNames), {
      properties: { defaultRowHeight: 20 },
    });
    // Batch 5：隐藏工作表仍参与导出，XLSX 里标记为 hidden（Excel 中默认不显示）。
    if (sheet.hidden) worksheet.state = "hidden";
    if (sheet.frozenRows || sheet.frozenCols) {
      worksheet.views = [
        {
          state: "frozen",
          xSplit: Math.max(0, sheet.frozenCols ?? 0),
          ySplit: Math.max(0, sheet.frozenRows ?? 0),
        },
      ];
    }
    // 列宽：px → 字符宽度（约 8px/字符），行高：px → 磅（0.75）
    for (let col = 0; col < cols; col += 1) {
      const pixelWidth = sheet.colWidths?.[String(col)];
      const column = worksheet.getColumn(col + 1);
      if (pixelWidth) column.width = Math.max(4, Math.min(120, Math.round(pixelWidth / 8)));
      else column.width = 12;
    }
    for (let row = 0; row < rows; row += 1) {
      const pixelHeight = sheet.rowHeights?.[String(row)];
      if (pixelHeight) worksheet.getRow(row + 1).height = Math.max(8, Math.min(300, Math.round(pixelHeight * 0.75)));
    }
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const ref = cellKey(row, col);
        const cell = sheet.cells[ref];
        if (!cell) continue;
        const excelCell = worksheet.getCell(row + 1, col + 1);
        const input = cell.input;
        if (typeof input === "string" && input.startsWith("=")) {
          const value = evaluator.cellValue(sheet.id, row, col);
          const result = isFormulaError(value) ? value.code : value === null ? "" : value;
          excelCell.value = { formula: input.slice(1), result: result as never };
        } else if (input !== undefined && input !== null) {
          excelCell.value = input as never;
        }
        const style = excelStyle(cell.style);
        if (Object.keys(style).length) excelCell.style = style as Style;
        // 单元格备注 → Excel 批注（xl/comments + VML 由 ExcelJS 自动生成）。
        if (cell.note) {
          const comment = { texts: [{ text: cell.note }], author: "Heron" };
          excelCell.note = comment as unknown as ExcelComment;
        }
      }
    }
    // Batch 5：把动态数组公式 spill 出来的溢出值写进 XLSX（只读结果，不写公式）。
    for (const entry of spillIndex.cells.values()) {
      if (entry.row >= rows || entry.col >= cols) continue;
      const excelCell = worksheet.getCell(entry.row + 1, entry.col + 1);
      const value = isFormulaError(entry.value) ? entry.value.code : entry.value;
      if (value === null) continue;
      excelCell.value = value as never;
      if (entry.numberFormat) {
        const numFmt = excelNumberFormat(entry.numberFormat);
        if (numFmt) excelCell.numFmt = numFmt;
      }
    }
    // Batch 3：套用表格格式 → 表头底色/加粗、隔行底色、边框（在合并单元格之前套用）。
    addTableRanges(worksheet, sheet);
    for (const merge of sheet.merges ?? []) {
      try {
        worksheet.mergeCells(merge);
      } catch {
        // 越界或重叠的合并区域跳过，导出不应因此失败
      }
    }
    // 条件格式 / 数据验证：ExcelJS 支持写入，按模型顺序映射；无法映射的记 warning。
    addConditionalFormats(worksheet, sheet, warnings);
    addDataValidations(worksheet, sheet, warnings);
    // 隐藏行列 + 分组折叠（Batch 1）：XLSX 原生支持 hidden / outlineLevel。
    for (const row of sheet.hiddenRows ?? []) {
      const excelRow = worksheet.getRow(row + 1);
      if (excelRow) excelRow.hidden = true;
    }
    for (const col of sheet.hiddenCols ?? []) {
      worksheet.getColumn(col + 1).hidden = true;
    }
    for (const group of sheet.groups ?? []) {
      // Batch 15：分组层级 1–7 映射到 Excel 大纲级别（同一行列被多层分组覆盖时取最大层级）。
      const level = groupLevel(group);
      if (group.orientation === "row") {
        for (let row = group.start; row <= group.end; row += 1) {
          const excelRow = worksheet.getRow(row + 1);
          excelRow.outlineLevel = Math.max(level, excelRow.outlineLevel ?? level);
          if (group.collapsed && row > group.start) excelRow.hidden = true;
        }
      } else {
        for (let col = group.start; col <= group.end; col += 1) {
          const excelCol = worksheet.getColumn(col + 1);
          excelCol.outlineLevel = Math.max(level, excelCol.outlineLevel ?? level);
          if (group.collapsed && col > group.start) excelCol.hidden = true;
        }
      }
    }
    addSheetImages(excel, worksheet, sheet, resolveImage, warnings);
    // Batch 8：图表不再在这里写 warning —— 导出完成后由 xlsx-charts.ts 写成原生 Excel
    // 图表（chart/drawing/rels/Content-Types 后处理），只有趋势线/数据表/降级/截断进 warnings。
    if ((sheet.sparklines ?? []).length) {
      warnings.push(
        `工作表「${sheet.name}」的 ${(sheet.sparklines ?? []).length} 个迷你图未写入 XLSX（Excel 迷你图需要扩展 XML），可用 JSON 导出保留定义。`,
      );
    }
    if ((sheet.filterViews ?? []).length || sheet.activeFilterViewId) {
      warnings.push(
        `工作表「${sheet.name}」的 ${(sheet.filterViews ?? []).length} 个筛选视图未写入 XLSX（视图状态），可用 JSON 导出保存。`,
      );
    }
    if (sheet.filter || sheet.activeFilterViewId || sheet.autoFilter) {
      warnings.push(
        `工作表「${sheet.name}」的筛选状态（含表头筛选区域）未写入 XLSX（视图状态），可用 JSON 导出保存。`,
      );
    }
    // Batch 12：多列筛选（AND/OR 条件叠加）同样只是视图状态；条件数 × 逻辑写进中文 warning，
    // 便于用户在导出后知道哪些行在在线视图中被隐藏、Excel 里需要重新筛选。
    const filterConditionCounts = [sheet.filter, ...(sheet.filterViews ?? []).map((view) => view.filter)].map(
      (filter) => sheetFilterConditions(filter).length,
    );
    const maxFilterConditions = Math.max(0, ...filterConditionCounts);
    if (maxFilterConditions > 1) {
      warnings.push(
        `工作表「${sheet.name}」的多列筛选（最多 ${maxFilterConditions} 个条件，AND/OR 叠加）未写入 XLSX（视图状态），可用 JSON 导出保存完整筛选定义。`,
      );
    }
    worksheet.autoFilter = undefined;
  }
  const output = await excel.xlsx.writeBuffer();
  // Batch 8：对 exceljs 生成的 buffer 做 OOXML 后处理，把图表写成 Excel 原生图表。
  // 后处理失败会回退为原始 buffer（导出不失败），失败/降级/截断信息进 warnings。
  const chartPost = postProcessXlsxCharts(Buffer.from(output as ArrayBuffer), workbook);
  // Batch 11：再把在线透视表写成 Excel 原生透视表（每表一个新工作表 + pivotCache/Records/
  // pivotTable 部件；失败同样回退为图表后处理产物，不影响导出）。
  const pivotPost = postProcessXlsxPivots(chartPost.buffer, workbook);
  warnings.push(...chartPost.warnings, ...pivotPost.warnings);
  return { buffer: pivotPost.buffer, warnings };
}

// ------------------------------------------------------------- csv / tsv

/**
 * Batch 15：CSV/TSV 导出语义对齐飞书 —— 隐藏行/列（手动隐藏 + 折叠分组隐藏）
 * **默认不导出**（文本格式不保留隐藏信息），并在 `warnings` 里给出中文提示；
 * 数据本身仍在工作簿里，XLSX 导出会写原生 hidden/outlineLevel 保留隐藏状态。
 */
function buildDelimited(
  workbook: WorkbookContent,
  sheetRef: string | undefined,
  delimiter: "," | "\t",
): { buffer: Buffer; warnings: string[] } {
  const sheet = findExportSheet(workbook, sheetRef);
  const evaluator = createEvaluator(workbook);
  const { rows, cols } = exportBounds(sheet, evaluator.getSpillIndex(sheet.id));
  const visibility = sheetVisibilitySummary(sheet);
  const hiddenRows = new Set(visibility.hiddenRows.filter((row) => row < rows));
  const hiddenCols = new Set(visibility.hiddenCols.filter((col) => col < cols));
  const lines: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    if (hiddenRows.has(row)) continue;
    const values: string[] = [];
    for (let col = 0; col < cols; col += 1) {
      if (hiddenCols.has(col)) continue;
      values.push(escapeDelimited(displayAt(evaluator, sheet, row, col), delimiter));
    }
    lines.push(values.join(delimiter));
  }
  const body = lines.join("\r\n");
  // Excel 打开 UTF-8 CSV 需要 BOM；TSV 用于复制粘贴，不加 BOM 更干净。
  const buffer = Buffer.from(delimiter === "," ? `\uFEFF${body}\r\n` : `${body}\r\n`, "utf8");
  const label = delimiter === "," ? "CSV" : "TSV";
  const warnings: string[] = [];
  if (hiddenRows.size) {
    warnings.push(
      `工作表「${sheet.name}」的 ${label} 导出已跳过隐藏的 ${hiddenRows.size} 行（隐藏行属于视图状态，文本格式不保留隐藏信息；需要保留时请导出 XLSX）。`,
    );
  }
  if (hiddenCols.size) {
    warnings.push(
      `工作表「${sheet.name}」的 ${label} 导出已跳过隐藏的 ${hiddenCols.size} 列（隐藏列属于视图状态，文本格式不保留隐藏信息；需要保留时请导出 XLSX）。`,
    );
  }
  return { buffer, warnings };
}

// --------------------------------------------------------------------- html

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cssColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return COLOR_HEX.test(value) || COLOR_RGB.test(value) || /^[a-zA-Z]{3,20}$/.test(value) ? value : undefined;
}

function htmlCellStyle(style: CellStyle | undefined): string {
  if (!style) return "";
  const rules: string[] = [];
  if (style.bold) rules.push("font-weight:600");
  if (style.italic) rules.push("font-style:italic");
  const decorations = [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean);
  if (decorations.length) rules.push(`text-decoration:${decorations.join(" ")}`);
  const color = cssColor(style.color);
  if (color) rules.push(`color:${color}`);
  const bg = cssColor(style.bg);
  if (bg) rules.push(`background:${bg}`);
  if (style.fontSize) rules.push(`font-size:${style.fontSize}px`);
  if (style.align) rules.push(`text-align:${style.align}`);
  if (style.valign) rules.push(`vertical-align:${style.valign === "middle" ? "middle" : style.valign}`);
  if (style.wrap) rules.push("white-space:pre-wrap");
  const border = cssColor(style.borderBottom);
  if (border) rules.push(`border-bottom:1px solid ${border}`);
  const borderTop = cssColor(style.borderTop);
  if (borderTop) rules.push(`border-top:1px solid ${borderTop}`);
  const borderLeft = cssColor(style.borderLeft);
  if (borderLeft) rules.push(`border-left:1px solid ${borderLeft}`);
  const borderRight = cssColor(style.borderRight);
  if (borderRight) rules.push(`border-right:1px solid ${borderRight}`);
  return rules.join(";");
}

interface MergeSpan {
  rowSpan: number;
  colSpan: number;
}

function mergeSpans(sheet: SheetTab): { spans: Map<string, MergeSpan>; covered: Set<string> } {
  const spans = new Map<string, MergeSpan>();
  const covered = new Set<string>();
  for (const merge of sheet.merges ?? []) {
    const parsed = parseSheetRange(merge, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    const { startRow, startCol, endRow, endCol } = parsed.range;
    spans.set(cellKey(startRow, startCol), { rowSpan: endRow - startRow + 1, colSpan: endCol - startCol + 1 });
    for (let row = startRow; row <= endRow; row += 1) {
      for (let col = startCol; col <= endCol; col += 1) {
        if (row === startRow && col === startCol) continue;
        covered.add(cellKey(row, col));
      }
    }
  }
  return { spans, covered };
}

function buildHtml(workbook: WorkbookContent, title: string): Buffer {
  const evaluator = createEvaluator(workbook);
  const sections: string[] = [];
  for (const sheet of workbook.sheets) {
    const { rows, cols } = exportBounds(sheet, evaluator.getSpillIndex(sheet.id));
    const { spans, covered } = mergeSpans(sheet);
    const body: string[] = [];
    for (let row = 0; row < rows; row += 1) {
      const cells: string[] = [];
      for (let col = 0; col < cols; col += 1) {
        const ref = cellKey(row, col);
        if (covered.has(ref)) continue;
        const cell = sheet.cells[ref];
        const span = spans.get(ref);
        const attrs: string[] = [];
        if (span && span.rowSpan > 1) attrs.push(`rowspan="${span.rowSpan}"`);
        if (span && span.colSpan > 1) attrs.push(`colspan="${span.colSpan}"`);
        const style = cell ? htmlCellStyle(cell.style) : "";
        if (style) attrs.push(`style="${style}"`);
        cells.push(`<td${attrs.length ? ` ${attrs.join(" ")}` : ""}>${escapeHtml(displayAt(evaluator, sheet, row, col))}</td>`);
      }
      body.push(`<tr>${cells.join("")}</tr>`);
    }
    sections.push(
      `<section class="sheet"><h2>${escapeHtml(sheet.name)}</h2><div class="scroll"><table>${body.join("")}</table></div></section>`,
    );
  }
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{--ink:#0e1116;--line:#e4e7eb;--bg:#f5f6f7;--surface:#ffffff;--accent:#3f5a73}
@media (prefers-color-scheme:dark){:root{--ink:#eceff2;--line:#1e2328;--bg:#0b0d10;--surface:#111418;--accent:#9db4c9}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.6 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}
main{max-width:1200px;margin:0 auto;padding:32px 20px 56px}
h1{font-size:22px;margin:0 0 6px;letter-spacing:-.01em}
.meta{color:#7a828c;font-size:12px;margin-bottom:22px}
.sheet{margin:0 0 28px;background:var(--surface);border:1px solid var(--line);border-radius:12px;overflow:hidden}
h2{font-size:14px;margin:0;padding:10px 14px;border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--accent) 8%,var(--surface))}
.scroll{overflow:auto;max-height:70vh}
table{border-collapse:collapse;font-size:12.5px;min-width:100%}
td{border:1px solid var(--line);padding:5px 9px;vertical-align:top;white-space:pre;max-width:360px;overflow:hidden;text-overflow:ellipsis}
td:empty{background:color-mix(in srgb,var(--ink) 2%,transparent)}
@media print{body{background:#fff}main{padding:0}h1{margin-top:10px}.sheet{break-inside:avoid}}
</style></head><body><main>
<h1>${escapeHtml(title)}</h1>
<div class="meta">Heron 在线表格导出 · ${new Date().toLocaleString("zh-CN")} · ${workbook.sheets.length} 个工作表</div>
${sections.join("\n")}
</main></body></html>`;
  return Buffer.from(html, "utf8");
}

// --------------------------------------------------------------------- json

function buildJson(workbook: WorkbookContent, title: string): Buffer {
  const evaluator = createEvaluator(workbook);
  const values: Record<string, Record<string, { value: unknown; display: string; spilled?: boolean; spillHost?: string }>> = {};
  for (const sheet of workbook.sheets) {
    const sheetValues: Record<string, { value: unknown; display: string; spilled?: boolean; spillHost?: string }> = {};
    for (const ref of Object.keys(sheet.cells)) {
      const computed = evaluator.describeCell(sheet, ref);
      sheetValues[ref] = { value: computed.value, display: computed.display };
    }
    // Batch 5：spill 溢出值也写进导出值（带 spilled/spillHost 标记，便于识别只读单元格）。
    for (const ref of evaluator.getSpillIndex(sheet.id).cells.keys()) {
      if (ref in sheet.cells) continue;
      const computed = evaluator.describeCell(sheet, ref);
      sheetValues[ref] = {
        value: computed.value,
        display: computed.display,
        spilled: true,
        ...(computed.spillHost ? { spillHost: computed.spillHost } : {}),
      };
    }
    values[sheet.id] = sheetValues;
  }
  return Buffer.from(
    JSON.stringify({ schema: 1, title, exportedAt: new Date().toISOString(), workbook, values }, null, 2),
    "utf8",
  );
}

// ------------------------------------------------------------------- public

export interface ExportOptions {
  format: SheetExportFormat;
  /** 指定工作表（csv/tsv/html 里作为首个导出表；xlsx/json 忽略）。 */
  sheetRef?: string;
  title?: string;
  /**
   * Batch 2：把图片 URL 解析成 data URL（XLSX 浮动图片写入用）。
   * HTTP 路由/工具层注入 `/api/office/files/` 的读取实现；未提供时远程/上传图片记 warning。
   */
  resolveImage?: (url: string) => string | undefined;
}

export async function exportWorkbookFile(workbook: WorkbookContent, options: ExportOptions): Promise<ExportFile> {
  const info = FORMAT_INFO[options.format];
  if (!info) throw new SheetsError(400, "bad_format", "不支持的导出格式（支持 xlsx / csv / tsv / html / json）");
  const title = safeFileName(options.title ?? "表格", "表格");
  const filename = `${title}.${info.ext}`;
  switch (options.format) {
    case "xlsx": {
      const built = await buildXlsx(workbook, options.resolveImage);
      return {
        buffer: built.buffer,
        filename,
        mime: info.mime,
        ...(built.warnings.length ? { warnings: built.warnings } : {}),
      };
    }
    case "csv": {
      const built = buildDelimited(workbook, options.sheetRef, ",");
      return {
        buffer: built.buffer,
        filename,
        mime: info.mime,
        ...(built.warnings.length ? { warnings: built.warnings } : {}),
      };
    }
    case "tsv": {
      const built = buildDelimited(workbook, options.sheetRef, "\t");
      return {
        buffer: built.buffer,
        filename,
        mime: info.mime,
        ...(built.warnings.length ? { warnings: built.warnings } : {}),
      };
    }
    case "html":
      return { buffer: buildHtml(workbook, options.title ?? "表格"), filename, mime: info.mime };
    case "json":
      return { buffer: buildJson(workbook, options.title ?? "表格"), filename, mime: info.mime };
    default:
      throw new Error(`不支持的导出格式：${String(options.format)}`);
  }
}
// ------------------------------------------------------------------- import
// Batch 4 起导入逻辑独立在 import.ts（样式/数字格式/宽高/合并/冻结/公式保真 + warnings）。
// 这里保留同名 re-export，既有调用方（routes/tools/bridge/测试）的 import 路径不变。
export {
  a1Range,
  columnIndex,
  importCsvSheets,
  importNumberFormat,
  importXlsxSheets,
  parseCsv,
  type ImportedSheet,
} from "./import.js";
export { parseCellRef } from "./model.js";
