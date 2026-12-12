/**
 * 在线表格 — 查找 / 替换纯逻辑（Batch 15，v0.30.0）。
 *
 * 对标飞书电子表格的「查找替换」：支持正则表达式、区域限定、区分大小写、
 * 整单元格匹配；替换支持全部/逐个、正则捕获组（`$1`）、字面量转义。
 *
 * 设计约束：
 *   - **纯函数**：不依赖数据库 / revision / Express，输入 `WorkbookContent`，
 *     `findMatches` 只读，`replaceMatches` 返回新的工作簿（不修改入参）；
 *   - 匹配上限 `FIND_MATCH_LIMIT = 500`，命中上限之外用 `truncated` 标记；
 *   - 非法正则返回 `{ ok: false, error }`（中文），由 service 转成 HTTP 400；
 *   - 公式单元格可命中（按公式原文 / 计算后的显示值），但**替换跳过公式**，与旧行为一致。
 */
import { cellKey, parseCellRef, parseSheetRange, type CellRange, type SheetTab, type WorkbookContent } from "./model.js";
import { createEvaluator } from "./formula.js";

/** 单次查找/替换最多返回的命中的单元格数（对标飞书的匹配上限）。 */
export const FIND_MATCH_LIMIT = 500;
/** 单次查找最多扫描的单元格数：防止超大工作簿把一次查找拖慢。 */
export const MAX_FIND_SCAN_CELLS = 60_000;
/** 查找词 / 正则长度上限。 */
export const MAX_FIND_QUERY_LENGTH = 200;
/** 替换文本长度上限。 */
export const MAX_REPLACE_TEXT_LENGTH = 2_000;
/** 单个单元格内最多统计的出现次数（避免病态正则/超长文本）。 */
const MAX_OCCURRENCES_PER_CELL = 1_000;

export interface FindQueryOptions {
  /** true 时把 query 当作 JS 正则（非法正则返回错误）。 */
  regex?: unknown;
  /** true 区分大小写（缺省 false，与旧版行为兼容）。 */
  caseSensitive?: unknown;
  /** true 时整单元格内容必须完全匹配。 */
  wholeCell?: unknown;
  /** 限定区域（A1:D20 / Sheet1!A1:D20；整行整列也可）。 */
  range?: unknown;
  /** 限定工作表（id 或名称）。 */
  sheetId?: unknown;
}

export interface NormalizedFindOptions {
  regex: boolean;
  caseSensitive: boolean;
  wholeCell: boolean;
  range?: string;
  sheetId?: string;
}

/** 命中的单个单元格。matchText 是实际命中的文本（保留原始大小写）。 */
export interface FindMatch {
  sheetId: string;
  sheetName: string;
  ref: string;
  /** 单元格原始输入（公式原文按 "=..."）。 */
  input: string;
  /** 计算后的显示值（公式结果 / 数字格式渲染）。 */
  display: string;
  /** 显示值别名（Agent / HTTP 调用方习惯用 value 读取命中内容）。 */
  value: string;
  formula?: string;
  /** 实际命中的文本（原始大小写）。 */
  matchText: string;
  /** 首次命中在命中字段中的字符偏移。 */
  index: number;
  /** 该单元格内命中的出现次数。 */
  occurrences: number;
  /** 命中的是原始输入还是计算显示值。 */
  matchIn: "input" | "display";
}

export interface FindEngineResult {
  ok: boolean;
  error?: string;
  options: NormalizedFindOptions;
  matches: FindMatch[];
  /** 命中的单元格数（= matches.length）。 */
  total: number;
  /** 命中的总出现次数（一个单元格内多次命中会累加）。 */
  occurrences: number;
  /** 是否因为达到上限而截断。 */
  truncated: boolean;
}

export interface ReplaceCellResult {
  sheetId: string;
  sheetName: string;
  ref: string;
  before: string;
  after: string;
}

export interface ReplaceEngineOptions extends FindQueryOptions {
  /** true 替换全部命中；缺省 false 只替换第一处。 */
  all?: unknown;
  /** 只替换指定单元格（A1；单格命中时用于「逐个替换」）。 */
  ref?: unknown;
}

export interface ReplaceEngineResult {
  ok: boolean;
  error?: string;
  options: NormalizedFindOptions;
  /** 替换后的新工作簿（无命中时原样返回入参，不修改）。 */
  workbook: WorkbookContent;
  replacedCells: number;
  replacedOccurrences: number;
  /** 命中但因是公式而被跳过的单元格数。 */
  skippedFormulas: number;
  truncated: boolean;
  cells: ReplaceCellResult[];
}

