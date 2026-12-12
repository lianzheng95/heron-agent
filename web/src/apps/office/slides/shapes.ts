/**
 * 演示形状库（Batch 2）——纯函数，无 React / DOM 依赖，可直接单测。
 *
 * 32 种形状分成四组（基础 / 星形与装饰 / 箭头 / 流程图）。渲染策略：
 * - 矩形、圆角矩形、椭圆、结束符用 CSS（背景 + `border-radius`）；
 * - 多边形（三角形、菱形、五边形、箭头、星形…）用 CSS `clip-path: polygon(...)`；
 * - 曲线 / 复合形状（心形、云、圆环、流程-文档、流程-预定义）用 SVG path
 *   （100×100 viewBox + `preserveAspectRatio="none"`，随元素框拉伸）。
 *
 * 与服务端 `server/apps/slides/export.ts` 的 `SHAPE_CLIP_PATHS` / `SHAPE_SVG_PATHS`
 * 使用同一套几何坐标（HTML 导出必须在服务端单独渲染一份，无法直接 import 前端模块）。
 */
import type { ShapeKind } from "./types";

export interface ShapeOption {
  id: ShapeKind;
  label: string;
}

export interface ShapeGroup {
  id: "basic" | "decor" | "arrow" | "flow";
  label: string;
  shapes: ShapeOption[];
}

/** 形状选择器的分组顺序（前端分组网格 / 属性面板 optgroup 共用）。 */
export const SHAPE_GROUPS: readonly ShapeGroup[] = [
  {
    id: "basic",
    label: "基础",
    shapes: [
      { id: "rect", label: "矩形" },
      { id: "roundRect", label: "圆角矩形" },
      { id: "ellipse", label: "椭圆" },
      { id: "triangle", label: "三角形" },
      { id: "rightTriangle", label: "直角三角形" },
      { id: "diamond", label: "菱形" },
      { id: "parallelogram", label: "平行四边形" },
      { id: "trapezoid", label: "梯形" },
      { id: "pentagon", label: "五边形" },
      { id: "hexagon", label: "六边形" },
      { id: "octagon", label: "八边形" },
    ],
  },
  {
    id: "decor",
    label: "星形与装饰",
    shapes: [
      { id: "star5", label: "五角星" },
      { id: "star6", label: "六角星" },
      { id: "star8", label: "八角星" },
      { id: "heart", label: "心形" },
      { id: "cloud", label: "云" },
      { id: "plus", label: "加号" },
      { id: "minus", label: "减号" },
      { id: "donut", label: "圆环" },
    ],
  },
  {
    id: "arrow",
    label: "箭头",
    shapes: [
      { id: "line", label: "线条" },
      { id: "arrow", label: "右箭头" },
      { id: "leftArrow", label: "左箭头" },
      { id: "upArrow", label: "上箭头" },
      { id: "downArrow", label: "下箭头" },
      { id: "doubleArrow", label: "双向箭头" },
      { id: "chevron", label: "V 形箭头" },
    ],
  },
  {
    id: "flow",
    label: "流程图",
    shapes: [
      { id: "flowProcess", label: "处理" },
      { id: "flowDecision", label: "判断" },
      { id: "flowData", label: "数据" },
      { id: "flowTerminator", label: "开始/结束" },
      { id: "flowDocument", label: "文档" },
      { id: "flowPredefined", label: "预定义" },
    ],
  },
];

/** 全部 32 种形状（按分组顺序扁平化）。 */
export const SHAPE_KINDS: readonly ShapeKind[] = SHAPE_GROUPS.flatMap((group) => group.shapes.map((shape) => shape.id));

export const SHAPE_LABELS: Readonly<Record<ShapeKind, string>> = Object.fromEntries(
  SHAPE_GROUPS.flatMap((group) => group.shapes.map((shape) => [shape.id, shape.label])),
) as Record<ShapeKind, string>;

export function isShapeKind(value: string): value is ShapeKind {
  return (SHAPE_KINDS as readonly string[]).includes(value);
}

export function shapeLabel(kind: ShapeKind): string {
  return SHAPE_LABELS[kind] ?? "矩形";
}

