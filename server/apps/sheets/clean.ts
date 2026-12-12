/**
 * 在线表格 — 确定性数据清洗（Batch 10）。
 *
 * Batch 7 的「清洗建议」只输出中文建议（AI 只读）；Batch 10 增加真正的
 * **执行动作**：对选中区域做一套固定、可复现的文本清洗，不调用任何模型：
 *
 *   1. 去除不可见字符（零宽/软连字符/BOM/控制字符）；
 *   2. 全角数字/字母与常用全角标点转半角；
 *   3. 去首尾空格、把连续空格（含全角空格）合并为一个普通空格；
 *   4. 空字符串（或清洗后为空）→ 空值（删除单元格内容）；
 *   5. 数字文本统一：`"1,200"` → `1200`（可选把 `"12.5%"` → `0.125`）；
 *   6. 文本日期统一为 `YYYY-MM-DD` 文本。
 *
 * 约束：
 *   - 只处理「字符串输入」，公式（`=` 开头）、错误值单元格、数字/布尔/空值原样跳过；
 *   - 前导零文本（如 `"007"`）保留为文本，避免把编号类数据误转成数字；
 *   - 纯函数 `cleanCells` 不读写数据库，服务层负责保护校验、revision 与落库；
 *   - 报告里同时给出汇总（cellsChanged / operations）与逐格前后值（preview），
 *     前端据此做预览与「撤销」。
 */
import type { CellInput } from "./model.js";

/** 单格清洗操作类型（按实际命中的操作记录，顺序固定便于测试）。 */
export const CLEAN_OPERATION_TYPES = [
  "removeInvisible",
  "fullwidth",
  "trim",
  "collapseSpaces",
  "emptyToNull",
  "numberText",
  "percentText",
  "dateText",
] as const;

export type CleanOperationType = (typeof CLEAN_OPERATION_TYPES)[number];

/** 操作的中文名（报告 / HTTP / Agent 文本共用）。 */
export const CLEAN_OPERATION_LABELS: Record<CleanOperationType, string> = {
  removeInvisible: "去除不可见字符",
  fullwidth: "全角转半角",
  trim: "去除首尾空格",
  collapseSpaces: "合并多余空格",
  emptyToNull: "空字符串置空",
  numberText: "数字文本转数值",
  percentText: "百分比文本转数值",
  dateText: "统一日期文本",
};

/** 预览最多返回的变更条数（避免把整张表塞进响应）。 */
export const MAX_CLEAN_PREVIEW = 200;
/** 清洗区域单元格上限（与一次格式化上限同量级，防止超大区域拖慢请求）。 */
export const MAX_CLEAN_CELLS = 200_000;

export interface CleanCellInput {
  ref: string;
  input: CellInput | undefined;
  /** 服务端公式引擎给出的错误值（`#DIV/0!` 等）；错误单元格跳过。 */
  error?: string;
  /** 动态数组 spill 出来的只读单元格；跳过。 */
  spilled?: boolean;
}

export interface CleanCellChange {
  ref: string;
  before: CellInput;
  after: CellInput;
  operations: CleanOperationType[];
}

export interface CleanOperationSummary {
  type: CleanOperationType;
  label: string;
  count: number;
  refs: string[];
}

export interface CleanReport {
  cellsChanged: number;
  /** 按 CLEAN_OPERATION_TYPES 顺序汇总的操作计数（只包含命中过的类型）。 */
  operations: CleanOperationSummary[];
  /** 逐格前后值（最多 MAX_CLEAN_PREVIEW 条；完整变更在 `changes`）。 */
  preview: CleanCellChange[];
  /** 被检查但跳过的单元格数（公式 / 错误值 / 非文本）。 */
  skipped: number;
  /** 本次是否按「百分比文本转数值」处理（可选行为）。 */
  percent: boolean;
}

/** 纯函数批量清洗结果：除报告外带完整变更列表（服务层据此写回，HTTP 只回传报告）。 */
export interface CleanExecution extends CleanReport {
  /** 全部变更（不含跳过的单元格）；数量受 CLEAN_OPERATION 区域上限约束。 */
  changes: CleanCellChange[];
}

export interface CleanOptions {
  /** 把 `"12.5%"` 转成 `0.125`（默认 false：保留百分比文本）。 */
  percent?: boolean;
  previewLimit?: number;
}

const INVISIBLE_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2028\u2029\u2060\ufeff]/g;

/** 全角数字/字母 + 常用全角标点 → 半角（利用码位偏移一次性处理）。 */
export function toHalfWidthText(text: string): string {
  let output = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code >= 0xff01 && code <= 0xff5e) {
      output += String.fromCodePoint(code - 0xfee0);
    } else if (code === 0x3000) {
      output += " ";
    } else {
      output += char;
    }
  }
  return output;
}

/** `YYYY-MM-DD` / `YYYY/M/D` / `YYYY.M.D` / `YYYY年M月D日` → `YYYY-MM-DD`；非法日期返回 undefined。 */
export function normalizeDateText(text: string): string | undefined {
  const match =
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text) ??
    /^(\d{4})年(\d{1,2})月(\d{1,2})日?$/.exec(text);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1) return undefined;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return undefined;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * 数字文本 → number；`percent` 为 true 时把百分比文本换算成小数。
 * 返回 undefined 表示保持文本（含前导零编号、非有限数值、科学计数法）。
 */
