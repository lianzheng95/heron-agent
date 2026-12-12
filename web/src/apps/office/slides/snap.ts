/**
 * 画布智能参考线 / 吸附——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 拖动或缩放元素时，把「移动框」的左/中/右、上/中/下六条边与以下目标对齐：
 * - 画布边缘与中心（0、宽/高的一半、宽/高）—— 参考线为**蓝色**；
 * - 其它元素的边缘与中心 —— 参考线为**红色**；
 *
 * 距离阈值内（默认 6px，含边界）取最近的对齐并整体平移移动框；返回吸附后位置、
 * 位移量以及所有命中的参考线（画布/元素可能同时命中多条）。阈值外不吸附。
 *
 * 与旧实现的区别：参考线收集从「只记录最后一条」改为「记录所有命中的边」，
 * 并且坐标系/阈值/颜色全部由本模块决定，画布组件只负责渲染。
 */

/** 默认吸附阈值（像素）；距离 ≤ 阈值即吸附。 */
export const SNAP_THRESHOLD_PX = 6;

export interface SnapRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapCanvas {
  width: number;
  height: number;
}

/** 其它元素（用于对齐）。id 会写进命中参考线，便于 UI 高亮来源元素。 */
export interface SnapOtherRect extends SnapRect {
  id?: string;
}

export type SnapGuideOrientation = "vertical" | "horizontal";
/** 参考线颜色：蓝色 = 画布边缘/中心，红色 = 其它元素。 */
export type SnapGuideColor = "blue" | "red";
export type SnapGuideKind = "canvas" | "element";

export interface SnapGuide {
  orientation: SnapGuideOrientation;
  /** 画布坐标（x 用于竖线、y 用于横线）。 */
  position: number;
  kind: SnapGuideKind;
  color: SnapGuideColor;
  /** 命中的其它元素 id（kind = "element" 时存在）。 */
  elementId?: string;
}

export interface SnapResult {
  /** 吸附后的移动框左上角。 */
  x: number;
  y: number;
  /** 水平 / 垂直位移（吸附后 - 原始）。 */
  dx: number;
  dy: number;
  /** 是否发生了水平 / 垂直吸附。 */
  snappedX: boolean;
  snappedY: boolean;
  guides: SnapGuide[];
}

interface AxisTarget {
  position: number;
  kind: SnapGuideKind;
  elementId?: string;
}

interface AxisSnap {
  delta: number;
  target: AxisTarget;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function safeNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function safeThreshold(threshold: number): number {
  if (!safeNumber(threshold) || threshold < 0) return SNAP_THRESHOLD_PX;
  return Math.min(200, threshold);
}

/** 画布目标：0 / 中心 / 宽高（顺序固定，平局时画布优先）。 */
function canvasTargets(size: number): AxisTarget[] {
  if (!safeNumber(size) || size <= 0) return [];
  return [
    { position: 0, kind: "canvas" },
    { position: size / 2, kind: "canvas" },
    { position: size, kind: "canvas" },
  ];
}

/** 其它元素目标：起点 / 中心 / 终点。 */
function elementTargets(others: readonly SnapOtherRect[], axis: "x" | "y"): AxisTarget[] {
  const targets: AxisTarget[] = [];
  for (const other of others) {
    if (!other || !safeNumber(other.x) || !safeNumber(other.y) || !safeNumber(other.w) || !safeNumber(other.h)) continue;
    if (other.w <= 0 || other.h <= 0) continue;
    if (axis === "x") {
      targets.push({ position: other.x, kind: "element", ...(other.id ? { elementId: other.id } : {}) });
      targets.push({ position: other.x + other.w / 2, kind: "element", ...(other.id ? { elementId: other.id } : {}) });
      targets.push({ position: other.x + other.w, kind: "element", ...(other.id ? { elementId: other.id } : {}) });
    } else {
      targets.push({ position: other.y, kind: "element", ...(other.id ? { elementId: other.id } : {}) });
      targets.push({ position: other.y + other.h / 2, kind: "element", ...(other.id ? { elementId: other.id } : {}) });
      targets.push({ position: other.y + other.h, kind: "element", ...(other.id ? { elementId: other.id } : {}) });
    }
  }
  return targets;
}

/** 在阈值内找出最近的对齐位移；相同距离时靠前的目标优先（画布 → 其它元素）。 */
function bestSnap(targets: readonly AxisTarget[], edges: readonly number[], threshold: number): AxisSnap | undefined {
  let best: AxisSnap | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const target of targets) {
    for (const edge of edges) {
      const difference = target.position - edge;
      const distance = Math.abs(difference);
      if (distance > threshold) continue;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { delta: difference, target };
      }
    }
  }
  return best;
}

