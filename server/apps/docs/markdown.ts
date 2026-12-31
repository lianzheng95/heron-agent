/**
 * Markdown ⇄ 块模型双向转换。
 *
 * 导出（blocksToMarkdown）产出的是「可被人阅读、可被再次导入」的 GitHub
 * 风格 Markdown；导入（markdownToBlocks）覆盖标题、列表（含嵌套缩进）、
 * 待办、引用、代码块、表格、分割线、图片、行内样式（粗/斜/删除线/行内代码/
 * 高亮/下划线/链接）以及本应用特有的 `<details>` 折叠块。
 *
 * 两个方向都经由 model.ts 的规范化函数收口，因此导入再导出不会产生非法块。
 */
import { rawText } from "../util.js";
import {
  type DocBlock,
  type DocContent,
  type FootnoteNumbering,
  type InlineSpan,
  type TocEntry,
  collectFootnotes,
  emptyContent,
  extractToc,
  filterTocEntries,
  normalizeDocContent,
  normalizeSpans,
  tocConfigOf,
  tocEntryText,
} from "./model.js";

/** Markdown 行内文本里的特殊字符转义（保留中文与普通标点）。 */
function escapeText(text: string): string {
  return text.replace(/[\\`*_~[\]]/g, (char) => `\\${char}`);
}

function escapeHtmlAttribute(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeTableCell(text: string): string {
  return escapeText(text).replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function escapeLinkUrl(url: string): string {
  return url.replace(/\)/g, "%29").replace(/\s/g, "%20");
}

function codeSpan(text: string): string {
  const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(longest + 1);
  const padding = text.startsWith("`") || text.endsWith("`") || /^\s|\s$/.test(text) ? " " : "";
  return `${fence}${padding}${text}${padding}${fence}`;
}

/** 提醒 Markdown 文本里的特殊字符转义（`\`、`|`、`)`），保证 `@reminder(...)` 可解析回来。 */
function escapeReminderText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\)/g, "\\)");
}

/** `@reminder(...)` 文本反转义。 */
function unescapeReminderText(text: string): string {
  return text.replace(/\\([\\|)])/g, "$1");
}

/**
 * 单个 span → Markdown。
 *
 * 行内颜色/背景/高亮不在 Markdown 标准里，因此用内联 HTML 保真：
 *   - `highlight` → `<mark>…</mark>`
 *   - `color` / `bg` → `<span style="color:…;background-color:…">…</span>`
 * 其余样式仍用 Markdown 原生语法（**粗** / *斜* / ~~删~~ / <u>下划线</u> / `代码` / 链接），
 * 这样普通阅读体验不变，而导入函数可以把它们完整解析回来。
 *
 * Batch 5：脚注 `[^n]`（编号由文档顺序决定，文末追加定义）；日期提醒
 * `@reminder(2026-01-01T09:00|文本)`（可往返；done 状态不进 Markdown）。
 */
function spanToMarkdown(span: InlineSpan, footnotes?: FootnoteNumbering): string {
  // 行内公式：Markdown 用 `$...$`；提及：@文档 用 mention:doc 链接（可往返），
  // @用户 只有展示名、导出为 `@用户名`（导入时不还原为 mention，见 docs.md 限制）。
  if (span.equation) return `$${span.equation}$`;
  if (span.footnote) {
    const number = footnotes?.byId.get(span.footnote.id) ?? 1;
    return `[^${number}]`;
  }
  if (span.reminder) {
    const text = span.reminder.text ? `|${escapeReminderText(span.reminder.text)}` : "";
    return `@reminder(${span.reminder.at}${text})`;
  }
  if (span.mention) {
    const mention = span.mention;
    if (mention.kind === "doc") {
      return `[@${escapeText(mention.title)}](mention:doc:${mention.id})`;
    }
    return `@${escapeText(mention.name)}`;
  }
  const multiline = span.text.includes("\n");
  let text = multiline ? span.text.split("\n").map(escapeText).join("  \n") : escapeText(span.text);
  const code = span.code === true;
  if (code) text = codeSpan(span.text);
  if (!code) {
    if (span.strike) text = `~~${text}~~`;
    if (span.underline) text = `<u>${text}</u>`;
    if (span.highlight) text = `<mark>${text}</mark>`;
    if (span.italic) text = `*${text}*`;
    if (span.bold) text = `**${text}**`;
  }
  const styles: string[] = [];
  if (span.color) styles.push(`color:${span.color}`);
  if (span.bg) styles.push(`background-color:${span.bg}`);
  if (styles.length) text = `<span style="${escapeHtmlAttribute(styles.join(";"))}">${text}</span>`;
  if (span.link) text = `[${text}](${escapeLinkUrl(span.link)})`;
  return text;
}

export function spansToMarkdown(spans: InlineSpan[] | undefined, footnotes?: FootnoteNumbering): string {
  return (spans ?? []).map((span) => spanToMarkdown(span, footnotes)).join("");
}

function indentOf(block: DocBlock): number {
  return Math.max(0, Math.min(8, Math.trunc(block.indent ?? 0)));
}

interface ListState {
  /** indent -> current ordinal for numbered lists. */
  counters: number[];
}

function blockLines(
  block: DocBlock,
  listState: ListState,
  depth: number,
  toc: TocEntry[],
  footnotes?: FootnoteNumbering,
): string[] {
  const markdown = (spans?: InlineSpan[]) => spansToMarkdown(spans, footnotes);
  const pad = "  ".repeat(indentOf(block));
  switch (block.type) {
    case "heading":
      return [`${"#".repeat(Math.max(1, Math.min(6, block.level ?? 1)))} ${markdown(block.spans)}`];
    case "paragraph":
      return [`${markdown(block.spans)}`];
    case "bulleted_list":
      return [`${pad}- ${markdown(block.spans)}`];
    case "numbered_list": {
      const level = indentOf(block);
      listState.counters[level] = (listState.counters[level] ?? 0) + 1;
      for (let index = level + 1; index < listState.counters.length; index += 1) listState.counters[index] = 0;
      return [`${pad}${listState.counters[level]}. ${markdown(block.spans)}`];
    }
    case "todo":
      return [`${pad}- [${block.checked ? "x" : " "}] ${markdown(block.spans)}`];
    case "quote":
      return [`${pad}> ${markdown(block.spans).replace(/\n/g, "\n> ")}`];
    case "callout":
      return [`${pad}> ${block.emoji ?? "💡"} ${markdown(block.spans).replace(/\n/g, "\n> ")}`];
    case "code": {
      const source = block.text ?? "";
      const runs = source.match(/`{3,}/g) ?? [];
      const fence = "`".repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
      const language = (block.language ?? "").replace(/[^\w+#.-]/g, "").slice(0, 30);
      return [`${fence}${language}`, source, fence];
    }
    case "divider":
      return ["---"];
    case "equation": {
      // 公式块：`$$` 包裹的独立段落；导入时重新解析为 equation 块。
      return ["$$", block.latex ?? "", "$$"];
    }
    case "image": {
      const lines = [`![${block.alt ?? ""}](${escapeLinkUrl(block.src ?? "")})`];
      // 图片说明：Markdown 标准无 caption，导出为下一行的斜体文本（不参与往返）。
      if (block.caption) lines.push(`*${escapeText(block.caption)}*`);
      return lines;
    }
    case "file": {
      // 附件：Markdown 只能表达成链接（名称作为链接文字）。
      const name = block.name || "附件";
      return [`[${escapeText(name)}](${escapeLinkUrl(block.url ?? "")})`];
    }
    case "embed": {
      // 内嵌块：Markdown 不支持 iframe，降级为普通链接。
      const label = block.title || block.url || "内嵌内容";
      return [`[${escapeText(label)}](${escapeLinkUrl(block.url ?? "")})`];
    }
    case "table": {
      const rows = block.rows ?? [];
      if (!rows.length) return [];
      const cols = Math.max(...rows.map((row) => row.length));
      const cell = (row: string[] | undefined, index: number) => escapeTableCell((row ?? [])[index] ?? "");
      const width = Math.max(3, ...rows.flatMap((row, rowIndex) => (rowIndex === 0 ? row.map((value) => value.length) : [])), 3);
      const header = rows[0];
      const separator = Array.from({ length: cols }, () => `${"-".repeat(Math.max(3, width))}`.slice(0, Math.max(3, width)));
      const lines = [
        `| ${Array.from({ length: cols }, (_, index) => cell(header, index)).join(" | ")} |`,
        `| ${separator.join(" | ")} |`,
        ...rows.slice(1).map((row) => `| ${Array.from({ length: cols }, (_, index) => cell(row, index)).join(" | ")} |`),
      ];
      return lines;
    }
    case "toggle": {
      const children = (block.children ?? []).flatMap((child) => blockLines(child, listState, depth + 1, toc, footnotes));
      return ["<details>", `<summary>${markdown(block.spans)}</summary>`, "", ...children, "", "</details>"];
    }
    case "quote_container": {
      // Batch 16：多段落引用容器 → 每个子块的每一行前缀 `> `（Markdown 引用语法）。
      // Markdown 没有容器样式语义：style（note / warning / tip）不保留，重新导入会变成普通引用。
      const childState: ListState = { counters: [] };
      const innerLines: string[] = [];
      for (const child of block.children ?? []) {
        innerLines.push(...blockLines(child, childState, depth + 1, toc, footnotes));
      }
      const lines = innerLines.map((line) => (line.trim() ? `> ${line}` : ">"));
      return lines.length ? lines : [">"];
    }
    case "columns": {
      // Markdown 标准没有并排布局：降级为「按栏分段」，栏内结构（列表/表格/代码/图片等）
      // 仍按原来的 Markdown 语法输出，并在开头用 HTML 注释说明降级原因。
      const columns = block.columns ?? [];
      const lines: string[] = [
        `<!-- 分栏（${columns.length} 栏）：Markdown 不支持并排布局，以下按栏分段输出 -->`,
      ];
      columns.forEach((column, index) => {
        lines.push("", `**第 ${index + 1} 栏**`, "");
        const columnState: ListState = { counters: [] };
        for (const child of column) {
          const childLines = blockLines(child, columnState, depth + 1, toc, footnotes);
          if (childLines.length) lines.push(...childLines);
        }
      });
      while (lines.length && lines[lines.length - 1] === "") lines.pop();
      return lines;
    }
    case "bookmark": {
      const link = `[${block.title || block.url || "书签"}](${escapeLinkUrl(block.url ?? "")})`;
      return [block.description ? `${link} — ${escapeText(block.description)}` : link];
    }
    case "table_of_contents": {
      // 目录导出为嵌套链接列表：anchor 与 HTML 导出的 heading id 同一规则
      // （extractToc），因此导出的 Markdown 在 GitHub / 飞书里可以点击跳转。
      // 缩进按目录条目自身的最浅级别归一（docToMarkdown 会把正文标题整体降一级，
      // 归一后目录仍是「一级条目无缩进」的正常嵌套列表）。
      // Batch 10：遵循目录块的层级 / 隐藏标题设置（样式在 Markdown 里统一降级为链接列表）。
      const config = tocConfigOf(block);
      const entries = filterTocEntries(toc, config);
      const baseLevel = entries.length ? Math.min(...entries.map((entry) => entry.level)) : 1;
      return entries.map((entry) => {
        const indent = "  ".repeat(Math.min(3, Math.max(0, entry.level - baseLevel)));
        return `${indent}- [${escapeText(tocEntryText(entry))}](#${escapeLinkUrl(entry.anchor)})`;
      });
    }
    default:
      return [markdown(block.spans)];
  }
}

