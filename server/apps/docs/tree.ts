/**
 * 页面树（子页面 / Wiki 目录，Batch 3）纯函数。
 *
 * 文档的父子关系保存在 `DocContent.parentId`（content JSON 里），因此不需要改动
 * Foundation 的建表 SQL，旧文档天然兼容（无 parentId = 根页面）。本模块只做
 * 「数据 → 树」的纯计算：环、孤儿、超深、自引用等脏数据都会在构建时被提升为根，
 * 保证 `GET /docs/tree` 永远不会因为一条坏数据而少展示文档或死循环。
 *
 * 与 `service.ts` 的分工：本文件不访问数据库，父页面「是否存在 / 是否回收站 /
 * 是否成环 / 深度是否超限」的写入校验在 service 层（需要查询其他文档）。
 */
import { MAX_PAGE_DEPTH } from "./model.js";

/** 树构建所需的最小字段（完整 `DocsItem` 结构上也满足）。 */
export interface PageTreeItem {
  id: string;
  parentId?: string;
}

/** Batch 9：可排序页面（`treeOrder` 缺省表示旧页面，按调用方顺序 = 更新时间倒序）。 */
export interface SortablePageItem extends PageTreeItem {
  treeOrder?: number;
  updatedAt?: string;
}

/**
 * 同父级页面排序（Batch 9）：
 *   1. 有 `treeOrder` 的页面按升序排在前面，都没有时保持调用方顺序（updated_at DESC）；
 *   2. 无 `treeOrder` 的旧页面视为在「有排序号页面」之前，保持更新时间顺序——
 *      这样给旧父页面追加新子页面（max+1）时新页面自然落在最后，旧文档无需迁移。
 * `Array.prototype.sort` 在 Node / 现代浏览器是稳定排序，因此同键顺序不变。
 */
