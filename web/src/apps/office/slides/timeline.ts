/**
 * 元素动画时间轴——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 编辑器「动画时间轴」面板、批量应用动画、上移/下移重排都走这里：
 * - `timelineRows(slide)`：按实际播放顺序（进入 → 强调 → 退出，组内 order 升序）
 *   列出当前页所有带动画的顶层元素；
 * - `reorderAnimation(slide, id, direction)`：同分组内上移/下移，并**重写全局
 *   order 为 0..n-1**（保持「分组优先 + 组内顺序」的播放语义）；
 * - `applyAnimationToElements` / `clearAnimations`：批量选择元素应用/清除动画；
 *
 * 修改结果仍由编辑器走「整稿 PATCH + expectedRevision」自动保存，revision 语义不变。
 */
import {
  ANIMATION_GROUP_LABELS,
  ANIMATION_GROUP_RANK,
  ANIMATION_START_MODE_LABELS,
  ANIMATION_TYPE_LABELS,
  animationGroupOf,
  animationStartModeOf,
  clampAnimation,
  createAnimation,
  nextAnimationOrder,
  patchAnimation,
  playbackPlan,
  type AnimationStep,
} from "./animation";
import { chartTypeLabel } from "./chart";
import { shapeLabel } from "./shapes";
import type {
  AnimationGroup,
  AnimationStartMode,
  AnimationType,
  ElementAnimation,
  Slide,
  SlideElement,
} from "./types";

/** 时间轴行方向（上移 / 下移）。 */
export type TimelineDirection = "up" | "down";

/** 时间轴的一行 = 一个带动画的顶层元素。 */
export interface TimelineRow {
  /** 展示序号（1 起，与播放顺序一致）。 */
  position: number;
  /** 该元素在时间轴序列中的下标（0 起）。 */
  sequence: number;
  elementId: string;
  /** 元素在 `slide.elements` 中的原始下标（稳定排序用）。 */
  index: number;
  /** 语义分组：进入 / 强调 / 退出。 */
  group: AnimationGroup;
  groupLabel: string;
  /** 组内序号（1 起）。 */
  groupPosition: number;
  type: AnimationType;
  typeLabel: string;
  /** 元素摘要（文本内容 / 表格尺寸 / 形状中文名…）。 */
  label: string;
  durationMs: number;
  delayMs: number;
  order: number;
  /** Batch 14：「之后 / 同时」起始方式（缺省 after）。 */
  startMode: AnimationStartMode;
  startModeLabel: string;
  /** 该行在整页时间轴里的开始时间（毫秒；已按 startMode 换算）。 */
  startMs: number;
  /** 开始时间 + 时长。 */
  endMs: number;
}

/** 一次时间轴修改的结果。 */
export interface TimelineMutation {
  slide: Slide;
  rows: TimelineRow[];
  /** 是否真的修改了内容（false 时调用方可以跳过保存）。 */
  changed: boolean;
}

export interface TimelineBatchResult extends TimelineMutation {
  /** 成功应用/清除动画的元素数量。 */
  applied: number;
}

/** 动画类型中文名（属性面板与时间轴共用）。 */
export function timelineTypeLabel(type: AnimationType): string {
  return ANIMATION_TYPE_LABELS[type] ?? type;
}

/** 取元素里第一段非空文本（时间轴摘要用；纯函数，不依赖 DOM）。 */
export function firstTextOf(element: SlideElement): string {
  if (element.type === "text") {
    for (const paragraph of element.paragraphs) {
      for (const run of paragraph.runs) {
        const text = typeof run.text === "string" ? run.text.trim() : "";
        if (text) return text;
      }
    }
    return "";
  }
  if (element.type === "table") {
    for (const row of element.rows) {
      for (const cell of row) {
        const text = typeof cell === "string" ? cell.trim() : "";
        if (text) return text;
      }
    }
  }
  return "";
}

/** 元素摘要：文本取前 24 字，其它类型给类型 + 关键信息。 */
export function timelineElementLabel(element: SlideElement): string {
  if (element.type === "text") {
    const text = firstTextOf(element).replace(/\s+/g, " ").slice(0, 24);
    return text || "文本";
  }
  if (element.type === "image") return "图片";
  if (element.type === "shape") return `形状 · ${shapeLabel(element.shape)}`;
  if (element.type === "table") {
    const cols = element.rows.reduce((max, row) => Math.max(max, row.length), 0);
    return `表格 ${element.rows.length}×${cols}`;
  }
  if (element.type === "chart") return `图表 · ${chartTypeLabel(element.chartType)}`;
  return `组合（${element.children.length} 个元素）`;
}

