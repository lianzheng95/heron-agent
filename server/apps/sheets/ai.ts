/**
 * 在线表格 AI 助手（Batch 7）。
 *
 * 复用 Heron 已配置的模型（与 `server/apps/docs/ai.ts` 同一套解析方式：
 * `getModels` / `resolveModel` / `store.hasApiKey` / `hasProviderEnv`），提供四类
 * 表格任务：
 *   - summarize      —— 选中区域 → 中文要点 / 趋势摘要；
 *   - explainFormula —— 公式 → 逐段解释；
 *   - suggestFormula —— 自然语言需求 → Excel 公式（只输出公式 + 简短说明）；
 *   - cleanData      —— 区域数据 → 清洗建议列表（去重 / 分列 / 格式问题）。
 *
 * 设计约束：
 *   - 纯函数 `buildSheetsAiPrompt` / `normalizeAiMatrix` / `matrixFromRangeCells` /
 *     `extractSuggestedFormula` 可单测；模型调用通过可注入的 `runner` 隔离，测试不触网；
 *   - 区域最多 500 行 × 20 列，超出截断并在提示词里说明；输入合计 ≤20k 字符；
 *   - temperature 0.2、30s 超时；未配置模型 / 参数非法 / 上游失败都返回中文错误
 *     （不抛异常），HTTP 层据此返回 400 / 502；
 *   - 本模块只读 store 与入参，不写数据库、不推进 revision。
 */
import { HeronAgent } from "../../harness.js";
import type { Store } from "../../store.js";
import { cleanText } from "../util.js";
import {
  MAX_CONDITIONAL_FORMAT_SUGGESTIONS,
  MAX_FORMAT_SUGGESTION_REASON,
  colLabel,
  formatRange,
  normalizeConditionalRule,
  parseCellRef,
  parseSheetRange,
  type ConditionalFormatRule,
} from "./model.js";

/**
 * `pi.ts` / `providers.ts` 必须惰性加载：它们会拉起 connector / plugin registry，
 * 而 registry 又静态引用了 office app 的 manifest；本模块若静态 import 会闭合该
 * 循环，导致 gateway / plugin 测试在初始化时报 "BUILTIN_PLUGINS before initialization"。
 */
type PiModule = typeof import("../../pi.js");
type ProvidersModule = typeof import("../../providers.js");

/** 支持的 AI 动作（与前端动作按钮一一对应）。 */
export const SHEETS_AI_ACTIONS = [
  "summarize",
  "explainFormula",
  "suggestFormula",
  "cleanData",
  "suggestChart",
  "suggestConditionalFormat",
] as const;
export type SheetsAiAction = (typeof SHEETS_AI_ACTIONS)[number];

/** 动作的中文名（错误提示 / 文档共用）。 */
export const SHEETS_AI_ACTION_LABELS: Record<SheetsAiAction, string> = {
  summarize: "数据摘要",
  explainFormula: "解释公式",
  suggestFormula: "生成公式",
  cleanData: "清洗建议",
  suggestChart: "生成图表",
  suggestConditionalFormat: "条件格式建议",
};

/** 单次送给模型的区域矩阵上限：500 行 × 20 列（超出截断并在提示词里说明）。 */
export const MAX_AI_MATRIX_ROWS = 500;
export const MAX_AI_MATRIX_COLS = 20;
/** 提示词里数据矩阵文本的字符上限（为表头/指令留出余量，总输入仍 ≤20k）。 */
export const MAX_AI_MATRIX_CHARS = 18_000;
/** 输入给模型的合计字符上限（矩阵文本 + 表头 + 指令）。 */
export const MAX_SHEETS_AI_INPUT_CHARS = 20_000;
/** 结果字符上限（避免异常模型输出撑爆前端面板）。 */
export const MAX_SHEETS_AI_OUTPUT_CHARS = 20_000;
/** 公式文本上限（解释 / 生成公式共用）。 */
export const MAX_AI_FORMULA_CHARS = 1_000;
/** 自定义指令字符上限。 */
export const MAX_AI_INSTRUCTION = 500;
/** 单次调用超时（毫秒）。 */
export const SHEETS_AI_TIMEOUT_MS = 30_000;
/** 低 temperature：表格数据类任务追求稳定、少发散。 */
export const SHEETS_AI_TEMPERATURE = 0.2;

/** 未配置模型时的统一中文提示（HTTP 400 `ai_unavailable`）。 */
export const SHEETS_AI_UNAVAILABLE_MESSAGE =
  "未配置可用的模型：请先在「设置 → 模型」里选择服务商并填写 API Key，然后再使用表格 AI 助手。";

export type SheetsAiFailureCode =
  | "ai_unavailable"
  | "ai_bad_action"
  | "ai_bad_formula"
  | "ai_empty"
  | "ai_failed"
  | "ai_timeout";

/** Batch 10：图表推荐可用的经典图表类型（气泡/瀑布等由前端编辑面板另行配置）。 */
export const SUGGESTED_CHART_TYPES = [
  "column",
  "bar",
  "line",
  "area",
  "pie",
  "scatter",
  "radar",
  "combo",
] as const;
export type SuggestedChartType = (typeof SUGGESTED_CHART_TYPES)[number];

/** AI / 确定性规则返回的图表推荐（前端据此调用既有图表创建端点）。 */
export interface SuggestedChart {
  type: SuggestedChartType;
  title: string;
  /** 数据区域（含首行表头），来自请求区域；由前端或服务端图表端点创建。 */
  range: string;
  xAxis?: string;
  yAxis?: string;
  /** ai = 模型给出的推荐；deterministic = 确定性规则回退。 */
  source: "ai" | "deterministic";
}

export const SUGGESTED_CHART_TYPE_LABELS: Record<SuggestedChartType, string> = {
  column: "柱状图",
  bar: "条形图",
  line: "折线图",
  area: "面积图",
  pie: "饼图",
  scatter: "散点图",
  radar: "雷达图",
  combo: "组合图",
};

/**
 * Batch 12：AI / 确定性规则建议的一条条件格式规则。
 * `range` 是应用区域（A1 记法，落在当前工作表内），`rule` 是 8 种条件格式规则之一。
 */
export interface SuggestedConditionalFormatRule {
  range: string;
  rule: ConditionalFormatRule;
  /** 中文原因（为什么建议这条规则 / 命中后表示什么）。 */
  reason?: string;
}

/** 条件格式建议的结果来源：ai = 模型返回；deterministic = 规则回退。 */
export type SuggestedFormatSource = "ai" | "deterministic";

