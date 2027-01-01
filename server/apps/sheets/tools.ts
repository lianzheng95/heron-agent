/**
 * 在线表格 — Agent 工具（插件 `office_sheets`，共 43 个）。
 *
 * 工具是面向模型的薄壳：参数校验、中文可读结果、错误转 isError 文本，
 * 真正的写入/事务逻辑全部复用 service.ts。描述保持精简（规格会进入每次
 * 聊天/worker 的 prompt），但都写清「何时用 + 返回什么」。
 */
import { officeDb } from "../db.js";
import {exportBasename,writeExportFile} from "../docs/export.js";
import { cleanText } from "../util.js";
import { isRevisionConflict, observeOfficeCreation, parseExpectedRevision } from "../revision.js";
import type { OfficeDb } from "../db.js";
import type { PluginManifest, PluginToolContext, ToolExecutionResult } from "../../plugins/types.js";
import * as svc from "./service.js";
import { readUploadedImageDataUrl } from "../docs/uploads.js";
import { PIVOT_AGGREGATE_LABELS, pivotDisplayEntries, pivotValueLabel } from "./pivot.js";
import { exportWorkbookFile, importCsvSheets, importXlsxSheets, isSheetExportFormat } from "./export.js";
import { auditFormulas, formulaAuditSummary } from "./validate.js";
import { describeSheetFilter } from "./model.js";
import { writeFeedback } from "./text-checks.js";
import { clean } from "../../quality.js";
import type { CellStylePatch, ChartType } from "./model.js";

function text(body: string, isError = false): ToolExecutionResult {
  return { content: [{ type: "text", text: body }], isError };
}

function dbOf(context: PluginToolContext): OfficeDb {
  return officeDb(context.store);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function run(fn: () => string): ToolExecutionResult {
  try {
    return text(fn());
  } catch (error) {
    // 乐观并发冲突：原文已含「已在别处更新（你的版本 X，当前版本 Y）」，直接返回给模型。
    if (isRevisionConflict(error)) return text(error.message, true);
    if (svc.isSheetsError(error)) return text(error.message, true);
    return text(`表格操作失败：${messageOf(error)}`, true);
  }
}

/** 工具参数里的可选 expectedRevision（读到的版本号，用于乐观并发）。 */
function expectedOf(args: Record<string, unknown>): number | undefined {
  return parseExpectedRevision(args.expectedRevision);
}

function parameterText(value: unknown, max = 200): string {
  return cleanText(value, max);
}

function itemLine(item: svc.SheetItem): string {
  const meta = item.meta ?? {};
  const sheets = typeof meta.sheets === "number" ? `${meta.sheets} 个工作表` : "表格";
  return `- 《${item.title}》id=${item.id}，revision=${item.revision}，${sheets}，更新于 ${item.updatedAt}${item.starred ? "，已收藏" : ""}`;
}

function summarizeCells(cells: Array<{ ref: string; display: string; error?: string }>, limit = 30): string {
  const lines = cells.slice(0, limit).map((cell) => `${cell.ref}=${cell.error ?? cell.display}`);
  const more = cells.length > limit ? `\n…（另有 ${cells.length - limit} 个单元格）` : "";
  return `${lines.join("，")}${more}`;
}

function styleSummary(style: CellStylePatch | undefined): string {
  if (!style) return "无样式";
  const labels: string[] = [];
  const labelMap: Record<string, string> = {
    bold: "加粗",
    italic: "斜体",
    underline: "下划线",
    strike: "删除线",
    color: "字色",
    bg: "背景色",
    fontFamily: "字体",
    fontSize: "字号",
    align: "对齐",
    valign: "垂直对齐",
    wrap: "自动换行",
    numberFormat: "数字格式",
    borderTop: "上边框",
    borderRight: "右边框",
    borderBottom: "下边框",
    borderLeft: "左边框",
  };
  for (const [key, value] of Object.entries(style)) {
    if (value === null || value === undefined) labels.push(`清除${labelMap[key] ?? key}`);
    else labels.push(`${labelMap[key] ?? key}=${String(value)}`);
  }
  return labels.join("、") || "无样式";
}

function formatLines(
  range: ReturnType<typeof svc.readRange>,
  options: { limit?: number; withInput?: boolean } = {},
): string {
  const limit = options.limit ?? 150;
  const lines = range.cells.slice(0, limit).map((cell) => {
    const input = options.withInput === false ? "" : `（输入：${typeof cell.input === "string" ? cell.input : String(cell.input)}）`;
    const formula = cell.formula ? ` 公式${cell.formula}` : "";
    const error = cell.error ? ` !${cell.error}` : "";
    const note = cell.note ? ` 备注：${cell.note.slice(0, 40)}${cell.note.length > 40 ? "…" : ""}` : "";
    return `${cell.ref}\t${cell.display}${error}${formula}${note}${input}`;
  });
  const more = range.cells.length > limit ? `\n…（还有 ${range.cells.length - limit} 个非空单元格，缩小范围可看全部）` : "";
  return lines.length ? `${lines.join("\n")}${more}` : "（区域为空）";
}

function chartTypeOf(value: unknown): ChartType {
  const type = parameterText(value, 20) as ChartType;
  return type;
}

/** Batch 7/14：图表趋势线参数（linear/movingAverage/polynomial/exponential/logarithmic，none 清除）。 */
export const CHART_TRENDLINE_PARAM = {
  type: "object",
  description: "趋势线参数（可选）",
  properties: {
    type: {
      type: "string",
      enum: ["linear", "movingAverage", "polynomial", "exponential", "logarithmic", "none"],
      description: "趋势线类型",
    },
    order: { type: "number", description: "多项式阶数 2-3" },
    period: { type: "number", description: "移动平均周期 2-20" },
    color: { type: "string", description: "趋势线颜色" },
  },
  required: ["type"],
} as const;

/** ChartDef.trendline 的中文摘要（图表工具返回文本用）。 */
function trendlineSummary(trendline: import("./model.js").ChartTrendline | undefined): string | undefined {
  if (!trendline) return undefined;
  if (trendline.type === "linear") return "线性趋势线";
  if (trendline.type === "movingAverage") return `移动平均趋势线（${trendline.period ?? 3} 期）`;
  if (trendline.type === "polynomial") return `多项式趋势线（${trendline.order ?? 2} 阶）`;
  if (trendline.type === "exponential") return "指数趋势线";
  return "对数趋势线";
}

/** Batch 14：透视行层级展开/折叠摘要（缺省全部展开时说明缺省）。 */
function pivotExpandedSummary(pivot: svc.PivotTableLocation["pivotTable"]): string {
  if (pivot.rows.length < 2) return "";
  if (pivot.expanded === undefined) return "，行层级默认全部展开";
  if (!pivot.expanded.length) return "，行层级全部折叠";
  return `，行层级已展开 ${pivot.expanded.length} 个父级`;
}

/** Batch 13：字段高级设置摘要（排序 / 值筛选 / Top N），没有配置时为空串。 */
function pivotFieldOptionsSummary(pivot: svc.PivotTableLocation["pivotTable"]): string {
  const entries = Object.entries(pivot.fieldOptions ?? {});
  if (!entries.length) return "";
  const parts = entries.map(([field, option]) => {
    const tokens: string[] = [];
    if (option.sort === "asc") tokens.push("升序");
    if (option.sort === "desc") tokens.push("降序");
    if (option.filter?.length) tokens.push(`筛选${option.filter.length}值`);
    if (option.topN !== undefined) tokens.push(`Top${option.topN}`);
    return `${field}(${tokens.join("/")})`;
  });
  return `，字段设置 ${parts.join("、")}`;
}

/** 透视表一行摘要（列表/创建/更新共用）。 */
function pivotSummaryLine(entry: svc.PivotTableLocation): string {
  const pivot = entry.pivotTable;
  const columns = pivot.columns?.length ? pivot.columns.join("、") : "无";
  const values = pivot.values
    .map((value) => `${value.field}(${PIVOT_AGGREGATE_LABELS[value.aggregate]})`)
    .join("、");
  const filters = pivot.filters?.length
    ? `，过滤 ${pivot.filters.map((filter) => `${filter.field}=${filter.values.slice(0, 3).join("/")}`).join("；")}`
    : "";
  const calculated = pivot.calculated?.length
    ? `，计算字段 ${pivot.calculated.map((field) => `${field.label}=${field.formula}`).join("；")}`
    : "";
  return `- 《${pivot.name}》id=${pivot.id}，工作表「${entry.sheetName}」，源 ${pivot.source.range}，行 ${pivot.rows.join("、")}，列 ${columns}，值 ${values}${filters}${calculated}${pivotFieldOptionsSummary(pivot)}${pivotExpandedSummary(pivot)}`;
}

/** 透视矩阵文本预览：行列数、聚合字段、计算字段、行层级、前几行示例与合计。 */
function pivotPreviewText(payload: svc.PivotPreviewPayload, maxRows = 5): string {
  const { matrix } = payload;
  const calculated = matrix.calculated;
  const calculatedLabels = calculated?.fields.map((field) => field.label) ?? [];
  const lines: string[] = [];
  lines.push(
    `透视表《${payload.pivotTable.name}》预览：${matrix.meta.rowGroups} 行 × ${matrix.colKeys.length} 列 × ${matrix.valueFields.length} 个值字段${
      calculatedLabels.length ? ` + ${calculatedLabels.length} 个计算字段` : ""
    }`,
  );
  lines.push(
    `行字段：${matrix.rowFields.join("、")}；列字段：${matrix.colFields.join("、") || "无"}；值：${matrix.valueFields.map(pivotValueLabel).join("、")}${
      calculatedLabels.length ? `；计算：${calculatedLabels.join("、")}` : ""
    }`,
  );
  const fieldOptionsSummary = pivotFieldOptionsSummary(payload.pivotTable);
  if (fieldOptionsSummary) lines.push(`字段设置：${fieldOptionsSummary.replace(/^，字段设置 /, "")}`);
  // Batch 14：行层级摘要（多行字段时才有父级节点）。
  const hierarchy = matrix.hierarchy;
  if (hierarchy) {
    lines.push(
      `行层级：${hierarchy.fieldCount} 层 · ${hierarchy.nodes.length} 个父级 · 已折叠 ${hierarchy.collapsedCount} 个${
        hierarchy.defaultExpanded ? "（缺省全部展开）" : "（按 expanded 持久化）"
      } · 可见 ${hierarchy.visibleRowCount}/${matrix.meta.rowGroups} 行`,
    );
  }
  lines.push(
    `数据源：${matrix.meta.sheetName}!${matrix.meta.range}（${matrix.meta.filteredRows}/${matrix.meta.sourceRows} 条明细，聚合后 ${matrix.meta.rowGroups} 组，跳过空行 ${matrix.meta.skippedRows}）`,
  );
  if (matrix.meta.warnings.length) lines.push(`提示：${matrix.meta.warnings.slice(0, 3).join("；")}`);
  if (!matrix.rows.length) {
    lines.push("结果为空：没有符合条件的数据行。");
    return lines.join("\n");
  }
  const valueLabels = matrix.valueFields.map(pivotValueLabel);
  const cellHeaders: string[] = [];
  for (const colKey of matrix.colKeys) {
    for (const label of valueLabels) cellHeaders.push(colKey ? `${colKey}·${label}` : label);
    if (calculated) {
      for (const label of calculatedLabels) cellHeaders.push(colKey ? `${colKey}·${label}` : label);
    }
  }
  lines.push([...matrix.rowFields, ...cellHeaders].join(" | "));
  // Batch 14：与前端预览一致，先父级行（含折叠父级聚合值）再叶子行；示例只取前 maxRows 条。
  const entries = pivotDisplayEntries(matrix).slice(0, maxRows);
  for (const entry of entries) {
    const cells: string[] = [];
    if (entry.kind === "group") {
      cells.push(...entry.node.parts);
      while (cells.length < matrix.rowFields.length) cells.push("");
      for (const column of entry.node.cells) for (const value of column) cells.push(value.display || "-");
      if (calculated) {
        for (const column of entry.node.calculatedCells ?? []) {
          for (const value of column) cells.push(value.display || "-");
        }
      }
    } else {
      cells.push(...entry.row.parts);
      for (const column of entry.row.cells) for (const value of column) cells.push(value.display || "-");
      if (calculated) {
        for (const column of calculated.cells[entry.rowIndex] ?? []) {
          for (const value of column) cells.push(value.display || "-");
        }
      }
    }
    lines.push(cells.join(" | "));
  }
  const displayCount = pivotDisplayEntries(matrix).length;
  if (displayCount > maxRows) lines.push(`…（另有 ${displayCount - maxRows} 行）`);
  const grandCells = matrix.grandTotal.map((value) => value.display || "-");
  if (calculated) for (const value of calculated.grandTotal) grandCells.push(value.display || "-");
  lines.push(`合计：${grandCells.join(" / ")}`);
  return lines.join("\n");
}

const STYLE_PARAMS = {
  type: "object",
  description: "样式对象，如 {bold:true}",
  properties: {
    bold: { type: "boolean" },
    italic: { type: "boolean" },
    underline: { type: "boolean" },
    strike: { type: "boolean" },
    color: { type: "string", description: "字色，如 #c00" },
    bg: { type: "string", description: "背景色，如 #f5f5f5" },
    fontSize: { type: "number", description: "字号 6-96" },
    align: { type: "string", enum: ["left", "center", "right"] },
    valign: { type: "string", enum: ["top", "middle", "bottom"] },
    wrap: { type: "boolean", description: "自动换行" },
    numberFormat: { type: "string", description: "数字格式，如 currency 或 #,##0.00" },
    borderTop: { type: "string", description: "边框颜色" },
    borderRight: { type: "string", description: "边框颜色" },
    borderBottom: { type: "string", description: "边框颜色" },
    borderLeft: { type: "string", description: "边框颜色" },
  },
  additionalProperties: false,
} as const;

const SHEET_PARAM = { type: "string", description: "工作表" } as const;
const RANGE_PARAM = { type: "string", description: "区域 A1:D20" } as const;
/** 可选乐观并发参数：把上次读取得到的 revision 传回来，过期则返回冲突。 */
const EXPECTED_REVISION_PARAM = {
  type: "number",
  description: "读取时的版本号",
} as const;

function updatePatch(args: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of [
    "name",
    "frozenRows",
    "frozenCols",
    "colWidths",
    "rowHeights",
    "index",
    "hiddenRows",
    "hiddenCols",
    "groups",
    "outline",
    "tableRanges",
    "printSetup",
    "hidden",
  ]) {
    if (args[key] !== undefined) patch[key] = args[key];
  }
  return patch;
}