/** 把文档内容导出为 Markdown 文本。 */
export function blocksToMarkdown(content: DocContent, options: { toc?: TocEntry[] } = {}): string {
  const listState: ListState = { counters: [] };
  // 目录块按原文标题层级生成（调用方在整体降级标题时可通过 options.toc 传入原始条目，
  // 保证目录块设置里的 levels 仍然按 1–6 级标题生效）。
  const toc = options.toc ?? extractToc(content);
  // Batch 5：脚注按正文出现顺序编号，正文写 `[^n]`，文末追加 `[^n]: 正文` 定义。
  const footnotes = collectFootnotes(content);
  const lines: string[] = [];
  for (const block of content.blocks) {
    const blockOut = blockLines(block, listState, 0, toc, footnotes);
    if (!blockOut.length) continue;
    // 列表/标题/引用之后重置浅层编号计数，避免跨段落沿用。
    if (block.type !== "numbered_list") {
      for (let index = 0; index < listState.counters.length; index += 1) {
        if (index >= indentOf(block)) listState.counters[index] = 0;
      }
    }
    lines.push(...blockOut, "");
  }
  if (footnotes.list.length) {
    lines.push("");
    for (const footnote of footnotes.list) lines.push(`[^${footnote.number}]: ${footnote.text}`);
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return `${lines.join("\n")}\n`;
}

// ------------------------------------------------------------------ importing

function pushSpan(spans: InlineSpan[], span: InlineSpan): void {
  if (!span.text && !span.equation && !span.mention && !span.footnote && !span.reminder) return;
  const previous = spans[spans.length - 1];
  if (
    previous &&
    !span.equation &&
    !span.mention &&
    !span.footnote &&
    !span.reminder &&
    !previous.equation &&
    !previous.mention &&
    !previous.footnote &&
    !previous.reminder &&
    previous.bold === span.bold &&
    previous.italic === span.italic &&
    previous.underline === span.underline &&
    previous.strike === span.strike &&
    previous.code === span.code &&
    previous.highlight === span.highlight &&
    previous.color === span.color &&
    previous.bg === span.bg &&
    previous.link === span.link &&
    !span.text.includes("\n") &&
    !previous.text.includes("\n")
  ) {
    previous.text += span.text;
    return;
  }
  spans.push(span);
}

/** 找到与 `start` 处内容匹配的同名闭合标签下标（支持同名嵌套）；找不到返回 -1。 */
function findClosingTag(input: string, start: number, tag: string): number {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>|</${tag}\\s*>`, "gi");
  pattern.lastIndex = start;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input))) {
    if (match[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) return match.index;
    } else {
      depth += 1;
    }
  }
  return -1;
}

/** 从内联 HTML 的 style 属性里读取颜色/背景色。 */
function styleMarks(style: string): Pick<InlineSpan, "color" | "bg"> {
  const marks: Pick<InlineSpan, "color" | "bg"> = {};
  const color = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style)?.[1]?.trim();
  if (color) marks.color = color;
  const bg = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(style)?.[1]?.trim();
  if (bg) marks.bg = bg;
  return marks;
}

/** 导入 `[^n]` 时脚注 span 的临时 id 前缀（带定义后由 `resolveFootnoteMarkers` 替换）。 */
const FOOTNOTE_MARKER_PREFIX = "__mark__";

/** 提醒 Markdown 语法：`@reminder(2026-01-01T09:00)` 或 `@reminder(2026-01-01T09:00|文本)`。 */
const REMINDER_MD_RE = /^@reminder\(([^|)\\\s]{1,40})(?:\|((?:[^)\\]|\\.)*))?\)/;

/** 把 `[^标签]` 占位 span 还原成真实脚注；没有对应定义时降级为字面量，不丢信息。 */
function resolveFootnoteMarkers(blocks: Array<Record<string, unknown>>, definitions: Map<string, string>): void {
  /** 同一个 `[^n]` 标签在正文出现多次时指向同一个脚注（Markdown 语义）。 */
  const idByLabel = new Map<string, string>();
  const usedIds = new Set<string>();
  const resolveSpan = (span: InlineSpan): InlineSpan => {
    const id = span.footnote?.id ?? "";
    if (!id.startsWith(FOOTNOTE_MARKER_PREFIX)) return span;
    const label = id.slice(FOOTNOTE_MARKER_PREFIX.length);
    const text = definitions.get(label);
    if (!text) return { text: `[^${label}]` };
    let footnoteId = idByLabel.get(label);
    if (!footnoteId) {
      const base = `fn_${label.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "note"}`;
      let nextId = base;
      let suffix = 1;
      while (usedIds.has(nextId)) {
        suffix += 1;
        nextId = `${base}_${suffix}`;
      }
      usedIds.add(nextId);
      idByLabel.set(label, nextId);
      footnoteId = nextId;
    }
    return { text: "", footnote: { id: footnoteId, text } };
  };
  const visit = (items: unknown[]): void => {
    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      if (Array.isArray(record.spans)) {
        record.spans = (record.spans as InlineSpan[]).map(resolveSpan);
      }
      if (Array.isArray(record.children)) visit(record.children);
      if (Array.isArray(record.columns)) {
        for (const column of record.columns) if (Array.isArray(column)) visit(column);
      }
    }
  };
  visit(blocks);
}

/**
 * 解析一段行内 Markdown（支持粗体/斜体/删除线/高亮/行内代码/下划线/链接、
 * 行内公式、@文档 提及、脚注标记与 @reminder 日期提醒）。
 *
 * 颜色/背景/高亮由导出时的内联 HTML 解析回来：`<mark>` → highlight，
 * `<span style="color:…;background-color:…">` → color/bg；旧格式 `==高亮==`
 * 仍然兼容（导出不再产生，但历史文档可正常导入）。
 */
export function parseInlineSpans(input: string, active: Omit<InlineSpan, "text"> = {}): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let buffer = "";
  const flush = () => {
    if (!buffer) return;
    pushSpan(spans, { ...active, text: buffer });
    buffer = "";
  };
  let index = 0;
  const rest = () => input.slice(index);
  /** 行内公式 `$...$`：内容非空、首尾非空白、不跨行；`$$` 留给块级公式。 */
  const matchInlineEquation = (): string | undefined => {
    const match = /^\$(?!\$)([^$\n]+?)\$(?!\$)/.exec(rest());
    if (!match) return undefined;
    const body = match[1];
    if (!body.trim() || /^\s|\s$/.test(body)) return undefined;
    return body;
  };
  while (index < input.length) {
    const char = input[index];
    if (char === "\\" && index + 1 < input.length) {
      buffer += input[index + 1];
      index += 2;
      continue;
    }
    // @reminder(...) 日期提醒（Batch 5）：先于普通文本处理；文本内 `\` 转义。
    if (char === "@") {
      const reminder = REMINDER_MD_RE.exec(rest());
      if (reminder) {
        flush();
        const reminderText = unescapeReminderText(reminder[2] ?? "").trim().slice(0, 200);
        pushSpan(spans, {
          text: "",
          reminder: { at: reminder[1], ...(reminderText ? { text: reminderText } : {}) },
        });
        index += reminder[0].length;
        continue;
      }
    }
    if (char === "$") {
      const equation = matchInlineEquation();
      if (equation) {
        flush();
        pushSpan(spans, { text: "", equation });
        index += equation.length + 2;
        continue;
      }
    }
    if (char === "`") {
      const run = input.slice(index).match(/^`+/)![0];
      const close = input.indexOf(run, index + run.length);
      if (close >= 0) {
        flush();
        const content = input.slice(index + run.length, close);
        pushSpan(spans, { ...active, text: content, code: true });
        index = close + run.length;
        continue;
      }
    }
    const paired: Array<[string, Omit<InlineSpan, "text">]> = [
      ["**", { bold: true }],
      ["__", { bold: true }],
      ["~~", { strike: true }],
      ["==", { highlight: true }],
      ["*", { italic: true }],
      ["_", { italic: true }],
    ];
    let matched = false;
    for (const [marker, marks] of paired) {
      if (!rest().startsWith(marker)) continue;
      const close = input.indexOf(marker, index + marker.length);
      if (close <= index + marker.length) continue;
      flush();
      const inner = input.slice(index + marker.length, close);
      const merged = { ...active, ...marks };
      for (const span of parseInlineSpans(inner, merged)) pushSpan(spans, span);
      index = close + marker.length;
      matched = true;
      break;
    }
    if (matched) continue;
    // 内联 HTML：<u> 下划线、<mark> 高亮、<span style> 颜色/背景——Markdown 没有
    // 对应语法，导出时用 HTML 保真，导入时在这里解析回来（支持嵌套）。
    const htmlOpeners: Array<{ tag: string; marks: Omit<InlineSpan, "text">; pattern: RegExp }> = [
      { tag: "u", marks: { underline: true }, pattern: /^<u(?:\s[^>]*)?>/i },
      { tag: "mark", marks: { highlight: true }, pattern: /^<mark(?:\s[^>]*)?>/i },
      { tag: "span", marks: {}, pattern: /^<span\s+style=(?:"([^"]*)"|'([^']*)')\s*>/i },
    ];
    let matchedHtml = false;
    for (const opener of htmlOpeners) {
      const open = opener.pattern.exec(rest());
      if (!open) continue;
      const close = findClosingTag(input, index + open[0].length, opener.tag);
      if (close < 0) continue;
      const closeTag = new RegExp(`^</${opener.tag}\\s*>`, "i").exec(input.slice(close));
      if (!closeTag) continue;
      let marks = opener.marks;
      if (opener.tag === "span") marks = styleMarks(open[1] ?? open[2] ?? "");
      flush();
      const inner = input.slice(index + open[0].length, close);
      for (const span of parseInlineSpans(inner, { ...active, ...marks })) pushSpan(spans, span);
      index = close + closeTag[0].length;
      matchedHtml = true;
      break;
    }
    if (matchedHtml) continue;
    if (char === "[") {
      // 脚注标记 `[^n]`：先记成占位 span，文末定义解析后再换成真实脚注。
      const footnoteMarker = /^\[\^([^\]\s]{1,40})\]/.exec(rest());
      if (footnoteMarker) {
        flush();
        pushSpan(spans, {
          text: "",
          footnote: { id: `${FOOTNOTE_MARKER_PREFIX}${footnoteMarker[1]}`, text: "" },
        });
        index += footnoteMarker[0].length;
        continue;
      }
      const link = /^\[((?:[^[\]\\]|\\.)*)\]\(([^)\s]+)\)/.exec(rest());
      if (link) {
        flush();
        const innerSpans = parseInlineSpans(link[1], active);
        const linkValue = link[2];
        // @文档 提及：`[@标题](mention:doc:<id>)` 还原为 mention span（可往返）。
        const mentionMatch = /^mention:doc:(.+)$/i.exec(linkValue);
        if (mentionMatch) {
          const title = innerSpans
            .map((span) => span.text)
            .join("")
            .replace(/^@/, "")
            .trim();
          pushSpan(spans, { text: "", mention: { kind: "doc", id: mentionMatch[1], title } });
          index += link[0].length;
          continue;
        }
        for (const span of innerSpans) {
          pushSpan(spans, { ...span, link: linkValue });
        }
        index += link[0].length;
        continue;
      }
    }
    buffer += char;
    index += 1;
  }
  flush();
  return spans;
}

/** 从 Markdown 中提取一级标题（导入时若未显式给 title 就采用它并从正文里移除）。 */
export function splitMarkdownTitle(markdown: string): { title?: string; body: string } {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    const match = /^#\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (!match) return { body: markdown };
    const title = match[1].trim();
    const body = [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n");
    return { title, body };
  }
  return { body: markdown };
}

const HR_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const BULLET_RE = /^(\s*)[-*+]\s+(.*)$/;
const TODO_RE = /^(\s*)[-*+]\s+\[( |x|X)?\]\s+(.*)$/;
const NUMBERED_RE = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const TABLE_ROW_RE = /^\s*\|(.+)\|\s*$/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,})(.*)$/;
const DETAILS_OPEN_RE = /^\s*<details>\s*$/i;
const SUMMARY_RE = /^\s*<summary>([\s\S]*)<\/summary>\s*$/i;
/** 脚注定义行 `[^1]: 正文`（Batch 5，可出现在文档任意位置，导出时写在文末）。 */
const FOOTNOTE_DEF_RE = /^\s{0,3}\[\^([^\]\s]{1,40})\]:\s?(.*)$/;

function indentColumns(prefix: string): number {
  let columns = 0;
  for (const char of prefix) columns += char === "\t" ? 4 : 1;
  return Math.min(8, Math.floor(columns / 2));
}

function trimTrailingBlank(lines: string[]): string[] {
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

/**
 * Markdown 行 → 原始块（不做规范化）。
 *
 * 折叠块子块递归解析；脚注定义收集到共享 map —— 脚注定义通常写在文末，
 * 因此必须等整个文档扫完后由 `resolveFootnoteMarkers` 统一还原 `[^n]` 标记，
 * 否则嵌套块里的脚注会在解析时就丢失。
 */
function parseMarkdownBlocks(
  lines: string[],
  footnoteDefinitions: Map<string, string>,
): Array<Record<string, unknown>> {
  const rawBlocks: Array<Record<string, unknown>> = [];
  let index = 0;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const text = paragraph.join(" ").trim();
    paragraph = [];
    if (!text) return;
    rawBlocks.push({ type: "paragraph", spans: parseInlineSpans(text) });
  };

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      flushParagraph();
      index += 1;
      continue;
    }

    // 脚注定义：收集正文后跳过该行（导出时定义统一写在文末）。
    const footnoteDefinition = FOOTNOTE_DEF_RE.exec(line);
    if (footnoteDefinition) {
      flushParagraph();
      const label = footnoteDefinition[1];
      const text = footnoteDefinition[2].trim();
      if (!footnoteDefinitions.has(label) && text) footnoteDefinitions.set(label, text);
      index += 1;
      continue;
    }

    // 围栏代码块
    const fence = FENCE_RE.exec(line);
    if (fence) {
      flushParagraph();
      const marker = fence[1];
      const language = fence[2].trim().split(/\s+/)[0] ?? "";
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s{0,3}${marker[0] === "`" ? "`" : marker[0]}{${marker.length},}\\s*$`).test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      rawBlocks.push({ type: "code", text: body.join("\n"), language: language || "text" });
      continue;
    }

    // 公式块：`$$` 独占一行开始、`$$` 结束；也兼容单行 `$$...$$`。
    const equationSingle = /^\s{0,3}\$\$\s*([\s\S]+?)\s*\$\$\s*$/.exec(line);
    if (equationSingle) {
      flushParagraph();
      rawBlocks.push({ type: "equation", latex: equationSingle[1].trim() });
      index += 1;
      continue;
    }
    if (/^\s{0,3}\$\$\s*$/.test(line)) {
      flushParagraph();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s{0,3}\$\$\s*$/.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      rawBlocks.push({ type: "equation", latex: body.join("\n").trim() });
      continue;
    }

    // 折叠块 <details><summary>…</summary>…</details>
    if (DETAILS_OPEN_RE.test(line)) {
      flushParagraph();
      index += 1;
      let summary = "";
      const childLines: string[] = [];
      while (index < lines.length) {
        const current = lines[index];
        if (/^\s*<\/details>\s*$/i.test(current)) {
          index += 1;
          break;
        }
        const summaryMatch = SUMMARY_RE.exec(current);
        if (summaryMatch && !summary) {
          summary = summaryMatch[1].trim();
        } else {
          childLines.push(current);
        }
        index += 1;
      }
      rawBlocks.push({
        type: "toggle",
        expanded: true,
        spans: parseInlineSpans(summary),
        children: parseMarkdownBlocks(childLines, footnoteDefinitions),
      });
      continue;
    }

    // 表格
    if (TABLE_ROW_RE.test(line) && index + 1 < lines.length && TABLE_SEPARATOR_RE.test(lines[index + 1])) {
      flushParagraph();
      const rows: string[][] = [];
      const parseRow = (raw: string): string[] => {
        const inner = raw.trim().replace(/^\|/, "").replace(/\|$/, "");
        const cells: string[] = [];
        let current = "";
        let escaped = false;
        for (const char of inner) {
          if (escaped) {
            current += char;
            escaped = false;
            continue;
          }
          if (char === "\\") {
            escaped = true;
            continue;
          }
          if (char === "|") {
            cells.push(current.trim());
            current = "";
            continue;
          }
          current += char;
        }
        cells.push(current.trim());
        return cells;
      };
      rows.push(parseRow(line));
      index += 2;
      while (index < lines.length && TABLE_ROW_RE.test(lines[index])) {
        rows.push(parseRow(lines[index]));
        index += 1;
      }
      const width = Math.max(...rows.map((row) => row.length));
      for (const row of rows) while (row.length < width) row.push("");
      rawBlocks.push({ type: "table", header: true, rows });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      flushParagraph();
      rawBlocks.push({ type: "heading", level: Math.min(6, heading[1].length), spans: parseInlineSpans(heading[2].trim()) });
      index += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      flushParagraph();
      rawBlocks.push({ type: "divider" });
      index += 1;
      continue;
    }

    const todo = TODO_RE.exec(line);
    if (todo) {
      flushParagraph();
      rawBlocks.push({
        type: "todo",
        checked: (todo[2] ?? "").toLowerCase() === "x",
        indent: indentColumns(todo[1]),
        spans: parseInlineSpans(todo[3]),
      });
      index += 1;
      continue;
    }

    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      flushParagraph();
      rawBlocks.push({
        type: "bulleted_list",
        indent: indentColumns(bullet[1]),
        spans: parseInlineSpans(bullet[2]),
      });
      index += 1;
      continue;
    }

    const numbered = NUMBERED_RE.exec(line);
    if (numbered) {
      flushParagraph();
      rawBlocks.push({
        type: "numbered_list",
        indent: indentColumns(numbered[1]),
        spans: parseInlineSpans(numbered[3]),
      });
      index += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      flushParagraph();
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const quote = QUOTE_RE.exec(lines[index]);
        if (!quote) break;
        quoteLines.push(quote[1]);
        index += 1;
      }
      const text = quoteLines.join("\n");
      // 引用行里的 emoji 前缀识别为 callout（导出时 callout 也会写成引用）。
      const calloutMatch = /^([\u{1F300}-\u{1FAFF}\u2600-\u27BF])\s?/u.exec(text);
      if (calloutMatch && calloutMatch.index === 0) {
        rawBlocks.push({
          type: "callout",
          emoji: calloutMatch[1],
          tone: "blue",
          spans: parseInlineSpans(text.slice(calloutMatch[0].length)),
        });
      } else {
        rawBlocks.push({ type: "quote", spans: parseInlineSpans(text) });
      }
      continue;
    }

    const image = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line.trim());
    if (image) {
      flushParagraph();
      rawBlocks.push({ type: "image", alt: image[1], src: image[2] });
      index += 1;
      continue;
    }

    paragraph.push(line.trim());
    index += 1;
  }
  flushParagraph();
  return rawBlocks;
}

/**
 * 解析 Markdown 为块数组（进入模型规范化）。解析失败/无法识别的行会退化为普通段落，绝不抛错。
 */
export function markdownToBlocks(markdown: string): DocBlock[] {
  const source = rawText(markdown, 500_000).replace(/\r\n/g, "\n");
  if (!source.trim()) return [];
  const footnoteDefinitions = new Map<string, string>();
  const rawBlocks = parseMarkdownBlocks(source.split("\n"), footnoteDefinitions);
  resolveFootnoteMarkers(rawBlocks, footnoteDefinitions);
  return normalizeDocContent({ blocks: rawBlocks }).content.blocks;
}

/** 便捷入口：Markdown -> 文档内容（自带规范化）。 */
export function markdownToContent(markdown: string): DocContent {
  return { ...emptyContent(), blocks: markdownToBlocks(markdown) };
}

/** 便捷入口：文档内容 -> Markdown。 */
export function contentToMarkdown(content: DocContent): string {
  return blocksToMarkdown({ schema: 1, blocks: normalizeDocContent(content).content.blocks });
}

/** 只取行内文本（测试/统计用）。 */
export function plainInlineText(spans: InlineSpan[]): string {
  return normalizeSpans(spans).map((span) => span.text).join("");
}
