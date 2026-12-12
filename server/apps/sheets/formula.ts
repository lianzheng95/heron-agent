/**
 * Heron 在线表格 — 公式引擎。
 *
 * 这是一个「真正可用」的电子表格公式引擎，而不是字符串替换：
 *
 *   1. 词法分析（数字 / 字符串 / 布尔 / 错误字面量 / 单元格引用 / 区域 / 函数名 /
 *      运算符）+ 递归下降语法分析，产出 AST；
 *   2. 按需展开的依赖图：单元格值在读取时递归求值并 memoize，`visiting` 集合
 *      负责循环引用检测（抛出 #CIRC!，并沿依赖链向上传播）；
 *   3. Excel 兼容的错误值：#DIV/0! #VALUE! #REF! #NAME? #N/A #NUM! #NULL!，
 *      外加本引擎用于循环引用的 #CIRC!（见 docs/office-suite/sheets.md）；
 *   4. 约 75 个函数：数学 / 逻辑 / 文本 / 日期 / 查找引用 / 条件聚合；
 *   5. 数字格式输出（常规 / 数字 / 百分比 / 货币 / 日期 / 自定义 0.00、#,##0、
 *      yyyy-mm-dd、hh:mm:ss …），供网格渲染、导出与 TEXT() 复用。
 *
 * 设计取舍：
 *   - 公式以 A1 记法保存绝对坐标，不做「相对引用随单元格移动」的重写（见文档限制）；
 *   - 依赖图是按需递归 + 单次求值内缓存，不做跨请求缓存：写操作后重新计算，
 *     天然不存在失效问题；
 *   - 区域引用（含整列 A:A）在求值时按工作表实际行数展开，取数只走稀疏 cells，
 *     因此 5000 行级别的读取仍然很快。
 */
import {
  MAX_COL_COUNT,
  MAX_ROW_COUNT,
  cellKey,
  colIndex,
  colLabel,
  formatRange,
  parseCellRef,
  parseSheetRange,
  type Cell,
  type CellRange,
  type SheetTab,
  type WorkbookContent,
} from "./model.js";

// ---------------------------------------------------------------- error values

export type ErrorCode =
  | "#DIV/0!"
  | "#VALUE!"
  | "#REF!"
  | "#NAME?"
  | "#N/A"
  | "#NUM!"
  | "#NULL!"
  | "#CIRC!"
  | "#SPILL!";

export interface FormulaErrorValue {
  kind: "error";
  code: ErrorCode;
}

export type FormulaValue = number | string | boolean | null | FormulaErrorValue;

/**
 * Batch 5：动态数组公式的矩阵结果。
 *
 * 函数（UNIQUE / SORT / FILTER / SEQUENCE）与裸区域引用（`=A1:B3`）返回矩阵；
 * 公式单元格的值是矩阵时，引擎把矩阵 spill 到右侧/下方相邻单元格（见
 * `FormulaEvaluator.spillIndex`）：锚点单元格显示左上角值，溢出单元格显示对应元素，
 * 被已有内容占用时锚点返回 `#SPILL!`。spill 结果不落库，随重算变化。
 */
export interface FormulaMatrix {
  kind: "matrix";
  rows: FormulaValue[][];
}

/** 函数返回值：标量或矩阵。 */
export type FormulaResult = FormulaValue | FormulaMatrix;

export const FORMULA_ERROR_CODES: readonly ErrorCode[] = [
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#NULL!",
  "#CIRC!",
  "#SPILL!",
];

const ERR = {
  div0: { kind: "error", code: "#DIV/0!" } as FormulaErrorValue,
  value: { kind: "error", code: "#VALUE!" } as FormulaErrorValue,
  ref: { kind: "error", code: "#REF!" } as FormulaErrorValue,
  name: { kind: "error", code: "#NAME?" } as FormulaErrorValue,
  na: { kind: "error", code: "#N/A" } as FormulaErrorValue,
  num: { kind: "error", code: "#NUM!" } as FormulaErrorValue,
  null: { kind: "error", code: "#NULL!" } as FormulaErrorValue,
  circ: { kind: "error", code: "#CIRC!" } as FormulaErrorValue,
  spill: { kind: "error", code: "#SPILL!" } as FormulaErrorValue,
};

export function isFormulaError(value: unknown): value is FormulaErrorValue {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as FormulaErrorValue).kind === "error" &&
    typeof (value as FormulaErrorValue).code === "string"
  );
}

export function errorValue(code: ErrorCode): FormulaErrorValue {
  return { kind: "error", code };
}

// -------------------------------------------------------------- number format

function decimalShift(value: number, digits: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const [mantissa, exponent] = String(value).split("e");
  const base = exponent === undefined ? 0 : Number(exponent);
  return Number(`${mantissa}e${base + digits}`);
}

/** Excel 式四舍五入：0.5 远离 0（-2.5 → -3）。 */
export function roundHalfAway(value: number, digits = 0): number {
  if (!Number.isFinite(value)) return value;
  const rounded = roundHalfAwayRaw(value, digits);
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundHalfAwayRaw(value: number, digits: number): number {
  const shifted = decimalShift(value, digits);
  if (!Number.isFinite(shifted)) return value;
  const rounded = shifted >= 0 ? Math.floor(shifted + 0.5) : Math.ceil(shifted - 0.5);
  return decimalShift(rounded, -digits);
}

function groupThousands(text: string): string {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatFixed(value: number, digits: number, grouped: boolean): string {
  const rounded = roundHalfAway(value, digits);
  const negative = rounded < 0 || Object.is(rounded, -0);
  const abs = Math.abs(rounded);
  const fixed = abs.toFixed(digits);
  const [intPart, fracPart = ""] = fixed.split(".");
  const body = grouped ? groupThousands(intPart) : intPart;
  const sign = negative ? "-" : "";
  return digits > 0 ? `${sign}${body}.${fracPart}` : `${sign}${body}`;
}

function formatGeneralNumber(value: number): string {
  if (!Number.isFinite(value)) return value > 0 ? "#NUM!" : "#NUM!";
  if (Object.is(value, -0)) return "0";
  return String(value);
}

function isDateLikeFormat(format: string): boolean {
  return /[yd]/i.test(format) || /h{1,2}\s*:/i.test(format);
}

/**
 * 自定义数字格式里的「字面量」片段处理（Batch 4）。
 * 例：`0.0"万"` 的数字占位是 `0.0`、后缀是「万」；`"¥"#,##0` 的前缀是「¥」。
 * 引号内文本会替换成私有区标记，格式解析完成后再还原，从而保留前后缀顺序。
 */
const NUMBER_FORMAT_MARKER = /\uE000(\d+)\uE001/g;

/** 按引号外的分号拆分多段格式（Excel 的「正;负;零;文本」），本引擎取第一段。 */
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
  /** 去掉引号字面量与 [颜色]/[条件] 段后的格式骨架（含字面量标记）。 */
  pattern: string;
  literals: string[];
  /** `[$¥-804]` 这类货币段里的符号。 */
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

/** 常用数字格式预设（Batch 4，前后端同规则；前端 utils.ts 有等价实现）。 */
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

/** 预设别名 → 格式串（Agent/旧前端可能直接传预设名）。 */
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
  let fraction = safe - dayPart;
  // Excel 把 1900 当成闰年（serial 60 = 虚构的 1900-02-29），这里做同样的映射：
  // serial < 61 时实际日期要往后挪一天。
  if (dayPart < 61) dayPart += 1;
  const base = new Date(Date.UTC(1899, 11, 30) + dayPart * 86_400_000);
  let totalSeconds = Math.round(fraction * 86_400);
  if (totalSeconds >= 86_400) totalSeconds = 86_400 - 1;
  return {
    year: base.getUTCFullYear(),
    month: base.getUTCMonth() + 1,
    day: base.getUTCDate(),
    hour: Math.floor(totalSeconds / 3_600),
    minute: Math.floor((totalSeconds % 3_600) / 60),
    second: totalSeconds % 60,
  };
}

/** 用「本地日历分量」构造 Excel 序列号（1900 日期系统）。 */
export function excelSerialFromParts(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number {
  const midnight = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(midnight)) return 0;
  const normalized = new Date(midnight);
  let days =
    (Date.UTC(normalized.getUTCFullYear(), normalized.getUTCMonth(), normalized.getUTCDate()) -
      Date.UTC(1899, 11, 30)) /
    86_400_000;
  if (days < 61) days -= 1;
  const time = (Number(hour) * 3_600 + Number(minute) * 60 + Number(second)) / 86_400;
  const serial = days + time;
  return serial < 0 ? 0 : serial;
}

export function dateToExcelSerial(date: Date): number {
  return excelSerialFromParts(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  );
}

const PAD2 = (value: number): string => String(value).padStart(2, "0");

/** 日期/时间格式输出：支持 yyyy、yy、mm、m、dd、d、hh、h、mm（分钟）、ss、s。 */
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
            ? PAD2(parts.minute)
            : String(parts.minute)
          : token.length >= 2
            ? PAD2(parts.month)
            : String(parts.month);
      } else if (char === "d") output += token.length >= 2 ? PAD2(parts.day) : String(parts.day);
      else if (char === "h") output += token.length >= 2 ? PAD2(parts.hour) : String(parts.hour);
      else if (char === "s") output += token.length >= 2 ? PAD2(parts.second) : String(parts.second);
      else output += token;
      index = end;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

/** 数字格式输出：服务端 / 导出 / 前端共用同一套规则（见文档）。 */
export function formatNumberValue(value: number, numberFormat?: string): string {
  if (!Number.isFinite(value)) return "#NUM!";
  const format = (numberFormat ?? "general").trim();
  if (!format || format.toLowerCase() === "general" || format.toLowerCase() === "text") {
    return formatGeneralNumber(value);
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
  if (!bare || bare === "@") return formatGeneralNumber(value);
  if (isDateLikeFormat(pattern)) return withLiterals(formatSerialDate(value, pattern));
  // 找到数字占位核心（跳过 \uE000n\uE001 字面量标记，标记里含数字不能当占位符）。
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
  if (coreStart < 0) return withLiterals(formatGeneralNumber(value));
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
  const isPercent = core.includes("%") || pattern.slice(0, coreStart).includes("%") || pattern.slice(coreEnd + 1).includes("%");
  const currency = /[¥￥$€£]/.exec(pattern)?.[0];
  const decimalsMatch = /\.([0#]+)/.exec(core);
  const decimals = decimalsMatch ? (decimalsMatch[1].match(/0/g)?.length ?? 0) : 0;
  const grouped = core.includes(",");
  const numeric = isPercent ? value * 100 : value;
  const body = formatFixed(numeric, decimals, grouped);
  // 保留格式串里的前后缀（货币符号、单位后缀、百分号等），字面量最后还原。
  let prefix = pattern.slice(0, coreStart);
  if (decoded.bracketCurrency && !pattern.includes(decoded.bracketCurrency)) prefix = `${decoded.bracketCurrency}${prefix}`;
  return withLiterals(`${prefix}${currency && !prefix.includes(currency) ? currency : ""}${body}${pattern.slice(coreEnd + 1)}`);
}

/** 单元格展示文本：错误显示错误码，日期/数字按 numberFormat 渲染。 */
export function formatDisplayValue(value: FormulaValue, numberFormat?: string): string {
  if (isFormulaError(value)) return value.code;
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "#NUM!";
    return formatNumberValue(value, numberFormat ?? "general");
  }
  return value;
}

/** API / 导出使用的 JSON 值：错误值转成 "＃..." 字符串。 */
export function toJsonValue(value: FormulaValue): number | string | boolean | null {
  if (isFormulaError(value)) return value.code;
  if (typeof value === "number" && !Number.isFinite(value)) return "#NUM!";
  return value;
}

export interface ComputedCellValue {
  value: number | string | boolean | null;
  display: string;
  error?: ErrorCode;
  /** Batch 5：由动态数组公式 spill 到本格的溢出值（只读，不落库）。 */
  spilled?: boolean;
  /** spill 锚点单元格 ref（如 "A1"）。 */
  spillHost?: string;
}

// -------------------------------------------------------------------- lexer

type TokenType = "num" | "str" | "err" | "word" | "quoted" | "cell" | "op" | "eof";

interface Token {
  type: TokenType;
  text: string;
  number?: number;
  row?: number;
  col?: number;
  errorCode?: ErrorCode;
}

const CELL_TOKEN = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})/;
const WORD_TOKEN = /^[\p{L}_$][\p{L}\p{N}_.$]*/u;
const NUMBER_TOKEN = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ERROR_TOKEN = /^#(DIV\/0!|VALUE!|REF!|NAME\?|N\/A|NUM!|NULL!|CIRC!|SPILL!)/;
const OPERATORS = ["<>", "<=", ">=", "+", "-", "*", "/", "^", "&", "=", "<", ">", "(", ")", ",", ":", "!", "%"];

class FormulaParseError extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      index += 1;
      continue;
    }
    if (char === '"') {
      let cursor = index + 1;
      let value = "";
      let closed = false;
      while (cursor < source.length) {
        if (source[cursor] === '"') {
          if (source[cursor + 1] === '"') {
            value += '"';
            cursor += 2;
            continue;
          }
          closed = true;
          cursor += 1;
          break;
        }
        value += source[cursor];
        cursor += 1;
      }
      if (!closed) throw new FormulaParseError("字符串缺少结束引号");
      tokens.push({ type: "str", text: value });
      index = cursor;
      continue;
    }
    if (char === "'") {
      let cursor = index + 1;
      let value = "";
      let closed = false;
      while (cursor < source.length) {
        if (source[cursor] === "'") {
          if (source[cursor + 1] === "'") {
            value += "'";
            cursor += 2;
            continue;
          }
          closed = true;
          cursor += 1;
          break;
        }
        value += source[cursor];
        cursor += 1;
      }
      if (!closed) throw new FormulaParseError("工作表名缺少结束引号");
      tokens.push({ type: "quoted", text: value });
      index = cursor;
      continue;
    }
    if (char === "#") {
      const match = ERROR_TOKEN.exec(source.slice(index));
      if (!match) throw new FormulaParseError(`无法识别的错误值：${source.slice(index, index + 8)}`);
      tokens.push({ type: "err", text: match[0], errorCode: match[0] as ErrorCode });
      index += match[0].length;
      continue;
    }
    const rest = source.slice(index);
    if (/[0-9.]/.test(char)) {
      const match = NUMBER_TOKEN.exec(rest);
      if (match) {
        tokens.push({ type: "num", text: match[0], number: Number(match[0]) });
        index += match[0].length;
        continue;
      }
    }
    const cellMatch = CELL_TOKEN.exec(rest);
    if (cellMatch) {
      const after = rest[cellMatch[0].length] ?? "";
      // A1( 这种形态按函数名处理（如 LOG10），避免把函数名误判成引用。
      if (after !== "(") {
        const col = colIndex(cellMatch[1]);
        const row = Number(cellMatch[2]) - 1;
        if (col >= 0) {
          tokens.push({ type: "cell", text: cellMatch[0], row, col });
          index += cellMatch[0].length;
          continue;
        }
      }
    }
    const wordMatch = WORD_TOKEN.exec(rest);
    if (wordMatch) {
      tokens.push({ type: "word", text: wordMatch[0] });
      index += wordMatch[0].length;
      continue;
    }
    const operator = OPERATORS.find((op) => rest.startsWith(op));
    if (operator) {
      tokens.push({ type: "op", text: operator });
      index += operator.length;
      continue;
    }
    throw new FormulaParseError(`无法识别的字符：${char}`);
  }
  tokens.push({ type: "eof", text: "" });
  return tokens;
}

// ------------------------------------------------------------------- parser

export type BinaryOperator = "+" | "-" | "*" | "/" | "^" | "&" | "=" | "<>" | "<" | "<=" | ">" | ">=";

export type AstNode =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "error"; code: ErrorCode }
  | { kind: "missing" }
  | { kind: "ref"; sheet?: string; row: number; col: number }
  | {
      kind: "range";
      sheet?: string;
      startRow: number;
      startCol: number;
      endRow: number;
      endCol: number;
      wholeColumn?: boolean;
    }
  | { kind: "name"; name: string }
  | { kind: "unary"; op: "+" | "-"; operand: AstNode }
  | { kind: "percent"; operand: AstNode }
  | { kind: "binary"; op: BinaryOperator; left: AstNode; right: AstNode }
  | { kind: "call"; name: string; args: AstNode[] };

const COMPARISON_OPS = new Set(["=", "<>", "<", "<=", ">", ">="]);
const MAX_PARSE_DEPTH = 80;