export const SHEET_TOOLS: PluginManifest["tools"] = [
  {
    name: "sheets_list",
    label: "列出表格",
    description: "列出用户的在线表格（可按收藏/回收站过滤）。找表格 id 或浏览最近表格时用；返回 id、标题与更新时间。",
    risk: "read",
    parameters: {
      type: "object",
      properties: {
        starred: { type: "boolean", description: "只看收藏" },
        trashed: { type: "boolean", description: "只看回收站" },
        folderId: { type: "string", description: "只看该云空间文件夹" },
      },
    },
    execute(context, args) {
      return run(() => {
        const items = svc.listSheets(dbOf(context), {
          starred: args.starred === true,
          trashed: args.trashed === true,
          folderId: parameterText(args.folderId, 80) || undefined,
        });
        if (!items.length) return "没有找到匹配的在线表格。";
        context.onOfficeTarget?.("sheets");
        return `找到 ${items.length} 个表格：\n${items.map(itemLine).join("\n")}`;
      });
    },
  },
  {
    name: "sheets_search",
    keywords: "在线表格 电子表格 云表格 工作簿",
    label: "搜索表格",
    description: "按关键词搜索表格标题与单元格内容。不知道表格在哪时先搜；返回命中表格 id、标题与内容片段。",
    risk: "read",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "关键词" } },
      required: ["query"],
    },
    execute(context, args) {
      return run(() => {
        const query = parameterText(args.query, 100);
        if (!query) throw new svc.SheetsError(400, "bad_request", "缺少 query");
        const hits = svc.searchSheetItems(dbOf(context), query, 20);
        if(hits.length)context.onOfficeTarget?.("sheets");
        if (!hits.length) return `没有找到与「${query}」相关的表格。`;
        return `找到 ${hits.length} 个相关表格：\n${hits
          .map((hit) => `- 《${hit.title}》id=${hit.id}，revision=${hit.revision}${hit.snippet ? `\n  ${hit.snippet}` : ""}`)
          .join("\n")}`;
      });
    },
  },
  {
    name: "sheets_create",
    keywords: "创建在线表格 新建表格 工作簿",
    label: "新建表格",
    description: "新建在线表格，可指定模板或工作表。需要从零建表时用；返回表格 id 与工作表列表。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "标题，默认未命名表格" },
        folderId: { type: "string", description: "云空间文件夹 id" },
        template: { type: "string", enum: ["blank", "budget", "project", "pivot"], description: "模板" },
        sheets: {
          type: "array",
          description: "工作表名列表",
          items: { type: "object", properties: { name: { type: "string", description: "名称" } }, required: ["name"] },
        },
      },
    },
    execute(context, args) {
      return run(() => {
        const item = svc.createSheet(dbOf(context), {
          title: args.title,
          folderId: args.folderId,
          template: args.template,
          sheets: args.sheets,
        });
        const workbook = svc.readWorkbook(dbOf(context), item.id);
        observeOfficeCreation(dbOf(context),"office_sheets",item.id,item.revision);
        context.onWorkbookCreated?.(item.id);
        return `已创建表格《${item.title}》（id=${item.id}），${item.folderId?"云空间 folderId="+item.folderId+"，":""}工作表：${workbook.workbook.sheets
          .map((sheet) => `${sheet.name}(${sheet.id})`)
          .join("、")}。可用 sheets_write_range 写入数据。`;
      });
    },
  },
  {
    name: "sheets_import",
    label: "导入表格",
    description: "仅用于已有 CSV 文本或 xlsxBase64 的导入。用户要求新建表格并填写单元格时，用 sheets_create 取得工作表 id 后用 sheets_write_range 写指定区域，不自行拼 CSV 导入。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "标题" },
        csv: { type: "string", description: "CSV 文本" },
        xlsxBase64: { type: "string", description: "xlsx 文件 base64（与 csv 二选一）" },
        sheetName: { type: "string", description: "导入后的工作表名" },
        folderId: { type: "string", description: "云空间文件夹 id" },
      },
    },
    async execute(context, args) {
      try {
        const csv = cleanText(args.csv, 2_000_000);
        const xlsxBase64 = cleanText(args.xlsxBase64, 40_000_000);
        if (csv && xlsxBase64) throw new svc.SheetsError(400, "bad_request", "csv 与 xlsxBase64 只能提供一个");
        if (!csv && !xlsxBase64) throw new svc.SheetsError(400, "bad_request", "缺少 csv 或 xlsxBase64");
        const sheetName = cleanText(args.sheetName, 60) || undefined;
        const imported = csv
          ? importCsvSheets(csv, sheetName)
          : await importXlsxSheets(xlsxBase64, sheetName);
        const item = svc.createWorkbookFromSheets(
          dbOf(context),
          { title: args.title, folderId: args.folderId },
          imported,
        );
        context.onWorkbookCreated?.(item.id);
        const warnings = imported.flatMap((sheet) => sheet.warnings ?? []);
        const warningText = warnings.length
          ? `\n导入提示（${warnings.length} 条，已忽略不支持的内容）：${warnings.slice(0, 5).join("；")}${
              warnings.length > 5 ? "…" : ""
            }`
          : "";
        return text(
          (imported.length === 1
            ? `已导入表格《${item.title}》（id=${item.id}），${imported[0].cells ? Object.keys(imported[0].cells).length : 0} 个单元格。`
            : `已导入表格《${item.title}》（id=${item.id}），共 ${imported.length} 个工作表。`) + warningText,
        );
      } catch (error) {
        return run(() => {
          throw error;
        });
      }
    },
  },
  {
    name: "sheets_get_workbook",
    keywords: "在线表格 工作表 表格结构",
    label: "读取工作簿",
    description: "读取表格结构、工作表与公式错误摘要。修改表格前先读；返回工作表 id/行列/用量。",
    risk: "read",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "表格 id" }, sheetId: { type: "string", description: "只读该工作表（可选）" } },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const payload = svc.readWorkbook(dbOf(context), parameterText(args.id, 80), {
          sheetRef: parameterText(args.sheetId, 80) || undefined,
        });
        const sheets = payload.workbook.sheets;
        const lines = sheets.map((sheet) => {
          const summary = svc.sheetSummary(sheet);
          return `- ${summary.name}（id=${summary.id}，${summary.rowCount} 行 × ${summary.colCount} 列，已用 ${summary.usedCells} 格，合并 ${summary.merges}，图表 ${summary.charts}，条件格式 ${summary.conditionalFormats}，验证 ${summary.validations}，备注 ${summary.notes}${summary.filtered ? "，已筛选" : ""}）`;
        });
        const errors: string[] = [];
        for (const sheet of sheets) {
          for (const [ref, computed] of Object.entries(payload.computed[sheet.id] ?? {})) {
            if (computed.error) errors.push(`${sheet.name}!${ref}=${computed.error}`);
            if (errors.length >= 10) break;
          }
        }
        return `《${payload.item.title}》id=${payload.item.id}，revision=${payload.item.revision}\n工作表：\n${lines.join("\n")}${
          errors.length ? `\n公式错误：${errors.join("、")}` : ""
        }`;
      });
    },
  },
  {
    name: "sheets_read_range",
    keywords: "在线表格 单元格 读取表格 表格数据",
    label: "读取区域",
    description: "读取单元格区域的输入、公式与计算值。查看某段数据时用；返回 ref、显示值与公式。",
    risk: "read",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "表格 id" }, sheetId: SHEET_PARAM, range: RANGE_PARAM },
      required: ["id", "sheetId", "range"],
    },
    execute(context, args) {
      return run(() => {
        const range = svc.readRange(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          parameterText(args.range, 100),
        );
        if(range.cells.length<=150)context.onOfficeInput?.({id:parameterText(args.id,80),revision:range.revision,
          sheet:{id:range.sheetId,cells:range.cells.map(cell=>cell.ref)}});
        return `工作表「${range.sheetName}」区域 ${range.range}（${range.cells.length} 个非空单元格，revision=${range.revision}）：\n${formatLines(range)}`;
      });
    },
  },
  {
    name: "sheets_write_range",
    label: "写入区域",
    description: "批量写入单元格值（= 开头为公式，null 清空）。录入或更新数据时用；返回影响区域与计算结果。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        range: { type: "string", description: "起始单元格，如 A1" },
        values: { type: "array", description: "二维数组，外层行内层列", items: { type: "array", items: {} } },
        mode: { type: "string", enum: ["set", "paste"], description: "写入模式" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "range", "values"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.writeValues(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            start: args.range,
            values: args.values,
            mode: args.mode,
          },
          expectedOf(args),
        );
        // A diagnostic must never turn a committed write into a failed tool call.
        let notice = "";
        try { notice = writeFeedback(result, args.values, value => clean(context.store, value) === value); }
        catch { /* Delivery independently checks the stored revision. */ }
        return `已写入「${result.sheetName}」区域 ${result.range}（${result.updated} 个单元格，revision=${result.revision}）。${notice}结果：${summarizeCells(result.cells)}`;
      });
    },
  },
  {
    name: "sheets_write_formulas",
    label: "写入公式",
    description: "批量写入公式（自动补 = 前缀）。做计算列或汇总行时用；返回影响区域与公式结果。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        range: { type: "string", description: "起始单元格，如 F1" },
        formulas: { type: "array", description: "二维公式数组", items: { type: "array", items: { type: "string" } } },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "range", "formulas"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.writeFormulas(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            start: args.range,
            formulas: args.formulas,
          },
          expectedOf(args),
        );
        return `已写入公式到「${result.sheetName}」${result.range}（${result.updated} 个单元格，revision=${result.revision}）。结果：${summarizeCells(result.cells)}`;
      });
    },
  },
  {
    name: "sheets_format_range",
    label: "设置格式",
    description: "设置区域字体、颜色、对齐、数字格式或边框。美化表格时用；返回影响区域与样式摘要。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        range: RANGE_PARAM,
        style: STYLE_PARAMS,
        clear: { type: "boolean", description: "true 清除指定样式" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "range", "style"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.formatRangeOp(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            range: args.range,
            style: args.style,
            clear: args.clear,
          },
          expectedOf(args),
        );
        return `已更新「${result.sheetName}」${result.range} 的格式（${result.updated} 个单元格${args.clear === true ? "，清除样式" : ""}，revision=${result.revision}）。`;
      });
    },
  },
  {
    name: "sheets_clear_range",
    label: "清除区域",
    description: "清除区域的内容或格式。重置数据时用；返回清除的单元格数量。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        range: RANGE_PARAM,
        what: { type: "string", enum: ["all", "values", "formats"], description: "清除类型，默认 all" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "range"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.clearRangeOp(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            range: args.range,
            what: args.what,
          },
          expectedOf(args),
        );
        return `已清除「${result.sheetName}」区域 ${result.range}（${result.cleared} 个单元格，类型 ${parameterText(args.what, 10) || "all"}，revision=${result.revision}）。`;
      });
    },
  },
  {
    name: "sheets_add_sheet",
    label: "新增工作表",
    description: "新增工作表。需要分表存放数据时用；返回新工作表 id 与名称。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        name: { type: "string", description: "名称，默认自动编号" },
        after: { type: "string", description: "插入到该工作表之后" },
      },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.addTab(dbOf(context), parameterText(args.id, 80), { name: args.name, after: args.after });
        return `已新增工作表「${result.sheet.name}」（id=${result.sheet.id}），当前共 ${result.workbook.sheets.length} 个工作表。`;
      });
    },
  },
  {
    name: "sheets_update_sheet",
    label: "更新工作表",
    description: "重命名、冻结、行高列宽/顺序、隐藏行列、分组、打印设置。返回更新后的工作表信息。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        name: { type: "string", description: "新名称" },
        hidden: { type: "boolean", description: "true 隐藏 / false 显示" },
        frozenRows: { type: "number", description: "冻结行数" },
        frozenCols: { type: "number", description: "冻结列数" },
        colWidths: { type: "object", description: "列宽，如 {0:120}" },
        rowHeights: { type: "object", description: "行高，如 {0:30}" },
        index: { type: "number", description: "新位置（0 起）" },
        hiddenRows: {
          type: "array",
          items: { type: "number" },
          description: "隐藏行号（0 起）",
        },
        hiddenCols: {
          type: "array",
          items: { type: "number" },
          description: "隐藏列号（0 起）",
        },
        groups: {
          type: "array",
          description: "分组数组（行/列）",
          items: {
            type: "object",
            properties: {
              orientation: { type: "string", enum: ["row", "col"] },
              start: { type: "number" },
              end: { type: "number" },
              collapsed: { type: "boolean" },
              level: { type: "number" },
            },
            required: ["orientation", "start", "end"],
          },
        },
        outline: {
          type: "object",
          description: "分级分组（rowGroups/colGroups）",
          properties: {
            rowGroups: { type: "array", description: "行分组 [{start,end,level}]" },
            colGroups: { type: "array", description: "列分组 [{start,end,level}]" },
          },
        },
        tableRanges: {
          type: "array",
          description: "套用表格格式区域（≤20）",
          items: {
            type: "object",
            properties: {
              range: { type: "string", description: "区域，如 A1:D10" },
              style: { type: "string", enum: ["blue", "green", "orange", "gray", "dark"] },
              headerRow: { type: "boolean" },
              bandedRows: { type: "boolean" },
            },
            required: ["range", "style"],
          },
        },
        printSetup: {
          type: "object",
          description: "打印设置（null 清除）",
          properties: {
            area: { type: "string", description: "打印区域，如 A1:D20" },
            titles: {
              type: "object",
              description: "重复标题 {rows, cols}",
              properties: {
                rows: { type: "number", description: "顶端标题行数" },
                cols: { type: "number", description: "左端标题列数" },
              },
            },
            margins: { type: "string", enum: ["normal", "narrow", "wide"], description: "页边距预设" },
            paper: { type: "string", enum: ["a4", "letter", "a3"], description: "纸张" },
            orientation: { type: "string", enum: ["portrait", "landscape"], description: "方向" },
            scale: { type: "string", description: "缩放：fit 或 50–200" },
            theme: { type: "string", enum: ["color", "gray", "dark"], description: "打印主题" },
            gridlines: { type: "boolean", description: "打印网格线" },
            headers: { type: "boolean", description: "打印行列标题" },
            pageNumbers: { type: "boolean", description: "打印页码" },
          },
        },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId"],
    },
    execute(context, args) {
      return run(() => {
        const sheet = svc.updateTab(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          updatePatch(args),
          expectedOf(args),
        );
        const summary = svc.sheetSummary(sheet);
        const groups = sheet.groups ?? [];
        const maxLevel = groups.reduce((max, group) => Math.max(max, group.level ?? 1), 0);
        const print = summary.printSetup
          ? `，打印设置（${summary.printSetup.area ?? "整表"} · ${String(summary.printSetup.paper ?? "a4").toUpperCase()} ${
              summary.printSetup.orientation === "portrait" ? "纵向" : "横向"
            }${
              summary.printSetup.scale === "fit"
                ? " · 按页宽"
                : typeof summary.printSetup.scale === "number"
                  ? ` · ${summary.printSetup.scale}%`
                  : ""
            }）`
          : "";
        return `已更新工作表「${summary.name}」（id=${summary.id}，${summary.rowCount} 行 × ${summary.colCount} 列，冻结 ${summary.frozenRows ?? 0} 行 / ${summary.frozenCols ?? 0} 列，隐藏 ${summary.hiddenRows} 行 / ${summary.hiddenCols} 列，分组 ${summary.groups} 个${maxLevel ? `（最高 ${maxLevel} 级）` : ""}${print}，revision=${sheet.revision}）。`;
      });
    },
  },
  {
    name: "sheets_delete_sheet",
    label: "删除工作表",
    description: "删除工作表（至少保留一个）。返回被删除的工作表与剩余数量。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.deleteTab(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          expectedOf(args),
        );
        return `已删除工作表「${result.name}」，剩余 ${result.remaining} 个工作表（revision=${result.revision}）。`;
      });
    },
  },
  {
    name: "sheets_insert_rows",
    label: "插入行",
    description: "在指定行前插入空行，已有值下移。返回插入位置与数量。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        at: { type: "number", description: "1 起的行号" },
        count: { type: "number", description: "插入行数，默认 1" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "at"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.insertDeleteRows(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            op: "insert",
            at: args.at,
            count: args.count,
          },
          expectedOf(args),
        );
        return `已在第 ${result.at} 行前插入 ${result.count} 行（工作表 id=${result.sheetId}），影响区域 ${result.range}，revision=${result.revision}。`;
      });
    },
  },
  {
    name: "sheets_delete_rows",
    label: "删除行",
    description: "删除指定行，下方值上移。返回删除范围与数量。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        at: { type: "number", description: "1 起的行号" },
        count: { type: "number", description: "删除行数，默认 1" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "at"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.insertDeleteRows(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            op: "delete",
            at: args.at,
            count: args.count,
          },
          expectedOf(args),
        );
        return `已删除第 ${result.at} 行起的 ${result.count} 行（工作表 id=${result.sheetId}），影响区域 ${result.range}，revision=${result.revision}。`;
      });
    },
  },
  {
    name: "sheets_insert_cols",
    label: "插入列",
    description: "在指定列前插入空列，已有值右移。返回插入位置与数量。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        at: { type: "number", description: "1 起的列号" },
        count: { type: "number", description: "插入列数，默认 1" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "at"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.insertDeleteCols(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            op: "insert",
            at: args.at,
            count: args.count,
          },
          expectedOf(args),
        );
        return `已在第 ${result.at} 列前插入 ${result.count} 列（工作表 id=${result.sheetId}），影响区域 ${result.range}，revision=${result.revision}。`;
      });
    },
  },
  {
    name: "sheets_delete_cols",
    label: "删除列",
    description: "删除指定列，右侧值左移。返回删除范围与数量。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        at: { type: "number", description: "1 起的列号" },
        count: { type: "number", description: "删除列数，默认 1" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "at"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.insertDeleteCols(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            op: "delete",
            at: args.at,
            count: args.count,
          },
          expectedOf(args),
        );
        return `已删除第 ${result.at} 列起的 ${result.count} 列（工作表 id=${result.sheetId}），影响区域 ${result.range}，revision=${result.revision}。`;
      });
    },
  },
  {
    name: "sheets_merge_cells",
    label: "合并单元格",
    description: "合并或取消合并区域（只保留左上角内容）。返回合并结果。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        range: RANGE_PARAM,
        merge: { type: "boolean", description: "true 合并 / false 取消" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "range", "merge"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.mergeCellsOp(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            range: args.range,
            merge: args.merge,
          },
          expectedOf(args),
        );
        return result.merged
          ? `已合并区域 ${result.range}（revision=${result.revision}）。`
          : `已取消合并 ${result.range}（revision=${result.revision}）。`;
      });
    },
  },
  {
    name: "sheets_sort_range",
    label: "排序区域",
    description: "按区域内某列排序（移动整行数据）。整理列表时用；返回排序范围与行数。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        range: RANGE_PARAM,
        column: { type: "number", description: "区域内第几列（1 起）" },
        ascending: { type: "boolean", description: "true 升序，默认 true" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "range", "column"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.sortRangeOp(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          {
            range: args.range,
            column: args.column,
            ascending: args.ascending,
          },
          expectedOf(args),
        );
        return `已按第 ${result.column} 列${result.ascending ? "升序" : "降序"}排列 ${result.range}（${result.rows} 行，revision=${result.revision}）。`;
      });
    },
  },
  {
    name: "sheets_find",
    label: "查找内容",
    description: "在表格中查找文本或公式，支持正则/区域/整格。定位数据时用；返回命中单元格与内容。",
    risk: "read",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        query: { type: "string", description: "查找内容" },
        sheetId: { type: "string", description: "限定工作表（可选）" },
        regex: { type: "boolean", description: "true 按正则查找" },
        caseSensitive: { type: "boolean", description: "true 区分大小写" },
        wholeCell: { type: "boolean", description: "true 整单元格匹配" },
        range: { type: "string", description: "限定区域 A1:D20" },
      },
      required: ["id", "query"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.findInWorkbook(
          dbOf(context),
          parameterText(args.id, 80),
          args.query,
          {
            sheetId: args.sheetId,
            regex: args.regex,
            caseSensitive: args.caseSensitive,
            wholeCell: args.wholeCell,
            range: args.range,
          },
        );
        const optionsText = result.optionsText ? `（${result.optionsText}）` : "";
        if (!result.hits.length) return `没有找到「${parameterText(args.query, 100)}」${optionsText}（revision=${result.revision}）。`;
        const lines = result.hits
          .slice(0, 50)
          .map((hit) => `${hit.sheetName}!${hit.ref}=${hit.matchIn === "input" ? hit.input : hit.display}`);
        const stats = `找到 ${result.total} 个单元格、共 ${result.matchCount} 处匹配${result.truncated ? "（已达 500 上限，结果截断）" : ""}${optionsText}`;
        return `${stats}（revision=${result.revision}）：\n${lines.join("\n")}${result.hits.length > 50 ? "\n…（仅显示前 50 处）" : ""}`;
      });
    },
  },
  {
    name: "sheets_replace",
    label: "查找替换",
    description: "查找替换单元格文本（支持正则/区域/整格，不改公式）。返回替换数量与明细。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        find: { type: "string", description: "查找内容" },
        replace: { type: "string", description: "替换为" },
        all: { type: "boolean", description: "true 替换全部" },
        sheetId: { type: "string", description: "限定工作表（可选）" },
        regex: { type: "boolean", description: "true 按正则查找" },
        caseSensitive: { type: "boolean", description: "true 区分大小写" },
        wholeCell: { type: "boolean", description: "true 整单元格匹配" },
        range: { type: "string", description: "限定区域 A1:D20" },
        ref: { type: "string", description: "只替换该单元格（逐个）" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "find", "replace"],
    },
    execute(context, args) {
      return run(() => {
        const result = svc.replaceInWorkbook(
          dbOf(context),
          parameterText(args.id, 80),
          {
            find: args.find,
            replace: args.replace,
            all: args.all,
            sheetId: args.sheetId,
            regex: args.regex,
            caseSensitive: args.caseSensitive,
            wholeCell: args.wholeCell,
            range: args.range,
            ref: args.ref,
          },
          expectedOf(args),
        );
        if (!result.replaced) {
          const skipped = result.skippedFormulas ? `；${result.skippedFormulas} 个公式单元格已跳过（替换不改公式）` : "";
          return `没有找到可替换的「${parameterText(args.find, 100)}」${skipped}（revision=${result.revision}）。`;
        }
        const lines = result.cells.slice(0, 20).map((cell) => `${cell.sheetName}!${cell.ref}: ${cell.before} → ${cell.after}`);
        const extra = result.skippedFormulas ? `，另跳过 ${result.skippedFormulas} 个公式单元格` : "";
        return `已替换 ${result.replaced} 个单元格、共 ${result.replacedOccurrences} 处${extra}（revision=${result.revision}）：\n${lines.join("\n")}`;
      });
    },
  },
  {
    name: "sheets_add_chart",
    label: "添加图表",
    description:
      "添加图表（柱/条/折/面/饼/散点/雷达/组合/漏斗/仪表盘/树状/气泡/瀑布/子弹/热力）。需要可视化数据时用；返回图表 id。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        type: {
          type: "string",
          enum: [
            "bar",
            "column",
            "line",
            "pie",
            "area",
            "scatter",
            "radar",
            "combo",
            "funnel",
            "gauge",
            "treemap",
            "bubble",
            "waterfall",
            "bullet",
            "heatmap",
          ],
          description: "图表类型",
        },
        range: RANGE_PARAM,
        title: { type: "string", description: "标题（可选）" },
        colorScale: { type: "array", items: { type: "string" }, description: "热力图色阶 2-3 色" },
        showDataTable: { type: "boolean", description: "在图表下方显示数据表" },
        trendline: CHART_TRENDLINE_PARAM,
        position: {
          type: "object",
          description: "位置尺寸 {x,y,w,h}（可选）",
          properties: {
            x: { type: "number", description: "横坐标" },
            y: { type: "number", description: "纵坐标" },
            w: { type: "number", description: "宽度" },
            h: { type: "number", description: "高度" },
          },
        },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "type", "range"],
    },
    execute(context, args) {
      return run(() => {
        const chart = svc.addChart(
          dbOf(context),
          parameterText(args.id, 80),
          {
            sheetId: args.sheetId,
            type: chartTypeOf(args.type),
            range: args.range,
            title: args.title,
            colorScale: args.colorScale,
            showDataTable: args.showDataTable,
            trendline: args.trendline,
            position: args.position,
          },
          expectedOf(args),
        );
        const trendline = trendlineSummary(chart.trendline);
        const extras = [
          chart.showDataTable ? "含数据表" : "",
          trendline ?? "",
          chart.colorScale?.length ? `色阶 ${chart.colorScale.join("→")}` : "",
        ].filter(Boolean);
        // Batch 9：图表类型用中文标签（气泡/瀑布/子弹/热力），并透出色阶摘要。
        return `已添加${CHART_TYPE_LABELS[chart.type] ?? chart.type}${chart.title ? `「${chart.title}」` : ""}（id=${chart.id}，数据区域 ${chart.range}${extras.length ? `，${extras.join("，")}` : ""}，revision=${chart.revision}）。`;
      });
    },
  },
  {
    name: "sheets_export",
    keywords: "导出 xlsx",
    label: "导出表格",
    description: "导出为 xlsx/csv/tsv/html/json 并返回下载接口；XLSX 含原生 Excel 图表与透视表。用户要文件或备份时用。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        format: { type: "string", enum: ["xlsx", "csv", "tsv", "html", "json"], description: "导出格式" },
        sheetId: { type: "string", description: "csv/tsv 指定工作表" },
        filename:{type:"string",description:"需保存副本时指定 .xlsx 文件名，不含路径。"},
      },
      required: ["id", "format"],
    },
    execute: async (context, args) => {
      try {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const row = svc.getSheetRow(db, id);
        if (!row) throw new svc.SheetsError(404, "not_found", "表格不存在");
        const format = parameterText(args.format, 20);
        if (!isSheetExportFormat(format)) {
          throw new svc.SheetsError(400, "bad_format", "格式必须是 xlsx/csv/tsv/html/json");
        }
        const workbook = svc.loadWorkbook(row);
        const file = await exportWorkbookFile(workbook, {
          format,
          sheetRef: parameterText(args.sheetId, 80) || undefined,
          title: row.title,
          resolveImage: (url) => readUploadedImageDataUrl(context.store, url)?.dataUrl,
        });
        const name=exportBasename(args.filename,format);
        const copy=!name&&format==="xlsx"?context.saveRequestedCopy?.(row.id,row.revision,file.buffer):undefined;
        const saved=name?writeExportFile(context.store,name,file.buffer).relativePath:copy?.relativePath;
        if(format==="xlsx")context.onOfficeExport?.(row.id,row.revision,"xlsx",copy?.buffer??file.buffer,saved);
        const size = file.buffer.length < 1024 ? `${file.buffer.length} B` : `${(file.buffer.length / 1024).toFixed(1)} KB`;
        const sheetQuery = parameterText(args.sheetId, 80) ? `&sheet=${encodeURIComponent(parameterText(args.sheetId, 80))}` : "";
        const warnings = file.warnings?.length
          ? `\n未写入 ${format.toUpperCase()} 的内容：${file.warnings.slice(0, 3).join("；")}${
              file.warnings.length > 3 ? `；…共 ${file.warnings.length} 条` : ""
            }`
          : "";
        return text(
          `已生成 ${format.toUpperCase()}（${file.filename}，${size}）。${saved?(copy?.reused?"已复用同版副本 ":"已保存副本 ")+saved+"。":""}下载接口：GET /api/office/sheets/${row.id}/export?format=${format}${sheetQuery}（在 Heron 浏览器界面打开即可保存文件）。${warnings}`,
        );
      } catch (error) {
        return text(svc.isSheetsError(error) ? error.message : `导出失败：${messageOf(error)}`, true);
      }
    },
  },
  {
    name: "sheets_duplicate",
    label: "复制表格",
    description: "把表格复制为副本。返回新表格 id 与标题。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "表格 id" } },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const item = svc.duplicateSheet(dbOf(context), parameterText(args.id, 80));
        return `已复制为《${item.title}》（id=${item.id}）。`;
      });
    },
  },
  {
    name: "sheets_trash",
    label: "移入回收站",
    description: "把表格移入回收站（可恢复）。用户说删除但可能反悔时用。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "表格 id" }, expectedRevision: EXPECTED_REVISION_PARAM },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const item = svc.trashSheet(dbOf(context), parameterText(args.id, 80), expectedOf(args));
        return `已把《${item.title}》（id=${item.id}，revision=${item.revision}）移入回收站，可用 sheets_restore 恢复。`;
      });
    },
  },
  {
    name: "sheets_restore",
    label: "恢复表格",
    description: "从回收站恢复表格。返回恢复后的表格 id 与标题。",
    risk: "write",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "表格 id" }, expectedRevision: EXPECTED_REVISION_PARAM },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const item = svc.restoreSheet(dbOf(context), parameterText(args.id, 80), expectedOf(args));
        return `已恢复《${item.title}》（id=${item.id}，revision=${item.revision}）。`;
      });
    },
  },
  {
    name: "sheets_delete",
    label: "彻底删除",
    description: "彻底删除表格，不可恢复。仅在用户明确要求清空时用；返回删除结果。",
    risk: "dangerous",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        force: { type: "boolean", description: "确认彻底删除" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const row = svc.getSheetRow(db, parameterText(args.id, 80));
        if (!row) throw new svc.SheetsError(404, "not_found", "表格不存在");
        const result = svc.deleteSheet(db, row.id, true, expectedOf(args));
        return `已彻底删除《${row.title}》（id=${row.id}），不可恢复${result.deleted ? "" : "（未执行）"}。`;
      });
    },
  },
  {
    name: "sheets_conditional_format",
    label: "条件格式",
    description: "增删改查条件格式：值比较/文本/重复值/数据条/色阶/图标集/排名/公式。返回生效区域。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: { type: "string", description: "工作表 id/名称" },
        action: { type: "string", enum: ["add", "update", "delete", "list"], description: "操作" },
        range: { type: "string", description: "区域" },
        cfId: { type: "string", description: "格式 id" },
        type: {
          type: "string",
          enum: ["cellIs", "textContains", "duplicate", "dataBar", "colorScale", "iconSet", "rank", "custom"],
          description: "规则类型",
        },
        operator: { type: "string" },
        value1: { type: "string", description: "比较值" },
        value2: { type: "string", description: "上限" },
        text: { type: "string", description: "文本" },
        style: { type: "object", description: "命中样式 {bold,color,bg}" },
        min: { type: "string", description: "最小值 auto/数字/10%" },
        max: { type: "string", description: "最大值" },
        mid: { type: "string", description: "色阶中间值" },
        positiveColor: { type: "string", description: "正值色" },
        negativeColor: { type: "string", description: "负值色" },
        colors: { type: "array", items: { type: "string" }, description: "色阶 2/3 个颜色" },
        iconSet: {
          type: "string",
          enum: ["arrows3", "traffic3", "arrows4", "arrows5", "ratings5", "flags3", "traffic4"],
          description: "图标集",
        },
        thresholds: {
          type: "array",
          items: { type: "number" },
          description: "图标阈值",
        },
        thresholdType: { type: "string", enum: ["percent", "number"], description: "阈值口径" },
        direction: { type: "string", enum: ["ltr", "rtl"], description: "数据条方向" },
        barStyle: { type: "string", enum: ["gradient", "solid"], description: "数据条样式" },
        border: { type: "boolean", description: "数据条边框" },
        rank: { type: "number", description: "前/后 N 项（1-100）" },
        rankDirection: { type: "string", enum: ["top", "bottom"], description: "top 或 bottom" },
        percent: { type: "boolean", description: "排名按百分比（前/后 N%）" },
        formula: { type: "string", description: "自定义公式" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "list";
        if (!["add", "update", "delete", "list"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 add / update / delete / list");
        }
        if (action === "list") {
          const payload = svc.listConditionalFormats(db, id, sheetId);
          if (!payload.conditionalFormats.length) return `工作表「${payload.sheetName}」没有条件格式。`;
          const lines = payload.conditionalFormats.map(
            (format) =>
              `- ${format.range}：${format.rules.map((rule) => svc.conditionalRuleSummary(rule)).join("、")}（id=${format.id}）`,
          );
          return `工作表「${payload.sheetName}」共 ${payload.conditionalFormats.length} 条条件格式：\n${lines.join("\n")}`;
        }
        if (action === "delete") {
          const cfId = parameterText(args.cfId, 80);
          if (!cfId) throw new svc.SheetsError(400, "bad_request", "缺少 cfId");
          const payload = svc.deleteConditionalFormat(db, id, sheetId, cfId, expectedOf(args));
          return `已删除条件格式 ${payload.conditionalFormat.range}（id=${cfId}），剩余 ${payload.conditionalFormats.length} 条，revision=${payload.revision}。`;
        }
        const input: Record<string, unknown> = {};
        for (const key of [
          "range",
          "type",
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
        ]) {
          if (args[key] !== undefined) input[key] = args[key];
        }
        // 工具参数里的 min/max/mid 是字符串（auto / 数字 / 10%）；对象形式原样透传。
        if (action === "update") {
          const cfId = parameterText(args.cfId, 80);
          if (!cfId) throw new svc.SheetsError(400, "bad_request", "缺少 cfId");
          const payload = svc.updateConditionalFormat(db, id, sheetId, cfId, input, expectedOf(args));
          return `已更新条件格式 ${payload.conditionalFormat.range}（id=${payload.conditionalFormat.id}，${payload.conditionalFormat.rules.map((rule) => svc.conditionalRuleSummary(rule)).join("、")}，revision=${payload.revision}）。`;
        }
        const payload = svc.addConditionalFormat(db, id, sheetId, input, expectedOf(args));
        return `已添加条件格式 ${payload.conditionalFormat.range}（id=${payload.conditionalFormat.id}，${payload.conditionalFormat.rules.map((rule) => svc.conditionalRuleSummary(rule)).join("、")}，revision=${payload.revision}）。`;
      });
    },
  },
  {
    name: "sheets_set_validation",
    label: "数据验证",
    description: "设置/清除/查看数据验证：列表、数值范围、文本长度。返回规则摘要。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: { type: "string", description: "工作表 id/名称" },
        action: { type: "string", enum: ["set", "clear", "list"], description: "操作" },
        range: { type: "string", description: "区域" },
        type: { type: "string", enum: ["list", "number", "textLength"], description: "类型" },
        values: { type: "array", items: { type: "string" }, description: "列表选项" },
        operator: {
          type: "string",
          enum: ["greaterThan", "lessThan", "equal", "between", "notBetween"],
        },
        value1: { type: "number", description: "比较值" },
        value2: { type: "number", description: "上限" },
        message: { type: "string", description: "提示" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "list";
        if (!["set", "clear", "list"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 set / clear / list");
        }
        if (action === "list") {
          const payload = svc.listDataValidations(db, id, sheetId);
          if (!payload.validations.length) return `工作表「${payload.sheetName}」没有数据验证。`;
          const lines = payload.validations.map(
            (validation) => `- ${validation.range}：${svc.validationSummary(validation)}（id=${validation.id}）`,
          );
          return `工作表「${payload.sheetName}」共 ${payload.validations.length} 条数据验证：\n${lines.join("\n")}`;
        }
        if (action === "clear") {
          const range = parameterText(args.range, 100);
          if (!range) throw new svc.SheetsError(400, "bad_request", "清除需要 range");
          const payload = svc.listDataValidations(db, id, sheetId);
          const matched = payload.validations.find(
            (validation) => validation.range.toLowerCase() === range.toLowerCase(),
          );
          if (!matched) throw new svc.SheetsError(404, "not_found", `区域 ${range} 没有数据验证`);
          const removed = svc.deleteDataValidation(db, id, sheetId, matched.id, expectedOf(args));
          return `已清除 ${range} 的数据验证（revision=${removed.revision}）。`;
        }
        const input: Record<string, unknown> = {};
        for (const key of ["range", "type", "values", "operator", "value1", "value2", "message"]) {
          if (args[key] !== undefined) input[key] = args[key];
        }
        const payload = svc.addDataValidation(db, id, sheetId, input, expectedOf(args));
        return `已设置数据验证 ${payload.validation.range}：${svc.validationSummary(payload.validation)}（id=${payload.validation.id}，revision=${payload.revision}）。`;
      });
    },
  },
  {
    name: "sheets_cell_note",
    label: "单元格备注",
    description: "设置/清除/查看单元格备注（批注）。给关键单元格加说明时用；返回备注与所在单元格。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: { type: "string", description: "工作表 id/名称" },
        action: { type: "string", enum: ["set", "clear", "list"], description: "操作" },
        ref: { type: "string", description: "单元格，如 A1" },
        text: { type: "string", description: "备注文本，最多 2000 字" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "list";
        if (!["set", "clear", "list"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 set / clear / list");
        }
        if (action === "list") {
          const payload = svc.listCellNotes(db, id, sheetId);
          if (!payload.notes.length) return `工作表「${payload.sheetName}」没有单元格备注。`;
          const lines = payload.notes
            .slice(0, 50)
            .map((note) => `- ${note.ref}：${note.text.slice(0, 60)}${note.text.length > 60 ? "…" : ""}`);
          return `工作表「${payload.sheetName}」共 ${payload.notes.length} 条备注：\n${lines.join("\n")}`;
        }
        const ref = parameterText(args.ref, 40);
        if (!ref) throw new svc.SheetsError(400, "bad_request", "缺少单元格地址 ref（如 A1）");
        const text = parameterText(args.text, 2_000);
        const payload = svc.setCellNote(db, id, sheetId, ref, { text }, expectedOf(args));
        if (payload.cleared) {
          return `已清除 ${payload.ref} 的备注（工作表「${payload.sheetName}」，剩余 ${payload.notes.length} 条，revision=${payload.revision}）。`;
        }
        return `已设置 ${payload.ref} 的备注（工作表「${payload.sheetName}」，剩余 ${payload.notes.length} 条，revision=${payload.revision}）：${text.slice(0, 60)}${text.length > 60 ? "…" : ""}`;
      });
    },
  },
  {
    name: "sheets_pivot_table",
    label: "数据透视表",
    description:
      "数据透视表：列表/新建/修改/删除/预览/刷新/导出 CSV；行列字段聚合，支持计算字段、字段排序/值筛选/Top N 与多行字段层级展开折叠。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        action: {
          type: "string",
          enum: ["list", "create", "update", "delete", "preview", "refresh", "export"],
        },
        sheetId: { type: "string", description: "工作表 id/名称" },
        pid: { type: "string", description: "透视表 id" },
        name: { type: "string", description: "透视表名称" },
        sourceSheetId: { type: "string", description: "数据源工作表" },
        sourceRange: { type: "string", description: "数据源区域，首行表头" },
        rows: { type: "array", items: { type: "string" }, description: "行字段（1-3）" },
        columns: { type: "array", items: { type: "string" }, description: "列字段（0-2）" },
        values: {
          type: "array",
          items: {
            type: "object",
            properties: {
              field: { type: "string", description: "字段名" },
              aggregate: { type: "string", description: "sum/count/average/min/max" },
            },
            required: ["field", "aggregate"],
          },
        },
        filters: {
          type: "array",
          items: {
            type: "object",
            properties: {
              field: { type: "string" },
              values: { type: "array", items: { type: "string" } },
            },
          },
        },
        calculated: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "列标题兼公式引用名" },
              formula: { type: "string", description: "如 预算-已用 或 SUM(已用)" },
            },
            required: ["label", "formula"],
          },
          description: "计算字段（≤10 个）",
        },
        fieldOptions: {
          type: "object",
          description: "字段设置（≤20 字段）",
          additionalProperties: {
            type: "object",
            properties: {
              sort: { type: "string", enum: ["asc", "desc", "none"], description: "排序（值/显示）" },
              filter: { type: "array", items: { type: "string" }, description: "保留值（≤100）" },
              topN: { type: "number", description: "前 N（1-100，按首值）" },
            },
          },
        },
        expanded: {
          type: "array",
          items: { type: "string" },
          description: "已展开行层级路径（≤200）",
        },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        if (!id) throw new svc.SheetsError(400, "bad_request", "缺少表格 id");
        const action = parameterText(args.action, 20);
        if (!["list", "create", "update", "delete", "preview", "refresh", "export"].includes(action)) {
          throw new svc.SheetsError(
            400,
            "bad_request",
            "action 必须是 list / create / update / delete / preview / refresh / export",
          );
        }
        if (action === "list") {
          const payload = svc.listPivotTables(db, id);
          if (!payload.total) return "还没有数据透视表。可用 action=create 指定 sourceRange 创建。";
          return `共 ${payload.total} 个数据透视表：\n${payload.pivotTables.map(pivotSummaryLine).join("\n")}`;
        }
        const hostSheetId = parameterText(args.sheetId, 80);
        if (action === "create") {
          const sourceRange = parameterText(args.sourceRange, 200);
          if (!sourceRange) {
            throw new svc.SheetsError(
              400,
              "bad_request",
              "缺少 sourceRange（数据源区域，首行必须是表头，如 A1:D100）",
            );
          }
          const location = svc.createPivotTable(
            db,
            id,
            {
              ...(hostSheetId ? { sheetId: hostSheetId } : {}),
              ...(args.name !== undefined ? { name: args.name } : {}),
              source: { sheetId: parameterText(args.sourceSheetId, 80) || hostSheetId, range: sourceRange },
              ...(args.rows !== undefined ? { rows: args.rows } : {}),
              ...(args.columns !== undefined ? { columns: args.columns } : {}),
              ...(args.values !== undefined ? { values: args.values } : {}),
              ...(args.filters !== undefined ? { filters: args.filters } : {}),
              ...(args.calculated !== undefined ? { calculated: args.calculated } : {}),
              ...(args.fieldOptions !== undefined ? { fieldOptions: args.fieldOptions } : {}),
              ...(args.expanded !== undefined ? { expanded: args.expanded } : {}),
            },
            expectedOf(args),
          );
          const preview = svc.previewPivotTable(db, id, location.pivotTable.id);
          return `已创建${pivotSummaryLine(location).replace(/^- /, "")}，revision=${location.revision}\n${pivotPreviewText(preview)}`;
        }
        const pivotId = parameterText(args.pid, 80);
        if (!pivotId) throw new svc.SheetsError(400, "bad_request", "缺少透视表 id（pid）");
        if (action === "update") {
          const patch: Record<string, unknown> = {};
          for (const key of ["name", "rows", "columns", "values", "filters", "calculated", "fieldOptions", "expanded"]) {
            if (args[key] !== undefined) patch[key] = args[key];
          }
          if (hostSheetId) patch.sheetId = hostSheetId;
          const sourceRange = parameterText(args.sourceRange, 200);
          const sourceSheetId = parameterText(args.sourceSheetId, 80);
          if (sourceRange) {
            patch.source = {
              ...(sourceSheetId ? { sheetId: sourceSheetId } : {}),
              range: sourceRange,
            };
          } else if (sourceSheetId) {
            patch.source = { sheetId: sourceSheetId, range: "" };
          }
          const location = svc.updatePivotTable(db, id, pivotId, patch, expectedOf(args));
          const preview = svc.previewPivotTable(db, id, location.pivotTable.id);
          return `已更新${pivotSummaryLine(location).replace(/^- /, "")}，revision=${location.revision}\n${pivotPreviewText(preview)}`;
        }
        if (action === "delete") {
          const payload = svc.deletePivotTable(db, id, pivotId, expectedOf(args));
          return `已删除数据透视表《${payload.pivotTable.name}》（工作表「${payload.sheetName}」，剩余 ${payload.remaining} 个，revision=${payload.revision}）。`;
        }
        if (action === "preview") {
          return pivotPreviewText(svc.previewPivotTable(db, id, pivotId));
        }
        if (action === "refresh") {
          const payload = svc.refreshPivotTable(db, id, pivotId, expectedOf(args));
          return `已刷新${pivotSummaryLine(payload).replace(/^- /, "")}（计算时间 ${payload.refreshedAt}，结果 ${payload.matrix.meta.rowGroups} 行，revision=${payload.revision}）\n${pivotPreviewText(payload)}`;
        }
        const file = svc.exportPivotCsv(db, id, pivotId);
        const size = file.buffer.length < 1024 ? `${file.buffer.length} B` : `${(file.buffer.length / 1024).toFixed(1)} KB`;
        return `已生成透视结果 CSV（${file.filename}，${size}，${file.matrix.rowKeys.length} 行 × ${file.matrix.colKeys.length} 列）。下载接口：GET /api/office/sheets/${id}/pivot-tables/${pivotId}/export?format=csv（在 Heron 浏览器界面打开即可保存文件）。`;
      });
    },
  },
  {
    name: "sheets_sparkline",
    label: "迷你图",
    description: "增删查单元格迷你图（折线/柱形/胜负）。给趋势列加可视化时用；返回宿主与数据源。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        action: { type: "string", enum: ["list", "set", "delete"], description: "操作" },
        ref: { type: "string", description: "宿主单元格，如 A10" },
        sourceRange: { type: "string", description: "本表单行/单列数据源，如 B2:B10" },
        type: { type: "string", enum: ["line", "column", "winloss"], description: "折线/柱形/胜负" },
        color: { type: "string", description: "线条颜色，如 #c00" },
        showMarkers: { type: "boolean", description: "显示数据点" },
        sparklineId: { type: "string", description: "迷你图 id 或宿主单元格" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "list";
        if (!["list", "set", "delete"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 list / set / delete");
        }
        if (action === "list") {
          const payload = svc.listSparklines(db, id, sheetId);
          if (!payload.sparklines.length) return `工作表「${payload.sheetName}」没有迷你图。`;
          const typeLabel: Record<string, string> = { line: "折线", column: "柱形", winloss: "胜负" };
          const lines = payload.sparklines.map(
            (sparkline) =>
              `- ${sparkline.ref} ← ${sparkline.sourceRange}（${typeLabel[sparkline.type] ?? sparkline.type}${sparkline.color ? `，${sparkline.color}` : ""}，id=${sparkline.id}）`,
          );
          return `工作表「${payload.sheetName}」共 ${payload.sparklines.length} 个迷你图：\n${lines.join("\n")}`;
        }
        if (action === "delete") {
          const target = parameterText(args.sparklineId, 80) || parameterText(args.ref, 40);
          if (!target) throw new svc.SheetsError(400, "bad_request", "删除需要 sparklineId 或 ref");
          const payload = svc.deleteSparkline(db, id, sheetId, target, expectedOf(args));
          return `已删除迷你图 ${payload.removed.ref}（数据源 ${payload.removed.sourceRange}），剩余 ${payload.sparklines.length} 个，revision=${payload.revision}。`;
        }
        const input: Record<string, unknown> = {};
        for (const key of ["ref", "sourceRange", "type", "color", "showMarkers"]) {
          if (args[key] !== undefined) input[key] = args[key];
        }
        const payload = svc.setSparkline(db, id, sheetId, input, expectedOf(args));
        return `已${payload.updated ? "更新" : "添加"}迷你图 ${payload.sparkline.ref} ← ${payload.sparkline.sourceRange}（${payload.sparkline.type}，revision=${payload.revision}）。`;
      });
    },
  },
  {
    name: "sheets_filter_view",
    label: "筛选视图",
    description: "增删改查并应用命名筛选视图（支持多列 AND/OR 条件）；应用视图不改动原筛选。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: SHEET_PARAM,
        action: { type: "string", enum: ["list", "create", "update", "delete", "apply", "clear"], description: "操作" },
        viewId: { type: "string", description: "筛选视图 id" },
        name: { type: "string", description: "视图名称" },
        range: { type: "string", description: "筛选数据区域，如 A1:D100" },
        column: { type: "number", description: "筛选列号（1 起）" },
        values: { type: "array", items: { type: "string" }, description: "显示的值" },
        hideEmpty: { type: "boolean", description: "隐藏空值行" },
        text: {
          type: "object",
          properties: {
            operator: { type: "string", description: "contains/notContains/…" },
            value: { type: "string", description: "文本内容" },
          },
          description: "文本筛选条件",
        },
        conditions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              column: { type: "number", description: "列号（1 起）" },
              values: { type: "array", items: { type: "string" } },
              text: { type: "object" },
              hideEmpty: { type: "boolean" },
            },
            required: ["column"],
          },
          description: "多列条件（≤10 个，列号 1 起）",
        },
        logic: { type: "string", enum: ["and", "or"], description: "条件逻辑" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "list";
        if (!["list", "create", "update", "delete", "apply", "clear"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 list / create / update / delete / apply / clear");
        }
        if (action === "list") {
          const payload = svc.listFilterViews(db, id, sheetId);
          if (!payload.filterViews.length) return `工作表「${payload.sheetName}」没有筛选视图。`;
          const active = payload.activeFilterViewId;
          const lines = payload.filterViews.map(
            (view) =>
              `- 《${view.name}》id=${view.id}，${describeSheetFilter(view.filter)}${view.id === active ? "（已应用）" : ""}`,
          );
          return `工作表「${payload.sheetName}」共 ${payload.filterViews.length} 个筛选视图：\n${lines.join("\n")}`;
        }
        if (action === "create" || action === "update") {
          const name = parameterText(args.name, 60);
          const filterInput: Record<string, unknown> = {};
          for (const key of ["range", "values", "hideEmpty", "text", "logic"]) {
            if (args[key] !== undefined) filterInput[key] = args[key];
          }
          if (args.column !== undefined) filterInput.column = Math.max(0, Number(args.column) - 1);
          // Batch 12：多列条件（工具参数列号 1 起，写入模型转 0 起）。
          if (Array.isArray(args.conditions)) {
            filterInput.conditions = args.conditions.slice(0, 10).map((item) => {
              const condition = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
              const column = Math.max(0, Number(condition.column) - 1);
              return {
                ...(condition.column !== undefined ? { column: Number.isFinite(column) ? column : 0 } : {}),
                ...(condition.values !== undefined ? { values: condition.values } : {}),
                ...(condition.text !== undefined ? { text: condition.text } : {}),
                ...(condition.hideEmpty !== undefined ? { hideEmpty: condition.hideEmpty } : {}),
              };
            });
          }
          if (action === "create") {
            if (!name) throw new svc.SheetsError(400, "bad_request", "创建筛选视图需要 name");
            const payload = svc.createFilterView(
              db,
              id,
              sheetId,
              { ...filterInput, name, filter: filterInput },
              expectedOf(args),
            );
            return `已创建筛选视图《${payload.filterView.name}》（id=${payload.filterView.id}，${describeSheetFilter(payload.filterView.filter)}，工作表「${payload.sheetName}」，revision=${payload.revision}）。可用 action=apply 应用。`;
          }
          const viewId = parameterText(args.viewId, 80);
          if (!viewId) throw new svc.SheetsError(400, "bad_request", "更新需要 viewId");
          const patch: Record<string, unknown> = {};
          if (name) patch.name = name;
          if (Object.keys(filterInput).length) patch.filter = filterInput;
          if (!Object.keys(patch).length) {
            throw new svc.SheetsError(
              400,
              "bad_request",
              "更新需要 name 或筛选条件（range/column/values/hideEmpty/text/conditions/logic）",
            );
          }
          const payload = svc.updateFilterView(db, id, sheetId, viewId, patch, expectedOf(args));
          return `已更新筛选视图《${payload.filterView.name}》（id=${payload.filterView.id}，${describeSheetFilter(payload.filterView.filter)}，revision=${payload.revision}）。`;
        }
        if (action === "delete") {
          const viewId = parameterText(args.viewId, 80);
          if (!viewId) throw new svc.SheetsError(400, "bad_request", "删除需要 viewId");
          const payload = svc.deleteFilterView(db, id, sheetId, viewId, expectedOf(args));
          return `已删除筛选视图《${payload.filterView.name}》，剩余 ${payload.filterViews.length} 个，revision=${payload.revision}。`;
        }
        if (action === "apply") {
          const viewId = parameterText(args.viewId, 80);
          if (!viewId) throw new svc.SheetsError(400, "bad_request", "应用需要 viewId");
          const payload = svc.applyFilterView(db, id, sheetId, viewId, expectedOf(args));
          return `已应用筛选视图《${payload.filterView.name}》（id=${payload.filterView.id}，${describeSheetFilter(payload.activeFilter)}，revision=${payload.revision}）。用 action=clear 退出视图。`;
        }
        const payload = svc.clearFilterView(db, id, sheetId, expectedOf(args));
        return `已退出筛选视图，恢复工作表原筛选状态（工作表「${payload.sheetName}」，revision=${payload.revision}）。`;
      });
    },
  },
];

