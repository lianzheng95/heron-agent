/**
 * 在线表格 — 服务层。
 *
 * 所有对 `office_sheets` 的读写都集中在这里：HTTP 路由和 Agent 工具只是两层薄壳。
 * 每个写操作都在一个 SQLite 事务里完成（内容 JSON + text_content + updated_at），
 * 因此一次请求不会留下「内容更新了但索引没更新」的中间状态。
 *
 * 约定：
 *   - 行列对外一律 1-based（at / 行号 / 列序号），内部 CellRange 是 0-based；
 *   - 失败抛 `SheetsError(status, code, 中文错误)`，由路由层映射成
 *     `{ ok:false, code, error }`，Agent 工具把它转成可读文本；
 *   - 公式值不落库：读取时用 formula.ts 现算，写操作后依赖自然更新；
 *   - 乐观并发：每次写都在同一事务里先校验可选的 expectedRevision（共享
 *     revision.ts），再写内容并把 revision +1；过期抛 RevisionConflictError（409）。
 *     不带 expectedRevision 的调用保持 last-writer-wins，但同样递增 revision。
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { nowIso, parseIso, uid } from "../../clock.js";
import { folderExists, listFolders } from "../folders.js";
import type { OfficeDb } from "../db.js";
import { assertExpectedRevision, currentRevision, readRevision, withRevisionWrite } from "../revision.js";
import type { OfficeAppStats, OfficeItemSummary, OfficeSearchHit } from "../types.js";
import {
  boolValue,
  cleanOptionalText,
  cleanText,
  intValue,
  parseJson,
  snippetFor,
  textMatches,
} from "../util.js";
import {
  DEFAULT_COL_COUNT,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_COUNT,
  DEFAULT_ROW_HEIGHT,
  MAX_CELL_IMAGES_PER_SHEET,
  MAX_COL_COUNT,
  MAX_COMMENT_ATTACHMENT_SIZE,
  MAX_COMMENT_ATTACHMENTS,
  MAX_CONDITIONAL_FORMATS,
  MAX_CONDITIONAL_FORMAT_SUGGESTIONS,
  MAX_FILTER_VIEWS,
  MAX_FLOATING_IMAGES_PER_SHEET,
  MAX_FROZEN,
  MAX_GROUPS_PER_SHEET,
  MAX_MERGE_AREAS,
  MAX_PIVOT_TABLES_PER_SHEET,
  MAX_PROTECTION_PASSWORD,
  MAX_ROW_COUNT,
  MAX_SPARKLINES_PER_SHEET,
  MAX_TABLE_RANGES_PER_SHEET,
  MAX_VALIDATIONS,
  COMMENT_ATTACHMENT_MIMES,
  MIN_COL_COUNT,
  MIN_PROTECTION_PASSWORD,
  MIN_ROW_COUNT,
  activeProtection,
  activeSheetFilter,
  applyStylePatch,
  cellKey,
  cleanCommentAttachmentName,
  cleanNumberFormat,
  cleanSheetName,
  commentAttachmentMimeFromUrl,
  createWorkbook,
  findSheet,
  formatRange,
  normalizeCellImage,
  normalizeChartTrendline,
  normalizeConditionalFormat,
  normalizeConditionalFormatSuggestion,
  normalizeConditionalFormats,
  normalizeAutoFilterRange,
  normalizeDataValidation,
  normalizeDataValidations,
  normalizeFilterView,
  normalizeFilterViews,
  normalizeFloatingImage,
  normalizeGroup,
  normalizeGroups,
  normalizeHiddenIndices,
  normalizeInput,
  normalizeNote,
  normalizeOutline,
  normalizePivotTable,
  normalizePrintSetup,
  normalizeProtection,
  normalizeSheetFilter,
  normalizeSparkline,
  normalizeSparklines,
  normalizeStylePatch,
  normalizeTableRanges,
  normalizeWorkbook,
  parseCellRef,
  parseCommentAttachmentDataUrl,
  parseSheetRange,
  parseSheetCommentAttachments,
  protectionAllowsCell,
  protectionAllowsRange,
  protectionHasPassword,
  protectionMessage,
  rangesOverlap,
  sanitizeCommentAttachment,
  sanitizeCommentAttachmentUrl,
  sheetFilterConditions,
  sheetFilterHiddenRows,
  sheetVisibilitySummary,
  shiftCells,
  styleEquals,
  uniqueSheetName,
  usedBounds,
  workbookTextContent,
  type Cell,
  type CellImage,
  type CellInput,
  type CellRange,
  type CellStyle,
  type CellStylePatch,
  type CFIconSetId,
  type CFThreshold,
  type ChartDef,
  type ChartTrendline,
  type ChartType,
  type CommentAttachment,
  type ComparisonOperator,
  type ConditionalOperator,
  type ConditionalFormat,
  type ConditionalFormatRule,
  type ConditionalFormatSuggestion,
  type DataValidation,
  type FilterView,
  type FloatingImage,
  type GroupOrientation,
  type PivotFieldOption,
  type PivotTableDef,
  type PrintSetup,
  type SheetFilter,
  type SheetFilterLogic,
  type SheetGroup,
  type SheetProtection,
  type SheetTab,
  type SheetTableRange,
  type SparklineDef,
  type SparklineType,
  type WorkbookContent,
} from "./model.js";
import {
  adjustFormulaReferences,
  adjustRangeReference,
  createEvaluator,
  formatDisplayValue,
  isFormulaError,
  shiftReferenceIndex,
  toJsonValue,
  translateFormulaRelative,
  type ComputedCellValue,
  type ReferenceShift,
} from "./formula.js";
import { isChartTrendlineType, isChartType, sanitizeTabColor } from "./model.js";
import { readImageUpload, saveImageUpload, uploadNameFromUrl } from "../docs/uploads.js";
import type { Store } from "../../store.js";
import {
  MAX_CLEAN_CELLS,
  MAX_CLEAN_PREVIEW,
  cleanCells,
  cleanReportSummary,
  type CleanOperationSummary,
  type CleanReport,
  type CleanCellChange,
} from "./clean.js";
import {
  computePivotForWorkbook,
  isPivotError,
  pivotMatrixToCsv,
  type PivotMatrix,
} from "./pivot.js";
import {
  findMatches,
  normalizeTargetRef,
  replaceMatches,
  describeFindOptions,
  type FindEngineResult,
  type FindMatch,
  type FindQueryOptions,
  type NormalizedFindOptions,
  type ReplaceEngineResult,
  type ReplaceEngineOptions,
} from "./find.js";
import { buildPrintPages, type PrintPages } from "./print.js";

// ------------------------------------------------------------------- errors

export class SheetsError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "SheetsError";
    this.status = status;
    this.code = code;
  }
}

export function isSheetsError(error: unknown): error is SheetsError {
  return error instanceof SheetsError;
}

function badRequest(message: string, code = "bad_request"): never {
  throw new SheetsError(400, code, message);
}

function notFound(message = "表格不存在"): never {
  throw new SheetsError(404, "not_found", message);
}

// -------------------------------------------------------------------- rows

export interface SheetRow {
  id: string;
  title: string;
  folder_id: string | null;
  icon: string | null;
  starred: number;
  trashed: number;
  trashed_at: string | null;
  content_json: string;
  text_content: string;
  /** 乐观并发版本号（legacy 行为 1，每次写 +1）。 */
  revision: number;
  created_at: string;
  updated_at: string;
}

const ROW_COLUMNS =
  "id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, revision, created_at, updated_at";

export function getSheetRow(db: OfficeDb, id: string): SheetRow | undefined {
  return db.get<SheetRow>(`SELECT ${ROW_COLUMNS} FROM office_sheets WHERE id = ?`, id);
}

function requireRow(db: OfficeDb, id: string): SheetRow {
  const row = getSheetRow(db, id);
  if (!row) notFound();
  return row;
}

export function loadWorkbook(row: SheetRow): WorkbookContent {
  return normalizeWorkbook(parseJson(row.content_json, null));
}

function previewText(workbook: WorkbookContent): string {
  const parts: string[] = workbook.sheets.map((sheet) => sheet.name);
  for (const sheet of workbook.sheets) {
    for (const cell of Object.values(sheet.cells)) {
      if (typeof cell.input === "string" && cell.input && !cell.input.startsWith("=")) {
        parts.push(cell.input.slice(0, 40));
        if (parts.length >= 6) break;
      }
      if (parts.length >= 6) break;
    }
    if (parts.length >= 6) break;
  }
  return parts.join(" · ").slice(0, 120);
}

function totalCells(workbook: WorkbookContent): number {
  return workbook.sheets.reduce((sum, sheet) => sum + Object.keys(sheet.cells).length, 0);
}

export interface SheetItem extends OfficeItemSummary {
  meta?: Record<string, unknown>;
}

export function rowToItem(row: SheetRow): SheetItem {
  const workbook = loadWorkbook(row);
  return {
    id: row.id,
    app: "sheets",
    title: row.title,
    ...(row.icon ? { icon: row.icon } : {}),
    starred: row.starred === 1,
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: readRevision(row),
    ...(row.text_content ? { preview: previewText(workbook) } : {}),
    meta: {
      sheets: workbook.sheets.length,
      sheetNames: workbook.sheets.map((sheet) => sheet.name).slice(0, 10),
      cells: totalCells(workbook),
    },
  };
}

function escapeLike(query: string): string {
  return query.replace(/[\\%_]/g, (match) => `\\${match}`);
}

// ---------------------------------------------------------------- workbook

export interface ListSheetsOptions {
  trashed?: boolean;
  folderId?: string;
  starred?: boolean;
  query?: string;
  limit?: number;
}

const LIST_LIMIT = 200;

export function listSheets(db: OfficeDb, options: ListSheetsOptions = {}): SheetItem[] {
  const conditions: string[] = ["trashed = ?"];
  const params: unknown[] = [options.trashed ? 1 : 0];
  if (options.folderId) {
    conditions.push("folder_id = ?");
    params.push(options.folderId);
  }
  if (options.starred) conditions.push("starred = 1");
  const query = cleanText(options.query, 100);
  if (query) {
    conditions.push("(title LIKE ? ESCAPE '\\' OR text_content LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(query)}%`;
    params.push(pattern, pattern);
  }
  const limit = Math.min(LIST_LIMIT, Math.max(1, options.limit ?? LIST_LIMIT));
  params.push(limit);
  return db
    .all<SheetRow>(
      `SELECT ${ROW_COLUMNS} FROM office_sheets WHERE ${conditions.join(" AND ")} ORDER BY starred DESC, updated_at DESC LIMIT ?`,
      ...params,
    )
    .filter((row) => !query || textMatches(row.title, query) || textMatches(row.text_content, query))
    .map(rowToItem);
}

function assertFolder(db: OfficeDb, folderId: string | undefined): void {
  if (folderId && !folderExists(db, folderId)) {
    throw new SheetsError(400, "invalid_folder", "文件夹不存在");
  }
}

export interface CreateSheetInput {
  title?: unknown;
  folderId?: unknown;
  icon?: unknown;
  /** API 契约里的 sheets: [{ name }]（也接受字符串数组）。 */
  sheets?: unknown;
  /** 扩展：空白 / budget / project / pivot 模板。 */
  template?: unknown;
  /** 扩展：直接给一份工作簿内容（导入/复制内部使用）。 */
  workbook?: unknown;
}

const TEMPLATE_IDS = [
  "blank",
  "budget",
  "project",
  "pivot",
  "okr",
  "crm",
  "inventory",
  "attendance",
  "expense",
  "kpi",
] as const;
export type SheetTemplateId = (typeof TEMPLATE_IDS)[number];

function sheetNamesFrom(input: CreateSheetInput): string[] {
  if (Array.isArray(input.sheets) && input.sheets.length) {
    const names: string[] = [];
    for (const item of input.sheets.slice(0, 20)) {
      if (typeof item === "string") names.push(item);
      else if (item && typeof item === "object") names.push(String((item as Record<string, unknown>).name ?? ""));
      else names.push("");
    }
    return names.map((name) => cleanSheetName(name));
  }
  return [];
}

/** 内置模板：让「新建表格」不只是空白页，同时给 Agent 一个可复用的起点。 */
export function buildTemplateWorkbook(templateRaw: unknown): WorkbookContent {
  const template = typeof templateRaw === "string" && (TEMPLATE_IDS as readonly string[]).includes(templateRaw)
    ? (templateRaw as SheetTemplateId)
    : "blank";
  if (template === "blank") return createWorkbook(["工作表1"]);
  const workbook = createWorkbook([""]);
  const sheet = workbook.sheets[0];
  const seed = (rows: Array<Array<string | number | boolean | null>>, formats: Record<string, CellStyle> = {}): void => {
    rows.forEach((row, rowIndex) => {
      row.forEach((value, colIndex) => {
        if (value === null || value === "") return;
        const ref = cellKey(rowIndex, colIndex);
        sheet.cells[ref] = { input: value, ...(formats[ref] ? { style: formats[ref] } : {}) };
      });
    });
  };
  const headerStyle: CellStyle = { bold: true, bg: "#e8f5ee", align: "center", color: "#0e4f32" };
  const numberStyle: CellStyle = { numberFormat: "number" };
  const currencyStyle: CellStyle = { numberFormat: "currency" };

  if (template === "budget") {
    sheet.name = "预算表";
    seed(
      [
        ["项目", "分类", "预算金额", "实际金额", "差额", "执行率"],
        ["房租", "居住", 4500, 4500, "=C2-D2", "=IF(C2=0,0,D2/C2)"],
        ["餐饮", "生活", 3000, 2650, "=C3-D3", "=IF(C3=0,0,D3/C3)"],
        ["交通", "生活", 800, 620, "=C4-D4", "=IF(C4=0,0,D4/C4)"],
        ["学习", "成长", 600, 899, "=C5-D5", "=IF(C5=0,0,D5/C5)"],
        ["娱乐", "生活", 500, 350, "=C6-D6", "=IF(C6=0,0,D6/C6)"],
        ["合计", "", "=SUM(C2:C6)", "=SUM(D2:D6)", "=C7-D7", "=IF(C7=0,0,D7/C7)"],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle,
        C2: currencyStyle, D2: currencyStyle, E2: currencyStyle,
        C3: currencyStyle, D3: currencyStyle, E3: currencyStyle,
        C4: currencyStyle, D4: currencyStyle, E4: currencyStyle,
        C5: currencyStyle, D5: currencyStyle, E5: currencyStyle,
        C6: currencyStyle, D6: currencyStyle, E6: currencyStyle,
        C7: { ...currencyStyle, bold: true }, D7: { ...currencyStyle, bold: true }, E7: { ...currencyStyle, bold: true },
        F2: { numberFormat: "percent" }, F3: { numberFormat: "percent" }, F4: { numberFormat: "percent" },
        F5: { numberFormat: "percent" }, F6: { numberFormat: "percent" }, F7: { numberFormat: "percent", bold: true },
      },
    );
    sheet.colWidths = { "0": 140, "1": 90, "2": 120, "3": 120, "4": 110, "5": 110 };
    sheet.frozenRows = 1;
  } else if (template === "project") {
    sheet.name = "项目管理";
    seed(
      [
        ["任务", "负责人", "状态", "优先级", "开始日期", "截止日期", "进度", "备注"],
        ["需求评审", "李雷", "已完成", "高", 45292, 45294, 1, "输出评审纪要"],
        ["产品设计", "韩梅梅", "进行中", "高", 45295, 45301, 0.6, "原型第二版"],
        ["技术方案", "李雷", "进行中", "中", 45297, 45303, 0.4, ""],
        ["开发实现", "张伟", "未开始", "中", 45304, 45318, 0, ""],
        ["测试验收", "王芳", "未开始", "高", 45319, 45324, 0, ""],
        ["上线复盘", "李雷", "未开始", "低", 45325, 45326, 0, ""],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle, G1: headerStyle, H1: headerStyle,
        E2: { numberFormat: "date" }, F2: { numberFormat: "date" }, E3: { numberFormat: "date" }, F3: { numberFormat: "date" },
        E4: { numberFormat: "date" }, F4: { numberFormat: "date" }, E5: { numberFormat: "date" }, F5: { numberFormat: "date" },
        E6: { numberFormat: "date" }, F6: { numberFormat: "date" }, E7: { numberFormat: "date" }, F7: { numberFormat: "date" },
        G2: { numberFormat: "percent" }, G3: { numberFormat: "percent" }, G4: { numberFormat: "percent" },
        G5: { numberFormat: "percent" }, G6: { numberFormat: "percent" }, G7: { numberFormat: "percent" },
      },
    );
    sheet.colWidths = { "0": 130, "1": 100, "2": 100, "3": 90, "4": 110, "5": 110, "6": 90, "7": 160 };
    sheet.frozenRows = 1;
  } else if (template === "okr") {
    sheet.name = "OKR追踪";
    seed(
      [
        ["目标 (O)", "关键结果 (KR)", "负责人", "目标值", "当前值", "完成率", "信心指数"],
        ["打造飞书级本地办公套件", "文档/表格/演示核心能力覆盖率", "产品组", 100, 96, "=IF(D2=0,0,E2/D2)", "9/10"],
        ["打造飞书级本地办公套件", "万行表格打开耗时(ms)低于阈值", "研发组", 1000, 780, "=IF(D3=0,0,D3/MAX(E3,D3))", "9/10"],
        ["提升个人 Agent 记忆精准度", "内部应用操作足迹自动感知率", "AI组", 100, 100, "=IF(D4=0,0,E4/D4)", "10/10"],
        ["提升个人 Agent 记忆精准度", "日报/周报一键导出与回溯可用率", "AI组", 100, 98, "=IF(D5=0,0,E5/D5)", "9/10"],
        ["整体平均达成率", "", "", "", "", "=AVERAGE(F2:F5)", ""],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle, G1: headerStyle,
        F2: { numberFormat: "percent" }, F3: { numberFormat: "percent" }, F4: { numberFormat: "percent" },
        F5: { numberFormat: "percent" }, F6: { numberFormat: "percent", bold: true },
      },
    );
    sheet.colWidths = { "0": 170, "1": 210, "2": 95, "3": 95, "4": 95, "5": 100, "6": 95 };
    sheet.frozenRows = 1;
  } else if (template === "crm") {
    sheet.name = "销售漏斗";
    seed(
      [
        ["客户名称", "行业", "阶段", "预计签约额", "赢单概率", "加权金额", "跟进人"],
        ["星云科技", "互联网", "商务谈判", 280000, 0.8, "=D2*E2", "陈晨"],
        ["远航制造", "高端制造", "方案演示", 450000, 0.5, "=D3*E3", "林涛"],
        ["青禾教育", "教育培训", "合同审批", 160000, 0.9, "=D4*E4", "陈晨"],
        ["极光医疗", "生物医药", "需求调研", 320000, 0.3, "=D5*E5", "赵敏"],
        ["漏斗总计", "", "", "=SUM(D2:D5)", "=AVERAGE(E2:E5)", "=SUM(F2:F5)", ""],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle, G1: headerStyle,
        D2: currencyStyle, D3: currencyStyle, D4: currencyStyle, D5: currencyStyle, D6: { ...currencyStyle, bold: true },
        E2: { numberFormat: "percent" }, E3: { numberFormat: "percent" }, E4: { numberFormat: "percent" }, E5: { numberFormat: "percent" }, E6: { numberFormat: "percent", bold: true },
        F2: currencyStyle, F3: currencyStyle, F4: currencyStyle, F5: currencyStyle, F6: { ...currencyStyle, bold: true },
      },
    );
    sheet.colWidths = { "0": 130, "1": 100, "2": 105, "3": 120, "4": 95, "5": 120, "6": 95 };
    sheet.frozenRows = 1;
  } else if (template === "inventory") {
    sheet.name = "库存台账";
    seed(
      [
        ["SKU编码", "商品名称", "期初库存", "本期入库", "本期出库", "当前结存", "安全库存", "补货预警"],
        ["SKU-1001", "无线机械键盘", 120, 80, 145, "=C2+D2-E2", 60, '=IF(F2<G2,"需补货","正常")'],
        ["SKU-1002", "4K 护眼显示器", 45, 30, 52, "=C3+D3-E3", 30, '=IF(F3<G3,"需补货","正常")'],
        ["SKU-1003", "人体工学支架", 200, 50, 90, "=C4+D4-E4", 80, '=IF(F4<G4,"需补货","正常")'],
        ["SKU-1004", "降噪会议耳机", 60, 20, 55, "=C5+D5-E5", 35, '=IF(F5<G5,"需补货","正常")'],
        ["合计", "", "=SUM(C2:C5)", "=SUM(D2:D5)", "=SUM(E2:E5)", "=SUM(F2:F5)", "", ""],
      ],
      Object.fromEntries(["A1", "B1", "C1", "D1", "E1", "F1", "G1", "H1"].map((r) => [r, headerStyle])),
    );
    sheet.colWidths = { "0": 110, "1": 145, "2": 95, "3": 95, "4": 95, "5": 95, "6": 95, "7": 100 };
    sheet.frozenRows = 1;
  } else if (template === "attendance") {
    sheet.name = "考勤统计";
    seed(
      [
        ["姓名", "部门", "应出勤(天)", "实际出勤", "请假(天)", "加班(小时)", "出勤率"],
        ["李雷", "研发部", 22, 22, 0, 12, "=D2/C2"],
        ["韩梅梅", "产品部", 22, 21, 1, 8, "=D3/C3"],
        ["张伟", "设计部", 22, 20.5, 1.5, 6, "=D4/C4"],
        ["王芳", "测试部", 22, 22, 0, 10, "=D5/C5"],
        ["团队平均", "", "=AVERAGE(C2:C5)", "=AVERAGE(D2:D5)", "=SUM(E2:E5)", "=SUM(F2:F5)", "=AVERAGE(G2:G5)"],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle, G1: headerStyle,
        G2: { numberFormat: "percent" }, G3: { numberFormat: "percent" }, G4: { numberFormat: "percent" },
        G5: { numberFormat: "percent" }, G6: { numberFormat: "percent", bold: true },
      },
    );
    sheet.colWidths = { "0": 100, "1": 100, "2": 110, "3": 100, "4": 95, "5": 110, "6": 100 };
    sheet.frozenRows = 1;
  } else if (template === "expense") {
    sheet.name = "费用报销";
    seed(
      [
        ["日期", "报销人", "费用类别", "事由说明", "含税金额", "税额", "不含税金额"],
        ["2026-12-02", "李雷", "差旅交通", "上海客户拜访高铁往返", 1106, 92.17, "=E2-F2"],
        ["2026-12-03", "李雷", "住宿费", "上海出差酒店 2 晚", 1360, 77.0, "=E3-F3"],
        ["2026-12-08", "韩梅梅", "云服务采购", "测试环境算力资源包", 2400, 135.85, "=E4-F4"],
        ["2026-12-10", "王芳", "办公用品", "团队白板与耗材采购", 380, 21.5, "=E5-F5"],
        ["报销合计", "", "", "", "=SUM(E2:E5)", "=SUM(F2:F5)", "=SUM(G2:G5)"],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle, G1: headerStyle,
        E2: currencyStyle, F2: currencyStyle, G2: currencyStyle,
        E3: currencyStyle, F3: currencyStyle, G3: currencyStyle,
        E4: currencyStyle, F4: currencyStyle, G4: currencyStyle,
        E5: currencyStyle, F5: currencyStyle, G5: currencyStyle,
        E6: { ...currencyStyle, bold: true }, F6: { ...currencyStyle, bold: true }, G6: { ...currencyStyle, bold: true },
      },
    );
    sheet.colWidths = { "0": 110, "1": 95, "2": 105, "3": 180, "4": 115, "5": 100, "6": 115 };
    sheet.frozenRows = 1;
  } else if (template === "kpi") {
    sheet.name = "绩效考核";
    seed(
      [
        ["考核维度", "权重", "评分标准", "自评分", "主管评分", "加权得分"],
        ["业务目标达成", 0.5, "核心里程碑按期高质量交付", 92, 94, "=E2*B2"],
        ["技术与质量改进", 0.25, "系统稳定性与自动化测试覆盖", 90, 92, "=E3*B3"],
        ["跨团队协作贡献", 0.15, "文档沉淀与跨组协同响应", 95, 93, "=E4*B4"],
        ["创新与复盘沉淀", 0.1, "工具提效与最佳实践分享", 88, 90, "=E5*B5"],
        ["综合评定", "=SUM(B2:B5)", "", "=AVERAGE(D2:D5)", "=AVERAGE(E2:E5)", "=SUM(F2:F5)"],
      ],
      {
        A1: headerStyle, B1: headerStyle, C1: headerStyle, D1: headerStyle, E1: headerStyle, F1: headerStyle,
        B2: { numberFormat: "percent" }, B3: { numberFormat: "percent" }, B4: { numberFormat: "percent" },
        B5: { numberFormat: "percent" }, B6: { numberFormat: "percent", bold: true },
        F6: { bold: true, numberFormat: "number" },
      },
    );
    sheet.colWidths = { "0": 140, "1": 85, "2": 210, "3": 90, "4": 95, "5": 105 };
    sheet.frozenRows = 1;
  } else {
    sheet.name = "数据源";
    seed(
      [
        ["月份", "区域", "产品", "销售额", "成本", "利润"],
        ["1月", "华东", "A", 120000, 72000, "=D2-E2"],
        ["1月", "华北", "A", 98000, 61000, "=D3-E3"],
        ["2月", "华东", "A", 135000, 78000, "=D4-E4"],
        ["2月", "华北", "B", 88000, 56000, "=D5-E5"],
        ["3月", "华东", "B", 152000, 86000, "=D6-E6"],
        ["3月", "华南", "A", 76000, 49000, "=D7-E7"],
        ["合计", "", "", "=SUM(D2:D7)", "=SUM(E2:E7)", "=SUM(F2:F7)"],
      ],
      Object.fromEntries([
        ...["A1", "B1", "C1", "D1", "E1", "F1"].map((ref) => [ref, headerStyle]),
        ...["D2", "E2", "F2", "D3", "E3", "F3", "D4", "E4", "F4", "D5", "E5", "F5", "D6", "E6", "F6", "D7", "E7", "F7"].map((ref) => [ref, numberStyle]),
        ...["D8", "E8", "F8"].map((ref) => [ref, { bold: true, numberFormat: "number" }]),
      ]),
    );
    sheet.colWidths = { "0": 90, "1": 90, "2": 80, "3": 120, "4": 120, "5": 120 };
    sheet.frozenRows = 1;
    // 透视素材：第二个工作表放一个可拖拽的透视图
    workbook.sheets.push({
      id: uid("sht"),
      name: "透视分析",
      rowCount: DEFAULT_ROW_COUNT,
      colCount: DEFAULT_COL_COUNT,
      cells: {
        A1: { input: "区域", style: headerStyle },
        B1: { input: "销售额合计", style: headerStyle },
        A2: { input: "华东" },
        B2: { input: "=SUMIF(数据源!B:B,A2,数据源!D:D)", style: numberStyle },
        A3: { input: "华北" },
        B3: { input: "=SUMIF(数据源!B:B,A3,数据源!D:D)", style: numberStyle },
        A4: { input: "华南" },
        B4: { input: "=SUMIF(数据源!B:B,A4,数据源!D:D)", style: numberStyle },
        A5: { input: "合计", style: { bold: true } },
        B5: { input: "=SUM(B2:B4)", style: { bold: true, numberFormat: "number" } },
      },
      merges: [],
      charts: [],
      frozenRows: 1,
    });
  }
  return normalizeWorkbook(workbook);
}
export function createSheet(db: OfficeDb, input: CreateSheetInput): SheetItem {
  const title = cleanText(input.title, 200) || "未命名表格";
  const folderId = cleanOptionalText(input.folderId, 80);
  assertFolder(db, folderId);
  const icon = cleanOptionalText(input.icon, 8);
  let workbook: WorkbookContent;
  if (input.workbook !== undefined) {
    workbook = normalizeWorkbook(input.workbook);
  } else {
    const template = cleanText(input.template, 20);
    workbook = template && template !== "blank" ? buildTemplateWorkbook(template) : createWorkbook(sheetNamesFrom(input));
  }
  const now = nowIso();
  const id = uid("shtdoc");
  db.run(
    `INSERT INTO office_sheets (id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?)`,
    id,
    title,
    folderId ?? null,
    icon ?? null,
    JSON.stringify(workbook),
    workbookTextContent(workbook),
    now,
    now,
  );
  return rowToItem(requireRow(db, id));
}

export interface WorkbookPayload {
  item: SheetItem;
  workbook: WorkbookContent;
  /** 当前服务端 revision（与 item.revision 一致，便于客户端链式写入）。 */
  revision: number;
  /** sheetId → 单元格 ref → 计算值 */
  computed: Record<string, Record<string, ComputedCellValue>>;
  /** 自定义公式条件格式的命中单元格（Batch 1，服务端公式引擎逐格求值）。 */
  conditionalMatches: ConditionalMatch[];
}

export interface ReadWorkbookOptions {
  sheetRef?: string;
  rangeText?: string;
}

export function readWorkbook(db: OfficeDb, id: string, options: ReadWorkbookOptions = {}): WorkbookPayload {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const revision = readRevision(row);
  const sheetRef = options.sheetRef || (options.rangeText ? workbook.sheets[0]?.id : undefined);
  if (sheetRef) {
    const sheet = requireSheet(workbook, sheetRef);
    let selected: SheetTab = sheet;
    if (options.rangeText) {
      const range = parseRange(options.rangeText, sheet, workbook);
      selected = {
        ...sheet,
        cells: pickCells(sheet, range),
        merges: (sheet.merges ?? []).filter((merge) => mergeIntersects(merge, range)),
      };
    }
    const computed = createEvaluator(workbook).describeSheet(selected);
    const budget: EvalBudget = { value: MAX_CUSTOM_CF_EVAL_CELLS };
    const selectedRange = options.rangeText ? parseRange(options.rangeText, sheet, workbook) : null;
    return {
      item: rowToItem(row),
      workbook: { ...workbook, sheets: [selected] },
      revision,
      computed: { [selected.id]: Object.fromEntries(computed) },
      conditionalMatches: options.rangeText
        ? evaluateCustomConditionalMatches(workbook, sheet, selectedRange, budget)
        : evaluateCustomConditionalMatches(workbook, sheet, null, budget),
    };
  }
  const evaluator = createEvaluator(workbook);
  const computed = Object.fromEntries(
    [...evaluator.describeWorkbook()].map(([sheetId, values]) => [sheetId, Object.fromEntries(values)]),
  );
  const budget: EvalBudget = { value: MAX_CUSTOM_CF_EVAL_CELLS };
  const conditionalMatches: ConditionalMatch[] = [];
  for (const sheet of workbook.sheets) {
    if (budget.value <= 0) break;
    conditionalMatches.push(...evaluateCustomConditionalMatches(workbook, sheet, null, budget));
  }
  return { item: rowToItem(row), workbook, revision, computed, conditionalMatches };
}

function pickCells(sheet: SheetTab, range: CellRange): Record<string, Cell> {
  const cells: Record<string, Cell> = {};
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    const parsed = parseCellRef(ref);
    if (!parsed) continue;
    if (
      parsed.row >= range.startRow &&
      parsed.row <= range.endRow &&
      parsed.col >= range.startCol &&
      parsed.col <= range.endCol
    ) {
      cells[ref] = cell;
    }
  }
  return cells;
}

