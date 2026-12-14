/**
 * 在线表格 — 飞书电子表格对标公式助手（116 函数目录 / 自动补全 / 参数签名卡 / 点选引用 / F4 绝对引用切换 / 引用着色）。
 *
 * 与 `server/apps/sheets/formula.ts` 的 116 个已实现函数严格 1:1 对齐。
 */
import { cellKey, colIndex, colLabel, parseCellRef } from "./utils";

export type FormulaCategory = "数学与统计" | "条件聚合" | "逻辑判断" | "文本处理" | "日期与时间" | "查找与引用" | "动态数组";

export interface FormulaFunctionEntry {
  name: string;
  category: FormulaCategory;
  params: string[];
  summary: string;
}

function fn(
  name: string,
  category: FormulaCategory,
  params: string[],
  summary: string,
): FormulaFunctionEntry {
  return { name, category, params, summary };
}

/** 116 个内置公式函数完整目录（常用函数排在同前缀优先位）。 */
export const FORMULA_CATALOG: readonly FormulaFunctionEntry[] = [
  // 逻辑判断
  fn("IF", "逻辑判断", ["条件", "真值", "[假值]"], "根据条件真假返回不同结果"),
  fn("IFS", "逻辑判断", ["条件1", "结果1", "[条件2, 结果2...]"], "依次测试多个条件并返回第一个为真条件的结果"),
  fn("IFERROR", "逻辑判断", ["值", "错误替代值"], "表达式报错时返回替代值，否则返回原值"),
  fn("IFNA", "逻辑判断", ["值", "#N/A替代值"], "表达式结果为 #N/A 时返回替代值，否则返回原值"),
  fn("SWITCH", "逻辑判断", ["表达式", "值1", "结果1", "[值2, 结果2 / 默认值...]"], "将表达式与一系列值匹配并返回对应结果"),
  fn("AND", "逻辑判断", ["条件1", "[条件2, ...]"], "所有参数都为真时返回 TRUE"),
  fn("OR", "逻辑判断", ["条件1", "[条件2, ...]"], "任一参数为真时返回 TRUE"),
  fn("XOR", "逻辑判断", ["条件1", "[条件2, ...]"], "奇数个参数为真时返回 TRUE（异或）"),
  fn("NOT", "逻辑判断", ["逻辑值"], "对逻辑值取反"),
  fn("TRUE", "逻辑判断", [], "返回逻辑值 TRUE"),
  fn("FALSE", "逻辑判断", [], "返回逻辑值 FALSE"),
  fn("ISBLANK", "逻辑判断", ["值"], "判断单元格是否为空"),
  fn("ISNUMBER", "逻辑判断", ["值"], "判断值是否为数字"),
  fn("ISTEXT", "逻辑判断", ["值"], "判断值是否为文本"),
  fn("ISLOGICAL", "逻辑判断", ["值"], "判断值是否为布尔逻辑值"),
  fn("ISERROR", "逻辑判断", ["值"], "判断值是否为任意错误值"),
  fn("ISERR", "逻辑判断", ["值"], "判断值是否为除 #N/A 外的错误值"),
  fn("ISNA", "逻辑判断", ["值"], "判断值是否为 #N/A 错误"),
  fn("ISEVEN", "逻辑判断", ["数值"], "判断数值截断取整后是否为偶数"),
  fn("ISODD", "逻辑判断", ["数值"], "判断数值截断取整后是否为奇数"),
  fn("NA", "逻辑判断", [], "返回错误值 #N/A"),

  // 数学与统计
  fn("SUM", "数学与统计", ["数值1", "[数值2, ...]"], "计算所有数值或区域之和"),
  fn("AVERAGE", "数学与统计", ["数值1", "[数值2, ...]"], "计算数值的算术平均值"),
  fn("COUNT", "数学与统计", ["值1", "[值2, ...]"], "统计包含数字的单元格个数"),
  fn("COUNTA", "数学与统计", ["值1", "[值2, ...]"], "统计非空单元格个数"),
  fn("COUNTBLANK", "数学与统计", ["区域1", "[区域2, ...]"], "统计空白单元格个数"),
  fn("MIN", "数学与统计", ["数值1", "[数值2, ...]"], "返回一组数值中的最小值"),
  fn("MAX", "数学与统计", ["数值1", "[数值2, ...]"], "返回一组数值中的最大值"),
  fn("MEDIAN", "数学与统计", ["数值1", "[数值2, ...]"], "返回一组数值的中位数"),
  fn("LARGE", "数学与统计", ["数据区域", "k"], "返回数据集中第 k 个最大值"),
  fn("SMALL", "数学与统计", ["数据区域", "k"], "返回数据集中第 k 个最小值"),
  fn("RANK", "数学与统计", ["数值", "引用区域", "[排位方式]"], "返回某数字在一列数字中的排位"),
  fn("ROUND", "数学与统计", ["数值", "[小数位数]"], "按指定位数四舍五入"),
  fn("ROUNDUP", "数学与统计", ["数值", "[小数位数]"], "远离零值方向向上舍入"),
  fn("ROUNDDOWN", "数学与统计", ["数值", "[小数位数]"], "靠近零值方向向下舍入"),
  fn("TRUNC", "数学与统计", ["数值", "[小数位数]"], "截去小数部分保留整数或指定位数"),
  fn("INT", "数学与统计", ["数值"], "向下取整到最接近的整数"),
  fn("CEILING", "数学与统计", ["数值", "[基数]"], "向上舍入到最接近基数的倍数"),
  fn("FLOOR", "数学与统计", ["数值", "[基数]"], "向下舍入到最接近基数的倍数"),
  fn("ABS", "数学与统计", ["数值"], "返回数值的绝对值"),
  fn("SIGN", "数学与统计", ["数值"], "返回数字的正负号（1 / 0 / -1）"),
  fn("SQRT", "数学与统计", ["数值"], "返回正平方根"),
  fn("POWER", "数学与统计", ["底数", "指数"], "返回底数的乘幂"),
  fn("EXP", "数学与统计", ["指数"], "返回 e 的 n 次幂"),
  fn("LN", "数学与统计", ["数值"], "返回自然对数"),
  fn("LOG", "数学与统计", ["数值", "[底数]"], "按指定底数（默认 10）返回对数"),
  fn("MOD", "数学与统计", ["被除数", "除数"], "返回两数相除的余数"),
  fn("QUOTIENT", "数学与统计", ["被除数", "除数"], "返回商的整数部分"),
  fn("PRODUCT", "数学与统计", ["数值1", "[数值2, ...]"], "计算所有参数的乘积"),
  fn("PI", "数学与统计", [], "返回圆周率 π（3.14159265358979）"),

  // 条件聚合
  fn("SUMIF", "条件聚合", ["条件区域", "条件", "[求和区域]"], "对满足单个条件的单元格求和"),
  fn("SUMIFS", "条件聚合", ["求和区域", "条件区域1", "条件1", "[条件区域2, 条件2...]"], "对满足多个条件的单元格求和"),
  fn("COUNTIF", "条件聚合", ["条件区域", "条件"], "统计满足单个条件的单元格个数"),
  fn("COUNTIFS", "条件聚合", ["条件区域1", "条件1", "[条件区域2, 条件2...]"], "统计满足多个条件的单元格个数"),
  fn("AVERAGEIF", "条件聚合", ["条件区域", "条件", "[平均区域]"], "计算满足单个条件的单元格平均值"),
  fn("AVERAGEIFS", "条件聚合", ["平均区域", "条件区域1", "条件1", "[条件区域2, 条件2...]"], "计算满足多个条件的单元格平均值"),
  fn("SUMPRODUCT", "条件聚合", ["数组1", "[数组2, ...]"], "返回对应数组或区域元素的乘积之和"),

  // 查找与引用
  fn("XLOOKUP", "查找与引用", ["查找值", "查找数组", "返回数组", "[未找到值]", "[匹配模式]", "[搜索模式]"], "按行或列现代查找并返回对应项"),
  fn("VLOOKUP", "查找与引用", ["查找值", "数据表区域", "返回列序号", "[精确匹配=FALSE]"], "在区域首列纵向查找并返回同行的指定列值"),
  fn("HLOOKUP", "查找与引用", ["查找值", "数据表区域", "返回行序号", "[精确匹配=FALSE]"], "在区域首行横向查找并返回同列的指定行值"),
  fn("LOOKUP", "查找与引用", ["查找值", "查找向量", "[结果向量]"], "在单行或单列中查找值"),
  fn("INDEX", "查找与引用", ["区域", "行序号", "[列序号]"], "返回表或区域中指定行列交叉处的值"),
  fn("MATCH", "查找与引用", ["查找值", "查找区域", "[匹配类型]"], "返回指定项在区域中的相对位置（1 起）"),
  fn("XMATCH", "查找与引用", ["查找值", "查找区域", "[匹配模式]", "[搜索模式]"], "返回指定项在数组中的相对位置（默认精确匹配）"),
  fn("CHOOSE", "查找与引用", ["索引号", "值1", "[值2, ...]"], "根据索引序号（1 起）从参数列表中选择对应值"),
  fn("ROW", "查找与引用", ["[引用]"], "返回引用的行号"),
  fn("COLUMN", "查找与引用", ["[引用]"], "返回引用的列号"),
  fn("ROWS", "查找与引用", ["区域"], "返回引用或数组的行数"),
  fn("COLUMNS", "查找与引用", ["区域"], "返回引用或数组的列数"),

  // 文本处理
  fn("CONCAT", "文本处理", ["文本1", "[文本2, ...]"], "将多个区域或文本合并为一个字符串"),
  fn("CONCATENATE", "文本处理", ["文本1", "[文本2, ...]"], "将多个文本字符串合并为一个文本"),
  fn("TEXTJOIN", "文本处理", ["分隔符", "忽略空单元格", "文本1", "[文本2, ...]"], "使用分隔符连接列表或文本区域"),
  fn("TEXT", "文本处理", ["值", "格式代码"], "按指定数字/日期格式将值转为文本"),
  fn("VALUE", "文本处理", ["文本"], "将代表数字的文本字符串转为数值"),
  fn("LEFT", "文本处理", ["文本", "[字符数]"], "从文本开头截取指定个数的字符"),
  fn("RIGHT", "文本处理", ["文本", "[字符数]"], "从文本末尾截取指定个数的字符"),
  fn("MID", "文本处理", ["文本", "起始位置", "字符数"], "从文本指定位置起截取特定长度字符"),
  fn("TEXTBEFORE", "文本处理", ["文本", "分隔符", "[实例序号]"], "返回指定分隔符之前的文本"),
  fn("TEXTAFTER", "文本处理", ["文本", "分隔符", "[实例序号]"], "返回指定分隔符之后的文本"),
  fn("LEN", "文本处理", ["文本"], "返回文本字符串中的字符个数"),
  fn("TRIM", "文本处理", ["文本"], "移除首尾空格并将连续空格合并为单个"),
  fn("CLEAN", "文本处理", ["文本"], "移除文本中所有不可打印控制字符"),
  fn("UPPER", "文本处理", ["文本"], "将文本全部转换为大写字母"),
  fn("LOWER", "文本处理", ["文本"], "将文本全部转换为小写字母"),
  fn("PROPER", "文本处理", ["文本"], "将文本中每个单词的首字母大写"),
  fn("SUBSTITUTE", "文本处理", ["文本", "旧文本", "新文本", "[替换第几次]"], "将字符串中的部分旧文本替换为新文本"),
  fn("REPLACE", "文本处理", ["原文本", "起始位置", "字符数", "新文本"], "按位置将字符串中的部分字符替换为新文本"),
  fn("FIND", "文本处理", ["查找文本", "目标文本", "[起始位置]"], "区分大小写查找子串起始位置（1 起）"),
  fn("SEARCH", "文本处理", ["查找文本", "目标文本", "[起始位置]"], "不区分大小写查找子串起始位置（1 起）"),
  fn("EXACT", "文本处理", ["文本1", "文本2"], "区分大小写比较两个字符串是否完全相同"),
  fn("REPT", "文本处理", ["文本", "重复次数"], "按给定次数重复文本"),
  fn("CHAR", "文本处理", ["代码"], "根据数字代码返回对应字符"),
  fn("CODE", "文本处理", ["文本"], "返回文本字符串首字符的数字代码"),

  // 日期与时间
  fn("TODAY", "日期与时间", [], "返回当前日期的序列号"),
  fn("NOW", "日期与时间", [], "返回当前日期和时间的序列号"),
  fn("DATE", "日期与时间", ["年", "月", "日"], "返回特定日期的序列号"),
  fn("DATEVALUE", "日期与时间", ["日期文本"], "将文本格式的日期转换为序列号"),
  fn("TIME", "日期与时间", ["时", "分", "秒"], "返回特定时间的十进制小数值"),
  fn("YEAR", "日期与时间", ["日期"], "返回日期对应的年份"),
  fn("MONTH", "日期与时间", ["日期"], "返回日期对应的月份（1–12）"),
  fn("DAY", "日期与时间", ["日期"], "返回日期对应的当月天数（1–31）"),
  fn("HOUR", "日期与时间", ["时间"], "返回小时数（0–23）"),
  fn("MINUTE", "日期与时间", ["时间"], "返回分钟数（0–59）"),
  fn("SECOND", "日期与时间", ["时间"], "返回秒数（0–59）"),
  fn("WEEKDAY", "日期与时间", ["日期", "[返回类型]"], "返回日期对应的星期几"),
  fn("WEEKNUM", "日期与时间", ["日期", "[返回类型]"], "返回日期在一年中的第几周"),
  fn("DAYS", "日期与时间", ["结束日期", "开始日期"], "返回两个日期之间的天数"),
  fn("DATEDIF", "日期与时间", ["开始日期", "结束日期", "单位(Y/M/D)"], "计算两个日期之间的年数、月数或天数"),
  fn("EDATE", "日期与时间", ["开始日期", "月数"], "返回指定日期前后若干月的同日日期"),
  fn("EOMONTH", "日期与时间", ["开始日期", "月数"], "返回指定日期前后若干月当月最后一天的日期"),
  fn("NETWORKDAYS", "日期与时间", ["开始日期", "结束日期", "[节假日区域]"], "返回两个日期之间的完整工作日天数"),
  fn("WORKDAY", "日期与时间", ["开始日期", "工作日天数", "[节假日区域]"], "返回在指定工作日天数之前或之后的日期"),

  // 动态数组
  fn("FILTER", "动态数组", ["数据区域", "筛选条件数组", "[无结果默认值]"], "按布尔条件动态筛选区域并自动溢出结果"),
  fn("UNIQUE", "动态数组", ["数据区域"], "返回区域或数组中的唯一行列表"),
  fn("SORT", "动态数组", ["数据区域", "[排序列序号]", "[升序=TRUE]"], "对区域或数组内容按指定列动态排序"),
  fn("SEQUENCE", "动态数组", ["行数", "[列数]", "[起始值]", "[步长]"], "在数组中生成一系列连续数字"),
];