/**
 * 批量 2：图表类型标签（工具输出用）。
 */
const CHART_TYPE_LABELS: Record<string, string> = {
  bar: "条形图",
  column: "柱状图",
  line: "折线图",
  area: "面积图",
  pie: "饼图",
  scatter: "散点图",
  radar: "雷达图",
  combo: "组合图",
  funnel: "漏斗图",
  gauge: "仪表盘",
  treemap: "树状图",
  bubble: "气泡图",
  waterfall: "瀑布图",
  bullet: "子弹图",
  heatmap: "热力图",
};

function chartSummary(chart: import("./model.js").ChartDef): string {
  const extras: string[] = [];
  if (chart.legend === false) extras.push("无图例");
  if (chart.dataLabels) extras.push("数据标签");
  if (chart.colors?.length) extras.push(`颜色 ${chart.colors.join("、")}`);
  if (chart.colorScale?.length) extras.push(`色阶 ${chart.colorScale.join("→")}`);
  if (chart.stacked) extras.push("堆叠");
  if (chart.showDataTable) extras.push("数据表");
  const trendline = trendlineSummary(chart.trendline);
  if (trendline) extras.push(trendline);
  if (chart.xAxisTitle) extras.push(`X 轴「${chart.xAxisTitle}」`);
  if (chart.yAxisTitle) extras.push(`Y 轴「${chart.yAxisTitle}」`);
  return `${CHART_TYPE_LABELS[chart.type] ?? chart.type}${chart.title ? `「${chart.title}」` : ""}（id=${chart.id}，区域 ${chart.range}${extras.length ? `，${extras.join("，")}` : ""}）`;
}