class Parser {
  private index = 0;
  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.index] ?? { type: "eof", text: "" };
  }

  private next(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private matchOp(text: string): boolean {
    const token = this.peek();
    if (token.type === "op" && token.text === text) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private expectOp(text: string): void {
    if (!this.matchOp(text)) throw new FormulaParseError(`缺少 ${text}`);
  }

  private expectEof(): void {
    if (this.peek().type !== "eof") throw new FormulaParseError(`多余的输入：${this.peek().text}`);
  }

  parse(): AstNode {
    const node = this.parseComparison();
    this.expectEof();
    return node;
  }

  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_PARSE_DEPTH) throw new FormulaParseError("公式嵌套过深");
  }

  private exit(): void {
    this.depth -= 1;
  }

  private parseComparison(): AstNode {
    this.enter();
    try {
      let left = this.parseConcat();
      while (this.peek().type === "op" && COMPARISON_OPS.has(this.peek().text)) {
        const op = this.next().text as BinaryOperator;
        const right = this.parseConcat();
        left = { kind: "binary", op, left, right };
      }
      return left;
    } finally {
      this.exit();
    }
  }

  private parseConcat(): AstNode {
    let left = this.parseAdditive();
    while (this.matchOp("&")) {
      left = { kind: "binary", op: "&", left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    for (;;) {
      if (this.matchOp("+")) left = { kind: "binary", op: "+", left, right: this.parseMultiplicative() };
      else if (this.matchOp("-")) left = { kind: "binary", op: "-", left, right: this.parseMultiplicative() };
      else return left;
    }
  }

  private parseMultiplicative(): AstNode {
    let left = this.parsePower();
    for (;;) {
      if (this.matchOp("*")) left = { kind: "binary", op: "*", left, right: this.parsePower() };
      else if (this.matchOp("/")) left = { kind: "binary", op: "/", left, right: this.parsePower() };
      else return left;
    }
  }

  private parsePower(): AstNode {
    let left = this.parseUnary();
    // Excel 的 ^ 左结合：2^3^2 = (2^3)^2 = 64
    while (this.matchOp("^")) {
      left = { kind: "binary", op: "^", left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): AstNode {
    if (this.matchOp("-")) return { kind: "unary", op: "-", operand: this.parseUnary() };
    if (this.matchOp("+")) return { kind: "unary", op: "+", operand: this.parseUnary() };
    return this.parsePostfix();
  }

  private parsePostfix(): AstNode {
    let node = this.parsePrimary();
    while (this.matchOp("%")) node = { kind: "percent", operand: node };
    return node;
  }

  private parseRefTail(sheet: string | undefined): AstNode {
    const token = this.peek();
    if (token.type === "cell") {
      this.next();
      const start = { row: token.row ?? 0, col: token.col ?? 0 };
      if (this.matchOp(":")) {
        const endToken = this.next();
        if (endToken.type !== "cell") throw new FormulaParseError("区域缺少结束单元格");
        const end = { row: endToken.row ?? 0, col: endToken.col ?? 0 };
        return {
          kind: "range",
          ...(sheet ? { sheet } : {}),
          startRow: Math.min(start.row, end.row),
          endRow: Math.max(start.row, end.row),
          startCol: Math.min(start.col, end.col),
          endCol: Math.max(start.col, end.col),
        };
      }
      return { kind: "ref", ...(sheet ? { sheet } : {}), row: start.row, col: start.col };
    }
    if (token.type === "word") {
      const column = parseColumnToken(token.text);
      if (column !== undefined) {
        this.next();
        if (!this.matchOp(":")) throw new FormulaParseError("整列引用缺少 :");
        const endToken = this.next();
        if (endToken.type !== "word") throw new FormulaParseError("整列引用缺少结束列");
        const endColumn = parseColumnToken(endToken.text);
        if (endColumn === undefined) throw new FormulaParseError(`无效的列引用：${endToken.text}`);
        return {
          kind: "range",
          ...(sheet ? { sheet } : {}),
          wholeColumn: true,
          startRow: 0,
          endRow: MAX_ROW_COUNT - 1,
          startCol: Math.min(column, endColumn),
          endCol: Math.max(column, endColumn),
        };
      }
    }
    throw new FormulaParseError("工作表名后缺少单元格引用");
  }

  private parseCall(name: string): AstNode {
    this.expectOp("(");
    const args: AstNode[] = [];
    if (this.matchOp(")")) return { kind: "call", name, args };
    for (;;) {
      const token = this.peek();
      if (token.type === "op" && (token.text === "," || token.text === ")")) {
        args.push({ kind: "missing" });
      } else {
        args.push(this.parseComparison());
      }
      if (this.matchOp(",")) continue;
      this.expectOp(")");
      break;
    }
    return { kind: "call", name, args };
  }

  private parsePrimary(): AstNode {
    const token = this.next();
    switch (token.type) {
      case "num":
        return { kind: "number", value: token.number ?? 0 };
      case "str":
        return { kind: "string", value: token.text };
      case "err":
        return { kind: "error", code: token.errorCode ?? "#VALUE!" };
      case "cell":
        // 该 token 已被消费，parseRefTail 期望自己读取 cell token，回退一格。
        this.index -= 1;
        return this.parseRefTail(undefined);
      case "quoted": {
        this.expectOp("!");
        return this.parseRefTail(token.text);
      }
      case "word": {
        const upper = token.text.toUpperCase();
        if (this.peek().type === "op" && this.peek().text === "!") {
          this.next();
          return this.parseRefTail(token.text);
        }
        if (this.matchOp("(")) {
          // 已消费 "("，其余参数在 parseCall 的循环里继续
          this.index -= 1;
          return this.parseCall(upper);
        }
        if (upper === "TRUE") return { kind: "boolean", value: true };
        if (upper === "FALSE") return { kind: "boolean", value: false };
        const column = parseColumnToken(token.text);
        if (column !== undefined && this.peek().type === "op" && this.peek().text === ":") {
          this.next();
          const endToken = this.next();
          if (endToken.type !== "word") throw new FormulaParseError("整列引用缺少结束列");
          const endColumn = parseColumnToken(endToken.text);
          if (endColumn === undefined) throw new FormulaParseError(`无效的列引用：${endToken.text}`);
          return {
            kind: "range",
            wholeColumn: true,
            startRow: 0,
            endRow: MAX_ROW_COUNT - 1,
            startCol: Math.min(column, endColumn),
            endCol: Math.max(column, endColumn),
          };
        }
        return { kind: "name", name: token.text };
      }
      case "op": {
        if (token.text === "(") {
          const inner = this.parseComparison();
          this.expectOp(")");
          return inner;
        }
        throw new FormulaParseError(`意外的符号：${token.text}`);
      }
      default:
        throw new FormulaParseError("公式不完整");
    }
  }
}

function parseColumnToken(text: string): number | undefined {
  const match = /^\$?([A-Za-z]{1,3})\$?$/.exec(text);
  if (!match) return undefined;
  const column = colIndex(match[1]);
  if (column < 0 || column >= MAX_COL_COUNT) return undefined;
  return column;
}

const astCache = new Map<string, { ok: true; ast: AstNode } | { ok: false; error: ErrorCode }>();

/** 解析公式文本（不含前导 "="）；失败返回 #VALUE!。 */
export function parseFormula(source: string): { ok: true; ast: AstNode } | { ok: false; error: FormulaErrorValue } {
  const text = source.startsWith("=") ? source.slice(1) : source;
  if (!text.trim()) return { ok: false, error: ERR.value };
  const cached = astCache.get(text);
  if (cached) return cached.ok ? cached : { ok: false, error: errorValue(cached.error) };
  try {
    const tokens = tokenize(text);
    const ast = new Parser(tokens).parse();
    if (astCache.size > 4_000) astCache.clear();
    astCache.set(text, { ok: true, ast });
    return { ok: true, ast };
  } catch (error) {
    const code: ErrorCode = error instanceof FormulaParseError ? "#VALUE!" : "#VALUE!";
    if (astCache.size > 4_000) astCache.clear();
    astCache.set(text, { ok: false, error: code });
    return { ok: false, error: errorValue(code) };
  }
}

/** 公式语法诊断（校验面板用）：成功返回 undefined，失败返回中文原因（不缓存，仅诊断时调用）。 */
export function formulaSyntaxError(source: string): string | undefined {
  const text = source.startsWith("=") ? source.slice(1) : source;
  if (!text.trim()) return "公式为空";
  try {
    new Parser(tokenize(text)).parse();
    return undefined;
  } catch (error) {
    return error instanceof Error && error.message ? error.message : "公式语法错误";
  }
}

// ------------------------------------------------------------------ helpers

interface RefArg {
  kind: "ref";
  sheetId: string;
  row: number;
  col: number;
}

interface RangeArg {
  kind: "range";
  sheetId: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

/** 函数返回的矩阵值（Batch 5 动态数组）。 */
type MatrixArg = FormulaMatrix;

type EvalArg = FormulaValue | RefArg | RangeArg | MatrixArg;

interface CallContext {
  sheetId: string;
  row: number;
  col: number;
}

function isRefArg(value: EvalArg): value is RefArg {
  return typeof value === "object" && value !== null && (value as RefArg).kind === "ref";
}

function isRangeArg(value: EvalArg): value is RangeArg {
  return typeof value === "object" && value !== null && (value as RangeArg).kind === "range";
}

function isMatrixArg(value: unknown): value is MatrixArg {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as MatrixArg).kind === "matrix" &&
    Array.isArray((value as MatrixArg).rows)
  );
}

function matrixValue(rows: FormulaValue[][]): MatrixArg {
  return { kind: "matrix", rows };
}

/** 把求值结果统一成矩阵（区域/矩阵/标量；标量是 1×1）。 */
function matrixFromArg(evaluator: FormulaEvaluator, arg: EvalArg): FormulaValue[][] | FormulaErrorValue {
  if (isFormulaError(arg)) return arg;
  if (isMatrixArg(arg)) return arg.rows;
  if (isRefArg(arg)) return [[evaluator.cellValue(arg.sheetId, arg.row, arg.col)]];
  if (isRangeArg(arg)) {
    const rows: FormulaValue[][] = [];
    for (let row = arg.startRow; row <= arg.endRow; row += 1) {
      const line: FormulaValue[] = [];
      for (let col = arg.startCol; col <= arg.endCol; col += 1) {
        line.push(evaluator.cellValue(arg.sheetId, row, col));
      }
      rows.push(line);
    }
    return rows;
  }
  return [[arg]];
}

function scalarOf(evaluator: FormulaEvaluator, arg: EvalArg): FormulaValue {
  if (isFormulaError(arg)) return arg;
  if (isRefArg(arg)) return evaluator.cellValue(arg.sheetId, arg.row, arg.col);
  if (isMatrixArg(arg)) return arg.rows[0]?.[0] ?? null;
  if (isRangeArg(arg)) {
    if (arg.startRow === arg.endRow && arg.startCol === arg.endCol) {
      return evaluator.cellValue(arg.sheetId, arg.startRow, arg.startCol);
    }
    return ERR.value;
  }
  return arg;
}

/** 把标量值 coercion 成数字（Excel 算术语义：文本数字、"12%" 可参与运算）。 */
export function coerceNumberValue(value: FormulaValue): number | FormulaErrorValue {
  if (isFormulaError(value)) return value;
  if (value === null) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  const text = value.trim();
  if (!text) return 0;
  if (/^-?[\d,]+(\.\d+)?%?$/.test(text)) {
    const isPercent = text.endsWith("%");
    const numeric = Number(text.replace(/,/g, "").replace(/%$/, ""));
    if (Number.isFinite(numeric)) return isPercent ? numeric / 100 : numeric;
  }
  return ERR.value;
}

function toNumberValue(evaluator: FormulaEvaluator, arg: EvalArg): number | FormulaErrorValue {
  return coerceNumberValue(scalarOf(evaluator, arg));
}

function toTextValue(evaluator: FormulaEvaluator, arg: EvalArg): string | FormulaErrorValue {
  const value = scalarOf(evaluator, arg);
  if (isFormulaError(value)) return value;
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return formatGeneralNumber(value);
  return value;
}

function truthiness(value: FormulaValue): boolean | FormulaErrorValue {
  if (isFormulaError(value)) return value;
  if (value === null) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (value === "") return false;
  if (value.toUpperCase() === "TRUE") return true;
  if (value.toUpperCase() === "FALSE") return false;
  return ERR.value;
}

/** 比较用的类型等级：数字 < 文本 < 布尔（Excel 的跨类型排序）。 */
function typeRank(value: FormulaValue): number {
  if (typeof value === "number" || value === null) return 0;
  if (typeof value === "string") return 1;
  return 2;
}

function normalizeComparable(value: FormulaValue, other: FormulaValue): FormulaValue {
  if (value === null) {
    if (typeof other === "string") return "";
    if (typeof other === "boolean") return false;
    return 0;
  }
  return value;
}

/** 三向比较：用于 = <> < <= > >=、MATCH、SORT。 */
export function compareValues(left: FormulaValue, right: FormulaValue): number {
  const a = normalizeComparable(left, right);
  const b = normalizeComparable(right, left);
  const rankA = typeRank(a);
  const rankB = typeRank(b);
  if (rankA !== rankB) return rankA - rankB;
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1;
  if (typeof a === "string" && typeof b === "string") {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    return al === bl ? 0 : al < bl ? -1 : 1;
  }
  return 0;
}

/** Excel 宽松相等：空白 = 0 = FALSE = ""。 */
function valuesEqual(left: FormulaValue, right: FormulaValue): boolean {
  if (left === null || right === null) {
    const other = left === null ? right : left;
    if (other === null) return true;
    if (typeof other === "number") return other === 0;
    if (typeof other === "boolean") return other === false;
    if (typeof other === "string") return other === "";
    return false;
  }
  if (typeof left === "number" && typeof right === "boolean") return left === (right ? 1 : 0);
  if (typeof left === "boolean" && typeof right === "number") return (left ? 1 : 0) === right;
  if (typeof left !== typeof right) return false;
  if (typeof left === "string" && typeof right === "string") return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

function wildcardToRegExp(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "~" && index + 1 < pattern.length) {
      source += pattern[index + 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      index += 1;
    } else if (char === "*") {
      source += ".*";
    } else if (char === "?") {
      source += ".";
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, "i");
}

const NUMERIC_CRITERIA = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?%?$/;

/** 条件格式匹配（COUNTIF/SUMIF 系列）：支持比较运算符与 * ? 通配符。 */
export function matchesCriteria(value: FormulaValue, criteria: FormulaValue): boolean {
  if (isFormulaError(criteria)) return false;
  if (isFormulaError(value)) return false;
  if (typeof criteria === "number") {
    if (value === null) return criteria === 0;
    if (typeof value === "number") return value === criteria;
    if (typeof value === "boolean") return (value ? 1 : 0) === criteria;
    if (typeof value === "string") return NUMERIC_CRITERIA.test(value) && Number(value.replace(/%$/, "")) === criteria;
    return false;
  }
  if (typeof criteria === "boolean") {
    const coerced = truthiness(value);
    return !isFormulaError(coerced) && coerced === criteria;
  }
  const text = isFormulaError(criteria) ? "" : String(criteria);
  const operatorMatch = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(text);
  const operator = operatorMatch?.[1] ?? "";
  const operandText = (operatorMatch?.[2] ?? "").trim();
  if (!operator && !operandText) return value === null || value === "";
  const isNumericOperand = NUMERIC_CRITERIA.test(operandText);
  const numericOperand = isNumericOperand
    ? Number(operandText.replace(/%$/, "")) / (operandText.endsWith("%") ? 100 : 1)
    : Number.NaN;
  const valueNumeric =
    typeof value === "number"
      ? value
      : typeof value === "boolean"
        ? value
          ? 1
          : 0
        : typeof value === "string" && NUMERIC_CRITERIA.test(value)
          ? Number(value.replace(/%$/, ""))
          : Number.NaN;

  if (value === null && isNumericOperand) {
    return operator === "=" || operator === "" ? numericOperand === 0 : compareNumeric(0, numericOperand, operator);
  }
  if (!isNumericOperand) {
    const candidate = value === null ? "" : typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);
    const pattern = wildcardToRegExp(operandText);
    if (operator === "<" || operator === "<=" || operator === ">" || operator === ">=") {
      const order = compareValues(candidate === "" ? null : candidate, operandText);
      return operator === "<" ? order < 0 : operator === "<=" ? order <= 0 : operator === ">" ? order > 0 : order >= 0;
    }
    if (operator === "<>") return !pattern.test(candidate);
    return pattern.test(candidate);
  }
  if (Number.isNaN(valueNumeric)) return operator === "<>";
  return compareNumeric(valueNumeric, numericOperand, operator);
}

function compareNumeric(left: number, right: number, operator: string): boolean {
  switch (operator) {
    case "=":
    case "":
      return left === right;
    case "<>":
      return left !== right;
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    case ">=":
      return left >= right;
    default:
      return false;
  }
}

// ---------------------------------------------------------------- evaluator

export interface EvaluateOptions {
  /** 最多缓存多少个单元格值，防止超宽区域把内存打爆。 */
  maxCachedCells?: number;
}

const DEFAULT_MAX_CACHE = 300_000;
/** Batch 5：单表最多 spill 的单元格数（防止超大的动态数组拖慢读取）。 */
export const MAX_SPILL_CELLS = 10_000;
/** 动态数组函数的矩阵列数上限（SORT/FILTER/裸区域）。 */
export const MAX_ARRAY_COLUMNS = 20;
/** 一次矩阵运算（元素级运算/SEQUENCE）允许的最大单元格数。 */
export const MAX_ARRAY_CELLS = 100_000;

/** spill 到某个单元格的溢出值（不落库，随重算变化）。 */
export interface SpillCellInfo {
  ref: string;
  row: number;
  col: number;
  /** 锚点单元格 ref（如 "A1"）。 */
  host: string;
  value: FormulaValue;
  /** 溢出值继承锚点单元格的数字格式（Excel 语义）。 */
  numberFormat?: string;
}

/** 动态数组公式的锚点信息；error 存在时锚点显示 #SPILL! 且不溢出。 */
export interface SpillAnchorInfo {
  ref: string;
  row: number;
  col: number;
  rows: number;
  cols: number;
  error?: ErrorCode;
}

/** 一张工作表的 spill 索引（只读计算结果，不进入持久化 JSON）。 */
export interface SpillIndex {
  cells: Map<string, SpillCellInfo>;
  anchors: Map<string, SpillAnchorInfo>;
  maxRow: number;
  maxCol: number;
}

function emptySpillIndex(): SpillIndex {
  return { cells: new Map(), anchors: new Map(), maxRow: -1, maxCol: -1 };
}

/** 把矩阵补齐成矩形（短行补 null），避免 spill 布局越界。 */
function normalizeMatrix(rows: FormulaValue[][]): FormulaValue[][] {
  const width = rows.reduce((max, line) => Math.max(max, line.length), 0);
  if (!width) return [];
  return rows.map((line) => (line.length === width ? line : [...line, ...Array.from({ length: width - line.length }, () => null)]));
}

/** 两轮 spill 布局是否一致（锚点、溢出单元格数量或尺寸变化都要再算一轮）。 */
function spillLayoutChanged(previous: Map<string, SpillIndex> | null, next: Map<string, SpillIndex>): boolean {
  if (!previous) {
    for (const index of next.values()) if (index.cells.size || index.anchors.size) return true;
    return false;
  }
  const keys = new Set([...previous.keys(), ...next.keys()]);
  for (const key of keys) {
    const before = previous.get(key);
    const after = next.get(key);
    if (!before || !after) return true;
    if (before.cells.size !== after.cells.size) return true;
    if (before.anchors.size !== after.anchors.size) return true;
    for (const [ref, anchor] of after.anchors) {
      const old = before.anchors.get(ref);
      if (!old || old.rows !== anchor.rows || old.cols !== anchor.cols || old.error !== anchor.error) return true;
    }
  }
  return false;
}

/** 动态数组函数（顶层调用时结果会 spill 到相邻单元格）。 */
export const DYNAMIC_ARRAY_FUNCTIONS: readonly string[] = ["UNIQUE", "SORT", "FILTER", "SEQUENCE"];

/**
 * 公式是否可能返回矩阵（用于按需构建 spill 索引，避免普通表格无谓求值）：
 *   - 顶层是裸区域引用（`=A1:B3`）；
 *   - 顶层是动态数组函数调用（UNIQUE / SORT / FILTER / SEQUENCE）；
 *   - 顶层的 IF / IFERROR / IFNA / CHOOSE 也可能透传动态数组（best-effort）。
 */
function isArrayFormulaInput(input: unknown): boolean {
  if (typeof input !== "string" || !input.startsWith("=")) return false;
  const parsed = parseFormula(input);
  if (!parsed.ok) return false;
  const ast = parsed.ast;
  if (ast.kind === "range") return true;
  if (ast.kind !== "call") return false;
  if (DYNAMIC_ARRAY_FUNCTIONS.includes(ast.name)) return true;
  return ["IF", "IFERROR", "IFNA", "CHOOSE", "INDEX"].includes(ast.name) && ast.args.some((arg) => arg.kind === "call" || arg.kind === "range");
}

export class FormulaEvaluator {
  private readonly workbook: WorkbookContent;
  private readonly sheetsById = new Map<string, SheetTab>();
  private readonly sheetsByName = new Map<string, SheetTab>();
  /** 标量/矩阵结果缓存（公式单元格的值；矩阵用于 spill 锚点）。 */
  private readonly resultCache = new Map<string, FormulaResult>();
  private readonly visiting = new Set<string>();
  private readonly maxCachedCells: number;
  /** 每张工作表的 spill 索引（懒构建，Batch 5）。 */
  private readonly spillIndexes = new Map<string, SpillIndex>();
  private spillReady = false;
  private buildingSpill = false;
  private overlay: Map<string, SpillIndex> | null = null;

  constructor(workbook: WorkbookContent, options: EvaluateOptions = {}) {
    this.workbook = workbook;
    this.maxCachedCells = options.maxCachedCells ?? DEFAULT_MAX_CACHE;
    for (const sheet of workbook.sheets) {
      this.sheetsById.set(sheet.id, sheet);
      this.sheetsByName.set(sheet.name.toLowerCase(), sheet);
    }
  }

  private sheetByRef(sheet: string | undefined, fallback: string): SheetTab | undefined {
    if (!sheet) return this.sheetsById.get(fallback);
    const byId = this.sheetsById.get(sheet);
    if (byId) return byId;
    return this.sheetsByName.get(sheet.toLowerCase());
  }

  /** 读取单元格计算值（矩阵取左上角；spill 单元格返回溢出值）。 */
  cellValue(sheetId: string, row: number, col: number): FormulaValue {
    const result = this.cellResult(sheetId, row, col);
    if (isMatrixArg(result)) return result.rows[0]?.[0] ?? null;
    return result;
  }

  private cellResult(sheetId: string, row: number, col: number): FormulaResult {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return ERR.ref;
    if (row >= MAX_ROW_COUNT || col >= MAX_COL_COUNT) return ERR.ref;
    const sheet = this.sheetsById.get(sheetId);
    if (!sheet) return ERR.ref;
    const key = `${sheetId}\u0000${row}\u0000${col}`;
    const cached = this.resultCache.get(key);
    if (cached !== undefined) return cached;
    // spill 索引必须先于任何公式求值建好，否则锚点的 #SPILL! 状态与下游对溢出
    // 单元格的引用会读到旧的标量结果（构建过程本身不会递归进来）。
    if (!this.buildingSpill && !this.spillReady) this.ensureSpillReady();
    if (this.visiting.has(key)) return ERR.circ;
    // 依赖链过深（>1200 层）时返回 #NUM!，避免把 Node 调用栈打爆。
    if (this.visiting.size >= 1_200) return ERR.num;

    const ref = cellKey(row, col);
    const cell: Cell | undefined = sheet.cells[ref];
    const input = cell?.input;
    if (input === undefined || input === null || input === "") {
      // 没有持久化内容：可能是其它动态数组公式 spill 过来的溢出单元格。
      if (!this.buildingSpill) {
        const anchor = this.getSpillIndex(sheetId).anchors.get(ref);
        if (anchor?.error) {
          this.remember(key, errorValue(anchor.error));
          return errorValue(anchor.error);
        }
      }
      const spilled = this.spillCellAt(sheetId, row, col);
      if (spilled) {
        if (!this.buildingSpill) this.remember(key, spilled);
        return spilled;
      }
      return null;
    }
    if (typeof input !== "string" || !input.startsWith("=")) {
      this.remember(key, input);
      return input;
    }

    this.visiting.add(key);
    let value: FormulaResult;
    try {
      value = this.evaluateSourceResult(input, { sheetId, row, col });
    } finally {
      this.visiting.delete(key);
    }
    // spill 冲突（目标单元格被占用/多个数组重叠/超出表范围）时锚点显示 #SPILL!。
    if (!this.buildingSpill) {
      const anchor = this.spillIndexes.get(sheetId)?.anchors.get(ref);
      if (anchor?.error) value = errorValue(anchor.error);
    }
    this.remember(key, value);
    return value;
  }

  /** 当前 spill 结果里某个溢出单元格的值（构建中读上一轮 overlay）。 */
  private spillCellAt(sheetId: string, row: number, col: number): FormulaValue | null {
    const index = this.buildingSpill
      ? this.overlay?.get(sheetId)
      : this.spillIndexes.get(sheetId) ?? (this.spillReady ? undefined : this.getSpillIndex(sheetId));
    if (!index) return null;
    const entry = index.cells.get(cellKey(row, col));
    return entry ? entry.value : null;
  }

  /** 取某工作表的 spill 索引；首次访问时懒构建（两轮求值让跨 spill 引用收敛）。 */
  getSpillIndex(sheetId: string): SpillIndex {
    const existing = this.spillIndexes.get(sheetId);
    if (existing) return existing;
    if (this.buildingSpill) return this.overlay?.get(sheetId) ?? emptySpillIndex();
    this.ensureSpillReady();
    return this.spillIndexes.get(sheetId) ?? emptySpillIndex();
  }

  /** 是否至少有一张表存在 spill（导出/读取用来决定是否扩大范围）。 */
  hasSpill(): boolean {
    this.ensureSpillReady();
    for (const index of this.spillIndexes.values()) {
      if (index.cells.size) return true;
    }
    return false;
  }

  private ensureSpillReady(): void {
    if (this.spillReady) return;
    this.spillReady = true;
    let overlay: Map<string, SpillIndex> | null = null;
    for (let pass = 0; pass < 3; pass += 1) {
      this.buildingSpill = true;
      this.overlay = overlay;
      this.resultCache.clear();
      const next = this.computeSpillLayout();
      this.buildingSpill = false;
      this.overlay = null;
      const changed = spillLayoutChanged(overlay, next);
      this.spillIndexes.clear();
      for (const [sheetId, index] of next) this.spillIndexes.set(sheetId, index);
      if (!changed) break;
      overlay = next;
    }
    this.resultCache.clear();
  }

  private computeSpillLayout(): Map<string, SpillIndex> {
    const indexes = new Map<string, SpillIndex>();
    for (const sheet of this.workbook.sheets) {
      const index = emptySpillIndex();
      indexes.set(sheet.id, index);
      const candidates: Array<{ ref: string; row: number; col: number }> = [];
      for (const [ref, cell] of Object.entries(sheet.cells)) {
        if (!isArrayFormulaInput(cell?.input)) continue;
        const parsed = parseCellRef(ref);
        if (parsed) candidates.push({ ref, row: parsed.row, col: parsed.col });
      }
      if (!candidates.length) continue;
      const anchors = new Map<string, { rows: FormulaValue[][]; numberFormat?: string; row: number; col: number }>();
      for (const candidate of candidates) {
        const result = this.cellResult(sheet.id, candidate.row, candidate.col);
        if (!isMatrixArg(result)) continue;
        anchors.set(candidate.ref, {
          rows: normalizeMatrix(result.rows),
          ...(sheet.cells[candidate.ref]?.style?.numberFormat
            ? { numberFormat: sheet.cells[candidate.ref]!.style!.numberFormat }
            : {}),
          row: candidate.row,
          col: candidate.col,
        });
      }
      if (!anchors.size) continue;
      const mergeCovered = new Set<string>();
      for (const merge of sheet.merges ?? []) {
        const parsed = parseSheetRange(merge, { allowWholeColumn: false, allowWholeRow: false });
        if (!parsed.ok) continue;
        for (let row = parsed.range.startRow; row <= parsed.range.endRow; row += 1) {
          for (let col = parsed.range.startCol; col <= parsed.range.endCol; col += 1) {
            if (row === parsed.range.startRow && col === parsed.range.startCol) continue;
            mergeCovered.add(cellKey(row, col));
          }
        }
      }
      const blocked = new Set<string>();
      /** 目标单元格 → 声明它的锚点（用于检出多个数组重叠）。 */
      const claims = new Map<string, string[]>();
      for (const [anchorRef, anchor] of anchors) {
        const rows = anchor.rows.length;
        const cols = anchor.rows[0]?.length ?? 0;
        if (rows <= 0 || cols <= 0) {
          blocked.add(anchorRef);
          continue;
        }
        for (let rowOffset = 0; rowOffset < rows; rowOffset += 1) {
          for (let colOffset = 0; colOffset < cols; colOffset += 1) {
            if (rowOffset === 0 && colOffset === 0) continue;
            const row = anchor.row + rowOffset;
            const col = anchor.col + colOffset;
            if (row >= sheet.rowCount || col >= sheet.colCount) {
              blocked.add(anchorRef);
              continue;
            }
            const ref = cellKey(row, col);
            const target = sheet.cells[ref];
            if (target && target.input !== undefined && target.input !== null && target.input !== "") {
              blocked.add(anchorRef);
            }
            if (mergeCovered.has(ref)) blocked.add(anchorRef);
            const claimants = claims.get(ref);
            if (claimants) claimants.push(anchorRef);
            else claims.set(ref, [anchorRef]);
          }
        }
      }
      for (const claimants of claims.values()) {
        if (claimants.length > 1) for (const anchorRef of claimants) blocked.add(anchorRef);
      }
      let spillCount = 0;
      for (const [anchorRef, anchor] of anchors) {
        const rows = anchor.rows.length;
        const cols = anchor.rows[0]?.length ?? 0;
        const error = blocked.has(anchorRef) || spillCount + rows * cols > MAX_SPILL_CELLS ? "#SPILL!" : undefined;
        index.anchors.set(anchorRef, {
          ref: anchorRef,
          row: anchor.row,
          col: anchor.col,
          rows,
          cols,
          ...(error ? { error } : {}),
        });
        if (error) continue;
        for (let rowOffset = 0; rowOffset < rows; rowOffset += 1) {
          for (let colOffset = 0; colOffset < cols; colOffset += 1) {
            if (rowOffset === 0 && colOffset === 0) continue;
            const row = anchor.row + rowOffset;
            const col = anchor.col + colOffset;
            const ref = cellKey(row, col);
            index.cells.set(ref, {
              ref,
              row,
              col,
              host: anchorRef,
              value: anchor.rows[rowOffset]?.[colOffset] ?? null,
              ...(anchor.numberFormat ? { numberFormat: anchor.numberFormat } : {}),
            });
            index.maxRow = Math.max(index.maxRow, row);
            index.maxCol = Math.max(index.maxCol, col);
          }
        }
        index.maxRow = Math.max(index.maxRow, anchor.row + rows - 1);
        index.maxCol = Math.max(index.maxCol, anchor.col + cols - 1);
        spillCount += rows * cols;
      }
    }
    return indexes;
  }

  private remember(key: string, value: FormulaResult): void {
    if (this.resultCache.size >= this.maxCachedCells) this.resultCache.clear();
    this.resultCache.set(key, value);
  }

  /** 直接求值一段公式文本（以 "=" 开头或裸表达式均可；矩阵取左上角）。 */
  evaluateSource(source: string, context: CallContext): FormulaValue {
    const result = this.evaluateSourceResult(source, context);
    if (isMatrixArg(result)) return result.rows[0]?.[0] ?? null;
    return result;
  }

  /** 求值一段公式文本并保留矩阵结果（动态数组/spill 用）。 */
  evaluateSourceResult(source: string, context: CallContext): FormulaResult {
    const parsed = parseFormula(source);
    if (!parsed.ok) return parsed.error;
    const result = this.evalNode(parsed.ast, context);
    return this.materializeTop(result);
  }

  /** 顶层结果：区域引用物化成矩阵；引用取单元格值；矩阵/标量原样。 */
  private materializeTop(arg: EvalArg): FormulaResult {
    if (isRangeArg(arg)) {
      const matrix = matrixFromArg(this, arg);
      return isFormulaError(matrix) ? matrix : matrixValue(matrix);
    }
    if (isRefArg(arg)) return this.cellValue(arg.sheetId, arg.row, arg.col);
    return arg;
  }

  private resolveSheetName(name: string | undefined, fallback: string): SheetTab | FormulaErrorValue {
    const sheet = this.sheetByRef(name, fallback);
    return sheet ?? ERR.ref;
  }

  /** 把 AST 求成「值」或「引用/区域」，供函数按需消费。 */
  evalNode(node: AstNode, context: CallContext): EvalArg {
    switch (node.kind) {
      case "number":
        return node.value;
      case "string":
        return node.value;
      case "boolean":
        return node.value;
      case "error":
        return errorValue(node.code);
      case "missing":
        return null;
      case "name": {
        const defined = this.workbook.definedNames?.[node.name] ?? this.findDefinedName(node.name);
        if (!defined) return ERR.name;
        const parsed = parseSheetRange(defined, {
          rowCount: this.sheetByRef(undefined, context.sheetId)?.rowCount,
          colCount: this.sheetByRef(undefined, context.sheetId)?.colCount,
          sheetNames: this.workbook.sheets.map((sheet) => sheet.name),
          defaultSheet: this.sheetsById.get(context.sheetId)?.name,
        });
        if (!parsed.ok) return ERR.ref;
        return this.rangeArg(parsed.range, context.sheetId);
      }
      case "ref": {
        const sheet = this.resolveSheetName(node.sheet, context.sheetId);
        if (isFormulaError(sheet)) return sheet;
        if (node.row < 0 || node.col < 0 || node.row >= MAX_ROW_COUNT || node.col >= MAX_COL_COUNT) return ERR.ref;
        return { kind: "ref", sheetId: sheet.id, row: node.row, col: node.col };
      }
      case "range": {
        const sheet = this.resolveSheetName(node.sheet, context.sheetId);
        if (isFormulaError(sheet)) return sheet;
        const range: CellRange = {
          startRow: node.startRow,
          startCol: node.startCol,
          endRow: node.wholeColumn ? Math.max(0, Math.min(sheet.rowCount, MAX_ROW_COUNT) - 1) : node.endRow,
          endCol: node.endCol,
        };
        if (range.endRow >= MAX_ROW_COUNT || range.endCol >= MAX_COL_COUNT) return ERR.ref;
        if (range.endRow < range.startRow || range.endCol < range.startCol) return ERR.ref;
        return {
          kind: "range",
          sheetId: sheet.id,
          startRow: range.startRow,
          startCol: range.startCol,
          endRow: range.endRow,
          endCol: range.endCol,
        };
      }
      case "unary": {
        const value = toNumberValue(this, this.evalNode(node.operand, context));
        if (isFormulaError(value)) return value;
        return node.op === "-" ? -value : value;
      }
      case "percent": {
        const value = toNumberValue(this, this.evalNode(node.operand, context));
        if (isFormulaError(value)) return value;
        return value / 100;
      }
      case "binary":
        return this.evalBinary(node, context);
      case "call":
        return this.evalCall(node, context);
      default:
        return ERR.value;
    }
  }

  private findDefinedName(name: string): string | undefined {
    const defined = this.workbook.definedNames;
    if (!defined) return undefined;
    const key = Object.keys(defined).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? defined[key] : undefined;
  }

  private rangeArg(range: CellRange, fallbackSheet: string): RangeArg | FormulaErrorValue {
    const sheet = this.sheetByRef(range.sheet, fallbackSheet);
    if (!sheet) return ERR.ref;
    return {
      kind: "range",
      sheetId: sheet.id,
      startRow: range.startRow,
      startCol: range.startCol,
      endRow: range.endRow,
      endCol: range.endCol,
    };
  }

  private evalBinary(
    node: { op: BinaryOperator; left: AstNode; right: AstNode },
    context: CallContext,
  ): FormulaResult {
    const leftRaw = this.evalNode(node.left, context);
    const rightRaw = this.evalNode(node.right, context);
    // Batch 5：区域/矩阵参与运算时按元素展开（支持 FILTER(range, 区域比较) 等动态数组写法）。
    if (isRangeArg(leftRaw) || isRangeArg(rightRaw) || isMatrixArg(leftRaw) || isMatrixArg(rightRaw)) {
      return this.evalElementwise(node.op, leftRaw, rightRaw);
    }
    if (node.op === "&") {
      const left = toTextValue(this, leftRaw);
      if (isFormulaError(left)) return left;
      const right = toTextValue(this, rightRaw);
      if (isFormulaError(right)) return right;
      return `${left}${right}`;
    }
    if (node.op === "+" || node.op === "-" || node.op === "*" || node.op === "/" || node.op === "^") {
      const left = toNumberValue(this, leftRaw);
      if (isFormulaError(left)) return left;
      const right = toNumberValue(this, rightRaw);
      if (isFormulaError(right)) return right;
      switch (node.op) {
        case "+":
          return this.checkNumber(left + right);
        case "-":
          return this.checkNumber(left - right);
        case "*":
          return this.checkNumber(left * right);
        case "/":
          return right === 0 ? ERR.div0 : this.checkNumber(left / right);
        case "^": {
          if (left === 0 && right < 0) return ERR.div0;
          const result = Math.pow(left, right);
          return Number.isFinite(result) ? result : ERR.num;
        }
        default:
          return ERR.value;
      }
    }
    const left = scalarOf(this, leftRaw);
    if (isFormulaError(left)) return left;
    const right = scalarOf(this, rightRaw);
    if (isFormulaError(right)) return right;
    const order = compareValues(left, right);
    switch (node.op) {
      case "=":
        return valuesEqual(left, right);
      case "<>":
        return !valuesEqual(left, right);
      case "<":
        return order < 0;
      case "<=":
        return order <= 0;
      case ">":
        return order > 0;
      case ">=":
        return order >= 0;
      default:
        return ERR.value;
    }
  }

  /** 元素级运算：区域/矩阵与标量广播（相同尺寸逐元素，1×1 广播）。 */
  private evalElementwise(op: BinaryOperator, leftRaw: EvalArg, rightRaw: EvalArg): FormulaResult {
    const left = matrixFromArg(this, leftRaw);
    if (isFormulaError(left)) return left;
    const right = matrixFromArg(this, rightRaw);
    if (isFormulaError(right)) return right;
    const leftRows = left.length;
    const leftCols = left[0]?.length ?? 0;
    const rightRows = right.length;
    const rightCols = right[0]?.length ?? 0;
    const rows = Math.max(leftRows, rightRows);
    const cols = Math.max(leftCols, rightCols);
    if (rows * cols > MAX_ARRAY_CELLS) return ERR.num;
    const leftScalar = leftRows === 1 && leftCols === 1;
    const rightScalar = rightRows === 1 && rightCols === 1;
    if (!leftScalar && !rightScalar && (leftRows !== rightRows || leftCols !== rightCols)) return ERR.value;
    const output: FormulaValue[][] = [];
    for (let row = 0; row < rows; row += 1) {
      const line: FormulaValue[] = [];
      for (let col = 0; col < cols; col += 1) {
        const leftValue = leftScalar ? left[0]?.[0] ?? null : left[row]?.[col] ?? null;
        const rightValue = rightScalar ? right[0]?.[0] ?? null : right[row]?.[col] ?? null;
        line.push(this.evalBinaryScalars(op, leftValue, rightValue));
      }
      output.push(line);
    }
    return matrixValue(output);
  }

  private evalBinaryScalars(op: BinaryOperator, left: FormulaValue, right: FormulaValue): FormulaValue {
    if (op === "&") {
      const leftText = isFormulaError(left) ? left : toTextValue(this, scalarOf(this, left));
      if (isFormulaError(leftText)) return leftText;
      const rightText = isFormulaError(right) ? right : toTextValue(this, scalarOf(this, right));
      if (isFormulaError(rightText)) return rightText;
      return `${leftText}${rightText}`;
    }
    if (op === "+" || op === "-" || op === "*" || op === "/" || op === "^") {
      if (isFormulaError(left)) return left;
      if (isFormulaError(right)) return right;
      const a = coerceNumberValue(left);
      if (isFormulaError(a)) return a;
      const b = coerceNumberValue(right);
      if (isFormulaError(b)) return b;
      switch (op) {
        case "+":
          return this.checkNumber(a + b);
        case "-":
          return this.checkNumber(a - b);
        case "*":
          return this.checkNumber(a * b);
        case "/":
          return b === 0 ? ERR.div0 : this.checkNumber(a / b);
        default: {
          if (a === 0 && b < 0) return ERR.div0;
          const result = Math.pow(a, b);
          return Number.isFinite(result) ? result : ERR.num;
        }
      }
    }
    if (isFormulaError(left)) return left;
    if (isFormulaError(right)) return right;
    const order = compareValues(left, right);
    switch (op) {
      case "=":
        return valuesEqual(left, right);
      case "<>":
        return !valuesEqual(left, right);
      case "<":
        return order < 0;
      case "<=":
        return order <= 0;
      case ">":
        return order > 0;
      case ">=":
        return order >= 0;
      default:
        return ERR.value;
    }
  }

  private checkNumber(value: number): number | FormulaErrorValue {
    return Number.isFinite(value) ? this.normalizeZero(value) : ERR.num;
  }

  private normalizeZero(value: number): number {
    return Object.is(value, -0) ? 0 : value;
  }

  private evalCall(node: { name: string; args: AstNode[] }, context: CallContext): FormulaResult {
    const definition = FUNCTIONS.get(node.name);
    if (!definition) return ERR.name;
    if (node.args.length < definition.min && !definition.lazy) return ERR.value;
    if (definition.lazy) return definition.lazy(this, node.args, context);
    const args = node.args.map((arg) => this.evalNode(arg, context));
    return definition.fn(this, args, context);
  }

  // --------------------------------------------------------- public helpers

  /** 单元格的完整计算描述（值 + 显示文本），供 API 返回。 */
  describeCell(sheet: SheetTab, refText: string): ComputedCellValue {
    const ref = parseCellRef(refText);
    if (!ref) return { value: null, display: "" };
    const cell = sheet.cells[cellKey(ref.row, ref.col)];
    if (!cell || cell.input === undefined || cell.input === null || cell.input === "") {
      // Batch 5：非持久化单元格可能是 spill 溢出单元格。
      const spill = this.getSpillIndex(sheet.id).cells.get(cellKey(ref.row, ref.col));
      if (spill) {
        if (isFormulaError(spill.value)) {
          return { value: spill.value.code, display: spill.value.code, error: spill.value.code, spilled: true, spillHost: spill.host };
        }
        return {
          value: toJsonValue(spill.value),
          display: formatDisplayValue(spill.value, spill.numberFormat),
          spilled: true,
          spillHost: spill.host,
        };
      }
      return { value: null, display: "" };
    }
    const value: FormulaValue =
      typeof cell.input === "string" && cell.input.startsWith("=")
        ? this.cellValue(sheet.id, ref.row, ref.col)
        : cell.input;
    const numberFormat = cell.style?.numberFormat;
    if (isFormulaError(value)) {
      return { value: value.code, display: value.code, error: value.code };
    }
    return { value: toJsonValue(value), display: formatDisplayValue(value, numberFormat) };
  }

  /** 指定单元格集合的计算值。 */
  describeCells(sheet: SheetTab, refs: Iterable<string>): Map<string, ComputedCellValue> {
    const result = new Map<string, ComputedCellValue>();
    for (const ref of refs) result.set(ref, this.describeCell(sheet, ref));
    return result;
  }

  /** 工作表内所有非空单元格（含 spill 溢出单元格）的计算值。 */
  describeSheet(sheet: SheetTab): Map<string, ComputedCellValue> {
    const result = this.describeCells(sheet, Object.keys(sheet.cells));
    const spill = this.getSpillIndex(sheet.id);
    const refs = [...spill.cells.keys()]
      .filter((ref) => !(ref in sheet.cells))
      .sort((left, right) => {
        const a = parseCellRef(left);
        const b = parseCellRef(right);
        if (!a || !b) return 0;
        return a.row - b.row || a.col - b.col;
      });
    for (const ref of refs) result.set(ref, this.describeCell(sheet, ref));
    return result;
  }

  /** 整个工作簿的计算值（sheetId → 单元格 ref → 计算值）。 */
  describeWorkbook(): Map<string, Map<string, ComputedCellValue>> {
    const result = new Map<string, Map<string, ComputedCellValue>>();
    for (const sheet of this.workbook.sheets) result.set(sheet.id, this.describeSheet(sheet));
    return result;
  }
}

export function createEvaluator(workbook: WorkbookContent, options?: EvaluateOptions): FormulaEvaluator {
  return new FormulaEvaluator(workbook, options);
}

/** 求值一个单元格（sheet 传 id 或名称）。 */
export function evaluateCell(workbook: WorkbookContent, sheetRef: string, refText: string): FormulaValue {
  const sheet =
    workbook.sheets.find((candidate) => candidate.id === sheetRef) ??
    workbook.sheets.find((candidate) => candidate.name.toLowerCase() === sheetRef.toLowerCase());
  if (!sheet) return ERR.ref;
  const ref = parseCellRef(refText);
  if (!ref) return ERR.ref;
  return createEvaluator(workbook).cellValue(sheet.id, ref.row, ref.col);
}

/** 一次求值整个工作簿（API/导出用）。 */
export function evaluateWorkbook(
  workbook: WorkbookContent,
  options?: EvaluateOptions,
): Map<string, Map<string, ComputedCellValue>> {
  return createEvaluator(workbook, options).describeWorkbook();
}

// ------------------------------------------------- reference adjust (insert/delete)

export interface ReferenceShift {
  axis: "row" | "col";
  /** 0-based 插入/删除位置。 */
  at: number;
  count: number;
  mode: "insert" | "delete";
  /** 被移动的工作表名称：公式里跨表引用到它时也要一起平移。 */
  sheetName: string;
}

/**
 * 单个引用坐标在行/列增删后的新值；返回 null 表示该坐标被删除（→ #REF!）。
 * insert 时位于插入点及之后的坐标右移/下移；delete 时位于删除区间的坐标消失。
 */
export function shiftReferenceIndex(index: number, shift: ReferenceShift): number | null {
  if (shift.mode === "insert") return index >= shift.at ? index + shift.count : index;
  if (index >= shift.at + shift.count) return index - shift.count;
  if (index >= shift.at) return null;
  return index;
}

/**
 * 闭合区间 [start, end] 的平移（Excel 语义）：
 *   - 插入点落在区间内部 → 区间一起扩张，把新插入的行/列包含进来；
 *   - 删除区间与引用区间部分重叠 → 收缩到仍然存在的单元格；
 *   - 整个区间都被删除 → null（调用方渲染成 #REF!）。
 */
export function shiftReferenceSpan(start: number, end: number, shift: ReferenceShift): [number, number] | null {
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  if (shift.mode === "insert") {
    if (high < shift.at) return [low, high];
    if (low >= shift.at) return [low + shift.count, high + shift.count];
    return [low, high + shift.count];
  }
  const deletedEnd = shift.at + shift.count - 1;
  if (high < shift.at) return [low, high];
  if (low > deletedEnd) return [low - shift.count, high - shift.count];
  const nextStart = low < shift.at ? low : shift.at;
  const nextEnd = high > deletedEnd ? high - shift.count : shift.at - 1;
  if (nextEnd < nextStart) return null;
  return [nextStart, nextEnd];
}

function cellText(row: number, col: number, rowAbsolute: boolean, colAbsolute: boolean): string {
  return `${colAbsolute ? "$" : ""}${colLabel(col)}${rowAbsolute ? "$" : ""}${row + 1}`;
}

function shiftCellPosition(row: number, col: number, shift: ReferenceShift): { row: number; col: number } | null {
  const nextRow = shift.axis === "row" ? shiftReferenceIndex(row, shift) : row;
  const nextCol = shift.axis === "col" ? shiftReferenceIndex(col, shift) : col;
  if (nextRow === null || nextCol === null) return null;
  if (nextRow >= MAX_ROW_COUNT || nextCol >= MAX_COL_COUNT) return null;
  return { row: nextRow, col: nextCol };
}

function adjustCellTokenText(text: string, shift: ReferenceShift): string {
  const ref = parseCellRef(text);
  if (!ref) return text;
  const next = shiftCellPosition(ref.row, ref.col, shift);
  if (!next) return "#REF!";
  return cellText(next.row, next.col, ref.rowAbsolute, ref.colAbsolute);
}

/** 两个单元格端点构成的区域：按区间语义平移，两端都被删掉才 #REF!。 */
function adjustCellRangeText(startText: string, endText: string, shift: ReferenceShift): string {
  const start = parseCellRef(startText);
  const end = parseCellRef(endText);
  if (!start || !end) return `${startText}:${endText}`;
  if (start.row > end.row || start.col > end.col) {
    // 反向区域（Excel 允许 B5:A1）：逐端点处理，避免打乱端点顺序。
    const nextStart = shiftCellPosition(start.row, start.col, shift);
    const nextEnd = shiftCellPosition(end.row, end.col, shift);
    if (!nextStart || !nextEnd) return "#REF!";
    return `${cellText(nextStart.row, nextStart.col, start.rowAbsolute, start.colAbsolute)}:${cellText(
      nextEnd.row,
      nextEnd.col,
      end.rowAbsolute,
      end.colAbsolute,
    )}`;
  }
  const rows: [number, number] | null =
    shift.axis === "row" ? shiftReferenceSpan(start.row, end.row, shift) : [start.row, end.row];
  const cols: [number, number] | null =
    shift.axis === "col" ? shiftReferenceSpan(start.col, end.col, shift) : [start.col, end.col];
  if (!rows || !cols) return "#REF!";
  if (rows[1] >= MAX_ROW_COUNT || cols[1] >= MAX_COL_COUNT) return "#REF!";
  if (rows[0] === rows[1] && cols[0] === cols[1]) {
    return cellText(rows[0], cols[0], start.rowAbsolute, start.colAbsolute);
  }
  return `${cellText(rows[0], cols[0], start.rowAbsolute, start.colAbsolute)}:${cellText(
    rows[1],
    cols[1],
    end.rowAbsolute,
    end.colAbsolute,
  )}`;
}

interface ColumnToken {
  col: number;
  absolute: boolean;
}

function parseColumnTokenRef(text: string): ColumnToken | undefined {
  const match = /^(\$?)([A-Za-z]{1,3})$/.exec(text.trim());
  if (!match) return undefined;
  const col = colIndex(match[2]);
  if (col < 0) return undefined;
  return { col, absolute: match[1] === "$" };
}

/** 整列区域（A:C）按列区间平移；行增删不影响列号。 */
function adjustColumnRangeText(startText: string, endText: string, shift: ReferenceShift): string {
  const start = parseColumnTokenRef(startText);
  const end = parseColumnTokenRef(endText);
  if (!start || !end) return `${startText}:${endText}`;
  if (shift.axis === "row") return `${startText}:${endText}`;
  const span = shiftReferenceSpan(start.col, end.col, shift);
  if (!span || span[1] >= MAX_COL_COUNT) return "#REF!";
  const lowToken = start.col <= end.col ? start : end;
  const highToken = start.col <= end.col ? end : start;
  return `${lowToken.absolute ? "$" : ""}${colLabel(span[0])}:${highToken.absolute ? "$" : ""}${colLabel(span[1])}`;
}

/**
 * 行/列增删后平移公式里的引用（Excel 行为）。
 *
 * 用词法器重建公式，字符串字面量绝不参与替换；同表引用与指向被移动工作表的
 * 跨表引用会平移，指向其它工作表的引用保持不变。区域按 Excel 的区间语义联动
 * （插入扩张、删除收缩），整段被删除时产生 #REF!。`$` 只锁定「复制/填充」时
 * 的相对调整，行列增删仍跟随被引用的单元格移动（与 Excel 一致）。
 */
export function adjustFormulaReferences(formula: string, shift: ReferenceShift): string {
  if (typeof formula !== "string" || !formula.startsWith("=")) return formula;
  let tokens: Token[];
  try {
    tokens = tokenize(formula.slice(1));
  } catch {
    return formula;
  }
  const out: string[] = [];
  let index = 0;
  let qualifier: string | undefined;
  let pendingPrefix = "";
  const appliesToSheet = (): boolean => !qualifier || qualifier.toLowerCase() === shift.sheetName.toLowerCase();
  const emitReference = (text: string): void => {
    // 整段引用被删除时 Excel 会丢掉工作表前缀，直接显示 #REF!。
    out.push(text === "#REF!" ? "#REF!" : `${pendingPrefix}${text}`);
    pendingPrefix = "";
  };
  while (index < tokens.length && tokens[index].type !== "eof") {
    const token = tokens[index];
    const next = tokens[index + 1];
    const after = tokens[index + 2];
    // 工作表前缀：Sheet1! / '我的 表格'!
    if ((token.type === "word" || token.type === "quoted") && next?.type === "op" && next.text === "!") {
      qualifier = token.text;
      pendingPrefix = `${token.type === "quoted" ? `'${token.text.replace(/'/g, "''")}'` : token.text}!`;
      index += 2;
      continue;
    }
    if (token.type === "cell") {
      if (next?.type === "op" && next.text === ":" && after?.type === "cell") {
        emitReference(appliesToSheet() ? adjustCellRangeText(token.text, after.text, shift) : `${token.text}:${after.text}`);
        index += 3;
      } else {
        emitReference(appliesToSheet() ? adjustCellTokenText(token.text, shift) : token.text);
        index += 1;
      }
      qualifier = undefined; // 工作表前缀只作用于紧随其后的引用
      continue;
    }
    if (token.type === "word") {
      const columnPattern = /^\$?[A-Za-z]{1,3}$/;
      if (
        columnPattern.test(token.text) &&
        next?.type === "op" &&
        next.text === ":" &&
        after?.type === "word" &&
        columnPattern.test(after.text)
      ) {
        emitReference(
          appliesToSheet() ? adjustColumnRangeText(token.text, after.text, shift) : `${token.text}:${after.text}`,
        );
        index += 3;
        qualifier = undefined;
        continue;
      }
    }
    if (token.type === "str") out.push(`${pendingPrefix}"${token.text.replace(/"/g, '""')}"`);
    else out.push(`${pendingPrefix}${token.text}`);
    pendingPrefix = "";
    index += 1;
    qualifier = undefined;
  }
  if (pendingPrefix) out.push(pendingPrefix);
  return `=${out.join("")}`;
}

