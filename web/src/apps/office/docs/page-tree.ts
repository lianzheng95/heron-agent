/**
 * 页面树拖拽（Batch 9）纯逻辑：把「拖拽节点 + 放置目标」换算成
 *
 *   - 乐观更新后的新树（Home.tsx 立即渲染，失败再回滚）；
 *   - 服务端 `PATCH /docs/:id/tree` 需要的参数（目标父页面 + 同级 beforeId/afterId）。
 *
 * 放置目标与飞书一致：
 *   - 落在节点**中间** → 成为该节点的子页面（inside）；
 *   - 落在节点上 / 下边缘 → 插到该节点的前面 / 后面（同级排序）；
 *   - 落在「根页面」投放区 → 脱离父级，追加到根页面最后。
 *
 * 约束与服务端一致：不能移动到自身内部、不能移动到自己的子树里（防环）、
 * 移动后整棵子树不超过 5 层。所有函数都是纯函数，不修改入参树。
 */
import type { DocTreeNode } from "./types";

/** 页面树节点的最小结构（`DocTreeNode` 天然满足；测试可用轻量对象）。 */
export interface TreeLikePage {
  id: string;
  depth?: number;
  children?: TreeLikePage[];
  revision?: number;
}

/** 页面树最大层级（根页面为 1，与服务端 MAX_PAGE_DEPTH 一致）。 */
export const MAX_TREE_DEPTH = 5;

/** 放置区域：节点中间 = 成为子页面；上 / 下边缘 = 同级前 / 后。 */
export type TreeDropZone = "before" | "inside" | "after";

/** 拖拽放置目标：某个节点（含区域）或根页面投放区。 */
export type TreeDropTarget = { id: string; zone: TreeDropZone } | { root: true };

export interface TreeLocation<T extends TreeLikePage = TreeLikePage> {
  node: T;
  parent: T | null;
  siblings: T[];
  index: number;
}

export type TreeDropPlan<T extends TreeLikePage = TreeLikePage> =
  | {
      ok: true;
      /** 乐观更新后的新树（已重新计算 depth）。 */
      nodes: T[];
      /** 目标父页面：null 表示根页面。 */
      parentId: string | null;
      beforeId?: string;
      afterId?: string;
    }
  | { ok: false; error: string };

/** 查找节点及其父节点 / 兄弟列表 / 下标。 */
export function findTreeLocation<T extends TreeLikePage>(
  nodes: T[],
  id: string,
): TreeLocation<T> | undefined {
  const walk = (list: T[], parent: T | null): TreeLocation<T> | undefined => {
    for (let index = 0; index < list.length; index += 1) {
      const node = list[index];
      if (node.id === id) return { node, parent, siblings: list, index };
      const children = node.children as T[] | undefined;
      if (children?.length) {
        const nested = walk(children, node);
        if (nested) return nested;
      }
    }
    return undefined;
  };
  return walk(nodes, null);
}

/** 节点在树中的层级（根页面为 1；找不到返回 0）。 */
export function treeNodeDepth<T extends TreeLikePage>(nodes: T[], id: string): number {
  const location = findTreeLocation(nodes, id);
  if (!location) return 0;
  let depth = 1;
  let parent = location.parent;
  while (parent) {
    depth += 1;
    parent = findTreeLocation(nodes, parent.id)?.parent ?? null;
  }
  return depth;
}

/** 节点子树的最大相对深度（只有自己时为 1）。 */
export function treeSubtreeHeight<T extends TreeLikePage>(node: T): number {
  let best = 1;
  const children = node.children as T[] | undefined;
  for (const child of children ?? []) {
    best = Math.max(best, treeSubtreeHeight(child) + 1);
  }
  return best;
}

/** id 是否位于 ancestorId 的子树里（不含自身）。 */
export function isTreeDescendant<T extends TreeLikePage>(
  nodes: T[],
  ancestorId: string,
  id: string,
): boolean {
  if (ancestorId === id) return false;
  const ancestor = findTreeLocation(nodes, ancestorId);
  if (!ancestor) return false;
  const contains = (list: T[]): boolean => {
    for (const node of list) {
      if (node.id === id) return true;
      const children = node.children as T[] | undefined;
      if (children?.length && contains(children)) return true;
    }
    return false;
  };
  return contains((ancestor.node.children as T[] | undefined) ?? []);
}

/** 按层级重新计算整棵树的 depth（乐观更新后渲染缩进用）。 */
export function applyTreeDepths<T extends TreeLikePage>(nodes: T[], depth = 1): T[] {
  for (const node of nodes) {
    (node as T & { depth: number }).depth = depth;
    const children = node.children as T[] | undefined;
    if (children?.length) applyTreeDepths(children, depth + 1);
  }
  return nodes;
}

/** 浅克隆整棵树（children 递归克隆，其它字段浅拷贝；不修改入参）。 */
export function cloneTreeNodes<T extends TreeLikePage>(nodes: T[]): T[] {
  return nodes.map((node) => {
    const clone: T = { ...node };
    const children = node.children as T[] | undefined;
    if (children?.length) (clone as T & { children: T[] }).children = cloneTreeNodes(children);
    else if (children) (clone as T & { children: T[] }).children = [];
    return clone;
  });
}

