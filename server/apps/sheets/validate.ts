/**
 * 在线表格 — 公式校验（Batch 3）。
 *
 * `GET /api/office/sheets/:id/validate` 与 Agent 工具 `sheets_formula_audit` 共用：
 * 扫描工作簿里所有「非空公式单元格」，逐条检查并返回中文问题清单：
 *   - syntax：语法错误（缺括号/引号、非法字符等）；
 *   - unknown_function：未知函数（如 =FOO(1)）；
 *   - missing_sheet：引用了不存在的工作表（=不存在!A1）；
 *   - error_value：求值得到 #REF! / #DIV/0! / #VALUE! / #N/A / #NUM! / #CIRC! 等错误值。
 *
 * 只读：不修改工作簿；公式求值复用 formula.ts 的缓存求值器。
 */
import type { OfficeDb } from "../db.js";
import { parseCellRef } from "./model.js";
import {
  createEvaluator,
  formulaSyntaxError,
  isFormulaError,
  isSupportedFunction,
  parseFormula,
  type AstNode,
} from "./formula.js";
import { SheetsError, getSheetRow, loadWorkbook } from "./service.js";

/** 单条校验问题的错误类别。 */
export type FormulaIssueCode = "syntax" | "unknown_function" | "missing_sheet" | "error_value";

export interface FormulaIssue {
  sheetId: string;
  sheetName: string;
  /** 问题单元格（A1 记法）。 */
  ref: string;
  /** 原始公式（含 "="）。 */
  formula: string;
  code: FormulaIssueCode;
  /** 中文、可操作的说明。 */
  message: string;
}

export interface FormulaAuditResult {
  issues: FormulaIssue[];
  /** 实际求值检查的公式数（超大工作簿封顶，避免一次校验卡死）。 */
  checked: number;
  /** 工作簿中非空公式单元格总数（含未求值的部分）。 */
  formulaCount: number;
}

/** 单次校验最多求值多少条公式（其余只做语法/静态检查，不参与 checked）。 */
export const MAX_AUDIT_FORMULAS = 20_000;

const ERROR_MESSAGES: Record<string, string> = {
  "#REF!": "公式引用了无效的单元格或区域（#REF!），可能是行列被删除",
  "#DIV/0!": "除数为零（#DIV/0!）",
  "#VALUE!": "公式参数类型不匹配（#VALUE!）",
  "#NAME?": "公式包含未知函数或名称（#NAME?）",
  "#N/A": "查找值不存在（#N/A）",
  "#NUM!": "数值无效或超出允许范围（#NUM!）",
  "#NULL!": "区域交集为空（#NULL!）",
  "#CIRC!": "存在循环引用（#CIRC!）",
};

function errorMessage(code: string): string {
  return ERROR_MESSAGES[code] ?? `公式计算出错（${code}）`;
}

interface AuditContext {
  sheetNames: Set<string>;
  sheetIds: Set<string>;
  /** 同一单元格只报第一条静态问题。 */
}

/** 遍历 AST 收集静态问题：未知函数、引用不存在的工作表。 */
function staticIssueOf(node: AstNode, context: AuditContext, depth = 0): { code: FormulaIssueCode; message: string } | undefined {
  if (depth > 200) return undefined;
  switch (node.kind) {
    case "call": {
      if (!isSupportedFunction(node.name)) {
        return { code: "unknown_function", message: `未知函数：${node.name}（请检查函数名拼写，或改用已支持函数）` };
      }
      for (const arg of node.args) {
        const nested = staticIssueOf(arg, context, depth + 1);
        if (nested) return nested;
      }
      return undefined;
    }
    case "ref":
    case "range": {
      const sheet = node.sheet;
      if (sheet && !context.sheetIds.has(sheet) && !context.sheetNames.has(sheet.toLowerCase())) {
        return { code: "missing_sheet", message: `引用了不存在的工作表：${sheet}` };
      }
      return undefined;
    }
    case "unary":
      return staticIssueOf(node.operand, context, depth + 1);
    case "percent":
      return staticIssueOf(node.operand, context, depth + 1);
    case "binary":
      return staticIssueOf(node.left, context, depth + 1) ?? staticIssueOf(node.right, context, depth + 1);
    default:
      return undefined;
  }
}

/** 扫描工作簿所有公式单元格并返回问题清单（按工作表顺序、单元格行列排序）。 */
export function auditFormulas(db: OfficeDb, id: string): FormulaAuditResult {
  const row = getSheetRow(db, id);
  if (!row) throw new SheetsError(404, "not_found", "表格不存在");
  const workbook = loadWorkbook(row);
  const evaluator = createEvaluator(workbook);
  const context: AuditContext = {
    sheetNames: new Set(workbook.sheets.map((sheet) => sheet.name.toLowerCase())),
    sheetIds: new Set(workbook.sheets.map((sheet) => sheet.id)),
  };
  const issues: FormulaIssue[] = [];
  let checked = 0;
  let formulaCount = 0;

  for (const sheet of workbook.sheets) {
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      const input = cell.input;
      if (typeof input !== "string" || !input.startsWith("=")) continue;
      formulaCount += 1;
      const parsed = parseFormula(input);
      if (!parsed.ok) {
        issues.push({
          sheetId: sheet.id,
          sheetName: sheet.name,
          ref,
          formula: input,
          code: "syntax",
          message: `公式语法错误：${formulaSyntaxError(input) ?? "无法解析"}`,
        });
        continue;
      }
      const staticIssue = staticIssueOf(parsed.ast, context);
      if (staticIssue) {
        issues.push({ sheetId: sheet.id, sheetName: sheet.name, ref, formula: input, ...staticIssue });
        continue;
      }
      if (checked >= MAX_AUDIT_FORMULAS) continue;
      checked += 1;
      const position = parseCellRef(ref);
      if (!position) continue;
      const value = evaluator.cellValue(sheet.id, position.row, position.col);
      if (isFormulaError(value)) {
        issues.push({
          sheetId: sheet.id,
          sheetName: sheet.name,
          ref,
          formula: input,
          code: "error_value",
          message: errorMessage(value.code),
        });
      }
    }
  }

  const sheetOrder = new Map(workbook.sheets.map((sheet, index) => [sheet.id, index]));
  issues.sort((left, right) => {
    const sheetDelta = (sheetOrder.get(left.sheetId) ?? 0) - (sheetOrder.get(right.sheetId) ?? 0);
    if (sheetDelta !== 0) return sheetDelta;
    const a = parseCellRef(left.ref);
    const b = parseCellRef(right.ref);
    if (!a || !b) return 0;
    return a.row - b.row || a.col - b.col;
  });
  return { issues, checked, formulaCount };
}

/** 校验结果的一句话摘要（HTTP/工具/前端共用）。 */
export function formulaAuditSummary(result: FormulaAuditResult): string {
  if (!result.formulaCount) return "工作簿中没有公式，无需校验。";
  if (!result.issues.length) return `公式校验通过：${result.checked} 条公式全部正常。`;
  const categories = new Set(result.issues.map((issue) => issue.code));
  const labels: string[] = [];
  if (categories.has("syntax")) labels.push("语法错误");
  if (categories.has("unknown_function")) labels.push("未知函数");
  if (categories.has("missing_sheet")) labels.push("工作表不存在");
  if (categories.has("error_value")) labels.push("错误值");
  return `发现 ${result.issues.length} 个公式问题（${labels.join(" / ")}），共检查 ${result.formulaCount} 条公式。`;
}
