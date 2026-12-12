/**
 * 在线演示 AI 助手的前端纯逻辑（Batch 8）。
 *
 * 与 UI 解耦，便于 node --test 直接导入：
 *   - `SLIDES_AI_ACTION_OPTIONS`：四个动作按钮的元数据；
 *   - `buildSlideAiRequest`：把动作 / 主题 / 页数 / 当前页 / 指令收敛成请求体（限长、去空）；
 *   - `normalizeOutlinePages` / `outlineToSlideInputs`：把服务端大纲防御性归一化并转成
 *     `addSlide` 入参（标题 + 要点 + 版式）；
 *   - `outlineSummaryText`：大纲的纯文本摘要（复制 / 提示条用）；
 *   - `renderSlidesAiMarkdownHtml`：结果区的轻量 Markdown 预览（先转义再加标签，防 XSS）。
 */
import type { SlideAiRequest, SlideAiResponse, SlideLayout, SlidesAiAction, SlidesAiOutlinePage } from "./types";

export interface SlidesAiActionOption {
  action: SlidesAiAction;
  label: string;
  icon: string;
  hint: string;
  /** 动作是否需要主题/页数输入（outline）。 */
  needsTopic: boolean;
}

/** AI 面板四个动作（顺序与按钮一致）。 */
export const SLIDES_AI_ACTION_OPTIONS: SlidesAiActionOption[] = [
  {
    action: "outline",
    label: "生成大纲",
    icon: "🗂",
    hint: "按主题生成多页大纲，可一键追加为新页面",
    needsTopic: true,
  },
  {
    action: "notes",
    label: "演讲备注",
    icon: "🎤",
    hint: "根据当前页标题/要点写 3–5 句演讲备注",
    needsTopic: false,
  },
  {
    action: "designTips",
    label: "设计建议",
    icon: "🎨",
    hint: "检查当前页版式与元素，给出 3–6 条改进建议",
    needsTopic: false,
  },
  {
    action: "summary",
    label: "整稿摘要",
    icon: "📋",
    hint: "总结整份演示并给出三条改进建议",
    needsTopic: false,
  },
];

/** 与服务端一致的长度/页数上限。 */
export const MAX_AI_TOPIC = 200;
export const MAX_AI_INSTRUCTION = 500;
export const MAX_AI_PAGES = 20;
export const MIN_AI_PAGES = 1;
export const AI_PAGE_COUNT_DEFAULT = 8;
export const MAX_AI_OUTLINE_BULLETS = 10;

const ACTION_IDS = SLIDES_AI_ACTION_OPTIONS.map((option) => option.action);

/** 动作 → 中文名（兼容旧服务端返回的未知动作）。 */
export function slidesAiActionLabel(action: string): string {
  return SLIDES_AI_ACTION_OPTIONS.find((option) => option.action === action)?.label ?? action;
}

/** 把任意输入收敛成合法动作；未知值返回 undefined。 */
export function normalizeSlidesAiAction(value: unknown): SlidesAiAction | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return (ACTION_IDS as string[]).includes(text) ? (text as SlidesAiAction) : undefined;
}

/** 页数输入归一化：非法/缺省返回 undefined（不发 pages 字段，由服务端默认 8 页）。 */
export function normalizeAiPages(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.min(MAX_AI_PAGES, Math.max(MIN_AI_PAGES, Math.trunc(number)));
}

/**
 * 收敛成请求体：动作非法返回 undefined；空字符串字段不发送；
 * 主题 ≤200 字、指令 ≤500 字由前端限长（服务端仍会再截断）。
 */
export function buildSlideAiRequest(input: {
  action: unknown;
  topic?: unknown;
  pages?: unknown;
  slideId?: unknown;
  instruction?: unknown;
  maxPages?: unknown;
}): SlideAiRequest | undefined {
  const action = normalizeSlidesAiAction(input.action);
  if (!action) return undefined;
  const request: SlideAiRequest = { action };
  if (action === "outline") {
    const topic = typeof input.topic === "string" ? input.topic.trim().slice(0, MAX_AI_TOPIC) : "";
    if (topic) request.topic = topic;
    const pages = normalizeAiPages(input.pages);
    if (pages !== undefined) request.pages = pages;
    const maxPages = normalizeAiPages(input.maxPages);
    if (maxPages !== undefined) request.maxPages = maxPages;
  } else {
    // notes / designTips 需要当前页；summary 不需要 slideId（服务端整稿现算）。
    const slideId = typeof input.slideId === "string" ? input.slideId.trim() : "";
    if (slideId && action !== "summary") request.slideId = slideId;
  }
  const instruction = typeof input.instruction === "string" ? input.instruction.trim().slice(0, MAX_AI_INSTRUCTION) : "";
  if (instruction) request.instruction = instruction;
  return request;
}