function mergeIntersects(merge: string, range: CellRange): boolean {
  const parsed = parseSheetRange(merge, { allowWholeColumn: false, allowWholeRow: false });
  return parsed.ok && rangesOverlap(parsed.range, range);
}

function requireSheet(workbook: WorkbookContent, ref: string | undefined): SheetTab {
  const sheet = findSheet(workbook, ref);
  if (!sheet) throw new SheetsError(404, "invalid_sheet", `工作表不存在：${ref ?? ""}`);
  return sheet;
}

// ---------------------------------------------------- versions (Batch 3)
//
// 历史版本保存在 sheets 模块自己的 `office_sheet_versions` 表（幂等 CREATE，不依赖
// 共享 db.ts 的 schema 版本，因此老 office.db 打开后也能直接用）。快照策略：
//   - 每次成功保存内容时判断：无快照 → 建初始快照；距上一快照 ≥5 分钟 → 建；
//     内容 digest 变化显著（结构/视图变化，或 ≥20% 单元格变化）→ 建；
//   - 其余情况节流（避免每次自动保存都存版本）；
//   - 每份工作簿保留 ≤50 条，超出按 created_at/rowid 裁剪最旧。

export const MAX_VERSIONS_PER_SHEET = 50;
export const VERSION_SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;
export const VERSION_SIGNIFICANT_CELL_RATIO = 0.2;
const VERSION_TABLE = "office_sheet_versions";
/** 每个 OfficeDb 只需建表一次（CREATE IF NOT EXISTS 本身幂等，这里避免重复执行）。 */
const versionTableReady = new WeakSet<OfficeDb>();

export function ensureVersionTable(db: OfficeDb): void {
  if (versionTableReady.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS ${VERSION_TABLE} (
  id TEXT PRIMARY KEY,
  sheet_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content_json TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_sheet_versions_sheet ON ${VERSION_TABLE} (sheet_id, created_at DESC);`);
  versionTableReady.add(db);
}

interface SheetVersionRow {
  id: string;
  sheet_id: string;
  title: string;
  content_json: string;
  label: string | null;
  created_at: string;
}

const VERSION_COLUMNS = "id, sheet_id, title, content_json, label, created_at";

export interface SheetVersionSummary {
  id: string;
  /** 快照标题（保存时的表格标题）。 */
  title: string;
  label: string;
  createdAt: string;
  /** 工作簿结构统计：工作表数 / 非空单元格数 / 最大已用行数 / 最大已用列数。 */
  sheetCount: number;
  cellCount: number;
  rowCount: number;
  colCount: number;
  /** content_json 字节数（列表展示用）。 */
  size: number;
}

export interface SheetVersionPreview extends SheetVersionSummary {
  /** 快照内容（已归一化；只读预览，不写库）。 */
  workbook: WorkbookContent;
  /** 第一张表的显示值矩阵（最多 20 行 × 12 列）。 */
  preview: string[][];
  previewSheet: string;
}

export interface CreateVersionInput {
  label?: unknown;
}

export interface CreateVersionResult {
  version: SheetVersionSummary;
  /** 当前工作簿 revision（存版不改内容，因此不递增）。 */
  revision: number;
}

export interface RestoreVersionResult {
  version: SheetVersionSummary;
  revision: number;
  /** 恢复前自动备份的快照 id（可再次恢复到恢复前状态）。 */
  backupId: string;
}

function versionStats(workbook: WorkbookContent): {
  sheetCount: number;
  cellCount: number;
  rowCount: number;
  colCount: number;
} {
  let cellCount = 0;
  let rowCount = 0;
  let colCount = 0;
  for (const sheet of workbook.sheets) {
    const cells = Object.keys(sheet.cells).length;
    cellCount += cells;
    if (!cells) continue;
    const bounds = usedBounds(sheet);
    rowCount = Math.max(rowCount, bounds.maxRow + 1);
    colCount = Math.max(colCount, bounds.maxCol + 1);
  }
  return { sheetCount: workbook.sheets.length, cellCount, rowCount, colCount };
}

function versionSummaryFromRow(row: SheetVersionRow): SheetVersionSummary {
  const workbook = normalizeWorkbook(parseJson(row.content_json, null));
  const stats = versionStats(workbook);
  return {
    id: row.id,
    title: row.title,
    label: row.label || "快照",
    createdAt: row.created_at,
    ...stats,
    size: Buffer.byteLength(row.content_json, "utf8"),
  };
}

function contentDigest(contentJson: string): string {
  return createHash("sha256").update(contentJson).digest("hex");
}

export type SnapshotReason = "initial" | "interval" | "significant" | "throttled" | "unchanged";

export interface AutoSnapshotInput {
  hasSnapshot: boolean;
  lastCreatedAt?: string;
  lastDigest?: string;
  nextDigest: string;
  significantChange: boolean;
  nowMs: number;
  intervalMs?: number;
}

export interface SnapshotDecision {
  create: boolean;
  reason: SnapshotReason;
}

/**
 * 自动快照决策（纯函数，便于单测）：
 *   digest 未变 → unchanged；首存 → initial；≥5 分钟 → interval；
 *   显著变化 → significant；否则节流不存。
 */
export function decideAutoSnapshot(input: AutoSnapshotInput): SnapshotDecision {
  if (input.lastDigest && input.lastDigest === input.nextDigest) return { create: false, reason: "unchanged" };
  if (!input.hasSnapshot) return { create: true, reason: "initial" };
  const interval = input.intervalMs ?? VERSION_SNAPSHOT_INTERVAL_MS;
  const lastAt = parseIso(input.lastCreatedAt, 0);
  if (input.nowMs - lastAt >= interval) return { create: true, reason: "interval" };
  if (input.significantChange) return { create: true, reason: "significant" };
  return { create: false, reason: "throttled" };
}

/** 覆盖表结构/视图的状态签名：任何变化都视为显著（不只是单元格内容）。 */
function workbookStructureSignature(workbook: WorkbookContent): string {
  return JSON.stringify(
    workbook.sheets.map((sheet) => ({
      id: sheet.id,
      name: sheet.name,
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      merges: sheet.merges ?? [],
      charts: sheet.charts ?? [],
      conditionalFormats: sheet.conditionalFormats ?? [],
      validations: sheet.validations ?? [],
      filter: sheet.filter ?? null,
      filterViews: sheet.filterViews ?? [],
      activeFilterViewId: sheet.activeFilterViewId ?? null,
      sparklines: sheet.sparklines ?? [],
      tableRanges: sheet.tableRanges ?? [],
      groups: sheet.groups ?? [],
      hiddenRows: sheet.hiddenRows ?? [],
      hiddenCols: sheet.hiddenCols ?? [],
      cellImages: sheet.cellImages ?? [],
      floatingImages: sheet.floatingImages ?? [],
      protection: sheet.protection ?? null,
      frozenRows: sheet.frozenRows ?? 0,
      frozenCols: sheet.frozenCols ?? 0,
      colWidths: sheet.colWidths ?? {},
      rowHeights: sheet.rowHeights ?? {},
    })),
  );
}

/**
 * 「内容 digest 变化显著」的判定：结构/视图变化，或 ≥20% 的非空单元格差异。
 * 普通键入只改一两个单元格，因此会被 5 分钟节流拦住。
 */
export function isSignificantWorkbookChange(previous: WorkbookContent, next: WorkbookContent): boolean {
  if (workbookStructureSignature(previous) !== workbookStructureSignature(next)) return true;
  const nextById = new Map(next.sheets.map((sheet) => [sheet.id, sheet]));
  let changed = 0;
  let total = 0;
  for (const before of previous.sheets) {
    const after = nextById.get(before.id);
    const refs = new Set([...Object.keys(before.cells), ...Object.keys(after?.cells ?? {})]);
    total += refs.size;
    for (const ref of refs) {
      if (cellFingerprint(before.cells[ref]) !== cellFingerprint(after?.cells[ref])) changed += 1;
    }
  }
  return changed / Math.max(1, total) >= VERSION_SIGNIFICANT_CELL_RATIO;
}

function insertVersionRow(
  db: OfficeDb,
  sheetId: string,
  title: string,
  contentJson: string,
  label: string,
  createdAt: string,
): string {
  const id = uid("sver");
  db.run(
    `INSERT INTO ${VERSION_TABLE} (id, sheet_id, title, content_json, label, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    sheetId,
    title,
    contentJson,
    label,
    createdAt,
  );
  trimVersions(db, sheetId);
  return id;
}

/** 裁剪到 ≤50 条：按 created_at DESC, rowid DESC 保留最新，删除更旧的。 */
export function trimVersions(db: OfficeDb, sheetId: string): number {
  const count = db.count(VERSION_TABLE, "sheet_id = ?", sheetId);
  if (count <= MAX_VERSIONS_PER_SHEET) return 0;
  const extra = count - MAX_VERSIONS_PER_SHEET;
  return db.run(
    `DELETE FROM ${VERSION_TABLE} WHERE sheet_id = ? AND id IN (
       SELECT id FROM ${VERSION_TABLE} WHERE sheet_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?
     )`,
    sheetId,
    sheetId,
    extra,
  ).changes;
}

/** 保存成功后的自动快照（在 persistWorkbook 的事务里调用；返回新版本 id 或 undefined）。 */
function maybeAutoSnapshot(
  db: OfficeDb,
  sheetId: string,
  previous: SheetRow | undefined,
  contentJson: string,
  workbook: WorkbookContent,
  now: string,
): string | undefined {
  ensureVersionTable(db);
  const last = db.get<SheetVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM ${VERSION_TABLE} WHERE sheet_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    sheetId,
  );
  const previousWorkbook = previous ? normalizeWorkbook(parseJson(previous.content_json, null)) : undefined;
  const decision = decideAutoSnapshot({
    hasSnapshot: Boolean(last),
    ...(last?.created_at ? { lastCreatedAt: last.created_at } : {}),
    ...(last ? { lastDigest: contentDigest(last.content_json) } : {}),
    nextDigest: contentDigest(contentJson),
    significantChange: previousWorkbook ? isSignificantWorkbookChange(previousWorkbook, workbook) : true,
    nowMs: Date.parse(now) || Date.now(),
  });
  if (!decision.create) return undefined;
  const label =
    decision.reason === "initial"
      ? "初始快照"
      : decision.reason === "significant"
        ? "自动快照（内容变化较大）"
        : "自动快照";
  return insertVersionRow(db, sheetId, previous?.title ?? "未命名表格", contentJson, label, now);
}

function requireVersionRowById(db: OfficeDb, sheetId: string, versionId: string): SheetVersionRow {
  const version = db.get<SheetVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM ${VERSION_TABLE} WHERE id = ? AND sheet_id = ?`,
    versionId,
    sheetId,
  );
  if (!version) throw new SheetsError(404, "not_found", `版本不存在：${versionId}`);
  return version;
}

/** 版本列表（新→旧）。 */
export function listVersions(
  db: OfficeDb,
  id: string,
): { versions: SheetVersionSummary[]; revision: number; max: number } {
  ensureVersionTable(db);
  const row = requireRow(db, id);
  const rows = db.all<SheetVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM ${VERSION_TABLE} WHERE sheet_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200`,
    id,
  );
  return {
    versions: rows.map(versionSummaryFromRow),
    revision: readRevision(row),
    max: MAX_VERSIONS_PER_SHEET,
  };
}

/** 手动存版（不修改内容、不递增 revision；支持 expectedRevision 校验当前版本）。 */
export function createVersion(db: OfficeDb, id: string, input: CreateVersionInput = {}, expected?: number): CreateVersionResult {
  ensureVersionTable(db);
  const row = requireRow(db, id);
  const revision = assertExpectedRevision(db, SHEET_TABLE, id, expected);
  const label = cleanText(input.label, 60) || "手动保存";
  const versionId = insertVersionRow(db, id, row.title, row.content_json, label, nowIso());
  return { version: versionSummaryFromRow(requireVersionRowById(db, id, versionId)), revision };
}

function versionPreviewRows(workbook: WorkbookContent): { sheetName: string; rows: string[][] } {
  const sheet = workbook.sheets[0];
  if (!sheet) return { sheetName: "", rows: [] };
  const evaluator = createEvaluator(workbook);
  const bounds = usedBounds(sheet);
  const lastRow = Math.min(bounds.maxRow, 19);
  const lastCol = Math.min(bounds.maxCol, 11);
  const rows: string[][] = [];
  for (let row = 0; row <= lastRow; row += 1) {
    const line: string[] = [];
    for (let col = 0; col <= lastCol; col += 1) line.push(evaluator.describeCell(sheet, cellKey(row, col)).display);
    rows.push(line);
  }
  return { sheetName: sheet.name, rows };
}

/** 版本预览：返回快照内容与第一张表前 20×12 的显示值矩阵。 */
export function previewVersion(db: OfficeDb, id: string, versionId: string): SheetVersionPreview {
  ensureVersionTable(db);
  requireRow(db, id);
  const version = requireVersionRowById(db, id, versionId);
  const workbook = normalizeWorkbook(parseJson(version.content_json, null));
  const preview = versionPreviewRows(workbook);
  return { ...versionSummaryFromRow(version), workbook, preview: preview.rows, previewSheet: preview.sheetName };
}

/**
 * 恢复到指定版本：内容整体替换为快照内容、revision+1（可带 expectedRevision）。
 * 恢复前会把手上的内容另存为「恢复前备份」快照，方便反悔；受保护工作表按整本保存
 * 的同一规则校验（403）。
 */
export function restoreVersion(
  db: OfficeDb,
  id: string,
  versionId: string,
  expected?: number,
  options: { now?: Date } = {},
): RestoreVersionResult {
  ensureVersionTable(db);
  const row = requireRow(db, id);
  const version = requireVersionRowById(db, id, versionId);
  const previous = loadWorkbook(row);
  const workbook = normalizeWorkbook(parseJson(version.content_json, null));
  assertWorkbookPatchAllowed(previous, workbook, false);
  const revision = persistWorkbook(db, id, workbook, expected, options);
  // Batch 6：恢复到不含某些工作表的版本时，级联清理这些表的评论。
  cascadeRemovedTabComments(db, id, previous, workbook);
  const backupId = insertVersionRow(
    db,
    id,
    row.title,
    row.content_json,
    `恢复前备份（${version.label || "快照"}）`,
    nowIso(options.now),
  );
  return { version: versionSummaryFromRow(version), revision, backupId };
}

const SHEET_TABLE = "office_sheets" as const;

/**
 * 同一事务内：校验 expectedRevision → 写整本工作簿（JSON + 全文索引 + 时间）→ revision +1。
 * 过期时抛共享的 RevisionConflictError（路由映射 409，工具转中文 isError）。
 * 返回新 revision。
 */
function persistWorkbook(
  db: OfficeDb,
  id: string,
  workbook: WorkbookContent,
  expected?: number,
  options: { now?: Date } = {},
): number {
  const contentJson = JSON.stringify(workbook);
  const text = workbookTextContent(workbook);
  const now = nowIso(options.now);
  const previous = getSheetRow(db, id);
  return withRevisionWrite(db, SHEET_TABLE, id, expected, () => {
    db.run("UPDATE office_sheets SET content_json = ?, text_content = ?, updated_at = ? WHERE id = ?", contentJson, text, now, id);
    // Batch 3：每次成功保存后按「≥5 分钟 或 内容显著变化」策略自动存快照（同一事务）。
    maybeAutoSnapshot(db, id, previous, contentJson, workbook, now);
  }).revision;
}

/** 非内容字段（标题/图标/收藏/文件夹/回收站/恢复）同样原子校验并递增 revision。 */
function writeSheetRow(db: OfficeDb, id: string, expected: number | undefined, write: () => void): number {
  return withRevisionWrite(db, SHEET_TABLE, id, expected, write).revision;
}

function assertIdentifierLength(value: unknown, label: string, max: number, required = false): string {
  const text = cleanText(value, max);
  if (required && !text) badRequest(`${label}不能为空`);
  return text;
}

export interface SheetMetaPatch {
  title?: unknown;
  icon?: unknown;
  starred?: unknown;
  folderId?: unknown;
  trashed?: unknown;
}

export function updateSheetMeta(db: OfficeDb, id: string, patch: SheetMetaPatch, expected?: number): SheetItem {
  requireRow(db, id);
  const fields: string[] = [];
  const params: unknown[] = [];
  if (patch.title !== undefined) {
    const title = assertIdentifierLength(patch.title, "标题", 200, true);
    fields.push("title = ?");
    params.push(title);
  }
  if (patch.icon !== undefined) {
    fields.push("icon = ?");
    params.push(cleanOptionalText(patch.icon, 8) ?? null);
  }
  if (patch.starred !== undefined) {
    fields.push("starred = ?");
    params.push(boolValue(patch.starred) ? 1 : 0);
  }
  if (patch.folderId !== undefined) {
    const folderId = cleanOptionalText(patch.folderId, 80);
    assertFolder(db, folderId);
    fields.push("folder_id = ?");
    params.push(folderId ?? null);
  }
  if (patch.trashed !== undefined) {
    const trashed = boolValue(patch.trashed);
    fields.push("trashed = ?", "trashed_at = ?");
    params.push(trashed ? 1 : 0, trashed ? nowIso() : null);
  }
  if (!fields.length) badRequest("没有需要更新的字段");
  fields.push("updated_at = ?");
  params.push(nowIso(), id);
  writeSheetRow(db, id, expected, () => {
    db.run(`UPDATE office_sheets SET ${fields.join(", ")} WHERE id = ?`, ...params);
  });
  return rowToItem(requireRow(db, id));
}

/**
 * 整本工作簿写入时的保护校验（Batch 2）：自动保存 / 撤销重做走这条路径，
 * 因此必须逐格对比旧内容，range 保护下不允许修改可编辑区域之外的值/样式/备注；
 * structure 保护下不允许行列数、合并、表名/顺序变化。`unlockProtection` 可显式绕过。
 */
function assertWorkbookPatchAllowed(
  previous: WorkbookContent,
  next: WorkbookContent,
  unlockProtection: boolean,
): void {
  // Batch 5：带密码保护的工作表，整本保存也必须先解锁（裸 unlockProtection 不生效）。
  for (const sheet of previous.sheets) {
    if (!sheet.protection?.passwordHash || hasActiveUnlock(sheet.id)) continue;
    const after = next.sheets.find((candidate) => candidate.id === sheet.id);
    if (!after || JSON.stringify(after) !== JSON.stringify(sheet)) throw lockedError(sheet);
  }
  if (unlockProtection) return;
  const nextById = new Map(next.sheets.map((sheet) => [sheet.id, sheet]));
  if (previous.sheets.length !== next.sheets.length) {
    const protectedSheet = previous.sheets.find((sheet) => activeProtection(sheet)?.mode === "structure");
    if (protectedSheet) {
      throw new SheetsError(403, "protected", protectionMessage(protectedSheet));
    }
  }
  for (const before of previous.sheets) {
    const after = nextById.get(before.id);
    const protection = activeProtection(before);
    if (!protection) continue;
    if (!after) {
      throw new SheetsError(403, "protected", protectionMessage(before));
    }
    if (protection.mode === "structure") {
      const structural =
        after.name !== before.name ||
        after.rowCount !== before.rowCount ||
        after.colCount !== before.colCount ||
        JSON.stringify(after.merges ?? []) !== JSON.stringify(before.merges ?? []);
      if (structural) throw new SheetsError(403, "protected", protectionMessage(before));
      continue;
    }
    // range 保护：逐格对比值/样式/备注，任何区域外的变化都拒绝整本保存。
    const refs = new Set([...Object.keys(before.cells), ...Object.keys(after.cells)]);
    for (const ref of refs) {
      if (cellFingerprint(before.cells[ref]) === cellFingerprint(after.cells[ref])) continue;
      const parsed = parseCellRef(ref);
      if (parsed && protectionAllowsCell(before, parsed.row, parsed.col)) continue;
      throw new SheetsError(403, "protected", protectionMessage(before));
    }
  }
  // 新增工作表不受既有工作表的保护约束（保护是「每张表」的）。
}

/**
 * 评论级联清理（Batch 6）：整本 content PATCH / 历史版本恢复可能删除工作表，
 * 这些路径不走 deleteTab，需要在这里对比前后工作表并清理被删除表的评论。
 */
function cascadeRemovedTabComments(
  db: OfficeDb,
  id: string,
  previous: WorkbookContent,
  next: WorkbookContent,
): number {
  const nextIds = new Set(next.sheets.map((sheet) => sheet.id));
  let removed = 0;
  for (const sheet of previous.sheets) {
    if (!nextIds.has(sheet.id)) removed += cascadeDeleteComments(db, id, sheet.id);
  }
  return removed;
}

export function updateWorkbookContent(
  db: OfficeDb,
  id: string,
  content: unknown,
  expected?: number,
  options: { unlockProtection?: boolean; now?: Date } = {},
): WorkbookPayload {
  const row = requireRow(db, id);
  if (!content || typeof content !== "object") badRequest("content 必须是工作簿对象");
  const previous = loadWorkbook(row);
  const workbook = normalizeWorkbook(content);
  assertWorkbookPatchAllowed(previous, workbook, options.unlockProtection === true);
  persistWorkbook(db, id, workbook, expected, options.now ? { now: options.now } : {});
  // Batch 6：前端删除工作表走「本地 mutate + 整本 content PATCH」，这里补上评论级联清理。
  cascadeRemovedTabComments(db, id, previous, workbook);
  return readWorkbook(db, id);
}

export function trashSheet(db: OfficeDb, id: string, expected?: number): SheetItem {
  requireRow(db, id);
  const now = nowIso();
  writeSheetRow(db, id, expected, () => {
    db.run("UPDATE office_sheets SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?", now, now, id);
  });
  return rowToItem(requireRow(db, id));
}

export function restoreSheet(db: OfficeDb, id: string, expected?: number): SheetItem {
  requireRow(db, id);
  writeSheetRow(db, id, expected, () => {
    db.run("UPDATE office_sheets SET trashed = 0, trashed_at = NULL, updated_at = ? WHERE id = ?", nowIso(), id);
  });
  return rowToItem(requireRow(db, id));
}

export function deleteSheet(
  db: OfficeDb,
  id: string,
  force = false,
  expected?: number,
): { deleted: boolean; trashed: boolean; revision?: number } {
  const row = requireRow(db, id);
  if (row.trashed !== 1 && !force) {
    const item = trashSheet(db, id, expected);
    return { deleted: false, trashed: true, revision: item.revision };
  }
  // 彻底删除后没有「新 revision」可返回：事务内只校验 expected 再删除，避免误删别人刚写入的版本。
  db.transaction(() => {
    assertExpectedRevision(db, SHEET_TABLE, id, expected);
    ensureVersionTable(db);
    // Batch 3：彻底删除工作簿时一并清理历史版本（回收站阶段保留，可恢复）。
    db.run(`DELETE FROM ${VERSION_TABLE} WHERE sheet_id = ?`, id);
    // Batch 6：评论独立成表，彻底删除工作簿时一并清理（回收站阶段保留，可随恢复找回）。
    cascadeDeleteComments(db, id);
    db.run("DELETE FROM office_sheets WHERE id = ?", id);
  });
  return { deleted: true, trashed: false };
}

export function duplicateSheet(db: OfficeDb, id: string): SheetItem {
  const row = requireRow(db, id);
  const now = nowIso();
  const copyId = uid("shtdoc");
  db.run(
    `INSERT INTO office_sheets (id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?)`,
    copyId,
    `${row.title} 副本`.slice(0, 200),
    row.folder_id,
    row.icon,
    row.content_json,
    row.text_content,
    now,
    now,
  );
  return rowToItem(requireRow(db, copyId));
}

export interface CreateFromSheetsInput {
  title?: unknown;
  folderId?: unknown;
}

/** 导入用：用现成的 sheets 数据直接建一个工作簿。 */
export function createWorkbookFromSheets(db: OfficeDb, input: CreateFromSheetsInput, sheets: unknown[]): SheetItem {
  const title = cleanText(input.title, 200) || "导入的表格";
  const folderId = cleanOptionalText(input.folderId, 80);
  assertFolder(db, folderId);
  const workbook = normalizeWorkbook({ schema: 1, sheets });
  const now = nowIso();
  const id = uid("shtdoc");
  db.run(
    `INSERT INTO office_sheets (id, title, folder_id, icon, starred, trashed, trashed_at, content_json, text_content, created_at, updated_at)
     VALUES (?, ?, ?, NULL, 0, 0, NULL, ?, ?, ?, ?)`,
    id,
    title,
    folderId ?? null,
    JSON.stringify(workbook),
    workbookTextContent(workbook),
    now,
    now,
  );
  return rowToItem(requireRow(db, id));
}

// --------------------------------------------------------------- range ops

function parseRange(input: unknown, sheet: SheetTab, workbook: WorkbookContent): CellRange {
  const parsed = parseSheetRange(input, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    sheetNames: workbook.sheets.map((candidate) => candidate.name),
    defaultSheet: sheet.name,
  });
  if (!parsed.ok) throw new SheetsError(400, "invalid_range", parsed.error);
  if (parsed.range.sheet && parsed.range.sheet.toLowerCase() !== sheet.name.toLowerCase()) {
    throw new SheetsError(400, "invalid_range", `区域必须位于工作表「${sheet.name}」内`);
  }
  return parsed.range;
}

function ensureSheetSize(sheet: SheetTab, rows: number, cols: number): void {
  if (rows > MAX_ROW_COUNT || cols > MAX_COL_COUNT) {
    throw new SheetsError(400, "too_large", `超出最大行列数（${MAX_ROW_COUNT} 行 / ${MAX_COL_COUNT} 列）`);
  }
  sheet.rowCount = Math.max(sheet.rowCount, Math.min(MAX_ROW_COUNT, rows));
  sheet.colCount = Math.max(sheet.colCount, Math.min(MAX_COL_COUNT, cols));
}

// -------------------------------------------------------- sheet protection
//
// Batch 2：structure / range 两种保护，所有写入口在服务端校验（403 protected）。
// Batch 5：保护可设置密码（scrypt 加盐哈希，`salt:hash` 落库），
//   - 设置/修改/清除密码都需要「已解锁」或提供当前密码（避免绕过）；
//   - 解锁端点校验密码后签发一次性 token（内存 Map，10 分钟有效），同时授予
//     该工作表 10 分钟的会话解锁（Agent 工具与前端自动保存都能在有效期内写入）；
//   - 带密码的保护不再接受裸 `unlockProtection: true` 绕过（必须解锁或提供密码）。
//
// 语义：
//   - structure：禁止行列增删、合并、重命名/重排/删除工作表等结构变更；
//   - range：仅允许编辑 `ranges` 覆盖的单元格，其余单元格只读；
//   - 两者都只校验「会改内容/结构」的操作，筛选、条件格式、备注、图表等视图/标注仍可操作；
//   - 无密码保护保持 Batch 2 行为：显式传 `unlockProtection: true` 的单次写操作可以绕过。

/** 解锁 token / 会话授予的有效期（毫秒）。 */
export const UNLOCK_TTL_MS = 10 * 60 * 1000;
const unlockTokens = new Map<string, { sheetId: string; expiresAt: number }>();
/** sheetId → 会话解锁到期时间（服务进程内有效；运行期由 10 分钟 TTL 控制）。 */
const unlockGrants = new Map<string, number>();

function nowMs(): number {
  return Date.now();
}

/** scrypt 加盐哈希：`salt:hash`（salt 16 字节、hash 32 字节，hex）。 */
export function hashProtectionPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

