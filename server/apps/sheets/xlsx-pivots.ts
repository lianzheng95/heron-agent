/**
 * 在线表格 — 原生 XLSX 透视表写入（Batch 11 / v0.26.0）。
 *
 * 此前 XLSX 导出只能对数据透视表给 warning（ExcelJS 4.x 不能写 pivotTable/pivotCache）。
 * 本模块在 exceljs 产出 buffer 之后做一次 **OOXML 后处理**：把工作簿里的每个
 * `PivotTableDef` 写成 **Excel 原生数据透视表**（每张在线透视表一个**新工作表**）：
 *
 *   - `xl/pivotCache/pivotCacheDefinitionN.xml`：`cacheSource` 指向数据源工作表区域
 *     （`worksheetSource ref="A1:D9" sheet="数据"`）、`cacheFields`（共享项 `sharedItems`：
 *     维度字段枚举文本/数值/布尔/空白，纯数值值字段写 min/max 区间）、`refreshOnLoad="1"`
 *     让 Excel 打开时按源区域刷新；
 *   - `xl/pivotCache/pivotCacheRecordsN.xml`：数据源逐行记录（共享项 `<x>` / 数值 `<n>` /
 *     布尔 `<b>` / 错误 `<e>` / 空白 `<m>`），**最多 5000 行**，超出截断并 warning；
 *   - `xl/pivotTables/pivotTableN.xml`：`pivotTableDefinition`（`location` / 每字段
 *     `axis="axisRow"|"axisCol"|"axisPage"` 与 `items` / `rowFields` / `colFields` /
 *     `rowItems`（多行字段的父级小计行）/ `colItems`（多列字段的小计列）/ `pageFields`
 *     （filters → 页筛选；多值筛选用 `h="1"` 隐藏未选中的共享项）/ `dataFields`
 *     （sum/count/average/min/max → `subtotal`）/ `pivotTableStyleInfo`）；
 *   - 新工作表部件（`xl/worksheets/sheetN.xml` + rels → pivotTable）与
 *     `xl/_rels/workbook.xml.rels` 的 `pivotCacheDefinition` 关系、`xl/workbook.xml` 的
 *     `<pivotCaches>`、`[Content_Types].xml` 的三类 override；
 *   - 每份工作簿最多写 **10 个透视表**（多工作表共享额度），超出截断并 warning；
 *   - 计算字段无法原生映射（Excel 计算字段需要公式缓存/计算项），跳过并给中文 warning；
 *     在线预览/CSV 仍然包含计算字段。筛选（单值/多值/空白）都能映射成原生页筛选；
 *   - **没有透视表时完全不重写 ZIP**（与 exceljs 原始 buffer 字节级一致）；后处理任何异常
 *     （不是 ZIP、缺 workbook.xml、XML 结构异常…）都回退为原始 buffer + 中文 warning，
 *     导出本身绝不被破坏。
 *
 * OOXML 关系链（与 Excel 16 实际产物一致）：
 *   新 worksheet.rels → pivotTable；pivotTable.rels → pivotCacheDefinition；
 *   pivotCacheDefinition.rels → pivotCacheRecords；workbook.xml.rels → pivotCacheDefinition，
 *   workbook.xml 的 `<pivotCaches><pivotCache cacheId r:id>` 引用之（pivotTableDefinition
 *   的 `cacheId` 与之对应）。工作表 XML 本身不需要 pivotTable 标记。
 *
 * ZIP 读写与关系/Content-Types 工具复用 `xlsx-zip.ts`（Batch 11 从 `xlsx-charts.ts` 抽出）。
 * 本模块不依赖数据库 / Express / exceljs，只依赖 model + pivot + xlsx-zip，便于单元测试。
 */
import {
  colLabel,
  formatRange,
  parseSheetRange,
  type PivotAggregate,
  type PivotTableDef,
  type SheetTab,
  type WorkbookContent,
} from "./model.js";
import {
  PIVOT_BLANK_LABEL,
  comparePivotLabels,
  computePivot,
  pivotValueLabel,
  readPivotSource,
  type PivotSourceCell,
  type PivotSourceData,
} from "./pivot.js";
import {
  XML_DECL,
  XlsxZipError,
  addContentTypeOverrides,
  escapeXml,
  insertBefore,
  maxPartNumber,
  nextRelationshipId,
  openXlsxZip,
  readWorkbookSheetParts,
  relationshipXml,
  relationshipsDocument,
  relationshipsPartOf,
  writeXlsxZip,
  type ContentTypeOverride,
  type XlsxZipOutputEntry,
} from "./xlsx-zip.js";

// ---------------------------------------------------------------- 常量

/** 一次 XLSX 导出最多写入的原生透视表数量（多工作表共享）。 */
export const MAX_XLSX_PIVOTS = 10;

/** 单个透视表写入 pivotCacheRecords 的最大行数（超出截断并 warning）。 */
export const MAX_PIVOT_CACHE_RECORDS = 5_000;

const SPREADSHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const REL_TYPE_WORKSHEET = `${OFFICE_REL_NS}/worksheet`;
const REL_TYPE_PIVOT_TABLE = `${OFFICE_REL_NS}/pivotTable`;
const REL_TYPE_PIVOT_CACHE_DEFINITION = `${OFFICE_REL_NS}/pivotCacheDefinition`;
const REL_TYPE_PIVOT_CACHE_RECORDS = `${OFFICE_REL_NS}/pivotCacheRecords`;

const CONTENT_TYPE_WORKSHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const CONTENT_TYPE_PIVOT_TABLE = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml";
const CONTENT_TYPE_PIVOT_CACHE_DEFINITION =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml";
const CONTENT_TYPE_PIVOT_CACHE_RECORDS =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml";

/** Excel 工作表名上限（与 export.ts / model.ts 的清洗规则一致）。 */
const MAX_SHEET_NAME = 31;

const PIVOT_AGGREGATE_SUBTOTAL: Record<PivotAggregate, string | undefined> = {
  sum: undefined,
  count: "count",
  average: "average",
  min: "min",
  max: "max",
};

/** 可预期的透视表后处理错误（`code` 供测试/日志区分，信息为中文）。 */
export class XlsxPivotError extends Error {
  readonly code: string;

  constructor(message: string, code = "bad_pivot") {
    super(message);
    this.name = "XlsxPivotError";
    this.code = code;
  }
}

// ---------------------------------------------------------------- 统计 / 结果

export interface XlsxPivotPostStats {
  /** 实际写入的原生透视表数量。 */
  pivots: number;
  /** 因数据源无效/字段冲突/异常而跳过的透视表数量。 */
  skipped: number;
  /** 超过 10 个上限被截断的透视表数量。 */
  truncated: number;
  /** 写入 pivotCacheRecords 的总行数。 */
  records: number;
  /** 因超过 5000 行而被截断记录数量的透视表数量。 */
  truncatedRecords: number;
}

export interface XlsxPivotPostResult {
  /** 后处理后的 buffer；失败或没有透视表时是原始 buffer。 */
  buffer: Buffer;
  /** 中文警告（截断/计算字段/回退说明），HTTP 与 Agent 会返回给用户。 */
  warnings: string[];
  /** 是否真的改写了 XLSX（false = 没有透视表、全部跳过或失败回退）。 */
  changed: boolean;
  stats: XlsxPivotPostStats;
}

