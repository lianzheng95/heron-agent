/**
 * 在线表格 — 数据透视表计算引擎（纯函数，无 DB / 网络依赖）。
 *
 * 分两层：
 *   1. `readPivotSource`   从工作簿读取数据源区域（首行表头 + 明细行），
 *                          公式单元格走 formula.ts 现算，空单元格保持 null；
 *   2. `computePivot`      纯粹的分组 + 聚合计算，输入是 `PivotSourceData`，
 *                          因此可以脱离数据库单独测试（也因此 Result 是确定性的）。
 *
 * 语义约定（与 docs/office-suite/sheets.md 一致）：
 *   - 数据源首行必须是表头；空表头自动命名为「列B」这类列标签，重复表头追加 « (2)»；
 *   - 全空的明细行被跳过（Excel/飞书透视表的默认行为），空单元格在分组里显示为 «(空白)»；
 *   - sum 忽略文本/布尔，空组求和为 0；count 计非空（错误值也算非空）；
 *     average/min/max 只统计数值，无数值时空；任何数值聚合遇到错误值传播为 #VALUE!；
 *   - 行/列键按显示值做「数字优先」的自然排序（数字 < 文本 < 空白），文本按 Unicode
 *     码点比较，保证跨平台确定性；
 *   - 数值结果保留 10 位小数，避免浮点误差出现在预览/导出里；
 *   - 过滤器的 values 匹配单元格「显示值」，空白用 «(空白)» 表示（也接受空字符串）。
 */
import {
  createEvaluator,
  formatNumberValue,
} from "./formula.js";
import {
  cellKey,
  colLabel,
  formatRange,
  parseSheetRange,
  type CellRange,
  type PivotAggregate,
  type PivotCalculatedField,
  type PivotFieldOption,
  type PivotFieldSort,
  type PivotFilterField,
  type PivotTableDef,
  type PivotValueField,
  type SheetTab,
  type WorkbookContent,
} from "./model.js";

/** 空值在行/列键里的显示文本（与 Excel 透视表的「(空白)」一致）。 */
export const PIVOT_BLANK_LABEL = "(空白)";

export const PIVOT_AGGREGATE_LABELS: Record<PivotAggregate, string> = {
  sum: "求和",
  count: "计数",
  average: "平均值",
  min: "最小值",
  max: "最大值",
};

/** 计算错误（区域/字段/表头不合法）；service 会把它映射成中文 400/404。 */
export class PivotError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PivotError";
    this.code = code;
  }
}

export function isPivotError(error: unknown): error is PivotError {
  return error instanceof PivotError;
}

/** 值字段的默认显示名：「字段（聚合名）」。 */
export function pivotValueLabel(value: PivotValueField): string {
  return value.label || `${value.field}（${PIVOT_AGGREGATE_LABELS[value.aggregate] ?? value.aggregate}）`;
}

// --------------------------------------------------------------- source data

export interface PivotSourceInput {
  sheetId: string;
  range: string;
}

export interface PivotSourceCell {
  value: number | string | boolean | null;
  display: string;
  error?: string;
}

export interface PivotSourceData {
  sheetId: string;
  sheetName: string;
  /** 归一化后的数据源区域（A1 记法）。 */
  range: string;
  startRow: number;
  startCol: number;
  headers: string[];
  /** 已剔除全空行；每行长度与 headers 一致。 */
  rows: PivotSourceCell[][];
  skippedEmptyRows: number;
  warnings: string[];
}

function displayOf(cell: PivotSourceCell): string {
  if (cell.error) return cell.error;
  if (cell.value === null) return "";
  return cell.display;
}

function resolveSourceSheet(workbook: WorkbookContent, ref: string): SheetTab | undefined {
  const text = ref.trim();
  if (!text) return undefined;
  return (
    workbook.sheets.find((sheet) => sheet.id === text) ??
    workbook.sheets.find((sheet) => sheet.name.toLowerCase() === text.toLowerCase())
  );
}

/**
 * 读取数据源区域。会做这些防御：
 *   - 区域必须能解析且落在数据源工作表内，越界裁剪到工作表边界；
 *   - 表头按最后一个非空表头列裁剪（尾部没有表头的列不参与计算）；
 *   - 空表头命名成「列B」、重复表头追加 « (2)»（与模型字段匹配规则一致）；
 *   - 公式单元格用同一个 evaluator 求值，错误值保留错误码。
 */
export function readPivotSource(workbook: WorkbookContent, source: PivotSourceInput): PivotSourceData {
  const sheetNames = workbook.sheets.map((sheet) => sheet.name);
  const probe = parseSheetRange(source.range, {
    rowCount: workbook.sheets[0]?.rowCount ?? 200,
    colCount: workbook.sheets[0]?.colCount ?? 26,
    sheetNames,
    allowWholeColumn: false,
    allowWholeRow: false,
  });
  if (!probe.ok) throw new PivotError("invalid_range", `数据源区域无效：${probe.error}`);
  const sheet =
    (probe.range.sheet ? workbook.sheets.find((candidate) => candidate.name.toLowerCase() === probe.range.sheet!.toLowerCase()) : undefined) ??
    resolveSourceSheet(workbook, source.sheetId);
  if (!sheet) {
    throw new PivotError("not_found", `数据源工作表不存在：${source.sheetId || probe.range.sheet || ""}`);
  }
  const parsed = parseSheetRange(source.range, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    sheetNames,
    defaultSheet: sheet.name,
    allowWholeColumn: false,
    allowWholeRow: false,
  });
  if (!parsed.ok) throw new PivotError("invalid_range", `数据源区域无效：${parsed.error}`);
  let range: CellRange = parsed.range;
  if (range.startRow >= sheet.rowCount || range.startCol >= sheet.colCount) {
    throw new PivotError("invalid_range", `数据源区域起点超出工作表「${sheet.name}」范围`);
  }
  range = {
    ...range,
    endRow: Math.min(range.endRow, sheet.rowCount - 1),
    endCol: Math.min(range.endCol, sheet.colCount - 1),
  };

  const warnings: string[] = [];
  const evaluator = createEvaluator(workbook);
  const width = range.endCol - range.startCol + 1;

  const readCell = (row: number, col: number): PivotSourceCell => {
    const cell = sheet.cells[cellKey(row, col)];
    if (!cell || cell.input === undefined || cell.input === null || cell.input === "") {
      return { value: null, display: "" };
    }
    const computed = evaluator.describeCell(sheet, cellKey(row, col));
    return {
      value: computed.value,
      display: computed.display,
      ...(computed.error ? { error: computed.error } : {}),
    };
  };

  // 首行 = 表头；先按最后一个非空表头列裁剪区域（「表头越大区域裁剪」）。
  let headerEnd = -1;
  for (let offset = 0; offset < width; offset += 1) {
    if (readCell(range.startRow, range.startCol + offset).display.trim() !== "") headerEnd = offset;
  }
  if (headerEnd < 0) {
    throw new PivotError(
      "no_header",
      `数据源首行（第 ${range.startRow + 1} 行）没有表头；透视表数据源必须第一行是字段名`,
    );
  }
  const effectiveWidth = headerEnd + 1;
  if (effectiveWidth < width) {
    warnings.push(`数据源尾部有 ${width - effectiveWidth} 列没有表头，已自动裁剪`);
  }

  const usedHeaderNames = new Map<string, number>();
  const headers: string[] = [];
  for (let offset = 0; offset < effectiveWidth; offset += 1) {
    const raw = readCell(range.startRow, range.startCol + offset).display.trim();
    let name = raw || `列${colLabel(range.startCol + offset)}`;
    if (!raw) warnings.push(`第 ${range.startCol + offset + 1} 列表头为空，已命名为「${name}」`);
    const seen = usedHeaderNames.get(name.toLowerCase()) ?? 0;
    usedHeaderNames.set(name.toLowerCase(), seen + 1);
    if (seen > 0) {
      name = `${name} (${seen + 1})`;
      warnings.push(`表头「${raw || name}」重复，已重命名为「${name}」`);
    }
    headers.push(name);
  }

  const rows: PivotSourceCell[][] = [];
  let skippedEmptyRows = 0;
  for (let row = range.startRow + 1; row <= range.endRow; row += 1) {
    const line: PivotSourceCell[] = [];
    let hasContent = false;
    for (let offset = 0; offset < effectiveWidth; offset += 1) {
      const cell = readCell(row, range.startCol + offset);
      if (!hasContent && (cell.value !== null || cell.display !== "")) hasContent = true;
      line.push(cell);
    }
    if (!hasContent) {
      skippedEmptyRows += 1;
      continue;
    }
    rows.push(line);
  }

  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(range),
    startRow: range.startRow,
    startCol: range.startCol,
    headers,
    rows,
    skippedEmptyRows,
    warnings,
  };
}