/** 校验密码与落库哈希是否匹配（常量时间比较）。 */
export function verifyProtectionPassword(password: string, stored: string | undefined): boolean {
  if (!stored || typeof password !== "string") return false;
  const [salt, expected] = stored.toLowerCase().split(":");
  if (!salt || !expected || !/^[0-9a-f]+$/.test(salt) || !/^[0-9a-f]+$/.test(expected)) return false;
  try {
    const actual = scryptSync(password, salt, expected.length / 2).toString("hex");
    const actualBuffer = Buffer.from(actual, "hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    if (actualBuffer.length !== expectedBuffer.length) return false;
    return timingSafeEqual(actualBuffer, expectedBuffer);
  } catch {
    return false;
  }
}

/** 校验保护密码输入：返回 `{ hash }` / `{ clear: true }` / `undefined`（不修改）。 */
function resolveProtectionPassword(
  input: { password?: unknown; currentPassword?: unknown },
  sheet: SheetTab,
): { hash?: string; clear?: boolean } | undefined {
  const raw = input.password;
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return { clear: true };
  if (typeof raw !== "string") badRequest("password 必须是字符串（4–64 个字符）");
  if ([...raw].length < MIN_PROTECTION_PASSWORD || [...raw].length > MAX_PROTECTION_PASSWORD) {
    badRequest(`密码长度需为 ${MIN_PROTECTION_PASSWORD}–${MAX_PROTECTION_PASSWORD} 个字符`);
  }
  if (sheet.protection?.passwordHash) {
    const current = typeof input.currentPassword === "string" ? input.currentPassword : "";
    if (!hasActiveUnlock(sheet.id) && !verifyProtectionPassword(current, sheet.protection.passwordHash)) {
      throw new SheetsError(403, "locked", "工作表已设置保护密码：修改/清除密码前请先解锁或提供当前密码");
    }
  }
  return { hash: hashProtectionPassword(raw) };
}

/** 保护设置写入前的密码校验：已解锁或提供正确当前密码才允许修改/解除。 */
function assertProtectionChangeAllowed(sheet: SheetTab, passwordInput: unknown): void {
  if (!sheet.protection?.passwordHash) return;
  if (hasActiveUnlock(sheet.id)) return;
  if (typeof passwordInput === "string" && verifyProtectionPassword(passwordInput, sheet.protection.passwordHash)) return;
  throw new SheetsError(
    403,
    "locked",
    `工作表「${sheet.name}」已设置保护密码：请先通过解锁接口（POST /tabs/:sheetId/unlock）解锁，或提供当前密码。`,
  );
}

/** 该工作表是否处于「已解锁」会话窗口内（密码保护的工作表写操作需要）。 */
export function hasActiveUnlock(sheetId: string): boolean {
  const expiresAt = unlockGrants.get(sheetId);
  if (!expiresAt) return false;
  if (expiresAt <= nowMs()) {
    unlockGrants.delete(sheetId);
    return false;
  }
  return true;
}

/** 清空解锁会话（测试/解除保护时使用；不影响已签发的 token）。 */
export function clearUnlockGrant(sheetId: string): void {
  unlockGrants.delete(sheetId);
}

export interface UnlockResult {
  sheetId: string;
  sheetName: string;
  unlocked: boolean;
  passwordRequired: boolean;
  token?: string;
  expiresAt?: string;
  revision: number;
}

/**
 * 解锁工作表：校验密码成功后签发 token（内存 Map，默认 10 分钟）并授予会话解锁。
 * 无密码保护的工作表返回 `passwordRequired: false`（无需解锁，仍按 Batch 2 语义拦截写操作）。
 */
export function unlockSheet(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  password: unknown,
  options: { ttlMs?: number } = {},
): UnlockResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const revision = readRevision(row);
  if (!sheet.protection?.passwordHash) {
    return {
      sheetId: sheet.id,
      sheetName: sheet.name,
      unlocked: false,
      passwordRequired: false,
      revision,
    };
  }
  if (typeof password !== "string" || !password) {
    throw new SheetsError(400, "bad_request", "缺少 password（解锁工作表需要保护密码）");
  }
  if (!verifyProtectionPassword(password, sheet.protection.passwordHash)) {
    throw new SheetsError(403, "invalid_password", "密码错误，无法解锁工作表");
  }
  const ttl = Math.max(0, options.ttlMs ?? UNLOCK_TTL_MS);
  const token = randomBytes(24).toString("hex");
  const expiresAt = nowMs() + ttl;
  unlockTokens.set(token, { sheetId: sheet.id, expiresAt });
  if (ttl > 0) unlockGrants.set(sheet.id, expiresAt);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    unlocked: true,
    passwordRequired: true,
    token,
    expiresAt: new Date(expiresAt).toISOString(),
    revision,
  };
}

/**
 * 校验并消费一次解锁 token（写请求的 `X-Sheet-Unlock` 头）。
 * 有效时刷新该工作表的会话解锁窗口；token 过期返回 false。
 */
export function verifyUnlockToken(sheetId: string, token: unknown, ttlMs = UNLOCK_TTL_MS): boolean {
  if (typeof token !== "string" || !token) return false;
  const entry = unlockTokens.get(token);
  if (!entry || entry.sheetId !== sheetId) return false;
  if (entry.expiresAt <= nowMs()) {
    unlockTokens.delete(token);
    return false;
  }
  unlockGrants.set(sheetId, nowMs() + Math.max(0, ttlMs));
  return true;
}

/** 密码保护的 403 错误（未解锁时的统一提示）。 */
function lockedError(sheet: SheetTab): SheetsError {
  return new SheetsError(
    403,
    "locked",
    `工作表「${sheet.name}」已设置保护密码：编辑前请先解锁（POST /api/office/sheets/:id/tabs/${sheet.id}/unlock），解锁有效期 10 分钟。`,
  );
}

function activeProtectionOf(sheet: SheetTab): SheetProtection | undefined {
  return activeProtection(sheet);
}

/** 写操作是否可以绕过保护：密码保护只认会话解锁；无密码保护接受 unlockProtection 开关。 */
function protectionUnlocked(sheet: SheetTab, unlockProtection = false): boolean {
  if (hasActiveUnlock(sheet.id)) return true;
  if (protectionHasPassword(sheet)) return false;
  return unlockProtection;
}

function assertCellsWritable(sheet: SheetTab, range: CellRange, unlockProtection = false): void {
  if (hasActiveUnlock(sheet.id)) return;
  if (protectionHasPassword(sheet)) throw lockedError(sheet);
  if (unlockProtection) return;
  const protection = activeProtectionOf(sheet);
  if (!protection || protection.mode !== "range") return;
  if (protectionAllowsRange(sheet, range)) return;
  throw new SheetsError(403, "protected", protectionMessage(sheet));
}

function assertStructureWritable(sheet: SheetTab, action: string, unlockProtection = false): void {
  if (hasActiveUnlock(sheet.id)) return;
  if (protectionHasPassword(sheet)) throw lockedError(sheet);
  if (unlockProtection) return;
  const protection = activeProtectionOf(sheet);
  if (!protection || protection.mode !== "structure") return;
  throw new SheetsError(
    403,
    "protected",
    protection.message ?? `工作表「${sheet.name}」已保护：不能${action}；请先解除保护或使用 unlockProtection。`,
  );
}

function assertNoteWritable(sheet: SheetTab, row: number, col: number, unlockProtection = false): void {
  if (hasActiveUnlock(sheet.id)) return;
  if (protectionHasPassword(sheet)) throw lockedError(sheet);
  if (unlockProtection) return;
  if (protectionAllowsCell(sheet, row, col)) return;
  throw new SheetsError(403, "protected", protectionMessage(sheet));
}

/** 单元格内容指纹（用于整本 PATCH 与 range 保护的差异校验）。 */
function cellFingerprint(cell: Cell | undefined): string {
  if (!cell) return "";
  return JSON.stringify({
    input: cell.input === undefined || cell.input === null ? null : cell.input,
    style: cell.style ?? null,
    note: cell.note ?? null,
  });
}

export interface RangeCellPayload {
  ref: string;
  input: CellInput;
  formula?: string;
  value: number | string | boolean | null;
  display: string;
  error?: string;
  style?: CellStyle;
  /** 单元格备注（批注）文本。 */
  note?: string;
  /** Batch 5：该格是动态数组公式 spill 出来的溢出值（只读，不落库）。 */
  spilled?: boolean;
  /** Batch 5：spill 锚点单元格 ref（如 "A1"）。 */
  spillHost?: string;
}

export interface ReadRangePayload {
  sheetId: string;
  sheetName: string;
  range: string;
  /** 当前服务端 revision（写操作可把它作为 expectedRevision 回传）。 */
  revision: number;
  rowCount: number;
  colCount: number;
  cells: RangeCellPayload[];
  merges: string[];
  charts: ChartDef[];
  /** 与本区域相交的条件格式（供前端渲染，按优先级从高到低）。 */
  conditionalFormats: ConditionalFormat[];
  /** 与本区域相交的数据验证。 */
  validations: DataValidation[];
  /** 持久化筛选（视图状态）。 */
  filter?: SheetFilter;
  /** Batch 10：表头筛选区域（存在时表头显示筛选按钮；null/"" 关闭并清除筛选条件）。 */
  autoFilter?: string;
  /** 当前生效的筛选（应用筛选视图时为视图内筛选）。 */
  activeFilter?: SheetFilter;
  /**
   * Batch 12：服务端按当前生效筛选（含多列 AND/OR）计算出的隐藏数据行（0-based）。
   * 只统计筛选区域内的数据行（存在表头筛选区域时跳过表头行），单次最多检查 5000 行。
   */
  filterHiddenRows: number[];
  /** Batch 12：当前生效筛选的条件数量（0 = 未筛选）。 */
  filterConditionCount: number;
  /** 命名筛选视图（Batch 1）；activeFilterViewId 存在时前端应优先使用视图过滤。 */
  filterViews: FilterView[];
  activeFilterViewId?: string;
  /** 迷你图（宿主单元格落在本区域内）。 */
  sparklines: SparklineDef[];
  /** Batch 3：与本区域相交的套用表格格式。 */
  tableRanges: SheetTableRange[];
  /** 隐藏行/列（0-based）与分组。 */
  hiddenRows: number[];
  hiddenCols: number[];
  groups: SheetGroup[];
  /**
   * Batch 15：可见性映射（手动隐藏 ∪ 折叠分组隐藏；去重后含可见行列数），
   * 前端渲染/CSV 导出/Agent 读取共用，避免调用方自己合并两份隐藏索引。
   */
  hiddenRowCount: number;
  hiddenColCount: number;
  collapsedRowCount: number;
  collapsedColCount: number;
  visibleRowCount: number;
  visibleColCount: number;
  /** Batch 2：宿主落在本区域内的单元格图片。 */
  cellImages: CellImage[];
  /** Batch 2：浮动图片（悬浮层，始终全部返回）。 */
  floatingImages: FloatingImage[];
  /** Batch 2：工作表保护状态（缺省未保护）。 */
  protection?: SheetProtection;
  /** 自定义公式条件格式的命中单元格（服务端公式引擎逐格求值）。 */
  conditionalMatches: ConditionalMatch[];
}

/** 解析区域文本并判断与目标区域是否相交（非法/缺失返回 false）。 */
function rangeTextIntersects(text: string | undefined, range: CellRange): boolean {
  if (!text) return false;
  const parsed = parseSheetRange(text, { allowWholeColumn: true, allowWholeRow: true });
  return parsed.ok && rangesOverlap(parsed.range, range);
}

/** 自定义公式条件格式的命中单元格（前端据此高亮；公式由服务端公式引擎逐格求值）。 */
export interface ConditionalMatch {
  cfId: string;
  ruleIndex: number;
  ref: string;
}

/** 自定义公式逐格求值上限：防止一个超大区域把一次读取拖慢。 */
export const MAX_CUSTOM_CF_EVAL_CELLS = 5_000;

interface EvalBudget {
  value: number;
}

/**
 * 自定义公式条件格式逐格求值（Batch 1）。
 * Excel/飞书语义：公式写在应用区域左上角，按单元格相对偏移平移后求值；
 * `=A1>100` 等价于「本行 A 列（相对）> 100」。`$` 锁定方向保持不动。
 * 返回 true / 非零数字视为命中；错误值视为未命中。
 */
function evaluateCustomConditionalMatches(
  workbook: WorkbookContent,
  sheet: SheetTab,
  range: CellRange | null,
  budget: EvalBudget,
): ConditionalMatch[] {
  const formats = sheet.conditionalFormats ?? [];
  const matches: ConditionalMatch[] = [];
  if (!formats.length || budget.value <= 0) return matches;
  let evaluator: ReturnType<typeof createEvaluator> | undefined;
  for (const format of formats) {
    const customRules = format.rules
      .map((rule, index) => ({ rule, index }))
      .filter((entry) => entry.rule.type === "custom" && entry.rule.formula);
    if (!customRules.length) continue;
    const parsed = parseSheetRange(format.range, {
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      allowWholeColumn: true,
      allowWholeRow: true,
    });
    if (!parsed.ok) continue;
    const base = parsed.range;
    if (range && !rangesOverlap(base, range)) continue;
    const rowStart = Math.max(base.startRow, range?.startRow ?? 0);
    const rowEnd = Math.min(base.endRow, range?.endRow ?? sheet.rowCount - 1);
    const colStart = Math.max(base.startCol, range?.startCol ?? 0);
    const colEnd = Math.min(base.endCol, range?.endCol ?? sheet.colCount - 1);
    if (rowStart > rowEnd || colStart > colEnd) continue;
    evaluator = evaluator ?? createEvaluator(workbook);
    for (const { rule, index } of customRules) {
      for (let row = rowStart; row <= rowEnd && budget.value > 0; row += 1) {
        for (let col = colStart; col <= colEnd && budget.value > 0; col += 1) {
          budget.value -= 1;
          let value;
          try {
            const formula = translateFormulaRelative(rule.formula!, row - base.startRow, col - base.startCol);
            value = evaluator.evaluateSource(formula, { sheetId: sheet.id, row, col });
          } catch {
            continue;
          }
          if (isFormulaError(value)) continue;
          if (value === true || (typeof value === "number" && value !== 0)) {
            matches.push({ cfId: format.id, ruleIndex: index, ref: cellKey(row, col) });
          }
        }
      }
    }
  }
  return matches;
}

export function readRange(db: OfficeDb, id: string, sheetRef: string, rangeText: string): ReadRangePayload {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(rangeText, sheet, workbook);
  const evaluator = createEvaluator(workbook);
  // Batch 12：服务端筛选引擎（多列 AND/OR）——同时支持普通筛选与活动筛选视图。
  const activeFilter = activeSheetFilter(sheet);
  const filterConditionCount = sheetFilterConditions(activeFilter).length;
  let filterHidden: number[] = [];
  if (activeFilter && filterConditionCount > 0) {
    const parsedFilterRange = parseSheetRange(activeFilter.range, {
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      allowWholeColumn: true,
      allowWholeRow: true,
    });
    const headerRegion = sheet.autoFilter
      ? parseSheetRange(sheet.autoFilter, {
          rowCount: sheet.rowCount,
          colCount: sheet.colCount,
          allowWholeColumn: true,
          allowWholeRow: true,
        })
      : undefined;
    if (parsedFilterRange.ok) {
      filterHidden = sheetFilterHiddenRows({
        filter: activeFilter,
        range: parsedFilterRange.range,
        rowCount: sheet.rowCount,
        headerRow: headerRegion?.ok ? headerRegion.range.startRow : undefined,
        displayAt: (targetRow, targetCol) =>
          evaluator.describeCell(sheet, cellKey(targetRow, targetCol)).display,
      });
    }
  }
  const cells: RangeCellPayload[] = [];
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    const parsed = parseCellRef(ref);
    if (!parsed) continue;
    if (
      parsed.row < range.startRow ||
      parsed.row > range.endRow ||
      parsed.col < range.startCol ||
      parsed.col > range.endCol
    ) {
      continue;
    }
    const computed = evaluator.describeCell(sheet, ref);
    cells.push({
      ref,
      input: cell.input ?? null,
      ...(typeof cell.input === "string" && cell.input.startsWith("=") ? { formula: cell.input } : {}),
      value: computed.value,
      display: computed.display,
      ...(computed.error ? { error: computed.error } : {}),
      ...(cell.style ? { style: cell.style } : {}),
      ...(cell.note ? { note: cell.note } : {}),
    });
  }
  cells.sort((left, right) => {
    const a = parseCellRef(left.ref);
    const b = parseCellRef(right.ref);
    if (!a || !b) return 0;
    return a.row - b.row || a.col - b.col;
  });
  // Batch 5：动态数组公式 spill 到本区域的溢出单元格（只读；input 为 null）。
  const spill = evaluator.getSpillIndex(sheet.id);
  const spilledCells: RangeCellPayload[] = [];
  for (const entry of spill.cells.values()) {
    if (entry.row < range.startRow || entry.row > range.endRow) continue;
    if (entry.col < range.startCol || entry.col > range.endCol) continue;
    if (entry.ref in sheet.cells) continue;
    if (isFormulaError(entry.value)) {
      spilledCells.push({
        ref: entry.ref,
        input: null,
        value: entry.value.code,
        display: entry.value.code,
        error: entry.value.code,
        spilled: true,
        spillHost: entry.host,
      });
      continue;
    }
    spilledCells.push({
      ref: entry.ref,
      input: null,
      value: toJsonValue(entry.value),
      display: formatDisplayValue(entry.value, entry.numberFormat),
      spilled: true,
      spillHost: entry.host,
    });
  }
  spilledCells.sort((left, right) => {
    const a = parseCellRef(left.ref);
    const b = parseCellRef(right.ref);
    if (!a || !b) return 0;
    return a.row - b.row || a.col - b.col;
  });
  cells.push(...spilledCells);
  const sparklines: SparklineDef[] = [];
  for (const sparkline of sheet.sparklines ?? []) {
    const host = parseCellRef(sparkline.ref);
    if (!host) continue;
    if (host.row >= range.startRow && host.row <= range.endRow && host.col >= range.startCol && host.col <= range.endCol) {
      sparklines.push(sparkline);
    }
  }
  const cellImages: CellImage[] = [];
  for (const image of sheet.cellImages ?? []) {
    const host = parseCellRef(image.ref);
    if (!host) continue;
    if (host.row >= range.startRow && host.row <= range.endRow && host.col >= range.startCol && host.col <= range.endCol) {
      cellImages.push(image);
    }
  }
  const visibility = sheetVisibilitySummary(sheet);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(range),
    revision: readRevision(row),
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    cells,
    merges: (sheet.merges ?? []).filter((merge) => mergeIntersects(merge, range)),
    charts: sheet.charts ?? [],
    conditionalFormats: (sheet.conditionalFormats ?? []).filter((format) => rangeTextIntersects(format.range, range)),
    validations: (sheet.validations ?? []).filter((validation) => rangeTextIntersects(validation.range, range)),
    ...(sheet.filter ? { filter: sheet.filter } : {}),
    ...(sheet.autoFilter ? { autoFilter: sheet.autoFilter } : {}),
    ...(activeFilter ? { activeFilter } : {}),
    filterHiddenRows: filterHidden,
    filterConditionCount,
    filterViews: sheet.filterViews ?? [],
    ...(sheet.activeFilterViewId ? { activeFilterViewId: sheet.activeFilterViewId } : {}),
    sparklines,
    tableRanges: (sheet.tableRanges ?? []).filter((table) => rangeTextIntersects(table.range, range)),
    hiddenRows: sheet.hiddenRows ?? [],
    hiddenCols: sheet.hiddenCols ?? [],
    groups: sheet.groups ?? [],
    hiddenRowCount: visibility.hiddenRows.length,
    hiddenColCount: visibility.hiddenCols.length,
    collapsedRowCount: visibility.collapsedRows.length,
    collapsedColCount: visibility.collapsedCols.length,
    visibleRowCount: visibility.visibleRowCount,
    visibleColCount: visibility.visibleColCount,
    cellImages,
    floatingImages: sheet.floatingImages ?? [],
    ...(sheet.protection ? { protection: sheet.protection } : {}),
    conditionalMatches: evaluateCustomConditionalMatches(workbook, sheet, range, { value: MAX_CUSTOM_CF_EVAL_CELLS }),
  };
}

// ------------------------------------------------------------ AI range read (Batch 7)

/**
 * Batch 7：读取表格 AI 助手要分析的区域。
 *
 * 与普通 `readRange` 的区别：
 *   - `sheetId` 缺省用第一张工作表；
 *   - `range` 缺省自动取「已用区域」（左上角 A1 → 最后一个非空单元格）；
 *   - 额外返回请求区域的真实行列数（截断提示用，AI 矩阵上限 500×20）；
 *   - 只读，不写工作簿、不推进 revision。
 * 区域格式 / 工作表不存在时抛中文 SheetsError（HTTP 400 `invalid_range` / 404 `invalid_sheet`）。
 */
export interface SheetAiRangeData extends ReadRangePayload {
  /** 请求区域的实际行数（截断前）。 */
  rangeRowCount: number;
  /** 请求区域的实际列数（截断前）。 */
  rangeColCount: number;
}

export function readRangeForAi(
  db: OfficeDb,
  id: string,
  options: { sheetId?: unknown; range?: unknown },
): SheetAiRangeData {
  const lookupRow = requireRow(db, id);
  const workbook = loadWorkbook(lookupRow);
  const requestedSheet = cleanText(options.sheetId, 80) || undefined;
  // findSheet(undefined) 不会回退到第一张表，这里显式处理「未指定工作表」。
  const sheet = requestedSheet
    ? requireSheet(workbook, requestedSheet)
    : workbook.sheets[0] ?? requireSheet(workbook, undefined);
  const requested = cleanText(options.range, 200);
  let rangeText = requested;
  if (!rangeText) {
    const bounds = usedBounds(sheet);
    rangeText = formatRange({ startRow: 0, startCol: 0, endRow: bounds.maxRow, endCol: bounds.maxCol });
  }
  const range = parseRange(rangeText, sheet, workbook);
  const payload = readRange(db, id, sheet.id, formatRange(range));
  return {
    ...payload,
    rangeRowCount: range.endRow - range.startRow + 1,
    rangeColCount: range.endCol - range.startCol + 1,
  };
}

function matrixFrom(values: unknown, label: string): CellInput[][] {
  if (!Array.isArray(values) || !values.length) badRequest(`${label}不能为空（二维数组）`);
  let rows: unknown[];
  if (Array.isArray(values[0])) {
    rows = values;
  } else {
    rows = [values];
  }
  if (rows.length > MAX_ROW_COUNT) badRequest(`超出最大行数 ${MAX_ROW_COUNT}`);
  const matrix: CellInput[][] = [];
  let width = 0;
  for (const rawRow of rows) {
    if (!Array.isArray(rawRow)) badRequest(`${label}必须是二维数组`);
    if (rawRow.length > MAX_COL_COUNT) badRequest(`超出最大列数 ${MAX_COL_COUNT}`);
    width = Math.max(width, rawRow.length);
    matrix.push(rawRow.map((value) => normalizeInput(value) ?? null));
  }
  return matrix;
}

function writeTarget(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: WriteRangeInput,
  kind: "values" | "formulas",
): { row: SheetRow; workbook: WorkbookContent; sheet: SheetTab; range: CellRange; matrix: CellInput[][] } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const rawValues = kind === "formulas" ? (input.formulas ?? input.values) : input.values;
  const matrix = matrixFrom(rawValues, kind === "values" ? "values" : "formulas");
  let startRow = 0;
  let startCol = 0;
  if (input.start !== undefined && input.start !== null && input.start !== "") {
    const start = parseSheetRange(input.start, {
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      sheetNames: workbook.sheets.map((candidate) => candidate.name),
      defaultSheet: sheet.name,
      allowWholeColumn: false,
      allowWholeRow: false,
    });
    if (!start.ok) throw new SheetsError(400, "invalid_range", start.error);
    startRow = start.range.startRow;
    startCol = start.range.startCol;
  } else if (input.range !== undefined && input.range !== null && input.range !== "") {
    const range = parseRange(input.range, sheet, workbook);
    startRow = range.startRow;
    startCol = range.startCol;
  }
  const endRow = startRow + matrix.length - 1;
  const endCol = startCol + Math.max(1, ...matrix.map((line) => line.length)) - 1;
  ensureSheetSize(sheet, endRow + 1, endCol + 1);
  return { row, workbook, sheet, range: { startRow, startCol, endRow, endCol }, matrix };
}

function applyValues(
  sheet: SheetTab,
  range: CellRange,
  matrix: CellInput[][],
  kind: "values" | "formulas",
  mode: "set" | "paste",
): number {
  let updated = 0;
  for (let rowOffset = 0; rowOffset < matrix.length; rowOffset += 1) {
    for (let colOffset = 0; colOffset < matrix[rowOffset].length; colOffset += 1) {
      const ref = cellKey(range.startRow + rowOffset, range.startCol + colOffset);
      const existing = sheet.cells[ref];
      let input = matrix[rowOffset][colOffset];
      if (kind === "formulas") {
        const text = typeof input === "string" ? input : input === null ? "" : String(input);
        if (!text) input = null;
        else input = text.startsWith("=") ? text : `=${text}`;
      } else if (mode === "paste" && input === "") {
        input = null;
      }
      if (input === null || input === "") {
        if (existing) {
          const next: Cell = { ...existing };
          delete next.input;
          if (next.style) sheet.cells[ref] = next;
          else delete sheet.cells[ref];
        }
      } else {
        sheet.cells[ref] = { ...(existing ?? {}), input };
      }
      updated += 1;
    }
  }
  return updated;
}

export interface WriteResult {
  sheetId: string;
  sheetName: string;
  range: string;
  updated: number;
  cells: Array<{ ref: string; value: number | string | boolean | null; display: string; error?: string }>;
}

export interface WriteRangeInput {
  range?: unknown;
  start?: unknown;
  values?: unknown;
  formulas?: unknown;
  mode?: unknown;
  /** Batch 2：显式绕过工作表保护（仅本事务生效）。 */
  unlockProtection?: unknown;
}

export function writeValues(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: WriteRangeInput,
  expected?: number,
): WriteResult & { revision: number } {
  const target = writeTarget(db, id, sheetRef, input, "values");
  assertCellsWritable(target.sheet, target.range, boolValue(input.unlockProtection));
  const mode = input.mode === "paste" ? "paste" : "set";
  const updated = applyValues(target.sheet, target.range, target.matrix, "values", mode);
  const revision = persistWorkbook(db, id, target.workbook, expected);
  return { ...summarizeWrite(target.workbook, target.sheet, target.range, updated), revision };
}

export function writeFormulas(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: WriteRangeInput,
  expected?: number,
): WriteResult & { revision: number } {
  const target = writeTarget(db, id, sheetRef, input, "formulas");
  assertCellsWritable(target.sheet, target.range, boolValue(input.unlockProtection));
  const updated = applyValues(target.sheet, target.range, target.matrix, "formulas", "set");
  const revision = persistWorkbook(db, id, target.workbook, expected);
  return { ...summarizeWrite(target.workbook, target.sheet, target.range, updated), revision };
}

function summarizeWrite(workbook: WorkbookContent, sheet: SheetTab, range: CellRange, updated: number): WriteResult {
  const evaluator = createEvaluator(workbook);
  const cells: WriteResult["cells"] = [];
  for (let row = range.startRow; row <= range.endRow; row += 1) {
    for (let col = range.startCol; col <= range.endCol; col += 1) {
      const ref = cellKey(row, col);
      if (!sheet.cells[ref]) continue;
      const computed = evaluator.describeCell(sheet, ref);
      cells.push({
        ref,
        value: computed.value,
        display: computed.display,
        ...(computed.error ? { error: computed.error } : {}),
      });
    }
  }
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(range),
    updated,
    cells,
  };
}

// --------------------------------------------------------------- formatting

const MAX_FORMAT_CELLS = 200_000;

export interface FormatRangeInput {
  range?: unknown;
  start?: unknown;
  style?: unknown;
  clear?: unknown;
  unlockProtection?: unknown;
}

export interface FormatResult {
  sheetId: string;
  sheetName: string;
  range: string;
  updated: number;
  cleared: boolean;
}

export function formatRangeOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: FormatRangeInput,
  expected?: number,
): FormatResult & { revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(input.range, sheet, workbook);
  assertCellsWritable(sheet, range, boolValue(input.unlockProtection));
  if ((range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1) > MAX_FORMAT_CELLS) {
    badRequest(`一次最多格式化 ${MAX_FORMAT_CELLS} 个单元格`);
  }
  const clear = boolValue(input.clear);
  const rawPatch = input.style ?? null;
  const patch: CellStylePatch | undefined = rawPatch === null ? undefined : normalizeStylePatch(rawPatch);
  if (rawPatch !== null && !patch) badRequest("格式内容无效");
  if (rawPatch === null && !clear) badRequest("缺少 style 或 clear=true");
  let updated = 0;
  for (let rowIndex = range.startRow; rowIndex <= range.endRow; rowIndex += 1) {
    for (let colIndex = range.startCol; colIndex <= range.endCol; colIndex += 1) {
      const ref = cellKey(rowIndex, colIndex);
      const existing = sheet.cells[ref];
      let style: CellStyle | undefined;
      if (clear) {
        style = patch ? applyStylePatch(existing?.style, patch, true) : undefined;
      } else {
        style = applyStylePatch(existing?.style, patch ?? {});
      }
      if (!existing && !style) continue;
      if (existing && styleEquals(existing.style, style)) continue;
      if (!style) {
        if (existing?.input !== undefined && existing.input !== null) {
          sheet.cells[ref] = { input: existing.input };
        } else {
          delete sheet.cells[ref];
        }
      } else {
        sheet.cells[ref] = { ...(existing ?? {}), style };
      }
      updated += 1;
    }
  }
  ensureSheetSize(sheet, range.endRow + 1, range.endCol + 1);
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(range),
    updated,
    cleared: clear,
    revision,
  };
}

// ---------------------------------------------------------------- row / col