const EMPTY_STATS: XlsxPivotPostStats = {
  pivots: 0,
  skipped: 0,
  truncated: 0,
  records: 0,
  truncatedRecords: 0,
};

// ---------------------------------------------------------------- 字段规划

type SharedItemKind = "s" | "n" | "b" | "m";

interface FieldItem {
  /** 在线透视引擎使用的「显示值」键（空白为 `(空白)`，数值可能带数字格式）。 */
  label: string;
  kind: SharedItemKind;
  /** kind = n 时的原始数值（写 `<n v>`）。 */
  number?: number;
  /** kind = b 时的布尔值。 */
  boolean?: boolean;
}

interface CacheFieldPlan {
  name: string;
  index: number;
  /** true = sharedItems 逐项枚举（记录用 `<x>` 引用）；false = 纯数值区间 + 记录写 `<n>`。 */
  enumerated: boolean;
  items: FieldItem[];
  /** 显示值 → 共享项下标。 */
  itemIndex: Map<string, number>;
  minValue?: number;
  maxValue?: number;
  integer: boolean;
  /** 被用作行/列/页字段（需要 pivotField.items）。 */
  dimension: boolean;
}

interface DataFieldPlan {
  index: number;
  name: string;
  aggregate: PivotAggregate;
}

interface PivotFieldRole {
  index: number;
  /** 行/列/页字段在共享项列表中的顺序（按在线引擎的排序输出）。 */
  order: string[];
}

type RowAxisItem = number[];
interface ColAxisItem {
  path: number[];
  type: "data" | "default" | "grand";
  dataField?: number;
}

interface PivotRenderPlan {
  hostSheet: SheetTab;
  def: PivotTableDef;
  /** 新工作表（原生透视表承载表）的名称。 */
  sheetName: string;
  sourceXlsxName: string;
  /** `worksheetSource ref`（如 A1:D9）。 */
  sourceRef: string;
  fields: CacheFieldPlan[];
  rowFields: PivotFieldRole[];
  colFields: PivotFieldRole[];
  pageFields: Array<PivotFieldRole & { selected: Set<string>; allSelected: boolean }>;
  dataFields: DataFieldPlan[];
  rowAxisItems: RowAxisItem[];
  colAxisItems: ColAxisItem[];
  records: string;
  recordCount: number;
  truncatedRecords: number;
  pivotName: string;
  warnings: string[];
}

// ---------------------------------------------------------------- 小工具

function resolveFieldIndex(headers: readonly string[], field: string): number {
  const exact = headers.indexOf(field);
  if (exact >= 0) return exact;
  const lower = field.toLowerCase();
  return headers.findIndex((header) => header.toLowerCase() === lower);
}

/** 与 pivot.ts 一致的单元格显示值（错误码优先、空白 `(空白)`）。 */
function cellLabel(cell: PivotSourceCell | undefined): string {
  if (!cell) return PIVOT_BLANK_LABEL;
  if (cell.error) return cell.error;
  if (cell.value === null) return PIVOT_BLANK_LABEL;
  return cell.display;
}

/** 首行表头裁剪后的数据源区域引用（A1 记法，不含 $ 与表名）。 */
function sourceRangeRef(source: PivotSourceData, fieldCount: number): string {
  const parsed = parseSheetRange(source.range, { allowWholeColumn: false, allowWholeRow: false });
  if (!parsed.ok) {
    throw new XlsxPivotError(`数据源区域无法解析：${source.range}`, "bad_source");
  }
  const endCol = Math.min(parsed.range.endCol, source.startCol + Math.max(0, fieldCount - 1));
  return formatRange({
    startRow: source.startRow,
    startCol: source.startCol,
    endRow: Math.max(source.startRow, parsed.range.endRow),
    endCol: Math.max(source.startCol, endCol),
  });
}