/**
 * 计算一次拖拽放置：校验合法性 → 返回乐观更新的新树 + 服务端参数。
 * 非法操作返回中文错误（不抛异常），Home.tsx 直接提示、不做请求。
 */
export function treeDropPlan<T extends TreeLikePage>(
  nodes: T[],
  dragId: string,
  target: TreeDropTarget,
  options: { maxDepth?: number } = {},
): TreeDropPlan<T> {
  const maxDepth = Math.max(1, Math.min(MAX_TREE_DEPTH, options.maxDepth ?? MAX_TREE_DEPTH));
  const from = findTreeLocation(nodes, dragId);
  if (!from) return { ok: false, error: "要移动的页面不存在，可能已被删除" };

  // 1) 计算目标父页面 + 插入位置（在克隆树里做，保证纯函数）。
  let parentId: string | null = null;
  let beforeId: string | undefined;
  let afterId: string | undefined;
  /** 克隆树里被移动的节点；在移除前捕获，插入闭包用它。 */
  let movedNode: T | undefined;
  let insert: (tree: T[]) => void;

  if ("root" in target) {
    parentId = null;
    insert = (tree) => {
      if (movedNode) tree.push(movedNode);
    };
  } else {
    const to = findTreeLocation(nodes, target.id);
    if (!to) return { ok: false, error: "目标页面不存在，可能已被删除" };
    if (to.node.id === dragId) return { ok: false, error: "不能把页面移动到自身内部" };
    if (isTreeDescendant(nodes, dragId, to.node.id)) {
      return { ok: false, error: "不能把页面移动到自己的子页面下面（会形成循环）" };
    }
    if (target.zone === "inside") {
      parentId = to.node.id;
      insert = (tree) => {
        const location = findTreeLocation(tree, target.id);
        if (!location || !movedNode) return;
        const children = (location.node.children as T[] | undefined) ?? [];
        (location.node as T & { children: T[] }).children = [...children, movedNode];
      };
    } else {
      parentId = to.parent ? to.parent.id : null;
      const zone = target.zone;
      if (zone === "before") beforeId = to.node.id;
      else afterId = to.node.id;
      insert = (tree) => {
        const location = findTreeLocation(tree, target.id);
        if (!location || !movedNode) return;
        const at = zone === "before" ? location.index : location.index + 1;
        location.siblings.splice(at, 0, movedNode);
      };
    }
    // 2) 深度校验：移动后整棵子树不超过 maxDepth。
    const parentDepth = parentId ? treeNodeDepth(nodes, parentId) : 0;
    const newDepth = parentDepth + 1;
    const height = treeSubtreeHeight(from.node);
    if (newDepth + height - 1 > maxDepth) {
      return { ok: false, error: `页面最多 ${maxDepth} 层，移动后其子页面会超过限制` };
    }
  }

  // 3) 从原位置移除 → 插入新位置 → 重新计算 depth。
  const next = cloneTreeNodes(nodes);
  const moved = findTreeLocation(next, dragId);
  if (!moved) return { ok: false, error: "要移动的页面不存在，可能已被删除" };
  movedNode = moved.node;
  moved.siblings.splice(moved.index, 1);
  insert(next);
  applyTreeDepths(next);
  return {
    ok: true,
    nodes: next,
    parentId,
    ...(beforeId ? { beforeId } : {}),
    ...(afterId ? { afterId } : {}),
  };
}

/**
 * 拖拽悬停时的放置区域判定：节点高度的上 25% → before、下 25% → after、
 * 中间 50% → inside（成为子页面）。用于 Home.tsx 的 dragover。
 */
export function treeDropZoneAt(offsetY: number, height: number): TreeDropZone {
  if (!Number.isFinite(offsetY) || !Number.isFinite(height) || height <= 0) return "inside";
  const ratio = Math.max(0, Math.min(1, offsetY / height));
  if (ratio < 0.25) return "before";
  if (ratio > 0.75) return "after";
  return "inside";
}

/** 把乐观计划换算成 `PATCH /docs/:id/tree` 的 body（不含 expectedRevision）。 */
export function treeDropRequestBody(
  plan: Extract<TreeDropPlan<TreeLikePage>, { ok: true }>,
): { parentId: string | null; beforeId?: string; afterId?: string } {
  return {
    parentId: plan.parentId,
    ...(plan.beforeId ? { beforeId: plan.beforeId } : {}),
    ...(plan.afterId ? { afterId: plan.afterId } : {}),
  };
}

/** 把整棵树拍平成「根页面在前、深度优先」的节点列表（测试 / 列表渲染用）。 */
export function flattenTreePages<T extends TreeLikePage>(nodes: T[]): T[] {
  const result: T[] = [];
  const walk = (list: T[]): void => {
    for (const node of list) {
      result.push(node);
      const children = node.children as T[] | undefined;
      if (children?.length) walk(children);
    }
  };
  walk(nodes);
  return result;
}

/** 类型收窄：`DocTreeNode[]` 直接可用（Home.tsx 使用）。 */
export type { DocTreeNode };
