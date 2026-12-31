/**
 * 在线表格 - 编辑器。
 *
 * 设计要点：
 *   - 单一保存路径：本地乐观更新，600ms debounce 后把整本工作簿 PATCH 回服务端，
 *     服务端返回规范化内容与公式计算值，再覆盖本地状态；若期间又有新改动则丢弃
 *     旧响应并继续保存；
 *   - 撤销/重做用本地快照栈，撤销后同样整本保存，前端与服务端保持一致；
 *   - 插入/删除行列、排序走服务端接口（服务端会平移公式引用、合并区域和行高列宽），
 *     操作前先 flush 未保存内容，操作后重新拉取工作簿；
 *   - 查找替换、筛选、冻结、列宽行高、图表都在前端即时生效。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import type { OfficeEditorProps } from "../surface";
import { FormulaBar } from "./FormulaBar";
import { FindReplace } from "./FindReplace";
import { CommentDialog, CommentsPanel } from "./CommentsPanel";
import { PrintPanel } from "./PrintPanel";
import {
  MAX_AI_INSTRUCTION,
  SHEETS_AI_ACTION_OPTIONS,
  SUGGESTED_CHART_TYPE_LABELS,
  SUGGEST_CHART_ACTION,
  SUGGEST_CONDITIONAL_FORMAT_ACTION,
  buildConditionalFormatApplyRequest,
  buildSheetAiRequest,
  buildSheetChartInput,
  conditionalFormatRuleSummaryText,
  conditionalFormatStyleSummary,
  extractSuggestedFormula,
  renderAiMarkdownHtml,
} from "./ai";
import { FilterDropdown } from "./FilterDropdown";
import { Grid } from "./Grid";
import { PivotPanel } from "./PivotPanel";
import { SheetTabs, type SheetStatusMetric } from "./SheetTabs";
import { Toolbar, type BorderAction } from "./Toolbar";
import {
  addConditionalFormat,
  addDataValidation,
  addSheetComment,
  applyConditionalFormats,
  applyFilterView,
  clearFilterView,
  cleanSheetRange,
  copySheetTab,
  createFilterView,
  createSheetChart,
  createSheetVersion,
  deleteCellImage,
  deleteConditionalFormat,
  deleteDataValidation,
  deleteFilterView,
  deleteFloatingImage,
  deleteSheetComment,
  deleteSparkline,
  duplicateSheetItem,
  exportSheetFile,
  getSheetItem,
  getSheetPrintPreview,
  listSheetComments,
  listSheetVersions,
  mutateSheetCols,
  mutateSheetRows,
  patchSheetItem,
  patchSheetTab,
  previewSheetVersion,
  restoreSheetVersion,
  runSheetAi,
  setCellImage,
  setFloatingImage,
  setSheetUnlockToken,
  setSparkline,
  sortSheetRange,
  transformSheetData,
  trashSheetItem,
  unlockSheetTab,
  updateConditionalFormat,
  updateFilterView,
  updateFloatingImage,
  updateSheetComment,
  updateSheetContent,
  uploadSheetImage,
  validateSheetFormulas,
} from "./api";
import type { DataValidationInput, TransformInput } from "./api";
import {
  REVISION_CONFLICT_NOTICE,
  isRevisionConflictError,
  nextServerRevision,
  saveStateText,
  type SheetSaveState,
} from "./revision";
import type {
  Cell,
  CellImage,
  CellInput,
  CellStyle,
  CFIconSetId,
  CFThreshold,
  ChartDef,
  ChartTrendline,
  ChartType,
  CleanRangePayload,
  ComparisonOperator,
  ConditionalOperator,
  ComputedCellValue,
  ConditionalFormatRule,
  ConditionalMatch,
  ConditionalRuleType,
  EditingCell,
  FilterView,
  FindHit,
  FindOptions,
  FloatingImage,
  FormulaAuditPayload,
  FormulaIssue,
  MoveAfterCommit,
  PrintPreviewPayload,
  PrintSetup,
  Selection,
  SheetAiAction,
  SheetCommentThread,
  SheetCommentAttachment,
  SheetFilter,
  SheetFilterCondition,
  SheetFilterLogic,
  SheetFilterText,
  SheetGroup,
  SheetItemSummary,
  SheetProtection,
  SheetTableRange,
  SheetTableStyleId,
  SheetTab,
  SheetVersionPreview,
  SheetVersionSummary,
  SparklineType,
  SuggestedChart,
  SuggestedConditionalFormatRule,
  ValidationType,
  WorkbookContent,
} from "./types";
import {
  ALL_CHART_TYPE_OPTIONS,
  CF_ICON_SET_OPTIONS,
  activeProtection,
  buildFillSeries,
  cfIconSetDefaultThresholds,
  cfIconSetLabel,
  cfIconSetLevels,
  cellDisplayText,
  cellImageAt,
  cellKey,
  cellReadonlyByProtection,
  clamp,
  colLabel,
  commentIndicatorMarks,
  commentRect,
  copySheetDefaultName,
  dedupeRowsPreview,
  deepClone,
  distinctFilterValues,
  effectiveSheetFilter,
  filterConditionCount,
  filterConditionLabel,
  filterConditionList,
  filterConditionSummary,
  filterDropdownPosition,
  filterHeaderRegion,
  filterHiddenRows,
  filterLogicOf,
  filterSortPayload,
  findWorkbookMatches,
  formatDisplayValue,
  formatRangeRange,
  formatVersionTime,
  formulaMatrixFromCells,
  formulaAuditSummaryText,
  formulaIssueTypeLabel,
  hiddenSheetList,
  matchesDataValidation,
  nextGroupLevel,
  parseCellRef,
  parseRangeInput,
  parseTsv,
  parseCellInput,
  protectionBlocksStructure,
  protectionHasPassword,
  protectionSummary,
  rangeReadonlyByProtection,
  replaceTextMatches,
  selectionLabel,
  selectionRect,
  selectionStats,
  selectionToTsv,
  sheetAfterHide,
  sheetHiddenIndices,
  sheetHiddenStats,
  sheetPrintBounds,
  sheetUnlocked,
  stepVisibleIndex,
  visibleSheetList,
  splitPreviewLines,
  styleMatrixFromCells,
  tableRangesInSelection,
  translatePasteMatrix,
  translateFormula,
  transposeMatrix,
  unresolvedCommentCount,
  fillSourceFor,
  validationDescription,
  validationForCell,
  valueMatrixFromCells,
  versionStatsText,
  type ClientRange,
} from "./utils";
import {
  PRINT_DEFAULT_SETUP,
  buildPrintPageCss,
  compactPrintSetup,
  nextPrintPageIndex,
  printAreaClassNames,
  printAreaFromSelection,
  printAreaStyle,
  resolvePrintSetup,
  type ResolvedPrintSetup,
} from "./print";

type SaveState = SheetSaveState;

interface Snapshot {
  workbook: WorkbookContent;
  activeSheetId: string;
  selection: Selection;
}

interface ChartDraft {
  mode: "add" | "edit";
  sheetId: string;
  chartId?: string;
  type: ChartType;
  range: string;
  title: string;
  /** Batch 2：图例/数据标签/配色/轴标题/堆叠。 */
  legend: boolean;
  dataLabels: boolean;
  colors: string;
  xAxisTitle: string;
  yAxisTitle: string;
  stacked: boolean;
  /** Batch 7：数据表 + 趋势线（linear / movingAverage / polynomial / exponential / logarithmic / none，周期 2–20，阶数 2–3，可选颜色）。 */
  showDataTable: boolean;
  trendlineType: "none" | "linear" | "movingAverage" | "polynomial" | "exponential" | "logarithmic";
  trendlinePeriod: string;
  /** Batch 14：多项式阶数（2–3）。 */
  trendlineOrder: string;
  trendlineColor: string;
  /** Batch 9：热力图色阶（逗号分隔 2-3 个颜色，留空用默认红-黄-绿）。 */
  colorScale: string;
}

/** Batch 2：插入图片对话框（单元格图片 / 浮动图片）。 */
interface ImageDraft {
  mode: "cell" | "floating";
  ref: string;
  url: string;
  width: string;
  height: string;
  cover: "cover" | "contain";
  x: string;
  y: string;
  w: string;
  h: string;
  uploading: boolean;
}

/** Batch 2：分列对话框。 */
interface SplitDraft {
  range: string;
  delimiter: "comma" | "tab" | "semicolon" | "pipe" | "custom";
  custom: string;
  target: string;
  trim: boolean;
}

/** Batch 2：删除重复项对话框。 */
interface DedupeDraft {
  range: string;
  columns: string;
  header: boolean;
}

/** Batch 2：工作表保护对话框（Batch 5：带密码设置/修改/清除）。 */
interface ProtectDraft {
  mode: "structure" | "range";
  ranges: string;
  locked: boolean;
  message: string;
  /** Batch 5：保护密码（4–64 字，非空即设置/修改）。 */
  password: string;
  /** Batch 5：已有密码且未解锁时的当前密码。 */
  currentPassword: string;
  /** Batch 5：清除已有密码（保留保护设置）。 */
  removePassword: boolean;
}

/** Batch 5：密码解锁对话框（编辑受保护单元格时弹出）。 */
interface UnlockDraft {
  sheetId: string;
  sheetName: string;
  password: string;
  error: string;
  pending: "edit" | "structure" | "clear";
  /** 解锁后重试的单元格（pending=edit）。 */
  row?: number;
  col?: number;
}

/** Batch 6：新建评论弹层草稿（选区或右键单元格）。 */
interface CommentDraft {
  ref: string;
  row: number;
  col: number;
  endRow: number;
  endCol: number;
  body: string;
  /** Batch 13：待提交的图片附件。 */
  attachments: SheetCommentAttachment[];
  error?: string;
}

interface ConditionalFormatDraft {
  range: string;
  type: ConditionalRuleType;
  operator: ConditionalOperator;
  value1: string;
  value2: string;
  text: string;
  bg: string;
  color: string;
  bold: boolean;
  /** 数据条/色阶阈值（auto / 数字 / 10%）。 */
  min: string;
  max: string;
  mid: string;
  positiveColor: string;
  negativeColor: string;
  /** Batch 9：数据条方向（ltr/rtl）、样式（gradient/solid）、边框。 */
  direction: "ltr" | "rtl";
  barStyle: "gradient" | "solid";
  border: boolean;
  /** 色阶颜色（逗号分隔 2 或 3 个）。 */
  colors: string;
  /** 图标集：类型、阈值（逗号分隔）与口径。 */
  iconSet: CFIconSetId;
  thresholds: string;
  thresholdType: "percent" | "number";
  /** 排名：前/后 N 项（Batch 9：percent 时 N 表示百分比）。 */
  rank: string;
  rankDirection: "top" | "bottom";
  percent: boolean;
  /** 自定义公式。 */
  formula: string;
}

/** 新建条件格式草稿（打开面板与「应用 AI 建议后刷新面板」共用）。 */
function emptyConditionalFormatDraft(range: string): ConditionalFormatDraft {
  return {
    range,
    type: "cellIs",
    operator: "greaterThan",
    value1: "",
    value2: "",
    text: "",
    bg: "#fff1d6",
    color: "#a2701c",
    bold: false,
    min: "auto",
    max: "auto",
    mid: "",
    positiveColor: "#638ec6",
    negativeColor: "#e06666",
    direction: "ltr",
    barStyle: "gradient",
    border: false,
    colors: "#f8696b,#ffeb84,#63be7b",
    iconSet: "arrows3",
    thresholds: "33,67",
    thresholdType: "percent",
    rank: "10",
    rankDirection: "top",
    percent: false,
    formula: "",
  };
}

/** 迷你图编辑草稿（右键/工具栏插入与编辑）。 */
interface SparklineDraft {
  ref: string;
  sourceRange: string;
  type: SparklineType;
  color: string;
  showMarkers: boolean;
}

interface ValidationDraft {
  range: string;
  type: ValidationType;
  valuesText: string;
  operator: ComparisonOperator;
  value1: string;
  value2: string;
  message: string;
}

interface FilterDraft {
  range: string;
  /** 正在编辑的列（候选值与下方条件草稿作用在这一列）。 */
  column: number;
  values: string[];
  hideEmpty: boolean;
  /** 正在编辑列的文本条件（表头下拉设置的条件在面板里保留展示，不在此处编辑）。 */
  text: SheetFilterText | null;
  /** Batch 12：其它列的已确认条件（不含正在编辑列；应用时与当前列草稿合并）。 */
  conditions: SheetFilterCondition[];
  logic: SheetFilterLogic;
}

type ComputedPatch = Record<string, Record<string, ComputedCellValue>>;

const DEFAULT_SELECTION: Selection = { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } };
/** Batch 4：编辑面板提供全部 11 种图表类型（含漏斗/仪表盘/树状）。 */
const CHART_TYPES = ALL_CHART_TYPE_OPTIONS;
const OPERATOR_OPTIONS: Array<{ value: ComparisonOperator; label: string }> = [
  { value: "greaterThan", label: "大于" },
  { value: "lessThan", label: "小于" },
  { value: "equal", label: "等于" },
  { value: "between", label: "介于" },
  { value: "notBetween", label: "不介于" },
];
const CONDITIONAL_OPERATORS: Array<{ value: ConditionalOperator; label: string }> = [
  ...OPERATOR_OPTIONS,
  { value: "notEqual", label: "不等于" },
  { value: "lessThanOrEqual", label: "小于等于" },
  { value: "greaterThanOrEqual", label: "大于等于" },
];

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function rawInputOf(cell: Cell | undefined): string {
  const input = cell?.input;
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return input;
  return String(input);
}

function cleanStyle(style: CellStyle): CellStyle | undefined {
  const entries = Object.entries(style).filter(([, value]) => value !== undefined && value !== null && value !== "");
  if (!entries.length) return undefined;
  return Object.fromEntries(entries) as CellStyle;
}

/** 表格已用区域的右下角（图表默认区域用）。 */
function workbookUsedBounds(sheet: SheetTab): { maxRow: number; maxCol: number } {
  let maxRow = 0;
  let maxCol = 0;
  for (const key of Object.keys(sheet.cells)) {
    const parsed = parseRangeInput(key);
    if (!parsed) continue;
    maxRow = Math.max(maxRow, parsed.startRow);
    maxCol = Math.max(maxCol, parsed.startCol);
  }
  return { maxRow, maxCol };
}

/** 打印表格单元格的内联样式（与网格/HTML 导出的视觉规则一致）。 */
function printCellCss(style: CellStyle | undefined): CSSProperties {
  if (!style) return {};
  const css: CSSProperties = {};
  if (style.bold) css.fontWeight = 600;
  if (style.italic) css.fontStyle = "italic";
  const decorations = [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean);
  if (decorations.length) css.textDecoration = decorations.join(" ");
  if (style.color) css.color = style.color;
  if (style.bg) css.background = style.bg;
  if (style.fontSize) css.fontSize = `${style.fontSize}px`;
  if (style.align) css.textAlign = style.align;
  if (style.wrap) css.whiteSpace = "pre-wrap";
  if (style.borderTop) css.borderTop = `1px solid ${style.borderTop}`;
  if (style.borderRight) css.borderRight = `1px solid ${style.borderRight}`;
  if (style.borderBottom) css.borderBottom = `1px solid ${style.borderBottom}`;
  if (style.borderLeft) css.borderLeft = `1px solid ${style.borderLeft}`;
  return css;
}