/** 新工作表名：清洗非法字符、≤31 字、大小写不敏感去重。 */
function pivotSheetName(base: string, used: Set<string>): string {
  let name = base.replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_SHEET_NAME) || "透视表";
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  for (let index = 2; index < 999; index += 1) {
    const suffix = `(${index})`;
    const candidate = `${name.slice(0, Math.max(1, MAX_SHEET_NAME - suffix.length))}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return `透视表${used.size + 1}`;
}

/** pivotTableDefinition 的 name 在工作簿内必须唯一（Excel 约束）。 */
function uniquePivotName(base: string, used: Set<string>): string {
  const name = base.trim().slice(0, 60) || "透视表";
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  for (let index = 2; index < 999; index += 1) {
    const candidate = `${name}(${index})`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return `透视表${used.size + 1}`;
}

/** 数据字段显示名（Excel 要求唯一）。 */
function uniqueDataFieldName(base: string, used: Set<string>): string {
  const name = base.trim().slice(0, 120) || "值";
  if (!used.has(name.toLowerCase())) {
    used.add(name.toLowerCase());
    return name;
  }
  for (let index = 2; index < 999; index += 1) {
    const candidate = `${name} (${index})`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return name;
}

// ---------------------------------------------------------------- 缓存字段规划

/** 按在线引擎的排序规则对共享项排序（数字优先、文本 Unicode、空白最后）。 */
function sortLabels(labels: readonly string[]): string[] {
  return [...labels].sort(comparePivotLabels);
}

/**
 * 规划一个 cacheField（与 Excel 16 实际产物的规则一致）：
 *   - **维度字段**（行/列/页）：逐项枚举 sharedItems（文本 `<s>` / 数值 `<n>` / 布尔 `<b>` /
 *     空白 `<m>`），记录用 `<x v="共享项下标"/>` 引用；
 *   - **非维度字段**（纯值字段）：不枚举共享项（文本字段写 `<sharedItems/>`，记录用字面量
 *     `<s>`；纯数值字段写 min/max 区间，记录用 `<n>`）。
 * 文本维度字段带空白时 Excel 写 `containsBlank="1"`；混合类型写 `containsMixedTypes="1"`，
 * 不能写 `containsSemiMixedTypes="0" containsString="1"`（Excel 会判定文件损坏）。
 * `order` 是要优先采用的显示值顺序（行/列字段按在线矩阵输出顺序），其余值按自然排序追加。
 */
function planCacheField(
  name: string,
  index: number,
  cells: readonly (PivotSourceCell | undefined)[],
  dimension: boolean,
  order: string[] | undefined,
): CacheFieldPlan {
  const firstKind = new Map<string, FieldItem>();
  let minValue: number | undefined;
  let maxValue: number | undefined;
  let integer = true;
  let hasNonNumber = false;
  for (const cell of cells) {
    const label = cellLabel(cell);
    if (label === PIVOT_BLANK_LABEL) {
      if (dimension && !firstKind.has(label)) firstKind.set(label, { label, kind: "m" });
      continue;
    }
    const numeric = !cell?.error && typeof cell?.value === "number" && Number.isFinite(cell.value);
    if (numeric) {
      const value = cell!.value as number;
      minValue = minValue === undefined ? value : Math.min(minValue, value);
      maxValue = maxValue === undefined ? value : Math.max(maxValue, value);
      if (!Number.isInteger(value)) integer = false;
    } else {
      hasNonNumber = true;
    }
    if (!dimension || firstKind.has(label)) continue;
    if (numeric) firstKind.set(label, { label, kind: "n", number: cell!.value as number });
    else if (!cell?.error && typeof cell?.value === "boolean") {
      firstKind.set(label, { label, kind: "b", boolean: cell.value });
    } else {
      firstKind.set(label, { label, kind: "s" });
    }
  }
  if (!dimension) {
    // 非维度字段：纯数值 → min/max 区间；含文本/布尔/错误 → 空 sharedItems（记录写字面量）。
    const range = !hasNonNumber && minValue !== undefined;
    return {
      name,
      index,
      enumerated: false,
      items: [],
      itemIndex: new Map(),
      ...(range ? { minValue, maxValue } : {}),
      integer,
      dimension: false,
    };
  }

  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const label of order ?? []) {
    if (!firstKind.has(label) || seen.has(label)) continue;
    seen.add(label);
    ordered.push(label);
  }
  for (const label of sortLabels([...firstKind.keys()])) {
    if (seen.has(label)) continue;
    seen.add(label);
    ordered.push(label);
  }
  const items = ordered.map((label) => firstKind.get(label)!);
  const itemIndex = new Map<string, number>();
  items.forEach((item, position) => itemIndex.set(item.label, position));
  return {
    name,
    index,
    enumerated: true,
    items,
    itemIndex,
    integer,
    dimension: true,
  };
}

// ---------------------------------------------------------------- 透视表规划

interface PivotTask {
  hostSheet: SheetTab;
  def: PivotTableDef;
  sourceSheetPart: string;
  sourceXlsxName: string;
}

function planPivot(
  workbook: WorkbookContent,
  task: PivotTask,
  usedSheetNames: Set<string>,
  usedPivotNames: Set<string>,
): PivotRenderPlan {
  const warnings: string[] = [];
  const def = task.def;
  // 1) 读取数据源 + 在线计算结果（原生布局从同一份归一化数据派生，保证数值口径一致）。
  const source = readPivotSource(workbook, def.source);
  if (!source.rows.length) {
    throw new XlsxPivotError(`数据源区域 ${source.range} 没有明细行（首行之后为空）`, "empty_source");
  }
  const matrix = computePivot(source, {
    rows: def.rows,
    ...(def.columns?.length ? { columns: def.columns } : {}),
    values: def.values,
    ...(def.filters?.length ? { filters: def.filters } : {}),
    ...(def.calculated?.length ? { calculated: def.calculated } : {}),
  });
  // 数据源读取/归一化的 warning（尾部空列裁剪、空表头命名、重复表头重命名）与在线引擎的
  // 字段 warning（未知字段被忽略）同样要让用户知道，因为 Excel 刷新时会重读首行表头。
  warnings.push(...source.warnings);
  for (const warning of matrix.meta.warnings) {
    if (!warnings.includes(warning)) warnings.push(warning);
  }

  // 2) 行/列/页/值字段索引（calcated 之外的矩阵字段都已归一化为真实表头名）。
  const rowIndexes: number[] = [];
  for (const field of matrix.rowFields) {
    const index = resolveFieldIndex(source.headers, field);
    if (index >= 0 && !rowIndexes.includes(index)) rowIndexes.push(index);
  }
  const colIndexes: number[] = [];
  for (const field of matrix.colFields) {
    const index = resolveFieldIndex(source.headers, field);
    if (index >= 0 && !colIndexes.includes(index)) colIndexes.push(index);
  }
  const pagePlans: PivotRenderPlan["pageFields"] = [];
  const seenPage = new Set<number>();
  for (const filter of def.filters ?? []) {
    const index = resolveFieldIndex(source.headers, filter.field);
    if (index < 0) {
      warnings.push(
        `工作表「${task.hostSheet.name}」的透视表《${def.name}》过滤字段「${filter.field}」在数据源中不存在，原生透视表未设置该页筛选。`,
      );
      continue;
    }
    if (rowIndexes.includes(index) || colIndexes.includes(index)) {
      throw new XlsxPivotError(
        `过滤字段「${source.headers[index]}」同时用于行/列字段，Excel 原生透视表不支持，未写入 XLSX`,
        "conflict_field",
      );
    }
    if (seenPage.has(index)) continue;
    seenPage.add(index);
    pagePlans.push({ index, order: [], selected: new Set(), allSelected: true });
  }
  for (const field of rowIndexes) {
    if (colIndexes.includes(field)) {
      throw new XlsxPivotError(
        `字段「${source.headers[field]}」同时用于行字段与列字段，Excel 原生透视表不支持，未写入 XLSX`,
        "conflict_field",
      );
    }
  }
  const dataFieldsBase: DataFieldPlan[] = [];
  const usedDataNames = new Set<string>();
  const valueFieldIndexes: number[] = [];
  for (const value of matrix.valueFields) {
    const index = resolveFieldIndex(source.headers, value.field);
    if (index < 0) continue;
    valueFieldIndexes.push(index);
    dataFieldsBase.push({
      index,
      name: uniqueDataFieldName(pivotValueLabel(value), usedDataNames),
      aggregate: value.aggregate,
    });
  }
  if (!dataFieldsBase.length) {
    throw new XlsxPivotError("没有可映射到原生透视表的值字段", "no_values");
  }

  // 3) 字段共享项：行/列字段按在线矩阵排序输出，页字段按自然排序，其余按首次出现顺序。
  const usedFields = new Set<number>([...rowIndexes, ...colIndexes, ...pagePlans.map((page) => page.index)]);
  const fields: CacheFieldPlan[] = [];
  for (let index = 0; index < source.headers.length; index += 1) {
    const cells = source.rows.map((line) => line[index]);
    const dimension = usedFields.has(index);
    let order: string[] | undefined;
    const rowOrdinal = rowIndexes.indexOf(index);
    if (rowOrdinal >= 0) {
      order = matrix.rows.map((row) => row.parts[rowOrdinal]);
    } else {
      const colOrdinal = colIndexes.indexOf(index);
      if (colOrdinal >= 0) order = matrix.colParts.map((parts) => parts[colOrdinal]);
    }
    fields.push(planCacheField(source.headers[index], index, cells, dimension, order));
  }
  const fieldByIndex = new Map(fields.map((field) => [field.index, field]));
  const roleOf = (index: number): PivotFieldRole => {
    const field = fieldByIndex.get(index);
    if (!field) throw new XlsxPivotError(`字段索引 ${index} 不存在`, "bad_source");
    return { index, order: field.items.map((item) => item.label) };
  };
  const rowFields = rowIndexes.map(roleOf);
  const colFields = colIndexes.map(roleOf);
  for (const page of pagePlans) page.order = fieldByIndex.get(page.index)!.items.map((item) => item.label);
  const dataFields = dataFieldsBase;

  // 4) 页筛选：单值 → pageField item；多值 → 隐藏未选中的共享项（Excel 原生多选页筛选）。
  const filterFieldBySourceIndex = new Map(
    (def.filters ?? []).map((filter) => [resolveFieldIndex(source.headers, filter.field), filter] as const),
  );
  for (const page of pagePlans) {
    const filter = filterFieldBySourceIndex.get(page.index);
    const raw = new Set((filter?.values ?? []).map((value) => value.trim()));
    const labels = page.order;
    const selectedLabels = new Set<string>();
    for (const label of labels) {
      if (raw.has(label) || (label === PIVOT_BLANK_LABEL && (raw.has("") || raw.has(PIVOT_BLANK_LABEL)))) {
        selectedLabels.add(label);
      }
    }
    if (!raw.size) {
      page.allSelected = true;
    } else if (!selectedLabels.size) {
      // 过滤值没有任何命中：原生页筛选无法表达「空结果」，保持全部并 warning。
      page.allSelected = true;
      warnings.push(
        `工作表「${task.hostSheet.name}」的透视表《${def.name}》过滤字段「${source.headers[page.index]}」的过滤值没有命中任何数据，原生透视表按「全部」写入（在线预览仍是空结果）。`,
      );
    } else {
      page.selected = selectedLabels;
      page.allSelected = selectedLabels.size === labels.length;
    }
  }

  // 5) 行/列轴布局（多字段时生成父级小计行 / 小计列，与 Excel 原生布局一致）。
  const rowAxisItems: RowAxisItem[] = [];
  if (rowFields.length) {
    const seenPrefix = new Set<string>();
    for (const row of matrix.rows) {
      const indexPath = row.parts.map((label, ordinal) => {
        const field = fieldByIndex.get(rowIndexes[ordinal])!;
        const item = field.itemIndex.get(label);
        return item ?? 0;
      });
      for (let depth = 1; depth <= indexPath.length; depth += 1) {
        const prefix = indexPath.slice(0, depth);
        if (depth < indexPath.length) {
          const key = prefix.join("|");
          if (seenPrefix.has(key)) continue;
          seenPrefix.add(key);
        }
        rowAxisItems.push(prefix);
      }
    }
  }
  const dataAxis = dataFields.length > 1;
  const colAxisItems: ColAxisItem[] = [];
  {
    const leafPaths = matrix.colParts.map((parts) =>
      parts.map((label, ordinal) => {
        const field = fieldByIndex.get(colIndexes[ordinal])!;
        return field.itemIndex.get(label) ?? 0;
      }),
    );
    if (!colFields.length) {
      if (dataAxis) {
        for (let dataField = 0; dataField < dataFields.length; dataField += 1) {
          colAxisItems.push({ path: [dataField], type: "data", dataField });
        }
      } else {
        colAxisItems.push({ path: [], type: "data" });
      }
    } else {
      leafPaths.forEach((combo, position) => {
        if (dataAxis) {
          for (let dataField = 0; dataField < dataFields.length; dataField += 1) {
            colAxisItems.push({ path: [...combo, dataField], type: "data", dataField });
          }
        } else {
          colAxisItems.push({ path: [...combo], type: "data" });
        }
        const next = leafPaths[position + 1];
        for (let level = colFields.length - 1; level >= 1; level -= 1) {
          const sameGroup = next !== undefined && next.slice(0, level).every((value, offset) => value === combo[offset]);
          if (sameGroup) continue;
          const prefix = combo.slice(0, level);
          if (dataAxis) {
            for (let dataField = 0; dataField < dataFields.length; dataField += 1) {
              colAxisItems.push({ path: [...prefix, dataField], type: "default", dataField });
            }
          } else {
            colAxisItems.push({ path: [...prefix], type: "default" });
          }
        }
      });
      if (dataAxis) {
        for (let dataField = 0; dataField < dataFields.length; dataField += 1) {
          colAxisItems.push({ path: [], type: "grand", dataField });
        }
      } else {
        colAxisItems.push({ path: [], type: "grand" });
      }
    }
  }
  if (colFields.length > 1 && colAxisItems.length > 64) {
    // 列组合过多时原生布局列数会爆炸（Excel 有 16384 列上限），跳过该表更安全。
    throw new XlsxPivotError(
      `列字段组合过多（${colAxisItems.length} 列），超过原生透视表可安全写入的规模`,
      "too_many_columns",
    );
  }

  // 6) 缓存记录（≤5000 行，超出截断）。
  const truncated = source.rows.length > MAX_PIVOT_CACHE_RECORDS;
  const recordRows = source.rows.slice(0, MAX_PIVOT_CACHE_RECORDS);
  const recordChunks: string[] = [];
  for (const line of recordRows) {
    const cells: string[] = [];
    for (const field of fields) {
      const cell = line[field.index];
      if (field.enumerated) {
        const label = cellLabel(cell);
        const sharedIndex = field.itemIndex.get(label);
        cells.push(`<x v="${sharedIndex ?? 0}"/>`);
        continue;
      }
      if (!cell || cell.value === null) {
        cells.push("<m/>");
      } else if (cell.error) {
        cells.push(`<e v="${escapeXml(cell.error)}"/>`);
      } else if (typeof cell.value === "number" && Number.isFinite(cell.value)) {
        cells.push(`<n v="${numberText(cell.value)}"/>`);
      } else if (typeof cell.value === "boolean") {
        cells.push(`<b v="${cell.value ? 1 : 0}"/>`);
      } else {
        cells.push(`<s v="${escapeXml(cell.display)}"/>`);
      }
    }
    recordChunks.push(`<r>${cells.join("")}</r>`);
  }
  const records = recordChunks.join("");

  // 7) 计算字段无法原生映射：给中文 warning（不影响基础值字段）。
  const calculated = (def.calculated ?? []).filter((entry) => entry.label.trim());
  if (calculated.length) {
    warnings.push(
      `工作表「${task.hostSheet.name}」的透视表《${def.name}》有 ${calculated.length} 个计算字段（${calculated
        .slice(0, 5)
        .map((entry) => entry.label)
        .join(
          "、",
        )}${calculated.length > 5 ? " 等" : ""}）：Excel 原生透视表无法写入计算字段（需要计算项/公式缓存），已跳过；在线预览与透视结果 CSV 仍包含这些列。`,
    );
  }
  if (truncated) {
    warnings.push(
      `工作表「${task.hostSheet.name}」的透视表《${def.name}》数据源有 ${source.rows.length} 行，超过原生缓存记录上限 ${MAX_PIVOT_CACHE_RECORDS} 行，pivotCacheRecords 只写入前 ${MAX_PIVOT_CACHE_RECORDS} 行；Excel 打开时会按源区域刷新为完整数据。`,
    );
  }

  return {
    hostSheet: task.hostSheet,
    def,
    sheetName: pivotSheetName(def.name || "透视表", usedSheetNames),
    sourceXlsxName: task.sourceXlsxName,
    sourceRef: sourceRangeRef(source, source.headers.length),
    fields,
    rowFields,
    colFields,
    pageFields: pagePlans,
    dataFields,
    rowAxisItems,
    colAxisItems,
    records,
    recordCount: recordRows.length,
    truncatedRecords: truncated ? 1 : 0,
    pivotName: uniquePivotName(def.name || "透视表", usedPivotNames),
    warnings,
  };
}

// ---------------------------------------------------------------- XML 片段

function numberText(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 1e10) / 1e10);
}

/**
 * sharedItems 序列化（严格对齐 Excel 16 的写法，避免 Excel 判定「文件损坏」）：
 *   - 文本维度字段：`<sharedItems count="N">`（含空白时加 containsBlank="1"）；
 *   - 数值维度字段：containsSemiMixedTypes="0" containsString="0" containsNumber="1"
 *     + containsInteger/minValue/maxValue + count（含空白时加 containsBlank="1"）；
 *   - 混合维度字段：containsMixedTypes="1" containsNumber="1"（数值全为整数时
 *     containsInteger="1" + min/max）+ count，**不写 containsString**
 *     （Excel 不接受 `containsSemiMixedTypes="0" containsString="1"` 这种组合）；
 *   - 布尔维度字段：containsBoolean="1" + count；
 *   - 非维度字段：纯数值写区间（无 count/无子项），否则 `<sharedItems/>`（记录写字面量）。
 */
function sharedItemsXml(field: CacheFieldPlan): string {
  if (!field.enumerated) {
    if (field.minValue === undefined || field.maxValue === undefined) return "<sharedItems/>";
    const attrs = [
      'containsSemiMixedTypes="0"',
      'containsString="0"',
      'containsNumber="1"',
      field.integer ? 'containsInteger="1"' : "",
      `minValue="${numberText(field.minValue)}"`,
      `maxValue="${numberText(field.maxValue)}"`,
    ].filter(Boolean);
    return `<sharedItems ${attrs.join(" ")}/>`;
  }
  const kinds = new Set(field.items.map((item) => item.kind));
  const hasNumber = kinds.has("n");
  const hasText = kinds.has("s");
  const hasBoolean = kinds.has("b");
  const hasBlank = kinds.has("m");
  const attrs: string[] = [];
  const numbers = field.items.filter((item) => item.kind === "n").map((item) => item.number!);
  const integers = numbers.every((value) => Number.isInteger(value));
  if (hasNumber && hasText) {
    attrs.push('containsMixedTypes="1"', 'containsNumber="1"');
    if (integers) attrs.push('containsInteger="1"');
    attrs.push(`minValue="${numberText(Math.min(...numbers))}"`, `maxValue="${numberText(Math.max(...numbers))}"`);
  } else if (hasNumber && !hasBoolean) {
    // Excel 在含空白的数值维度字段上不写 containsSemiMixedTypes（写了会判定文件损坏），
    // 只写 containsString="0" / containsNumber / containsInteger / min-max / containsBlank。
    if (!hasBlank) attrs.push('containsSemiMixedTypes="0"');
    attrs.push('containsString="0"', 'containsNumber="1"');
    if (integers) attrs.push('containsInteger="1"');
    attrs.push(`minValue="${numberText(Math.min(...numbers))}"`, `maxValue="${numberText(Math.max(...numbers))}"`);
  } else if (hasBoolean && !hasNumber && !hasText) {
    attrs.push('containsBoolean="1"');
  }
  if (hasBlank) attrs.push('containsBlank="1"');
  attrs.push(`count="${field.items.length}"`);
  const items = field.items
    .map((item) => {
      if (item.kind === "m") return "<m/>";
      if (item.kind === "n") return `<n v="${numberText(item.number ?? 0)}"/>`;
      if (item.kind === "b") return `<b v="${item.boolean ? 1 : 0}"/>`;
      return `<s v="${escapeXml(item.label)}"/>`;
    })
    .join("");
  return `<sharedItems ${attrs.join(" ")}>${items}</sharedItems>`;
}

function cacheFieldsXml(fields: readonly CacheFieldPlan[]): string {
  return fields
    .map(
      (field) =>
        `<cacheField name="${escapeXml(field.name)}" numFmtId="0">${sharedItemsXml(field)}</cacheField>`,
    )
    .join("");
}

/** `<x>` 序列：下标 0 写空 `<x/>`（Excel 同款压缩），其余写 `<x v="n"/>`。 */
function indexListXml(indexes: readonly number[]): string {
  return indexes.map((value) => (value === 0 ? "<x/>" : `<x v="${value}"/>`)).join("");
}

function rowItemXml(path: readonly number[]): string {
  return `<i>${indexListXml(path)}</i>`;
}

function colItemXml(item: ColAxisItem, dataAxis: boolean): string {
  const attrs: string[] = [];
  if (item.type === "default") attrs.push('t="default"');
  if (item.type === "grand") attrs.push('t="grand"');
  if (dataAxis && (item.dataField ?? 0) > 0) attrs.push(`i="${item.dataField}"`);
  const attributeText = attrs.length ? ` ${attrs.join(" ")}` : "";
  if (item.type === "grand") return `<i${attributeText}><x/></i>`;
  return `<i${attributeText}>${indexListXml(item.path)}</i>`;
}

function pivotFieldXml(plan: PivotRenderPlan): string {
  const parts: string[] = [];
  const fieldXml = (index: number): string => {
    const field = plan.fields[index];
    const row = plan.rowFields.some((role) => role.index === index);
    const col = plan.colFields.some((role) => role.index === index);
    const page = plan.pageFields.find((role) => role.index === index);
    const data = plan.dataFields.some((value) => value.index === index);
    if (!row && !col && !page) {
      return data ? '<pivotField dataField="1" showAll="0"/>' : '<pivotField showAll="0"/>';
    }
    const attrs: string[] = [];
    if (row) attrs.push('axis="axisRow"');
    else if (col) attrs.push('axis="axisCol"');
    else attrs.push('axis="axisPage"');
    attrs.push('showAll="0"');
    if (data) attrs.push('dataField="1"');
    // 多选页筛选：未选中的共享项标 `h="1"`（与 Excel 原生多选页筛选一致）；
    // 单选时用 pageField 的 item 属性表达，与 Excel 生成的文件一致（不写 h）。
    const hidden = new Set<string>();
    if (page && !page.allSelected && page.selected.size > 1) {
      for (const label of page.order) {
        if (!page.selected.has(label)) hidden.add(label);
      }
    }
    const items = plan.fields[index].items
      .map((item, position) =>
        hidden.has(item.label)
          ? `<item h="1" x="${position}"/>`
          : position === 0
            ? "<item x=\"0\"/>"
            : `<item x="${position}"/>`,
      )
      .join("");
    return `<pivotField ${attrs.join(" ")}><items count="${plan.fields[index].items.length + 1}">${items}<item t="default"/></items></pivotField>`;
  };
  for (let index = 0; index < plan.fields.length; index += 1) parts.push(fieldXml(index));
  return `<pivotFields count="${plan.fields.length}">${parts.join("")}</pivotFields>`;
}

function dataFieldsXml(plan: PivotRenderPlan): string {
  const rendered = plan.dataFields
    .map((value) => {
      const subtotal = PIVOT_AGGREGATE_SUBTOTAL[value.aggregate];
      const attrs = [
        `name="${escapeXml(value.name)}"`,
        `fld="${value.index}"`,
        'baseField="0"',
        'baseItem="0"',
        subtotal ? `subtotal="${subtotal}"` : "",
      ].filter(Boolean);
      return `<dataField ${attrs.join(" ")}/>`;
    })
    .join("");
  return `<dataFields count="${plan.dataFields.length}">${rendered}</dataFields>`;
}

/** 计算 location（A1 引用）与 firstHeaderRow/firstDataRow/firstDataCol（与 Excel 原生布局一致）。 */
function pivotLocation(plan: PivotRenderPlan): {
  ref: string;
  firstHeaderRow: number;
  firstDataRow: number;
  firstDataCol: number;
  pageRows: boolean;
} {
  const hasColumns = plan.colFields.length > 0;
  const dataAxis = plan.dataFields.length > 1;
  const headerRows = hasColumns ? 1 + plan.colFields.length + (dataAxis ? 1 : 0) : 1;
  const startRow = plan.pageFields.length ? 2 : 0;
  const totalRows = headerRows + plan.rowAxisItems.length + 1; // +1 = 总计行
  const totalCols = 1 + plan.colAxisItems.length; // 1 = 行标签列（outline 布局多行字段共用）
  const startCol = 0;
  return {
    ref: `${colLabel(startCol)}${startRow + 1}:${colLabel(startCol + totalCols - 1)}${startRow + totalRows}`,
    firstHeaderRow: 1,
    firstDataRow: headerRows,
    firstDataCol: 1,
    pageRows: plan.pageFields.length > 0,
  };
}

function pivotTableXml(plan: PivotRenderPlan, cacheId: number): string {
  const dataAxis = plan.dataFields.length > 1;
  const location = pivotLocation(plan);
  const locationAttrs = [
    `ref="${location.ref}"`,
    `firstHeaderRow="${location.firstHeaderRow}"`,
    `firstDataRow="${location.firstDataRow}"`,
    `firstDataCol="${location.firstDataCol}"`,
    location.pageRows ? 'rowPageCount="1" colPageCount="1"' : "",
  ].filter(Boolean);
  const rowFieldsXml = `<rowFields count="${plan.rowFields.length}">${plan.rowFields
    .map((field) => `<field x="${field.index}"/>`)
    .join("")}</rowFields>`;
  const rowItemsXml = `<rowItems count="${plan.rowAxisItems.length + 1}">${plan.rowAxisItems
    .map(rowItemXml)
    .join("")}<i t="grand"><x/></i></rowItems>`;
  const colFieldsList = [
    ...plan.colFields.map((field) => `<field x="${field.index}"/>`),
    ...(dataAxis ? ['<field x="-2"/>'] : []),
  ];
  const colFieldsXml = colFieldsList.length
    ? `<colFields count="${colFieldsList.length}">${colFieldsList.join("")}</colFields>`
    : "";
  const colItemsXml = `<colItems count="${plan.colAxisItems.length}">${plan.colAxisItems
    .map((item) => colItemXml(item, dataAxis))
    .join("")}</colItems>`;
  const pageFieldsXml = plan.pageFields.length
    ? `<pageFields count="${plan.pageFields.length}">${plan.pageFields
        .map((page) => {
          const selected = page.allSelected ? undefined : page.selected.values().next().value as string | undefined;
          if (selected !== undefined && page.selected.size === 1) {
            const index = plan.fields[page.index].itemIndex.get(selected) ?? 0;
            return `<pageField fld="${page.index}" item="${index}" hier="-1"/>`;
          }
          return `<pageField fld="${page.index}" hier="-1"/>`;
        })
        .join("")}</pageFields>`
    : "";
  return (
    `${XML_DECL}<pivotTableDefinition xmlns="${SPREADSHEET_NS}" name="${escapeXml(plan.pivotName)}" cacheId="${cacheId}" ` +
    'applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" ' +
    'applyAlignmentFormats="0" applyWidthHeightFormats="1" dataCaption="值" updatedVersion="6" ' +
    'minRefreshableVersion="3" useAutoFormatting="1" itemPrintTitles="1" createdVersion="6" ' +
    'indent="0" outline="1" outlineData="1" multipleFieldFilters="0">' +
    `<location ${locationAttrs.join(" ")}/>` +
    pivotFieldXml(plan) +
    rowFieldsXml +
    rowItemsXml +
    colFieldsXml +
    colItemsXml +
    pageFieldsXml +
    dataFieldsXml(plan) +
    '<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>' +
    "</pivotTableDefinition>"
  );
}

function cacheDefinitionXml(plan: PivotRenderPlan): string {
  return (
    `${XML_DECL}<pivotCacheDefinition xmlns="${SPREADSHEET_NS}" xmlns:r="${OFFICE_REL_NS}" r:id="rId1" ` +
    `refreshOnLoad="1" createdVersion="6" refreshedVersion="6" minRefreshableVersion="3" recordCount="${plan.recordCount}">` +
    `<cacheSource type="worksheet"><worksheetSource ref="${escapeXml(plan.sourceRef)}" sheet="${escapeXml(
      plan.sourceXlsxName,
    )}"/></cacheSource>` +
    `<cacheFields count="${plan.fields.length}">${cacheFieldsXml(plan.fields)}</cacheFields>` +
    "<extLst><ext uri=\"{725AE2AE-9491-48be-B2B4-4EB974FC3084}\" xmlns:x14=\"http://schemas.microsoft.com/office/spreadsheetml/2009/9/main\"><x14:pivotCacheDefinition/></ext></extLst>" +
    "</pivotCacheDefinition>"
  );
}