function flagOf(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string" && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase())) return true;
  return false;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim().slice(0, max);
}

/** 归一化查找选项（未知字段忽略；布尔支持 true / "1" / "true"）。 */
export function normalizeFindOptions(options: FindQueryOptions | undefined): NormalizedFindOptions {
  const record = options && typeof options === "object" ? options : {};
  const range = cleanText(record.range, 100);
  const sheetId = cleanText(record.sheetId, 80);
  return {
    regex: flagOf(record.regex),
    caseSensitive: flagOf(record.caseSensitive),
    wholeCell: flagOf(record.wholeCell),
    ...(range ? { range } : {}),
    ...(sheetId ? { sheetId } : {}),
  };
}

/** 中文摘要（HTTP / 工具结果共用，例如「正则 · 区分大小写 · 整格 · 区域 A1:D9」）。 */
export function describeFindOptions(options: NormalizedFindOptions): string {
  const labels: string[] = [];
  if (options.regex) labels.push("正则");
  if (options.caseSensitive) labels.push("区分大小写");
  if (options.wholeCell) labels.push("整格");
  if (options.range) labels.push(`区域 ${options.range}`);
  return labels.join(" · ");
}

interface CompiledPattern {
  /** 字面量模式的转义正则（统一走正则扫描，便于替换与转义一致）。 */
  regex: RegExp;
  literal: boolean;
}

function compilePattern(query: string, options: NormalizedFindOptions): { ok: true; pattern: CompiledPattern } | { ok: false; error: string } {
  const flags = options.caseSensitive ? "g" : "gi";
  if (options.regex) {
    try {
      return { ok: true, pattern: { regex: new RegExp(query, flags), literal: false } };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `正则表达式无效：${detail}` };
    }
  }
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return { ok: true, pattern: { regex: new RegExp(escaped, flags), literal: true } };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `查找内容无效：${detail}` };
  }
}

interface TextMatch {
  index: number;
  matchText: string;
  occurrences: number;
}

/** 在单个文本里收集命中（正则统一处理；整格模式要求完整覆盖）。 */
function collectTextMatches(text: string, pattern: CompiledPattern, wholeCell: boolean): TextMatch | undefined {
  if (!text) return undefined;
  const regex = pattern.regex;
  regex.lastIndex = 0;
  let first: RegExpExecArray | null = null;
  let occurrences = 0;
  let guard = 0;
  while (guard < MAX_OCCURRENCES_PER_CELL) {
    guard += 1;
    const match = regex.exec(text);
    if (!match) break;
    if (wholeCell) {
      if (match.index === 0 && match[0].length === text.length) {
        return { index: 0, matchText: match[0], occurrences: 1 };
      }
      // 整格模式下不完整覆盖的命中不是有效命中；继续找下一个起点。
      if (match[0].length === 0) regex.lastIndex += 1;
      else if (regex.lastIndex <= match.index) regex.lastIndex = match.index + 1;
      continue;
    }
    first = first ?? match;
    occurrences += 1;
    if (match[0].length === 0) regex.lastIndex += 1;
  }
  if (!first) return undefined;
  return { index: first.index, matchText: first[0], occurrences };
}