/** 多边形形状 → CSS clip-path（100×100 百分比坐标）。 */
export const SHAPE_CLIP_PATHS: Partial<Record<ShapeKind, string>> = {
  triangle: "polygon(50% 0, 100% 100%, 0 100%)",
  rightTriangle: "polygon(0 100%, 0 0, 100% 100%)",
  diamond: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)",
  parallelogram: "polygon(20% 0, 100% 0, 80% 100%, 0 100%)",
  trapezoid: "polygon(20% 0, 80% 0, 100% 100%, 0 100%)",
  pentagon: "polygon(50% 0, 100% 38%, 82% 100%, 18% 100%, 0 38%)",
  hexagon: "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)",
  octagon: "polygon(30% 0, 70% 0, 100% 30%, 100% 70%, 70% 100%, 30% 100%, 0 70%, 0 30%)",
  chevron: "polygon(0 0, 65% 0, 100% 50%, 65% 100%, 0 100%, 35% 50%)",
  arrow: "polygon(0 32%, 62% 32%, 62% 0, 100% 50%, 62% 100%, 62% 68%, 0 68%)",
  leftArrow: "polygon(100% 32%, 38% 32%, 38% 0, 0 50%, 38% 100%, 38% 68%, 100% 68%)",
  upArrow: "polygon(32% 100%, 32% 38%, 0 38%, 50% 0, 100% 38%, 68% 38%, 68% 100%)",
  downArrow: "polygon(32% 0, 32% 62%, 0 62%, 50% 100%, 100% 62%, 68% 62%, 68% 0)",
  doubleArrow: "polygon(0 50%, 25% 10%, 25% 32%, 75% 32%, 75% 10%, 100% 50%, 75% 90%, 75% 68%, 25% 68%, 25% 90%)",
  plus: "polygon(35% 0, 65% 0, 65% 35%, 100% 35%, 100% 65%, 65% 65%, 65% 100%, 35% 100%, 35% 65%, 0 65%, 0 35%, 35% 35%)",
  minus: "polygon(0 38%, 100% 38%, 100% 62%, 0 62%)",
  flowData: "polygon(0 0, 78% 0, 100% 50%, 78% 100%, 0 100%, 22% 50%)",
};

/** 星形 clip-path：外半径 50（中心 50,50），内半径按比例，返回百分比 polygon。 */
export function starClipPath(points: number, innerRatio: number): string {
  const coordinates: string[] = [];
  const total = points * 2;
  for (let index = 0; index < total; index += 1) {
    const radius = index % 2 === 0 ? 50 : 50 * innerRatio;
    const angle = -Math.PI / 2 + (index * Math.PI) / points;
    const x = 50 + radius * Math.cos(angle);
    const y = 50 + radius * Math.sin(angle);
    coordinates.push(`${Math.round(x * 100) / 100}% ${Math.round(y * 100) / 100}%`);
  }
  return `polygon(${coordinates.join(", ")})`;
}

SHAPE_CLIP_PATHS.star5 = starClipPath(5, 0.4);
SHAPE_CLIP_PATHS.star6 = starClipPath(6, 0.55);
SHAPE_CLIP_PATHS.star8 = starClipPath(8, 0.5);

export interface ShapePath {
  d: string;
  fillRule?: "evenodd" | "nonzero";
}

/** 曲线 / 复合形状 → SVG path（100×100 viewBox，随元素框拉伸）。 */
export const SHAPE_SVG_PATHS: Partial<Record<ShapeKind, ShapePath[]>> = {
  heart: [{ d: "M50 92 C10 64 4 36 20 20 C35 5 48 18 50 30 C52 18 65 5 80 20 C96 36 90 64 50 92 Z" }],
  cloud: [
    {
      d: "M25 78 C12 78 4 68 6 57 C2 47 9 36 20 35 C23 20 38 12 51 19 C58 8 76 10 82 23 C94 25 100 37 95 48 C101 59 94 72 82 74 C75 82 62 84 55 79 C46 84 32 83 25 78 Z",
    },
  ],
  donut: [{ d: "M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z M50 26 A24 24 0 1 1 50 74 A24 24 0 1 1 50 26 Z", fillRule: "evenodd" }],
  flowDocument: [{ d: "M0 0 H100 V82 C78 98 24 66 0 84 Z" }],
  flowPredefined: [
    { d: "M0 0 H100 V100 H0 Z M8 0 H14 V100 H8 Z M86 0 H92 V100 H86 Z", fillRule: "evenodd" },
  ],
};

/** 一个形状的渲染描述：CSS 圆角 / clip-path 或 SVG path 二选一。 */
export interface ShapeRenderSpec {
  /** 线条：直接用背景色画一条细条（历史行为）。 */
  line?: boolean;
  clipPath?: string;
  borderRadius?: string | number;
  paths?: ShapePath[];
}

/** 形状 → 渲染描述（纯函数；圆角矩形与结束符使用元素的 radius）。 */
export function shapeRenderSpec(kind: ShapeKind, radius = 0): ShapeRenderSpec {
  if (kind === "line") return { line: true };
  if (kind === "ellipse") return { borderRadius: "50%" };
  if (kind === "roundRect") return { borderRadius: radius || 12 };
  if (kind === "flowTerminator") return { borderRadius: 999 };
  const paths = SHAPE_SVG_PATHS[kind];
  if (paths) return { paths };
  const clipPath = SHAPE_CLIP_PATHS[kind];
  if (clipPath) return { clipPath };
  return {};
}

/** 形状默认填充色（插入元素时使用；流程图和箭头更偏强调色）。 */
export function defaultShapeColors(kind: ShapeKind): { fill: string; stroke?: string } {
  if (kind === "line") return { fill: "transparent", stroke: "#2f7cf6" };
  if (kind.startsWith("flow") || kind.endsWith("Arrow") || kind === "arrow" || kind === "chevron") {
    return { fill: "#2f7cf6" };
  }
  if (kind === "heart" || kind === "cloud" || kind.startsWith("star")) return { fill: "#f59e0b" };
  return { fill: "#dfe7f3", stroke: "#9db4c9" };
}

/** 形状在 UI 里的简短描述（属性面板 / 状态栏）。 */
export function shapeSummary(kind: ShapeKind): string {
  return `${shapeLabel(kind)}（${kind}）`;
}