/** 工具参数里的可选 unlockProtection（显式绕过工作表保护）。 */
function unlockOf(args: Record<string, unknown>): boolean {
  return args.unlockProtection === true;
}

const CHART_EDIT_PARAMS = {
  type: {
    type: "string",
    enum: [
      "bar",
      "column",
      "line",
      "pie",
      "area",
      "scatter",
      "radar",
      "combo",
      "funnel",
      "gauge",
      "treemap",
      "bubble",
      "waterfall",
      "bullet",
      "heatmap",
    ],
    description: "图表类型",
  },
  legend: { type: "boolean" },
  dataLabels: { type: "boolean" },
  colors: { type: "array", items: { type: "string" } },
  colorScale: { type: "array", items: { type: "string" }, description: "热力图色阶 2-3 色" },
  showDataTable: { type: "boolean", description: "显示数据表" },
  trendline: CHART_TRENDLINE_PARAM,
} as const;

SHEET_TOOLS.push(
  {
    name: "sheets_update_chart",
    label: "修改图表",
    description: "修改已有图表：类型/数据区域/标题/颜色/图例/数据标签/坐标轴/位置。调整图表样式时用；返回更新后的配置。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        chartId: { type: "string" },
        range: { type: "string" },
        title: { type: "string" },
        ...CHART_EDIT_PARAMS,
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "chartId"],
    },
    execute(context, args) {
      return run(() => {
        const input: Record<string, unknown> = {};
        for (const key of [
          "type",
          "range",
          "title",
          "legend",
          "dataLabels",
          "colors",
          "colorScale",
          "xAxisTitle",
          "yAxisTitle",
          "stacked",
          "showDataTable",
          "trendline",
          "position",
        ]) {
          if (args[key] !== undefined) input[key] = args[key];
        }
        if (!Object.keys(input).length) {
          throw new svc.SheetsError(400, "bad_request", "请至少提供一个要修改的字段（type/range/title/legend/colors…）");
        }
        const chart = svc.updateChart(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.chartId, 80),
          input,
          expectedOf(args),
        );
        return `已更新图表：${chartSummary(chart)}，revision=${chart.revision}。`;
      });
    },
  },
  {
    name: "sheets_protect",
    label: "工作表保护",
    description: "设置/解除/查看工作表保护与密码（structure 禁改结构，range 仅允许编辑指定区域）。返回保护状态。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        sheetId: { type: "string" },
        action: { type: "string", enum: ["set", "clear", "status", "unlock"] },
        mode: { type: "string", enum: ["structure", "range"] },
        ranges: { type: "array", items: { type: "string" } },
        password: { type: "string", description: "保护密码（4-64 字）" },
        currentPassword: { type: "string", description: "已有密码时提供" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "status";
        if (!["set", "clear", "status", "unlock"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 set / clear / status / unlock");
        }
        if (action === "status") {
          const status = svc.sheetProtectionStatus(db, id, sheetId);
          return svc.protectionStatusText(status) + `\nrevision=${status.revision}`;
        }
        if (action === "unlock") {
          const result = svc.unlockSheet(db, id, sheetId, args.password);
          if (!result.passwordRequired) return `工作表「${result.sheetName}」没有设置保护密码，无需解锁（revision=${result.revision}）。`;
          return `已解锁工作表「${result.sheetName}」，10 分钟内写操作有效（token=${result.token?.slice(0, 8)}…，revision=${result.revision}）。`;
        }
        if (action === "clear") {
          // 带密码的保护：先解锁再解除（等价于前端「解锁后解除保护」）。
          if (args.password !== undefined) svc.unlockSheet(db, id, sheetId, args.password);
          const payload = svc.clearSheetProtection(db, id, sheetId, expectedOf(args), {
            unlockProtection: svc.hasActiveUnlock(sheetId),
          });
          return `${svc.protectionStatusText(payload)}\n工作表「${payload.sheetName}」的保护已解除（revision=${payload.revision}）。`;
        }
        const payload = svc.setSheetProtection(
          db,
          id,
          sheetId,
          {
            mode: args.mode,
            ranges: args.ranges,
            message: args.message,
            locked: args.locked,
            password: args.password,
            currentPassword: args.currentPassword,
          },
          expectedOf(args),
        );
        return `${svc.protectionStatusText(payload)}\nrevision=${payload.revision}。带密码的表写入前需 action=unlock 解锁。`;
      });
    },
  },
  {
    name: "sheets_sheet_copy",
    label: "复制工作表",
    description: "复制工作表（含内容/样式/图表/透视表/隐藏分组）或隐藏/显示工作表。复制子表或整理标签时用；返回新表 id。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        sheetId: { type: "string", description: "工作表 id" },
        action: { type: "string", enum: ["copy", "hide", "show"], description: "复制/隐藏/显示" },
        name: { type: "string", description: "副本名称（可选）" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "copy";
        if (!["copy", "hide", "show"].includes(action)) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 copy / hide / show");
        }
        if (action === "copy") {
          const result = svc.copyTab(db, id, sheetId, { name: args.name }, expectedOf(args));
          return `已复制工作表「${result.workbook.sheets.find((sheet) => sheet.id === result.sourceSheetId)?.name ?? ""}」为「${result.sheet.name}」（id=${result.sheet.id}），当前共 ${result.workbook.sheets.length} 个工作表，revision=${result.revision}。`;
        }
        const sheet = svc.updateTab(db, id, sheetId, { hidden: action === "hide" }, expectedOf(args));
        return `工作表「${sheet.name}」已${action === "hide" ? "隐藏（仍参与公式/导出，可用 show 恢复）" : "显示"}（revision=${sheet.revision}）。`;
      });
    },
  },
  {
    name: "sheets_image",
    label: "表格图片",
    description: "单元格图片与浮动图片：列表/设置单元格图片/删除/新增浮动图片/删除浮动图片。给表格加 Logo 或图示时用。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        sheetId: { type: "string" },
        action: {
          type: "string",
          enum: ["list", "set-cell", "delete-cell", "set-floating", "delete-floating"],
        },
        ref: { type: "string" },
        imageId: { type: "string" },
        url: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        w: { type: "number" },
        h: { type: "number" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const sheetId = parameterText(args.sheetId, 80);
        const action = parameterText(args.action, 20) || "list";
        if (!["list", "set-cell", "delete-cell", "set-floating", "delete-floating"].includes(action)) {
          throw new svc.SheetsError(
            400,
            "bad_request",
            "action 必须是 list / set-cell / delete-cell / set-floating / delete-floating",
          );
        }
        if (action === "list") {
          const payload = svc.listSheetImages(db, id, sheetId);
          const lines: string[] = [];
          for (const image of payload.cellImages) {
            lines.push(`- 单元格图片 ${image.ref}${image.width ? ` ${image.width}×${image.height ?? "auto"}` : ""}（${image.mode}，id=${image.id}）`);
          }
          for (const image of payload.floatingImages) {
            lines.push(`- 浮动图片 (${image.x},${image.y}) ${image.w}×${image.h} id=${image.id}`);
          }
          return lines.length
            ? `工作表「${payload.sheetName}」共 ${payload.cellImages.length} 张单元格图片 / ${payload.floatingImages.length} 张浮动图片：\n${lines.join("\n")}\nrevision=${payload.revision}。`
            : `工作表「${payload.sheetName}」没有图片（revision=${payload.revision}）。`;
        }
        if (action === "delete-cell") {
          const target = parameterText(args.imageId, 80) || parameterText(args.ref, 40);
          if (!target) throw new svc.SheetsError(400, "bad_request", "删除单元格图片需要 imageId 或 ref");
          const payload = svc.deleteCellImage(db, id, sheetId, target, expectedOf(args));
          return `已删除单元格图片 ${payload.removed.ref}，剩余 ${payload.cellImages.length} 张单元格图片（revision=${payload.revision}）。`;
        }
        if (action === "delete-floating") {
          const imageId = parameterText(args.imageId, 80);
          if (!imageId) throw new svc.SheetsError(400, "bad_request", "删除浮动图片需要 imageId");
          const payload = svc.deleteFloatingImage(db, id, sheetId, imageId, expectedOf(args));
          return `已删除浮动图片 ${payload.removed.id}，剩余 ${payload.floatingImages.length} 张（revision=${payload.revision}）。`;
        }
        const url = parameterText(args.url, 1_000_000);
        if (!url) throw new svc.SheetsError(400, "bad_request", "缺少图片地址 url（data:image 或 /api/office/files/…）");
        if (action === "set-cell") {
          const payload = svc.setCellImage(
            db,
            id,
            sheetId,
            {
              id: args.imageId,
              ref: args.ref,
              url,
              width: args.width,
              height: args.height,
              mode: args.mode,
            },
            expectedOf(args),
          );
          return `已${payload.updated ? "更新" : "添加"} ${payload.cellImage.ref} 的单元格图片（id=${payload.cellImage.id}，共 ${payload.cellImages.length} 张，revision=${payload.revision}）。`;
        }
        const payload = svc.setFloatingImage(
          db,
          id,
          sheetId,
          {
            id: args.imageId,
            url,
            x: args.x,
            y: args.y,
            w: args.w,
            h: args.h,
          },
          expectedOf(args),
        );
        return `已${payload.updated ? "更新" : "添加"}浮动图片（id=${payload.floatingImage.id}，(x,y)=(${payload.floatingImage.x},${payload.floatingImage.y})，${payload.floatingImage.w}×${payload.floatingImage.h}，revision=${payload.revision}）。`;
      });
    },
  },
  {
    name: "sheets_transform",
    label: "数据工具",
    description: "分列（按分隔符/固定宽度把一列拆成多列）与删除重复项（按列组合保留首行）。清洗数据时用；返回结果区域与预览。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        sheetId: { type: "string" },
        action: { type: "string", enum: ["split", "dedupe"] },
        range: { type: "string", description: "源区域，如 A2:A20" },
        delimiter: { type: "string" },
        widths: { type: "array", items: { type: "number" } },
        columns: { type: "array", items: { type: "number" } },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "sheetId", "action", "range"],
    },
    execute(context, args) {
      return run(() => {
        const input: Record<string, unknown> = { action: args.action };
        for (const key of ["range", "delimiter", "separator", "mode", "widths", "target", "trim", "columns", "header"]) {
          if (args[key] !== undefined) input[key] = args[key];
        }
        input.unlockProtection = unlockOf(args);
        const result = svc.transformSheet(
          dbOf(context),
          parameterText(args.id, 80),
          parameterText(args.sheetId, 80),
          input,
          expectedOf(args),
        );
        const head = result.preview
          .slice(0, 5)
          .map((line) => line.join(" | "))
          .join("\n");
        if (result.action === "split") {
          return `已把「${result.sheetName}」${result.range} 拆成 ${result.columns} 列（${result.rows} 行，写入 ${result.written} 个单元格，revision=${result.revision}）。\n预览：\n${head}`;
        }
        return `已删除「${result.sheetName}」${result.range} 中的 ${result.deleted} 行重复项，保留 ${result.written} 行数据（结果区域 ${result.range}，revision=${result.revision}）。\n预览：\n${head}`;
      });
    },
  },
);