interface AnimatedEntry {
  element: SlideElement & { animation: ElementAnimation };
  index: number;
}

/** 与 `sortAnimations` 一致的播放顺序：分组（进入→强调→退出）→ order → z → 数组下标。 */
function animatedEntries(elements: SlideElement[]): AnimatedEntry[] {
  return elements
    .map((element, index) => ({ element, index }))
    .filter((entry): entry is AnimatedEntry => Boolean(entry.element.animation))
    .sort(
      (a, b) =>
        ANIMATION_GROUP_RANK[animationGroupOf(a.element.animation.type)] -
          ANIMATION_GROUP_RANK[animationGroupOf(b.element.animation.type)] ||
        a.element.animation.order - b.element.animation.order ||
        a.element.z - b.element.z ||
        a.index - b.index,
    );
}

/** 一页的时间轴行（按播放顺序；没有动画返回空数组）。 */
export function timelineRows(slide: Pick<Slide, "elements">): TimelineRow[] {
  const entries = animatedEntries(slide.elements);
  // Batch 14：开始时间统一取 playbackPlan（支持「之后 / 同时」混排），不再手写串行游标。
  const plan = playbackPlan(slide);
  const stepOf = new Map(plan.steps.map((step) => [step.elementId, step]));
  const rows: TimelineRow[] = [];
  const groupPositions: Record<AnimationGroup, number> = { enter: 0, emphasis: 0, exit: 0 };
  entries.forEach((entry, sequence) => {
    const animation = entry.element.animation;
    const group = animationGroupOf(animation.type);
    const step = stepOf.get(entry.element.id);
    groupPositions[group] += 1;
    rows.push({
      position: sequence + 1,
      sequence,
      elementId: entry.element.id,
      index: entry.index,
      group,
      groupLabel: ANIMATION_GROUP_LABELS[group],
      groupPosition: groupPositions[group],
      type: animation.type,
      typeLabel: timelineTypeLabel(animation.type),
      label: timelineElementLabel(entry.element),
      durationMs: animation.durationMs,
      delayMs: animation.delayMs,
      order: animation.order,
      startMode: animationStartModeOf(animation),
      startModeLabel: ANIMATION_START_MODE_LABELS[animationStartModeOf(animation)],
      startMs: step?.startMs ?? 0,
      endMs: step?.endMs ?? 0,
    });
  });
  return rows;
}

/**
 * 把时间轴序列写回元素：按 `orderedElementIds` 顺序给每个带动画元素重写
 * `order = 0..n-1`。排序后的播放顺序与时间轴展示完全一致（分组仍然优先）。
 */
export function applyTimelineOrder(slide: Slide, orderedElementIds: string[]): Slide {
  const positions = new Map<string, number>();
  orderedElementIds.forEach((id, index) => positions.set(id, index));
  const elements = slide.elements.map((element) => {
    if (!element.animation) return element;
    const position = positions.get(element.id);
    if (position === undefined) return element;
    return { ...element, animation: clampAnimation({ ...element.animation, order: position }) };
  });
  return { ...slide, elements };
}

/** 当前页时间轴总时长（毫秒）；没有动画为 0。 */
export function timelineTotalMs(slide: Pick<Slide, "elements">): number {
  return playbackPlan(slide as Slide).totalMs;
}

/** 时间轴摘要文案：`3 个动画 · 共 2.4s`。 */
export function timelineSummary(slide: Pick<Slide, "elements">): string {
  const rows = timelineRows(slide);
  if (!rows.length) return "当前页还没有动画";
  const totalMs = timelineTotalMs(slide);
  const seconds = Math.round(totalMs / 100) / 10;
  return `${rows.length} 个动画 · 共 ${seconds}s`;
}

/**
 * 上移 / 下移一行，并重写 order。
 *
 * 播放语义是「进入 → 强调 → 退出」分组优先，因此跨分组上移/下移不会改变实际
 * 播放顺序；这里在分组边界返回 `changed: false`（面板按钮也会禁用）。
 */