const CATALOG_BY_NAME = new Map<string, FormulaFunctionEntry>(
  FORMULA_CATALOG.map((entry) => [entry.name, entry]),
);

export function formulaEntryByName(name: string): FormulaFunctionEntry | undefined {
  return CATALOG_BY_NAME.get(name.toUpperCase());
}

export function formatFormulaSignature(entry: FormulaFunctionEntry): string {
  return `${entry.name}(${entry.params.join(", ")})`;
}

export interface FormulaAutocompleteState {
  prefix: string;
  tokenStart: number;
  tokenEnd: number;
  matches: FormulaFunctionEntry[];
}

export interface FormulaCallHintState {
  entry: FormulaFunctionEntry;
  activeParamIndex: number;
}

export interface FormulaCaretAnalysis {
  isFormula: boolean;
  suggest: FormulaAutocompleteState | null;
  callHint: FormulaCallHintState | null;
}

/** 判断位置是否在双引号字符串字面量内部。 */
function isInsideStringLiteral(draft: string, pos: number): boolean {
  let inQuotes = false;
  for (let i = 0; i < pos && i < draft.length; i += 1) {
    if (draft[i] === '"') {
      if (inQuotes && draft[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
    }
  }
  return inQuotes;
}

/**
 * 分析光标处的公式上下文：
 * - `suggest`：正在输入函数名（如 `=SU`、`=IF(A1>0, VL`）时返回候选函数列表；
 * - `callHint`：光标位于未闭合的 `FN(arg1, arg2` 内时返回函数签名及当前参数高亮索引。
 */
export function analyzeFormulaAtCaret(draft: string, rawCaret: number): FormulaCaretAnalysis {
  const caret = Math.max(0, Math.min(rawCaret, draft.length));
  const trimmedStart = draft.trimStart();
  if (!trimmedStart.startsWith("=")) {
    return { isFormula: false, suggest: null, callHint: null };
  }
  if (isInsideStringLiteral(draft, caret)) {
    return { isFormula: true, suggest: null, callHint: null };
  }

  // 1) 自动补全检测：光标前紧跟纯字母前缀（不含数字、前面不是 $ 或 !，后面没有紧跟左括号）
  let suggest: FormulaAutocompleteState | null = null;
  const before = draft.slice(0, caret);
  const identMatch = /(^|[=(,+\-*/^&<>:\s])([A-Za-z._]{1,24})$/.exec(before);
  if (identMatch) {
    const prefix = identMatch[2]!;
    const tokenStart = caret - prefix.length;
    // 光标右侧紧跟字母数字或 '(' 时说明在已写好的引用/调用中间，不弹补全覆盖
    const nextChar = draft[caret] ?? "";
    if (!/[A-Za-z0-9($]/.test(nextChar)) {
      const upper = prefix.toUpperCase();
      const startsWith = FORMULA_CATALOG.filter((entry) => entry.name.startsWith(upper));
      const contains =
        upper.length >= 2
          ? FORMULA_CATALOG.filter((entry) => !entry.name.startsWith(upper) && entry.name.includes(upper))
          : [];
      const matches = [...startsWith, ...contains].slice(0, 10);
      if (matches.length > 0) {
        suggest = { prefix, tokenStart, tokenEnd: caret, matches };
      }
    }
  }

  // 2) 参数签名卡：扫描 `=` 到 `caret` 的括号栈，定位最内层未闭合的函数调用
  const stack: Array<{ fnName: string | null; commaCount: number }> = [];
  let inQuotes = false;
  for (let i = 0; i < caret; i += 1) {
    const ch = draft[i]!;
    if (ch === '"') {
      if (inQuotes && draft[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === "(") {
      const head = draft.slice(0, i);
      const fnMatch = /([A-Za-z][A-Za-z0-9._]*)\s*$/.exec(head);
      stack.push({ fnName: fnMatch ? fnMatch[1]!.toUpperCase() : null, commaCount: 0 });
    } else if (ch === ")") {
      stack.pop();
    } else if (ch === "," && stack.length > 0) {
      stack[stack.length - 1]!.commaCount += 1;
    }
  }

  let callHint: FormulaCallHintState | null = null;
  for (let s = stack.length - 1; s >= 0; s -= 1) {
    const frame = stack[s]!;
    if (!frame.fnName) continue;
    const entry = formulaEntryByName(frame.fnName);
    if (!entry) continue;
    const maxIndex = Math.max(0, entry.params.length - 1);
    callHint = {
      entry,
      activeParamIndex: Math.min(frame.commaCount, maxIndex),
    };
    break;
  }

  return { isFormula: true, suggest, callHint };
}

/** 选中自动补全函数名：把光标前的函数前缀替换为 `FN_NAME(` 并把光标放到括号内。 */
export function applyFormulaSuggestion(
  draft: string,
  suggest: FormulaAutocompleteState,
  fnName: string,
): { text: string; caret: number } {
  const inserted = `${fnName.toUpperCase()} (` .replace(" ", "");
  const text = `${draft.slice(0, suggest.tokenStart)}${inserted}${draft.slice(suggest.tokenEnd)}`;
  return { text, caret: suggest.tokenStart + inserted.length };
}

/**
 * 判断当前公式光标位置是否处于「可点选单元格插入引用」的状态：
 * 光标前（忽略空格）是 `= ( , + - * / ^ & < > :` 之一，或正在连续点选替换上一个点选区间。
 */
export function isFormulaPointingReady(
  draft: string,
  rawCaret: number,
  activePointSpan?: [number, number] | null,
): boolean {
  if (!draft.trimStart().startsWith("=")) return false;
  if (
    activePointSpan &&
    activePointSpan[0] >= 0 &&
    activePointSpan[1] <= draft.length &&
    activePointSpan[0] <= activePointSpan[1]
  ) {
    return true;
  }
  const caret = Math.max(0, Math.min(rawCaret, draft.length));
  if (isInsideStringLiteral(draft, caret)) return false;
  const before = draft.slice(0, caret).trimEnd();
  if (!before) return false;
  const last = before[before.length - 1]!;
  return "= (,+-*/^&<>:".includes(last);
}

/** 把点选/拖拽得到的单元格或区域引用写入公式，并返回新的文本、光标与本次引用区间（供连续拖拽更新）。 */
export function insertPointedReference(
  draft: string,
  rawCaret: number,
  refText: string,
  activePointSpan?: [number, number] | null,
): { text: string; caret: number; span: [number, number] } {
  if (
    activePointSpan &&
    activePointSpan[0] >= 0 &&
    activePointSpan[1] <= draft.length &&
    activePointSpan[0] <= activePointSpan[1]
  ) {
    const [start, end] = activePointSpan;
    const text = `${draft.slice(0, start)}${refText}${draft.slice(end)}`;
    const nextEnd = start + refText.length;
    return { text, caret: nextEnd, span: [start, nextEnd] };
  }
  const caret = Math.max(0, Math.min(rawCaret, draft.length));
  const text = `${draft.slice(0, caret)}${refText}${draft.slice(caret)}`;
  const nextEnd = caret + refText.length;
  return { text, caret: nextEnd, span: [caret, nextEnd] };
}

function cycleOneCellRef(token: string): string {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/.exec(token.trim());
  if (!m) return token;
  const colAbsolute = m[1] === "$";
  const col = m[2]!.toUpperCase();
  const rowAbsolute = m[3] === "$";
  const row = m[4]!;
  // Excel / 飞书标准 F4 循环顺序：A1 -> $A$1 -> A$1 -> $A1 -> A1
  if (!colAbsolute && !rowAbsolute) return `$${col}$${row}`;
  if (colAbsolute && rowAbsolute) return `${col}$${row}`;
  if (!colAbsolute && rowAbsolute) return `$${col}${row}`;
  return `${col}${row}`;
}

/**
 * F4 快捷键：在公式输入框内将光标所在（或紧邻）的单元格/区域引用在
 * `A1 -> $A$1 -> A$1 -> $A1 -> A1` 之间循环切换。
 */
export function cycleReferenceAbsoluteAtCaret(
  draft: string,
  rawCaret: number,
): { text: string; caret: number; tokenStart: number; tokenEnd: number } | null {
  if (!draft.trimStart().startsWith("=")) return null;
  const caret = Math.max(0, Math.min(rawCaret, draft.length));
  const refRegex = /(?:'(?:[^']|'')+'|[A-Za-z0-9_\u4e00-\u9fa5]+)?!\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?|\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?/g;
  let match: RegExpExecArray | null;
  while ((match = refRegex.exec(draft)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (caret < start || caret > end) continue;
    if (isInsideStringLiteral(draft, start)) continue;
    // 排除后跟 `(` 的函数名（例如 LOG10(）
    if (draft[end] === "(") continue;
    const full = match[0];
    const bangIndex = full.lastIndexOf("!");
    const sheetPrefix = bangIndex >= 0 ? full.slice(0, bangIndex + 1) : "";
    const refPart = bangIndex >= 0 ? full.slice(bangIndex + 1) : full;
    const parts = refPart.split(":");
    const cycledBody = parts.map((part) => cycleOneCellRef(part)).join(":");
    const replacement = `${sheetPrefix}${cycledBody}`;
    const text = `${draft.slice(0, start)}${replacement}${draft.slice(end)}`;
    const nextEnd = start + replacement.length;
    return { text, caret: nextEnd, tokenStart: start, tokenEnd: nextEnd };
  }
  return null;
}

/** 飞书公式引用着色调色板（6 色循环）。 */
export const FORMULA_REF_COLORS = [
  "#3370ff",
  "#00b42a",
  "#ff7d00",
  "#722ed1",
  "#f53f3f",
  "#0fc6c2",
] as const;

export interface FormulaReferenceHighlight {
  raw: string;
  sheet?: string;
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
  color: string;
}

/**
 * 提取正在编辑的公式中属于当前工作表的所有单元格/区域引用，分配固定色彩用于网格虚线框高亮。
 */
export function extractFormulaReferences(
  draft: string,
  currentSheetName: string,
  rowCount = 200,
  colCount = 26,
): FormulaReferenceHighlight[] {
  if (!draft.trimStart().startsWith("=")) return [];
  const highlights: FormulaReferenceHighlight[] = [];
  const colorByKey = new Map<string, string>();
  const refRegex = /((?:'(?:[^']|'')+'|[A-Za-z0-9_\u4e00-\u9fa5]+)!)?(\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3})/g;
  let match: RegExpExecArray | null;
  while ((match = refRegex.exec(draft)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (isInsideStringLiteral(draft, start)) continue;
    if (draft[end] === "(") continue;
    let sheetPrefix = match[1] ? match[1].slice(0, -1).trim() : undefined;
    if (sheetPrefix && sheetPrefix.startsWith("'") && sheetPrefix.endsWith("'")) {
      sheetPrefix = sheetPrefix.slice(1, -1).replace(/''/g, "'");
    }
    if (sheetPrefix && sheetPrefix.toLowerCase() !== currentSheetName.toLowerCase()) {
      continue;
    }
    const body = match[2]!;
    let startRow = 0;
    let endRow = 0;
    let startCol = 0;
    let endCol = 0;
    const wholeCol = /^(\$?[A-Za-z]{1,3}):(\$?[A-Za-z]{1,3})$/.exec(body);
    if (wholeCol) {
      const c1 = colIndex(wholeCol[1]!.replace("$", ""));
      const c2 = colIndex(wholeCol[2]!.replace("$", ""));
      if (c1 < 0 || c2 < 0) continue;
      startCol = Math.min(c1, c2);
      endCol = Math.min(colCount - 1, Math.max(c1, c2));
      startRow = 0;
      endRow = Math.max(0, rowCount - 1);
    } else if (body.includes(":")) {
      const [left, right] = body.split(":");
      const p1 = parseCellRef(left ?? "");
      const p2 = parseCellRef(right ?? "");
      if (!p1 || !p2) continue;
      startRow = Math.min(p1.row, p2.row);
      endRow = Math.min(rowCount - 1, Math.max(p1.row, p2.row));
      startCol = Math.min(p1.col, p2.col);
      endCol = Math.min(colCount - 1, Math.max(p1.col, p2.col));
    } else {
      const single = parseCellRef(body);
      if (!single) continue;
      if (single.row >= rowCount || single.col >= colCount) continue;
      startRow = single.row;
      endRow = single.row;
      startCol = single.col;
      endCol = single.col;
    }
    const normKey = `${cellKey(startRow, startCol)}:${cellKey(endRow, endCol)}`;
    let color = colorByKey.get(normKey);
    if (!color) {
      color = FORMULA_REF_COLORS[colorByKey.size % FORMULA_REF_COLORS.length]!;
      colorByKey.set(normKey, color);
    }
    highlights.push({
      raw: match[0],
      ...(sheetPrefix ? { sheet: sheetPrefix } : {}),
      startRow,
      endRow,
      startCol,
      endCol,
      color,
    });
    if (highlights.length >= 16) break;
  }
  return highlights;
}