function cacheRecordsXml(plan: PivotRenderPlan): string {
  return `${XML_DECL}<pivotCacheRecords xmlns="${SPREADSHEET_NS}" count="${plan.recordCount}">${plan.records}</pivotCacheRecords>`;
}

/** 承载原生透视表的新工作表（空 sheetData：Excel 打开时按 refreshOnLoad 刷新渲染）。 */
function pivotWorksheetXml(plan: PivotRenderPlan): string {
  const location = pivotLocation(plan);
  return (
    `${XML_DECL}<worksheet xmlns="${SPREADSHEET_NS}" xmlns:r="${OFFICE_REL_NS}">` +
    `<dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"/></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="20"/><sheetData/>' +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `<!-- 原生透视表放置区：${escapeXml(location.ref)}（refreshOnLoad=1，Excel 打开时按源区域刷新渲染） -->` +
    "</worksheet>"
  );
}

// ---------------------------------------------------------------- 后处理入口

interface PivotTaskEntry {
  hostSheet: SheetTab;
  def: PivotTableDef;
  sourceSheetPart: string;
  sourceXlsxName: string;
}

/**
 * 对 exceljs 生成的 XLSX buffer 做 OOXML 后处理：把工作簿里的透视表写成 Excel 原生透视表。
 *
 * - 没有透视表时 **完全不重写 ZIP**，原 buffer 原样返回（字节级一致）；
 * - 每个透视表写到一张新工作表（名称取透视表名，冲突自动加 `(2)`）；
 * - 任何异常都回退为原始 buffer + 一条中文 warning（导出不受影响）；
 * - 写入完成后用 `xlsx-zip.ts` 的 ZIP 读取器重新打开产物做一次自检。
 */
export function postProcessXlsxPivots(buffer: Buffer, workbook: WorkbookContent): XlsxPivotPostResult {
  const totalPivots = workbook.sheets.reduce((sum, sheet) => sum + (sheet.pivotTables?.length ?? 0), 0);
  if (!totalPivots) return { buffer, warnings: [], changed: false, stats: EMPTY_STATS };

  const warnings: string[] = [];
  const stats: XlsxPivotPostStats = { ...EMPTY_STATS };
  try {
    const zip = openXlsxZip(buffer);
    const sheetParts = readWorkbookSheetParts(zip);
    const partByIndex = new Map<number, (typeof sheetParts)[number]>();
    sheetParts.forEach((part, index) => partByIndex.set(index, part));
    const xlsxNameBySheetId = new Map<string, string>();
    const sheetPartBySheetId = new Map<string, string>();
    workbook.sheets.forEach((sheet, index) => {
      const part = partByIndex.get(index);
      if (!part) return;
      xlsxNameBySheetId.set(sheet.id, part.name);
      sheetPartBySheetId.set(sheet.id, part.part);
    });

    // 收集任务（≤10 个透视表，超出截断并 warning）。
    const tasks: PivotTaskEntry[] = [];
    for (const sheet of workbook.sheets) {
      const sourceSheetPart = sheetPartBySheetId.get(sheet.id);
      for (const def of sheet.pivotTables ?? []) {
        if (tasks.length >= MAX_XLSX_PIVOTS) {
          stats.truncated += 1;
          continue;
        }
        if (!sourceSheetPart) {
          stats.skipped += 1;
          warnings.push(`工作表「${sheet.name}」不在导出的 XLSX 中，其透视表《${def.name}》未写入`);
          continue;
        }
        tasks.push({
          hostSheet: sheet,
          def,
          sourceSheetPart,
          sourceXlsxName: xlsxNameBySheetId.get(sheet.id) ?? sheet.name,
        });
        // Batch 13：字段高级设置（排序/值筛选/Top N）是 Heron 在线预览的派生视图，
        // Excel 原生透视表只写原始缓存 + 轴字段，无法复现这些设置，导出时明确提示。
        if (def.fieldOptions && Object.keys(def.fieldOptions).length) {
          warnings.push(
            `工作表「${sheet.name}」的透视表《${def.name}》有 ${Object.keys(def.fieldOptions).length} 个字段高级设置（排序/值筛选/Top N）：Excel 原生透视表无法写入这些视图设置，导出后刷新会显示完整维度项；在线预览与透视结果 CSV 仍按设置计算。`,
          );
        }
        // Batch 14：行层级展开/折叠同样是视图状态，原生透视表按全部展开写入。
        if (def.expanded !== undefined) {
          warnings.push(
            `工作表「${sheet.name}」的透视表《${def.name}》设置了行层级展开/折叠（${def.expanded.length ? `已展开 ${def.expanded.length} 个父级` : "全部折叠"}）：Excel 原生透视表按全部展开写入；在线预览与透视结果 CSV 按折叠状态显示。`,
          );
        }
      }
    }
    if (stats.truncated) {
      warnings.push(
        `透视表数量超过 XLSX 原生透视表写入上限（${MAX_XLSX_PIVOTS} 个），已写入前 ${MAX_XLSX_PIVOTS} 个，其余 ${stats.truncated} 个未写入。`,
      );
    }

    // 每个透视表规划（失败只跳过该表，不影响整次导出）。
    const usedSheetNames = new Set(workbook.sheets.map((sheet) => sheet.name.toLowerCase()));
    const usedPivotNames = new Set<string>();
    const plans: PivotRenderPlan[] = [];
    for (const task of tasks) {
      try {
        const sourceSheet = workbook.sheets.find((sheet) => sheet.id === task.def.source.sheetId) ??
          workbook.sheets.find((sheet) => sheet.name.toLowerCase() === task.def.source.sheetId.toLowerCase());
        if (!sourceSheet) {
          stats.skipped += 1;
          warnings.push(
            `工作表「${task.hostSheet.name}」的透视表《${task.def.name}》数据源工作表不存在，未写入 XLSX 原生透视表。`,
          );
          continue;
        }
        const sourcePart = sheetPartBySheetId.get(sourceSheet.id);
        if (!sourcePart) {
          stats.skipped += 1;
          warnings.push(
            `工作表「${task.hostSheet.name}」的透视表《${task.def.name}》数据源工作表不在导出的 XLSX 中，未写入原生透视表。`,
          );
          continue;
        }
        const plan = planPivot(
          workbook,
          {
            hostSheet: task.hostSheet,
            def: task.def,
            sourceSheetPart: sourcePart,
            sourceXlsxName: xlsxNameBySheetId.get(sourceSheet.id) ?? sourceSheet.name,
          },
          usedSheetNames,
          usedPivotNames,
        );
        warnings.push(...plan.warnings);
        stats.records += plan.recordCount;
        stats.truncatedRecords += plan.truncatedRecords;
        plans.push(plan);
      } catch (error) {
        stats.skipped += 1;
        warnings.push(
          `工作表「${task.hostSheet.name}」的透视表《${task.def.name}》未写入 XLSX 原生透视表：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (!plans.length) {
      return { buffer, warnings, changed: false, stats: { ...stats, pivots: 0 } };
    }

    // 关系 / 部件编号（在现有产物基础上递增，避免与 exceljs 的部件冲突）。
    const workbookXml = zip.text("xl/workbook.xml");
    if (!workbookXml) throw new XlsxZipError("XLSX 缺少 xl/workbook.xml", "bad_xlsx");
    const workbookRelsXml = zip.text("xl/_rels/workbook.xml.rels");
    let workbookRelationshipId = Number(nextRelationshipId(workbookRelsXml).slice(3));
    let nextSheetNumber = maxPartNumber(zip.names, /^xl\/worksheets\/sheet(\d+)\.xml$/i) + 1;
    let nextCacheNumber = maxPartNumber(zip.names, /^xl\/pivotCache\/pivotCacheDefinition(\d+)\.xml$/i) + 1;
    let nextTableNumber = maxPartNumber(zip.names, /^xl\/pivotTables\/pivotTable(\d+)\.xml$/i) + 1;
    const existingSheetIds = sheetParts.map((part) => part.sheetId);
    let nextSheetId = (existingSheetIds.length ? Math.max(...existingSheetIds) : 0) + 1;
    const existingCacheIds = [...workbookXml.matchAll(/<pivotCache\b[^>]*\bcacheId="(\d+)"/g)].map((match) =>
      Number(match[1]),
    );
    let nextCacheId = (existingCacheIds.length ? Math.max(...existingCacheIds) : 0) + 1;

    const modified = new Map<string, Buffer>();
    const added = new Map<string, Buffer>();
    const addedNames = new Map<string, string>();
    const sheetEntries: string[] = [];
    const cacheEntries: string[] = [];
    const workbookRelationships: string[] = [];
    const contentOverrides: ContentTypeOverride[] = [];
    const createdParts: string[] = [];

    for (const plan of plans) {
      const sheetPart = `xl/worksheets/sheet${nextSheetNumber}.xml`;
      const sheetRelsPart = relationshipsPartOf(sheetPart);
      const cachePart = `xl/pivotCache/pivotCacheDefinition${nextCacheNumber}.xml`;
      const recordsPart = `xl/pivotCache/pivotCacheRecords${nextCacheNumber}.xml`;
      const cacheRelsPart = relationshipsPartOf(cachePart);
      const tablePart = `xl/pivotTables/pivotTable${nextTableNumber}.xml`;
      const tableRelsPart = relationshipsPartOf(tablePart);
      const sheetRelationshipId = `rId1`;
      const cacheRelationshipId = `rId1`;
      // workbook 级关系：rIdN = pivotCacheDefinition，rIdN+1 = 新工作表（sheet 的 r:id 用后者）。
      const cacheWorkbookRelationship = `rId${workbookRelationshipId}`;
      const sheetWorkbookRelationship = `rId${workbookRelationshipId + 1}`;
      const cacheId = nextCacheId;

      const parts: Array<[string, string]> = [
        [sheetPart, pivotWorksheetXml(plan)],
        [
          sheetRelsPart,
          relationshipsDocument([relationshipXml(sheetRelationshipId, REL_TYPE_PIVOT_TABLE, `../pivotTables/pivotTable${nextTableNumber}.xml`)]),
        ],
        [cachePart, cacheDefinitionXml(plan)],
        [recordsPart, cacheRecordsXml(plan)],
        [
          cacheRelsPart,
          relationshipsDocument([
            relationshipXml(cacheRelationshipId, REL_TYPE_PIVOT_CACHE_RECORDS, `pivotCacheRecords${nextCacheNumber}.xml`),
          ]),
        ],
        [tablePart, pivotTableXml(plan, cacheId)],
        [
          tableRelsPart,
          relationshipsDocument([
            relationshipXml(
              "rId1",
              REL_TYPE_PIVOT_CACHE_DEFINITION,
              `../pivotCache/pivotCacheDefinition${nextCacheNumber}.xml`,
            ),
          ]),
        ],
      ];
      for (const [name, xml] of parts) {
        added.set(name.toLowerCase(), Buffer.from(xml, "utf8"));
        addedNames.set(name.toLowerCase(), name);
        createdParts.push(name);
      }
      sheetEntries.push(
        `<sheet name="${escapeXml(plan.sheetName)}" sheetId="${nextSheetId}" state="visible" r:id="${sheetWorkbookRelationship}"/>`,
      );
      cacheEntries.push(`<pivotCache cacheId="${cacheId}" r:id="${cacheWorkbookRelationship}"/>`);
      workbookRelationships.push(
        relationshipXml(
          cacheWorkbookRelationship,
          REL_TYPE_PIVOT_CACHE_DEFINITION,
          `pivotCache/pivotCacheDefinition${nextCacheNumber}.xml`,
        ),
      );
      workbookRelationships.push(
        relationshipXml(
          sheetWorkbookRelationship,
          REL_TYPE_WORKSHEET,
          `worksheets/sheet${nextSheetNumber}.xml`,
        ),
      );
      contentOverrides.push(
        { part: sheetPart, type: CONTENT_TYPE_WORKSHEET },
        { part: cachePart, type: CONTENT_TYPE_PIVOT_CACHE_DEFINITION },
        { part: recordsPart, type: CONTENT_TYPE_PIVOT_CACHE_RECORDS },
        { part: tablePart, type: CONTENT_TYPE_PIVOT_TABLE },
      );

      workbookRelationshipId += 2;
      nextSheetNumber += 1;
      nextCacheNumber += 1;
      nextTableNumber += 1;
      nextSheetId += 1;
      nextCacheId += 1;
      stats.pivots += 1;
    }

    // workbook.xml：`<sheets>` 追加新表 + `<pivotCaches>`（架构顺序在 calcPr 之后）。
    let nextWorkbookXml: string;
    if (workbookXml.includes("</sheets>")) {
      nextWorkbookXml = insertBefore(workbookXml, "</sheets>", sheetEntries.join(""));
    } else if (workbookXml.includes("<sheets/>")) {
      nextWorkbookXml = workbookXml.replace("<sheets/>", `<sheets>${sheetEntries.join("")}</sheets>`);
    } else {
      throw new XlsxZipError("workbook.xml 缺少 sheets 定义", "bad_xlsx");
    }
    if (/<pivotCaches\b[^>]*\/>/.test(nextWorkbookXml)) {
      nextWorkbookXml = nextWorkbookXml.replace(/<pivotCaches\b[^>]*\/>/, `<pivotCaches>${cacheEntries.join("")}</pivotCaches>`);
    } else if (nextWorkbookXml.includes("</pivotCaches>")) {
      nextWorkbookXml = insertBefore(nextWorkbookXml, "</pivotCaches>", cacheEntries.join(""));
    } else {
      const extListIndex = nextWorkbookXml.indexOf("<extLst");
      const insertAt = extListIndex >= 0 ? extListIndex : nextWorkbookXml.indexOf("</workbook>");
      if (insertAt < 0) throw new XlsxZipError("workbook.xml 缺少 </workbook> 结束标签", "bad_xlsx");
      nextWorkbookXml = `${nextWorkbookXml.slice(0, insertAt)}<pivotCaches>${cacheEntries.join("")}</pivotCaches>${nextWorkbookXml.slice(insertAt)}`;
    }
    modified.set("xl/workbook.xml", Buffer.from(nextWorkbookXml, "utf8"));

    // workbook.xml.rels：pivotCacheDefinition 关系 + 新工作表关系。
    const nextWorkbookRels = workbookRelsXml
      ? insertBefore(workbookRelsXml, "</Relationships>", workbookRelationships.join(""))
      : relationshipsDocument(workbookRelationships);
    modified.set("xl/_rels/workbook.xml.rels", Buffer.from(nextWorkbookRels, "utf8"));

    // [Content_Types].xml：新工作表 + pivotCacheDefinition/Records/pivotTable override。
    const contentTypesXml = zip.text("[Content_Types].xml");
    if (!contentTypesXml) throw new XlsxZipError("XLSX 缺少 [Content_Types].xml", "bad_xlsx");
    const nextContentTypes = addContentTypeOverrides(contentTypesXml, contentOverrides);
    if (nextContentTypes !== contentTypesXml) {
      modified.set("[content_types].xml", Buffer.from(nextContentTypes, "utf8"));
    }

    // 中央目录重写：未修改条目逐字节保留原始压缩数据与 CRC。
    const outputEntries: XlsxZipOutputEntry[] = [];
    for (const name of zip.names) {
      const entry = zip.get(name);
      if (!entry) throw new XlsxZipError(`XLSX 条目 ${name} 读取失败`, "bad_zip");
      const replacement = modified.get(entry.name.toLowerCase());
      if (replacement) {
        outputEntries.push({ name: entry.name, data: replacement, method: 8 });
      } else {
        outputEntries.push({
          name: entry.name,
          method: entry.method === 8 ? 8 : 0,
          rawPayload: entry.raw,
          rawCrc: entry.crc,
          rawUncompressedSize: entry.uncompressedSize,
        });
      }
    }
    for (const [lowerName, data] of added) {
      outputEntries.push({ name: addedNames.get(lowerName) ?? lowerName, data, method: 8 });
    }
    const output = writeXlsxZip(outputEntries);

    // 自检：产物必须能重新打开、所有透视表部件存在、workbook 声明 pivotCaches。
    const reopened = openXlsxZip(output);
    for (const part of createdParts) {
      if (!reopened.text(part)) throw new XlsxZipError(`后处理产物缺少部件 ${part}`, "bad_zip");
    }
    const reopenedWorkbook = reopened.text("xl/workbook.xml") ?? "";
    if (!reopenedWorkbook.includes("<pivotCaches>")) {
      throw new XlsxZipError("后处理产物缺少 workbook.xml pivotCaches 声明", "bad_zip");
    }
    if (!reopened.text("[Content_Types].xml")?.includes(CONTENT_TYPE_PIVOT_TABLE)) {
      throw new XlsxZipError("后处理产物缺少透视表 Content-Type 声明", "bad_zip");
    }
    return { buffer: output, warnings, changed: true, stats };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      buffer,
      warnings: [
        ...warnings,
        `XLSX 原生透视表后处理失败，已回退为原始文件（导出仍可用，透视定义保留在工作簿 JSON 中）：${detail}`,
      ],
      changed: false,
      stats: EMPTY_STATS,
    };
  }
}