/** 图表数据区域 / 条件格式区域 / 数据验证区域（可带 Sheet! 前缀，无 "="）的平移。 */
export function adjustRangeReference(range: string, shift: ReferenceShift): string {
  const text = range.trim();
  const bang = text.lastIndexOf("!");
  let sheetPart = "";
  let body = text;
  if (bang >= 0) {
    sheetPart = text.slice(0, bang + 1);
    body = text.slice(bang + 1);
    const name = sheetPart.slice(0, -1).replace(/^'|'$/g, "").replace(/''/g, "'");
    if (name.toLowerCase() !== shift.sheetName.toLowerCase()) return range;
  }
  // 整列区域：A:C / $A:$C
  const wholeColumns = /^(\$?[A-Za-z]{1,3}):(\$?[A-Za-z]{1,3})$/.exec(body);
  if (wholeColumns) {
    if (shift.axis === "row") return `${sheetPart}${body}`;
    const adjusted = adjustColumnRangeText(wholeColumns[1], wholeColumns[2], shift);
    return adjusted === "#REF!" ? "#REF!" : `${sheetPart}${adjusted}`;
  }
  // 整行区域：3:5 / $3:$5
  const wholeRows = /^(\$?\d{1,7}):(\$?\d{1,7})$/.exec(body);
  if (wholeRows) {
    if (shift.axis === "col") return `${sheetPart}${body}`;
    const startRow = Number(wholeRows[1].replace("$", "")) - 1;
    const endRow = Number(wholeRows[2].replace("$", "")) - 1;
    const span = shiftReferenceSpan(startRow, endRow, shift);
    if (!span || span[1] >= MAX_ROW_COUNT) return "#REF!";
    return `${sheetPart}${span[0] + 1}:${span[1] + 1}`;
  }
  const single = parseCellRef(body);
  if (single) {
    const adjusted = adjustCellTokenText(body, shift);
    return adjusted === "#REF!" ? "#REF!" : `${sheetPart}${adjusted}`;
  }
  const area = /^([^:]+):([^:]+)$/.exec(body);
  if (area) {
    const adjusted = adjustCellRangeText(area[1].trim(), area[2].trim(), shift);
    return adjusted === "#REF!" ? "#REF!" : `${sheetPart}${adjusted}`;
  }
  return range;
}

