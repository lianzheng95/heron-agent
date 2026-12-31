/**
 * 在线表格前端 — 与 server/apps/sheets/model.ts 对齐的数据模型。
 * 服务端返回的 JSON 会经过它，因此这里的类型只描述网络契约，不重复实现校验。
 */
export type CellInput = string | number | boolean | null;

export type CellAlign = "left" | "center" | "right";
export type CellVAlign = "top" | "middle" | "bottom";

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  bg?: string;
  fontFamily?: string;
  fontSize?: number;
  align?: CellAlign;
  valign?: CellVAlign;
  wrap?: boolean;
  numberFormat?: string;
  borderTop?: string;
  borderRight?: string;
  borderBottom?: string;
  borderLeft?: string;
}

export interface Cell {
  input?: CellInput;
  style?: CellStyle;
  /** 单元格备注（批注），不参与公式计算。 */
  note?: string;
}

export type ChartType =
  | "bar"
  | "column"
  | "line"
  | "pie"
  | "area"
  | "scatter"
  | "radar"
  | "combo"
  | "funnel"
  | "gauge"
  | "treemap"
  | "bubble"
  | "waterfall"
  | "bullet"
  | "heatmap";

/** Batch 7：趋势线类型（linear 最小二乘直线 / movingAverage 移动平均 / none 无）。Batch 14 扩展 polynomial/exponential/logarithmic。 */
export type ChartTrendlineType = "linear" | "movingAverage" | "polynomial" | "exponential" | "logarithmic" | "none";

/** Batch 7/14：图表趋势线配置（period 仅 movingAverage 使用 2–20；order 仅 polynomial 使用 2–3；color 缺省沿用系列色）。 */
export interface ChartTrendline {
  type: ChartTrendlineType;
  period?: number;
  /** Batch 14：多项式阶数（2–3，缺省 2）。 */
  order?: number;
  color?: string;
}

export interface ChartDef {
  id: string;
  type: ChartType;
  range: string;
  title?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Batch 2：图例（缺省显示）、数据标签、自定义配色、轴标题、堆叠。 */
  legend?: boolean;
  dataLabels?: boolean;
  colors?: string[];
  xAxisTitle?: string;
  yAxisTitle?: string;
  stacked?: boolean;
  /** Batch 7：在图表下方渲染数据表（标签 + 各系列值）。 */
  showDataTable?: boolean;
  /** Batch 7：趋势线（linear / movingAverage；缺省无）。 */
  trendline?: ChartTrendline;
  /** Batch 9：热力图色阶（2 或 3 个颜色，从最小值 → 最大值；缺省红-黄-绿）。 */
  colorScale?: string[];
}

// ------------------------------------------- images / protection (Batch 2)

export type SheetImageMode = "cover" | "contain";

export interface CellImage {
  id: string;
  ref: string;
  url: string;
  width?: number;
  height?: number;
  mode: SheetImageMode;
}