// ------------------------------------------------- Batch 3 tools

const HISTORY_ACTION_LABELS: Record<string, string> = {
  list: "列表",
  create: "手动存版",
  preview: "预览",
  restore: "恢复",
};

function versionLine(version: svc.SheetVersionSummary): string {
  return `- 《${version.title}》${version.label}（id=${version.id}，${version.createdAt}，${version.sheetCount} 表 / ${version.rowCount} 行 / ${version.colCount} 列 / ${version.cellCount} 单元格，${version.size}B）`;
}

SHEET_TOOLS.push(
  {
    name: "sheets_history",
    label: "历史版本",
    description: "历史版本：列表 / 手动存版 / 预览 / 恢复工作簿内容。改坏或误删内容时找回旧版本；恢复会递增 revision。",
    risk: "write",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        action: { type: "string", enum: ["list", "create", "preview", "restore"], description: "操作" },
        versionId: { type: "string", description: "版本 id（预览/恢复）" },
        label: { type: "string", description: "手动存版标签" },
        expectedRevision: EXPECTED_REVISION_PARAM,
      },
      required: ["id", "action"],
    },
    execute(context, args) {
      return run(() => {
        const db = dbOf(context);
        const id = parameterText(args.id, 80);
        const action = parameterText(args.action, 20);
        if (!HISTORY_ACTION_LABELS[action]) {
          throw new svc.SheetsError(400, "bad_request", "action 必须是 list / create / preview / restore");
        }
        if (action === "list") {
          const payload = svc.listVersions(db, id);
          if (!payload.versions.length) {
            return `表格还没有历史版本（最多保留 ${payload.max} 条；保存内容后会自动生成快照，也可用 action=create 手动存版）。`;
          }
          return `共 ${payload.versions.length} 个历史版本（最多保留 ${payload.max} 条，当前 revision=${payload.revision}）：\n${payload.versions
            .map(versionLine)
            .join("\n")}`;
        }
        const versionId = parameterText(args.versionId, 80);
        if (action === "create") {
          const result = svc.createVersion(db, id, { label: args.label }, expectedOf(args));
          return `已手动存版《${result.version.label}》（id=${result.version.id}，revision=${result.revision}）。`;
        }
        if (!versionId) throw new svc.SheetsError(400, "bad_request", `action=${action} 需要 versionId`);
        if (action === "preview") {
          const preview = svc.previewVersion(db, id, versionId);
          const head = preview.preview
            .slice(0, 8)
            .map((line) => line.join(" | "))
            .join("\n");
          return `版本《${preview.label}》预览（${preview.createdAt}，${preview.sheetCount} 表 / ${preview.cellCount} 单元格，工作表「${preview.previewSheet}」）：\n${head || "（空）"}`;
        }
        const result = svc.restoreVersion(db, id, versionId, expectedOf(args));
        return `已恢复到版本《${result.version.label}》（${result.version.createdAt}），revision=${result.revision}；恢复前内容已存为备份 id=${result.backupId}。`;
      });
    },
  },
  {
    name: "sheets_formula_audit",
    label: "公式校验",
    description: "公式校验：扫描所有公式，报告语法错误、未知函数、缺失工作表与 #REF! 等错误值。检查公式正确性时用。",
    risk: "read",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "表格 id" },
        action: { type: "string", enum: ["run"], description: "固定 run" },
      },
      required: ["id"],
    },
    execute(context, args) {
      return run(() => {
        const result = auditFormulas(dbOf(context), parameterText(args.id, 80));
        const lines = result.issues
          .slice(0, 30)
          .map(
            (issue) =>
              `- ${issue.sheetName}!${issue.ref} ${issue.formula} → ${issue.message}`,
          );
        const more = result.issues.length > 30 ? `\n…（另有 ${result.issues.length - 30} 个问题）` : "";
        return `${formulaAuditSummary(result)}${lines.length ? `\n${lines.join("\n")}${more}` : ""}`;
      });
    },
  },
);

