/**
 * 文档智能排版（Batch 10）：确定性、纯函数、不调用模型。
 *
 * `planSmartFormat(blocks)` 接收一份块树，返回一份「整理后的新块树 + 变更列表 + 统计」，
 * 编辑器先展示排版报告，确认后再一次性替换正文（一次内容 PATCH / 一次撤销快照）。
 *
 * 处理的规则（全部确定性、幂等；不修改入参）：
 *   1. 连续空段落合并为 1 个，文首 / 文末空段落直接移除；
 *   2. 删除没有任何可见文本的标题（含只有空白的标题）；
 *   3. 标题 / 段落 / 列表 / 引用 / 高亮块的首尾空白清理，全角空格（U+3000）折叠为
 *      单个普通空格（首尾全角空格在 trim 阶段移除）；
 *   4. 列表层级修正：indent 收敛到 0–8，相邻列表项缩进跳跃超过 1 时收敛到上一项 + 1；
 *   5. 删除空引用 / 空高亮块；
 *   6. 可选（默认关闭，避免误删）裁剪表格末尾的空行 / 空列，并同步列宽 / 单元格样式 / 合并；
 *   7. 折叠块子块、分栏栏内块递归处理；分栏清空后补一个空段落占位。
 *
 * 刻意不做的（避免改变有效正文语义）：不改写文字内容（只去首尾空白 / 清理全角空格）、
 * 不重排块顺序、不合并不同标题、不动代码块 / 公式 / 表格单元格文字 / 图片说明。
 */
import type { DocBlock, InlineSpan } from "./types";
import { filterMergesForSize, newId, textOfSpans } from "./model";

/** 排版选项：表格裁剪默认关闭（空行空列可能是有意的排版留白）。 */
export interface SmartFormatOptions {
  trimTables?: boolean;
}

export type SmartFormatChangeKind =
  | "empty-paragraph"
  | "empty-heading"
  | "trim-text"
  | "full-width-space"
  | "list-indent"
  | "empty-container"
  | "table-trim";

export interface SmartFormatChange {
  kind: SmartFormatChangeKind;
  blockId: string;
  /** 变更发生时块在块树里的下标路径（仅用于报告展示；删除后路径可能已变化）。 */
  path: number[];
  /** 中文短标签（排版报告直接展示）。 */
  label: string;
}

export interface SmartFormatStats {
  /** 删除的空段落数（含连续空行里被合并掉的数量）。 */
  emptyParagraphs: number;
  /** 删除的空标题数。 */
  emptyHeadings: number;
  /** 清理了首尾空白 / 全角空格的块数。 */
  spaces: number;
  /** 修正了缩进的列表项数。 */
  listItems: number;
  /** 删除的空引用 / 空高亮块数。 */
  emptyContainers: number;
  /** 可选裁剪掉空行数（trimTables=true 时）。 */
  tableRows: number;
  /** 可选裁剪掉空列数（trimTables=true 时）。 */
  tableColumns: number;
}

export interface SmartFormatPlan {
  blocks: DocBlock[];
  changes: SmartFormatChange[];
  stats: SmartFormatStats;
}

const LIST_TYPES = new Set(["bulleted_list", "numbered_list", "todo"]);

function emptyStats(): SmartFormatStats {
  return {
    emptyParagraphs: 0,
    emptyHeadings: 0,
    spaces: 0,
    listItems: 0,
    emptyContainers: 0,
    tableRows: 0,
    tableColumns: 0,
  };
}

function isSpecialSpan(span: InlineSpan): boolean {
  return Boolean(span.equation || span.mention || span.footnote || span.reminder);
}

function cloneSpan(span: InlineSpan): InlineSpan {
  return {
    ...span,
    ...(span.mention ? { mention: { ...span.mention } } : {}),
    ...(span.footnote ? { footnote: { ...span.footnote } } : {}),
    ...(span.reminder ? { reminder: { ...span.reminder } } : {}),
  };
}