export interface FloatingImage {
  id: string;
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type SheetProtectionMode = "structure" | "range";

export interface SheetProtection {
  mode: SheetProtectionMode;
  /** Batch 5：保护密码哈希（salt:hash）；前端只据此判断「是否设置了密码」。 */
  passwordHash?: string;
  ranges?: string[];
  locked?: boolean;
  message?: string;
}

// ---------------------------------------------------------- pivot tables

export type PivotAggregate = "sum" | "count" | "average" | "min" | "max";

export interface PivotTableSource {
  sheetId: string;
  range: string;
}

export interface PivotValueField {
  field: string;
  aggregate: PivotAggregate;
  label?: string;
}

export interface PivotFilterField {
  field: string;
  values: string[];
}

/** Batch 4：计算字段（公式引用值字段/行列字段的数据源表头，按聚合值计算）。 */
export interface PivotCalculatedField {
  id: string;
  label: string;
  formula: string;
}

/** Batch 13：行/列字段高级设置的排序方式（none 不落库）。 */
export type PivotFieldSort = "asc" | "desc" | "none";

/** Batch 13：行/列字段高级设置（键为数据源表头名）。 */
export interface PivotFieldOption {
  sort?: PivotFieldSort;
  /** 只保留这些显示值（≤100）。 */
  filter?: string[];
  /** 按第一个值字段聚合值取前 N（1–100）。 */
  topN?: number;
}

export interface PivotTableDef {
  id: string;
  name: string;
  source: PivotTableSource;
  rows: string[];
  columns?: string[];
  values: PivotValueField[];
  filters?: PivotFilterField[];
  /** Batch 4：计算字段（≤10 个），作为额外的值列输出。 */
  calculated?: PivotCalculatedField[];
  /** Batch 13：行/列字段排序 / 值筛选 / Top N。 */
  fieldOptions?: Record<string, PivotFieldOption>;
  /**
   * Batch 14：行层级已展开的父级路径（JSON 数组文本，如 `["2024","华东"]`）。
   * 缺省 = 全部展开；[] = 全部折叠；≤200 个。
   */
  expanded?: string[];
}

export interface PivotTableLocation {
  sheetId: string;
  sheetName: string;
  pivotTable: PivotTableDef;
}

export interface PivotResultValue {
  value: number | null;
  display: string;
  error?: string;
}

export interface PivotResultRow {
  key: string;
  parts: string[];
  cells: PivotResultValue[][];
  /** Batch 14：行层级（0 起；多行字段时叶子行 = 行字段数 - 1）。 */
  level?: number;
  /** Batch 14：行键路径（JSON 数组文本）。 */
  path?: string;
  /** Batch 14：父级路径（顶层省略）。 */
  parentPath?: string;
}

/**
 * Batch 14：透视行层级父级节点（只包含可折叠的父级；叶子行在 matrix.rows 里）。
 * 展开/折叠只影响可见叶子行；父级聚合值始终返回（折叠时用于父级行显示）。
 */
export interface PivotHierarchyNode {
  path: string;
  parts: string[];
  label: string;
  level: number;
  field: string;
  parentPath: string | null;
  collapsible: boolean;
  expanded: boolean;
  visible: boolean;
  leafCount: number;
  cells: PivotResultValue[][];
  rowTotals: PivotResultValue[];
  calculatedCells?: PivotResultValue[][];
  calculatedRowTotals?: PivotResultValue[];
}

/** Batch 14：行层级信息（只有多行字段时出现）。 */
export interface PivotHierarchy {
  fieldCount: number;
  nodes: PivotHierarchyNode[];
  /** 当前生效的已展开父级路径（缺省展开时 = 全部父级路径）。 */
  expanded: string[];
  defaultExpanded: boolean;
  visibleRowCount: number;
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
  /** Batch 14：行层级可见叶子数（没有行层级时省略，等于 rowGroups）。 */
  visibleRows?: number;
  blankLabel: string;
  warnings: string[];
}

/** Batch 4：计算字段结果（cells[行][列][计算字段]）。 */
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
  rowKeys: string[];
  colKeys: string[];
  rows: PivotResultRow[];
  rowTotals: PivotResultValue[][];
  colTotals: PivotResultValue[][];
  grandTotal: PivotResultValue[];
  /** Batch 4：计算字段结果（没有计算字段时不出现）。 */
  calculated?: PivotCalculatedBlock;
  /** Batch 14：行层级信息（只有多行字段时出现）。 */
  hierarchy?: PivotHierarchy;
  meta: PivotMatrixMeta;
}

export interface PivotPreviewPayload extends PivotTableLocation {
  matrix: PivotMatrix;
  /** Batch 13：本次计算的服务器时间（ISO），面板「最后刷新」显示用。 */
  refreshedAt: string;
  /** Batch 13：字段高级设置（没有配置时为空对象）。 */
  fieldOptions: Record<string, PivotFieldOption>;
  /** 当前工作簿 revision（刷新是只读操作）。 */
  revision: number;
}

// ------------------------------------------------ conditional formats

export type ConditionalRuleType =
  | "cellIs"
  | "textContains"
  | "duplicate"
  | "dataBar"
  | "colorScale"
  | "iconSet"
  | "rank"
  | "custom";

