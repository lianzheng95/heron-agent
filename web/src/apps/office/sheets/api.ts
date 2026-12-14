/**
 * 在线表格前端 API 客户端。
 *
 * 复用套件共享的 `officeGet/officePost/officePatch`（它们已经带上 `x-user` 身份头与
 * 统一错误形状），只补充表格专用的端点和类型；DELETE 需要带 `if-match` 时自己包一层
 * `request`（乐观并发 revision，Round 5）。
 */
import { getCurrentUser, request } from "../../../api";
import { parseContentDispositionFilename } from "../../../download-filename";
import { officeGet, officePatch, officePost, officeUrl } from "../api";
import type {
  ApplyConditionalFormatsPayload,
  CellImage,
  ChartDef,
  CleanRangePayload,
  CommentMutationPayload,
  ConditionalFormat,
  ConditionalFormatRule,
  DataValidation,
  DeleteCommentPayload,
  FilterView,
  FindHit,
  FindOptions,
  FloatingImage,
  FormulaAuditPayload,
  PivotAggregate,
  PivotFieldOption,
  PivotFilterField,
  PivotPreviewPayload,
  PivotTableLocation,
  PivotValueField,
  PrintPreviewPayload,
  PrintSetup,
  RangePayload,
  SheetCommentAttachment,
  SheetCommentsPayload,
  SheetFilter,
  SheetGroup,
  SheetItemSummary,
  SheetNote,
  SheetProtection,
  SheetAiRequest,
  SheetAiResponse,
  SheetTab,
  SheetTableRange,
  SheetVersionListPayload,
  SheetVersionPreview,
  SheetVersionSummary,
  SparklineDef,
  SparklineType,
  SuggestedChart,
  SuggestedConditionalFormatRule,
  WorkbookContent,
  WorkbookPayload,
  WritePayload,
} from "./types";

const base = "/sheets";

/**
 * Batch 5：密码保护的工作表解锁后，把 unlockToken 带到后续写请求的
 * `X-Sheet-Unlock` 头（服务端 10 分钟有效）。模块级状态：同一次页面会话内生效。
 */
let sheetUnlockToken: string | null = null;

export function setSheetUnlockToken(token: string | null): void {
  sheetUnlockToken = token;
}

function unlockHeaders(): Record<string, string> {
  return sheetUnlockToken ? { "x-sheet-unlock": sheetUnlockToken } : {};
}

function itemPath(id: string): string {
  return `${base}/${encodeURIComponent(id)}`;
}

/**
 * 乐观并发：写请求带 `expectedRevision`（body 字段；DELETE 用 `if-match` 头）。
 * 版本过期时服务端返回 409，由 `isRevisionConflictError` 识别后刷新工作簿。
 */
function expectedBody(expected?: number): { expectedRevision?: number } {
  return expected === undefined ? {} : { expectedRevision: expected };
}

function expectedHeaders(expected?: number): Record<string, string> {
  return expected === undefined ? {} : { "if-match": String(expected) };
}

/** 共享 api.ts 的 officeDelete 不接受 init/headers；DELETE 的 expectedRevision 走 if-match 头。 */
async function officeDeleteWithRevision<T>(path: string, expected?: number): Promise<T> {
  return request<T>(officeUrl(path), {
    method: "DELETE",
    ...(expected === undefined ? {} : { headers: expectedHeaders(expected) }),
  });
}

export interface ListSheetOptions {
  trashed?: boolean;
  folderId?: string;
  query?: string;
  starred?: boolean;
}

export async function listSheetItems(options: ListSheetOptions = {}): Promise<SheetItemSummary[]> {
  const params = new URLSearchParams();
  if (options.trashed) params.set("trashed", "1");
  if (options.folderId) params.set("folder", options.folderId);
  if (options.starred) params.set("starred", "1");
  if (options.query) params.set("q", options.query);
  const suffix = params.size ? `?${params.toString()}` : "";
  const body = await officeGet<{ ok: boolean; items: SheetItemSummary[] }>(`${base}${suffix}`);
  return body.items ?? [];
}

export interface CreateSheetInput {
  title?: string;
  folderId?: string;
  icon?: string;
  template?: string;
  sheets?: Array<{ name: string }>;
}

export async function createSheetItem(input: CreateSheetInput): Promise<SheetItemSummary> {
  const body = await officePost<{ ok: boolean; item: SheetItemSummary }>(base, input);
  return body.item;
}

export async function getSheetItem(id: string, options: { sheet?: string; range?: string } = {}): Promise<WorkbookPayload> {
  const params = new URLSearchParams();
  if (options.sheet) params.set("sheet", options.sheet);
  if (options.range) params.set("range", options.range);
  const suffix = params.size ? `?${params.toString()}` : "";
  return officeGet<WorkbookPayload>(`${itemPath(id)}${suffix}`);
}

export async function patchSheetItem(
  id: string,
  patch: { title?: string; starred?: boolean; folderId?: string | null; icon?: string | null; trashed?: boolean },
  expectedRevision?: number,
): Promise<SheetItemSummary> {
  const body = await officePatch<{ ok: boolean; item: SheetItemSummary }>(itemPath(id), {
    ...patch,
    ...expectedBody(expectedRevision),
  });
  return body.item;
}