export interface InsertDeleteInput {
  op?: unknown;
  at?: unknown;
  count?: unknown;
  /** Batch 2：显式绕过 structure 保护。 */
  unlockProtection?: unknown;
}

function resolveRowOp(sheet: SheetTab, input: InsertDeleteInput, axis: "row" | "col"): { op: "insert" | "delete"; at: number; count: number } {
  const op = input.op === "delete" ? "delete" : "insert";
  const max = axis === "row" ? sheet.rowCount : sheet.colCount;
  const rawAt = Number(input.at);
  if (!Number.isFinite(rawAt)) badRequest(`${axis === "row" ? "行" : "列"}位置必须是数字`);
  const at = Math.trunc(rawAt);
  if (at < 1 || at > max + (op === "insert" ? 1 : 0)) {
    badRequest(`${axis === "row" ? "行" : "列"}位置超出范围（1-${max}）`);
  }
  const count = intValue(input.count, 1, 1, 10_000);
  return { op, at: at - 1, count };
}

function shiftRowMap(map: Record<string, number> | undefined, at: number, count: number, mode: "insert" | "delete"): Record<string, number> | undefined {
  if (!map) return map;
  const next: Record<string, number> = {};
  for (const [key, value] of Object.entries(map)) {
    const index = Number(key);
    if (!Number.isFinite(index)) continue;
    if (mode === "insert") {
      if (index >= at) next[String(index + count)] = value;
      else next[String(index)] = value;
    } else if (index >= at + count) {
      next[String(index - count)] = value;
    } else if (index < at) {
      next[String(index)] = value;
    }
  }
  return Object.keys(next).length ? next : undefined;
}

function adjustMergesAfterInsert(merges: string[], axis: "row" | "col", at: number, count: number): string[] {
  const result: string[] = [];
  for (const merge of merges) {
    const parsed = parseSheetRange(merge, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    const range = { ...parsed.range };
    const start = axis === "row" ? range.startRow : range.startCol;
    const end = axis === "row" ? range.endRow : range.endCol;
    let nextStart = start;
    let nextEnd = end;
    if (start >= at) {
      nextStart += count;
      nextEnd += count;
    } else if (end >= at) {
      nextEnd += count;
    }
    const next = axis === "row" ? { ...range, startRow: nextStart, endRow: nextEnd } : { ...range, startCol: nextStart, endCol: nextEnd };
    result.push(formatRange(next));
  }
  return result;
}

function adjustMergesAfterDelete(merges: string[], axis: "row" | "col", at: number, count: number): string[] {
  const result: string[] = [];
  const deletedEnd = at + count - 1;
  for (const merge of merges) {
    const parsed = parseSheetRange(merge, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    const range = { ...parsed.range };
    const start = axis === "row" ? range.startRow : range.startCol;
    const end = axis === "row" ? range.endRow : range.endCol;
    let nextStart = start;
    let nextEnd = end;
    if (end < at) {
      // 完全在删除区间之前，保持不变
    } else if (start > deletedEnd) {
      nextStart -= count;
      nextEnd -= count;
    } else {
      nextStart = Math.min(start, at);
      nextEnd = end > deletedEnd ? end - count : at - 1;
      if (nextEnd < nextStart) continue;
    }
    const next = axis === "row" ? { ...range, startRow: nextStart, endRow: nextEnd } : { ...range, startCol: nextStart, endCol: nextEnd };
    if (next.startRow === next.endRow && next.startCol === next.endCol) continue;
    result.push(formatRange(next));
  }
  return result;
}

function recomputeRowCount(sheet: SheetTab, minimum: number): void {
  const bounds = usedBounds(sheet);
  sheet.rowCount = Math.max(minimum, Math.min(MAX_ROW_COUNT, Math.max(MIN_ROW_COUNT, bounds.maxRow + 1)));
}

function recomputeColCount(sheet: SheetTab, minimum: number): void {
  const bounds = usedBounds(sheet);
  sheet.colCount = Math.max(minimum, Math.min(MAX_COL_COUNT, Math.max(MIN_COL_COUNT, bounds.maxCol + 1)));
}

/** 行/列增删后同步平移所有公式引用、命名区域与图表数据区域（Excel 行为）。 */
function adjustWorkbookReferences(workbook: WorkbookContent, shift: ReferenceShift): void {
  for (const tab of workbook.sheets) {
    for (const cell of Object.values(tab.cells)) {
      if (typeof cell.input === "string" && cell.input.startsWith("=")) {
        cell.input = adjustFormulaReferences(cell.input, shift);
      }
    }
    for (const chart of tab.charts ?? []) {
      chart.range = adjustRangeReference(chart.range, shift);
    }
  }
  // 命名区域（"营收" -> "数据!A1:A12"）同样是跨表引用，跟着行列入删平移。
  for (const [name, value] of Object.entries(workbook.definedNames ?? {})) {
    workbook.definedNames![name] = adjustRangeReference(value, shift);
  }
}

/** 平移单个区域文本；整段被删（#REF!）时返回 undefined 表示该规则应被丢弃。 */
function shiftRangeText(range: string, shift: ReferenceShift): string | undefined {
  const next = adjustRangeReference(range, shift);
  return next.includes("#REF!") ? undefined : next;
}

/**
 * 行/列增删后平移「区域类视图状态」：条件格式、数据验证、持久化筛选。
 * 这些区域都在当前工作表内，因此只处理被编辑的那张表。
 */
/** 隐藏行/列索引在结构变化后的重映射；删除命中项直接移除。 */
function shiftHiddenIndices(indices: number[] | undefined, applies: boolean, shift: ReferenceShift): number[] | undefined {
  if (!indices?.length) return undefined;
  if (!applies) return indices;
  const next = new Set<number>();
  for (const index of indices) {
    const mapped = shiftReferenceIndex(index, shift);
    if (mapped !== null) next.add(mapped);
  }
  return next.size ? [...next].sort((left, right) => left - right) : undefined;
}

/** 分组区间在结构变化后的重映射；被删除区间覆盖时收缩/丢弃。 */
function shiftGroupRange(group: SheetGroup, shift: ReferenceShift): SheetGroup | undefined {
  const isRowAxis = group.orientation === "row";
  if (isRowAxis !== (shift.axis === "row")) return group;
  const start = shiftReferenceIndex(group.start, shift);
  const end = shiftReferenceIndex(group.end, shift);
  const nextStart = start ?? Math.min(shift.at, Math.max(0, shift.at));
  const nextEnd = end ?? shift.at - 1;
  if (nextStart > nextEnd || nextEnd === nextStart) return undefined;
  return { ...group, start: nextStart, end: nextEnd };
}

/** 平移单条筛选（Batch 12：多列条件逐列平移，被删除列的整条条件丢弃）。 */
function shiftSheetFilter(filter: SheetFilter, shift: ReferenceShift): SheetFilter | undefined {
  const nextRange = shiftRangeText(filter.range, shift);
  if (!nextRange) return undefined;
  const shiftColumn = (column: number): number | null =>
    shift.axis === "col" ? shiftReferenceIndex(column, shift) : column;
  if (filter.conditions?.length) {
    const conditions = [];
    for (const condition of filter.conditions) {
      const nextColumn = shiftColumn(condition.column);
      if (nextColumn === null) continue;
      conditions.push({ ...condition, column: nextColumn });
    }
    if (!conditions.length) return undefined;
    const logic: SheetFilterLogic = filter.logic === "or" ? "or" : "and";
    return { ...filter, range: nextRange, conditions, logic };
  }
  const nextColumn = shiftColumn(filter.column);
  if (nextColumn === null) return undefined;
  return { ...filter, range: nextRange, column: nextColumn };
}

function shiftSheetViewRanges(sheet: SheetTab, shift: ReferenceShift): void {
  const conditionalFormats: ConditionalFormat[] = [];
  for (const format of sheet.conditionalFormats ?? []) {
    const nextRange = shiftRangeText(format.range, shift);
    if (nextRange) conditionalFormats.push({ ...format, range: nextRange });
  }
  if (conditionalFormats.length) sheet.conditionalFormats = conditionalFormats;
  else delete sheet.conditionalFormats;

  const validations: DataValidation[] = [];
  for (const validation of sheet.validations ?? []) {
    const nextRange = shiftRangeText(validation.range, shift);
    if (nextRange) validations.push({ ...validation, range: nextRange });
  }
  if (validations.length) sheet.validations = validations;
  else delete sheet.validations;

  if (sheet.filter) {
    const nextFilter = shiftSheetFilter(sheet.filter, shift);
    if (nextFilter) sheet.filter = nextFilter;
    else delete sheet.filter;
  }

  // 筛选视图（Batch 1）：视图级筛选同样跟随行列结构平移；失效视图被删除。
  const filterViews: FilterView[] = [];
  for (const view of sheet.filterViews ?? []) {
    const nextFilter = shiftSheetFilter(view.filter, shift);
    if (nextFilter) filterViews.push({ ...view, filter: nextFilter });
  }
  if (filterViews.length) sheet.filterViews = filterViews;
  else delete sheet.filterViews;
  if (sheet.activeFilterViewId && !filterViews.some((view) => view.id === sheet.activeFilterViewId)) {
    delete sheet.activeFilterViewId;
  }

  // 迷你图：宿主单元格与数据源区域都跟随平移；失效的迷你图删除。
  const sparklines: SparklineDef[] = [];
  for (const sparkline of sheet.sparklines ?? []) {
    const nextRef = shiftRangeText(sparkline.ref, shift);
    const nextSource = shiftRangeText(sparkline.sourceRange, shift);
    if (!nextRef || !nextSource || nextRef.includes(":")) continue;
    const parsed = parseSheetRange(nextSource, {
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      allowWholeColumn: true,
      allowWholeRow: true,
    });
    if (!parsed.ok) continue;
    const rows = parsed.range.endRow - parsed.range.startRow + 1;
    const cols = parsed.range.endCol - parsed.range.startCol + 1;
    if ((rows > 1 && cols > 1) || Math.max(rows, cols) < 2) continue;
    sparklines.push({ ...sparkline, ref: nextRef, sourceRange: nextSource });
  }
  if (sparklines.length) sheet.sparklines = sparklines;
  else delete sheet.sparklines;

  // 套用表格格式（Batch 3）：区域跟随行列结构平移；整段被删的表格区域丢弃。
  const tableRanges: SheetTableRange[] = [];
  for (const table of sheet.tableRanges ?? []) {
    const nextRange = shiftRangeText(table.range, shift);
    if (!nextRange) continue;
    const parsed = parseSheetRange(nextRange, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    tableRanges.push({ ...table, range: formatRange(parsed.range) });
  }
  if (tableRanges.length) sheet.tableRanges = tableRanges;
  else delete sheet.tableRanges;

  // 隐藏行列 + 分组折叠。
  const hiddenRows = shiftHiddenIndices(sheet.hiddenRows, shift.axis === "row", shift);
  if (hiddenRows) sheet.hiddenRows = hiddenRows;
  else delete sheet.hiddenRows;
  const hiddenCols = shiftHiddenIndices(sheet.hiddenCols, shift.axis === "col", shift);
  if (hiddenCols) sheet.hiddenCols = hiddenCols;
  else delete sheet.hiddenCols;
  const groups: SheetGroup[] = [];
  for (const group of sheet.groups ?? []) {
    const next = shiftGroupRange(group, shift);
    if (!next) continue;
    const limit = next.orientation === "row" ? sheet.rowCount : sheet.colCount;
    next.start = Math.max(0, Math.min(limit - 1, next.start));
    next.end = Math.max(next.start + 1, Math.min(limit - 1, next.end));
    if (next.end > next.start) groups.push(next);
  }
  if (groups.length) sheet.groups = groups;
  else delete sheet.groups;
}

// --------------------------------------------------- images (Batch 2)

interface PixelShift {
  /** 插入点/删除起点对应的像素偏移。 */
  boundary: number;
  /** 插入或删除的总像素高度/宽度。 */
  size: number;
}

/**
 * 行/列增删后平移图片锚点：
 *   - 单元格图片：宿主单元格坐标随行列移动；落在被删除行列内的图片直接丢弃；
 *   - 浮动图片：按「锚点像素是否越过插入/删除边界」平移 y/x，删除区间内的浮动图片贴到边界。
 * 像素尺寸沿用前端默认（行 26px / 列 100px）与自定义行高列宽，因此视觉上图片不会跳位。
 */
function pixelShiftOf(sheet: SheetTab, axis: "row" | "col", at: number, count: number): PixelShift {
  const sizes = axis === "row" ? sheet.rowHeights : sheet.colWidths;
  const fallback = axis === "row" ? DEFAULT_ROW_HEIGHT : DEFAULT_COL_WIDTH;
  const offsetAt = (index: number): number => {
    let total = 0;
    for (let current = 0; current < index; current += 1) {
      total += sizes?.[String(current)] ?? fallback;
    }
    return total;
  };
  const boundary = offsetAt(at);
  return { boundary, size: Math.max(0, offsetAt(at + count) - boundary) };
}

function shiftSheetImages(
  sheet: SheetTab,
  axis: "row" | "col",
  at: number,
  count: number,
  mode: "insert" | "delete",
  pixel: PixelShift,
): void {
  const shiftIndex = (index: number): number | null => {
    if (mode === "insert") return index >= at ? index + count : index;
    if (index >= at + count) return index - count;
    if (index >= at) return null;
    return index;
  };
  if (sheet.cellImages?.length) {
    const next: CellImage[] = [];
    for (const image of sheet.cellImages) {
      const host = parseCellRef(image.ref);
      if (!host) continue;
      const row = axis === "row" ? shiftIndex(host.row) : host.row;
      const col = axis === "col" ? shiftIndex(host.col) : host.col;
      if (row === null || col === null) continue;
      if (row >= sheet.rowCount || col >= sheet.colCount) continue;
      next.push({ ...image, ref: cellKey(row, col) });
    }
    if (next.length) sheet.cellImages = next;
    else delete sheet.cellImages;
  }
  if (sheet.floatingImages?.length) {
    const shiftPosition = (value: number): number => {
      if (mode === "insert") return value >= pixel.boundary ? value + pixel.size : value;
      if (value >= pixel.boundary + pixel.size) return value - pixel.size;
      if (value >= pixel.boundary) return pixel.boundary;
      return value;
    };
    sheet.floatingImages = sheet.floatingImages.map((image) =>
      axis === "row" ? { ...image, y: shiftPosition(image.y) } : { ...image, x: shiftPosition(image.x) },
    );
  }
}

// ---------------------------------------------------------------- row / col

export function insertDeleteRows(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: InsertDeleteInput,
  expected?: number,
): { sheetId: string; op: string; at: number; count: number; range: string; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const { op, at, count } = resolveRowOp(sheet, input, "row");
  assertStructureWritable(sheet, "插入/删除行", boolValue(input.unlockProtection));
  const pixel = pixelShiftOf(sheet, "row", at, count);
  if (op === "insert") {
    if (sheet.rowCount + count > MAX_ROW_COUNT) {
      throw new SheetsError(400, "too_large", `超出最大行数 ${MAX_ROW_COUNT}`);
    }
    sheet.cells = shiftCells(sheet.cells, "row", at, count, "insert");
    sheet.merges = adjustMergesAfterInsert(sheet.merges ?? [], "row", at, count);
    sheet.rowHeights = shiftRowMap(sheet.rowHeights, at, count, "insert");
    sheet.rowCount = Math.min(MAX_ROW_COUNT, sheet.rowCount + count);
  } else {
    sheet.cells = shiftCells(sheet.cells, "row", at, count, "delete");
    sheet.merges = adjustMergesAfterDelete(sheet.merges ?? [], "row", at, count);
    sheet.rowHeights = shiftRowMap(sheet.rowHeights, at, count, "delete");
    recomputeRowCount(sheet, Math.max(MIN_ROW_COUNT, sheet.rowCount - count));
  }
  adjustWorkbookReferences(workbook, { axis: "row", at, count, mode: op, sheetName: sheet.name });
  shiftSheetViewRanges(sheet, { axis: "row", at, count, mode: op, sheetName: sheet.name });
  shiftSheetImages(sheet, "row", at, count, op, pixel);
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    op,
    at: at + 1,
    count,
    range: formatRange({
      startRow: Math.min(at, sheet.rowCount - 1),
      startCol: 0,
      endRow: Math.min(at + count - 1, sheet.rowCount - 1),
      endCol: Math.max(0, sheet.colCount - 1),
    }),
    revision,
  };
}

export function insertDeleteCols(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: InsertDeleteInput,
  expected?: number,
): { sheetId: string; op: string; at: number; count: number; range: string; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const { op, at, count } = resolveRowOp(sheet, input, "col");
  assertStructureWritable(sheet, "插入/删除列", boolValue(input.unlockProtection));
  const pixel = pixelShiftOf(sheet, "col", at, count);
  if (op === "insert") {
    if (sheet.colCount + count > MAX_COL_COUNT) {
      throw new SheetsError(400, "too_large", `超出最大列数 ${MAX_COL_COUNT}`);
    }
    sheet.cells = shiftCells(sheet.cells, "col", at, count, "insert");
    sheet.merges = adjustMergesAfterInsert(sheet.merges ?? [], "col", at, count);
    sheet.colWidths = shiftRowMap(sheet.colWidths, at, count, "insert");
    sheet.colCount = Math.min(MAX_COL_COUNT, sheet.colCount + count);
  } else {
    sheet.cells = shiftCells(sheet.cells, "col", at, count, "delete");
    sheet.merges = adjustMergesAfterDelete(sheet.merges ?? [], "col", at, count);
    sheet.colWidths = shiftRowMap(sheet.colWidths, at, count, "delete");
    recomputeColCount(sheet, Math.max(MIN_COL_COUNT, sheet.colCount - count));
  }
  adjustWorkbookReferences(workbook, { axis: "col", at, count, mode: op, sheetName: sheet.name });
  shiftSheetViewRanges(sheet, { axis: "col", at, count, mode: op, sheetName: sheet.name });
  shiftSheetImages(sheet, "col", at, count, op, pixel);
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    op,
    at: at + 1,
    count,
    range: formatRange({
      startRow: 0,
      startCol: Math.min(at, sheet.colCount - 1),
      endRow: Math.max(0, sheet.rowCount - 1),
      endCol: Math.min(at + count - 1, sheet.colCount - 1),
    }),
    revision,
  };
}

// -------------------------------------------------------------------- merge

export function mergeCellsOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: { range?: unknown; merge?: unknown; unlockProtection?: unknown },
  expected?: number,
): { sheetId: string; range: string; merged: boolean; merges: string[]; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(input.range, sheet, workbook);
  assertStructureWritable(sheet, "合并/取消合并单元格", boolValue(input.unlockProtection));
  const area = (range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1);
  if (area < 2) badRequest("合并区域至少需要两个单元格");
  const merge = boolValue(input.merge, true);
  const merges = [...(sheet.merges ?? [])];
  const text = formatRange(range);
  if (!merge) {
    sheet.merges = merges.filter((item) => item !== text);
    const revision = persistWorkbook(db, id, workbook, expected);
    return { sheetId: sheet.id, range: text, merged: false, merges: sheet.merges, revision };
  }
  if (merges.some((item) => item === text)) {
    badRequest("该区域已经合并");
  }
  for (const item of merges) {
    const parsed = parseSheetRange(item, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    if (rangesOverlap(parsed.range, range)) badRequest(`与已有合并区域 ${item} 重叠`);
  }
  if (merges.length >= MAX_MERGE_AREAS) badRequest(`合并区域数量超过上限 ${MAX_MERGE_AREAS}`);
  // 与 Excel 一致：只保留左上角的内容
  for (let rowIndex = range.startRow; rowIndex <= range.endRow; rowIndex += 1) {
    for (let colIndex = range.startCol; colIndex <= range.endCol; colIndex += 1) {
      if (rowIndex === range.startRow && colIndex === range.startCol) continue;
      const ref = cellKey(rowIndex, colIndex);
      const existing = sheet.cells[ref];
      if (!existing) continue;
      if (existing.style) sheet.cells[ref] = { style: existing.style };
      else delete sheet.cells[ref];
    }
  }
  merges.push(text);
  sheet.merges = merges;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, range: text, merged: true, merges: sheet.merges, revision };
}

// --------------------------------------------------------------------- sort

export function sortRangeOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: { range?: unknown; column?: unknown; ascending?: unknown; unlockProtection?: unknown },
  expected?: number,
): { sheetId: string; range: string; rows: number; column: number; ascending: boolean; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(input.range, sheet, workbook);
  assertCellsWritable(sheet, range, boolValue(input.unlockProtection));
  const height = range.endRow - range.startRow + 1;
  const width = range.endCol - range.startCol + 1;
  if (height < 2) badRequest("排序区域至少需要两行");
  const column = intValue(input.column, 1, 1, width);
  const ascending = input.ascending === undefined ? true : boolValue(input.ascending, true);
  for (const merge of sheet.merges ?? []) {
    const parsed = parseSheetRange(merge, { allowWholeColumn: false, allowWholeRow: false });
    if (parsed.ok && rangesOverlap(parsed.range, range)) {
      badRequest("排序区域包含合并单元格，请先取消合并");
    }
  }
  const evaluator = createEvaluator(workbook);
  const keyColumn = range.startCol + column - 1;
  const rows = Array.from({ length: height }, (_value, rowOffset) => {
    const cells: Array<Cell | undefined> = [];
    for (let colOffset = 0; colOffset < width; colOffset += 1) {
      const ref = cellKey(range.startRow + rowOffset, range.startCol + colOffset);
      const cell = sheet.cells[ref];
      cells.push(cell ? { ...cell } : undefined);
    }
    const key = evaluator.cellValue(sheet.id, range.startRow + rowOffset, keyColumn);
    return { cells, key };
  });
  rows.sort((left, right) => {
    const leftError = isFormulaError(left.key);
    const rightError = isFormulaError(right.key);
    if (leftError || rightError) return Number(rightError) - Number(leftError);
    const a = left.key;
    const b = right.key;
    const rank = (value: typeof a): number => {
      if (value === null) return 0;
      if (typeof value === "number") return 1;
      if (typeof value === "string") return 2;
      return 3;
    };
    const typeDiff = rank(a) - rank(b);
    let order = 0;
    if (typeDiff !== 0) order = typeDiff;
    else if (typeof a === "number" && typeof b === "number") order = a - b;
    else if (typeof a === "boolean" && typeof b === "boolean") order = Number(a) - Number(b);
    else if (typeof a === "string" && typeof b === "string") order = a.localeCompare(b, "zh-CN");
    return ascending ? order : -order;
  });
  for (let rowOffset = 0; rowOffset < height; rowOffset += 1) {
    for (let colOffset = 0; colOffset < width; colOffset += 1) {
      const ref = cellKey(range.startRow + rowOffset, range.startCol + colOffset);
      const cell = rows[rowOffset].cells[colOffset];
      if (cell) sheet.cells[ref] = cell;
      else delete sheet.cells[ref];
    }
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, range: formatRange(range), rows: height, column, ascending, revision };
}

// -------------------------------------------------------------------- clear

export type ClearWhat = "all" | "values" | "formats";

export function clearRangeOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: { range?: unknown; what?: unknown; unlockProtection?: unknown },
  expected?: number,
): { sheetId: string; sheetName: string; range: string; cleared: number; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(input.range, sheet, workbook);
  assertCellsWritable(sheet, range, boolValue(input.unlockProtection));
  const what: ClearWhat = input.what === "values" || input.what === "formats" ? input.what : "all";
  let cleared = 0;
  for (const ref of Object.keys(sheet.cells)) {
    const parsed = parseCellRef(ref);
    if (!parsed) continue;
    if (
      parsed.row < range.startRow ||
      parsed.row > range.endRow ||
      parsed.col < range.startCol ||
      parsed.col > range.endCol
    ) {
      continue;
    }
    const cell = sheet.cells[ref];
    if (what === "all") {
      delete sheet.cells[ref];
    } else if (what === "values") {
      delete cell.input;
      if (!cell.style) delete sheet.cells[ref];
    } else {
      delete cell.style;
      if (cell.input === undefined || cell.input === null) delete sheet.cells[ref];
    }
    cleared += 1;
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, range: formatRange(range), cleared, revision };
}

// ---------------------------------------------------------------- clean（Batch 10）

export interface CleanRangeInput {
  range?: unknown;
  /** 把 `"12.5%"` 转成 0.125（可选；默认保留百分比文本）。 */
  percent?: unknown;
  /** 显式绕过 range 保护（仅本次写入）。 */
  unlockProtection?: unknown;
}

export interface CleanRangeResult extends CleanReport {
  sheetId: string;
  sheetName: string;
  range: string;
  revision: number;
  /** 预览之外的变更条数（完整变更 = preview.length + truncated）。 */
  previewTruncated: number;
}

/**
 * Batch 10：对区域执行确定性文本清洗（不调用模型）。
 * 写操作：range 保护校验 + expectedRevision 乐观并发；没有可清洗内容时不写库、不推进 revision。
 */
export function cleanRangeOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: CleanRangeInput,
  expected?: number,
): CleanRangeResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(input.range, sheet, workbook);
  assertCellsWritable(sheet, range, boolValue(input.unlockProtection));
  const cellCount = (range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1);
  if (cellCount > MAX_CLEAN_CELLS) badRequest(`一次最多清洗 ${MAX_CLEAN_CELLS} 个单元格`);
  const payload = readRange(db, id, sheet.id, formatRange(range));
  const report = cleanCells(
    payload.cells.map((cell) => ({
      ref: cell.ref,
      input: cell.input,
      ...(cell.error !== undefined ? { error: cell.error } : {}),
      ...(cell.spilled === true ? { spilled: true } : {}),
    })),
    { percent: boolValue(input.percent) },
  );
  if (report.cellsChanged > 0) {
    for (const change of report.changes) {
      const existing = sheet.cells[change.ref];
      if (change.after === null || change.after === "") {
        if (!existing) continue;
        const next: Cell = { ...existing };
        delete next.input;
        if (next.style) sheet.cells[change.ref] = next;
        else delete sheet.cells[change.ref];
      } else {
        sheet.cells[change.ref] = { ...(existing ?? {}), input: change.after };
      }
    }
  }
  const revision = report.cellsChanged > 0 ? persistWorkbook(db, id, workbook, expected) : readRevision(row);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(range),
    revision,
    cellsChanged: report.cellsChanged,
    operations: report.operations,
    preview: report.preview,
    skipped: report.skipped,
    percent: report.percent,
    previewTruncated: Math.max(0, report.changes.length - report.preview.length),
  };
}

/** 清洗操作摘要（HTTP / 工具文本共用）。 */
export function cleanSummary(report: Pick<CleanReport, "cellsChanged" | "operations">): string {
  return cleanReportSummary(report);
}

// --------------------------------------------------------------------- find
// Batch 15（v0.30.0）：查找/替换增强 —— 正则 / 区域 / 区分大小写 / 整单元格，
// 纯逻辑在 find.ts（findMatches / replaceMatches），这里只做 DB 读取、选项归一化
// （工作表 id 解析）、错误映射与乐观并发写入。

/** 命中单个单元格（Batch 15 起带 matchText/index/occurrences/matchIn）。 */
export type FindHit = FindMatch;

export interface FindResult {
  hits: FindHit[];
  /** 命中的单元格数（= hits.length）。 */
  total: number;
  /** 命中的出现次数（单格多次命中累加；≤ `FIND_MATCH_LIMIT` 相关）。 */
  matchCount: number;
  truncated: boolean;
  /** 当前服务端 revision（可回传给写工具做 expectedRevision）。 */
  revision: number;
  /** Batch 15：归一化后的选项（回显给调用方）。 */
  options: NormalizedFindOptions;
  /** Batch 15：选项中文摘要（如「正则 · 整格 · 区域 A1:D9」）。 */
  optionsText: string;
}

/** 兼容两种调用：旧的第 4 参是 sheetId 字符串；新写法可传选项对象。 */
function mergeFindOptions(
  sheetRefOrOptions: unknown,
  extra?: FindQueryOptions,
): FindQueryOptions {
  const base: FindQueryOptions =
    typeof sheetRefOrOptions === "string"
      ? { sheetId: sheetRefOrOptions }
      : sheetRefOrOptions && typeof sheetRefOrOptions === "object"
        ? { ...(sheetRefOrOptions as FindQueryOptions) }
        : {};
  return { ...base, ...(extra ?? {}) };
}

/** 解析可选工作表选项：返回归一化后的工作表 id（不存在 → 404，与旧行为一致）。 */
function resolveFindSheet<T extends FindQueryOptions>(workbook: WorkbookContent, options: T): T {
  if (options.sheetId === undefined || options.sheetId === null || options.sheetId === "") return options;
  const target = requireSheet(workbook, cleanText(options.sheetId, 80));
  return { ...options, sheetId: target.id };
}

export function findInWorkbook(
  db: OfficeDb,
  id: string,
  query: unknown,
  sheetRefOrOptions?: unknown,
  extraOptions?: FindQueryOptions,
): FindResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const options = resolveFindSheet(workbook, mergeFindOptions(sheetRefOrOptions, extraOptions));
  const result: FindEngineResult = findMatches(workbook, query, options);
  if (!result.ok) badRequest(result.error ?? "查找失败", "invalid_find");
  return {
    hits: result.matches,
    total: result.total,
    matchCount: result.occurrences,
    truncated: result.truncated,
    revision: readRevision(row),
    options: result.options,
    optionsText: describeFindOptions(result.options),
  };
}

export interface ReplaceInput extends FindQueryOptions {
  find?: unknown;
  replace?: unknown;
  all?: unknown;
  ref?: unknown;
}

