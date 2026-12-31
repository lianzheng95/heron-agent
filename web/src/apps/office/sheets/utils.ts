/**
 * 在线表格前端 — 地址、数字格式、TSV / 区域解析等纯函数工具。
 *
 * 与服务端 model.ts / formula.ts 保持同一套显示规则（数字格式、日期序列号），
 * 这样本地编辑时先渲染、自动保存后再用服务端计算值覆盖，用户不会看到跳变。
 */
import type {
  Cell,
  CellImage,
  CellInput,
  CellStyle,
  CFDataBarDirection,
  CFIconSetId,
  CFThreshold,
  ChartDef,
  ChartTrendline,
  ChartType,
  ComparisonOperator,
  ComputedCellValue,
  ConditionalFormatRule,
  ConditionalMatch,
  DataValidation,
  FindHit,
  FindOptions,
  FloatingImage,
  FormulaAuditPayload,
  FormulaIssue,
  PivotFieldOption,
  PivotHierarchy,
  PivotHierarchyNode,
  PivotMatrix,
  PivotResultRow,
  Selection,
  SheetCommentAttachment,
  SheetCommentThread,
  SheetFilter,
  SheetFilterCondition,
  SheetFilterLogic,
  SheetFilterText,
  SheetFilterTextOperator,
  SheetGroup,
  SheetProtection,
  SheetTab,
  SheetTableRange,
  SheetTableStyleId,
  SheetVersionSummary,
  SparklineDef,
  SparklineType,
} from "./types";

// ---------------------------------------------------------------- addressing

export function colIndex(label: string): number {
  let value = 0;
  for (const char of label.toUpperCase()) {
    const code = char.charCodeAt(0);
    if (code < 65 || code > 90) return -1;
    value = value * 26 + (code - 64);
  }
  return value - 1;
}

export function colLabel(index: number): string {
  let remaining = Math.trunc(index);
  if (!Number.isFinite(remaining) || remaining < 0) return "";
  let label = "";
  while (remaining >= 0) {
    label = String.fromCharCode(65 + (remaining % 26)) + label;
    remaining = Math.floor(remaining / 26) - 1;
  }
  return label;
}

export function cellKey(row: number, col: number): string {
  return `${colLabel(col)}${row + 1}`;
}

export interface CellRef {
  row: number;
  col: number;
}

export function parseCellRef(text: string): CellRef | undefined {
  const match = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/.exec(text.trim());
  if (!match) return undefined;
  const col = colIndex(match[2]);
  const row = Number(match[4]) - 1;
  if (col < 0 || row < 0) return undefined;
  return { row, col };
}

export interface ClientRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
  sheet?: string;
}

/** 客户端区域解析（A1 / A1:D20 / $A$1 / A:A / 1:5 / Sheet!A1:B2），用于名称框与图表。 */
export function parseRangeInput(input: string, sheet?: SheetTab, sheetNames?: string[]): ClientRange | undefined {
  const text = input.trim();
  if (!text) return undefined;
  let rest = text;
  let sheetName: string | undefined;
  const bang = text.lastIndexOf("!");
  if (bang >= 0) {
    sheetName = text.slice(0, bang).trim().replace(/^'|'$/g, "");
    rest = text.slice(bang + 1).trim();
    if (sheetNames && !sheetNames.some((name) => name.toLowerCase() === sheetName!.toLowerCase())) return undefined;
  }
  const rowCount = sheet?.rowCount ?? 200;
  const colCount = sheet?.colCount ?? 26;
  const wholeCol = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})$/.exec(rest);
  if (wholeCol) {
    const startCol = colIndex(wholeCol[1]);
    const endCol = colIndex(wholeCol[2]);
    if (startCol < 0 || endCol < 0) return undefined;
    return {
      ...(sheetName ? { sheet: sheetName } : {}),
      startRow: 0,
      endRow: rowCount - 1,
      startCol: Math.min(startCol, endCol),
      endCol: Math.max(startCol, endCol),
    };
  }
  const wholeRow = /^\$?(\d{1,7}):\$?(\d{1,7})$/.exec(rest);
  if (wholeRow) {
    const startRow = Number(wholeRow[1]) - 1;
    const endRow = Number(wholeRow[2]) - 1;
    if (startRow < 0 || endRow < 0) return undefined;
    return {
      ...(sheetName ? { sheet: sheetName } : {}),
      startRow: Math.min(startRow, endRow),
      endRow: Math.max(startRow, endRow),
      startCol: 0,
      endCol: colCount - 1,
    };
  }
  const area = /^([^:]+):([^:]+)$/.exec(rest);
  const start = parseCellRef(area ? area[1] : rest);
  const end = area ? parseCellRef(area[2]) : start;
  if (!start || !end) return undefined;
  return {
    ...(sheetName ? { sheet: sheetName } : {}),
    startRow: Math.min(start.row, end.row),
    endRow: Math.max(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endCol: Math.max(start.col, end.col),
  };
}

export function formatRangeRange(range: {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}): string {
  const start = cellKey(range.startRow, range.startCol);
  const end = cellKey(range.endRow, range.endCol);
  return start === end ? start : `${start}:${end}`;
}

export function selectionRect(selection: Selection): { startRow: number; endRow: number; startCol: number; endCol: number } {
  return {
    startRow: Math.min(selection.anchor.row, selection.focus.row),
    endRow: Math.max(selection.anchor.row, selection.focus.row),
    startCol: Math.min(selection.anchor.col, selection.focus.col),
    endCol: Math.max(selection.anchor.col, selection.focus.col),
  };
}

export function selectionLabel(selection: Selection): string {
  return formatRangeRange(selectionRect(selection));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // fall through to JSON clone
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

// ------------------------------------------------------------ number format

function roundHalfAway(value: number, digits: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const factor = 10 ** digits;
  const scaled = value * factor;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5 + 1e-9) : Math.ceil(scaled - 0.5 - 1e-9);
  const result = rounded / factor;
  return Object.is(result, -0) ? 0 : result;
}