// ------------------------------------------------ comment threads（Batch 6）

const COMMENT_ACTION_LABELS: Record<string, string> = {
  list: "列表",
  create: "新建",
  reply: "回复",
  resolve: "解决",
  delete: "删除",
};

function commentThreadLine(thread: svc.SheetCommentThread): string {
  const status = thread.resolved ? "已解决" : "未解决";
  const author = thread.author || "我";
  const body = thread.body.length > 60 ? `${thread.body.slice(0, 60)}…` : thread.body;
  const replies = thread.replies.length ? `；${thread.replies.length} 条回复` : "";
  const attachmentCount = thread.attachments?.length ?? 0;
  const attachments = attachmentCount ? `；图片 ${attachmentCount} 张` : "";
  return `- id=${thread.id} ${thread.tabName ?? "?"}!${thread.ref} [${status}] ${author}（${thread.createdAt}）${body}${replies}${attachments}`;
}

SHEET_TOOLS.push({
  name: "sheets_comment",
  label: "单元格评论",
  description: "单元格/区域评论线程：列表/新建/回复/解决/删除（可按未解决筛选），评论与回复支持图片附件。",
  risk: "write",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "表格 id" },
      action: {
        type: "string",
        enum: ["list", "create", "reply", "resolve", "delete"],
        description: "操作",
      },
      sheetId: { type: "string", description: "工作表 id/名称" },
      ref: { type: "string", description: "单元格或区域，如 A1 / A1:C3" },
      body: { type: "string", description: "评论正文，最多 4000 字" },
      commentId: { type: "string", description: "根评论 id" },
      parentId: { type: "string", description: "父评论 id（回复用）" },
      resolved: { type: "boolean", description: "true 解决 / false 重新打开" },
      author: { type: "string", description: "作者名，默认「我」" },
      attachments: {
        type: "array",
        items: { type: "string" },
        description: "可选：图片 URL（≤4 张）",
      },
      unresolved: { type: "boolean", description: "列表只返回未解决" },
      expectedRevision: EXPECTED_REVISION_PARAM,
    },
    required: ["id", "action"],
  },
  execute(context, args) {
    return run(() => {
      const db = dbOf(context);
      const id = parameterText(args.id, 80);
      if (!id) throw new svc.SheetsError(400, "bad_request", "缺少表格 id");
      const action = parameterText(args.action, 20);
      if (!COMMENT_ACTION_LABELS[action]) {
        throw new svc.SheetsError(400, "bad_request", "action 必须是 list / create / reply / resolve / delete");
      }
      const sheetId = parameterText(args.sheetId, 80);
      const commentId = parameterText(args.commentId, 80);
      const bodyText = parameterText(args.body, 4_200);
      if (action === "list") {
        const payload = svc.listSheetComments(db, id, {
          tabRef: sheetId || undefined,
          ref: args.ref,
          resolved: args.unresolved === true ? false : undefined,
        });
        const scope = payload.tabName ? `工作表「${payload.tabName}」` : "整个表格";
        const suffix = args.unresolved === true ? "未解决的评论" : "评论";
        if (!payload.comments.length) {
          return `${scope}没有${suffix}（上限 ${payload.max} 条，revision=${payload.revision}）。`;
        }
        const lines = payload.comments.slice(0, 30).map(commentThreadLine);
        const more = payload.comments.length > 30 ? `\n…（另有 ${payload.comments.length - 30} 个线程）` : "";
        const protection = payload.protection?.active
          ? `\n（工作表当前受${payload.protection.mode === "structure" ? "结构" : "区域"}保护：评论是独立标注，不修改单元格内容，因此仍可编辑。）`
          : "";
        return `${scope}共 ${payload.threads} 个评论线程（${payload.unresolved} 个未解决、${payload.replies} 条回复，上限 ${payload.max} 条，revision=${payload.revision}）：\n${lines.join("\n")}${more}${protection}`;
      }
      if (action === "create") {
        if (!sheetId) throw new svc.SheetsError(400, "bad_request", "action=create 需要 sheetId（工作表 id/名称）");
        if (!parameterText(args.ref, 100)) throw new svc.SheetsError(400, "bad_request", "action=create 需要 ref（如 A1）");
        const result = svc.addSheetComment(
          db,
          id,
          { sheetId, ref: args.ref, body: args.body, author: args.author, attachments: args.attachments },
          expectedOf(args),
          context.store,
        );
        const attachmentCount = result.comment.attachments?.length ?? 0;
        return `已在 ${result.comment.tabName ?? "工作表"}!${result.comment.ref} 添加评论（作者 ${result.comment.author}${attachmentCount ? `，图片附件 ${attachmentCount} 张` : ""}，评论总数 ${result.total}，未解决线程 ${result.unresolved}，revision=${result.revision}）：${result.comment.body.slice(0, 80)}${result.comment.body.length > 80 ? "…" : ""}`;
      }
      if (action === "reply") {
        const parentId = parameterText(args.parentId, 80) || commentId;
        if (!parentId) throw new svc.SheetsError(400, "bad_request", "action=reply 需要 parentId（根评论 id）");
        if (!bodyText) throw new svc.SheetsError(400, "bad_request", "action=reply 需要 body");
        const result = svc.addSheetComment(
          db,
          id,
          { parentId, body: args.body, author: args.author, attachments: args.attachments },
          expectedOf(args),
          context.store,
        );
        const attachmentCount = result.comment.attachments?.length ?? 0;
        return `已回复 ${result.comment.tabName ?? "工作表"}!${result.comment.ref} 的评论线程 ${parentId}（作者 ${result.comment.author}${attachmentCount ? `，图片附件 ${attachmentCount} 张` : ""}，评论总数 ${result.total}，未解决线程 ${result.unresolved}，revision=${result.revision}）。`;
      }
      if (!commentId) throw new svc.SheetsError(400, "bad_request", `action=${action} 需要 commentId（根评论 id）`);
      if (action === "resolve") {
        const resolved = typeof args.resolved === "boolean" ? args.resolved : true;
        const result = svc.updateSheetComment(db, id, commentId, { resolved }, expectedOf(args));
        return `评论线程 ${commentId} 已${resolved ? "标记为已解决" : "重新打开"}（${result.comment.tabName ?? "工作表"}!${result.comment.ref}，未解决线程 ${result.unresolved}，revision=${result.revision}）。`;
      }
      const result = svc.deleteSheetComment(db, id, commentId, expectedOf(args));
      return `已删除评论 ${commentId}${result.deletedReplies ? ` 及 ${result.deletedReplies} 条回复` : ""}（剩余 ${result.total} 条，未解决线程 ${result.unresolved}，revision=${result.revision}）。`;
    });
  },
});