/** 深拷贝块（保留 id；用于「不修改入参」）。 */
export function cloneBlockForFormat(block: DocBlock): DocBlock {
  const copy: DocBlock = { ...block };
  if (block.spans) copy.spans = block.spans.map(cloneSpan);
  if (block.rows) copy.rows = block.rows.map((row) => [...row]);
  if (block.colWidths) copy.colWidths = [...block.colWidths];
  if (block.widthRatios) copy.widthRatios = [...block.widthRatios];
  if (block.levels) copy.levels = [...block.levels];
  if (block.hiddenHeadings) copy.hiddenHeadings = [...block.hiddenHeadings];
  if (block.cellStyles) {
    copy.cellStyles = Object.fromEntries(Object.entries(block.cellStyles).map(([key, style]) => [key, { ...style }]));
  }
  if (block.merges) copy.merges = [...block.merges];
  if (block.crop) copy.crop = { ...block.crop };
  if (block.children) copy.children = block.children.map(cloneBlockForFormat);
  if (block.columns) copy.columns = block.columns.map((column) => column.map(cloneBlockForFormat));
  return copy;
}

/** 块是否有可见内容：非空文本或至少一个公式 / 提及 / 脚注 / 提醒行内元素。 */
function hasVisibleContent(block: DocBlock): boolean {
  const spans = block.spans ?? [];
  if (spans.some(isSpecialSpan)) return true;
  return textOfSpans(spans).trim().length > 0;
}

/** 空段落 / 空标题 / 空引用 / 空高亮块的判定（只看可见内容）。 */
function isEmptyTextBlock(block: DocBlock): boolean {
  return !hasVisibleContent(block);
}

/**
 * 首尾空白清理 + 全角空格折叠（返回新 spans，不修改入参）。
 * - 只修剪块内容的开头 / 结尾（跨多个 span 的空白都能去掉）；
 * - 行内公式 / 提及 / 脚注 / 提醒视为实体内容，遇到即停止向外 trim；
 * - 全角空格 U+3000 在文本内部折叠为一个普通空格（首尾的在 trim 阶段移除）。
 */
export function normalizeSmartFormatSpans(spans: InlineSpan[] | undefined): {
  spans: InlineSpan[];
  trimmed: boolean;
  fullWidth: boolean;
} {
  let trimmed = false;
  const next = (spans ?? []).map(cloneSpan);
  // 开头：逐个 span 去掉前导空白（原本就是空文本的 span 直接丢弃，不计入空格统计）。
  while (next.length) {
    const first = next[0];
    if (isSpecialSpan(first)) break;
    if (!first.text) {
      next.shift();
      continue;
    }
    const stripped = first.text.replace(/^\s+/u, "");
    if (stripped === first.text) break;
    trimmed = true;
    if (!stripped) {
      next.shift();
      continue;
    }
    first.text = stripped;
    break;
  }
  // 结尾：同理去掉尾随空白。
  while (next.length) {
    const last = next[next.length - 1];
    if (isSpecialSpan(last)) break;
    if (!last.text) {
      next.pop();
      continue;
    }
    const stripped = last.text.replace(/\s+$/u, "");
    if (stripped === last.text) break;
    trimmed = true;
    if (!stripped) {
      next.pop();
      continue;
    }
    last.text = stripped;
    break;
  }
  // 文本内部的全角空格折叠为一个普通空格（首尾已在上面移除）。
  let fullWidth = false;
  for (const span of next) {
    if (isSpecialSpan(span) || !span.text.includes("\u3000")) continue;
    const collapsed = span.text.replace(/\u3000+/g, " ");
    if (collapsed !== span.text) {
      span.text = collapsed;
      fullWidth = true;
    }
  }
  return { spans: next, trimmed, fullWidth };
}

function clampIndent(value: number | undefined): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(8, Math.trunc(numeric)));
}

function isListBlock(type: string): boolean {
  return LIST_TYPES.has(type);
}

interface FormatContext {
  options: SmartFormatOptions;
  stats: SmartFormatStats;
  changes: SmartFormatChange[];
}

function pushChange(context: FormatContext, kind: SmartFormatChangeKind, block: DocBlock, path: number[], label: string): void {
  context.changes.push({ kind, blockId: block.id, path, label });
}

/** 记录一次空格清理（首尾空白 → trim-text；全角空格折叠 → full-width-space；两者都计入 spaces 块数）。 */
function recordSpaceChange(
  context: FormatContext,
  block: DocBlock,
  path: number[],
  result: { trimmed: boolean; fullWidth: boolean },
  trimLabel: string,
): void {
  if (!result.trimmed && !result.fullWidth) return;
  context.stats.spaces += 1;
  if (result.trimmed) pushChange(context, "trim-text", block, path, trimLabel);
  if (result.fullWidth) pushChange(context, "full-width-space", block, path, "清理全角空格");
}

