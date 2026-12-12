/**
 * 元素锁定（Batch 13）——前端纯函数与类型。
 *
 * 锁定是**仅编辑保护**：锁定元素仍参与放映 / 打印 / HTML / PPTX 导出（导出层完全不看
 * `locked`），但在编辑器里：
 * - 画布不可拖动 / 缩放 / 旋转 / 双击编辑，选中框不显示缩放手柄；
 * - 删除、方向键微调、对齐 / 分布 / 层叠等批量操作跳过锁定元素并提示跳过数量；
 * - 属性面板修改项禁用，只保留「解锁」按钮；快捷键 `L` 切换锁定；
 * - 复制页 / 复制元素 / 复制整稿保留锁定（深拷贝 JSON 天然保留，本模块给出断言函数）。
 *
 * 本模块不依赖 React / DOM，可直接被 node:test 加载。
 */
import type { SlideElement } from "./types";

/** 元素是否锁定（只有显式 true 算锁定；旧 deck / 垃圾值 = 未锁定）。 */
export function isElementLocked(element: Pick<SlideElement, "locked"> | null | undefined): boolean {
  return element?.locked === true;
}

/** 元素是否可编辑（锁定 = 不可编辑）。 */
export function canEditElement(element: Pick<SlideElement, "locked"> | null | undefined): boolean {
  return !isElementLocked(element);
}

/**
 * 选中集合的锁定状态：
 * - `none`：没有选中元素；
 * - `unlocked`：全部未锁定；
 * - `locked`：全部锁定；
 * - `mixed`：部分锁定。
 */
export type SelectionLockState = "none" | "unlocked" | "locked" | "mixed";

/** 计算选中元素的整体锁定状态（批量锁定按钮的文案 / 下一态由此决定）。 */
export function selectionLockState(elements: readonly Pick<SlideElement, "locked">[]): SelectionLockState {
  if (!elements.length) return "none";
  const locked = elements.filter((element) => isElementLocked(element)).length;
  if (locked === 0) return "unlocked";
  if (locked === elements.length) return "locked";
  return "mixed";
}

/**
 * 批量锁定按钮的下一态：全部已锁定 → false（全部解锁）；其它（含混合 / 全未锁定）→ true（全部锁定）。
 */
export function nextLockValue(elements: readonly Pick<SlideElement, "locked">[]): boolean {
  return selectionLockState(elements) !== "locked";
}

/** 从元素列表里筛出可编辑（未锁定）的元素。 */
export function editableElements<T extends Pick<SlideElement, "locked">>(elements: readonly T[]): T[] {
  return elements.filter((element) => canEditElement(element));
}

/** 从元素列表里筛出锁定元素。 */
export function lockedElements<T extends Pick<SlideElement, "locked">>(elements: readonly T[]): T[] {
  return elements.filter((element) => isElementLocked(element));
}

/** 选中的锁定元素数量（批量操作提示用）。 */
export function skippedLockedCount(elements: readonly Pick<SlideElement, "locked">[]): number {
  return elements.reduce((sum, element) => sum + (isElementLocked(element) ? 1 : 0), 0);
}

/**
 * 批量操作的中文提示：没有跳过时返回空串（调用方不弹提示）；
 * 例：`已跳过 2 个锁定元素（对齐）——先按 L 解锁后再操作`。
 */
export function lockedSkipNotice(skipped: number, action: string): string {
  const count = Number.isFinite(skipped) ? Math.max(0, Math.trunc(skipped)) : 0;
  if (!count) return "";
  return `已跳过 ${count} 个锁定元素（${action}）——先按 L 解锁后再操作`;
}

/**
 * 元素几何是否可被画布交互修改：锁定元素不可拖动 / 缩放 / 旋转。
 * 供画布组件与测试共用（纯函数，输入只需 locked）。
 */
export function canTransformElement(element: Pick<SlideElement, "locked"> | null | undefined): boolean {
  return canEditElement(element);
}

/**
 * 元素是否可删除：锁定元素不可删除（整页删除不受此限制）。
 */
export function canDeleteElement(element: Pick<SlideElement, "locked"> | null | undefined): boolean {
  return canEditElement(element);
}

/**
 * 元素是否可双击进入文本 / 表格编辑：锁定元素双击只选中，不进入编辑。
 */
export function canEditElementContent(element: Pick<SlideElement, "locked"> | null | undefined): boolean {
  return canEditElement(element);
}

/** 下一态的锁定补丁（属性面板 / 快捷键 / 批量按钮共用）：`true` 写入字段，`false` 删除字段。 */
export function lockPatch(locked: boolean): { locked?: boolean } {
  return locked ? { locked: true } : {};
}

/** 单个元素的锁定按钮文案：已锁定 → 「解锁」，未锁定 → 「锁定」。 */
export function lockToggleLabel(element: Pick<SlideElement, "locked"> | null | undefined): string {
  return isElementLocked(element) ? "🔓 解锁" : "🔒 锁定";
}

/** 多选批量锁定按钮文案：全部已锁定 → 全部解锁，否则全部锁定。 */
export function batchLockLabel(elements: readonly Pick<SlideElement, "locked">[]): string {
  return selectionLockState(elements) === "locked" ? "🔓 全部解锁" : "🔒 全部锁定";
}

/** 锁定的中文说明（属性面板提示 / toast 共用）。 */
export function lockedHint(element: Pick<SlideElement, "locked"> | null | undefined): string {
  return isElementLocked(element)
    ? "已锁定：画布不可拖动 / 缩放 / 旋转 / 双击编辑，也不能删除；按 L 或点「解锁」恢复编辑。放映、打印与导出不受影响。"
    : "锁定后该元素在画布上不可拖动 / 缩放 / 旋转 / 双击编辑，也不能删除；放映、打印与导出不受影响。";
}

/** 锁定 / 解锁操作的 toast 文案。 */
export function lockActionNotice(locked: number, unlocked: number): string {
  const parts: string[] = [];
  if (locked > 0) parts.push(`已锁定 ${locked} 个元素`);
  if (unlocked > 0) parts.push(`已解锁 ${unlocked} 个元素`);
  return parts.length ? `${parts.join("，")}：画布上不可拖动 / 缩放 / 旋转，属性面板只保留解锁。` : "锁定状态没有变化";
}

/**
 * 复制元素 / 复制页时锁定状态必须保留：返回复制后的元素（仅用于断言，
 * 真实深拷贝由调用方完成）。`locked` 为 true 时保留字段，false / 缺失时不写字段。
 */
export function copiedElementLock<T extends Pick<SlideElement, "locked">>(source: T): Pick<SlideElement, "locked"> {
  return isElementLocked(source) ? { locked: true } : {};
}
