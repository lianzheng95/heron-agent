/**
 * 版本对比（Batch 3）：把两个 `DocContent` 快照换算成结构化、可直接渲染的差异。
 *
 * 设计：
 *   - 先把块树**拍平**成「阅读顺序」的条目（含 toggle 子块与分栏栏内块），
 *     这样嵌套结构里的新增 / 删除 / 修改也能被逐块报告；
 *   - 以块 id 做最长公共子序列（LCS）配对：同一版本链里未改动的块 id 不变，
 *     因此新增块 = 只出现在新快照里的 id，删除块 = 旧 id，配对块按浅比较
 *     （忽略 id 与子块）判断 same / modified；
 *   - modified 块给出**行内文本差异**：先把两段纯文本切成「拉丁词 / CJK 单字 /
 *     空白 / 标点」token，裁掉公共前缀与后缀后再对中间部分做 LCS，输出
 *     `same / added / removed` 片段（体积过大时降级为整段替换，绝不卡死请求）。
 *
 * 本模块是纯函数、不访问数据库；HTTP / Agent 工具 / 前端只消费它的返回值。
 */
import type { DocBlock, DocContent } from "./model.js";

/** 对比的一侧：当前正文或某个历史版本。 */
export interface DiffSide {
  kind: "current" | "version";
  /** 版本 id；当前正文用文档 id。 */
  id: string;
  title?: string;
  label?: string;
  createdAt?: string;
  updatedAt?: string;
  revision?: number;
}

export type BlockDiffKind = "added" | "removed" | "modified" | "same";
export type TextDiffKind = "same" | "added" | "removed";

export interface TextDiffPart {
  kind: TextDiffKind;
  text: string;
}

export interface BlockDiff {
  kind: BlockDiffKind;
  blockId: string;
  type: string;
  /** 块在文档中的位置路径（如 `0`、`3.columns[1].0`），用于展示 / 定位。 */
  path: string;
  /** 块所在嵌套层级（顶层为 0）。 */
  depth: number;
  before?: DocBlock;
  after?: DocBlock;
  /** modified 块的行内文本差异（只包含 same/added/removed 片段）。 */
  textDiff?: TextDiffPart[];
  /** modified 块发生变化的字段名（text/rows/header/merges/spans/位置…）。 */
  fields?: string[];
}

export interface DocDiffSummary {
  added: number;
  removed: number;
  modified: number;
}

export interface DocDiff {
  from: DiffSide;
  to: DiffSide;
  blocks: BlockDiff[];
  summary: DocDiffSummary;
}

/** 把块渲染成用于文本差异的纯文本（容器块自身返回空串，子块单独对比）。 */
export function diffTextOf(block: DocBlock): string {
  switch (block.type) {
    case "code":
      return block.text ?? "";
    case "equation":
      return block.latex ?? "";
    case "image":
      return [block.alt ?? "", block.caption ?? ""].filter(Boolean).join(" ");
    case "file":
      return block.name ?? "";
    case "embed":
      return block.title || block.url || "";
    case "bookmark":
      return [block.title ?? "", block.description ?? ""].filter(Boolean).join(" ") || (block.url ?? "");
    case "table":
      return (block.rows ?? []).map((row) => row.join(" | ")).join("\n");
    case "columns":
    case "table_of_contents":
    case "subpage_list":
    case "divider":
      return "";
    default:
      return (block.spans ?? [])
        .map((span) => {
          if (span.equation) return `$${span.equation}$`;
          if (span.mention) return span.mention.kind === "doc" ? `@${span.mention.title}` : `@${span.mention.name}`;
          return span.text;
        })
        .join("");
  }
}