export function OfficeEditor({ id, onClose, notify }: OfficeEditorProps) {
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [item, setItem] = useState<SheetItemSummary | null>(null);
  const [workbook, setWorkbook] = useState<WorkbookContent | null>(null);
  const [computed, setComputed] = useState<Record<string, Record<string, ComputedCellValue>>>({});
  const [activeSheetId, setActiveSheetId] = useState("");
  const [selection, setSelection] = useState<Selection>(DEFAULT_SELECTION);
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [title, setTitle] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  /** 服务端 revision（状态栏可见，便于排查并发冲突）。 */
  const [serverRevision, setServerRevision] = useState(1);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [menu, setMenu] = useState<"export" | "more" | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findReplacement, setFindReplacement] = useState("");
  const [findHits, setFindHits] = useState<FindHit[]>([]);
  const [findIndex, setFindIndex] = useState(0);
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  /** Batch 15：查找增强 —— 正则 / 整格 / 区域 + 匹配统计与错误。 */
  const [findRegex, setFindRegex] = useState(false);
  const [findWholeCell, setFindWholeCell] = useState(false);
  const [findRange, setFindRange] = useState("");
  const [findMatchCount, setFindMatchCount] = useState(0);
  const [findError, setFindError] = useState<string | undefined>(undefined);
  const [findTruncated, setFindTruncated] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterDraft, setFilterDraft] = useState<FilterDraft | null>(null);
  /** 筛选视图名称输入（「另存为视图」）。 */
  const [filterViewName, setFilterViewName] = useState("");
  const [cfOpen, setCfOpen] = useState(false);
  const [cfDraft, setCfDraft] = useState<ConditionalFormatDraft | null>(null);
  /** 自定义公式条件格式的服务端命中结果（公式引擎逐格求值）。 */
  const [customMatches, setCustomMatches] = useState<ConditionalMatch[]>([]);
  /** 迷你图编辑对话框。 */
  const [sparklineDraft, setSparklineDraft] = useState<SparklineDraft | null>(null);
  const [validationOpen, setValidationOpen] = useState(false);
  const [validationDraft, setValidationDraft] = useState<ValidationDraft | null>(null);
  /** 数据透视表面板（Round 4）。 */
  const [pivotOpen, setPivotOpen] = useState(false);
  const [chartDraft, setChartDraft] = useState<ChartDraft | null>(null);
  const [tabMenu, setTabMenu] = useState<{ sheetId: string; x: number; y: number } | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [tabDraft, setTabDraft] = useState("");
  /** 单元格备注对话框（null = 关闭）。 */
  const [noteTarget, setNoteTarget] = useState<{ row: number; col: number; draft: string } | null>(null);
  const [internalClipboardReady, setInternalClipboardReady] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Batch 2：插入图片对话框 / 图片预览。 */
  const [imageDraft, setImageDraft] = useState<ImageDraft | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  /** Batch 2：数据工具对话框（分列 / 删除重复项）与保护面板。 */
  const [splitDraft, setSplitDraft] = useState<SplitDraft | null>(null);
  const [dedupeDraft, setDedupeDraft] = useState<DedupeDraft | null>(null);
  const [protectDraft, setProtectDraft] = useState<ProtectDraft | null>(null);
  /** Batch 5：隐藏工作表管理弹层 + 密码解锁对话框。 */
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [unlockDraft, setUnlockDraft] = useState<UnlockDraft | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);
  /** Batch 3：历史版本面板（列表 / 手动存版 / 预览 / 恢复）。 */
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyVersions, setHistoryVersions] = useState<SheetVersionSummary[]>([]);
  const [historyMax, setHistoryMax] = useState(50);
  const [historyLabel, setHistoryLabel] = useState("");
  const [historyPreview, setHistoryPreview] = useState<SheetVersionPreview | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  /** Batch 3：公式校验面板。 */
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditResult, setAuditResult] = useState<FormulaAuditPayload | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  /** Batch 6：当前工作表的评论线程 / 面板 / 新建评论弹层 / 定位高亮。 */
  const [comments, setComments] = useState<SheetCommentThread[]>([]);
  const [commentsMax, setCommentsMax] = useState(200);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentHighlight, setCommentHighlight] = useState<string | null>(null);
  const commentHighlightTimerRef = useRef<number | null>(null);
  /** Batch 7：表格 AI 助手（面板 / 动作 / 指令 / 结果 / 打开面板时捕获的区域与公式）。 */
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<{
    action: SheetAiAction;
    text: string;
    model: string;
    sheetName?: string;
    range?: string;
    truncated?: boolean;
  } | null>(null);
  const [aiRange, setAiRange] = useState("");
  const [aiFormula, setAiFormula] = useState("");
  /** Batch 16：打印设置面板（草稿 = 已合并默认值）/ 服务端分页预览 / 当前预览页 / 打印中。 */
  const [printOpen, setPrintOpen] = useState(false);
  const [printDraft, setPrintDraft] = useState<ResolvedPrintSetup>(PRINT_DEFAULT_SETUP);
  const [printPreview, setPrintPreview] = useState<PrintPreviewPayload | null>(null);
  const [printPreviewBusy, setPrintPreviewBusy] = useState(false);
  const [printPreviewError, setPrintPreviewError] = useState<string | undefined>(undefined);
  const [printPage, setPrintPage] = useState(0);
  const [printBusy, setPrintBusy] = useState(false);
  /** Batch 10：表头筛选下拉（列号 + 视口定位）、清洗报告、图表推荐报告。 */
  const [filterMenu, setFilterMenu] = useState<{ column: number; position: { left: number; top: number } } | null>(
    null,
  );
  const [filterMenuBusy, setFilterMenuBusy] = useState(false);
  const [filterMenuError, setFilterMenuError] = useState<string | null>(null);
  const [cleanBusy, setCleanBusy] = useState(false);
  const [cleanReport, setCleanReport] = useState<CleanRangePayload | null>(null);
  const [cleanPercent, setCleanPercent] = useState(false);
  const [chartBusy, setChartBusy] = useState(false);
  const [chartSuggestion, setChartSuggestion] = useState<SuggestedChart | null>(null);
  const [chartNote, setChartNote] = useState<string | null>(null);
  /** Batch 12：AI 条件格式建议（预览列表 / 来源 / 回退说明 / 应用中状态）。 */
  const [formatSuggestBusy, setFormatSuggestBusy] = useState(false);
  const [formatSuggestions, setFormatSuggestions] = useState<SuggestedConditionalFormatRule[] | null>(null);
  const [formatSuggestionFromAi, setFormatSuggestionFromAi] = useState(false);
  const [formatSuggestionNote, setFormatSuggestionNote] = useState<string | null>(null);
  const [formatApplyBusy, setFormatApplyBusy] = useState(false);
  /** v1.0.5：公式光标偏移（供网格点选插入单元格引用）与格式刷状态。 */
  const [formulaCaret, setFormulaCaret] = useState(0);
  const [formatPainter, setFormatPainter] = useState<{
    mode: "single" | "locked";
    styles: Array<Array<CellStyle | undefined>>;
  } | null>(null);
  const formatPainterRef = useRef<{
    mode: "single" | "locked";
    styles: Array<Array<CellStyle | undefined>>;
  } | null>(null);
  formatPainterRef.current = formatPainter;
  /** 上次「选择性粘贴」的源区域（复制来源）。 */
  const pasteSourceRef = useRef<ClientRange | null>(null);

  const workbookRef = useRef<WorkbookContent | null>(null);
  const computedRef = useRef<Record<string, Record<string, ComputedCellValue>>>({});
  const itemRef = useRef<SheetItemSummary | null>(null);
  const activeSheetIdRef = useRef("");
  const selectionRef = useRef<Selection>(DEFAULT_SELECTION);
  const editingRef = useRef<EditingCell | null>(null);
  const changeSeqRef = useRef(0);
  const savedChangeSeqRef = useRef(0);
  /** 服务端乐观并发 revision：每次读取/写入响应后更新，写请求作为 expectedRevision 回传。 */
  const serverRevisionRef = useRef(1);
  const savingRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const titleTimerRef = useRef<number | null>(null);
  const undoRef = useRef<Snapshot[]>([]);
  const redoRef = useRef<Snapshot[]>([]);
  const mountedRef = useRef(true);
  const gridHostRef = useRef<HTMLDivElement | null>(null);
  /** 内部复制来源：记录 TSV 与选区左上角，粘贴时据此计算相对引用偏移。 */
  const internalClipboardRef = useRef<{ text: string; startRow: number; startCol: number } | null>(null);
  /** Batch 5：本次会话已解锁的工作表（服务端 10 分钟窗口，前端在窗口内不再拦截编辑）。 */
  const unlockedSheetIdsRef = useRef<Set<string>>(new Set());
  const [unlockedSheetIds, setUnlockedSheetIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (commentHighlightTimerRef.current !== null) {
        window.clearTimeout(commentHighlightTimerRef.current);
        commentHighlightTimerRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    activeSheetIdRef.current = activeSheetId;
  }, [activeSheetId]);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);
  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);
  useEffect(() => {
    computedRef.current = computed;
  }, [computed]);

  // ------------------------------------------------------ 评论线程（Batch 6）
  /** 拉取当前工作表的评论线程（评论独立成表，与工作簿 revision 无关）。 */
  const refreshComments = useCallback(async (tabId?: string): Promise<void> => {
    const currentItem = itemRef.current;
    const tab = tabId ?? activeSheetIdRef.current;
    if (!currentItem || !tab) {
      setComments([]);
      return;
    }
    try {
      const payload = await listSheetComments(currentItem.id, { tab });
      if (!mountedRef.current) return;
      setComments(payload.comments);
      setCommentsMax(payload.max);
    } catch {
      if (mountedRef.current) setComments([]);
    }
  }, []);

  /** 点击评论线程后的定位高亮（约 1.8 秒后自动消失）。 */
  const flashComment = useCallback((ref: string): void => {
    setCommentHighlight(ref);
    if (commentHighlightTimerRef.current !== null) window.clearTimeout(commentHighlightTimerRef.current);
    commentHighlightTimerRef.current = window.setTimeout(() => {
      commentHighlightTimerRef.current = null;
      if (mountedRef.current) setCommentHighlight(null);
    }, 1800);
  }, []);

  /** 工作表切换 / 工作簿加载完成后按 tab 过滤评论。 */
  useEffect(() => {
    const currentItem = item;
    if (!currentItem || !activeSheetId) {
      setComments([]);
      return;
    }
    let cancelled = false;
    listSheetComments(currentItem.id, { tab: activeSheetId })
      .then((payload) => {
        if (cancelled) return;
        setComments(payload.comments);
        setCommentsMax(payload.max);
      })
      .catch(() => {
        if (!cancelled) setComments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [item?.id, activeSheetId]);

  const activeSheet = useMemo(() => {
    if (!workbook) return undefined;
    return workbook.sheets.find((sheet) => sheet.id === activeSheetId) ?? workbook.sheets[0];
  }, [workbook, activeSheetId]);
  const activeComputed = useMemo(() => (activeSheet ? computed[activeSheet.id] ?? {} : {}), [computed, activeSheet]);
  /** 透视表默认数据源：当前工作表已用区域（含首行表头）。 */
  const pivotDefaultRange = useMemo(() => {
    if (!activeSheet) return "A1";
    const used = workbookUsedBounds(activeSheet);
    return formatRangeRange({ startRow: 0, startCol: 0, endRow: used.maxRow, endCol: used.maxCol });
  }, [activeSheet]);
  const sheetNames = useMemo(() => workbook?.sheets.map((sheet) => sheet.name) ?? [], [workbook]);
  /** Batch 6：评论指示器 / 定位高亮（纯函数在 utils.ts，可单独测试）。 */
  const commentMarks = useMemo(() => commentIndicatorMarks(comments), [comments]);
  const commentHighlightRect = useMemo(
    () => (commentHighlight ? commentRect(commentHighlight) ?? null : null),
    [commentHighlight],
  );
  const unresolvedComments = useMemo(() => unresolvedCommentCount(comments), [comments]);
  const saveText = saveStateText(saveState);
  const activeCellRef = cellKey(selection.focus.row, selection.focus.col);
  const activeCell = activeSheet?.cells[activeCellRef];
  const formulaValue = editing ? editing.draft : rawInputOf(activeCell);
  const nameValue = editing ? cellKey(editing.row, editing.col) : selectionLabel(selection);

  const updateDepths = useCallback(() => {
    setUndoDepth(undoRef.current.length);
    setRedoDepth(redoRef.current.length);
  }, []);

  const pushUndo = useCallback(
    (snapshotWorkbook: WorkbookContent) => {
      undoRef.current.push({
        workbook: snapshotWorkbook,
        activeSheetId: activeSheetIdRef.current,
        selection: deepClone(selectionRef.current),
      });
      if (undoRef.current.length > 60) undoRef.current.shift();
      redoRef.current = [];
      updateDepths();
    },
    [updateDepths],
  );

  // ---------------------------------------------------------------- 保存
  /** 把服务端返回的 revision 合并进本地状态，保证连续写入始终带最新版本。 */
  const applyServerRevision = useCallback((revision: unknown) => {
    const next = nextServerRevision(serverRevisionRef.current, { revision });
    if (next === serverRevisionRef.current) return;
    serverRevisionRef.current = next;
    if (mountedRef.current) setServerRevision(next);
  }, []);

  const adoptPayload = useCallback((payload: Awaited<ReturnType<typeof getSheetItem>>) => {
    itemRef.current = payload.item;
    setItem(payload.item);
    workbookRef.current = payload.workbook;
    setWorkbook(payload.workbook);
    setComputed(payload.computed);
    setCustomMatches(payload.conditionalMatches ?? []);
    setTitle(payload.item.title);
    // 本地未保存计数归零；服务端 revision 采用响应里的最新值。
    changeSeqRef.current = 0;
    savedChangeSeqRef.current = 0;
    serverRevisionRef.current = nextServerRevision(serverRevisionRef.current, payload.item);
    setServerRevision(serverRevisionRef.current);
    if (payload.workbook.sheets.length && !payload.workbook.sheets.some((sheet) => sheet.id === activeSheetIdRef.current)) {
      const first = payload.workbook.sheets[0];
      activeSheetIdRef.current = first.id;
      setActiveSheetId(first.id);
      setSelection(DEFAULT_SELECTION);
    }
    setSaveState("saved");
  }, []);

  /**
   * 乐观并发冲突（409）：停止用旧 revision 重试，重新拉取工作簿。
   * 尽量保留当前活动工作表与选区；本地未保存改动被最新版本覆盖（避免写坏别处的修改）。
   */
  const refreshAfterConflict = useCallback(async (): Promise<boolean> => {
    const currentItem = itemRef.current;
    if (!currentItem) return false;
    const keepSheetId = activeSheetIdRef.current;
    const keepSelection = deepClone(selectionRef.current);
    try {
      const payload = await getSheetItem(currentItem.id);
      if (!mountedRef.current) return false;
      adoptPayload(payload);
      const sheet = payload.workbook.sheets.find((entry) => entry.id === keepSheetId) ?? payload.workbook.sheets[0];
      if (sheet) {
        activeSheetIdRef.current = sheet.id;
        setActiveSheetId(sheet.id);
        const next: Selection = {
          anchor: {
            row: clamp(keepSelection.anchor.row, 0, Math.max(0, sheet.rowCount - 1)),
            col: clamp(keepSelection.anchor.col, 0, Math.max(0, sheet.colCount - 1)),
          },
          focus: {
            row: clamp(keepSelection.focus.row, 0, Math.max(0, sheet.rowCount - 1)),
            col: clamp(keepSelection.focus.col, 0, Math.max(0, sheet.colCount - 1)),
          },
        };
        selectionRef.current = next;
        setSelection(next);
      }
      setSaveState("refreshed");
      notify(REVISION_CONFLICT_NOTICE, "error");
      return true;
    } catch (error) {
      if (mountedRef.current) {
        setSaveState("error");
        notify(error instanceof Error ? error.message : "刷新最新内容失败", "error");
      }
      return false;
    }
  }, [adoptPayload, notify]);

  /** 执行一个带 expectedRevision 的写请求：成功更新 revision；409 刷新并返回 ok:false。 */
  async function runRevisionWrite<T extends { revision?: unknown }>(
    call: (expected: number) => Promise<T>,
  ): Promise<{ ok: true; result: T } | { ok: false }> {
    try {
      const result = await call(serverRevisionRef.current);
      applyServerRevision(result?.revision);
      return { ok: true, result };
    } catch (error) {
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        return { ok: false };
      }
      throw error;
    }
  }

  const flushSave = useCallback(async (): Promise<void> => {
    const currentItem = itemRef.current;
    const currentWorkbook = workbookRef.current;
    if (!currentItem || !currentWorkbook) return;
    if (savingRef.current) return;
    if (changeSeqRef.current === savedChangeSeqRef.current) {
      if (mountedRef.current) setSaveState("saved");
      return;
    }
    const changeSeq = changeSeqRef.current;
    savingRef.current = true;
    if (mountedRef.current) setSaveState("saving");
    try {
      // 自动保存带 expectedRevision：服务端版本已变化时返回 409，绝不覆盖别处的修改。
      const payload = await updateSheetContent(currentItem.id, deepClone(currentWorkbook), serverRevisionRef.current);
      applyServerRevision(payload.item.revision);
      savedChangeSeqRef.current = changeSeq;
      if (!mountedRef.current) return;
      if (changeSeqRef.current === changeSeq) {
        itemRef.current = payload.item;
        setItem(payload.item);
        workbookRef.current = payload.workbook;
        setWorkbook(payload.workbook);
        setComputed(payload.computed);
        setCustomMatches(payload.conditionalMatches ?? []);
        setTitle(payload.item.title);
        if (!payload.workbook.sheets.some((sheet) => sheet.id === activeSheetIdRef.current)) {
          const first = payload.workbook.sheets[0];
          if (first) {
            activeSheetIdRef.current = first.id;
            setActiveSheetId(first.id);
            setSelection(DEFAULT_SELECTION);
          }
        }
        setSaveState("saved");
      }
    } catch (error) {
      if (isRevisionConflictError(error)) {
        // 冲突后刷新最新内容；refreshAfterConflict 会更新 revision，不在此处重试旧版本。
        savingRef.current = false;
        const refreshed = await refreshAfterConflict();
        if (!refreshed) {
          // 刷新失败：停止自动重试，避免用旧 revision 反复冲突，等用户重新操作。
          savedChangeSeqRef.current = changeSeqRef.current;
        }
        return;
      }
      if (mountedRef.current) {
        setSaveState("error");
        notify(error instanceof Error ? error.message : "保存表格失败", "error");
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current && changeSeqRef.current !== savedChangeSeqRef.current) {
        scheduleSaveRef.current();
      }
    }
  }, [applyServerRevision, notify, refreshAfterConflict]);

  const scheduleSaveRef = useRef<() => void>(() => undefined);
  const scheduleSave = useCallback(() => {
    setSaveState("saving");
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, 600);
  }, [flushSave]);
  scheduleSaveRef.current = scheduleSave;

  // ---------------------------------------------------------------- 加载
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFatal(null);
    getSheetItem(id)
      .then((payload) => {
        if (cancelled) return;
        adoptPayload(payload);
        const firstId = payload.workbook.sheets[0]?.id ?? "";
        activeSheetIdRef.current = firstId;
        setActiveSheetId(firstId);
        selectionRef.current = DEFAULT_SELECTION;
        setSelection(DEFAULT_SELECTION);
        setEditing(null);
        undoRef.current = [];
        redoRef.current = [];
        setUndoDepth(0);
        setRedoDepth(0);
        setLoading(false);
        window.setTimeout(() => gridHostRef.current?.querySelector<HTMLElement>(".sh-grid")?.focus({ preventScroll: true }), 0);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setFatal(error instanceof Error ? error.message : "无法打开表格");
        setLoading(false);
      });
    return () => {
      cancelled = true;
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (titleTimerRef.current !== null) window.clearTimeout(titleTimerRef.current);
      void flushSave();
    };
  }, [id, adoptPayload, flushSave]);

  // ---------------------------------------------------------------- 变更
  const mutate = useCallback(
    (fn: (draft: WorkbookContent) => ComputedPatch | void, options: { snapshot?: boolean } = {}) => {
      const current = workbookRef.current;
      if (!current) return;
      if (options.snapshot !== false) pushUndo(current);
      const draft = deepClone(current);
      const patch = fn(draft) ?? {};
      workbookRef.current = draft;
      changeSeqRef.current += 1;
      setWorkbook(draft);
      const sheetIds = Object.keys(patch);
      if (sheetIds.length) {
        setComputed((previous) => {
          const next = { ...previous };
          for (const sheetId of sheetIds) next[sheetId] = { ...(next[sheetId] ?? {}), ...patch[sheetId] };
          return next;
        });
      }
      scheduleSave();
    },
    [pushUndo, scheduleSave],
  );

  const sheetFor = (draft: WorkbookContent, sheetId = activeSheetIdRef.current): SheetTab =>
    draft.sheets.find((sheet) => sheet.id === sheetId) ?? draft.sheets[0];

  const setComputedCell = (patch: ComputedPatch, sheetId: string, ref: string, value: ComputedCellValue): void => {
    patch[sheetId] = patch[sheetId] ?? {};
    patch[sheetId][ref] = value;
  };

  // ------------------------------- 保护 / 密码解锁（Batch 2 / Batch 5）
  const markSheetUnlocked = useCallback((sheetId: string) => {
    unlockedSheetIdsRef.current.add(sheetId);
    setUnlockedSheetIds(new Set(unlockedSheetIdsRef.current));
  }, []);

  const openUnlockDialog = useCallback(
    (sheet: SheetTab, pending: UnlockDraft["pending"], row?: number, col?: number) => {
      setUnlockDraft({
        sheetId: sheet.id,
        sheetName: sheet.name,
        password: "",
        error: "",
        pending,
        ...(row !== undefined ? { row } : {}),
        ...(col !== undefined ? { col } : {}),
      });
    },
    [],
  );

  /** Batch 5：提交解锁密码；成功后标记本次会话已解锁并重试待执行动作。 */
  const submitUnlock = useCallback(async () => {
    const draft = unlockDraft;
    if (!draft || !itemRef.current) return;
    if (!draft.password.trim()) {
      setUnlockDraft({ ...draft, error: "请输入保护密码" });
      return;
    }
    setUnlockBusy(true);
    try {
      const result = await unlockSheetTab(itemRef.current.id, draft.sheetId, draft.password);
      if (result.token) setSheetUnlockToken(result.token);
      markSheetUnlocked(draft.sheetId);
      setUnlockDraft(null);
      notify(`工作表「${draft.sheetName}」已解锁（10 分钟内有效）`);
      if (draft.pending === "edit" && draft.row !== undefined && draft.col !== undefined) {
        retryEditRef.current?.(draft.row, draft.col);
      }
    } catch (error) {
      setUnlockDraft({ ...draft, error: error instanceof Error ? error.message : "解锁失败" });
    } finally {
      if (mountedRef.current) setUnlockBusy(false);
    }
  }, [markSheetUnlocked, notify, unlockDraft]);

  const retryEditRef = useRef<((row: number, col: number) => void) | null>(null);

  /** Batch 2：保护校验（range 模式下区域外只读；选区/粘贴等整块操作先整体校验）。 */
  const guardRangeEdit = useCallback(
    (range: ClientRange): boolean => {
      const current = workbookRef.current;
      const sheet = current ? sheetFor(current) : undefined;
      if (!sheet || sheetUnlocked(sheet, unlockedSheetIdsRef.current)) return true;
      if (!rangeReadonlyByProtection(sheet, range)) return true;
      if (protectionHasPassword(sheet)) {
        openUnlockDialog(sheet, "structure");
        return false;
      }
      notify(activeProtection(sheet)?.message || `工作表已保护：${protectionSummary(sheet)}`, "error");
      return false;
    },
    [notify, openUnlockDialog],
  );

  /** Batch 2：结构保护校验（行列增删/合并/重命名等）。 */
  const guardStructure = useCallback(
    (action: string): boolean => {
      const current = workbookRef.current;
      const sheet = current ? sheetFor(current) : undefined;
      if (!sheet || sheetUnlocked(sheet, unlockedSheetIdsRef.current) || !protectionBlocksStructure(sheet)) return true;
      if (protectionHasPassword(sheet)) {
        openUnlockDialog(sheet, "structure");
        return false;
      }
      notify(activeProtection(sheet)?.message || `工作表已保护：不能${action}；请先在工具栏「保护」中解除。`, "error");
      return false;
    },
    [notify, openUnlockDialog],
  );

  // ------------------------------------------------------------ 单元格编辑
  const startEdit = useCallback(
    (row: number, col: number, source: "typing" | "edit" | "formula", initial?: string) => {
      const current = workbookRef.current;
      if (!current) return;
      const sheet = sheetFor(current);
      if (!sheet) return;
      // Batch 5：动态数组 spill 溢出单元格只读（写入会让锚点变成 #SPILL!）。
      const computedCell = computedRef.current[sheet.id]?.[cellKey(row, col)];
      if (computedCell?.spilled) {
        notify(`动态数组溢出单元格只读（来自 ${computedCell.spillHost ?? "锚点单元格"}）`, "error");
        return;
      }
      if (cellReadonlyByProtection(sheet, row, col) && !sheetUnlocked(sheet, unlockedSheetIdsRef.current)) {
        if (protectionHasPassword(sheet)) {
          openUnlockDialog(sheet, "edit", row, col);
          return;
        }
        notify(activeProtection(sheet)?.message || `工作表已保护：${protectionSummary(sheet)}`, "error");
        return;
      }
      const raw = rawInputOf(sheet.cells[cellKey(row, col)]);
      // typing：用键入的首字符替换原内容；edit（双击/F2）：编辑原内容；formula：用公式栏当前文本。
      const editingCell: EditingCell = { row, col, draft: initial !== undefined ? initial : raw, source };
      editingRef.current = editingCell;
      setEditing(editingCell);
      selectionRef.current = { anchor: { row, col }, focus: { row, col } };
      setSelection(selectionRef.current);
    },
    [notify, openUnlockDialog],
  );
  retryEditRef.current = (row, col) => startEdit(row, col, "edit");

  const editDraftChange = useCallback((draft: string) => {
    setEditing((current) => {
      if (!current) return current;
      const next = { ...current, draft };
      editingRef.current = next;
      return next;
    });
  }, []);

  const commitEdit = useCallback(
    (move: MoveAfterCommit) => {
      const current = editingRef.current;
      if (!current) return;
      const cellRow = current.row;
      const cellCol = current.col;
      const draft = current.draft;
      // 数据验证：非法输入拒绝提交并提示（保持编辑状态让用户修改）。
      // 空白与公式放行：公式在本地无法求值，交由服务端计算。
      const validationSheet = workbookRef.current ? sheetFor(workbookRef.current) : undefined;
      const validation = validationSheet ? validationForCell(validationSheet, cellRow, cellCol) : undefined;
      if (validation && !draft.startsWith("=")) {
        const check = matchesDataValidation(validation, draft === "" ? null : parseCellInput(draft));
        if (!check.ok) {
          notify(check.message, "error");
          return;
        }
      }
      // 从公式栏提交时，焦点在公式栏输入框；提交后把焦点交还网格以便继续键盘操作。
      const activeElement = document.activeElement as HTMLElement | null;
      const fromFormulaBar = Boolean(activeElement?.closest(".sh-formula-bar"));
      editingRef.current = null;
      setEditing(null);
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const ref = cellKey(cellRow, cellCol);
        const existing = sheet.cells[ref];
        const patch: ComputedPatch = {};
        if (draft === "") {
          if (existing) {
            if (existing.style) sheet.cells[ref] = { style: existing.style };
            else delete sheet.cells[ref];
          }
          setComputedCell(patch, sheet.id, ref, { value: null, display: "" });
        } else {
          // 键入的 "10" 存成数字、TRUE 存成布尔，公式保持字符串（对标 Excel/飞书）。
          const input = parseCellInput(draft);
          sheet.cells[ref] = { ...(existing ?? {}), input };
          const isFormula = typeof input === "string" && input.startsWith("=");
          if (!isFormula) {
            setComputedCell(patch, sheet.id, ref, {
              value: input,
              display: formatDisplayValue(input, existing?.style?.numberFormat),
            });
          }
        }
        return patch;
      });
      // 公式没有本地求值器：提交后立即保存一次，服务端返回计算值后马上渲染结果，
      // 避免用户看到公式单元格在防抖窗口内一直为空。普通值仍走 600ms 防抖。
      if (draft.startsWith("=")) {
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        void flushSave();
      }
      if (move !== "none") {
        const sheet = workbookRef.current ? sheetFor(workbookRef.current) : undefined;
        const rowCount = sheet?.rowCount ?? 200;
        const colCount = sheet?.colCount ?? 26;
        const hidden = sheet ? sheetHiddenIndices(sheet) : { rows: new Set<number>(), cols: new Set<number>() };
        const filt = sheet ? filterHiddenRows(sheet, computedRef.current[sheet.id] ?? {}) : null;
        if (filt) for (const r of filt) hidden.rows.add(r);
        const next =
          move === "down"
            ? { row: stepVisibleIndex(cellRow, 1, rowCount, hidden.rows), col: cellCol }
            : move === "up"
              ? { row: stepVisibleIndex(cellRow, -1, rowCount, hidden.rows), col: cellCol }
              : move === "right"
                ? { row: cellRow, col: stepVisibleIndex(cellCol, 1, colCount, hidden.cols) }
                : { row: cellRow, col: stepVisibleIndex(cellCol, -1, colCount, hidden.cols) };
        const nextSelection = { anchor: { row: next.row, col: next.col }, focus: { row: next.row, col: next.col } };
        selectionRef.current = nextSelection;
        setSelection(nextSelection);
      }
      if (fromFormulaBar) {
        // 公式栏提交后把焦点交还网格（textarea 提交的场景由 Grid 自己处理）。
        window.setTimeout(() => {
          gridHostRef.current?.querySelector<HTMLElement>(".sh-grid")?.focus({ preventScroll: true });
        }, 0);
      }
    },
    [mutate, flushSave, notify],
  );

  const cancelEdit = useCallback(() => {
    editingRef.current = null;
    setEditing(null);
  }, []);

  const deleteSelection = useCallback(() => {
    if (!guardRangeEdit(selectionRect(selectionRef.current))) return;
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      const rect = selectionRect(selectionRef.current);
      const patch: ComputedPatch = {};
      for (let row = rect.startRow; row <= rect.endRow; row += 1) {
        for (let col = rect.startCol; col <= rect.endCol; col += 1) {
          const ref = cellKey(row, col);
          const existing = sheet.cells[ref];
          if (!existing) {
            setComputedCell(patch, sheet.id, ref, { value: null, display: "" });
            continue;
          }
          if (existing.style) sheet.cells[ref] = { style: existing.style };
          else delete sheet.cells[ref];
          setComputedCell(patch, sheet.id, ref, { value: null, display: "" });
        }
      }
      return patch;
    });
  }, [mutate, guardRangeEdit]);

  const buildCopyText = useCallback((): string => {
    if (!activeSheet) return "";
    return selectionToTsv(activeSheet, activeComputed, selectionRef.current);
  }, [activeSheet, activeComputed]);

  /** 记录内部复制来源（Ctrl+C/X 与右键复制都会调用）；粘贴时据此判断是否重写公式。 */
  const rememberCopySource = useCallback(() => {
    const text = buildCopyText();
    if (!text) return;
    const rect = selectionRect(selectionRef.current);
    internalClipboardRef.current = { text, startRow: rect.startRow, startCol: rect.startCol };
    pasteSourceRef.current = rect;
    setInternalClipboardReady(true);
  }, [buildCopyText]);

  const pasteText = useCallback(
    (text: string) => {
      if (!text) return;
      if (!guardRangeEdit(selectionRect(selectionRef.current))) return;
      const rawRows = parseTsv(text);
      if (!rawRows.length) return;
      const rect = selectionRect(selectionRef.current);
      // 内部复制：剪贴板文本与上次复制的完全一致，按「目标 - 来源」偏移重写公式相对引用。
      const clip = internalClipboardRef.current;
      const internal = Boolean(clip && clip.text === text);
      const rows =
        internal && clip
          ? translatePasteMatrix(rawRows, rect.startRow - clip.startRow, rect.startCol - clip.startCol)
          : rawRows;
      const rewritten = internal && rawRows.some((line) => line.some((cell) => cell.startsWith("=")));
      const area = (rect.endRow - rect.startRow + 1) * (rect.endCol - rect.startCol + 1);
      const singleCell = rows.length === 1 && rows[0].length === 1;
      const fillAll = singleCell && area > 1;
      const width = Math.max(...rows.map((line) => line.length));
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const patch: ComputedPatch = {};
        const rowEnd = fillAll ? rect.endRow : rect.startRow + rows.length - 1;
        const colEnd = fillAll ? rect.endCol : rect.startCol + width - 1;
        sheet.rowCount = Math.max(sheet.rowCount, Math.min(50_000, rowEnd + 1));
        sheet.colCount = Math.max(sheet.colCount, Math.min(200, colEnd + 1));
        for (let row = rect.startRow; row <= rowEnd; row += 1) {
          for (let col = rect.startCol; col <= colEnd; col += 1) {
            const ref = cellKey(row, col);
            const raw = fillAll ? rows[0][0] : rows[row - rect.startRow]?.[col - rect.startCol] ?? "";
            const existing = sheet.cells[ref];
            if (raw === "") {
              if (existing) {
                const next: Cell = { ...existing };
                delete next.input;
                if (next.style || next.note) sheet.cells[ref] = next;
                else delete sheet.cells[ref];
              }
              setComputedCell(patch, sheet.id, ref, { value: null, display: "" });
            } else {
              // 粘贴的数值同样归一化成数字（文本粘贴保持文本），与 UI 逐格输入一致。
              const input = parseCellInput(raw);
              sheet.cells[ref] = { ...(existing ?? {}), input };
              const isFormula = typeof input === "string" && input.startsWith("=");
              if (!isFormula) {
                setComputedCell(patch, sheet.id, ref, {
                  value: input,
                  display: formatDisplayValue(input, existing?.style?.numberFormat),
                });
              }
            }
          }
        }
        return patch;
      });
      notify(
        `已粘贴 ${fillAll ? `${area} 个单元格` : `${rows.length} 行 x ${width} 列`}${rewritten ? "（公式引用已按偏移重写）" : ""}`,
      );
    },
    [mutate, notify, guardRangeEdit],
  );

  /** 右键菜单粘贴：优先内部剪贴板，其次读系统剪贴板。 */
  const pasteFromMenu = useCallback(() => {
    const internal = internalClipboardRef.current;
    if (internal) {
      pasteText(internal.text);
      return;
    }
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard?.readText) {
      notify("当前环境不允许读取剪贴板，请用 Ctrl+V 粘贴", "error");
      return;
    }
    void clipboard
      .readText()
      .then((text) => {
        if (text) pasteText(text);
        else notify("剪贴板为空", "error");
      })
      .catch(() => notify("读取剪贴板失败，请用 Ctrl+V 粘贴", "error"));
  }, [pasteText, notify]);

  /**
   * 填充柄：Batch 1 起识别自动序列（数字等差/日期/中文星期月份/文本后缀数字），
   * 无规律或含公式时回退为 Excel 的循环平铺 + 相对引用重写。
   */
  const fillSelection = useCallback(
    (source: ClientRange, target: ClientRange) => {
      let filled = 0;
      let hasFormula = false;
      let seriesUsed = false;
      const direction: "up" | "down" | "left" | "right" =
        target.startRow < source.startRow
          ? "up"
          : target.endRow > source.endRow
            ? "down"
            : target.startCol < source.startCol
              ? "left"
              : "right";
      const vertical = direction === "up" || direction === "down";
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const patch: ComputedPatch = {};
        const writeCell = (
          row: number,
          col: number,
          input: Cell["input"],
          styleSource: Cell | undefined,
        ): void => {
          const ref = cellKey(row, col);
          const existing = sheet.cells[ref];
          const next: Cell = { ...(styleSource ?? existing ?? {}) };
          if (input === undefined || input === null || input === "") delete next.input;
          else next.input = input;
          // 填充不复制备注（与 Excel 一致：批注只有「复制/移动」才跟随）。
          delete next.note;
          if (next.input === undefined && !next.style) delete sheet.cells[ref];
          else sheet.cells[ref] = next;
          if (typeof input !== "string" || !input.startsWith("=")) {
            setComputedCell(patch, sheet.id, ref, {
              value: input ?? null,
              display: formatDisplayValue(input ?? null, next.style?.numberFormat),
            });
          }
        };
        const count = vertical
          ? direction === "down"
            ? target.endRow - source.endRow
            : source.startRow - target.startRow
          : direction === "right"
            ? target.endCol - source.endCol
            : source.startCol - target.startCol;
        if (count <= 0) return patch;
        const lines = vertical
          ? Array.from({ length: source.endCol - source.startCol + 1 }, (_value, index) => source.startCol + index)
          : Array.from({ length: source.endRow - source.startRow + 1 }, (_value, index) => source.startRow + index);
        for (const line of lines) {
          const sourceRefs: Array<{ row: number; col: number }> = [];
          if (vertical) {
            for (let row = source.startRow; row <= source.endRow; row += 1) sourceRefs.push({ row, col: line });
          } else {
            for (let col = source.startCol; col <= source.endCol; col += 1) sourceRefs.push({ row: line, col });
          }
          const sourceValues = sourceRefs.map((point) => sheet.cells[cellKey(point.row, point.col)]?.input ?? null);
          const targets: Array<{ row: number; col: number }> = [];
          if (vertical) {
            for (let offset = 0; offset < count; offset += 1) {
              targets.push({
                row: direction === "down" ? source.endRow + 1 + offset : source.startRow - count + offset,
                col: line,
              });
            }
          } else {
            for (let offset = 0; offset < count; offset += 1) {
              targets.push({
                row: line,
                col: direction === "right" ? source.endCol + 1 + offset : source.startCol - count + offset,
              });
            }
          }
          const lineHasFormula = sourceValues.some((value) => typeof value === "string" && value.startsWith("="));
          if (lineHasFormula) {
            for (const point of targets) {
              const from = fillSourceFor(source, point.row, point.col);
              const sourceCell = sheet.cells[cellKey(from.srcRow, from.srcCol)];
              if (!sourceCell) {
                writeCell(point.row, point.col, null, undefined);
                filled += 1;
                continue;
              }
              let input = sourceCell.input;
              if (typeof input === "string" && input.startsWith("=")) {
                input = translateFormula(input, from.dRow, from.dCol);
                hasFormula = true;
              }
              writeCell(point.row, point.col, input, sourceCell);
              filled += 1;
            }
            continue;
          }
          const series = buildFillSeries(sourceValues, direction, count);
          targets.forEach((point, index) => {
            const from = fillSourceFor(source, point.row, point.col);
            const styleSource = sheet.cells[cellKey(from.srcRow, from.srcCol)];
            writeCell(point.row, point.col, series[index] ?? null, styleSource);
            filled += 1;
          });
          seriesUsed = true;
        }
        return patch;
      });
      if (filled) {
        const detail = hasFormula
          ? "（公式引用已按偏移重写）"
          : seriesUsed
            ? "（已按规律识别自动序列）"
            : "";
        notify(`已填充 ${filled} 个单元格${detail}`);
      }
      // 含公式时立即保存一次，让服务端尽快回填计算结果。
      if (hasFormula) {
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        void flushSave();
      }
    },
    [mutate, notify, flushSave],
  );

  // ---------------------------------------------------------------- 备注
  const openNoteCell = useCallback(
    (row: number, col: number) => {
      const current = workbookRef.current;
      const sheet = current ? sheetFor(current) : undefined;
      if (!sheet) return;
      if (cellReadonlyByProtection(sheet, row, col)) {
        notify(activeProtection(sheet)?.message || `工作表已保护：${protectionSummary(sheet)}`, "error");
        return;
      }
      const note = sheet.cells[cellKey(row, col)]?.note ?? "";
      setNoteTarget({ row, col, draft: note });
      setFindOpen(false);
      setCfOpen(false);
      setValidationOpen(false);
      setFilterOpen(false);
      setChartDraft(null);
      setPivotOpen(false);
    },
    [notify],
  );

  const clearNoteCell = useCallback(
    (row: number, col: number) => {
      if (!guardRangeEdit({ startRow: row, endRow: row, startCol: col, endCol: col })) return;
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const ref = cellKey(row, col);
        const existing = sheet.cells[ref];
        if (!existing?.note) return;
        const next: Cell = { ...existing };
        delete next.note;
        if (next.input === undefined && !next.style) delete sheet.cells[ref];
        else sheet.cells[ref] = next;
      });
      notify(`已清除 ${cellKey(row, col)} 的备注`);
    },
    [mutate, notify, guardRangeEdit],
  );

  // ------------------------------------------- 迷你图 / 隐藏行列 / 分组（Batch 1）
  const openSparklineEditor = useCallback((row: number, col: number) => {
    const sheet = workbookRef.current ? sheetFor(workbookRef.current) : undefined;
    if (!sheet) return;
    const ref = cellKey(row, col);
    const existing = (sheet.sparklines ?? []).find((sparkline) => sparkline.ref === ref);
    if (existing) {
      setSparklineDraft({
        ref,
        sourceRange: existing.sourceRange,
        type: existing.type,
        color: existing.color ?? "#2f6fdd",
        showMarkers: Boolean(existing.showMarkers),
      });
    } else {
      const used = workbookUsedBounds(sheet);
      let sourceRange = "A1:A2";
      if (used.maxCol > col) sourceRange = `${cellKey(row, col + 1)}:${cellKey(row, used.maxCol)}`;
      else if (used.maxRow > row) sourceRange = `${cellKey(row + 1, col)}:${cellKey(used.maxRow, col)}`;
      setSparklineDraft({ ref, sourceRange, type: "line", color: "#2f6fdd", showMarkers: false });
    }
    setFindOpen(false);
    setFilterOpen(false);
    setCfOpen(false);
    setValidationOpen(false);
    setPivotOpen(false);
    setChartDraft(null);
  }, []);

  const submitSparkline = () => {
    if (!itemRef.current || !activeSheet || !sparklineDraft) return;
    const { ref, sourceRange, type, color, showMarkers } = sparklineDraft;
    if (!ref.trim() || !sourceRange.trim()) {
      notify("请填写宿主单元格与数据源区域", "error");
      return;
    }
    const sheetId = activeSheet.id;
    setSparklineDraft(null);
    void runServerOp(
      (expected) => setSparkline(itemRef.current!.id, sheetId, { ref, sourceRange, type, color, showMarkers }, expected),
      "已保存迷你图",
    );
  };

  const removeSparklineById = useCallback(
    (sparklineId: string) => {
      if (!itemRef.current || !activeSheet) return;
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => deleteSparkline(itemRef.current!.id, sheetId, sparklineId, expected),
        "已删除迷你图",
      );
    },
    [activeSheet],
  );

  const hideRows = useCallback(
    (rows: number[]) => {
      if (!itemRef.current || !activeSheet || !rows.length) return;
      const next = new Set<number>([...(activeSheet.hiddenRows ?? []), ...rows]);
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => patchSheetTab(itemRef.current!.id, sheetId, { hiddenRows: [...next].sort((a, b) => a - b) }, expected),
        `已隐藏 ${rows.length} 行`,
      );
    },
    [activeSheet],
  );

  const hideCols = useCallback(
    (cols: number[]) => {
      if (!itemRef.current || !activeSheet || !cols.length) return;
      const next = new Set<number>([...(activeSheet.hiddenCols ?? []), ...cols]);
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => patchSheetTab(itemRef.current!.id, sheetId, { hiddenCols: [...next].sort((a, b) => a - b) }, expected),
        `已隐藏 ${cols.length} 列`,
      );
    },
    [activeSheet],
  );

  const unhideAll = useCallback(() => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { hiddenRows: null, hiddenCols: null }, expected),
      "已取消隐藏行/列",
    );
  }, [activeSheet]);

  const groupSelection = useCallback(
    (orientation: "row" | "col") => {
      if (!itemRef.current || !activeSheet) return;
      const rect = selectionRect(selectionRef.current);
      const start = orientation === "row" ? rect.startRow : rect.startCol;
      const end = orientation === "row" ? rect.endRow : rect.endCol;
      if (end - start < 1) {
        notify("分组至少需要 2 行或 2 列（先选中多行/多列）", "error");
        return;
      }
      const groups = [
        ...(activeSheet.groups ?? []),
        {
          id: `grp_${Date.now().toString(36)}`,
          orientation,
          start,
          end,
          collapsed: false,
          // Batch 15：完全嵌套在已有分组内时自动升一级（最多 7 级）。
          level: nextGroupLevel(activeSheet.groups, orientation, start, end),
        },
      ];
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => patchSheetTab(itemRef.current!.id, sheetId, { groups }, expected),
        `已组合 ${orientation === "row" ? "行" : "列"} ${start + 1}-${end + 1}`,
      );
    },
    [activeSheet, notify],
  );

  const ungroupAll = useCallback(() => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { groups: null }, expected),
      "已取消全部分组",
    );
  }, [activeSheet]);

  const toggleGroup = useCallback(
    (group: SheetGroup) => {
      if (!itemRef.current || !activeSheet) return;
      const groups = (activeSheet.groups ?? []).map((candidate) =>
        candidate.id === group.id ? { ...candidate, collapsed: !candidate.collapsed } : candidate,
      );
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => patchSheetTab(itemRef.current!.id, sheetId, { groups }, expected),
        group.collapsed ? "已展开分组" : "已折叠分组",
      );
    },
    [activeSheet],
  );

  const submitNote = useCallback(() => {
    if (!noteTarget) return;
    const { row, col, draft } = noteTarget;
    if (!guardRangeEdit({ startRow: row, endRow: row, startCol: col, endCol: col })) return;
    const text = draft.replace(/\u0000/g, "").trim().slice(0, 2_000);
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      const ref = cellKey(row, col);
      const existing = sheet.cells[ref];
      if (!text) {
        if (!existing?.note) return;
        const next: Cell = { ...existing };
        delete next.note;
        if (next.input === undefined && !next.style) delete sheet.cells[ref];
        else sheet.cells[ref] = next;
        return;
      }
      sheet.cells[ref] = { ...(existing ?? {}), note: text };
    });
    setNoteTarget(null);
    notify(text ? `已保存 ${cellKey(row, col)} 的备注` : `已清除 ${cellKey(row, col)} 的备注`);
  }, [noteTarget, mutate, notify, guardRangeEdit]);

  // ---------------------------------------------------------------- 格式
  const applyStyleTransform = useCallback(
    (transform: (style: CellStyle) => CellStyle, options: { affectsDisplay?: boolean } = {}) => {
      if (!guardRangeEdit(selectionRect(selectionRef.current))) return;
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const rect = selectionRect(selectionRef.current);
        const patch: ComputedPatch = {};
        for (let row = rect.startRow; row <= rect.endRow; row += 1) {
          for (let col = rect.startCol; col <= rect.endCol; col += 1) {
            const ref = cellKey(row, col);
            const existing = sheet.cells[ref];
            const nextStyle = cleanStyle(transform({ ...(existing?.style ?? {}) }));
            if (!nextStyle) {
              if (existing?.input !== undefined && existing.input !== null) sheet.cells[ref] = { input: existing.input };
              else delete sheet.cells[ref];
            } else {
              sheet.cells[ref] = { ...(existing ?? {}), style: nextStyle };
            }
            if (options.affectsDisplay) {
              const value = computed[sheet.id]?.[ref]?.value ?? existing?.input ?? null;
              setComputedCell(patch, sheet.id, ref, {
                value: typeof value === "number" || typeof value === "string" || typeof value === "boolean" ? value : null,
                display: formatDisplayValue(value, nextStyle?.numberFormat),
              });
            }
          }
        }
        return patch;
      });
    },
    [mutate, computed, guardRangeEdit],
  );

  const toggleStyle = (key: "bold" | "italic" | "underline" | "strike") => {
    const current = activeSheet?.cells[activeCellRef]?.style;
    const next = !current?.[key];
    applyStyleTransform((style) => {
      const draft = { ...style };
      if (next) draft[key] = true;
      else delete draft[key];
      return draft;
    });
  };
  const setFontSize = (size: number) => applyStyleTransform((style) => ({ ...style, fontSize: size }));
  const setColor = (kind: "color" | "bg", color: string | null) =>
    applyStyleTransform((style) => {
      const draft = { ...style };
      if (color) draft[kind] = color;
      else delete draft[kind];
      return draft;
    });
  const setAlign = (align: "left" | "center" | "right") => applyStyleTransform((style) => ({ ...style, align }));
  const setValign = (valign: "top" | "middle" | "bottom") =>
    applyStyleTransform((style) => {
      const draft = { ...style };
      if (valign === "middle") delete draft.valign;
      else draft.valign = valign;
      return draft;
    });
  const toggleWrap = () => {
    const current = activeSheet?.cells[activeCellRef]?.style;
    const next = !current?.wrap;
    applyStyleTransform((style) => {
      const draft = { ...style };
      if (next) draft.wrap = true;
      else delete draft.wrap;
      return draft;
    });
  };
  const captureFormatPainter = (locked: boolean) => {
    if (!activeSheet) return;
    if (formatPainter && (!locked || formatPainter.mode === "locked")) {
      setFormatPainter(null);
      return;
    }
    const rect = selectionRect(selectionRef.current);
    const sourceCells: Array<Array<Cell | undefined>> = [];
    for (let r = rect.startRow; r <= rect.endRow; r += 1) {
      const line: Array<Cell | undefined> = [];
      for (let c = rect.startCol; c <= rect.endCol; c += 1) {
        line.push(activeSheet.cells[cellKey(r, c)]);
      }
      sourceCells.push(line);
    }
    const styles = styleMatrixFromCells(sourceCells);
    setFormatPainter({ mode: locked ? "locked" : "single", styles });
    notify(locked ? "已锁定格式刷：连续框选目标区域套用格式（Esc 退出）" : "已复制格式：点击目标单元格或框选区域即可套用");
  };
  const applyFormatPainterToRect = useCallback(
    (target: ClientRange) => {
      const painter = formatPainterRef.current;
      if (!painter || !painter.styles.length || !painter.styles[0]?.length) return;
      if (!guardRangeEdit(target)) return;
      const srcH = painter.styles.length;
      const srcW = painter.styles[0].length;
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const patch: ComputedPatch = {};
        for (let r = target.startRow; r <= target.endRow; r += 1) {
          for (let c = target.startCol; c <= target.endCol; c += 1) {
            const ref = cellKey(r, c);
            const existing = sheet.cells[ref];
            const picked = painter.styles[(r - target.startRow) % srcH]?.[(c - target.startCol) % srcW];
            const nextStyle = cleanStyle(picked ? { ...picked } : {});
            if (!nextStyle) {
              if (existing?.input !== undefined || existing?.note) {
                const copy: Cell = { ...existing };
                delete copy.style;
                sheet.cells[ref] = copy;
              } else {
                delete sheet.cells[ref];
              }
            } else {
              sheet.cells[ref] = { ...(existing ?? {}), style: nextStyle };
            }
            const val = computed[sheet.id]?.[ref]?.value ?? existing?.input ?? null;
            setComputedCell(patch, sheet.id, ref, {
              value: typeof val === "number" || typeof val === "string" || typeof val === "boolean" ? val : null,
              display: formatDisplayValue(val, nextStyle?.numberFormat),
            });
          }
        }
        return patch;
      });
      if (painter.mode === "single") setFormatPainter(null);
    },
    [computed, guardRangeEdit, mutate],
  );
  const setNumberFormat = (format: string) =>
    applyStyleTransform(
      (style) => {
        const draft = { ...style };
        if (format && format !== "general") draft.numberFormat = format;
        else delete draft.numberFormat;
        return draft;
      },
      { affectsDisplay: true },
    );

  const setBorder = (action: BorderAction) => {
    const color = "rgba(122,130,140,0.85)";
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      const rect = selectionRect(selectionRef.current);
      for (let row = rect.startRow; row <= rect.endRow; row += 1) {
        for (let col = rect.startCol; col <= rect.endCol; col += 1) {
          const ref = cellKey(row, col);
          const existing = sheet.cells[ref];
          const draft: CellStyle = { ...(existing?.style ?? {}) };
          const isTop = row === rect.startRow;
          const isBottom = row === rect.endRow;
          const isLeft = col === rect.startCol;
          const isRight = col === rect.endCol;
          if (action === "none") {
            delete draft.borderTop;
            delete draft.borderBottom;
            delete draft.borderLeft;
            delete draft.borderRight;
          } else if (action === "all") {
            draft.borderTop = color;
            draft.borderBottom = color;
            draft.borderLeft = color;
            draft.borderRight = color;
          } else if (action === "outer") {
            if (isTop) draft.borderTop = color;
            if (isBottom) draft.borderBottom = color;
            if (isLeft) draft.borderLeft = color;
            if (isRight) draft.borderRight = color;
          } else {
            if (action === "top" && isTop) draft.borderTop = color;
            if (action === "bottom" && isBottom) draft.borderBottom = color;
            if (action === "left" && isLeft) draft.borderLeft = color;
            if (action === "right" && isRight) draft.borderRight = color;
          }
          const next = cleanStyle(draft);
          if (!next) {
            if (existing?.input !== undefined && existing.input !== null) sheet.cells[ref] = { input: existing.input };
            else delete sheet.cells[ref];
          } else {
            sheet.cells[ref] = { ...(existing ?? {}), style: next };
          }
        }
      }
    });
  };

  // -------------------------------------------------------------- 合并/冻结
  const isMergedSelection = useMemo(() => {
    if (!activeSheet) return false;
    return (activeSheet.merges ?? []).includes(formatRangeRange(selectionRect(selection)));
  }, [activeSheet, selection]);

  const toggleMerge = useCallback(() => {
    if (!activeSheet) return;
    if (!guardStructure("合并单元格")) return;
    const rect = selectionRect(selectionRef.current);
    if (rect.startRow === rect.endRow && rect.startCol === rect.endCol) {
      notify("请先选择至少两个单元格再合并", "error");
      return;
    }
    const text = formatRangeRange(rect);
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      const merges = [...(sheet.merges ?? [])];
      const existingIndex = merges.indexOf(text);
      if (existingIndex >= 0) {
        merges.splice(existingIndex, 1);
      } else {
        for (const merge of merges) {
          const parsed = parseRangeInput(merge);
          if (!parsed) continue;
          const overlaps = !(
            parsed.endRow < rect.startRow ||
            rect.endRow < parsed.startRow ||
            parsed.endCol < rect.startCol ||
            rect.endCol < parsed.startCol
          );
          if (overlaps) {
            notify("与已有合并区域重叠，请先取消合并", "error");
            return;
          }
        }
        for (let row = rect.startRow; row <= rect.endRow; row += 1) {
          for (let col = rect.startCol; col <= rect.endCol; col += 1) {
            if (row === rect.startRow && col === rect.startCol) continue;
            const ref = cellKey(row, col);
            const existing = sheet.cells[ref];
            if (!existing) continue;
            if (existing.style) sheet.cells[ref] = { style: existing.style };
            else delete sheet.cells[ref];
          }
        }
        merges.push(text);
      }
      sheet.merges = merges;
    });
  }, [activeSheet, mutate, notify, guardStructure]);

  const freezeCells = useCallback(
    (rows: number, cols: number) => {
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        if (rows > 0) sheet.frozenRows = clamp(rows, 1, Math.min(50, sheet.rowCount));
        else delete sheet.frozenRows;
        if (cols > 0) sheet.frozenCols = clamp(cols, 1, Math.min(50, sheet.colCount));
        else delete sheet.frozenCols;
      });
      notify(rows || cols ? `已冻结 ${rows} 行 / ${cols} 列` : "已取消冻结");
    },
    [mutate, notify],
  );

  // --------------------------------------------------- 服务端结构性操作
  const flushBeforeServerOp = useCallback(async (): Promise<boolean> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (changeSeqRef.current !== savedChangeSeqRef.current) await flushSave();
    return changeSeqRef.current === savedChangeSeqRef.current;
  }, [flushSave]);

  const runServerOp = useCallback(
    async (operation: (expected: number) => Promise<{ revision?: unknown } | void>, successMessage?: string) => {
      if (!itemRef.current || !activeSheet) return;
      setBusy(true);
      const snapshot = workbookRef.current;
      if (snapshot) pushUndo(snapshot);
      try {
        const flushed = await flushBeforeServerOp();
        if (!flushed) {
          notify("还有改动未保存成功，请稍后重试", "error");
          return;
        }
        // flush 之后才读取 revision，保证结构性操作带的 expectedRevision 是最新的。
        const result = await operation(serverRevisionRef.current);
        if (result && typeof result === "object") applyServerRevision(result.revision);
        const payload = await getSheetItem(itemRef.current.id);
        adoptPayload(payload);
        setSelection((current) => ({
          anchor: {
            row: clamp(current.anchor.row, 0, (activeSheet.rowCount ?? 200) - 1),
            col: clamp(current.anchor.col, 0, (activeSheet.colCount ?? 26) - 1),
          },
          focus: {
            row: clamp(current.focus.row, 0, (activeSheet.rowCount ?? 200) - 1),
            col: clamp(current.focus.col, 0, (activeSheet.colCount ?? 26) - 1),
          },
        }));
        if (successMessage) notify(successMessage);
      } catch (error) {
        if (isRevisionConflictError(error)) {
          await refreshAfterConflict();
          return;
        }
        notify(error instanceof Error ? error.message : "操作失败", "error");
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [activeSheet, adoptPayload, applyServerRevision, flushBeforeServerOp, notify, pushUndo, refreshAfterConflict],
  );

  const insertRows = (where: "above" | "below") => {
    if (!itemRef.current || !activeSheet) return;
    if (!guardStructure("插入行")) return;
    const rect = selectionRect(selectionRef.current);
    const count = rect.endRow - rect.startRow + 1;
    const at = where === "above" ? rect.startRow + 1 : rect.endRow + 2;
    void runServerOp(
      (expected) => mutateSheetRows(itemRef.current!.id, activeSheet.id, { op: "insert", at, count }, expected),
      `已插入 ${count} 行`,
    );
  };
  const deleteRows = () => {
    if (!itemRef.current || !activeSheet) return;
    if (!guardStructure("删除行")) return;
    const rect = selectionRect(selectionRef.current);
    const count = rect.endRow - rect.startRow + 1;
    void runServerOp(
      (expected) =>
        mutateSheetRows(itemRef.current!.id, activeSheet.id, { op: "delete", at: rect.startRow + 1, count }, expected),
      `已删除 ${count} 行`,
    );
  };
  const insertCols = (where: "left" | "right") => {
    if (!itemRef.current || !activeSheet) return;
    if (!guardStructure("插入列")) return;
    const rect = selectionRect(selectionRef.current);
    const count = rect.endCol - rect.startCol + 1;
    const at = where === "left" ? rect.startCol + 1 : rect.endCol + 2;
    void runServerOp(
      (expected) => mutateSheetCols(itemRef.current!.id, activeSheet.id, { op: "insert", at, count }, expected),
      `已插入 ${count} 列`,
    );
  };
  const deleteCols = () => {
    if (!itemRef.current || !activeSheet) return;
    if (!guardStructure("删除列")) return;
    const rect = selectionRect(selectionRef.current);
    const count = rect.endCol - rect.startCol + 1;
    void runServerOp(
      (expected) =>
        mutateSheetCols(itemRef.current!.id, activeSheet.id, { op: "delete", at: rect.startCol + 1, count }, expected),
      `已删除 ${count} 列`,
    );
  };
  const sortByActiveColumn = (ascending: boolean) => {
    if (!itemRef.current || !activeSheet) return;
    const rect = selectionRect(selectionRef.current);
    if (!guardRangeEdit(rect)) return;
    if (rect.endRow === rect.startRow) {
      notify("排序区域至少需要两行", "error");
      return;
    }
    const column = selectionRef.current.focus.col - rect.startCol + 1;
    const range = formatRangeRange(rect);
    void runServerOp(
      (expected) => sortSheetRange(itemRef.current!.id, activeSheet.id, { range, column, ascending }, expected),
      `已按第 ${column} 列${ascending ? "升序" : "降序"}排序`,
    );
  };

  /** 列头右键直接按指定列排序（单行或整列选中时自动取已用数据区域）。 */
  const sortSpecificColumn = (col: number, ascending: boolean) => {
    if (!itemRef.current || !activeSheet) return;
    const used = workbookUsedBounds(activeSheet);
    if (used.maxRow < 1) {
      notify("当前工作表可排序数据不足两行", "error");
      return;
    }
    const targetRect: ClientRange = {
      startRow: 0,
      endRow: Math.max(1, used.maxRow),
      startCol: 0,
      endCol: Math.max(col, used.maxCol),
    };
    if (!guardRangeEdit(targetRect)) return;
    const range = formatRangeRange(targetRect);
    const column = col - targetRect.startCol + 1;
    void runServerOp(
      (expected) => sortSheetRange(itemRef.current!.id, activeSheet.id, { range, column, ascending }, expected),
      `已按 ${colLabel(col)} 列${ascending ? "升序" : "降序"}排序`,
    );
  };

  const resizeColumn = (col: number, width: number) => {
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (sheet) sheet.colWidths = { ...(sheet.colWidths ?? {}), [String(col)]: width };
    });
  };
  const resizeRow = (row: number, height: number) => {
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (sheet) sheet.rowHeights = { ...(sheet.rowHeights ?? {}), [String(row)]: height };
    });
  };

  // ---------------------------------------------------------------- 标签页
  const switchSheet = (sheetId: string) => {
    activeSheetIdRef.current = sheetId;
    setActiveSheetId(sheetId);
    selectionRef.current = DEFAULT_SELECTION;
    setSelection(DEFAULT_SELECTION);
    setEditing(null);
    // 打印设置/预览针对具体工作表：切表时关闭面板，避免把旧表预览套到新表。
    setPrintOpen(false);
  };

  const addTab = () => {
    const current = workbookRef.current;
    if (!current) return;
    const base = `工作表${current.sheets.length + 1}`;
    let name = base;
    let suffix = 2;
    while (current.sheets.some((sheet) => sheet.name.toLowerCase() === name.toLowerCase())) {
      name = `${base} (${suffix})`;
      suffix += 1;
    }
    const newId = uid("sht");
    mutate((draftWorkbook) => {
      draftWorkbook.sheets.push({ id: newId, name, rowCount: 200, colCount: 26, cells: {}, merges: [], charts: [] });
    });
    switchSheet(newId);
    notify(`已新增工作表「${name}」`);
  };

  const beginRenameTab = (sheetId: string) => {
    const sheet = workbook?.sheets.find((entry) => entry.id === sheetId);
    if (!sheet) return;
    setRenamingTabId(sheetId);
    setTabDraft(sheet.name);
  };

  const commitRenameTab = (sheetId: string) => {
    const name = tabDraft.trim();
    setRenamingTabId(null);
    if (!name) return;
    const target = workbookRef.current?.sheets.find((entry) => entry.id === sheetId);
    if (target && protectionBlocksStructure(target)) {
      notify(activeProtection(target)?.message || `工作表已保护：不能重命名「${target.name}」`, "error");
      return;
    }
    mutate((draftWorkbook) => {
      const sheet = draftWorkbook.sheets.find((entry) => entry.id === sheetId);
      if (sheet) sheet.name = name.slice(0, 60);
    });
  };

  const deleteTab = (sheetId: string) => {
    if (!workbook || workbook.sheets.length <= 1) {
      notify("至少保留一个工作表", "error");
      return;
    }
    const target = workbook.sheets.find((sheet) => sheet.id === sheetId);
    if (target && protectionBlocksStructure(target)) {
      notify(activeProtection(target)?.message || `工作表已保护：不能删除「${target.name}」`, "error");
      return;
    }
    const remaining = workbook.sheets.filter((sheet) => sheet.id !== sheetId);
    mutate((draftWorkbook) => {
      draftWorkbook.sheets = draftWorkbook.sheets.filter((sheet) => sheet.id !== sheetId);
    });
    if (activeSheetId === sheetId) switchSheet(remaining[0].id);
    setTabMenu(null);
  };

  // ---------------------------------------------------------------- 图表
  const openAddChart = () => {
    if (!activeSheet) return;
    const rect = selectionRect(selectionRef.current);
    let range = formatRangeRange(rect);
    if (rect.startRow === rect.endRow && rect.startCol === rect.endCol) {
      const used = workbookUsedBounds(activeSheet);
      range = formatRangeRange({ startRow: 0, startCol: 0, endRow: used.maxRow, endCol: used.maxCol });
    }
    setChartDraft({
      mode: "add",
      sheetId: activeSheet.id,
      type: "column",
      range,
      title: "",
      legend: true,
      dataLabels: false,
      colors: "",
      xAxisTitle: "",
      yAxisTitle: "",
      stacked: false,
      showDataTable: false,
      trendlineType: "none",
      trendlinePeriod: "3",
      trendlineOrder: "2",
      trendlineColor: "",
      colorScale: "",
    });
    setPivotOpen(false);
  };

  const openEditChart = (sheetId: string, chartId: string) => {
    const sheet = workbook?.sheets.find((entry) => entry.id === sheetId);
    const chart = sheet?.charts?.find((entry) => entry.id === chartId);
    if (!sheet || !chart) return;
    setChartDraft({
      mode: "edit",
      sheetId,
      chartId,
      type: chart.type,
      range: chart.range,
      title: chart.title ?? "",
      legend: chart.legend !== false,
      dataLabels: chart.dataLabels === true,
      colors: (chart.colors ?? []).join(","),
      xAxisTitle: chart.xAxisTitle ?? "",
      yAxisTitle: chart.yAxisTitle ?? "",
      stacked: chart.stacked === true,
      showDataTable: chart.showDataTable === true,
      trendlineType: chart.trendline?.type ?? "none",
      trendlinePeriod: String(chart.trendline?.period ?? 3),
      trendlineOrder: String(chart.trendline?.order ?? 2),
      trendlineColor: chart.trendline?.color ?? "",
      colorScale: (chart.colorScale ?? []).join(","),
    });
    setPivotOpen(false);
  };

  /** Batch 7/14：把趋势线草稿归一成 ChartDef.trendline（none → undefined）。 */
  const chartTrendlineOf = (draft: ChartDraft): ChartTrendline | undefined => {
    if (draft.trendlineType === "none") return undefined;
    const color = draft.trendlineColor.trim();
    if (draft.trendlineType === "linear") return { type: "linear", ...(color ? { color } : {}) };
    if (draft.trendlineType === "movingAverage") {
      const period = Math.max(2, Math.min(20, Math.trunc(Number(draft.trendlinePeriod)) || 3));
      return { type: "movingAverage", period, ...(color ? { color } : {}) };
    }
    if (draft.trendlineType === "polynomial") {
      const order = Math.max(2, Math.min(3, Math.trunc(Number(draft.trendlineOrder)) || 2));
      return { type: "polynomial", order, ...(color ? { color } : {}) };
    }
    return { type: draft.trendlineType, ...(color ? { color } : {}) };
  };

  /** 图表草稿 → ChartDef 配置字段（新增/编辑共用）。 */
  const chartFieldsOf = (draft: ChartDraft): Partial<ChartDef> => {
    const colors = draft.colors
      .split(",")
      .map((color) => color.trim())
      .filter(Boolean)
      .slice(0, 10);
    // Batch 9：热力图色阶（2-3 个颜色，留空用默认色阶）。
    const colorScale = draft.colorScale
      .split(/[,，\s]+/)
      .map((color) => color.trim())
      .filter(Boolean)
      .slice(0, 3);
    const trendline = chartTrendlineOf(draft);
    return {
      type: draft.type,
      range: draft.range,
      ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
      ...(draft.legend ? {} : { legend: false }),
      ...(draft.dataLabels ? { dataLabels: true } : {}),
      ...(colors.length ? { colors } : {}),
      ...(colorScale.length >= 2 ? { colorScale } : {}),
      ...(draft.xAxisTitle.trim() ? { xAxisTitle: draft.xAxisTitle.trim() } : {}),
      ...(draft.yAxisTitle.trim() ? { yAxisTitle: draft.yAxisTitle.trim() } : {}),
      ...(draft.stacked ? { stacked: true } : {}),
      ...(draft.showDataTable ? { showDataTable: true } : {}),
      ...(trendline ? { trendline } : {}),
    };
  };

  const submitChart = () => {
    if (!chartDraft) return;
    if (!parseRangeInput(chartDraft.range, activeSheet, sheetNames)) {
      notify("图表数据区域无效，例如 A1:C10", "error");
      return;
    }
    mutate((draftWorkbook) => {
      const sheet = draftWorkbook.sheets.find((entry) => entry.id === chartDraft.sheetId) ?? draftWorkbook.sheets[0];
      if (!sheet) return;
      const charts = [...(sheet.charts ?? [])];
      const fields = chartFieldsOf(chartDraft);
      if (chartDraft.mode === "edit" && chartDraft.chartId) {
        const index = charts.findIndex((chart) => chart.id === chartDraft.chartId);
        if (index >= 0) {
          const next: ChartDef = { ...charts[index], ...fields };
          if (!chartDraft.title.trim()) delete next.title;
          if (!chartDraft.colors.trim()) delete next.colors;
          if (!chartDraft.xAxisTitle.trim()) delete next.xAxisTitle;
          if (!chartDraft.yAxisTitle.trim()) delete next.yAxisTitle;
          // Batch 7：取消勾选 / 选「无」时清掉旧字段（fields 里省略字段不会覆盖旧值）。
          if (!chartDraft.showDataTable) delete next.showDataTable;
          if (!chartTrendlineOf(chartDraft)) delete next.trendline;
          // Batch 9：清空色阶输入 → 删除旧 colorScale。
          if (!chartDraft.colorScale.trim()) delete next.colorScale;
          charts[index] = next;
        }
      } else {
        charts.push({
          id: uid("chart"),
          ...fields,
          x: 40,
          y: 40,
          w: 480,
          h: 280,
        } as ChartDef);
      }
      sheet.charts = charts;
    });
    notify(chartDraft.mode === "edit" ? "图表已更新" : "已插入图表");
    setChartDraft(null);
  };

  const deleteChart = () => {
    if (!chartDraft?.chartId) return;
    mutate((draftWorkbook) => {
      const sheet = draftWorkbook.sheets.find((entry) => entry.id === chartDraft.sheetId);
      if (sheet?.charts) sheet.charts = sheet.charts.filter((chart) => chart.id !== chartDraft.chartId);
    });
    notify("图表已删除");
    setChartDraft(null);
  };

  // ------------------------------------ 图片 / 保护 / 数据工具（Batch 2）
  const closeOtherPanels = () => {
    setFindOpen(false);
    setFilterOpen(false);
    setCfOpen(false);
    setValidationOpen(false);
    setChartDraft(null);
    setPivotOpen(false);
    setHistoryOpen(false);
    setAuditOpen(false);
    setCommentsOpen(false);
    setCommentDraft(null);
    setAiOpen(false);
    setFilterMenu(null);
    setPrintOpen(false);
  };

  // ------------------------------------------------ 打印设置 / 预览（Batch 16）
  /**
   * 打开打印面板：捕获当前工作表的打印设置草稿，并拉取服务端分页预览
   * （分页以服务端 `buildPrintPages` 为准，前端只负责渲染缩略图）。
   */
  const openPrintPanel = () => {
    if (!activeSheet) return;
    const sheetId = activeSheet.id;
    closeOtherPanels();
    setPrintDraft(resolvePrintSetup(activeSheet.printSetup));
    setPrintPreviewError(undefined);
    setPrintPage(0);
    setPrintOpen(true);
    void loadPrintPreview(sheetId);
  };

  /** 拉取指定工作表的分页预览（只读；失败只影响预览区，不阻塞打印）。 */
  const loadPrintPreview = useCallback(async (sheetId: string): Promise<PrintPreviewPayload | null> => {
    const currentItem = itemRef.current;
    if (!currentItem) return null;
    setPrintPreviewBusy(true);
    setPrintPreviewError(undefined);
    try {
      const payload = await getSheetPrintPreview(currentItem.id, sheetId);
      if (!mountedRef.current) return null;
      setPrintPreview(payload);
      setPrintPage(0);
      return payload;
    } catch (error) {
      if (mountedRef.current) {
        setPrintPreviewError(error instanceof Error ? error.message : "分页预览加载失败");
      }
      return null;
    } finally {
      if (mountedRef.current) setPrintPreviewBusy(false);
    }
  }, []);

  /**
   * 保存打印设置：PATCH `/tabs/:sheetId {printSetup}`（写工作簿 revision + expectedRevision）。
   * 打印设置是视图级设置：与筛选/隐藏行列一样不受结构保护拦截，但仍遵守乐观并发。
   */
  const savePrintSetup = useCallback(
    async (setup: PrintSetup | null): Promise<boolean> => {
      const currentItem = itemRef.current;
      if (!currentItem || !activeSheet) return false;
      const sheetId = activeSheet.id;
      try {
        const flushed = await flushBeforeServerOp();
        if (!flushed) {
          notify("还有改动未保存成功，请稍后重试", "error");
          return false;
        }
        const result = await patchSheetTab(currentItem.id, sheetId, { printSetup: setup }, serverRevisionRef.current);
        applyServerRevision(result.revision);
        // sheetSummary 不返回 printSetup，本地同步一次让打印区立即使用新设置（下次保存会带上）。
        const current = workbookRef.current;
        if (current) {
          const sheets = current.sheets.map((sheet) => {
            if (sheet.id !== sheetId) return sheet;
            const next = { ...sheet };
            if (setup) next.printSetup = setup;
            else delete next.printSetup;
            return next;
          });
          const nextWorkbook = { ...current, sheets };
          workbookRef.current = nextWorkbook;
          if (mountedRef.current) setWorkbook(nextWorkbook);
        }
        return true;
      } catch (error) {
        if (isRevisionConflictError(error)) {
          await refreshAfterConflict();
          notify(REVISION_CONFLICT_NOTICE, "error");
          return false;
        }
        notify(error instanceof Error ? error.message : "打印设置保存失败", "error");
        return false;
      }
    },
    [activeSheet, applyServerRevision, flushBeforeServerOp, notify, refreshAfterConflict],
  );

  /** 打印预览：先保存草稿设置（保证预览与打印一致），再重新拉分页预览。 */
  const previewPrint = useCallback(async () => {
    if (!activeSheet || printPreviewBusy) return;
    const saved = await savePrintSetup(compactPrintSetup(printDraft));
    if (!saved) return;
    await loadPrintPreview(activeSheet.id);
    notify("已保存打印设置并生成分页预览");
  }, [activeSheet, loadPrintPreview, notify, printDraft, printPreviewBusy, savePrintSetup]);

  /** 打印：保存设置 → 等打印区按新设置渲染一帧 → 调浏览器打印（可另存为 PDF）。 */
  const printSheet = useCallback(async () => {
    if (!activeSheet || printBusy) return;
    setPrintBusy(true);
    try {
      const saved = await savePrintSetup(compactPrintSetup(printDraft));
      if (!saved) return;
      // 预览失败也继续打印：打印区会退化为「整张已用区域」单页，不阻塞用户。
      const payload = await loadPrintPreview(activeSheet.id);
      if (!payload) notify("分页预览加载失败，将按当前工作表的已用区域打印", "error");
      // 等 React 把新的打印区/主题/@page CSS 提交到 DOM 后再调起打印对话框。
      await new Promise<void>((resolve) => {
        if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
          resolve();
          return;
        }
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
      });
      if (typeof window !== "undefined" && typeof window.print === "function") window.print();
    } finally {
      if (mountedRef.current) setPrintBusy(false);
    }
  }, [activeSheet, loadPrintPreview, notify, printBusy, printDraft, savePrintSetup]);

  const resetPrintSetup = useCallback(() => {
    setPrintDraft(PRINT_DEFAULT_SETUP);
    setPrintPreviewError(undefined);
  }, []);

  const useSelectionPrintArea = useCallback(() => {
    if (!activeSheet) return;
    setPrintDraft((current) => ({ ...current, area: printAreaFromSelection(selectionRef.current) }));
  }, [activeSheet]);

  // 切换工作表 / 打开工作簿后静默预热分页预览（Ctrl+P 直接打印时打印区也能按设置分页）。
  useEffect(() => {
    if (!item?.id || !activeSheetId) return;
    void loadPrintPreview(activeSheetId);
  }, [item?.id, activeSheetId, loadPrintPreview]);

  // -------------------------------------------------- AI 助手（Batch 7）
  /** 打开 AI 面板：捕获当前选区与当前单元格的公式（解释公式用）。 */
  const openAiPanel = () => {
    if (!activeSheet) return;
    const rect = selectionRect(selectionRef.current);
    const focus = selectionRef.current.focus;
    const current = workbookRef.current
      ? workbookRef.current.sheets.find((sheet) => sheet.id === activeSheetIdRef.current) ?? workbookRef.current.sheets[0]
      : activeSheet;
    const input = current?.cells[cellKey(focus.row, focus.col)]?.input;
    closeOtherPanels();
    setAiRange(formatRangeRange(rect));
    setAiFormula(typeof input === "string" && input.startsWith("=") ? input : "");
    setAiInstruction("");
    setAiError(null);
    setAiResult(null);
    setCleanReport(null);
    setChartSuggestion(null);
    setChartNote(null);
    setFormatSuggestions(null);
    setFormatSuggestionFromAi(false);
    setFormatSuggestionNote(null);
    setAiOpen(true);
  };

  /** 执行一次 AI 动作：先保存未落盘的改动，再请求 /sheets/:id/ai（只读，不推进 revision）。 */
  const runAi = useCallback(
    async (action: SheetAiAction) => {
      if (aiLoading) return;
      const sheetId = activeSheet?.id;
      if (!sheetId) return;
      if (action === "explainFormula" && !aiFormula.trim()) {
        setAiError("当前单元格没有公式：请先选中一个含公式的单元格，或在「公式」框里粘贴要解释的公式。");
        return;
      }
      const request = buildSheetAiRequest({
        action,
        sheetId,
        range: aiRange,
        formula: action === "explainFormula" ? aiFormula : undefined,
        instruction: aiInstruction,
      });
      if (!request) {
        setAiError("未知的 AI 动作");
        return;
      }
      setAiLoading(true);
      setAiError(null);
      setAiResult(null);
      try {
        // 先落盘当前编辑，保证服务端分析的是最新数据（AI 本身不写库）。
        await flushSave();
        const response = await runSheetAi(id, request);
        if (!mountedRef.current) return;
        setAiResult({
          action: response.action,
          text: response.text,
          model: response.model,
          sheetName: response.sheetName,
          range: response.range,
          truncated: response.truncated === true,
        });
      } catch (error) {
        if (!mountedRef.current) return;
        const message = error instanceof Error ? error.message : "AI 生成失败";
        setAiError(message);
        notify(message, "error");
      } finally {
        if (mountedRef.current) setAiLoading(false);
      }
    },
    [activeSheet?.id, aiFormula, aiInstruction, aiLoading, aiRange, flushSave, id, notify],
  );

  const copyAiResult = useCallback(async () => {
    if (!aiResult) return;
    try {
      await navigator.clipboard.writeText(aiResult.text);
      notify("已复制 AI 结果");
    } catch {
      notify("复制失败，请手动选择结果文本复制", "error");
    }
  }, [aiResult, notify]);

  /** 把「生成公式」结果里识别到的公式插入当前选区左上角单元格。 */
  const insertAiFormula = useCallback(() => {
    const result = aiResult;
    if (!result) return;
    const formula = extractSuggestedFormula(result.text);
    if (!formula) {
      notify("没有从 AI 结果中识别到可插入的公式（需以 = 开头）", "error");
      return;
    }
    const rect = selectionRect(selectionRef.current);
    const row = rect.startRow;
    const col = rect.startCol;
    if (!guardRangeEdit({ startRow: row, endRow: row, startCol: col, endCol: col })) return;
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      const ref = cellKey(row, col);
      const existing = sheet.cells[ref];
      sheet.cells[ref] = { ...(existing ?? {}), input: formula };
    });
    // 公式需要服务端求值：立即保存一次，让结果尽快显示。
    void flushSave();
    notify(`已把公式插入到 ${activeSheet?.name ?? ""}!${cellKey(row, col)}`);
    setAiOpen(false);
  }, [activeSheet?.name, aiResult, flushSave, guardRangeEdit, mutate, notify]);

  /** 单格选区时把 AI 区域扩成当前工作表已用区域（图表推荐/清洗的默认范围更合理）。 */
  const resolveAiRange = useCallback((): string => {
    if (!activeSheet) return aiRange.trim();
    const rect = selectionRect(selectionRef.current);
    const fromSelection = formatRangeRange(rect);
    const trimmed = aiRange.trim();
    if (!trimmed) return fromSelection;
    if (trimmed === fromSelection) {
      const parsed = parseRangeInput(trimmed, activeSheet, sheetNames);
      if (parsed && parsed.startRow === parsed.endRow && parsed.startCol === parsed.endCol) {
        const used = workbookUsedBounds(activeSheet);
        return formatRangeRange({ startRow: 0, startCol: 0, endRow: used.maxRow, endCol: used.maxCol });
      }
    }
    return trimmed;
  }, [activeSheet, aiRange, sheetNames]);

  // ------------------------------------------- AI 执行动作（Batch 10）
  /** 「执行清洗」：调用确定性清洗端点（写操作，带 expectedRevision），成功后展示报告。 */
  const executeClean = useCallback(async () => {
    if (cleanBusy || !itemRef.current || !activeSheet) return;
    const id = itemRef.current.id;
    const sheetId = activeSheet.id;
    const range = resolveAiRange();
    if (!parseRangeInput(range, activeSheet, sheetNames)) {
      setAiError("清洗区域无效，例如 A1:D20");
      return;
    }
    setCleanBusy(true);
    setAiError(null);
    setCleanReport(null);
    try {
      // 先落盘当前编辑，保证服务端清洗的是最新数据。
      await flushSave();
      const result = await cleanSheetRange(
        id,
        { sheetId, range, percent: cleanPercent },
        serverRevisionRef.current,
      );
      if (!mountedRef.current) return;
      applyServerRevision(result.revision);
      const payload = await getSheetItem(id);
      adoptPayload(payload);
      setCleanReport(result);
      if (result.cellsChanged) {
        notify(`已清洗 ${result.cellsChanged} 个单元格`);
      } else {
        notify("没有需要清洗的内容");
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        setAiError(REVISION_CONFLICT_NOTICE);
        return;
      }
      const message = error instanceof Error ? error.message : "清洗失败";
      setAiError(message);
      notify(message, "error");
    } finally {
      if (mountedRef.current) setCleanBusy(false);
    }
  }, [
    activeSheet,
    adoptPayload,
    applyServerRevision,
    cleanBusy,
    cleanPercent,
    flushSave,
    notify,
    refreshAfterConflict,
    resolveAiRange,
    sheetNames,
  ]);

  /** 「撤销清洗」：把预览里的 before 值写回本地并发起自动保存（变更 >200 条时提示用版本恢复）。 */
  const undoClean = useCallback(() => {
    const report = cleanReport;
    if (!report || !report.preview.length) return;
    if (report.previewTruncated > 0) {
      notify("清洗变更过多（超过 200 条），请用「版本」面板恢复应用前的快照", "error");
      return;
    }
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      for (const change of report.preview) {
        const existing = sheet.cells[change.ref];
        if (change.before === null || change.before === "") {
          if (!existing) continue;
          const next: Cell = { ...existing };
          delete next.input;
          if (next.style) sheet.cells[change.ref] = next;
          else delete sheet.cells[change.ref];
        } else {
          sheet.cells[change.ref] = { ...(existing ?? {}), input: change.before };
        }
      }
    });
    void flushSave();
    setCleanReport(null);
    notify("已撤销清洗，恢复应用前的值");
  }, [cleanReport, flushSave, mutate, notify]);

  /** 「生成图表」：AI 推荐（无模型/失败自动回退确定性规则）→ 调用既有图表创建端点。 */
  const generateChartFromSelection = useCallback(async () => {
    if (chartBusy || !itemRef.current || !activeSheet) return;
    const id = itemRef.current.id;
    const sheetId = activeSheet.id;
    const range = resolveAiRange();
    setChartBusy(true);
    setAiError(null);
    setChartSuggestion(null);
    setChartNote(null);
    try {
      await flushSave();
      const response = await runSheetAi(id, { action: SUGGEST_CHART_ACTION, sheetId, range });
      if (!mountedRef.current) return;
      const chart = response.chart;
      if (!chart) {
        setAiError(response.text || "AI 没有返回可用的图表推荐");
        return;
      }
      const created = await createSheetChart(
        id,
        buildSheetChartInput(chart, sheetId, {
          x: 40,
          y: 40,
          w: 480,
          h: 280,
        }),
        serverRevisionRef.current,
      );
      if (!mountedRef.current) return;
      applyServerRevision(created.revision);
      const payload = await getSheetItem(id);
      adoptPayload(payload);
      setChartSuggestion(chart);
      setChartNote(response.note ?? null);
      const label = SUGGESTED_CHART_TYPE_LABELS[chart.type] ?? chart.type;
      notify(`已生成${label}《${chart.title}》（${response.fromAi ? "AI 推荐" : "规则推荐"}）`);
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        setAiError(REVISION_CONFLICT_NOTICE);
        return;
      }
      const message = error instanceof Error ? error.message : "生成图表失败";
      setAiError(message);
      notify(message, "error");
    } finally {
      if (mountedRef.current) setChartBusy(false);
    }
  }, [
    activeSheet,
    adoptPayload,
    applyServerRevision,
    chartBusy,
    flushSave,
    notify,
    refreshAfterConflict,
    resolveAiRange,
  ]);

  // --------------------------------- AI 条件格式建议与应用（Batch 12）
  /** 「条件格式建议」：AI/确定性规则建议 → 预览列表（只读，不写工作簿）。 */
  const suggestConditionalFormatRules = useCallback(async () => {
    if (formatSuggestBusy || !itemRef.current || !activeSheet) return;
    const id = itemRef.current.id;
    const sheetId = activeSheet.id;
    const range = resolveAiRange();
    if (!parseRangeInput(range, activeSheet, sheetNames)) {
      setAiError("条件格式建议区域无效，例如 A1:D20");
      return;
    }
    setFormatSuggestBusy(true);
    setAiError(null);
    setFormatSuggestions(null);
    setFormatSuggestionNote(null);
    try {
      await flushSave();
      const response = await runSheetAi(id, { action: SUGGEST_CONDITIONAL_FORMAT_ACTION, sheetId, range });
      if (!mountedRef.current) return;
      const rules = response.rules ?? [];
      if (!rules.length) {
        setAiError(response.text || "AI 没有返回可用的条件格式建议");
        return;
      }
      setFormatSuggestions(rules);
      setFormatSuggestionFromAi(response.fromAi === true);
      setFormatSuggestionNote(response.note ?? null);
      notify(`已生成 ${rules.length} 条条件格式建议`);
    } catch (error) {
      if (!mountedRef.current) return;
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        setAiError(REVISION_CONFLICT_NOTICE);
        return;
      }
      const message = error instanceof Error ? error.message : "生成条件格式建议失败";
      setAiError(message);
      notify(message, "error");
    } finally {
      if (mountedRef.current) setFormatSuggestBusy(false);
    }
  }, [
    activeSheet,
    flushSave,
    formatSuggestBusy,
    notify,
    refreshAfterConflict,
    resolveAiRange,
    sheetNames,
  ]);

  /** 应用建议（全部或逐条）：一次批量写入、一次 revision+1；成功后刷新条件格式面板。 */
  const applyFormatSuggestions = useCallback(
    async (rules: SuggestedConditionalFormatRule[]) => {
      if (formatApplyBusy || !itemRef.current || !activeSheet || !rules.length) return;
      const id = itemRef.current.id;
      const sheetId = activeSheet.id;
      const request = buildConditionalFormatApplyRequest(rules);
      if (!request.rules.length) {
        setAiError("没有可应用的条件格式规则（区域或规则不合法）");
        return;
      }
      setFormatApplyBusy(true);
      setAiError(null);
      try {
        await flushSave();
        const result = await applyConditionalFormats(id, sheetId, request.rules, serverRevisionRef.current);
        if (!mountedRef.current) return;
        applyServerRevision(result.revision);
        const payload = await getSheetItem(id);
        adoptPayload(payload);
        setFormatSuggestions(null);
        setAiOpen(false);
        // 刷新条件格式面板：填充草稿并打开面板，展示刚应用（以及已有）的规则。
        setCfDraft(emptyConditionalFormatDraft(formatRangeRange(selectionRect(selectionRef.current))));
        setCfOpen(true);
        notify(
          `已应用 ${result.applied.length} 条条件格式${result.skipped ? `（跳过 ${result.skipped} 条非法建议）` : ""}`,
        );
      } catch (error) {
        if (!mountedRef.current) return;
        if (isRevisionConflictError(error)) {
          await refreshAfterConflict();
          setAiError(REVISION_CONFLICT_NOTICE);
          return;
        }
        const message = error instanceof Error ? error.message : "应用条件格式建议失败";
        setAiError(message);
        notify(message, "error");
      } finally {
        if (mountedRef.current) setFormatApplyBusy(false);
      }
    },
    [
      activeSheet,
      adoptPayload,
      applyServerRevision,
      flushSave,
      formatApplyBusy,
      notify,
      refreshAfterConflict,
    ],
  );

  // ------------------------------------------------ 评论线程操作（Batch 6）
  /** 打开新建评论弹层：默认使用当前选区，右键时可指定单个单元格。 */
  const openCommentDialog = (target?: ClientRange) => {
    if (!itemRef.current) return;
    const rect = target ?? selectionRect(selectionRef.current);
    closeOtherPanels();
    setCommentDraft({
      ref: formatRangeRange(rect),
      row: rect.startRow,
      col: rect.startCol,
      endRow: rect.endRow,
      endCol: rect.endCol,
      body: "",
      attachments: [],
    });
  };

  /** 右键「评论…」：右键单元格在当前选区内时按选区评论，否则按单格评论。 */
  const openCommentDialogAt = (row: number, col: number) => {
    const rect = selectionRect(selectionRef.current);
    const inside =
      row >= rect.startRow && row <= rect.endRow && col >= rect.startCol && col <= rect.endCol;
    openCommentDialog(
      inside ? rect : { startRow: row, endRow: row, startCol: col, endCol: col },
    );
  };

  const openCommentsPanel = () => {
    closeOtherPanels();
    setCommentsOpen(true);
    void refreshComments();
  };

  /** 提交新建评论：成功后刷新列表、打开面板并高亮新线程。 */
  const submitComment = async (): Promise<void> => {
    const currentItem = itemRef.current;
    const draft = commentDraft;
    if (!currentItem || !draft) return;
    const body = draft.body.trim();
    if (!body) {
      setCommentDraft({ ...draft, error: "评论内容不能为空" });
      return;
    }
    setCommentBusy(true);
    try {
      const result = await runRevisionWrite((expected) =>
        addSheetComment(
          currentItem.id,
          {
            sheetId: activeSheetIdRef.current,
            ref: draft.ref,
            body,
            ...(draft.attachments.length ? { attachments: draft.attachments } : {}),
          },
          expected,
        ),
      );
      if (!result.ok) return;
      setCommentDraft(null);
      setCommentsOpen(true);
      await refreshComments();
      flashComment(result.result.thread.ref);
      const attachmentCount = result.result.comment.attachments?.length ?? 0;
      notify(
        `已添加 ${result.result.thread.ref} 的评论（${result.result.total} 条${attachmentCount ? `，图片 ${attachmentCount} 张` : ""}，revision=${result.result.revision}）`,
      );
    } catch (error) {
      if (mountedRef.current) {
        setCommentDraft((current) =>
          current ? { ...current, error: error instanceof Error ? error.message : "发布评论失败" } : current,
        );
        notify(error instanceof Error ? error.message : "发布评论失败", "error");
      }
    } finally {
      if (mountedRef.current) setCommentBusy(false);
    }
  };

  /** 回复根评论（可带图片附件）；返回 false 表示失败（面板保留输入）。 */
  const replyToComment = async (
    parentId: string,
    body: string,
    attachments?: SheetCommentAttachment[],
  ): Promise<boolean> => {
    const currentItem = itemRef.current;
    if (!currentItem) return false;
    const text = body.trim();
    if (!text) return false;
    try {
      const result = await runRevisionWrite((expected) =>
        addSheetComment(
          currentItem.id,
          { parentId, body: text, ...(attachments?.length ? { attachments } : {}) },
          expected,
        ),
      );
      if (!result.ok) return false;
      await refreshComments();
      notify("已回复评论", "ok");
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : "回复评论失败", "error");
      return false;
    }
  };

  /** 解决 / 重新打开线程（只允许根评论，服务端同样校验）。 */
  const setCommentResolved = async (commentId: string, resolved: boolean): Promise<void> => {
    const currentItem = itemRef.current;
    if (!currentItem) return;
    try {
      const result = await runRevisionWrite((expected) =>
        updateSheetComment(currentItem.id, commentId, { resolved }, expected),
      );
      if (!result.ok) return;
      await refreshComments();
      notify(resolved ? "评论已标记为已解决" : "评论已重新打开");
    } catch (error) {
      notify(error instanceof Error ? error.message : "更新评论状态失败", "error");
    }
  };

  /** 删除评论线程（根评论级联删除回复；面板内可再次创建）。 */
  const removeCommentThread = async (commentId: string): Promise<void> => {
    const currentItem = itemRef.current;
    if (!currentItem) return;
    try {
      const result = await runRevisionWrite((expected) =>
        deleteSheetComment(currentItem.id, commentId, expected),
      );
      if (!result.ok) return;
      await refreshComments();
      notify(
        result.result.deletedReplies
          ? `已删除评论及 ${result.result.deletedReplies} 条回复`
          : "已删除评论",
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "删除评论失败", "error");
    }
  };

  /** 点击评论线程：切到对应工作表、选中其单元格/区域并闪烁高亮。 */
  const locateComment = (thread: SheetCommentThread): void => {
    const sheet = workbookRef.current?.sheets.find((entry) => entry.id === thread.tabId);
    if (!sheet) return;
    if (sheet.id !== activeSheetIdRef.current) switchSheet(sheet.id);
    const rect = commentRect(thread.ref);
    if (!rect) return;
    const next: Selection = {
      anchor: { row: rect.startRow, col: rect.startCol },
      focus: { row: rect.endRow, col: rect.endCol },
    };
    selectionRef.current = next;
    setSelection(next);
    flashComment(thread.ref);
    notify(`已定位到 ${sheet.name}!${thread.ref}`);
  };

  const openImageDialog = () => {
    if (!activeSheet) return;
    closeOtherPanels();
    const focus = selectionRef.current.focus;
    setImageDraft({
      mode: "cell",
      ref: cellKey(focus.row, focus.col),
      url: "",
      width: "",
      height: "",
      cover: "contain",
      x: "40",
      y: "40",
      w: "320",
      h: "200",
      uploading: false,
    });
  };

  /** 本地文件 → data URL → 复用 /api/office/uploads 落盘得到可导出 XLSX 的 URL。 */
  const uploadImageFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      setImageDraft((current) => (current ? { ...current, uploading: true, url: dataUrl } : current));
      void uploadSheetImage(file.name.slice(0, 80), dataUrl)
        .then((uploaded) => {
          setImageDraft((current) => (current ? { ...current, url: uploaded.url, uploading: false } : current));
          notify("图片已上传");
        })
        .catch((error: unknown) => {
          setImageDraft((current) => (current ? { ...current, uploading: false } : current));
          notify(error instanceof Error ? error.message : "图片上传失败", "error");
        });
    };
    reader.readAsDataURL(file);
  };

  const submitImage = () => {
    if (!imageDraft || !itemRef.current || !activeSheet) return;
    const draft = imageDraft;
    const url = draft.url.trim();
    if (!url) {
      notify("请填写图片 URL 或选择本地图片", "error");
      return;
    }
    const sheetId = activeSheet.id;
    const width = Number(draft.width);
    const height = Number(draft.height);
    setImageDraft(null);
    if (draft.mode === "cell") {
      void runServerOp(
        (expected) =>
          setCellImage(
            itemRef.current!.id,
            sheetId,
            {
              ref: draft.ref.trim(),
              url,
              ...(Number.isFinite(width) && width > 0 ? { width } : {}),
              ...(Number.isFinite(height) && height > 0 ? { height } : {}),
              mode: draft.cover,
            },
            expected,
          ),
        "已插入单元格图片",
      );
      return;
    }
    const x = Number(draft.x);
    const y = Number(draft.y);
    const w = Number(draft.w);
    const h = Number(draft.h);
    void runServerOp(
      (expected) =>
        setFloatingImage(
          itemRef.current!.id,
          sheetId,
          {
            url,
            ...(Number.isFinite(x) ? { x } : {}),
            ...(Number.isFinite(y) ? { y } : {}),
            ...(Number.isFinite(w) ? { w } : {}),
            ...(Number.isFinite(h) ? { h } : {}),
          },
          expected,
        ),
      "已插入浮动图片",
    );
  };

  const removeCellImage = useCallback(
    (image: CellImage) => {
      if (!itemRef.current || !activeSheet) return;
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => deleteCellImage(itemRef.current!.id, sheetId, image.id, expected),
        `已删除 ${image.ref} 的图片`,
      );
    },
    [activeSheet],
  );

  const removeFloatingImage = useCallback(
    (imageId: string) => {
      if (!itemRef.current || !activeSheet) return;
      const sheetId = activeSheet.id;
      void runServerOp(
        (expected) => deleteFloatingImage(itemRef.current!.id, sheetId, imageId, expected),
        "已删除浮动图片",
      );
    },
    [activeSheet],
  );

  const moveFloatingImage = (imageId: string, x: number, y: number) => {
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet?.floatingImages) return;
      sheet.floatingImages = sheet.floatingImages.map((image) =>
        image.id === imageId ? { ...image, x: Math.max(0, x), y: Math.max(0, y) } : image,
      );
    });
  };

  const resizeFloatingImage = (imageId: string, w: number, h: number) => {
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet?.floatingImages) return;
      sheet.floatingImages = sheet.floatingImages.map((image) =>
        image.id === imageId ? { ...image, w: Math.max(24, w), h: Math.max(24, h) } : image,
      );
    });
  };

  // ---------------------------------------------------------- 数据工具
  const openSplitDialog = () => {
    if (!activeSheet) return;
    closeOtherPanels();
    const rect = selectionRect(selectionRef.current);
    const range = `${cellKey(rect.startRow, rect.startCol)}:${cellKey(rect.endRow, rect.startCol)}`;
    setSplitDraft({ range, delimiter: "comma", custom: "", target: "", trim: true });
  };

  const openDedupeDialog = () => {
    if (!activeSheet) return;
    closeOtherPanels();
    const rect = selectionRect(selectionRef.current);
    const used = workbookUsedBounds(activeSheet);
    const range =
      rect.startRow === rect.endRow && rect.startCol === rect.endCol
        ? formatRangeRange({ startRow: 0, startCol: 0, endRow: used.maxRow, endCol: used.maxCol })
        : formatRangeRange(rect);
    setDedupeDraft({ range, columns: "", header: true });
  };

  const splitDelimiter = (draft: SplitDraft): string => {
    if (draft.delimiter === "comma") return ",";
    if (draft.delimiter === "tab") return "\t";
    if (draft.delimiter === "semicolon") return ";";
    if (draft.delimiter === "pipe") return "|";
    return draft.custom;
  };

  /** 分列预览：读取源列当前显示值并按分隔符拆分。 */
  const splitPreview = useMemo(() => {
    if (!splitDraft || !activeSheet) return [] as string[][];
    const range = parseRangeInput(splitDraft.range, activeSheet, sheetNames);
    if (!range || range.startCol !== range.endCol) return [] as string[][];
    const delimiter = splitDelimiter(splitDraft);
    if (!delimiter) return [] as string[][];
    const values: string[] = [];
    for (let row = range.startRow; row <= range.endRow && values.length < 200; row += 1) {
      const computedCell = activeComputed[cellKey(row, range.startCol)];
      values.push(computedCell?.display ?? rawInputOf(activeSheet.cells[cellKey(row, range.startCol)]));
    }
    return splitPreviewLines(values, delimiter, splitDraft.trim);
  }, [splitDraft, activeSheet, sheetNames, activeComputed]);

  const dedupePreview = useMemo(() => {
    if (!dedupeDraft || !activeSheet) return { rows: [] as string[][], removed: 0, total: 0 };
    const range = parseRangeInput(dedupeDraft.range, activeSheet, sheetNames);
    if (!range) return { rows: [] as string[][], removed: 0, total: 0 };
    const rows: string[][] = [];
    for (let row = range.startRow; row <= range.endRow && rows.length < 500; row += 1) {
      const line: string[] = [];
      for (let col = range.startCol; col <= range.endCol && col - range.startCol < 30; col += 1) {
        const computedCell = activeComputed[cellKey(row, col)];
        line.push(computedCell?.display ?? rawInputOf(activeSheet.cells[cellKey(row, col)]));
      }
      rows.push(line);
    }
    const columns = dedupeDraft.columns
      .split(",")
      .map((value) => Number(value.trim()) - 1)
      .filter((value) => Number.isFinite(value) && value >= 0);
    return dedupeRowsPreview(rows, columns, dedupeDraft.header);
  }, [dedupeDraft, activeSheet, sheetNames, activeComputed]);

  const submitSplit = () => {
    if (!splitDraft || !itemRef.current || !activeSheet) return;
    const draft = splitDraft;
    const delimiter = splitDelimiter(draft);
    if (!delimiter) {
      notify("请填写自定义分隔符", "error");
      return;
    }
    const sheetId = activeSheet.id;
    setSplitDraft(null);
    void runServerOp(
      (expected) =>
        transformSheetData(
          itemRef.current!.id,
          sheetId,
          {
            action: "split",
            range: draft.range,
            delimiter,
            trim: draft.trim,
            ...(draft.target.trim() ? { target: draft.target.trim() } : {}),
          },
          expected,
        ),
      "分列完成",
    );
  };

  const submitDedupe = () => {
    if (!dedupeDraft || !itemRef.current || !activeSheet) return;
    const draft = dedupeDraft;
    const columns = draft.columns
      .split(",")
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isFinite(value) && value >= 1);
    const sheetId = activeSheet.id;
    setDedupeDraft(null);
    void runServerOp(
      (expected) =>
        transformSheetData(
          itemRef.current!.id,
          sheetId,
          {
            action: "dedupe",
            range: draft.range,
            header: draft.header,
            ...(columns.length ? { columns } : {}),
          },
          expected,
        ),
      "已删除重复项",
    );
  };

  // ------------------------------------------------------------ 保护
  const openProtectPanel = () => {
    if (!activeSheet) return;
    closeOtherPanels();
    const current = activeSheet.protection;
    setProtectDraft({
      mode: current?.mode ?? "range",
      ranges: (current?.ranges ?? []).join(","),
      locked: current?.locked !== false,
      message: current?.message ?? "",
      password: "",
      currentPassword: "",
      removePassword: false,
    });
  };

  const applyProtection = () => {
    if (!protectDraft || !itemRef.current || !activeSheet) return;
    const rangeList = protectDraft.ranges
      .split(/[,，\n]/)
      .map((value) => value.trim())
      .filter(Boolean);
    const protection: SheetProtection = {
      mode: protectDraft.mode,
      ...(protectDraft.mode === "range" && rangeList.length ? { ranges: rangeList } : {}),
      ...(protectDraft.locked ? {} : { locked: false }),
      ...(protectDraft.message.trim() ? { message: protectDraft.message.trim() } : {}),
    };
    const password = protectDraft.password.trim();
    if (password && (password.length < 4 || password.length > 64)) {
      notify("保护密码长度需为 4–64 个字符", "error");
      return;
    }
    const sheetId = activeSheet.id;
    setProtectDraft(null);
    void runServerOp(
      (expected) =>
        patchSheetTab(
          itemRef.current!.id,
          sheetId,
          {
            protection,
            ...(password ? { password } : protectDraft.removePassword ? { password: null } : {}),
            ...(protectDraft.currentPassword.trim() ? { currentPassword: protectDraft.currentPassword.trim() } : {}),
          },
          expected,
        ),
      password
        ? "已启用工作表保护并设置密码（写入前需解锁）"
        : protectDraft.mode === "structure"
          ? "已启用结构保护"
          : "已启用区域保护",
    );
  };

  const clearProtection = () => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    if (protectionHasPassword(activeSheet) && !sheetUnlocked(activeSheet, unlockedSheetIdsRef.current)) {
      openUnlockDialog(activeSheet, "clear");
      return;
    }
    setProtectDraft(null);
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { protection: null }, expected),
      "已解除工作表保护",
    );
  };

  // ------------------------------------- 工作表复制/隐藏（Batch 5）
  /** 复制当前（或右键指定的）工作表：服务端深拷贝并重映射子元素 id，完成后切到副本。 */
  const copyTab = async (sheetId: string): Promise<void> => {
    if (!itemRef.current || !workbookRef.current) return;
    const source = workbookRef.current.sheets.find((sheet) => sheet.id === sheetId);
    if (!source) return;
    const name = copySheetDefaultName(source.name, workbookRef.current.sheets);
    setBusy(true);
    try {
      const flushed = await flushBeforeServerOp();
      if (!flushed) {
        notify("还有改动未保存成功，请稍后重试", "error");
        return;
      }
      const result = await copySheetTab(itemRef.current.id, sheetId, { name }, serverRevisionRef.current);
      applyServerRevision(result.revision);
      const payload = await getSheetItem(itemRef.current.id);
      adoptPayload(payload);
      switchSheet(result.sheet.id);
      notify(`已复制工作表「${source.name}」为「${result.sheet.name}」`);
    } catch (error) {
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        return;
      }
      notify(error instanceof Error ? error.message : "复制工作表失败", "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  /** 隐藏 / 显示工作表（服务端持久化 hidden 标记；隐藏后切到相邻可见表）。 */
  const setTabHidden = async (sheetId: string, hidden: boolean): Promise<void> => {
    if (!itemRef.current) return;
    const current = workbookRef.current;
    if (!current) return;
    const sheet = current.sheets.find((entry) => entry.id === sheetId);
    if (!sheet) return;
    const remaining = visibleSheetList(current.sheets.filter((entry) => entry.id !== sheetId));
    if (hidden && !remaining.length) {
      notify("至少保留一个可见工作表", "error");
      return;
    }
    const nextActive = hidden && activeSheetIdRef.current === sheetId
      ? sheetAfterHide(current.sheets, sheetId)?.id
      : undefined;
    setTabMenu(null);
    setHiddenOpen(false);
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { hidden }, expected),
      hidden ? `已隐藏工作表「${sheet.name}」` : `已显示工作表「${sheet.name}」`,
    ).then(() => {
      if (nextActive) switchSheet(nextActive);
    });
  };

  /** v1.0.5：设置或清除工作表底部标签主题色。 */
  const setTabColor = (sheetId: string, tabColor: string | null) => {
    if (!itemRef.current) return;
    setTabMenu(null);
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { tabColor }, expected),
      tabColor ? "已更新工作表标签颜色" : "已清除工作表标签颜色",
    );
  };

  /** v1.0.5：工作表标签拖拽排序。 */
  const reorderTab = (sheetId: string, targetIndex: number) => {
    if (!itemRef.current || !workbookRef.current) return;
    const targetSheet = workbookRef.current.sheets.find((entry) => entry.id === sheetId);
    if (!targetSheet) return;
    if (protectionBlocksStructure(targetSheet) && !sheetUnlocked(targetSheet, unlockedSheetIdsRef.current)) {
      notify(activeProtection(targetSheet)?.message || "工作表已开启结构保护，无法调整顺序", "error");
      return;
    }
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { index: targetIndex }, expected),
      `已调整工作表「${targetSheet.name}」顺序`,
    );
  };

  // ------------------------- 表格格式 / 历史版本 / 公式校验（Batch 3）
  const TABLE_STYLE_NAMES: Record<SheetTableStyleId, string> = {
    blue: "蓝色",
    green: "绿色",
    orange: "橙色",
    gray: "灰色",
    dark: "深色",
  };

  /** 套用表格格式：当前选区（单格时扩展为已用区域）生成一个表格区域，与已有区域重叠时替换。 */
  const applyTableStyle = (style: SheetTableStyleId) => {
    if (!itemRef.current || !activeSheet) return;
    const rect = selectionRect(selectionRef.current);
    const used = workbookUsedBounds(activeSheet);
    const range =
      rect.startRow === rect.endRow && rect.startCol === rect.endCol
        ? formatRangeRange({ startRow: 0, startCol: 0, endRow: used.maxRow, endCol: used.maxCol })
        : formatRangeRange(rect);
    const parsed = parseRangeInput(range, activeSheet, sheetNames);
    if (!parsed) {
      notify("选区无效，请重新选择区域", "error");
      return;
    }
    const remaining = (activeSheet.tableRanges ?? []).filter((table) => {
      const tableRange = parseRangeInput(table.range, activeSheet);
      if (!tableRange) return false;
      const overlaps =
        tableRange.startRow <= parsed.endRow &&
        parsed.startRow <= tableRange.endRow &&
        tableRange.startCol <= parsed.endCol &&
        parsed.startCol <= tableRange.endCol;
      return !overlaps;
    });
    const next: SheetTableRange[] = [
      ...remaining,
      { id: uid("tbl"), range, style, headerRow: true, bandedRows: true },
    ];
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { tableRanges: next }, expected),
      `已套用${TABLE_STYLE_NAMES[style]}表格格式（${range}）`,
    );
  };

  /** 移除与当前选区相交的表格格式（没有命中时给出提示）。 */
  const removeTableStyle = () => {
    if (!itemRef.current || !activeSheet) return;
    const targets = tableRangesInSelection(activeSheet, selectionRef.current);
    if (!targets.length) {
      notify("当前选区没有套用表格格式", "error");
      return;
    }
    const targetIds = new Set(targets.map((table) => table.id));
    const next = (activeSheet.tableRanges ?? []).filter((table) => !targetIds.has(table.id));
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { tableRanges: next.length ? next : null }, expected),
      `已移除 ${targets.length} 个表格格式`,
    );
  };

  const refreshHistoryList = useCallback(async (): Promise<void> => {
    if (!itemRef.current) return;
    const payload = await listSheetVersions(itemRef.current.id);
    if (!mountedRef.current) return;
    setHistoryVersions(payload.versions);
    setHistoryMax(payload.max);
    applyServerRevision(payload.revision);
  }, [applyServerRevision]);

  const openHistoryPanel = () => {
    closeOtherPanels();
    setHistoryOpen(true);
    setHistoryPreview(null);
    setHistoryBusy(true);
    void refreshHistoryList()
      .catch((error: unknown) => {
        if (mountedRef.current) notify(error instanceof Error ? error.message : "读取历史版本失败", "error");
      })
      .finally(() => {
        if (mountedRef.current) setHistoryBusy(false);
      });
  };

  /** 手动存版：不修改内容，不需要递增 revision；但带上 expectedRevision 防止存到别人已改的版本。 */
  const saveHistoryVersion = async (): Promise<void> => {
    if (!itemRef.current) return;
    setHistoryBusy(true);
    try {
      const result = await createSheetVersion(
        itemRef.current.id,
        historyLabel.trim() || undefined,
        serverRevisionRef.current,
      );
      applyServerRevision(result.revision);
      if (!mountedRef.current) return;
      setHistoryLabel("");
      notify(`已存版《${result.version.label}》`);
      await refreshHistoryList();
    } catch (error) {
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        return;
      }
      notify(error instanceof Error ? error.message : "存版失败", "error");
    } finally {
      if (mountedRef.current) setHistoryBusy(false);
    }
  };

  const previewHistoryVersion = async (version: SheetVersionSummary): Promise<void> => {
    if (!itemRef.current) return;
    setHistoryBusy(true);
    try {
      const preview = await previewSheetVersion(itemRef.current.id, version.id);
      if (mountedRef.current) setHistoryPreview(preview);
    } catch (error) {
      notify(error instanceof Error ? error.message : "读取版本预览失败", "error");
    } finally {
      if (mountedRef.current) setHistoryBusy(false);
    }
  };

  /** 恢复历史版本：先 flush 未保存改动，恢复前服务端会自动备份当前内容。 */
  const restoreHistoryVersion = async (version: SheetVersionSummary): Promise<void> => {
    if (!itemRef.current) return;
    if (
      !window.confirm(
        `恢复到「${version.label}」（${formatVersionTime(version.createdAt)}）？当前内容会先自动备份为「恢复前备份」版本，可再次恢复。`,
      )
    ) {
      return;
    }
    setHistoryBusy(true);
    try {
      const flushed = await flushBeforeServerOp();
      if (!flushed) {
        notify("还有改动未保存成功，请稍后重试", "error");
        return;
      }
      const snapshot = workbookRef.current;
      if (snapshot) pushUndo(snapshot);
      const result = await restoreSheetVersion(itemRef.current.id, version.id, serverRevisionRef.current);
      applyServerRevision(result.revision);
      const payload = await getSheetItem(itemRef.current.id);
      if (!mountedRef.current) return;
      adoptPayload(payload);
      setHistoryPreview(null);
      notify(`已恢复到《${result.version.label}》，revision=${result.revision}`);
      await refreshHistoryList();
    } catch (error) {
      if (isRevisionConflictError(error)) {
        await refreshAfterConflict();
        return;
      }
      notify(error instanceof Error ? error.message : "恢复历史版本失败", "error");
    } finally {
      if (mountedRef.current) setHistoryBusy(false);
    }
  };

  /** 运行公式校验并展示问题清单（点击问题跳转到对应单元格）。 */
  const runFormulaAudit = async (): Promise<void> => {
    if (!itemRef.current) return;
    setAuditBusy(true);
    setAuditOpen(true);
    try {
      const payload = await validateSheetFormulas(itemRef.current.id);
      if (!mountedRef.current) return;
      setAuditResult(payload);
      notify(formulaAuditSummaryText(payload), payload.issues.length ? "error" : "ok");
    } catch (error) {
      notify(error instanceof Error ? error.message : "公式校验失败", "error");
    } finally {
      if (mountedRef.current) setAuditBusy(false);
    }
  };

  const openFormulaAudit = () => {
    closeOtherPanels();
    setAuditOpen(true);
    if (!auditResult) void runFormulaAudit();
  };

  /** 点击校验问题：切到对应工作表并选中/高亮单元格。 */
  const locateFormulaIssue = (issue: FormulaIssue) => {
    const sheet = workbookRef.current?.sheets.find((entry) => entry.id === issue.sheetId);
    const parsed = parseCellRef(issue.ref);
    if (!sheet || !parsed) return;
    activeSheetIdRef.current = sheet.id;
    setActiveSheetId(sheet.id);
    const next: Selection = {
      anchor: { row: parsed.row, col: parsed.col },
      focus: { row: parsed.row, col: parsed.col },
    };
    selectionRef.current = next;
    setSelection(next);
    notify(`已定位到 ${issue.sheetName}!${issue.ref}`);
  };

  // ------------------------------------------------------ 选择性粘贴
  const pasteSpecial = (kind: "values" | "formats" | "formulas" | "transpose") => {
    if (!activeSheet) return;
    const source = pasteSourceRef.current ?? selectionRect(selectionRef.current);
    const target = selectionRect(selectionRef.current);
    const sourceCells: Array<Array<Cell | undefined>> = [];
    for (let row = source.startRow; row <= source.endRow; row += 1) {
      const line: Array<Cell | undefined> = [];
      for (let col = source.startCol; col <= source.endCol; col += 1) {
        line.push(activeSheet.cells[cellKey(row, col)]);
      }
      sourceCells.push(line);
    }
    if (!sourceCells.length) {
      notify("请先复制一个区域，再选择性粘贴", "error");
      return;
    }
    const transposed = kind === "transpose";
    const height = transposed ? sourceCells[0].length : sourceCells.length;
    const width = transposed ? sourceCells.length : sourceCells[0].length;
    const targetRect: ClientRange = {
      startRow: target.startRow,
      endRow: target.startRow + height - 1,
      startCol: target.startCol,
      endCol: target.startCol + width - 1,
    };
    if (!guardRangeEdit(targetRect)) return;
    mutate((draftWorkbook) => {
      const sheet = sheetFor(draftWorkbook);
      if (!sheet) return;
      const patch: ComputedPatch = {};
      sheet.rowCount = Math.max(sheet.rowCount, Math.min(50_000, targetRect.endRow + 1));
      sheet.colCount = Math.max(sheet.colCount, Math.min(200, targetRect.endCol + 1));
      if (kind === "formats") {
        const styleSource = styleMatrixFromCells(sourceCells);
        const styles = transposed ? transposeMatrix(styleSource) : styleSource;
        for (let row = 0; row < height; row += 1) {
          for (let col = 0; col < width; col += 1) {
            const ref = cellKey(targetRect.startRow + row, targetRect.startCol + col);
            const existing = sheet.cells[ref];
            const style = styles[row]?.[col];
            if (style) sheet.cells[ref] = { ...(existing ?? {}), style: { ...style } };
          }
        }
      } else if (kind === "formulas") {
        const formulaSource = formulaMatrixFromCells(sourceCells);
        const formulas = transposed ? transposeMatrix(formulaSource) : formulaSource;
        for (let row = 0; row < height; row += 1) {
          for (let col = 0; col < width; col += 1) {
            const ref = cellKey(targetRect.startRow + row, targetRect.startCol + col);
            const existing = sheet.cells[ref];
            const formula = formulas[row]?.[col];
            if (formula) sheet.cells[ref] = { ...(existing ?? {}), input: formula };
          }
        }
      } else {
        const valueSource = valueMatrixFromCells(sourceCells);
        const values = transposed ? transposeMatrix(valueSource) : valueSource;
        for (let row = 0; row < height; row += 1) {
          for (let col = 0; col < width; col += 1) {
            const ref = cellKey(targetRect.startRow + row, targetRect.startCol + col);
            const existing = sheet.cells[ref];
            const value = values[row]?.[col];
            if (value === undefined || value === null || value === "") {
              if (existing?.input !== undefined) {
                const next: Cell = { ...existing };
                delete next.input;
                if (next.style || next.note) sheet.cells[ref] = next;
                else delete sheet.cells[ref];
              }
              setComputedCell(patch, sheet.id, ref, { value: null, display: "" });
            } else {
              sheet.cells[ref] = { ...(existing ?? {}), input: value as CellInput };
              if (typeof value !== "string" || !value.startsWith("=")) {
                setComputedCell(patch, sheet.id, ref, {
                  value: value as CellInput,
                  display: formatDisplayValue(value as CellInput, existing?.style?.numberFormat),
                });
              }
            }
          }
        }
      }
      return patch;
    });
    const label: Record<typeof kind, string> = {
      values: "仅值",
      formats: "仅格式",
      formulas: "仅公式",
      transpose: "转置",
    };
    notify(`已选择性粘贴（${label[kind]}）到 ${formatRangeRange(targetRect)}`);
  };

  // -------------------------------------------------------------- 撤销重做
  const applySnapshot = useCallback(
    (snapshot: Snapshot) => {
      if (!snapshot.workbook.sheets.length) return;
      workbookRef.current = snapshot.workbook;
      changeSeqRef.current += 1;
      setWorkbook(snapshot.workbook);
      const sheet = snapshot.workbook.sheets.find((entry) => entry.id === snapshot.activeSheetId) ?? snapshot.workbook.sheets[0];
      activeSheetIdRef.current = sheet.id;
      setActiveSheetId(sheet.id);
      selectionRef.current = snapshot.selection;
      setSelection(snapshot.selection);
      editingRef.current = null;
      setEditing(null);
      scheduleSave();
    },
    [scheduleSave],
  );

  const undo = useCallback(() => {
    const snapshot = undoRef.current.pop();
    if (!snapshot) return;
    const current = workbookRef.current;
    if (current) {
      redoRef.current.push({ workbook: current, activeSheetId: activeSheetIdRef.current, selection: deepClone(selectionRef.current) });
    }
    applySnapshot(snapshot);
    updateDepths();
  }, [applySnapshot, updateDepths]);

  const redo = useCallback(() => {
    const snapshot = redoRef.current.pop();
    if (!snapshot) return;
    const current = workbookRef.current;
    if (current) {
      undoRef.current.push({ workbook: current, activeSheetId: activeSheetIdRef.current, selection: deepClone(selectionRef.current) });
    }
    applySnapshot(snapshot);
    updateDepths();
  }, [applySnapshot, updateDepths]);

  // ------------------------------------------------------------ 查找替换（Batch 15 增强）
  const findOptions = useMemo<FindOptions>(
    () => ({
      regex: findRegex,
      caseSensitive: findCaseSensitive,
      wholeCell: findWholeCell,
      ...(findRange.trim() ? { range: findRange.trim() } : {}),
    }),
    [findRegex, findCaseSensitive, findWholeCell, findRange],
  );

  const findResult = useMemo(
    () =>
      workbook && findQuery
        ? findWorkbookMatches(workbook, computed, findQuery, findOptions)
        : { hits: [] as FindHit[], total: 0, matchCount: 0, truncated: false, error: undefined as string | undefined },
    [workbook, computed, findQuery, findOptions],
  );

  useEffect(() => {
    setFindHits(findResult.hits);
    setFindMatchCount(findResult.matchCount);
    setFindError(findResult.error);
    setFindTruncated(findResult.truncated);
    setFindIndex(0);
  }, [findResult]);

  const goToHit = (hit: FindHit) => {
    const sheet = workbook?.sheets.find((entry) => entry.id === hit.sheetId);
    const parsed = parseCellRef(hit.ref);
    if (!sheet || !parsed) return;
    if (sheet.id !== activeSheetId) switchSheet(sheet.id);
    const next = { anchor: { row: parsed.row, col: parsed.col }, focus: { row: parsed.row, col: parsed.col } };
    selectionRef.current = next;
    setSelection(next);
  };

  const replaceOne = () => {
    const hit = findHits[findIndex];
    if (!hit) return;
    if (hit.formula || hit.matchIn === "display") {
      notify("命中的是公式或公式计算结果，替换不改公式；请直接编辑", "error");
      return;
    }
    if (hit.matchIn === "input" || !hit.matchIn) {
      const after = replaceTextMatches(hit.input, findQuery, findReplacement, findOptions, false);
      if (after === hit.input) return;
      mutate((draftWorkbook) => {
        const sheet = draftWorkbook.sheets.find((entry) => entry.id === hit.sheetId);
        const cell = sheet?.cells[hit.ref];
        if (!sheet || !cell) return;
        cell.input = after;
        return { [sheet.id]: { [hit.ref]: { value: after, display: formatDisplayValue(after, cell.style?.numberFormat) } } };
      });
      notify(`已替换 ${hit.sheetName}!${hit.ref}`);
      return;
    }
    notify("该命中无法直接替换", "error");
  };

  const replaceAll = () => {
    if (!findQuery) return;
    if (findResult.error) {
      notify(findResult.error, "error");
      return;
    }
    const matches = findResult.hits.filter((hit) => !hit.formula && hit.matchIn !== "display");
    if (!matches.length) {
      notify("没有可替换的内容", "error");
      return;
    }
    let replaced = 0;
    mutate((draftWorkbook) => {
      const patch: ComputedPatch = {};
      for (const hit of matches) {
        const sheet = draftWorkbook.sheets.find((entry) => entry.id === hit.sheetId);
        const cell = sheet?.cells[hit.ref];
        if (!sheet || !cell || typeof cell.input !== "string") continue;
        const after = replaceTextMatches(cell.input, findQuery, findReplacement, findOptions, true);
        if (after === cell.input) continue;
        cell.input = after;
        replaced += 1;
        setComputedCell(patch, sheet.id, hit.ref, { value: after, display: formatDisplayValue(after, cell.style?.numberFormat) });
      }
      return patch;
    });
    notify(replaced ? `已替换 ${replaced} 处` : "没有可替换的内容", replaced ? "ok" : "error");
  };

  // ---------------------------------------------------------------- 筛选
  const activeFilter = activeSheet ? effectiveSheetFilter(activeSheet) : undefined;
  const activeFilterView = activeSheet?.activeFilterViewId
    ? (activeSheet.filterViews ?? []).find((view) => view.id === activeSheet.activeFilterViewId)
    : undefined;
  /** Batch 10：表头筛选按钮区域（autoFilter 或现有筛选区域；无区域时不渲染按钮）。 */
  const headerFilterRegion = useMemo(
    () => (activeSheet ? filterHeaderRegion(activeSheet) : undefined),
    [activeSheet],
  );
  /** 受保护且未解锁时，表头筛选下拉的排序按钮禁用并显示提示（筛选本身是视图状态）。 */
  const headerFilterSortBlocked = Boolean(
    activeSheet && activeProtection(activeSheet) && !sheetUnlocked(activeSheet, unlockedSheetIds),
  );
  const filteredRows = useMemo<Set<number> | null>(
    () => (activeSheet ? filterHiddenRows(activeSheet, activeComputed) : null),
    [activeSheet, activeComputed],
  );
  /** 手动隐藏行/列 + 分组折叠（与筛选隐藏行合并后交给网格按 0 尺寸处理）。 */
  const sheetVisibility = useMemo(
    () => (activeSheet ? sheetHiddenIndices(activeSheet) : { rows: new Set<number>(), cols: new Set<number>() }),
    [activeSheet],
  );
  const effectiveHiddenRows = useMemo<Set<number> | null>(() => {
    const merged = new Set<number>(filteredRows ?? []);
    for (const row of sheetVisibility.rows) merged.add(row);
    return merged.size ? merged : null;
  }, [filteredRows, sheetVisibility]);
  const hiddenCols = sheetVisibility.cols.size ? sheetVisibility.cols : null;
  /** Batch 15：隐藏行列/分组折叠统计（顶部提示 + 一键显示全部）。 */
  const hiddenStats = useMemo(() => (activeSheet ? sheetHiddenStats(activeSheet) : null), [activeSheet]);
  const filterCandidateValues = useMemo(
    () =>
      activeSheet && filterDraft
        ? distinctFilterValues(activeSheet, activeComputed, filterDraft.range, filterDraft.column)
        : [],
    [activeSheet, activeComputed, filterDraft],
  );

  const openFilterPanel = useCallback(() => {
    const sheet = workbookRef.current ? sheetFor(workbookRef.current) : undefined;
    if (!sheet) return;
    const existing = effectiveSheetFilter(sheet);
    const used = workbookUsedBounds(sheet);
    const conditions = filterConditionList(existing);
    // Batch 12：打开面板时回填所有列条件；正在编辑的列优先取选区列，否则首个条件列。
    const editColumn = clamp(
      conditions[0]?.column ?? selectionRef.current.focus.col,
      0,
      sheet.colCount - 1,
    );
    const editing = conditions.find((condition) => condition.column === editColumn);
    setFilterDraft({
      range:
        existing?.range ??
        formatRangeRange({
          startRow: 0,
          startCol: 0,
          endRow: Math.max(used.maxRow, 0),
          endCol: Math.max(used.maxCol, 0),
        }),
      column: editColumn,
      values: editing?.values ? [...editing.values] : [],
      hideEmpty: editing?.hideEmpty === true,
      text: editing?.text ? { ...editing.text } : null,
      conditions: conditions.filter((condition) => condition.column !== editColumn),
      logic: filterLogicOf(existing),
    });
    const activeView = sheet.activeFilterViewId
      ? (sheet.filterViews ?? []).find((view) => view.id === sheet.activeFilterViewId)
      : undefined;
    setFilterViewName(activeView?.name ?? "");
    setFilterOpen((value) => !value);
    setFindOpen(false);
    setCfOpen(false);
    setValidationOpen(false);
    setChartDraft(null);
    setPivotOpen(false);
  }, []);

  /** Batch 12：面板当前列草稿 → 条件（无有效条件返回 undefined）。 */
  const filterDraftCondition = (draft: FilterDraft): SheetFilterCondition | undefined => {
    const text = draft.text && draft.text.value.trim() ? draft.text : undefined;
    return text || draft.values.length || draft.hideEmpty
      ? {
          column: draft.column,
          ...(draft.values.length ? { values: [...draft.values] } : {}),
          ...(draft.hideEmpty ? { hideEmpty: true } : {}),
          ...(text ? { text: { ...text } } : {}),
        }
      : undefined;
  };

  /** Batch 12：面板草稿 → 全部条件（其它列已确认条件 + 当前列草稿）。 */
  const filterDraftConditions = (draft: FilterDraft): SheetFilterCondition[] => {
    const current = filterDraftCondition(draft);
    const others = draft.conditions.filter((condition) => condition.column !== draft.column);
    return current ? [...others, current] : others;
  };

  /** 面板草稿 → SheetFilter（单条件自动收敛为旧版单列形态；多条件带 logic）。 */
  const filterDraftPayload = (draft: FilterDraft): SheetFilter | undefined => {
    const range = draft.range.trim();
    if (!range) return undefined;
    const conditions = filterDraftConditions(draft);
    if (!conditions.length) return undefined;
    if (conditions.length === 1) {
      const first = conditions[0];
      return {
        range,
        column: first.column,
        ...(first.values?.length ? { values: first.values } : {}),
        ...(first.hideEmpty ? { hideEmpty: true } : {}),
        ...(first.text ? { text: first.text } : {}),
      };
    }
    return {
      range,
      column: conditions[0].column,
      conditions,
      logic: draft.logic === "or" ? "or" : "and",
    };
  };

  /** Batch 12：切换面板正在编辑的列（保存当前列草稿到 conditions 后回填目标列）。 */
  const switchFilterDraftColumn = (nextColumn: number) => {
    if (!activeSheet) return;
    const column = clamp(nextColumn, 0, activeSheet.colCount - 1);
    setFilterDraft((draft) => {
      if (!draft) return draft;
      const merged = filterDraftConditions(draft);
      const editing = merged.find((condition) => condition.column === column);
      return {
        ...draft,
        column,
        values: editing?.values ? [...editing.values] : [],
        hideEmpty: editing?.hideEmpty === true,
        text: editing?.text ? { ...editing.text } : null,
        conditions: merged.filter((condition) => condition.column !== column),
      };
    });
  };

  const applyFilter = (draft: FilterDraft) => {
    if (!itemRef.current || !activeSheet) return;
    const payload = filterDraftPayload(draft);
    if (!payload) {
      notify("请勾选要显示的值、设置文本条件，或勾选「隐藏空单元格」", "error");
      return;
    }
    const sheetId = activeSheet.id;
    setFilterOpen(false);
    // 已应用筛选视图时，保存改动 = 更新视图（不改动 sheet.filter）。
    if (activeFilterView) {
      void runServerOp(
        (expected) => updateFilterView(itemRef.current!.id, sheetId, activeFilterView.id, { filter: payload }, expected),
        filterConditionCount(payload) > 1
          ? `已更新筛选视图《${activeFilterView.name}》（${filterConditionCount(payload)} 个条件）`
          : `已更新筛选视图《${activeFilterView.name}》`,
      );
      return;
    }
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { filter: payload }, expected),
      "已应用筛选",
    );
  };

  const clearFilter = () => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    setFilterOpen(false);
    if (activeFilterView) {
      void runServerOp(
        (expected) => clearFilterView(itemRef.current!.id, sheetId, expected),
        "已退出筛选视图，恢复原筛选",
      );
      return;
    }
    void runServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { filter: null }, expected),
      "已清除筛选",
    );
  };

  /** 把当前筛选草稿另存为命名视图并立即应用（Batch 1）。 */
  const saveAsFilterView = () => {
    if (!itemRef.current || !activeSheet || !filterDraft) return;
    const payload = filterDraftPayload(filterDraft);
    if (!payload) {
      notify("请先勾选要显示的值、设置文本条件，或勾选「隐藏空单元格」", "error");
      return;
    }
    const name = filterViewName.trim();
    if (!name) {
      notify("请填写筛选视图名称", "error");
      return;
    }
    const id = itemRef.current.id;
    const sheetId = activeSheet.id;
    setFilterOpen(false);
    void runServerOp(async (expected) => {
      const created = await createFilterView(id, sheetId, { name, filter: payload }, expected);
      const viewId = created.filterView?.id;
      if (!viewId) return created;
      return applyFilterView(id, sheetId, viewId, created.revision);
    }, `已保存并应用筛选视图《${name}》`);
  };

  const applyFilterViewById = (viewId: string) => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    if (!viewId) {
      void runServerOp((expected) => clearFilterView(itemRef.current!.id, sheetId, expected), "已退出筛选视图");
      return;
    }
    const view = (activeSheet.filterViews ?? []).find((candidate) => candidate.id === viewId);
    setFilterOpen(false);
    void runServerOp(
      (expected) => applyFilterView(itemRef.current!.id, sheetId, viewId, expected),
      `已应用筛选视图《${view?.name ?? viewId}》`,
    );
  };

  const renameActiveFilterView = () => {
    if (!itemRef.current || !activeSheet || !activeFilterView) return;
    const name = filterViewName.trim();
    if (!name) {
      notify("请填写筛选视图名称", "error");
      return;
    }
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => updateFilterView(itemRef.current!.id, sheetId, activeFilterView.id, { name }, expected),
      `已重命名筛选视图为《${name}》`,
    );
  };

  const removeActiveFilterView = () => {
    if (!itemRef.current || !activeSheet || !activeFilterView) return;
    const sheetId = activeSheet.id;
    setFilterOpen(false);
    void runServerOp(
      (expected) => deleteFilterView(itemRef.current!.id, sheetId, activeFilterView.id, expected),
      `已删除筛选视图《${activeFilterView.name}》`,
    );
  };

  const exitFilterView = () => {
    if (!itemRef.current || !activeSheet || !activeSheet.activeFilterViewId) return;
    const sheetId = activeSheet.id;
    setFilterOpen(false);
    void runServerOp(
      (expected) => clearFilterView(itemRef.current!.id, sheetId, expected),
      "已退出筛选视图，恢复原筛选",
    );
  };

  // ------------------------------------------- 表头筛选按钮（Batch 10）
  /** 打开某列的表头筛选下拉（按钮位置由视口坐标定位，纯函数计算）。 */
  const openHeaderFilter = useCallback((column: number, anchor: { left: number; top: number; width: number; height: number }) => {
    setFilterMenu({
      column,
      position: filterDropdownPosition(anchor, { width: window.innerWidth, height: window.innerHeight }),
    });
    setFilterMenuError(null);
    setAiOpen(false);
    setFilterOpen(false);
    setCfOpen(false);
    setValidationOpen(false);
    setChartDraft(null);
    setPivotOpen(false);
  }, []);

  /** 表头筛选相关的服务端写操作：带 expectedRevision、冲突时刷新并保留下拉错误提示。 */
  const runFilterServerOp = useCallback(
    async (operation: (expected: number) => Promise<{ revision?: unknown } | void>, successMessage: string) => {
      if (!itemRef.current) return;
      setFilterMenuBusy(true);
      setFilterMenuError(null);
      try {
        const flushed = await flushBeforeServerOp();
        if (!flushed) {
          setFilterMenuError("还有改动未保存成功，请稍后重试");
          return;
        }
        const result = await operation(serverRevisionRef.current);
        if (result && typeof result === "object") applyServerRevision(result.revision);
        const payload = await getSheetItem(itemRef.current.id);
        adoptPayload(payload);
        notify(successMessage);
      } catch (error) {
        if (isRevisionConflictError(error)) {
          await refreshAfterConflict();
          setFilterMenuError(REVISION_CONFLICT_NOTICE);
          return;
        }
        setFilterMenuError(error instanceof Error ? error.message : "筛选操作失败");
      } finally {
        if (mountedRef.current) setFilterMenuBusy(false);
      }
    },
    [adoptPayload, applyServerRevision, flushBeforeServerOp, notify, refreshAfterConflict],
  );

  /** 应用表头筛选条件（undefined = 清除条件但保留筛选区域）；Batch 12：可携带多列条件。 */
  const applyHeaderFilter = useCallback(
    (next: SheetFilter | undefined, column?: number) => {
      if (!itemRef.current || !activeSheet) return;
      const sheetId = activeSheet.id;
      const conditionCount = next ? filterConditionCount(next) : 0;
      const message = next
        ? conditionCount > 1
          ? `已应用 ${conditionCount} 列条件筛选（${filterLogicOf(next) === "or" ? "OR" : "AND"}）`
          : `已应用第 ${colLabel(column ?? next.column)} 列筛选`
        : `已清除筛选条件`;
      void runFilterServerOp(
        (expected) => patchSheetTab(itemRef.current!.id, sheetId, { filter: next ?? null }, expected),
        message,
      );
    },
    [activeSheet, runFilterServerOp],
  );

  /** 表头筛选的升序/降序：复用既有排序端点（写操作，受工作表保护拦截）。 */
  const sortFromHeaderFilter = useCallback(
    (ascending: boolean) => {
      if (!itemRef.current || !activeSheet || !filterMenu) return;
      if (headerFilterSortBlocked) {
        setFilterMenuError(protectionSummary(activeSheet));
        return;
      }
      const region = headerFilterRegion;
      if (!region) {
        setFilterMenuError("筛选区域无效，无法排序");
        return;
      }
      const parsed = parseRangeInput(region.range, activeSheet, sheetNames);
      if (!parsed) {
        setFilterMenuError("筛选区域无效，无法排序");
        return;
      }
      if (parsed.endRow === parsed.startRow) {
        setFilterMenuError("排序区域至少需要两行（含表头行）");
        return;
      }
      const payload = filterSortPayload(parsed, filterMenu.column, ascending);
      void runFilterServerOp(
        (expected) => sortSheetRange(itemRef.current!.id, activeSheet.id, payload, expected),
        `已按 ${colLabel(filterMenu.column)} 列${ascending ? "升序" : "降序"}排序`,
      );
    },
    [activeSheet, filterMenu, headerFilterRegion, headerFilterSortBlocked, runFilterServerOp, sheetNames],
  );

  /** 退出活动筛选视图（下拉里提示后可用）。 */
  const exitFilterViewFromMenu = useCallback(() => {
    if (!itemRef.current || !activeSheet || !activeSheet.activeFilterViewId) return;
    const sheetId = activeSheet.id;
    void runFilterServerOp(
      (expected) => clearFilterView(itemRef.current!.id, sheetId, expected),
      "已退出筛选视图，恢复工作表筛选",
    );
  }, [activeSheet, runFilterServerOp]);

  /** 显示 / 关闭表头筛选区域（持久化 autoFilter；关闭时同时清除筛选条件）。 */
  const enableHeaderFilterRegion = () => {
    if (!itemRef.current || !activeSheet || !filterDraft) return;
    const sheetId = activeSheet.id;
    void runFilterServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { autoFilter: filterDraft.range }, expected),
      `已显示表头筛选按钮（区域 ${filterDraft.range}）`,
    );
  };
  const disableHeaderFilterRegion = useCallback(() => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    void runFilterServerOp(
      (expected) => patchSheetTab(itemRef.current!.id, sheetId, { autoFilter: null }, expected),
      "已关闭表头筛选按钮",
    );
  }, [activeSheet, runFilterServerOp]);

  // ------------------------------------------------------- 条件格式/数据验证
  const openConditionalFormatPanel = useCallback(() => {
    setCfDraft(emptyConditionalFormatDraft(formatRangeRange(selectionRect(selectionRef.current))));
    setCfOpen((value) => !value);
    setFindOpen(false);
    setFilterOpen(false);
    setValidationOpen(false);
    setChartDraft(null);
    setPivotOpen(false);
  }, []);

  /** 草稿里的阈值字符串 → 规则字段（auto / 数字 / 10% / 百分位）。 */
  const thresholdOf = (raw: string): CFThreshold | undefined => {
    const text = raw.trim().toLowerCase();
    if (!text) return undefined;
    if (text === "auto" || text === "min" || text === "max") return { type: text };
    if (text.endsWith("%")) {
      const value = Number(text.slice(0, -1));
      return Number.isFinite(value) ? { type: "percent", value } : undefined;
    }
    const value = Number(text);
    return Number.isFinite(value) ? { type: "number", value } : undefined;
  };

  const submitConditionalFormat = (draft: ConditionalFormatDraft) => {
    if (!itemRef.current || !activeSheet) return;
    const rule: ConditionalFormatRule = { type: draft.type };
    const style: CellStyle = {};
    if (draft.bg) style.bg = draft.bg;
    if (draft.color) style.color = draft.color;
    if (draft.bold) style.bold = true;
    const styleTypes = ["cellIs", "textContains", "duplicate", "rank", "custom"];
    if (styleTypes.includes(draft.type)) {
      if (!Object.keys(style).length) {
        notify("请选择至少一个样式（背景色 / 字色 / 加粗）", "error");
        return;
      }
      rule.style = style;
    }
    if (draft.type === "cellIs") {
      if (!draft.value1.trim() || !Number.isFinite(Number(draft.value1))) {
        notify("请输入用于比较的数值", "error");
        return;
      }
      rule.operator = draft.operator;
      rule.value1 = draft.value1.trim();
      if (draft.operator === "between" || draft.operator === "notBetween") {
        if (!draft.value2.trim() || !Number.isFinite(Number(draft.value2))) {
          notify("请输入区间上限", "error");
          return;
        }
        rule.value2 = draft.value2.trim();
      }
    } else if (draft.type === "textContains") {
      if (!draft.text.trim()) {
        notify("请输入要包含的文本", "error");
        return;
      }
      rule.text = draft.text.trim();
    } else if (draft.type === "dataBar") {
      rule.min = thresholdOf(draft.min);
      rule.max = thresholdOf(draft.max);
      rule.positiveColor = draft.positiveColor;
      rule.negativeColor = draft.negativeColor;
      rule.direction = draft.direction;
      rule.barStyle = draft.barStyle;
      if (draft.border) rule.border = true;
    } else if (draft.type === "colorScale") {
      const colors = draft.colors
        .split(/[,，\s]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
      if (colors.length !== 2 && colors.length !== 3) {
        notify("色阶需要 2 或 3 个颜色（逗号分隔）", "error");
        return;
      }
      rule.colors = colors;
      rule.min = thresholdOf(draft.min);
      rule.mid = thresholdOf(draft.mid);
      rule.max = thresholdOf(draft.max);
    } else if (draft.type === "iconSet") {
      rule.iconSet = draft.iconSet;
      rule.thresholdType = draft.thresholdType;
      const thresholds = draft.thresholds
        .split(/[,，\s]+/)
        .map((entry) => Number(entry.trim()))
        .filter((entry) => Number.isFinite(entry));
      const expected = cfIconSetLevels(draft.iconSet) - 1;
      if (thresholds.length === expected) rule.thresholds = thresholds;
      else if (thresholds.length !== 0) {
        notify(`该图标集需要 ${expected} 个阈值`, "error");
        return;
      }
    } else if (draft.type === "rank") {
      const rank = Math.trunc(Number(draft.rank));
      if (!Number.isFinite(rank) || rank < 1 || rank > 100) {
        notify("排名需要 1-100 的整数", "error");
        return;
      }
      rule.rank = rank;
      rule.rankDirection = draft.rankDirection;
      if (draft.percent) rule.percent = true;
    } else if (draft.type === "custom") {
      if (!draft.formula.trim()) {
        notify("请输入自定义公式，例如 =A1>100", "error");
        return;
      }
      rule.formula = draft.formula.trim();
    }
    const sheetId = activeSheet.id;
    const range = draft.range.trim();
    // 同一区域已有条件格式时把新规则追加进去，否则新建一组（与 Excel/飞书一致）。
    const existing = (activeSheet.conditionalFormats ?? []).find(
      (format) => format.range.toLowerCase() === range.toLowerCase(),
    );
    setCfOpen(false);
    if (existing) {
      void runServerOp(
        (expected) =>
          updateConditionalFormat(
            itemRef.current!.id,
            sheetId,
            existing.id,
            {
              rules: [...existing.rules, rule],
            },
            expected,
          ),
        "已追加条件格式规则",
      );
      return;
    }
    void runServerOp(
      (expected) => addConditionalFormat(itemRef.current!.id, sheetId, { range, rules: [rule] }, expected),
      "已添加条件格式",
    );
  };

  const removeConditionalFormat = (cfId: string) => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => deleteConditionalFormat(itemRef.current!.id, sheetId, cfId, expected),
      "已删除条件格式",
    );
  };

  const openValidationPanel = useCallback(() => {
    setValidationDraft({
      range: formatRangeRange(selectionRect(selectionRef.current)),
      type: "list",
      valuesText: "",
      operator: "greaterThan",
      value1: "",
      value2: "",
      message: "",
    });
    setValidationOpen((value) => !value);
    setFindOpen(false);
    setFilterOpen(false);
    setCfOpen(false);
    setChartDraft(null);
    setPivotOpen(false);
  }, []);

  const submitValidation = (draft: ValidationDraft) => {
    if (!itemRef.current || !activeSheet) return;
    const input: DataValidationInput = {
      range: draft.range,
      type: draft.type,
      ...(draft.message.trim() ? { message: draft.message.trim() } : {}),
    };
    if (draft.type === "list") {
      const values = draft.valuesText
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (!values.length) {
        notify("请填写下拉列表选项（逗号分隔，如 高,中,低）", "error");
        return;
      }
      input.values = values.slice(0, 200);
    } else {
      const value1 = Number(draft.value1);
      if (!draft.value1.trim() || !Number.isFinite(value1)) {
        notify("请输入用于比较的数值", "error");
        return;
      }
      input.operator = draft.operator;
      input.value1 = value1;
      if (draft.operator === "between" || draft.operator === "notBetween") {
        const value2 = Number(draft.value2);
        if (!draft.value2.trim() || !Number.isFinite(value2)) {
          notify("请输入区间上限", "error");
          return;
        }
        input.value2 = value2;
      }
    }
    const sheetId = activeSheet.id;
    setValidationOpen(false);
    void runServerOp((expected) => addDataValidation(itemRef.current!.id, sheetId, input, expected), "已设置数据验证");
  };

  const removeValidation = (validationId: string) => {
    if (!itemRef.current || !activeSheet) return;
    const sheetId = activeSheet.id;
    void runServerOp(
      (expected) => deleteDataValidation(itemRef.current!.id, sheetId, validationId, expected),
      "已删除数据验证",
    );
  };

  // ------------------------------------------------------- 数据透视表（Round 4）
  const openPivotPanel = useCallback(() => {
    setPivotOpen((value) => !value);
    setFindOpen(false);
    setFilterOpen(false);
    setCfOpen(false);
    setValidationOpen(false);
    setChartDraft(null);
    setMenu(null);
  }, []);

  const setCellValue = useCallback(
    (row: number, col: number, raw: string) => {
      if (!guardRangeEdit({ startRow: row, endRow: row, startCol: col, endCol: col })) return;
      const input = parseCellInput(raw);
      mutate((draftWorkbook) => {
        const sheet = sheetFor(draftWorkbook);
        if (!sheet) return;
        const ref = cellKey(row, col);
        const existing = sheet.cells[ref];
        sheet.cells[ref] = { ...(existing ?? {}), input };
        const patch: ComputedPatch = {};
        setComputedCell(patch, sheet.id, ref, {
          value: input,
          display: formatDisplayValue(input, existing?.style?.numberFormat),
        });
        return patch;
      });
    },
    [mutate, guardRangeEdit],
  );

  // ------------------------------------------------------------ 标题/元信息
  const saveTitle = useCallback(
    async (value: string) => {
      const currentItem = itemRef.current;
      if (!currentItem) return;
      const trimmed = value.trim();
      if (!trimmed || trimmed === currentItem.title) {
        if (!trimmed) setTitle(currentItem.title);
        return;
      }
      try {
        const outcome = await runRevisionWrite((expected) =>
          patchSheetItem(currentItem.id, { title: trimmed }, expected),
        );
        if (!outcome.ok) return;
        itemRef.current = outcome.result;
        setItem(outcome.result);
      } catch (error) {
        notify(error instanceof Error ? error.message : "重命名失败", "error");
      }
    },
    [notify],
  );

  const changeTitle = (value: string) => {
    setTitle(value);
    if (titleTimerRef.current !== null) window.clearTimeout(titleTimerRef.current);
    titleTimerRef.current = window.setTimeout(() => {
      titleTimerRef.current = null;
      void saveTitle(value);
    }, 600);
  };

  const commitTitleNow = useCallback(() => {
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    void saveTitle(title);
  }, [saveTitle, title]);

  const toggleStar = async () => {
    const currentItem = itemRef.current;
    if (!currentItem) return;
    try {
      const outcome = await runRevisionWrite((expected) =>
        patchSheetItem(currentItem.id, { starred: !currentItem.starred }, expected),
      );
      if (!outcome.ok) return;
      itemRef.current = outcome.result;
      setItem(outcome.result);
      notify(outcome.result.starred ? "已收藏" : "已取消收藏");
    } catch (error) {
      notify(error instanceof Error ? error.message : "操作失败", "error");
    }
  };

  const duplicateCurrent = async () => {
    const currentItem = itemRef.current;
    if (!currentItem) return;
    setMenu(null);
    try {
      const copy = await duplicateSheetItem(currentItem.id);
      notify(`已复制为「${copy.title}」`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "复制失败", "error");
    }
  };

  const trashCurrent = async () => {
    const currentItem = itemRef.current;
    if (!currentItem) return;
    setMenu(null);
    if (!window.confirm(`把「${currentItem.title}」移入回收站？`)) return;
    try {
      const outcome = await runRevisionWrite((expected) => trashSheetItem(currentItem.id, expected));
      if (!outcome.ok) return;
      notify("已移入回收站");
      onClose();
    } catch (error) {
      notify(error instanceof Error ? error.message : "移入回收站失败", "error");
    }
  };

  const exportFormat = async (format: string) => {
    setMenu(null);
    if (!itemRef.current) return;
    try {
      const warnings = await exportSheetFile(itemRef.current.id, format, `${title || "表格"}.${format}`, activeSheetId);
      if (warnings.length) {
        notify(
          `已导出 ${format.toUpperCase()}，但有 ${warnings.length} 项内容未写入：${warnings[0]}`,
          "error",
        );
      } else {
        notify(`已导出 ${format.toUpperCase()} 文件`);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "导出失败", "error");
    }
  };

  const copyShareLink = async () => {
    setMenu(null);
    try {
      await navigator.clipboard.writeText(window.location.href);
      notify("链接已复制到剪贴板");
    } catch {
      notify("复制失败，请手动复制地址栏链接", "error");
    }
  };

  const handleNameCommit = (value: string) => {
    if (!workbook) return;
    const parsed = parseRangeInput(value, activeSheet, sheetNames);
    if (!parsed) {
      notify(`区域格式无效：${value}（示例：A1、A1:D20、Sheet1!A1:B2）`, "error");
      return;
    }
    if (parsed.sheet) {
      const sheet = workbook.sheets.find((entry) => entry.name.toLowerCase() === parsed.sheet!.toLowerCase());
      if (!sheet) {
        notify(`工作表不存在：${parsed.sheet}`, "error");
        return;
      }
      if (sheet.id !== activeSheetId) switchSheet(sheet.id);
    }
    const next = {
      anchor: { row: parsed.startRow, col: parsed.startCol },
      focus: { row: parsed.endRow, col: parsed.endCol },
    };
    selectionRef.current = next;
    setSelection(next);
  };

  // ---------------------------------------------------------------- 快捷键
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(target?.closest("input, textarea, [contenteditable='true']"));
      const meta = event.ctrlKey || event.metaKey;
      if (meta && (event.key === "z" || event.key === "Z")) {
        if (inEditable) return;
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (meta && (event.key === "y" || event.key === "Y")) {
        if (inEditable) return;
        event.preventDefault();
        redo();
        return;
      }
      if (meta && (event.key === "s" || event.key === "S")) {
        event.preventDefault();
        commitTitleNow();
        void flushSave();
        return;
      }
      // Batch 16：Ctrl/⌘+P 打开打印设置面板（面板内再次按下 = 直接打印）。
      if (meta && (event.key === "p" || event.key === "P")) {
        event.preventDefault();
        if (printOpen) void printSheet();
        else openPrintPanel();
        return;
      }
      if (meta && (event.key === "f" || event.key === "F")) {
        event.preventDefault();
        setFindOpen(true);
        setFilterOpen(false);
        setCfOpen(false);
        setValidationOpen(false);
        setChartDraft(null);
        setPivotOpen(false);
        return;
      }
      if (!inEditable && meta && (event.key === "b" || event.key === "B")) {
        event.preventDefault();
        toggleStyle("bold");
        return;
      }
      if (!inEditable && meta && (event.key === "i" || event.key === "I")) {
        event.preventDefault();
        toggleStyle("italic");
        return;
      }
      if (!inEditable && meta && (event.key === "u" || event.key === "U")) {
        event.preventDefault();
        toggleStyle("underline");
        return;
      }
      if (printOpen && !inEditable && printPreview && printPreview.pages.length) {
        // Batch 16：打印预览键盘翻页（←/→/PageUp/PageDown，Shift 一次 5 页，Home/End 首末页）。
        const nextPage = nextPrintPageIndex(printPage, printPreview.pages.length, event.key, event.shiftKey);
        if (nextPage !== printPage && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          setPrintPage(nextPage);
          return;
        }
      }
      if (event.key === "Escape") {
        if (formatPainterRef.current) setFormatPainter(null);
        else if (printOpen) setPrintOpen(false);
        else if (chartDraft) setChartDraft(null);
        else if (cfOpen) setCfOpen(false);
        else if (validationOpen) setValidationOpen(false);
        else if (pivotOpen) setPivotOpen(false);
        else if (filterOpen) setFilterOpen(false);
        else if (findOpen) setFindOpen(false);
        else if (menu) setMenu(null);
        else if (tabMenu) setTabMenu(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    undo,
    redo,
    findOpen,
    filterOpen,
    cfOpen,
    validationOpen,
    pivotOpen,
    chartDraft,
    menu,
    tabMenu,
    flushSave,
    commitTitleNow,
    activeSheet,
    activeComputed,
    printOpen,
    printPreview,
    printPage,
    openPrintPanel,
    printSheet,
  ]);

  // 关闭头部/标签页菜单
  useEffect(() => {
    if (!menu && !tabMenu) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".sh-head-menu-wrap, .sh-tab-menu")) return;
      setMenu(null);
      setTabMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu, tabMenu]);

  // 卸载前保存
  useEffect(() => {
    const beforeUnload = () => {
      void flushSave();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [flushSave]);

  // ---------------------------------------------------------------- 派生值
  const activeStats = useMemo(
    () => (activeSheet ? selectionStats(activeSheet, activeComputed, selection) : null),
    [activeSheet, activeComputed, selection],
  );

  const statusText = useMemo(() => {
    if (!activeStats || !activeStats.count) return "未选择数据";
    const parts: string[] = [];
    if (activeStats.numericCount) {
      parts.push(`求和 ${formatDisplayValue(activeStats.sum, "general")}`);
      parts.push(`平均 ${formatDisplayValue(Number(activeStats.average.toFixed(4)), "general")}`);
    }
    parts.push(`计数 ${activeStats.count}`);
    return parts.join(" · ");
  }, [activeStats]);

  const statusMetrics = useMemo<SheetStatusMetric[]>(() => {
    if (!activeStats || !activeStats.count) return [];
    const metrics: SheetStatusMetric[] = [];
    if (activeStats.numericCount > 0) {
      const sumStr = formatDisplayValue(Number(activeStats.sum.toFixed(6)), "general");
      const avgStr = formatDisplayValue(Number(activeStats.average.toFixed(4)), "general");
      metrics.push({ label: "求和", value: sumStr, raw: String(activeStats.sum) });
      metrics.push({ label: "平均", value: avgStr, raw: String(Number(activeStats.average.toFixed(6))) });
      if (activeStats.min !== null && activeStats.max !== null && activeStats.numericCount > 1) {
        metrics.push({
          label: "最小",
          value: formatDisplayValue(activeStats.min, "general"),
          raw: String(activeStats.min),
        });
        metrics.push({
          label: "最大",
          value: formatDisplayValue(activeStats.max, "general"),
          raw: String(activeStats.max),
        });
      }
      if (activeStats.numericCount !== activeStats.count) {
        metrics.push({ label: "数值计数", value: String(activeStats.numericCount), raw: String(activeStats.numericCount) });
      }
    }
    metrics.push({ label: "计数", value: String(activeStats.count), raw: String(activeStats.count) });
    return metrics;
  }, [activeStats]);

  const copyStatusMetric = useCallback(
    (metric: SheetStatusMetric) => {
      const text = metric.raw ?? metric.value;
      void navigator.clipboard
        ?.writeText(text)
        .then(() => notify(`已复制 ${metric.label}：${metric.value}`))
        .catch(() => notify(`${metric.label}：${metric.value}`));
    },
    [notify],
  );

  const activeStyle = activeSheet?.cells[activeCellRef]?.style;
  const rect = selectionRect(selection);
  const selectionRows = rect.endRow - rect.startRow + 1;
  const selectionCols = rect.endCol - rect.startCol + 1;

  /** Batch 16：打印区使用的设置（优先用服务端分页预览返回的已保存设置）。 */
  const printSetupForLayout = useMemo<PrintSetup | undefined>(() => {
    if (!activeSheet) return undefined;
    if (printPreview && printPreview.sheetId === activeSheet.id) return printPreview.printSetup;
    return activeSheet.printSetup;
  }, [activeSheet, printPreview]);

  /** 动态 `@page`（纸张 / 方向 / 页边距）；静态 sheets.css 里保留 A4 横向作为降级默认。 */
  const printPageCss = useMemo(() => buildPrintPageCss(printSetupForLayout), [printSetupForLayout]);

  /**
   * 打印/另存 PDF 专用静态表格：网格是虚拟滚动的，屏幕 DOM 里只有可见单元格，
   * 所以打印用独立的分页 <table> 渲染：每页重复顶端标题行 / 左端标题列，
   * 可选行列标题与页码；没有分页预览时退化为整张已用区域单页。
   */
  const printArea = useMemo(() => {
    if (!activeSheet) return null;
    const setup = resolvePrintSetup(printSetupForLayout);
    const previewMatches = Boolean(printPreview && printPreview.sheetId === activeSheet.id);
    const preview = previewMatches ? printPreview : null;
    const bounds = sheetPrintBounds(activeSheet);
    const fallbackPage = {
      pageIndex: 1,
      rowStart: 0,
      rowEnd: Math.max(0, bounds.rows - 1),
      colStart: 0,
      colEnd: Math.max(0, bounds.cols - 1),
      range: formatRangeRange({
        startRow: 0,
        startCol: 0,
        endRow: Math.max(0, bounds.rows - 1),
        endCol: Math.max(0, bounds.cols - 1),
      }),
      titleRows:
        setup.titles.rows > 0
          ? Array.from({ length: Math.min(setup.titles.rows, Math.max(0, bounds.rows - 1)) }, (_, index) => index)
          : [],
      titleCols:
        setup.titles.cols > 0
          ? Array.from({ length: Math.min(setup.titles.cols, Math.max(0, bounds.cols - 1)) }, (_, index) => index)
          : [],
      pageLabel: "第 1 / 1 页",
    };
    const pages = preview?.pages?.length ? preview.pages : [fallbackPage];
    const totalPages = preview?.pageCount ?? 1;
    const renderPage = (page: (typeof pages)[number], pageOffset: number): ReactElement => {
      const titleRows = page.titleRows;
      const titleCols = page.titleCols;
      const bodyRows: number[] = [];
      for (let row = page.rowStart; row <= page.rowEnd; row += 1) bodyRows.push(row);
      const bodyCols: number[] = [];
      for (let col = page.colStart; col <= page.colEnd; col += 1) bodyCols.push(col);
      const titleRowSetForPage = new Set(titleRows);
      const titleColSetForPage = new Set(titleCols);
      const visibleRows = [...titleRows, ...bodyRows];
      const visibleCols = [...titleCols, ...bodyCols];
      // 合并单元格：只渲染完整落在本页、且不跨「标题/主体」边界的合并区域。
      const spans = new Map<string, { rowSpan: number; colSpan: number }>();
      const covered = new Set<string>();
      for (const merge of activeSheet.merges ?? []) {
        const parsed = parseRangeInput(merge);
        if (!parsed) continue;
        const rowSpan = parsed.endRow - parsed.startRow + 1;
        const colSpan = parsed.endCol - parsed.startCol + 1;
        if (rowSpan < 2 && colSpan < 2) continue;
        if (!visibleRows.includes(parsed.startRow) || !visibleRows.includes(parsed.endRow)) continue;
        if (!visibleCols.includes(parsed.startCol) || !visibleCols.includes(parsed.endCol)) continue;
        const rowSectionMixed =
          rowSpan > 1 && titleRowSetForPage.has(parsed.startRow) !== titleRowSetForPage.has(parsed.endRow);
        const colSectionMixed =
          colSpan > 1 && titleColSetForPage.has(parsed.startCol) !== titleColSetForPage.has(parsed.endCol);
        if (rowSectionMixed || colSectionMixed) continue;
        spans.set(cellKey(parsed.startRow, parsed.startCol), { rowSpan, colSpan });
        for (let row = parsed.startRow; row <= parsed.endRow; row += 1) {
          for (let col = parsed.startCol; col <= parsed.endCol; col += 1) {
            if (row === parsed.startRow && col === parsed.startCol) continue;
            covered.add(cellKey(row, col));
          }
        }
      }
      const cellsForRow = (row: number): ReactElement[] => {
        const elements: ReactElement[] = [];
        for (const col of visibleCols) {
          const ref = cellKey(row, col);
          if (covered.has(ref)) continue;
          const cell = activeSheet.cells[ref];
          const span = spans.get(ref);
          elements.push(
            <td
              key={ref}
              className={titleColSetForPage.has(col) ? "sh-print-title-col" : undefined}
              {...(span && span.rowSpan > 1 ? { rowSpan: span.rowSpan } : {})}
              {...(span && span.colSpan > 1 ? { colSpan: span.colSpan } : {})}
              style={printCellCss(cell?.style)}
            >
              {cellDisplayText(cell, activeComputed[ref])}
            </td>,
          );
        }
        return elements;
      };
      const rowLine = (row: number, className?: string): ReactElement => (
        <tr key={`print-row-${row}`} className={className}>
          {setup.headers && <th className="sh-print-rownum" scope="row">{row + 1}</th>}
          {cellsForRow(row)}
        </tr>
      );
      const hasThead = setup.headers || titleRows.length > 0;
      return (
        <section className="sh-print-page" data-page={page.pageIndex} key={`print-page-${page.pageIndex}`}>
          <div className="sh-print-title">
            <h1>{item?.title || title || "表格"}</h1>
            <p>
              {activeSheet.name} · {bounds.totalRows} 行 × {bounds.totalCols} 列 · {page.pageLabel} · Heron 在线表格
            </p>
          </div>
          <table className="sh-print-table">
            {hasThead && (
              <thead>
                {setup.headers && (
                  <tr className="sh-print-colheads">
                    <th className="sh-print-corner" scope="col" />
                    {visibleCols.map((col) => (
                      <th
                        key={`print-col-${col}`}
                        className={titleColSetForPage.has(col) ? "sh-print-title-col" : undefined}
                        scope="col"
                      >
                        {colLabel(col)}
                      </th>
                    ))}
                  </tr>
                )}
                {titleRows.map((row) => rowLine(row, "sh-print-title-row"))}
              </thead>
            )}
            <tbody>
              {bodyRows.map((row) => rowLine(row))}
            </tbody>
          </table>
          {setup.pageNumbers && (
            <p className="sh-print-page-number">
              第 {pageOffset + 1} / {totalPages} 页
            </p>
          )}
        </section>
      );
    };
    return (
      <div
        className={printAreaClassNames(setup)}
        data-testid="sheets-print-area"
        aria-hidden
        style={printAreaStyle(setup) as CSSProperties}
      >
        <style>{printPageCss}</style>
        {pages.map((page, index) => renderPage(page, index))}
        {preview?.truncated && (
          <p className="sh-print-note">
            {preview.warnings.length ? preview.warnings.join("；") : "打印内容较大，仅预览部分分页"}
          </p>
        )}
        {!preview && bounds.truncated && (
          <p className="sh-print-note">
            内容较大，仅打印已用区域的前 {bounds.rows} 行 × {bounds.cols} 列；完整数据请导出 XLSX。
          </p>
        )}
      </div>
    );
  }, [activeSheet, activeComputed, item?.title, title, printPreview, printSetupForLayout, printPageCss]);

  if (loading) {
    return (
      <div className="office-editor">
        <div className="office-editor-head">
          <button type="button" className="office-btn ghost" onClick={onClose}>
            ← 返回
          </button>
          <div className="office-loading" role="status">
            <span className="office-spinner" aria-hidden />
            正在打开表格…
          </div>
        </div>
      </div>
    );
  }

  if (fatal || !workbook || !activeSheet) {
    return (
      <div className="office-editor">
        <div className="office-editor-head">
          <button type="button" className="office-btn ghost" onClick={onClose}>
            ← 返回
          </button>
        </div>
        <div className="office-empty">
          <span className="office-empty-icon">⚠️</span>
          <strong>无法打开表格</strong>
          <p>{fatal ?? "数据不存在或已被删除"}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="office-editor sh-editor" data-testid="sheets-editor">
      {/* 打印/另存 PDF 专用静态表格：屏幕隐藏，@media print 时替换网格显示。 */}
      {printArea}
      <div className="office-editor-head sh-editor-head">
        <button
          type="button"
          className="office-btn ghost"
          title="返回表格列表"
          onClick={() => {
            void flushSave();
            onClose();
          }}
        >
          ← 返回
        </button>
        <div className="office-editor-title">
          <span className="sh-editor-icon" aria-hidden>
            {item?.icon ?? "📊"}
          </span>
          <input
            value={title}
            maxLength={200}
            aria-label="表格标题"
            title="点击修改表格标题"
            onChange={(event) => changeTitle(event.target.value)}
            onBlur={commitTitleNow}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
          <span className="sh-editor-sheet-info" title="当前工作表信息">
            {sheetNames.length} 表 · {selectionRows}×{selectionCols} 选中
          </span>
        </div>
        <div className="office-editor-actions">
          <span className="sh-editor-busy">{busy ? "处理中…" : ""}</span>
          <div className="sh-head-menu-wrap">
            <button
              type="button"
              className="office-btn"
              title="导出表格"
              aria-haspopup="menu"
              aria-expanded={menu === "export"}
              onClick={() => setMenu(menu === "export" ? null : "export")}
            >
              导出 ▾
            </button>
            {menu === "export" && (
              <div className="office-menu sh-head-menu" role="menu">
                {(
                  [
                    ["xlsx", "Excel（.xlsx）"],
                    ["csv", "CSV（当前工作表）"],
                    ["tsv", "TSV（当前工作表）"],
                    ["html", "HTML 网页"],
                    ["json", "JSON 数据"],
                  ] as Array<[string, string]>
                ).map(([format, label]) => (
                  <button key={format} type="button" className="office-menu-item" role="menuitem" onClick={() => void exportFormat(format)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="office-btn" title="复制表格链接" onClick={() => void copyShareLink()}>
            分享
          </button>
          <div className="sh-head-menu-wrap">
            <button
              type="button"
              className="office-btn ghost icon"
              title="更多操作"
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={menu === "more"}
              onClick={() => setMenu(menu === "more" ? null : "more")}
            >
              ⋯
            </button>
            {menu === "more" && (
              <div className="office-menu sh-head-menu" role="menu">
                <button type="button" className="office-menu-item" role="menuitem" onClick={() => void toggleStar()}>
                  {item?.starred ? "★ 取消收藏" : "☆ 收藏"}
                </button>
                <button type="button" className="office-menu-item" role="menuitem" onClick={() => void duplicateCurrent()}>
                  复制表格
                </button>
                <div className="office-menu-sep" />
                <button type="button" className="office-menu-item danger" role="menuitem" onClick={() => void trashCurrent()}>
                  移入回收站
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <Toolbar
        sheet={activeSheet}
        selection={selection}
        activeStyle={activeStyle}
        canUndo={undoDepth > 0}
        canRedo={redoDepth > 0}
        isMergedSelection={isMergedSelection}
        filterActive={Boolean(activeFilter) || Boolean(activeSheet.autoFilter)}
        conditionalFormatCount={(activeSheet.conditionalFormats ?? []).length}
        validationCount={(activeSheet.validations ?? []).length}
        onUndo={undo}
        onRedo={redo}
        onToggleStyle={toggleStyle}
        onFontSize={setFontSize}
        onColor={setColor}
        onAlign={setAlign}
        onNumberFormat={setNumberFormat}
        onBorder={setBorder}
        onToggleMerge={toggleMerge}
        onInsertRow={insertRows}
        onDeleteRows={deleteRows}
        onInsertCol={insertCols}
        onDeleteCols={deleteCols}
        onFreeze={freezeCells}
        onSort={sortByActiveColumn}
        onOpenFind={() => {
          setFindOpen(true);
          setFilterOpen(false);
          setCfOpen(false);
          setValidationOpen(false);
          setChartDraft(null);
          setPivotOpen(false);
        }}
        onOpenFilter={openFilterPanel}
        onOpenChart={openAddChart}
        onOpenConditionalFormat={openConditionalFormatPanel}
        onOpenValidation={openValidationPanel}
        onOpenSparkline={() => {
          const focus = selectionRef.current.focus;
          openSparklineEditor(focus.row, focus.col);
        }}
        sparklineCount={(activeSheet.sparklines ?? []).length}
        onOpenPivot={openPivotPanel}
        pivotCount={(activeSheet.pivotTables ?? []).length}
        hasActiveNote={Boolean(activeCell?.note)}
        onOpenNote={() => {
          const focus = selectionRef.current.focus;
          openNoteCell(focus.row, focus.col);
        }}
        onPrint={openPrintPanel}
        onOpenImage={openImageDialog}
        onOpenSplit={openSplitDialog}
        onOpenDedupe={openDedupeDialog}
        onPasteSpecial={pasteSpecial}
        onOpenProtect={openProtectPanel}
        protectionActive={Boolean(activeProtection(activeSheet))}
        imageCount={(activeSheet.cellImages ?? []).length + (activeSheet.floatingImages ?? []).length}
        onApplyTableStyle={applyTableStyle}
        onRemoveTableStyle={removeTableStyle}
        tableRangeCount={(activeSheet.tableRanges ?? []).length}
        onOpenHistory={openHistoryPanel}
        onOpenFormulaAudit={openFormulaAudit}
        formulaIssueCount={auditResult?.issues.length ?? 0}
        onOpenComment={() => openCommentDialog()}
        onOpenComments={openCommentsPanel}
        commentCount={comments.length}
        unresolvedCommentCount={unresolvedComments}
        commentsOpen={commentsOpen}
        onOpenAi={openAiPanel}
        aiOpen={aiOpen}
        formatPainterMode={formatPainter?.mode ?? "none"}
        onFormatPainterClick={() => captureFormatPainter(false)}
        onFormatPainterDoubleClick={() => captureFormatPainter(true)}
        onToggleWrap={toggleWrap}
        onValign={setValign}
      />

      <FormulaBar
        nameValue={nameValue}
        formulaValue={formulaValue}
        editing={Boolean(editing)}
        onNameCommit={handleNameCommit}
        onFormulaCaretChange={setFormulaCaret}
        onFormulaChange={(value, caretPos) => {
          if (caretPos !== undefined) setFormulaCaret(caretPos);
          if (editing) editDraftChange(value);
          else {
            const focus = selectionRef.current.focus;
            startEdit(focus.row, focus.col, "formula", value);
          }
        }}
        onFormulaCommit={(move) => commitEdit(move)}
        onFormulaCancel={cancelEdit}
      />

      {activeFilter && (
        <div className="sh-filter-banner" data-testid="sheets-filter-banner">
          <span>
            {activeFilterView ? `筛选视图《${activeFilterView.name}》：` : "筛选："}
            {filterConditionCount(activeFilter) > 1
              ? `${filterConditionCount(activeFilter)} 列条件（${filterLogicOf(activeFilter) === "or" ? "OR" : "AND"}）· ${filterConditionSummary(activeFilter)}`
              : `第 ${colLabel(filterConditionList(activeFilter)[0]?.column ?? activeFilter.column)} 列，${filterConditionSummary(activeFilter)}`}
            {filteredRows ? ` · 隐藏 ${filteredRows.size} 行` : ""}
          </span>
          {activeFilterView ? (
            <button
              type="button"
              className="office-btn ghost"
              data-testid="sheets-filter-view-exit"
              onClick={exitFilterView}
            >
              退出视图
            </button>
          ) : (
            <button type="button" className="office-btn ghost" data-testid="sheets-filter-clear-banner" onClick={clearFilter}>
              清除筛选
            </button>
          )}
        </div>
      )}

      {activeProtection(activeSheet) && (
        <div className="sh-protection-banner" data-testid="sheets-protection-banner">
          <span>
            🔒 {protectionSummary(activeSheet)}
            {sheetUnlocked(activeSheet, unlockedSheetIds) ? "（本次会话已解锁）" : ""}
          </span>
          {protectionHasPassword(activeSheet) && !sheetUnlocked(activeSheet, unlockedSheetIds) && (
            <button
              type="button"
              className="office-btn ghost"
              data-testid="sheet-unlock-open"
              onClick={() => openUnlockDialog(activeSheet, "structure")}
            >
              输入密码解锁
            </button>
          )}
          <button type="button" className="office-btn ghost" data-testid="sheets-protection-clear" onClick={clearProtection}>
            解除保护
          </button>
        </div>
      )}

      {hiddenStats && (hiddenStats.hiddenRows > 0 || hiddenStats.hiddenCols > 0) && (
        <div className="sh-hidden-notice" data-testid="sheet-hidden-notice">
          <span>
            👁 隐藏 {hiddenStats.hiddenRows} 行 / {hiddenStats.hiddenCols} 列
            {hiddenStats.collapsedRows || hiddenStats.collapsedCols
              ? `（其中分组折叠 ${hiddenStats.collapsedRows} 行 / ${hiddenStats.collapsedCols} 列）`
              : ""}
            · 可见 {hiddenStats.visibleRows} 行 × {hiddenStats.visibleCols} 列
          </span>
          <button type="button" className="office-btn ghost" data-testid="sheet-unhide-all" onClick={unhideAll}>
            显示全部
          </button>
        </div>
      )}

      <div className="sh-editor-body" ref={gridHostRef}>
        <Grid
          sheet={activeSheet}
          sheetNames={sheetNames}
          computed={activeComputed}
          allComputed={computed}
          unlocked={sheetUnlocked(activeSheet, unlockedSheetIds)}
          selection={selection}
          editing={editing}
          filteredRows={effectiveHiddenRows}
          hiddenCols={hiddenCols}
          conditionalMatches={customMatches}
          onSelectionChange={(next) => {
            selectionRef.current = next;
            setSelection(next);
            if (editingRef.current) {
              editingRef.current = null;
              setEditing(null);
            }
            if (formatPainterRef.current) {
              applyFormatPainterToRect(selectionRect(next));
            }
          }}
          onStartEdit={startEdit}
          onEditDraftChange={editDraftChange}
          onCommitEdit={commitEdit}
          onCancelEdit={cancelEdit}
          formulaCaret={formulaCaret}
          onFormulaCaretChange={setFormulaCaret}
          onInsertRow={insertRows}
          onDeleteRows={deleteRows}
          onInsertCol={insertCols}
          onDeleteCols={deleteCols}
          onSortColumn={sortSpecificColumn}
          onFreeze={freezeCells}
          onDeleteSelection={deleteSelection}
          buildCopyText={buildCopyText}
          onPasteText={pasteText}
          onCopySelection={rememberCopySource}
          onPasteFromMenu={pasteFromMenu}
          hasInternalClipboard={internalClipboardReady}
          onFillRange={fillSelection}
          onOpenNote={openNoteCell}
          onClearNote={clearNoteCell}
          onColumnResize={resizeColumn}
          onRowResize={resizeRow}
          onChartDoubleClick={(sheetId, chart) => openEditChart(sheetId, chart.id)}
          onSetCellValue={setCellValue}
          onInsertSparkline={openSparklineEditor}
          onDeleteSparkline={removeSparklineById}
          onHideRows={hideRows}
          onHideCols={hideCols}
          onUnhideAll={unhideAll}
          onGroupSelection={groupSelection}
          onUngroupAll={ungroupAll}
          onToggleGroup={toggleGroup}
          onSelectChart={(sheetId, chart) => openEditChart(sheetId, chart.id)}
          onPreviewImage={(url) => setImagePreview(url)}
          onMoveFloatingImage={moveFloatingImage}
          onResizeFloatingImage={resizeFloatingImage}
          onDeleteFloatingImage={(imageId) => removeFloatingImage(imageId)}
          onPasteSpecial={(kind) => pasteSpecial(kind)}
          commentMarks={commentMarks}
          commentHighlight={commentHighlightRect}
          onOpenComments={openCommentsPanel}
          onCommentAt={openCommentDialogAt}
          filterHeader={headerFilterRegion ?? null}
          onFilterButton={openHeaderFilter}
        />
        <FindReplace
          open={findOpen}
          query={findQuery}
          replacement={findReplacement}
          hits={findHits}
          activeIndex={findIndex}
          caseSensitive={findCaseSensitive}
          regex={findRegex}
          wholeCell={findWholeCell}
          rangeText={findRange}
          matchCount={findMatchCount}
          error={findError}
          truncated={findTruncated}
          onQueryChange={setFindQuery}
          onReplacementChange={setFindReplacement}
          onCaseSensitiveChange={setFindCaseSensitive}
          onRegexChange={setFindRegex}
          onWholeCellChange={setFindWholeCell}
          onRangeChange={setFindRange}
          onPrev={() => setFindIndex((current) => (findHits.length ? (current - 1 + findHits.length) % findHits.length : 0))}
          onNext={() => setFindIndex((current) => (findHits.length ? (current + 1) % findHits.length : 0))}
          onGoTo={(hit) => {
            const index = findHits.findIndex((entry) => entry.sheetId === hit.sheetId && entry.ref === hit.ref);
            if (index >= 0) setFindIndex(index);
            goToHit(hit);
          }}
          onReplaceOne={replaceOne}
          onReplaceAll={replaceAll}
          onClose={() => setFindOpen(false)}
        />
      </div>

      <SheetTabs
        sheets={workbook.sheets}
        activeId={activeSheet.id}
        renamingId={renamingTabId}
        renameDraft={tabDraft}
        statusText={statusText}
        statusMetrics={statusMetrics}
        onCopyMetric={copyStatusMetric}
        saveText={saveText}
        revision={serverRevision}
        onOpenHidden={() => setHiddenOpen(true)}
        onSwitch={switchSheet}
        onAdd={addTab}
        onRenameStart={beginRenameTab}
        onRenameDraft={setTabDraft}
        onRenameCommit={commitRenameTab}
        onRenameCancel={() => setRenamingTabId(null)}
        onContextMenu={(sheetId, x, y) => setTabMenu({ sheetId, x, y })}
        onReorder={reorderTab}
      />

      <PrintPanel
        open={printOpen}
        sheetName={activeSheet.name}
        sheet={activeSheet}
        computed={activeComputed}
        setup={printDraft}
        selectionRange={selectionLabel(selection)}
        preview={printPreview && printPreview.sheetId === activeSheet.id ? printPreview : null}
        previewBusy={printPreviewBusy}
        previewError={printPreviewError}
        currentPage={printPage}
        printBusy={printBusy}
        onSetupChange={setPrintDraft}
        onUseSelectionArea={useSelectionPrintArea}
        onPreview={() => void previewPrint()}
        onPrint={() => void printSheet()}
        onReset={resetPrintSetup}
        onPageChange={(index) => setPrintPage(Math.max(0, index))}
        onClose={() => setPrintOpen(false)}
      />

      {commentsOpen && (
        <CommentsPanel
          threads={comments}
          max={commentsMax}
          tabName={activeSheet.name}
          unresolved={unresolvedComments}
          notify={notify}
          onClose={() => setCommentsOpen(false)}
          onLocate={locateComment}
          onReply={replyToComment}
          onResolve={(commentId, resolved) => void setCommentResolved(commentId, resolved)}
          onDelete={(commentId) => void removeCommentThread(commentId)}
          onRefresh={() => void refreshComments()}
        />
      )}

      {commentDraft && (
        <CommentDialog
          refLabel={commentDraft.ref}
          body={commentDraft.body}
          busy={commentBusy}
          error={commentDraft.error}
          notify={notify}
          attachments={commentDraft.attachments}
          onAttachmentsChange={(attachments) =>
            setCommentDraft((current) => (current ? { ...current, attachments, error: undefined } : current))
          }
          onChange={(body) => setCommentDraft((current) => (current ? { ...current, body, error: undefined } : current))}
          onSubmit={() => void submitComment()}
          onClose={() => setCommentDraft(null)}
        />
      )}

      {aiOpen && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="表格 AI 助手"
          data-testid="sheets-ai"
          onClick={() => setAiOpen(false)}
        >
          <div className="office-modal sh-ai-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>表格 AI 助手</strong>
              <button
                type="button"
                className="office-btn ghost icon"
                aria-label="关闭 AI 面板"
                data-testid="sheets-ai-close"
                onClick={() => setAiOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <div className="sh-ai-actions" role="group" aria-label="AI 动作">
                {SHEETS_AI_ACTION_OPTIONS.map((option) => (
                  <button
                    key={option.action}
                    type="button"
                    className="office-btn sh-ai-action"
                    data-testid={`sheets-ai-${option.action}`}
                    title={option.hint}
                    disabled={aiLoading}
                    onClick={() => void runAi(option.action)}
                  >
                    <span aria-hidden>{option.icon}</span> {option.label}
                  </button>
                ))}
              </div>
              <div className="sh-ai-exec-actions" role="group" aria-label="执行动作">
                <button
                  type="button"
                  className="office-btn sh-ai-exec"
                  data-testid="sheets-ai-clean-execute"
                  title="对区域执行确定性清洗（去首尾空格/合并空格/去不可见字符/全角转半角/数字文本/日期），不调用模型"
                  disabled={cleanBusy || aiLoading}
                  onClick={() => void executeClean()}
                >
                  🧼 执行清洗
                </button>
                <label className="sh-ai-inline-check">
                  <input
                    type="checkbox"
                    data-testid="sheets-ai-clean-percent"
                    checked={cleanPercent}
                    onChange={(event) => setCleanPercent(event.target.checked)}
                  />
                  <span>百分比文本转小数</span>
                </label>
                <button
                  type="button"
                  className="office-btn sh-ai-exec"
                  data-testid="sheets-ai-chart"
                  title="AI 分析区域并推荐图表（无可用模型时按首行表头 + 数值列确定性推荐），一键调用图表创建端点"
                  disabled={chartBusy || aiLoading}
                  onClick={() => void generateChartFromSelection()}
                >
                  📊 生成图表
                </button>
                <button
                  type="button"
                  className="office-btn sh-ai-exec"
                  data-testid="sheets-ai-format-suggest"
                  title="AI 分析区域数据并建议条件格式规则（数值高/低值、数据条、重复值；无可用模型时确定性规则兜底），可预览后全部/逐条应用"
                  disabled={formatSuggestBusy || aiLoading || formatApplyBusy}
                  onClick={() => void suggestConditionalFormatRules()}
                >
                  🎨 条件格式建议
                </button>
              </div>
              <div className="sh-ai-fields">
                <label className="office-field">
                  <span>区域（分析这里的数据，留空用已用区域）</span>
                  <input
                    className="office-input"
                    data-testid="sheets-ai-range"
                    value={aiRange}
                    placeholder="例如 A1:D20"
                    maxLength={200}
                    onChange={(event) => setAiRange(event.target.value)}
                  />
                </label>
                <label className="office-field">
                  <span>公式（解释公式用，可留空）</span>
                  <input
                    className="office-input"
                    data-testid="sheets-ai-formula"
                    value={aiFormula}
                    placeholder="例如 =SUM(A1:A10)"
                    maxLength={1000}
                    onChange={(event) => setAiFormula(event.target.value)}
                  />
                </label>
              </div>
              <label className="office-field">
                <span>可选指令（例如「只列 3 条」「按月份分组」）</span>
                <input
                  className="office-input"
                  data-testid="sheets-ai-instruction"
                  value={aiInstruction}
                  maxLength={MAX_AI_INSTRUCTION}
                  placeholder="告诉 AI 额外要求（可留空）"
                  onChange={(event) => setAiInstruction(event.target.value)}
                />
              </label>
              <p className="office-hint">
                使用「设置 → 模型」里已配置的服务商；AI 只读取当前数据、不修改工作簿、不推进 revision。
                区域最多分析 500 行 × 20 列（超出自动截断）。「执行清洗」不调用模型、直接写入工作簿
                （可撤销/用版本恢复）；「生成图表」在 AI 不可用时自动使用确定性推荐并调用图表创建端点。
              </p>
              {aiLoading ? (
                <div className="sh-ai-loading" data-testid="sheets-ai-loading" role="status">
                  <span className="office-spinner" aria-hidden />
                  正在调用已配置的模型生成中…（通常需要几秒）
                </div>
              ) : null}
              {cleanBusy ? (
                <div className="sh-ai-loading" data-testid="sheets-ai-clean-loading" role="status">
                  <span className="office-spinner" aria-hidden />
                  正在按确定性规则清洗选中区域…
                </div>
              ) : null}
              {chartBusy ? (
                <div className="sh-ai-loading" data-testid="sheets-ai-chart-loading" role="status">
                  <span className="office-spinner" aria-hidden />
                  正在分析数据并生成图表…
                </div>
              ) : null}
              {formatSuggestBusy ? (
                <div className="sh-ai-loading" data-testid="sheets-ai-format-loading" role="status">
                  <span className="office-spinner" aria-hidden />
                  正在分析数据并生成条件格式建议…
                </div>
              ) : null}
              {formatApplyBusy ? (
                <div className="sh-ai-loading" data-testid="sheets-ai-format-applying" role="status">
                  <span className="office-spinner" aria-hidden />
                  正在应用条件格式规则…
                </div>
              ) : null}
              {aiError ? (
                <div className="sh-ai-error" data-testid="sheets-ai-error" role="alert">
                  {aiError}
                </div>
              ) : null}
              {cleanReport ? (
                <div className="sh-ai-result sh-ai-clean-report" data-testid="sheets-ai-clean-report">
                  <div className="sh-ai-result-meta">
                    🧼 清洗完成：{cleanReport.sheetName}!{cleanReport.range} · 变更 {cleanReport.cellsChanged} 个单元格 ·
                    跳过 {cleanReport.skipped} 个（公式/错误值/非文本）· revision {cleanReport.revision}
                  </div>
                  <div className="sh-ai-clean-ops" data-testid="sheets-ai-clean-ops">
                    {cleanReport.operations.length
                      ? cleanReport.operations.map((operation) => `${operation.label} ${operation.count}`).join("、")
                      : "没有命中的清洗规则"}
                  </div>
                  <div className="sh-ai-clean-preview" data-testid="sheets-ai-clean-preview">
                    {cleanReport.preview.slice(0, 8).map((change) => (
                      <div key={change.ref} className="sh-ai-clean-row">
                        <code>{change.ref}</code>
                        <span className="sh-ai-clean-before">{JSON.stringify(change.before)}</span>
                        <span aria-hidden>→</span>
                        <span className="sh-ai-clean-after">{JSON.stringify(change.after)}</span>
                      </div>
                    ))}
                    {cleanReport.preview.length === 0 && <span className="office-hint">没有需要清洗的内容</span>}
                  </div>
                  {cleanReport.previewTruncated > 0 && (
                    <p className="office-hint">
                      另有 {cleanReport.previewTruncated} 个变更未列出；变更超过 200 条时请用「版本」面板恢复。
                    </p>
                  )}
                </div>
              ) : null}
              {chartSuggestion ? (
                <div className="sh-ai-result sh-ai-chart-result" data-testid="sheets-ai-chart-result">
                  <div className="sh-ai-result-meta">
                    📊 已生成{SUGGESTED_CHART_TYPE_LABELS[chartSuggestion.type] ?? chartSuggestion.type}
                    《{chartSuggestion.title}》 · 区域 {chartSuggestion.range} ·{" "}
                    {chartSuggestion.source === "ai" ? "AI 推荐" : "确定性规则推荐"}
                  </div>
                  {(chartSuggestion.xAxis || chartSuggestion.yAxis) && (
                    <div className="office-hint">
                      轴标题：{[chartSuggestion.xAxis, chartSuggestion.yAxis].filter(Boolean).join(" / ")}
                    </div>
                  )}
                  {chartNote && (
                    <p className="office-hint" data-testid="sheets-ai-chart-note">
                      {chartNote}
                    </p>
                  )}
                </div>
              ) : null}
              {formatSuggestions ? (
                <div className="sh-ai-result sh-ai-format-result" data-testid="sheets-ai-format-result">
                  <div className="sh-ai-result-meta">
                    🎨 条件格式建议 · {formatSuggestions.length} 条 ·{" "}
                    <span data-testid="sheets-ai-format-source">
                      {formatSuggestionFromAi ? "AI 建议" : "确定性规则建议"}
                    </span>
                  </div>
                  {formatSuggestionNote && (
                    <p className="office-hint" data-testid="sheets-ai-format-note">
                      {formatSuggestionNote}
                    </p>
                  )}
                  <ul className="sh-ai-format-list" data-testid="sheets-ai-format-list">
                    {formatSuggestions.map((suggestion, index) => (
                      <li
                        key={`${suggestion.range}-${index}`}
                        className="sh-ai-format-item"
                        data-testid="sheets-ai-format-item"
                      >
                        <div className="sh-ai-format-item-main">
                          <code>{suggestion.range}</code>
                          <strong>{conditionalFormatRuleSummaryText(suggestion.rule)}</strong>
                          <span className="office-hint">{conditionalFormatStyleSummary(suggestion.rule)}</span>
                          {suggestion.reason && (
                            <span className="sh-ai-format-reason" data-testid="sheets-ai-format-reason">
                              {suggestion.reason}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="office-btn ghost"
                          data-testid="sheets-ai-format-apply-one"
                          disabled={formatApplyBusy}
                          title="只应用这一条条件格式"
                          onClick={() => void applyFormatSuggestions([suggestion])}
                        >
                          应用此条
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {aiResult ? (
                <div className="sh-ai-result" data-testid="sheets-ai-result">
                  <div className="sh-ai-result-meta">
                    {SHEETS_AI_ACTION_OPTIONS.find((option) => option.action === aiResult.action)?.label ?? aiResult.action} ·
                    模型：{aiResult.model}
                    {aiResult.sheetName ? ` · ${aiResult.sheetName}` : ""}
                    {aiResult.range ? `!${aiResult.range}` : ""}
                    {aiResult.truncated ? " · 区域已截断到 500×20" : ""}
                  </div>
                  <div
                    className="sh-ai-result-body"
                    data-testid="sheets-ai-preview"
                    dangerouslySetInnerHTML={{ __html: renderAiMarkdownHtml(aiResult.text) }}
                  />
                </div>
              ) : null}
            </div>
            <div className="office-modal-foot">
              <button
                type="button"
                className="office-btn primary"
                data-testid="sheets-ai-insert"
                disabled={!aiResult || aiLoading || aiResult.action !== "suggestFormula"}
                title="把 AI 生成的公式插入当前选区左上角单元格（仅「生成公式」可用）"
                onClick={insertAiFormula}
              >
                插入公式到当前单元格
              </button>
              <button
                type="button"
                className="office-btn"
                data-testid="sheets-ai-copy"
                disabled={!aiResult}
                onClick={() => void copyAiResult()}
              >
                复制
              </button>
              <button
                type="button"
                className="office-btn"
                data-testid="sheets-ai-clean-undo"
                disabled={!cleanReport || !cleanReport.cellsChanged || cleanReport.previewTruncated > 0}
                title={
                  cleanReport && cleanReport.previewTruncated > 0
                    ? "变更超过 200 条：请用「版本」面板恢复应用前的快照"
                    : "用清洗前的前值写回（撤销本次清洗）"
                }
                onClick={undoClean}
              >
                撤销清洗
              </button>
              <button
                type="button"
                className="office-btn primary"
                data-testid="sheets-ai-format-apply-all"
                disabled={!formatSuggestions?.length || formatApplyBusy}
                title="把预览里的全部条件格式建议一次性应用到工作表（最多 10 条，一次 revision）"
                onClick={() => formatSuggestions && void applyFormatSuggestions(formatSuggestions)}
              >
                全部应用
              </button>
              <span className="office-toolbar-spacer" />
              <button type="button" className="office-btn ghost" onClick={() => setAiOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {filterMenu && headerFilterRegion && (
        <FilterDropdown
          key={`${headerFilterRegion.range}:${filterMenu.column}`}
          sheet={activeSheet}
          computed={activeComputed}
          region={headerFilterRegion}
          column={filterMenu.column}
          filter={activeFilter}
          activeViewName={activeFilterView?.name}
          position={filterMenu.position}
          protectedSheet={headerFilterSortBlocked}
          busy={filterMenuBusy}
          error={filterMenuError}
          onSort={sortFromHeaderFilter}
          onApplyFilter={(next) => applyHeaderFilter(next, filterMenu.column)}
          onClear={() => applyHeaderFilter(undefined, filterMenu.column)}
          onExitView={exitFilterViewFromMenu}
          onDisableRegion={() => {
            setFilterMenu(null);
            disableHeaderFilterRegion();
          }}
          onClose={() => setFilterMenu(null)}
        />
      )}

      {filterOpen && filterDraft && (
        <div className="sh-popover sh-filter-popover" role="dialog" aria-label="筛选" data-testid="sheets-filter-panel">
          <div className="sh-popover-head">
            <strong>筛选</strong>
            <button type="button" className="office-btn ghost icon" aria-label="关闭筛选面板" onClick={() => setFilterOpen(false)}>
              ✕
            </button>
          </div>
          <div className="sh-popover-body">
            {hiddenStats && (hiddenStats.hiddenRows > 0 || hiddenStats.hiddenCols > 0) && (
              <p className="office-hint" data-testid="sheet-filter-hidden-hint">
                当前工作表有隐藏的 {hiddenStats.hiddenRows} 行 / {hiddenStats.hiddenCols} 列（含分组折叠）。隐藏是视图状态：
                筛选只隐藏数据行；CSV/TSV 导出会跳过隐藏行列并在 <code>X-Export-Warnings</code> 提示，XLSX 会保留隐藏与大纲。
              </p>
            )}
            <div className="sh-filter-views" data-testid="sheets-filter-views">
              <label className="office-field">
                <span>筛选视图</span>
                <select
                  className="office-select"
                  aria-label="选择筛选视图"
                  value={activeSheet.activeFilterViewId ?? ""}
                  onChange={(event) => applyFilterViewById(event.target.value)}
                >
                  <option value="">（不使用视图，显示工作表筛选）</option>
                  {(activeSheet.filterViews ?? []).map((view) => (
                    <option key={view.id} value={view.id}>
                      {view.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="sh-filter-view-actions">
                <input
                  className="office-input"
                  aria-label="筛选视图名称"
                  placeholder="视图名称"
                  value={filterViewName}
                  onChange={(event) => setFilterViewName(event.target.value)}
                />
                <button
                  type="button"
                  className="office-btn"
                  data-testid="sheet-save-filter-view"
                  onClick={saveAsFilterView}
                >
                  另存为视图
                </button>
                {activeFilterView && (
                  <>
                    <button
                      type="button"
                      className="office-btn"
                      data-testid="sheet-rename-filter-view"
                      onClick={renameActiveFilterView}
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className="office-btn"
                      data-testid="sheet-delete-filter-view"
                      onClick={removeActiveFilterView}
                    >
                      删除视图
                    </button>
                    <button
                      type="button"
                      className="office-btn"
                      data-testid="sheet-exit-filter-view"
                      onClick={exitFilterView}
                    >
                      退出视图
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="sh-header-filter-toggle" data-testid="sheet-header-filter-toggle">
              <span className="sh-filter-values-title">表头筛选按钮</span>
              <div className="sh-header-filter-actions">
                <button
                  type="button"
                  className="office-btn"
                  data-testid="sheet-header-filter-enable"
                  disabled={Boolean(activeSheet.autoFilter)}
                  title="在当前区域首行各列显示筛选按钮（升序/降序/按值/文本筛选）"
                  onClick={enableHeaderFilterRegion}
                >
                  显示筛选按钮
                </button>
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="sheet-header-filter-disable"
                  disabled={!activeSheet.autoFilter}
                  onClick={disableHeaderFilterRegion}
                >
                  关闭
                </button>
              </div>
              <span className="office-hint">
                {activeSheet.autoFilter
                  ? `当前筛选区域：${activeSheet.autoFilter}（表头单元格右侧显示 ▾ 按钮）`
                  : "启用后区域首行各列显示 ▾ 筛选按钮，可直接按值/文本筛选并升序降序。"}
              </span>
            </div>
            <label className="office-field">
              <span>区域</span>
              <input
                className="office-input"
                value={filterDraft.range}
                onChange={(event) => setFilterDraft({ ...filterDraft, range: event.target.value })}
              />
            </label>
            {/* Batch 12：多列条件叠加 — 条件列表（列名 + 摘要 + 删除）、AND/OR 切换。 */}
            <div className="sh-filter-draft-conditions" data-testid="sheet-filter-panel-conditions">
              <div className="sh-filter-conditions-head">
                <span className="sh-filter-values-title">
                  筛选条件（{filterDraftConditions(filterDraft).length}）
                </span>
                <label className="sh-filter-logic">
                  <span>逻辑</span>
                  <select
                    className="office-select"
                    data-testid="sheet-filter-panel-logic"
                    value={filterDraft.logic}
                    onChange={(event) =>
                      setFilterDraft({ ...filterDraft, logic: event.target.value === "or" ? "or" : "and" })
                    }
                  >
                    <option value="and">AND 全部满足</option>
                    <option value="or">OR 任一满足</option>
                  </select>
                </label>
              </div>
              {filterDraftConditions(filterDraft).length === 0 ? (
                <span className="office-hint">还没有条件：在下方选列与值后点「应用」</span>
              ) : (
                <ul className="sh-filter-condition-list">
                  {filterDraftConditions(filterDraft).map((condition) => (
                    <li
                      key={`${condition.column}-${filterConditionLabel(condition)}`}
                      className={`sh-filter-condition ${condition.column === filterDraft.column ? "editing" : ""}`}
                      data-testid="sheet-filter-panel-condition"
                    >
                      <button
                        type="button"
                        className="office-btn ghost sh-filter-condition-edit"
                        title="切换到该列继续编辑"
                        onClick={() => switchFilterDraftColumn(condition.column)}
                      >
                        {filterConditionLabel(condition)}
                      </button>
                      <button
                        type="button"
                        className="office-btn ghost icon"
                        data-testid="sheet-filter-panel-remove"
                        aria-label={`删除第 ${colLabel(condition.column)} 列条件`}
                        onClick={() =>
                          setFilterDraft((draft) => {
                            if (!draft) return draft;
                            const remaining = filterDraftConditions(draft).filter(
                              (entry) => entry.column !== condition.column,
                            );
                            const cleared = draft.column === condition.column;
                            return {
                              ...draft,
                              ...(cleared ? { values: [], hideEmpty: false, text: null } : {}),
                              conditions: remaining.filter((entry) => entry.column !== draft.column),
                            };
                          })
                        }
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className="office-field">
              <span>编辑列（在下方勾选/设置该列条件）</span>
              <input
                className="office-input"
                type="number"
                min={1}
                max={activeSheet.colCount}
                value={filterDraft.column + 1}
                onChange={(event) => switchFilterDraftColumn(Number(event.target.value) - 1)}
              />
            </label>
            {filterDraft.text && (
              <p className="office-hint" data-testid="sheet-filter-panel-text">
                第 {colLabel(filterDraft.column)} 列还有文本条件：
                {filterDraft.text.operator === "contains"
                  ? "包含"
                  : filterDraft.text.operator === "notContains"
                    ? "不包含"
                    : filterDraft.text.operator === "beginsWith"
                      ? "开头是"
                      : "结尾是"}
                「{filterDraft.text.value}」（由表头筛选下拉设置，应用时保留）
              </p>
            )}
            <div className="sh-filter-values">
              <span className="sh-filter-values-title">
                第 {colLabel(filterDraft.column)} 列显示的值
                {filterCandidateValues.length ? `（${filterCandidateValues.length}）` : ""}
              </span>
              {filterCandidateValues.length === 0 && <span className="office-hint">当前列没有可选值</span>}
              {filterCandidateValues.map((value) => {
                const checked = filterDraft.values.includes(value);
                return (
                  <label key={value} className="sh-filter-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setFilterDraft({
                          ...filterDraft,
                          values: checked
                            ? filterDraft.values.filter((item) => item !== value)
                            : [...filterDraft.values, value],
                        })
                      }
                    />
                    <span>{value}</span>
                  </label>
                );
              })}
            </div>
            <label className="sh-filter-check">
              <input
                type="checkbox"
                checked={filterDraft.hideEmpty}
                onChange={(event) => setFilterDraft({ ...filterDraft, hideEmpty: event.target.checked })}
              />
              <span>隐藏空单元格所在行</span>
            </label>
            <p className="office-hint">
              筛选只影响当前视图，不会修改单元格数据；Batch 12 支持多列条件叠加（AND 全部满足 / OR 任一满足），
              可用「表头筛选按钮」逐列添加、也可在面板里切换列编辑。
            </p>
          </div>
          <div className="sh-popover-foot">
            <button type="button" className="office-btn" data-testid="sheet-filter-panel-clear-all" onClick={clearFilter}>
              清除全部
            </button>
            <button
              type="button"
              className="office-btn"
              onClick={() => setFilterDraft({ ...filterDraft, values: [...filterCandidateValues] })}
            >
              全选本列
            </button>
            <button type="button" className="office-btn primary" onClick={() => applyFilter(filterDraft)}>
              应用
            </button>
          </div>
        </div>
      )}

      {cfOpen && cfDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="条件格式"
          onClick={() => setCfOpen(false)}
        >
          <div
            className="office-modal sh-cf-modal"
            data-testid="sheets-conditional-format-panel"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="office-modal-head">
              <strong>条件格式</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭条件格式对话框" onClick={() => setCfOpen(false)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>应用区域</span>
                <input
                  className="office-input"
                  value={cfDraft.range}
                  placeholder="例如 A1:D20"
                  onChange={(event) => setCfDraft({ ...cfDraft, range: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>规则</span>
                <select
                  className="office-select"
                  data-testid="sheet-cf-rule-type"
                  value={cfDraft.type}
                  onChange={(event) => setCfDraft({ ...cfDraft, type: event.target.value as ConditionalRuleType })}
                >
                  <option value="cellIs">单元格数值比较</option>
                  <option value="textContains">文本包含</option>
                  <option value="duplicate">重复值</option>
                  <option value="dataBar">数据条</option>
                  <option value="colorScale">色阶</option>
                  <option value="iconSet">图标集</option>
                  <option value="rank">前/后 N 项</option>
                  <option value="custom">自定义公式</option>
                </select>
              </label>
              {cfDraft.type === "cellIs" && (
                <div className="sh-cf-row">
                  <select
                    className="office-select"
                    aria-label="比较方式"
                    value={cfDraft.operator}
                    onChange={(event) => setCfDraft({ ...cfDraft, operator: event.target.value as ConditionalOperator })}
                  >
                    {CONDITIONAL_OPERATORS.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="office-input"
                    type="number"
                    aria-label="比较值"
                    placeholder="值"
                    value={cfDraft.value1}
                    onChange={(event) => setCfDraft({ ...cfDraft, value1: event.target.value })}
                  />
                  {(cfDraft.operator === "between" || cfDraft.operator === "notBetween") && (
                    <input
                      className="office-input"
                      type="number"
                      aria-label="上限"
                      placeholder="上限"
                      value={cfDraft.value2}
                      onChange={(event) => setCfDraft({ ...cfDraft, value2: event.target.value })}
                    />
                  )}
                </div>
              )}
              {cfDraft.type === "textContains" && (
                <label className="office-field">
                  <span>包含文本</span>
                  <input
                    className="office-input"
                    value={cfDraft.text}
                    placeholder="例如 完成"
                    onChange={(event) => setCfDraft({ ...cfDraft, text: event.target.value })}
                  />
                </label>
              )}
              {cfDraft.type === "dataBar" && (
                <div data-testid="sheet-cf-databar-fields">
                  <div className="sh-cf-row">
                    <input
                      className="office-input"
                      data-testid="sheet-cf-databar-min"
                      aria-label="数据条最小值"
                      placeholder="最小 auto/0/10%"
                      value={cfDraft.min}
                      onChange={(event) => setCfDraft({ ...cfDraft, min: event.target.value })}
                    />
                    <input
                      className="office-input"
                      data-testid="sheet-cf-databar-max"
                      aria-label="数据条最大值"
                      placeholder="最大 auto/100/10%"
                      value={cfDraft.max}
                      onChange={(event) => setCfDraft({ ...cfDraft, max: event.target.value })}
                    />
                  </div>
                  <div className="sh-cf-row">
                    <select
                      className="office-select"
                      data-testid="sheet-cf-databar-direction"
                      aria-label="数据条方向"
                      value={cfDraft.direction}
                      onChange={(event) =>
                        setCfDraft({ ...cfDraft, direction: event.target.value as "ltr" | "rtl" })
                      }
                    >
                      <option value="ltr">从左向右</option>
                      <option value="rtl">从右向左</option>
                    </select>
                    <select
                      className="office-select"
                      data-testid="sheet-cf-databar-style"
                      aria-label="数据条样式"
                      value={cfDraft.barStyle}
                      onChange={(event) =>
                        setCfDraft({ ...cfDraft, barStyle: event.target.value as "gradient" | "solid" })
                      }
                    >
                      <option value="gradient">渐变</option>
                      <option value="solid">实心</option>
                    </select>
                    <label className="sh-filter-check">
                      <input
                        type="checkbox"
                        data-testid="sheet-cf-databar-border"
                        checked={cfDraft.border}
                        onChange={(event) => setCfDraft({ ...cfDraft, border: event.target.checked })}
                      />
                      <span>边框</span>
                    </label>
                  </div>
                  <div className="sh-cf-row">
                    <label className="office-field">
                      <span>正值色</span>
                      <input
                        type="color"
                        className="sh-color-input"
                        data-testid="sheet-cf-databar-positive-color"
                        aria-label="数据条正值色"
                        value={cfDraft.positiveColor}
                        onChange={(event) => setCfDraft({ ...cfDraft, positiveColor: event.target.value })}
                      />
                    </label>
                    <label className="office-field">
                      <span>负值色</span>
                      <input
                        type="color"
                        className="sh-color-input"
                        data-testid="sheet-cf-databar-negative-color"
                        aria-label="数据条负值色"
                        value={cfDraft.negativeColor}
                        onChange={(event) => setCfDraft({ ...cfDraft, negativeColor: event.target.value })}
                      />
                    </label>
                  </div>
                </div>
              )}
              {cfDraft.type === "colorScale" && (
                <div data-testid="sheet-cf-colorscale-fields">
                  <div className="sh-cf-row">
                    <input
                      className="office-input"
                      aria-label="色阶最小值"
                      placeholder="最小 auto/0/10%"
                      value={cfDraft.min}
                      onChange={(event) => setCfDraft({ ...cfDraft, min: event.target.value })}
                    />
                    <input
                      className="office-input"
                      aria-label="色阶中间值"
                      placeholder="中间（默认 50%）"
                      value={cfDraft.mid}
                      onChange={(event) => setCfDraft({ ...cfDraft, mid: event.target.value })}
                    />
                    <input
                      className="office-input"
                      aria-label="色阶最大值"
                      placeholder="最大 auto/100/10%"
                      value={cfDraft.max}
                      onChange={(event) => setCfDraft({ ...cfDraft, max: event.target.value })}
                    />
                  </div>
                  <label className="office-field">
                    <span>颜色（2 或 3 个，逗号分隔）</span>
                    <input
                      className="office-input"
                      aria-label="色阶颜色"
                      value={cfDraft.colors}
                      onChange={(event) => setCfDraft({ ...cfDraft, colors: event.target.value })}
                    />
                  </label>
                </div>
              )}
              {cfDraft.type === "iconSet" && (
                <div data-testid="sheet-cf-iconset-fields">
                  <div className="sh-cf-row">
                    <select
                      className="office-select"
                      data-testid="sheet-cf-iconset-type"
                      aria-label="图标集"
                      value={cfDraft.iconSet}
                      onChange={(event) => {
                        const iconSet = event.target.value as CFIconSetId;
                        setCfDraft({
                          ...cfDraft,
                          iconSet,
                          thresholds: cfIconSetDefaultThresholds(iconSet).join(","),
                        });
                      }}
                    >
                      {CF_ICON_SET_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="office-select"
                      data-testid="sheet-cf-iconset-threshold-type"
                      aria-label="图标阈值口径"
                      value={cfDraft.thresholdType}
                      onChange={(event) =>
                        setCfDraft({ ...cfDraft, thresholdType: event.target.value as "percent" | "number" })
                      }
                    >
                      <option value="percent">百分比</option>
                      <option value="number">数值</option>
                    </select>
                  </div>
                  <label className="office-field">
                    <span>阈值（逗号分隔，升序）</span>
                    <input
                      className="office-input"
                      data-testid="sheet-cf-iconset-thresholds"
                      aria-label="图标阈值"
                      value={cfDraft.thresholds}
                      onChange={(event) => setCfDraft({ ...cfDraft, thresholds: event.target.value })}
                    />
                  </label>
                </div>
              )}
              {cfDraft.type === "rank" && (
                <div className="sh-cf-row" data-testid="sheet-cf-rank-fields">
                  <select
                    className="office-select"
                    data-testid="sheet-cf-rank-direction"
                    aria-label="排名方向"
                    value={cfDraft.rankDirection}
                    onChange={(event) =>
                      setCfDraft({ ...cfDraft, rankDirection: event.target.value as "top" | "bottom" })
                    }
                  >
                    <option value="top">前 N 项</option>
                    <option value="bottom">后 N 项</option>
                  </select>
                  <input
                    className="office-input"
                    type="number"
                    min={1}
                    max={100}
                    data-testid="sheet-cf-rank-count"
                    aria-label="排名数量"
                    value={cfDraft.rank}
                    onChange={(event) => setCfDraft({ ...cfDraft, rank: event.target.value })}
                  />
                  <label className="sh-filter-check">
                    <input
                      type="checkbox"
                      data-testid="sheet-cf-rank-percent"
                      checked={cfDraft.percent}
                      onChange={(event) => setCfDraft({ ...cfDraft, percent: event.target.checked })}
                    />
                    <span>按百分比（N%）</span>
                  </label>
                </div>
              )}
              {cfDraft.type === "custom" && (
                <label className="office-field" data-testid="sheet-cf-custom-fields">
                  <span>自定义公式（按区域左上角相对求值）</span>
                  <input
                    className="office-input"
                    aria-label="自定义公式"
                    placeholder="例如 =A1>100"
                    value={cfDraft.formula}
                    onChange={(event) => setCfDraft({ ...cfDraft, formula: event.target.value })}
                  />
                </label>
              )}
              {["cellIs", "textContains", "duplicate", "rank", "custom"].includes(cfDraft.type) && (
                <div className="sh-cf-style">
                  <label className="office-field">
                    <span>背景色</span>
                    <input
                      type="color"
                      className="sh-color-input"
                      aria-label="条件格式背景色"
                      value={cfDraft.bg}
                      onChange={(event) => setCfDraft({ ...cfDraft, bg: event.target.value })}
                    />
                  </label>
                  <label className="office-field">
                    <span>字色</span>
                    <input
                      type="color"
                      className="sh-color-input"
                      aria-label="条件格式字色"
                      value={cfDraft.color}
                      onChange={(event) => setCfDraft({ ...cfDraft, color: event.target.value })}
                    />
                  </label>
                  <label className="sh-filter-check">
                    <input
                      type="checkbox"
                      checked={cfDraft.bold}
                      onChange={(event) => setCfDraft({ ...cfDraft, bold: event.target.checked })}
                    />
                    <span>加粗</span>
                  </label>
                </div>
              )}
              <p className="office-hint">条件格式只影响显示，不改变单元格内容与手动格式；多条规则按列表顺序叠加。</p>
              <div className="sh-cf-list">
                <strong className="sh-cf-list-title">已设置规则</strong>
                {(activeSheet.conditionalFormats ?? []).length === 0 && <span className="office-hint">还没有条件格式</span>}
                {(activeSheet.conditionalFormats ?? []).map((format) => (
                  <div key={format.id} className="sh-cf-item">
                    <span className="sh-cf-item-range">{format.range}</span>
                    <span className="sh-cf-item-rules">
                      {format.rules
                        .map((rule) => {
                          if (rule.type === "textContains") return `包含「${rule.text ?? ""}」`;
                          if (rule.type === "duplicate") return "重复值";
                          if (rule.type === "dataBar") {
                            const extras = [
                              rule.direction === "rtl" ? "从右向左" : "",
                              rule.barStyle === "solid" ? "实心" : "",
                              rule.border ? "边框" : "",
                            ].filter(Boolean);
                            return `数据条${extras.length ? `（${extras.join("/")}）` : ""}`;
                          }
                          if (rule.type === "colorScale") return `色阶 ${(rule.colors ?? []).join("→")}`;
                          if (rule.type === "iconSet") {
                            return `图标集 ${cfIconSetLabel(rule.iconSet)}`;
                          }
                          if (rule.type === "rank") {
                            return `${rule.rankDirection === "bottom" ? "后" : "前"} ${rule.rank}${
                              rule.percent === true ? "%" : " 项"
                            }`;
                          }
                          if (rule.type === "custom") return `公式 ${rule.formula ?? ""}`;
                          const operatorLabel =
                            CONDITIONAL_OPERATORS.find((entry) => entry.value === rule.operator)?.label ?? "比较";
                          return `${operatorLabel} ${rule.value1}${rule.value2 !== undefined ? ` ~ ${rule.value2}` : ""}`;
                        })
                        .join("、")}
                    </span>
                    <span
                      className="sh-cf-swatch"
                      style={{
                        background: format.rules[0]?.style?.bg ?? "transparent",
                        color: format.rules[0]?.style?.color ?? "inherit",
                      }}
                    >
                      Aa
                    </span>
                    <button
                      type="button"
                      className="office-op-btn danger"
                      aria-label="删除条件格式"
                      onClick={() => removeConditionalFormat(format.id)}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setCfOpen(false)}>
                关闭
              </button>
              <button type="button" className="office-btn primary" onClick={() => submitConditionalFormat(cfDraft)}>
                添加条件格式
              </button>
            </div>
          </div>
        </div>
      )}

      {sparklineDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="迷你图"
          data-testid="sheets-sparkline-panel"
          onClick={() => setSparklineDraft(null)}
        >
          <div className="office-modal sh-sparkline-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>迷你图</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭迷你图对话框" onClick={() => setSparklineDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>宿主单元格</span>
                <input
                  className="office-input"
                  aria-label="迷你图宿主单元格"
                  value={sparklineDraft.ref}
                  onChange={(event) => setSparklineDraft({ ...sparklineDraft, ref: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>数据源区域（本表单行或单列，2-200 个点）</span>
                <input
                  className="office-input"
                  aria-label="迷你图数据源"
                  placeholder="例如 B2:B10"
                  value={sparklineDraft.sourceRange}
                  onChange={(event) => setSparklineDraft({ ...sparklineDraft, sourceRange: event.target.value })}
                />
              </label>
              <div className="sh-cf-row">
                <label className="office-field">
                  <span>类型</span>
                  <select
                    className="office-select"
                    aria-label="迷你图类型"
                    value={sparklineDraft.type}
                    onChange={(event) =>
                      setSparklineDraft({ ...sparklineDraft, type: event.target.value as SparklineType })
                    }
                  >
                    <option value="line">折线</option>
                    <option value="column">柱形</option>
                    <option value="winloss">胜负</option>
                  </select>
                </label>
                <label className="office-field">
                  <span>颜色</span>
                  <input
                    type="color"
                    className="sh-color-input"
                    aria-label="迷你图颜色"
                    value={sparklineDraft.color}
                    onChange={(event) => setSparklineDraft({ ...sparklineDraft, color: event.target.value })}
                  />
                </label>
                <label className="sh-filter-check">
                  <input
                    type="checkbox"
                    checked={sparklineDraft.showMarkers}
                    onChange={(event) => setSparklineDraft({ ...sparklineDraft, showMarkers: event.target.checked })}
                  />
                  <span>显示数据点</span>
                </label>
              </div>
              <p className="office-hint">
                迷你图随单元格一起滚动，数据源变化后自动重绘；XLSX 不支持写迷你图，导出时会给出提示（JSON 导出保留定义）。
              </p>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setSparklineDraft(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" data-testid="sheet-save-sparkline" onClick={submitSparkline}>
                保存迷你图
              </button>
            </div>
          </div>
        </div>
      )}

      {validationOpen && validationDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="数据验证"
          onClick={() => setValidationOpen(false)}
        >
          <div
            className="office-modal sh-validation-modal"
            data-testid="sheets-validation-panel"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="office-modal-head">
              <strong>数据验证</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭数据验证对话框" onClick={() => setValidationOpen(false)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>应用区域</span>
                <input
                  className="office-input"
                  value={validationDraft.range}
                  placeholder="例如 A2:A20"
                  onChange={(event) => setValidationDraft({ ...validationDraft, range: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>验证类型</span>
                <select
                  className="office-select"
                  value={validationDraft.type}
                  onChange={(event) => setValidationDraft({ ...validationDraft, type: event.target.value as ValidationType })}
                >
                  <option value="list">下拉列表</option>
                  <option value="number">数值范围</option>
                  <option value="textLength">文本长度</option>
                </select>
              </label>
              {validationDraft.type === "list" && (
                <label className="office-field">
                  <span>列表选项（逗号分隔）</span>
                  <input
                    className="office-input"
                    value={validationDraft.valuesText}
                    placeholder="例如 高,中,低"
                    onChange={(event) => setValidationDraft({ ...validationDraft, valuesText: event.target.value })}
                  />
                </label>
              )}
              {validationDraft.type !== "list" && (
                <div className="sh-cf-row">
                  <select
                    className="office-select"
                    aria-label="验证比较方式"
                    value={validationDraft.operator}
                    onChange={(event) =>
                      setValidationDraft({ ...validationDraft, operator: event.target.value as ComparisonOperator })
                    }
                  >
                    {OPERATOR_OPTIONS.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="office-input"
                    type="number"
                    aria-label="验证值"
                    placeholder={validationDraft.type === "textLength" ? "长度" : "值"}
                    value={validationDraft.value1}
                    onChange={(event) => setValidationDraft({ ...validationDraft, value1: event.target.value })}
                  />
                  {(validationDraft.operator === "between" || validationDraft.operator === "notBetween") && (
                    <input
                      className="office-input"
                      type="number"
                      aria-label="验证上限"
                      placeholder="上限"
                      value={validationDraft.value2}
                      onChange={(event) => setValidationDraft({ ...validationDraft, value2: event.target.value })}
                    />
                  )}
                </div>
              )}
              <label className="office-field">
                <span>非法输入提示（可选）</span>
                <input
                  className="office-input"
                  value={validationDraft.message}
                  placeholder="例如 请从下拉列表中选择"
                  onChange={(event) => setValidationDraft({ ...validationDraft, message: event.target.value })}
                />
              </label>
              <p className="office-hint">
                编辑单元格提交时会校验，非法值会被拒绝；空白始终允许。列表类型会在单元格右侧显示下拉箭头。
              </p>
              <div className="sh-cf-list">
                <strong className="sh-cf-list-title">已设置验证</strong>
                {(activeSheet.validations ?? []).length === 0 && <span className="office-hint">还没有数据验证</span>}
                {(activeSheet.validations ?? []).map((validation) => (
                  <div key={validation.id} className="sh-cf-item">
                    <span className="sh-cf-item-range">{validation.range}</span>
                    <span className="sh-cf-item-rules">{validationDescription(validation)}</span>
                    <button
                      type="button"
                      className="office-op-btn danger"
                      aria-label="删除数据验证"
                      onClick={() => removeValidation(validation.id)}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setValidationOpen(false)}>
                关闭
              </button>
              <button type="button" className="office-btn primary" onClick={() => submitValidation(validationDraft)}>
                添加验证
              </button>
            </div>
          </div>
        </div>
      )}

      {pivotOpen && (
        <PivotPanel
          itemId={itemRef.current?.id ?? id}
          activeSheet={activeSheet}
          sheets={workbook.sheets}
          defaultRange={pivotDefaultRange}
          notify={notify}
          getExpectedRevision={() => serverRevisionRef.current}
          onRevision={(revision) => applyServerRevision(revision)}
          onConflict={refreshAfterConflict}
          onClose={() => setPivotOpen(false)}
          onChanged={async () => {
            const currentItem = itemRef.current;
            if (!currentItem) return;
            // 透视表定义存在工作簿 JSON 里：先 flush 未保存的单元格改动，避免被重新拉取覆盖。
            await flushSave();
            const payload = await getSheetItem(currentItem.id);
            adoptPayload(payload);
          }}
        />
      )}

      {noteTarget && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="单元格备注"
          data-testid="sheets-note"
          onClick={() => setNoteTarget(null)}
        >
          <div className="office-modal sh-note-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>单元格备注 · {cellKey(noteTarget.row, noteTarget.col)}</strong>
              <button
                type="button"
                className="office-btn ghost icon"
                aria-label="关闭备注对话框"
                onClick={() => setNoteTarget(null)}
              >
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>备注内容（最多 2000 字）</span>
                <textarea
                  className="office-input sh-note-input"
                  data-testid="sheet-note-input"
                  rows={5}
                  maxLength={2_000}
                  value={noteTarget.draft}
                  placeholder="给这个单元格加说明，例如数据来源、审批备注…"
                  autoFocus
                  onChange={(event) => {
                    const value = event.target.value;
                    setNoteTarget((current) => (current ? { ...current, draft: value } : current));
                  }}
                />
              </label>
              <p className="office-hint">
                备注不参与公式计算，会随工作簿保存并写入 XLSX 批注；清空内容后保存等价于删除备注。
              </p>
            </div>
            <div className="office-modal-foot">
              <button
                type="button"
                className="office-btn danger"
                onClick={() => {
                  clearNoteCell(noteTarget.row, noteTarget.col);
                  setNoteTarget(null);
                }}
              >
                清除备注
              </button>
              <button type="button" className="office-btn" onClick={() => setNoteTarget(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" onClick={submitNote}>
                保存备注
              </button>
            </div>
          </div>
        </div>
      )}

      {chartDraft && (
        <div className="office-modal-backdrop" role="dialog" aria-modal="true" aria-label="图表" onClick={() => setChartDraft(null)}>
          <div className="office-modal sh-chart-modal" data-testid="sheets-chart-editor" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>{chartDraft.mode === "edit" ? "编辑图表" : "插入图表"}</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭图表对话框" onClick={() => setChartDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>图表类型</span>
                <select
                  className="office-select"
                  data-testid="sheet-chart-type"
                  value={chartDraft.type}
                  onChange={(event) => setChartDraft({ ...chartDraft, type: event.target.value as ChartType })}
                >
                  {CHART_TYPES.map((type) => (
                    <option key={type.value} value={type.value}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="office-field">
                <span>数据区域</span>
                <input
                  className="office-input"
                  data-testid="sheet-chart-range"
                  value={chartDraft.range}
                  placeholder="例如 A1:C10"
                  onChange={(event) => setChartDraft({ ...chartDraft, range: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>标题（可选）</span>
                <input
                  className="office-input"
                  data-testid="sheet-chart-title"
                  value={chartDraft.title}
                  maxLength={120}
                  placeholder="例如 季度销售额"
                  onChange={(event) => setChartDraft({ ...chartDraft, title: event.target.value })}
                />
              </label>
              <div className="sh-cf-row">
                <label className="sh-filter-check">
                  <input
                    type="checkbox"
                    data-testid="sheet-chart-legend"
                    checked={chartDraft.legend}
                    onChange={(event) => setChartDraft({ ...chartDraft, legend: event.target.checked })}
                  />
                  <span>显示图例</span>
                </label>
                <label className="sh-filter-check">
                  <input
                    type="checkbox"
                    data-testid="sheet-chart-datalabels"
                    checked={chartDraft.dataLabels}
                    onChange={(event) => setChartDraft({ ...chartDraft, dataLabels: event.target.checked })}
                  />
                  <span>数据标签</span>
                </label>
                <label className="sh-filter-check">
                  <input
                    type="checkbox"
                    data-testid="sheet-chart-stacked"
                    checked={chartDraft.stacked}
                    onChange={(event) => setChartDraft({ ...chartDraft, stacked: event.target.checked })}
                  />
                  <span>堆叠</span>
                </label>
                <label className="sh-filter-check">
                  <input
                    type="checkbox"
                    data-testid="sheet-chart-datatable"
                    checked={chartDraft.showDataTable}
                    onChange={(event) => setChartDraft({ ...chartDraft, showDataTable: event.target.checked })}
                  />
                  <span>显示数据表</span>
                </label>
              </div>
              <div className="sh-cf-row">
                <label className="office-field">
                  <span>趋势线</span>
                  <select
                    className="office-select"
                    data-testid="sheet-chart-trendline"
                    value={chartDraft.trendlineType}
                    onChange={(event) =>
                      setChartDraft({
                        ...chartDraft,
                        trendlineType: event.target.value as ChartDraft["trendlineType"],
                      })
                    }
                  >
                    <option value="none">无</option>
                    <option value="linear">线性（最小二乘）</option>
                    <option value="movingAverage">移动平均</option>
                    <option value="polynomial">多项式（2–3 阶）</option>
                    <option value="exponential">指数（a·e^bx）</option>
                    <option value="logarithmic">对数（a+b·ln x）</option>
                  </select>
                </label>
                {chartDraft.trendlineType === "movingAverage" && (
                  <label className="office-field">
                    <span>移动平均周期（2–20）</span>
                    <input
                      className="office-input"
                      type="number"
                      min={2}
                      max={20}
                      data-testid="sheet-chart-trendline-period"
                      value={chartDraft.trendlinePeriod}
                      onChange={(event) => setChartDraft({ ...chartDraft, trendlinePeriod: event.target.value })}
                    />
                  </label>
                )}
                {chartDraft.trendlineType === "polynomial" && (
                  <label className="office-field">
                    <span>多项式阶数</span>
                    <select
                      className="office-select"
                      data-testid="sheet-chart-trendline-order"
                      value={chartDraft.trendlineOrder}
                      onChange={(event) => setChartDraft({ ...chartDraft, trendlineOrder: event.target.value })}
                    >
                      <option value="2">2 阶</option>
                      <option value="3">3 阶</option>
                    </select>
                  </label>
                )}
                {chartDraft.trendlineType !== "none" && (
                  <label className="office-field">
                    <span>趋势线颜色（可选）</span>
                    <input
                      className="office-input"
                      data-testid="sheet-chart-trendline-color"
                      value={chartDraft.trendlineColor}
                      placeholder="#d05c8a"
                      maxLength={40}
                      onChange={(event) => setChartDraft({ ...chartDraft, trendlineColor: event.target.value })}
                    />
                  </label>
                )}
              </div>
              {chartDraft.trendlineType !== "none" && (
                <p className="office-hint" data-testid="sheet-chart-trendline-hint">
                  指数趋势线忽略 y≤0 的数据点，对数趋势线忽略 x≤0 的数据点；数据点不足或拟合退化时自动退回线性并提示（R² 见图表右上角）。
                </p>
              )}
              <label className="office-field">
                <span>系列颜色（逗号分隔，最多 10 个）</span>
                <input
                  className="office-input"
                  data-testid="sheet-chart-colors"
                  value={chartDraft.colors}
                  placeholder="#3f7fd4,#00b96b"
                  onChange={(event) => setChartDraft({ ...chartDraft, colors: event.target.value })}
                />
              </label>
              {chartDraft.type === "heatmap" && (
                <label className="office-field">
                  <span>热力图色阶（2 或 3 个颜色，留空用红-黄-绿）</span>
                  <input
                    className="office-input"
                    data-testid="sheet-chart-colorscale"
                    value={chartDraft.colorScale}
                    placeholder="#f8696b,#ffeb84,#63be7b"
                    onChange={(event) => setChartDraft({ ...chartDraft, colorScale: event.target.value })}
                  />
                </label>
              )}
              <div className="sh-cf-row">
                <label className="office-field">
                  <span>X 轴标题</span>
                  <input
                    className="office-input"
                    data-testid="sheet-chart-xaxis"
                    value={chartDraft.xAxisTitle}
                    maxLength={60}
                    onChange={(event) => setChartDraft({ ...chartDraft, xAxisTitle: event.target.value })}
                  />
                </label>
                <label className="office-field">
                  <span>Y 轴标题</span>
                  <input
                    className="office-input"
                    data-testid="sheet-chart-yaxis"
                    value={chartDraft.yAxisTitle}
                    maxLength={60}
                    onChange={(event) => setChartDraft({ ...chartDraft, yAxisTitle: event.target.value })}
                  />
                </label>
              </div>
              <p className="office-hint">
                条形图横向、柱状图纵向；组合图首个系列为柱、其余为线；雷达图/散点图按数值绘制；
                漏斗图按值递减宽度、仪表盘用首值相对最大值、树状图按值切分面积。
                气泡图需要 3 列（X / Y / 大小）、瀑布图首值为起点并自动追加合计、子弹图第 1 系列为实际 /
                第 2 系列为目标、热力图把行×列矩阵按值着色（可用热力图色阶配置）。
                数据表在图表下方展示分类与各系列值；趋势线支持线性（最小二乘）与移动平均（2–20 期），
                散点图只绘制线性趋势线，饼图/雷达/仪表盘等不绘制趋势线。XLSX 中气泡图写原生气泡图，
                瀑布/子弹/热力图会降级为柱状/条形图并给出提示。
              </p>
            </div>
            <div className="office-modal-foot">
              {chartDraft.mode === "edit" && (
                <button type="button" className="office-btn danger" data-testid="sheet-chart-delete" onClick={deleteChart}>
                  删除图表
                </button>
              )}
              <button type="button" className="office-btn" onClick={() => setChartDraft(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" data-testid="sheet-chart-save" onClick={submitChart}>
                {chartDraft.mode === "edit" ? "保存" : "插入"}
              </button>
            </div>
          </div>
        </div>
      )}

      {imageDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="插入图片"
          data-testid="sheets-image-panel"
          onClick={() => setImageDraft(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>插入图片</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭图片对话框" onClick={() => setImageDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <div className="sh-cf-row">
                <label className="sh-filter-check">
                  <input
                    type="radio"
                    name="sheet-image-mode"
                    data-testid="sheet-image-mode-cell"
                    checked={imageDraft.mode === "cell"}
                    onChange={() => setImageDraft({ ...imageDraft, mode: "cell" })}
                  />
                  <span>单元格图片</span>
                </label>
                <label className="sh-filter-check">
                  <input
                    type="radio"
                    name="sheet-image-mode"
                    data-testid="sheet-image-mode-floating"
                    checked={imageDraft.mode === "floating"}
                    onChange={() => setImageDraft({ ...imageDraft, mode: "floating" })}
                  />
                  <span>浮动图片</span>
                </label>
              </div>
              <label className="office-field">
                <span>图片 URL（也可选择本地文件上传）</span>
                <input
                  className="office-input"
                  data-testid="sheet-image-url"
                  value={imageDraft.url.startsWith("data:") ? "（本地文件已上传）" : imageDraft.url}
                  placeholder="https://… 或上传本地图片"
                  onChange={(event) => setImageDraft({ ...imageDraft, url: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>本地图片（PNG/JPG/GIF/WebP，≤5MB）</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  data-testid="sheet-image-file"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) uploadImageFile(file);
                  }}
                />
              </label>
              {imageDraft.uploading && <p className="office-hint">正在上传图片…</p>}
              {imageDraft.mode === "cell" ? (
                <>
                  <label className="office-field">
                    <span>宿主单元格（如 B2）</span>
                    <input
                      className="office-input"
                      data-testid="sheet-image-ref"
                      value={imageDraft.ref}
                      onChange={(event) => setImageDraft({ ...imageDraft, ref: event.target.value })}
                    />
                  </label>
                  <div className="sh-cf-row">
                    <label className="office-field">
                      <span>宽（px，可空）</span>
                      <input
                        className="office-input"
                        type="number"
                        value={imageDraft.width}
                        onChange={(event) => setImageDraft({ ...imageDraft, width: event.target.value })}
                      />
                    </label>
                    <label className="office-field">
                      <span>高（px，可空）</span>
                      <input
                        className="office-input"
                        type="number"
                        value={imageDraft.height}
                        onChange={(event) => setImageDraft({ ...imageDraft, height: event.target.value })}
                      />
                    </label>
                    <label className="office-field">
                      <span>填充方式</span>
                      <select
                        className="office-select"
                        value={imageDraft.cover}
                        onChange={(event) =>
                          setImageDraft({ ...imageDraft, cover: event.target.value as "cover" | "contain" })
                        }
                      >
                        <option value="contain">完整显示</option>
                        <option value="cover">裁剪填充</option>
                      </select>
                    </label>
                  </div>
                </>
              ) : (
                <div className="sh-cf-row">
                  <label className="office-field">
                    <span>X</span>
                    <input
                      className="office-input"
                      type="number"
                      value={imageDraft.x}
                      onChange={(event) => setImageDraft({ ...imageDraft, x: event.target.value })}
                    />
                  </label>
                  <label className="office-field">
                    <span>Y</span>
                    <input
                      className="office-input"
                      type="number"
                      value={imageDraft.y}
                      onChange={(event) => setImageDraft({ ...imageDraft, y: event.target.value })}
                    />
                  </label>
                  <label className="office-field">
                    <span>宽</span>
                    <input
                      className="office-input"
                      type="number"
                      value={imageDraft.w}
                      onChange={(event) => setImageDraft({ ...imageDraft, w: event.target.value })}
                    />
                  </label>
                  <label className="office-field">
                    <span>高</span>
                    <input
                      className="office-input"
                      type="number"
                      value={imageDraft.h}
                      onChange={(event) => setImageDraft({ ...imageDraft, h: event.target.value })}
                    />
                  </label>
                </div>
              )}
              {((activeSheet.cellImages ?? []).length > 0 || (activeSheet.floatingImages ?? []).length > 0) && (
                <div className="sh-cf-list">
                  <strong className="sh-cf-list-title">已有图片</strong>
                  {(activeSheet.cellImages ?? []).map((image) => (
                    <div key={image.id} className="sh-cf-item" data-testid="sheet-cell-image-item">
                      <span className="sh-cf-item-range">{image.ref}</span>
                      <span className="sh-cf-item-rules">单元格图片（{image.mode}）</span>
                      <button type="button" className="office-op-btn danger" onClick={() => removeCellImage(image)}>
                        删除
                      </button>
                    </div>
                  ))}
                  {(activeSheet.floatingImages ?? []).map((image) => (
                    <div key={image.id} className="sh-cf-item" data-testid="sheet-floating-image-item">
                      <span className="sh-cf-item-range">
                        ({image.x},{image.y})
                      </span>
                      <span className="sh-cf-item-rules">
                        浮动图片 {image.w}×{image.h}
                      </span>
                      <button
                        type="button"
                        className="office-op-btn danger"
                        onClick={() => removeFloatingImage(image.id)}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setImageDraft(null)}>
                取消
              </button>
              <button
                type="button"
                className="office-btn primary"
                data-testid="sheet-image-save"
                disabled={imageDraft.uploading}
                onClick={submitImage}
              >
                插入
              </button>
            </div>
          </div>
        </div>
      )}

      {imagePreview && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          data-testid="sheets-image-preview"
          onClick={() => setImagePreview(null)}
        >
          <img className="sh-image-preview-img" src={imagePreview} alt="图片预览" onClick={(event) => event.stopPropagation()} />
        </div>
      )}

      {splitDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="分列"
          data-testid="sheets-split-dialog"
          onClick={() => setSplitDraft(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>分列</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭分列对话框" onClick={() => setSplitDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>源区域（单列，如 A2:A20）</span>
                <input
                  className="office-input"
                  data-testid="sheet-split-range"
                  value={splitDraft.range}
                  onChange={(event) => setSplitDraft({ ...splitDraft, range: event.target.value })}
                />
              </label>
              <div className="sh-cf-row">
                <label className="office-field">
                  <span>分隔符</span>
                  <select
                    className="office-select"
                    data-testid="sheet-split-delimiter"
                    value={splitDraft.delimiter}
                    onChange={(event) =>
                      setSplitDraft({ ...splitDraft, delimiter: event.target.value as SplitDraft["delimiter"] })
                    }
                  >
                    <option value="comma">逗号 ,</option>
                    <option value="tab">制表符 Tab</option>
                    <option value="semicolon">分号 ;</option>
                    <option value="pipe">竖线 |</option>
                    <option value="custom">自定义</option>
                  </select>
                </label>
                {splitDraft.delimiter === "custom" && (
                  <label className="office-field">
                    <span>自定义分隔符</span>
                    <input
                      className="office-input"
                      data-testid="sheet-split-custom"
                      value={splitDraft.custom}
                      onChange={(event) => setSplitDraft({ ...splitDraft, custom: event.target.value })}
                    />
                  </label>
                )}
                <label className="office-field">
                  <span>输出起始单元格（可空=源位置）</span>
                  <input
                    className="office-input"
                    value={splitDraft.target}
                    placeholder="如 A2"
                    onChange={(event) => setSplitDraft({ ...splitDraft, target: event.target.value })}
                  />
                </label>
              </div>
              <label className="sh-filter-check">
                <input
                  type="checkbox"
                  checked={splitDraft.trim}
                  onChange={(event) => setSplitDraft({ ...splitDraft, trim: event.target.checked })}
                />
                <span>去除每段首尾空格</span>
              </label>
              <div className="sh-cf-list">
                <strong className="sh-cf-list-title">预览（前 5 行）</strong>
                {splitPreview.length === 0 && <span className="office-hint">源区域为空或分隔符无效</span>}
                {splitPreview.slice(0, 5).map((line, index) => (
                  <div key={index} className="sh-split-preview-line" data-testid="sheet-split-preview-line">
                    {line.map((part, partIndex) => (
                      <span key={partIndex} className="sh-split-preview-cell">
                        {part || "（空）"}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
              <p className="office-hint">分列会把源单元格按分隔符拆到右侧多列（覆盖源列内容），数值段会自动转成数字。</p>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setSplitDraft(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" data-testid="sheet-split-apply" onClick={submitSplit}>
                开始分列
              </button>
            </div>
          </div>
        </div>
      )}

      {dedupeDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="删除重复项"
          data-testid="sheets-dedupe-dialog"
          onClick={() => setDedupeDraft(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>删除重复项</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭删除重复项对话框" onClick={() => setDedupeDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>区域</span>
                <input
                  className="office-input"
                  data-testid="sheet-dedupe-range"
                  value={dedupeDraft.range}
                  onChange={(event) => setDedupeDraft({ ...dedupeDraft, range: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>依据列（1 起，逗号分隔；空=全部列）</span>
                <input
                  className="office-input"
                  data-testid="sheet-dedupe-columns"
                  value={dedupeDraft.columns}
                  placeholder="例如 1,2"
                  onChange={(event) => setDedupeDraft({ ...dedupeDraft, columns: event.target.value })}
                />
              </label>
              <label className="sh-filter-check">
                <input
                  type="checkbox"
                  checked={dedupeDraft.header}
                  onChange={(event) => setDedupeDraft({ ...dedupeDraft, header: event.target.checked })}
                />
                <span>首行是表头（不参与去重）</span>
              </label>
              <div className="sh-cf-list">
                <strong className="sh-cf-list-title">
                  预览：保留 {dedupePreview.rows.length} 行，删除 {dedupePreview.removed} 行
                </strong>
                {dedupePreview.rows.length === 0 && <span className="office-hint">区域为空或区域无效</span>}
                {dedupePreview.rows.slice(0, 5).map((line, index) => (
                  <div key={index} className="sh-split-preview-line" data-testid="sheet-dedupe-preview-line">
                    {line.slice(0, 8).map((part, partIndex) => (
                      <span key={partIndex} className="sh-split-preview-cell">
                        {part || "（空）"}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
              <p className="office-hint">保留每组重复值的首行，其余行删除后整体上移；区域外的数据不受影响。</p>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setDedupeDraft(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" data-testid="sheet-dedupe-apply" onClick={submitDedupe}>
                删除重复项
              </button>
            </div>
          </div>
        </div>
      )}

      {protectDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="工作表保护"
          data-testid="sheets-protect-panel"
          onClick={() => setProtectDraft(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>工作表保护 · {activeSheet.name}</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭保护对话框" onClick={() => setProtectDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>保护模式</span>
                <select
                  className="office-select"
                  data-testid="sheet-protect-mode"
                  value={protectDraft.mode}
                  onChange={(event) => setProtectDraft({ ...protectDraft, mode: event.target.value as "structure" | "range" })}
                >
                  <option value="structure">结构保护（禁止行列/表结构变更）</option>
                  <option value="range">区域保护（仅允许编辑指定区域）</option>
                </select>
              </label>
              {protectDraft.mode === "range" && (
                <label className="office-field">
                  <span>可编辑区域（逗号分隔，如 A1:B10,D1:D20；空=整表只读）</span>
                  <input
                    className="office-input"
                    data-testid="sheet-protect-ranges"
                    value={protectDraft.ranges}
                    onChange={(event) => setProtectDraft({ ...protectDraft, ranges: event.target.value })}
                  />
                </label>
              )}
              <label className="sh-filter-check">
                <input
                  type="checkbox"
                  checked={protectDraft.locked}
                  onChange={(event) => setProtectDraft({ ...protectDraft, locked: event.target.checked })}
                />
                <span>立即锁定（取消勾选则保存设置但不生效）</span>
              </label>
              <label className="office-field">
                <span>自定义提示（可选）</span>
                <input
                  className="office-input"
                  value={protectDraft.message}
                  maxLength={200}
                  onChange={(event) => setProtectDraft({ ...protectDraft, message: event.target.value })}
                />
              </label>
              <label className="office-field">
                <span>
                  保护密码（4–64 字，可选{activeSheet.protection?.passwordHash ? "；留空保持不变" : ""}）
                </span>
                <input
                  className="office-input"
                  type="password"
                  data-testid="sheet-protect-password"
                  autoComplete="new-password"
                  value={protectDraft.password}
                  maxLength={64}
                  disabled={protectDraft.removePassword}
                  placeholder={activeSheet.protection?.passwordHash ? "设置新密码" : "设置密码后用「解锁」编辑"}
                  onChange={(event) => setProtectDraft({ ...protectDraft, password: event.target.value })}
                />
              </label>
              {activeSheet.protection?.passwordHash && (
                <>
                  <label className="sh-filter-check">
                    <input
                      type="checkbox"
                      data-testid="sheet-protect-remove-password"
                      checked={protectDraft.removePassword}
                      onChange={(event) => setProtectDraft({ ...protectDraft, removePassword: event.target.checked, password: "" })}
                    />
                    <span>清除密码（保留保护设置）</span>
                  </label>
                  {!sheetUnlocked(activeSheet, unlockedSheetIds) && (
                    <label className="office-field">
                      <span>当前密码（未解锁时修改/清除密码需要）</span>
                      <input
                        className="office-input"
                        type="password"
                        data-testid="sheet-protect-current-password"
                        autoComplete="current-password"
                        value={protectDraft.currentPassword}
                        maxLength={64}
                        onChange={(event) => setProtectDraft({ ...protectDraft, currentPassword: event.target.value })}
                      />
                    </label>
                  )}
                </>
              )}
              <p className="office-hint">
                区域保护下其余单元格只读、尝试编辑会被拒绝；结构保护禁止插入/删除行列、合并、重命名与删除工作表。服务端同样校验，
                需要绕过时先解除保护。设置密码后所有写操作都需先解锁（10 分钟有效），解锁接口返回一次性 token。
              </p>
            </div>
            <div className="office-modal-foot">
              {activeSheet.protection && (
                <>
                  <button type="button" className="office-btn" data-testid="sheet-protect-unlock" onClick={() => openUnlockDialog(activeSheet, "structure")}>
                    解锁…
                  </button>
                  <button type="button" className="office-btn danger" data-testid="sheet-protect-clear" onClick={clearProtection}>
                    解除保护
                  </button>
                </>
              )}
              <button type="button" className="office-btn" onClick={() => setProtectDraft(null)}>
                取消
              </button>
              <button type="button" className="office-btn primary" data-testid="sheet-protect-save" onClick={applyProtection}>
                保存保护
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch 5：密码解锁对话框（编辑受保护单元格/解除带密码的保护时弹出） */}
      {unlockDraft && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="解锁工作表"
          data-testid="sheets-unlock-dialog"
          onClick={() => setUnlockDraft(null)}
        >
          <div className="office-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>🔒 解锁工作表 · {unlockDraft.sheetName}</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭解锁对话框" onClick={() => setUnlockDraft(null)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <label className="office-field">
                <span>保护密码</span>
                <input
                  className="office-input"
                  type="password"
                  data-testid="sheet-unlock-password"
                  autoComplete="current-password"
                  autoFocus
                  value={unlockDraft.password}
                  maxLength={64}
                  onChange={(event) => setUnlockDraft({ ...unlockDraft, password: event.target.value, error: "" })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void submitUnlock();
                    }
                  }}
                />
              </label>
              {unlockDraft.error && (
                <p className="office-hint sh-unlock-error" data-testid="sheet-unlock-error">
                  {unlockDraft.error}
                </p>
              )}
              <p className="office-hint">解锁成功后 10 分钟内可编辑该工作表；解锁凭证保存在当前会话里。</p>
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setUnlockDraft(null)}>
                取消
              </button>
              <button
                type="button"
                className="office-btn primary"
                data-testid="sheet-unlock-submit"
                disabled={unlockBusy}
                onClick={() => void submitUnlock()}
              >
                {unlockBusy ? "校验中…" : "解锁"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch 5：「显示隐藏工作表」管理弹层 */}
      {hiddenOpen && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="隐藏工作表"
          data-testid="sheets-hidden-sheets"
          onClick={() => setHiddenOpen(false)}
        >
          <div className="office-modal sh-hidden-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>隐藏工作表 · {workbook.sheets.length} 个工作表</strong>
              <button type="button" className="office-btn ghost icon" aria-label="关闭隐藏工作表管理" onClick={() => setHiddenOpen(false)}>
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <p className="office-hint">
                隐藏工作表不出现在底部标签栏，但仍参与公式计算与导出；在这里可以取消隐藏恢复显示。至少保留一个可见工作表。
              </p>
              {hiddenSheetList(workbook.sheets).length === 0 && (
                <div className="office-hint" data-testid="sheet-hidden-empty">
                  当前没有隐藏工作表。右键工作表标签可以选择「隐藏工作表」。
                </div>
              )}
              {hiddenSheetList(workbook.sheets).map((sheet) => (
                <div className="sh-hidden-item" data-testid="sheet-hidden-item" data-sheet-id={sheet.id} key={sheet.id}>
                  <span>{sheet.name}</span>
                  <button
                    type="button"
                    className="office-btn"
                    data-testid="sheet-unhide"
                    onClick={() => void setTabHidden(sheet.id, false)}
                  >
                    取消隐藏
                  </button>
                </div>
              ))}
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setHiddenOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {historyOpen && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="历史版本"
          data-testid="sheets-history-panel"
          onClick={() => setHistoryOpen(false)}
        >
          <div className="office-modal sh-history-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>历史版本 · {activeSheet.name}</strong>
              <button
                type="button"
                className="office-btn ghost icon"
                aria-label="关闭历史版本"
                data-testid="sheet-history-close"
                onClick={() => setHistoryOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <div className="sh-history-toolbar">
                <input
                  className="office-input"
                  data-testid="sheet-version-label"
                  placeholder="版本标签（可选，如「发布前」）"
                  value={historyLabel}
                  maxLength={60}
                  onChange={(event) => setHistoryLabel(event.target.value)}
                />
                <button
                  type="button"
                  className="office-btn primary"
                  data-testid="sheet-version-create"
                  disabled={historyBusy}
                  onClick={() => void saveHistoryVersion()}
                >
                  手动存版
                </button>
                <button type="button" className="office-btn" data-testid="sheet-version-refresh" onClick={openHistoryPanel}>
                  刷新
                </button>
              </div>
              <p className="office-hint">
                保存内容时自动生成快照（首次保存 / 距上次 ≥5 分钟 / 内容变化较大）；每份表格保留最近 {historyMax} 个版本，
                超出后自动清理最旧的。恢复会先把当前内容备份为「恢复前备份」。
              </p>
              {historyBusy && <div className="office-loading" role="status"><span className="office-spinner" aria-hidden />正在处理版本…</div>}
              {!historyBusy && historyVersions.length === 0 && (
                <div className="office-hint" data-testid="sheet-version-empty">
                  还没有历史版本。保存内容或点「手动存版」生成第一个版本。
                </div>
              )}
              <div className="sh-version-list">
                {historyVersions.map((version) => (
                  <div key={version.id} className="sh-version-item" data-testid="sheet-version-item" data-version-id={version.id}>
                    <div className="sh-version-main">
                      <strong>{version.label}</strong>
                      <span className="office-hint">
                        {formatVersionTime(version.createdAt)} · {versionStatsText(version)}
                      </span>
                    </div>
                    <div className="sh-version-actions">
                      <button
                        type="button"
                        className="office-btn ghost"
                        data-testid="sheet-version-preview"
                        onClick={() => void previewHistoryVersion(version)}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        className="office-btn"
                        data-testid="sheet-version-restore"
                        onClick={() => void restoreHistoryVersion(version)}
                      >
                        恢复
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {historyPreview && (
                <div className="sh-version-preview" data-testid="sheet-version-preview-content">
                  <div className="sh-version-preview-head">
                    <strong>
                      预览：{historyPreview.label} · {formatVersionTime(historyPreview.createdAt)}
                    </strong>
                    <button type="button" className="office-btn ghost" onClick={() => setHistoryPreview(null)}>
                      关闭预览
                    </button>
                  </div>
                  <p className="office-hint">
                    {versionStatsText(historyPreview)} · 工作表「{historyPreview.previewSheet}」前 {historyPreview.preview.length} 行
                  </p>
                  <div className="sh-version-preview-grid">
                    {historyPreview.preview.map((line, index) => (
                      <div key={index} className="sh-version-preview-line" data-testid="sheet-version-preview-line">
                        {line.map((text, cellIndex) => (
                          <span key={cellIndex} className="sh-version-preview-cell">
                            {text || "（空）"}
                          </span>
                        ))}
                      </div>
                    ))}
                    {historyPreview.preview.length === 0 && <span className="office-hint">（空工作簿）</span>}
                  </div>
                </div>
              )}
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setHistoryOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {auditOpen && (
        <div
          className="office-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="公式校验"
          data-testid="sheets-formula-audit-panel"
          onClick={() => setAuditOpen(false)}
        >
          <div className="office-modal sh-audit-modal" onClick={(event) => event.stopPropagation()}>
            <div className="office-modal-head">
              <strong>公式校验 · {activeSheet.name}</strong>
              <button
                type="button"
                className="office-btn ghost icon"
                aria-label="关闭公式校验"
                data-testid="sheet-audit-close"
                onClick={() => setAuditOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="office-modal-body">
              <div className="sh-audit-toolbar">
                <button
                  type="button"
                  className="office-btn primary"
                  data-testid="sheet-audit-run"
                  disabled={auditBusy}
                  onClick={() => void runFormulaAudit()}
                >
                  {auditBusy ? "校验中…" : auditResult ? "重新校验" : "运行校验"}
                </button>
                {auditResult && (
                  <span className="sh-audit-summary" data-testid="sheet-audit-summary">
                    {formulaAuditSummaryText(auditResult)}
                  </span>
                )}
              </div>
              {auditResult && auditResult.issues.length === 0 && (
                <div className="sh-audit-pass" data-testid="sheet-audit-pass">
                  ✅ 公式校验通过：{auditResult.formulaCount} 条公式全部正常。
                </div>
              )}
              {auditResult && auditResult.issues.length > 0 && (
                <div className="sh-audit-list">
                  {auditResult.issues.map((issue, index) => (
                    <button
                      key={`${issue.sheetId}-${issue.ref}-${index}`}
                      type="button"
                      className="sh-audit-issue"
                      data-testid="sheet-audit-issue"
                      data-code={issue.code}
                      onClick={() => locateFormulaIssue(issue)}
                    >
                      <span className={`sh-audit-code code-${issue.code}`}>{formulaIssueTypeLabel(issue.code)}</span>
                      <span className="sh-audit-ref">
                        {issue.sheetName}!{issue.ref}
                      </span>
                      <span className="sh-audit-formula">{issue.formula}</span>
                      <span className="sh-audit-message">{issue.message}</span>
                    </button>
                  ))}
                </div>
              )}
              {!auditResult && !auditBusy && (
                <p className="office-hint">点击「运行校验」扫描所有非空公式单元格：语法错误、未知函数、无效工作表引用与错误值。</p>
              )}
            </div>
            <div className="office-modal-foot">
              <button type="button" className="office-btn" onClick={() => setAuditOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {tabMenu && (
        <div
          className="office-menu sh-tab-menu"
          role="menu"
          style={{
            position: "fixed",
            left: Math.min(tabMenu.x, Math.max(8, window.innerWidth - 236)),
            bottom: Math.max(8, window.innerHeight - tabMenu.y + 6),
            maxHeight: "min(440px, calc(100vh - 24px))",
            overflowY: "auto",
          }}
        >
          <button
            type="button"
            className="office-menu-item"
            role="menuitem"
            data-testid="sheet-menu-copy"
            onClick={() => {
              const target = tabMenu.sheetId;
              setTabMenu(null);
              void copyTab(target);
            }}
          >
            复制工作表
          </button>
          <button
            type="button"
            className="office-menu-item"
            role="menuitem"
            data-testid="sheet-menu-hide"
            onClick={() => {
              const target = tabMenu.sheetId;
              setTabMenu(null);
              void setTabHidden(target, true);
            }}
          >
            隐藏工作表
          </button>
          <button
            type="button"
            className="office-menu-item"
            role="menuitem"
            data-testid="sheet-menu-show-hidden"
            onClick={() => {
              setTabMenu(null);
              setHiddenOpen(true);
            }}
          >
            显示隐藏工作表…
          </button>
          <div className="office-menu-sep" />
          <button
            type="button"
            className="office-menu-item"
            role="menuitem"
            onClick={() => {
              beginRenameTab(tabMenu.sheetId);
              setTabMenu(null);
            }}
          >
            重命名工作表
          </button>
          <button
            type="button"
            className="office-menu-item"
            role="menuitem"
            onClick={() => {
              freezeCells(selection.focus.row + 1, activeSheet.frozenCols ?? 0);
              setTabMenu(null);
            }}
          >
            冻结至当前行
          </button>
          <button
            type="button"
            className="office-menu-item"
            role="menuitem"
            onClick={() => {
              freezeCells(0, 0);
              setTabMenu(null);
            }}
          >
            取消冻结
          </button>
          <div className="office-menu-sep" />
          <div className="sh-tab-color-menu" data-testid="sheet-tab-color-picker">
            <span className="sh-tab-color-title">标签颜色</span>
            <div className="sh-tab-color-swatches">
              {(["#3370ff", "#00b42a", "#ff7d00", "#f53f3f", "#722ed1", "#0fc6c2", "#eb2f96", "#646a73"] as const).map(
                (swatch) => {
                  const currentTab = workbook.sheets.find((entry) => entry.id === tabMenu.sheetId);
                  return (
                    <button
                      key={swatch}
                      type="button"
                      className={`sh-tab-color-swatch ${currentTab?.tabColor === swatch ? "active" : ""}`}
                      style={{ background: swatch }}
                      title={`标签颜色 ${swatch}`}
                      aria-label={`标签颜色 ${swatch}`}
                      onClick={() => setTabColor(tabMenu.sheetId, swatch)}
                    />
                  );
                },
              )}
              <button
                type="button"
                className="sh-tab-color-clear"
                title="清除标签颜色"
                onClick={() => setTabColor(tabMenu.sheetId, null)}
              >
                无
              </button>
            </div>
          </div>
          <div className="office-menu-sep" />
          <button
            type="button"
            className="office-menu-item danger"
            role="menuitem"
            onClick={() => {
              const target = tabMenu.sheetId;
              setTabMenu(null);
              if (window.confirm("删除这个工作表？其中的数据会一起删除。")) deleteTab(target);
            }}
          >
            删除工作表
          </button>
        </div>
      )}

      {busy && (
        <div className="sh-busy-mask" aria-hidden>
          <span className="office-spinner" />
        </div>
      )}
    </div>
  );
}