export function compareTreeSiblings(a: SortablePageItem, b: SortablePageItem): number {
  const left = typeof a.treeOrder === "number" && Number.isFinite(a.treeOrder) ? a.treeOrder : undefined;
  const right = typeof b.treeOrder === "number" && Number.isFinite(b.treeOrder) ? b.treeOrder : undefined;
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return -1;
  if (right === undefined) return 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** 返回按同父级规则排好序的新数组（不改动入参）。 */
export function sortTreeSiblings<T extends SortablePageItem>(items: readonly T[]): T[] {
  return [...items].sort(compareTreeSiblings);
}

/** 页面树构建结果（`children` 已按 treeOrder 排序）。 */
export type PageTreeResult<T extends SortablePageItem> = PageTreeNode<T>[];

/** 页面树节点：在原始列表项上扩展 `depth`（根为 1）与 `children`。 */
export type PageTreeNode<T extends PageTreeItem> = T & {
  depth: number;
  children: PageTreeNode<T>[];
};

/** 从列表数据建立 id → 父页面 的映射；自引用 / 非法值视为根。 */
export function parentMapOf<T extends PageTreeItem>(items: readonly T[]): Map<string, string | undefined> {
  const ids = new Set(items.map((item) => item.id));
  const parents = new Map<string, string | undefined>();
  for (const item of items) {
    const raw = typeof item.parentId === "string" ? item.parentId.trim() : "";
    parents.set(item.id, raw && raw !== item.id && ids.has(raw) ? raw : undefined);
  }
  // 断开循环：a → b → a 时把「最先被遍历到重复节点」的那一项提升为根。
  for (const item of items) {
    const seen = new Set<string>();
    let cursor: string | undefined = item.id;
    let guard = 0;
    while (cursor && guard <= items.length) {
      if (seen.has(cursor)) {
        parents.set(item.id, undefined);
        break;
      }
      seen.add(cursor);
      cursor = parents.get(cursor);
      guard += 1;
    }
  }
  // 深度收敛：超过 MAX_PAGE_DEPTH 的子树把「第 2 层祖先」提升为根，保留相对结构。
  for (let round = 0; round < MAX_PAGE_DEPTH * 2; round += 1) {
    let changed = false;
    for (const item of items) {
      const chain: string[] = [];
      let cursor: string | undefined = item.id;
      while (cursor) {
        chain.push(cursor);
        cursor = parents.get(cursor);
        if (chain.length > MAX_PAGE_DEPTH + 1) break;
      }
      if (chain.length > MAX_PAGE_DEPTH) {
        const toPromote = chain[chain.length - MAX_PAGE_DEPTH];
        if (toPromote && parents.get(toPromote)) {
          parents.set(toPromote, undefined);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return parents;
}

/** 按父页面分组（根页面键为 undefined）；保持传入顺序（通常是 updated_at DESC）。 */
export function childrenByParent<T extends PageTreeItem>(
  items: readonly T[],
): Map<string | undefined, T[]> {
  const parents = parentMapOf(items);
  const groups = new Map<string | undefined, T[]>();
  for (const item of items) {
    const key = parents.get(item.id);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return groups;
}

/**
 * 构建页面树：根页面（parentId 为空 / 指向不存在文档 / 形成环 / 超深）按传入顺序
 * 平铺在顶层，子页面递归挂到父节点下；同一父级内按 treeOrder 升序（Batch 9）。
 */
export function buildDocTree<T extends SortablePageItem>(items: readonly T[]): PageTreeNode<T>[] {
  const parents = parentMapOf(items);
  const groups = new Map<string | undefined, T[]>();
  for (const item of items) {
    const key = parents.get(item.id);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  for (const list of groups.values()) list.sort(compareTreeSiblings);
  const visited = new Set<string>();
  const attach = (item: T, depth: number): PageTreeNode<T> => {
    visited.add(item.id);
    const node = { ...item, depth, children: [] } as PageTreeNode<T>;
    for (const child of groups.get(item.id) ?? []) {
      if (visited.has(child.id)) continue;
      node.children.push(attach(child, depth + 1));
    }
    return node;
  };
  const roots: PageTreeNode<T>[] = [];
  for (const item of groups.get(undefined) ?? []) {
    if (visited.has(item.id)) continue;
    roots.push(attach(item, 1));
  }
  // 防御：理论上不会还有未访问项（父子关系已被收敛成森林），兜底平铺。
  for (const item of items) {
    if (!visited.has(item.id)) roots.push(attach(item, 1));
  }
  return roots;
}

/** 一个页面的父链（从根到直接父页面，不含自身）；环/缺失时提前停止。 */
export function ancestorChainOf<T extends PageTreeItem>(items: readonly T[], id: string): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const parents = parentMapOf(items);
  const chain: T[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(id) ? parents.get(id) : undefined;
  while (cursor) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    chain.unshift(parent);
    cursor = parents.get(cursor);
  }
  return chain;
}

/** 页面自身所在的层级（根页面为 1）。 */
export function pageDepthOf<T extends PageTreeItem>(items: readonly T[], id: string): number {
  return ancestorChainOf(items, id).length + 1;
}

/** 一个页面子树的最大相对深度（只有自己时为 1）。 */
export function subtreeHeightOf<T extends PageTreeItem>(items: readonly T[], id: string): number {
  const groups = childrenByParent(items);
  const visit = (cursorId: string, depth: number, seen: Set<string>): number => {
    if (seen.has(cursorId)) return depth;
    seen.add(cursorId);
    let best = depth;
    for (const child of groups.get(cursorId) ?? []) {
      best = Math.max(best, visit(child.id, depth + 1, seen));
    }
    return best;
  };
  return visit(id, 1, new Set<string>());
}

// ------------------------------------------------------ 页面移动校验（Batch 9）

/** 严格页面移动的失败原因（服务层映射成中文 400 错误）。 */
export type PageMoveViolation = "self_parent" | "parent_missing" | "cycle" | "depth";

export type PageMoveCheck =
  | { ok: true; depth: number }
  | { ok: false; code: PageMoveViolation; error: string };

/**
 * 严格校验一次页面移动（拖拽 / `PATCH /docs/:id/tree`）：
 *   - parentId 缺省 = 移到根页面；
 *   - 不能移动到自身内部、目标父页面必须存在于 items、不能移动到自己的子树（防环）；
 *   - 移动后自身层级与整棵子树都不得超过 maxDepth（默认 5）。
 *
 * 与 `resolveParentForDoc`（宽松、非法按根页面处理）分工：拖拽接口需要明确的中文
 * 错误并拒绝写入，因此用这里的严格版本。
 */
export function checkPageMove<T extends SortablePageItem>(
  items: readonly T[],
  id: string,
  parentId: string | undefined,
  maxDepth: number = MAX_PAGE_DEPTH,
): PageMoveCheck {
  const byId = new Map(items.map((item) => [item.id, item]));
  if (!byId.has(id)) {
    return { ok: false, code: "parent_missing", error: "要移动的页面不存在" };
  }
  if (parentId === undefined) {
    const height = subtreeHeightOf(items, id);
    if (height > maxDepth) {
      return { ok: false, code: "depth", error: `页面最多 ${maxDepth} 层，该页面的子页面会超深` };
    }
    return { ok: true, depth: 1 };
  }
  if (parentId === id) {
    return { ok: false, code: "self_parent", error: "页面不能移动到自身内部" };
  }
  if (!byId.has(parentId)) {
    return { ok: false, code: "parent_missing", error: "目标父页面不存在或已被删除" };
  }
  const targetChain = ancestorChainOf(items, parentId);
  if (targetChain.some((entry) => entry.id === id)) {
    return { ok: false, code: "cycle", error: "不能把页面移动到自己的子页面下面（会形成循环）" };
  }
  const depth = targetChain.length + 2;
  if (depth > maxDepth) {
    return { ok: false, code: "depth", error: `页面最多 ${maxDepth} 层，目标父页面层级过深` };
  }
  const height = subtreeHeightOf(items, id);
  if (depth + height - 1 > maxDepth) {
    return { ok: false, code: "depth", error: `页面最多 ${maxDepth} 层，移动后其子页面会超深` };
  }
  return { ok: true, depth };
}

/**
 * 追加到某父级末尾时使用的 treeOrder：已有排序号取最大值 +1；标题子页面没有
 * 排序号时也返回 1（无排序号的旧页面按更新时间排在前面，因此新页面落在最后）。
 */
export function nextTreeOrder<T extends SortablePageItem>(items: readonly T[], parentId: string | undefined): number {
  const parents = parentMapOf(items);
  let max = 0;
  let seen = false;
  for (const item of items) {
    if (parents.get(item.id) !== parentId) continue;
    seen = true;
    if (typeof item.treeOrder === "number" && Number.isFinite(item.treeOrder)) {
      max = Math.max(max, item.treeOrder);
    }
  }
  if (!seen) return 1;
  return max + 1;
}