export type SheetsAiResult =
  | { ok: true; action: Exclude<SheetsAiAction, "suggestChart" | "suggestConditionalFormat">; text: string; model: string }
  | {
      ok: true;
      action: "suggestChart";
      text: string;
      model: string;
      chart: SuggestedChart;
      fromAi: boolean;
      /** 回退说明（AI 不可用 / 输出无法解析时给出中文原因）。 */
      note?: string;
    }
  | {
      ok: true;
      action: "suggestConditionalFormat";
      text: string;
      model: string;
      /** 结构化建议（≤10 条；未配置模型 / AI 失败时为确定性规则建议）。 */
      rules: SuggestedConditionalFormatRule[];
      fromAi: boolean;
      /** 回退说明（AI 不可用 / 输出无法解析时给出中文原因）。 */
      note?: string;
    }
  | { ok: false; code: SheetsAiFailureCode; error: string };

/** 超时哨兵：与其它失败区分，返回「超时」中文错误。 */
export class SheetsAiTimeoutError extends Error {
  constructor() {
    super("sheets ai timeout");
    this.name = "SheetsAiTimeoutError";
  }
}

/** 构造好的提示词（系统 + 用户），同时暴露给单测。 */
export interface SheetsAiPrompt {
  system: string;
  user: string;
}

/** 可注入的模型执行器：测试用 fake runner 覆盖成功 / 失败 / 超时路径，避免真实网络调用。 */
export type SheetsAiRunner = (prompt: { system: string; user: string; temperature: number }) => Promise<string>;

/** `runSheetsAi` 入参（矩阵来自 `matrixFromRangeCells`；公式动作只取 formula）。 */
export interface SheetsAiRunInput {
  action?: unknown;
  /** 区域值矩阵（含表头行；≤500×20，超出截断）。 */
  matrix?: unknown;
  formula?: unknown;
  instruction?: unknown;
  sheetName?: unknown;
  range?: unknown;
  /** Batch 12：当前区域已有的条件格式（提示词里避免重复建议）。 */
  existingConditionalFormats?: unknown;
  /** Batch 12：工作表行列数（用来校验 AI 建议的区域是否合法）。 */
  sheetRowCount?: unknown;
  sheetColCount?: unknown;
}

/** 把任意输入收敛成合法动作；未知值返回 undefined（HTTP 层转 400）。 */
export function normalizeSheetsAiAction(value: unknown): SheetsAiAction | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return (SHEETS_AI_ACTIONS as readonly string[]).includes(text) ? (text as SheetsAiAction) : undefined;
}

// ------------------------------------------------------------------ matrix

/** 读取区域单元格的最小结构（与 service.RangeCellPayload 兼容）。 */
export interface AiRangeCell {
  ref: string;
  value?: unknown;
  display?: string;
  error?: string;
  spilled?: boolean;
}

export interface AiMatrixResult {
  /** 截断后的矩阵（行 → 单元格文本）。 */
  rows: string[][];
  /** 原始矩阵尺寸（截断前）。 */
  sourceRows: number;
  sourceCols: number;
  truncatedRows: boolean;
  truncatedCols: boolean;
}

/** 单元格值 → 提示词里的纯文本（去换行/制表，避免破坏矩阵格式）。 */
function cellTextOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value !== "string") return "";
  return value.replace(/[\t\r\n]+/g, " ").trim();
}

/**
 * Batch 7：把稀疏区域单元格换算成二维文本矩阵（纯函数）。
 * `display` 优先（带数字格式/公式计算值），其次 `value`，错误值显示错误码。
 */
export function matrixFromRangeCells(cells: readonly AiRangeCell[], rowCount: number, colCount: number): string[][] {
  const rows = Math.max(0, Math.min(MAX_AI_MATRIX_ROWS, Math.trunc(rowCount) || 0));
  const cols = Math.max(0, Math.min(MAX_AI_MATRIX_COLS, Math.trunc(colCount) || 0));
  if (!rows || !cols) return [];
  const matrix: string[][] = Array.from({ length: rows }, () => new Array<string>(cols).fill(""));
  for (const cell of cells) {
    const parsed = parseCellRef(cell.ref);
    if (!parsed || parsed.row >= rows || parsed.col >= cols) continue;
    const text = cell.error
      ? cell.error
      : cell.display !== undefined && cell.display !== null && cell.display !== ""
        ? String(cell.display)
        : cellTextOf(cell.value);
    matrix[parsed.row][parsed.col] = cellTextOf(text);
  }
  return matrix;
}

/**
 * Batch 7：归一化任意来源的矩阵（纯函数）：只接受二维数组，单元格统一成文本，
 * 行/列分别截断到 500 / 20 并记录截断标记。
 */
export function normalizeAiMatrix(
  raw: unknown,
  limits: { maxRows?: number; maxCols?: number } = {},
): AiMatrixResult {
  const maxRows = Math.max(1, Math.trunc(limits.maxRows ?? MAX_AI_MATRIX_ROWS));
  const maxCols = Math.max(1, Math.trunc(limits.maxCols ?? MAX_AI_MATRIX_COLS));
  const list = Array.isArray(raw) ? raw : [];
  const sourceRows = list.length;
  let sourceCols = 0;
  const normalized: string[][] = [];
  for (const rawRow of list) {
    if (!Array.isArray(rawRow)) {
      normalized.push([]);
      continue;
    }
    sourceCols = Math.max(sourceCols, rawRow.length);
    normalized.push(rawRow.map((cell) => cellTextOf(cell)));
  }
  const rows = normalized.slice(0, maxRows).map((row) => {
    const trimmed = row.slice(0, maxCols);
    while (trimmed.length < Math.min(sourceCols, maxCols)) trimmed.push("");
    return trimmed;
  });
  return {
    rows,
    sourceRows,
    sourceCols,
    truncatedRows: sourceRows > maxRows,
    truncatedCols: sourceCols > maxCols,
  };
}

export interface AiHeaderSplit {
  headers: string[];
  rows: string[][];
  hasHeader: boolean;
}

const NUMERIC_CELL_RE = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+|\d*\.\d+)(?:%|‰)?$/;

/**
 * Batch 7：拆分表头（纯函数）。首行只要存在非空且「不像数字」的单元格就当作表头；
 * 全数字首行视为数据（例如纯数值区域）。
 */
export function splitAiHeaderRow(rows: readonly string[][]): AiHeaderSplit {
  const first = rows[0];
  if (!first) return { headers: [], rows: [], hasHeader: false };
  const nonEmpty = first.filter((cell) => cell.trim() !== "");
  const textual = nonEmpty.filter((cell) => !NUMERIC_CELL_RE.test(cell.trim()));
  if (!nonEmpty.length || !textual.length) {
    return { headers: [], rows: rows.map((row) => [...row]), hasHeader: false };
  }
  return {
    headers: first.map((cell) => cell.trim()),
    rows: rows.slice(1).map((row) => [...row]),
    hasHeader: true,
  };
}

/** 区域矩阵 → TSV 文本（提示词里最省 token 的表格表示）。 */
function matrixToText(rows: readonly string[][]): string {
  return rows.map((row) => row.join("\t")).join("\n");
}

/** 空矩阵（全是空字符串）返回 true → 调用方转 `ai_empty`。 */
export function isEmptyAiMatrix(rows: readonly string[][]): boolean {
  return rows.every((row) => row.every((cell) => cell.trim() === ""));
}