export type ComparisonOperator = "greaterThan" | "lessThan" | "equal" | "between" | "notBetween";
export type ConditionalOperator = ComparisonOperator | "notEqual" | "lessThanOrEqual" | "greaterThanOrEqual";

export type CFThresholdType = "auto" | "min" | "max" | "number" | "percent" | "percentile";

export interface CFThreshold {
  type: CFThresholdType;
  value?: number;
}

export type CFIconSetId =
  | "arrows3"
  | "traffic3"
  | "arrows4"
  | "arrows5"
  | "ratings5"
  | "flags3"
  | "traffic4";

/** Batch 9：数据条方向 / 填充样式。 */
export type CFDataBarDirection = "ltr" | "rtl";
export type CFDataBarStyle = "gradient" | "solid";

export interface ConditionalFormatRule {
  type: ConditionalRuleType;
  operator?: ConditionalOperator;
  value1?: number | string;
  value2?: number | string;
  text?: string;
  style?: CellStyle;
  /** 数据条：min/max 阈值与正/负值色。 */
  min?: CFThreshold;
  max?: CFThreshold;
  positiveColor?: string;
  negativeColor?: string;
  /** Batch 9：数据条方向（ltr/rtl）、样式（gradient/solid）与边框。 */
  direction?: CFDataBarDirection;
  barStyle?: CFDataBarStyle;
  border?: boolean;
  /** 色阶：2 或 3 个颜色（从 min → max）与可选的中间阈值。 */
  colors?: string[];
  mid?: CFThreshold;
  /** 图标集：图标 id、阈值（长度 = 图标数 - 1）与阈值口径。 */
  iconSet?: CFIconSetId;
  thresholds?: number[];
  thresholdType?: "percent" | "number";
  /** 排名：前/后 N 项（Batch 9：percent=true 时为前/后 N%）。 */
  rank?: number;
  rankDirection?: "top" | "bottom";
  percent?: boolean;
  /** 自定义公式（以 = 开头，按应用区域左上角相对求值）。 */
  formula?: string;
}

export interface ConditionalFormat {
  id: string;
  range: string;
  rules: ConditionalFormatRule[];
}

/** 自定义公式条件格式的服务端命中结果（公式引擎逐格求值）。 */
export interface ConditionalMatch {
  cfId: string;
  ruleIndex: number;
  ref: string;
}

// --------------------------------------------------- sparklines / views

export type SparklineType = "line" | "column" | "winloss";

export interface SparklineDef {
  id: string;
  ref: string;
  sourceRange: string;
  type: SparklineType;
  color?: string;
  showMarkers?: boolean;
}

export interface FilterView {
  id: string;
  name: string;
  filter: SheetFilter;
}

export type GroupOrientation = "row" | "col";

export interface SheetGroup {
  id: string;
  orientation: GroupOrientation;
  start: number;
  end: number;
  collapsed: boolean;
  /** Batch 15：分组层级 1–7（缺省 1），表头缩进与层级条使用。 */
  level?: number;
}

// ------------------------------------------- table ranges（Batch 3）

export type SheetTableStyleId = "blue" | "green" | "orange" | "gray" | "dark";

/** 套用表格格式的区域（服务端 model.ts 的 SheetTableRange 镜像）。 */
export interface SheetTableRange {
  id: string;
  range: string;
  style: SheetTableStyleId;
  headerRow?: boolean;
  headerColumn?: boolean;
  bandedRows?: boolean;
  bandedColumns?: boolean;
}

// --------------------------------------------------- data validation

export type ValidationType = "list" | "number" | "textLength";

export interface DataValidation {
  id: string;
  range: string;
  type: ValidationType;
  values?: string[];
  operator?: ComparisonOperator;
  value1?: number;
  value2?: number;
  message?: string;
}

/** Batch 10：表头筛选的文本条件（与服务端 FILTER_TEXT_OPERATORS 一致）。 */
export type SheetFilterTextOperator = "contains" | "notContains" | "beginsWith" | "endsWith";

export interface SheetFilterText {
  operator: SheetFilterTextOperator;
  value: string;
}

