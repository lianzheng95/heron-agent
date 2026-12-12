/**
 * 格式刷（Batch 3）纯逻辑。
 *
 * 交互：选中块 / 行内文字 → 点格式刷复制格式（块级：type/align/indent/代码语言/
 * 列表层级；行内：所选 span 的 mark 集合）→ 再点目标块应用，连续应用直到
 * Esc 或再次点击取消。本模块只负责「快照 / 应用」的纯计算，UI 状态与点击分发
 * 在 Editor.tsx 中；不依赖 DOM，可被 node --test 直接导入。
 */
import type { Align, BlockType, DocBlock, InlineSpan } from "./types";

/** 块级格式快照（与具体块内容无关）。 */
export interface BlockFormat {
  type: BlockType;
  align?: Align;
  /** 列表 / 引用缩进层级（0-8）。 */
  indent?: number;
  /** heading 级别（1-6）。 */
  level?: number;
  /** code 语言。 */
  language?: string;
}

/** 行内 mark 集合：只包含「有值」的 mark；应用时会清空目标上其余 mark。 */
export interface InlineMarks {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
  color?: string;
  bg?: string;
}

export interface FormatSnapshot {
  block: BlockFormat;
  inline?: InlineMarks;
  sourceBlockId: string;
}

/** 可承载行内文本 / 可互相转换的「文本类」块类型（格式刷只在它们之间复制块类型）。 */
export const TEXT_FORMAT_BLOCK_TYPES: readonly BlockType[] = [
  "paragraph",
  "heading",
  "bulleted_list",
  "numbered_list",
  "todo",
  "quote",
  "callout",
  "toggle",
];

export function isTextFormatBlock(type: BlockType): boolean {
  return TEXT_FORMAT_BLOCK_TYPES.includes(type);
}

/** 复制块级格式。 */
export function captureBlockFormat(block: DocBlock): BlockFormat {
  const format: BlockFormat = { type: block.type };
  if (block.align) format.align = block.align;
  if (block.indent) format.indent = block.indent;
  if (block.type === "heading") format.level = Math.max(1, Math.min(6, block.level ?? 1));
  if (block.type === "code") format.language = block.language ?? "text";
  return format;
}

function marksOfSpan(span: InlineSpan): InlineMarks {
  const marks: InlineMarks = {};
  if (span.bold) marks.bold = true;
  if (span.italic) marks.italic = true;
  if (span.underline) marks.underline = true;
  if (span.strike) marks.strike = true;
  if (span.code) marks.code = true;
  if (span.highlight) marks.highlight = true;
  if (span.color) marks.color = span.color;
  if (span.bg) marks.bg = span.bg;
  return marks;
}

export function hasInlineMarks(marks: InlineMarks | undefined): marks is InlineMarks {
  return Boolean(marks && Object.keys(marks).length);
}

/**
 * 复制行内格式：取选区覆盖到的第一个文本 span 的 mark 集合
 * （未给选区时取第一个带文本的 span）。没有可复制文本时返回 undefined。
 */
export function captureInlineMarks(
  spans: InlineSpan[] | undefined,
  selection?: { start: number; end: number },
): InlineMarks | undefined {
  if (!spans?.length) return undefined;
  let cursor = 0;
  for (const span of spans) {
    if (span.equation || span.mention) continue;
    const start = cursor;
    const end = cursor + span.text.length;
    cursor = end;
    if (span.text.length <= 0) continue;
    const overlaps = !selection || (end > selection.start && start < selection.end);
    if (overlaps) return marksOfSpan(span);
  }
  return undefined;
}

/** 一次复制完整的格式（块 + 行内）。 */
export function captureFormat(
  block: DocBlock,
  spans: InlineSpan[] | undefined = block.spans,
  selection?: { start: number; end: number },
): FormatSnapshot {
  const inline = captureInlineMarks(spans, selection);
  return {
    block: captureBlockFormat(block),
    ...(inline && hasInlineMarks(inline) ? { inline } : {}),
    sourceBlockId: block.id,
  };
}