// ---------------------------------------- relative translation (fill / CF)
//
// 与「行列增删」不同，复制/填充/条件格式公式需要的是**相对平移**：
// 非 `$` 锁定的行列按偏移量移动，越界产生 #REF!；`$A$1` 完全固定；
// 工作表前缀保留，字符串字面量与错误字面量不动。前端填充柄与自定义公式
// 条件格式（逐格求值）都复用这个函数，保证与服务端公式引擎同一套语义。

function relativeCellText(text: string, dRow: number, dCol: number): string {
  const ref = parseCellRef(text);
  if (!ref) return text;
  const row = ref.rowAbsolute ? ref.row : ref.row + dRow;
  const col = ref.colAbsolute ? ref.col : ref.col + dCol;
  if (row < 0 || col < 0 || row >= MAX_ROW_COUNT || col >= MAX_COL_COUNT) return "#REF!";
  return cellText(row, col, ref.rowAbsolute, ref.colAbsolute);
}

function relativeColumnText(text: string, dCol: number): string {
  const match = /^(\$?)([A-Za-z]{1,3})$/.exec(text.trim());
  if (!match) return text;
  const col = colIndex(match[2]);
  if (col < 0) return text;
  if (match[1] === "$") return text;
  const next = col + dCol;
  if (next < 0 || next >= MAX_COL_COUNT) return "#REF!";
  return colLabel(next);
}

