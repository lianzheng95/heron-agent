/**
 * 在线文档 AI 写作助手的前端纯逻辑（Batch 5 / 8）。
 *
 * 与 UI 解耦，便于 node --test 直接导入：
 *   - `DOCS_AI_ACTION_OPTIONS`：六个动作按钮的元数据（Batch 8 增加生成大纲 / 改写）；
 *   - `buildDocAiRequest`：把选区 / 指令收敛成请求体（限长、去空）；
 *   - `validateDocAiRequest`：改写需要选区（≤2000 字）等前置校验的中文提示；
 *   - `renderAiMarkdownHtml`：结果区的轻量 Markdown 预览（先转义再加标签，防 XSS）；
 *   - `aiMarkdownToBlocks`：把 AI 结果（Markdown）转成可追加到文末的块。
 */
import { createBlock } from "./model";
import type { DocAiRequest, DocsAiAction, DocBlock } from "./types";

export interface DocsAiActionOption {
  action: DocsAiAction;
  label: string;
  icon: string;
  hint: string;
  /** true = 必须有选区（Batch 8：改写）；UI 据此禁用按钮并提示。 */
  requiresSelection?: boolean;
}

/** AI 面板六个动作（动作顺序与按钮顺序一致）。 */
export const DOCS_AI_ACTION_OPTIONS: DocsAiActionOption[] = [
  { action: "summarize", label: "总结要点", icon: "📝", hint: "把整篇文档总结成要点" },
  { action: "continue", label: "继续写作", icon: "✍️", hint: "按上下文续写正文" },
  { action: "polish", label: "润色", icon: "✨", hint: "润色选中的文字" },
  { action: "translate", label: "翻译", icon: "🌐", hint: "中↔英翻译（默认反向）" },
  { action: "outline", label: "生成大纲", icon: "🧭", hint: "根据整篇文档生成 Markdown 章节大纲" },
  { action: "rewrite", label: "改写", icon: "🪄", hint: "按指令改写选中的文字", requiresSelection: true },
];

/** 指令 / 选区长度上限（与服务端约束一致：输入合计 ≤20k，指令 ≤500）。 */
export const MAX_AI_INSTRUCTION = 500;
export const MAX_AI_SELECTION = 20_000;
/** 改写（rewrite）允许的选中文本上限（与服务端 MAX_AI_REWRITE_CHARS 一致）。 */
export const MAX_AI_REWRITE_CHARS = 2_000;

const DOCS_AI_ACTION_IDS: readonly DocsAiAction[] = ["summarize", "continue", "polish", "translate", "outline", "rewrite"];

/** 把动作 / 选区 / 指令收敛成请求体：动作非法返回 undefined；空字符串字段不发送。 */
export function buildDocAiRequest(input: {
  action: unknown;
  selection?: unknown;
  instruction?: unknown;
  target?: unknown;
}): DocAiRequest | undefined {
  const action = typeof input.action === "string" ? input.action.trim() : "";
  if (!(DOCS_AI_ACTION_IDS as readonly string[]).includes(action)) return undefined;
  const request: DocAiRequest = { action: action as DocsAiAction };
  const selection = typeof input.selection === "string" ? input.selection.slice(0, MAX_AI_SELECTION) : "";
  if (selection.trim()) request.selection = selection;
  const instruction = typeof input.instruction === "string" ? input.instruction.trim().slice(0, MAX_AI_INSTRUCTION) : "";
  if (instruction) request.instruction = instruction;
  if (input.target === "en" || input.target === "zh") request.target = input.target;
  return request;
}

/**
 * 请求前置校验（纯函数，Batch 8）：返回中文错误文案，undefined 表示可以发送。
 * - 改写必须有选区（服务端同样返回 400 `ai_bad_selection`）；
 * - 改写选区 ≤2000 字（整篇正文不适合「改写」）。
 */
export function validateDocAiRequest(request: Pick<DocAiRequest, "action" | "selection"> | undefined): string | undefined {
  if (!request) return "未知的 AI 动作";
  if (request.action !== "rewrite") return undefined;
  const selection = typeof request.selection === "string" ? request.selection.trim() : "";
  if (!selection) return "改写需要先选中文字：请关闭面板，在正文选中要改写的文字后再打开 AI。";
  if (selection.length > MAX_AI_REWRITE_CHARS) {
    return `改写最多支持 ${MAX_AI_REWRITE_CHARS} 字的选中文本，请缩短选区后重试。`;
  }
  return undefined;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 行内 Markdown → HTML（转义后再替换，天然防注入）：`**粗**` / `*斜*` / `` `代码` `` / `[文字](https 链接)`。 */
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

/** 把一段纯 Markdown 文本解析成简单块（AI「插入到文末」用；行内样式降级为纯文本）。 */
export function aiMarkdownToBlocks(markdown: string): DocBlock[] {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocBlock[] = [];
  let paragraph: string[] = [];
  let code: { language: string; body: string[] } | null = null;
  const flushParagraph = () => {
    const text = paragraph.join("\n").trim();
    paragraph = [];
    if (!text) return;
    blocks.push(createBlock("paragraph", { spans: [{ text }] }));
  };
  for (const line of lines) {
    const fence = /^\s*```([\w+#.-]*)\s*$/.exec(line);
    if (code) {
      if (fence) {
        blocks.push(createBlock("code", { text: code.body.join("\n"), language: code.language || "text" }));
        code = null;
      } else {
        code.body.push(line);
      }
      continue;
    }
    if (fence) {
      flushParagraph();
      code = { language: fence[1] ?? "", body: [] };
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push(createBlock("heading", { level: Math.min(6, heading[1].length), spans: [{ text: heading[2].trim() }] }));
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      flushParagraph();
      blocks.push(createBlock("bulleted_list", { spans: [{ text: bullet[1].trim() }] }));
      continue;
    }
    const numbered = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      flushParagraph();
      blocks.push(createBlock("numbered_list", { spans: [{ text: numbered[1].trim() }] }));
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      blocks.push(createBlock("quote", { spans: [{ text: quote[1].trim() }] }));
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  if (code) blocks.push(createBlock("code", { text: code.body.join("\n"), language: code.language || "text" }));
  return blocks;
}