/** 清洗公式输入：去掉反引号/代码围栏残留，缺省补 `=`，截断到 1000 字。 */
export function normalizeAiFormula(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!text) return "";
  const fenced = /^```[A-Za-z0-9_+.-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  text = text.replace(/^`+|`+$/g, "").trim();
  if (!text.startsWith("=")) text = `=${text}`;
  return text.slice(0, MAX_AI_FORMULA_CHARS);
}

// ------------------------------------------------------------------ prompt

const SYSTEM_BASE = [
  "你是一名专业的中文表格数据分析助手，服务于一款在线电子表格（兼容 Excel / 飞书表格）。",
  "要求：",
  "- 只输出最终结果（可以是 Markdown），不要解释你的推理过程，不要重复用户的要求。",
  "- 严格基于给出的单元格数据作答，不要编造不存在的数据、行列或工作表。",
  "- 使用简体中文回答；公式、函数名与单元格引用保持英文/原样（如 =SUM(A1:A10)）。",
].join("\n");

const ACTION_SYSTEM: Record<SheetsAiAction, string> = {
  summarize:
    "任务：总结选中区域的数据。输出 3–6 条 Markdown 无序列表要点：数据规模与结构（行/列/表头）、关键数值与极值、明显的趋势、异常或缺失。",
  explainFormula:
    "任务：逐段解释一个 Excel 公式。按「整体作用」「逐段拆解」「注意事项」三部分输出 Markdown；每个函数/运算符用中文说明作用与返回结果。",
  suggestFormula:
    "任务：根据自然语言需求生成 Excel 公式。第一行只输出一个以 = 开头的公式（不要代码围栏、不要序号），随后用 1–3 句话说明公式含义与应粘贴的位置（如「放在 C2 后向下填充」）。",
  cleanData:
    "任务：检查选中区域的数据质量，输出中文清洗建议。优先检查：重复值、空值、文本/数字/日期格式不一致、需要分列的复合字段、单位与百分号不统一、明显异常值。每条建议用 Markdown 列表给出「问题（列名/区域）→ 处理方式」。",
  suggestChart:
    "任务：分析选中区域的数据结构，推荐一个最合适的图表类型。只输出一个 JSON 对象（不要代码围栏、不要说明文字），字段：type（column/bar/line/area/pie/scatter/radar/combo）、title（中文标题 ≤30 字）、xAxis（可选分类轴标题）、yAxis（可选数值轴标题）。",
  suggestConditionalFormat:
    "任务：根据选中区域的数据，建议 1–5 条条件格式规则。只输出一个 JSON 对象（不要代码围栏、不要说明文字），格式：{\"rules\":[{\"range\":\"A2:A100\",\"rule\":{\"type\":\"cellIs\",\"operator\":\"greaterThan\",\"value1\":100,\"style\":{\"bg\":\"#fff2cc\",\"bold\":true}},\"reason\":\"中文原因\"}]}。type 只能是 cellIs/textContains/duplicate/dataBar/colorScale/iconSet/rank/custom；cellIs 需要 operator（greaterThan/lessThan/equal/notEqual/lessThanOrEqual/greaterThanOrEqual/between/notBetween）与 value1（between 需 value2），textContains 需要 text，rank 需要 rank（1-100），custom 需要 formula（以 = 开头），dataBar/colorScale/iconSet 可用 colors/iconSet；style 只接受视觉属性 bold/italic/color/bg/border*。range 必须在给出的区域内。",
};

function contextLines(input: SheetsAiRunInput): string[] {
  const lines: string[] = [];
  const sheetName = cleanText(input.sheetName, 120);
  const range = cleanText(input.range, 120);
  if (sheetName) lines.push(`工作表：${sheetName}`);
  if (range) lines.push(`区域：${range}`);
  return lines;
}

function truncationNote(matrix: AiMatrixResult): string | undefined {
  if (!matrix.truncatedRows && !matrix.truncatedCols) return undefined;
  const parts: string[] = [];
  if (matrix.truncatedRows) parts.push(`最多 ${MAX_AI_MATRIX_ROWS} 行`);
  if (matrix.truncatedCols) parts.push(`最多 ${MAX_AI_MATRIX_COLS} 列`);
  return `提示：原始区域共 ${matrix.sourceRows} 行 × ${matrix.sourceCols} 列，超出分析上限，已截断为${parts.join("、")}的数据，结论仅覆盖截断后的数据。`;
}

/**
 * Batch 7：构造表格 AI 提示词（纯函数）。
 * - 缺失动作按 summarize 处理；
 * - explainFormula 只要求 formula，矩阵作为可选上下文；
 * - 其余动作必须有非空矩阵，否则返回 undefined（调用方转 400）；
 * - 矩阵文本硬截断到 18k 字符，保证总输入 ≤20k。
 */
export function buildSheetsAiPrompt(input: SheetsAiRunInput): SheetsAiPrompt | undefined {
  const action = normalizeSheetsAiAction(input.action) ?? "summarize";
  const matrix = normalizeAiMatrix(input.matrix);
  const note = truncationNote(matrix);
  const instruction = cleanText(input.instruction, MAX_AI_INSTRUCTION);
  const parts: string[] = [...contextLines(input)];

  if (action === "explainFormula") {
    const formula = normalizeAiFormula(input.formula);
    if (!formula) return undefined;
    parts.push(`公式：${formula}`);
    if (!isEmptyAiMatrix(matrix.rows)) {
      const headerSplit = splitAiHeaderRow(matrix.rows);
      const sampleRows = headerSplit.rows.slice(0, 30);
      const lines: string[] = [];
      if (headerSplit.headers.some((cell) => cell)) lines.push(`表头：${headerSplit.headers.join("\t")}`);
      if (sampleRows.length) lines.push(`区域数据（最多 30 行）：`, matrixToText(sampleRows).slice(0, 6_000));
      if (lines.length) parts.push("", ...lines);
      if (note) parts.push("", note);
    }
    if (instruction) parts.push("", `额外要求：${instruction}`);
    return { system: `${SYSTEM_BASE}\n${ACTION_SYSTEM[action]}`, user: parts.join("\n") };
  }

  if (isEmptyAiMatrix(matrix.rows)) return undefined;
  const headerSplit = splitAiHeaderRow(matrix.rows);
  if (headerSplit.hasHeader && headerSplit.headers.some((cell) => cell)) {
    parts.push(`表头：${headerSplit.headers.join("\t")}`);
  }
  parts.push("数据（每行一条，列用制表符分隔）：");
  let body = matrixToText(headerSplit.rows.length ? headerSplit.rows : matrix.rows);
  if (body.length > MAX_AI_MATRIX_CHARS) {
    body = body.slice(0, MAX_AI_MATRIX_CHARS);
    parts.push(body, `（数据过长，已截断到 ${MAX_AI_MATRIX_CHARS} 字符）`);
  } else {
    parts.push(body);
  }
  if (note) parts.push("", note);
  if (action === "suggestConditionalFormat") {
    const existing = formatExistingConditionalFormats(input.existingConditionalFormats);
    if (existing) parts.push("", `当前已有条件格式（避免重复建议）：${existing}`);
  }
  if (action === "suggestFormula" && instruction) {
    parts.push("", `需求：${instruction}`);
    parts.push("请只输出一个可直接粘贴到单元格的公式（以 = 开头）和一句简短说明。");
  } else if (action === "cleanData" && instruction) {
    parts.push("", `额外要求：${instruction}`);
  } else if (instruction) {
    parts.push("", `额外要求：${instruction}`);
  }
  return { system: `${SYSTEM_BASE}\n${ACTION_SYSTEM[action]}`, user: parts.join("\n") };
}

// ------------------------------------------------------------------ output

/**
 * 清洗模型输出（纯函数）：去 BOM / CRLF、去掉整体代码围栏、去掉「好的，以下是…：」
 * 引导句、折叠多余空行，最后截断到 20k 字符。
 */
export function cleanAiOutput(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  const fenced = /^```[A-Za-z0-9_+.-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  const leadIn = /^(好的|当然|没问题|以下是|这是|如下|可以)[^\n]{0,40}[:：]\s*\n/.exec(text);
  if (leadIn) text = text.slice(leadIn[0].length).trim();
  text = text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  return text.slice(0, MAX_SHEETS_AI_OUTPUT_CHARS);
}