function relativeRowText(text: string, dRow: number): string {
  const match = /^(\$?)(\d{1,7})$/.exec(text.trim());
  if (!match) return text;
  const row = Number(match[2]) - 1;
  if (!Number.isFinite(row) || row < 0) return text;
  if (match[1] === "$") return text;
  const next = row + dRow;
  if (next < 0 || next >= MAX_ROW_COUNT) return "#REF!";
  return String(next + 1);
}

/**
 * 公式的相对平移（复制/填充/自定义条件格式逐格求值）。
 * `=A1` 向下移 2 行 → `=A3`；`=SUM(A1:B2)` → `=SUM(A3:B4)`；
 * `=SUM(A:A)` 向右移 1 列 → `=SUM(B:B)`；`=$A$1` 保持不变；越界变 `#REF!`。
 */
export function translateFormulaRelative(formula: string, dRow: number, dCol: number): string {
  if (typeof formula !== "string" || !formula.startsWith("=") || (!dRow && !dCol)) return formula;
  let tokens: Token[];
  try {
    tokens = tokenize(formula.slice(1));
  } catch {
    return formula;
  }
  const out: string[] = [];
  let index = 0;
  let pendingPrefix = "";
  while (index < tokens.length && tokens[index].type !== "eof") {
    const token = tokens[index];
    const next = tokens[index + 1];
    const after = tokens[index + 2];
    // 工作表前缀：Sheet2! / '我的 表'! —— 原样保留，引用仍按相对偏移平移。
    if ((token.type === "word" || token.type === "quoted") && next?.type === "op" && next.text === "!") {
      pendingPrefix = `${token.type === "quoted" ? `'${token.text.replace(/'/g, "''")}'` : token.text}!`;
      index += 2;
      continue;
    }
    if (token.type === "cell") {
      const text =
        next?.type === "op" && next.text === ":" && after?.type === "cell"
          ? `${relativeCellText(token.text, dRow, dCol)}:${relativeCellText(after.text, dRow, dCol)}`
          : relativeCellText(token.text, dRow, dCol);
      out.push(`${pendingPrefix}${text}`);
      pendingPrefix = "";
      index += next?.type === "op" && next.text === ":" && after?.type === "cell" ? 3 : 1;
      continue;
    }
    if (token.type === "word" && next?.type === "op" && next.text === ":" && after?.type === "word") {
      const isColumn = /^\$?[A-Za-z]{1,3}$/.test(token.text) && /^\$?[A-Za-z]{1,3}$/.test(after.text);
      if (isColumn) {
        out.push(`${pendingPrefix}${relativeColumnText(token.text, dCol)}:${relativeColumnText(after.text, dCol)}`);
        pendingPrefix = "";
        index += 3;
        continue;
      }
    }
    if (token.type === "num" && next?.type === "op" && next.text === ":" && after?.type === "num") {
      out.push(`${pendingPrefix}${relativeRowText(token.text, dRow)}:${relativeRowText(after.text, dRow)}`);
      pendingPrefix = "";
      index += 3;
      continue;
    }
    if (token.type === "str") out.push(`${pendingPrefix}"${token.text.replace(/"/g, '""')}"`);
    else out.push(`${pendingPrefix}${token.text}`);
    pendingPrefix = "";
    index += 1;
  }
  if (pendingPrefix) out.push(pendingPrefix);
  return `=${out.join("")}`;
}

/** 公式里引用到的区域（文档/测试辅助，也可以用来做静态检查）。 */export function formulaReferences(source: string): string[] {  const parsed = parseFormula(source);
  if (!parsed.ok) return [];
  const refs: string[] = [];
  const visit = (node: AstNode, fallbackSheet?: string): void => {
    switch (node.kind) {
      case "ref":
        refs.push(`${node.sheet ?? fallbackSheet ?? ""}${node.sheet || fallbackSheet ? "!" : ""}${cellKey(node.row, node.col)}`);
        return;
      case "range":
        refs.push(
          `${node.sheet ?? fallbackSheet ?? ""}${node.sheet || fallbackSheet ? "!" : ""}${formatRange({
            startRow: node.startRow,
            startCol: node.startCol,
            endRow: node.wholeColumn ? Math.max(node.startRow, 0) : node.endRow,
            endCol: node.endCol,
          })}`,
        );
        return;
      case "unary":
        visit(node.operand, fallbackSheet);
        return;
      case "percent":
        visit(node.operand, fallbackSheet);
        return;
      case "binary":
        visit(node.left, fallbackSheet);
        visit(node.right, fallbackSheet);
        return;
      case "call":
        for (const arg of node.args) visit(arg, fallbackSheet);
        return;
      default:
        return;
    }
  };
  visit(parsed.ast);
  return refs;
}

// ----------------------------------------------------------------- functions

interface FunctionDef {
  min: number;
  max: number;
  fn: (evaluator: FormulaEvaluator, args: EvalArg[], context: CallContext) => FormulaResult;
  lazy?: (evaluator: FormulaEvaluator, nodes: AstNode[], context: CallContext) => FormulaResult;
}

type FlatValue = { value: FormulaValue; inRange: boolean };

function flattenArgs(evaluator: FormulaEvaluator, args: EvalArg[]): FlatValue[] {
  const values: FlatValue[] = [];
  for (const arg of args) {
    if (isFormulaError(arg)) {
      values.push({ value: arg, inRange: false });
      continue;
    }
    if (isMatrixArg(arg)) {
      for (const row of arg.rows) for (const value of row) values.push({ value, inRange: true });
      continue;
    }
    if (isRangeArg(arg)) {
      for (let row = arg.startRow; row <= arg.endRow; row += 1) {
        for (let col = arg.startCol; col <= arg.endCol; col += 1) {
          values.push({ value: evaluator.cellValue(arg.sheetId, row, col), inRange: true });
        }
      }
      continue;
    }
    if (isRefArg(arg)) {
      values.push({ value: evaluator.cellValue(arg.sheetId, arg.row, arg.col), inRange: false });
      continue;
    }
    values.push({ value: arg, inRange: false });
  }
  return values;
}

function firstError(values: FlatValue[]): FormulaErrorValue | undefined {
  for (const entry of values) {
    if (isFormulaError(entry.value)) return entry.value;
  }
  return undefined;
}

/**
 * 聚合函数（SUM/AVERAGE/MIN/MAX/COUNT…）的错误检查：
 * 值里的错误向上传播；直接传入无法转成数字的文本（SUM("abc")）返回 #VALUE!。
 * 区域里的文本按 Excel 语义忽略，不报错。
 */
function aggregateError(values: FlatValue[]): FormulaErrorValue | undefined {
  for (const entry of values) {
    if (isFormulaError(entry.value)) return entry.value;
    if (!entry.inRange && typeof entry.value === "string" && entry.value.trim() !== "") {
      if (typeof coerceNumberValue(entry.value) !== "number") return ERR.value;
    }
  }
  return undefined;
}

function numericValues(values: FlatValue[], options: { scalarsOnly?: boolean } = {}): number[] {
  const numbers: number[] = [];
  for (const entry of values) {
    const value = entry.value;
    if (typeof value === "number" && Number.isFinite(value)) {
      numbers.push(value);
    } else if (typeof value === "boolean" && !entry.inRange && !options.scalarsOnly) {
      numbers.push(value ? 1 : 0);
    } else if (typeof value === "string" && !entry.inRange && !options.scalarsOnly) {
      const parsed = coerceNumberValue(value);
      if (typeof parsed === "number") numbers.push(parsed);
    }
  }
  return numbers;
}

function numberArg(evaluator: FormulaEvaluator, args: EvalArg[], index: number, fallback?: number): number | FormulaErrorValue {
  const arg = args[index];
  if (arg === undefined) {
    if (fallback !== undefined) return fallback;
    return ERR.value;
  }
  return toNumberValue(evaluator, arg);
}

function textArg(evaluator: FormulaEvaluator, args: EvalArg[], index: number): string | FormulaErrorValue {
  const arg = args[index];
  if (arg === undefined) return ERR.value;
  return toTextValue(evaluator, arg);
}

function boolArg(evaluator: FormulaEvaluator, args: EvalArg[], index: number, fallback = false): boolean | FormulaErrorValue {
  const arg = args[index];
  if (arg === undefined) return fallback;
  const value = scalarOf(evaluator, arg);
  return truthiness(value);
}

function matrixOf(evaluator: FormulaEvaluator, arg: EvalArg | undefined): RangeArg | FormulaErrorValue {
  if (arg === undefined) return ERR.value;
  if (isRangeArg(arg)) return arg;
  if (isRefArg(arg)) {
    return {
      kind: "range",
      sheetId: arg.sheetId,
      startRow: arg.row,
      startCol: arg.col,
      endRow: arg.row,
      endCol: arg.col,
    };
  }
  if (isFormulaError(arg)) return arg;
  return ERR.value;
}

function matrixCell(evaluator: FormulaEvaluator, range: RangeArg, rowOffset: number, colOffset: number): FormulaValue {
  const row = range.startRow + rowOffset;
  const col = range.startCol + colOffset;
  if (row > range.endRow || col > range.endCol) return null;
  return evaluator.cellValue(range.sheetId, row, col);
}

function sortableNumbers(evaluator: FormulaEvaluator, args: EvalArg[]): { numbers: number[]; error?: FormulaErrorValue } {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return { numbers: [], error };
  return { numbers: numericValues(flat) };
}

const FUNCTIONS = new Map<string, FunctionDef>();

function define(
  name: string,
  min: number,
  max: number,
  fn: FunctionDef["fn"],
  lazy?: FunctionDef["lazy"],
): void {
  FUNCTIONS.set(name, { min, max, fn, ...(lazy ? { lazy } : {}) });
}

// ------------------------------------------------------------------- math

define("SUM", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return error;
  return numericValues(flat).reduce((sum, value) => sum + value, 0);
});
define("AVERAGE", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return error;
  const numbers = numericValues(flat);
  if (!numbers.length) return ERR.div0;
  return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
});
define("MIN", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return error;
  const numbers = numericValues(flat);
  return numbers.length ? Math.min(...numbers) : 0;
});
define("MAX", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return error;
  const numbers = numericValues(flat);
  return numbers.length ? Math.max(...numbers) : 0;
});
define("COUNT", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return error;
  return numericValues(flat).length;
});
define("COUNTA", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  return flat.filter((entry) => entry.value !== null && entry.value !== undefined).length;
});
define("COUNTBLANK", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  return flat.filter((entry) => entry.value === null || entry.value === "").length;
});
define("ROUND", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const digits = numberArg(evaluator, args, 1, 0);
  if (isFormulaError(digits)) return digits;
  return roundHalfAway(value, Math.trunc(digits));
});
define("ROUNDUP", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const rawDigits = numberArg(evaluator, args, 1, 0);
  if (isFormulaError(rawDigits)) return rawDigits;
  const factor = 10 ** Math.trunc(rawDigits);
  const scaled = Math.abs(value) * factor;
  return Math.sign(value) * (Math.ceil(scaled - 1e-9) / factor);
});
define("ROUNDDOWN", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const rawDigits = numberArg(evaluator, args, 1, 0);
  if (isFormulaError(rawDigits)) return rawDigits;
  const factor = 10 ** Math.trunc(rawDigits);
  const scaled = Math.abs(value) * factor;
  return Math.sign(value) * (Math.floor(scaled + 1e-9) / factor);
});
define("ABS", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  return isFormulaError(value) ? value : Math.abs(value);
});
define("SQRT", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  return value < 0 ? ERR.num : Math.sqrt(value);
});
define("POWER", 2, 2, (evaluator, args) => {
  const base = numberArg(evaluator, args, 0);
  if (isFormulaError(base)) return base;
  const exponent = numberArg(evaluator, args, 1);
  if (isFormulaError(exponent)) return exponent;
  if (base === 0 && exponent < 0) return ERR.div0;
  const result = Math.pow(base, exponent);
  return Number.isFinite(result) ? result : ERR.num;
});
define("MOD", 2, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const divisor = numberArg(evaluator, args, 1);
  if (isFormulaError(divisor)) return divisor;
  if (divisor === 0) return ERR.div0;
  return value - divisor * Math.floor(value / divisor);
});
define("INT", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  return isFormulaError(value) ? value : Math.floor(value);
});
define("CEILING", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const significance = numberArg(evaluator, args, 1, 1);
  if (isFormulaError(significance)) return significance;
  if (significance === 0) return 0;
  return Math.ceil(value / significance) * significance;
});
define("FLOOR", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const significance = numberArg(evaluator, args, 1, 1);
  if (isFormulaError(significance)) return significance;
  if (significance === 0) return 0;
  return Math.floor(value / significance) * significance;
});
// Batch 3：数学扩充（PRODUCT / SIGN / TRUNC / QUOTIENT / LOG / LN / EXP / PI）。
define("PRODUCT", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = aggregateError(flat);
  if (error) return error;
  const numbers = numericValues(flat);
  if (!numbers.length) return 0;
  return numbers.reduce((product, value) => product * value, 1);
});
define("SIGN", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  return isFormulaError(value) ? value : Math.sign(value);
});
define("TRUNC", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const rawDigits = numberArg(evaluator, args, 1, 0);
  if (isFormulaError(rawDigits)) return rawDigits;
  const factor = 10 ** Math.trunc(rawDigits);
  return Math.trunc(value * factor) / factor;
});
define("QUOTIENT", 2, 2, (evaluator, args) => {
  const numerator = numberArg(evaluator, args, 0);
  if (isFormulaError(numerator)) return numerator;
  const denominator = numberArg(evaluator, args, 1);
  if (isFormulaError(denominator)) return denominator;
  if (denominator === 0) return ERR.div0;
  return Math.trunc(numerator / denominator);
});
define("LOG", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const base = numberArg(evaluator, args, 1, 10);
  if (isFormulaError(base)) return base;
  if (value <= 0 || base <= 0 || base === 1) return ERR.num;
  return Math.log(value) / Math.log(base);
});
define("LN", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  return value <= 0 ? ERR.num : Math.log(value);
});
define("EXP", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const result = Math.exp(value);
  return Number.isFinite(result) ? result : ERR.num;
});
define("PI", 0, 0, () => Math.PI);

