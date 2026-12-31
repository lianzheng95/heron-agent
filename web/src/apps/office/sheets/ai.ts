/**
 * 在线表格 AI 助手的前端纯逻辑（Batch 7）。
 *
 * 与 UI 解耦，便于 node --test 直接导入：
 *   - `SHEETS_AI_ACTION_OPTIONS`：四个动作按钮的元数据；
 *   - `buildSheetAiRequest`：把当前选区 / 公式 / 指令收敛成请求体（限长、去空）；
 *   - `renderAiMarkdownHtml`：结果区的轻量 Markdown 预览（先转义再加标签，防 XSS）；
 *   - `extractSuggestedFormula`：从「生成公式」结果里提取可插入单元格的公式。
 */
import type {
  ConditionalFormatRule,
  SheetAiAction,
  SheetAiRequest,
  SuggestedChart,
  SuggestedChartType,
  SuggestedConditionalFormatRule,
} from "./types";

export interface SheetAiActionOption {
  action: SheetAiAction;
  label: string;
  icon: string;
  hint: string;
}

/** AI 面板四个动作（顺序与后端 SHEETS_AI_ACTIONS 一致）。 */
export const SHEETS_AI_ACTION_OPTIONS: SheetAiActionOption[] = [
  { action: "summarize", label: "数据摘要", icon: "📝", hint: "总结选中区域的数据要点 / 趋势" },
  { action: "explainFormula", label: "解释公式", icon: "🧮", hint: "逐段解释当前单元格的公式" },
  { action: "suggestFormula", label: "生成公式", icon: "✨", hint: "按自然语言需求生成 Excel 公式" },
  { action: "cleanData", label: "清洗建议", icon: "🧹", hint: "检查重复 / 空值 / 格式问题并给出建议" },
];

/** 指令 / 公式长度上限（与服务端约束一致）。 */
export const MAX_AI_INSTRUCTION = 500;
export const MAX_AI_FORMULA = 1_000;
export const MAX_AI_RANGE = 200;

/** Batch 10：图表推荐动作（由面板的「生成图表」按钮专用，不放进四个动作按钮列表）。 */
export const SUGGEST_CHART_ACTION = "suggestChart" as const;

/** Batch 12：条件格式建议动作（由面板的「条件格式建议」按钮专用，结果先预览再应用）。 */
export const SUGGEST_CONDITIONAL_FORMAT_ACTION = "suggestConditionalFormat" as const;

/** Batch 12：条件格式规则类型的中文名（建议预览 / 应用列表）。 */
export const CONDITIONAL_FORMAT_RULE_TYPE_LABELS: Record<string, string> = {
  cellIs: "单元格数值比较",
  textContains: "文本包含",
  duplicate: "重复值",
  dataBar: "数据条",
  colorScale: "色阶",
  iconSet: "图标集",
  rank: "前/后 N 项",
  custom: "自定义公式",
};

/** Batch 12：把条件格式规则压成一行中文摘要（列表面板用）。 */
export function conditionalFormatRuleSummaryText(rule: ConditionalFormatRule): string {
  const label = CONDITIONAL_FORMAT_RULE_TYPE_LABELS[rule.type] ?? rule.type;
  if (rule.type === "cellIs") {
    const operatorLabels: Record<string, string> = {
      greaterThan: "大于",
      lessThan: "小于",
      equal: "等于",
      between: "介于",
      notBetween: "不介于",
      notEqual: "不等于",
      lessThanOrEqual: "小于等于",
      greaterThanOrEqual: "大于等于",
    };
    const operator = rule.operator ? operatorLabels[rule.operator] ?? rule.operator : "";
    const value2 = rule.value2 !== undefined ? ` ~ ${String(rule.value2)}` : "";
    return `${label}：${operator} ${String(rule.value1 ?? "")}${value2}`.trim();
  }
  if (rule.type === "textContains") return `${label}：包含「${rule.text ?? ""}」`;
  if (rule.type === "rank") return `${label}：${rule.rankDirection === "bottom" ? "后" : "前"} ${String(rule.rank ?? 10)} 项`;
  if (rule.type === "iconSet") return `${label}：${rule.iconSet ?? "arrows3"}`;
  return label;
}

/** Batch 12：建议规则样式的简短说明（bold / bg / color）。 */
export function conditionalFormatStyleSummary(rule: ConditionalFormatRule): string {
  const style = rule.style;
  if (!style) {
    if (rule.type === "dataBar") return `数据条 ${rule.positiveColor ?? "#638ec6"}`;
    if (rule.type === "colorScale") return `色阶 ${(rule.colors ?? []).join(" → ") || "默认 3 色"}`;
    return "图形视觉";
  }
  const parts: string[] = [];
  if (style.bold) parts.push("加粗");
  if (style.bg) parts.push(`底色 ${style.bg}`);
  if (style.color) parts.push(`字色 ${style.color}`);
  if (style.italic) parts.push("斜体");
  const border = style.borderTop ?? style.borderBottom ?? style.borderLeft ?? style.borderRight;
  if (border) parts.push(`边框 ${border}`);
  return parts.length ? parts.join("、") : "无样式";
}

/** Batch 10：推荐图表类型的中文名（面板预览 / 通知文案）。 */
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

/** 非法动作 / 空动作返回 undefined。 */
export function isSheetAiAction(value: unknown): value is SheetAiAction {
  return (
    value === "summarize" ||
    value === "explainFormula" ||
    value === "suggestFormula" ||
    value === "cleanData" ||
    value === "suggestChart" ||
    value === "suggestConditionalFormat"
  );
}

/**
 * Batch 10：把服务端推荐的图表配置转成 `POST /sheets/:id/charts` 的请求体
 * （纯函数，便于单测）：标题/轴标题只在非空时携带，位置用默认值。
 */