/** 可选：裁剪表格末尾的空行 / 空列，并同步列宽 / 单元格样式 / 合并区域。 */
function trimTableBlock(block: DocBlock, context: FormatContext, path: number[]): void {
  const originalRows = block.rows;
  if (!originalRows?.length) return;
  const rows = originalRows.map((row) => [...row]);
  const originalColCount = Math.max(1, ...rows.map((row) => row.length));
  // 末尾空行（至少保留 1 行）。
  while (rows.length > 1) {
    const last = rows[rows.length - 1];
    if (last.every((cell) => !String(cell ?? "").trim())) {
      rows.pop();
      context.stats.tableRows += 1;
    } else break;
  }
  // 末尾空列（至少保留 1 列）。
  let colCount = Math.max(1, ...rows.map((row) => row.length));
  while (colCount > 1) {
    if (rows.every((row) => !String(row[colCount - 1] ?? "").trim())) {
      colCount -= 1;
      context.stats.tableColumns += 1;
    } else break;
  }
  if (rows.length === originalRows.length && colCount === originalColCount) return;
  for (const row of rows) row.length = colCount;
  block.rows = rows;
  if (block.colWidths?.length) block.colWidths = block.colWidths.slice(0, colCount);
  if (block.cellStyles) {
    const styles: Record<string, (typeof block.cellStyles)[string]> = {};
    for (const [key, style] of Object.entries(block.cellStyles)) {
      const [row, col] = key.split(",").map((part) => Number(part));
      if (!Number.isInteger(row) || !Number.isInteger(col)) continue;
      if (row < 1 || row > rows.length || col < 1 || col > colCount) continue;
      styles[`${row},${col}`] = { ...style };
    }
    if (Object.keys(styles).length) block.cellStyles = styles;
    else delete block.cellStyles;
  }
  const merges = filterMergesForSize(block.merges, rows.length, colCount);
  if (merges) block.merges = merges;
  else delete block.merges;
  const parts: string[] = [];
  if (context.stats.tableRows) parts.push(`空行 ${context.stats.tableRows} 行`);
  if (context.stats.tableColumns) parts.push(`空列 ${context.stats.tableColumns} 列`);
  context.changes.push({
    kind: "table-trim",
    blockId: block.id,
    path,
    label: `裁剪表格${parts.join(" / ")}`,
  });
}

/**
 * 处理单个块（递归容器 + 文本清理 + 可删除空块的判定）。
 * 返回 undefined 表示该块被删除（空标题 / 空引用 / 空高亮块）。
 */
function formatSingleBlock(block: DocBlock, context: FormatContext, path: number[]): DocBlock | undefined {
  const next = cloneBlockForFormat(block);
  switch (next.type) {
    case "quote_container": {
      // Batch 16：容器子块递归整理；子块被删空时整块删除（与服务端「空容器丢弃」一致）。
      const children = processBlockList(next.children ?? [], context, path);
      if (!children.length) {
        context.stats.emptyContainers += 1;
        pushChange(context, "empty-container", next, path, "删除空引用容器");
        return undefined;
      }
      next.children = children;
      return next;
    }
    case "toggle": {
      next.children = processBlockList(next.children ?? [], context, path);
      if (!next.children.length) delete next.children;
      return next;
    }
    case "columns": {
      if (next.columns) {
        next.columns = next.columns.map((column) => {
          // 只有一个空段落的栏是「占位栏」：保持原样（否则每次排版都会删掉再补回来）。
          if (column.length === 1 && column[0].type === "paragraph" && isEmptyTextBlock(column[0])) {
            return [cloneBlockForFormat(column[0])];
          }
          const processed = processBlockList(column, context, path);
          // 分栏块每栏至少要有一个块（与服务端规范化一致）：清空后补空段落占位。
          return processed.length ? processed : [placeholderParagraph()];
        });
      }
      return next;
    }
    case "table": {
      if (context.options.trimTables) trimTableBlock(next, context, path);
      return next;
    }
    case "heading": {
      const result = normalizeSmartFormatSpans(next.spans);
      next.spans = result.spans;
      recordSpaceChange(context, next, path, result, "清理标题首尾空白");
      if (isEmptyTextBlock(next)) {
        context.stats.emptyHeadings += 1;
        pushChange(context, "empty-heading", next, path, "删除空标题");
        return undefined;
      }
      return next;
    }
    case "quote":
    case "callout": {
      const result = normalizeSmartFormatSpans(next.spans);
      next.spans = result.spans;
      recordSpaceChange(context, next, path, result, "清理引用 / 高亮块首尾空白");
      if (isEmptyTextBlock(next)) {
        context.stats.emptyContainers += 1;
        pushChange(context, "empty-container", next, path, next.type === "quote" ? "删除空引用" : "删除空高亮块");
        return undefined;
      }
      return next;
    }
    case "paragraph":
    case "bulleted_list":
    case "numbered_list":
    case "todo": {
      const result = normalizeSmartFormatSpans(next.spans);
      next.spans = result.spans;
      recordSpaceChange(context, next, path, result, "清理首尾空白");
      return next;
    }
    default:
      return next;
  }
}