// --------------------------------------------------------------- conditional

define(
  "IF",
  1,
  3,
  () => ERR.value,
  (evaluator, nodes, context) => {
    if (!nodes.length) return ERR.value;
    const condition = truthiness(scalarOf(evaluator, evaluator.evalNode(nodes[0], context)));
    if (isFormulaError(condition)) return condition;
    if (condition) {
      return nodes[1] ? scalarOf(evaluator, evaluator.evalNode(nodes[1], context)) : true;
    }
    return nodes[2] ? scalarOf(evaluator, evaluator.evalNode(nodes[2], context)) : false;
  },
);
define(
  "IFERROR",
  2,
  2,
  () => ERR.value,
  (evaluator, nodes, context) => {
    const value = scalarOf(evaluator, evaluator.evalNode(nodes[0], context));
    if (isFormulaError(value)) return scalarOf(evaluator, evaluator.evalNode(nodes[1], context));
    return value;
  },
);
define(
  "IFNA",
  2,
  2,
  () => ERR.value,
  (evaluator, nodes, context) => {
    const value = scalarOf(evaluator, evaluator.evalNode(nodes[0], context));
    if (isFormulaError(value) && value.code === "#N/A") {
      return scalarOf(evaluator, evaluator.evalNode(nodes[1], context));
    }
    return value;
  },
);
define("AND", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  let seen = false;
  for (const entry of flat) {
    const value = entry.value;
    if (value === null) continue;
    if (typeof value === "boolean") {
      seen = true;
      if (!value) return false;
    } else if (typeof value === "number") {
      seen = true;
      if (value === 0) return false;
    } else if (typeof value === "string") {
      continue;
    }
  }
  return seen ? true : ERR.value;
});
define("OR", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  let seen = false;
  for (const entry of flat) {
    const value = entry.value;
    if (value === null) continue;
    if (typeof value === "boolean") {
      seen = true;
      if (value) return true;
    } else if (typeof value === "number") {
      seen = true;
      if (value !== 0) return true;
    }
  }
  return seen ? false : ERR.value;
});
define("XOR", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  let truthy = 0;
  let seen = false;
  for (const entry of flat) {
    const value = entry.value;
    if (typeof value === "boolean") {
      seen = true;
      if (value) truthy += 1;
    } else if (typeof value === "number") {
      seen = true;
      if (value !== 0) truthy += 1;
    }
  }
  return seen ? truthy % 2 === 1 : ERR.value;
});
define("NOT", 1, 1, (evaluator, args) => {
  const value = truthiness(scalarOf(evaluator, args[0]));
  return isFormulaError(value) ? value : !value;
});
define("TRUE", 0, 0, () => true);
define("FALSE", 0, 0, () => false);
define("ISBLANK", 1, 1, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  if (isFormulaError(value)) return false;
  return value === null;
});
define("ISNUMBER", 1, 1, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  return typeof value === "number" && Number.isFinite(value);
});
define("ISTEXT", 1, 1, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  return typeof value === "string";
});
// Batch 3：逻辑/信息函数扩充（ISERROR / ISERR / ISNA / ISLOGICAL / ISEVEN / ISODD / NA / IFS / SWITCH）。
define("ISERROR", 1, 1, (evaluator, args) => isFormulaError(scalarOf(evaluator, args[0])));
define("ISERR", 1, 1, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  return isFormulaError(value) && value.code !== "#N/A";
});
define("ISNA", 1, 1, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  return isFormulaError(value) && value.code === "#N/A";
});
define("ISLOGICAL", 1, 1, (evaluator, args) => typeof scalarOf(evaluator, args[0]) === "boolean");
define("ISEVEN", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  return isFormulaError(value) ? value : Math.abs(Math.trunc(value)) % 2 === 0;
});
define("ISODD", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  return isFormulaError(value) ? value : Math.abs(Math.trunc(value)) % 2 === 1;
});
define("NA", 0, 0, () => ERR.na);
define(
  "IFS",
  2,
  Infinity,
  () => ERR.value,
  (evaluator, nodes, context) => {
    if (nodes.length % 2 !== 0) return ERR.value;
    for (let index = 0; index + 1 < nodes.length; index += 2) {
      const condition = truthiness(scalarOf(evaluator, evaluator.evalNode(nodes[index], context)));
      if (isFormulaError(condition)) return condition;
      if (condition) return scalarOf(evaluator, evaluator.evalNode(nodes[index + 1], context));
    }
    return ERR.na;
  },
);
define(
  "SWITCH",
  3,
  Infinity,
  () => ERR.value,
  (evaluator, nodes, context) => {
    const subject = scalarOf(evaluator, evaluator.evalNode(nodes[0], context));
    if (isFormulaError(subject)) return subject;
    // 参数形态：subject, case1, result1, …, caseN, resultN, default?
    // 去掉 subject 后若剩余奇数个参数，则最后一个参数是 default。
    const hasDefault = (nodes.length - 1) % 2 === 1;
    const pairEnd = hasDefault ? nodes.length - 1 : nodes.length;
    for (let index = 1; index + 1 < pairEnd; index += 2) {
      const candidate = scalarOf(evaluator, evaluator.evalNode(nodes[index], context));
      if (isFormulaError(candidate)) return candidate;
      if (valuesEqual(subject, candidate)) {
        return scalarOf(evaluator, evaluator.evalNode(nodes[index + 1], context));
      }
    }
    if (hasDefault) return scalarOf(evaluator, evaluator.evalNode(nodes[nodes.length - 1], context));
    return ERR.na;
  },
);

// -------------------------------------------------------------------- text

define("CONCAT", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  return flat.map((entry) => (entry.value === null ? "" : formatDisplayValue(entry.value))).join("");
});
define("CONCATENATE", 0, Infinity, (evaluator, args) => {
  const flat = flattenArgs(evaluator, args);
  const error = firstError(flat);
  if (error) return error;
  return flat.map((entry) => (entry.value === null ? "" : formatDisplayValue(entry.value))).join("");
});
define("TEXTJOIN", 2, Infinity, (evaluator, args) => {
  const delimiter = textArg(evaluator, args, 0);
  if (isFormulaError(delimiter)) return delimiter;
  const ignoreEmpty = boolArg(evaluator, args, 1, true);
  if (isFormulaError(ignoreEmpty)) return ignoreEmpty;
  const flat = flattenArgs(evaluator, args.slice(2));
  const error = firstError(flat);
  if (error) return error;
  const parts = flat
    .map((entry) => (entry.value === null ? "" : formatDisplayValue(entry.value)))
    .filter((text) => !ignoreEmpty || text !== "");
  return parts.join(delimiter);
});
define("LEFT", 1, 2, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const count = numberArg(evaluator, args, 1, 1);
  if (isFormulaError(count)) return count;
  if (count < 0) return ERR.value;
  return text.slice(0, Math.trunc(count));
});
define("RIGHT", 1, 2, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const count = numberArg(evaluator, args, 1, 1);
  if (isFormulaError(count)) return count;
  if (count < 0) return ERR.value;
  const size = Math.trunc(count);
  return size === 0 ? "" : text.slice(-size);
});
define("MID", 3, 3, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const start = numberArg(evaluator, args, 1);
  if (isFormulaError(start)) return start;
  const length = numberArg(evaluator, args, 2);
  if (isFormulaError(length)) return length;
  if (start < 1 || length < 0) return ERR.value;
  return text.slice(Math.trunc(start) - 1, Math.trunc(start) - 1 + Math.trunc(length));
});
define("LEN", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  return isFormulaError(text) ? text : text.length;
});
define("TRIM", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  return text.replace(/\s+/g, " ").trim();
});
define("UPPER", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  return isFormulaError(text) ? text : text.toUpperCase();
});
define("LOWER", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  return isFormulaError(text) ? text : text.toLowerCase();
});
define("PROPER", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  return text.replace(/(^|[^A-Za-z\u00C0-\u024F])([A-Za-z\u00C0-\u024F])/g, (_m, prefix: string, letter: string) => {
    return `${prefix}${letter.toUpperCase()}`;
  }).replace(/([A-Za-z\u00C0-\u024F])([A-Za-z\u00C0-\u024F]+)/g, (_m, first: string, rest: string) => {
    return `${first.toUpperCase()}${rest.toLowerCase()}`;
  });
});
define("SUBSTITUTE", 3, 4, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const oldText = textArg(evaluator, args, 1);
  if (isFormulaError(oldText)) return oldText;
  const newText = textArg(evaluator, args, 2);
  if (isFormulaError(newText)) return newText;
  if (!oldText) return text;
  const instanceArg = args[3];
  if (instanceArg === undefined) return text.split(oldText).join(newText);
  const instance = numberArg(evaluator, args, 3);
  if (isFormulaError(instance)) return instance;
  if (instance < 1) return ERR.value;
  let seen = 0;
  let cursor = 0;
  let output = "";
  while (cursor <= text.length) {
    const index = text.indexOf(oldText, cursor);
    if (index < 0) break;
    seen += 1;
    if (seen === Math.trunc(instance)) {
      output += text.slice(cursor, index) + newText;
      const rest = text.slice(index + oldText.length);
      return output + rest;
    }
    output += text.slice(cursor, index + oldText.length);
    cursor = index + oldText.length;
  }
  return text;
});
define("REPLACE", 4, 4, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const start = numberArg(evaluator, args, 1);
  if (isFormulaError(start)) return start;
  const count = numberArg(evaluator, args, 2);
  if (isFormulaError(count)) return count;
  const replacement = textArg(evaluator, args, 3);
  if (isFormulaError(replacement)) return replacement;
  if (start < 1 || count < 0) return ERR.value;
  const from = Math.trunc(start) - 1;
  return text.slice(0, from) + replacement + text.slice(from + Math.trunc(count));
});
define("FIND", 2, 3, (evaluator, args) => {
  const needle = textArg(evaluator, args, 0);
  if (isFormulaError(needle)) return needle;
  const haystack = textArg(evaluator, args, 1);
  if (isFormulaError(haystack)) return haystack;
  const start = numberArg(evaluator, args, 2, 1);
  if (isFormulaError(start)) return start;
  if (start < 1 || !needle) return ERR.value;
  const index = haystack.indexOf(needle, Math.trunc(start) - 1);
  return index < 0 ? ERR.value : index + 1;
});
define("SEARCH", 2, 3, (evaluator, args) => {
  const needle = textArg(evaluator, args, 0);
  if (isFormulaError(needle)) return needle;
  const haystack = textArg(evaluator, args, 1);
  if (isFormulaError(haystack)) return haystack;
  const start = numberArg(evaluator, args, 2, 1);
  if (isFormulaError(start)) return start;
  if (start < 1 || !needle) return ERR.value;
  const index = haystack.toLowerCase().indexOf(needle.toLowerCase(), Math.trunc(start) - 1);
  return index < 0 ? ERR.value : index + 1;
});
define("TEXT", 2, 2, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  if (isFormulaError(value)) return value;
  const format = textArg(evaluator, args, 1);
  if (isFormulaError(format)) return format;
  if (typeof value === "number") return formatNumberValue(value, format);
  return formatDisplayValue(value);
});
define("VALUE", 1, 1, (evaluator, args) => {
  const value = scalarOf(evaluator, args[0]);
  if (isFormulaError(value)) return value;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null) return 0;
  const text = value.trim();
  if (!text) return 0;
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(text)) {
    const [year, month, day] = text.slice(0, 10).split("-").map(Number);
    return excelSerialFromParts(year, month, day);
  }
  const numeric = toNumberValue(evaluator, text);
  return isFormulaError(numeric) ? ERR.value : numeric;
});
define("REPT", 2, 2, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const count = numberArg(evaluator, args, 1);
  if (isFormulaError(count)) return count;
  if (count < 0) return ERR.value;
  return text.repeat(Math.min(10_000, Math.trunc(count))).slice(0, 32_767);
});

// Batch 3：文本函数扩充（TEXTBEFORE / TEXTAFTER / EXACT / CHAR / CODE / CLEAN）。
function textSplit(
  evaluator: FormulaEvaluator,
  args: EvalArg[],
  side: "before" | "after",
): FormulaValue {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const delimiter = textArg(evaluator, args, 1);
  if (isFormulaError(delimiter)) return delimiter;
  const instance = args[2] === undefined ? 1 : numberArg(evaluator, args, 2);
  if (isFormulaError(instance)) return instance;
  if (!delimiter || instance < 1) return ERR.value;
  const needle = Math.trunc(instance);
  let seen = 0;
  let cursor = 0;
  for (;;) {
    const index = text.indexOf(delimiter, cursor);
    if (index < 0) return ERR.na;
    seen += 1;
    if (seen === needle) {
      return side === "before" ? text.slice(0, index) : text.slice(index + delimiter.length);
    }
    cursor = index + delimiter.length;
  }
}
define("TEXTBEFORE", 2, 3, (evaluator, args) => textSplit(evaluator, args, "before"));
define("TEXTAFTER", 2, 3, (evaluator, args) => textSplit(evaluator, args, "after"));
define("EXACT", 2, 2, (evaluator, args) => {
  const left = textArg(evaluator, args, 0);
  if (isFormulaError(left)) return left;
  const right = textArg(evaluator, args, 1);
  if (isFormulaError(right)) return right;
  return left === right;
});
define("CHAR", 1, 1, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const code = Math.trunc(value);
  if (code < 1 || code > 255) return ERR.value;
  return String.fromCharCode(code);
});
define("CODE", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  return text ? text.charCodeAt(0) : ERR.value;
});
define("CLEAN", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  return text.replace(/[\u0000-\u001f]/g, "");
});

// -------------------------------------------------------------------- dates

define("TODAY", 0, 0, () => {
  const now = new Date();
  return excelSerialFromParts(now.getFullYear(), now.getMonth() + 1, now.getDate());
});
define("NOW", 0, 0, () => {
  const now = new Date();
  return excelSerialFromParts(
    now.getFullYear(),
    now.getMonth() + 1,
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
  );
});
define("DATE", 3, 3, (evaluator, args) => {
  const year = numberArg(evaluator, args, 0);
  if (isFormulaError(year)) return year;
  const month = numberArg(evaluator, args, 1);
  if (isFormulaError(month)) return month;
  const day = numberArg(evaluator, args, 2);
  if (isFormulaError(day)) return day;
  if (year < 0 || year > 9999) return ERR.num;
  return excelSerialFromParts(year, month, day);
});
function datePart(evaluator: FormulaEvaluator, args: EvalArg[], part: "year" | "month" | "day"): number | FormulaErrorValue {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  if (value < 0) return ERR.num;
  const parts = serialToParts(value);
  return part === "year" ? parts.year : part === "month" ? parts.month : parts.day;
}
define("YEAR", 1, 1, (evaluator, args) => datePart(evaluator, args, "year"));
define("MONTH", 1, 1, (evaluator, args) => datePart(evaluator, args, "month"));
define("DAY", 1, 1, (evaluator, args) => datePart(evaluator, args, "day"));
function timePart(evaluator: FormulaEvaluator, args: EvalArg[], part: "hour" | "minute" | "second"): number | FormulaErrorValue {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const parts = serialToParts(value);
  return part === "hour" ? parts.hour : part === "minute" ? parts.minute : parts.second;
}
define("HOUR", 1, 1, (evaluator, args) => timePart(evaluator, args, "hour"));
define("MINUTE", 1, 1, (evaluator, args) => timePart(evaluator, args, "minute"));
define("SECOND", 1, 1, (evaluator, args) => timePart(evaluator, args, "second"));
define("WEEKDAY", 1, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const mode = numberArg(evaluator, args, 1, 1);
  if (isFormulaError(mode)) return mode;
  const parts = serialToParts(value);
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  if (mode === 2) return ((day + 6) % 7) + 1;
  if (mode === 3) return (day + 6) % 7;
  return day + 1;
});
function addMonths(serial: number, months: number): number {
  const parts = serialToParts(serial);
  const targetMonth = parts.month - 1 + Math.trunc(months);
  const year = parts.year + Math.floor(targetMonth / 12);
  const month = ((targetMonth % 12) + 12) % 12;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(parts.day, daysInMonth);
  return excelSerialFromParts(year, month + 1, day);
}
define("EDATE", 2, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const months = numberArg(evaluator, args, 1);
  if (isFormulaError(months)) return months;
  return addMonths(value, months);
});
define("EOMONTH", 2, 2, (evaluator, args) => {
  const value = numberArg(evaluator, args, 0);
  if (isFormulaError(value)) return value;
  const months = numberArg(evaluator, args, 1);
  if (isFormulaError(months)) return months;
  const shifted = addMonths(value, months);
  const parts = serialToParts(shifted);
  const daysInMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
  return excelSerialFromParts(parts.year, parts.month, daysInMonth);
});

