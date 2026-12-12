/**
 * 块多选与批量操作（Batch 9）纯逻辑。
 *
 * 编辑器在「非输入态」下把 Shift+点击 / Ctrl（⌘）+点击 / Ctrl（⌘）+A 的选择结果
 * 交给这里：所有函数都是纯函数（不改动入参），返回新的块树 / 块副本，
 * 编辑器据此做**一次**本地模型变更，随既有的 800ms 自动保存（单次内容 PATCH +
 * expectedRevision）写回，因此批量操作天然与撤销快照、评论锚点、乐观并发兼容。
 *
 * 语义约定：
 *   - 选择顺序以文档阅读顺序（flattenBlocks：先块自身，再 toggle 子块，再分栏栏内块）为准；
 *   - 批量操作只作用于「最外层被选中的块」：父块被选中时它内部的子块不会再被
 *     复制/删除/缩进一次，避免嵌套块被处理两次；
 *   - 复制（copy）生成全新块 id 的深拷贝；剪切（cut）保留原 id，粘贴回同一文档
 *     即等价于「原地移动」，评论 / 提及等按块 id 记录的数据不会断链；
 *   - 缩进只作用于段落 / 列表 / 待办 / 引用 / 高亮块，范围 0–8（与服务端一致）；
 *   - 批量转换只转换有文字的块（正文 / 标题 / 列表 / 待办 / 引用 / 高亮块 / 代码 /
 *     公式），图片 / 表格 / 分栏等结构块保持不变，避免丢内容。
 */
import {
  cloneBlockDeep,
  convertBlock,
  findBlockLocation,
  flattenBlocks,
  newId,
} from "./model";
import type { BlockType, DocBlock } from "./types";

/** 批量缩进上限（与服务端 model.ts 的 indent 0–8 一致）。 */
export const MAX_BATCH_INDENT = 8;

/** 批量操作面板提供的转换目标（与飞书「转为正文 / 无序列表 / 待办 / 高亮块」一致）。 */
export const BATCH_CONVERT_TYPES: readonly BlockType[] = [
  "paragraph",
  "bulleted_list",
  "todo",
  "callout",
];

/** 会显示批量操作结果的块类型；缩进同理。 */
const INDENTABLE_TYPES = new Set<BlockType>([
  "paragraph",
  "bulleted_list",
  "numbered_list",
  "todo",
  "quote",
  "callout",
]);

/** 批量转换允许的源块类型：只转换「有文字内容」的块，结构块保持原样。 */
const CONVERTIBLE_TYPES = new Set<BlockType>([
  "paragraph",
  "heading",
  "bulleted_list",
  "numbered_list",
  "todo",
  "quote",
  "callout",
  "code",
  "equation",
]);

/** 目标类型是否属于批量操作支持的四类转换。 */
export function isBatchConvertType(type: BlockType): boolean {
  return BATCH_CONVERT_TYPES.includes(type);
}

/** 块是否可参与批量缩进（段落 / 列表 / 待办 / 引用 / 高亮块）。 */
export function isBatchIndentable(block: Pick<DocBlock, "type">): boolean {
  return INDENTABLE_TYPES.has(block.type);
}

/** 块是否可参与批量转换（有文字的块）。 */
export function isBatchConvertible(block: Pick<DocBlock, "type">): boolean {
  return CONVERTIBLE_TYPES.has(block.type);
}

/**
 * 连续区间选择：按文档阅读顺序返回 anchor 与 focus 之间的全部块 id（含两端）。
 * 两个 id 任一不存在时容错为已存在的那个；相等时返回单块；顺序与点击方向无关。
 */
export function rangeBlocks(blocks: DocBlock[], anchorId: string, focusId: string): string[] {
  const flatIds = flattenBlocks(blocks).map((block) => block.id);
  const anchor = flatIds.indexOf(anchorId);
  const focus = flatIds.indexOf(focusId);
  if (focus < 0) return anchor >= 0 ? [anchorId] : [];
  if (anchor < 0) return [focusId];
  const start = Math.min(anchor, focus);
  const end = Math.max(anchor, focus);
  return flatIds.slice(start, end + 1);
}

/**
 * 把任意 id 集合规范成「存在、去重、按文档顺序、去掉被选中父块覆盖的子块」的列表。
 * 批量操作的入口都先经过它，因此调用方不需要自己排序 / 去重 / 去嵌套。
 */
export function selectedBlockIds(blocks: DocBlock[], ids: readonly string[]): string[] {
  if (!ids.length) return [];
  const wanted = new Set(ids);
  const result: string[] = [];
  const walk = (list: DocBlock[], ancestorSelected: boolean): void => {
    for (const block of list) {
      const selfSelected = wanted.has(block.id);
      if (selfSelected && !ancestorSelected) result.push(block.id);
      const covered = ancestorSelected || selfSelected;
      if (block.children?.length) walk(block.children, covered);
      if (block.columns?.length) {
        for (const column of block.columns) walk(column, covered);
      }
    }
  };
  walk(blocks, false);
  return result;
}

/** 被选中的最外层块对象（文档顺序；与 selectedBlockIds 一一对应）。 */
export function selectedTopBlocks(blocks: DocBlock[], ids: readonly string[]): DocBlock[] {
  return selectedBlockIds(blocks, ids)
    .map((id) => findBlockLocation(blocks, id)?.block)
    .filter((block): block is DocBlock => Boolean(block));
}

