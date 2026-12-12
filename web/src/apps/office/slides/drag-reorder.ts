/**
 * 拖拽排序——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * Batch 9 起左侧缩略图列表与动画时间轴都支持拖拽重排，规则在数据层统一：
 * - 缩略图：同一分节内拖拽只调整页序；拖到别的分节 = 移入目标节（可指定节内位置）；
 *   没有分节的演示等价于一个「未分节」列表；
 * - 动画时间轴：只允许在同一动画分组（进入 / 强调 / 退出）内拖动，跨组会破坏
 *   「分组优先」的播放语义，因此返回 `blocked: true`；
 * - 所有函数都返回新对象（不可变），编辑器拿到新 deck / 新 order 后走既有
 *   写端点：节内重排 → `POST /slides/:id/slides/reorder`，跨节移动 → 整稿 PATCH
 *   （分节存在 deck JSON 里），两者都带 `expectedRevision`，失败回滚并提示中文。
 *
 * 插入下标约定：`to` / `targetIndex` 都是「**移除被拖项之后**的列表下标」
 * （0..length，等于长度表示追加到末尾），与 `reorderSlides` 的最终下标语义配套使用。
 */
import { planAnimationSpans } from "./animation";
import { sectionGroups, sortSectionSlideIds } from "./sections";
import type { TimelineRow } from "./timeline";
import type { AnimationGroup, DeckContent, DeckSection, Slide } from "./types";

/**
 * 把 `list[from]` 移动到最终下标 `to`，返回新数组。
 * 下标非法 / 越界 / 原地下标时返回原数组的浅拷贝（调用方据此判断无变化）。
 */
export function reorderSlides<T>(list: readonly T[], from: number, to: number): T[] {
  const copy = [...list];
  if (!Number.isFinite(from) || !Number.isFinite(to)) return copy;
  const fromIndex = Math.trunc(from);
  if (fromIndex < 0 || fromIndex >= copy.length) return copy;
  const toIndex = Math.min(copy.length - 1, Math.max(0, Math.trunc(to)));
  if (fromIndex === toIndex) return copy;
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy;
}

function clampInsertIndex(value: number, length: number): number {
  if (!Number.isFinite(value)) return length;
  return Math.min(length, Math.max(0, Math.trunc(value)));
}

/**
 * 分节内 / 跨分节的成员调整（纯分节数据层）：
 * 1. 从所有节移除该页；
 * 2. `targetSectionId = null` → 只移出分节（回到「未分节」，不记录顺序）；
 * 3. 否则插入目标节的 `slideIds` 的 `targetIndex`（移除后的下标，越界钳制到末尾）；
 * 4. 目标节不存在 / 空页 id → 返回原数据的深拷贝（no-op，不写坏数据）；
 *    页本身不属于任何节时视为「未分节 → 移入目标节」，直接插入目标节。
 */
export function moveSlideToSection(
  sections: readonly DeckSection[],
  slideId: string,
  targetSectionId: string | null,
  targetIndex: number,
): DeckSection[] {
  const copy = (sections ?? []).map((section) => ({ ...section, slideIds: [...section.slideIds] }));
  if (!slideId) return copy;
  const target = targetSectionId === null ? null : copy.find((section) => section.id === targetSectionId);
  if (targetSectionId !== null && !target) return copy;
  for (const section of copy) section.slideIds = section.slideIds.filter((id) => id !== slideId);
  if (!target) return copy;
  const insertAt = clampInsertIndex(targetIndex, target.slideIds.length);
  target.slideIds.splice(insertAt, 0, slideId);
  return copy;
}

/** 一次缩略图拖拽的目标：目标节 id（null = 未分节默认组）+ 节内插入下标。 */
export interface SlideDropTarget {
  sectionId: string | null;
  /** 目标节「移除被拖页之后」的插入下标（0..该节页数，等于页数 = 追加到末尾）。 */
  index: number;
}

export interface SlideDragResult {
  /** 应用拖拽后的整份 deck（不可变，调用方可直接乐观渲染 / PATCH）。 */
  deck: DeckContent;
  changed: boolean;
  /** 被拖页原来所在的节 id；null = 未分节。 */
  fromSectionId: string | null;
  /** 目标节 id；null = 未分节。 */
  toSectionId: string | null;
  /** 是否跨节（true 时成员关系变化，必须整稿 PATCH 而不是 reorder 端点）。 */
  crossSection: boolean;
  /** 新整稿页序（`POST /slides/reorder` 的 order 字段）。 */
  order: string[];
}