/**
 * Batch 7：从「生成公式」结果里提取可插入单元格的公式（纯函数）。
 * 支持：首行/行首 `=…`、代码围栏内的公式、「公式：=…」前缀；找不到返回 undefined。
 */
export function extractSuggestedFormula(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const source = raw.replace(/\r\n?/g, "\n");
  const candidates: string[] = [];
  for (const rawLine of source.split("\n")) {
    let line = rawLine.trim();
    if (!line || line.startsWith("```")) continue;
    line = line
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d{1,2}[.)]\s+/, "")
      .replace(/`/g, "")
      .trim();
    const index = line.indexOf("=");
    if (index < 0) continue;
    const prefix = line.slice(0, index).trim();
    // 只接受「以 = 开头」或「公式：=… / 结果：=…」这类明确前缀，避免把正文等号当公式。
    if (prefix && !/[：:]$/.test(prefix) && !/^(公式|结果|答案|formula)$/i.test(prefix)) continue;
    const formula = line.slice(index).replace(/[，。；;,]+$/g, "").trim();
    if (formula.length >= 2) candidates.push(formula.slice(0, MAX_AI_FORMULA_CHARS));
  }
  return candidates[0];
}

// ------------------------------------------------------- chart suggestion (Batch 10)

const NUMERIC_TEXT_RE = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;
const TEMPORAL_TEXT_RE =
  /^(?:\d{4}[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?)?|\d{1,2}月|[Qq][1-4]|\d{4}年?|第?[一二三四1-4]季度)$/;

function textToNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (!NUMERIC_TEXT_RE.test(trimmed)) return undefined;
  const numeric = Number(trimmed.replace(/,/g, "").replace(/%$/, ""));
  return Number.isFinite(numeric) ? numeric : undefined;
}

/** 分类值是否像时间/月份/季度（决定折线图 vs 柱状图）。 */
function looksTemporal(categories: readonly string[]): boolean {
  const nonEmpty = categories.filter((value) => value.trim() !== "");
  if (nonEmpty.length < 2) return false;
  const temporal = nonEmpty.filter((value) => TEMPORAL_TEXT_RE.test(value.trim()));
  return temporal.length >= Math.ceil(nonEmpty.length * 0.6);
}

/** 中文/英文图表类型 → 经典推荐类型；无法识别返回 undefined。 */
export function normalizeSuggestedChartType(raw: unknown): SuggestedChartType | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim().toLowerCase();
  if (!text) return undefined;
  const direct = SUGGESTED_CHART_TYPES.find((type) => type === text);
  if (direct) return direct;
  const aliases: Record<string, SuggestedChartType> = {
    柱: "column",
    柱状图: "column",
    柱形图: "column",
    条形: "bar",
    条形图: "bar",
    折线: "line",
    折线图: "line",
    面积: "area",
    面积图: "area",
    饼图: "pie",
    饼状图: "pie",
    环形图: "pie",
    散点: "scatter",
    散点图: "scatter",
    雷达: "radar",
    雷达图: "radar",
    组合: "combo",
    组合图: "combo",
  };
  return aliases[text];
}

function chartAxisText(raw: unknown): string | undefined {
  const text = cleanText(raw, 60);
  return text || undefined;
}

/** 确定性图表推荐：首行表头 + 数值列；时间分类 → 折线，多系列 → 柱状。 */
export function recommendChartFromMatrix(
  rows: readonly string[][],
  context: { range?: string; sheetName?: string } = {},
): SuggestedChart | undefined {
  if (isEmptyAiMatrix(rows)) return undefined;
  const headerSplit = splitAiHeaderRow(rows);
  const headers = headerSplit.headers;
  const dataRows = headerSplit.rows.length ? headerSplit.rows : rows.map((row) => [...row]);
  if (!dataRows.length) return undefined;
  const columnCount = Math.max(...dataRows.map((row) => row.length), 0);
  if (!columnCount) return undefined;
  const numericColumns: number[] = [];
  const textualColumns: number[] = [];
  for (let col = 0; col < columnCount; col += 1) {
    const values = dataRows.map((row) => (row[col] ?? "").trim());
    const nonEmpty = values.filter((value) => value !== "");
    if (!nonEmpty.length) continue;
    const numeric = nonEmpty.filter((value) => textToNumber(value) !== undefined).length;
    if (numeric >= Math.ceil(nonEmpty.length * 0.6)) numericColumns.push(col);
    else textualColumns.push(col);
  }
  const categoryCol = textualColumns.length ? textualColumns[0] : undefined;
  let seriesColumns = numericColumns.filter((col) => col !== categoryCol);
  if (!seriesColumns.length) seriesColumns = numericColumns.length ? [numericColumns[0]] : [];
  const columnHeader = (col: number | undefined): string =>
    col === undefined ? "" : (headers[col] ?? "").trim();
  const xAxis = columnHeader(categoryCol) || (headers.length ? "" : "");
  const seriesNames = seriesColumns.map((col) => columnHeader(col)).filter(Boolean);
  const yAxis = seriesNames.length ? seriesNames.slice(0, 3).join("、").slice(0, 60) : undefined;
  const categoryValues = categoryCol === undefined ? [] : dataRows.map((row) => (row[categoryCol] ?? "").trim());
  let type: SuggestedChartType = "column";
  if (seriesColumns.length >= 2) type = "column";
  else if (categoryCol !== undefined && looksTemporal(categoryValues)) type = "line";
  else if (categoryCol === undefined && seriesColumns.length === 1) type = "line";
  const sheetName = cleanText(context.sheetName, 120);
  const baseTitle = yAxis && xAxis ? `${yAxis}按${xAxis}` : yAxis || (sheetName ? `${sheetName}数据图表` : "数据图表");
  return {
    type,
    title: [...baseTitle].slice(0, 120).join(""),
    range: cleanText(context.range, 200),
    ...(xAxis ? { xAxis } : {}),
    ...(yAxis ? { yAxis } : {}),
    source: "deterministic",
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | undefined {
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/```[A-Za-z0-9_+.-]*\n?([\s\S]*?)```/g, "$1")
    .trim();
  const candidates = [text];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // 继续尝试下一个候选片段。
    }
  }
  return undefined;
}

/**
 * 解析模型返回的图表推荐 JSON（容错：代码围栏、前后说明文字、中文字段名、
 * `chartType` 别名、中文类型名）。无法解析或类型非法时回退到确定性推荐并给出中文说明。
 */
export function parseSuggestedChartOutput(
  raw: unknown,
  fallback: SuggestedChart,
): { chart: SuggestedChart; note?: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { chart: fallback, note: "AI 没有返回图表推荐，已使用确定性推荐。" };
  }
  const record = extractJsonObject(raw);
  if (!record) {
    return { chart: fallback, note: "AI 返回的内容不是有效 JSON，已使用确定性推荐。" };
  }
  const type = normalizeSuggestedChartType(
    record.type ?? record.chartType ?? record.chart_type ?? record["图表类型"] ?? record["类型"],
  );
  if (!type) {
    return { chart: fallback, note: "AI 没有给出可识别的图表类型，已使用确定性推荐。" };
  }
  const title = cleanText(record.title ?? record["标题"], 120) || fallback.title;
  const xAxis =
    chartAxisText(record.xAxis ?? record.xAxisTitle ?? record["x轴"] ?? record["X轴"]) ?? fallback.xAxis;
  const yAxis =
    chartAxisText(record.yAxis ?? record.yAxisTitle ?? record["y轴"] ?? record["Y轴"]) ?? fallback.yAxis;
  return {
    chart: {
      type,
      title: [...title].slice(0, 120).join(""),
      range: fallback.range,
      ...(xAxis ? { xAxis } : {}),
      ...(yAxis ? { yAxis } : {}),
      source: "ai",
    },
  };
}

/** 图表推荐的中文摘要（HTTP / 前端 / 工具共用）。 */
export function suggestedChartSummary(chart: SuggestedChart): string {
  const label = SUGGESTED_CHART_TYPE_LABELS[chart.type];
  const axes = [chart.xAxis, chart.yAxis].filter(Boolean).join(" / ");
  return `${label}《${chart.title}》${axes ? `（${axes}）` : ""}，区域 ${chart.range}`;
}

// --------------------------------------- conditional format suggestions (Batch 12)

const CF_RULE_TYPE_LABELS: Record<string, string> = {
  cellIs: "单元格数值比较",
  textContains: "文本包含",
  duplicate: "重复值",
  dataBar: "数据条",
  colorScale: "色阶",
  iconSet: "图标集",
  rank: "前/后 N 项",
  custom: "自定义公式",
};

/** 条件格式规则的中文摘要（HTTP / 前端 / 工具共用）。 */
export function conditionalFormatRuleSummary(rule: ConditionalFormatRule): string {
  const label = CF_RULE_TYPE_LABELS[rule.type] ?? rule.type;
  const details: string[] = [];
  if (rule.type === "cellIs") {
    const operators: Record<string, string> = {
      greaterThan: "大于",
      lessThan: "小于",
      equal: "等于",
      between: "介于",
      notBetween: "不介于",
      notEqual: "不等于",
      lessThanOrEqual: "小于等于",
      greaterThanOrEqual: "大于等于",
    };
    const operator = rule.operator ? operators[rule.operator] ?? rule.operator : "";
    details.push(`${operator} ${String(rule.value1 ?? "")}${rule.value2 !== undefined ? ` ~ ${String(rule.value2)}` : ""}`.trim());
  } else if (rule.type === "textContains") {
    details.push(`包含「${rule.text ?? ""}」`);
  } else if (rule.type === "rank") {
    details.push(`${rule.rankDirection === "bottom" ? "后" : "前"} ${String(rule.rank ?? 10)} 项`);
  } else if (rule.type === "iconSet") {
    details.push(rule.iconSet ?? "arrows3");
  }
  return details.length ? `${label}：${details.join(" ")}` : label;
}

/** 建议列表的中文摘要（HTTP `text` / 前端预览 / 工具返回共用）。 */
export function suggestedConditionalFormatSummary(rules: readonly SuggestedConditionalFormatRule[]): string {
  return rules
    .map((suggestion) => `${suggestion.range} ${conditionalFormatRuleSummary(suggestion.rule)}`)
    .join("；");
}

/** 把已有条件格式压成简短文本（提示词里避免重复建议）。 */
function formatExistingConditionalFormats(raw: unknown): string | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const parts: string[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const range = cleanText(record.range, 120);
    const rules = Array.isArray(record.rules) ? record.rules : [];
    const types = rules
      .map((rule) => (rule && typeof rule === "object" ? cleanText((rule as Record<string, unknown>).type, 40) : ""))
      .filter(Boolean);
    if (range) parts.push(`${range}（${types.join("/") || "规则"}）`);
  }
  return parts.length ? parts.join("；").slice(0, 2_000) : undefined;
}

/** 按矩阵列构造数据行区域（表头行不进入建议区域）。 */
function matrixColumnRange(
  startRow: number,
  startCol: number,
  colOffset: number,
  dataRowCount: number,
): string {
  const col = startCol + colOffset;
  const endRow = Math.max(startRow, startRow + Math.max(1, dataRowCount) - 1);
  return formatRange({ startRow, startCol: col, endRow, endCol: col });
}

/** 分位数（0–100；空数组返回 undefined）。 */
function percentileOf(values: readonly number[], percentile: number): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((percentile / 100) * (sorted.length - 1))));
  return sorted[index];
}

/**
 * Batch 12：确定性条件格式建议（纯函数，无模型时兜底）。
 *
 * 规则：
 *   - 数值列（≥60% 非空值为数字且 ≥2 个值）：高值（>75% 分位）红底、低值（<25% 分位）绿底、
 *     数据条直观比较大小；
 *   - 文本列（≥3 个非空值且存在重复）：重复值黄底高亮；
 *   - 最多 5 条；没有可建议内容时对整体区域给一条重复值规则；矩阵为空返回 []。
 */
export function recommendConditionalFormatsFromMatrix(
  rows: readonly string[][],
  context: { range?: string; sheetName?: string; rowCount?: number; colCount?: number } = {},
): SuggestedConditionalFormatRule[] {
  if (isEmptyAiMatrix(rows)) return [];
  const headerSplit = splitAiHeaderRow(rows);
  const dataRows = headerSplit.rows.length ? headerSplit.rows : rows.map((row) => [...row]);
  if (!dataRows.length) return [];
  const width = Math.max(...dataRows.map((row) => row.length), 0);
  if (!width) return [];
  const rangeText = cleanText(context.range, 200);
  const parsed = rangeText
    ? parseSheetRange(rangeText, {
        rowCount: context.rowCount,
        colCount: context.colCount,
        allowWholeColumn: true,
        allowWholeRow: true,
      })
    : undefined;
  const contextRange = parsed?.ok ? parsed.range : undefined;
  const startRow = contextRange?.startRow ?? 0;
  const startCol = contextRange?.startCol ?? 0;
  const dataStartRow = headerSplit.hasHeader ? startRow + 1 : startRow;
  const dataRowCount = dataRows.length;
  const header = (col: number): string => (headerSplit.headers[col] ?? "").trim();
  const columnRange = (col: number): string =>
    matrixColumnRange(dataStartRow, startCol, col, dataRowCount);
  const rules: SuggestedConditionalFormatRule[] = [];
  const push = (suggestion: SuggestedConditionalFormatRule) => {
    if (rules.length >= 5) return;
    rules.push(suggestion);
  };
  for (let col = 0; col < width; col += 1) {
    const values = dataRows.map((row) => (row[col] ?? "").trim());
    const nonEmpty = values.filter((value) => value !== "");
    if (nonEmpty.length < 2) continue;
    const numeric = nonEmpty.map((value) => textToNumber(value)).filter((value): value is number => value !== undefined);
    const numericRatio = numeric.length / nonEmpty.length;
    const name = header(col) || colLabel(startCol + col);
    if (numeric.length >= 2 && numericRatio >= 0.6) {
      const uniqueValues = [...new Set(numeric)];
      if (uniqueValues.length < 2) continue;
      const min = Math.min(...numeric);
      const max = Math.max(...numeric);
      const high = percentileOf(numeric, 75);
      const low = percentileOf(numeric, 25);
      if (high !== undefined && high > min && high < max) {
        push({
          range: columnRange(col),
          rule: { type: "cellIs", operator: "greaterThan", value1: high, style: { bg: "#fde2e1", color: "#9c0006", bold: true } },
          reason: `「${name}」高于 75% 分位（>${high}）的数值高亮，便于定位头部数据`,
        });
      }
      if (low !== undefined && low > min && low < max) {
        push({
          range: columnRange(col),
          rule: { type: "cellIs", operator: "lessThan", value1: low, style: { bg: "#e2f0d9", color: "#375623" } },
          reason: `「${name}」低于 25% 分位（<${low}）的数值标绿，便于发现异常低值`,
        });
      }
      push({
        range: columnRange(col),
        rule: { type: "dataBar", positiveColor: "#638ec6", negativeColor: "#e06666" },
        reason: `用数据条直观比较「${name}」的数值大小`,
      });
      continue;
    }
    const unique = new Set(nonEmpty);
    if (nonEmpty.length >= 3 && unique.size < nonEmpty.length) {
      push({
        range: columnRange(col),
        rule: { type: "duplicate", style: { bg: "#fff2cc", color: "#7f6000", bold: true } },
        reason: `「${name}」存在重复值（${nonEmpty.length} 个非空 / ${unique.size} 个唯一），高亮重复项便于核对`,
      });
    }
  }
  if (!rules.length) {
    const fullRange = contextRange
      ? formatRange(contextRange)
      : formatRange({ startRow, startCol, endRow: startRow + Math.max(1, rows.length) - 1, endCol: startCol + width - 1 });
    rules.push({
      range: fullRange,
      rule: { type: "duplicate", style: { bg: "#fff2cc", color: "#7f6000", bold: true } },
      reason: "区域数据没有明显的数值规律：先高亮重复值便于人工核对",
    });
  }
  return rules.slice(0, MAX_CONDITIONAL_FORMAT_SUGGESTIONS);
}

export interface SuggestedFormatParseLimits {
  /** 工作表行数（用于校验建议区域，缺省不做行数校验）。 */
  rowCount?: number;
  colCount?: number;
  /** 当前工作表名（建议区域可带同名表前缀）。 */
  sheetName?: string;
}

export interface SuggestedFormatParseResult {
  rules: SuggestedConditionalFormatRule[];
  /** true = 至少采纳了一条模型给出的建议；false = 全部回退到确定性规则。 */
  usedAi: boolean;
  note?: string;
}

/**
 * Batch 12：解析模型返回的条件格式建议 JSON（容错）。
 *
 * 支持：纯 JSON / 代码围栏 / 前后说明文字 / `{rules:[…]}` 或裸数组 / rule 平铺在建议项上。
 * 单条规则走 `normalizeConditionalRule` 全量校验（8 种规则、样式白名单、阈值边界），
 * 非法区域 / 非法规则被跳过；全部非法或无法解析时回退确定性建议并给出中文 note。
 */
export function parseSuggestedConditionalFormatsOutput(
  raw: unknown,
  fallback: SuggestedConditionalFormatRule[],
  limits: SuggestedFormatParseLimits = {},
): SuggestedFormatParseResult {
  const fail = (note: string): SuggestedFormatParseResult => ({ rules: fallback, usedAi: false, note });
  if (typeof raw !== "string" || !raw.trim()) return fail("AI 没有返回条件格式建议，已使用确定性规则建议。");
  const record = extractJsonObject(raw);
  let rawRules: unknown = undefined;
  if (record) rawRules = record.rules ?? record.Rules ?? record["规则"];
  if (rawRules === undefined) {
    const arrayStart = raw.indexOf("[");
    const arrayEnd = raw.lastIndexOf("]");
    if (arrayStart >= 0 && arrayEnd > arrayStart) {
      try {
        rawRules = JSON.parse(raw.slice(arrayStart, arrayEnd + 1)) as unknown;
      } catch {
        rawRules = undefined;
      }
    }
  }
  if (!Array.isArray(rawRules)) return fail("AI 返回的内容不是有效的条件格式 JSON，已使用确定性规则建议。");
  const rules: SuggestedConditionalFormatRule[] = [];
  const seen = new Set<string>();
  for (const item of rawRules.slice(0, MAX_CONDITIONAL_FORMAT_SUGGESTIONS * 2)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const range = cleanText(entry.range, 200);
    const rule = normalizeConditionalRule(entry.rule ?? entry);
    if (!rule) continue;
    if (!range) continue;
    const parsed = parseSheetRange(range, {
      rowCount: limits.rowCount,
      colCount: limits.colCount,
      allowWholeColumn: true,
      allowWholeRow: true,
    });
    if (!parsed.ok) continue;
    if (limits.rowCount !== undefined && parsed.range.endRow >= limits.rowCount) continue;
    if (limits.colCount !== undefined && parsed.range.endCol >= limits.colCount) continue;
    if (limits.sheetName && parsed.range.sheet && parsed.range.sheet.toLowerCase() !== limits.sheetName.toLowerCase()) {
      continue;
    }
    const normalizedRange = formatRange(parsed.range);
    const key = `${normalizedRange}|${JSON.stringify(rule)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const reason = cleanText(entry.reason, MAX_FORMAT_SUGGESTION_REASON);
    rules.push({ range: normalizedRange, rule, ...(reason ? { reason } : {}) });
    if (rules.length >= MAX_CONDITIONAL_FORMAT_SUGGESTIONS) break;
  }
  if (!rules.length) return fail("AI 给出的条件格式建议全部无效（区域或规则不合法），已使用确定性规则建议。");
  return { rules, usedAi: true };
}