// ------------------------------------------------- Batch 10 tools

SHEET_TOOLS.push({
  name: "sheets_clean",
  label: "清洗数据",
  description: "确定性清洗区域文本：空格/不可见字符/全角/数字文本/日期，不调用模型；返回变更统计与前后预览。",
  risk: "write",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "表格 id" },
      sheetId: SHEET_PARAM,
      range: RANGE_PARAM,
      percent: { type: "boolean", description: "百分比文本转小数" },
      expectedRevision: EXPECTED_REVISION_PARAM,
    },
    required: ["id", "sheetId", "range"],
  },
  execute(context, args) {
    return run(() => {
      const result = svc.cleanRangeOp(
        dbOf(context),
        parameterText(args.id, 80),
        parameterText(args.sheetId, 80),
        { range: args.range, percent: args.percent },
        expectedOf(args),
      );
      if (!result.cellsChanged) {
        return `「${result.sheetName}」${result.range} 没有需要清洗的内容（检查 ${result.skipped} 个单元格被跳过，revision=${result.revision} 未变化）。`;
      }
      const preview = result.preview
        .slice(0, 8)
        .map((change) => `${change.ref}: ${JSON.stringify(change.before)} → ${JSON.stringify(change.after)}`)
        .join("\n");
      const more = result.previewTruncated > 0 ? `\n…（另有 ${result.previewTruncated} 个变更未列出）` : "";
      return `已清洗「${result.sheetName}」${result.range}：${svc.cleanSummary(result)}，跳过 ${result.skipped} 个非文本/公式/错误单元格${result.percent ? "，百分比文本已转小数" : ""}，revision=${result.revision}。\n${preview}${more}`;
    });
  },
});