export interface ReplaceResult {
  replaced: number;
  /** Batch 15：实际替换的文本出现次数。 */
  replacedOccurrences: number;
  /** Batch 15：命中但因为是公式而跳过的单元格数。 */
  skippedFormulas: number;
  cells: Array<{ sheetId: string; sheetName: string; ref: string; before: string; after: string }>;
  /** 本次写入后的 revision；没有可替换内容时返回当前 revision（不递增）。 */
  revision: number;
  truncated: boolean;
  options: NormalizedFindOptions;
}

export function replaceInWorkbook(
  db: OfficeDb,
  id: string,
  input: ReplaceInput,
  expected?: number,
): ReplaceResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const find = cleanText(input.find, 200);
  if (!find) badRequest("请输入要查找的内容");
  if (input.ref !== undefined && input.ref !== null && input.ref !== "" && !normalizeTargetRef(input.ref)) {
    badRequest("单元格地址无效：逐个替换时 ref 需要是 A1 形式的单元格");
  }
  const options = resolveFindSheet(workbook, {
    regex: input.regex,
    caseSensitive: input.caseSensitive,
    wholeCell: input.wholeCell,
    range: input.range,
    sheetId: input.sheetId,
    all: input.all,
    ref: input.ref,
  } satisfies ReplaceEngineOptions);
  const result: ReplaceEngineResult = replaceMatches(workbook, find, input.replace, options);
  if (!result.ok) badRequest(result.error ?? "替换失败", "invalid_replace");
  if (!result.replacedCells) {
    // 没有命中内容就不写入、不递增 revision（保持「无变更无版本」语义）。
    return {
      replaced: 0,
      replacedOccurrences: 0,
      skippedFormulas: result.skippedFormulas,
      cells: [],
      revision: currentRevision(db, SHEET_TABLE, id) ?? 1,
      truncated: result.truncated,
      options: result.options,
    };
  }
  const revision = persistWorkbook(db, id, result.workbook, expected);
  return {
    replaced: result.replacedCells,
    replacedOccurrences: result.replacedOccurrences,
    skippedFormulas: result.skippedFormulas,
    cells: result.cells,
    revision,
    truncated: result.truncated,
    options: result.options,
  };
}

// --------------------------------------------------------------------- tabs

export function addTab(
  db: OfficeDb,
  id: string,
  input: { name?: unknown; after?: unknown },
  expected?: number,
): { sheet: SheetTab; workbook: WorkbookContent; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  if (workbook.sheets.length >= 50) badRequest("一个工作簿最多 50 个工作表");
  const requested = cleanText(input.name, 60);
  if (requested) {
    const exists = workbook.sheets.some((sheet) => sheet.name.toLowerCase() === requested.toLowerCase());
    if (exists) throw new SheetsError(409, "duplicate_sheet", `工作表名称已存在：${requested}`);
  }
  const name = requested || uniqueSheetName(workbook, `工作表${workbook.sheets.length + 1}`);
  const sheet: SheetTab = {
    id: uid("sht"),
    name,
    rowCount: DEFAULT_ROW_COUNT,
    colCount: DEFAULT_COL_COUNT,
    cells: {},
    merges: [],
    charts: [],
  };
  const afterRef = cleanText(input.after, 80);
  if (afterRef) {
    const target = requireSheet(workbook, afterRef);
    const index = workbook.sheets.findIndex((candidate) => candidate.id === target.id);
    workbook.sheets.splice(index + 1, 0, sheet);
  } else {
    workbook.sheets.push(sheet);
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheet, workbook, revision };
}

export interface CopyTabResult {
  sheet: SheetTab;
  workbook: WorkbookContent;
  revision: number;
  sourceSheetId: string;
}

/**
 * Batch 5：复制工作表（对标飞书/Excel 的「复制工作表」）。
 *
 * 深拷贝单元格/样式/备注/合并/条件格式/验证/筛选视图/迷你图/图表/透视表/图片/保护设置
 * （密码哈希不复制，避免新表继承一个调用方不知道的密码），并给所有带 id 的子元素重新
 * 生成 id；透视表若以本表为数据源，自动把 source.sheetId 重映射到新表。
 * 新表默认命名「源表名 副本（n）」，也可用 name 指定；改名/插入位置均不修改源表。
 */
export function copyTab(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: { name?: unknown; after?: unknown; unlockProtection?: unknown },
  expected?: number,
): CopyTabResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  if (workbook.sheets.length >= 50) badRequest("一个工作簿最多 50 个工作表");
  const source = requireSheet(workbook, sheetRef);
  const requested = cleanText(input.name, 60);
  if (requested) {
    const exists = workbook.sheets.some((sheet) => sheet.name.toLowerCase() === requested.toLowerCase());
    if (exists) throw new SheetsError(409, "duplicate_sheet", `工作表名称已存在：${requested}`);
  }
  const snapshot = JSON.parse(JSON.stringify(source)) as SheetTab;
  const sheet: SheetTab = {
    ...snapshot,
    id: uid("sht"),
    name: requested || uniqueSheetName(workbook, `${source.name.slice(0, 54)} 副本`),
    cells: snapshot.cells ?? {},
    merges: snapshot.merges ?? [],
    charts: (snapshot.charts ?? []).map((chart) => ({ ...chart, id: uid("chart") })),
  };
  if (sheet.conditionalFormats) {
    sheet.conditionalFormats = sheet.conditionalFormats.map((format) => ({ ...format, id: uid("cf") }));
  }
  if (sheet.validations) {
    sheet.validations = sheet.validations.map((validation) => ({ ...validation, id: uid("val") }));
  }
  if (sheet.sparklines) {
    sheet.sparklines = sheet.sparklines.map((sparkline) => ({ ...sparkline, id: uid("spark") }));
  }
  if (sheet.tableRanges) {
    sheet.tableRanges = sheet.tableRanges.map((table) => ({ ...table, id: uid("tbl") }));
  }
  if (sheet.cellImages) {
    sheet.cellImages = sheet.cellImages.map((image) => ({ ...image, id: uid("cimg") }));
  }
  if (sheet.floatingImages) {
    sheet.floatingImages = sheet.floatingImages.map((image) => ({ ...image, id: uid("fimg") }));
  }
  if (sheet.filterViews) {
    const viewIdMap = new Map<string, string>();
    sheet.filterViews = sheet.filterViews.map((view) => {
      const nextId = uid("fv");
      viewIdMap.set(view.id, nextId);
      return { ...view, id: nextId };
    });
    if (sheet.activeFilterViewId) {
      const remapped = viewIdMap.get(sheet.activeFilterViewId);
      if (remapped) sheet.activeFilterViewId = remapped;
      else delete sheet.activeFilterViewId;
    }
  }
  if (sheet.pivotTables) {
    sheet.pivotTables = sheet.pivotTables.map((pivot) => ({
      ...pivot,
      id: uid("pv"),
      source: { ...pivot.source, sheetId: pivot.source.sheetId === source.id ? sheet.id : pivot.source.sheetId },
    }));
  }
  if (sheet.protection) {
    const { passwordHash: _passwordHash, ...protection } = sheet.protection;
    sheet.protection = protection;
  }
  const afterRef = cleanText(input.after, 80);
  if (afterRef) {
    const target = requireSheet(workbook, afterRef);
    const index = workbook.sheets.findIndex((candidate) => candidate.id === target.id);
    workbook.sheets.splice(index + 1, 0, sheet);
  } else {
    const index = workbook.sheets.findIndex((candidate) => candidate.id === source.id);
    workbook.sheets.splice(index + 1, 0, sheet);
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheet, workbook, revision, sourceSheetId: source.id };
}

export interface UpdateTabInput {
  name?: unknown;
  frozenRows?: unknown;
  frozenCols?: unknown;
  colWidths?: unknown;
  rowHeights?: unknown;
  index?: unknown;
  order?: unknown;
  /** 保存筛选状态；传 null 表示清除。 */
  filter?: unknown;
  /** Batch 10：表头筛选区域（传 null/"" 关闭；设置新区域会清除旧筛选条件）。 */
  autoFilter?: unknown;
  /** 隐藏行/列（0-based；null 清除）。 */
  hiddenRows?: unknown;
  hiddenCols?: unknown;
  /** 行/列分组（null 清除）。 */
  groups?: unknown;
  /** Batch 15：分组分级写法（{rowGroups, colGroups}；null 清除，与 groups 等价）。 */
  outline?: unknown;
  /** 应用/退出筛选视图：传视图 id 应用，传 null 退出。 */
  activeFilterViewId?: unknown;
  /** Batch 2：设置工作表保护（传 null 解除）。 */
  protection?: unknown;
  /** Batch 5：保护密码（4–64 字，null/"" 清除；不传保持）。 */
  password?: unknown;
  /** Batch 5：修改已有密码时的当前密码。 */
  currentPassword?: unknown;
  /** Batch 5：隐藏 / 取消隐藏工作表（true 隐藏，false 显示）。 */
  hidden?: unknown;
  /** Batch 3：套用表格格式的区域（传 null 清除；≤20 且互不重叠）。 */
  tableRanges?: unknown;
  /** Batch 16：打印设置（区域 / 重复标题 / 纸张方向 / 缩放 / 主题；传 null 清除）。 */
  printSetup?: unknown;
  /** v1.0.5：工作表底部标签颜色（#hex / rgb() / 颜色名；传 null 或 "" 清除）。 */
  tabColor?: unknown;
  /** Batch 2：显式绕过保护（例如批量修改受保护工作表的结构）。 */
  unlockProtection?: unknown;
}

function dimensionPatch(raw: unknown, limit: number, maxValue: number, minValue: number): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) continue;
    const index = /^\d+$/.test(key) ? Number(key) : parseCellRef(`${key}1`)?.col;
    if (index === undefined || index < 0 || index >= limit) continue;
    result[String(index)] = Math.min(maxValue, Math.max(minValue, Math.round(numeric)));
  }
  return result;
}

/**
 * Batch 16：PATCH 打印设置。`null` 清除；对象逐字段严格校验（比工作簿加载时的容错归一化更严：
 * 显式传了非法值就 400，避免「看起来保存了实际被丢掉」），合法字段归一化后落库。
 */
function printSetupFromPatch(raw: unknown, sheet: SheetTab): PrintSetup | undefined {
  if (raw === null) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    badRequest("printSetup 必须是对象（传 null 清除打印设置）");
  }
  const record = raw as Record<string, unknown>;
  const normalized = normalizePrintSetup(record, sheet);
  if (record.area !== undefined && record.area !== null && record.area !== "" && !normalized?.area) {
    throw new SheetsError(400, "invalid_range", "打印区域无效：需要本表内的矩形区域（如 A1:D20）");
  }
  if (record.titles !== undefined && record.titles !== null) {
    if (typeof record.titles !== "object" || Array.isArray(record.titles)) {
      badRequest("titles 必须是 {rows, cols} 对象（重复标题行/列数量）");
    }
    const titles = record.titles as Record<string, unknown>;
    for (const key of ["rows", "cols"] as const) {
      if (titles[key] !== undefined && titles[key] !== null && !Number.isFinite(Number(titles[key]))) {
        badRequest("顶端标题行 / 左端标题列数量必须是数字（0 表示不重复）");
      }
    }
  }
  if (record.margins !== undefined && record.margins !== null && !normalized?.margins) {
    badRequest("页边距必须是 normal（常规）/ narrow（窄）/ wide（宽）");
  }
  if (record.paper !== undefined && record.paper !== null && !normalized?.paper) {
    badRequest("纸张必须是 a4 / letter / a3");
  }
  if (record.orientation !== undefined && record.orientation !== null && !normalized?.orientation) {
    badRequest("打印方向必须是 portrait（纵向）/ landscape（横向）");
  }
  if (record.theme !== undefined && record.theme !== null && !normalized?.theme) {
    badRequest("打印主题必须是 color（彩色）/ gray（灰阶）/ dark（深色）");
  }
  if (record.scale !== undefined && record.scale !== null && normalized?.scale === undefined) {
    badRequest("缩放必须是 fit（按页宽）或 50–200 的数字百分比");
  }
  for (const key of ["gridlines", "headers", "pageNumbers"] as const) {
    if (record[key] !== undefined && typeof record[key] !== "boolean") {
      badRequest(`${key} 必须是 true / false`);
    }
  }
  // 归一化后 scale 可能被裁剪（49 → 50、250 → 200），与 model 的容错口径一致。
  return normalized;
}

/** Batch 16：打印预览（只读）。GET /:id/print?sheetId= 返回分页切片 + 当前 revision。 */
export function getPrintPreview(
  db: OfficeDb,
  id: string,
  sheetRef?: string,
): PrintPages & { revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = sheetRef ? requireSheet(workbook, sheetRef) : workbook.sheets[0];
  return { ...buildPrintPages(workbook, sheet), revision: readRevision(row) };
}

export function updateTab(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  patch: UpdateTabInput,
  expected?: number,
): SheetTab & { revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  if (patch.name !== undefined || patch.index !== undefined || patch.order !== undefined) {
    assertStructureWritable(
      sheet,
      patch.name !== undefined ? "重命名工作表" : "调整工作表顺序",
      boolValue(patch.unlockProtection),
    );
  }
  if (patch.name !== undefined) {
    const name = cleanText(patch.name, 60);
    if (!name) badRequest("工作表名称不能为空");
    const conflict = workbook.sheets.some(
      (candidate) => candidate.id !== sheet.id && candidate.name.toLowerCase() === name.toLowerCase(),
    );
    if (conflict) throw new SheetsError(409, "duplicate_sheet", `工作表名称已存在：${name}`);
    sheet.name = cleanSheetName(name);
  }
  if (patch.frozenRows !== undefined) {
    const value = intValue(patch.frozenRows, 0, 0, Math.min(MAX_FROZEN, sheet.rowCount));
    if (value) sheet.frozenRows = value;
    else delete sheet.frozenRows;
  }
  if (patch.frozenCols !== undefined) {
    const value = intValue(patch.frozenCols, 0, 0, Math.min(MAX_FROZEN, sheet.colCount));
    if (value) sheet.frozenCols = value;
    else delete sheet.frozenCols;
  }
  if (patch.colWidths !== undefined) {
    const widths = dimensionPatch(patch.colWidths, MAX_COL_COUNT, 800, 16);
    if (widths) sheet.colWidths = { ...(sheet.colWidths ?? {}), ...widths };
    else sheet.colWidths = {};
    if (!Object.keys(sheet.colWidths).length) delete sheet.colWidths;
  }
  if (patch.rowHeights !== undefined) {
    const heights = dimensionPatch(patch.rowHeights, MAX_ROW_COUNT, 400, 12);
    if (heights) sheet.rowHeights = { ...(sheet.rowHeights ?? {}), ...heights };
    else sheet.rowHeights = {};
    if (!Object.keys(sheet.rowHeights).length) delete sheet.rowHeights;
  }
  const orderRaw = patch.index ?? patch.order;
  if (orderRaw !== undefined) {
    const target = intValue(orderRaw, 0, 0, workbook.sheets.length - 1);
    const currentIndex = workbook.sheets.findIndex((candidate) => candidate.id === sheet.id);
    if (currentIndex >= 0) {
      workbook.sheets.splice(currentIndex, 1);
      workbook.sheets.splice(target, 0, sheet);
    }
  }
  if (patch.filter !== undefined) {
    if (patch.filter === null) {
      delete sheet.filter;
    } else {
      const filter = normalizeSheetFilter(patch.filter, sheet);
      if (!filter) {
        badRequest(
          "筛选条件无效（需要 range，以及 column + values/text/hideEmpty，或 conditions 多列条件数组；最多 10 个条件）",
        );
      }
      sheet.filter = filter;
    }
  }
  if (patch.autoFilter !== undefined) {
    if (patch.autoFilter === null || patch.autoFilter === "") {
      delete sheet.autoFilter;
      // 关闭筛选区域时一并清除筛选条件，避免「看不见按钮却还在隐藏行」。
      delete sheet.filter;
    } else {
      const autoFilter = normalizeAutoFilterRange(patch.autoFilter, sheet);
      if (!autoFilter) {
        badRequest("筛选区域无效：需要本表内的矩形区域（如 A1:D10）");
      }
      sheet.autoFilter = autoFilter;
      // 换筛选区域视为重新开始：旧条件基于旧区域，直接清除。
      delete sheet.filter;
    }
  }
  if (patch.activeFilterViewId !== undefined) {
    if (patch.activeFilterViewId === null || patch.activeFilterViewId === "") {
      delete sheet.activeFilterViewId;
    } else {
      const viewId = cleanText(patch.activeFilterViewId, 80);
      if (!(sheet.filterViews ?? []).some((view) => view.id === viewId)) {
        throw new SheetsError(404, "not_found", `筛选视图不存在：${viewId}`);
      }
      sheet.activeFilterViewId = viewId;
    }
  }
  if (patch.hiddenRows !== undefined) {
    if (patch.hiddenRows === null) delete sheet.hiddenRows;
    else {
      const hidden = normalizeHiddenIndices(patch.hiddenRows, sheet.rowCount);
      if (!hidden && Array.isArray(patch.hiddenRows) && patch.hiddenRows.length) {
        badRequest("隐藏行无效：行号必须在表内（0 起）");
      }
      if (hidden) sheet.hiddenRows = hidden;
      else delete sheet.hiddenRows;
    }
  }
  if (patch.hiddenCols !== undefined) {
    if (patch.hiddenCols === null) delete sheet.hiddenCols;
    else {
      const hidden = normalizeHiddenIndices(patch.hiddenCols, sheet.colCount);
      if (!hidden && Array.isArray(patch.hiddenCols) && patch.hiddenCols.length) {
        badRequest("隐藏列无效：列号必须在表内（0 起）");
      }
      if (hidden) sheet.hiddenCols = hidden;
      else delete sheet.hiddenCols;
    }
  }
  if (patch.groups !== undefined) {
    if (patch.groups === null) delete sheet.groups;
    else {
      const groups = normalizeGroups(patch.groups, sheet);
      if (!groups.length && Array.isArray(patch.groups) && patch.groups.length) {
        badRequest("分组无效：需要 orientation(row/col)、start、end（至少 2 行/列，0 起）、可选 level 1–7");
      }
      if (groups.length) sheet.groups = groups;
      else delete sheet.groups;
    }
  }
  // Batch 15：outline 写法（{rowGroups, colGroups}）与 groups 等价，落库统一为 SheetGroup[]。
  if (patch.outline !== undefined) {
    if (patch.outline === null) {
      delete sheet.groups;
    } else if (patch.outline && typeof patch.outline === "object" && !Array.isArray(patch.outline)) {
      const outlineInput = patch.outline as Record<string, unknown>;
      const rawCount =
        (Array.isArray(outlineInput.rowGroups) ? outlineInput.rowGroups.length : 0) +
        (Array.isArray(outlineInput.colGroups) ? outlineInput.colGroups.length : 0);
      const outlineGroups = normalizeOutline(patch.outline, sheet);
      if (!outlineGroups || (!outlineGroups.length && rawCount > 0)) {
        badRequest("分组分级无效：rowGroups/colGroups 需要 start、end（至少 2 行/列，0 起），可选 level 1–7");
      }
      if (outlineGroups.length) sheet.groups = outlineGroups;
      else delete sheet.groups;
    } else {
      badRequest("outline 必须是 {rowGroups, colGroups} 对象（传 null 清除）");
    }
  }
  if (patch.hidden !== undefined) {
    if (patch.hidden === true) {
      sheet.hidden = true;
    } else if (patch.hidden === false) {
      delete sheet.hidden;
    } else {
      badRequest("hidden 必须是 true / false");
    }
  }
  if (patch.protection !== undefined) {
    assertProtectionChangeAllowed(sheet, patch.currentPassword ?? patch.password);
    if (patch.protection === null) {
      delete sheet.protection;
      clearUnlockGrant(sheet.id);
    } else {
      const passwordPatch = resolveProtectionPassword(patch, sheet);
      const existingHash = sheet.protection?.passwordHash;
      const passwordHash = passwordPatch?.clear ? undefined : passwordPatch?.hash ?? existingHash;
      // 客户端提交的 protection.passwordHash 一律忽略：密码只能通过 password/currentPassword 流程设置。
      const { passwordHash: _ignoredHash, ...raw } = patch.protection as Record<string, unknown>;
      const protection = normalizeProtection(
        {
          ...raw,
          ...(passwordHash ? { passwordHash } : {}),
        },
        sheet,
      );
      if (!protection) {
        badRequest("保护设置无效：mode 需为 structure / range，range 模式可给 ranges（如 A1:B10）");
      }
      sheet.protection = protection;
    }
  }
  if (patch.tableRanges !== undefined) {
    if (patch.tableRanges === null) {
      delete sheet.tableRanges;
    } else if (!Array.isArray(patch.tableRanges)) {
      badRequest("tableRanges 必须是数组（传 null 清除）");
    } else if (patch.tableRanges.length > MAX_TABLE_RANGES_PER_SHEET) {
      badRequest(`每张工作表最多 ${MAX_TABLE_RANGES_PER_SHEET} 个表格区域`);
    } else {
      const tables = normalizeTableRanges(patch.tableRanges, sheet);
      if (tables.length !== patch.tableRanges.length) {
        badRequest("表格区域无效：请检查区域格式（如 A1:D10）、style（blue/green/orange/gray/dark）以及区域是否重叠");
      }
      if (tables.length) sheet.tableRanges = tables as SheetTableRange[];
      else delete sheet.tableRanges;
    }
  }
  // Batch 16：打印设置（视图级设置，与筛选/隐藏行列一样不触发结构保护）。
  if (patch.printSetup !== undefined) {
    const printSetup = printSetupFromPatch(patch.printSetup, sheet);
    if (printSetup) sheet.printSetup = printSetup;
    else delete sheet.printSetup;
  }
  if (patch.tabColor !== undefined) {
    if (patch.tabColor === null || patch.tabColor === "") {
      delete sheet.tabColor;
    } else {
      const tabColor = sanitizeTabColor(patch.tabColor);
      if (!tabColor) badRequest("工作表标签颜色格式无效（支持 #hex / rgb() / 颜色名）");
      sheet.tabColor = tabColor;
    }
  }
  // 结构变化可能让已应用的视图失效（例如列被删）：失效时自动退出视图。
  if (sheet.activeFilterViewId && !(sheet.filterViews ?? []).some((view) => view.id === sheet.activeFilterViewId)) {
    delete sheet.activeFilterViewId;
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...sheet, revision };
}

export function deleteTab(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  expected?: number,
  options: { unlockProtection?: boolean } = {},
): { sheetId: string; name: string; remaining: number; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  assertStructureWritable(sheet, "删除工作表", options.unlockProtection === true);
  if (workbook.sheets.length <= 1) badRequest("至少保留一个工作表");
  workbook.sheets = workbook.sheets.filter((candidate) => candidate.id !== sheet.id);
  const revision = persistWorkbook(db, id, workbook, expected);
  // Batch 6：删除工作表时级联清理该表的评论线程（评论独立表，不随工作簿 JSON 保存）。
  cascadeDeleteComments(db, id, sheet.id);
  return { sheetId: sheet.id, name: sheet.name, remaining: workbook.sheets.length, revision };
}

// ------------------------------------------------------------------- charts

export interface ChartInput {
  sheetId?: unknown;
  type?: unknown;
  range?: unknown;
  title?: unknown;
  position?: unknown;
  legend?: unknown;
  dataLabels?: unknown;
  colors?: unknown;
  /** Batch 9：热力图色阶（2-3 个颜色；null 清除）。 */
  colorScale?: unknown;
  xAxisTitle?: unknown;
  yAxisTitle?: unknown;
  stacked?: unknown;
  /** Batch 7：在图表下方显示数据表。 */
  showDataTable?: unknown;
  /** Batch 7/14：趋势线 `{type:"linear"|"movingAverage"|"polynomial"|"exponential"|"logarithmic"|"none", period?, order?, color?}`；null 清除。 */
  trendline?: unknown;
}

const CHART_TYPE_NAMES =
  "bar/column/line/area/pie/scatter/radar/combo/funnel/gauge/treemap/bubble/waterfall/bullet/heatmap";

function chartFromInput(workbook: WorkbookContent, sheet: SheetTab, input: ChartInput, existing?: ChartDef): ChartDef {
  if (input.type !== undefined && !isChartType(input.type)) {
    throw new SheetsError(400, "bad_chart", `不支持的图表类型（${CHART_TYPE_NAMES}）`);
  }
  const type: ChartType = isChartType(input.type) ? input.type : (existing?.type ?? "column");
  const rawRange = cleanText(input.range, 200) || existing?.range || "";
  if (!rawRange) badRequest("图表需要数据区域 range");
  const parsed = parseSheetRange(rawRange, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    sheetNames: workbook.sheets.map((candidate) => candidate.name),
    defaultSheet: sheet.name,
  });
  if (!parsed.ok) throw new SheetsError(400, "invalid_range", parsed.error);
  // Batch 9：气泡图需要 3 列（X / Y / 大小）；其余图表类型不限制列数。
  if (type === "bubble" && parsed.range.endCol - parsed.range.startCol + 1 < 3) {
    throw new SheetsError(400, "bad_chart", "气泡图需要 3 列数据（X / Y / 大小），请把数据区域扩到至少 3 列");
  }
  const title = cleanOptionalText(input.title, 120) ?? existing?.title;
  const positionRaw = input.position && typeof input.position === "object" ? (input.position as Record<string, unknown>) : {};
  const x = Number.isFinite(Number(positionRaw.x)) ? Number(positionRaw.x) : (existing?.x ?? 40);
  const y = Number.isFinite(Number(positionRaw.y)) ? Number(positionRaw.y) : (existing?.y ?? 40);
  const w = Number.isFinite(Number(positionRaw.w)) ? Number(positionRaw.w) : (existing?.w ?? 480);
  const h = Number.isFinite(Number(positionRaw.h)) ? Number(positionRaw.h) : (existing?.h ?? 280);
  const legend = input.legend === undefined ? existing?.legend : boolValue(input.legend, true);
  const dataLabels = input.dataLabels === undefined ? existing?.dataLabels : boolValue(input.dataLabels, false);
  const stacked = input.stacked === undefined ? existing?.stacked : boolValue(input.stacked, false);
  const xAxisTitle =
    input.xAxisTitle === undefined ? existing?.xAxisTitle : cleanOptionalText(input.xAxisTitle, 60);
  const yAxisTitle =
    input.yAxisTitle === undefined ? existing?.yAxisTitle : cleanOptionalText(input.yAxisTitle, 60);
  let colors = existing?.colors;
  if (input.colors !== undefined) {
    const list: string[] = [];
    if (Array.isArray(input.colors)) {
      for (const item of input.colors.slice(0, 10)) {
        if (typeof item !== "string") continue;
        const color = cleanColorValue(item);
        if (color && !list.includes(color)) list.push(color);
      }
    }
    colors = list.length ? list : undefined;
  }
  // Batch 9：热力图色阶（2-3 个颜色；null/非法清空，由渲染端用默认红-黄-绿）。
  let colorScale = existing?.colorScale;
  if (input.colorScale !== undefined) {
    const list: string[] = [];
    if (Array.isArray(input.colorScale)) {
      for (const item of input.colorScale.slice(0, 3)) {
        if (typeof item !== "string") continue;
        const color = cleanColorValue(item);
        if (color) list.push(color);
      }
    }
    colorScale = list.length === 2 || list.length === 3 ? list : undefined;
  }
  // Batch 7/14：数据表开关 + 趋势线（none / null 清除；周期/阶数由模型层收敛）。
  const showDataTable =
    input.showDataTable === undefined ? existing?.showDataTable : boolValue(input.showDataTable, false);
  let trendline: ChartTrendline | undefined = existing?.trendline;
  if (input.trendline !== undefined) {
    if (input.trendline === null) {
      trendline = undefined;
    } else {
      const record =
        input.trendline && typeof input.trendline === "object" && !Array.isArray(input.trendline)
          ? (input.trendline as Record<string, unknown>)
          : undefined;
      const rawType = record?.type;
      if (!isChartTrendlineType(rawType)) {
        throw new SheetsError(
          400,
          "bad_chart",
          "趋势线类型必须是 linear / movingAverage / polynomial / exponential / logarithmic / none",
        );
      }
      trendline = rawType === "none" ? undefined : normalizeChartTrendline(record);
    }
  }
  return {
    id: existing?.id ?? uid("chart"),
    type,
    range: rawRange,
    ...(title ? { title } : {}),
    x: Math.min(20_000, Math.max(0, Math.round(x))),
    y: Math.min(100_000, Math.max(0, Math.round(y))),
    w: Math.min(4_000, Math.max(120, Math.round(w))),
    h: Math.min(2_000, Math.max(100, Math.round(h))),
    ...(legend === false ? { legend: false } : {}),
    ...(dataLabels === true ? { dataLabels: true } : {}),
    ...(colors?.length ? { colors } : {}),
    ...(colorScale?.length ? { colorScale } : {}),
    ...(xAxisTitle ? { xAxisTitle } : {}),
    ...(yAxisTitle ? { yAxisTitle } : {}),
    ...(stacked === true ? { stacked: true } : {}),
    ...(showDataTable === true ? { showDataTable: true } : {}),
    ...(trendline ? { trendline } : {}),
  };
}

/** 颜色清洗：与 model.normalizeStyle 使用同一套规则（通过 normalizeStylePatch 复用）。 */
function cleanColorValue(value: string): string | undefined {
  const normalized = normalizeStylePatch({ color: value });
  const color = normalized?.color;
  return typeof color === "string" ? color : undefined;
}