export function parseNumberText(text: string, percent = false): number | undefined {
  // 保留前导零文本（"007" / "0012" 多为编号，转型会丢信息）。
  if (/^[+-]?0\d/.test(text)) return undefined;
  const percentMatch = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?%$/.exec(text);
  if (percentMatch) {
    if (!percent) return undefined;
    const fraction = percentMatch[3] ? Number(`0.${percentMatch[3]}`) : 0;
    const numeric = Number(`${percentMatch[2].replace(/,/g, "")}`) + fraction;
    if (!Number.isFinite(numeric)) return undefined;
    return percentMatch[1] === "-" ? -numeric / 100 : numeric / 100;
  }
  const plainMatch = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.exec(text);
  if (!plainMatch) return undefined;
  const numeric = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return undefined;
  if (Number.isInteger(numeric) && !Number.isSafeInteger(numeric)) return undefined;
  return numeric;
}

interface TextCleanResult {
  value: CellInput;
  operations: CleanOperationType[];
}

/**
 * 清洗一个单元格的文本输入（纯函数）。返回的 `value` 为 null 表示清空内容。
 * 非字符串输入原样返回（由调用方跳过），调用方也不应把公式传进来。
 */
export function cleanCellText(raw: string, options: CleanOptions = {}): TextCleanResult {
  const operations: CleanOperationType[] = [];
  let value = raw;

  const stripped = value.replace(INVISIBLE_RE, "");
  if (stripped !== value) {
    operations.push("removeInvisible");
    value = stripped;
  }

  const half = toHalfWidthText(value);
  if (half !== value) {
    operations.push("fullwidth");
    value = half;
  }

  const trimmed = value.trim();
  if (trimmed !== value) {
    operations.push("trim");
    value = trimmed;
  }

  const collapsed = value.replace(/ {2,}/g, " ");
  if (collapsed !== value) {
    operations.push("collapseSpaces");
    value = collapsed;
  }

  if (value === "") {
    return { value: null, operations: [...operations, "emptyToNull"] };
  }

  const date = normalizeDateText(value);
  if (date !== undefined) {
    return { value: date, operations: [...operations, "dateText"] };
  }

  const percent = options.percent === true && /%$/.test(value);
  const numeric = parseNumberText(value, percent);
  if (numeric !== undefined) {
    return { value: numeric, operations: [...operations, percent ? "percentText" : "numberText"] };
  }

  return { value, operations };
}

/**
 * 批量清洗（纯函数）：只处理非空字符串输入；公式 / 错误值 / spill / 非文本一律跳过。
 * 无变化的单元格不会出现在 preview 里，也不计入 cellsChanged。
 */
export function cleanCells(cells: readonly CleanCellInput[], options: CleanOptions = {}): CleanExecution {
  const percent = options.percent === true;
  const previewLimit = Math.max(0, Math.trunc(options.previewLimit ?? MAX_CLEAN_PREVIEW));
  const counts = new Map<CleanOperationType, { count: number; refs: string[] }>();
  const preview: CleanCellChange[] = [];
  const changes: CleanCellChange[] = [];
  let cellsChanged = 0;
  let skipped = 0;
  for (const cell of cells) {
    const input = cell.input;
    if (cell.spilled === true || cell.error !== undefined) {
      skipped += 1;
      continue;
    }
    if (typeof input !== "string") {
      skipped += 1;
      continue;
    }
    if (input.startsWith("=")) {
      skipped += 1;
      continue;
    }
    const cleaned = cleanCellText(input, { percent });
    if (cleaned.operations.length === 0) {
      // 文本本身没有需要清洗的内容：也跳过，不算变更。
      skipped += 1;
      continue;
    }
    const changed = cleaned.value !== input;
    for (const operation of cleaned.operations) {
      const entry = counts.get(operation) ?? { count: 0, refs: [] };
      entry.count += 1;
      if (entry.refs.length < 50) entry.refs.push(cell.ref);
      counts.set(operation, entry);
    }
    if (!changed) {
      skipped += 1;
      continue;
    }
    cellsChanged += 1;
    const change: CleanCellChange = {
      ref: cell.ref,
      before: input,
      after: cleaned.value,
      operations: cleaned.operations,
    };
    changes.push(change);
    if (preview.length < previewLimit) preview.push(change);
  }
  const operations: CleanOperationSummary[] = [];
  for (const type of CLEAN_OPERATION_TYPES) {
    const entry = counts.get(type);
    if (!entry) continue;
    operations.push({ type, label: CLEAN_OPERATION_LABELS[type], count: entry.count, refs: entry.refs });
  }
  return { cellsChanged, operations, preview, skipped, percent, changes };
}

/** 操作摘要的中文文本（HTTP / Agent / 前端共用；空报告返回「没有需要清洗的内容」）。 */
export function cleanReportSummary(report: Pick<CleanReport, "cellsChanged" | "operations">): string {
  if (!report.cellsChanged) return "没有需要清洗的内容";
  const parts = report.operations.map((operation) => `${operation.label} ${operation.count}`);
  return `变更 ${report.cellsChanged} 个单元格（${parts.join("、")}）`;
}