export function reorderAnimation(slide: Slide, elementId: string, direction: TimelineDirection): TimelineMutation {
  const rows = timelineRows(slide);
  const sequence = rows.findIndex((row) => row.elementId === elementId);
  if (sequence < 0) return { slide, rows, changed: false };
  const targetSequence = direction === "up" ? sequence - 1 : sequence + 1;
  const neighbor = rows[targetSequence];
  if (!neighbor || neighbor.group !== rows[sequence].group) return { slide, rows, changed: false };
  const orderedIds = rows.map((row) => row.elementId);
  [orderedIds[sequence], orderedIds[targetSequence]] = [orderedIds[targetSequence], orderedIds[sequence]];
  const next = applyTimelineOrder(slide, orderedIds);
  return { slide: next, rows: timelineRows(next), changed: true };
}

/** 把当前页 order 归一到 0..n-1（导入/手工改 order 后调用；已归一则为 no-op）。 */
export function normalizeAnimationOrder(slide: Slide): TimelineMutation {
  const rows = timelineRows(slide);
  if (!rows.some((row, index) => row.order !== index)) {
    return { slide, rows, changed: false };
  }
  const next = applyTimelineOrder(slide, rows.map((row) => row.elementId));
  return { slide: next, rows: timelineRows(next), changed: true };
}

/**
 * 批量给多个元素应用同一种动画：
 * - 已有动画的元素保留原时长/延迟，只替换类型；
 * - 没有动画的元素按当前页最后位置追加；
 * - 最后统一把 order 归一为 0..n-1。
 */
export function applyAnimationToElements(
  slide: Slide,
  elementIds: string[],
  type: AnimationType,
  options: { durationMs?: number; delayMs?: number } = {},
): TimelineBatchResult {
  const wanted = new Set(elementIds);
  const targets = slide.elements.filter((element) => wanted.has(element.id));
  if (!targets.length) {
    return { slide, rows: timelineRows(slide), changed: false, applied: 0 };
  }
  const currentMax = nextAnimationOrder(slide.elements);
  let pendingOrder = currentMax;
  let applied = 0;
  const elements = slide.elements.map((element) => {
    if (!wanted.has(element.id)) return element;
    applied += 1;
    if (element.animation) {
      return {
        ...element,
        animation: patchAnimation(element.animation, {
          type,
          ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
          ...(options.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
        }),
      };
    }
    const animation = createAnimation(type, {
      order: pendingOrder,
      ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
      ...(options.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
    });
    pendingOrder = Math.min(200, pendingOrder + 1);
    return { ...element, animation };
  });
  // 先按新的整体顺序排序再归一 order，保证批量追加的元素排在时间轴末尾。
  const withAnimations: Slide = { ...slide, elements };
  const next = applyTimelineOrder(
    withAnimations,
    animatedEntries(withAnimations.elements).map((entry) => entry.element.id),
  );
  return { slide: next, rows: timelineRows(next), changed: true, applied };
}

/** 清除一个或多个元素的动画（不传 ids 时清除本页全部动画）。 */
export function clearAnimations(slide: Slide, elementIds?: string[]): TimelineBatchResult {
  const wanted = elementIds ? new Set(elementIds) : null;
  let applied = 0;
  const elements = slide.elements.map((element) => {
    if (!element.animation) return element;
    if (wanted && !wanted.has(element.id)) return element;
    applied += 1;
    const { animation: _removed, ...rest } = element;
    void _removed;
    return rest as SlideElement;
  });
  if (!applied) return { slide, rows: timelineRows(slide), changed: false, applied: 0 };
  const stripped: Slide = { ...slide, elements };
  const next = applyTimelineOrder(
    stripped,
    animatedEntries(stripped.elements).map((entry) => entry.element.id),
  );
  return { slide: next, rows: timelineRows(next), changed: true, applied };
}

/** 单行修改时长 / 延迟 / 起始方式（面板输入框与「之后 / 同时」切换用；返回新的时间轴行）。 */
export function patchTimelineAnimation(
  slide: Slide,
  elementId: string,
  patch: { durationMs?: number; delayMs?: number; startMode?: AnimationStartMode },
): TimelineMutation {
  let changed = false;
  const elements = slide.elements.map((element) => {
    if (element.id !== elementId || !element.animation) return element;
    changed = true;
    return { ...element, animation: patchAnimation(element.animation, patch) };
  });
  if (!changed) return { slide, rows: timelineRows(slide), changed: false };
  const next = { ...slide, elements };
  return { slide: next, rows: timelineRows(next), changed: true };
}

/** 面板「播放预览」用的时间轴步骤（与放映完全同一套计划）。 */
export function timelineSteps(slide: Pick<Slide, "elements">): AnimationStep[] {
  return playbackPlan(slide as Slide).steps;
}
