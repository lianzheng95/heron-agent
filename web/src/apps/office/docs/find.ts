/**
 * 文档内查找 / 替换的纯函数层（Batch 1）。
 *
 * 与浏览器 `window.find` 不同，这里直接对**模型**计算命中：结果稳定、可测试，
 * 并且替换可以在跨 span（同一段落里多个 InlineSpan）的情况下保留行内样式。
 *
 * 覆盖范围（与编辑器的高亮/替换行为一致）：
 *   - 行内文本块：paragraph / heading / list / todo / quote / callout / toggle 摘要；
 *   - 代码块（code.text）；
 *   - 表格单元格（逐格）；
 *   - 图片说明（image.alt）、附件名（file.name）、内嵌标题（embed.title）、
 *     书签标题与描述（bookmark.title / description）；
 *   - 折叠块子块与分栏（columns）内块递归。
 *
 * 匹配规则：**不区分大小写**（与 `POST /docs/:id/replace-text` 一致），
 * 替换文本按字面量插入（不做正则/`$1` 展开）。
 */
import type { DocBlock, DocContent, InlineSpan } from "./types";

/** 单文档最多返回的命中数（避免超长文档把查找 UI 撑爆）。 */
export const MAX_FIND_MATCHES = 2_000;

export type FindRegionKind = "inline" | "code" | "table" | "alt" | "file" | "embed" | "bookmark";
export type FindField = "alt" | "name" | "title" | "description";

export interface FindRegion {
  blockId: string;
  kind: FindRegionKind;
  /** 表格单元格坐标（0 基）。 */
  row?: number;
  col?: number;
  /** 非行内文本的单字段名。 */
  field?: FindField;
  text: string;
}

export interface FindMatch {
  blockId: string;
  kind: FindRegionKind;
  row?: number;
  col?: number;
  field?: FindField;
  /** 在所属 region 文本中的字符偏移（含起点、不含终点）。 */
  start: number;
  end: number;
  /** 命中的原文。 */
  text: string;
}

// --------------------------------------------------------------- region scan

function spanText(spans: InlineSpan[] | undefined): string {
  return (spans ?? []).map((span) => span.text).join("");
}

/** 按阅读顺序（正文 → 折叠块子块 → 分栏栏内块）收集可查找的文本区域。 */
export function collectFindRegions(content: DocContent): FindRegion[] {
  const regions: FindRegion[] = [];
  const visit = (blocks: DocBlock[]): void => {
    for (const block of blocks) {
      switch (block.type) {
        case "columns": {
          for (const column of block.columns ?? []) visit(column);
          continue;
        }
        case "table": {
          (block.rows ?? []).forEach((row, rowIndex) => {
            row.forEach((cell, colIndex) => {
              if (cell) regions.push({ blockId: block.id, kind: "table", row: rowIndex, col: colIndex, text: cell });
            });
          });
          break;
        }
        case "code": {
          if (block.text) regions.push({ blockId: block.id, kind: "code", text: block.text });
          break;
        }
        case "image": {
          if (block.alt) regions.push({ blockId: block.id, kind: "alt", field: "alt", text: block.alt });
          break;
        }
        case "file": {
          if (block.name) regions.push({ blockId: block.id, kind: "file", field: "name", text: block.name });
          break;
        }
        case "embed": {
          if (block.title) regions.push({ blockId: block.id, kind: "embed", field: "title", text: block.title });
          break;
        }
        case "bookmark": {
          if (block.title) regions.push({ blockId: block.id, kind: "bookmark", field: "title", text: block.title });
          if (block.description) regions.push({ blockId: block.id, kind: "bookmark", field: "description", text: block.description });
          break;
        }
        case "divider":
        case "table_of_contents":
          break;
        default: {
          const text = spanText(block.spans);
          if (text) regions.push({ blockId: block.id, kind: "inline", text });
          break;
        }
      }
      if (block.children?.length) visit(block.children);
    }
  };
  visit(content.blocks);
  return regions;
}

/** 在某段文本里找全部命中（不区分大小写；空查询返回空数组）。 */
export function findMatchesInText(text: string, query: string): Array<{ start: number; end: number }> {
  if (!text || !query) return [];
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase();
  const matches: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (matches.length < MAX_FIND_MATCHES) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    matches.push({ start: index, end: index + query.length });
    from = index + Math.max(1, query.length);
  }
  return matches;
}