/** 分栏栏内清空后的占位段落（与 createBlock("paragraph") 等价，但不依赖 UI 层）。 */
function placeholderParagraph(): DocBlock {
  return { id: newId("blk"), type: "paragraph", spans: [{ text: "" }] };
}

/**
 * 处理一个块列表（根 / 折叠块子块 / 分栏栏内）：
 *   逐块清理 → 列表缩进收敛 → 合并 / 移除空段落。
 */
function processBlockList(blocks: DocBlock[], context: FormatContext, parentPath: number[]): DocBlock[] {
  const processed: DocBlock[] = [];
  // 列表缩进基线：当前块列表内上一个列表项的缩进（非列表块后重置）。
  let previousListIndent = 0;
  blocks.forEach((block, index) => {
    const path = [...parentPath, index];
    const next = formatSingleBlock(block, context, path);
    if (!next) return;
    if (isListBlock(next.type)) {
      const original = clampIndent(block.indent);
      const corrected = Math.min(original, previousListIndent + 1);
      if (corrected !== original) {
        context.stats.listItems += 1;
        pushChange(context, "list-indent", next, path, `列表缩进 ${original} → ${corrected}`);
      }
      if (corrected > 0) next.indent = corrected;
      else delete next.indent;
      previousListIndent = corrected;
    } else {
      previousListIndent = 0;
    }
    processed.push(next);
  });
  return collapseEmptyParagraphs(processed, context, parentPath);
}

/**
 * 空段落处理：连续空段落合并为 1 个；文首 / 文末空段落全部移除。
 * 只处理 type === "paragraph" 且没有任何可见内容的块。
 */
function collapseEmptyParagraphs(blocks: DocBlock[], context: FormatContext, parentPath: number[] = []): DocBlock[] {
  const out: DocBlock[] = [];
  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    if (block.type !== "paragraph" || !isEmptyTextBlock(block)) {
      out.push(block);
      index += 1;
      continue;
    }
    let end = index;
    while (end < blocks.length && blocks[end].type === "paragraph" && isEmptyTextBlock(blocks[end])) end += 1;
    const runLength = end - index;
    const atStart = out.length === 0;
    const atEnd = end >= blocks.length;
    const path = [...parentPath, index];
    if (atStart || atEnd) {
      context.stats.emptyParagraphs += runLength;
      pushChange(context, "empty-paragraph", blocks[index], path, "删除文首 / 文末空段落");
    } else if (runLength > 1) {
      out.push(blocks[index]);
      context.stats.emptyParagraphs += runLength - 1;
      for (let cursor = index + 1; cursor < end; cursor += 1) {
        pushChange(context, "empty-paragraph", blocks[cursor], [...parentPath, cursor], "合并连续空段落");
      }
    } else {
      out.push(blocks[index]);
    }
    index = end;
  }
  return out;
}

/**
 * 文档智能排版（纯函数，不修改入参）：返回整理后的块树、变更列表与统计。
 * 应用两次时第二次不会产生任何变更（幂等）。
 */
export function planSmartFormat(blocks: readonly DocBlock[], options: SmartFormatOptions = {}): SmartFormatPlan {
  const context: FormatContext = { options: { trimTables: options.trimTables === true }, stats: emptyStats(), changes: [] };
  const result = processBlockList(blocks.map((block) => cloneBlockForFormat(block)), context, []);
  return { blocks: result, changes: context.changes, stats: context.stats };
}