export interface SheetFilter {
  range: string;
  column: number;
  values?: string[];
  hideEmpty?: boolean;
  /** Batch 10：文本条件（与 values/hideEmpty 同时满足才显示，AND 语义）。 */
  text?: SheetFilterText;
  /** Batch 12：多列条件（≤10 个；旧数据没有该字段时读取时按顶层单列字段归一化）。 */
  conditions?: SheetFilterCondition[];
  /** Batch 12：条件逻辑，缺省 and。 */
  logic?: SheetFilterLogic;
}

/** Batch 12：多列筛选的条件逻辑（与服务端一致）。 */
export type SheetFilterLogic = "and" | "or";

/** Batch 12：单个列筛选条件。 */
export interface SheetFilterCondition {
  column: number;
  values?: string[];
  hideEmpty?: boolean;
  text?: SheetFilterText;
}

/** Batch 16：打印设置（与服务端 `PrintSetup` 对齐）。 */
export type PrintMargins = "normal" | "narrow" | "wide";
export type PrintPaper = "a4" | "letter" | "a3";
export type PrintOrientation = "portrait" | "landscape";
export type PrintTheme = "color" | "gray" | "dark";
export type PrintScale = "fit" | number;

export interface PrintTitles {
  rows?: number;
  cols?: number;
}

export interface PrintSetup {
  /** 打印区域（本表内矩形区域；缺省 = 已用区域）。 */
  area?: string;
  /** 每页重复的顶端标题行 / 左端标题列（前 N 行 / 前 N 列）。 */
  titles?: PrintTitles;
  margins?: PrintMargins;
  paper?: PrintPaper;
  orientation?: PrintOrientation;
  /** "fit"（按页宽）或 50–200 的数字百分比。 */
  scale?: PrintScale;
  theme?: PrintTheme;
  gridlines?: boolean;
  headers?: boolean;
  pageNumbers?: boolean;
}

export interface SheetTab {
  id: string;
  name: string;
  rowCount: number;
  colCount: number;
  frozenRows?: number;
  frozenCols?: number;
  colWidths?: Record<string, number>;
  rowHeights?: Record<string, number>;
  cells: Record<string, Cell>;
  merges?: string[];
  charts?: ChartDef[];
  conditionalFormats?: ConditionalFormat[];
  validations?: DataValidation[];
  filter?: SheetFilter;
  /** Batch 10：表头筛选区域（存在时表头显示筛选按钮；与筛选条件分离）。 */
  autoFilter?: string;
  /** 命名筛选视图；activeFilterViewId 存在时优先使用视图过滤。 */
  filterViews?: FilterView[];
  activeFilterViewId?: string;
  /** 单元格内迷你图。 */
  sparklines?: SparklineDef[];
  /** Batch 3：套用表格格式的区域（≤20/表）。 */
  tableRanges?: SheetTableRange[];
  /** 隐藏行列（0-based）与分组折叠。 */
  hiddenRows?: number[];
  hiddenCols?: number[];
  groups?: SheetGroup[];
  /** 数据透视表定义（Round 4，结果由 preview 端点现算）。 */
  pivotTables?: PivotTableDef[];
  /** Batch 2：单元格图片 / 浮动图片 / 工作表保护。 */
  cellImages?: CellImage[];
  floatingImages?: FloatingImage[];
  protection?: SheetProtection;
  /** Batch 5：隐藏工作表（不出现在标签栏，但仍参与公式与导出）。 */
  hidden?: boolean;
  /** Batch 16：打印设置（打印面板与分页预览使用）。 */
  printSetup?: PrintSetup;
  /** v1.0.5：工作表底部标签颜色。 */
  tabColor?: string;
}

export interface WorkbookContent {
  schema: 1;
  sheets: SheetTab[];
  definedNames?: Record<string, string>;
}

export interface ComputedCellValue {
  value: number | string | boolean | null;
  display: string;
  error?: string;
  /** Batch 5：由动态数组公式 spill 到本格的溢出值（只读，不落库）。 */
  spilled?: boolean;
  /** Batch 5：spill 锚点单元格 ref（如 "A1"）。 */
  spillHost?: string;
}