// ------------------------------------------------------------------ compute

export interface PivotComputeInput {
  rows: string[];
  columns?: string[];
  values: PivotValueField[];
  filters?: PivotFilterField[];
  /** Batch 4：计算字段（在聚合值基础上做四则运算，作为额外值列输出）。 */
  calculated?: PivotCalculatedField[];
  /** Batch 13：行/列字段高级设置（排序 / 值筛选 / Top N）。 */
  fieldOptions?: Record<string, PivotFieldOption>;
  /**
   * Batch 14：行层级已展开的父级路径；缺省 = 全部展开，空数组 = 全部折叠。
   * 只影响矩阵返回的可见行（`matrix.rows`）与 `hierarchy`，不影响行列/总计。
   */
  expanded?: string[];
}

export interface PivotResultValue {
  /** 数值结果；平均/最值无数据时为 null。 */
  value: number | null;
  display: string;
  /** 错误码（如 #VALUE!），错误结果的 value 为 null。 */
  error?: string;
}

export interface PivotResultRow {
  /** 行键展示文本（多个行字段用 " / " 连接）。 */
  key: string;
  /** 各行李字段的显示值。 */
  parts: string[];
  /** cells[列序号][值字段序号]。 */
  cells: PivotResultValue[][];
  /** Batch 14：行层级（0 起；多行字段时叶子行 = 行字段数 - 1）。 */
  level?: number;
  /** Batch 14：行键路径（JSON 数组文本，与 hierarchy 的 path 同格式）。 */
  path?: string;
  /** Batch 14：父级路径（顶层为 null / 省略）。 */
  parentPath?: string;
}

/**
 * Batch 14：透视行层级节点（父级；只包含 level < 行字段数 - 1 的可折叠节点）。
 * 展开/折叠只影响可见性：`matrix.rows` 只返回祖先全部展开的叶子行，
 * 折叠父级的聚合值仍通过本节点的 `cells` / `rowTotals` 返回（前端展开/折叠都显示）。
 */
export interface PivotHierarchyNode {
  /** 唯一路径（JSON 数组文本，如 `["华东","手机"]`）。 */
  path: string;
  /** 各行李字段的显示值（长度 = level + 1）。 */
  parts: string[];
  /** 展示文本（" / " 连接）。 */
  label: string;
  /** 层级（0 起）。 */
  level: number;
  /** 该层级对应的行字段名。 */
  field: string;
  /** 父级路径（顶层为 null）。 */
  parentPath: string | null;
  /** 是否可折叠（父级节点恒为 true，叶子行不在 nodes 里）。 */
  collapsible: boolean;
  /** 当前是否展开。 */
  expanded: boolean;
  /** 自身是否可见（所有祖先都展开）。 */
  visible: boolean;
  /** 子树中的叶子行数。 */
  leafCount: number;
  /** 父级聚合值 cells[列序号][值字段序号]（展开/折叠都返回，供父级行显示）。 */
  cells: PivotResultValue[][];
  /** 有列字段时的行总计（没有列字段时为空数组）。 */
  rowTotals: PivotResultValue[];
  /** Batch 4：计算字段值 cells[列序号][计算字段序号]（没有计算字段时不出现）。 */
  calculatedCells?: PivotResultValue[][];
  /** 有列字段时的计算字段行总计。 */
  calculatedRowTotals?: PivotResultValue[];
}

/** Batch 14：行层级信息（只有多行字段时出现）。 */
export interface PivotHierarchy {
  /** 行字段数量（层级深度）。 */
  fieldCount: number;
  /** 父级节点（先序：父节点在子节点之前，同层按行键排序顺序）。 */
  nodes: PivotHierarchyNode[];
  /** 当前生效的已展开父级路径（缺省展开时 = 全部父级路径）。 */
  expanded: string[];
  /** 是否使用缺省（全部展开）。 */
  defaultExpanded: boolean;
  /** 可见叶子行数。 */
  visibleRowCount: number;
  /** 可见且被折叠的父级数量。 */
  collapsedCount: number;
}

export interface PivotMatrixMeta {
  sheetId: string;
  sheetName: string;
  range: string;
  headers: string[];
  sourceRows: number;
  filteredRows: number;
  skippedRows: number;
  rowGroups: number;
  colGroups: number;
  valueCount: number;
  /** Batch 4：计算字段数量（额外值列）。 */
  calculatedCount?: number;
  /** Batch 14：行层级可见叶子数（没有行层级/全部展开时等于 rowGroups）。 */
  visibleRows?: number;
  blankLabel: string;
  warnings: string[];
}

/** Batch 4：计算字段结果（按行/列/总计各自一套；cells[行][列][计算字段]）。 */
export interface PivotCalculatedBlock {
  fields: PivotCalculatedField[];
  cells: PivotResultValue[][][];
  rowTotals: PivotResultValue[][];
  colTotals: PivotResultValue[][];
  grandTotal: PivotResultValue[];
}