/** 整本工作簿保存（自动保存 / 撤销重做都走这一条路径）。 */
export async function updateSheetContent(
  id: string,
  workbook: WorkbookContent,
  expectedRevision?: number,
): Promise<WorkbookPayload> {
  // 密码保护解锁后：写请求带 X-Sheet-Unlock 头（服务端据此刷新会话解锁窗口）。
  return request<WorkbookPayload>(officeUrl(itemPath(id)), {
    method: "PATCH",
    headers: unlockHeaders(),
    body: JSON.stringify({ content: workbook, ...expectedBody(expectedRevision) }),
  });
}

export async function duplicateSheetItem(id: string): Promise<SheetItemSummary> {
  const body = await officePost<{ ok: boolean; item: SheetItemSummary }>(`${itemPath(id)}/duplicate`);
  return body.item;
}

export async function trashSheetItem(id: string, expectedRevision?: number): Promise<{ revision?: number }> {
  return officeDeleteWithRevision<{ revision?: number }>(itemPath(id), expectedRevision);
}

export async function restoreSheetItem(id: string, expectedRevision?: number): Promise<SheetItemSummary> {
  const body = await officePost<{ ok: boolean; item: SheetItemSummary }>(
    `${itemPath(id)}/restore`,
    expectedBody(expectedRevision),
  );
  return body.item;
}

export async function deleteSheetItemForever(id: string, expectedRevision?: number): Promise<{ revision?: number }> {
  return officeDeleteWithRevision<{ revision?: number }>(`${itemPath(id)}?force=1`, expectedRevision);
}

/**
 * 导出表格并返回「未能写入文件的内容」警告。
 *
 * 这里没有复用共享的 `officeDownloadFile`，因为需要读取 `X-Export-Warnings`
 * 响应头（XLSX 不支持写图表/筛选等）；下载行为保持与共享实现一致：
 * 桌面端交给主进程写盘，浏览器端用 blob + <a download>。
 */
export async function exportSheetFile(
  id: string,
  format: string,
  fallbackName: string,
  sheetId?: string,
): Promise<string[]> {
  const params = new URLSearchParams({ format });
  if (sheetId) params.set("sheet", sheetId);
  const user = getCurrentUser();
  const response = await fetch(officeUrl(`${itemPath(id)}/export?${params.toString()}`), {
    headers: user ? { "x-user": encodeURIComponent(user) } : {},
  });
  if (!response.ok) {
    let message = `导出失败（HTTP ${response.status}）`;
    try {
      const parsed = (await response.json()) as { error?: unknown };
      if (typeof parsed?.error === "string") message = parsed.error;
    } catch {
      // 保留默认错误
    }
    throw new Error(message);
  }
  const warnings = decodeExportWarnings(response.headers.get("x-export-warnings"));
  const blob = await response.blob();
  const name = parseContentDispositionFilename(response.headers.get("content-disposition") ?? "", fallbackName);
  if (window.heronDesktop?.saveDownload) {
    await window.heronDesktop.saveDownload(name, await blob.arrayBuffer());
    return warnings;
  }
  const href = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
  return warnings;
}