export interface SheetItemSummary {
  id: string;
  app: "sheets";
  title: string;
  icon?: string;
  starred: boolean;
  folderId?: string;
  createdAt: string;
  updatedAt: string;
  /** 乐观并发版本号：每次写 +1；自动保存时作为 expectedRevision 回传。 */
  revision: number;
  preview?: string;
  meta?: {
    sheets?: number;
    sheetNames?: string[];
    cells?: number;
  } & Record<string, unknown>;
}

export interface RangeCellPayload {
  ref: string;
  input: CellInput;
  formula?: string;
  value: number | string | boolean | null;
  display: string;
  error?: string;
  style?: CellStyle;
  note?: string;
  /** Batch 5：动态数组 spill 溢出值（只读）。 */
  spilled?: boolean;
  spillHost?: string;
}

/** 单元格备注（批注）——notes 端点返回的扁平列表。 */
export interface SheetNote {
  ref: string;
  text: string;
}

// ------------------------------------------- cell comment threads（Batch 6）

/** Batch 13：评论图片附件（url 为本应用上传地址 `/api/office/files/…`）。 */
export interface SheetCommentAttachment {
  url: string;
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  /** 字节数（1–5MB）。 */
  size: number;
  /** 展示名（≤200）。 */
  name: string;
}

/** 单元格/区域评论；row/col/endRow/endCol 由 ref 解析（0-based，区域取左上/右下角）。 */
export interface SheetComment {
  id: string;
  sheetId: string;
  tabId: string;
  tabName?: string;
  ref: string;
  body: string;
  author: string;
  resolved: boolean;
  parentId?: string;
  /** Batch 13：图片附件（旧评论没有该字段）。 */
  attachments?: SheetCommentAttachment[];
  createdAt: string;
  updatedAt: string;
  row: number;
  col: number;
  endRow: number;
  endCol: number;
}

/** 评论线程：根评论 + 直接回复（按时间升序），解决状态属于根评论。 */
export interface SheetCommentThread extends SheetComment {
  replies: SheetComment[];
}

export interface SheetCommentsPayload {
  ok?: boolean;
  tabId?: string;
  tabName?: string;
  ref?: string;
  comments: SheetCommentThread[];
  total: number;
  threads: number;
  unresolved: number;
  replies: number;
  max: number;
  revision: number;
  protection?: { active: boolean; mode?: "structure" | "range" };
}

export interface CommentMutationPayload {
  ok?: boolean;
  comment: SheetComment;
  thread: SheetCommentThread;
  total: number;
  unresolved: number;
  revision: number;
}

export interface DeleteCommentPayload {
  ok?: boolean;
  deleted: boolean;
  deletedReplies: number;
  threadId?: string;
  total: number;
  unresolved: number;
  revision: number;
}

// ------------------------------------------------- AI assistant（Batch 7 / 10）

/** 表格 AI 助手动作（与服务端 ai.ts 的 SHEETS_AI_ACTIONS 一致）。 */
export type SheetAiAction =
  | "summarize"
  | "explainFormula"
  | "suggestFormula"
  | "cleanData"
  | "suggestChart"
  | "suggestConditionalFormat";

/** Batch 10：AI / 确定性规则推荐的图表类型（经典 8 类）。 */
export type SuggestedChartType = "column" | "bar" | "line" | "area" | "pie" | "scatter" | "radar" | "combo";

export interface SuggestedChart {
  type: SuggestedChartType;
  title: string;
  range: string;
  xAxis?: string;
  yAxis?: string;
  source: "ai" | "deterministic";
}

/** Batch 12：AI / 确定性规则建议的一条条件格式（预览后应用）。 */
export interface SuggestedConditionalFormatRule {
  range: string;
  rule: ConditionalFormatRule;
  reason?: string;
}

/** Batch 12：批量应用条件格式建议的响应（写操作，带 revision）。 */
export interface ApplyConditionalFormatsPayload {
  ok?: boolean;
  sheetId: string;
  sheetName: string;
  applied: ConditionalFormat[];
  skipped: number;
  conditionalFormats: ConditionalFormat[];
  revision: number;
}