// ------------------------------------------------- Batch 12 tools

SHEET_TOOLS.push({
  name: "sheets_ai_format",
  label: "AI 条件格式",
  description: "批量应用条件格式建议（≤10 条，区域+规则），写操作带 protection 校验与 expectedRevision。",
  risk: "write",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "表格 id" },
      sheetId: SHEET_PARAM,
      rules: {
        type: "array",
        items: {
          type: "object",
          properties: {
            range: { type: "string", description: "应用区域，如 B2:B100" },
            rule: {
              type: "object",
              description: "规则对象 {type,operator,…}",
            },
            reason: { type: "string", description: "建议原因（可选）" },
          },
          required: ["range", "rule"],
        },
        description: "建议列表",
      },
      expectedRevision: EXPECTED_REVISION_PARAM,
    },
    required: ["id", "sheetId", "rules"],
  },
  execute(context, args) {
    return run(() => {
      const result = svc.applyConditionalFormatSuggestions(
        dbOf(context),
        parameterText(args.id, 80),
        parameterText(args.sheetId, 80),
        { rules: args.rules, unlockProtection: args.unlockProtection },
        expectedOf(args),
      );
      const lines = result.applied
        .slice(0, 10)
        .map(
          (format) =>
            `- ${format.range}：${format.rules.map((rule) => svc.conditionalRuleSummary(rule)).join("、")}`,
        );
      const skipped = result.skipped ? `，跳过 ${result.skipped} 条非法建议` : "";
      return `已对工作表「${result.sheetName}」应用 ${result.applied.length} 条条件格式${skipped}，当前共 ${result.conditionalFormats.length} 条，revision=${result.revision}。\n${lines.join("\n")}`;
    });
  },
});

/** 工具数量常量（测试/文档用）。 */
export const SHEET_TOOL_COUNT = SHEET_TOOLS.length;
