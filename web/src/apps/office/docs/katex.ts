/**
 * 前端 KaTeX 渲染（Batch 2）。
 *
 * 只 import KaTeX 的 JS（不 import CSS），这样 Node 侧的单元测试可以直接导入
 * 本模块（model.ts → katex.ts），不会因为 CSS 文件报错；KaTeX 官方样式表在
 * 文档前端入口 `index.tsx` 里 `import "katex/dist/katex.min.css"`，由 Vite 打包。
 *
 * `throwOnError: false`：非法公式渲染为红色错误提示而不是抛异常，编辑弹层的
 * 实时预览与正文渲染都不会把编辑器打崩。
 */
import katex from "katex";

/** 暴露给测试 / UI 的 KaTeX 版本。 */
export const KATEX_VERSION: string = typeof katex.version === "string" ? katex.version : "";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** LaTeX → KaTeX HTML（displayMode=true 为块级公式，居中显示）。 */
export function renderEquationHtml(latex: string, displayMode = false): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      errorColor: "#d93026",
      trust: false,
      strict: "ignore",
    });
  } catch {
    return `<code class="doc-equation-error">${escapeHtml(latex)}</code>`;
  }
}

/**
 * 校验 LaTeX 语法（编辑弹层实时提示用）：返回人话错误信息，合法时 undefined。
 * 只用于 UI 提示——即使返回错误，保存仍然允许（导出时会渲染成错误提示）。
 */
export function validateLatex(latex: string): string | undefined {
  if (!latex.trim()) return "公式不能为空";
  try {
    katex.renderToString(latex, { throwOnError: true, displayMode: false, strict: "ignore" });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : "LaTeX 语法错误";
  }
}

/** 公式在纯文本里的占位形式（复制 / 搜索 / 大纲摘要用）。 */
export function inlineEquationText(latex: string): string {
  return `$${latex}$`;
}

export { escapeHtml as escapeEquationHtml };