function sectionIdOfGroup(group: ReturnType<typeof sectionGroups>[number] | undefined): string | null {
  return group?.section?.id ?? null;
}

/**
 * 把一页拖到目标节的目标位置，返回新 deck / 新页序：
 * - 同节内：只改整稿页序（分节顺序由服务端 reorder 端点按新页序重建，与 Batch 4 一致）；
 * - 跨节：改分节成员关系（移入 / 移出目标节）+ 整稿页序，调用方用整稿 PATCH 保存；
 * - 目标节在「移除被拖页之后」为空时，把页追加到整稿末尾（该节只有这一页，顺序无歧义）。
 * 非法目标（节不存在 / 页不存在）返回 `changed: false`。
 */
export function dragSlideTo(deck: DeckContent, draggedSlideId: string, target: SlideDropTarget): SlideDragResult {
  const slides = deck.slides;
  const fromIndex = slides.findIndex((slide) => slide.id === draggedSlideId);
  const order = slides.map((slide) => slide.id);
  const base: SlideDragResult = {
    deck,
    changed: false,
    fromSectionId: null,
    toSectionId: target.sectionId,
    crossSection: false,
    order,
  };
  if (fromIndex < 0) return base;
  const groups = sectionGroups(deck);
  const sourceGroup = groups.find((group) => group.slides.some((item) => item.slide.id === draggedSlideId));
  const fromSectionId = sectionIdOfGroup(sourceGroup);
  const targetGroup =
    target.sectionId === null
      ? groups.find((group) => group.section === null)
      : groups.find((group) => group.section?.id === target.sectionId);
  if (!targetGroup) return { ...base, fromSectionId };
  const targetIds = targetGroup.slides.map((item) => item.slide.id).filter((id) => id !== draggedSlideId);
  const insertAt = clampInsertIndex(target.index, targetIds.length);
  // 在「移除被拖页」的全局列表里算出插入位置（目标节按整稿页序展示）。
  const filtered = order.filter((id) => id !== draggedSlideId);
  let insertPos: number;
  if (targetIds.length === 0) {
    insertPos = filtered.length;
  } else if (insertAt < targetIds.length) {
    const anchorIndex = filtered.indexOf(targetIds[insertAt]);
    insertPos = anchorIndex < 0 ? filtered.length : anchorIndex;
  } else {
    const lastIndex = filtered.indexOf(targetIds[targetIds.length - 1]);
    insertPos = lastIndex < 0 ? filtered.length : lastIndex + 1;
  }
  const nextOrder = reorderSlides(order, fromIndex, insertPos);
  const orderChanged = nextOrder.some((id, index) => id !== order[index]);
  const membershipChanged = fromSectionId !== target.sectionId;
  if (!orderChanged && !membershipChanged) return { ...base, fromSectionId };
  const byId = new Map(slides.map((slide) => [slide.id, slide]));
  const nextSlides: Slide[] = [];
  for (const id of nextOrder) {
    const slide = byId.get(id);
    if (slide) nextSlides.push(slide);
  }
  // 有分节时保持节内 slideIds 与新页序一致（同节内重排也同步，reorder 端点会再校验一次）。
  let nextSections = deck.sections?.length
    ? deck.sections.map((section) => ({ ...section, slideIds: [...section.slideIds] }))
    : undefined;
  if (membershipChanged && nextSections?.length) {
    nextSections = moveSlideToSection(nextSections, draggedSlideId, target.sectionId, insertAt);
  }
  if (nextSections?.length) nextSections = sortSectionSlideIds(nextSections, nextSlides);
  const nextDeck: DeckContent = { ...deck, slides: nextSlides };
  if (nextSections?.length) nextDeck.sections = nextSections;
  else delete nextDeck.sections;
  return {
    deck: nextDeck,
    changed: true,
    fromSectionId,
    toSectionId: target.sectionId,
    crossSection: membershipChanged,
    order: nextOrder,
  };
}

// ------------------------------------------------------- 分节拖拽重排（Batch 11）

/**
 * Batch 11：把某个分节移动到目标下标（`toIndex` 是**移除被拖节之后**的最终下标，
 * 0..length-1，越界钳制）。返回新数组；节不存在 / 非法下标时返回原数据的浅拷贝。
 *
 * 分节顺序就是 `DeckContent.sections` 的数组顺序（Left rail 的显示顺序与 PowerPoint
 * `p14:sectionLst` 的节顺序都按它），因此重排只改数组顺序、**不动任何页**。
 */