/** AI 请求体：区域/公式由编辑器按当前选区带上，服务端负责读数据。 */
export interface SheetAiRequest {
  action: SheetAiAction;
  sheetId?: string;
  range?: string;
  formula?: string;
  instruction?: string;
}

/** AI 成功响应（只读，不写工作簿、不推进 revision）。 */
export interface SheetAiResponse {
  ok: boolean;
  action: SheetAiAction;
  text: string;
  model: string;
  /** 服务端实际分析的工作表名 / 区域（缺省区域时由服务端取已用区域）。 */
  sheetName?: string;
  range?: string;
  /** 区域超过 500 行 × 20 列，服务端已截断（提示用户结论只覆盖部分数据）。 */
  truncated?: boolean;
  /** Batch 10：suggestChart 的结构化推荐（仅 action=suggestChart 时返回）。 */
  chart?: SuggestedChart;
  /** Batch 12：suggestConditionalFormat 的结构化建议（仅该动作返回）。 */
  rules?: SuggestedConditionalFormatRule[];
  /** Batch 10/12：推荐是否来自模型（false = 确定性规则回退，`note` 给出中文原因）。 */
  fromAi?: boolean;
  note?: string;
}

// ---------------------------------------------- deterministic clean（Batch 10）

export type CleanOperationType =
  | "removeInvisible"
  | "fullwidth"
  | "trim"
  | "collapseSpaces"
  | "emptyToNull"
  | "numberText"
  | "percentText"
  | "dateText";

export interface CleanOperationSummary {
  type: CleanOperationType;
  label: string;
  count: number;
  refs: string[];
}

export interface CleanCellChange {
  ref: string;
  before: CellInput;
  after: CellInput;
  operations: CleanOperationType[];
}

/** `POST /sheets/:id/clean` 的响应（写操作，带 revision 与逐格预览）。 */
export interface CleanRangePayload {
  ok?: boolean;
  sheetId: string;
  sheetName: string;
  range: string;
  revision: number;
  cellsChanged: number;
  operations: CleanOperationSummary[];
  preview: CleanCellChange[];
  skipped: number;
  percent: boolean;
  previewTruncated: number;
}

export interface WorkbookPayload {
  ok: boolean;
  item: SheetItemSummary;
  workbook: WorkbookContent;
  /** 当前服务端 revision（= item.revision）。 */
  revision: number;
  computed: Record<string, Record<string, ComputedCellValue>>;
  /** 自定义公式条件格式的命中单元格（服务端公式引擎逐格求值）。 */
  conditionalMatches?: ConditionalMatch[];
}

/** Batch 16：一页打印切片（服务端分页估算结果；行列 0-based 闭区间）。 */
export interface PrintPageSlice {
  pageIndex: number;
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
  /** 主体数据区域文本，如 B2:H20。 */
  range: string;
  /** 本页顶端重复的标题行（绝对行号）。 */
  titleRows: number[];
  /** 本页左端重复的标题列（绝对列号）。 */
  titleCols: number[];
  /** 重复标题块矩形区域（没有标题时缺省）。 */
  headerRange?: string;
  pageLabel: string;
}

/** Batch 16：`GET /api/office/sheets/:id/print?sheetId=` 的分页预览载荷。 */
export interface PrintPreviewPayload {
  ok?: boolean;
  sheetId: string;
  sheetName: string;
  printSetup: PrintSetup;
  area: string;
  paper: PrintPaper;
  orientation: PrintOrientation;
  margins: PrintMargins;
  theme: PrintTheme;
  scale: PrintScale;
  scalePercent: number;
  gridlines: boolean;
  headers: boolean;
  pageNumbers: boolean;
  titleRowCount: number;
  titleColCount: number;
  bodyRows: number;
  bodyCols: number;
  rowsPerPage: number;
  colsPerPage: number;
  rowPages: number;
  colPages: number;
  pageCount: number;
  pages: PrintPageSlice[];
  truncated: boolean;
  warnings: string[];
  revision: number;
}

