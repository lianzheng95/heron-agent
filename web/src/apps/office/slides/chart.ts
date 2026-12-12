/**
 * 图表渲染纯函数（Batch 2）——把 `ChartElement` 转成与框架无关的绘制计划，
 * `element-view.tsx` 的 `<ChartSvg>` 与测试共用。无 React / DOM 依赖。
 *
 * 支持 7 种图表：bar（柱）、line（折线）、pie（饼）、area（面积）、
 * scatter（散点）、radar（雷达）、combo（组合图：第一系列柱 + 其余系列折线）。
 * 图表配置：title / legend / dataLabels / colors / xAxisTitle / yAxisTitle。
 */
import type { ChartElement, ChartType, DeckTheme } from "./types";

export const FALLBACK_CHART_COLORS = ["#2f7cf6", "#7cc4ff", "#8b5cf6", "#f59e0b", "#10b981", "#ef4444"] as const;

export const CHART_TYPE_LABELS: Readonly<Record<ChartType, string>> = {
  bar: "柱状图",
  line: "折线图",
  pie: "饼图",
  area: "面积图",
  scatter: "散点图",
  radar: "雷达图",
  combo: "组合图（柱+线）",
};

export const CHART_TYPES: readonly ChartType[] = ["bar", "line", "pie", "area", "scatter", "radar", "combo"];

export function chartTypeLabel(type: ChartType): string {
  return CHART_TYPE_LABELS[type] ?? "柱状图";
}

export interface ChartPoint {
  x: number;
  y: number;
  value: number;
  label: string;
}

export interface ChartSeriesGeometry {
  name: string;
  color: string;
  points: ChartPoint[];
  /** 折线路径（M/L 命令）；柱/饼等类型为空串。 */
  path: string;
}

export interface ChartBarGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  value: number;
}

export interface ChartPieSlice {
  d: string;
  color: string;
  value: number;
  labelX: number;
  labelY: number;
}

export interface ChartDot {
  cx: number;
  cy: number;
  r: number;
  color: string;
  value: number;
}

export interface ChartText {
  x: number;
  y: number;
  text: string;
  color?: string;
  anchor?: "start" | "middle" | "end";
}

export interface ChartRenderPlan {
  width: number;
  height: number;
  chartType: ChartType;
  empty: boolean;
  /** 解析后的调色板（colors 配置 > series.color > 内置色）。 */
  colors: string[];
  lineSeries: ChartSeriesGeometry[];
  bars: ChartBarGeometry[];
  pieSlices: ChartPieSlice[];
  dots: ChartDot[];
  radar: {
    cx: number;
    cy: number;
    radius: number;
    rings: string[];
    spokes: Array<{ x: number; y: number }>;
    axisLabels: ChartText[];
    polygons: Array<{ points: string; color: string; name: string }>;
  } | null;
  gridLines: Array<{ x1: number; y1: number; x2: number; y2: number }>;
  valueLabels: ChartText[];
  axisLabels: ChartText[];
  legend: Array<{ name: string; color: string }>;
  showLegend: boolean;
  showDataLabels: boolean;
  xAxisTitle?: string;
  yAxisTitle?: string;
}

const MARGIN = { left: 36, right: 22, top: 20, bottom: 34 } as const;