function groupThousands(text: string): string {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatFixed(value: number, digits: number, grouped: boolean): string {
  const rounded = roundHalfAway(value, digits);
  const negative = rounded < 0 || Object.is(rounded, -0);
  const fixed = Math.abs(rounded).toFixed(digits);
  const [intPart, fracPart = ""] = fixed.split(".");
  const body = grouped ? groupThousands(intPart) : intPart;
  return `${negative ? "-" : ""}${body}${digits > 0 ? `.${fracPart}` : ""}`;
}

function serialToParts(serial: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const safe = Number.isFinite(serial) ? Math.max(0, serial) : 0;
  let dayPart = Math.floor(safe);
  const fraction = safe - dayPart;
  if (dayPart < 61) dayPart += 1;
  const date = new Date(Date.UTC(1899, 11, 30) + dayPart * 86_400_000);
  let totalSeconds = Math.round(fraction * 86_400);
  if (totalSeconds >= 86_400) totalSeconds = 86_399;
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: Math.floor(totalSeconds / 3_600),
    minute: Math.floor((totalSeconds % 3_600) / 60),
    second: totalSeconds % 60,
  };
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

function formatSerialDate(serial: number, format: string): string {
  const parts = serialToParts(serial);
  let output = "";
  let index = 0;
  while (index < format.length) {
    const char = format[index];
    if (/[a-zA-Z]/.test(char)) {
      let end = index;
      while (end < format.length && format[end] === char) end += 1;
      const token = format.slice(index, end).toLowerCase();
      const isMinute = char === "m" && /h/i.test(format.slice(0, index));
      if (char === "y") output += token.length >= 4 ? String(parts.year) : String(parts.year % 100).padStart(2, "0");
      else if (char === "m") {
        output += isMinute
          ? token.length >= 2
            ? pad2(parts.minute)
            : String(parts.minute)
          : token.length >= 2
            ? pad2(parts.month)
            : String(parts.month);
      } else if (char === "d") output += token.length >= 2 ? pad2(parts.day) : String(parts.day);
      else if (char === "h") output += token.length >= 2 ? pad2(parts.hour) : String(parts.hour);
      else if (char === "s") output += token.length >= 2 ? pad2(parts.second) : String(parts.second);
      else output += token;
      index = end;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

const NUMBER_FORMAT_MARKER = /\uE000(\d+)\uE001/g;

/** 按引号外的分号拆分多段格式（与 server/apps/sheets/formula.ts 同规则）。 */
function splitNumberFormatSections(format: string): string[] {
  const sections: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const char of format) {
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (char === ";" && !inQuotes) {
      sections.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  sections.push(current);
  return sections;
}

interface DecodedNumberPattern {
  pattern: string;
  literals: string[];
  bracketCurrency?: string;
}

function decodeNumberPattern(section: string): DecodedNumberPattern {
  const literals: string[] = [];
  let pattern = "";
  let bracketCurrency: string | undefined;
  let index = 0;
  while (index < section.length) {
    const char = section[index];
    if (char === '"') {
      let literal = "";
      index += 1;
      while (index < section.length) {
        if (section[index] === '"') {
          if (section[index + 1] === '"') {
            literal += '"';
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        literal += section[index];
        index += 1;
      }
      pattern += `\uE000${literals.length}\uE001`;
      literals.push(literal);
      continue;
    }
    if (char === "[") {
      let content = "";
      index += 1;
      while (index < section.length && section[index] !== "]") {
        content += section[index];
        index += 1;
      }
      index += 1;
      if (content.startsWith("$")) {
        const symbol = content.slice(1).split("-")[0];
        if (symbol) bracketCurrency = symbol;
      }
      continue;
    }
    pattern += char;
    index += 1;
  }
  return { pattern, literals, ...(bracketCurrency ? { bracketCurrency } : {}) };
}

function applyNumberPatternLiterals(text: string, literals: readonly string[]): string {
  if (!literals.length) return text;
  return text.replace(NUMBER_FORMAT_MARKER, (_match, index: string) => literals[Number(index)] ?? "");
}

const NUMBER_FORMAT_ALIASES: Record<string, string> = {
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

/** 常用数字格式预设（Batch 4；与服务端 formula.ts 的同名清单一致）。 */
export const NUMBER_FORMAT_PRESETS: ReadonlyArray<{ id: string; label: string; pattern: string }> = [
  { id: "general", label: "常规", pattern: "general" },
  { id: "integer", label: "整数", pattern: "0" },
  { id: "decimal1", label: "1 位小数", pattern: "0.0" },
  { id: "decimal2", label: "2 位小数", pattern: "0.00" },
  { id: "thousands", label: "千分位整数", pattern: "#,##0" },
  { id: "thousands2", label: "千分位 2 位", pattern: "#,##0.00" },
  { id: "percent1", label: "百分比 1 位", pattern: "0.0%" },
  { id: "percent2", label: "百分比 2 位", pattern: "0.00%" },
  { id: "rmb", label: "人民币整数", pattern: "¥#,##0" },
  { id: "rmb2", label: "人民币 2 位", pattern: "¥#,##0.00" },
  { id: "date", label: "日期", pattern: "yyyy-mm-dd" },
  { id: "shortDate", label: "短日期", pattern: "m/d/yyyy" },
  { id: "datetime", label: "日期时间", pattern: "yyyy-mm-dd hh:mm" },
  { id: "time", label: "时间", pattern: "hh:mm:ss" },
  { id: "wan", label: "以万为单位", pattern: '0.0"万"' },
  { id: "text", label: "文本", pattern: "text" },
];

export function formatNumberValue(value: number, numberFormat?: string): string {
  if (!Number.isFinite(value)) return "#NUM!";
  const format = (numberFormat ?? "general").trim();
  if (!format || format.toLowerCase() === "general" || format.toLowerCase() === "text") {
    return Object.is(value, -0) ? "0" : String(value);
  }
  const lower = format.toLowerCase();
  if (lower === "number") return formatFixed(value, 2, true);
  if (lower === "percent") return `${formatFixed(value * 100, 2, false)}%`;
  if (lower === "currency") {
    const formatted = formatFixed(value, 2, true);
    return formatted.startsWith("-") ? `-¥${formatted.slice(1)}` : `¥${formatted}`;
  }
  if (lower === "date") return formatSerialDate(value, "yyyy-mm-dd");
  // Batch 4：自定义格式串——取「正数」段，解析引号字面量与 [颜色]/[货币] 段。
  const aliased = NUMBER_FORMAT_ALIASES[lower];
  const sections = splitNumberFormatSections(aliased ?? format);
  const decoded = decodeNumberPattern(sections[0] ?? "");
  const pattern = decoded.pattern;
  const withLiterals = (text: string): string => applyNumberPatternLiterals(text, decoded.literals);
  const bare = pattern.replace(NUMBER_FORMAT_MARKER, "").trim();
  if (!bare || bare === "@") return Object.is(value, -0) ? "0" : String(value);
  if (/[yd]/i.test(pattern) || /h{1,2}\s*:/i.test(pattern)) return withLiterals(formatSerialDate(value, pattern));
  let coreStart = -1;
  for (let index = 0; index < pattern.length; index += 1) {
    if (pattern[index] === "\uE000") {
      index += 2;
      continue;
    }
    if (/[0#]/.test(pattern[index])) {
      coreStart = index;
      break;
    }
  }
  if (coreStart < 0) return withLiterals(Object.is(value, -0) ? "0" : String(value));
  let coreEnd = coreStart;
  for (let index = coreEnd + 1; index < pattern.length; index += 1) {
    if (pattern[index] === "\uE000") {
      index += 2;
      continue;
    }
    if (/[0#.,]/.test(pattern[index])) coreEnd = index;
    else break;
  }
  const core = pattern.slice(coreStart, coreEnd + 1);
  const isPercent =
    core.includes("%") || pattern.slice(0, coreStart).includes("%") || pattern.slice(coreEnd + 1).includes("%");
  const currency = /[¥￥$€£]/.exec(pattern)?.[0];
  const decimalsMatch = /\.([0#]+)/.exec(core);
  const decimals = decimalsMatch ? (decimalsMatch[1].match(/0/g)?.length ?? 0) : 0;
  const grouped = core.includes(",");
  const numeric = isPercent ? value * 100 : value;
  const body = formatFixed(numeric, decimals, grouped);
  let prefix = pattern.slice(0, coreStart);
  if (decoded.bracketCurrency && !pattern.includes(decoded.bracketCurrency)) {
    prefix = `${decoded.bracketCurrency}${prefix}`;
  }
  return withLiterals(
    `${prefix}${currency && !prefix.includes(currency) ? currency : ""}${body}${pattern.slice(coreEnd + 1)}`,
  );
}

/**
 * Batch 4：前端渲染用的数字格式化入口（纯函数，与 `formatNumberValue` 等价）。
 * Grid/编辑器/列表面板都通过它把「计算值 + numberFormat」渲染成显示文本。
 */
export function formatNumber(value: number, numberFormat?: string): string {
  return formatNumberValue(value, numberFormat);
}

/** 单元格展示文本：错误值原样显示，数字按 numberFormat 渲染。 */
export function formatDisplayValue(value: number | string | boolean | null | undefined, numberFormat?: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return formatNumberValue(value, numberFormat ?? "general");
  return String(value);
}

// --------------------------------------------------------------- cell text

/**
 * 用户输入归一化（与 Excel/飞书一致）：键入 `10` 存成数字而不是文本，
 * `TRUE`/`FALSE` 存成布尔；`=` 开头的公式保持字符串。这样 SUM 等聚合函数
 * 才能对用户键入的数值正确求和（文本在区域里会被 Excel 语义忽略）。
 */
export function parseCellInput(draft: string): CellInput {
  if (draft.startsWith("=")) return draft;
  const text = draft.trim();
  if (!text) return draft;
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) {
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric;
  }
  if (/^true$/i.test(text)) return true;
  if (/^false$/i.test(text)) return false;
  return draft;
}

/** 单元格显示文本（优先服务端计算值，其次本地格式化）。 */
export function cellDisplayText(cell: Cell | undefined, computed: ComputedCellValue | undefined): string {
  if (computed) {
    if (computed.error) return computed.error;
    return formatDisplayValue(computed.value, cell?.style?.numberFormat);
  }
  const input = cell?.input;
  if (input === undefined || input === null) return "";
  if (typeof input === "string" && input.startsWith("=")) return "";
  return formatDisplayValue(input, cell?.style?.numberFormat);
}

/** 判断单元格是否数值（用于右对齐）。 */
export function cellTextAlign(cell: Cell | undefined, computed: ComputedCellValue | undefined): "left" | "center" | "right" {
  const style = cell?.style;
  if (style?.align) return style.align;
  const value = computed?.value ?? cell?.input;
  if (typeof value === "number") return "right";
  if (typeof value === "boolean") return "center";
  return "left";
}

// ------------------------------------------------------------------ TSV

function escapeTsvField(text: string): string {
  if (/[\t\n\r"]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** 选中区域的原始输入 → TSV（公式保留 = 前缀，空单元格补空串）。 */
export function selectionToTsv(sheet: SheetTab, computed: Record<string, ComputedCellValue>, selection: Selection): string {
  const rect = selectionRect(selection);
  const lines: string[] = [];
  for (let row = rect.startRow; row <= rect.endRow; row += 1) {
    const cells: string[] = [];
    for (let col = rect.startCol; col <= rect.endCol; col += 1) {
      const ref = cellKey(row, col);
      const cell = sheet.cells[ref];
      const input = cell?.input;
      let text: string;
      if (typeof input === "string") text = input;
      else if (typeof input === "number" || typeof input === "boolean") text = String(input);
      else text = computed[ref]?.display ?? "";
      cells.push(escapeTsvField(text));
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

/** 解析剪贴板 TSV（支持引号包裹的制表符/换行与 "" 转义）。 */
export function parseTsv(text: string): string[][] {
  const source = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
    if (char === "\t") {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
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
  while (rows.length > 1 && rows[rows.length - 1].every((value) => value === "")) rows.pop();
  return rows;
}

// --------------------------------------------------------------- selection

export function normalizeSelection(selection: Selection): Selection {
  return {
    anchor: { row: clamp(selection.anchor.row, 0, Number.MAX_SAFE_INTEGER), col: clamp(selection.anchor.col, 0, Number.MAX_SAFE_INTEGER) },
    focus: { row: clamp(selection.focus.row, 0, Number.MAX_SAFE_INTEGER), col: clamp(selection.focus.col, 0, Number.MAX_SAFE_INTEGER) },
  };
}

export function selectionArea(selection: Selection): number {
  const rect = selectionRect(selection);
  return (rect.endRow - rect.startRow + 1) * (rect.endCol - rect.startCol + 1);
}

/** 选中区域的数值统计（服务端计算值优先；超大选区自动走稀疏单元格扫描避免卡顿）。 */
export function selectionStats(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  selection: Selection,
): { count: number; sum: number; average: number; numericCount: number; min: number | null; max: number | null } {
  const rect = selectionRect(selection);
  let total = 0;
  let numericCount = 0;
  let count = 0;
  let min: number | null = null;
  let max: number | null = null;
  const accumulate = (value: unknown) => {
    if (value === null || value === undefined || value === "") return;
    count += 1;
    if (typeof value === "number" && Number.isFinite(value)) {
      numericCount += 1;
      total += value;
      if (min === null || value < min) min = value;
      if (max === null || value > max) max = value;
    }
  };
  const area = (rect.endRow - rect.startRow + 1) * (rect.endCol - rect.startCol + 1);
  if (area > 10_000) {
    const visited = new Set<string>();
    for (const [ref, entry] of Object.entries(computed)) {
      const parsed = parseCellRef(ref);
      if (!parsed) continue;
      if (parsed.row < rect.startRow || parsed.row > rect.endRow || parsed.col < rect.startCol || parsed.col > rect.endCol) continue;
      visited.add(ref);
      accumulate(entry?.value ?? sheet.cells[ref]?.input);
    }
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      if (visited.has(ref)) continue;
      const parsed = parseCellRef(ref);
      if (!parsed) continue;
      if (parsed.row < rect.startRow || parsed.row > rect.endRow || parsed.col < rect.startCol || parsed.col > rect.endCol) continue;
      accumulate(cell?.input);
    }
  } else {
    for (let row = rect.startRow; row <= rect.endRow; row += 1) {
      for (let col = rect.startCol; col <= rect.endCol; col += 1) {
        const ref = cellKey(row, col);
        accumulate(computed[ref]?.value ?? sheet.cells[ref]?.input);
      }
    }
  }
  return { count, sum: total, average: numericCount ? total / numericCount : 0, numericCount, min, max };
}

/** 中英文混合显示宽度估算（双击列头自适应列宽用）。 */
export function measureTextDisplayWidth(text: string, fontSize = 12.5, bold = false): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isWide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code > 0x1f000;
    width += isWide ? fontSize * 1.08 : fontSize * 0.62;
  }
  return bold ? width * 1.08 : width;
}

/** 沿指定方向单步跳过隐藏行/列（全部隐藏时停留在原位）。 */
export function stepVisibleIndex(
  current: number,
  delta: -1 | 1,
  count: number,
  hidden?: Set<number> | null,
): number {
  let cursor = current + delta;
  while (cursor >= 0 && cursor < count) {
    if (!hidden?.has(cursor)) return cursor;
    cursor += delta;
  }
  return clamp(current, 0, Math.max(0, count - 1));
}

function cellHasContentForJump(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  row: number,
  col: number,
): boolean {
  const ref = cellKey(row, col);
  const comp = computed[ref];
  if (comp && comp.value !== null && comp.value !== undefined && comp.value !== "") return true;
  const input = sheet.cells[ref]?.input;
  return input !== null && input !== undefined && input !== "";
}

/**
 * 飞书 / Excel `Ctrl+方向键` 数据边缘跳转：
 * - 当前格与相邻可见格都非空 → 跳到本段连续非空区域的最后一个非空可见格；
 * - 否则 → 跨过空白区跳到下一个非空可见格（若到底仍为空则停在最后一个可见格）。
 */
export function jumpToDataEdge(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  row: number,
  col: number,
  dRow: -1 | 0 | 1,
  dCol: -1 | 0 | 1,
  hiddenRows?: Set<number> | null,
  hiddenCols?: Set<number> | null,
): { row: number; col: number } {
  const nextVisible = (r: number, c: number): { row: number; col: number } | null => {
    let nr = r + dRow;
    let nc = c + dCol;
    while (nr >= 0 && nr < sheet.rowCount && nc >= 0 && nc < sheet.colCount) {
      if (!hiddenRows?.has(nr) && !hiddenCols?.has(nc)) return { row: nr, col: nc };
      nr += dRow;
      nc += dCol;
    }
    return null;
  };

  const first = nextVisible(row, col);
  if (!first) return { row, col };
  const currentFilled = cellHasContentForJump(sheet, computed, row, col);
  const firstFilled = cellHasContentForJump(sheet, computed, first.row, first.col);

  if (currentFilled && firstFilled) {
    let last = first;
    let probe = nextVisible(last.row, last.col);
    while (probe && cellHasContentForJump(sheet, computed, probe.row, probe.col)) {
      last = probe;
      probe = nextVisible(last.row, last.col);
    }
    return last;
  }

  let cursor = first;
  while (true) {
    if (cellHasContentForJump(sheet, computed, cursor.row, cursor.col)) return cursor;
    const next = nextVisible(cursor.row, cursor.col);
    if (!next) return cursor;
    cursor = next;
  }
}

const VALIDATION_PILL_PALETTE: ReadonlyArray<{ bg: string; color: string; border: string }> = [
  { bg: "rgba(51, 112, 255, 0.12)", color: "#1d4ed8", border: "rgba(51, 112, 255, 0.28)" },
  { bg: "rgba(0, 180, 42, 0.12)", color: "#15803d", border: "rgba(0, 180, 42, 0.28)" },
  { bg: "rgba(255, 125, 0, 0.14)", color: "#c2410c", border: "rgba(255, 125, 0, 0.30)" },
  { bg: "rgba(114, 46, 209, 0.12)", color: "#6d28d9", border: "rgba(114, 46, 209, 0.28)" },
  { bg: "rgba(245, 63, 63, 0.12)", color: "#b91c1c", border: "rgba(245, 63, 63, 0.28)" },
  { bg: "rgba(15, 198, 194, 0.13)", color: "#0f766e", border: "rgba(15, 198, 194, 0.30)" },
  { bg: "rgba(235, 47, 150, 0.12)", color: "#be185d", border: "rgba(235, 47, 150, 0.28)" },
  { bg: "rgba(100, 106, 115, 0.14)", color: "#374151", border: "rgba(100, 106, 115, 0.28)" },
];

/** 飞书电子表格下拉选项彩色胶囊配色（按选项在列表中的位置稳定映射，常见状态词自动语义着色）。 */
export function validationOptionPillTone(
  value: string,
  options: readonly string[],
): { bg: string; color: string; border: string } {
  const trimmed = value.trim();
  if (/^(高|紧急|阻塞|失败|驳回|超支|风险|P0)$/i.test(trimmed)) return VALIDATION_PILL_PALETTE[4]!;
  if (/^(中|进行中|待审|审核中|预警|P1)$/i.test(trimmed)) return VALIDATION_PILL_PALETTE[2]!;
  if (/^(已完成|完成|通过|正常|已签约|在库|出勤|达标|是)$/i.test(trimmed)) return VALIDATION_PILL_PALETTE[1]!;
  if (/^(待开始|未开始|草稿|暂停|归档|低|否|P3)$/i.test(trimmed)) return VALIDATION_PILL_PALETTE[7]!;
  const idx = options.indexOf(value);
  if (idx >= 0) return VALIDATION_PILL_PALETTE[idx % VALIDATION_PILL_PALETTE.length]!;
  let hash = 0;
  for (let i = 0; i < trimmed.length; i += 1) hash = (hash * 31 + trimmed.charCodeAt(i)) >>> 0;
  return VALIDATION_PILL_PALETTE[hash % VALIDATION_PILL_PALETTE.length]!;
}

// ----------------------------------------------------------------- charts

export interface ChartData {
  labels: string[];
  series: Array<{ name: string; values: number[] }>;
}

/** 从图表区域提取分类与数值序列（首行/首列是文本时作为标题/分类）。 */
export function chartDataFor(
  sheet: SheetTab,
  computed: Record<string, Record<string, ComputedCellValue>>,
  chart: { range: string },
  sheetNames: string[],
): ChartData {
  const range = parseRangeInput(chart.range, sheet, sheetNames);
  if (!range) return { labels: [], series: [] };
  const targetSheet = range.sheet
    ? undefined
    : sheet;
  const dataFor = (ref: string): number | null => {
    const source = range.sheet ? computed[sheet.id]?.[ref] : (targetSheet ? computed[sheet.id]?.[ref] : undefined);
    const value = source?.value;
    return typeof value === "number" ? value : null;
  };
  const cellText = (ref: string): string => {
    const source = computed[sheet.id]?.[ref];
    if (source?.display) return source.display;
    const input = sheet.cells[ref]?.input;
    return input === null || input === undefined ? "" : String(input);
  };
  const rows = range.endRow - range.startRow + 1;
  const cols = range.endCol - range.startCol + 1;
  if (rows < 1 || cols < 1) return { labels: [], series: [] };
  const grid: Array<Array<number | null>> = [];
  const texts: string[][] = [];
  for (let rowOffset = 0; rowOffset < rows; rowOffset += 1) {
    const valueLine: Array<number | null> = [];
    const textLine: string[] = [];
    for (let colOffset = 0; colOffset < cols; colOffset += 1) {
      const ref = cellKey(range.startRow + rowOffset, range.startCol + colOffset);
      valueLine.push(dataFor(ref));
      textLine.push(cellText(ref));
    }
    grid.push(valueLine);
    texts.push(textLine);
  }
  const firstRowNumeric = grid[0].every((value) => value === null);
  const firstColNumeric = grid.every((line) => line[0] === null);
  const hasHeaderRow = !firstRowNumeric || texts[0].some((text, index) => index > 0 && /[^\d.\-%]/.test(text));
  const hasHeaderCol = !firstColNumeric || texts.some((line, index) => index > 0 && line[0] !== "" && /[^\d.\-%]/.test(line[0]));
  const dataStartRow = hasHeaderRow ? 1 : 0;
  const dataStartCol = hasHeaderCol ? 1 : 0;
  const labels: string[] = [];
  for (let rowOffset = dataStartRow; rowOffset < rows; rowOffset += 1) {
    labels.push(hasHeaderCol ? texts[rowOffset][0] || `第 ${rowOffset + 1} 行` : `第 ${rowOffset + 1} 行`);
  }
  const series: ChartData["series"] = [];
  for (let colOffset = dataStartCol; colOffset < cols; colOffset += 1) {
    const values: number[] = [];
    let numeric = false;
    for (let rowOffset = dataStartRow; rowOffset < rows; rowOffset += 1) {
      const value = grid[rowOffset][colOffset];
      if (value === null) values.push(0);
      else {
        values.push(value);
        numeric = true;
      }
    }
    if (!numeric) continue;
    const name = hasHeaderRow ? texts[0][colOffset] || `系列${colOffset + 1}` : `系列${colOffset + 1}`;
    series.push({ name, values });
  }
  return { labels, series };
}

// -------------------------------------------------- conditional formats

export interface DisplayedCell {
  value: CellInput;
  display: string;
}

/** 单元格的「计算值 + 显示文本」；本地新输入还没有服务端计算值时按现有规则兜底。 */
function displayedCell(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  row: number,
  col: number,
): DisplayedCell {
  const ref = cellKey(row, col);
  const cell = sheet.cells[ref];
  const computedCell = computed[ref];
  if (computedCell) return { value: computedCell.value, display: computedCell.error ?? computedCell.display };
  const input = cell?.input ?? null;
  if (typeof input === "string" && input.startsWith("=")) return { value: input, display: "" };
  return { value: input, display: formatDisplayValue(input, cell?.style?.numberFormat) };
}

function numericOf(value: CellInput | string): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return Number(value);
  const text = String(value ?? "").replace(/[,，\s]/g, "").replace(/[¥￥]/g, "").replace(/%$/, "");
  if (!text) return undefined;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function compareCellIs(rule: ConditionalFormatRule, cell: DisplayedCell): boolean {
  const operator = rule.operator ?? "equal";
  const actualNumber = typeof cell.value === "number" ? cell.value : numericOf(cell.display);
  const target1 = numericOf(rule.value1 ?? "");
  const target2 = numericOf(rule.value2 ?? "");
  // Blank amounts must not appear as non-zero differences.
  if (cell.display === "" && (operator === "notEqual" || operator === "lessThanOrEqual" || operator === "greaterThanOrEqual")) return false;
  const numeric =
    actualNumber !== undefined && target1 !== undefined && typeof cell.value !== "boolean" && cell.display !== "";
  if (numeric) {
    switch (operator) {
      case "greaterThan":
        return actualNumber > target1;
      case "lessThan":
        return actualNumber < target1;
      case "equal":
        return actualNumber === target1;
      case "notEqual":
        return actualNumber !== target1;
      case "lessThanOrEqual":
        return actualNumber <= target1;
      case "greaterThanOrEqual":
        return actualNumber >= target1;
      case "between":
        return target2 !== undefined && actualNumber >= target1 && actualNumber <= target2;
      case "notBetween":
        return target2 !== undefined && (actualNumber < target1 || actualNumber > target2);
      default:
        return false;
    }
  }
  const left = cell.display.toLowerCase();
  const right = String(rule.value1 ?? "").toLowerCase();
  const right2 = String(rule.value2 ?? "").toLowerCase();
  switch (operator) {
    case "greaterThan":
      return left > right;
    case "lessThan":
      return left < right;
    case "equal":
      return left === right;
    case "notEqual":
      return left !== right;
    case "lessThanOrEqual":
      return left <= right;
    case "greaterThanOrEqual":
      return left >= right;
    case "between":
      return left >= right && left <= right2;
    case "notBetween":
      return left < right || left > right2;
    default:
      return false;
  }
}

interface ConditionalEntry {
  cfId: string;
  range: ClientRange;
  rules: ConditionalFormatRule[];
  duplicateCounts?: Map<string, number>;
  /** 区域内的数值统计（数据条/色阶/图标集/排名共享）。 */
  stats?: RangeStats;
}

interface RangeStats {
  min: number;
  max: number;
  ascending: number[];
}

/** 数据条渲染参数：ratio 是数值在 [min,max] 中的位置，zeroRatio 是 0 点在条上的位置。 */
export interface DataBarVisual {
  ratio: number;
  zeroRatio: number;
  positiveColor: string;
  negativeColor: string;
  negative: boolean;
  /** Batch 9：方向（ltr 从左、rtl 从右生长）、实心样式、边框。 */
  direction: CFDataBarDirection;
  solid: boolean;
  border: boolean;
}

export interface IconSetVisual {
  iconSet: CFIconSetId;
  /** 0 = 最低档，levels-1 = 最高档。 */
  level: number;
  levels: number;
}

/** Batch 9：图标集元数据（图标数量、缺省阈值、面板下拉文案）。 */
export interface CFIconSetOption {
  value: CFIconSetId;
  label: string;
  levels: number;
  defaultThresholds: number[];
}

/** 内置图标集目录（Batch 9 扩到 7 种，与后端 CFIconSetId 一致）。 */
export const CF_ICON_SET_OPTIONS: CFIconSetOption[] = [
  { value: "arrows3", label: "3 箭头", levels: 3, defaultThresholds: [33, 67] },
  { value: "traffic3", label: "3 交通灯", levels: 3, defaultThresholds: [33, 67] },
  { value: "arrows4", label: "4 箭头", levels: 4, defaultThresholds: [25, 50, 75] },
  { value: "arrows5", label: "5 箭头", levels: 5, defaultThresholds: [20, 40, 60, 80] },
  { value: "ratings5", label: "5 星", levels: 5, defaultThresholds: [20, 40, 60, 80] },
  { value: "flags3", label: "3 旗标", levels: 3, defaultThresholds: [33, 67] },
  { value: "traffic4", label: "4 交通灯", levels: 4, defaultThresholds: [25, 50, 75] },
];

/** 图标集 → 图标数量（缺省 arrows3 = 3）。 */
export function cfIconSetLevels(iconSet: CFIconSetId | undefined): number {
  return CF_ICON_SET_OPTIONS.find((option) => option.value === iconSet)?.levels ?? 3;
}

/** 图标集 → 缺省阈值（百分比口径，长度为图标数 - 1）。 */
export function cfIconSetDefaultThresholds(iconSet: CFIconSetId | undefined): number[] {
  return [...(CF_ICON_SET_OPTIONS.find((option) => option.value === iconSet)?.defaultThresholds ?? [33, 67])];
}

/** 图标集 id → 面板/摘要文案（缺省按 arrows3）。 */
export function cfIconSetLabel(iconSet: CFIconSetId | undefined): string {
  return CF_ICON_SET_OPTIONS.find((option) => option.value === iconSet)?.label ?? "3 箭头";
}

export interface ConditionalVisual {
  /** 叠加到单元格的基础样式（值比较/文本/重复/排名/自定义公式规则）。 */
  style?: CellStyle;
  dataBar?: DataBarVisual;
  /** 色阶插值后的背景色。 */
  colorScale?: string;
  iconSet?: IconSetVisual;
  /** 命中的规则类型（便于 UI/testid 标注）。 */
  matched?: ConditionalFormatRule["type"];
}

export interface ConditionalFormatContext {
  /** 命中的条件格式样式（高优先级规则先取，只补空缺属性；基准样式由调用方叠加）。 */
  styleFor: (row: number, col: number, cell: DisplayedCell) => CellStyle | undefined;
  /** 数据条/色阶/图标集等视觉信息（Batch 1）。 */
  visualFor: (row: number, col: number, cell: DisplayedCell) => ConditionalVisual | undefined;
}

function numericValueOf(cell: DisplayedCell): number | undefined {
  const direct = numericOf(cell.value);
  if (direct !== undefined) return direct;
  return numericOf(cell.display);
}

function collectRangeStats(sheet: SheetTab, computed: Record<string, ComputedCellValue>, range: ClientRange): RangeStats {
  const values: number[] = [];
  const maxRow = Math.min(range.endRow, sheet.rowCount - 1);
  const maxCol = Math.min(range.endCol, sheet.colCount - 1);
  for (let row = Math.max(0, range.startRow); row <= maxRow; row += 1) {
    for (let col = Math.max(0, range.startCol); col <= maxCol; col += 1) {
      const numeric = numericValueOf(displayedCell(sheet, computed, row, col));
      if (numeric !== undefined) values.push(numeric);
    }
  }
  const ascending = [...values].sort((left, right) => left - right);
  return {
    min: ascending[0] ?? 0,
    max: ascending[ascending.length - 1] ?? 0,
    ascending,
  };
}

/** 阈值 → 区域内的实际数值（auto/min/max/百分比/百分位）。 */
export function resolveCFThreshold(
  threshold: CFThreshold | undefined,
  stats: RangeStats,
  fallback: "min" | "max",
): number {
  if (!threshold || threshold.type === "auto") return fallback === "min" ? stats.min : stats.max;
  if (threshold.type === "min") return stats.min;
  if (threshold.type === "max") return stats.max;
  const value = threshold.value ?? 0;
  if (threshold.type === "percent") return stats.min + (value / 100) * (stats.max - stats.min);
  if (threshold.type === "percentile") {
    if (!stats.ascending.length) return stats.min;
    const index = Math.min(
      stats.ascending.length - 1,
      Math.max(0, Math.round((value / 100) * (stats.ascending.length - 1))),
    );
    return stats.ascending[index];
  }
  return value;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function hexToRgb(color: string): [number, number, number] | undefined {
  const hex = color.trim().replace(/^#/, "");
  const expanded = hex.length === 3 ? [...hex].map((char) => `${char}${char}`).join("") : hex;
  if (!/^[0-9a-fA-F]{6}/.test(expanded)) return undefined;
  return [parseInt(expanded.slice(0, 2), 16), parseInt(expanded.slice(2, 4), 16), parseInt(expanded.slice(4, 6), 16)];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

/** 2/3 色色阶的插值：position 0..1。 */
export function interpolateScaleColor(colors: string[], position: number): string {
  const stops = (colors.length ? colors : ["#f8696b", "#ffeb84", "#63be7b"])
    .map(hexToRgb)
    .filter((entry): entry is [number, number, number] => Boolean(entry));
  const t = clamp01(position);
  if (!stops.length) return "transparent";
  if (stops.length === 1) return rgbToHex(stops[0]);
  if (stops.length === 2) {
    const [a, b] = stops;
    return rgbToHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  const [a, b, c] = stops;
  if (t <= 0.5) {
    const k = t * 2;
    return rgbToHex([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
  }
  const k = (t - 0.5) * 2;
  return rgbToHex([b[0] + (c[0] - b[0]) * k, b[1] + (c[1] - b[1]) * k, b[2] + (c[2] - b[2]) * k]);
}

function iconBucket(
  rule: ConditionalFormatRule,
  value: number,
  stats: RangeStats,
): IconSetVisual | undefined {
  const iconSet = rule.iconSet ?? "arrows3";
  const levels = cfIconSetLevels(iconSet);
  const expected = levels - 1;
  const thresholds = rule.thresholds?.length === expected
    ? rule.thresholds
    : cfIconSetDefaultThresholds(iconSet);
  if (stats.max === stats.min) return { iconSet, level: levels - 1, levels };
  let level = 0;
  for (const threshold of thresholds) {
    const boundary =
      rule.thresholdType === "number"
        ? threshold
        : stats.min + (threshold / 100) * (stats.max - stats.min);
    if (value >= boundary) level += 1;
  }
  return { iconSet, level: Math.min(levels - 1, level), levels };
}

/**
 * 排名命中（Batch 9：percent=true 时按「前/后 N%」计算命中名额，
 * 名额 = max(1, ceil(非空数值个数 × N / 100))）。
 */
function rankHit(rule: ConditionalFormatRule, value: number, stats: RangeStats): boolean {
  if (!stats.ascending.length) return false;
  const requested = Math.max(1, Math.min(100, Math.trunc(rule.rank ?? 10)));
  const count = rule.percent === true
    ? Math.max(1, Math.ceil((stats.ascending.length * requested) / 100))
    : Math.max(1, Math.min(stats.ascending.length, requested));
  if (rule.rankDirection === "bottom") {
    const threshold = stats.ascending[count - 1];
    return value <= threshold;
  }
  const threshold = stats.ascending[stats.ascending.length - count];
  return value >= threshold;
}

function customKey(cfId: string, ruleIndex: number, row: number, col: number): string {
  return `${cfId}\u0000${ruleIndex}\u0000${row},${col}`;
}

/** 服务端返回的自定义公式命中列表 → O(1) 查询集合。 */
export function buildCustomMatchSet(matches: readonly ConditionalMatch[] | undefined): Set<string> | undefined {
  if (!matches?.length) return undefined;
  const set = new Set<string>();
  for (const match of matches) {
    const parsed = parseCellRef(match.ref);
    if (!parsed) continue;
    set.add(customKey(match.cfId, match.ruleIndex, parsed.row, parsed.col));
  }
  return set;
}

function matchStyleRule(
  rule: ConditionalFormatRule,
  cell: DisplayedCell,
  entry: ConditionalEntry,
  row: number,
  col: number,
  customMatches: Set<string> | undefined,
): boolean {
  if (rule.type === "dataBar" || rule.type === "colorScale" || rule.type === "iconSet") return false;
  if (rule.type === "custom") {
    return Boolean(customMatches?.has(customKey(entry.cfId, entry.rules.indexOf(rule), row, col)));
  }
  if (rule.type === "rank") {
    const numeric = numericValueOf(cell);
    if (numeric === undefined) return false;
    return rankHit(rule, numeric, entry.stats ?? { min: numeric, max: numeric, ascending: [numeric] });
  }
  if (rule.type === "textContains") {
    return cell.display.toLowerCase().includes(String(rule.text ?? "").toLowerCase());
  }
  if (rule.type === "duplicate") {
    return cell.display !== "" && (entry.duplicateCounts?.get(cell.display) ?? 0) > 1;
  }
  return compareCellIs(rule, cell);
}

/** 预解析条件格式（重复值统计 / 区域数值统计 / 自定义公式命中），供网格逐格渲染。 */
export function buildConditionalFormatContext(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  customMatchesInput?: readonly ConditionalMatch[],
): ConditionalFormatContext | undefined {
  const formats = sheet.conditionalFormats ?? [];
  if (!formats.length) return undefined;
  const customMatches = buildCustomMatchSet(customMatchesInput);
  const entries: ConditionalEntry[] = [];
  for (const format of formats) {
    const range = parseRangeInput(format.range, sheet);
    if (!range) continue;
    let duplicateCounts: Map<string, number> | undefined;
    const needsStats = format.rules.some((rule) =>
      ["dataBar", "colorScale", "iconSet", "rank"].includes(rule.type),
    );
    if (format.rules.some((rule) => rule.type === "duplicate")) {
      duplicateCounts = new Map();
      const maxRow = Math.min(range.endRow, sheet.rowCount - 1);
      const maxCol = Math.min(range.endCol, sheet.colCount - 1);
      for (let row = Math.max(0, range.startRow); row <= maxRow; row += 1) {
        for (let col = Math.max(0, range.startCol); col <= maxCol; col += 1) {
          const { display } = displayedCell(sheet, computed, row, col);
          if (!display) continue;
          duplicateCounts.set(display, (duplicateCounts.get(display) ?? 0) + 1);
        }
      }
    }
    entries.push({
      cfId: format.id,
      range,
      rules: format.rules,
      duplicateCounts,
      ...(needsStats ? { stats: collectRangeStats(sheet, computed, range) } : {}),
    });
  }
  if (!entries.length) return undefined;
  const styleFor = (row: number, col: number, cell: DisplayedCell): CellStyle | undefined => {
    const applied: Record<string, unknown> = {};
    const assigned = new Set<string>();
    for (const entry of entries) {
      if (row < entry.range.startRow || row > entry.range.endRow) continue;
      if (col < entry.range.startCol || col > entry.range.endCol) continue;
      const rule = entry.rules.find((candidate) =>
        matchStyleRule(candidate, cell, entry, row, col, customMatches),
      );
      if (!rule?.style) continue;
      for (const [key, value] of Object.entries(rule.style)) {
        if (assigned.has(key) || value === undefined || value === null) continue;
        assigned.add(key);
        applied[key] = value;
      }
    }
    return Object.keys(applied).length ? (applied as CellStyle) : undefined;
  };
  return {
    styleFor,
    visualFor(row, col, cell) {
      const visual: ConditionalVisual = {};
      const style = styleFor(row, col, cell);
      if (style) visual.style = style;
      const numeric = numericValueOf(cell);
      for (const entry of entries) {
        if (row < entry.range.startRow || row > entry.range.endRow) continue;
        if (col < entry.range.startCol || col > entry.range.endCol) continue;
        for (const [ruleIndex, rule] of entry.rules.entries()) {
          if (rule.type === "dataBar" && numeric !== undefined && !visual.dataBar) {
            const stats = entry.stats ?? { min: numeric, max: numeric, ascending: [numeric] };
            const low = resolveCFThreshold(rule.min, stats, "min");
            const high = resolveCFThreshold(rule.max, stats, "max");
            const span = high - low;
            const ratio = span === 0 ? 1 : clamp01((numeric - low) / span);
            const negative = numeric < 0;
            const zeroRatio =
              low < 0 && high > 0 ? clamp01((0 - low) / span) : low >= 0 ? 0 : 1;
            visual.dataBar = {
              ratio,
              zeroRatio,
              positiveColor: rule.positiveColor ?? "#638ec6",
              negativeColor: rule.negativeColor ?? "#e06666",
              negative,
              direction: rule.direction === "rtl" ? "rtl" : "ltr",
              solid: rule.barStyle === "solid",
              border: rule.border === true,
            };
            visual.matched = visual.matched ?? "dataBar";
          } else if (rule.type === "colorScale" && numeric !== undefined && !visual.colorScale) {
            const stats = entry.stats ?? { min: numeric, max: numeric, ascending: [numeric] };
            const low = resolveCFThreshold(rule.min, stats, "min");
            const high = resolveCFThreshold(rule.max, stats, "max");
            const t = high === low ? 0.5 : clamp01((numeric - low) / (high - low));
            visual.colorScale = interpolateScaleColor(rule.colors ?? [], t);
            visual.matched = visual.matched ?? "colorScale";
          } else if (rule.type === "iconSet" && numeric !== undefined && !visual.iconSet) {
            const stats = entry.stats ?? { min: numeric, max: numeric, ascending: [numeric] };
            visual.iconSet = iconBucket(rule, numeric, stats);
            visual.matched = visual.matched ?? "iconSet";
          } else if (rule.type === "rank" && numeric !== undefined && !visual.matched) {
            const stats = entry.stats ?? { min: numeric, max: numeric, ascending: [numeric] };
            if (rankHit(rule, numeric, stats)) visual.matched = "rank";
          } else if (rule.type === "custom" && !visual.matched) {
            if (customMatches?.has(customKey(entry.cfId, ruleIndex, row, col))) visual.matched = "custom";
          }
        }
      }
      return Object.keys(visual).length ? visual : undefined;
    },
  };
}

// ---------------------------------------------------- data validations

const WEB_OPERATOR_LABELS: Record<ComparisonOperator, string> = {
  greaterThan: "大于",
  lessThan: "小于",
  equal: "等于",
  between: "介于",
  notBetween: "不介于",
};

export function validationRangeText(validation: DataValidation): string {
  const label = WEB_OPERATOR_LABELS[validation.operator ?? "equal"];
  if (validation.operator === "between" || validation.operator === "notBetween") {
    return `${label} ${validation.value1} 和 ${validation.value2}`;
  }
  return `${label} ${validation.value1}`;
}

export function validationDescription(validation: DataValidation): string {
  if (validation.type === "list") return `下拉列表：${(validation.values ?? []).join(" / ")}`;
  if (validation.type === "number") return `数值${validationRangeText(validation)}`;
  return `文本长度${validationRangeText(validation)}`;
}

/** 找到覆盖该单元格的数据验证（多条重叠时取第一条）。 */
export function validationForCell(sheet: SheetTab, row: number, col: number): DataValidation | undefined {
  for (const validation of sheet.validations ?? []) {
    const range = parseRangeInput(validation.range, sheet);
    if (!range) continue;
    if (row >= range.startRow && row <= range.endRow && col >= range.startCol && col <= range.endCol) {
      return validation;
    }
  }
  return undefined;
}

function compareValidationValue(validation: DataValidation, actual: number): boolean {
  const value1 = validation.value1 ?? 0;
  const value2 = validation.value2;
  switch (validation.operator ?? "equal") {
    case "greaterThan":
      return actual > value1;
    case "lessThan":
      return actual < value1;
    case "equal":
      return actual === value1;
    case "between":
      return value2 !== undefined && actual >= value1 && actual <= value2;
    case "notBetween":
      return value2 !== undefined && (actual < value1 || actual > value2);
    default:
      return true;
  }
}

/**
 * 校验编辑提交值（空白始终允许）；index 用于生成默认提示。
 * 返回 ok=false 时 message 是要展示给用户的提示。
 */
export function matchesDataValidation(validation: DataValidation, raw: CellInput): { ok: boolean; message: string } {
  const blank = raw === null || raw === undefined || raw === "";
  if (blank) return { ok: true, message: "" };
  const fail = (fallback: string) => ({ ok: false, message: validation.message || fallback });
  if (validation.type === "list") {
    const options = validation.values ?? [];
    const text = typeof raw === "string" ? raw.trim() : String(raw);
    return options.includes(text)
      ? { ok: true, message: "" }
      : fail(`输入值必须是列表中的选项：${options.slice(0, 12).join("、")}`);
  }
  if (validation.type === "number") {
    const numeric = numericOf(raw);
    if (numeric === undefined) return fail(`请输入数字（要求${validationRangeText(validation)}）`);
    return compareValidationValue(validation, numeric)
      ? { ok: true, message: "" }
      : fail(`数值必须${validationRangeText(validation)}`);
  }
  const length = [...String(raw)].length;
  return compareValidationValue(validation, length)
    ? { ok: true, message: "" }
    : fail(`文本长度必须${validationRangeText(validation)}`);
}

// ------------------------------------------ formula copy / paste / fill
//
// Excel 语义：复制/填充公式时，相对引用按偏移量平移，`$` 锁定的行/列不动；
// 区域两端一起平移；整列 A:A / 整行 1:5 只按对应方向平移；字符串字面量、
// 错误值、函数名、命名区域原样保留；平移后越界的引用变成 #REF!。

/** 与服务端一致的引用上限（model.ts MAX_ROW_COUNT / MAX_COL_COUNT）。 */
export const MAX_FORMULA_ROW = 50_000;
export const MAX_FORMULA_COL = 200;

/** 公式里的错误字面量：绝不能被当成引用改写。 */
const FORMULA_ERROR_LITERALS = [
  "#GETTING_DATA",
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#NULL!",
  "#CIRC!",
];

const REFERENCE_TOKEN =
  /^(?:\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d{1,7}:\$?\d{1,7})/;

const SHEET_PREFIX_SUFFIX = /(?:'(?:[^']|'')*'|[A-Za-z_\u4e00-\u9fa5][\w.\u4e00-\u9fa5]*)!$/;

type TokenTranslation = { text: string } | null;

function translateCellToken(token: string, dRow: number, dCol: number): TokenTranslation {
  const match = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/.exec(token);
  if (!match) return null;
  const colAbsolute = match[1] === "$";
  const rowAbsolute = match[3] === "$";
  const row = Number(match[4]) - 1;
  const col = colIndex(match[2]);
  if (row < 0 || col < 0) return null;
  const nextRow = rowAbsolute ? row : row + dRow;
  const nextCol = colAbsolute ? col : col + dCol;
  if (nextRow < 0 || nextCol < 0 || nextRow >= MAX_FORMULA_ROW || nextCol >= MAX_FORMULA_COL) {
    return { text: "#REF!" };
  }
  return { text: `${colAbsolute ? "$" : ""}${colLabel(nextCol)}${rowAbsolute ? "$" : ""}${nextRow + 1}` };
}

function translateWholeColumnToken(token: string, dCol: number): TokenTranslation {
  const match = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})$/.exec(token);
  if (!match) return null;
  const startAbsolute = match[1] === "$";
  const endAbsolute = match[3] === "$";
  const startCol = colIndex(match[2]);
  const endCol = colIndex(match[4]);
  if (startCol < 0 || endCol < 0) return null;
  const nextStart = startAbsolute ? startCol : startCol + dCol;
  const nextEnd = endAbsolute ? endCol : endCol + dCol;
  if (nextStart < 0 || nextEnd < 0 || nextStart >= MAX_FORMULA_COL || nextEnd >= MAX_FORMULA_COL) {
    return { text: "#REF!" };
  }
  return {
    text: `${startAbsolute ? "$" : ""}${colLabel(nextStart)}:${endAbsolute ? "$" : ""}${colLabel(nextEnd)}`,
  };
}

function translateWholeRowToken(token: string, dRow: number): TokenTranslation {
  const match = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})$/.exec(token);
  if (!match) return null;
  const startAbsolute = match[1] === "$";
  const endAbsolute = match[3] === "$";
  const startRow = Number(match[2]) - 1;
  const endRow = Number(match[4]) - 1;
  if (startRow < 0 || endRow < 0) return null;
  const nextStart = startAbsolute ? startRow : startRow + dRow;
  const nextEnd = endAbsolute ? endRow : endRow + dRow;
  if (nextStart < 0 || nextEnd < 0 || nextStart >= MAX_FORMULA_ROW || nextEnd >= MAX_FORMULA_ROW) {
    return { text: "#REF!" };
  }
  return {
    text: `${startAbsolute ? "$" : ""}${nextStart + 1}:${endAbsolute ? "$" : ""}${nextEnd + 1}`,
  };
}

function translateReferenceToken(token: string, dRow: number, dCol: number): TokenTranslation {
  if (token.includes(":")) {
    const cellArea = /^(\$?[A-Za-z]{1,3}\$?\d{1,7}):(\$?[A-Za-z]{1,3}\$?\d{1,7})$/.exec(token);
    if (cellArea) {
      const start = translateCellToken(cellArea[1], dRow, dCol);
      const end = translateCellToken(cellArea[2], dRow, dCol);
      if (!start || !end) return null;
      if (start.text === "#REF!" || end.text === "#REF!") return { text: "#REF!" };
      return { text: `${start.text}:${end.text}` };
    }
    const wholeCols = translateWholeColumnToken(token, dCol);
    if (wholeCols) return wholeCols;
    return translateWholeRowToken(token, dRow);
  }
  return translateCellToken(token, dRow, dCol);
}

/** 读取字符串字面量（"" 转义），返回结束位置；未闭合时返回源码长度。 */
function scanQuoted(text: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === quote) {
      if (text[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

/**
 * 按 (dRow, dCol) 偏移重写公式里的相对引用（复制/粘贴、填充柄共用）。
 *
 * - `=` 开头才处理；非公式原样返回；
 * - `$A$1` / `$A1` / `A$1` 的 `$` 分别锁定列/行；
 * - 区域 `A1:B2` 两端一起平移，任一端越界 → 整个引用变 `#REF!`；
 * - 整列 `A:C`、整行 `1:5` 只按对应方向平移；
 * - 跨表前缀（`Sheet2!`、`'我的 表'!`）不改表名，只平移后面的引用；
 * - 字符串字面量、错误值、函数名/命名区域保持原样；
 * - 越界（行<1、列<0、超出上限）变成 `#REF!`。
 */
export function translateFormula(formula: string, dRow: number, dCol: number): string {
  if (typeof formula !== "string" || !formula.startsWith("=")) return formula;
  if (!Number.isFinite(dRow) || !Number.isFinite(dCol)) return formula;
  const rowDelta = Math.trunc(dRow);
  const colDelta = Math.trunc(dCol);
  if (!rowDelta && !colDelta) return formula;
  const body = formula.slice(1);
  let output = "";
  let index = 0;
  while (index < body.length) {
    const char = body[index];
    if (char === '"') {
      const end = scanQuoted(body, index, '"');
      output += body.slice(index, end);
      index = end;
      continue;
    }
    if (char === "'") {
      // 带引号的工作表名（可能包含空格/特殊字符），整段原样保留，后续引用照常处理。
      const end = scanQuoted(body, index, "'");
      output += body.slice(index, end);
      index = end;
      continue;
    }
    if (char === "#") {
      const literal = FORMULA_ERROR_LITERALS.find((candidate) =>
        body.slice(index).toUpperCase().startsWith(candidate.toUpperCase()),
      );
      if (literal) {
        output += body.slice(index, index + literal.length);
        index += literal.length;
        continue;
      }
      output += char;
      index += 1;
      continue;
    }
    const previous = index > 0 ? body[index - 1] : "";
    if (previous && /[A-Za-z0-9_$.]/.test(previous)) {
      output += char;
      index += 1;
      continue;
    }
    const match = REFERENCE_TOKEN.exec(body.slice(index));
    if (!match) {
      output += char;
      index += 1;
      continue;
    }
    const token = match[0];
    const end = index + token.length;
    const nextChar = body[end] ?? "";
    // 引用后面紧跟字母/数字/下划线时，它其实是更长标识符的一部分（如 LOG10）：整段原样保留。
    if (/[A-Za-z0-9_$]/.test(nextChar)) {
      let runEnd = end;
      while (runEnd < body.length && /[A-Za-z0-9_$.]/.test(body[runEnd])) runEnd += 1;
      output += body.slice(index, runEnd);
      index = runEnd;
      continue;
    }
    // 函数调用（如 LOG10(、ROW1(）不是引用，原样保留。
    if (nextChar === "(") {
      output += token;
      index = end;
      continue;
    }
    const translated = translateReferenceToken(token, rowDelta, colDelta);
    if (!translated) {
      output += token;
      index = end;
      continue;
    }
    if (translated.text === "#REF!") {
      // 整段引用越界时 Excel 会丢掉工作表前缀，直接显示 #REF!。
      output = output.replace(SHEET_PREFIX_SUFFIX, "");
    }
    output += translated.text;
    index = end;
  }
  return `=${output}`;
}

/** 内部复制 → 粘贴：整块 TSV 逐格按 (dRow, dCol) 重写公式，值保持原样。 */
export function translatePasteMatrix(rows: string[][], dRow: number, dCol: number): string[][] {
  if (!dRow && !dCol) return rows;
  return rows.map((row) => row.map((cell) => translateFormula(cell, dRow, dCol)));
}

export interface FillSourceRect {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface FillSource {
  srcRow: number;
  srcCol: number;
  dRow: number;
  dCol: number;
}

/**
 * 填充柄：目标单元格对应源选区里的哪一格，以及公式需要的偏移量。
 * 选区为 m×n 时按行/列循环平铺（与 Excel 拖拽多格选区一致）。
 */
export function fillSourceFor(source: FillSourceRect, targetRow: number, targetCol: number): FillSource {
  const height = Math.max(1, source.endRow - source.startRow + 1);
  const width = Math.max(1, source.endCol - source.startCol + 1);
  const rowOffset = ((targetRow - source.startRow) % height + height) % height;
  const colOffset = ((targetCol - source.startCol) % width + width) % width;
  const srcRow = source.startRow + rowOffset;
  const srcCol = source.startCol + colOffset;
  return { srcRow, srcCol, dRow: targetRow - srcRow, dCol: targetCol - srcCol };
}

// ------------------------------------------------------------------- print

/** 打印/另存 PDF 时最多渲染的行数，避免上千行的大表把浏览器打印对话框卡死。 */
export const PRINT_MAX_ROWS = 2_000;
export const PRINT_MAX_COLS = 200;

export interface PrintBounds {
  /** 实际打印行数（已截断）。 */
  rows: number;
  /** 实际打印列数（已截断）。 */
  cols: number;
  /** 内容超出上限被截断时为 true。 */
  truncated: boolean;
  /** 需要作为 <thead> 每页重复的表头行数（优先用冻结行，否则首行）。 */
  headerRows: number;
  /** 完整内容的行/列数（截断前）。 */
  totalRows: number;
  totalCols: number;
}

/**
 * 打印区域：网格是虚拟滚动的，屏幕 DOM 里只有可见单元格，所以打印用独立的
 * 静态 <table> 渲染整张已用区域；这里计算它的边界与重复表头行数。
 */
export function sheetPrintBounds(sheet: SheetTab): PrintBounds {
  let maxRow = 0;
  let maxCol = 0;
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    const parsed = parseCellRef(ref);
    if (!parsed) continue;
    if (parsed.row > maxRow) maxRow = parsed.row;
    if (parsed.col > maxCol) maxCol = parsed.col;
  }
  for (const merge of sheet.merges ?? []) {
    const parsed = parseRangeInput(merge);
    if (!parsed) continue;
    maxRow = Math.max(maxRow, parsed.endRow);
    maxCol = Math.max(maxCol, parsed.endCol);
  }
  const totalRows = Math.max(1, maxRow + 1);
  const totalCols = Math.max(1, maxCol + 1);
  const rows = Math.min(totalRows, PRINT_MAX_ROWS);
  const cols = Math.min(totalCols, PRINT_MAX_COLS);
  const frozen = clamp(sheet.frozenRows ?? 0, 0, rows);
  const headerRows = frozen > 0 ? frozen : rows > 1 ? 1 : 0;
  return {
    rows,
    cols,
    truncated: totalRows > rows || totalCols > cols,
    headerRows,
    totalRows,
    totalCols,
  };
}


// ---------------------------------------------------------- persisted filter

/** 当前生效的筛选：应用了筛选视图时取视图过滤，否则取工作表持久化筛选。 */
export function effectiveSheetFilter(sheet: SheetTab): SheetFilter | undefined {
  if (sheet.activeFilterViewId) {
    const view = (sheet.filterViews ?? []).find((candidate) => candidate.id === sheet.activeFilterViewId);
    if (view) return view.filter;
  }
  return sheet.filter;
}

/**
 * Batch 12：把任意形态的筛选归一化成条件列表（旧版顶层 column/values/text → 单条件）。
 * 与服务端 `model.sheetFilterConditions` 同语义，前端渲染/编辑/摘要共用。
 */
export function filterConditionList(filter: SheetFilter | undefined): SheetFilterCondition[] {
  if (!filter) return [];
  if (filter.conditions?.length) {
    return filter.conditions.map((condition) => ({
      column: condition.column,
      ...(condition.values?.length ? { values: [...condition.values] } : {}),
      ...(condition.hideEmpty ? { hideEmpty: true } : {}),
      ...(condition.text ? { text: { ...condition.text } } : {}),
    }));
  }
  const legacy = Boolean(filter.values?.length || filter.hideEmpty === true || filter.text);
  if (!legacy) return [];
  return [
    {
      column: filter.column,
      ...(filter.values?.length ? { values: [...filter.values] } : {}),
      ...(filter.hideEmpty ? { hideEmpty: true } : {}),
      ...(filter.text ? { text: { ...filter.text } } : {}),
    },
  ];
}

/** Batch 12：筛选条件数量（0 = 未设置有效条件）。 */
export function filterConditionCount(filter: SheetFilter | undefined): number {
  return filterConditionList(filter).length;
}

/** Batch 12：筛选逻辑（显式多条件且 logic="or" 时为 or，其余为 and）。 */
export function filterLogicOf(filter: SheetFilter | undefined): SheetFilterLogic {
  return filter?.conditions?.length && filter.logic === "or" ? "or" : "and";
}

/** Batch 12：单个条件的中文摘要（不含列名）。 */
export function filterConditionSummaryOf(condition: SheetFilterCondition): string {
  const parts: string[] = [];
  if (condition.values?.length) parts.push(`显示 ${condition.values.length} 个值`);
  if (condition.text) {
    const label =
      FILTER_TEXT_OPERATOR_OPTIONS.find((option) => option.value === condition.text!.operator)?.label ?? "包含";
    parts.push(`文本${label}「${condition.text.value}」`);
  }
  if (condition.hideEmpty) parts.push("隐藏空值");
  return parts.length ? parts.join("，") : "未设置条件";
}

/** 单个条件是否命中显示值（values / text / hideEmpty 同时满足）。 */
export function filterConditionKeepsValue(display: string, condition: SheetFilterCondition): boolean {
  const empty = display.trim() === "";
  if (condition.hideEmpty === true && empty) return false;
  if (condition.values?.length && !condition.values.includes(display)) return false;
  if (condition.text && !filterTextMatches(display, condition.text)) return false;
  return true;
}

/** 根据筛选（或已应用的筛选视图）计算需要隐藏的行；没有筛选/条件时返回 null。 */
export function filterHiddenRows(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
): Set<number> | null {
  const filter = effectiveSheetFilter(sheet);
  if (!filter) return null;
  const conditions = filterConditionList(filter);
  if (!conditions.length) return null;
  if (conditions.some((condition) => condition.column < 0 || condition.column >= sheet.colCount)) return null;
  const logic = filterLogicOf(filter);
  const range = parseRangeInput(filter.range, sheet);
  if (!range) return null;
  const hidden = new Set<number>();
  const maxRow = Math.min(range.endRow, sheet.rowCount - 1);
  // Batch 10：有表头筛选区域时，区域首行是表头，不参与隐藏（否则表头会被筛掉）。
  const headerRegion = sheet.autoFilter ? parseRangeInput(sheet.autoFilter, sheet) : undefined;
  const firstRow =
    headerRegion && range.startRow <= headerRegion.startRow ? headerRegion.startRow + 1 : range.startRow;
  for (let row = Math.max(0, firstRow); row <= maxRow; row += 1) {
    const matches = conditions.map((condition) =>
      filterConditionKeepsValue(displayedCell(sheet, computed, row, condition.column).display, condition),
    );
    const visible = logic === "or" ? matches.some(Boolean) : matches.every(Boolean);
    if (!visible) hidden.add(row);
  }
  return hidden;
}

/** 筛选面板的候选值：区域内该列出现过的显示值（去重、排序、最多 200 个）。 */
export function distinctFilterValues(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  rangeText: string,
  column: number,
): string[] {
  const range = parseRangeInput(rangeText, sheet);
  if (!range) return [];
  const seen = new Set<string>();
  const maxRow = Math.min(range.endRow, sheet.rowCount - 1);
  for (let row = Math.max(0, range.startRow); row <= maxRow; row += 1) {
    const { display } = displayedCell(sheet, computed, row, column);
    if (display !== "" && !seen.has(display)) seen.add(display);
    if (seen.size >= 200) break;
  }
  return [...seen].sort((left, right) => left.localeCompare(right, "zh-CN", { numeric: true }));
}

// ------------------------------------------- 表头筛选按钮（Batch 10）

/** 表头筛选下拉默认最多展示的唯一值数量。 */
export const FILTER_VALUE_LIST_LIMIT = 50;

/** 表头筛选区域（工作表存在筛选区域 / 筛选条件时返回）。 */
export interface FilterHeaderRegion {
  /** 标准 A1 区域（用于创建筛选与排序）。 */
  range: string;
  /** 表头行（区域首行），筛选按钮渲染在这一行。 */
  headerRow: number;
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
  /** 当前筛选条件所在列（高亮筛选图标；多列时为第一列，兼容旧调用）。 */
  activeColumn?: number;
  /** Batch 12：所有带筛选条件的列（多列按钮同时高亮）。 */
  activeColumns: number[];
}

/**
 * 计算表头筛选按钮的渲染区域：
 *   1. `sheet.autoFilter`（通过筛选面板「显示表头筛选按钮」持久化）；
 *   2. 否则回退到当前生效筛选（`sheet.filter` / 活动筛选视图）的区域（旧数据兼容）。
 * 两者都没有时返回 undefined —— 表头不显示筛选按钮。
 */
export function filterHeaderRegion(sheet: SheetTab): FilterHeaderRegion | undefined {
  const filter = effectiveSheetFilter(sheet);
  const rangeText = sheet.autoFilter ?? filter?.range;
  if (!rangeText) return undefined;
  const range = parseRangeInput(rangeText, sheet);
  if (!range) return undefined;
  const activeColumns = [...new Set(filterConditionList(filter).map((condition) => condition.column))];
  return {
    range: formatRangeRange(range),
    headerRow: range.startRow,
    startRow: range.startRow,
    endRow: range.endRow,
    startCol: range.startCol,
    endCol: range.endCol,
    ...(activeColumns.length ? { activeColumn: activeColumns[0] } : {}),
    activeColumns,
  };
}

/** 文本条件是否命中显示值（大小写不敏感，与飞书/Excel 的文本筛选一致）。 */
export function filterTextMatches(display: string, condition: SheetFilterText): boolean {
  const haystack = display.toLowerCase();
  const needle = condition.value.trim().toLowerCase();
  if (!needle) return true;
  switch (condition.operator) {
    case "contains":
      return haystack.includes(needle);
    case "notContains":
      return !haystack.includes(needle);
    case "beginsWith":
      return haystack.startsWith(needle);
    case "endsWith":
      return haystack.endsWith(needle);
    default:
      return true;
  }
}

/** 合法的文本筛选操作符（下拉选项 / 校验共用）。 */
export const FILTER_TEXT_OPERATOR_OPTIONS: Array<{ value: SheetFilterTextOperator; label: string }> = [
  { value: "contains", label: "包含" },
  { value: "notContains", label: "不包含" },
  { value: "beginsWith", label: "开头是" },
  { value: "endsWith", label: "结尾是" },
];

/** 筛选是否有实际条件（无条件的表头筛选区域不隐藏任何行）。 */
export function filterHasConditions(filter: SheetFilter | undefined): boolean {
  return filterConditionList(filter).length > 0;
}

/** 单个值是否被当前筛选条件保留（按第一条条件；多列请用 filterConditionKeepsValue）。 */
export function filterKeepsDisplayValue(display: string, filter: SheetFilter): boolean {
  const conditions = filterConditionList(filter);
  if (!conditions.length) return true;
  return filterConditionKeepsValue(display, conditions[0]);
}

export interface HeaderFilterValues {
  /** 去重、自然排序后的候选值（最多 FILTER_VALUE_LIST_LIMIT 个）。 */
  values: string[];
  /** 搜索过滤前的唯一值总数。 */
  total: number;
  truncated: boolean;
}

/**
 * 表头筛选下拉的候选值（区域该列的数据行显示值）：去重、自然排序、最多 50 个，
 * 支持按搜索词过滤（大小写不敏感包含）。区域首行是表头，不进入候选；空值也不在
 * 列表里（用「隐藏空值」开关控制）。
 */
export function headerFilterValues(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  rangeText: string,
  column: number,
  search = "",
): HeaderFilterValues {
  const range = parseRangeInput(rangeText, sheet);
  if (!range) return { values: [], total: 0, truncated: false };
  const seen = new Set<string>();
  const maxRow = Math.min(range.endRow, sheet.rowCount - 1);
  for (let row = Math.max(0, range.startRow + 1); row <= maxRow; row += 1) {
    const { display } = displayedCell(sheet, computed, row, column);
    if (display !== "") seen.add(display);
  }
  const all = [...seen].sort((left, right) => left.localeCompare(right, "zh-CN", { numeric: true }));
  const keyword = search.trim().toLowerCase();
  const matched = keyword ? all.filter((value) => value.toLowerCase().includes(keyword)) : all;
  return {
    values: matched.slice(0, FILTER_VALUE_LIST_LIMIT),
    total: all.length,
    truncated: matched.length > FILTER_VALUE_LIST_LIMIT,
  };
}

const FILTER_TEXT_OPERATOR_VALUES: readonly SheetFilterTextOperator[] = [
  "contains",
  "notContains",
  "beginsWith",
  "endsWith",
];

/** 单个筛选条件的草稿收敛（纯函数，服务端归一化的前端镜像）。 */
export function buildSheetFilterCondition(input: {
  column?: unknown;
  values?: unknown;
  hideEmpty?: unknown;
  text?: unknown;
}): SheetFilterCondition | undefined {
  const column = Math.trunc(Number(input.column));
  if (!Number.isFinite(column) || column < 0) return undefined;
  const values: string[] = [];
  if (Array.isArray(input.values)) {
    for (const value of input.values) {
      if (typeof value !== "string") continue;
      if (value === "" || values.includes(value)) continue;
      values.push(value);
      if (values.length >= 200) break;
    }
  }
  const textInput =
    input.text && typeof input.text === "object" ? (input.text as { operator?: unknown; value?: unknown }) : undefined;
  const operator = textInput?.operator;
  const textValue = typeof textInput?.value === "string" ? textInput.value.trim() : "";
  const text =
    operator && FILTER_TEXT_OPERATOR_VALUES.includes(operator as SheetFilterTextOperator) && textValue
      ? { operator: operator as SheetFilterTextOperator, value: textValue.slice(0, 200) }
      : undefined;
  const hideEmpty = input.hideEmpty === true;
  if (!values.length && !hideEmpty && !text) return undefined;
  return {
    column,
    ...(values.length ? { values } : {}),
    ...(hideEmpty ? { hideEmpty: true } : {}),
    ...(text ? { text } : {}),
  };
}

/** 条件列表 + 逻辑 → 筛选（单条件输出旧版单列形态，向后兼容）。 */
export function buildFilterFromConditions(
  range: string,
  conditions: readonly SheetFilterCondition[],
  logic: SheetFilterLogic = "and",
): SheetFilter | undefined {
  const cleanedRange = String(range ?? "").trim();
  if (!cleanedRange || !conditions.length) return undefined;
  const cleaned = conditions.map((condition) => ({
    column: condition.column,
    ...(condition.values?.length ? { values: [...condition.values] } : {}),
    ...(condition.hideEmpty ? { hideEmpty: true } : {}),
    ...(condition.text ? { text: { ...condition.text } } : {}),
  }));
  if (cleaned.length === 1) {
    const first = cleaned[0];
    return {
      range: cleanedRange,
      column: first.column,
      ...(first.values?.length ? { values: first.values } : {}),
      ...(first.hideEmpty ? { hideEmpty: true } : {}),
      ...(first.text ? { text: first.text } : {}),
    };
  }
  return { range: cleanedRange, column: cleaned[0].column, conditions: cleaned, logic: logic === "or" ? "or" : "and" };
}

export interface HeaderFilterInput {
  range: string;
  column?: number;
  values?: string[];
  hideEmpty?: boolean;
  text?: SheetFilterText | null;
  /** Batch 12：多列条件草稿（优先于单列 column/values/text）。 */
  conditions?: Array<{
    column: number;
    values?: string[];
    hideEmpty?: boolean;
    text?: SheetFilterText | null;
  }>;
  logic?: SheetFilterLogic;
}

/**
 * 把下拉草稿收敛成 `SheetFilter`（纯函数）：
 *   - 空值去重/去空白、最多 200 个；文本条件值为空 / 操作符非法则丢弃；
 *   - 没有任何条件时返回 undefined（调用方据此清除 `sheet.filter`）；
 *   - 单条件输出旧版单列形态；多条件输出 `{range, column, conditions, logic}`。
 */
export function buildSheetFilter(input: HeaderFilterInput): SheetFilter | undefined {
  const range = String(input.range ?? "").trim();
  if (!range) return undefined;
  const conditions: SheetFilterCondition[] = [];
  if (Array.isArray(input.conditions)) {
    for (const raw of input.conditions.slice(0, 10)) {
      const condition = buildSheetFilterCondition(raw);
      if (condition) conditions.push(condition);
    }
  } else {
    const condition = buildSheetFilterCondition(input);
    if (condition) conditions.push(condition);
  }
  return buildFilterFromConditions(range, conditions, input.logic);
}

/**
 * Batch 12：把「某一列的新条件」写入筛选（替换该列旧条件、保留其它列条件）。
 * 表头下拉「应用筛选 / 添加到筛选」共用：应用=替换本列，添加=保留其它列。
 */
export function upsertSheetFilterCondition(
  filter: SheetFilter | undefined,
  range: string,
  condition: SheetFilterCondition,
): SheetFilter | undefined {
  const conditions = filterConditionList(filter).filter((entry) => entry.column !== condition.column);
  conditions.push(condition);
  return buildFilterFromConditions(range, conditions, filterLogicOf(filter));
}

/** Batch 12：删除某列条件（其余条件保留）。 */
export function removeSheetFilterCondition(
  filter: SheetFilter | undefined,
  column: number,
): SheetFilter | undefined {
  const conditions = filterConditionList(filter).filter((entry) => entry.column !== column);
  return buildFilterFromConditions(filter?.range ?? "", conditions, filterLogicOf(filter));
}

/** Batch 12：切换 AND / OR（没有多列条件时返回原筛选）。 */
export function setSheetFilterLogic(
  filter: SheetFilter | undefined,
  logic: SheetFilterLogic,
): SheetFilter | undefined {
  const conditions = filterConditionList(filter);
  if (!conditions.length) return undefined;
  return buildFilterFromConditions(filter?.range ?? "", conditions, logic);
}

/** 单条条件的中文摘要（含列名；条件列表 / 横幅共用）。 */
export function filterConditionLabel(condition: SheetFilterCondition): string {
  return `第 ${colLabel(condition.column)} 列：${filterConditionSummaryOf(condition)}`;
}

/** 筛选条件的中文摘要（横幅 / 下拉状态行共用；多列时带 AND/OR 与每列条件）。 */
export function filterConditionSummary(filter: SheetFilter | undefined): string {
  const conditions = filterConditionList(filter);
  if (!conditions.length) return "未设置筛选条件";
  if (conditions.length === 1) return filterConditionSummaryOf(conditions[0]);
  return `${filterLogicOf(filter) === "or" ? "OR" : "AND"}：${conditions.map(filterConditionLabel).join("；")}`;
}

/** Batch 12：整份筛选的中文摘要（横幅用，与 filterConditionSummary 同义但更完整）。 */
export function describeSheetFilter(filter: SheetFilter | undefined): string {
  return filterConditionSummary(filter);
}

/**
 * 表头筛选下拉「升序/降序」→ 既有排序端点参数：
 * `POST /sheets/:id/sheets/:sheetId/sort` 的 column 是区域内的 1-based 相对列。
 * 排序区域从表头行的**下一行**开始（表头不参与排序），列号按新区域起点换算。
 */
export function filterSortPayload(
  range: ClientRange,
  column: number,
  ascending: boolean,
): { range: string; column: number; ascending: boolean } {
  const startRow = Math.min(range.endRow, range.startRow + 1);
  return {
    range: formatRangeRange({ ...range, startRow }),
    column: Math.max(1, column - range.startCol + 1),
    ascending,
  };
}

/** 下拉浮层定位（纯函数）：优先在按钮下方，超出视口时上移 / 左右收拢。 */
export function filterDropdownPosition(
  anchor: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number },
  size: { width: number; height: number } = { width: 300, height: 380 },
  margin = 8,
): { left: number; top: number } {
  const left = Math.min(Math.max(margin, anchor.left), Math.max(margin, viewport.width - size.width - margin));
  const below = anchor.top + anchor.height + 4;
  const top =
    below + size.height > viewport.height - margin
      ? Math.max(margin, anchor.top - size.height - 4)
      : Math.min(below, Math.max(margin, viewport.height - size.height - margin));
  return { left: Math.round(left), top: Math.round(top) };
}

// -------------------------------------------- hidden rows/cols + groups

export interface SheetVisibility {
  rows: Set<number>;
  cols: Set<number>;
}

/**
 * 隐藏行/列 + 分组折叠合并后的「不可见索引」（Batch 1）。
 * 折叠分组保留首行/首列作为「+」按钮落点，隐藏其余成员（与 Grid 头部的折叠按钮一致）。
 */
export function sheetHiddenIndices(sheet: SheetTab): SheetVisibility {
  const rows = new Set<number>(sheet.hiddenRows ?? []);
  const cols = new Set<number>(sheet.hiddenCols ?? []);
  for (const group of sheet.groups ?? []) {
    if (!group.collapsed) continue;
    const target = group.orientation === "row" ? rows : cols;
    for (let index = group.start + 1; index <= group.end; index += 1) target.add(index);
  }
  return { rows, cols };
}

export interface GroupToggle {
  group: SheetGroup;
  /** 折叠按钮所在的表头索引（分组起始行/列）。 */
  index: number;
  /** 折叠后被隐藏的成员数量（展开时也给出，便于 UI 显示）。 */
  memberCount: number;
}

/** 供表头渲染的折叠按钮列表（按起始位置排序）。 */
export function groupToggles(sheet: SheetTab, orientation: "row" | "col"): GroupToggle[] {
  return (sheet.groups ?? [])
    .filter((group) => group.orientation === orientation)
    .map((group) => ({
      group,
      index: group.start,
      memberCount: Math.max(0, group.end - group.start),
    }))
    .sort((left, right) => left.index - right.index);
}

/** Batch 15：分组折叠/手动隐藏的可见性统计（表头提示与导出提示共用）。 */
export interface SheetHiddenStats {
  hiddenRows: number;
  hiddenCols: number;
  collapsedRows: number;
  collapsedCols: number;
  visibleRows: number;
  visibleCols: number;
}

export function sheetHiddenStats(sheet: SheetTab): SheetHiddenStats {
  const visibility = sheetHiddenIndices(sheet);
  let collapsedRows = 0;
  let collapsedCols = 0;
  for (const group of sheet.groups ?? []) {
    if (!group.collapsed) continue;
    if (group.orientation === "row") collapsedRows += Math.max(0, group.end - group.start);
    else collapsedCols += Math.max(0, group.end - group.start);
  }
  return {
    hiddenRows: visibility.rows.size,
    hiddenCols: visibility.cols.size,
    collapsedRows,
    collapsedCols,
    visibleRows: Math.max(0, sheet.rowCount - visibility.rows.size),
    visibleCols: Math.max(0, sheet.colCount - visibility.cols.size),
  };
}

/** Batch 15：分组层级 1–7（缺省 1）。 */
export function groupLevelOf(group: SheetGroup): number {
  return Math.min(7, Math.max(1, Math.trunc(group.level ?? 1)));
}

/**
 * Batch 15：为新分组推断层级 —— 选区完全嵌套在已有分组内时取「包含它的最高层级 + 1」，
 * 否则为 1；上限 7。用于右键「组合选中行/列」自动生成分级大纲。
 */
export function nextGroupLevel(
  groups: readonly SheetGroup[] | undefined,
  orientation: "row" | "col",
  start: number,
  end: number,
): number {
  let level = 1;
  for (const group of groups ?? []) {
    if (group.orientation !== orientation) continue;
    const nested = group.start <= start && group.end >= end && (group.start < start || group.end > end);
    if (nested) level = Math.max(level, groupLevelOf(group) + 1);
  }
  return Math.min(7, level);
}

/** 表头层级条：返回覆盖该索引的所有分组（含层级），供 Grid 渲染缩进条。 */
export function groupsAt(
  sheet: SheetTab,
  orientation: "row" | "col",
  index: number,
): SheetGroup[] {
  return (sheet.groups ?? []).filter(
    (group) => group.orientation === orientation && index >= group.start && index <= group.end,
  );
}

// ------------------------------------------------------- find / replace (Batch 15)

const FIND_CLIENT_LIMIT = 500;

export interface FindWorkbookResult {
  hits: FindHit[];
  total: number;
  matchCount: number;
  truncated: boolean;
  error?: string;
}

function compileClientPattern(
  query: string,
  options: FindOptions,
): { ok: true; regex: RegExp } | { ok: false; error: string } {
  const flags = options.caseSensitive ? "g" : "gi";
  try {
    const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { ok: true, regex: new RegExp(source, flags) };
  } catch (error) {
    return { ok: false, error: `正则表达式无效：${error instanceof Error ? error.message : String(error)}` };
  }
}

/** 在单个文本里收集命中（与服务端 find.ts 的语义一致：整格要求完整覆盖）。 */
export function collectFindMatches(
  text: string,
  regex: RegExp,
  wholeCell: boolean,
): { index: number; matchText: string; occurrences: number } | undefined {
  if (!text) return undefined;
  regex.lastIndex = 0;
  let first: RegExpExecArray | null = null;
  let occurrences = 0;
  let guard = 0;
  while (guard < 1_000) {
    guard += 1;
    const match = regex.exec(text);
    if (!match) break;
    if (wholeCell) {
      if (match.index === 0 && match[0].length === text.length) {
        return { index: 0, matchText: match[0], occurrences: 1 };
      }
      if (match[0].length === 0) regex.lastIndex += 1;
      else if (regex.lastIndex <= match.index) regex.lastIndex = match.index + 1;
      continue;
    }
    first = first ?? match;
    occurrences += 1;
    if (match[0].length === 0) regex.lastIndex += 1;
  }
  return first ? { index: first.index, matchText: first[0], occurrences } : undefined;
}

/** 查找选项中文摘要（与服务端 describeFindOptions 一致）。 */
export function describeFindOptions(options: FindOptions): string {
  const labels: string[] = [];
  if (options.regex) labels.push("正则");
  if (options.caseSensitive) labels.push("区分大小写");
  if (options.wholeCell) labels.push("整格");
  if (options.range) labels.push(`区域 ${options.range}`);
  return labels.join(" · ");
}

/**
 * Batch 15：前端查找（工作簿已加载，直接纯函数计算；最多 500 个命中）。
 * 区域选项支持 A1:D20 / Sheet1!A1:D20（含整行整列）；非法区域返回 error。
 */
export function findWorkbookMatches(
  workbook: { sheets: SheetTab[] },
  computed: Record<string, Record<string, ComputedCellValue>>,
  query: string,
  options: FindOptions,
): FindWorkbookResult {
  const empty: FindWorkbookResult = { hits: [], total: 0, matchCount: 0, truncated: false };
  if (!query) return empty;
  const compiled = compileClientPattern(query, options);
  if (!compiled.ok) return { ...empty, error: compiled.error };
  const sheetNames = workbook.sheets.map((sheet) => sheet.name);
  let scopedRange: ClientRange | undefined;
  if (options.range) {
    scopedRange = parseRangeInput(options.range, undefined, sheetNames);
    if (!scopedRange) return { ...empty, error: `查找区域无效：${options.range}` };
  }
  const hits: FindHit[] = [];
  let matchCount = 0;
  for (const sheet of workbook.sheets) {
    if (scopedRange?.sheet && scopedRange.sheet.toLowerCase() !== sheet.name.toLowerCase()) continue;
    const sheetComputed = computed[sheet.id] ?? {};
    let range = scopedRange;
    if (range) {
      // 无表前缀的区域按每张表各自的尺寸重新解析（整列/整行引用依赖 rowCount/colCount）。
      range = range.sheet ? range : parseRangeInput(options.range!, sheet, sheetNames) ?? range;
    }
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      const input = cell.input;
      if (input === undefined || input === null) continue;
      if (range) {
        const parsed = parseCellRef(ref);
        if (!parsed) continue;
        if (parsed.row < range.startRow || parsed.row > range.endRow) continue;
        if (parsed.col < range.startCol || parsed.col > range.endCol) continue;
      }
      const inputText = String(input);
      const display = sheetComputed[ref]?.display ?? "";
      const inputHit = collectFindMatches(inputText, compiled.regex, Boolean(options.wholeCell));
      if (inputHit) {
        hits.push({
          sheetId: sheet.id,
          sheetName: sheet.name,
          ref,
          input: inputText,
          display,
          ...(inputText.startsWith("=") ? { formula: inputText } : {}),
          matchText: inputHit.matchText,
          index: inputHit.index,
          occurrences: inputHit.occurrences,
          matchIn: "input",
        });
        matchCount += inputHit.occurrences;
      } else {
        const displayHit = collectFindMatches(display, compiled.regex, Boolean(options.wholeCell));
        if (!displayHit) continue;
        hits.push({
          sheetId: sheet.id,
          sheetName: sheet.name,
          ref,
          input: inputText,
          display,
          ...(inputText.startsWith("=") ? { formula: inputText } : {}),
          matchText: displayHit.matchText,
          index: displayHit.index,
          occurrences: displayHit.occurrences,
          matchIn: "display",
        });
        matchCount += displayHit.occurrences;
      }
      if (hits.length >= FIND_CLIENT_LIMIT) {
        return { hits, total: hits.length, matchCount, truncated: true };
      }
    }
  }
  return { hits, total: hits.length, matchCount, truncated: false };
}

/**
 * Batch 15：按查找规则替换单个文本（正则模式支持 `$1` 捕获组；字面量模式按原样替换）。
 * all=false 只替换第一处；整格模式直接替换整格内容。
 */
export function replaceTextMatches(
  text: string,
  query: string,
  replacement: string,
  options: FindOptions,
  all = true,
): string {
  if (!text || !query) return text;
  if (options.wholeCell) {
    const compiled = compileClientPattern(query, options);
    if (!compiled.ok) return text;
    return collectFindMatches(text, compiled.regex, true) ? replacement : text;
  }
  const compiled = compileClientPattern(query, options);
  if (!compiled.ok) return text;
  const regex = all ? compiled.regex : new RegExp(compiled.regex.source, options.caseSensitive ? "" : "i");
  if (options.regex) return text.replace(regex, replacement);
  return text.replace(regex, () => replacement);
}


// -------------------------------------------------------- sparklines

export interface SparklineShape {
  type: SparklineType;
  width: number;
  height: number;
  /** 折线路径（M/L 命令）；column/winloss 为空串。 */
  linePath: string;
  /** 折线/标记点坐标。 */
  points: Array<{ x: number; y: number }>;
  /** 柱形（column/winloss）矩形。 */
  bars: Array<{ x: number; y: number; width: number; height: number; negative: boolean }>;
}

/** 读取迷你图数据源（本表单行/单列）的数值序列。 */
export function sparklineValues(
  sheet: SheetTab,
  computed: Record<string, ComputedCellValue>,
  sparkline: SparklineDef,
): number[] {
  const range = parseRangeInput(sparkline.sourceRange, sheet);
  if (!range) return [];
  const values: number[] = [];
  const rows = range.endRow - range.startRow + 1;
  const cols = range.endCol - range.startCol + 1;
  if (rows >= cols) {
    for (let row = range.startRow; row <= range.endRow; row += 1) {
      const numeric = numericValueOf(displayedCell(sheet, computed, row, range.startCol));
      if (numeric !== undefined) values.push(numeric);
    }
  } else {
    for (let col = range.startCol; col <= range.endCol; col += 1) {
      const numeric = numericValueOf(displayedCell(sheet, computed, range.startRow, col));
      if (numeric !== undefined) values.push(numeric);
    }
  }
  return values;
}

/** 把数值序列变成 SVG 折线/柱形几何（单元格内渲染，随单元格尺寸缩放）。 */
export function sparklineShape(
  values: readonly number[],
  type: SparklineType,
  width = 64,
  height = 18,
): SparklineShape {
  const w = Math.max(8, width);
  const h = Math.max(6, height);
  const points: Array<{ x: number; y: number }> = [];
  const bars: SparklineShape["bars"] = [];
  if (!values.length) return { type, width: w, height: h, linePath: "", points, bars };
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const span = max - min || 1;
  const yOf = (value: number): number => h - ((value - min) / span) * (h - 2) - 1;
  const zeroY = yOf(0);
  const step = w / Math.max(1, values.length);
  values.forEach((value, index) => {
    const x = values.length === 1 ? w / 2 : (index / (values.length - 1)) * (w - 2) + 1;
    points.push({ x, y: yOf(value) });
    if (type !== "line") {
      const barWidth = Math.max(1, step * 0.62);
      const barX = step * index + (step - barWidth) / 2;
      const valueY = yOf(value);
      const negative = type === "winloss" ? value < 0 : false;
      const top = Math.min(valueY, zeroY);
      bars.push({ x: barX, y: top, width: barWidth, height: Math.max(1, Math.abs(zeroY - valueY)), negative });
    }
  });
  const linePath = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(" ");
  return { type, width: w, height: h, linePath, points, bars };
}

// ------------------------------------------------ auto fill series (Batch 1)
//
// Excel 语义的自动序列：数字等差、日期（天/工作日/月）、中文星期/月份循环、
// 文本后缀数字递增，识别不出规律时循环复制源值。方向 up/left 表示向上/向左
// 填充，返回数组按目标区域从远到近（屏幕顺序）排列。

export type FillDirection = "up" | "down" | "left" | "right";

const FILL_WEEKDAYS_SHORT = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const FILL_WEEKDAYS_LONG = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];
const FILL_MONTHS_LONG = [
  "一月",
  "二月",
  "三月",
  "四月",
  "五月",
  "六月",
  "七月",
  "八月",
  "九月",
  "十月",
  "十一月",
  "十二月",
];
const FILL_MONTHS_DIGIT = Array.from({ length: 12 }, (_value, index) => `${index + 1}月`);

function copySeries(values: readonly CellInput[], reverse: boolean, count: number): CellInput[] {
  const length = values.length;
  if (!length) return [];
  const result: CellInput[] = [];
  for (let index = 0; index < count; index += 1) {
    const offset = reverse ? -(count - index) : length + index;
    result.push(values[((offset % length) + length) % length]);
  }
  return result;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function parseDateLike(value: CellInput): DateParts | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[3]);
  const day = Number(match[4]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return { year, month, day };
}

function dateToSerial(parts: DateParts): number {
  return Math.round(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000);
}

function serialToDate(serial: number): DateParts {
  const date = new Date(serial * 86_400_000);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function formatDateLike(parts: DateParts, sample: string): string {
  const match = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(sample.trim());
  const separator = match ? match[2] : "-";
  const paddedMonth = match ? match[3].length > 1 : true;
  const paddedDay = match ? match[4].length > 1 : true;
  return `${parts.year}${separator}${String(parts.month).padStart(paddedMonth ? 2 : 1, "0")}${separator}${String(
    parts.day,
  ).padStart(paddedDay ? 2 : 1, "0")}`;
}

function isWeekend(serial: number): boolean {
  const weekday = new Date(serial * 86_400_000).getUTCDay();
  return weekday === 0 || weekday === 6;
}

function addMonths(parts: DateParts, months: number): DateParts {
  const total = parts.year * 12 + (parts.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, day: Math.min(parts.day, lastDay) };
}

function dateSeries(source: readonly CellInput[], reverse: boolean, count: number): CellInput[] {
  const parts = source.map(parseDateLike);
  if (parts.some((entry) => !entry)) return copySeries(source, reverse, count);
  const dates = parts as DateParts[];
  const serials = dates.map(dateToSerial);
  const sample = String(source[source.length - 1]);
  const diffs = serials.slice(1).map((value, index) => value - serials[index]);
  const monthDiffs = dates.slice(1).map((value, index) =>
    (value.year * 12 + value.month) - (dates[index].year * 12 + dates[index].month),
  );
  const sameDay = dates.every((entry) => entry.day === dates[0].day);
  const weekdayOnly = dates.every((_entry, index) => !isWeekend(serials[index]));
  const workdayPattern = weekdayOnly && diffs.length > 0 && diffs.every((diff) => diff === 1 || diff === 3) && diffs.some((diff) => diff === 3);
  const monthPattern =
    dates.length >= 2 &&
    sameDay &&
    monthDiffs.every((diff) => diff > 0 && diff <= 12) &&
    monthDiffs.every((diff) => diff === monthDiffs[0]);
  const result: CellInput[] = [];
  if (monthPattern) {
    const step = monthDiffs[0];
    if (reverse) {
      for (let k = count; k >= 1; k -= 1) result.push(formatDateLike(addMonths(dates[0], -k * step), sample));
    } else {
      for (let k = 1; k <= count; k += 1) result.push(formatDateLike(addMonths(dates[dates.length - 1], k * step), sample));
    }
    return result;
  }
  if (workdayPattern) {
    const advance = (serial: number, direction: 1 | -1): number => {
      let next = serial + direction;
      while (isWeekend(next)) next += direction;
      return next;
    };
    if (reverse) {
      const sequence: number[] = [];
      let cursor = serials[0];
      for (let k = 0; k < count; k += 1) {
        cursor = advance(cursor, -1);
        sequence.push(cursor);
      }
      sequence.reverse().forEach((serial) => result.push(formatDateLike(serialToDate(serial), sample)));
    } else {
      let cursor = serials[serials.length - 1];
      for (let k = 0; k < count; k += 1) {
        cursor = advance(cursor, 1);
        result.push(formatDateLike(serialToDate(cursor), sample));
      }
    }
    return result;
  }
  const constant = diffs.length === 0 || diffs.every((diff) => diff === diffs[0]);
  if (!constant) return copySeries(source, reverse, count);
  const step = diffs.length ? diffs[0] : 1;
  if (reverse) {
    for (let k = count; k >= 1; k -= 1) result.push(formatDateLike(serialToDate(serials[0] - step * k), sample));
  } else {
    for (let k = 1; k <= count; k += 1) result.push(formatDateLike(serialToDate(serials[serials.length - 1] + step * k), sample));
  }
  return result;
}

function cycleNames(
  source: readonly CellInput[],
  names: readonly string[],
  reverse: boolean,
  count: number,
): CellInput[] | undefined {
  const indexes: number[] = [];
  for (const value of source) {
    const index = typeof value === "string" ? names.indexOf(value.trim()) : -1;
    if (index < 0) return undefined;
    indexes.push(index);
  }
  const length = names.length;
  const result: CellInput[] = [];
  if (reverse) {
    for (let k = count; k >= 1; k -= 1) result.push(names[((indexes[0] - k) % length + length) % length]);
  } else {
    for (let k = 1; k <= count; k += 1) result.push(names[(indexes[indexes.length - 1] + k) % length]);
  }
  return result;
}

function textSuffixSeries(source: readonly CellInput[], reverse: boolean, count: number): CellInput[] | undefined {
  const parsed: Array<{ prefix: string; number: number; width: number }> = [];
  for (const value of source) {
    if (typeof value !== "string") return undefined;
    const match = /^(.*?)(\d+)$/.exec(value);
    if (!match) return undefined;
    parsed.push({ prefix: match[1], number: Number(match[2]), width: match[2].length });
  }
  if (!parsed.length) return undefined;
  if (!parsed.every((entry) => entry.prefix === parsed[0].prefix)) return undefined;
  const diffs = parsed.slice(1).map((entry, index) => entry.number - parsed[index].number);
  const step = diffs.length === 0 ? 1 : diffs.every((diff) => diff === diffs[0]) ? diffs[0] : 1;
  const prefix = parsed[parsed.length - 1].prefix;
  const width = parsed[parsed.length - 1].width;
  const result: CellInput[] = [];
  if (reverse) {
    for (let k = count; k >= 1; k -= 1) {
      result.push(`${prefix}${String(parsed[0].number - step * k).padStart(width, "0")}`);
    }
  } else {
    for (let k = 1; k <= count; k += 1) {
      result.push(`${prefix}${String(parsed[parsed.length - 1].number + step * k).padStart(width, "0")}`);
    }
  }
  return result;
}

/**
 * 自动填充序列（填充柄）：`sourceValues` 为源选区一行/一列的自然顺序（从上到下 /
 * 从左到右），返回需要写入目标区域的值（按目标区域屏幕顺序）。支持：
 *   - 数字递增/递减（等差；两个值即确定步长）；
 *   - 日期：天步长、工作日（跨周末）、月步长；
 *   - 中文星期（周一…/星期一…）与月份（一月…/1月…）循环；
 *   - 文本后缀数字（"项目1" → "项目2"，保留前导零位数）；
 *   - 无规律时循环复制源值；公式原样返回（调用方用相对引用重写）。
 */
export function buildFillSeries(
  sourceValues: readonly CellInput[],
  direction: FillDirection,
  count: number,
): CellInput[] {
  const total = Math.trunc(count);
  if (!Number.isFinite(total) || total <= 0 || !sourceValues.length) return [];
  const source = sourceValues.map((value) => value ?? null);
  const reverse = direction === "up" || direction === "left";
  if (source.some((value) => typeof value === "string" && value.startsWith("="))) {
    return copySeries(source, reverse, total);
  }
  if (source.every((value) => typeof value === "number" && Number.isFinite(value))) {
    const numbers = source as number[];
    const diffs = numbers.slice(1).map((value, index) => value - numbers[index]);
    const constant = diffs.length < 2 || diffs.every((diff) => Math.abs(diff - diffs[0]) < 1e-9);
    if (!constant) return copySeries(source, reverse, total);
    const step = diffs.length ? diffs[0] : 1;
    const result: CellInput[] = [];
    if (reverse) {
      for (let k = total; k >= 1; k -= 1) result.push(numbers[0] - step * k);
    } else {
      for (let k = 1; k <= total; k += 1) result.push(numbers[numbers.length - 1] + step * k);
    }
    return result;
  }
  if (source.every((value) => parseDateLike(value))) {
    return dateSeries(source, reverse, total);
  }
  const weekdayShort = cycleNames(source, FILL_WEEKDAYS_SHORT, reverse, total);
  if (weekdayShort) return weekdayShort;
  const weekdayLong = cycleNames(source, FILL_WEEKDAYS_LONG, reverse, total);
  if (weekdayLong) return weekdayLong;
  const monthLong = cycleNames(source, FILL_MONTHS_LONG, reverse, total);
  if (monthLong) return monthLong;
  const monthDigit = cycleNames(source, FILL_MONTHS_DIGIT, reverse, total);
  if (monthDigit) return monthDigit;
  const suffix = textSuffixSeries(source, reverse, total);
  if (suffix) return suffix;
  return copySeries(source, reverse, total);
}

// ---------------------------------------- images / protection (Batch 2)

/** 某单元格上的单元格图片（同一宿主最多一张，服务端已去重）。 */
export function cellImageAt(sheet: SheetTab, row: number, col: number): CellImage | undefined {
  const ref = cellKey(row, col);
  return (sheet.cellImages ?? []).find((image) => image.ref === ref);
}

/** 浮动图片的 CSS 定位/尺寸（Grid 悬浮层用）。 */
export function floatingImageStyle(image: FloatingImage): Record<string, string | number> {
  return {
    left: Math.max(0, image.x),
    top: Math.max(0, image.y),
    width: Math.max(16, image.w),
    height: Math.max(16, image.h),
  };
}

/** 当前生效的保护（locked === false 表示已保存但暂时不生效）。 */
export function activeProtection(sheet: SheetTab): SheetProtection | undefined {
  if (!sheet.protection || sheet.protection.locked === false) return undefined;
  return sheet.protection;
}

/** structure 保护是否阻止行列/表结构变更。 */
export function protectionBlocksStructure(sheet: SheetTab): boolean {
  return activeProtection(sheet)?.mode === "structure";
}

/**
 * 单元格在 range 保护下是否只读：只允许 ranges 覆盖的单元格编辑；
 * structure 保护只限制结构变更，不限制单元格编辑。
 */
export function cellReadonlyByProtection(sheet: SheetTab, row: number, col: number): boolean {
  const protection = activeProtection(sheet);
  if (!protection || protection.mode !== "range") return false;
  for (const text of protection.ranges ?? []) {
    const parsed = parseRangeInput(text, sheet);
    if (
      parsed &&
      row >= parsed.startRow &&
      row <= parsed.endRow &&
      col >= parsed.startCol &&
      col <= parsed.endCol
    ) {
      return false;
    }
  }
  return true;
}

/** 保护状态摘要（工具栏/横幅文案）。 */
export function protectionSummary(sheet: SheetTab): string {
  const protection = activeProtection(sheet);
  if (!protection) return "";
  const password = protection.passwordHash ? "（已设密码）" : "";
  if (protection.mode === "structure") return `结构保护中${password}：禁止行列/表结构变更`;
  const ranges = (protection.ranges ?? []).join("、");
  return ranges ? `区域保护中${password}：可编辑 ${ranges}` : `区域保护中${password}：整表只读`;
}

// ------------------------- Batch 5：工作表复制/隐藏 + 保护密码（纯函数）

/** 是否设置了保护密码。 */
export function protectionHasPassword(sheet: SheetTab): boolean {
  return Boolean(sheet.protection?.passwordHash);
}

/** 当前会话是否已解锁该工作表（解锁后 10 分钟内前端不再拦截编辑）。 */
export function sheetUnlocked(sheet: SheetTab, unlockedSheetIds?: ReadonlySet<string>): boolean {
  return Boolean(unlockedSheetIds?.has(sheet.id));
}

/** 标签栏可见的工作表（隐藏表不显示，但仍参与公式/导出）。 */
export function visibleSheetList(sheets: SheetTab[]): SheetTab[] {
  return sheets.filter((sheet) => sheet.hidden !== true);
}

/** 隐藏工作表列表（「显示隐藏工作表」菜单用）。 */
export function hiddenSheetList(sheets: SheetTab[]): SheetTab[] {
  return sheets.filter((sheet) => sheet.hidden === true);
}

/** 「复制工作表」默认名称：源表名 + 副本；重名时追加序号（≤60 字）。 */
export function copySheetDefaultName(name: string, sheets: SheetTab[]): string {
  const base = `${name.slice(0, 54)} 副本`;
  const used = new Set(sheets.map((sheet) => sheet.name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base.slice(0, 60);
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base}（${index}）`.slice(0, 60);
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return base.slice(0, 60);
}

/** 隐藏当前工作表后应该切换到的工作表（优先右侧邻居，否则左侧第一张可见表）。 */
export function sheetAfterHide(sheets: SheetTab[], sheetId: string): SheetTab | undefined {
  const index = sheets.findIndex((sheet) => sheet.id === sheetId);
  if (index < 0) return undefined;
  for (let cursor = index + 1; cursor < sheets.length; cursor += 1) {
    if (sheets[cursor].hidden !== true) return sheets[cursor];
  }
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (sheets[cursor].hidden !== true) return sheets[cursor];
  }
  return sheets.find((sheet) => sheet.id !== sheetId && sheet.hidden !== true);
}

/** 计算值是否来自 spill 溢出单元格（只读标识用）。 */
export function isSpilledCell(computed: ComputedCellValue | undefined): boolean {
  return computed?.spilled === true;
}

/** spill 溢出单元格的提示文案。 */
export function spillCellTitle(computed: ComputedCellValue | undefined): string {
  if (!computed?.spilled) return "";
  return `动态数组溢出值（来自 ${computed.spillHost ?? "锚点单元格"}，只读）`;
}

/** 区域是否整块可编辑（range 保护下必须完全落在某个可编辑区域内）。 */
export function rangeReadonlyByProtection(sheet: SheetTab, range: ClientRange): boolean {
  const protection = activeProtection(sheet);
  if (!protection || protection.mode !== "range") return false;
  for (const text of protection.ranges ?? []) {
    const parsed = parseRangeInput(text, sheet);
    if (
      parsed &&
      range.startRow >= parsed.startRow &&
      range.endRow <= parsed.endRow &&
      range.startCol >= parsed.startCol &&
      range.endCol <= parsed.endCol
    ) {
      return false;
    }
  }
  return true;
}

// ------------------------------------------------- chart helpers (Batch 2)

export interface ChartTypeOption {
  value: ChartType;
  label: string;
}

/** 图表类型目录（8 种基础类型，Batch 2 起；Batch 4 新增类型见 ALL_CHART_TYPE_OPTIONS）。 */
export const CHART_TYPE_OPTIONS: ChartTypeOption[] = [
  { value: "bar", label: "条形图（横向）" },
  { value: "column", label: "柱状图" },
  { value: "line", label: "折线图" },
  { value: "area", label: "面积图" },
  { value: "pie", label: "饼图" },
  { value: "scatter", label: "散点图" },
  { value: "radar", label: "雷达图" },
  { value: "combo", label: "组合图（柱+线）" },
];

/** Batch 4：新增的 3 种图表类型（漏斗 / 仪表盘 / 树状）。 */
export const CHART_TYPE_OPTIONS_BATCH4: ChartTypeOption[] = [
  { value: "funnel", label: "漏斗图" },
  { value: "gauge", label: "仪表盘" },
  { value: "treemap", label: "树状图" },
];

/** Batch 9：新增的 4 种图表类型（气泡 / 瀑布 / 子弹 / 热力）。 */
export const CHART_TYPE_OPTIONS_BATCH9: ChartTypeOption[] = [
  { value: "bubble", label: "气泡图（X/Y/大小）" },
  { value: "waterfall", label: "瀑布图" },
  { value: "bullet", label: "子弹图（实际 vs 目标）" },
  { value: "heatmap", label: "热力图" },
];

/** 图表编辑面板的完整类型列表（15 种，与 ChartSvg 渲染分支一致）。 */
export const ALL_CHART_TYPE_OPTIONS: ChartTypeOption[] = [
  ...CHART_TYPE_OPTIONS,
  ...CHART_TYPE_OPTIONS_BATCH4,
  ...CHART_TYPE_OPTIONS_BATCH9,
];

export const CHART_PALETTE = ["#3f7fd4", "#00b96b", "#f0a23a", "#d05c8a", "#8a5fd0", "#2aa7a0", "#b9772c", "#7a828c"];

/** 图表配色：ChartDef.colors 覆盖默认调色板（不足时循环）。 */
export function chartPalette(chart: Pick<ChartDef, "colors">, index = 0): string {
  const custom = chart.colors ?? [];
  if (!custom.length) return CHART_PALETTE[index % CHART_PALETTE.length];
  return custom[index % custom.length];
}

/** 图表纵轴刻度（nice step），与 ChartSvg 共用（纯函数便于测试）。 */
export function chartAxisScale(min: number, max: number, ticks = 5): { min: number; max: number; step: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
    const base = Number.isFinite(max) ? Math.abs(max) || 1 : 1;
    return { min: min === max ? min - base : Math.min(min, 0), max: max + base, step: base / 2 };
  }
  const span = max - min;
  const rawStep = span / Math.max(1, ticks);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const niceStep = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  return {
    min: Math.floor(min / niceStep) * niceStep,
    max: Math.ceil(max / niceStep) * niceStep,
    step: niceStep,
  };
}

/** 雷达图顶点（从 12 点方向顺时针排列；负值按 0 处理）。 */
export function radarPoints(
  values: readonly number[],
  maxValue: number,
  cx: number,
  cy: number,
  radius: number,
): Array<{ x: number; y: number }> {
  const count = Math.max(1, values.length);
  const safeMax = maxValue > 0 ? maxValue : 1;
  return values.map((value, index) => {
    const angle = -Math.PI / 2 + (Math.PI * 2 * index) / count;
    const ratio = Math.max(0, Math.min(1, value / safeMax));
    return { x: cx + Math.cos(angle) * radius * ratio, y: cy + Math.sin(angle) * radius * ratio };
  });
}

/** 组合图各系列的角色：第一个系列画柱、其余画线（只有一个系列时补一条线以成组合）。 */
export function comboSeriesRoles(count: number): Array<"bar" | "line"> {
  const total = Math.max(1, count);
  return Array.from({ length: total }, (_value, index) => (index === 0 && total > 1 ? "bar" : "line"));
}

/** 数据标签文本（保留最多 2 位小数，避免长浮点压住图形）。 */
export function chartLabelText(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

// ------------------------------------- chart data table / trendline (Batch 7)

/** 趋势线下拉选项（图表编辑面板使用；none 表示清除趋势线）。Batch 14 新增 3 种回归曲线。 */
export const CHART_TRENDLINE_OPTIONS: Array<{
  value: "none" | "linear" | "movingAverage" | "polynomial" | "exponential" | "logarithmic";
  label: string;
}> = [
  { value: "none", label: "无" },
  { value: "linear", label: "线性（最小二乘）" },
  { value: "movingAverage", label: "移动平均" },
  { value: "polynomial", label: "多项式" },
  { value: "exponential", label: "指数（a·e^bx）" },
  { value: "logarithmic", label: "对数（a+b·ln x）" },
];

/** 移动平均周期的合法范围（与服务端 model.ts 一致）。 */
export const MIN_TRENDLINE_PERIOD = 2;
export const MAX_TRENDLINE_PERIOD = 20;
export const DEFAULT_TRENDLINE_PERIOD = 3;
/** Batch 14：多项式趋势线阶数范围（2–3 阶，缺省 2）。 */
export const MIN_TRENDLINE_ORDER = 2;
export const MAX_TRENDLINE_ORDER = 3;
export const DEFAULT_TRENDLINE_ORDER = 2;

/** 可选多项式阶数（图表编辑面板下拉）。 */
export const TRENDLINE_ORDER_OPTIONS: number[] = [2, 3];

/**
 * Batch 7/14：趋势线图例文本（纯函数）。none / 缺失返回 undefined。
 */
export function chartTrendlineLabel(trendline: ChartTrendline | undefined): string | undefined {
  if (!trendline || trendline.type === "none") return undefined;
  if (trendline.type === "linear") return "趋势线（线性）";
  if (trendline.type === "polynomial") {
    const order = Math.max(
      MIN_TRENDLINE_ORDER,
      Math.min(MAX_TRENDLINE_ORDER, Math.trunc(trendline.order ?? DEFAULT_TRENDLINE_ORDER) || DEFAULT_TRENDLINE_ORDER),
    );
    return `趋势线（${order} 阶多项式）`;
  }
  if (trendline.type === "exponential") return "趋势线（指数）";
  if (trendline.type === "logarithmic") return "趋势线（对数）";
  const period = Math.max(
    MIN_TRENDLINE_PERIOD,
    Math.min(MAX_TRENDLINE_PERIOD, Math.trunc(trendline.period ?? 3) || 3),
  );
  return `趋势线（${period} 期移动平均）`;
}

/**
 * Batch 7：图表数据表（纯函数）——标签列 + 各系列值，最多 maxRows 行（超出标记 truncated）。
 */
export interface ChartDataTable {
  /** 表头：分类 + 各系列名。 */
  headers: string[];
  /** 每行：标签 + 该系列格式化后的值。 */
  rows: string[][];
  /** 数据原始行数。 */
  rowCount: number;
  /** 是否因 maxRows 截断。 */
  truncated: boolean;
}

export function chartDataTable(data: ChartData, options: { maxRows?: number } = {}): ChartDataTable {
  const maxRows = Math.max(1, Math.trunc(options.maxRows ?? 8));
  const series = data.series.slice(0, 8);
  const labels = data.labels.slice(0, maxRows);
  return {
    headers: ["分类", ...series.map((entry) => entry.name || "系列")],
    rows: labels.map((label, index) => [
      label || `第 ${index + 1} 项`,
      ...series.map((entry) => chartLabelText(entry.values[index] ?? 0)),
    ]),
    rowCount: data.labels.length,
    truncated: data.labels.length > maxRows,
  };
}

/** 最小二乘直线 y = intercept + slope·x（纯函数；x 缺省用下标 0..n-1）。 */
export interface LinearRegressionResult {
  slope: number;
  intercept: number;
  /** 参与拟合的有效点数（忽略非有限值）。 */
  count: number;
}

export function linearRegression(
  values: readonly number[],
  xs?: readonly number[],
): LinearRegressionResult {
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index < values.length; index += 1) {
    const x = xs?.[index] ?? index;
    const y = values[index];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    points.push({ x, y });
  }
  if (!points.length) return { slope: 0, intercept: 0, count: 0 };
  if (points.length === 1) return { slope: 0, intercept: points[0].y, count: 1 };
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  let covariance = 0;
  let variance = 0;
  for (const point of points) {
    covariance += (point.x - meanX) * (point.y - meanY);
    variance += (point.x - meanX) ** 2;
  }
  if (variance === 0) return { slope: 0, intercept: meanY, count: points.length };
  const slope = covariance / variance;
  return { slope, intercept: meanY - slope * meanX, count: points.length };
}

/** 移动平均（纯函数）：前 period-1 个点返回 null，其余为窗口均值；period 收敛到 2–20。 */
export function movingAverage(values: readonly number[], period: number): Array<number | null> {
  const size = Math.max(
    MIN_TRENDLINE_PERIOD,
    Math.min(MAX_TRENDLINE_PERIOD, Math.trunc(period) || 3),
  );
  const result: Array<number | null> = new Array(values.length).fill(null);
  let sum = 0;
  for (let index = 0; index < values.length; index += 1) {
    sum += Number.isFinite(values[index]) ? values[index] : 0;
    if (index >= size) {
      const outgoing = values[index - size];
      sum -= Number.isFinite(outgoing) ? outgoing : 0;
    }
    if (index >= size - 1) result[index] = sum / size;
  }
  return result;
}

// --------------------------------------- trendline fitting (Batch 14)

/** 可拟合的趋势线类型（none 不参与拟合）。 */
export type TrendlineFitType = "linear" | "movingAverage" | "polynomial" | "exponential" | "logarithmic";

/** 拟合输入点（数据坐标）。 */
export interface TrendlineFitPoint {
  x: number;
  y: number;
}

/** `fitTrendline` 的返回值：拟合函数 + 采样点 + R² + 中文提示（退化/数据不足）。 */
export interface TrendlineFit {
  /** 实际生效类型（数据不足/退化时回退 linear）。 */
  type: TrendlineFitType;
  /** 请求的类型（退化时与 type 不同）。 */
  requested: TrendlineFitType;
  /** 拟合函数（数据坐标 x → y）；movingAverage / 无有效点时不提供。 */
  fn?: (x: number) => number;
  /** 采样点（数据坐标；linear 为首尾两点，曲线为 33 个采样点，movingAverage 为整数点）。 */
  points: TrendlineFitPoint[];
  /** 判定系数 R²（0–1；有效点 <2、方差为 0 或退化时为 undefined）。 */
  r2?: number;
  /** 中文提示（忽略的点 / 数据不足 / 退回线性）。 */
  warning?: string;
  /** 是否已退回线性。 */
  fallback: boolean;
}

/** 趋势线曲线采样点数（SVG polyline 用；够平滑又不至于太长）。 */
const TRENDLINE_SAMPLE_COUNT = 33;

/** 归一化输入：支持 `{x,y}` 数组或纯 y 数组（x = 下标）。 */
function normalizeTrendlinePoints(
  points: ReadonlyArray<TrendlineFitPoint | number>,
): TrendlineFitPoint[] {
  const result: TrendlineFitPoint[] = [];
  for (const [index, item] of points.entries()) {
    const point = typeof item === "number" ? { x: index, y: item } : item;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    result.push({ x: point.x, y: point.y });
  }
  return result;
}

/** R² = 1 - SSres/SStot（在给定点上计算；方差为 0 时返回 undefined）。 */
function trendlineR2(points: readonly TrendlineFitPoint[], fn: (x: number) => number): number | undefined {
  if (points.length < 2) return undefined;
  const mean = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  let total = 0;
  let residual = 0;
  for (const point of points) {
    const predicted = fn(point.x);
    if (!Number.isFinite(predicted)) return undefined;
    total += (point.y - mean) ** 2;
    residual += (point.y - predicted) ** 2;
  }
  if (!(total > 1e-12)) return undefined;
  const value = 1 - residual / total;
  if (!Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value));
}

/** 在 [minX, maxX] 上等距采样拟合曲线（过滤非有限值）。 */
function sampleTrendlineCurve(
  fn: (x: number) => number,
  minX: number,
  maxX: number,
  count = TRENDLINE_SAMPLE_COUNT,
): TrendlineFitPoint[] {
  if (!(maxX > minX)) {
    const y = fn(minX);
    return Number.isFinite(y) ? [{ x: minX, y }] : [];
  }
  const sampled: TrendlineFitPoint[] = [];
  for (let index = 0; index < count; index += 1) {
    const x = minX + ((maxX - minX) * index) / (count - 1);
    const y = fn(x);
    if (!Number.isFinite(y)) continue;
    sampled.push({ x, y });
  }
  return sampled;
}

/** 最小二乘直线 y = intercept + slope·x（内部实现，points 已过滤有限值）。 */
function fitLinearPoints(points: readonly TrendlineFitPoint[]): TrendlineFit {
  const base: TrendlineFit = { type: "linear", requested: "linear", points: [], fallback: false };
  if (!points.length) return base;
  const fit = linearRegression(
    points.map((point) => point.y),
    points.map((point) => point.x),
  );
  const fn = (x: number): number => fit.intercept + fit.slope * x;
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  return {
    ...base,
    ...(fit.count ? { fn } : {}),
    points: fit.count <= 1 ? [{ x: minX, y: fn(minX) }] : [{ x: minX, y: fn(minX) }, { x: maxX, y: fn(maxX) }],
    ...(fit.count >= 2 ? { r2: trendlineR2(points, fn) } : {}),
  };
}

/** 高斯消元解线性方程组（奇异时返回 undefined）。 */
function solveLinearSystem(matrix: number[][], vector: number[]): number[] | undefined {
  const size = vector.length;
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    }
    if (Math.abs(rows[pivot][column]) < 1e-12) return undefined;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const divisor = rows[column][column];
    for (let index = column; index <= size; index += 1) rows[column][index] /= divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column];
      if (factor === 0) continue;
      for (let index = column; index <= size; index += 1) rows[row][index] -= factor * rows[column][index];
    }
  }
  const solution = rows.map((row) => row[size]);
  return solution.every((value) => Number.isFinite(value)) ? solution : undefined;
}

/** 多项式最小二乘拟合（order 2–3 阶）。 */
function fitPolynomialPoints(points: readonly TrendlineFitPoint[], order: number): {
  fn: (x: number) => number;
  r2?: number;
} | undefined {
  const degree = Math.max(MIN_TRENDLINE_ORDER, Math.min(MAX_TRENDLINE_ORDER, Math.trunc(order) || DEFAULT_TRENDLINE_ORDER));
  if (points.length <= degree) return undefined;
  const size = degree + 1;
  const powers = new Array<number>(degree * 2 + 1).fill(0);
  const targets = new Array<number>(size).fill(0);
  for (const point of points) {
    let power = 1;
    for (let index = 0; index <= degree * 2; index += 1) {
      powers[index] += power;
      power *= point.x;
    }
    power = 1;
    for (let index = 0; index <= degree; index += 1) {
      targets[index] += point.y * power;
      power *= point.x;
    }
  }
  const matrix = Array.from({ length: size }, (_value, row) =>
    Array.from({ length: size }, (_entry, column) => powers[row + column]),
  );
  const coefficients = solveLinearSystem(matrix, targets);
  if (!coefficients || coefficients.some((value) => !Number.isFinite(value))) return undefined;
  const fn = (x: number): number => {
    let value = 0;
    let power = 1;
    for (let index = 0; index < coefficients.length; index += 1) {
      value += coefficients[index] * power;
      power *= x;
    }
    return value;
  };
  return { fn, r2: trendlineR2(points, fn) };
}

/**
 * Batch 14：趋势线拟合纯函数（前端 SVG 绘制与单测共用）。
 *
 * - `points` 支持 `{x,y}` 数组或纯 y 数组（x = 下标）；
 * - linear：最小二乘直线；polynomial：2–3 阶多项式；exponential：y = a·e^(b·x)；
 *   logarithmic：y = a + b·ln(x)；movingAverage：按 x 顺序的移动平均折线（period 取 `order` 参数）；
 * - 指数忽略 y≤0 的点、对数忽略 x≤0 的点（中文 warning 说明忽略数量）；
 * - 数据点不足 / 方程退化时**退回线性**并给出中文 `warning`（linear 也无法拟合时没有 fn）；
 * - 返回采样点（数据坐标）与 R²，便于 SVG 绘制与图例/提示展示。
 */
export function fitTrendline(
  points: ReadonlyArray<TrendlineFitPoint | number>,
  type: TrendlineFitType,
  order?: number,
): TrendlineFit {
  const all = normalizeTrendlinePoints(points);
  const requested = type;
  const fallbackLinear = (warning: string): TrendlineFit => {
    const linear = fitLinearPoints(all);
    return { ...linear, requested, warning, fallback: true };
  };
  if (requested === "movingAverage") {
    const period = order ?? DEFAULT_TRENDLINE_PERIOD;
    const size = Math.max(
      MIN_TRENDLINE_PERIOD,
      Math.min(MAX_TRENDLINE_PERIOD, Math.trunc(period) || DEFAULT_TRENDLINE_PERIOD),
    );
    const averages = movingAverage(
      all.map((point) => point.y),
      size,
    );
    const sampled: TrendlineFitPoint[] = [];
    averages.forEach((value, index) => {
      if (value === null) return;
      const point = all[index];
      if (!point) return;
      sampled.push({ x: point.x, y: value });
    });
    if (sampled.length < 2) return { type: "movingAverage", requested, points: [], fallback: false };
    return { type: "movingAverage", requested, points: sampled, fallback: false };
  }
  if (requested === "linear") {
    const linear = fitLinearPoints(all);
    return { ...linear, requested };
  }
  if (!all.length) return fallbackLinear("没有可用的数据点，无法绘制趋势线");
  const minX = Math.min(...all.map((point) => point.x));
  const maxX = Math.max(...all.map((point) => point.x));

  if (requested === "polynomial") {
    const degree = Math.max(
      MIN_TRENDLINE_ORDER,
      Math.min(MAX_TRENDLINE_ORDER, Math.trunc(order ?? DEFAULT_TRENDLINE_ORDER) || DEFAULT_TRENDLINE_ORDER),
    );
    if (all.length <= degree) {
      return fallbackLinear(`多项式趋势线（${degree} 阶）至少需要 ${degree + 1} 个数据点，已退回线性趋势线`);
    }
    const fitted = fitPolynomialPoints(all, degree);
    if (!fitted) return fallbackLinear("数据点不足或 x 值重复，无法拟合多项式趋势线，已退回线性趋势线");
    return {
      type: "polynomial",
      requested,
      fn: fitted.fn,
      points: sampleTrendlineCurve(fitted.fn, minX, maxX),
      ...(fitted.r2 !== undefined ? { r2: fitted.r2 } : {}),
      fallback: false,
    };
  }

  if (requested === "exponential") {
    const valid = all.filter((point) => point.y > 0);
    const skipped = all.length - valid.length;
    if (valid.length < 2) {
      const suffix = skipped ? `（已忽略 ${skipped} 个 y≤0 的数据点）` : "";
      return fallbackLinear(`指数趋势线需要至少 2 个 y>0 的数据点${suffix}，已退回线性趋势线`);
    }
    const validMinX = Math.min(...valid.map((point) => point.x));
    const validMaxX = Math.max(...valid.map((point) => point.x));
    if (!(validMaxX > validMinX)) {
      return fallbackLinear("指数趋势线拟合退化（x 值方差为 0），已退回线性趋势线");
    }
    const linear = linearRegression(
      valid.map((point) => Math.log(point.y)),
      valid.map((point) => point.x),
    );
    if (linear.count < 2 || !Number.isFinite(linear.slope) || !Number.isFinite(linear.intercept)) {
      return fallbackLinear("指数趋势线拟合退化（x 值方差为 0），已退回线性趋势线");
    }
    const a = Math.exp(linear.intercept);
    const b = linear.slope;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) {
      return fallbackLinear("指数趋势线拟合退化（参数非有限值），已退回线性趋势线");
    }
    const fn = (x: number): number => a * Math.exp(b * x);
    const warnings = skipped ? [`已忽略 ${skipped} 个 y≤0 的数据点`] : [];
    const r2 = trendlineR2(valid, fn);
    return {
      type: "exponential",
      requested,
      fn,
      points: sampleTrendlineCurve(fn, validMinX, validMaxX),
      ...(r2 !== undefined ? { r2 } : {}),
      ...(warnings.length ? { warning: warnings.join("；") } : {}),
      fallback: false,
    };
  }

  // logarithmic：y = a + b·ln x（只使用 x>0 的点）
  const valid = all.filter((point) => point.x > 0);
  const skipped = all.length - valid.length;
  if (valid.length < 2) {
    const suffix = skipped ? `（已忽略 ${skipped} 个 x≤0 的数据点）` : "";
    return fallbackLinear(`对数趋势线需要至少 2 个 x>0 的数据点${suffix}，已退回线性趋势线`);
  }
  const lnXs = valid.map((point) => Math.log(point.x));
  const meanLnX = lnXs.reduce((sum, value) => sum + value, 0) / lnXs.length;
  const meanY = valid.reduce((sum, point) => sum + point.y, 0) / valid.length;
  let covariance = 0;
  let variance = 0;
  for (const [index, point] of valid.entries()) {
    covariance += (lnXs[index] - meanLnX) * (point.y - meanY);
    variance += (lnXs[index] - meanLnX) ** 2;
  }
  if (!(variance > 1e-12)) {
    return fallbackLinear("对数趋势线拟合退化（x 值重复），已退回线性趋势线");
  }
  const b = covariance / variance;
  const a = meanY - b * meanLnX;
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return fallbackLinear("对数趋势线拟合退化（参数非有限值），已退回线性趋势线");
  }
  const fn = (x: number): number => a + b * Math.log(x);
  const validMinX = Math.min(...valid.map((point) => point.x));
  const validMaxX = Math.max(...valid.map((point) => point.x));
  const r2 = trendlineR2(valid, fn);
  return {
    type: "logarithmic",
    requested,
    fn,
    points: sampleTrendlineCurve(fn, validMinX, validMaxX),
    ...(r2 !== undefined ? { r2 } : {}),
    ...(skipped ? { warning: `已忽略 ${skipped} 个 x≤0 的数据点` } : {}),
    fallback: false,
  };
}

// ------------------------------------------- chart geometry (Batch 4)/** 漏斗图分段：按值从大到小排序，顶部宽度 = 本段值/最大值，底部宽度 = 下一段（最后一段收窄）。 */
export interface FunnelSegment {
  /** 排序后的位置（0 起）。 */
  index: number;
  /** 原始数据序号（配色用）。 */
  sourceIndex: number;
  label: string;
  value: number;
  /** 顶部宽度比例 0-1。 */
  ratio: number;
  /** 底部宽度比例 0-1。 */
  bottomRatio: number;
}

export function funnelSegments(labels: readonly string[], values: readonly number[]): FunnelSegment[] {
  const entries = values
    .map((value, index) => ({
      label: labels[index] ?? `第 ${index + 1} 项`,
      value: Number.isFinite(value) ? Math.abs(value) : 0,
      sourceIndex: index,
    }))
    .filter((entry) => entry.value > 0)
    .sort((left, right) => right.value - left.value || left.sourceIndex - right.sourceIndex);
  if (!entries.length) return [];
  const max = entries[0].value;
  return entries.map((entry, index) => {
    const ratio = max > 0 ? entry.value / max : 0;
    const next = entries[index + 1];
    const bottomRatio = next ? (max > 0 ? next.value / max : 0) : Math.max(0.06, ratio * 0.6);
    return { index, sourceIndex: entry.sourceIndex, label: entry.label, value: entry.value, ratio, bottomRatio };
  });
}

export interface GaugeTick {
  value: number;
  ratio: number;
  /** 刻度线外端点（SVG 坐标）。 */
  x: number;
  y: number;
  /** 刻度文本位置。 */
  labelX: number;
  labelY: number;
}

/** 仪表盘几何：半圆刻度（左 → 上 → 右）+ 指针；值超出范围时收敛到端点。 */
export interface GaugeGeometry {
  value: number;
  min: number;
  max: number;
  ratio: number;
  /** 指针角度（弧度，π → 2π，从左经上半圆到右）。 */
  angle: number;
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  needle: { x1: number; y1: number; x2: number; y2: number };
  arcStart: { x: number; y: number };
  arcEnd: { x: number; y: number };
  ticks: GaugeTick[];
}

export function gaugeGeometry(
  value: number,
  min: number,
  max: number,
  cx: number,
  cy: number,
  radius: number,
  tickCount = 5,
): GaugeGeometry {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 1;
  const span = safeMax - safeMin;
  const rawRatio = Number.isFinite(value) ? (value - safeMin) / span : 0;
  const ratio = Math.max(0, Math.min(1, rawRatio));
  const startAngle = Math.PI;
  const endAngle = Math.PI * 2;
  const angle = startAngle + (endAngle - startAngle) * ratio;
  const pointAt = (currentAngle: number, currentRadius: number): { x: number; y: number } => ({
    x: cx + Math.cos(currentAngle) * currentRadius,
    y: cy + Math.sin(currentAngle) * currentRadius,
  });
  const stepCount = Math.max(1, Math.round(tickCount));
  const ticks: GaugeTick[] = [];
  for (let index = 0; index <= stepCount; index += 1) {
    const tickRatio = index / stepCount;
    const tickAngle = startAngle + (endAngle - startAngle) * tickRatio;
    const outer = pointAt(tickAngle, radius);
    const labelPoint = pointAt(tickAngle, radius * 1.14);
    ticks.push({
      value: safeMin + span * tickRatio,
      ratio: tickRatio,
      x: outer.x,
      y: outer.y,
      labelX: labelPoint.x,
      labelY: labelPoint.y,
    });
  }
  const needleEnd = pointAt(angle, radius * 0.82);
  return {
    value,
    min: safeMin,
    max: safeMax,
    ratio,
    angle,
    cx,
    cy,
    radius,
    startAngle,
    endAngle,
    needle: { x1: cx, y1: cy, x2: needleEnd.x, y2: needleEnd.y },
    arcStart: pointAt(startAngle, radius),
    arcEnd: pointAt(endAngle, radius),
    ticks,
  };
}

/** 树状图矩形项（输入：标签 + 数值；非正值被忽略）。 */
export interface TreemapInput {
  label: string;
  value: number;
}

export interface TreemapRect {
  label: string;
  value: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 面积占比 0-1。 */
  ratio: number;
  /** 原始输入序号（配色用）。 */
  colorIndex: number;
}

/**
 * 树状图布局：按值降序做递归「对半切分」，切分方向在水平/垂直之间交替，
 * 面积与值成正比、矩形互不重叠，用于 SVG 自绘（纯函数便于单测）。
 */
export function treemapRects(
  items: readonly TreemapInput[],
  width: number,
  height: number,
  originX = 0,
  originY = 0,
): TreemapRect[] {
  if (!(width > 0) || !(height > 0) || !items.length) return [];
  const positive = items
    .map((item, index) => ({
      label: item.label,
      value: Number.isFinite(item.value) ? Math.abs(item.value) : 0,
      colorIndex: index,
    }))
    .filter((item) => item.value > 0)
    .sort((left, right) => right.value - left.value || left.colorIndex - right.colorIndex);
  if (!positive.length) return [];
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  const rects: TreemapRect[] = [];
  const layout = (
    slice: typeof positive,
    x: number,
    y: number,
    w: number,
    h: number,
    horizontal: boolean,
  ): void => {
    if (slice.length === 0) return;
    if (slice.length === 1) {
      const item = slice[0];
      rects.push({ label: item.label, value: item.value, x, y, w, h, ratio: total > 0 ? item.value / total : 0, colorIndex: item.colorIndex });
      return;
    }
    const sliceTotal = slice.reduce((sum, item) => sum + item.value, 0);
    let running = 0;
    let split = slice.length - 1;
    for (let index = 0; index < slice.length - 1; index += 1) {
      running += slice[index].value;
      if (running >= sliceTotal / 2) {
        split = index + 1;
        break;
      }
    }
    const first = slice.slice(0, split);
    const second = slice.slice(split);
    const firstShare = sliceTotal > 0 ? first.reduce((sum, item) => sum + item.value, 0) / sliceTotal : 0.5;
    if (horizontal) {
      const firstWidth = w * firstShare;
      layout(first, x, y, firstWidth, h, !horizontal);
      layout(second, x + firstWidth, y, w - firstWidth, h, !horizontal);
    } else {
      const firstHeight = h * firstShare;
      layout(first, x, y, w, firstHeight, !horizontal);
      layout(second, x, y + firstHeight, w, h - firstHeight, !horizontal);
    }
  };
  layout(positive, originX, originY, width, height, width >= height);
  return rects;
}

// ------------------------------------------- chart geometry (Batch 9)

/** 热力图默认色阶（红 → 黄 → 绿，与服务端条件格式色阶一致）。 */
export const HEATMAP_DEFAULT_COLORS = ["#f8696b", "#ffeb84", "#63be7b"];

export interface BubblePoint {
  /** 数据行序号。 */
  index: number;
  label: string;
  xValue: number;
  yValue: number;
  sizeValue: number;
  /** SVG 圆心坐标。 */
  cx: number;
  cy: number;
  /** 气泡半径（按大小值开方缩放，避免面积失真）。 */
  r: number;
  colorIndex: number;
}

export interface BubbleLayout {
  points: BubblePoint[];
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  sizeMin: number;
  sizeMax: number;
}

/**
 * 气泡图布局（Batch 9，纯函数）：数据区域需要 3 个系列列，依次为 X / Y / 大小；
 * 气泡半径按大小值开方缩放（面积与值成正比），空数据/单点/负值都能安全渲染。
 */
export function bubbleLayout(
  data: ChartData,
  plot: { left: number; top: number; width: number; height: number },
  options: { minRadius?: number; maxRadius?: number } = {},
): BubbleLayout {
  const empty: BubbleLayout = { points: [], xMin: 0, xMax: 1, yMin: 0, yMax: 1, sizeMin: 0, sizeMax: 0 };
  const xSeries = data.series[0];
  const ySeries = data.series[1];
  const sizeSeries = data.series[2];
  if (!xSeries || !ySeries) return empty;
  const count = Math.min(
    data.labels.length,
    xSeries.values.length,
    ySeries.values.length,
    sizeSeries?.values.length ?? Number.MAX_SAFE_INTEGER,
  );
  if (count <= 0) return empty;
  const width = Math.max(1, plot.width);
  const height = Math.max(1, plot.height);
  const xs: number[] = [];
  const ys: number[] = [];
  const sizes: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const x = xSeries.values[index];
    const y = ySeries.values[index];
    xs.push(Number.isFinite(x) ? x : 0);
    ys.push(Number.isFinite(y) ? y : 0);
    const size = sizeSeries?.values[index];
    sizes.push(Number.isFinite(size) ? (size as number) : 0);
  }
  const xMin = Math.min(0, ...xs);
  const xMax = Math.max(0, ...xs);
  const yMin = Math.min(0, ...ys);
  const yMax = Math.max(0, ...ys);
  const sizeMin = Math.min(...sizes);
  const sizeMax = Math.max(...sizes);
  const minRadius = Math.max(1, options.minRadius ?? 3);
  const maxRadius = Math.max(minRadius, options.maxRadius ?? Math.max(6, Math.min(width, height) * 0.12));
  const xSpan = xMax - xMin || 1;
  const ySpan = yMax - yMin || 1;
  const points: BubblePoint[] = [];
  for (let index = 0; index < count; index += 1) {
    const sizeRatio = sizeMax === sizeMin ? 0.5 : clamp01((sizes[index] - sizeMin) / (sizeMax - sizeMin));
    points.push({
      index,
      label: data.labels[index] || `第 ${index + 1} 项`,
      xValue: xs[index],
      yValue: ys[index],
      sizeValue: sizes[index],
      cx: plot.left + ((xs[index] - xMin) / xSpan) * width,
      cy: plot.top + height - ((ys[index] - yMin) / ySpan) * height,
      r: minRadius + (maxRadius - minRadius) * Math.sqrt(sizeRatio),
      colorIndex: index,
    });
  }
  return { points, xMin, xMax, yMin, yMax, sizeMin, sizeMax };
}

export type WaterfallKind = "start" | "increase" | "decrease" | "total";

export interface WaterfallBar {
  /** 数据序号；末尾「合计」列的 index = 数据行数。 */
  index: number;
  label: string;
  /** 该柱代表的增减值（合计柱为累计值）。 */
  value: number;
  /** 柱起点（累计值坐标系）。 */
  start: number;
  /** 柱终点（累计值坐标系）。 */
  end: number;
  kind: WaterfallKind;
  /** 配色序号（start/increase/total 用调色板，decrease 用负值色）。 */
  colorIndex: number;
}

/**
 * 瀑布图分段（Batch 9，纯函数）：首值为起点（从 0 画起），后续值按正负累加；
 * 末尾自动追加「合计」柱（从 0 到累计值），正/负值分别标记 increase / decrease。
 */
export function waterfallBars(labels: readonly string[], values: readonly number[]): WaterfallBar[] {
  const count = Math.min(labels.length, values.length);
  if (count <= 0) return [];
  const bars: WaterfallBar[] = [];
  let running = 0;
  for (let index = 0; index < count; index += 1) {
    const raw = values[index];
    const value = Number.isFinite(raw) ? raw : 0;
    if (index === 0) {
      bars.push({
        index: 0,
        label: labels[0] || "第 1 项",
        value,
        start: 0,
        end: value,
        kind: "start",
        colorIndex: 0,
      });
      running = value;
      continue;
    }
    const start = running;
    const end = start + value;
    bars.push({
      index,
      label: labels[index] || `第 ${index + 1} 项`,
      value,
      start,
      end,
      kind: value >= 0 ? "increase" : "decrease",
      colorIndex: index,
    });
    running = end;
  }
  bars.push({ index: count, label: "合计", value: running, start: 0, end: running, kind: "total", colorIndex: count });
  return bars;
}

export interface BulletRow {
  index: number;
  label: string;
  /** 实际值（系列 1）。 */
  actual: number;
  /** 目标值（系列 2；没有第二系列时不渲染目标标记）。 */
  target?: number;
  /** 该行横向刻度上限。 */
  max: number;
  /** 实际值占 max 的比例（0-1，负值收敛到 0）。 */
  actualRatio: number;
  /** 目标值占 max 的比例（0-1）。 */
  targetRatio?: number;
}

/**
 * 子弹图行数据（Batch 9，纯函数）：系列 1 = 实际、系列 2 = 目标；
 * 返回每行归一化比例与统一刻度上限（实际/目标最大值，至少 1）。
 */
export function bulletRows(data: ChartData): { rows: BulletRow[]; max: number } {
  const actual = data.series[0]?.values ?? [];
  const target = data.series[1]?.values;
  const count = Math.min(data.labels.length, actual.length);
  if (count <= 0) return { rows: [], max: 0 };
  let max = 1;
  for (let index = 0; index < count; index += 1) {
    const actualValue = Number.isFinite(actual[index]) ? actual[index] : 0;
    const targetValue = target && Number.isFinite(target[index]) ? (target[index] as number) : undefined;
    max = Math.max(max, Math.abs(actualValue), targetValue !== undefined ? Math.abs(targetValue) : 0);
  }
  const rows: BulletRow[] = [];
  for (let index = 0; index < count; index += 1) {
    const actualValue = Number.isFinite(actual[index]) ? actual[index] : 0;
    const targetValue = target && Number.isFinite(target[index]) ? (target[index] as number) : undefined;
    rows.push({
      index,
      label: data.labels[index] || `第 ${index + 1} 项`,
      actual: actualValue,
      ...(targetValue !== undefined ? { target: targetValue } : {}),
      max,
      actualRatio: clamp01(Math.max(0, actualValue) / max),
      ...(targetValue !== undefined ? { targetRatio: clamp01(Math.max(0, targetValue) / max) } : {}),
    });
  }
  return { rows, max };
}

export interface HeatmapCell {
  row: number;
  col: number;
  value: number;
  /** 在 [min,max] 中的位置（0-1；全部相等时为 0.5）。 */
  ratio: number;
  color: string;
}

export interface HeatmapGrid {
  rows: string[];
  columns: string[];
  /** cells[row][col] */
  cells: HeatmapCell[][];
  min: number;
  max: number;
}

/**
 * 热力图矩阵（Batch 9，纯函数）：行为 labels、列为各系列；按矩阵内 min/max 着色
 * （色阶 2 或 3 色，缺省红-黄-绿）；空数据/单点/负值均可安全渲染。
 */
export function heatmapGrid(
  data: ChartData,
  colors: readonly string[] = HEATMAP_DEFAULT_COLORS,
): HeatmapGrid {
  const rows = data.labels.slice();
  const columns = data.series.map((entry) => entry.name || "系列");
  const palette = colors.length >= 2 ? [...colors] : HEATMAP_DEFAULT_COLORS;
  const finite: number[] = [];
  for (const entry of data.series) {
    for (const value of entry.values) {
      if (Number.isFinite(value)) finite.push(value);
    }
  }
  const min = finite.length ? Math.min(...finite) : 0;
  const max = finite.length ? Math.max(...finite) : 0;
  const cells: HeatmapCell[][] = rows.map((_label, row) =>
    columns.map((_column, col) => {
      const raw = data.series[col]?.values[row];
      const value = Number.isFinite(raw) ? (raw as number) : 0;
      const ratio = max === min ? 0.5 : clamp01((value - min) / (max - min));
      return { row, col, value, ratio, color: interpolateScaleColor(palette, ratio) };
    }),
  );
  return { rows, columns, cells, min, max };
}

// -------------------------------------------- data transform (Batch 2)

/** 矩阵转置（选择性粘贴「转置」与分列/去重预览共用）。 */
export function transposeMatrix<T>(matrix: readonly (readonly T[])[]): T[][] {
  const width = matrix.reduce((max, line) => Math.max(max, line.length), 0);
  const result: T[][] = [];
  for (let col = 0; col < width; col += 1) {
    const line: T[] = [];
    for (const row of matrix) line.push(row[col] as T);
    result.push(line);
  }
  return result;
}

/** 分列预览：按分隔符把文本行拆成多列（与服务端 split 的默认 trim 规则一致）。 */
export function splitPreviewLines(values: readonly string[], delimiter: string, trim = true): string[][] {
  return values.map((value) => {
    if (!value) return [];
    const parts = value.split(delimiter);
    const trimmed = trim ? parts.map((part) => part.trim()) : parts;
    while (trimmed.length && trimmed[trimmed.length - 1] === "") trimmed.pop();
    return trimmed;
  });
}

export interface DedupePreview {
  rows: string[][];
  removed: number;
  total: number;
}

/**
 * 删除重复项预览：按列组合保留首行（`columns` 为 0-based 列下标，空数组表示全部列）。
 * header=true 时首行视为表头，不参与去重。
 */
export function dedupeRowsPreview(
  rows: readonly (readonly string[])[],
  columns: readonly number[] = [],
  header = true,
): DedupePreview {
  if (!rows.length) return { rows: [], removed: 0, total: 0 };
  const width = rows[0].length;
  const keys = columns.length ? columns.filter((col) => col >= 0 && col < width) : Array.from({ length: width }, (_v, index) => index);
  const start = header ? 1 : 0;
  const kept: string[][] = header ? [[...rows[0]]] : [];
  const seen = new Set<string>();
  let removed = 0;
  for (let row = start; row < rows.length; row += 1) {
    const key = keys.map((col) => rows[row][col] ?? "").join("\u0000");
    if (seen.has(key)) {
      removed += 1;
      continue;
    }
    seen.add(key);
    kept.push([...rows[row]]);
  }
  return { rows: kept, removed, total: rows.length - start };
}

/**
 * 选择性粘贴「仅格式」：返回源区域每格的样式副本矩阵（空格返回 undefined），
 * 由编辑器逐格复用 format 端点写入。
 */
export function styleMatrixFromCells(cells: ReadonlyArray<ReadonlyArray<Cell | undefined>>): Array<Array<CellStyle | undefined>> {
  return cells.map((line) => line.map((cell) => (cell?.style ? { ...cell.style } : undefined)));
}

/** 选择性粘贴「仅值」：把源区域解析成原始输入矩阵（公式保留文本）。 */
export function valueMatrixFromCells(cells: ReadonlyArray<ReadonlyArray<Cell | undefined>>): CellInput[][] {
  return cells.map((line) => line.map((cell) => cell?.input ?? null));
}

/** 选择性粘贴「仅公式」：只保留公式输入，非公式单元格置空。 */
export function formulaMatrixFromCells(cells: ReadonlyArray<ReadonlyArray<Cell | undefined>>): Array<Array<string | null>> {
  return cells.map((line) =>
    line.map((cell) => (typeof cell?.input === "string" && cell.input.startsWith("=") ? cell.input : null)),
  );
}

// ----------------------------------------- table ranges / styles（Batch 3）

export interface TableStylePalette {
  headerBg: string;
  headerColor: string;
  bandBg: string;
  borderColor: string;
  /** dark 预设正文底色与文字色（其它预设正文透明 = 白底）。 */
  bodyBg?: string;
  bodyColor?: string;
}

/** 与服务端 export.ts 的 TABLE_STYLE_PALETTE 保持一致（预览与 XLSX 导出同色）。 */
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

export interface TableStyleOption {
  id: SheetTableStyleId;
  label: string;
}

export const TABLE_STYLE_OPTIONS: TableStyleOption[] = [
  { id: "blue", label: "蓝色" },
  { id: "green", label: "绿色" },
  { id: "orange", label: "橙色" },
  { id: "gray", label: "灰色" },
  { id: "dark", label: "深色" },
];

/** 命中某个表格区域的单元格（与 server model.tableRangeAt 规则一致）。 */
export function tableRangeAt(
  sheet: SheetTab,
  row: number,
  col: number,
): { table: SheetTableRange; rowOffset: number; colOffset: number } | undefined {
  for (const table of sheet.tableRanges ?? []) {
    const range = parseRangeInput(table.range, sheet);
    if (!range) continue;
    if (row >= range.startRow && row <= range.endRow && col >= range.startCol && col <= range.endCol) {
      return { table, rowOffset: row - range.startRow, colOffset: col - range.startCol };
    }
  }
  return undefined;
}

/**
 * 套用表格格式的单元格样式（表头行/列底色加粗、隔行/隔列底色、整块边框）。
 * 与 server/apps/sheets/export.ts 的 tableRangeCellStyle 保持一致。
 */
export function tableRangeCellStyle(
  table: SheetTableRange,
  rowOffset: number,
  colOffset: number,
): CellStyle | undefined {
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
  if (banded) style.bg = palette.bandBg;
  else if (palette.bodyBg) style.bg = palette.bodyBg;
  // 深色预设的正文文字色（隔行/非隔行都保持浅色）。
  if (palette.bodyColor) style.color = palette.bodyColor;
  return style;
}

/** 选中区域内的表格区域（用于「移除表格格式」按选区过滤）。 */
export function tableRangesInSelection(sheet: SheetTab, selection: Selection): SheetTableRange[] {
  const rect = selectionRect(selection);
  return (sheet.tableRanges ?? []).filter((table) => {
    const range = parseRangeInput(table.range, sheet);
    if (!range) return false;
    return (
      range.startRow <= rect.endRow &&
      range.endRow >= rect.startRow &&
      range.startCol <= rect.endCol &&
      range.endCol >= rect.startCol
    );
  });
}

/** 表格区域摘要（工具 / 面板展示）：如「A1:D10 · 蓝色 · 表头行 · 隔行」。 */
export function tableRangeSummary(table: SheetTableRange): string {
  const preset = TABLE_STYLE_OPTIONS.find((option) => option.id === table.style)?.label ?? table.style;
  const flags = [
    table.headerRow !== false ? "表头行" : "",
    table.headerColumn === true ? "表头列" : "",
    table.bandedRows !== false ? "隔行" : "",
    table.bandedColumns === true ? "隔列" : "",
  ].filter(Boolean);
  return `${table.range} · ${preset}${flags.length ? ` · ${flags.join(" · ")}` : ""}`;
}

// ------------------------------- history versions / formula audit（Batch 3）

/** 版本时间显示：本地时区 MM-DD HH:mm（列表较密时比完整 ISO 好读）。 */
export function formatVersionTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  const date = new Date(time);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 版本统计文本：工作表数 / 行 / 列 / 单元格数 / 大小。 */
export function versionStatsText(version: SheetVersionSummary): string {
  const size = version.size >= 1024 ? `${(version.size / 1024).toFixed(1)} KB` : `${version.size} B`;
  return `${version.sheetCount} 表 · ${version.rowCount} 行 · ${version.colCount} 列 · ${version.cellCount} 单元格 · ${size}`;
}

/** 问题类别中文标签。 */
export function formulaIssueTypeLabel(code: FormulaIssue["code"]): string {
  switch (code) {
    case "syntax":
      return "语法错误";
    case "unknown_function":
      return "未知函数";
    case "missing_sheet":
      return "工作表不存在";
    case "error_value":
      return "错误值";
    default:
      return code;
  }
}

/** 校验结果摘要（面板顶部与工具输出共用）。 */
export function formulaAuditSummaryText(payload: Pick<FormulaAuditPayload, "issues" | "checked" | "formulaCount">): string {
  if (!payload.formulaCount) return "工作簿中没有公式，无需校验。";
  if (!payload.issues.length) return `校验通过：${payload.formulaCount} 条公式全部正常。`;
  const categories = [...new Set(payload.issues.map((issue) => formulaIssueTypeLabel(issue.code)))].join(" / ");
  return `发现 ${payload.issues.length} 个问题（${categories}），共检查 ${payload.formulaCount} 条公式。`;
}

// ---------------------------------------- cell comment threads（Batch 6）

export interface CommentRect {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

const COMMENT_REF_PATTERN = /^\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?$/;

/** 解析评论锚点 A1 / A1:C3（支持 $ 与大小写；不接受整行/整列引用）。 */
export function commentRect(ref: unknown): CommentRect | undefined {
  if (typeof ref !== "string") return undefined;
  const text = ref.trim().replace(/^.*!/, "");
  if (!COMMENT_REF_PATTERN.test(text)) return undefined;
  const [startPart, endPart] = text.split(":");
  const start = parseCellRef(startPart);
  const end = endPart ? parseCellRef(endPart) : start;
  if (!start || !end) return undefined;
  return {
    startRow: Math.min(start.row, end.row),
    endRow: Math.max(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endCol: Math.max(start.col, end.col),
  };
}

/** 归一化评论引用文本：A1 / A1:C3（区域顺序修正、去 $ 与小写）。 */
export function commentRefLabel(ref: unknown): string {
  const rect = commentRect(ref);
  return rect ? formatRangeRange(rect) : typeof ref === "string" ? ref : "";
}

/** 评论指示器位置：区域的右上角单元格（单元格评论时就是自身）。 */
export function commentIndicatorCell(ref: unknown): CellRef | undefined {
  const rect = commentRect(ref);
  return rect ? { row: rect.startRow, col: rect.endCol } : undefined;
}

/** 按单元格坐标（行/列）再按创建时间排序评论线程（纯函数，面板/指示器共用）。 */
export function sortCommentThreads<T extends { ref: string; createdAt: string; id: string }>(
  threads: readonly T[],
): T[] {
  return [...threads].sort((a, b) => {
    const ra = commentRect(a.ref);
    const rb = commentRect(b.ref);
    const rowDiff = (ra?.startRow ?? 0) - (rb?.startRow ?? 0);
    if (rowDiff !== 0) return rowDiff;
    const colDiff = (ra?.startCol ?? 0) - (rb?.startCol ?? 0);
    if (colDiff !== 0) return colDiff;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export interface CommentGroup {
  /** 归一化区域文本（A1 / A1:C3）。 */
  ref: string;
  rect: CommentRect;
  threads: SheetCommentThread[];
  /** 该单元格/区域上未解决的线程数。 */
  unresolved: number;
  /** 该区域上的回复总数。 */
  replies: number;
}

/** 按 ref 分组（同一单元格/区域的线程聚在一起），组按左上角坐标排序、组内按时间排序。 */
export function groupCommentThreads(threads: readonly SheetCommentThread[]): CommentGroup[] {
  const groups = new Map<string, CommentGroup>();
  for (const thread of threads) {
    const rect = commentRect(thread.ref);
    if (!rect) continue;
    const key = formatRangeRange(rect);
    const group = groups.get(key) ?? { ref: key, rect, threads: [], unresolved: 0, replies: 0 };
    group.threads.push(thread);
    if (!thread.resolved) group.unresolved += 1;
    group.replies += thread.replies.length;
    groups.set(key, group);
  }
  const list = [...groups.values()];
  list.sort(
    (a, b) =>
      a.rect.startRow - b.rect.startRow ||
      a.rect.startCol - b.rect.startCol ||
      a.rect.endRow - b.rect.endRow ||
      a.rect.endCol - b.rect.endCol,
  );
  for (const group of list) group.threads = sortCommentThreads(group.threads);
  return list;
}

/** 网格评论指示器：指示器单元格（区域右上角）→ 线程数/未解决数。 */
export function commentIndicatorMarks(
  threads: readonly SheetCommentThread[],
): Record<string, { count: number; unresolved: number }> {
  const marks: Record<string, { count: number; unresolved: number }> = {};
  for (const thread of threads) {
    const cell = commentIndicatorCell(thread.ref);
    if (!cell) continue;
    const key = cellKey(cell.row, cell.col);
    const mark = marks[key] ?? { count: 0, unresolved: 0 };
    mark.count += 1;
    if (!thread.resolved) mark.unresolved += 1;
    marks[key] = mark;
  }
  return marks;
}

/** 未解决线程数（工具栏徽标 / 面板标题用）。 */
export function unresolvedCommentCount(threads: readonly SheetCommentThread[]): number {
  return threads.filter((thread) => !thread.resolved).length;
}

/** 「A1:C3」这类评论定位提示（面板标题用）。 */
export function commentRangeLabel(ref: unknown): string {
  return commentRefLabel(ref);
}

/** 评论线程摘要（作者 + 正文前 N 字，纯函数便于测试）。 */
export function commentThreadSummary(thread: Pick<SheetCommentThread, "author" | "body">, max = 40): string {
  const body = thread.body.replace(/\s+/g, " ").trim();
  return `${thread.author || "我"}：${body.slice(0, max)}${body.length > max ? "…" : ""}`;
}

// ------------------------------------- comment image attachments（Batch 13）

/** 单条评论最多图片附件数（与服务端 MAX_COMMENT_ATTACHMENTS 一致）。 */
export const MAX_COMMENT_ATTACHMENTS = 4;
/** 单张评论图片附件大小上限（5MB，与服务端 MAX_COMMENT_ATTACHMENT_SIZE 一致）。 */
export const MAX_COMMENT_ATTACHMENT_SIZE = 5 * 1024 * 1024;
/** 评论图片附件允许的 MIME（与上传端点一致）。 */
export const COMMENT_ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** 文件选择器 / input[type=file] 需要的最小元数据。 */
export interface CommentAttachmentFileMeta {
  name?: unknown;
  type?: unknown;
  size?: unknown;
}

export type CommentAttachmentValidation = { ok: true } | { ok: false; error: string };

/**
 * 评论发图前的本地校验（纯函数）：数量（含已选 ≤4）、类型（png/jpeg/webp/gif）、
 * 大小（>0 且 ≤5MB）。服务端仍会再校验一次（含真实文件读取）。
 */
export function validateCommentAttachmentFile(
  file: CommentAttachmentFileMeta,
  existingCount = 0,
): CommentAttachmentValidation {
  const count = Number.isFinite(existingCount) ? Math.max(0, Math.trunc(existingCount)) : 0;
  if (count >= MAX_COMMENT_ATTACHMENTS) {
    return { ok: false, error: `每条评论最多 ${MAX_COMMENT_ATTACHMENTS} 张图片` };
  }
  const mime = typeof file?.type === "string" ? file.type.trim().toLowerCase() : "";
  if (!(COMMENT_ATTACHMENT_MIMES as readonly string[]).includes(mime)) {
    return { ok: false, error: "只支持 png / jpeg / webp / gif 图片" };
  }
  const size = Number(file?.size);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "图片内容为空" };
  if (size > MAX_COMMENT_ATTACHMENT_SIZE) {
    return { ok: false, error: `单张图片不能超过 ${Math.round(MAX_COMMENT_ATTACHMENT_SIZE / 1024 / 1024)}MB` };
  }
  return { ok: true };
}

/**
 * 追加已上传的图片附件（缩略图按选择顺序排列）：去重（同 url 只保留一份）、
 * 超过 {@link MAX_COMMENT_ATTACHMENTS} 的丢弃、非法项跳过。
 */
export function mergeCommentAttachments(
  current: readonly SheetCommentAttachment[],
  incoming: readonly SheetCommentAttachment[],
): SheetCommentAttachment[] {
  const next: SheetCommentAttachment[] = [];
  for (const item of current) {
    if (next.length >= MAX_COMMENT_ATTACHMENTS) break;
    if (item && typeof item.url === "string" && item.url) next.push(item);
  }
  for (const item of incoming) {
    if (next.length >= MAX_COMMENT_ATTACHMENTS) break;
    if (!item || typeof item.url !== "string" || !item.url) continue;
    if (next.some((entry) => entry.url === item.url)) continue;
    next.push(item);
  }
  return next;
}

/** 附件缩略图的展示名：清洗后的 name，缺省用 url 文件名。 */
export function commentAttachmentName(attachment: Pick<SheetCommentAttachment, "name" | "url">): string {
  const name = typeof attachment.name === "string" ? attachment.name.trim() : "";
  if (name) return name;
  const url = typeof attachment.url === "string" ? attachment.url : "";
  return url.slice(url.lastIndexOf("/") + 1) || "图片";
}

/** 附件大小的可读文案（缩略图 title / 预览层说明用）：`860KB` / `1.2MB`。 */
export function commentAttachmentSizeLabel(size: unknown): string {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return "未知大小";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

// -------------------------------------- pivot field options（Batch 13）

/** 字段高级设置的中文摘要（面板预览表头 / 工具提示共用）：`地区 降序 · Top 5 · 筛选 2 值`。 */
export function pivotFieldOptionsSummaryText(
  options: Record<string, PivotFieldOption> | undefined,
): string {
  if (!options) return "";
  const parts: string[] = [];
  for (const [field, option] of Object.entries(options)) {
    if (!option) continue;
    const tokens: string[] = [];
    if (option.sort === "asc") tokens.push("升序");
    if (option.sort === "desc") tokens.push("降序");
    if (option.topN !== undefined && Number.isFinite(Number(option.topN))) tokens.push(`Top ${option.topN}`);
    if (option.filter?.length) tokens.push(`筛选 ${option.filter.length} 值`);
    if (tokens.length) parts.push(`${field} ${tokens.join(" · ")}`);
  }
  return parts.join("；");
}

/** 透视刷新时间的本地显示（HH:MM:SS；非法/空值显示「—」）。 */
export function formatPivotRefreshedAt(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// -------------------------------------- pivot hierarchy（Batch 14）

/** 预览表的一行：父级聚合行（含展开/折叠按钮）或叶子行。 */
export type PivotDisplayEntry =
  | { kind: "group"; node: PivotHierarchyNode }
  | { kind: "leaf"; row: PivotResultRow; rowIndex: number };

/**
 * Batch 14：把透视矩阵展开成显示序列（父级行 + 子行；折叠父级跳过其子树）。
 * 与服务端 `pivot.ts#pivotDisplayEntries` 同一语义（预览 / CSV 一致）；
 * 单行字段没有层级时直接返回 `matrix.rows`。
 */
export function pivotDisplayRows(matrix: PivotMatrix): PivotDisplayEntry[] {
  const hierarchy = matrix.hierarchy;
  if (!hierarchy || !hierarchy.nodes.length) {
    return matrix.rows.map((row, rowIndex) => ({ kind: "leaf" as const, row, rowIndex }));
  }
  const nodesByParent = new Map<string | null, PivotHierarchyNode[]>();
  for (const node of hierarchy.nodes) {
    const list = nodesByParent.get(node.parentPath);
    if (list) list.push(node);
    else nodesByParent.set(node.parentPath, [node]);
  }
  const leavesByParent = new Map<string | null, Array<{ row: PivotResultRow; rowIndex: number }>>();
  matrix.rows.forEach((row, rowIndex) => {
    const key = row.parentPath ?? null;
    const list = leavesByParent.get(key);
    if (list) list.push({ row, rowIndex });
    else leavesByParent.set(key, [{ row, rowIndex }]);
  });
  const entries: PivotDisplayEntry[] = [];
  const maxLevel = hierarchy.fieldCount - 2;
  const emit = (parentPath: string | null): void => {
    for (const node of nodesByParent.get(parentPath) ?? []) {
      if (!node.visible) continue;
      entries.push({ kind: "group", node });
      if (!node.expanded) continue;
      if (node.level >= maxLevel) {
        for (const leaf of leavesByParent.get(node.path) ?? []) {
          entries.push({ kind: "leaf", row: leaf.row, rowIndex: leaf.rowIndex });
        }
      } else {
        emit(node.path);
      }
    }
  };
  emit(null);
  return entries;
}

/** 行层级摘要：`2 层 · 4 个父级 · 已折叠 1 个 · 可见 6/10 行`；没有层级时为空串。 */
export function pivotHierarchySummaryText(hierarchy: PivotHierarchy | undefined): string {
  if (!hierarchy || !hierarchy.nodes.length) return "";
  const totalLeaves = hierarchy.nodes
    .filter((node) => node.parentPath === null)
    .reduce((sum, node) => sum + node.leafCount, 0);
  return `${hierarchy.fieldCount} 层 · ${hierarchy.nodes.length} 个父级 · 已折叠 ${hierarchy.collapsedCount} 个 · 可见 ${hierarchy.visibleRowCount}/${Math.max(hierarchy.visibleRowCount, totalLeaves)} 行`;
}

/**
 * Batch 14：切换某个父级的展开状态，返回新的 `expanded` 路径列表（PATCH pivot 用）。
 * 展开子级时自动把祖先路径一并加入，避免父级仍折叠导致目标不可见。
 */
export function pivotToggleExpandedPath(hierarchy: PivotHierarchy | undefined, path: string): string[] {
  const nodes = hierarchy?.nodes ?? [];
  const current = nodes.filter((node) => node.expanded).map((node) => node.path);
  if (current.includes(path)) return current.filter((item) => item !== path);
  const next = new Set(current);
  let cursor = nodes.find((node) => node.path === path);
  const guard = new Set<string>();
  while (cursor) {
    next.add(cursor.path);
    if (guard.has(cursor.path)) break;
    guard.add(cursor.path);
    const parentPath = cursor.parentPath;
    cursor = parentPath ? nodes.find((node) => node.path === parentPath) : undefined;
  }
  return [...next];
}

/** 全部展开：PATCH `expanded: null` 回到缺省；这里返回所有父级路径（工具栏「全部展开」兜底用）。 */
export function pivotExpandAllPaths(hierarchy: PivotHierarchy | undefined): string[] {
  return (hierarchy?.nodes ?? []).map((node) => node.path);
}