export interface RangePayload {
  ok: boolean;
  sheetId: string;
  sheetName: string;
  range: string;
  rowCount: number;
  colCount: number;
  cells: RangeCellPayload[];
  merges: string[];
  charts: ChartDef[];
  filter?: SheetFilter;
  /** Batch 10：表头筛选区域。 */
  autoFilter?: string;
  activeFilter?: SheetFilter;
  /** Batch 12：服务端按生效筛选（多列 AND/OR）计算的隐藏行（0-based），用于校验/Agent 读取。 */
  filterHiddenRows?: number[];
  /** Batch 12：生效筛选的条件数量。 */
  filterConditionCount?: number;
  filterViews?: FilterView[];
  activeFilterViewId?: string;
  sparklines?: SparklineDef[];
  /** Batch 3：与本区域相交的套用表格格式。 */
  tableRanges?: SheetTableRange[];
  hiddenRows?: number[];
  hiddenCols?: number[];
  groups?: SheetGroup[];
  /** Batch 15：可见性映射（隐藏索引去重后含可见行列数）。 */
  hiddenRowCount?: number;
  hiddenColCount?: number;
  collapsedRowCount?: number;
  collapsedColCount?: number;
  visibleRowCount?: number;
  visibleColCount?: number;
  cellImages?: CellImage[];
  floatingImages?: FloatingImage[];
  protection?: SheetProtection;
  conditionalMatches?: ConditionalMatch[];
}

export interface WritePayload {
  ok: boolean;
  sheetId: string;
  sheetName: string;
  range: string;
  updated: number;
  /** 写入后的新 revision（用于链式写入与冲突刷新）。 */
  revision?: number;
  cells: Array<{ ref: string; value: number | string | boolean | null; display: string; error?: string }>;
}

export interface FindHit {
  sheetId: string;
  sheetName: string;
  ref: string;
  input: string;
  display: string;
  formula?: string;
  /** Batch 15：实际命中的文本（保留原始大小写）。 */
  matchText?: string;
  /** Batch 15：首次命中偏移（供面板高亮/逐个替换）。 */
  index?: number;
  /** Batch 15：该单元格内命中的出现次数。 */
  occurrences?: number;
  /** Batch 15：命中的是原始输入还是计算显示值。 */
  matchIn?: "input" | "display";
}

/** Batch 15：查找选项（正则 / 区分大小写 / 整格 / 区域）。 */
export interface FindOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  wholeCell?: boolean;
  range?: string;
}

export interface Selection {
  anchor: { row: number; col: number };
  focus: { row: number; col: number };
}

export type MoveAfterCommit = "down" | "up" | "right" | "left" | "none";

export interface EditingCell {
  row: number;
  col: number;
  /** 初始输入（编辑框内文本） */
  draft: string;
  /**
   * 编辑来源：
   *   - typing  : 选中单元格后直接键入的首字符（替换原内容）
   *   - edit    : 双击 / F2（编辑原内容，焦点在单元格内 textarea）
   *   - formula : 从公式栏开始编辑（焦点留在公式栏输入框，不渲染单元格 textarea）
   */
  source: "typing" | "edit" | "formula";
}

export interface CellPoint {
  row: number;
  col: number;
}

export interface Rect {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

// ------------------------------------ history versions / formula audit（Batch 3）

export interface SheetVersionSummary {
  id: string;
  title: string;
  label: string;
  createdAt: string;
  sheetCount: number;
  cellCount: number;
  rowCount: number;
  colCount: number;
  size: number;
}

export interface SheetVersionListPayload {
  ok?: boolean;
  versions: SheetVersionSummary[];
  revision: number;
  max: number;
}

export interface SheetVersionPreview extends SheetVersionSummary {
  workbook: WorkbookContent;
  /** 第一张表前 20×12 的显示值矩阵。 */
  preview: string[][];
  previewSheet: string;
}

export type FormulaIssueCode = "syntax" | "unknown_function" | "missing_sheet" | "error_value";

export interface FormulaIssue {
  sheetId: string;
  sheetName: string;
  ref: string;
  formula: string;
  code: FormulaIssueCode;
  message: string;
}

export interface FormulaAuditPayload {
  ok?: boolean;
  issues: FormulaIssue[];
  checked: number;
  formulaCount: number;
}