/** 建议区域是否落在选中区域内（AI 越界建议会被丢弃；缺省区域时不做限制）。 */
export function suggestionRangeWithinContext(
  range: string,
  contextRange: string | undefined,
  limits: SuggestedFormatParseLimits = {},
): boolean {
  if (!contextRange) return true;
  const target = parseSheetRange(range, {
    rowCount: limits.rowCount,
    colCount: limits.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  const context = parseSheetRange(contextRange, {
    rowCount: limits.rowCount,
    colCount: limits.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!target.ok || !context.ok) return false;
  return (
    target.range.startRow >= context.range.startRow &&
    target.range.endRow <= context.range.endRow &&
    target.range.startCol >= context.range.startCol &&
    target.range.endCol <= context.range.endCol
  );
}

interface ResolvedSheetsAiModel {
  models: ReturnType<PiModule["getModels"]>;
  model: ReturnType<PiModule["resolveModel"]>;
  pi: PiModule;
  label: string;
}

/**
 * 解析 store 里配置的模型；未配置 Key / 无可用模型返回 undefined。
 * 与 onboarding-llm 一样优先看 `hasApiKey`，再兜底 `hasProviderEnv` / `apiKeyFor`。
 */
async function resolveSheetsAiModel(store: Store): Promise<ResolvedSheetsAiModel | undefined> {
  try {
    const settings = store.getSettings();
    if (!store.hasApiKey(settings.provider)) return undefined;
    const [providers, pi] = await Promise.all([
      import("../../providers.js"),
      import("../../pi.js"),
    ]);
    const hasEnv = (providers as ProvidersModule).hasProviderEnv(settings.provider);
    if (!hasEnv && !store.apiKeyFor(settings.provider)) return undefined;
    const models = pi.getModels();
    const model = pi.resolveModel(models, settings.provider, settings.model);
    return {
      models,
      model,
      pi,
      label: String(settings.model || (model as { id?: unknown }).id || "model"),
    };
  } catch {
    return undefined;
  }
}

/**
 * 默认执行器：一次 Agent 调用（无工具），收集 assistant 文本。
 * temperature 通过 `onPayload` 注入请求体；Gemini 的 temperature 在 generationConfig 里，
 * 检测到就跳过（低温度是「尽量」，不是功能正确性前提）。
 */
function createAgentRunner(store: Store, resolved: ResolvedSheetsAiModel): SheetsAiRunner {
  return async ({ system, user, temperature }) => {
    const agent = new HeronAgent({
      initialState: {
        systemPrompt: system,
        model: resolved.model,
        tools: [],
        thinkingLevel: "off",
      },
      streamFn: resolved.models.streamSimple.bind(resolved.models),
      getApiKey: (provider: string) => store.apiKeyFor(provider),
      onPayload: (payload: unknown) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
        const record = payload as Record<string, unknown>;
        if ("generationConfig" in record || "temperature" in record) return undefined;
        return { ...record, temperature };
      },
    });
    let text = "";
    agent.subscribe((event: { type?: string; message?: { role?: string } }) => {
      if (event?.type === "message_end" && event.message?.role === "assistant") {
        text = resolved.pi.extractAssistantText(event.message);
      }
    });
    // 超时计时器必须在成功路径上清理，否则 30s 后迟到的 reject 会变成 unhandledRejection。
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        agent.prompt(user),
        new Promise((_, reject) => {
          timer = setTimeout(() => { agent.abort(); reject(new SheetsAiTimeoutError()); }, SHEETS_AI_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return text;
  };
}

function failure(code: SheetsAiFailureCode, error: string): SheetsAiResult {
  return { ok: false, code, error };
}

/**
 * 执行一次表格 AI 任务。
 *
 * @param store 用来读取 provider/model 配置与 API Key（不写库）
 * @param input action + matrix / formula / instruction / sheetName / range
 * @param runner 可选执行器；测试注入 fake runner 时不做配置检查、不触网
 */
export async function runSheetsAi(
  store: Store,
  input: SheetsAiRunInput,
  runner?: SheetsAiRunner,
): Promise<SheetsAiResult> {
  const action = normalizeSheetsAiAction(input.action);
  if (!action) {
    return failure(
      "ai_bad_action",
      `未知的 AI 动作「${cleanText(input.action, 40) || "空"}」，支持：数据摘要 / 解释公式 / 生成公式 / 清洗建议 / 生成图表 / 条件格式建议。`,
    );
  }
  // Batch 10：图表推荐是「可执行」动作 —— 未配置模型 / 模型失败也回退到确定性推荐，
  // 因此不返回 ai_unavailable，而是带 chart + note 的成功结果。
  if (action === "suggestChart") return runSuggestChart(store, input, runner);
  // Batch 12：条件格式建议同理（无模型时按数值列高/低值、重复值给确定性建议）。
  if (action === "suggestConditionalFormat") return runSuggestConditionalFormat(store, input, runner);
  const prompt = buildSheetsAiPrompt({ ...input, action });
  if (!prompt) {
    if (action === "explainFormula") {
      return failure("ai_bad_formula", "公式不能为空：请先选中一个含公式的单元格，或粘贴要解释的公式（以 = 开头）。");
    }
    return failure("ai_empty", "没有可分析的数据：请先选中包含数据的区域（空白区域无法分析）。");
  }
  let execute = runner;
  if (!execute) {
    const resolved = await resolveSheetsAiModel(store);
    if (!resolved) return failure("ai_unavailable", SHEETS_AI_UNAVAILABLE_MESSAGE);
    execute = createAgentRunner(store, resolved);
  }
  const model = cleanText(store.getSettings().model, 120) || "configured-model";
  try {
    const raw = await execute({ ...prompt, temperature: SHEETS_AI_TEMPERATURE });
    const text = cleanAiOutput(raw);
    if (!text) return failure("ai_failed", "AI 没有返回任何内容，请稍后重试。");
    return { ok: true, action, text, model };
  } catch (error) {
    if (error instanceof SheetsAiTimeoutError) {
      return failure("ai_timeout", "AI 生成超时（30 秒），请稍后重试或缩小选中区域。");
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure("ai_failed", `AI 生成失败：${message.slice(0, 160)}，请稍后重试。`);
  }
}

/**
 * Batch 10：图表推荐动作。
 *   - 区域为空 → `ai_empty`；
 *   - 始终先按确定性规则（首行表头 + 数值列）算出保底推荐；
 *   - 有可用模型时请模型输出 JSON 推荐，解析失败 / 上游失败 / 未配置模型都回退到
 *     保底推荐，并通过 `note` 给出中文原因（HTTP 仍返回 200，前端可直接创建图表）。
 */
async function runSuggestChart(
  store: Store,
  input: SheetsAiRunInput,
  runner?: SheetsAiRunner,
): Promise<SheetsAiResult> {
  const matrix = normalizeAiMatrix(input.matrix);
  const fallback = recommendChartFromMatrix(matrix.rows, {
    range: cleanText(input.range, 200),
    sheetName: cleanText(input.sheetName, 120),
  });
  if (!fallback) {
    return failure("ai_empty", "没有可分析的数据：请先选中包含表头与数值的区域（空白区域无法推荐图表）。");
  }
  const success = (chart: SuggestedChart, model: string, note?: string): SheetsAiResult => ({
    ok: true,
    action: "suggestChart",
    text: `已推荐${suggestedChartSummary(chart)}`,
    model,
    chart,
    fromAi: chart.source === "ai",
    ...(note ? { note } : {}),
  });
  const prompt = buildSheetsAiPrompt({ ...input, action: "suggestChart" });
  if (!prompt) return success(fallback, "确定性规则", "数据为空，已使用确定性推荐。");
  const modelName = cleanText(store.getSettings().model, 120) || "configured-model";
  let execute = runner;
  if (!execute) {
    const resolved = await resolveSheetsAiModel(store);
    if (!resolved) {
      return success(fallback, "确定性规则", `${SHEETS_AI_UNAVAILABLE_MESSAGE}已按确定性规则推荐图表。`);
    }
    execute = createAgentRunner(store, resolved);
  }
  try {
    const raw = await execute({ ...prompt, temperature: SHEETS_AI_TEMPERATURE });
    const text = cleanAiOutput(raw);
    if (!text) return success(fallback, modelName, "AI 没有返回内容，已使用确定性推荐。");
    const parsed = parseSuggestedChartOutput(text, fallback);
    return success(parsed.chart, parsed.chart.source === "ai" ? modelName : "确定性规则", parsed.note);
  } catch (error) {
    if (error instanceof SheetsAiTimeoutError) {
      return success(fallback, "确定性规则", "AI 生成超时（30 秒），已使用确定性推荐图表。");
    }
    const message = error instanceof Error ? error.message : String(error);
    return success(fallback, "确定性规则", `AI 生成失败（${message.slice(0, 120)}），已使用确定性推荐图表。`);
  }
}

/**
 * Batch 12：条件格式建议动作。
 *   - 区域为空 → `ai_empty`；
 *   - 始终先按确定性规则（数值列高/低值、数据条、重复值）算出保底建议；
 *   - 有可用模型时请模型输出 `{rules:[{range, rule, reason}]}` JSON，解析失败 / 上游失败 /
 *     未配置模型都回退到保底建议，并通过 `note` 给出中文原因（HTTP 仍返回 200）；
 *   - 建议只读：不写工作簿、不推进 revision，应用由 `applyConditionalFormatSuggestions` 完成。
 */
async function runSuggestConditionalFormat(
  store: Store,
  input: SheetsAiRunInput,
  runner?: SheetsAiRunner,
): Promise<SheetsAiResult> {
  const matrix = normalizeAiMatrix(input.matrix);
  const rowCount = Number.isFinite(Number(input.sheetRowCount)) ? Math.trunc(Number(input.sheetRowCount)) : undefined;
  const colCount = Number.isFinite(Number(input.sheetColCount)) ? Math.trunc(Number(input.sheetColCount)) : undefined;
  const sheetName = cleanText(input.sheetName, 120);
  const range = cleanText(input.range, 200);
  const limits: SuggestedFormatParseLimits = {
    ...(rowCount !== undefined ? { rowCount } : {}),
    ...(colCount !== undefined ? { colCount } : {}),
    ...(sheetName ? { sheetName } : {}),
  };
  const fallback = recommendConditionalFormatsFromMatrix(matrix.rows, {
    range,
    ...(sheetName ? { sheetName } : {}),
    ...(rowCount !== undefined ? { rowCount } : {}),
    ...(colCount !== undefined ? { colCount } : {}),
  });
  if (!fallback.length) {
    return failure("ai_empty", "没有可分析的数据：请先选中包含数据的区域（空白区域无法建议条件格式）。");
  }
  const success = (
    rules: SuggestedConditionalFormatRule[],
    model: string,
    usedAi: boolean,
    note?: string,
  ): SheetsAiResult => ({
    ok: true,
    action: "suggestConditionalFormat",
    text: `已建议 ${rules.length} 条条件格式：${suggestedConditionalFormatSummary(rules)}`,
    model,
    rules,
    fromAi: usedAi,
    ...(note ? { note } : {}),
  });
  const prompt = buildSheetsAiPrompt({ ...input, action: "suggestConditionalFormat" });
  if (!prompt) return success(fallback, "确定性规则", false, "数据为空，已使用确定性规则建议。");
  const modelName = cleanText(store.getSettings().model, 120) || "configured-model";
  let execute = runner;
  if (!execute) {
    const resolved = await resolveSheetsAiModel(store);
    if (!resolved) {
      return success(
        fallback,
        "确定性规则",
        false,
        `${SHEETS_AI_UNAVAILABLE_MESSAGE}已按确定性规则建议条件格式（数值高/低值、数据条与重复值）。`,
      );
    }
    execute = createAgentRunner(store, resolved);
  }
  try {
    const raw = await execute({ ...prompt, temperature: SHEETS_AI_TEMPERATURE });
    const text = cleanAiOutput(raw);
    if (!text) return success(fallback, modelName, false, "AI 没有返回内容，已使用确定性规则建议。");
    const parsed = parseSuggestedConditionalFormatsOutput(text, fallback, limits);
    // 只保留落在选中区域内的建议；越界建议视为无效并回退到确定性建议（保持全部可用）。
    const within = parsed.rules.filter((suggestion) => suggestionRangeWithinContext(suggestion.range, range, limits));
    const rules = within.length ? within.slice(0, MAX_CONDITIONAL_FORMAT_SUGGESTIONS) : fallback;
    const usedAi = parsed.usedAi && within.length > 0;
    return success(rules, usedAi ? modelName : "确定性规则", usedAi, parsed.note);
  } catch (error) {
    if (error instanceof SheetsAiTimeoutError) {
      return success(fallback, "确定性规则", false, "AI 生成超时（30 秒），已使用确定性规则建议条件格式。");
    }
    const message = error instanceof Error ? error.message : String(error);
    return success(
      fallback,
      "确定性规则",
      false,
      `AI 生成失败（${message.slice(0, 120)}），已使用确定性规则建议条件格式。`,
    );
  }
}