/** 文档内全部命中（按文档顺序，最多 MAX_FIND_MATCHES 个）。 */
export function findMatches(content: DocContent, query: string): FindMatch[] {
  const needle = query.trim();
  if (!needle) return [];
  const matches: FindMatch[] = [];
  for (const region of collectFindRegions(content)) {
    for (const hit of findMatchesInText(region.text, needle)) {
      matches.push({
        blockId: region.blockId,
        kind: region.kind,
        ...(region.row !== undefined ? { row: region.row } : {}),
        ...(region.col !== undefined ? { col: region.col } : {}),
        ...(region.field ? { field: region.field } : {}),
        start: hit.start,
        end: hit.end,
        text: region.text.slice(hit.start, hit.end),
      });
      if (matches.length >= MAX_FIND_MATCHES) return matches;
    }
  }
  return matches;
}

/** 命中计数（编辑器查找条显示 `n / N`）。 */
export function countMatches(content: DocContent, query: string): number {
  return findMatches(content, query).length;
}

// -------------------------------------------------------------- span replace

interface StyleMarks {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
  color?: string;
  bg?: string;
  link?: string;
}

function marksOf(span: InlineSpan | undefined): StyleMarks {
  if (!span) return {};
  const marks: StyleMarks = {};
  if (span.bold) marks.bold = true;
  if (span.italic) marks.italic = true;
  if (span.underline) marks.underline = true;
  if (span.strike) marks.strike = true;
  if (span.code) marks.code = true;
  if (span.highlight) marks.highlight = true;
  if (span.color) marks.color = span.color;
  if (span.bg) marks.bg = span.bg;
  if (span.link) marks.link = span.link;
  return marks;
}

function sameMarks(a: StyleMarks, b: StyleMarks): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.highlight === b.highlight &&
    a.color === b.color &&
    a.bg === b.bg &&
    a.link === b.link
  );
}

function pushRun(runs: InlineSpan[], text: string, marks: StyleMarks): void {
  if (!text) return;
  const previous = runs[runs.length - 1];
  if (previous && sameMarks(marksOf(previous), marks)) {
    previous.text += text;
    return;
  }
  runs.push({ text, ...marks });
}

/**
 * 在 spans 内替换命中的文本（跨 span 安全：自动拼接/拆分 span 并保留两侧样式）。
 * `occurrence` 为 `"all"` 或第 N 个命中（0 基）；返回新 spans 与替换次数。
 */
export function replaceInSpans(
  spans: InlineSpan[],
  query: string,
  replacement: string,
  occurrence: number | "all" = "all",
): { spans: InlineSpan[]; replaced: number } {
  const text = spanText(spans);
  const hits = findMatchesInText(text, query);
  const targets = occurrence === "all" ? hits : hits[occurrence] ? [hits[occurrence]] : [];
  if (!text || !targets.length) return { spans: spans.map((span) => ({ ...span })), replaced: 0 };
  // 字符 → 原 span 索引，用于替换后保留样式。
  const owners: number[] = [];
  spans.forEach((span, index) => {
    for (let cursor = 0; cursor < span.text.length; cursor += 1) owners.push(index);
  });
  // 构造「片段」：未命中字符 + 命中替换文本。
  const pieces: Array<{ text: string; spanIndex: number | undefined }> = [];
  let cursor = 0;
  for (const hit of targets) {
    while (cursor < hit.start) {
      pieces.push({ text: text[cursor], spanIndex: owners[cursor] });
      cursor += 1;
    }
    pieces.push({ text: replacement, spanIndex: hit.start > 0 ? owners[hit.start - 1] : owners[hit.start] ?? owners[0] });
    cursor = hit.end;
  }
  while (cursor < text.length) {
    pieces.push({ text: text[cursor], spanIndex: owners[cursor] });
    cursor += 1;
  }
  // 合并相邻同 span 的片段。
  const merged: typeof pieces = [];
  for (const piece of pieces) {
    const previous = merged[merged.length - 1];
    if (previous && previous.spanIndex === piece.spanIndex) previous.text += piece.text;
    else merged.push({ ...piece });
  }
  const nextSpans: InlineSpan[] = [];
  for (const piece of merged) {
    const source = piece.spanIndex === undefined ? undefined : spans[piece.spanIndex];
    pushRun(nextSpans, piece.text, marksOf(source));
  }
  return { spans: nextSpans, replaced: targets.length };
}