/** 解析区域选项：返回每张工作表各自的裁剪区域（区域带表前缀时只返回该表）。 */
function resolveScope(
  workbook: WorkbookContent,
  options: NormalizedFindOptions,
): { ok: true; sheets: Array<{ sheet: SheetTab; range?: CellRange }> } | { ok: false; error: string } {
  let sheets: SheetTab[] = workbook.sheets;
  if (options.sheetId) {
    const target = workbook.sheets.find(
      (sheet) => sheet.id === options.sheetId || sheet.name.toLowerCase() === options.sheetId!.toLowerCase(),
    );
    if (!target) return { ok: false, error: `工作表不存在：${options.sheetId}` };
    sheets = [target];
  }
  if (!options.range) return { ok: true, sheets: sheets.map((sheet) => ({ sheet })) };
  const sheetNames = workbook.sheets.map((sheet) => sheet.name);
  const parsed = parseSheetRange(options.range, {
    rowCount: Math.max(1, ...workbook.sheets.map((sheet) => sheet.rowCount)),
    colCount: Math.max(1, ...workbook.sheets.map((sheet) => sheet.colCount)),
    sheetNames,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return { ok: false, error: `查找区域无效：${parsed.error}` };
  const named = parsed.range.sheet;
  if (named) {
    const matched = workbook.sheets.find((sheet) => sheet.name.toLowerCase() === named.toLowerCase());
    if (!matched) return { ok: false, error: `工作表不存在：${named}` };
    if (options.sheetId) {
      const scoped = sheets[0];
      if (scoped.id !== matched.id) return { ok: false, error: "查找区域的工作表与 sheetId 不一致" };
    }
    return { ok: true, sheets: [{ sheet: matched, range: clipRange(parsed.range, matched) }] };
  }
  return {
    ok: true,
    sheets: sheets.map((sheet) => ({ sheet, range: clipRange(parsed.range, sheet) })),
  };
}

function clipRange(range: CellRange, sheet: SheetTab): CellRange | undefined {
  const startRow = Math.max(0, range.startRow);
  const endRow = Math.min(sheet.rowCount - 1, range.endRow);
  const startCol = Math.max(0, range.startCol);
  const endCol = Math.min(sheet.colCount - 1, range.endCol);
  if (startRow > endRow || startCol > endCol) return undefined;
  return { startRow, endRow, startCol, endCol };
}

/**
 * 在工作簿里查找（纯函数，不写库、不推进 revision）。
 * 命中上限 `FIND_MATCH_LIMIT`；非法正则返回 `ok:false` + 中文 error。
 */
export function findMatches(workbook: WorkbookContent, query: unknown, options?: FindQueryOptions): FindEngineResult {
  const normalized = normalizeFindOptions(options);
  const empty: FindEngineResult = {
    ok: false,
    options: normalized,
    matches: [],
    total: 0,
    occurrences: 0,
    truncated: false,
  };
  const needle = cleanText(query, MAX_FIND_QUERY_LENGTH);
  if (!needle) return { ...empty, error: "请输入要查找的内容" };
  const compiled = compilePattern(needle, normalized);
  if (!compiled.ok) return { ...empty, error: compiled.error };
  const scope = resolveScope(workbook, normalized);
  if (!scope.ok) return { ...empty, error: scope.error };

  const evaluator = createEvaluator(workbook);
  const matches: FindMatch[] = [];
  let occurrences = 0;
  let scanned = 0;
  let truncated = false;
  outer: for (const { sheet, range } of scope.sheets) {
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      const parsed = parseCellRef(ref);
      if (!parsed) continue;
      if (range) {
        if (parsed.row < range.startRow || parsed.row > range.endRow) continue;
        if (parsed.col < range.startCol || parsed.col > range.endCol) continue;
      }
      const input = cell.input;
      if (input === undefined || input === null) continue;
      scanned += 1;
      if (scanned > MAX_FIND_SCAN_CELLS) {
        truncated = true;
        break outer;
      }
      const inputText = typeof input === "string" ? input : String(input);
      const inputHit = collectTextMatches(inputText, compiled.pattern, normalized.wholeCell);
      if (inputHit) {
        const display = evaluator.describeCell(sheet, ref).display;
        matches.push({
          sheetId: sheet.id,
          sheetName: sheet.name,
          ref,
          input: inputText,
          display,
          value: display,
          ...(inputText.startsWith("=") ? { formula: inputText } : {}),
          matchText: inputHit.matchText,
          index: inputHit.index,
          occurrences: inputHit.occurrences,
          matchIn: "input",
        });
        occurrences += inputHit.occurrences;
      } else {
        const computed = evaluator.describeCell(sheet, ref);
        const displayHit = collectTextMatches(computed.display, compiled.pattern, normalized.wholeCell);
        if (!displayHit) continue;
        matches.push({
          sheetId: sheet.id,
          sheetName: sheet.name,
          ref,
          input: inputText,
          display: computed.display,
          value: computed.display,
          ...(inputText.startsWith("=") ? { formula: inputText } : {}),
          matchText: displayHit.matchText,
          index: displayHit.index,
          occurrences: displayHit.occurrences,
          matchIn: "display",
        });
        occurrences += displayHit.occurrences;
      }
      if (matches.length >= FIND_MATCH_LIMIT) {
        truncated = true;
        break outer;
      }
    }
  }
  return {
    ok: true,
    options: normalized,
    matches,
    total: matches.length,
    occurrences,
    truncated,
  };
}

/** 把单个文本按查找规则替换（供前端逐个替换与测试复用）。 */
export function replaceText(
  text: string,
  query: string,
  replacement: string,
  options: Pick<NormalizedFindOptions, "regex" | "caseSensitive" | "wholeCell">,
  all = true,
): string {
  if (!text || !query) return text;
  const compiled = compilePattern(query, { regex: options.regex, caseSensitive: options.caseSensitive, wholeCell: options.wholeCell });
  if (!compiled.ok) return text;
  if (options.wholeCell && !collectTextMatches(text, compiled.pattern, true)) return text;
  const flags = options.caseSensitive ? "g" : "gi";
  let regex = compiled.pattern.regex;
  if (!all) regex = new RegExp(regex.source, flags.replace("g", ""));
  if (compiled.pattern.literal) {
    // 字面量替换：替换文本按原样写入（不解释 $1 / $&）。
    return text.replace(regex, () => replacement.slice(0, MAX_REPLACE_TEXT_LENGTH));
  }
  return text.replace(regex, replacement.slice(0, MAX_REPLACE_TEXT_LENGTH));
}

/**
 * 替换命中（纯函数）：返回新的工作簿（无命中时返回入参本身，不做无谓深拷贝）。
 * `all=false` 只替换第一处；传 `ref` 时只替换指定单元格（逐个替换）。
 */
export function replaceMatches(
  workbook: WorkbookContent,
  query: unknown,
  replacement: unknown,
  options?: ReplaceEngineOptions,
): ReplaceEngineResult {
  const all = flagOf(options?.all);
  const targetRef = normalizeTargetRef(options?.ref);
  const normalized = normalizeFindOptions(options);
  const emptyResult: ReplaceEngineResult = {
    ok: false,
    options: normalized,
    workbook,
    replacedCells: 0,
    replacedOccurrences: 0,
    skippedFormulas: 0,
    truncated: false,
    cells: [],
  };
  const replacementText =
    typeof replacement === "string"
      ? replacement.replace(/\u0000/g, "").slice(0, MAX_REPLACE_TEXT_LENGTH)
      : "";
  const found = findMatches(workbook, query, options);
  if (!found.ok) return { ...emptyResult, error: found.error };
  let selected = found.matches;
  if (targetRef) {
    selected = selected.filter((match) => match.ref === targetRef);
  }
  if (!all) selected = targetRef ? selected : selected.slice(0, 1);
  const skippedFormulas = selected.filter((match) => match.formula).length;
  const replaceable = selected.filter((match) => !match.formula && match.matchIn === "input");
  if (!replaceable.length) {
    return {
      ...emptyResult,
      ok: true,
      options: normalized,
      skippedFormulas,
      truncated: found.truncated,
    };
  }
  const compiled = compilePattern(cleanText(query, MAX_FIND_QUERY_LENGTH), normalized);
  if (!compiled.ok) return { ...emptyResult, error: compiled.error };
  const next = JSON.parse(JSON.stringify(workbook)) as WorkbookContent;
  const cells: ReplaceCellResult[] = [];
  let replacedOccurrences = 0;
  for (const match of replaceable) {
    const sheet = next.sheets.find((candidate) => candidate.id === match.sheetId);
    const cell = sheet?.cells[match.ref];
    if (!sheet || !cell || typeof cell.input !== "string") continue;
    const before = cell.input;
    const after = normalized.wholeCell
      ? replacementText
      : replaceText(before, cleanText(query, MAX_FIND_QUERY_LENGTH), replacementText, normalized, all);
    if (after === before) continue;
    cell.input = after;
    cells.push({ sheetId: sheet.id, sheetName: sheet.name, ref: match.ref, before, after });
    replacedOccurrences += all ? match.occurrences : 1;
  }
  return {
    ok: true,
    options: normalized,
    workbook: cells.length ? next : workbook,
    replacedCells: cells.length,
    replacedOccurrences,
    skippedFormulas,
    truncated: found.truncated,
    cells,
  };
}

/** 单元格引用归一化（逐个替换时接受小写 / 带 $ 的 A1）。 */
export function normalizeTargetRef(value: unknown): string | undefined {
  const text = cleanText(value, 40).replace(/\$/g, "");
  const parsed = parseCellRef(text);
  return parsed ? cellKey(parsed.row, parsed.col) : undefined;
}