const DIFF_TOKEN_RE =
  /[A-Za-z0-9]+(?:['’_-][A-Za-z0-9]+)*|\s+|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[\s\S]/gu;

/** 文本 → 差异 token：拉丁词整体、CJK 逐字、空白连段、其余逐字符。 */
export function tokenizeDiffText(text: string): string[] {
  return text.match(DIFF_TOKEN_RE) ?? [];
}

function pushPart(parts: TextDiffPart[], kind: TextDiffKind, text: string): void {
  if (!text) return;
  const last = parts[parts.length - 1];
  if (last && last.kind === kind) last.text += text;
  else parts.push({ kind, text });
}

/** 两组 token 的 LCS（内存超限时退化为「先删后加」）。 */
function lcsTokenPairs(a: readonly string[], b: readonly string[]): Array<[number, number]> | undefined {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return [];
  if (n * m > 250_000) return undefined;
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = i * width;
    const next = row + width;
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[row + j] =
        a[i] === b[j] ? dp[next + j + 1] + 1 : Math.max(dp[next + j], dp[row + j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * 行内文本差异：公共前缀/后缀裁剪 + token 级 LCS；相同文本返回 `undefined`。
 * 纯函数，永不抛错；超长文本自动降级为整段「删除 + 新增」。
 */
export function computeTextDiff(before: string, after: string): TextDiffPart[] | undefined {
  if (before === after) return undefined;
  const a = tokenizeDiffText(before);
  const b = tokenizeDiffText(after);
  if (!a.length || !b.length) {
    return [
      ...(before ? [{ kind: "removed" as const, text: before }] : []),
      ...(after ? [{ kind: "added" as const, text: after }] : []),
    ];
  }
  if (a.length > 4_000 || b.length > 4_000) {
    return [
      { kind: "removed", text: before },
      { kind: "added", text: after },
    ];
  }
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const parts: TextDiffPart[] = [];
  if (start > 0) pushPart(parts, "same", a.slice(0, start).join(""));
  const pairs = lcsTokenPairs(midA, midB);
  if (!pairs) {
    if (midA.length) pushPart(parts, "removed", midA.join(""));
    if (midB.length) pushPart(parts, "added", midB.join(""));
  } else {
    let cursorA = 0;
    let cursorB = 0;
    for (const [pairA, pairB] of pairs) {
      if (pairA > cursorA) pushPart(parts, "removed", midA.slice(cursorA, pairA).join(""));
      if (pairB > cursorB) pushPart(parts, "added", midB.slice(cursorB, pairB).join(""));
      pushPart(parts, "same", midA[pairA]);
      cursorA = pairA + 1;
      cursorB = pairB + 1;
    }
    if (cursorA < midA.length) pushPart(parts, "removed", midA.slice(cursorA).join(""));
    if (cursorB < midB.length) pushPart(parts, "added", midB.slice(cursorB).join(""));
  }
  if (endA < a.length) pushPart(parts, "same", a.slice(endA).join(""));
  return parts.length ? parts : undefined;
}

// ------------------------------------------------------------------ flatten

interface FlatEntry {
  block: DocBlock;
  path: string;
  depth: number;
  parentId?: string;
}

/** 按阅读顺序拍平块树：容器块自身在前，toggle 子块 / 分栏栏内块随后。 */
export function flattenContent(content: DocContent | null | undefined): FlatEntry[] {
  const entries: FlatEntry[] = [];
  const visit = (blocks: DocBlock[], prefix: string, depth: number, parentId: string | undefined): void => {
    blocks.forEach((block, index) => {
      const path = prefix ? `${prefix}.${index}` : String(index);
      entries.push({ block, path, depth, ...(parentId ? { parentId } : {}) });
      if (block.children?.length) visit(block.children, `${path}.children`, depth + 1, block.id);
      block.columns?.forEach((column, columnIndex) => {
        visit(column, `${path}.columns[${columnIndex}]`, depth + 1, block.id);
      });
    });
  };
  visit(content?.blocks ?? [], "", 0, undefined);
  return entries;
}

/** 容器类块只比较自身属性，子块差异由拍平后的条目单独报告。 */
function shallowBlock(block: DocBlock): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(block)) {
    if (key === "id" || key === "children" || key === "columns") continue;
    copy[key] = value;
  }
  return copy;
}

function stable(value: unknown): string {
  return JSON.stringify(value);
}

function changedFields(before: DocBlock, after: DocBlock): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const fields: string[] = [];
  for (const key of keys) {
    if (key === "id" || key === "children" || key === "columns") continue;
    const left = (before as unknown as Record<string, unknown>)[key];
    const right = (after as unknown as Record<string, unknown>)[key];
    if (stable(left) !== stable(right)) fields.push(key);
  }
  return fields;
}

function cloneBlock(block: DocBlock): DocBlock {
  return JSON.parse(JSON.stringify(block)) as DocBlock;
}

/** 相同 id 的两块是否完全一致（忽略 id 与子块/栏内容）。 */
function sameShallow(before: DocBlock, after: DocBlock): boolean {
  return stable(shallowBlock(before)) === stable(shallowBlock(after));
}

function addedEntry(entry: FlatEntry): BlockDiff {
  return {
    kind: "added",
    blockId: entry.block.id,
    type: entry.block.type,
    path: entry.path,
    depth: entry.depth,
    after: cloneBlock(entry.block),
    fields: ["新增"],
  };
}

function removedEntry(entry: FlatEntry): BlockDiff {
  return {
    kind: "removed",
    blockId: entry.block.id,
    type: entry.block.type,
    path: entry.path,
    depth: entry.depth,
    before: cloneBlock(entry.block),
    fields: ["删除"],
  };
}

function pairedEntry(before: FlatEntry, after: FlatEntry): BlockDiff {
  const fields = changedFields(before.block, after.block);
  const moved = before.path !== after.path || before.parentId !== after.parentId;
  if (moved) fields.push("位置");
  if (!fields.length && sameShallow(before.block, after.block)) {
    return {
      kind: "same",
      blockId: after.block.id,
      type: after.block.type,
      path: after.path,
      depth: after.depth,
      before: cloneBlock(before.block),
      after: cloneBlock(after.block),
    };
  }
  const textBefore = diffTextOf(before.block);
  const textAfter = diffTextOf(after.block);
  const textDiff = textBefore === textAfter ? undefined : computeTextDiff(textBefore, textAfter);
  return {
    kind: "modified",
    blockId: after.block.id,
    type: after.block.type,
    path: after.path,
    depth: after.depth,
    before: cloneBlock(before.block),
    after: cloneBlock(after.block),
    ...(textDiff ? { textDiff } : {}),
    fields,
  };
}

// -------------------------------------------------------------- LCS pairing

/** 两组 id 的 LCS 下标对（O(n×m)；超过阈值退化为按 id 顺序的贪心配对）。 */
function lcsIdPairs(fromIds: readonly string[], toIds: readonly string[]): Array<[number, number]> {
  const n = fromIds.length;
  const m = toIds.length;
  if (!n || !m) return [];
  if (n * m > 2_000_000) {
    const toIndex = new Map<string, number>();
    toIds.forEach((id, index) => {
      if (!toIndex.has(id)) toIndex.set(id, index);
    });
    const pairs: Array<[number, number]> = [];
    let cursor = -1;
    fromIds.forEach((id, index) => {
      const target = toIndex.get(id);
      if (target !== undefined && target > cursor) {
        pairs.push([index, target]);
        cursor = target;
      }
    });
    return pairs;
  }
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = i * width;
    const next = row + width;
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[row + j] = fromIds[i] === toIds[j] ? dp[next + j + 1] + 1 : Math.max(dp[next + j], dp[row + j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (fromIds[i] === toIds[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * 计算两个文档快照的块级差异。返回顺序按「新快照阅读顺序」，被删除的块插入在
 * 它原先所处位置之后的下一个相同块之前，便于前端左右两栏对齐展示。
 */
export function diffDocContents(
  from: DocContent | null | undefined,
  to: DocContent | null | undefined,
): { blocks: BlockDiff[]; summary: DocDiffSummary } {
  const fromEntries = flattenContent(from);
  const toEntries = flattenContent(to);
  const pairs = lcsIdPairs(
    fromEntries.map((entry) => entry.block.id),
    toEntries.map((entry) => entry.block.id),
  );
  const pairByTo = new Map<number, number>();
  for (const [fromIndex, toIndex] of pairs) pairByTo.set(toIndex, fromIndex);

  const blocks: BlockDiff[] = [];
  const summary: DocDiffSummary = { added: 0, removed: 0, modified: 0 };
  let fromCursor = 0;
  for (let toIndex = 0; toIndex < toEntries.length; toIndex += 1) {
    const fromIndex = pairByTo.get(toIndex);
    if (fromIndex !== undefined) {
      while (fromCursor < fromIndex) {
        blocks.push(removedEntry(fromEntries[fromCursor]));
        summary.removed += 1;
        fromCursor += 1;
      }
      fromCursor = fromIndex + 1;
      const diff = pairedEntry(fromEntries[fromIndex], toEntries[toIndex]);
      if (diff.kind === "modified") summary.modified += 1;
      blocks.push(diff);
    } else {
      blocks.push(addedEntry(toEntries[toIndex]));
      summary.added += 1;
    }
  }
  while (fromCursor < fromEntries.length) {
    blocks.push(removedEntry(fromEntries[fromCursor]));
    summary.removed += 1;
    fromCursor += 1;
  }
  return { blocks, summary };
}

/** 统计差异块数量（供工具 / UI 展示）。 */
export function countDiffBlocks(blocks: readonly BlockDiff[]): DocDiffSummary & { same: number } {
  const summary = { added: 0, removed: 0, modified: 0, same: 0 };
  for (const block of blocks) summary[block.kind] += 1;
  return summary;
}