export interface PivotMatrix {
  rowFields: string[];
  colFields: string[];
  valueFields: PivotValueField[];
  /** 行键展示文本（已排序）。 */
  rowKeys: string[];
  /** 列键展示文本（已排序）；没有列字段时为 [""]。 */
  colKeys: string[];
  /**
   * Batch 11：每个列组合的「各列字段展示值」（与 colKeys 同序，长度为 1）。
   * 列键文本用 " / " 连接，字段值本身可能包含 " / "，因此原生 XLSX 透视表映射
   * （xlsx-pivots.ts）需要未拼接的分列值；没有列字段时为 [[]]。
   */
  colParts: string[][];
  rows: PivotResultRow[];
  /** rowTotals[行序号][值字段序号]。 */
  rowTotals: PivotResultValue[][];
  /** colTotals[列序号][值字段序号]。 */
  colTotals: PivotResultValue[][];
  grandTotal: PivotResultValue[];
  /** Batch 4：计算字段结果（没有计算字段时不出现）。 */
  calculated?: PivotCalculatedBlock;
  /** Batch 14：行层级信息（只有多行字段时出现；单行字段没有父级层级）。 */
  hierarchy?: PivotHierarchy;
  meta: PivotMatrixMeta;
}

interface PivotAccumulator {
  count: number;
  sum: number;
  numericCount: number;
  min: number;
  max: number;
  error: boolean;
}

interface RowGroup {
  parts: string[];
  totals: PivotAccumulator[];
  colMap: Map<string, PivotAccumulator[]>;
}

function createAccumulators(size: number): PivotAccumulator[] {
  return Array.from({ length: size }, () => ({
    count: 0,
    sum: 0,
    numericCount: 0,
    min: Number.POSITIVE_INFINITY,
    max: Number.NEGATIVE_INFINITY,
    error: false,
  }));
}

function addToAccumulator(accumulator: PivotAccumulator, cell: PivotSourceCell): void {
  const blank = cell.value === null && !cell.error;
  if (blank) return;
  accumulator.count += 1;
  if (cell.error) {
    accumulator.error = true;
    return;
  }
  if (typeof cell.value === "number" && Number.isFinite(cell.value)) {
    accumulator.sum += cell.value;
    accumulator.numericCount += 1;
    if (cell.value < accumulator.min) accumulator.min = cell.value;
    if (cell.value > accumulator.max) accumulator.max = cell.value;
  }
  // 文本 / 布尔：count 计入非空，但不参与数值聚合（文档化语义）。
}

/**
 * Batch 14：把一组聚合累加器合并到另一组（父级小计 = 子树叶子的累加器之和）。
 * 5 种聚合都可结合：count 累加、sum 累加、average 用 sum/numericCount、
 * min/max 取更小/更大，错误值传播。
 */
function mergeAccumulators(target: readonly PivotAccumulator[], source: readonly PivotAccumulator[]): void {
  for (let index = 0; index < target.length; index += 1) {
    const into = target[index];
    const from = source[index];
    if (!into || !from) continue;
    into.count += from.count;
    into.sum += from.sum;
    into.numericCount += from.numericCount;
    if (from.error) into.error = true;
    if (from.min < into.min) into.min = from.min;
    if (from.max > into.max) into.max = from.max;
  }
}

/** Batch 14：行键路径（JSON 数组文本，避免字段值本身包含 " / " 造成歧义）。 */
export function pivotHierarchyPath(parts: readonly string[]): string {
  return JSON.stringify(parts);
}

/**
 * Batch 14：把透视矩阵展开成显示行序列（父级行 + 子行，折叠父级跳过其子树）。
 * 没有行层级（单行字段）时就是 `matrix.rows`；CSV 导出与前端预览共用同一语义。
 */
export type PivotDisplayEntry =
  | { kind: "group"; node: PivotHierarchyNode }
  | { kind: "leaf"; row: PivotResultRow; rowIndex: number };

export function pivotDisplayEntries(matrix: PivotMatrix): PivotDisplayEntry[] {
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
  for (const [rowIndex, row] of matrix.rows.entries()) {
    const key = row.parentPath ?? null;
    const list = leavesByParent.get(key);
    if (list) list.push({ row, rowIndex });
    else leavesByParent.set(key, [{ row, rowIndex }]);
  }
  const entries: PivotDisplayEntry[] = [];
  const maxLevel = hierarchy.fieldCount - 2;
  const emit = (parentPath: string | null, level: number): void => {
    for (const node of nodesByParent.get(parentPath) ?? []) {
      if (!node.visible) continue;
      entries.push({ kind: "group", node });
      if (!node.expanded) continue;
      if (node.level >= maxLevel) {
        for (const leaf of leavesByParent.get(node.path) ?? []) {
          entries.push({ kind: "leaf", row: leaf.row, rowIndex: leaf.rowIndex });
        }
      } else {
        emit(node.path, level + 1);
      }
    }
  };
  emit(null, 0);
  return entries;
}

function roundPivotNumber(value: number): number {
  if (!Number.isFinite(value)) return value;
  const rounded = Math.round(value * 1e10) / 1e10;
  return Number.isFinite(rounded) ? rounded : value;
}

function numericResult(value: number): PivotResultValue {
  const rounded = roundPivotNumber(value);
  return { value: rounded, display: formatNumberValue(rounded, "general") };
}

function errorResult(code = "#VALUE!"): PivotResultValue {
  return { value: null, display: code, error: code };
}

function finalizeAccumulator(accumulator: PivotAccumulator, aggregate: PivotAggregate): PivotResultValue {
  if (aggregate === "count") return numericResult(accumulator.count);
  if (accumulator.error) return errorResult();
  if (aggregate === "sum") return numericResult(accumulator.sum);
  if (accumulator.numericCount === 0) return { value: null, display: "" };
  if (aggregate === "average") return numericResult(accumulator.sum / accumulator.numericCount);
  if (aggregate === "min") return numericResult(accumulator.min);
  return numericResult(accumulator.max);
}

const NUMERIC_TEXT = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function numericValue(display: string): number | null {
  if (!NUMERIC_TEXT.test(display)) return null;
  const value = Number(display);
  return Number.isFinite(value) ? value : null;
}

const NATURAL_PARTS = /(\d+(?:\.\d+)?)/;