function validLayout(value: unknown, fallback: SlideLayout): SlideLayout {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "title" || text === "title_content" || text === "section" || text === "two_column" || text === "blank" || text === "quote" || text === "image_title" || text === "comparison") {
    return text;
  }
  return fallback;
}

/**
 * 防御性归一化服务端大纲（旧服务端可能只返回 text，或字段不完整）。
 * 无法使用时返回空数组；每页版式缺省按页序补（第一页封面、其余标题和内容）。
 */
export function normalizeOutlinePages(value: unknown): SlidesAiOutlinePage[] {
  if (!Array.isArray(value)) return [];
  const pages: SlidesAiOutlinePage[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const title = typeof record.title === "string" ? record.title.trim().slice(0, 200) : "";
    if (!title) continue;
    const bullets = (Array.isArray(record.bullets) ? record.bullets : [])
      .filter((bullet): bullet is string => typeof bullet === "string")
      .map((bullet) => bullet.trim())
      .filter(Boolean)
      .slice(0, MAX_AI_OUTLINE_BULLETS);
    const layout = validLayout(record.layout, pages.length === 0 ? "title" : "title_content");
    pages.push({ title, bullets, layout });
  }
  return pages;
}

/** 大纲 → `addSlide` 入参（标题 + 要点 + 版式；前端逐页调用现有端点）。 */
export function outlineToSlideInputs(
  pages: readonly SlidesAiOutlinePage[],
): Array<{ layout: SlideLayout; title: string; bullets: string[] }> {
  return pages.map((page) => ({ layout: page.layout, title: page.title, bullets: [...page.bullets] }));
}

/** 大纲纯文本摘要（复制按钮 / 提示条用）。 */
export function outlineSummaryText(pages: readonly SlidesAiOutlinePage[]): string {
  return pages
    .map((page, index) => {
      const bullets = page.bullets.map((bullet) => `   - ${bullet}`).join("\n");
      return `${index + 1}. ${page.title}${bullets ? `\n${bullets}` : ""}`;
    })
    .join("\n")
    .slice(0, 20_000);
}

/** AI 响应的结果状态（编辑器面板用）。 */
export interface SlidesAiResultState {
  action: SlidesAiAction;
  text: string;
  model: string;
  slides: SlidesAiOutlinePage[];
}

/** 服务端响应 → 面板状态（outline 的 slides 做防御性归一化）。 */
export function aiResultFromResponse(response: SlideAiResponse): SlidesAiResultState {
  return {
    action: response.action,
    text: response.text,
    model: response.model,
    slides: response.action === "outline" ? normalizeOutlinePages(response.slides) : [],
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 行内 Markdown → HTML（转义后再替换，天然防注入）：`**粗**` / `*斜*` / `` `代码` ``。 */
function inlineMarkdown(text: string): string {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  return html;
}

/**
 * AI 结果区的轻量 Markdown 预览：支持标题 / 无序列表 / 有序列表 / 引用 / 代码块 /
 * 段落与少量行内样式。所有输入先转义，因此模型输出不会注入脚本。
 */
export function renderSlidesAiMarkdownHtml(text: string): string {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let code: string[] | null = null;
  const flushParagraph = (): void => {
    if (!paragraph.length) return;
    output.push(`<p>${paragraph.map(inlineMarkdown).join("<br>")}</p>`);
    paragraph = [];
  };
  const flushList = (): void => {
    if (!list) return;
    const tag = list.ordered ? "ol" : "ul";
    output.push(`<${tag}>${list.items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</${tag}>`);
    list = null;
  };
  for (const line of lines) {
    const fence = /^\s*```([\w+#.-]*)\s*$/.exec(line);
    if (code) {
      if (fence) {
        output.push(`<pre><code class="ai-code">${escapeHtml(code.join("\n"))}</code></pre>`);
        code = null;
      } else {
        code.push(line);
      }
      continue;
    }
    if (fence) {
      flushParagraph();
      flushList();
      code = [];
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
  if (code) output.push(`<pre><code class="ai-code">${escapeHtml(code.join("\n"))}</code></pre>`);
  return output.join("");
}