function decodeExportWarnings(header: string | null): string[] {
  if (!header) return [];
  try {
    const parsed = JSON.parse(decodeURIComponent(header)) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export interface WriteRangeResult extends WritePayload {}

export async function writeSheetValues(
  id: string,
  sheetId: string,
  input: { range: string; values: unknown[][]; mode?: "set" | "paste" },
  expectedRevision?: number,
): Promise<WriteRangeResult> {
  return officePost<WriteRangeResult>(`${itemPath(id)}/sheets/${encodeURIComponent(sheetId)}/values`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function writeSheetFormulas(
  id: string,
  sheetId: string,
  input: { range: string; formulas: string[][] },
  expectedRevision?: number,
): Promise<WriteRangeResult> {
  return officePost<WriteRangeResult>(`${itemPath(id)}/sheets/${encodeURIComponent(sheetId)}/formulas`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function formatSheetRange(
  id: string,
  sheetId: string,
  input: { range: string; style: Record<string, unknown> | null; clear?: boolean },
  expectedRevision?: number,
): Promise<{ ok: boolean; updated: number; revision?: number }> {
  return officePost(`${itemPath(id)}/sheets/${encodeURIComponent(sheetId)}/format`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function readSheetRange(id: string, sheetId: string, range: string): Promise<RangePayload> {
  return officeGet<RangePayload>(
    `${itemPath(id)}/sheets/${encodeURIComponent(sheetId)}/range?range=${encodeURIComponent(range)}`,
  );
}

/** Batch 15：查找（支持正则 / 区域 / 区分大小写 / 整单元格）。 */
export async function findInSheet(
  id: string,
  query: string,
  options: FindOptions & { sheetId?: string } = {},
): Promise<{ hits: FindHit[]; total: number; matchCount: number; truncated: boolean }> {
  const params = new URLSearchParams({ q: query });
  if (options.sheetId) params.set("sheetId", options.sheetId);
  if (options.regex) params.set("regex", "1");
  if (options.caseSensitive) params.set("caseSensitive", "1");
  if (options.wholeCell) params.set("wholeCell", "1");
  if (options.range) params.set("range", options.range);
  const body = await officeGet<{
    ok: boolean;
    hits: FindHit[];
    total?: number;
    matchCount?: number;
    truncated?: boolean;
  }>(`${itemPath(id)}/find?${params.toString()}`);
  return {
    hits: body.hits ?? [],
    total: body.total ?? body.hits?.length ?? 0,
    matchCount: body.matchCount ?? 0,
    truncated: Boolean(body.truncated),
  };
}

/** Batch 15：替换（正则 / 区域 / 整格 / 逐个替换用 ref）。 */
export async function replaceInSheet(
  id: string,
  input: {
    find: string;
    replace: string;
    all?: boolean;
    sheetId?: string;
    ref?: string;
    regex?: boolean;
    caseSensitive?: boolean;
    wholeCell?: boolean;
    range?: string;
  },
  expectedRevision?: number,
): Promise<{ replaced: number; replacedOccurrences: number; revision?: number }> {
  return officePost(`${itemPath(id)}/replace`, { ...input, ...expectedBody(expectedRevision) });
}

/**
 * 结构性操作（插入/删除行列、排序）走服务端：服务端会把公式引用、合并区域、
 * 行高列宽一起平移，前端随后重新拉取工作簿，避免自己重复实现一套位移逻辑。
 */
function sheetPath(id: string, sheetId: string): string {
  return `${itemPath(id)}/sheets/${encodeURIComponent(sheetId)}`;
}

export async function mutateSheetRows(
  id: string,
  sheetId: string,
  input: { op: "insert" | "delete"; at: number; count: number },
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officePost(`${sheetPath(id, sheetId)}/rows`, { ...input, ...expectedBody(expectedRevision) });
}

export async function mutateSheetCols(
  id: string,
  sheetId: string,
  input: { op: "insert" | "delete"; at: number; count: number },
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officePost(`${sheetPath(id, sheetId)}/cols`, { ...input, ...expectedBody(expectedRevision) });
}

export async function sortSheetRange(
  id: string,
  sheetId: string,
  input: { range: string; column: number; ascending: boolean },
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officePost(`${sheetPath(id, sheetId)}/sort`, { ...input, ...expectedBody(expectedRevision) });
}

export async function addSheetTab(
  id: string,
  name?: string,
  expectedRevision?: number,
): Promise<{ id: string; name: string; revision?: number }> {
  const body = await officePost<{
    ok: boolean;
    sheet: { id: string; name: string };
    revision?: number;
  }>(`${itemPath(id)}/tabs`, { ...(name ? { name } : {}), ...expectedBody(expectedRevision) });
  return { ...body.sheet, revision: body.revision };
}

export async function deleteSheetTab(
  id: string,
  sheetId: string,
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officeDeleteWithRevision(`${itemPath(id)}/tabs/${encodeURIComponent(sheetId)}`, expectedRevision);
}

/** Batch 5：复制工作表（body name/after 可选）。 */
export async function copySheetTab(
  id: string,
  sheetId: string,
  input: { name?: string; after?: string } = {},
  expectedRevision?: number,
): Promise<{ sheet: SheetTab; revision?: number }> {
  const body = await officePost<{ ok: boolean; sheet: SheetTab; revision?: number }>(
    `${itemPath(id)}/tabs/${encodeURIComponent(sheetId)}/copy`,
    { ...input, ...expectedBody(expectedRevision) },
  );
  return { sheet: body.sheet, revision: body.revision };
}

/** Batch 5：密码保护解锁，返回一次性 token 与有效期。 */
export async function unlockSheetTab(
  id: string,
  sheetId: string,
  password: string,
): Promise<{ unlocked: boolean; passwordRequired: boolean; token?: string; expiresAt?: string; revision?: number }> {
  return officePost(`${itemPath(id)}/tabs/${encodeURIComponent(sheetId)}/unlock`, { password });
}

/** Batch 5：读取保护状态（含当前会话是否已解锁）。 */
export async function getSheetProtectionStatus(
  id: string,
  sheetId: string,
): Promise<{ sheetId: string; sheetName: string; protection?: SheetProtection; unlocked?: boolean; revision: number }> {
  return officeGet(`${itemPath(id)}/tabs/${encodeURIComponent(sheetId)}/protection`);
}

export interface SheetTabPatch {
  name?: string;
  hidden?: boolean;
  frozenRows?: number;
  frozenCols?: number;
  colWidths?: Record<string, number>;
  rowHeights?: Record<string, number>;
  index?: number;
  /** null 表示清除筛选状态。 */
  filter?: SheetFilter | null;
  /** Batch 10：表头筛选区域（null/"" 关闭并清除筛选条件）。 */
  autoFilter?: string | null;
  /** 隐藏行/列（0-based；null 清除）。 */
  hiddenRows?: number[] | null;
  hiddenCols?: number[] | null;
  /** 行/列分组（null 清除）。 */
  groups?: Array<Omit<SheetGroup, "id"> & { id?: string }> | null;
  /** 应用/退出筛选视图（null 退出）。 */
  activeFilterViewId?: string | null;
  /** Batch 2：工作表保护（null 解除）。 */
  protection?: SheetProtection | null;
  /** Batch 5：保护密码（4-64 字，null/"" 清除）。 */
  password?: string | null;
  /** Batch 5：修改已有密码时的当前密码。 */
  currentPassword?: string;
  /** Batch 3：套用表格格式区域（null 清除）。 */
  tableRanges?: SheetTableRange[] | null;
  /** Batch 16：打印设置（null 清除；缺省字段保持服务端已存值不变）。 */
  printSetup?: PrintSetup | null;
  /** v1.0.5：工作表标签颜色（null/"" 清除）。 */
  tabColor?: string | null;
}

export async function patchSheetTab(
  id: string,
  sheetId: string,
  patch: SheetTabPatch,
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officePatch(`${itemPath(id)}/tabs/${encodeURIComponent(sheetId)}`, {
    ...patch,
    ...expectedBody(expectedRevision),
  });
}

/** Batch 16：打印预览（只读）——服务端按打印设置估算分页，返回每页切片 / 重复标题 / 页码。 */
export async function getSheetPrintPreview(id: string, sheetId: string): Promise<PrintPreviewPayload> {
  const params = new URLSearchParams({ sheetId });
  return officeGet<PrintPreviewPayload>(`${itemPath(id)}/print?${params.toString()}`);
}

// ------------------------------------------------ conditional formats

export async function listConditionalFormats(id: string, sheetId: string): Promise<ConditionalFormat[]> {
  const body = await officeGet<{ ok: boolean; conditionalFormats: ConditionalFormat[] }>(
    `${sheetPath(id, sheetId)}/conditional-formats`,
  );
  return body.conditionalFormats ?? [];
}

export async function addConditionalFormat(
  id: string,
  sheetId: string,
  input: { range: string; rules: ConditionalFormatRule[] },
  expectedRevision?: number,
): Promise<{ conditionalFormat: ConditionalFormat; revision?: number }> {
  const body = await officePost<{
    ok: boolean;
    conditionalFormat: ConditionalFormat;
    revision?: number;
  }>(`${sheetPath(id, sheetId)}/conditional-formats`, { ...input, ...expectedBody(expectedRevision) });
  return { conditionalFormat: body.conditionalFormat, revision: body.revision };
}

export async function updateConditionalFormat(
  id: string,
  sheetId: string,
  cfId: string,
  input: { range?: string; rules?: ConditionalFormatRule[] },
  expectedRevision?: number,
): Promise<{ conditionalFormat: ConditionalFormat; revision?: number }> {
  const body = await officePatch<{
    ok: boolean;
    conditionalFormat: ConditionalFormat;
    revision?: number;
  }>(`${sheetPath(id, sheetId)}/conditional-formats/${encodeURIComponent(cfId)}`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
  return { conditionalFormat: body.conditionalFormat, revision: body.revision };
}

export async function deleteConditionalFormat(
  id: string,
  sheetId: string,
  cfId: string,
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officeDeleteWithRevision(
    `${sheetPath(id, sheetId)}/conditional-formats/${encodeURIComponent(cfId)}`,
    expectedRevision,
  );
}

/**
 * Batch 12：批量应用条件格式建议（AI / 确定性规则 / 手工传入，≤10 条，一次写入一次 revision）。
 * 服务端逐条校验区域与规则（非法建议跳过），带 expectedRevision 乐观并发与 range 保护校验。
 */
export async function applyConditionalFormats(
  id: string,
  sheetId: string,
  rules: Array<{ range: string; rule: ConditionalFormatRule }>,
  expectedRevision?: number,
): Promise<ApplyConditionalFormatsPayload> {
  return officePost<ApplyConditionalFormatsPayload>(
    `${sheetPath(id, sheetId)}/conditional-formats/apply`,
    { rules, ...expectedBody(expectedRevision) },
  );
}

/** Batch 12：AI 条件格式建议（只读，返回结构化 rules 供预览/应用）。 */
export async function suggestSheetConditionalFormats(
  id: string,
  body: { sheetId: string; range?: string; instruction?: string },
): Promise<SheetAiResponse> {
  return runSheetAi(id, { action: "suggestConditionalFormat", ...body });
}

// ------------------------------------------------------------ sparklines

export interface SparklineInput {
  ref: string;
  sourceRange: string;
  type?: SparklineType;
  color?: string;
  showMarkers?: boolean;
}

export interface SparklinePayload {
  sheetId: string;
  sheetName: string;
  sparklines: SparklineDef[];
  sparkline?: SparklineDef;
  removed?: SparklineDef;
  updated?: boolean;
  revision?: number;
}

export async function listSparklines(id: string, sheetId: string): Promise<SparklineDef[]> {
  const body = await officeGet<SparklinePayload>(`${sheetPath(id, sheetId)}/sparklines`);
  return body.sparklines ?? [];
}

export async function setSparkline(
  id: string,
  sheetId: string,
  input: SparklineInput,
  expectedRevision?: number,
): Promise<SparklinePayload> {
  return officePost<SparklinePayload>(`${sheetPath(id, sheetId)}/sparklines`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function deleteSparkline(
  id: string,
  sheetId: string,
  sparklineId: string,
  expectedRevision?: number,
): Promise<SparklinePayload> {
  return officeDeleteWithRevision<SparklinePayload>(
    `${sheetPath(id, sheetId)}/sparklines/${encodeURIComponent(sparklineId)}`,
    expectedRevision,
  );
}

// ---------------------------------------------------------- filter views

export interface FilterViewPayload {
  sheetId: string;
  sheetName: string;
  filterViews: FilterView[];
  activeFilterViewId?: string;
  activeFilter?: SheetFilter;
  filterView?: FilterView;
  cleared?: boolean;
  revision?: number;
}

export async function listFilterViews(id: string, sheetId: string): Promise<FilterViewPayload> {
  return officeGet<FilterViewPayload>(`${sheetPath(id, sheetId)}/filter-views`);
}

export async function createFilterView(
  id: string,
  sheetId: string,
  input: { name: string; filter: SheetFilter },
  expectedRevision?: number,
): Promise<FilterViewPayload> {
  return officePost<FilterViewPayload>(`${sheetPath(id, sheetId)}/filter-views`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function updateFilterView(
  id: string,
  sheetId: string,
  viewId: string,
  patch: { name?: string; filter?: SheetFilter },
  expectedRevision?: number,
): Promise<FilterViewPayload> {
  return officePatch<FilterViewPayload>(`${sheetPath(id, sheetId)}/filter-views/${encodeURIComponent(viewId)}`, {
    ...patch,
    ...expectedBody(expectedRevision),
  });
}

export async function deleteFilterView(
  id: string,
  sheetId: string,
  viewId: string,
  expectedRevision?: number,
): Promise<FilterViewPayload> {
  return officeDeleteWithRevision<FilterViewPayload>(
    `${sheetPath(id, sheetId)}/filter-views/${encodeURIComponent(viewId)}`,
    expectedRevision,
  );
}

export async function applyFilterView(
  id: string,
  sheetId: string,
  viewId: string,
  expectedRevision?: number,
): Promise<FilterViewPayload> {
  return officePost<FilterViewPayload>(
    `${sheetPath(id, sheetId)}/filter-views/${encodeURIComponent(viewId)}/apply`,
    expectedBody(expectedRevision),
  );
}

export async function clearFilterView(
  id: string,
  sheetId: string,
  expectedRevision?: number,
): Promise<FilterViewPayload> {
  return officePost<FilterViewPayload>(`${sheetPath(id, sheetId)}/filter-views/clear`, expectedBody(expectedRevision));
}

// ------------------------------------------------------ data validations

export interface DataValidationInput {
  range: string;
  type: "list" | "number" | "textLength";
  values?: string[];
  operator?: "greaterThan" | "lessThan" | "equal" | "between" | "notBetween";
  value1?: number;
  value2?: number;
  message?: string;
}

export async function listDataValidations(id: string, sheetId: string): Promise<DataValidation[]> {
  const body = await officeGet<{ ok: boolean; validations: DataValidation[] }>(
    `${sheetPath(id, sheetId)}/validations`,
  );
  return body.validations ?? [];
}

export async function addDataValidation(
  id: string,
  sheetId: string,
  input: DataValidationInput,
  expectedRevision?: number,
): Promise<{ validation: DataValidation; revision?: number }> {
  const body = await officePost<{ ok: boolean; validation: DataValidation; revision?: number }>(
    `${sheetPath(id, sheetId)}/validations`,
    { ...input, ...expectedBody(expectedRevision) },
  );
  return { validation: body.validation, revision: body.revision };
}

export async function deleteDataValidation(
  id: string,
  sheetId: string,
  validationId: string,
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officeDeleteWithRevision(
    `${sheetPath(id, sheetId)}/validations/${encodeURIComponent(validationId)}`,
    expectedRevision,
  );
}

// -------------------------------------------------------- cell notes

/** 共享 api.ts 没有 PUT 包装（其他应用未用到），这里补一个同形状的。 */
async function officePut<T>(path: string, body: unknown): Promise<T> {
  return request<T>(officeUrl(path), { method: "PUT", body: JSON.stringify(body) });
}

export interface CellNotesPayload {
  sheetId: string;
  sheetName: string;
  notes: SheetNote[];
}

export async function listCellNotes(id: string, sheetId: string): Promise<SheetNote[]> {
  const body = await officeGet<CellNotesPayload & { ok: boolean }>(`${sheetPath(id, sheetId)}/notes`);
  return body.notes ?? [];
}

export async function setCellNote(
  id: string,
  sheetId: string,
  ref: string,
  text: string,
  expectedRevision?: number,
): Promise<CellNotesPayload & { ref: string; note?: SheetNote; cleared: boolean; revision?: number }> {
  return officePut(`${sheetPath(id, sheetId)}/notes/${encodeURIComponent(ref)}`, {
    text,
    ...expectedBody(expectedRevision),
  });
}

export async function deleteCellNote(
  id: string,
  sheetId: string,
  ref: string,
  expectedRevision?: number,
): Promise<CellNotesPayload & { ref: string; cleared: boolean; revision?: number }> {
  return officeDeleteWithRevision(`${sheetPath(id, sheetId)}/notes/${encodeURIComponent(ref)}`, expectedRevision);
}

// ----------------------------------------------- images (Batch 2)

export interface SheetImagesPayload {
  ok?: boolean;
  sheetId: string;
  sheetName: string;
  cellImages: CellImage[];
  floatingImages: FloatingImage[];
  cellImage?: CellImage;
  floatingImage?: FloatingImage;
  removed?: unknown;
  updated?: boolean;
  revision?: number;
}

/** 图片本地上传：复用文档应用的 data URL 落盘端点，返回 `/api/office/files/<name>`。 */
export async function uploadSheetImage(
  name: string,
  dataUrl: string,
): Promise<{ url: string; name: string; mime: string; size: number; kind?: string }> {
  return officePost<{ url: string; name: string; mime: string; size: number; kind?: string }>("/uploads", {
    name,
    dataUrl,
  });
}

export async function listSheetImages(id: string, sheetId: string): Promise<SheetImagesPayload> {
  return officeGet<SheetImagesPayload>(`${sheetPath(id, sheetId)}/images`);
}

export async function setCellImage(
  id: string,
  sheetId: string,
  input: { id?: string; ref: string; url: string; width?: number; height?: number; mode?: "cover" | "contain" },
  expectedRevision?: number,
): Promise<SheetImagesPayload> {
  return officePost<SheetImagesPayload>(`${sheetPath(id, sheetId)}/images/cells`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function deleteCellImage(
  id: string,
  sheetId: string,
  imageIdOrRef: string,
  expectedRevision?: number,
): Promise<SheetImagesPayload> {
  return officeDeleteWithRevision<SheetImagesPayload>(
    `${sheetPath(id, sheetId)}/images/cells/${encodeURIComponent(imageIdOrRef)}`,
    expectedRevision,
  );
}

export async function setFloatingImage(
  id: string,
  sheetId: string,
  input: { id?: string; url: string; x?: number; y?: number; w?: number; h?: number },
  expectedRevision?: number,
): Promise<SheetImagesPayload> {
  return officePost<SheetImagesPayload>(`${sheetPath(id, sheetId)}/images/floating`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function updateFloatingImage(
  id: string,
  sheetId: string,
  imageId: string,
  patch: { url?: string; x?: number; y?: number; w?: number; h?: number },
  expectedRevision?: number,
): Promise<SheetImagesPayload> {
  return officePatch<SheetImagesPayload>(
    `${sheetPath(id, sheetId)}/images/floating/${encodeURIComponent(imageId)}`,
    { ...patch, ...expectedBody(expectedRevision) },
  );
}

export async function deleteFloatingImage(
  id: string,
  sheetId: string,
  imageId: string,
  expectedRevision?: number,
): Promise<SheetImagesPayload> {
  return officeDeleteWithRevision<SheetImagesPayload>(
    `${sheetPath(id, sheetId)}/images/floating/${encodeURIComponent(imageId)}`,
    expectedRevision,
  );
}

// ------------------------------------------- data transform (Batch 2)

export interface TransformInput {
  action: "split" | "dedupe";
  range: string;
  delimiter?: string;
  separator?: string;
  mode?: "delimiter" | "fixed";
  widths?: number[];
  target?: string;
  trim?: boolean;
  columns?: number[];
  header?: boolean;
  unlockProtection?: boolean;
}

export interface TransformPayload {
  ok?: boolean;
  action: "split" | "dedupe";
  sheetId: string;
  sheetName: string;
  range: string;
  rows: number;
  columns: number;
  written: number;
  deleted: number;
  preview: string[][];
  revision?: number;
}

export async function transformSheetData(
  id: string,
  sheetId: string,
  input: TransformInput,
  expectedRevision?: number,
): Promise<TransformPayload> {
  return officePost<TransformPayload>(`${sheetPath(id, sheetId)}/transform`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

// ------------------------------------------------------------ pivot tables

export interface PivotValueInput {
  field: string;
  aggregate: PivotAggregate;
  label?: string;
}

export interface PivotTableInput {
  /** 透视表所属工作表（缺省第一张）。 */
  sheetId?: string;
  name?: string;
  source: { sheetId?: string; range: string };
  rows: string[];
  columns?: string[];
  values: PivotValueInput[];
  filters?: PivotFilterField[];
  /** Batch 4：计算字段（label + formula，在聚合值基础上做四则运算）。 */
  calculated?: Array<{ label: string; formula: string }>;
  /** Batch 13：行/列字段排序 / 值筛选 / Top N。 */
  fieldOptions?: Record<string, PivotFieldOption>;
  /** Batch 14：行层级已展开的父级路径（缺省 = 全部展开，[] = 全部折叠）。 */
  expanded?: string[];
}

export type PivotTablePatch = Omit<Partial<PivotTableInput>, "source" | "expanded"> & {
  source?: { sheetId?: string; range?: string };
  /** Batch 14：传数组整体替换；传 null 清除并回到缺省全部展开。 */
  expanded?: string[] | null;
};

function pivotPath(id: string, pivotId?: string): string {
  const basePath = `${itemPath(id)}/pivot-tables`;
  return pivotId ? `${basePath}/${encodeURIComponent(pivotId)}` : basePath;
}

export async function listPivotTables(id: string, sheetId?: string): Promise<PivotTableLocation[]> {
  const suffix = sheetId ? `?sheet=${encodeURIComponent(sheetId)}` : "";
  const body = await officeGet<{ ok: boolean; pivotTables: PivotTableLocation[]; total: number }>(
    `${pivotPath(id)}${suffix}`,
  );
  return body.pivotTables ?? [];
}

export async function createPivotTable(
  id: string,
  input: PivotTableInput,
  expectedRevision?: number,
): Promise<PivotTableLocation & { revision?: number }> {
  return officePost<PivotTableLocation & { ok: boolean; revision?: number }>(pivotPath(id), {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function updatePivotTable(
  id: string,
  pivotId: string,
  patch: PivotTablePatch,
  expectedRevision?: number,
): Promise<PivotTableLocation & { revision?: number }> {
  return officePatch<PivotTableLocation & { ok: boolean; revision?: number }>(pivotPath(id, pivotId), {
    ...patch,
    ...expectedBody(expectedRevision),
  });
}

export async function deletePivotTable(
  id: string,
  pivotId: string,
  expectedRevision?: number,
): Promise<{ revision?: number }> {
  return officeDeleteWithRevision(pivotPath(id, pivotId), expectedRevision);
}

export async function previewPivotTable(id: string, pivotId: string): Promise<PivotPreviewPayload> {
  return officeGet<PivotPreviewPayload & { ok: boolean }>(`${pivotPath(id, pivotId)}/preview`);
}

/**
 * Batch 13：刷新透视表（只读重算）：返回 preview + `refreshedAt` + `revision`。
 * 可带 expectedRevision（过期 409），用于面板刷新按钮发现并发编辑。
 */
export async function refreshPivotTable(
  id: string,
  pivotId: string,
  expectedRevision?: number,
): Promise<PivotPreviewPayload> {
  return officePost<PivotPreviewPayload & { ok: boolean }>(`${pivotPath(id, pivotId)}/refresh`, {
    ...expectedBody(expectedRevision),
  });
}

/** 下载透视结果 CSV（与表格导出相同的桌面端/浏览器端保存策略）。 */
export async function exportPivotCsv(id: string, pivotId: string, fallbackName: string): Promise<void> {
  const user = getCurrentUser();
  const response = await fetch(officeUrl(`${pivotPath(id, pivotId)}/export?format=csv`), {
    headers: user ? { "x-user": encodeURIComponent(user) } : {},
  });
  if (!response.ok) {
    let message = `导出失败（HTTP ${response.status}）`;
    try {
      const parsed = (await response.json()) as { error?: unknown };
      if (typeof parsed?.error === "string") message = parsed.error;
    } catch {
      // 保留默认错误
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const name = parseContentDispositionFilename(response.headers.get("content-disposition") ?? "", fallbackName);
  if (window.heronDesktop?.saveDownload) {
    await window.heronDesktop.saveDownload(name, await blob.arrayBuffer());
    return;
  }
  const href = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
}

/** 值字段显示名（与 server/apps/sheets/pivot.ts 的默认规则一致）。 */
export function pivotValueLabel(value: PivotValueField): string {
  if (value.label) return value.label;
  const labels: Record<PivotAggregate, string> = {
    sum: "求和",
    count: "计数",
    average: "平均值",
    min: "最小值",
    max: "最大值",
  };
  return `${value.field}（${labels[value.aggregate]}）`;
}

// --------------------------------- history versions / formula audit (Batch 3)

/** 历史版本列表（新→旧；含 revision 与每工作簿保留上限）。 */
export async function listSheetVersions(id: string): Promise<SheetVersionListPayload> {
  return officeGet<SheetVersionListPayload>(`${itemPath(id)}/versions`);
}

/** 手动存版（不修改内容、不递增 revision；label 缺省为「手动保存」）。 */
export async function createSheetVersion(
  id: string,
  label?: string,
  expectedRevision?: number,
): Promise<{ version: SheetVersionSummary; revision: number }> {
  return officePost<{ version: SheetVersionSummary; revision: number }>(`${itemPath(id)}/versions`, {
    ...(label ? { label } : {}),
    ...expectedBody(expectedRevision),
  });
}

/** 版本预览：快照内容 + 第一张表显示值矩阵。 */
export async function previewSheetVersion(id: string, versionId: string): Promise<SheetVersionPreview> {
  return officeGet<SheetVersionPreview>(`${itemPath(id)}/versions/${encodeURIComponent(versionId)}`);
}

/** 恢复版本（写操作：revision+1，支持 expectedRevision）。 */
export async function restoreSheetVersion(
  id: string,
  versionId: string,
  expectedRevision?: number,
): Promise<{ restored: boolean; version: SheetVersionSummary; revision: number; backupId: string }> {
  return officePost(`${itemPath(id)}/versions/${encodeURIComponent(versionId)}/restore`, expectedBody(expectedRevision));
}

/** 公式校验：扫描所有公式，返回语法/未知函数/缺失工作表/错误值问题清单。 */
export async function validateSheetFormulas(id: string): Promise<FormulaAuditPayload> {
  return officeGet<FormulaAuditPayload>(`${itemPath(id)}/validate`);
}

// ---------------------------------------- cell comment threads (Batch 6)

export interface ListCommentsOptions {
  /** 工作表 id 或名称（不传则返回整个工作簿的线程）。 */
  tab?: string;
  /** 只返回锚定在该单元格/区域的线程（需要同时提供 tab）。 */
  ref?: string;
  /** true 只返回未解决线程。 */
  unresolved?: boolean;
}

/** 评论线程列表（根评论带 replies；可按工作表/区域/未解决过滤）。 */
export async function listSheetComments(
  id: string,
  options: ListCommentsOptions = {},
): Promise<SheetCommentsPayload> {
  const params = new URLSearchParams();
  if (options.tab) params.set("tab", options.tab);
  if (options.ref) params.set("ref", options.ref);
  if (options.unresolved) params.set("unresolved", "1");
  const suffix = params.size ? `?${params.toString()}` : "";
  return officeGet<SheetCommentsPayload>(`${itemPath(id)}/comments${suffix}`);
}

export interface CreateCommentInput {
  /** 工作表 id 或名称（根评论必填）。 */
  sheetId?: string;
  /** 单元格或区域，如 A1 / A1:C3（根评论必填）。 */
  ref?: string;
  body: string;
  /** 回复时传根评论 id。 */
  parentId?: string;
  author?: string;
  /** Batch 13：图片附件（≤4 张，单张 ≤5MB）。 */
  attachments?: SheetCommentAttachment[];
}

/** 新建评论或回复（评论是独立标注：不修改单元格、不递增 revision）。 */
export async function addSheetComment(
  id: string,
  input: CreateCommentInput,
  expectedRevision?: number,
): Promise<CommentMutationPayload> {
  return officePost<CommentMutationPayload>(`${itemPath(id)}/comments`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

/** 解决 / 重新打开线程（只允许根评论）。 */
export async function updateSheetComment(
  id: string,
  commentId: string,
  input: { resolved: boolean },
  expectedRevision?: number,
): Promise<CommentMutationPayload> {
  return officePatch<CommentMutationPayload>(
    `${itemPath(id)}/comments/${encodeURIComponent(commentId)}`,
    { ...input, ...expectedBody(expectedRevision) },
  );
}

/** 删除评论（根评论级联删除回复；回复只删自己）。 */
export async function deleteSheetComment(
  id: string,
  commentId: string,
  expectedRevision?: number,
): Promise<DeleteCommentPayload> {
  return officeDeleteWithRevision<DeleteCommentPayload>(
    `${itemPath(id)}/comments/${encodeURIComponent(commentId)}`,
    expectedRevision,
  );
}

/**
 * Batch 7：表格 AI 助手（只读）。服务端按区域读取工作簿数据后调用已配置模型，
 * 不写工作簿、不推进 revision；未配置模型返回 400 ai_unavailable。
 */
export async function runSheetAi(id: string, body: SheetAiRequest): Promise<SheetAiResponse> {
  return officePost<SheetAiResponse>(`${itemPath(id)}/ai`, body);
}

/**
 * Batch 10：确定性清洗（写操作）。服务端不调用模型，按固定规则清洗区域文本，
 * 返回变更统计与逐格前后值；请求带 expectedRevision 做乐观并发。
 */
export async function cleanSheetRange(
  id: string,
  input: { sheetId: string; range: string; percent?: boolean; unlockProtection?: boolean },
  expectedRevision?: number,
): Promise<CleanRangePayload> {
  return officePost<CleanRangePayload>(`${itemPath(id)}/clean`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export interface CreateSheetChartInput {
  sheetId: string;
  type: string;
  range: string;
  title?: string;
  xAxisTitle?: string;
  yAxisTitle?: string;
  position?: { x: number; y: number; w: number; h: number };
}

/** Batch 10：用服务端 AI/规则推荐的图表配置调用既有图表创建端点。 */
export async function createSheetChart(
  id: string,
  input: CreateSheetChartInput,
  expectedRevision?: number,
): Promise<{ chart: ChartDef; revision: number }> {
  return officePost<{ chart: ChartDef; revision: number }>(`${itemPath(id)}/charts`, {
    ...input,
    ...expectedBody(expectedRevision),
  });
}

export async function createFolderInDrive(name: string): Promise<{ id: string; name: string }> {
  const body = await officePost<{ ok: boolean; folder: { id: string; name: string } }>("/folders", { name });
  return body.folder;
}

export async function importSheetFile(input: {
  csv?: string;
  xlsxBase64?: string;
  title?: string;
  sheetName?: string;
  folderId?: string;
}): Promise<{ id: string; item: SheetItemSummary; revision: number; sheets: number; warnings?: string[] }> {
  return officePost<{ id: string; item: SheetItemSummary; revision: number; sheets: number; warnings?: string[] }>(
    `${base}/import`,
    input,
  );
}