export function moveSectionTo(
  sections: readonly DeckSection[],
  fromSectionId: string,
  toIndex: number,
): DeckSection[] {
  const copy = (sections ?? []).map((section) => ({ ...section, slideIds: [...section.slideIds] }));
  const fromIndex = copy.findIndex((section) => section.id === fromSectionId);
  if (fromIndex < 0) return copy;
  const [moved] = copy.splice(fromIndex, 1);
  const targetIndex = clampInsertIndex(toIndex, copy.length);
  copy.splice(targetIndex, 0, moved);
  return copy;
}

/**
 * Batch 11：把 `fromSectionId` 拖到 `toSectionId` 的位置（落点 = 目标节的位置，
 * 被拖节插到目标节之前）。返回新数组；id 相同 / 未知 id 时原样返回浅拷贝。
 */
export function reorderSections(
  sections: readonly DeckSection[],
  fromSectionId: string,
  toSectionId: string,
): DeckSection[] {
  const copy = (sections ?? []).map((section) => ({ ...section, slideIds: [...section.slideIds] }));
  if (!fromSectionId || !toSectionId || fromSectionId === toSectionId) return copy;
  const filtered = copy.filter((section) => section.id !== fromSectionId);
  const targetIndex = filtered.findIndex((section) => section.id === toSectionId);
  if (targetIndex < 0) return copy;
  const fromIndex = copy.findIndex((section) => section.id === fromSectionId);
  if (fromIndex < 0) return copy;
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(targetIndex, 0, moved);
  return copy;
}

/** 分节顺序是否与给定数组一致（编辑器判断是否需要保存）。 */
export function sameSectionOrder(left: readonly DeckSection[], right: readonly DeckSection[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((section, index) => section.id === right[index]?.id);
}

// ------------------------------------------------------- 动画时间轴拖拽

export interface TimelineRowMove {
  /** 重排后的时间轴行（位置 / 组内序号 / order / 开始时间都已重算）。 */
  rows: TimelineRow[];
  /** 新的时间轴元素 id 顺序（交给 `applyTimelineOrder` 重写 order）。 */
  orderedElementIds: string[];
  changed: boolean;
  /** true = 目标位置在其它动画分组，跨组拖拽被拒绝（保持播放语义）。 */
  blocked: boolean;
}

/**
 * 拖拽一行时间轴到最终下标 `to`：
 * - 只有「进入 / 强调 / 退出」分组顺序不变时才接受（组内任意重排都合法）；
 * - 接受后把 order 重写为 0..n-1，并重算组内序号与串行开始时间（与放映同一套语义）；
 * - 跨组 / 非法下标 → `changed: false`；跨组返回 `blocked: true` 供 UI 提示。
 */
export function reorderTimelineRows(rows: readonly TimelineRow[], from: number, to: number): TimelineRowMove {
  const base: TimelineRowMove = {
    rows: [...rows],
    orderedElementIds: rows.map((row) => row.elementId),
    changed: false,
    blocked: false,
  };
  if (rows.length < 2 || !Number.isFinite(from) || !Number.isFinite(to)) return base;
  const fromIndex = Math.trunc(from);
  const toIndex = Math.trunc(to);
  if (fromIndex < 0 || fromIndex >= rows.length || toIndex < 0 || toIndex >= rows.length) return base;
  if (fromIndex === toIndex) return base;
  const moved = reorderSlides(rows, fromIndex, toIndex);
  if (moved.every((row, index) => row.elementId === rows[index].elementId)) return base;
  // 分组结构（进入 → 强调 → 退出）不能改变：组内重排不会改变 group 序列。
  const originalGroups = rows.map((row) => row.group).join("|");
  const movedGroups = moved.map((row) => row.group).join("|");
  if (movedGroups !== originalGroups) return { ...base, blocked: true };
  // Batch 14：开始时间统一按「之后 / 同时」时间轴重算（不再手写串行游标）。
  const planned = planAnimationSpans(moved);
  const groupPositions: Record<AnimationGroup, number> = { enter: 0, emphasis: 0, exit: 0 };
  const nextRows: TimelineRow[] = planned.map((row, index) => {
    groupPositions[row.group] += 1;
    return {
      ...row,
      position: index + 1,
      sequence: index,
      order: index,
      groupPosition: groupPositions[row.group],
      startMs: row.startMs,
      endMs: row.endMs,
    };
  });
  return {
    rows: nextRows,
    orderedElementIds: nextRows.map((row) => row.elementId),
    changed: true,
    blocked: false,
  };
}