export function listCharts(
  db: OfficeDb,
  id: string,
  sheetRef?: string,
): { charts: Array<{ sheetId: string; sheetName: string; chart: ChartDef }>; total: number; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const target = sheetRef ? requireSheet(workbook, sheetRef) : undefined;
  const charts: Array<{ sheetId: string; sheetName: string; chart: ChartDef }> = [];
  for (const sheet of workbook.sheets) {
    if (target && sheet.id !== target.id) continue;
    for (const chart of sheet.charts ?? []) {
      charts.push({ sheetId: sheet.id, sheetName: sheet.name, chart });
    }
  }
  return { charts, total: charts.length, revision: readRevision(row) };
}

export function addChart(db: OfficeDb, id: string, input: ChartInput, expected?: number): ChartDef & { revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, cleanText(input.sheetId, 80) || workbook.sheets[0].id);
  if ((sheet.charts ?? []).length >= 100) badRequest("单个工作表最多 100 个图表");
  const chart = chartFromInput(workbook, sheet, input);
  sheet.charts = [...(sheet.charts ?? []), chart];
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...chart, revision };
}

function locateChart(workbook: WorkbookContent, chartId: string): { sheet: SheetTab; chart: ChartDef; index: number } {
  for (const sheet of workbook.sheets) {
    const index = (sheet.charts ?? []).findIndex((chart) => chart.id === chartId);
    if (index >= 0) return { sheet, chart: sheet.charts![index], index };
  }
  throw new SheetsError(404, "not_found", "图表不存在");
}

export function updateChart(
  db: OfficeDb,
  id: string,
  chartId: string,
  input: ChartInput,
  expected?: number,
): ChartDef & { revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const found = locateChart(workbook, chartId);
  if (input.type !== undefined && !isChartType(input.type)) badRequest("不支持的图表类型");
  const chart = chartFromInput(workbook, found.sheet, input, found.chart);
  found.sheet.charts![found.index] = chart;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...chart, revision };
}

export function deleteChart(
  db: OfficeDb,
  id: string,
  chartId: string,
  expected?: number,
): { sheetId: string; chartId: string; revision: number } {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const found = locateChart(workbook, chartId);
  found.sheet.charts = found.sheet.charts!.filter((chart) => chart.id !== chartId);
  if (!found.sheet.charts.length) delete found.sheet.charts;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: found.sheet.id, chartId, revision };
}

// ------------------------------------------------- images / protection (Batch 2)

export interface SheetImagesPayload {
  sheetId: string;
  sheetName: string;
  cellImages: CellImage[];
  floatingImages: FloatingImage[];
  revision: number;
}

function imagesPayload(db: OfficeDb, id: string, sheet: SheetTab): SheetImagesPayload {
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    cellImages: sheet.cellImages ?? [],
    floatingImages: sheet.floatingImages ?? [],
    revision: currentRevision(db, SHEET_TABLE, id) ?? 1,
  };
}

export interface SetCellImageInput {
  id?: unknown;
  ref?: unknown;
  url?: unknown;
  width?: unknown;
  height?: unknown;
  mode?: unknown;
}

export function listSheetImages(db: OfficeDb, id: string, sheetRef: string): SheetImagesPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  return imagesPayload(db, id, sheet);
}

/** 设置/更新单元格图片（同一 ref 或同一 id 视为更新，与迷你图语义一致）。 */
export function setCellImage(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: SetCellImageInput,
  expected?: number,
): SheetImagesPayload & { cellImage: CellImage; updated: boolean } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const candidate = normalizeCellImage(
    {
      id: input.id,
      ref: input.ref,
      url: input.url,
      width: input.width,
      height: input.height,
      mode: input.mode,
    },
    sheet,
  );
  if (!candidate) {
    badRequest("图片无效：需要单格 ref（如 B2）、图片地址（data:image 或 /api/office/files/ 上传地址）");
  }
  const images = [...(sheet.cellImages ?? [])];
  const requestedId = typeof input.id === "string" ? input.id.trim() : "";
  const index = images.findIndex((image) => image.ref === candidate.ref || (requestedId && image.id === requestedId));
  const updated = index >= 0;
  if (updated) {
    candidate.id = images[index].id;
    images[index] = candidate;
  } else {
    if (images.length >= MAX_CELL_IMAGES_PER_SHEET) {
      badRequest(`单元格图片数量超过上限 ${MAX_CELL_IMAGES_PER_SHEET}`);
    }
    images.push(candidate);
  }
  sheet.cellImages = images;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...imagesPayload(db, id, sheet), cellImage: candidate, updated, revision };
}

export function deleteCellImage(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  target: string,
  expected?: number,
): SheetImagesPayload & { removed: CellImage } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const images = [...(sheet.cellImages ?? [])];
  const parsed = parseCellRef(target);
  const index = images.findIndex((image) => image.id === target || (parsed && image.ref === cellKey(parsed.row, parsed.col)));
  if (index < 0) throw new SheetsError(404, "not_found", `单元格图片不存在：${target}`);
  const removed = images[index];
  images.splice(index, 1);
  if (images.length) sheet.cellImages = images;
  else delete sheet.cellImages;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...imagesPayload(db, id, sheet), removed, revision };
}

export interface SetFloatingImageInput {
  id?: unknown;
  url?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
}

/** 新增/更新浮动图片（带 id 且已存在则更新位置/尺寸）。 */
export function setFloatingImage(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: SetFloatingImageInput,
  expected?: number,
): SheetImagesPayload & { floatingImage: FloatingImage; updated: boolean } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const images = [...(sheet.floatingImages ?? [])];
  const requestedId = typeof input.id === "string" ? input.id.trim() : "";
  const existingIndex = requestedId ? images.findIndex((image) => image.id === requestedId) : -1;
  const existing = existingIndex >= 0 ? images[existingIndex] : undefined;
  const candidate = normalizeFloatingImage({
    id: existing?.id ?? input.id,
    url: input.url ?? existing?.url,
    x: input.x ?? existing?.x ?? 40,
    y: input.y ?? existing?.y ?? 40,
    w: input.w ?? existing?.w ?? 320,
    h: input.h ?? existing?.h ?? 200,
  });
  if (!candidate) badRequest("浮动图片无效：需要图片地址（data:image 或 /api/office/files/ 上传地址）");
  const updated = Boolean(existing);
  if (existing) images[existingIndex] = candidate;
  else {
    if (images.length >= MAX_FLOATING_IMAGES_PER_SHEET) {
      badRequest(`浮动图片数量超过上限 ${MAX_FLOATING_IMAGES_PER_SHEET}`);
    }
    images.push(candidate);
  }
  sheet.floatingImages = images;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...imagesPayload(db, id, sheet), floatingImage: candidate, updated, revision };
}

export function updateFloatingImage(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  imageId: string,
  patch: SetFloatingImageInput,
  expected?: number,
): SheetImagesPayload & { floatingImage: FloatingImage } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const images = [...(sheet.floatingImages ?? [])];
  const index = images.findIndex((image) => image.id === imageId);
  if (index < 0) throw new SheetsError(404, "not_found", `浮动图片不存在：${imageId}`);
  const current = images[index];
  const candidate = normalizeFloatingImage({
    id: current.id,
    url: patch.url ?? current.url,
    x: patch.x ?? current.x,
    y: patch.y ?? current.y,
    w: patch.w ?? current.w,
    h: patch.h ?? current.h,
  });
  if (!candidate) badRequest("浮动图片参数无效");
  images[index] = candidate;
  sheet.floatingImages = images;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...imagesPayload(db, id, sheet), floatingImage: candidate, revision };
}

export function deleteFloatingImage(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  imageId: string,
  expected?: number,
): SheetImagesPayload & { removed: FloatingImage } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const images = [...(sheet.floatingImages ?? [])];
  const index = images.findIndex((image) => image.id === imageId);
  if (index < 0) throw new SheetsError(404, "not_found", `浮动图片不存在：${imageId}`);
  const [removed] = images.splice(index, 1);
  if (images.length) sheet.floatingImages = images;
  else delete sheet.floatingImages;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...imagesPayload(db, id, sheet), removed, revision };
}

// ------------------------------------------------------ sheet protection

export interface ProtectionPayload {
  sheetId: string;
  sheetName: string;
  protection?: SheetProtection;
  /** Batch 5：当前服务进程内是否处于解锁窗口（10 分钟）。 */
  unlocked?: boolean;
  revision: number;
}

export interface SetProtectionInput {
  mode?: unknown;
  ranges?: unknown;
  locked?: unknown;
  message?: unknown;
  /** Batch 5：保护密码（4–64 字符）；null/"" 清除密码；不传保持原密码。 */
  password?: unknown;
  /** 修改/清除已有密码时可提供当前密码（否则需先解锁）。 */
  currentPassword?: unknown;
  unlockProtection?: unknown;
}

/**
 * 设置/修改工作表保护。Batch 5 起可带密码：
 *   - `password` 字符串（4–64 字）→ 设置或修改密码（scrypt 加盐哈希落库）；
 *   - `password: null / ""` → 清除密码（保护设置保留，但没有密码的解锁流程）；
 *   - 已设置密码时，修改需先解锁或提供 `currentPassword`。
 */
export function setSheetProtection(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: SetProtectionInput,
  expected?: number,
): ProtectionPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  assertProtectionChangeAllowed(sheet, input.currentPassword ?? input.password);
  const passwordPatch = resolveProtectionPassword(input, sheet);
  const existingHash = sheet.protection?.passwordHash;
  const passwordHash = passwordPatch?.clear ? undefined : passwordPatch?.hash ?? existingHash;
  const protection = normalizeProtection(
    {
      mode: input.mode,
      ranges: input.ranges,
      locked: input.locked,
      message: input.message,
      ...(passwordHash ? { passwordHash } : {}),
    },
    sheet,
  );
  if (!protection) {
    badRequest("保护设置无效：mode 需为 structure / range，range 模式可给 ranges（如 A1:B10）");
  }
  sheet.protection = protection;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, protection, revision };
}

/** 解除工作表保护（带密码时必须已解锁或提供正确密码，见路由层 unlock 流程）。 */
export function clearSheetProtection(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  expected?: number,
  options: { unlockProtection?: boolean } = {},
): ProtectionPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  assertProtectionChangeAllowed(sheet, undefined);
  delete sheet.protection;
  clearUnlockGrant(sheet.id);
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, revision };
}

export function sheetProtectionStatus(db: OfficeDb, id: string, sheetRef: string): ProtectionPayload {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const sheet = requireSheet(workbook, sheetRef);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    ...(sheet.protection
      ? {
          protection: {
            ...sheet.protection,
            // 对外只暴露「是否设置了密码」，不返回哈希细节（服务层调试仍可读 workbook JSON）。
            ...(sheet.protection.passwordHash ? { passwordHash: "***" } : {}),
          },
        }
      : {}),
    unlocked: hasActiveUnlock(sheet.id),
    revision: readRevision(row),
  };
}

/** 工作表保护的提示文案（工具/HTTP 复用）。 */
export function protectionStatusText(payload: ProtectionPayload): string {
  if (!payload.protection) return `工作表「${payload.sheetName}」未设置保护。`;
  const protection = payload.protection;
  const password = protection.passwordHash ? "，已设置密码（写操作需先解锁）" : "";
  if (protection.mode === "structure") {
    return `工作表「${payload.sheetName}」已启用结构保护（禁止插入/删除行列、合并、重命名或删除工作表）${password}${protection.locked === false ? "，但当前未锁定" : ""}。`;
  }
  const ranges = (protection.ranges ?? []).join("、") || "（无，整表只读）";
  return `工作表「${payload.sheetName}」已启用区域保护：可编辑区域 ${ranges}${password}${protection.message ? `；提示：${protection.message}` : ""}${protection.locked === false ? "（当前未锁定）" : ""}。`;
}

// --------------------------------------- data transform: split / dedupe (Batch 2)

export interface TransformResult {
  action: "split" | "dedupe";
  sheetId: string;
  sheetName: string;
  range: string;
  rows: number;
  columns: number;
  /** split：写入的非空单元格数量；dedupe：保留的数据行数。 */
  written: number;
  /** dedupe：删除的重复行数（split 恒为 0）。 */
  deleted: number;
  preview: string[][];
  revision: number;
}

const MAX_SPLIT_COLUMNS = 100;

function splitDelimiterOf(input: Record<string, unknown>): string {
  const raw = cleanText(input.delimiter, 20);
  const known: Record<string, string> = {
    comma: ",",
    tab: "\t",
    semicolon: ";",
    pipe: "|",
    space: " ",
  };
  if (known[raw]) return known[raw];
  if (raw && raw !== "custom") return raw;
  const separator = typeof input.separator === "string" ? input.separator.replace(/\u0000/g, "") : "";
  return separator || ",";
}

function splitFixedWidths(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const widths: number[] = [];
  for (const item of raw.slice(0, MAX_SPLIT_COLUMNS)) {
    const width = Math.trunc(Number(item));
    if (!Number.isFinite(width) || width < 1 || width > 500) continue;
    widths.push(width);
  }
  return widths;
}

/** 分列结果值推断：纯数字（无前导零）转数字，TRUE/FALSE 转布尔，其余保留文本。 */
function splitPartValue(part: string): CellInput {
  if (!part) return null;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(part)) return Number(part);
  if (part === "TRUE") return true;
  if (part === "FALSE") return false;
  return part;
}

/** 数据工具：分列（split）。把单列文本按分隔符/固定宽度拆到右侧多列。 */
export function splitColumnOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): TransformResult {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const source = parseRange(input.range, sheet, workbook);
  if (source.startCol !== source.endCol) badRequest("分列只支持单列区域（如 B2:B10 或 B:B）");
  const mode =
    input.mode === "fixed" || (input.mode === undefined && Array.isArray(input.widths) && input.widths.length)
      ? "fixed"
      : "delimiter";
  const widths = mode === "fixed" ? splitFixedWidths(input.widths) : [];
  if (mode === "fixed" && !widths.length) badRequest("固定宽度分列需要 widths（如 [3,5,2]）");
  const delimiter = splitDelimiterOf(input);
  if (mode === "delimiter" && !delimiter) badRequest("请提供分隔符（逗号 / 制表 / 分号 / 自定义）");
  const trim = input.trim === undefined ? true : boolValue(input.trim, true);
  let targetRow = source.startRow;
  let targetCol = source.startCol;
  const targetRaw = input.target;
  if (targetRaw !== undefined && targetRaw !== null && targetRaw !== "") {
    const start = parseSheetRange(targetRaw, {
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      sheetNames: workbook.sheets.map((candidate) => candidate.name),
      defaultSheet: sheet.name,
      allowWholeColumn: false,
      allowWholeRow: false,
    });
    if (!start.ok) throw new SheetsError(400, "invalid_range", start.error);
    targetRow = start.range.startRow;
    targetCol = start.range.startCol;
  }
  const evaluator = createEvaluator(workbook);
  const rows: string[][] = [];
  const rowCount = source.endRow - source.startRow + 1;
  let maxColumns = 1;
  for (let offset = 0; offset < rowCount; offset += 1) {
    const ref = cellKey(source.startRow + offset, source.startCol);
    const computed = evaluator.describeCell(sheet, ref);
    const text = computed.display;
    if (!text) {
      rows.push([]);
      continue;
    }
    let parts: string[];
    if (mode === "fixed") {
      parts = [];
      let cursor = 0;
      for (const width of widths) {
        parts.push(text.slice(cursor, cursor + width));
        cursor += width;
        if (cursor >= text.length) break;
      }
      if (cursor < text.length) parts.push(text.slice(cursor));
      if (input.trim !== false) parts = parts.map((part) => part.trim());
    } else {
      parts = text.split(delimiter);
      if (trim) parts = parts.map((part) => part.trim());
    }
    parts = parts.slice(0, MAX_SPLIT_COLUMNS);
    while (parts.length && parts[parts.length - 1] === "") parts.pop();
    maxColumns = Math.max(maxColumns, parts.length || 1);
    rows.push(parts);
  }
  const outputRange: CellRange = {
    startRow: targetRow,
    startCol: targetCol,
    endRow: targetRow + rowCount - 1,
    endCol: targetCol + maxColumns - 1,
  };
  ensureSheetSize(sheet, outputRange.endRow + 1, outputRange.endCol + 1);
  assertCellsWritable(sheet, outputRange, boolValue(input.unlockProtection));
  let written = 0;
  const preview: string[][] = [];
  for (let offset = 0; offset < rowCount; offset += 1) {
    const parts = rows[offset] ?? [];
    const previewLine: string[] = [];
    for (let partIndex = 0; partIndex < maxColumns; partIndex += 1) {
      const row = targetRow + offset;
      const col = targetCol + partIndex;
      const ref = cellKey(row, col);
      const existing = sheet.cells[ref];
      const part = parts[partIndex] ?? "";
      const value = part === "" ? null : splitPartValue(part);
      if (value === null) {
        if (existing?.input !== undefined && existing.input !== null) {
          const next: Cell = { ...existing };
          delete next.input;
          if (next.style || next.note) sheet.cells[ref] = next;
          else delete sheet.cells[ref];
        }
      } else {
        sheet.cells[ref] = { ...(existing ?? {}), input: value };
        written += 1;
      }
      previewLine.push(value === null ? "" : formatDisplayValue(value, existing?.style?.numberFormat));
    }
    if (preview.length < 5) preview.push(previewLine);
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    action: "split",
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(outputRange),
    rows: rowCount,
    columns: maxColumns,
    written,
    deleted: 0,
    preview,
    revision,
  };
}

/** 数据工具：删除重复项（dedupe）。按列组合保留首行、删除后续重复行并把结果上移。 */
export function dedupeRowsOp(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): TransformResult {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const range = parseRange(input.range, sheet, workbook);
  assertCellsWritable(sheet, range, boolValue(input.unlockProtection));
  const height = range.endRow - range.startRow + 1;
  const width = range.endCol - range.startCol + 1;
  const header = input.header === undefined ? true : boolValue(input.header, true);
  const columns = new Set<number>();
  if (Array.isArray(input.columns) && input.columns.length) {
    for (const item of input.columns.slice(0, width)) {
      const index = Math.trunc(Number(item));
      if (!Number.isFinite(index) || index < 1 || index > width) continue;
      columns.add(index - 1);
    }
    if (!columns.size) badRequest(`列号无效：需要 1-${width} 的列序号`);
  } else {
    for (let col = 0; col < width; col += 1) columns.add(col);
  }
  const evaluator = createEvaluator(workbook);
  const dataStart = header ? 1 : 0;
  const keptRows: number[] = header ? [0] : [];
  const seen = new Set<string>();
  let deleted = 0;
  for (let offset = dataStart; offset < height; offset += 1) {
    const keyParts: string[] = [];
    for (const col of columns) {
      const ref = cellKey(range.startRow + offset, range.startCol + col);
      const computed = evaluator.describeCell(sheet, ref);
      keyParts.push(computed.display);
    }
    const key = keyParts.join("\u0000");
    if (seen.has(key)) {
      deleted += 1;
      continue;
    }
    seen.add(key);
    keptRows.push(offset);
  }
  const keptDataRows = keptRows.length - (header ? 1 : 0);
  const preview: string[][] = keptRows.slice(0, 5).map((offset) => {
    const line: string[] = [];
    for (let col = 0; col < width; col += 1) {
      const ref = cellKey(range.startRow + offset, range.startCol + col);
      line.push(evaluator.describeCell(sheet, ref).display);
    }
    return line;
  });
  for (let index = 0; index < keptRows.length; index += 1) {
    const sourceRow = range.startRow + keptRows[index];
    const targetRow = range.startRow + index;
    for (let col = 0; col < width; col += 1) {
      const sourceRef = cellKey(sourceRow, range.startCol + col);
      const targetRef = cellKey(targetRow, range.startCol + col);
      const cell = sheet.cells[sourceRef];
      if (cell) sheet.cells[targetRef] = { ...cell };
      else delete sheet.cells[targetRef];
    }
  }
  for (let row = range.startRow + keptRows.length; row <= range.endRow; row += 1) {
    for (let col = range.startCol; col <= range.endCol; col += 1) {
      delete sheet.cells[cellKey(row, col)];
    }
  }
  const resultRange: CellRange = {
    startRow: range.startRow,
    startCol: range.startCol,
    endRow: range.startRow + keptRows.length - 1,
    endCol: range.endCol,
  };
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    action: "dedupe",
    sheetId: sheet.id,
    sheetName: sheet.name,
    range: formatRange(resultRange),
    rows: keptRows.length,
    columns: width,
    written: keptDataRows,
    deleted,
    preview,
    revision,
  };
}

/** 数据工具总入口：action = split / dedupe。 */
export function transformSheet(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): TransformResult {
  const action = cleanText(input.action, 20);
  if (action === "split") return splitColumnOp(db, id, sheetRef, input, expected);
  if (action === "dedupe") return dedupeRowsOp(db, id, sheetRef, input, expected);
  badRequest("action 必须是 split 或 dedupe");
}

// ---------------------------------------------------- conditional formats

export interface ConditionalFormatPayload {
  sheetId: string;
  sheetName: string;
  conditionalFormats: ConditionalFormat[];
}

function conditionalFormatRulesFromInput(input: Record<string, unknown>): unknown[] {
  if (Array.isArray(input.rules)) return input.rules;
  if (input.type !== undefined) return [input];
  return [];
}

export function listConditionalFormats(db: OfficeDb, id: string, sheetRef: string): ConditionalFormatPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  return { sheetId: sheet.id, sheetName: sheet.name, conditionalFormats: sheet.conditionalFormats ?? [] };
}

export function addConditionalFormat(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): ConditionalFormatPayload & { conditionalFormat: ConditionalFormat; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const formats = sheet.conditionalFormats ?? [];
  if (formats.length >= MAX_CONDITIONAL_FORMATS) {
    badRequest(`条件格式数量超过上限 ${MAX_CONDITIONAL_FORMATS}`);
  }
  if (input.range === undefined || input.range === null || input.range === "") {
    badRequest("条件格式需要 range（如 A1:D20）");
  }
  const rules = conditionalFormatRulesFromInput(input);
  if (!rules.length) badRequest("条件格式需要至少一条规则（type 为 cellIs/textContains/duplicate）");
  const conditionalFormat = normalizeConditionalFormat({ range: input.range, rules }, sheet);
  if (!conditionalFormat) {
    badRequest("条件格式无效：请检查区域、规则类型、比较值（between 需要两个值）与样式");
  }
  sheet.conditionalFormats = [...formats, conditionalFormat];
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    conditionalFormat,
    conditionalFormats: sheet.conditionalFormats,
    revision,
  };
}

export function updateConditionalFormat(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  cfId: string,
  input: Record<string, unknown>,
  expected?: number,
): ConditionalFormatPayload & { conditionalFormat: ConditionalFormat; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const formats = [...(sheet.conditionalFormats ?? [])];
  const index = formats.findIndex((format) => format.id === cfId);
  if (index < 0) throw new SheetsError(404, "not_found", "条件格式不存在");
  const existing = formats[index];
  const hasFlatRule = input.type !== undefined;
  // 平铺参数更新（例如只改 formula / thresholds / style）：合并到第一条规则，
  // 再走归一化与白名单校验；显式传 rules 时以 rules 为准。
  const flatKeys = [
    "operator",
    "value1",
    "value2",
    "text",
    "style",
    "min",
    "max",
    "mid",
    "positiveColor",
    "negativeColor",
    "direction",
    "barStyle",
    "border",
    "colors",
    "iconSet",
    "thresholds",
    "thresholdType",
    "rank",
    "rankDirection",
    "percent",
    "formula",
  ];
  const hasFlatPatch = flatKeys.some((key) => input[key] !== undefined);
  let rules: unknown;
  if (input.rules !== undefined) rules = input.rules;
  else if (hasFlatRule) rules = [input];
  else if (hasFlatPatch && existing.rules.length) {
    const patch: Record<string, unknown> = {};
    for (const key of flatKeys) {
      if (input[key] !== undefined) patch[key] = input[key];
    }
    rules = [{ ...existing.rules[0], ...patch }, ...existing.rules.slice(1)];
  } else rules = existing.rules;
  const conditionalFormat = normalizeConditionalFormat(
    {
      id: existing.id,
      range: input.range !== undefined ? input.range : existing.range,
      rules,
    },
    sheet,
  );
  if (!conditionalFormat) {
    badRequest("条件格式无效：请检查区域、规则类型、比较值（between 需要两个值）与样式");
  }
  formats[index] = conditionalFormat;
  sheet.conditionalFormats = formats;
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    conditionalFormat,
    conditionalFormats: formats,
    revision,
  };
}

export function deleteConditionalFormat(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  cfId: string,
  expected?: number,
): ConditionalFormatPayload & { conditionalFormat: ConditionalFormat; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const formats = sheet.conditionalFormats ?? [];
  const removed = formats.find((format) => format.id === cfId);
  if (!removed) throw new SheetsError(404, "not_found", "条件格式不存在");
  const remaining = formats.filter((format) => format.id !== cfId);
  if (remaining.length) sheet.conditionalFormats = remaining;
  else delete sheet.conditionalFormats;
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    conditionalFormat: removed,
    conditionalFormats: remaining,
    revision,
  };
}

// ------------------------------------------ AI conditional format suggestions (Batch 12)

export interface ApplyConditionalFormatsResult {
  sheetId: string;
  sheetName: string;
  /** 本次实际写入的条件格式（每条建议一组，rules 只有一条）。 */
  applied: ConditionalFormat[];
  /** 被跳过的非法建议数（区域/规则校验失败）。 */
  skipped: number;
  conditionalFormats: ConditionalFormat[];
  revision: number;
}

/**
 * Batch 12：把 AI / 确定性规则 / 手工传入的条件格式建议批量应用到工作表。
 *
 * 语义：
 *   - 每条建议 = 一个条件格式组（range + 单条 rule），一次写入、一次 revision+1；
 *   - 最多 10 条；单条规则走 `normalizeConditionalRule` 白名单校验（8 种规则类型）；
 *   - 每条建议的区域必须落在本表内；非法建议跳过并在 `skipped` 计数（全部非法 → 400）；
 *   - 写操作支持 expectedRevision 乐观并发；受保护工作表按每个应用区域做 range 保护校验
 *     （structure 保护只限制结构，不阻挡条件格式），`unlockProtection` 语义与其它写操作一致；
 *   - 条件格式是视图状态，不写入单元格样式，因此不触发单元格内容校验。
 */
export function applyConditionalFormatSuggestions(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): ApplyConditionalFormatsResult {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const rawRules = Array.isArray(input.rules) ? input.rules : [];
  if (!rawRules.length) {
    badRequest("条件格式建议不能为空：需要 rules 数组（[{range, rule:{type,…}}]）");
  }
  if (rawRules.length > MAX_CONDITIONAL_FORMAT_SUGGESTIONS) {
    badRequest(`一次最多应用 ${MAX_CONDITIONAL_FORMAT_SUGGESTIONS} 条条件格式建议`);
  }
  const suggestions: ConditionalFormatSuggestion[] = [];
  for (const raw of rawRules) {
    const suggestion = normalizeConditionalFormatSuggestion(raw, sheet);
    if (suggestion) suggestions.push(suggestion);
  }
  const skipped = rawRules.length - suggestions.length;
  if (!suggestions.length) {
    badRequest(
      "条件格式建议无效：请检查 range 与 rule（支持 cellIs/textContains/duplicate/dataBar/colorScale/iconSet/rank/custom，样式只接受视觉属性）",
    );
  }
  const formats = [...(sheet.conditionalFormats ?? [])];
  if (formats.length + suggestions.length > MAX_CONDITIONAL_FORMATS) {
    badRequest(`条件格式数量超过上限 ${MAX_CONDITIONAL_FORMATS}`);
  }
  const unlockProtection = input.unlockProtection === true;
  for (const suggestion of suggestions) {
    assertCellsWritable(sheet, parseRange(suggestion.range, sheet, workbook), unlockProtection);
  }
  const used = new Set(formats.map((format) => format.id));
  const applied: ConditionalFormat[] = [];
  for (const suggestion of suggestions) {
    let formatId = uid("cf");
    while (used.has(formatId)) formatId = uid("cf");
    used.add(formatId);
    applied.push({ id: formatId, range: suggestion.range, rules: [suggestion.rule] });
  }
  sheet.conditionalFormats = [...formats, ...applied];
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    applied,
    skipped,
    conditionalFormats: sheet.conditionalFormats,
    revision,
  };
}

// ------------------------------------------------------- data validations

export interface DataValidationPayload {
  sheetId: string;
  sheetName: string;
  validations: DataValidation[];
}

export function listDataValidations(db: OfficeDb, id: string, sheetRef: string): DataValidationPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  return { sheetId: sheet.id, sheetName: sheet.name, validations: sheet.validations ?? [] };
}

export function addDataValidation(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): DataValidationPayload & { validation: DataValidation; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const validations = sheet.validations ?? [];
  if (validations.length >= MAX_VALIDATIONS) badRequest(`数据验证数量超过上限 ${MAX_VALIDATIONS}`);
  if (input.range === undefined || input.range === null || input.range === "") {
    badRequest("数据验证需要 range（如 A1:A20）");
  }
  const validation = normalizeDataValidation(input, sheet);
  if (!validation) {
    badRequest("数据验证无效：type 为 list/number/textLength；list 需要 values；number/textLength 需要 operator 与 value1");
  }
  sheet.validations = [...validations, validation];
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, validation, validations: sheet.validations, revision };
}

