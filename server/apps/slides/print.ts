/**
 * 在线演示——服务端打印主题（Batch 16）。
 *
 * 打印本身是**浏览器能力**（前端 `print.ts` + `slides.css` 的 `@media print`），
 * 但 HTML 导出的「打印」按钮与 `?format=html` 导出也要遵循用户选择的打印主题，
 * 因此这里提供服务端**同一套枚举与校验**（语义与前端 `validatePrintOptions`
 * 的 `theme` 字段完全一致）：
 *
 * - 主题只有 `color` / `gray` / `dark` 三种，默认 `color`（旧行为不变）；
 * - 非法 / 缺省一律**回退 color**（不会让导出失败）；
 * - `validatePrintOptions` 返回 `{ok, errors, options}`：`ok=false` 时 `errors`
 *   是中文提示，`options` 仍是回退后的可用值。
 *
 * 该模块无数据库 / HTTP 依赖，HTTP 路由与 Agent 工具（`slides_export.printTheme`）
 * 共用；`printThemeClass` 生成 HTML 导出 `<body>` 上的主题 class。
 */

/** 打印主题枚举：彩色（默认）/ 灰度 / 深色高对比。 */
export const PRINT_THEMES = ["color", "gray", "dark"] as const;
export type PrintTheme = (typeof PRINT_THEMES)[number];

/** 默认打印主题：彩色（与 Batch 15 之前的打印行为完全一致）。 */
export const PRINT_THEME_DEFAULT: PrintTheme = "color";

/** 打印主题中文标签（HTTP 错误提示 / 工具返回文本）。 */
export const PRINT_THEME_LABELS: Readonly<Record<PrintTheme, string>> = {
  color: "彩色",
  gray: "灰度",
  dark: "深色",
};

/** 宽松规范化打印主题：非法 / 缺省回退 `color`。 */
export function normalizePrintTheme(value: unknown): PrintTheme {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (PRINT_THEMES as readonly string[]).includes(text) ? (text as PrintTheme) : PRINT_THEME_DEFAULT;
}

/** HTML 导出 `<body>` 上的打印主题 class：`print-theme-color|gray|dark`。 */
export function printThemeClass(value: unknown): string {
  return `print-theme-${normalizePrintTheme(value)}`;
}

/** 打印选项输入（服务端只关心主题；其余打印参数仅前端使用）。 */
export interface PrintOptionsInput {
  theme?: unknown;
}

/** 校验 / 规范化后的服务端打印选项。 */
export interface NormalizedPrintOptions {
  theme: PrintTheme;
}

export interface PrintOptionsValidation {
  ok: boolean;
  /** 中文错误列表（ok=false 时非空；options 仍给出回退默认值）。 */
  errors: string[];
  options: NormalizedPrintOptions;
}

/**
 * 打印主题校验（与前端 `validatePrintOptions` 的 `theme` 字段同一套规则）：
 * 未提供 → 默认 color 且不报错；非法值 → 记录中文错误并回退 color。
 */
export function validatePrintOptions(raw: unknown): PrintOptionsValidation {
  const errors: string[] = [];
  const input =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawTheme = typeof input.theme === "string" ? input.theme.trim().toLowerCase() : "";
  if (input.theme !== undefined && !(PRINT_THEMES as readonly string[]).includes(rawTheme)) {
    errors.push(
      `打印主题无效：${String(input.theme)}（支持 ${PRINT_THEMES.map((item) => PRINT_THEME_LABELS[item]).join(" / ")}）`,
    );
  }
  return {
    ok: errors.length === 0,
    errors,
    options: { theme: normalizePrintTheme(input.theme) },
  };
}