function naturalCompare(left: string, right: string): number {
  const leftParts = left.split(NATURAL_PARTS).filter((part) => part !== "");
  const rightParts = right.split(NATURAL_PARTS).filter((part) => part !== "");
  const length = Math.min(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    const aNumber = numericValue(a);
    const bNumber = numericValue(b);
    if (aNumber !== null && bNumber !== null) {
      if (aNumber !== bNumber) return aNumber - bNumber;
      continue;
    }
    if (aNumber !== null && bNumber === null) return -1;
    if (aNumber === null && bNumber !== null) return 1;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return leftParts.length - rightParts.length;
}

/** 行/列键显示值的比较：数字优先，其次自然排序，空白最后。 */
export function comparePivotLabels(left: string, right: string): number {
  if (left === right) return 0;
  const leftBlank = left === PIVOT_BLANK_LABEL;
  const rightBlank = right === PIVOT_BLANK_LABEL;
  if (leftBlank || rightBlank) return leftBlank === rightBlank ? 0 : leftBlank ? 1 : -1;
  const leftNumber = numericValue(left);
  const rightNumber = numericValue(right);
  if (leftNumber !== null && rightNumber !== null) {
    if (leftNumber !== rightNumber) return leftNumber - rightNumber;
    return naturalCompare(left, right);
  }
  if (leftNumber !== null) return -1;
  if (rightNumber !== null) return 1;
  return naturalCompare(left, right);
}

export function comparePivotKeyParts(left: readonly string[], right: readonly string[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const compared = comparePivotLabels(left[index], right[index]);
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/** 把工作表表头名解析成列下标；精确匹配优先，其次大小写不敏感。 */
function resolveFieldIndex(headers: readonly string[], field: string): number {
  const exact = headers.indexOf(field);
  if (exact >= 0) return exact;
  const lower = field.toLowerCase();
  return headers.findIndex((header) => header.toLowerCase() === lower);
}

// ------------------------------------------------- calculated fields (Batch 4)

type CalculatedNode =
  | { kind: "number"; value: number }
  | { kind: "ref"; accumulator: number }
  | { kind: "negate"; value: CalculatedNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/"; left: CalculatedNode; right: CalculatedNode };

/** 公式里可引用的名字（数据源表头 / 值字段别名），按长度降序以支持包含空格的字段名。 */
interface CalculatedReference {
  name: string;
  accumulator: number;
  lower: string;
}

/**
 * 解析计算字段公式：支持 `+ - * /`、括号、数字、负号、字段名与 `SUM(字段)` 包装。
 * 引用的字段必须能解析到聚合累加器（值字段来源/别名，或行/列字段的数据源），
 * 否则抛中文 PivotError（service 映射成 400）。
 */
function parseCalculatedExpression(
  formula: string,
  label: string,
  references: readonly CalculatedReference[],
): CalculatedNode {
  const text = formula.trim().replace(/^=/, "").trim();
  let index = 0;
  function fail(reason: string): never {
    throw new PivotError(
      "invalid_calculated",
      `计算字段「${label}」的公式无效：${reason}（公式：${formula}；示例：=预算-已用 或 =SUM(已用)/SUM(预算)）`,
    );
  }
  const skipSpaces = (): void => {
    while (index < text.length && /\s/.test(text[index])) index += 1;
  };
  const matchReference = (): CalculatedReference | undefined => {
    const rest = text.slice(index);
    const lowerRest = rest.toLowerCase();
    let best: CalculatedReference | undefined;
    for (const reference of references) {
      if (!lowerRest.startsWith(reference.lower)) continue;
      if (!best || reference.name.length > best.name.length) best = reference;
    }
    return best;
  };
  const parseFactor = (): CalculatedNode => {
    skipSpaces();
    const char = text[index];
    if (char === undefined) fail("公式不完整");
    if (char === "(") {
      index += 1;
      const node = parseExpression();
      skipSpaces();
      if (text[index] !== ")") fail("缺少右括号 )");
      index += 1;
      return node;
    }
    if (char === "-" || char === "+") {
      index += 1;
      const node = parseFactor();
      return char === "-" ? { kind: "negate", value: node } : node;
    }
    // SUM(field) / sum(field)：SUM 只是「取该字段聚合值」的包装。
    if (/^sum\s*\(/i.test(text.slice(index))) {
      index += /^sum\s*\(/i.exec(text.slice(index))![0].length;
      skipSpaces();
      const reference = matchReference();
      if (!reference) fail("SUM(...) 里必须是一个字段名");
      index += reference.name.length;
      skipSpaces();
      if (text[index] !== ")") fail("SUM(...) 缺少右括号");
      index += 1;
      return { kind: "ref", accumulator: reference.accumulator };
    }
    const numberMatch = /^\d+(?:\.\d+)?|^\.\d+/.exec(text.slice(index));
    if (numberMatch) {
      index += numberMatch[0].length;
      const value = Number(numberMatch[0]);
      if (!Number.isFinite(value)) fail(`数字「${numberMatch[0]}」无效`);
      return { kind: "number", value };
    }
    const reference = matchReference();
    if (reference) {
      index += reference.name.length;
      return { kind: "ref", accumulator: reference.accumulator };
    }
    fail(`无法识别的字段或符号「${text.slice(index, index + 12)}」；可引用：${references.map((entry) => entry.name).join("、")}`);
  };
  const parseTerm = (): CalculatedNode => {
    let node = parseFactor();
    while (true) {
      skipSpaces();
      const char = text[index];
      if (char !== "*" && char !== "/") return node;
      index += 1;
      const right = parseFactor();
      node = { kind: "binary", op: char, left: node, right };
    }
  };
  const parseExpression = (): CalculatedNode => {
    let node = parseTerm();
    while (true) {
      skipSpaces();
      const char = text[index];
      if (char !== "+" && char !== "-") return node;
      index += 1;
      const right = parseTerm();
      node = { kind: "binary", op: char, left: node, right };
    }
  };
  const node = parseExpression();
  skipSpaces();
  if (index < text.length) fail(`多余的字符「${text.slice(index, index + 12)}」`);
  return node;
}

function emptyResult(): PivotResultValue {
  return { value: null, display: "" };
}

type CalculatedRaw = { kind: "number"; value: number } | { kind: "error"; code: string } | { kind: "blank" };

/**
 * 计算字段求值：空聚合值按 0 参与四则运算，错误值向上传播，除零返回 #DIV/0!。
 * 中间结果不提前四舍五入（避免连续运算精度丢失），只在最终结果保留 10 位小数。
 */
function evalCalculatedRaw(node: CalculatedNode, values: readonly PivotResultValue[]): CalculatedRaw {
  if (node.kind === "number") return { kind: "number", value: node.value };
  if (node.kind === "ref") {
    const value = values[node.accumulator];
    if (!value) return { kind: "blank" };
    if (value.error) return { kind: "error", code: value.error };
    if (value.value === null) return { kind: "blank" };
    return { kind: "number", value: value.value };
  }
  if (node.kind === "negate") {
    const inner = evalCalculatedRaw(node.value, values);
    if (inner.kind !== "number") return inner;
    return { kind: "number", value: -inner.value };
  }
  const left = evalCalculatedRaw(node.left, values);
  if (left.kind === "error") return left;
  const right = evalCalculatedRaw(node.right, values);
  if (right.kind === "error") return right;
  const leftValue = left.kind === "number" ? left.value : 0;
  const rightValue = right.kind === "number" ? right.value : 0;
  if (node.op === "+") return { kind: "number", value: leftValue + rightValue };
  if (node.op === "-") return { kind: "number", value: leftValue - rightValue };
  if (node.op === "*") return { kind: "number", value: leftValue * rightValue };
  if (rightValue === 0) return { kind: "error", code: "#DIV/0!" };
  return { kind: "number", value: leftValue / rightValue };
}

function evaluateCalculated(node: CalculatedNode, values: readonly PivotResultValue[]): PivotResultValue {
  const raw = evalCalculatedRaw(node, values);
  if (raw.kind === "error") return errorResult(raw.code);
  if (raw.kind === "blank") return emptyResult();
  return numericResult(raw.value);
}

/**
 * 计算透视矩阵。输入是已读取的数据源与归一化后的定义；不合法时抛 PivotError。
 * 未知字段静默丢弃并把原因写进 meta.warnings；行/值字段全部失效才报错。
 */
export function computePivot(source: PivotSourceData, input: PivotComputeInput): PivotMatrix {
  const warnings = [...source.warnings];
  const rowFields: Array<{ field: string; index: number }> = [];
  for (const field of input.rows) {
    const index = resolveFieldIndex(source.headers, field);
    if (index < 0) {
      warnings.push(`数据源中不存在行字段「${field}」，已忽略`);
      continue;
    }
    rowFields.push({ field: source.headers[index], index });
  }
  if (!rowFields.length) {
    throw new PivotError(
      "invalid_fields",
      `数据源中找不到行字段：${input.rows.join("、") || "（未填写）"}（可用表头：${source.headers.join("、")}）`,
    );
  }

  const colFields: Array<{ field: string; index: number }> = [];
  for (const field of input.columns ?? []) {
    const index = resolveFieldIndex(source.headers, field);
    if (index < 0) {
      warnings.push(`数据源中不存在列字段「${field}」，已忽略`);
      continue;
    }
    colFields.push({ field: source.headers[index], index });
  }

  const valueDefs: Array<{ def: PivotValueField; index: number }> = [];
  for (const def of input.values) {
    const index = resolveFieldIndex(source.headers, def.field);
    if (index < 0) {
      warnings.push(`数据源中不存在值字段「${def.field}」，已忽略`);
      continue;
    }
    valueDefs.push({ def, index });
  }
  if (!valueDefs.length) {
    throw new PivotError(
      "invalid_fields",
      `数据源中找不到值字段：${input.values.map((value) => value.field).join("、")}（可用表头：${source.headers.join("、")}）`,
    );
  }

  const filters: Array<{ field: string; index: number; values: Set<string> }> = [];
  for (const filter of input.filters ?? []) {
    const index = resolveFieldIndex(source.headers, filter.field);
    if (index < 0) {
      warnings.push(`数据源中不存在过滤字段「${filter.field}」，已忽略`);
      continue;
    }
    filters.push({ field: source.headers[index], index, values: new Set(filter.values) });
  }

  // ------------------------------------------------ Batch 4：计算字段准备
  const baseValueCount = valueDefs.length;
  const calculatedDefs = (input.calculated ?? []).filter((def) => def.formula.trim() && def.label.trim());
  // 计算字段可引用：值字段的来源表头/别名（取聚合值），以及行/列字段的数据源（另做求和）。
  const valueReferenceAccumulator = new Map<string, number>();
  for (const [index, entry] of valueDefs.entries()) {
    const names = [entry.def.field, ...(entry.def.label ? [entry.def.label] : [])];
    for (const name of names) {
      const key = name.toLowerCase();
      if (!valueReferenceAccumulator.has(key)) valueReferenceAccumulator.set(key, index);
    }
  }
  const dimensionFieldIndices = new Set<number>([...rowFields.map((entry) => entry.index), ...colFields.map((entry) => entry.index)]);
  const extraDefs: Array<{ field: string; index: number }> = [];
  const extraAccumulatorByHeader = new Map<number, number>();
  const resolveAccumulator = (label: string, rawName: string): number => {
    const direct = valueReferenceAccumulator.get(rawName.toLowerCase());
    if (direct !== undefined) return direct;
    const headerIndex = resolveFieldIndex(source.headers, rawName);
    if (headerIndex < 0) {
      throw new PivotError(
        "invalid_calculated",
        `计算字段「${label}」引用了不存在的字段「${rawName}」；数据源表头：${source.headers.join("、")}`,
      );
    }
    if (!dimensionFieldIndices.has(headerIndex)) {
      throw new PivotError(
        "invalid_calculated",
        `计算字段「${label}」只能引用值字段（values）或行/列字段的数据源表头；「${rawName}」不在其中。`,
      );
    }
    let accumulator = extraAccumulatorByHeader.get(headerIndex);
    if (accumulator === undefined) {
      accumulator = baseValueCount + extraDefs.length;
      extraAccumulatorByHeader.set(headerIndex, accumulator);
      extraDefs.push({ field: source.headers[headerIndex], index: headerIndex });
    }
    return accumulator;
  };
  const calculatedEntries = calculatedDefs.map((def) => {
    // 可引用名：值字段来源/别名优先，其次行/列字段的数据源表头；长名优先匹配（字段名可含空格）。
    const localReferences: CalculatedReference[] = [];
    const knownNames = new Set<string>();
    for (const [name, accumulator] of valueReferenceAccumulator) {
      if (knownNames.has(name)) continue;
      knownNames.add(name);
      localReferences.push({ name, accumulator, lower: name });
    }
    for (const field of [...rowFields.map((entry) => entry.field), ...colFields.map((entry) => entry.field)]) {
      const key = field.toLowerCase();
      if (knownNames.has(key)) continue;
      knownNames.add(key);
      localReferences.push({ name: field, lower: key, accumulator: resolveAccumulator(def.label, field) });
    }
    localReferences.sort((left, right) => right.name.length - left.name.length);
    const node = parseCalculatedExpression(def.formula, def.label, localReferences);
    return { def, node };
  });

  const displayed = (cell: PivotSourceCell): string => {
    const text = displayOf(cell);
    return text === "" ? PIVOT_BLANK_LABEL : text;
  };
  const filteredRows = source.rows.filter((line) =>
    filters.every((filter) => {
      const cell = line[filter.index];
      return filter.values.has(displayed(cell)) || (cell.value === null && !cell.error && filter.values.has(""));
    }),
  );

  // ------------------------------------------------ Batch 13：字段高级设置
  //
  // 语义（与 docs/office-suite/sheets.md 一致）：
  //   - filter：只保留该行/列字段显示值命中的明细行（空白用 «(空白)» 匹配）；
  //   - topN：按「第一个值字段」的聚合值降序取前 N 个成员（并列按显示值自然排序），
  //     行/列字段都生效，多个 Top N 取交集；
  //   - sort：asc/desc 按同一聚合值排序（无聚合值的成员排最后，并按显示值自然排序），
  //     未配置 sort 的字段沿用显示值自然排序（数字优先、中文按 Unicode）；
  //   - 计算字段不受影响：仍按最终行/列聚合值计算，与排序/筛选/Top N 可组合使用。
  const firstValueDef = valueDefs[0];
  const aggregateOfAccumulator = (accumulator: PivotAccumulator): number | null => {
    if (accumulator.error) return null;
    const aggregate = firstValueDef.def.aggregate;
    if (aggregate === "count") return accumulator.count;
    if (aggregate === "sum") return accumulator.sum;
    if (accumulator.numericCount === 0) return null;
    if (aggregate === "average") return accumulator.sum / accumulator.numericCount;
    return aggregate === "min" ? accumulator.min : accumulator.max;
  };
  const aggregateOfCell = (cell: PivotSourceCell): number | null => {
    const accumulator = createAccumulators(1)[0];
    addToAccumulator(accumulator, cell);
    return aggregateOfAccumulator(accumulator);
  };
  const fieldOptionByLower = new Map<string, PivotFieldOption>();
  for (const [field, option] of Object.entries(input.fieldOptions ?? {})) {
    const key = field.trim().toLowerCase();
    if (key && option) fieldOptionByLower.set(key, option);
  }
  const appliedOptions: Array<{
    field: string;
    index: number;
    sort?: PivotFieldSort;
    filter?: Set<string>;
    topN?: number;
  }> = [];
  const optionedFields = new Set<number>();
  for (const entry of [...rowFields, ...colFields]) {
    if (optionedFields.has(entry.index)) continue;
    const option = fieldOptionByLower.get(entry.field.toLowerCase());
    if (!option) continue;
    const sort = option.sort === "asc" || option.sort === "desc" ? option.sort : undefined;
    const filterValues = option.filter?.length ? new Set(option.filter) : undefined;
    const topN =
      typeof option.topN === "number" && Number.isInteger(option.topN) && option.topN >= 1 && option.topN <= 100
        ? option.topN
        : undefined;
    if (!sort && !filterValues && topN === undefined) continue;
    optionedFields.add(entry.index);
    appliedOptions.push({
      field: entry.field,
      index: entry.index,
      ...(sort ? { sort } : {}),
      ...(filterValues ? { filter: filterValues } : {}),
      ...(topN !== undefined ? { topN } : {}),
    });
  }
  let optionRows = filteredRows;
  for (const applied of appliedOptions) {
    if (!applied.filter) continue;
    const values = applied.filter;
    optionRows = optionRows.filter((line) => {
      const label = displayed(line[applied.index]);
      if (values.has(label)) return true;
      return label === PIVOT_BLANK_LABEL && (values.has("") || values.has(PIVOT_BLANK_LABEL));
    });
  }
  for (const applied of appliedOptions) {
    if (applied.topN === undefined) continue;
    const buckets = new Map<string, PivotAccumulator>();
    for (const line of optionRows) {
      const label = displayed(line[applied.index]);
      let bucket = buckets.get(label);
      if (!bucket) {
        bucket = createAccumulators(1)[0];
        buckets.set(label, bucket);
      }
      addToAccumulator(bucket, line[firstValueDef.index]);
    }
    const ranked = [...buckets.entries()].sort((left, right) => {
      const leftValue = aggregateOfAccumulator(left[1]);
      const rightValue = aggregateOfAccumulator(right[1]);
      if (leftValue !== null && rightValue !== null) {
        if (leftValue !== rightValue) return rightValue - leftValue;
        return comparePivotLabels(left[0], right[0]);
      }
      if (leftValue !== null) return -1;
      if (rightValue !== null) return 1;
      return comparePivotLabels(left[0], right[0]);
    });
    const keep = new Set(ranked.slice(0, applied.topN).map(([label]) => label));
    optionRows = optionRows.filter((line) => keep.has(displayed(line[applied.index])));
  }
  if (!optionRows.length && filteredRows.length && appliedOptions.length) {
    warnings.push("字段高级设置（值筛选 / Top N）过滤掉了所有明细行");
  }
  // 排序字段的成员聚合值（按第一个值字段），用于行/列键排序。
  const sortDirections = new Map<number, PivotFieldSort>();
  const memberAggregates = new Map<number, Map<string, number | null>>();
  for (const applied of appliedOptions) {
    if (!applied.sort) continue;
    sortDirections.set(applied.index, applied.sort);
    const aggregates = new Map<string, number | null>();
    for (const line of optionRows) {
      const label = displayed(line[applied.index]);
      if (!aggregates.has(label)) aggregates.set(label, aggregateOfCell(line[firstValueDef.index]));
    }
    memberAggregates.set(applied.index, aggregates);
  }
  const compareDimensionParts = (
    leftParts: readonly string[],
    rightParts: readonly string[],
    fields: ReadonlyArray<{ field: string; index: number }>,
  ): number => {
    const length = Math.min(leftParts.length, rightParts.length);
    for (let level = 0; level < length; level += 1) {
      const index = fields[level].index;
      const direction = sortDirections.get(index);
      if (direction) {
        const aggregates = memberAggregates.get(index);
        const leftValue = aggregates?.get(leftParts[level]) ?? null;
        const rightValue = aggregates?.get(rightParts[level]) ?? null;
        if (leftValue !== null && rightValue !== null) {
          if (leftValue !== rightValue) {
            return direction === "asc" ? leftValue - rightValue : rightValue - leftValue;
          }
        } else if (leftValue !== null || rightValue !== null) {
          // 没有聚合值的成员始终排在最后（与 Excel 透视表的空白键一致）。
          return leftValue !== null ? -1 : 1;
        }
      }
      const natural = comparePivotLabels(leftParts[level], rightParts[level]);
      if (natural !== 0) return natural;
    }
    return leftParts.length - rightParts.length;
  };

  const valueCount = baseValueCount + extraDefs.length;
  const finalizeSlot = (accumulator: PivotAccumulator, index: number): PivotResultValue =>
    index < baseValueCount
      ? finalizeAccumulator(accumulator, valueDefs[index].def.aggregate)
      : finalizeAccumulator(accumulator, "sum");
  const finalizeAll = (accumulators: readonly PivotAccumulator[]): PivotResultValue[] =>
    accumulators.map((accumulator, index) => finalizeSlot(accumulator, index));
  const emptyAccumulators = (): PivotAccumulator[] => createAccumulators(valueCount);

  const rowGroups = new Map<string, RowGroup>();
  const colPartsByKey = new Map<string, string[]>();
  const colTotals = new Map<string, PivotAccumulator[]>();
  const grandTotal = createAccumulators(valueCount);

  for (const line of optionRows) {
    const rowParts = rowFields.map((field) => displayed(line[field.index]));
    const colParts = colFields.map((field) => displayed(line[field.index]));
    const rowKey = JSON.stringify(rowParts);
    const colKey = JSON.stringify(colParts);
    let group = rowGroups.get(rowKey);
    if (!group) {
      group = { parts: rowParts, totals: emptyAccumulators(), colMap: new Map() };
      rowGroups.set(rowKey, group);
    }
    let cellAccumulators = group.colMap.get(colKey);
    if (!cellAccumulators) {
      cellAccumulators = emptyAccumulators();
      group.colMap.set(colKey, cellAccumulators);
    }
    let columnTotal = colTotals.get(colKey);
    if (!columnTotal) {
      columnTotal = emptyAccumulators();
      colTotals.set(colKey, columnTotal);
      colPartsByKey.set(colKey, colParts);
    }
    for (let index = 0; index < valueCount; index += 1) {
      const cell = index < baseValueCount ? line[valueDefs[index].index] : line[extraDefs[index - baseValueCount].index];
      addToAccumulator(group.totals[index], cell);
      addToAccumulator(cellAccumulators[index], cell);
      addToAccumulator(columnTotal[index], cell);
      addToAccumulator(grandTotal[index], cell);
    }
  }

  const sortedRowEntries = [...rowGroups.entries()].sort((left, right) =>
    compareDimensionParts(left[1].parts, right[1].parts, rowFields),
  );
  const sortedColKeys = [...colPartsByKey.entries()]
    .sort((left, right) => compareDimensionParts(left[1], right[1], colFields))
    .map(([key]) => key);
  const hasColFields = colFields.length > 0;
  const effectiveColKeys = hasColFields ? sortedColKeys : [JSON.stringify([])];
  const colParts = hasColFields ? effectiveColKeys.map((key) => colPartsByKey.get(key)!) : [[]];
  const colLabels = hasColFields ? colParts.map((parts) => parts.join(" / ")) : [""];

  // 先按「值字段 + 隐藏的额外聚合」计算完整宽度，再裁出对外暴露的基础值列。
  const fullRowCells = sortedRowEntries.map(([, group]) =>
    effectiveColKeys.map((colKey) => finalizeAll(group.colMap.get(colKey) ?? emptyAccumulators())),
  );
  const fullRowTotals = sortedRowEntries.map(([, group]) => finalizeAll(group.totals));
  const fullColTotals = effectiveColKeys.map((colKey) => finalizeAll(colTotals.get(colKey) ?? emptyAccumulators()));
  const fullGrandTotal = finalizeAll(grandTotal);

  // ------------------------------------- Batch 14：行层级与展开/折叠
  //
  // 语义（与 docs/office-suite/sheets.md 一致）：
  //   - 行字段 ≥2 个时按前缀构建父级节点树（level 0..字段数-2），同层顺序与叶子行一致；
  //   - `expanded` 缺省 = 全部展开；传入数组 = 只有列出的父级路径展开（[] = 全部折叠）；
  //   - 可见叶子行 = 祖先全部展开；父级聚合值（cells/rowTotals/计算字段）始终返回，
  //     折叠时前端/CSV 用父级行展示聚合值；
  //   - 展开/折叠是视图状态：行/列/总计仍按全部明细行计算，不改变任何聚合口径。
  const hasHierarchy = rowFields.length > 1;
  const defaultExpanded = input.expanded === undefined;
  const requestedExpanded = new Set(input.expanded ?? []);
  interface HierarchyTreeNode {
    node: PivotHierarchyNode;
    totals: PivotAccumulator[];
    colMap: Map<string, PivotAccumulator[]>;
  }
  const hierarchyTreeByPath = new Map<string, HierarchyTreeNode>();
  const hierarchyTreeOrder: HierarchyTreeNode[] = [];
  if (hasHierarchy) {
    for (const [, group] of sortedRowEntries) {
      for (let depth = 1; depth < group.parts.length; depth += 1) {
        const nodeParts = group.parts.slice(0, depth);
        const path = pivotHierarchyPath(nodeParts);
        let tree = hierarchyTreeByPath.get(path);
        if (!tree) {
          tree = {
            node: {
              path,
              parts: nodeParts,
              label: nodeParts.join(" / "),
              level: depth - 1,
              field: rowFields[depth - 1].field,
              parentPath: depth > 1 ? pivotHierarchyPath(nodeParts.slice(0, depth - 1)) : null,
              collapsible: true,
              expanded: defaultExpanded ? true : requestedExpanded.has(path),
              visible: true,
              leafCount: 0,
              cells: [],
              rowTotals: [],
            },
            totals: emptyAccumulators(),
            colMap: new Map(),
          };
          hierarchyTreeByPath.set(path, tree);
          hierarchyTreeOrder.push(tree);
        }
        tree.node.leafCount += 1;
        mergeAccumulators(tree.totals, group.totals);
        for (const [colKey, accumulators] of group.colMap) {
          let target = tree.colMap.get(colKey);
          if (!target) {
            target = emptyAccumulators();
            tree.colMap.set(colKey, target);
          }
          mergeAccumulators(target, accumulators);
        }
      }
    }
    for (const tree of hierarchyTreeOrder) {
      const node = tree.node;
      const parentTree = node.parentPath === null ? undefined : hierarchyTreeByPath.get(node.parentPath);
      node.visible = parentTree ? parentTree.node.visible && parentTree.node.expanded : true;
      const fullCells = effectiveColKeys.map((colKey) =>
        finalizeAll(tree.colMap.get(colKey) ?? emptyAccumulators()),
      );
      const fullTotals = finalizeAll(tree.totals);
      node.cells = fullCells.map((column) => column.slice(0, baseValueCount));
      node.rowTotals = fullTotals.slice(0, baseValueCount);
      if (calculatedEntries.length) {
        node.calculatedCells = fullCells.map((values) =>
          calculatedEntries.map((entry) => evaluateCalculated(entry.node, values)),
        );
        node.calculatedRowTotals = calculatedEntries.map((entry) => evaluateCalculated(entry.node, fullTotals));
      }
    }
  }

  // 全部叶子行（用于层级过滤；父级行不进 matrix.rows，由 hierarchy.nodes 携带聚合值）。
  const allLeafRows: PivotResultRow[] = sortedRowEntries.map(([, group], rowIndex) => {
    const row: PivotResultRow = {
      key: group.parts.join(" / "),
      parts: group.parts,
      cells: fullRowCells[rowIndex].map((column) => column.slice(0, baseValueCount)),
    };
    if (hasHierarchy) {
      row.level = group.parts.length - 1;
      row.path = pivotHierarchyPath(group.parts);
      if (group.parts.length > 1) row.parentPath = pivotHierarchyPath(group.parts.slice(0, group.parts.length - 1));
    }
    return row;
  });
  const visibleLeafIndexes: number[] = [];
  for (const [rowIndex, [, group]] of sortedRowEntries.entries()) {
    let visible = true;
    if (hasHierarchy) {
      for (let depth = 1; depth < group.parts.length; depth += 1) {
        const tree = hierarchyTreeByPath.get(pivotHierarchyPath(group.parts.slice(0, depth)));
        if (!tree || !tree.node.visible || !tree.node.expanded) {
          visible = false;
          break;
        }
      }
    }
    if (visible) visibleLeafIndexes.push(rowIndex);
  }
  const resultRows: PivotResultRow[] = visibleLeafIndexes.map((rowIndex) => allLeafRows[rowIndex]);
  const rowTotalsResult = visibleLeafIndexes.map((rowIndex) => fullRowTotals[rowIndex].slice(0, baseValueCount));
  const colTotalsResult = fullColTotals.map((column) => column.slice(0, baseValueCount));
  const fullCalculatedCells = calculatedEntries.length
    ? fullRowCells.map((column) =>
        column.map((values) => calculatedEntries.map((entry) => evaluateCalculated(entry.node, values))),
      )
    : undefined;
  const fullCalculatedRowTotals = calculatedEntries.length
    ? fullRowTotals.map((values) => calculatedEntries.map((entry) => evaluateCalculated(entry.node, values)))
    : undefined;
  const hierarchy: PivotHierarchy | undefined = hasHierarchy
    ? {
        fieldCount: rowFields.length,
        nodes: hierarchyTreeOrder.map((tree) => tree.node),
        expanded: hierarchyTreeOrder.filter((tree) => tree.node.expanded).map((tree) => tree.node.path),
        defaultExpanded,
        visibleRowCount: resultRows.length,
        collapsedCount: hierarchyTreeOrder.filter((tree) => tree.node.visible && !tree.node.expanded).length,
      }
    : undefined;

  const matrix: PivotMatrix = {
    rowFields: rowFields.map((field) => field.field),
    colFields: colFields.map((field) => field.field),
    valueFields: valueDefs.map((entry) => entry.def),
    rowKeys: resultRows.map((row) => row.key),
    colKeys: colLabels,
    colParts,
    rows: resultRows,
    rowTotals: rowTotalsResult,
    colTotals: colTotalsResult,
    grandTotal: fullGrandTotal.slice(0, baseValueCount),
    ...(hierarchy ? { hierarchy } : {}),
    ...(calculatedEntries.length
      ? {
          calculated: {
            fields: calculatedEntries.map((entry) => entry.def),
            cells: visibleLeafIndexes.map((rowIndex) => fullCalculatedCells![rowIndex]),
            rowTotals: visibleLeafIndexes.map((rowIndex) => fullCalculatedRowTotals![rowIndex]),
            colTotals: fullColTotals.map((values) => calculatedEntries.map((entry) => evaluateCalculated(entry.node, values))),
            grandTotal: calculatedEntries.map((entry) => evaluateCalculated(entry.node, fullGrandTotal)),
          },
        }
      : {}),
    meta: {
      sheetId: source.sheetId,
      sheetName: source.sheetName,
      range: source.range,
      headers: source.headers,
      sourceRows: source.rows.length,
      filteredRows: optionRows.length,
      skippedRows: source.skippedEmptyRows,
      rowGroups: sortedRowEntries.length,
      colGroups: effectiveColKeys.length,
      valueCount: baseValueCount,
      ...(hasHierarchy ? { visibleRows: resultRows.length } : {}),
      ...(calculatedEntries.length ? { calculatedCount: calculatedEntries.length } : {}),
      blankLabel: PIVOT_BLANK_LABEL,
      warnings: [...new Set(warnings)],
    },
  };
  return matrix;
}

export interface PivotComputeResult {
  source: PivotSourceData;
  matrix: PivotMatrix;
}

/** 便捷入口：从工作簿直接读取数据源并计算（service / 工具使用）。 */
export function computePivotForWorkbook(
  workbook: WorkbookContent,
  def: Pick<
    PivotTableDef,
    "source" | "rows" | "columns" | "values" | "filters" | "calculated" | "fieldOptions" | "expanded"
  >,
): PivotComputeResult {
  const source = readPivotSource(workbook, def.source);
  return {
    source,
    matrix: computePivot(source, {
      rows: def.rows,
      ...(def.columns?.length ? { columns: def.columns } : {}),
      values: def.values,
      ...(def.filters?.length ? { filters: def.filters } : {}),
      ...(def.calculated?.length ? { calculated: def.calculated } : {}),
      ...(def.fieldOptions && Object.keys(def.fieldOptions).length ? { fieldOptions: def.fieldOptions } : {}),
      ...(def.expanded !== undefined ? { expanded: def.expanded } : {}),
    }),
  };
}

// --------------------------------------------------------------------- csv

function csvEscape(text: string): string {
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * 把透视矩阵渲染为 CSV 文本（不含 BOM，由导出端点添加）。
 * 布局：行字段 | 每个列组合 × 每个值字段 | 计算字段（同一列组合下）|
 * （有列字段时）行总计与计算列 | 末尾总计行（含计算列）。
 * Batch 14：多行字段时按展开/折叠状态输出父级聚合行 + 可见叶子行，与前端预览一致；
 * 折叠父级的子行不出现，父级行值 = 子树聚合。
 */
export function pivotMatrixToCsv(matrix: PivotMatrix): string {
  const hasColFields = matrix.colFields.length > 0;
  const calculated = matrix.calculated;
  const calculatedFields = calculated?.fields ?? [];
  const header: string[] = [...matrix.rowFields];
  for (let col = 0; col < matrix.colKeys.length; col += 1) {
    for (const value of matrix.valueFields) {
      header.push(hasColFields ? `${matrix.colKeys[col]} / ${pivotValueLabel(value)}` : pivotValueLabel(value));
    }
    for (const field of calculatedFields) {
      header.push(hasColFields ? `${matrix.colKeys[col]} / ${field.label}` : field.label);
    }
  }
  if (hasColFields) {
    for (const value of matrix.valueFields) header.push(`总计 / ${pivotValueLabel(value)}`);
    for (const field of calculatedFields) header.push(`总计 / ${field.label}`);
  }
  const lines: string[] = [header.map(csvEscape).join(",")];
  for (const entry of pivotDisplayEntries(matrix)) {
    const cells: string[] = [];
    if (entry.kind === "group") {
      // 父级行：行字段列按层级填值（其余留空），值 = 子树聚合。
      cells.push(...entry.node.parts);
      while (cells.length < matrix.rowFields.length) cells.push("");
      for (const column of entry.node.cells) for (const value of column) cells.push(value.display);
      if (calculated) {
        for (const column of entry.node.calculatedCells ?? []) for (const value of column) cells.push(value.display);
      }
      if (hasColFields) {
        for (const value of entry.node.rowTotals) cells.push(value.display);
        if (calculated) {
          for (const value of entry.node.calculatedRowTotals ?? []) cells.push(value.display);
        }
      }
    } else {
      const row = entry.row;
      cells.push(...row.parts);
      for (const column of row.cells) for (const value of column) cells.push(value.display);
      if (calculated) {
        for (const column of calculated.cells[entry.rowIndex] ?? []) for (const value of column) cells.push(value.display);
      }
      if (hasColFields) {
        for (const value of matrix.rowTotals[entry.rowIndex]) cells.push(value.display);
        if (calculated) {
          for (const value of calculated.rowTotals[entry.rowIndex] ?? []) cells.push(value.display);
        }
      }
    }
    lines.push(cells.map(csvEscape).join(","));
  }
  const footer: string[] = ["总计"];
  for (const column of matrix.colTotals) for (const value of column) footer.push(value.display);
  if (calculated) for (const column of calculated.colTotals) for (const value of column) footer.push(value.display);
  if (hasColFields) {
    for (const value of matrix.grandTotal) footer.push(value.display);
    if (calculated) for (const value of calculated.grandTotal) footer.push(value.display);
  }
  lines.push(footer.map(csvEscape).join(","));
  return lines.join("\r\n");
}