export function updateDataValidation(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  validationId: string,
  input: Record<string, unknown>,
  expected?: number,
): DataValidationPayload & { validation: DataValidation; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const validations = [...(sheet.validations ?? [])];
  const index = validations.findIndex((validation) => validation.id === validationId);
  if (index < 0) throw new SheetsError(404, "not_found", "数据验证不存在");
  const merged: Record<string, unknown> = { ...validations[index] };
  for (const key of ["range", "type", "values", "operator", "value1", "value2", "message"]) {
    if (input[key] !== undefined) merged[key] = input[key];
  }
  merged.id = validationId;
  const validation = normalizeDataValidation(merged, sheet);
  if (!validation) {
    badRequest("数据验证无效：type 为 list/number/textLength；list 需要 values；number/textLength 需要 operator 与 value1");
  }
  validations[index] = validation;
  sheet.validations = validations;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, validation, validations, revision };
}

export function deleteDataValidation(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  validationId: string,
  expected?: number,
): DataValidationPayload & { validation: DataValidation; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const validations = sheet.validations ?? [];
  const removed = validations.find((validation) => validation.id === validationId);
  if (!removed) throw new SheetsError(404, "not_found", "数据验证不存在");
  const remaining = validations.filter((validation) => validation.id !== validationId);
  if (remaining.length) sheet.validations = remaining;
  else delete sheet.validations;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, validation: removed, validations: remaining, revision };
}

// ------------------------------------------------------------- cell notes

export interface SheetNote {
  ref: string;
  text: string;
}

export interface SheetNotesPayload {
  sheetId: string;
  sheetName: string;
  notes: SheetNote[];
}

function collectCellNotes(sheet: SheetTab): SheetNote[] {
  const notes: SheetNote[] = [];
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    if (!cell.note) continue;
    if (!parseCellRef(ref)) continue;
    notes.push({ ref, text: cell.note });
  }
  notes.sort((left, right) => {
    const a = parseCellRef(left.ref);
    const b = parseCellRef(right.ref);
    if (!a || !b) return 0;
    return a.row - b.row || a.col - b.col;
  });
  return notes;
}

/** 单元格地址归一化（支持 $A$1，输出不带 $ 的规范 A1）；非法抛中文 400。 */
function noteCellRef(raw: unknown): { ref: string; row: number; col: number } {
  const parsed = parseCellRef(cleanText(raw, 40));
  if (!parsed) badRequest("单元格地址无效（示例：A1）");
  return { ref: cellKey(parsed.row, parsed.col), row: parsed.row, col: parsed.col };
}

export function listCellNotes(db: OfficeDb, id: string, sheetRef: string): SheetNotesPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  return { sheetId: sheet.id, sheetName: sheet.name, notes: collectCellNotes(sheet) };
}

export interface SetCellNoteResult extends SheetNotesPayload {
  ref: string;
  note?: SheetNote;
  /** true 表示这次请求清除了备注（text 为空）。 */
  cleared: boolean;
  revision: number;
}

/** 设置单元格备注；text 为空（或纯空白）等价于删除备注。 */
export function setCellNote(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  refRaw: unknown,
  input: { text?: unknown; unlockProtection?: unknown },
  expected?: number,
): SetCellNoteResult {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const target = noteCellRef(refRaw);
  assertNoteWritable(sheet, target.row, target.col, boolValue(input?.unlockProtection));
  const text = normalizeNote(input?.text);
  const existing = sheet.cells[target.ref];
  if (text) {
    ensureSheetSize(sheet, target.row + 1, target.col + 1);
    sheet.cells[target.ref] = { ...(existing ?? {}), note: text };
  } else if (existing) {
    const next: Cell = { ...existing };
    delete next.note;
    if (next.input === undefined && !next.style) delete sheet.cells[target.ref];
    else sheet.cells[target.ref] = next;
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    ref: target.ref,
    ...(text ? { note: { ref: target.ref, text } } : {}),
    cleared: !text,
    notes: collectCellNotes(sheet),
    revision,
  };
}

export interface DeleteCellNoteResult extends SheetNotesPayload {
  ref: string;
  cleared: boolean;
  revision: number;
}

export function deleteCellNote(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  refRaw: unknown,
  expected?: number,
): DeleteCellNoteResult {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const target = noteCellRef(refRaw);
  assertNoteWritable(sheet, target.row, target.col);
  const existing = sheet.cells[target.ref];
  if (!existing?.note) {
    throw new SheetsError(404, "not_found", `单元格 ${target.ref} 没有备注`);
  }
  const next: Cell = { ...existing };
  delete next.note;
  if (next.input === undefined && !next.style) delete sheet.cells[target.ref];
  else sheet.cells[target.ref] = next;
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    ref: target.ref,
    cleared: true,
    notes: collectCellNotes(sheet),
    revision,
  };
}

// ------------------------------------------------- comment threads (Batch 6)
//
// 单元格 / 区域评论线程保存在 sheets 模块自己的 `office_sheet_comments` 表（幂等
// CREATE，不依赖共享 db.ts 的 schema 版本，旧 office.db 打开后也能直接用）。
//
// 设计要点：
//   - `ref` 是工作簿内的 A1 或区域 A1:C3 文本（复用 parseSheetRange 归一化，支持
//     $A$1 / 小写 / Sheet! 前缀），锚定「单元格引用」而不是像素坐标：筛选、隐藏行列、
//     冻结都不会让评论漂移；
//   - 根评论的 resolved 控制整个线程；回复只能挂在根评论下，不能单独解决；
//   - 评论是独立标注：不写工作簿 JSON、不递增 revision（revision 仍随单元格写入变化，
//     但评论本身是独立表）。写请求仍校验工作簿存在 / 工作表存在 / expectedRevision，
//     并在返回里报告保护状态——评论不修改单元格内容，因此不受工作表保护拦截；
//   - 删除工作表、彻底删除工作簿时级联清理；移入回收站时保留（恢复后评论仍在）。
const COMMENT_TABLE = "office_sheet_comments";
export const MAX_COMMENTS_PER_SHEET = 200;
export const MAX_COMMENT_BODY = 4_000;
export const MAX_COMMENT_AUTHOR = 60;
export const MAX_COMMENT_REF = 100;
/** Batch 13：评论图片附件上限（≤4 张、单张 ≤5MB），与 model.ts 常量一致。 */
export { MAX_COMMENT_ATTACHMENT_SIZE, MAX_COMMENT_ATTACHMENTS };

/** 每个 OfficeDb 只需建表一次（CREATE IF NOT EXISTS 本身幂等，这里避免重复执行）。 */
const commentTableReady = new WeakSet<OfficeDb>();

export function ensureCommentTable(db: OfficeDb): void {
  if (commentTableReady.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS ${COMMENT_TABLE} (
  id TEXT PRIMARY KEY,
  sheet_id TEXT NOT NULL,
  tab_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  parent_id TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  attachments_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS office_sheet_comments_ref ON ${COMMENT_TABLE} (sheet_id, tab_id, ref);`);
  // Batch 13 幂等迁移：Batch 6 建的旧表没有 attachments_json，按 PRAGMA 检查后补列
  // （共享建表 SQL 不允许改动；只在首次访问评论时迁移）。
  try {
    const columns = db.all<{ name: string }>(`PRAGMA table_info(${COMMENT_TABLE})`);
    if (columns.length && !columns.some((column) => column.name === "attachments_json")) {
      db.exec(`ALTER TABLE ${COMMENT_TABLE} ADD COLUMN attachments_json TEXT`);
    }
  } catch {
    // 旧库异常时保持静默：后续 SQL 会给出更具体错误。
  }
  commentTableReady.add(db);
}

interface SheetCommentRow {
  id: string;
  sheet_id: string;
  tab_id: string;
  ref: string;
  author: string;
  body: string;
  parent_id: string | null;
  resolved: number;
  attachments_json: string | null;
  created_at: string;
  updated_at: string;
}

const COMMENT_COLUMNS =
  "id, sheet_id, tab_id, ref, author, body, parent_id, resolved, attachments_json, created_at, updated_at";

/** 评论（单元格坐标由 ref 现场解析，0-based，区域取左上/右下角）。 */
export interface SheetComment {
  id: string;
  /** 工作簿 id（评论表命名空间）。 */
  sheetId: string;
  tabId: string;
  /** 所在工作表名（列表返回时填充，便于跨表展示）。 */
  tabName?: string;
  /** 归一化后的区域文本：A1 / A1:C3。 */
  ref: string;
  body: string;
  author: string;
  resolved: boolean;
  parentId?: string;
  /** Batch 13：评论图片附件（≤4 张，旧评论没有该字段）。 */
  attachments?: CommentAttachment[];
  createdAt: string;
  updatedAt: string;
  row: number;
  col: number;
  endRow: number;
  endCol: number;
}

/** 评论线程：根评论 + 直接回复（按时间升序；不支持多级回复）。 */
export interface SheetCommentThread extends SheetComment {
  replies: SheetComment[];
}

export interface CommentProtectionInfo {
  active: boolean;
  mode?: "structure" | "range";
}

export interface SheetCommentsPayload {
  tabId?: string;
  tabName?: string;
  /** 按 ref 过滤时回带归一化后的引用。 */
  ref?: string;
  comments: SheetCommentThread[];
  /** 该工作范围内评论条数（含回复，未按解决状态过滤）。 */
  total: number;
  threads: number;
  /** 未解决的根评论数（解决状态属于整个线程）。 */
  unresolved: number;
  replies: number;
  max: number;
  revision: number;
  /** 评论不写工作簿内容，但返回保护状态便于调用方了解当前表是否只读。 */
  protection?: CommentProtectionInfo;
}

export interface CommentMutationResult {
  comment: SheetComment;
  thread: SheetCommentThread;
  total: number;
  unresolved: number;
  revision: number;
}

export interface DeleteCommentResult {
  deleted: boolean;
  deletedReplies: number;
  /** 被删除的线程根 id（删除回复时是其父评论 id）。 */
  threadId?: string;
  total: number;
  unresolved: number;
  revision: number;
}

function commentCellRange(ref: string): CellRange {
  const parsed = parseSheetRange(ref, { allowWholeColumn: false, allowWholeRow: false });
  if (parsed.ok) return parsed.range;
  return { startRow: 0, endRow: 0, startCol: 0, endCol: 0 };
}

function toSheetComment(row: SheetCommentRow, tabName?: string): SheetComment {
  const range = commentCellRange(row.ref);
  const attachments = parseSheetCommentAttachments(row.attachments_json);
  return {
    id: row.id,
    sheetId: row.sheet_id,
    tabId: row.tab_id,
    ...(tabName ? { tabName } : {}),
    ref: row.ref,
    body: row.body,
    author: row.author,
    resolved: row.resolved === 1,
    ...(row.parent_id ? { parentId: row.parent_id } : {}),
    ...(attachments ? { attachments } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    row: range.startRow,
    col: range.startCol,
    endRow: range.endRow,
    endCol: range.endCol,
  };
}

function getCommentRow(db: OfficeDb, id: string, commentId: string): SheetCommentRow | undefined {
  return db.get<SheetCommentRow>(
    `SELECT ${COMMENT_COLUMNS} FROM ${COMMENT_TABLE} WHERE id = ? AND sheet_id = ?`,
    commentId,
    id,
  );
}

function commentTabNames(workbook: WorkbookContent): Map<string, string> {
  return new Map(workbook.sheets.map((sheet) => [sheet.id, sheet.name]));
}

/** 归一化评论锚点：只允许单格或矩形区域（不允许整行/整列），并校验在工作表范围内。 */
function normalizeCommentRef(
  workbook: WorkbookContent,
  sheet: SheetTab,
  raw: unknown,
): { ref: string; range: CellRange } {
  const text = cleanText(raw, MAX_COMMENT_REF);
  if (!text) badRequest("评论需要单元格或区域引用 ref（示例：A1、A1:C3）");
  const parsed = parseSheetRange(text, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    sheetNames: workbook.sheets.map((candidate) => candidate.name),
    defaultSheet: sheet.name,
    allowWholeColumn: false,
    allowWholeRow: false,
    maxRows: sheet.rowCount,
    maxCols: sheet.colCount,
  });
  if (!parsed.ok) throw new SheetsError(400, "invalid_range", `评论区域无效：${parsed.error}`);
  if (parsed.range.sheet && parsed.range.sheet.toLowerCase() !== sheet.name.toLowerCase()) {
    throw new SheetsError(400, "invalid_range", `评论区域必须位于工作表「${sheet.name}」内`);
  }
  return { ref: formatRange(parsed.range), range: parsed.range };
}

/** 清洗评论正文：去 NUL 与控制字符（保留换行/制表），首尾空白裁剪；超长由调用方报错。 */
function cleanCommentBody(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\u0000/g, "")
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
}

// ------------------------------ 评论图片附件（Batch 13）
//
// 入参元素既可以是 `{url, mime, size, name}`，也可以是纯 URL 字符串（Agent 工具）；
// URL 只接受 `/api/office/files/<name>.<ext>` 本地上传地址或图片 data URL。有 store 时
// 按磁盘真实文件读取 MIME/大小（并在 data URL 时先落盘），无 store（单测直接调服务层）
// 时退化为按声明字段校验。单条评论 ≤4 张、单张 ≤5MB、仅 png/jpeg/webp/gif。

type AttachmentStore = Pick<Store, "defaultFilesDir">;

function attachmentFail(index: number, error: string): never {
  throw new SheetsError(400, "bad_comment_attachment", `第 ${index + 1} 个图片附件${error}`);
}

function attachmentSizeLabel(): string {
  return `${Math.round(MAX_COMMENT_ATTACHMENT_SIZE / 1024 / 1024)}MB`;
}

export function normalizeSheetCommentAttachments(
  store: AttachmentStore | undefined,
  raw: unknown,
): CommentAttachment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new SheetsError(400, "bad_comment_attachment", "attachments 必须是图片附件数组");
  }
  if (raw.length > MAX_COMMENT_ATTACHMENTS) {
    throw new SheetsError(
      400,
      "bad_comment_attachment",
      `单条评论最多 ${MAX_COMMENT_ATTACHMENTS} 个图片附件（当前 ${raw.length} 个）`,
    );
  }
  const attachments: CommentAttachment[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const record = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : undefined;
    const urlInput = typeof item === "string" ? item : record?.url;
    const dataInfo = parseCommentAttachmentDataUrl(urlInput);
    if (dataInfo) {
      if (!store) {
        attachmentFail(index, "是 data URL，但当前调用没有文件存储，无法落盘；请先上传图片再传本地 URL");
      }
      if (dataInfo.size > MAX_COMMENT_ATTACHMENT_SIZE) attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const saved = saveImageUpload(store, { dataUrl: dataInfo.dataUrl, name: record?.name });
      if (!saved.ok) attachmentFail(index, `保存失败：${saved.error}`);
      if (saved.size > MAX_COMMENT_ATTACHMENT_SIZE) attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const normalized = sanitizeCommentAttachment({ url: saved.url, mime: saved.mime, size: saved.size, name: record?.name });
      if (!normalized) attachmentFail(index, "规范化失败（只支持 png / jpeg / webp / gif）");
      attachments.push(normalized);
      continue;
    }
    const url = sanitizeCommentAttachmentUrl(urlInput);
    if (!url) {
      attachmentFail(index, "的 url 必须是 /api/office/files/… 本地图片地址或图片 data URL");
    }
    if (store) {
      const name = uploadNameFromUrl(url);
      if (!name) attachmentFail(index, "的 url 不是本应用上传地址");
      const read = readImageUpload(store, name);
      if (!read.ok) attachmentFail(index, `读取失败：${read.error}`);
      if (!(COMMENT_ATTACHMENT_MIMES as readonly string[]).includes(read.mime)) {
        attachmentFail(index, `类型 ${read.mime} 不受支持（仅 png / jpeg / webp / gif）`);
      }
      if (read.size > MAX_COMMENT_ATTACHMENT_SIZE) attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
      const normalized = sanitizeCommentAttachment({
        url,
        mime: read.mime,
        size: read.size,
        name: record?.name ?? cleanCommentAttachmentName(read.name),
      });
      if (!normalized) attachmentFail(index, "规范化失败（MIME 与扩展名不一致或大小非法）");
      attachments.push(normalized);
      continue;
    }
    const declaredMime = typeof record?.mime === "string" ? record.mime : commentAttachmentMimeFromUrl(url);
    const declaredSize = Number(record?.size);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_COMMENT_ATTACHMENT_SIZE) {
      attachmentFail(index, `超过 ${attachmentSizeLabel()} 上限`);
    }
    const normalized = sanitizeCommentAttachment({
      url,
      mime: declaredMime,
      size: record?.size,
      name: record?.name,
    });
    if (!normalized) {
      attachmentFail(
        index,
        `格式无效：需要 png/jpeg/webp/gif 的 MIME 与 1–${attachmentSizeLabel()} 的 size（url 用本地上传地址）`,
      );
    }
    attachments.push(normalized);
  }
  return attachments;
}

function commentProtectionInfo(sheet: SheetTab): CommentProtectionInfo {
  const protection = activeProtection(sheet);
  return protection ? { active: true, mode: protection.mode } : { active: false };
}

function commentCounts(db: OfficeDb, id: string): { total: number; unresolved: number } {
  return {
    total: db.count(COMMENT_TABLE, "sheet_id = ?", id),
    unresolved: db.count(COMMENT_TABLE, "sheet_id = ? AND parent_id IS NULL AND resolved = 0", id),
  };
}

/** 每张工作表最多 200 条评论（含回复）；跨工作表共享工作簿不受影响。 */
function commentLimitCheck(db: OfficeDb, id: string, tabId: string): void {
  if (db.count(COMMENT_TABLE, "sheet_id = ? AND tab_id = ?", id, tabId) >= MAX_COMMENTS_PER_SHEET) {
    throw new SheetsError(
      400,
      "too_many_comments",
      `每张工作表最多 ${MAX_COMMENTS_PER_SHEET} 条评论（含回复）；请先删除不再需要的评论线程。`,
    );
  }
}

function loadCommentThread(
  db: OfficeDb,
  id: string,
  rootId: string,
  tabNames?: Map<string, string>,
): SheetCommentThread | undefined {
  const root = getCommentRow(db, id, rootId);
  if (!root) return undefined;
  if (root.parent_id) return undefined;
  const replies = db.all<SheetCommentRow>(
    `SELECT ${COMMENT_COLUMNS} FROM ${COMMENT_TABLE} WHERE sheet_id = ? AND parent_id = ? ORDER BY created_at ASC, id ASC`,
    id,
    rootId,
  );
  const name = tabNames?.get(root.tab_id);
  return {
    ...toSheetComment(root, name),
    replies: replies.map((reply) => toSheetComment(reply, name)),
  };
}

/** 按 ref 坐标（行、列）再按创建时间排序：跨表时按工作表顺序。 */
function sortCommentThreads(
  threads: SheetCommentThread[],
  sheetOrder: Map<string, number>,
): SheetCommentThread[] {
  return threads.sort((a, b) => {
    const tabDiff = (sheetOrder.get(a.tabId) ?? 0) - (sheetOrder.get(b.tabId) ?? 0);
    if (tabDiff !== 0) return tabDiff;
    if (a.row !== b.row) return a.row - b.row;
    if (a.col !== b.col) return a.col - b.col;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  });
}

/**
 * 评论线程列表。`tab` 为空时返回整个工作簿（跨表按工作表顺序、表内按行列/时间排序）；
 * `ref` 过滤需要同时指定 `tab`；`resolved=false` 只返回未解决线程（解决状态属于根评论）。
 */
export function listSheetComments(
  db: OfficeDb,
  id: string,
  options: { tabRef?: string; ref?: unknown; resolved?: boolean } = {},
): SheetCommentsPayload {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  ensureCommentTable(db);
  const tabRef = cleanText(options.tabRef, 80);
  const tab = tabRef ? requireSheet(workbook, tabRef) : undefined;
  let filterRef: string | undefined;
  if (options.ref !== undefined && cleanText(options.ref, MAX_COMMENT_REF)) {
    if (!tab) badRequest("按区域筛选评论需要同时指定 tab（工作表 id 或名称）");
    filterRef = normalizeCommentRef(workbook, tab, options.ref).ref;
  }
  const tabNames = commentTabNames(workbook);
  const sheetOrder = new Map(workbook.sheets.map((sheet, index) => [sheet.id, index]));
  const rows = db.all<SheetCommentRow>(
    `SELECT ${COMMENT_COLUMNS} FROM ${COMMENT_TABLE} WHERE sheet_id = ? ORDER BY created_at ASC, id ASC`,
    id,
  );
  const scoped = rows.filter(
    (entry) => (!tab || entry.tab_id === tab.id) && (!filterRef || entry.ref === filterRef),
  );
  const repliesByParent = new Map<string, SheetComment[]>();
  for (const entry of scoped) {
    if (!entry.parent_id) continue;
    const list = repliesByParent.get(entry.parent_id) ?? [];
    list.push(toSheetComment(entry, tabNames.get(entry.tab_id)));
    repliesByParent.set(entry.parent_id, list);
  }
  const threads: SheetCommentThread[] = [];
  for (const entry of scoped) {
    if (entry.parent_id) continue;
    const thread: SheetCommentThread = {
      ...toSheetComment(entry, tabNames.get(entry.tab_id)),
      replies: repliesByParent.get(entry.id) ?? [],
    };
    if (options.resolved !== undefined && thread.resolved !== options.resolved) continue;
    threads.push(thread);
  }
  sortCommentThreads(threads, sheetOrder);
  const replyTotal = threads.reduce((sum, thread) => sum + thread.replies.length, 0);
  return {
    ...(tab ? { tabId: tab.id, tabName: tab.name } : {}),
    ...(filterRef ? { ref: filterRef } : {}),
    comments: threads,
    total: scoped.length,
    threads: threads.length,
    unresolved: threads.filter((thread) => !thread.resolved).length,
    replies: replyTotal,
    max: MAX_COMMENTS_PER_SHEET,
    revision: readRevision(row),
    ...(tab ? { protection: commentProtectionInfo(tab) } : {}),
  };
}

export interface AddSheetCommentInput {
  sheetId?: unknown;
  ref?: unknown;
  body?: unknown;
  parentId?: unknown;
  author?: unknown;
  /** Batch 13：图片附件数组（{url,mime,size,name} 或本地上传 URL / data URL 字符串）。 */
  attachments?: unknown;
}

/**
 * 新建评论或回复。根评论需要 sheetId + ref；回复只用 parentId（继承父评论的工作表与
 * 区域，若同时传 ref 必须与父评论一致）。评论写操作不递增 revision，但仍校验
 * expectedRevision 与工作簿/工作表存在。`store` 用于校验/落盘评论图片附件
 * （HTTP/Agent 工具都传；直接调用服务层的单测可省略）。
 */
export function addSheetComment(
  db: OfficeDb,
  id: string,
  input: AddSheetCommentInput,
  expected?: number,
  store?: AttachmentStore,
): CommentMutationResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  ensureCommentTable(db);
  const parentId = cleanText(input.parentId, 80);
  const body = cleanCommentBody(input.body);
  if (!body) throw new SheetsError(400, "bad_comment", "评论内容不能为空");
  if ([...body].length > MAX_COMMENT_BODY) {
    throw new SheetsError(
      400,
      "bad_comment",
      `评论内容最多 ${MAX_COMMENT_BODY} 字（当前 ${[...body].length} 字）`,
    );
  }
  const attachments = normalizeSheetCommentAttachments(store, input.attachments);
  let tab: SheetTab;
  let ref: string;
  if (parentId) {
    const parent = getCommentRow(db, id, parentId);
    if (!parent) throw new SheetsError(404, "comment_not_found", "父评论不存在");
    if (parent.parent_id) {
      throw new SheetsError(400, "bad_comment", "只支持回复根评论，不支持多级回复");
    }
    const parentTab = workbook.sheets.find((sheet) => sheet.id === parent.tab_id);
    if (!parentTab) throw new SheetsError(404, "invalid_sheet", "父评论所在工作表已不存在");
    tab = parentTab;
    ref = parent.ref;
    if (cleanText(input.ref, MAX_COMMENT_REF)) {
      const candidate = normalizeCommentRef(workbook, tab, input.ref);
      if (candidate.ref !== ref) {
        throw new SheetsError(400, "bad_comment", `回复的单元格必须与父评论一致（${ref}）`);
      }
    }
  } else {
    const sheetRef = cleanText(input.sheetId, 80);
    if (!sheetRef) badRequest("缺少工作表 sheetId");
    tab = requireSheet(workbook, sheetRef);
    ref = normalizeCommentRef(workbook, tab, input.ref).ref;
  }
  commentLimitCheck(db, id, tab.id);
  const author = cleanText(input.author, MAX_COMMENT_AUTHOR) || "我";
  const now = nowIso();
  const commentId = uid("scmt");
  db.transaction(() => {
    assertExpectedRevision(db, SHEET_TABLE, id, expected);
    db.run(
      `INSERT INTO ${COMMENT_TABLE} (id, sheet_id, tab_id, ref, author, body, parent_id, resolved, attachments_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      commentId,
      id,
      tab.id,
      ref,
      author,
      body,
      parentId || null,
      attachments.length ? JSON.stringify(attachments) : null,
      now,
      now,
    );
  });
  const created = getCommentRow(db, id, commentId)!;
  const rootId = created.parent_id ?? created.id;
  const thread = loadCommentThread(db, id, rootId, commentTabNames(workbook))!;
  const counts = commentCounts(db, id);
  return {
    comment: toSheetComment(created, tab.name),
    thread,
    total: counts.total,
    unresolved: counts.unresolved,
    revision: readRevision(row),
  };
}

/** 更新线程解决状态：只允许根评论；回复请解决其根评论。 */
export function updateSheetComment(
  db: OfficeDb,
  id: string,
  commentId: string,
  input: { resolved?: unknown },
  expected?: number,
): CommentMutationResult {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  ensureCommentTable(db);
  const existing = getCommentRow(db, id, commentId);
  if (!existing) throw new SheetsError(404, "comment_not_found", "评论不存在");
  if (existing.parent_id) {
    throw new SheetsError(400, "bad_comment", "回复不支持单独标记解决，请解决根评论");
  }
  if (typeof input.resolved !== "boolean") {
    throw new SheetsError(400, "bad_comment", "resolved 必须是布尔值（true 解决 / false 重新打开）");
  }
  const now = nowIso();
  db.transaction(() => {
    assertExpectedRevision(db, SHEET_TABLE, id, expected);
    db.run(
      `UPDATE ${COMMENT_TABLE} SET resolved = ?, updated_at = ? WHERE id = ? AND sheet_id = ?`,
      input.resolved ? 1 : 0,
      now,
      commentId,
      id,
    );
  });
  const updated = getCommentRow(db, id, commentId)!;
  const tabName = workbook.sheets.find((sheet) => sheet.id === updated.tab_id)?.name;
  const thread = loadCommentThread(db, id, commentId, commentTabNames(workbook))!;
  const counts = commentCounts(db, id);
  return {
    comment: toSheetComment(updated, tabName),
    thread,
    total: counts.total,
    unresolved: counts.unresolved,
    revision: readRevision(row),
  };
}

/** 删除评论：根评论级联删除回复；回复只删除自己。 */
export function deleteSheetComment(
  db: OfficeDb,
  id: string,
  commentId: string,
  expected?: number,
): DeleteCommentResult {
  const row = requireRow(db, id);
  ensureCommentTable(db);
  const existing = getCommentRow(db, id, commentId);
  if (!existing) throw new SheetsError(404, "comment_not_found", "评论不存在");
  let deletedReplies = 0;
  db.transaction(() => {
    assertExpectedRevision(db, SHEET_TABLE, id, expected);
    if (!existing.parent_id) {
      deletedReplies = db.count(COMMENT_TABLE, "sheet_id = ? AND parent_id = ?", id, commentId);
      db.run(`DELETE FROM ${COMMENT_TABLE} WHERE sheet_id = ? AND parent_id = ?`, id, commentId);
    }
    db.run(`DELETE FROM ${COMMENT_TABLE} WHERE id = ? AND sheet_id = ?`, commentId, id);
  });
  const counts = commentCounts(db, id);
  return {
    deleted: true,
    deletedReplies,
    threadId: existing.parent_id ?? commentId,
    total: counts.total,
    unresolved: counts.unresolved,
    revision: readRevision(row),
  };
}

/**
 * 级联清理评论：tabId 为空时清理整本工作簿，否则只清理指定工作表。
 * 供删除工作表 / 彻底删除工作簿复用；评论表尚未创建时返回 0（无需建表）。
 */
function cascadeDeleteComments(db: OfficeDb, id: string, tabId?: string): number {
  ensureCommentTable(db);
  const where = tabId ? "sheet_id = ? AND tab_id = ?" : "sheet_id = ?";
  const params = tabId ? [id, tabId] : [id];
  const count = db.count(COMMENT_TABLE, where, ...params);
  if (count) db.run(`DELETE FROM ${COMMENT_TABLE} WHERE ${where}`, ...params);
  return count;
}

export interface ValidationCheck {
  ok: boolean;
  message?: string;
  validation?: DataValidation;
}