// --------------------------------------------------------------- doc replace

function replaceInPlain(
  value: string,
  query: string,
  replacement: string,
  occurrence: number | "all",
): { value: string; replaced: number } {
  const hits = findMatchesInText(value, query);
  const targets = occurrence === "all" ? hits : hits[occurrence] ? [hits[occurrence]] : [];
  if (!targets.length) return { value, replaced: 0 };
  let result = "";
  let cursor = 0;
  for (const hit of targets) {
    result += value.slice(cursor, hit.start) + replacement;
    cursor = hit.end;
  }
  return { value: result + value.slice(cursor), replaced: targets.length };
}

/**
 * 在内容树上执行替换：`all=true` 替换所有命中；否则只替换 `match` 指定的那一个
 * （`match` 必须来自 `findMatches` 的当前结果）。**原地修改**传入的 draft 并返回次数，
 * 调用方（编辑器）负责克隆/自动保存。
 */
export function replaceMatches(
  draft: DocContent,
  query: string,
  replacement: string,
  options: { all?: boolean; match?: FindMatch } = {},
): number {
  const needle = query.trim();
  if (!needle) return 0;
  const all = options.all !== false;
  const target = options.match;
  if (!all && !target) return 0;
  let replaced = 0;
  const visit = (blocks: DocBlock[]): void => {
    for (const block of blocks) {
      if (all || (target && block.id === target.blockId)) {
        switch (block.type) {
          case "code": {
            if (typeof block.text === "string" && (!target || target.kind === "code")) {
              const result = replaceInPlain(block.text, needle, replacement, all ? "all" : occurrenceInRegion(block.text, needle, target!));
              block.text = result.value;
              replaced += result.replaced;
            }
            break;
          }
          case "table": {
            if (target && target.kind === "table" && target.row !== undefined && target.col !== undefined && block.id === target.blockId) {
              const cell = block.rows?.[target.row]?.[target.col];
              if (typeof cell === "string") {
                const result = replaceInPlain(cell, needle, replacement, occurrenceInRegion(cell, needle, target));
                if (block.rows) block.rows[target.row][target.col] = result.value;
                replaced += result.replaced;
              }
            } else if (all) {
              block.rows = (block.rows ?? []).map((row) =>
                row.map((cell) => {
                  const result = replaceInPlain(cell ?? "", needle, replacement, "all");
                  replaced += result.replaced;
                  return result.value;
                }),
              );
            }
            break;
          }
          case "image":
          case "file": {
            const field = block.type === "image" ? "alt" : "name";
            if (typeof block[field] === "string" && (!target || target.kind === (block.type === "image" ? "alt" : "file"))) {
              const current = block[field] ?? "";
              const result = replaceInPlain(current, needle, replacement, all ? "all" : occurrenceInRegion(current, needle, target!));
              block[field] = result.value;
              replaced += result.replaced;
            }
            break;
          }
          case "embed":
          case "bookmark": {
            for (const field of block.type === "embed" ? (["title"] as const) : (["title", "description"] as const)) {
              if (typeof block[field] !== "string" || !block[field]) continue;
              if (target && target.kind !== block.type) continue;
              if (target && target.field && target.field !== field) continue;
              const current = block[field] ?? "";
              const result = replaceInPlain(current, needle, replacement, all ? "all" : occurrenceInRegion(current, needle, target!));
              block[field] = result.value;
              replaced += result.replaced;
            }
            break;
          }
          default: {
            if (!block.spans?.length) break;
            if (!all && target && target.kind !== "inline") break;
            const result = replaceInSpans(
              block.spans,
              needle,
              replacement,
              all ? "all" : occurrenceInRegion(spanText(block.spans), needle, target!),
            );
            if (result.replaced) block.spans = result.spans;
            replaced += result.replaced;
            break;
          }
        }
      }
      // 表格/代码等块也可能有 children（折叠块），继续递归。
      if (block.children?.length) visit(block.children);
      if (block.columns?.length) {
        for (const column of block.columns) visit(column);
      }
    }
  };
  visit(draft.blocks);
  return replaced;
}

/** 目标命中在某段文本中的序号（第几个匹配），用于单次替换。 */
function occurrenceInRegion(text: string, query: string, match: FindMatch): number {
  const hits = findMatchesInText(text, query);
  const index = hits.findIndex((hit) => hit.start === match.start && hit.end === match.end);
  return index < 0 ? 0 : index;
}