/**
 * 应用块级格式，返回可直接 `Object.assign` 到目标块的 patch。
 *
 * 跨类型安全：
 *   - 只在「文本类块」之间复制块类型（paragraph ⇄ heading ⇄ 列表 ⇄ quote ⇄ callout ⇄ toggle）；
 *   - 目标是 code / table / image / columns 等非文本块时保持类型不变，只应用 align/indent；
 *   - 目标转成 heading 时带上标题级别，转成 code 时带上语言。
 */
export function applyBlockFormat(target: DocBlock, format: BlockFormat): Partial<DocBlock> {
  const patch: Partial<DocBlock> = {};
  const canCopyType = isTextFormatBlock(target.type) && isTextFormatBlock(format.type);
  const resultType = canCopyType ? format.type : target.type;
  if (canCopyType && format.type !== target.type) patch.type = format.type;
  patch.align = format.align;
  patch.indent = format.indent ?? 0;
  if (resultType === "heading") {
    patch.level = format.type === "heading" ? (format.level ?? 1) : (target.level ?? 1);
  }
  if (resultType === "code") {
    patch.language = format.type === "code" ? (format.language ?? "text") : (target.language ?? "text");
  }
  return patch;
}

function withMarks(span: InlineSpan, marks: InlineMarks): InlineSpan {
  const next: InlineSpan = { text: span.text };
  if (marks.bold) next.bold = true;
  if (marks.italic) next.italic = true;
  if (marks.underline) next.underline = true;
  if (marks.strike) next.strike = true;
  if (marks.code) next.code = true;
  if (marks.highlight) next.highlight = true;
  if (marks.color) next.color = marks.color;
  if (marks.bg) next.bg = marks.bg;
  return next;
}

function markSignature(span: InlineSpan): string {
  return JSON.stringify({
    bold: span.bold === true,
    italic: span.italic === true,
    underline: span.underline === true,
    strike: span.strike === true,
    code: span.code === true,
    highlight: span.highlight === true,
    color: span.color ?? "",
    bg: span.bg ?? "",
    link: span.link ?? "",
  });
}

/** 合并相邻且 mark 相同的普通文本 span（格式刷切分后避免碎片化）。 */
function mergeSpans(spans: InlineSpan[]): InlineSpan[] {
  const merged: InlineSpan[] = [];
  for (const span of spans) {
    if (!span.text && !span.equation && !span.mention) continue;
    const last = merged[merged.length - 1];
    if (last && !last.equation && !last.mention && !span.equation && !span.mention && markSignature(last) === markSignature(span)) {
      last.text += span.text;
      continue;
    }
    merged.push(span);
  }
  return merged;
}

function clampSelection(
  spans: InlineSpan[],
  selection?: { start: number; end: number },
): { start: number; end: number } {
  const total = spans.reduce((sum, span) => sum + (span.equation || span.mention ? 0 : span.text.length), 0);
  if (!selection) return { start: 0, end: total };
  const start = Math.max(0, Math.min(total, Math.min(selection.start, selection.end)));
  const end = Math.max(0, Math.min(total, Math.max(selection.start, selection.end)));
  return { start, end };
}

/**
 * 应用行内 mark 到指定选区（缺省整段）。目标 span 上没有的 mark 会被清除，
 * 实现「复制格式」的精确语义；公式 / 提及 span 保持不变。
 */
export function applyInlineMarks(
  spans: InlineSpan[] | undefined,
  marks: InlineMarks,
  selection?: { start: number; end: number },
): InlineSpan[] {
  const list = spans ?? [];
  if (!list.length || !hasInlineMarks(marks)) return list;
  const range = clampSelection(list, selection);
  if (range.start === range.end && selection) return list;
  const result: InlineSpan[] = [];
  let cursor = 0;
  for (const span of list) {
    if (span.equation || span.mention) {
      result.push(span);
      continue;
    }
    const start = cursor;
    const end = cursor + span.text.length;
    cursor = end;
    if (end <= range.start || start >= range.end) {
      result.push(span);
      continue;
    }
    const localStart = Math.max(0, range.start - start);
    const localEnd = Math.min(span.text.length, range.end - start);
    if (localStart > 0) result.push({ ...span, text: span.text.slice(0, localStart) });
    result.push(withMarks({ ...span, text: span.text.slice(localStart, localEnd) }, marks));
    if (localEnd < span.text.length) result.push({ ...span, text: span.text.slice(localEnd) });
  }
  return mergeSpans(result);
}