/** 深拷贝一棵块树并保留全部 id（剪切 / 粘贴与缩进等就地变更用）。 */
function cloneTreeKeepIds(blocks: DocBlock[]): DocBlock[] {
  return blocks.map((block) => {
    const copy: DocBlock = { ...block };
    if (block.spans) copy.spans = block.spans.map((span) => ({ ...span }));
    if (block.rows) copy.rows = block.rows.map((row) => [...row]);
    if (block.colWidths) copy.colWidths = [...block.colWidths];
    if (block.widthRatios) copy.widthRatios = [...block.widthRatios];
    if (block.cellStyles) {
      copy.cellStyles = Object.fromEntries(
        Object.entries(block.cellStyles).map(([key, style]) => [key, { ...style }]),
      );
    }
    if (block.merges) copy.merges = [...block.merges];
    if (block.crop) copy.crop = { ...block.crop };
    if (block.children) copy.children = cloneTreeKeepIds(block.children);
    if (block.columns) copy.columns = block.columns.map((column) => cloneTreeKeepIds(column));
    return copy;
  });
}

/** 给一棵块树里的重复 / 冲突 id 重新生成新 id（就地修改，返回改后的树）。 */
function ensureUniqueIds(blocks: DocBlock[], used: Set<string>): DocBlock[] {
  for (const block of blocks) {
    if (!block.id || used.has(block.id)) block.id = newId();
    used.add(block.id);
    if (block.children?.length) ensureUniqueIds(block.children, used);
    if (block.columns?.length) {
      for (const column of block.columns) ensureUniqueIds(column, used);
    }
  }
  return blocks;
}

/**
 * 复制选中的块：只取最外层被选块，返回**深拷贝且全部生成新 id**的副本数组。
 * 原始块树不会被修改；副本可直接交给 pasteBlocks 插入。
 */
export function copyBlocks(blocks: DocBlock[], ids: readonly string[]): DocBlock[] {
  return selectedTopBlocks(blocks, ids).map((block) => cloneBlockDeep(block));
}

/**
 * 剪切选中的块：返回移除后的新块树与「保留原 id 的深拷贝」。
 * 保留原 id 是为了粘贴回同一文档时等价于原地移动，评论锚点等按块 id 的数据不断链。
 */
export function cutBlocks(
  blocks: DocBlock[],
  ids: readonly string[],
): { next: DocBlock[]; removed: DocBlock[] } {
  const topIds = selectedBlockIds(blocks, ids);
  const removed = selectedTopBlocks(blocks, topIds).map((block) => cloneTreeKeepIds([block])[0]);
  const next = cloneTreeKeepIds(blocks);
  for (const id of topIds) {
    // 父块先被删除时子块已不存在：removeBlockFromTree 对缺失 id 返回 false，跳过即可。
    const location = findBlockLocation(next, id);
    if (location) location.siblings.splice(location.index, 1);
  }
  return { next, removed };
}

/**
 * 把剪贴板块粘贴到 `afterId` 之后（`afterId` 缺失 / 不存在时追加到文档末尾）。
 * 插入前深拷贝，并对与当前文档冲突的 id 重新编号（剪切 → 撤销 → 再粘贴的极端场景），
 * 因此返回的 insertedIds 总是当前块树里唯一的新位置 id。
 */
export function pasteBlocks(
  blocks: DocBlock[],
  inserts: readonly DocBlock[],
  afterId?: string | null,
): { blocks: DocBlock[]; insertedIds: string[] } {
  const next = cloneTreeKeepIds(blocks);
  if (!inserts.length) return { blocks: next, insertedIds: [] };
  const used = new Set(flattenBlocks(next).map((block) => block.id));
  const prepared = inserts.map((block) => ensureUniqueIds(cloneTreeKeepIds([block]), used)[0]);
  const location = afterId ? findBlockLocation(next, afterId) : undefined;
  if (location) location.siblings.splice(location.index + 1, 0, ...prepared);
  else next.push(...prepared);
  return { blocks: next, insertedIds: prepared.map((block) => block.id) };
}

/**
 * 批量缩进：对最外层选中块增加 / 减少一级（delta 正负决定方向，单次最多一级），
 * 结果收敛到 0–8；非段落 / 列表类块保持原样。返回新的块树。
 */
export function indentBlocks(blocks: DocBlock[], ids: readonly string[], delta: number): DocBlock[] {
  const next = cloneTreeKeepIds(blocks);
  if (!delta) return next;
  const step = delta > 0 ? 1 : -1;
  for (const id of selectedBlockIds(next, ids)) {
    const location = findBlockLocation(next, id);
    if (!location || !INDENTABLE_TYPES.has(location.block.type)) continue;
    const base = location.block.indent ?? 0;
    const indent = Math.max(0, Math.min(MAX_BATCH_INDENT, base + step));
    if (indent > 0) location.block.indent = indent;
    else delete location.block.indent;
  }
  return next;
}

/**
 * 批量转换：把最外层选中的「有文字块」转换成目标类型（保留块 id / 文本 / 缩进，
 * 高亮块补默认 emoji 与颜色）；图片 / 表格 / 分栏等结构块保持原样。返回新的块树。
 */
export function convertBlocks(
  blocks: DocBlock[],
  ids: readonly string[],
  type: BlockType,
): DocBlock[] {
  const next = cloneTreeKeepIds(blocks);
  for (const id of selectedBlockIds(next, ids)) {
    const location = findBlockLocation(next, id);
    if (!location || !CONVERTIBLE_TYPES.has(location.block.type) || location.block.type === type) {
      continue;
    }
    const converted = convertBlock(location.block, type);
    converted.id = location.block.id;
    location.siblings[location.index] = converted;
  }
  return next;
}