/** 图表调色板：`colors` 配置优先，其次 series.color，最后内置色循环。 */
export function chartColors(element: ChartElement, theme: DeckTheme): string[] {
  return element.data.series.map(
    (series, index) =>
      element.colors?.[index] ?? series.color ?? FALLBACK_CHART_COLORS[index % FALLBACK_CHART_COLORS.length] ?? theme.accent,
  );
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 生成折线路径字符串（M/L）。 */
export function linePath(points: Array<{ x: number; y: number }>): string {
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${round1(point.x)} ${round1(point.y)}`)
    .join(" ");
}

/** 计算雷达图的顶点坐标（index 从 12 点方向顺时针）。 */
export function radarPoint(index: number, count: number, cx: number, cy: number, radius: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, count);
  return { x: round1(cx + radius * Math.cos(angle)), y: round1(cy + radius * Math.sin(angle)) };
}

/** 饼图扇区路径。 */
export function pieSlicePath(cx: number, cy: number, radius: number, start: number, end: number): string {
  const large = end - start > Math.PI ? 1 : 0;
  const x1 = cx + radius * Math.cos(start);
  const y1 = cy + radius * Math.sin(start);
  const x2 = cx + radius * Math.cos(end);
  const y2 = cy + radius * Math.sin(end);
  return `M ${round1(cx)} ${round1(cy)} L ${round1(x1)} ${round1(y1)} A ${radius} ${radius} 0 ${large} 1 ${round1(x2)} ${round1(y2)} Z`;
}

/**
 * 把图表元素转成绘制计划。按数据点绘制：labels 对应 X 位置，
 * series.values 对应 Y 值；散点图用 labels 的索引作为横坐标。
 */
export function chartRenderPlan(element: ChartElement, theme: DeckTheme, width = 640, height = 300): ChartRenderPlan {
  const labels = element.data.labels;
  const series = element.data.series;
  const colors = chartColors(element, theme);
  const showLegend = element.legend ?? series.length > 1;
  const showDataLabels = element.dataLabels === true;
  const plan: ChartRenderPlan = {
    width,
    height,
    chartType: element.chartType,
    empty: !labels.length || !series.length,
    colors,
    lineSeries: [],
    bars: [],
    pieSlices: [],
    dots: [],
    radar: null,
    gridLines: [],
    valueLabels: [],
    axisLabels: [],
    legend: series.map((entry, index) => ({ name: entry.name, color: colors[index] ?? FALLBACK_CHART_COLORS[0] })),
    showLegend,
    showDataLabels,
    ...(element.xAxisTitle ? { xAxisTitle: element.xAxisTitle } : {}),
    ...(element.yAxisTitle ? { yAxisTitle: element.yAxisTitle } : {}),
  };
  if (plan.empty) return plan;

  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const originY = MARGIN.top + plotH;
  const values = series.flatMap((entry) => entry.values);
  const max = Math.max(1, ...values.map((value) => Math.abs(value)));
  const valueY = (value: number): number => originY - (Math.abs(value) / max) * plotH;

  // X 轴标签（散点图 / 柱 / 折线 / 面积 / 组合共用）。
  labels.forEach((label, index) => {
    plan.axisLabels.push({
      x: round1(MARGIN.left + (plotW / Math.max(1, labels.length - 1)) * index),
      y: height - 10,
      text: label.slice(0, 10),
      color: theme.textColor,
      anchor: "middle",
    });
  });

  if (element.chartType === "pie") {
    const first = series[0]?.values ?? [];
    const total = first.reduce((sum, value) => sum + Math.max(0, value), 0) || 1;
    const radius = Math.min(plotW, plotH) / 2 - 4;
    const cx = MARGIN.left + plotW / 2;
    const cy = MARGIN.top + plotH / 2;
    let angle = -Math.PI / 2;
    first.forEach((value, index) => {
      const portion = (Math.max(0, value) / total) * Math.PI * 2;
      const end = angle + portion;
      const mid = angle + portion / 2;
      plan.pieSlices.push({
        d: pieSlicePath(cx, cy, radius, angle, end),
        color: colors[index % colors.length] ?? FALLBACK_CHART_COLORS[0],
        value,
        labelX: round1(cx + radius * 0.62 * Math.cos(mid)),
        labelY: round1(cy + radius * 0.62 * Math.sin(mid)),
      });
      angle = end;
    });
    plan.axisLabels = [];
    return plan;
  }

  if (element.chartType === "radar") {
    const cx = width / 2;
    const cy = MARGIN.top + plotH / 2 + 2;
    const radius = Math.min(plotW, plotH) / 2 - 14;
    const count = labels.length;
    const rings = [0.33, 0.66, 1].map((ratio) =>
      labels
        .map((_, index) => {
          const point = radarPoint(index, count, cx, cy, radius * ratio);
          return `${point.x},${point.y}`;
        })
        .join(" "),
    );
    const spokes = labels.map((_, index) => radarPoint(index, count, cx, cy, radius));
    const axisLabels = labels.map((label, index) => {
      const point = radarPoint(index, count, cx, cy, radius * 1.16);
      return { x: point.x, y: point.y, text: label.slice(0, 8), color: theme.textColor, anchor: "middle" as const };
    });
    const polygons = series.map((entry, seriesIndex) => {
      const points = labels.map((_, index) => radarPoint(index, count, cx, cy, (Math.abs(entry.values[index] ?? 0) / max) * radius));
      if (showDataLabels) {
        points.forEach((point, index) => {
          plan.valueLabels.push({
            x: point.x,
            y: round1(point.y - 4),
            text: String(entry.values[index] ?? ""),
            color: colors[seriesIndex] ?? FALLBACK_CHART_COLORS[0],
            anchor: "middle",
          });
        });
      }
      return { points: points.map((point) => `${point.x},${point.y}`).join(" "), color: colors[seriesIndex] ?? FALLBACK_CHART_COLORS[0], name: entry.name };
    });
    plan.radar = { cx, cy, radius, rings, spokes, axisLabels, polygons };
    plan.axisLabels = [];
    return plan;
  }

  if (element.chartType === "scatter") {
    for (const ratio of [0, 0.5, 1]) {
      plan.gridLines.push({ x1: MARGIN.left, y1: round1(originY - plotH * ratio), x2: MARGIN.left + plotW, y2: round1(originY - plotH * ratio) });
    }
    const step = plotW / Math.max(1, labels.length - 1);
    series.forEach((entry, seriesIndex) => {
      entry.values.forEach((value, index) => {
        const x = MARGIN.left + index * step;
        const y = valueY(value);
        plan.dots.push({ cx: round1(x), cy: round1(y), r: 4.5, color: colors[seriesIndex] ?? FALLBACK_CHART_COLORS[0], value });
        if (showDataLabels) {
          plan.valueLabels.push({ x: round1(x), y: round1(y - 9), text: String(value), color: theme.textColor, anchor: "middle" });
        }
      });
    });
    return plan;
  }

  const step = plotW / Math.max(1, labels.length - 1);
  series.forEach((entry, seriesIndex) => {
    const color = colors[seriesIndex] ?? FALLBACK_CHART_COLORS[0];
    const points: ChartPoint[] = entry.values.map((value, index) => ({
      x: round1(MARGIN.left + index * step),
      y: round1(valueY(value)),
      value,
      label: labels[index] ?? "",
    }));
    const isComboBar = element.chartType === "combo" && seriesIndex === 0;
    if (element.chartType === "bar" || isComboBar) {
      const barWidth = Math.max(4, (plotW / labels.length) * (element.chartType === "combo" ? 0.48 : 0.56));
      entry.values.forEach((value, index) => {
        const x = MARGIN.left + (plotW / labels.length) * (index + (element.chartType === "combo" ? 0.26 : 0.22));
        const height = (Math.abs(value) / max) * plotH;
        plan.bars.push({ x: round1(x), y: round1(originY - height), w: round1(barWidth), h: round1(height), color, value });
        if (showDataLabels) {
          plan.valueLabels.push({ x: round1(x + barWidth / 2), y: round1(originY - height - 5), text: String(value), color: theme.textColor, anchor: "middle" });
        }
      });
      return;
    }
    plan.lineSeries.push({ name: entry.name, color, points, path: linePath(points) });
    if (showDataLabels) {
      points.forEach((point) => {
        plan.valueLabels.push({ x: point.x, y: round1(point.y - 6), text: String(point.value), color: theme.textColor, anchor: "middle" });
      });
    }
  });

  if (element.chartType !== "combo") {
    for (const ratio of [0, 0.5, 1]) {
      plan.gridLines.push({ x1: MARGIN.left, y1: round1(originY - plotH * ratio), x2: MARGIN.left + plotW, y2: round1(originY - plotH * ratio) });
    }
  }
  return plan;
}

/** 面积图填充路径（折线 + 底部闭合；仅 area 类型有值）。 */
export function chartAreaPath(series: ChartSeriesGeometry, plan: ChartRenderPlan): string | undefined {
  if (plan.chartType !== "area" || !series.points.length) return undefined;
  const first = series.points[0];
  const last = series.points[series.points.length - 1];
  const bottom = MARGIN.top + (plan.height - MARGIN.top - MARGIN.bottom);
  return `${series.path} L ${round1(last.x)} ${round1(bottom)} L ${round1(first.x)} ${round1(bottom)} Z`;
}

/** 图表摘要（属性面板 / 状态栏 / 工具输出）。 */
export function chartSummary(element: ChartElement): string {
  const series = element.data.series.length;
  const config: string[] = [];
  if (element.legend !== undefined) config.push(element.legend ? "显示图例" : "隐藏图例");
  if (element.dataLabels) config.push("数值标签");
  const extra = config.length ? `，${config.join("、")}` : "";
  return `${chartTypeLabel(element.chartType)}（${series} 个系列${extra}）`;
}