function compareValidationNumbers(
  actual: number,
  operator: ComparisonOperator | undefined,
  value1: number,
  value2: number | undefined,
): boolean {
  switch (operator) {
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

const OPERATOR_LABELS: Record<ConditionalOperator, string> = {
  notEqual: "不等于",
  lessThanOrEqual: "小于等于",
  greaterThanOrEqual: "大于等于",
  greaterThan: "大于",
  lessThan: "小于",
  equal: "等于",
  between: "介于",
  notBetween: "不介于",
};

function operatorRangeText(validation: DataValidation): string {
  const label = OPERATOR_LABELS[validation.operator ?? "equal"];
  if (validation.operator === "between" || validation.operator === "notBetween") {
    return `${label} ${validation.value1} 和 ${validation.value2}`;
  }
  return `${label} ${validation.value1}`;
}

/** 判断一个（已解析的）单元格输入是否满足数据验证；空白始终允许（与 Excel 一致）。 */
export function checkValidationValue(validation: DataValidation, value: CellInput | undefined): ValidationCheck {
  const blank = value === undefined || value === null || value === "";
  if (blank) return { ok: true, validation };
  const fail = (fallback: string): ValidationCheck => ({ ok: false, message: validation.message || fallback, validation });
  if (validation.type === "list") {
    const options = validation.values ?? [];
    const text = typeof value === "string" ? value.trim() : String(value);
    if (options.includes(text)) return { ok: true, validation };
    return fail(`输入值必须是列表中的选项：${options.slice(0, 12).join("、")}`);
  }
  if (validation.type === "number") {
    const numeric =
      typeof value === "number" ? value : Number(String(value).replace(/[,，\s]/g, "").replace(/[¥￥]/g, ""));
    if (!Number.isFinite(numeric)) return fail(`请输入数字（要求${operatorRangeText(validation)}）`);
    const ok = compareValidationNumbers(numeric, validation.operator, validation.value1 ?? 0, validation.value2);
    return ok ? { ok: true, validation } : fail(`数值必须${operatorRangeText(validation)}`);
  }
  const length = [...String(value)].length;
  const ok = compareValidationNumbers(length, validation.operator, validation.value1 ?? 0, validation.value2);
  return ok ? { ok: true, validation } : fail(`文本长度必须${operatorRangeText(validation)}`);
}

/** 找到覆盖该单元格的数据验证（多条重叠时按定义顺序取第一条）。 */
export function findValidationForCell(sheet: SheetTab, row: number, col: number): DataValidation | undefined {
  for (const validation of sheet.validations ?? []) {
    const parsed = parseSheetRange(validation.range, { allowWholeColumn: true, allowWholeRow: true });
    if (!parsed.ok) continue;
    const range = parsed.range;
    if (row >= range.startRow && row <= range.endRow && col >= range.startCol && col <= range.endCol) return validation;
  }
  return undefined;
}

/** 按单元格地址校验输入（供工具/测试复用；读取工作簿后可直接调用）。 */
export function checkCellValidation(sheet: SheetTab, ref: string, value: CellInput | undefined): ValidationCheck {
  const parsed = parseCellRef(ref);
  if (!parsed) return { ok: true };
  const validation = findValidationForCell(sheet, parsed.row, parsed.col);
  if (!validation) return { ok: true };
  return checkValidationValue(validation, value);
}

/** 数据验证的可读摘要（工具/文档复用）。 */
export function validationSummary(validation: DataValidation): string {
  if (validation.type === "list") return `列表(${(validation.values ?? []).join("/")})`;
  if (validation.type === "number") return `数值${operatorRangeText(validation)}`;
  return `文本长度${operatorRangeText(validation)}`;
}

/** 条件格式规则的可读摘要（工具用）。 */
export function conditionalRuleSummary(rule: ConditionalFormatRule): string {
  if (rule.type === "textContains") return `包含「${rule.text ?? ""}」`;
  if (rule.type === "duplicate") return "重复值";
  if (rule.type === "dataBar") {
    const extras = [
      rule.direction === "rtl" ? "从右向左" : "",
      rule.barStyle === "solid" ? "实心" : "",
      rule.border === true ? "带边框" : "",
    ].filter(Boolean);
    return `数据条${rule.min || rule.max ? `（${thresholdText(rule.min)}~${thresholdText(rule.max)}）` : ""}${
      extras.length ? `（${extras.join("/")}）` : ""
    }`;
  }
  if (rule.type === "colorScale") {
    return `色阶 ${(rule.colors ?? []).join(" → ")}`;
  }
  if (rule.type === "iconSet") {
    const label: Record<string, string> = {
      arrows3: "3 箭头",
      traffic3: "3 交通灯",
      arrows4: "4 箭头",
      arrows5: "5 箭头",
      ratings5: "5 星",
      flags3: "3 旗标",
      traffic4: "4 交通灯",
    };
    return `图标集 ${label[rule.iconSet ?? "arrows3"]}（${rule.thresholdType === "number" ? "数值" : "百分比"} ${(rule.thresholds ?? []).join("/")}）`;
  }
  if (rule.type === "rank") {
    return `${rule.rankDirection === "bottom" ? "后" : "前"} ${rule.rank ?? 0}${rule.percent === true ? "%" : " 项"}`;
  }
  if (rule.type === "custom") return `公式 ${rule.formula ?? ""}`;
  const label = OPERATOR_LABELS[rule.operator ?? "equal"];
  if (rule.operator === "between" || rule.operator === "notBetween") {
    return `${label} ${rule.value1} 和 ${rule.value2}`;
  }
  return `${label} ${rule.value1}`;
}

function thresholdText(threshold: { type: string; value?: number } | undefined): string {
  if (!threshold) return "自动";
  if (threshold.type === "auto") return "自动";
  if (threshold.type === "min") return "最小";
  if (threshold.type === "max") return "最大";
  if (threshold.type === "percent") return `${threshold.value}%`;
  if (threshold.type === "percentile") return `${threshold.value} 百分位`;
  return String(threshold.value ?? 0);
}

// --------------------------------------------------------------- sparklines

export interface SparklinePayload {
  sheetId: string;
  sheetName: string;
  sparklines: SparklineDef[];
  /** 当前生效的筛选视图（未应用视图时为空）。 */
  activeFilterViewId?: string;
}

export function listSparklines(db: OfficeDb, id: string, sheetRef: string): SparklinePayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  return { sheetId: sheet.id, sheetName: sheet.name, sparklines: sheet.sparklines ?? [] };
}

/** 新建/更新迷你图：同一宿主单元格（或同一 id）视为更新。 */
export function setSparkline(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): SparklinePayload & { sparkline: SparklineDef; updated: boolean; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const sparklines = [...(sheet.sparklines ?? [])];
  const sparkline = normalizeSparkline(input, sheet);
  if (!sparkline) {
    badRequest("迷你图无效：需要 ref（宿主单元格）、sourceRange（本表单行/单列，2-200 个点）与合法类型");
  }
  const requestedId = cleanText(input.id, 80);
  const index = sparklines.findIndex(
    (candidate) => candidate.id === (requestedId || sparkline.id) || candidate.ref === sparkline.ref,
  );
  let updated = false;
  if (index >= 0) {
    sparkline.id = sparklines[index].id;
    sparklines[index] = sparkline;
    updated = true;
  } else {
    if (sparklines.length >= MAX_SPARKLINES_PER_SHEET) {
      badRequest(`迷你图数量超过上限 ${MAX_SPARKLINES_PER_SHEET}`);
    }
    sparklines.push(sparkline);
  }
  if (sparklines.length) sheet.sparklines = sparklines;
  else delete sheet.sparklines;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, sparklines, sparkline, updated, revision };
}

export function deleteSparkline(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  sparklineRef: string,
  expected?: number,
): SparklinePayload & { removed: SparklineDef; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const sparklines = sheet.sparklines ?? [];
  const key = sparklineRef.trim().toUpperCase();
  const removed = sparklines.find(
    (candidate) => candidate.id === sparklineRef || candidate.ref.toUpperCase() === key,
  );
  if (!removed) throw new SheetsError(404, "not_found", `迷你图不存在：${sparklineRef}`);
  const remaining = sparklines.filter((candidate) => candidate.id !== removed.id);
  if (remaining.length) sheet.sparklines = remaining;
  else delete sheet.sparklines;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { sheetId: sheet.id, sheetName: sheet.name, sparklines: remaining, removed, revision };
}

// ------------------------------------------------------------- filter views

export interface FilterViewPayload {
  sheetId: string;
  sheetName: string;
  filterViews: FilterView[];
  activeFilterViewId?: string;
  /** 当前生效的筛选（应用视图时为视图过滤；退出视图后回落到 sheet.filter）。 */
  activeFilter?: SheetFilter;
}

function filterViewPayload(sheet: SheetTab): FilterViewPayload {
  const filterViews = sheet.filterViews ?? [];
  const activeFilter = activeSheetFilter(sheet);
  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    filterViews,
    ...(sheet.activeFilterViewId ? { activeFilterViewId: sheet.activeFilterViewId } : {}),
    ...(activeFilter ? { activeFilter } : {}),
  };
}

export function listFilterViews(db: OfficeDb, id: string, sheetRef: string): FilterViewPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  return filterViewPayload(requireSheet(workbook, sheetRef));
}

export function createFilterView(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  input: Record<string, unknown>,
  expected?: number,
): FilterViewPayload & { filterView: FilterView; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const views = [...(sheet.filterViews ?? [])];
  if (views.length >= MAX_FILTER_VIEWS) badRequest(`筛选视图数量超过上限 ${MAX_FILTER_VIEWS}`);
  const view = normalizeFilterView({ ...input, id: undefined }, sheet);
  if (!view) badRequest("筛选视图无效：需要名称与筛选条件（range + column，或 conditions 多列条件数组）");
  const name = cleanText(input.name, 60);
  if (!name) badRequest("筛选视图需要名称");
  if (views.some((candidate) => candidate.name.toLowerCase() === name.toLowerCase())) {
    throw new SheetsError(409, "duplicate_filter_view", `筛选视图名称已存在：${name}`);
  }
  view.name = name;
  views.push(view);
  sheet.filterViews = views;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...filterViewPayload(sheet), filterView: view, revision };
}

export function updateFilterView(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  viewId: string,
  patch: Record<string, unknown>,
  expected?: number,
): FilterViewPayload & { filterView: FilterView; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const views = [...(sheet.filterViews ?? [])];
  const index = views.findIndex((candidate) => candidate.id === viewId);
  if (index < 0) throw new SheetsError(404, "not_found", `筛选视图不存在：${viewId}`);
  const existing = views[index];
  const next = normalizeFilterView(
    {
      id: existing.id,
      name: patch.name !== undefined ? patch.name : existing.name,
      filter: patch.filter !== undefined ? patch.filter : existing.filter,
    },
    sheet,
  );
  if (!next) badRequest("筛选视图无效：请检查名称与筛选条件");
  const name = cleanText(next.name, 60);
  if (!name) badRequest("筛选视图名称不能为空");
  if (views.some((candidate) => candidate.id !== existing.id && candidate.name.toLowerCase() === name.toLowerCase())) {
    throw new SheetsError(409, "duplicate_filter_view", `筛选视图名称已存在：${name}`);
  }
  next.name = name;
  views[index] = next;
  sheet.filterViews = views;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...filterViewPayload(sheet), filterView: next, revision };
}

export function deleteFilterView(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  viewId: string,
  expected?: number,
): FilterViewPayload & { filterView: FilterView; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const views = sheet.filterViews ?? [];
  const removed = views.find((candidate) => candidate.id === viewId);
  if (!removed) throw new SheetsError(404, "not_found", `筛选视图不存在：${viewId}`);
  const remaining = views.filter((candidate) => candidate.id !== viewId);
  if (remaining.length) sheet.filterViews = remaining;
  else delete sheet.filterViews;
  if (sheet.activeFilterViewId === viewId) delete sheet.activeFilterViewId;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...filterViewPayload(sheet), filterView: removed, revision };
}

/** 应用筛选视图：只记录 activeFilterViewId（视图级筛选），不改动 sheet.filter。 */
export function applyFilterView(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  viewId: string,
  expected?: number,
): FilterViewPayload & { filterView: FilterView; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const view = (sheet.filterViews ?? []).find((candidate) => candidate.id === viewId);
  if (!view) throw new SheetsError(404, "not_found", `筛选视图不存在：${viewId}`);
  sheet.activeFilterViewId = view.id;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...filterViewPayload(sheet), filterView: view, revision };
}

/** 退出筛选视图：清除 activeFilterViewId，回到 sheet.filter 的持久化筛选。 */
export function clearFilterView(
  db: OfficeDb,
  id: string,
  sheetRef: string,
  expected?: number,
): FilterViewPayload & { cleared: boolean; revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheet = requireSheet(workbook, sheetRef);
  const cleared = Boolean(sheet.activeFilterViewId);
  delete sheet.activeFilterViewId;
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...filterViewPayload(sheet), cleared, revision };
}

// ------------------------------------------------------------ pivot tables

export interface PivotTableLocation {
  /** 透视表所属（宿主）工作表。 */
  sheetId: string;
  sheetName: string;
  pivotTable: PivotTableDef;
}

export interface PivotTableListPayload {
  pivotTables: PivotTableLocation[];
  total: number;
}

export interface PivotPreviewPayload extends PivotTableLocation {
  /** 计算矩阵（行/列/值 + 合计），供 UI 渲染与工具摘要。 */
  matrix: PivotMatrix;
  /** Batch 13：本次计算的服务器时间（ISO），面板「最后刷新」显示用；不落库。 */
  refreshedAt: string;
  /** Batch 13：字段高级设置（排序 / 值筛选 / Top N），没有配置时为空对象。 */
  fieldOptions: Record<string, PivotFieldOption>;
  /** 当前工作簿 revision（刷新是只读操作，不递增）。 */
  revision: number;
}

export interface PivotDeletePayload {
  sheetId: string;
  sheetName: string;
  pivotTable: PivotTableDef;
  remaining: number;
}

export interface PivotExportFile {
  filename: string;
  mime: string;
  buffer: Buffer;
  matrix: PivotMatrix;
}

/** PivotError → SheetsError：not_found 映射 404，其余按 400 中文错误。 */
function throwPivotError(error: unknown): never {
  if (isPivotError(error)) {
    throw new SheetsError(error.code === "not_found" ? 404 : 400, error.code, error.message);
  }
  throw error;
}

function locatePivotTable(
  workbook: WorkbookContent,
  pivotId: string,
): { sheet: SheetTab; pivot: PivotTableDef; index: number } {
  for (const sheet of workbook.sheets) {
    const index = (sheet.pivotTables ?? []).findIndex((pivot) => pivot.id === pivotId);
    if (index >= 0) return { sheet, pivot: sheet.pivotTables![index], index };
  }
  throw new SheetsError(404, "not_found", "数据透视表不存在");
}

function pivotLocation(sheet: SheetTab, pivotTable: PivotTableDef): PivotTableLocation {
  return { sheetId: sheet.id, sheetName: sheet.name, pivotTable };
}

/** 从创建/更新参数里提取数据源（支持 source 对象或 sourceSheetId+sourceRange 平铺）。 */
function pivotSourceInput(input: Record<string, unknown>): { sheetId: string; range: string } | undefined {
  if (input.source && typeof input.source === "object" && !Array.isArray(input.source)) {
    const source = input.source as Record<string, unknown>;
    return {
      sheetId: cleanText(source.sheetId, 80),
      range: cleanText(source.range, 200),
    };
  }
  const range = cleanText(input.sourceRange, 200);
  if (!range) return undefined;
  return { sheetId: cleanText(input.sourceSheetId, 80), range };
}

/** 同一工作表内透视表名称去重（更新时排除自身）。 */
function uniquePivotName(base: string, sheet: SheetTab, excludeId?: string): string {
  const used = new Set(
    (sheet.pivotTables ?? [])
      .filter((pivot) => pivot.id !== excludeId)
      .map((pivot) => pivot.name.toLowerCase()),
  );
  let name = base || "透视表";
  for (let suffix = 2; used.has(name.toLowerCase()) && suffix < 999; suffix += 1) {
    const tail = ` (${suffix})`;
    name = `${base.slice(0, Math.max(1, 60 - tail.length))}${tail}`;
  }
  return name;
}

export function listPivotTables(db: OfficeDb, id: string, sheetRef?: string): PivotTableListPayload {
  const workbook = loadWorkbook(requireRow(db, id));
  const sheets = sheetRef ? [requireSheet(workbook, sheetRef)] : workbook.sheets;
  const pivotTables = sheets.flatMap((sheet) =>
    (sheet.pivotTables ?? []).map((pivot) => pivotLocation(sheet, pivot)),
  );
  return { pivotTables, total: pivotTables.length };
}

export function createPivotTable(
  db: OfficeDb,
  id: string,
  input: Record<string, unknown>,
  expected?: number,
): PivotTableLocation & { revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const hostSheet = requireSheet(workbook, cleanText(input.sheetId, 80) || workbook.sheets[0].id);
  const existing = hostSheet.pivotTables ?? [];
  if (existing.length >= MAX_PIVOT_TABLES_PER_SHEET) {
    badRequest(`单个工作表最多 ${MAX_PIVOT_TABLES_PER_SHEET} 个数据透视表`);
  }
  const source = pivotSourceInput(input);
  if (!source || !source.range) {
    badRequest("数据透视表需要数据源区域 source.range（首行是表头，如 数据!A1:D100）");
  }
  if (!Array.isArray(input.rows) || !input.rows.length) {
    badRequest("数据透视表至少需要 1 个行字段（表头名，最多 3 个）");
  }
  if (!Array.isArray(input.values) || !input.values.length) {
    badRequest("数据透视表至少需要 1 个值字段与聚合方式（sum/count/average/min/max，最多 6 个）");
  }
  if (source.sheetId && !source.range.includes("!") && !findSheet(workbook, source.sheetId)) {
    badRequest(`数据源工作表不存在：${source.sheetId}`);
  }
  const pivotTable = normalizePivotTable(
    {
      name: input.name,
      source,
      rows: input.rows,
      columns: input.columns,
      values: input.values,
      filters: input.filters,
      calculated: input.calculated,
      fieldOptions: input.fieldOptions,
      expanded: input.expanded,
    },
    hostSheet,
    workbook,
  );
  if (!pivotTable) {
    badRequest(
      "数据透视表定义无效：请检查数据源区域（首行必须是表头）、行列/值字段（必须是表头名）与聚合方式",
    );
  }
  // 先算一次，确保新建的定义真的可用（字段不存在 / 缺少表头在这里就返回中文错误）。
  try {
    computePivotForWorkbook(workbook, pivotTable);
  } catch (error) {
    throwPivotError(error);
  }
  if (existing.some((pivot) => pivot.id === pivotTable.id)) pivotTable.id = uid("pvt");
  pivotTable.name = uniquePivotName(pivotTable.name, hostSheet, pivotTable.id);
  hostSheet.pivotTables = [...existing, pivotTable];
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...pivotLocation(hostSheet, pivotTable), revision };
}

export function updatePivotTable(
  db: OfficeDb,
  id: string,
  pivotId: string,
  input: Record<string, unknown>,
  expected?: number,
): PivotTableLocation & { revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const found = locatePivotTable(workbook, pivotId);
  let hostSheet = found.sheet;
  const requestedSheet = cleanText(input.sheetId, 80);
  if (requestedSheet) {
    const next = requireSheet(workbook, requestedSheet);
    if (next.id !== hostSheet.id) {
      if ((next.pivotTables ?? []).length >= MAX_PIVOT_TABLES_PER_SHEET) {
        badRequest(`单个工作表最多 ${MAX_PIVOT_TABLES_PER_SHEET} 个数据透视表`);
      }
      hostSheet = next;
    }
  }
  const source = pivotSourceInput(input);
  const mergedSource = source
    ? {
        ...found.pivot.source,
        ...(source.sheetId ? { sheetId: source.sheetId } : {}),
        ...(source.range ? { range: source.range } : {}),
      }
    : found.pivot.source;
  const pivotTable = normalizePivotTable(
    {
      id: pivotId,
      name: input.name !== undefined ? input.name : found.pivot.name,
      source: mergedSource,
      rows: input.rows !== undefined ? input.rows : found.pivot.rows,
      columns: input.columns !== undefined ? input.columns : found.pivot.columns,
      values: input.values !== undefined ? input.values : found.pivot.values,
      filters: input.filters !== undefined ? input.filters : found.pivot.filters,
      calculated: input.calculated !== undefined ? input.calculated : found.pivot.calculated,
      fieldOptions: input.fieldOptions !== undefined ? input.fieldOptions : found.pivot.fieldOptions,
      // Batch 14：expanded 传 null 清除（回到缺省全部展开）；传数组整体替换。
      expanded: input.expanded !== undefined ? input.expanded : found.pivot.expanded,
    },
    hostSheet,
    workbook,
  );
  if (!pivotTable) {
    badRequest(
      "数据透视表定义无效：请检查数据源区域（首行必须是表头）、行列/值字段（必须是表头名）与聚合方式",
    );
  }
  try {
    computePivotForWorkbook(workbook, pivotTable);
  } catch (error) {
    throwPivotError(error);
  }
  pivotTable.name = uniquePivotName(pivotTable.name, hostSheet, pivotId);
  const remaining = (found.sheet.pivotTables ?? []).filter((pivot) => pivot.id !== pivotId);
  if (found.sheet !== hostSheet) {
    if (remaining.length) found.sheet.pivotTables = remaining;
    else delete found.sheet.pivotTables;
    hostSheet.pivotTables = [...(hostSheet.pivotTables ?? []), pivotTable];
  } else {
    found.sheet.pivotTables = [...remaining, pivotTable];
  }
  const revision = persistWorkbook(db, id, workbook, expected);
  return { ...pivotLocation(hostSheet, pivotTable), revision };
}

export function deletePivotTable(
  db: OfficeDb,
  id: string,
  pivotId: string,
  expected?: number,
): PivotDeletePayload & { revision: number } {
  const workbook = loadWorkbook(requireRow(db, id));
  const found = locatePivotTable(workbook, pivotId);
  const remaining = (found.sheet.pivotTables ?? []).filter((pivot) => pivot.id !== pivotId);
  if (remaining.length) found.sheet.pivotTables = remaining;
  else delete found.sheet.pivotTables;
  const revision = persistWorkbook(db, id, workbook, expected);
  return {
    sheetId: found.sheet.id,
    sheetName: found.sheet.name,
    pivotTable: found.pivot,
    remaining: remaining.length,
    revision,
  };
}

function pivotPreviewOf(
  row: SheetRow,
  workbook: WorkbookContent,
  sheet: SheetTab,
  pivot: PivotTableDef,
): PivotPreviewPayload {
  try {
    const { matrix } = computePivotForWorkbook(workbook, pivot);
    return {
      ...pivotLocation(sheet, pivot),
      matrix,
      refreshedAt: nowIso(),
      fieldOptions: pivot.fieldOptions ?? {},
      revision: readRevision(row),
    };
  } catch (error) {
    throwPivotError(error);
  }
}

export function previewPivotTable(db: OfficeDb, id: string, pivotId: string): PivotPreviewPayload {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const found = locatePivotTable(workbook, pivotId);
  return pivotPreviewOf(row, workbook, found.sheet, found.pivot);
}

/**
 * Batch 13：刷新透视表（重算并返回 preview + refreshedAt）。
 * 只读操作：不写工作簿、不推进 revision；带 expectedRevision 时先校验（过期 → 409），
 * 让面板「刷新」按钮能发现工作簿已在别处更新。
 */
export function refreshPivotTable(
  db: OfficeDb,
  id: string,
  pivotId: string,
  expected?: number,
): PivotPreviewPayload {
  const row = requireRow(db, id);
  if (expected !== undefined) assertExpectedRevision(db, SHEET_TABLE, id, expected);
  const workbook = loadWorkbook(row);
  const found = locatePivotTable(workbook, pivotId);
  return pivotPreviewOf(row, workbook, found.sheet, found.pivot);
}

/** 透视结果 CSV 导出：UTF-8 BOM + RFC 5987 文件名（由路由层拼装响应头）。 */
export function exportPivotCsv(db: OfficeDb, id: string, pivotId: string): PivotExportFile {
  const row = requireRow(db, id);
  const workbook = loadWorkbook(row);
  const found = locatePivotTable(workbook, pivotId);
  let matrix: PivotMatrix;
  try {
    matrix = computePivotForWorkbook(workbook, found.pivot).matrix;
  } catch (error) {
    throwPivotError(error);
  }
  const csv = pivotMatrixToCsv(matrix);
  const base = `${row.title}-${found.pivot.name}`
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 100);
  return {
    filename: `${base || "透视表"}.csv`,
    mime: "text/csv; charset=utf-8",
    buffer: Buffer.from(`\uFEFF${csv}`, "utf8"),
    matrix,
  };
}

// --------------------------------------------------------------- search/stats

export function searchSheetItems(db: OfficeDb, query: string, limit: number): OfficeSearchHit[] {
  const pattern = `%${escapeLike(query)}%`;
  const rows = db.all<SheetRow>(
    `SELECT ${ROW_COLUMNS} FROM office_sheets WHERE trashed = 0 AND (title LIKE ? ESCAPE '\\' OR text_content LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT ?`,
    pattern,
    pattern,
    limit,
  );
  return rows
    .filter((row) => textMatches(row.title, query) || textMatches(row.text_content, query))
    .map((row) => ({
      ...rowToItem(row),
      snippet: snippetFor(`${row.title} ${row.text_content}`, query),
    }));
}

export function sheetStats(db: OfficeDb): OfficeAppStats {
  return {
    total: db.count("office_sheets", "trashed = 0"),
    starred: db.count("office_sheets", "trashed = 0 AND starred = 1"),
    trashed: db.count("office_sheets", "trashed = 1"),
    recent: db
      .all<SheetRow>(
        `SELECT ${ROW_COLUMNS} FROM office_sheets WHERE trashed = 0 ORDER BY starred DESC, updated_at DESC LIMIT 6`,
      )
      .map(rowToItem),
  };
}

/** 给工具层用的文件夹树摘要（只读）。 */
export function folderSummary(db: OfficeDb): Array<{ id: string; name: string; parentId?: string }> {
  return listFolders(db).map((folder) => ({
    id: folder.id,
    name: folder.name,
    ...(folder.parentId ? { parentId: folder.parentId } : {}),
  }));
}

/** 统一把工具参数里的数字/字符串转成可用 id。 */
export function asId(value: unknown, label: string, max = 80, required = true): string {
  const text = cleanText(value, max);
  if (required && !text) badRequest(`缺少${label}`);
  return text;
}

/** 把样式 patch 中的 numberFormat 走一遍清洗（工具层复用）。 */
export function normalizeNumberFormatInput(value: unknown): string | undefined {
  return cleanNumberFormat(value);
}

/** 读取一个工作表的行列与使用量（工具层返回摘要用）。 */
export function sheetSummary(sheet: SheetTab): {
  id: string;
  name: string;
  rowCount: number;
  colCount: number;
  usedCells: number;
  merges: number;
  charts: number;
  conditionalFormats: number;
  validations: number;
  notes: number;
  sparklines: number;
  tableRanges: number;
  filterViews: number;
  groups: number;
  hiddenRows: number;
  hiddenCols: number;
  cellImages: number;
  floatingImages: number;
  protectedMode?: SheetProtection["mode"] | "none";
  /** Batch 5：保护是否设置了密码。 */
  passwordProtected?: boolean;
  /** Batch 5：隐藏工作表。 */
  hidden?: boolean;
  filtered: boolean;
  filter?: SheetFilter;
  /** Batch 10：表头筛选区域。 */
  autoFilter?: string;
  activeFilterViewId?: string;
  frozenRows?: number;
  frozenCols?: number;
  /** Batch 16：打印设置（存在时表示用户自定义过打印配置）。 */
  printSetup?: PrintSetup;
  /** v1.0.5：工作表标签颜色。 */
  tabColor?: string;
} {
  const noteCount = Object.values(sheet.cells).filter((cell) => Boolean(cell.note)).length;
  return {
    id: sheet.id,
    name: sheet.name,
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    usedCells: Object.keys(sheet.cells).length,
    merges: (sheet.merges ?? []).length,
    charts: (sheet.charts ?? []).length,
    conditionalFormats: (sheet.conditionalFormats ?? []).length,
    validations: (sheet.validations ?? []).length,
    notes: noteCount,
    sparklines: (sheet.sparklines ?? []).length,
    tableRanges: (sheet.tableRanges ?? []).length,
    filterViews: (sheet.filterViews ?? []).length,
    groups: (sheet.groups ?? []).length,
    hiddenRows: (sheet.hiddenRows ?? []).length,
    hiddenCols: (sheet.hiddenCols ?? []).length,
    cellImages: (sheet.cellImages ?? []).length,
    floatingImages: (sheet.floatingImages ?? []).length,
    ...(activeProtection(sheet) ? { protectedMode: activeProtection(sheet)!.mode } : {}),
    ...(sheet.protection?.passwordHash ? { passwordProtected: true } : {}),
    ...(sheet.hidden ? { hidden: true } : {}),
    filtered: Boolean(activeSheetFilter(sheet)),
    ...(sheet.filter ? { filter: sheet.filter } : {}),
    ...(sheet.autoFilter ? { autoFilter: sheet.autoFilter } : {}),
    ...(sheet.activeFilterViewId ? { activeFilterViewId: sheet.activeFilterViewId } : {}),
    ...(sheet.frozenRows ? { frozenRows: sheet.frozenRows } : {}),
    ...(sheet.frozenCols ? { frozenCols: sheet.frozenCols } : {}),
    ...(sheet.printSetup ? { printSetup: sheet.printSetup } : {}),
    ...(sheet.tabColor ? { tabColor: sheet.tabColor } : {}),
  };
}

/** 把内部计算值转成人类可读的展示文本（工具层复用）。 */
export { formatDisplayValue };

// 保持对外的工具类型可见
export type {
  Cell,
  CellImage,
  CellInput,
  CellRange,
  CellStyle,
  CFIconSetId,
  CFThreshold,
  ChartDef,
  ChartType,
  FilterView,
  FloatingImage,
  GroupOrientation,
  SheetGroup,
  SheetProtection,
  SheetTab,
  SheetTableRange,
  SparklineDef,
  SparklineType,
  WorkbookContent,
  ComputedCellValue,
  PrintSetup,
};
export { toJsonValue, usedBounds, DEFAULT_ROW_COUNT, DEFAULT_COL_COUNT, MAX_ROW_COUNT, MAX_COL_COUNT };