/** 收集吸附后所有命中的参考线（同一位置只保留一条，画布优先）。 */
function guidesFor(
  targets: readonly AxisTarget[],
  edges: readonly number[],
  delta: number,
  orientation: SnapGuideOrientation,
): SnapGuide[] {
  const guides: SnapGuide[] = [];
  const seen = new Set<number>();
  const snappedEdges = edges.map((edge) => edge + delta);
  for (const target of targets) {
    const position = round2(target.position);
    if (seen.has(position)) continue;
    if (!snappedEdges.some((edge) => Math.abs(edge - target.position) < 0.01)) continue;
    seen.add(position);
    guides.push({
      orientation,
      position,
      kind: target.kind,
      color: target.kind === "canvas" ? "blue" : "red",
      ...(target.elementId ? { elementId: target.elementId } : {}),
    });
  }
  return guides;
}

/**
 * 计算移动框的吸附结果。
 *
 * @param movingRect 未吸附的移动框（拖动后/缩放后的候选位置与尺寸）
 * @param others 其它元素的矩形（通常排除正在移动的元素）
 * @param canvas 画布宽高
 * @param threshold 吸附阈值（像素，默认 6；≤ 阈值吸附）
 */
export function computeSnapGuides(
  movingRect: SnapRect,
  others: readonly SnapOtherRect[] = [],
  canvas: SnapCanvas = { width: 960, height: 540 },
  threshold: number = SNAP_THRESHOLD_PX,
): SnapResult {
  const x = safeNumber(movingRect?.x) ? movingRect.x : 0;
  const y = safeNumber(movingRect?.y) ? movingRect.y : 0;
  const w = safeNumber(movingRect?.w) ? Math.max(0, movingRect.w) : 0;
  const h = safeNumber(movingRect?.h) ? Math.max(0, movingRect.h) : 0;
  const safeOthers = Array.isArray(others) ? others : [];
  const limit = safeThreshold(threshold);

  const xTargets = [...canvasTargets(canvas?.width), ...elementTargets(safeOthers, "x")];
  const yTargets = [...canvasTargets(canvas?.height), ...elementTargets(safeOthers, "y")];
  const xEdges = [x, x + w / 2, x + w];
  const yEdges = [y, y + h / 2, y + h];

  const xSnap = bestSnap(xTargets, xEdges, limit);
  const ySnap = bestSnap(yTargets, yEdges, limit);
  const dx = xSnap ? xSnap.delta : 0;
  const dy = ySnap ? ySnap.delta : 0;
  const guides = [
    ...(xSnap ? guidesFor(xTargets, xEdges, dx, "vertical") : []),
    ...(ySnap ? guidesFor(yTargets, yEdges, dy, "horizontal") : []),
  ];

  return {
    x: round2(x + dx),
    y: round2(y + dy),
    dx: round2(dx),
    dy: round2(dy),
    snappedX: Boolean(xSnap),
    snappedY: Boolean(ySnap),
    guides,
  };
}

/** 判断单个维度是否需要吸附（面板/测试的便捷包装）。 */
export function hasSnap(result: SnapResult): boolean {
  return result.snappedX || result.snappedY;
}

/** 按颜色筛选参考线（UI 渲染或调试用）。 */
export function guidesOfColor(guides: readonly SnapGuide[], color: SnapGuideColor): SnapGuide[] {
  return guides.filter((guide) => guide.color === color);
}