export function buildSheetChartInput(
  chart: SuggestedChart,
  sheetId: string,
  position: { x: number; y: number; w: number; h: number } = { x: 40, y: 40, w: 480, h: 280 },
): {
  sheetId: string;
  type: string;
  range: string;
  title?: string;
  xAxisTitle?: string;
  yAxisTitle?: string;
  position: { x: number; y: number; w: number; h: number };
} {
  const title = typeof chart.title === "string" ? chart.title.trim().slice(0, 120) : "";
  const xAxisTitle = typeof chart.xAxis === "string" ? chart.xAxis.trim().slice(0, 60) : "";
  const yAxisTitle = typeof chart.yAxis === "string" ? chart.yAxis.trim().slice(0, 60) : "";
  return {
    sheetId,
    type: chart.type,
    range: chart.range,
    ...(title ? { title } : {}),
    ...(xAxisTitle ? { xAxisTitle } : {}),
    ...(yAxisTitle ? { yAxisTitle } : {}),
    position: {
      x: Math.max(0, Math.trunc(position.x)),
      y: Math.max(0, Math.trunc(position.y)),
      w: Math.max(120, Math.trunc(position.w)),
      h: Math.max(100, Math.trunc(position.h)),
    },
  };
}

/**
 * 把动作 / 区域 / 公式 / 指令收敛成请求体：动作非法返回 undefined；
 * 空字符串字段不发送（服务端会回退到已用区域）。
 */
export function buildSheetAiRequest(input: {
  action: unknown;
  sheetId?: unknown;
  range?: unknown;
  formula?: unknown;
  instruction?: unknown;
}): SheetAiRequest | undefined {
  if (!isSheetAiAction(input.action)) return undefined;
  const request: SheetAiRequest = { action: input.action };
  const sheetId = typeof input.sheetId === "string" ? input.sheetId.trim().slice(0, 80) : "";
  if (sheetId) request.sheetId = sheetId;
  const range = typeof input.range === "string" ? input.range.trim().slice(0, MAX_AI_RANGE) : "";
  if (range) request.range = range;
  const formula = typeof input.formula === "string" ? input.formula.trim().slice(0, MAX_AI_FORMULA) : "";
  if (formula) request.formula = formula;
  const instruction =
    typeof input.instruction === "string" ? input.instruction.trim().slice(0, MAX_AI_INSTRUCTION) : "";
  if (instruction) request.instruction = instruction;
  return request;
}

/** Batch 12：把建议列表收敛成批量应用请求体（去掉展示用 reason，规则保持原样）。 */
export function buildConditionalFormatApplyRequest(rules: readonly SuggestedConditionalFormatRule[]): {
  rules: Array<{ range: string; rule: ConditionalFormatRule }>;
} {
  return {
    rules: rules
      .filter((suggestion) => Boolean(suggestion && suggestion.range && suggestion.rule))
      .slice(0, 10)
      .map((suggestion) => ({ range: suggestion.range, rule: suggestion.rule })),
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 行内 Markdown → HTML（转义后再替换，天然防注入）。 */
function inlineMarkdown(text: string): string {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  return html;
}

/**
 * AI 结果区的轻量 Markdown 预览：支持标题 / 无序列表 / 有序列表 / 引用 / 代码块 /
 * 段落与少量行内样式。所有输入先转义，因此模型输出不会注入脚本。
 */
export function renderAiMarkdownHtml(text: string): string {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let code: { language: string; body: string[] } | null = null;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    output.push(`<p>${paragraph.map(inlineMarkdown).join("<br>")}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const tag = list.ordered ? "ol" : "ul";
    output.push(`<${tag}>${list.items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</${tag}>`);
    list = null;
  };
  for (const rawLine of lines) {
    const line = rawLine;
    const fence = /^\s*```([\w+#.-]*)\s*$/.exec(line);
    if (code) {
      if (fence) {
        output.push(`<pre><code class="ai-code">${escapeHtml(code.body.join("\n"))}</code></pre>`);
        code = null;
      } else {
        code.body.push(line);
      }
      continue;
    }
    if (fence) {
      flushParagraph();
      flushList();
      code = { language: fence[1] ?? "", body: [] };
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(6, heading[1].length);
      output.push(`<h${level + 2}>${inlineMarkdown(heading[2])}</h${level + 2}>`);
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      flushParagraph();
      if (!list || list.ordered) {
        flushList();
        list = { ordered: false, items: [] };
      }
      list.items.push(bullet[1]);
      continue;
    }
    const numbered = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      flushParagraph();
      if (!list || !list.ordered) {
        flushList();
        list = { ordered: true, items: [] };
      }
      list.items.push(numbered[1]);
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      flushList();
      output.push(`<blockquote>${inlineMarkdown(quote[1])}</blockquote>`);
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushList();
  if (code) output.push(`<pre><code class="ai-code">${escapeHtml(code.body.join("\n"))}</code></pre>`);
  return output.join("");
}

/**
 * 从「生成公式」结果里提取可插入单元格的公式（纯函数，与服务端
 * `extractSuggestedFormula` 同规则）：
 *   - 首选以 `=` 开头的行（可带「公式：」前缀 / 列表符号 / 反引号）；
 *   - 跳过代码围栏行；找不到返回 undefined。
 */
export function extractSuggestedFormula(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const source = raw.replace(/\r\n?/g, "\n");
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
    if (prefix && !/[：:]$/.test(prefix) && !/^(公式|结果|答案|formula)$/i.test(prefix)) continue;
    const formula = line.slice(index).replace(/[，。；;,]+$/g, "").trim();
    if (formula.length >= 2) return formula.slice(0, MAX_AI_FORMULA);
  }
  return undefined;
}