// Batch 3：日期函数扩充（DATEDIF / DAYS / WEEKNUM / DATEVALUE / TIME / NETWORKDAYS / WORKDAY）。
/** 解析常见日期文本为 Excel 序列号（2024-01-31 / 2024/1/31 / 2024.1.31 / 20240131）。 */
function dateSerialFromText(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const separated = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(trimmed);
  if (separated) return excelSerialFromParts(Number(separated[1]), Number(separated[2]), Number(separated[3]));
  if (/^\d{8}$/.test(trimmed)) {
    return excelSerialFromParts(Number(trimmed.slice(0, 4)), Number(trimmed.slice(4, 6)), Number(trimmed.slice(6)));
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  const date = new Date(parsed);
  return excelSerialFromParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** 日期参数：数字（序列号）或日期文本（Excel 语义）。 */
function dateSerialArg(evaluator: FormulaEvaluator, args: EvalArg[], index: number): number | FormulaErrorValue {
  const arg = args[index];
  if (arg === undefined) return ERR.value;
  const scalar = scalarOf(evaluator, arg);
  if (isFormulaError(scalar)) return scalar;
  if (typeof scalar === "number") return Math.trunc(scalar);
  if (typeof scalar === "string") {
    const serial = dateSerialFromText(scalar);
    if (serial !== undefined) return serial;
  }
  if (scalar === null) return 0;
  return ERR.value;
}

/** 星期几（0=周日 … 6=周六）。 */
function dayOfWeekSerial(serial: number): number {
  const parts = serialToParts(serial);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

/** 节假日列表（数字序列号或日期文本，可来自区域）；非法值报 #VALUE!。 */
function holidaySerialSet(evaluator: FormulaEvaluator, arg: EvalArg | undefined): Set<number> | FormulaErrorValue {
  const holidays = new Set<number>();
  if (arg === undefined) return holidays;
  for (const entry of flattenArgs(evaluator, [arg])) {
    const value = entry.value;
    if (value === null || value === "") continue;
    if (isFormulaError(value)) return value;
    if (typeof value === "number") {
      holidays.add(Math.trunc(value));
      continue;
    }
    if (typeof value === "string") {
      const serial = dateSerialFromText(value);
      if (serial === undefined) return ERR.value;
      holidays.add(serial);
      continue;
    }
    return ERR.value;
  }
  return holidays;
}

function fullYearsBetween(start: number, end: number): number {
  const a = serialToParts(start);
  const b = serialToParts(end);
  let years = b.year - a.year;
  if (b.month < a.month || (b.month === a.month && b.day < a.day)) years -= 1;
  return years;
}

function fullMonthsBetween(start: number, end: number): number {
  const a = serialToParts(start);
  const b = serialToParts(end);
  let months = (b.year - a.year) * 12 + (b.month - a.month);
  if (b.day < a.day) months -= 1;
  return months;
}

// DATEDIF：Excel 兼容 Y / M / D 三种单位（start > end 返回 #NUM!，未知单位 #NUM!）。
define("DATEDIF", 3, 3, (evaluator, args) => {
  const start = dateSerialArg(evaluator, args, 0);
  if (isFormulaError(start)) return start;
  const end = dateSerialArg(evaluator, args, 1);
  if (isFormulaError(end)) return end;
  const unit = textArg(evaluator, args, 2);
  if (isFormulaError(unit)) return unit;
  if (start > end) return ERR.num;
  const normalized = unit.trim().toUpperCase();
  if (normalized === "D") return end - start;
  if (normalized === "Y") return fullYearsBetween(start, end);
  if (normalized === "M") return fullMonthsBetween(start, end);
  return ERR.num;
});
define("DAYS", 2, 2, (evaluator, args) => {
  const end = dateSerialArg(evaluator, args, 0);
  if (isFormulaError(end)) return end;
  const start = dateSerialArg(evaluator, args, 1);
  if (isFormulaError(start)) return start;
  return end - start;
});
define("DATEVALUE", 1, 1, (evaluator, args) => {
  const text = textArg(evaluator, args, 0);
  if (isFormulaError(text)) return text;
  const serial = dateSerialFromText(text);
  return serial === undefined ? ERR.value : serial;
});
define("TIME", 3, 3, (evaluator, args) => {
  const hour = numberArg(evaluator, args, 0);
  if (isFormulaError(hour)) return hour;
  const minute = numberArg(evaluator, args, 1);
  if (isFormulaError(minute)) return minute;
  const second = numberArg(evaluator, args, 2);
  if (isFormulaError(second)) return second;
  const total = Math.trunc(hour) * 3_600 + Math.trunc(minute) * 60 + Math.trunc(second);
  if (total < 0) return ERR.num;
  return (total % 86_400) / 86_400;
});
define("WEEKNUM", 1, 2, (evaluator, args) => {
  const serial = dateSerialArg(evaluator, args, 0);
  if (isFormulaError(serial)) return serial;
  const mode = args[1] === undefined ? 1 : numberArg(evaluator, args, 1);
  if (isFormulaError(mode)) return mode;
  if (mode !== 1 && mode !== 2) return ERR.num;
  const parts = serialToParts(serial);
  const januaryFirst = excelSerialFromParts(parts.year, 1, 1);
  const januaryDay = dayOfWeekSerial(januaryFirst);
  const weekStartOffset = mode === 2 ? (januaryDay + 6) % 7 : januaryDay;
  const dayOfYear = serial - januaryFirst + 1;
  return Math.floor((dayOfYear + weekStartOffset - 1) / 7) + 1;
});
define("NETWORKDAYS", 2, 3, (evaluator, args) => {
  const start = dateSerialArg(evaluator, args, 0);
  if (isFormulaError(start)) return start;
  const end = dateSerialArg(evaluator, args, 1);
  if (isFormulaError(end)) return end;
  const holidays = holidaySerialSet(evaluator, args[2]);
  if (isFormulaError(holidays)) return holidays;
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  if (high - low > 36_525) return ERR.num;
  let count = 0;
  for (let serial = low; serial <= high; serial += 1) {
    const day = dayOfWeekSerial(serial);
    if (day === 0 || day === 6) continue;
    if (holidays.has(serial)) continue;
    count += 1;
  }
  return start <= end ? count : -count;
});
define("WORKDAY", 2, 3, (evaluator, args) => {
  const start = dateSerialArg(evaluator, args, 0);
  if (isFormulaError(start)) return start;
  const rawDays = numberArg(evaluator, args, 1);
  if (isFormulaError(rawDays)) return rawDays;
  const holidays = holidaySerialSet(evaluator, args[2]);
  if (isFormulaError(holidays)) return holidays;
  const step = rawDays >= 0 ? 1 : -1;
  let remaining = Math.abs(Math.trunc(rawDays));
  let serial = start;
  let guard = 0;
  while (remaining > 0) {
    serial += step;
    if (serial < 0 || serial > 2_958_465) return ERR.num;
    guard += 1;
    if (guard > 36_525) return ERR.num;
    const day = dayOfWeekSerial(serial);
    if (day === 0 || day === 6) continue;
    if (holidays.has(serial)) continue;
    remaining -= 1;
  }
  return serial;
});

// ------------------------------------------------------------------- lookup

function lookupValueText(value: FormulaValue): string {
  return formatDisplayValue(value).toLowerCase();
}

function matchIndexOf(
  evaluator: FormulaEvaluator,
  lookup: FormulaValue,
  range: RangeArg,
  mode: number,
  vertical: boolean,
): number | FormulaErrorValue {
  const length = vertical ? range.endRow - range.startRow + 1 : range.endCol - range.startCol + 1;
  const get = (index: number): FormulaValue =>
    vertical
      ? evaluator.cellValue(range.sheetId, range.startRow + index, range.startCol)
      : evaluator.cellValue(range.sheetId, range.startRow, range.startCol + index);

  if (mode === 0) {
    for (let index = 0; index < length; index += 1) {
      const candidate = get(index);
      if (isFormulaError(candidate)) return candidate;
      if (typeof lookup === "string" && lookup !== "") {
        const candidateText = lookupValueText(candidate);
        if (wildcardToRegExp(lookup).test(candidateText) || candidateText === lookup.toLowerCase()) {
          return index;
        }
      } else if (valuesEqual(candidate, lookup)) {
        return index;
      }
    }
    return ERR.na;
  }
  let best = -1;
  for (let index = 0; index < length; index += 1) {
    const candidate = get(index);
    if (isFormulaError(candidate)) return candidate;
    const order = compareValues(candidate, lookup);
    if (mode > 0) {
      if (order <= 0) best = index;
      else break;
    } else if (order >= 0) {
      best = index;
    } else {
      break;
    }
  }
  return best < 0 ? ERR.na : best;
}

function lookupFunction(
  evaluator: FormulaEvaluator,
  lookup: FormulaValue,
  range: RangeArg,
  indexNumber: number,
  mode: number,
  vertical: boolean,
): FormulaValue {
  const found = matchIndexOf(evaluator, lookup, range, mode, vertical);
  if (isFormulaError(found)) return found;
  if (vertical) {
    if (indexNumber < 1 || range.startCol + indexNumber - 1 > range.endCol) return ERR.ref;
    return evaluator.cellValue(range.sheetId, range.startRow + found, range.startCol + indexNumber - 1);
  }
  if (indexNumber < 1 || range.startRow + indexNumber - 1 > range.endRow) return ERR.ref;
  return evaluator.cellValue(range.sheetId, range.startRow + indexNumber - 1, range.startCol + found);
}

define("VLOOKUP", 3, 4, (evaluator, args) => {
  const lookup = scalarOf(evaluator, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const range = matrixOf(evaluator, args[1]);
  if (isFormulaError(range)) return range;
  const index = numberArg(evaluator, args, 2);
  if (isFormulaError(index)) return index;
  const approximate = args[3] === undefined ? true : boolArg(evaluator, args, 3);
  if (isFormulaError(approximate)) return approximate;
  return lookupFunction(evaluator, lookup, range, Math.trunc(index), approximate ? 1 : 0, true);
});
define("HLOOKUP", 3, 4, (evaluator, args) => {
  const lookup = scalarOf(evaluator, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const range = matrixOf(evaluator, args[1]);
  if (isFormulaError(range)) return range;
  const index = numberArg(evaluator, args, 2);
  if (isFormulaError(index)) return index;
  const approximate = args[3] === undefined ? true : boolArg(evaluator, args, 3);
  if (isFormulaError(approximate)) return approximate;
  return lookupFunction(evaluator, lookup, range, Math.trunc(index), approximate ? 1 : 0, false);
});
define("XLOOKUP", 3, 6, (evaluator, args) => {
  const lookup = scalarOf(evaluator, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const lookupRange = matrixOf(evaluator, args[1]);
  if (isFormulaError(lookupRange)) return lookupRange;
  const returnRange = matrixOf(evaluator, args[2]);
  if (isFormulaError(returnRange)) return returnRange;
  const notFound: FormulaValue = args[3] === undefined ? ERR.na : scalarOf(evaluator, args[3]);
  const rawMatchMode = args[4] === undefined ? 0 : numberArg(evaluator, args, 4);
  if (isFormulaError(rawMatchMode)) return rawMatchMode;
  const rawSearchMode = args[5] === undefined ? 1 : numberArg(evaluator, args, 5);
  if (isFormulaError(rawSearchMode)) return rawSearchMode;
  const isVertical = lookupRange.startCol === lookupRange.endCol;
  if (!isVertical && lookupRange.startRow !== lookupRange.endRow) return ERR.na;
  const lookupLength = isVertical
    ? lookupRange.endRow - lookupRange.startRow + 1
    : lookupRange.endCol - lookupRange.startCol + 1;
  const lookupAt = (index: number): FormulaValue =>
    isVertical
      ? evaluator.cellValue(lookupRange.sheetId, lookupRange.startRow + index, lookupRange.startCol)
      : evaluator.cellValue(lookupRange.sheetId, lookupRange.startRow, lookupRange.startCol + index);

  const matchMode = Math.trunc(rawMatchMode) === 2 ? 0 : Math.trunc(rawMatchMode);
  let found = -1;
  if (matchMode === 0) {
    const order: number[] = [];
    for (let index = 0; index < lookupLength; index += 1) order.push(index);
    if (Math.trunc(rawSearchMode) === -1) order.reverse();
    for (const index of order) {
      const candidate = lookupAt(index);
      if (isFormulaError(candidate)) return candidate;
      const matched =
        typeof lookup === "string" && lookup !== ""
          ? wildcardToRegExp(rawMatchMode === 2 ? lookup : lookup).test(formatDisplayValue(candidate)) ||
            formatDisplayValue(candidate).toLowerCase() === lookup.toLowerCase()
          : valuesEqual(candidate, lookup);
      if (matched) {
        found = index;
        break;
      }
    }
  } else {
    let best = -1;
    for (let index = 0; index < lookupLength; index += 1) {
      const candidate = lookupAt(index);
      if (isFormulaError(candidate)) return candidate;
      const order = compareValues(candidate, lookup);
      if (matchMode === -1) {
        if (order <= 0 && (best < 0 || compareValues(candidate, lookupAt(best)) >= 0)) best = index;
      } else if (order >= 0 && (best < 0 || compareValues(candidate, lookupAt(best)) <= 0)) {
        best = index;
      }
    }
    found = best;
  }
  if (found < 0) return notFound;
  const position = Math.trunc(rawSearchMode) === -1 ? lookupLength - 1 - found : found;
  const returnLength =
    returnRange.startCol === returnRange.endCol
      ? returnRange.endRow - returnRange.startRow + 1
      : returnRange.endCol - returnRange.startCol + 1;
  if (returnLength < lookupLength) return ERR.ref;
  return returnRange.startCol === returnRange.endCol
    ? evaluator.cellValue(returnRange.sheetId, returnRange.startRow + position, returnRange.startCol)
    : evaluator.cellValue(returnRange.sheetId, returnRange.startRow, returnRange.startCol + position);
});
define("INDEX", 2, 3, (evaluator, args) => {
  const range = matrixOf(evaluator, args[0]);
  if (isFormulaError(range)) return range;
  const rowIndex = numberArg(evaluator, args, 1);
  if (isFormulaError(rowIndex)) return rowIndex;
  const colIndexArg = args[2] === undefined ? 1 : numberArg(evaluator, args, 2);
  if (isFormulaError(colIndexArg)) return colIndexArg;
  if (rowIndex < 1 || colIndexArg < 1) return ERR.value;
  const targetRow = range.startRow + Math.trunc(rowIndex) - 1;
  const targetCol = range.startCol + Math.trunc(colIndexArg) - 1;
  if (targetRow > range.endRow || targetCol > range.endCol) return ERR.ref;
  return evaluator.cellValue(range.sheetId, targetRow, targetCol);
});
define("MATCH", 2, 3, (evaluator, args) => {
  const lookup = scalarOf(evaluator, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const range = matrixOf(evaluator, args[1]);
  if (isFormulaError(range)) return range;
  const mode = args[2] === undefined ? 1 : numberArg(evaluator, args, 2);
  if (isFormulaError(mode)) return mode;
  const vertical = range.startCol === range.endCol;
  if (!vertical && range.startRow !== range.endRow) return ERR.na;
  const found = matchIndexOf(evaluator, lookup, range, Math.trunc(mode), vertical);
  return isFormulaError(found) ? found : found + 1;
});
// Batch 3：查找扩充（LOOKUP 向量/数组形式、XMATCH）。
define("LOOKUP", 2, 3, (evaluator, args) => {
  const lookup = scalarOf(evaluator, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const array = matrixOf(evaluator, args[1]);
  if (isFormulaError(array)) return array;
  const rows = array.endRow - array.startRow + 1;
  const cols = array.endCol - array.startCol + 1;
  let searchRange: RangeArg;
  let resultRange: RangeArg;
  if (args[2] !== undefined) {
    const result = matrixOf(evaluator, args[2]);
    if (isFormulaError(result)) return result;
    const resultRows = result.endRow - result.startRow + 1;
    const resultCols = result.endCol - result.startCol + 1;
    const vertical = cols === 1 && resultCols === 1;
    const horizontal = rows === 1 && resultRows === 1;
    if (!vertical && !horizontal) return ERR.na;
    if (vertical ? resultRows !== rows : resultCols !== cols) return ERR.na;
    searchRange = array;
    resultRange = result;
  } else if (cols > rows) {
    // 数组形式：列数多于行数时在首行查找、返回最后一行。
    searchRange = { ...array, endRow: array.startRow };
    resultRange = { ...array, startRow: array.endRow };
  } else {
    searchRange = { ...array, endCol: array.startCol };
    resultRange = { ...array, startCol: array.endCol };
  }
  const length = Math.max(searchRange.endRow - searchRange.startRow + 1, searchRange.endCol - searchRange.startCol + 1);
  const searchVertical = searchRange.startCol === searchRange.endCol;
  const getSearch = (index: number): FormulaValue =>
    searchVertical
      ? evaluator.cellValue(searchRange.sheetId, searchRange.startRow + index, searchRange.startCol)
      : evaluator.cellValue(searchRange.sheetId, searchRange.startRow, searchRange.startCol + index);
  let best = -1;
  for (let index = 0; index < length; index += 1) {
    const candidate = getSearch(index);
    if (isFormulaError(candidate)) return candidate;
    if (compareValues(candidate, lookup) <= 0) best = index;
  }
  if (best < 0) return ERR.na;
  const resultVertical = resultRange.startCol === resultRange.endCol;
  return resultVertical
    ? evaluator.cellValue(resultRange.sheetId, resultRange.startRow + best, resultRange.startCol)
    : evaluator.cellValue(resultRange.sheetId, resultRange.startRow, resultRange.startCol + best);
});
define("XMATCH", 2, 4, (evaluator, args) => {
  const lookup = scalarOf(evaluator, args[0]);
  if (isFormulaError(lookup)) return lookup;
  const array = matrixOf(evaluator, args[1]);
  if (isFormulaError(array)) return array;
  const rows = array.endRow - array.startRow + 1;
  const cols = array.endCol - array.startCol + 1;
  if (rows > 1 && cols > 1) return ERR.value;
  const vertical = cols === 1;
  const length = Math.max(rows, cols);
  const rawMatchMode = args[2] === undefined ? 0 : numberArg(evaluator, args, 2);
  if (isFormulaError(rawMatchMode)) return rawMatchMode;
  const rawSearchMode = args[3] === undefined ? 1 : numberArg(evaluator, args, 3);
  if (isFormulaError(rawSearchMode)) return rawSearchMode;
  const matchMode = Math.trunc(rawMatchMode);
  const searchMode = Math.trunc(rawSearchMode);
  if (![0, -1, 1, 2].includes(matchMode)) return ERR.value;
  if (searchMode !== 1 && searchMode !== -1) return ERR.value;
  const get = (index: number): FormulaValue =>
    vertical
      ? evaluator.cellValue(array.sheetId, array.startRow + index, array.startCol)
      : evaluator.cellValue(array.sheetId, array.startRow, array.startCol + index);
  const order: number[] = [];
  for (let index = 0; index < length; index += 1) order.push(index);
  if (searchMode === -1) order.reverse();
  const matches = (candidate: FormulaValue): boolean => {
    if (matchMode === 2) {
      return typeof lookup === "string" && typeof candidate === "string"
        ? wildcardToRegExp(lookup).test(candidate)
        : valuesEqual(candidate, lookup);
    }
    return valuesEqual(candidate, lookup);
  };
  let bestExact = -1;
  let bestSmaller = -1;
  let bestLarger = -1;
  for (const index of order) {
    const candidate = get(index);
    if (isFormulaError(candidate)) return candidate;
    if (matches(candidate)) {
      bestExact = index;
      break;
    }
    const orderDelta = compareNumericIndex(candidate, lookup);
    if (orderDelta < 0) bestSmaller = index;
    if (orderDelta > 0 && bestLarger < 0) bestLarger = index;
  }
  const found = bestExact >= 0 ? bestExact : matchMode === -1 ? bestSmaller : matchMode === 1 ? bestLarger : -1;
  return found < 0 ? ERR.na : found + 1;
});

/** XMATCH 近似匹配用：候选 < 查找值返回 -1，> 返回 1，相等 0。 */
function compareNumericIndex(candidate: FormulaValue, lookup: FormulaValue): number {
  return compareValues(candidate, lookup);
}

define(
  "CHOOSE",
  2,
  Infinity,
  () => ERR.value,
  (evaluator, nodes, context) => {
    const index = toNumberValue(evaluator, evaluator.evalNode(nodes[0], context));
    if (isFormulaError(index)) return index;
    const position = Math.trunc(index);
    if (position < 1 || position >= nodes.length) return ERR.value;
    return scalarOf(evaluator, evaluator.evalNode(nodes[position], context));
  },
);
define("ROW", 0, 1, (evaluator, args, context) => {
  if (!args.length) return context.row + 1;
  const arg = args[0];
  if (isRefArg(arg)) return arg.row + 1;
  if (isRangeArg(arg)) return arg.startRow + 1;
  if (isFormulaError(arg)) return arg;
  return ERR.value;
});
define("COLUMN", 0, 1, (evaluator, args, context) => {
  if (!args.length) return context.col + 1;
  const arg = args[0];
  if (isRefArg(arg)) return arg.col + 1;
  if (isRangeArg(arg)) return arg.startCol + 1;
  if (isFormulaError(arg)) return arg;
  return ERR.value;
});
define("ROWS", 1, 1, (evaluator, args) => {
  const range = matrixOf(evaluator, args[0]);
  return isFormulaError(range) ? range : range.endRow - range.startRow + 1;
});
define("COLUMNS", 1, 1, (evaluator, args) => {
  const range = matrixOf(evaluator, args[0]);
  return isFormulaError(range) ? range : range.endCol - range.startCol + 1;
});

// ------------------------------------------------------ conditional aggregate

function conditionalSum(
  evaluator: FormulaEvaluator,
  sumRange: RangeArg,
  criteriaRanges: Array<{ range: RangeArg; criteria: FormulaValue }>,
  mode: "sum" | "count" | "average",
): FormulaValue {
  const rows = sumRange.endRow - sumRange.startRow + 1;
  const cols = sumRange.endCol - sumRange.startCol + 1;
  let total = 0;
  let count = 0;
  for (let rowOffset = 0; rowOffset < rows; rowOffset += 1) {
    for (let colOffset = 0; colOffset < cols; colOffset += 1) {
      let matched = true;
      for (const pair of criteriaRanges) {
        const value = evaluator.cellValue(
          pair.range.sheetId,
          pair.range.startRow + rowOffset,
          pair.range.startCol + colOffset,
        );
        if (isFormulaError(value)) return value;
        if (!matchesCriteria(value, pair.criteria)) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const cellValue = evaluator.cellValue(sumRange.sheetId, sumRange.startRow + rowOffset, sumRange.startCol + colOffset);
      if (isFormulaError(cellValue)) return cellValue;
      if (mode === "count") {
        count += 1;
        continue;
      }
      if (typeof cellValue === "number" && Number.isFinite(cellValue)) {
        total += cellValue;
        count += 1;
      }
    }
  }
  if (mode === "count") return count;
  if (mode === "average") return count ? total / count : ERR.div0;
  return total;
}

function criteriaPair(evaluator: FormulaEvaluator, args: EvalArg[], index: number): { range: RangeArg; criteria: FormulaValue } | FormulaErrorValue {
  const range = matrixOf(evaluator, args[index]);
  if (isFormulaError(range)) return range;
  const criteria = scalarOf(evaluator, args[index + 1]);
  return { range, criteria };
}

define("SUMIF", 2, 3, (evaluator, args) => {
  const criteriaRange = matrixOf(evaluator, args[0]);
  if (isFormulaError(criteriaRange)) return criteriaRange;
  const criteria = scalarOf(evaluator, args[1]);
  const sumRange = args[2] === undefined ? criteriaRange : matrixOf(evaluator, args[2]);
  if (isFormulaError(sumRange)) return sumRange;
  return conditionalSum(evaluator, { ...sumRange, endRow: sumRange.startRow + (criteriaRange.endRow - criteriaRange.startRow), endCol: sumRange.startCol + (criteriaRange.endCol - criteriaRange.startCol) }, [{ range: criteriaRange, criteria }], "sum");
});
define("COUNTIF", 2, 2, (evaluator, args) => {
  const criteriaRange = matrixOf(evaluator, args[0]);
  if (isFormulaError(criteriaRange)) return criteriaRange;
  const criteria = scalarOf(evaluator, args[1]);
  return conditionalSum(evaluator, criteriaRange, [{ range: criteriaRange, criteria }], "count");
});
define("AVERAGEIF", 2, 3, (evaluator, args) => {
  const criteriaRange = matrixOf(evaluator, args[0]);
  if (isFormulaError(criteriaRange)) return criteriaRange;
  const criteria = scalarOf(evaluator, args[1]);
  const averageRange = args[2] === undefined ? criteriaRange : matrixOf(evaluator, args[2]);
  if (isFormulaError(averageRange)) return averageRange;
  return conditionalSum(
    evaluator,
    {
      ...averageRange,
      endRow: averageRange.startRow + (criteriaRange.endRow - criteriaRange.startRow),
      endCol: averageRange.startCol + (criteriaRange.endCol - criteriaRange.startCol),
    },
    [{ range: criteriaRange, criteria }],
    "average",
  );
});
function multiCriteria(
  evaluator: FormulaEvaluator,
  args: EvalArg[],
  mode: "sum" | "count" | "average",
): FormulaValue {
  // COUNTIFS 没有独立的求和区域，第一个参数就是条件区域；SUMIFS/AVERAGEIFS 的
  // 第一个参数是求和/平均区域，条件对从第二个参数开始。
  const firstPairIndex = mode === "count" ? 0 : 1;
  const valueRangeArg = mode === "count" ? args[0] : args[0];
  const valueRange = matrixOf(evaluator, valueRangeArg);
  if (isFormulaError(valueRange)) return valueRange;
  const pairs: Array<{ range: RangeArg; criteria: FormulaValue }> = [];
  for (let index = firstPairIndex; index + 1 < args.length; index += 2) {
    const pair = criteriaPair(evaluator, args, index);
    if (isFormulaError(pair)) return pair;
    pairs.push(pair);
  }
  if (!pairs.length) return ERR.value;
  const criteriaRange = pairs[0].range;
  const aggregateRange: RangeArg = {
    ...valueRange,
    endRow: Math.min(valueRange.endRow, valueRange.startRow + (criteriaRange.endRow - criteriaRange.startRow)),
    endCol: Math.min(valueRange.endCol, valueRange.startCol + (criteriaRange.endCol - criteriaRange.startCol)),
  };
  return conditionalSum(evaluator, aggregateRange, pairs, mode);
}
define("SUMIFS", 3, Infinity, (evaluator, args) => multiCriteria(evaluator, args, "sum"));
define("COUNTIFS", 2, Infinity, (evaluator, args) => multiCriteria(evaluator, args, "count"));
define("AVERAGEIFS", 3, Infinity, (evaluator, args) => multiCriteria(evaluator, args, "average"));
define("SUMPRODUCT", 1, Infinity, (evaluator, args) => {
  const matrices: RangeArg[] = [];
  for (const arg of args) {
    const matrix = matrixOf(evaluator, arg);
    if (isFormulaError(matrix)) return matrix;
    matrices.push(matrix);
  }
  const rows = matrices[0].endRow - matrices[0].startRow + 1;
  const cols = matrices[0].endCol - matrices[0].startCol + 1;
  for (const matrix of matrices) {
    const matrixRows = matrix.endRow - matrix.startRow + 1;
    const matrixCols = matrix.endCol - matrix.startCol + 1;
    const broadcast = matrixRows === 1 && matrixCols === 1;
    if (!broadcast && (matrixRows !== rows || matrixCols !== cols)) return ERR.value;
  }
  let total = 0;
  for (let rowOffset = 0; rowOffset < rows; rowOffset += 1) {
    for (let colOffset = 0; colOffset < cols; colOffset += 1) {
      let product = 1;
      for (const matrix of matrices) {
        const value = matrixCell(
          evaluator,
          matrix,
          matrix.endRow === matrix.startRow && matrix.endCol === matrix.startCol ? 0 : rowOffset,
          matrix.endRow === matrix.startRow && matrix.endCol === matrix.startCol ? 0 : colOffset,
        );
        if (isFormulaError(value)) return value;
        if (typeof value !== "number") product = 0;
        else product *= value;
      }
      total += product;
    }
  }
  return total;
});
define("MEDIAN", 0, Infinity, (evaluator, args) => {
  const { numbers, error } = sortableNumbers(evaluator, args);
  if (error) return error;
  if (!numbers.length) return ERR.num;
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
});
function kthLargest(evaluator: FormulaEvaluator, args: EvalArg[], direction: "large" | "small"): FormulaValue {
  const { numbers, error } = sortableNumbers(evaluator, [args[0]]);
  if (error) return error;
  const index = numberArg(evaluator, args, 1);
  if (isFormulaError(index)) return index;
  const position = Math.trunc(index);
  if (position < 1 || position > numbers.length) return ERR.num;
  const sorted = [...numbers].sort((a, b) => (direction === "large" ? b - a : a - b));
  return sorted[position - 1];
}
define("LARGE", 2, 2, (evaluator, args) => kthLargest(evaluator, args, "large"));
define("SMALL", 2, 2, (evaluator, args) => kthLargest(evaluator, args, "small"));
define("RANK", 2, 3, (evaluator, args) => {
  const number = numberArg(evaluator, args, 0);
  if (isFormulaError(number)) return number;
  const { numbers, error } = sortableNumbers(evaluator, [args[1]]);
  if (error) return error;
  const order = args[2] === undefined ? 0 : numberArg(evaluator, args, 2);
  if (isFormulaError(order)) return order;
  const sorted = [...numbers].sort((a, b) => (order === 0 ? b - a : a - b));
  const position = sorted.indexOf(number);
  return position < 0 ? ERR.na : position + 1;
});

// --------------------------------------- dynamic arrays（Batch 5 动态数组）
//
// 这些函数返回矩阵（FormulaMatrix），由引擎 spill 到锚点右侧/下方。
// UNIQUE / SORT / FILTER / SEQUENCE 的语义对齐 Excel/飞书；矩阵列数上限
// MAX_ARRAY_COLUMNS，SEQUENCE 单次最多 MAX_ARRAY_CELLS 个元素（超出 #NUM!）。

/** 把函数参数转成矩阵（区域 / 动态数组结果 / 标量）；列数超限返回 #VALUE!。 */
function dynamicMatrixArg(evaluator: FormulaEvaluator, arg: EvalArg | undefined): FormulaValue[][] | FormulaErrorValue {
  if (arg === undefined) return ERR.value;
  const matrix = matrixFromArg(evaluator, arg);
  if (isFormulaError(matrix)) return matrix;
  const rows = matrix.length;
  const cols = rows ? Math.max(...matrix.map((line) => line.length)) : 0;
  if (!rows || !cols) return ERR.value;
  if (cols > MAX_ARRAY_COLUMNS || rows * cols > MAX_ARRAY_CELLS) return ERR.value;
  return normalizeMatrix(matrix);
}

/** 行去重 key：按单元格类型 + 值序列化，避免 1 与 "1" 被判成同一行。 */
function matrixRowKey(row: FormulaValue[]): string {
  return row
    .map((value) => {
      if (value === null) return "n:";
      if (isFormulaError(value)) return `e:${value.code}`;
      if (typeof value === "number") return `d:${value}`;
      if (typeof value === "boolean") return `b:${value ? 1 : 0}`;
      return `s:${value}`;
    })
    .join("\u0001");
}

define("UNIQUE", 1, 1, (evaluator, args) => {
  const matrix = dynamicMatrixArg(evaluator, args[0]);
  if (isFormulaError(matrix)) return matrix;
  const seen = new Set<string>();
  const rows: FormulaValue[][] = [];
  for (const row of matrix) {
    const key = matrixRowKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push([...row]);
  }
  return matrixValue(rows);
});

define("SORT", 1, 3, (evaluator, args) => {
  const matrix = dynamicMatrixArg(evaluator, args[0]);
  if (isFormulaError(matrix)) return matrix;
  const cols = matrix[0]?.length ?? 0;
  if (cols > MAX_ARRAY_COLUMNS) return ERR.value;
  let index = args[1] === undefined ? 1 : numberArg(evaluator, args, 1, 1);
  if (isFormulaError(index)) return index;
  const sortIndex = Math.trunc(index);
  if (sortIndex < 1 || sortIndex > cols) return ERR.value;
  let ascending = true;
  if (args[2] !== undefined) {
    const order = boolArg(evaluator, args, 2, true);
    if (isFormulaError(order)) return order;
    ascending = order;
  }
  const sortColumn = sortIndex - 1;
  const indexed = matrix.map((row, position) => ({ row, position }));
  indexed.sort((left, right) => {
    const a = left.row[sortColumn] ?? null;
    const b = right.row[sortColumn] ?? null;
    // 空白始终排在最后（与 Excel 一致，升/降序都一样）。
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    const order = compareValues(a, b);
    if (order === 0) return left.position - right.position;
    return ascending ? order : -order;
  });
  return matrixValue(indexed.map((entry) => [...entry.row]));
});

define("FILTER", 2, 3, (evaluator, args) => {
  const matrix = dynamicMatrixArg(evaluator, args[0]);
  if (isFormulaError(matrix)) return matrix;
  const condition = dynamicMatrixArg(evaluator, args[1]);
  if (isFormulaError(condition)) return condition;
  const rows = matrix.length;
  const cols = matrix[0]?.length ?? 0;
  const condRows = condition.length;
  const condCols = condition[0]?.length ?? 0;
  if (condRows !== rows) return ERR.value;
  if (condCols !== 1 && condCols !== cols) return ERR.value;
  const kept: FormulaValue[][] = [];
  for (let row = 0; row < rows; row += 1) {
    let include = true;
    for (let col = 0; col < condCols; col += 1) {
      const value = condition[row]?.[col] ?? null;
      if (isFormulaError(value)) return value;
      if (!truthiness(value)) {
        include = false;
        break;
      }
    }
    if (include) kept.push([...(matrix[row] ?? [])]);
  }
  if (kept.length) return matrixValue(kept);
  if (args[2] !== undefined) {
    const fallback = scalarOf(evaluator, args[2]);
    return isFormulaError(fallback) ? fallback : matrixValue([[fallback]]);
  }
  // Excel 对空结果返回 #CALC!；本引擎错误码集合没有 #CALC!，用 #N/A 表达「无匹配」。
  return ERR.na;
});

define("SEQUENCE", 1, 4, (evaluator, args) => {
  const rawRows = numberArg(evaluator, args, 0);
  if (isFormulaError(rawRows)) return rawRows;
  const rows = Math.trunc(rawRows);
  const rawCols = args[1] === undefined ? 1 : numberArg(evaluator, args, 1, 1);
  if (isFormulaError(rawCols)) return rawCols;
  const cols = Math.trunc(rawCols);
  if (rows < 1 || cols < 1 || rows > MAX_ROW_COUNT || cols > MAX_ARRAY_COLUMNS) return ERR.num;
  if (rows * cols > MAX_ARRAY_CELLS) return ERR.num;
  const start = args[2] === undefined ? 1 : numberArg(evaluator, args, 2, 1);
  if (isFormulaError(start)) return start;
  const step = args[3] === undefined ? 1 : numberArg(evaluator, args, 3, 1);
  if (isFormulaError(step)) return step;
  const matrix: FormulaValue[][] = [];
  let value = start;
  for (let row = 0; row < rows; row += 1) {
    const line: FormulaValue[] = [];
    for (let col = 0; col < cols; col += 1) {
      line.push(value);
      value += step;
    }
    matrix.push(line);
  }
  return matrixValue(matrix);
});

// 供测试 / 文档使用的函数清单
export function supportedFunctions(): string[] {
  return [...FUNCTIONS.keys()].sort();
}

/** 函数是否已实现（公式校验面板的「未知函数」检查用）。 */
export function isSupportedFunction(name: string): boolean {
  return FUNCTIONS.has(name.toUpperCase());
}
