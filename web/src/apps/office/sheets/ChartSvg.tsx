/**
 * 在线表格 - 图表 SVG 渲染（Batch 2）。
 *
 * 支持 8 种类型：条形图（横向 bar）、柱状图（column）、折线、面积、饼图、散点、
 * 雷达、组合图（首个系列画柱、其余画线）。支持标题/图例/数据标签/自定义配色/
 * 轴标题/堆叠等配置；全部用原生 SVG 自绘，不引入图表库。
 */
import { useId, type ReactElement } from "react";
import {
  CHART_PALETTE,
  chartAxisScale,
  chartDataTable,
  chartLabelText,
  chartPalette,
  chartTrendlineLabel,
  comboSeriesRoles,
  fitTrendline,
  funnelSegments,
  gaugeGeometry,
  radarPoints,
  treemapRects,
  bubbleLayout,
  waterfallBars,
  bulletRows,
  heatmapGrid,
  type ChartData,
  type ChartDataTable,
  type TrendlineFit,
} from "./utils";
import type { ChartDef, ChartTrendline } from "./types";

interface ChartSvgProps {
  chart: ChartDef;
  data: ChartData;
}

function formatTick(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  if (abs >= 100) return String(Math.round(value));
  if (abs >= 1) return String(Math.round(value * 10) / 10);
  return String(Math.round(value * 100) / 100);
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

/** 刻度线数值列表（Batch 9 的气泡/瀑布/子弹图复用 nice 刻度）。 */
function scaleTicks(min: number, max: number, count = 5): { min: number; max: number; step: number; ticks: number[] } {
  const scale = chartAxisScale(min, max, count);
  const ticks: number[] = [];
  for (let value = scale.min; value <= scale.max + scale.step / 2; value += scale.step) ticks.push(value);
  return { ...scale, ticks };
}

/** 瀑布图正/负增量配色（起止/合计柱沿用系列调色板）。 */
const WATERFALL_INCREASE_COLOR = "#00b96b";
const WATERFALL_DECREASE_COLOR = "#e06666";

/** Batch 7：图表数据表行高 / 表头高（像素，SVG 坐标系）。 */
const DATA_TABLE_ROW_HEIGHT = 14;
const DATA_TABLE_HEAD_HEIGHT = 18;

/** 数据表需要的总高度（无数据时返回 0）。 */
function dataTableHeight(table: ChartDataTable | null): number {
  if (!table || !table.rows.length) return 0;
  return DATA_TABLE_HEAD_HEIGHT + table.rows.length * DATA_TABLE_ROW_HEIGHT + 4;
}

/** Batch 7：图表下方的紧凑数据表（标签列 + 各系列值）。 */
function ChartDataTableView({
  table,
  x,
  y,
  width,
}: {
  table: ChartDataTable;
  x: number;
  y: number;
  width: number;
}): ReactElement {
  const tableWidth = Math.max(80, width);
  const valueColumns = Math.max(0, table.headers.length - 1);
  const labelWidth = Math.min(120, Math.max(60, tableWidth * 0.3));
  const valueWidth = valueColumns > 0 ? (tableWidth - labelWidth) / valueColumns : 0;
  const columnX = (index: number): number =>
    index === 0 ? x + 6 : x + labelWidth + valueWidth * (index - 1) + valueWidth / 2;
  const anchor = (index: number): "start" | "middle" => (index === 0 ? "start" : "middle");
  return (
    <g className="sh-chart-datatable" data-testid="chart-data-table">
      <rect
        x={x}
        y={y}
        width={tableWidth}
        height={DATA_TABLE_HEAD_HEIGHT + table.rows.length * DATA_TABLE_ROW_HEIGHT + 4}
        rx={4}
        className="sh-chart-datatable-bg"
      />
      {table.headers.map((header, index) => (
        <text
          key={`dt-head-${index}`}
          x={columnX(index)}
          y={y + 12}
          textAnchor={anchor(index)}
          className="sh-chart-datatable-head"
        >
          {truncate(header, index === 0 ? 10 : 8)}
        </text>
      ))}
      <line
        x1={x + 4}
        x2={x + tableWidth - 4}
        y1={y + DATA_TABLE_HEAD_HEIGHT - 3}
        y2={y + DATA_TABLE_HEAD_HEIGHT - 3}
        className="sh-chart-datatable-line"
      />
      {table.rows.map((row, rowIndex) => (
        <g key={`dt-row-${rowIndex}`}>
          {row.map((cell, cellIndex) => (
            <text
              key={`dt-cell-${rowIndex}-${cellIndex}`}
              x={columnX(cellIndex)}
              y={y + DATA_TABLE_HEAD_HEIGHT + (rowIndex + 1) * DATA_TABLE_ROW_HEIGHT - 4}
              textAnchor={anchor(cellIndex)}
              className="sh-chart-datatable-cell"
            >
              {truncate(cell, cellIndex === 0 ? 10 : 8)}
            </text>
          ))}
        </g>
      ))}
      {table.truncated ? (
        <text x={x + tableWidth - 6} y={y + 12} textAnchor="end" className="sh-chart-datatable-cell">
          …
        </text>
      ) : null}
    </g>
  );
}

/**
 * Batch 7/14：趋势线拟合（纯函数在 utils#fitTrendline）：把系列值转成数据坐标点。
 * 分类轴图表的 x 用分类下标；散点图由调用方传入真实 x 值。
 */
function trendlineFitOf(
  values: readonly number[],
  trendline: ChartTrendline,
  xs?: readonly number[],
): TrendlineFit {
  const points = values.map((y, index) => ({ x: xs?.[index] ?? index, y }));
  const argument = trendline.type === "movingAverage" ? trendline.period : trendline.order;
  return fitTrendline(points, trendline.type as Exclude<ChartTrendline["type"], "none">, argument);
}

export function ChartSvg({ chart, data }: ChartSvgProps) {
  const clipId = useId().replace(/:/g, "");
  const width = chart.w;
  const height = chart.h;
  const labels = data.labels;
  const series = data.series;
  const hasData = series.length > 0 && labels.length > 0;
  // Batch 7：数据表在图表下方占位（压缩绘图区），趋势线按类型选择支持范围。
  const table = chart.showDataTable === true && hasData ? chartDataTable(data, { maxRows: 6 }) : null;
  const tableReserve = dataTableHeight(table);
  const trendline = chart.trendline && chart.trendline.type !== "none" ? chart.trendline : undefined;
  const supportsTrendline =
    trendline !== undefined &&
    ["bar", "column", "line", "area", "scatter", "combo"].includes(chart.type);
  // Batch 14：先算一遍拟合（每个系列独立），供 SVG 绘制 + 图例/提示共用。
  const scatterXValues = chart.type === "scatter" ? (series[0]?.values ?? []) : [];
  const scatterYSeries = chart.type === "scatter" ? (series.length > 1 ? series.slice(1) : series) : [];
  const categoricalTrendlineFits: TrendlineFit[] =
    supportsTrendline && trendline && chart.type !== "scatter"
      ? series.slice(0, 8).map((entry) => trendlineFitOf(entry.values, trendline))
      : [];
  const scatterTrendlineFits: TrendlineFit[] =
    supportsTrendline && trendline && chart.type === "scatter" && trendline.type !== "movingAverage"
      ? scatterYSeries
          .slice(0, 8)
          .map((entry) => trendlineFitOf(entry.values, trendline, scatterXValues))
      : [];
  const allTrendlineFits = chart.type === "scatter" ? scatterTrendlineFits : categoricalTrendlineFits;
  const trendlineWarning = [
    ...new Set(allTrendlineFits.map((fit) => fit.warning).filter((warning): warning is string => Boolean(warning))),
  ][0];
  const trendlineR2 = allTrendlineFits.find(
    (fit) => fit.r2 !== undefined && fit.type !== "movingAverage",
  )?.r2;
  const trendlineFallback = allTrendlineFits.some((fit) => fit.fallback);
  const trendlineLabel = supportsTrendline
    ? trendlineFallback
      ? "趋势线（已退回线性）"
      : chartTrendlineLabel(trendline)
    : undefined;
  const trendlineNote = supportsTrendline ? (
    <>
      {trendlineWarning ? (
        <text
          x={width - 12}
          y={chart.title ? 34 : 16}
          textAnchor="end"
          className="sh-chart-trendline-note"
          data-testid="chart-trendline-warning"
        >
          {truncate(trendlineWarning, 46)}
        </text>
      ) : null}
      {trendlineR2 !== undefined ? (
        <text
          x={width - 12}
          y={trendlineWarning ? (chart.title ? 48 : 30) : chart.title ? 34 : 16}
          textAnchor="end"
          className="sh-chart-trendline-note"
          data-testid="chart-trendline-r2"
        >
          {`${chartTrendlineLabel(trendline) ?? "趋势线"} · R²=${trendlineR2.toFixed(3)}`}
        </text>
      ) : null}
    </>
  ) : null;
  const baseBottom = chart.xAxisTitle ? 46 : 32;
  const padding = {
    top: chart.title ? 44 : 30,
    right: 16,
    bottom: baseBottom + (tableReserve ? tableReserve + 6 : 0),
    left: chart.yAxisTitle ? 62 : 48,
  };
  const plotWidth = Math.max(20, width - padding.left - padding.right);
  const plotHeight = Math.max(20, height - padding.top - padding.bottom);
  const showLegend = chart.legend !== false && series.length > 0;
  const showDataLabels = chart.dataLabels === true;
  const tableElement = table ? (
    <ChartDataTableView table={table} x={12} y={height - tableReserve - 2} width={width - 24} />
  ) : null;

  const title = chart.title ? (
    <text x={12} y={20} className="sh-chart-title">
      {chart.title}
    </text>
  ) : null;

  /** 图例项：各系列 + 趋势线（虚线样式，仅支持趋势线的图表显示）。 */
  const legendEntries: Array<{ label: string; color: string; dashed?: boolean }> = [
    ...series.slice(0, 8).map((entry, index) => ({ label: entry.name, color: chartPalette(chart, index) })),
    ...(trendlineLabel
      ? [{ label: trendlineLabel, color: trendline?.color || "var(--ink-3)", dashed: true }]
      : []),
  ];

  const legend =
    showLegend && legendEntries.length ? (
      <g transform={`translate(${padding.left}, ${chart.title ? 34 : 20})`}>
        {legendEntries.map((entry, index) => (
          <g key={`legend-${index}`} transform={`translate(${index * 86}, 0)`}>
            {entry.dashed ? (
              <line x1={0} x2={10} y1={-3} y2={-3} stroke={entry.color} strokeWidth={2} strokeDasharray="4 3" />
            ) : (
              <rect width={8} height={8} y={-7} rx={2} fill={entry.color} />
            )}
            <text x={12} y={0} className="sh-chart-legend">
              {truncate(entry.label, 10)}
            </text>
          </g>
        ))}
      </g>
    ) : null;

  const xAxisTitle = chart.xAxisTitle ? (
    <text x={padding.left + plotWidth / 2} y={height - 8} textAnchor="middle" className="sh-chart-legend">
      {chart.xAxisTitle}
    </text>
  ) : null;
  const yAxisTitle = chart.yAxisTitle ? (
    <text
      transform={`translate(14, ${padding.top + plotHeight / 2}) rotate(-90)`}
      textAnchor="middle"
      className="sh-chart-legend"
    >
      {chart.yAxisTitle}
    </text>
  ) : null;

  if (!hasData) {
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label="空图表">
        {title}
        {xAxisTitle}
        {yAxisTitle}
        <text x={width / 2} y={height / 2} textAnchor="middle" className="sh-chart-empty">
          选择有数值的区域作为数据源
        </text>
      </svg>
    );
  }

  // ------------------------------------------------------------------ 饼图
  if (chart.type === "pie") {
    const values = series[0]?.values ?? [];
    const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
    const contentHeight = Math.max(60, height - tableReserve);
    const cx = width / 2;
    const cy = contentHeight / 2 + 8;
    const radius = Math.max(20, Math.min(width, contentHeight) / 2 - 56);
    let angle = -Math.PI / 2;
    const slices = values.map((value, index) => {
      const portion = total > 0 ? Math.max(0, value) / total : 0;
      const sweep = portion * Math.PI * 2;
      const start = angle;
      const end = angle + sweep;
      angle = end;
      const largeArc = sweep > Math.PI ? 1 : 0;
      const x1 = cx + radius * Math.cos(start);
      const y1 = cy + radius * Math.sin(start);
      const x2 = cx + radius * Math.cos(end);
      const y2 = cy + radius * Math.sin(end);
      const path =
        portion >= 0.9999
          ? `M ${cx - radius} ${cy} A ${radius} ${radius} 0 1 1 ${cx + radius} ${cy} A ${radius} ${radius} 0 1 1 ${cx - radius} ${cy}`
          : `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
      const midAngle = start + sweep / 2;
      return {
        path,
        color: chartPalette(chart, index),
        label: labels[index] ?? `第 ${index + 1} 项`,
        portion,
        labelX: cx + Math.cos(midAngle) * radius * 0.66,
        labelY: cy + Math.sin(midAngle) * radius * 0.66,
      };
    });
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "饼图"}>
        {title}
        {slices.map((slice, index) => (
          <path key={index} d={slice.path} fill={slice.color} stroke="var(--surface)" strokeWidth={1}>
            <title>{`${slice.label}: ${formatTick(slice.portion * 100)}%`}</title>
          </path>
        ))}
        {showDataLabels &&
          slices.slice(0, 12).map((slice, index) => (
            <text
              key={`pie-label-${index}`}
              x={slice.labelX}
              y={slice.labelY}
              textAnchor="middle"
              className="sh-chart-datalabel"
              fill="#fff"
            >
              {slice.portion >= 0.04 ? `${formatTick(slice.portion * 100)}%` : ""}
            </text>
          ))}
        {showLegend && (
          <g transform={`translate(${cx + radius + 14}, ${cy - Math.min(60, slices.length * 9)})`}>
            {slices.slice(0, 8).map((slice, index) => (
              <g key={index} transform={`translate(0, ${index * 18})`}>
                <rect width={9} height={9} rx={2} y={-8} fill={slice.color} />
                <text x={14} y={0} className="sh-chart-legend">
                  {truncate(slice.label, 10)}
                </text>
              </g>
            ))}
          </g>
        )}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------------------------ 雷达图
  if (chart.type === "radar") {
    const cx = width / 2;
    const cy = height / 2 + 6;
    const radius = Math.max(20, Math.min(plotWidth, plotHeight) / 2 - 18);
    const maxValue = Math.max(1, ...series.flatMap((entry) => entry.values.map((value) => Math.abs(value))));
    const count = labels.length;
    const rings = [0.25, 0.5, 0.75, 1];
    const axisPoints = radarPoints(new Array(count).fill(maxValue), maxValue, cx, cy, radius);
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "雷达图"}>
        {title}
        {rings.map((ring, index) => (
          <polygon
            key={`ring-${index}`}
            points={radarPoints(new Array(count).fill(maxValue * ring), maxValue, cx, cy, radius)
              .map((point) => `${point.x},${point.y}`)
              .join(" ")}
            fill="none"
            className="sh-chart-grid"
          />
        ))}
        {axisPoints.map((point, index) => (
          <line key={`axis-${index}`} x1={cx} y1={cy} x2={point.x} y2={point.y} className="sh-chart-grid" />
        ))}
        {series.slice(0, 6).map((entry, seriesIndex) => {
          const points = radarPoints(
            entry.values.slice(0, count).concat(new Array(Math.max(0, count - entry.values.length)).fill(0)),
            maxValue,
            cx,
            cy,
            radius,
          );
          return (
            <g key={`radar-${seriesIndex}`}>
              <polygon
                points={points.map((point) => `${point.x},${point.y}`).join(" ")}
                fill={chartPalette(chart, seriesIndex)}
                fillOpacity={0.16}
                stroke={chartPalette(chart, seriesIndex)}
                strokeWidth={2}
              />
              {points.map((point, index) => (
                <circle key={`radar-dot-${seriesIndex}-${index}`} cx={point.x} cy={point.y} r={2.6} fill={chartPalette(chart, seriesIndex)}>
                  <title>{`${labels[index] ?? ""} / ${entry.name}: ${entry.values[index] ?? 0}`}</title>
                </circle>
              ))}
              {showDataLabels &&
                points.map((point, index) => (
                  <text
                    key={`radar-label-${seriesIndex}-${index}`}
                    x={point.x}
                    y={point.y - 6}
                    textAnchor="middle"
                    className="sh-chart-datalabel"
                  >
                    {chartLabelText(entry.values[index] ?? 0)}
                  </text>
                ))}
            </g>
          );
        })}
        {labels.map((label, index) => {
          const angle = -Math.PI / 2 + (Math.PI * 2 * index) / Math.max(1, count);
          return (
            <text
              key={`radar-axis-label-${index}`}
              x={cx + Math.cos(angle) * (radius + 14)}
              y={cy + Math.sin(angle) * (radius + 14)}
              textAnchor="middle"
              className="sh-chart-axis"
            >
              {truncate(label, 6)}
            </text>
          );
        })}
        {legend}
        {xAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------------- 散点图
  if (chart.type === "scatter") {
    const xValues = series[0]?.values ?? [];
    const ySeries = series.length > 1 ? series.slice(1) : series;
    const allY = ySeries.flatMap((entry) => entry.values);
    const scaleY = chartAxisScale(Math.min(0, ...allY), Math.max(0, ...allY), 5);
    const xMax = Math.max(1, ...xValues.map((value) => Math.abs(value)));
    const yOf = (value: number): number =>
      padding.top + plotHeight - ((value - scaleY.min) / Math.max(1e-9, scaleY.max - scaleY.min)) * plotHeight;
    const xOf = (value: number): number => padding.left + (Math.abs(value) / xMax) * plotWidth;
    const ticks: ReactElement[] = [];
    for (let value = scaleY.min; value <= scaleY.max + scaleY.step / 2; value += scaleY.step) {
      ticks.push(
        <g key={`scatter-tick-${value}`}>
          <line x1={padding.left} x2={padding.left + plotWidth} y1={yOf(value)} y2={yOf(value)} className="sh-chart-grid" />
          <text x={padding.left - 8} y={yOf(value) + 3.5} textAnchor="end" className="sh-chart-axis">
            {formatTick(value)}
          </text>
        </g>,
      );
    }
    // Batch 7/14：散点图趋势线（x 轴取第一个系列；linear/多项式/指数/对数均可，移动平均不适用）。
    const scatterTrendlines: ReactElement[] = [];
    if (supportsTrendline && trendline && trendline.type !== "movingAverage") {
      scatterTrendlineFits.forEach((fit, seriesIndex) => {
        if (!fit.fn || fit.points.length < 2) return;
        const color = trendline.color || chartPalette(chart, seriesIndex);
        scatterTrendlines.push(
          <polyline
            key={`scatter-trend-${seriesIndex}`}
            points={fit.points.map((point) => `${xOf(point.x)},${yOf(point.y)}`).join(" ")}
            fill="none"
            stroke={color}
            strokeWidth={1.6}
            strokeDasharray="6 4"
            strokeLinejoin="round"
            className="sh-chart-trendline"
          >
            <title>{`${chartTrendlineLabel(trendline) ?? "趋势线"}：${ySeries[seriesIndex]?.name ?? `系列 ${seriesIndex + 1}`}`}</title>
          </polyline>,
        );
      });
    }
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "散点图"}>
        {title}
        {trendlineNote}
        {ticks}
        {scatterTrendlines}
        {ySeries.slice(0, 8).flatMap((entry, seriesIndex) =>
          entry.values.map((value, index) => {
            const xValue = xValues[index] ?? index + 1;
            return (
              <g key={`scatter-${seriesIndex}-${index}`}>
                <circle cx={xOf(xValue)} cy={yOf(value)} r={4} fill={chartPalette(chart, seriesIndex)} opacity={0.85}>
                  <title>{`(${xValue}, ${value})`}</title>
                </circle>
                {showDataLabels && (
                  <text x={xOf(xValue)} y={yOf(value) - 7} textAnchor="middle" className="sh-chart-datalabel">
                    {chartLabelText(value)}
                  </text>
                )}
              </g>
            );
          }),
        )}
        {legend}
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 4：漏斗图
  if (chart.type === "funnel") {
    const segments = funnelSegments(labels, series[0]?.values ?? []);
    const cx = padding.left + plotWidth / 2;
    const maxWidth = plotWidth * 0.86;
    const segmentHeight = plotHeight / Math.max(1, segments.length);
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "漏斗图"}>
        {title}
        {segments.map((segment) => {
          const topWidth = Math.max(2, segment.ratio * maxWidth);
          const bottomWidth = Math.max(2, segment.bottomRatio * maxWidth);
          const y = padding.top + segment.index * segmentHeight;
          const points = [
            `${cx - topWidth / 2},${y}`,
            `${cx + topWidth / 2},${y}`,
            `${cx + bottomWidth / 2},${y + segmentHeight}`,
            `${cx - bottomWidth / 2},${y + segmentHeight}`,
          ].join(" ");
          return (
            <g key={`funnel-${segment.index}`}>
              <polygon points={points} fill={chartPalette(chart, segment.sourceIndex)} opacity={0.9}>
                <title>{`${segment.label}: ${chartLabelText(segment.value)}`}</title>
              </polygon>
              {segmentHeight >= 16 && (
                <text
                  x={cx}
                  y={y + segmentHeight / 2 + 3}
                  textAnchor="middle"
                  className="sh-chart-datalabel"
                  fill="#fff"
                >
                  {truncate(`${segment.label} ${chartLabelText(segment.value)}`, Math.max(6, Math.floor(maxWidth / 12)))}
                </text>
              )}
            </g>
          );
        })}
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 4：仪表盘
  if (chart.type === "gauge") {
    const gaugeValue = series[0]?.values[0] ?? 0;
    const maxAbs = Math.max(1, ...series.flatMap((entry) => entry.values.map((value) => Math.abs(value))));
    const scale = chartAxisScale(0, maxAbs, 5);
    const cx = padding.left + plotWidth / 2;
    const cy = padding.top + plotHeight * 0.62;
    const radius = Math.max(24, Math.min(plotWidth / 2, plotHeight * 0.72) - 14);
    const geometry = gaugeGeometry(gaugeValue, 0, scale.max, cx, cy, radius, 5);
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "仪表盘"}>
        {title}
        <path
          d={`M ${geometry.arcStart.x} ${geometry.arcStart.y} A ${radius} ${radius} 0 0 1 ${geometry.arcEnd.x} ${geometry.arcEnd.y}`}
          fill="none"
          className="sh-chart-grid"
          strokeWidth={10}
          strokeLinecap="round"
        />
        {geometry.ticks.map((tick, index) => {
          const innerX = cx + Math.cos(geometry.startAngle + (Math.PI * tick.ratio)) * radius * 0.88;
          const innerY = cy + Math.sin(geometry.startAngle + (Math.PI * tick.ratio)) * radius * 0.88;
          return (
            <g key={`gauge-tick-${index}`}>
              <line x1={innerX} y1={innerY} x2={tick.x} y2={tick.y} className="sh-chart-axis-line" />
              <text x={tick.labelX} y={tick.labelY} textAnchor="middle" className="sh-chart-axis">
                {formatTick(tick.value)}
              </text>
            </g>
          );
        })}
        <line
          x1={geometry.needle.x1}
          y1={geometry.needle.y1}
          x2={geometry.needle.x2}
          y2={geometry.needle.y2}
          stroke={chartPalette(chart, 0)}
          strokeWidth={3}
          strokeLinecap="round"
        >
          <title>{`指针：${chartLabelText(gaugeValue)}`}</title>
        </line>
        <circle cx={cx} cy={cy} r={5} fill={chartPalette(chart, 0)} />
        <text x={cx} y={cy + 26} textAnchor="middle" className="sh-chart-datalabel">
          {chartLabelText(gaugeValue)}
        </text>
        {(showDataLabels || chart.legend !== false) && series[0] && (
          <text x={cx} y={cy + 44} textAnchor="middle" className="sh-chart-legend">
            {truncate(series[0].name, 16)}
          </text>
        )}
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 4：树状图
  if (chart.type === "treemap") {
    const values = series[0]?.values ?? [];
    const rects = treemapRects(
      labels.map((label, index) => ({ label, value: values[index] ?? 0 })),
      plotWidth,
      plotHeight,
      padding.left,
      padding.top,
    );
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "树状图"}>
        {title}
        {rects.map((rect) => (
          <g key={`treemap-${rect.colorIndex}`}>
            <rect
              x={rect.x + 1}
              y={rect.y + 1}
              width={Math.max(1, rect.w - 2)}
              height={Math.max(1, rect.h - 2)}
              fill={chartPalette(chart, rect.colorIndex)}
              opacity={0.88}
              rx={2}
            >
              <title>{`${rect.label}: ${chartLabelText(rect.value)}`}</title>
            </rect>
            {rect.w >= 44 && rect.h >= 22 && (
              <text x={rect.x + 6} y={rect.y + 16} className="sh-chart-datalabel" fill="#fff">
                {truncate(rect.label, Math.floor(rect.w / 10))}
              </text>
            )}
            {(showDataLabels || rect.w >= 60) && rect.w >= 44 && rect.h >= 34 && (
              <text x={rect.x + 6} y={rect.y + 30} className="sh-chart-datalabel" fill="#fff">
                {chartLabelText(rect.value)}
              </text>
            )}
          </g>
        ))}
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 9：气泡图
  if (chart.type === "bubble") {
    const layout = bubbleLayout(data, {
      left: padding.left,
      top: padding.top,
      width: plotWidth,
      height: plotHeight,
    });
    const xAxis = scaleTicks(layout.xMin, layout.xMax, 5);
    const yAxis = scaleTicks(layout.yMin, layout.yMax, 5);
    const xOf = (value: number): number =>
      padding.left + ((value - layout.xMin) / (layout.xMax - layout.xMin || 1)) * plotWidth;
    const yOf = (value: number): number =>
      padding.top + plotHeight - ((value - layout.yMin) / (layout.yMax - layout.yMin || 1)) * plotHeight;
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "气泡图"}>
        {title}
        {legend}
        <g data-testid="chart-bubble">
          {yAxis.ticks.map((value, index) => (
            <g key={`bubble-y-${index}`}>
              <line
                x1={padding.left}
                x2={padding.left + plotWidth}
                y1={yOf(value)}
                y2={yOf(value)}
                className="sh-chart-grid"
              />
              <text x={padding.left - 8} y={yOf(value) + 3.5} textAnchor="end" className="sh-chart-axis">
                {formatTick(value)}
              </text>
            </g>
          ))}
          {xAxis.ticks.map((value, index) => (
            <text
              key={`bubble-x-${index}`}
              x={xOf(value)}
              y={padding.top + plotHeight + 16}
              textAnchor="middle"
              className="sh-chart-axis"
            >
              {formatTick(value)}
            </text>
          ))}
          <line
            x1={padding.left}
            x2={padding.left + plotWidth}
            y1={yOf(0)}
            y2={yOf(0)}
            className="sh-chart-axis-line"
          />
          <line
            x1={xOf(0)}
            x2={xOf(0)}
            y1={padding.top}
            y2={padding.top + plotHeight}
            className="sh-chart-axis-line"
          />
        </g>
        {!layout.points.length ? (
          <text x={width / 2} y={height / 2} textAnchor="middle" className="sh-chart-empty">
            气泡图需要 3 列数值（X / Y / 大小）
          </text>
        ) : (
          layout.points.map((point) => (
            <g key={`bubble-${point.index}`}>
              <circle
                cx={point.cx}
                cy={point.cy}
                r={point.r}
                fill={chartPalette(chart, point.colorIndex)}
                opacity={0.78}
                stroke={chartPalette(chart, point.colorIndex)}
                strokeWidth={1}
              >
                <title>{`${point.label}：X=${chartLabelText(point.xValue)}，Y=${chartLabelText(point.yValue)}，大小=${chartLabelText(point.sizeValue)}`}</title>
              </circle>
              {showDataLabels && point.r >= 8 && (
                <text x={point.cx} y={point.cy + 3.5} textAnchor="middle" className="sh-chart-datalabel">
                  {chartLabelText(point.yValue)}
                </text>
              )}
            </g>
          ))
        )}
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 9：瀑布图
  if (chart.type === "waterfall") {
    const bars = waterfallBars(labels, series[0]?.values ?? []);
    if (!bars.length) {
      return (
        <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "瀑布图"}>
          {title}
          <text x={width / 2} y={height / 2} textAnchor="middle" className="sh-chart-empty">
            选择有数值的区域作为数据源
          </text>
        </svg>
      );
    }
    const scale = scaleTicks(
      Math.min(0, ...bars.flatMap((bar) => [bar.start, bar.end])),
      Math.max(0, ...bars.flatMap((bar) => [bar.start, bar.end])),
      5,
    );
    const yOf = (value: number): number =>
      padding.top + plotHeight - ((value - scale.min) / (scale.max - scale.min || 1)) * plotHeight;
    const groupWidth = plotWidth / Math.max(1, bars.length);
    const barWidth = Math.max(2, groupWidth * 0.62);
    const colorOf = (bar: (typeof bars)[number]): string => {
      if (bar.kind === "increase") return WATERFALL_INCREASE_COLOR;
      if (bar.kind === "decrease") return WATERFALL_DECREASE_COLOR;
      return chartPalette(chart, 0);
    };
    const xCenterOf = (index: number): number => padding.left + groupWidth * (index + 0.5);
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "瀑布图"}>
        {title}
        {legend}
        <g data-testid="chart-waterfall">
          {scale.ticks.map((value, index) => (
            <g key={`wf-tick-${index}`}>
              <line x1={padding.left} x2={padding.left + plotWidth} y1={yOf(value)} y2={yOf(value)} className="sh-chart-grid" />
              <text x={padding.left - 8} y={yOf(value) + 3.5} textAnchor="end" className="sh-chart-axis">
                {formatTick(value)}
              </text>
            </g>
          ))}
          {/* Batch 9：柱间连接线（连接上一柱终点与下一柱起点） */}
          {bars.slice(1).map((bar, index) => {
            const previous = bars[index];
            const x1 = xCenterOf(index) + barWidth / 2;
            const x2 = xCenterOf(index + 1) - barWidth / 2;
            return (
              <line
                key={`wf-connector-${index}`}
                x1={x1}
                x2={x2}
                y1={yOf(previous.end)}
                y2={yOf(bar.start)}
                className="sh-chart-connector"
              />
            );
          })}
          {bars.map((bar) => {
            const top = yOf(Math.max(bar.start, bar.end));
            const bottom = yOf(Math.min(bar.start, bar.end));
            return (
              <rect
                key={`wf-bar-${bar.index}`}
                x={xCenterOf(bar.index) - barWidth / 2}
                y={top}
                width={barWidth}
                height={Math.max(1, bottom - top)}
                fill={colorOf(bar)}
                rx={2}
                data-kind={bar.kind}
              >
                <title>{`${bar.label}：${chartLabelText(bar.value)}（累计 ${chartLabelText(bar.end)}）`}</title>
              </rect>
            );
          })}
        </g>
        {bars.map((bar) =>
          showDataLabels || bar.kind === "total" ? (
            <text
              key={`wf-label-${bar.index}`}
              x={xCenterOf(bar.index)}
              y={yOf(Math.max(bar.start, bar.end)) - 5}
              textAnchor="middle"
              className="sh-chart-datalabel"
            >
              {chartLabelText(bar.value)}
            </text>
          ) : null,
        )}
        {bars.map((bar, index) =>
          index % Math.max(1, Math.ceil(bars.length / Math.max(2, Math.floor(plotWidth / 64)))) === 0 ? (
            <text
              key={`wf-cat-${bar.index}`}
              x={xCenterOf(index)}
              y={padding.top + plotHeight + 16}
              textAnchor="middle"
              className="sh-chart-axis"
            >
              {truncate(bar.label, 8)}
            </text>
          ) : null,
        )}
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 9：子弹图
  if (chart.type === "bullet") {
    const { rows: bullet } = bulletRows(data);
    if (!bullet.length) {
      return (
        <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "子弹图"}>
          {title}
          <text x={width / 2} y={height / 2} textAnchor="middle" className="sh-chart-empty">
            选择有数值的区域作为数据源（实际 + 目标两列）
          </text>
        </svg>
      );
    }
    const rowHeight = plotHeight / Math.max(1, bullet.length);
    const trackHeight = Math.max(6, Math.min(22, rowHeight * 0.52));
    const max = bullet[0]?.max ?? 1;
    const trackLeft = padding.left;
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "子弹图"}>
        {title}
        {legend}
        <g data-testid="chart-bullet">
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
            <g key={`bullet-tick-${ratio}`}>
              <line
                x1={trackLeft + ratio * plotWidth}
                x2={trackLeft + ratio * plotWidth}
                y1={padding.top}
                y2={padding.top + plotHeight}
                className="sh-chart-grid"
              />
              <text
                x={trackLeft + ratio * plotWidth}
                y={padding.top + plotHeight + 16}
                textAnchor="middle"
                className="sh-chart-axis"
              >
                {formatTick(max * ratio)}
              </text>
            </g>
          ))}
          {bullet.map((row) => {
            const centerY = padding.top + rowHeight * (row.index + 0.5);
            const top = centerY - trackHeight / 2;
            const targetX = trackLeft + (row.targetRatio ?? 0) * plotWidth;
            return (
              <g key={`bullet-row-${row.index}`}>
                <text
                  x={padding.left - 8}
                  y={centerY + 3.5}
                  textAnchor="end"
                  className="sh-chart-axis"
                >
                  {truncate(row.label, 8)}
                </text>
                <rect
                  x={trackLeft}
                  y={top}
                  width={plotWidth}
                  height={trackHeight}
                  rx={2}
                  className="sh-bullet-track"
                />
                <rect
                  x={trackLeft}
                  y={centerY - trackHeight * 0.3}
                  width={Math.max(1, row.actualRatio * plotWidth)}
                  height={trackHeight * 0.6}
                  rx={2}
                  fill={chartPalette(chart, 0)}
                  data-testid="chart-bullet-actual"
                >
                  <title>{`${row.label} 实际：${chartLabelText(row.actual)}`}</title>
                </rect>
                {row.targetRatio !== undefined && row.target !== undefined && (
                  <g data-testid="chart-bullet-target">
                    <line
                      x1={targetX}
                      x2={targetX}
                      y1={top - 1}
                      y2={top + trackHeight + 1}
                      className="sh-bullet-target"
                    />
                    <title>{`${row.label} 目标：${chartLabelText(row.target)}`}</title>
                  </g>
                )}
                {(showDataLabels || row.target !== undefined) && (
                  <text
                    x={trackLeft + row.actualRatio * plotWidth + 4}
                    y={centerY + 3.5}
                    className="sh-chart-datalabel"
                  >
                    {chartLabelText(row.actual)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- Batch 9：热力图
  if (chart.type === "heatmap") {
    const grid = heatmapGrid(data, chart.colorScale ?? []);
    if (!grid.rows.length || !grid.columns.length) {
      return (
        <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "热力图"}>
          {title}
          <text x={width / 2} y={height / 2} textAnchor="middle" className="sh-chart-empty">
            选择二维矩阵区域（首行/首列文本作表头）
          </text>
        </svg>
      );
    }
    const labelWidth = 56;
    const headerHeight = 18;
    const cellLeft = padding.left;
    const cellTop = padding.top + headerHeight;
    const cellWidth = (plotWidth - labelWidth) / Math.max(1, grid.columns.length);
    const cellHeight = (plotHeight - headerHeight) / Math.max(1, grid.rows.length);
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "热力图"}>
        {title}
        <g data-testid="chart-heatmap">
          {grid.columns.map((column, colIndex) => (
            <text
              key={`heatmap-col-${colIndex}`}
              x={cellLeft + labelWidth + cellWidth * (colIndex + 0.5)}
              y={cellTop - 6}
              textAnchor="middle"
              className="sh-chart-axis"
            >
              {truncate(column, Math.max(3, Math.floor(cellWidth / 12)))}
            </text>
          ))}
          {grid.cells.map((row, rowIndex) => (
            <g key={`heatmap-row-${rowIndex}`}>
              <text
                x={cellLeft - 8}
                y={cellTop + cellHeight * (rowIndex + 0.5) + 3.5}
                textAnchor="end"
                className="sh-chart-axis"
              >
                {truncate(grid.rows[rowIndex] ?? "", 8)}
              </text>
              {row.map((cell) => (
                <g key={`heatmap-cell-${cell.row}-${cell.col}`} data-testid="chart-heatmap-cell">
                  <rect
                    x={cellLeft + labelWidth + cellWidth * cell.col + 1}
                    y={cellTop + cellHeight * cell.row + 1}
                    width={Math.max(1, cellWidth - 2)}
                    height={Math.max(1, cellHeight - 2)}
                    fill={cell.color}
                    rx={2}
                  >
                    <title>{`${grid.rows[cell.row]} / ${grid.columns[cell.col]}：${chartLabelText(cell.value)}`}</title>
                  </rect>
                  {(showDataLabels || (cellWidth >= 46 && cellHeight >= 22)) && (
                    <text
                      x={cellLeft + labelWidth + cellWidth * (cell.col + 0.5)}
                      y={cellTop + cellHeight * (cell.row + 0.5) + 3.5}
                      textAnchor="middle"
                      className="sh-chart-datalabel"
                    >
                      {chartLabelText(cell.value)}
                    </text>
                  )}
                </g>
              ))}
            </g>
          ))}
        </g>
        {xAxisTitle}
        {yAxisTitle}
        {tableElement}
      </svg>
    );
  }

  // ------------------------------------------------- 直角坐标系图表
  const allValues = series.flatMap((entry) => entry.values);
  const stacked = chart.stacked === true && (chart.type === "column" || chart.type === "bar" || chart.type === "area");
  const stackedTotals: number[] = labels.map((_label, index) => {
    if (!stacked) return 0;
    return series.reduce((sum, entry) => sum + Math.max(0, entry.values[index] ?? 0), 0);
  });
  const stackBase = (index: number, seriesIndex: number): number => {
    if (!stacked) return 0;
    let total = 0;
    for (let cursor = 0; cursor < seriesIndex; cursor += 1) total += Math.max(0, series[cursor].values[index] ?? 0);
    return total;
  };
  const minValue = Math.min(0, ...allValues);
  const maxValue = Math.max(0, ...allValues, ...(stacked ? stackedTotals : []));
  const scale = chartAxisScale(minValue, maxValue, 5);
  const range = scale.max - scale.min || 1;
  const groupWidth = plotWidth / Math.max(1, labels.length);
  const ticks: number[] = [];
  for (let value = scale.min; value <= scale.max + scale.step / 2; value += scale.step) ticks.push(value);
  const labelEvery = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(plotWidth / 64))));
  const horizontal = chart.type === "bar";

  if (horizontal) {
    const yOfCategory = (index: number): number => padding.top + (plotHeight / Math.max(1, labels.length)) * (index + 0.5);
    const rowHeight = plotHeight / Math.max(1, labels.length);
    const xOfValue = (value: number): number => padding.left + ((value - scale.min) / range) * plotWidth;
    const barArea = rowHeight * 0.72;
    const barHeight = Math.max(2, barArea / Math.max(1, series.length));
    const gridLines = ticks.map((value, index) => (
      <g key={`hbar-tick-${index}`}>
        <line x1={xOfValue(value)} x2={xOfValue(value)} y1={padding.top} y2={padding.top + plotHeight} className="sh-chart-grid" />
        <text x={xOfValue(value)} y={padding.top + plotHeight + 14} textAnchor="middle" className="sh-chart-axis">
          {formatTick(value)}
        </text>
      </g>
    ));
    const marks = series.slice(0, 8).flatMap((entry, seriesIndex) =>
      entry.values.map((value, index) => {
        const base = stackBase(index, seriesIndex);
        const start = xOfValue(base);
        const end = xOfValue(base + Math.max(0, value));
        const left = Math.min(start, end);
        const barWidth = Math.abs(end - start);
        const y = yOfCategory(index) - barArea / 2 + barHeight * seriesIndex;
        return (
          <rect
            key={`hbar-${seriesIndex}-${index}`}
            x={left}
            y={y}
            width={Math.max(1, barWidth)}
            height={Math.max(1, barHeight - 1)}
            fill={chartPalette(chart, seriesIndex)}
            rx={2}
          >
            <title>{`${labels[index]} / ${entry.name}: ${value}`}</title>
          </rect>
        );
      }),
    );
    // Batch 7/14：条形图趋势线（横轴为数值：回归曲线沿分类方向 / 移动平均折线）。
    const barTrendlines: ReactElement[] = [];
    if (supportsTrendline && trendline) {
      categoricalTrendlineFits.forEach((fit, seriesIndex) => {
        if (fit.points.length < 2) return;
        const color = trendline.color || chartPalette(chart, seriesIndex);
        barTrendlines.push(
          <polyline
            key={`hbar-trend-${seriesIndex}`}
            points={fit.points.map((point) => `${xOfValue(point.y)},${yOfCategory(point.x)}`).join(" ")}
            fill="none"
            stroke={color}
            strokeWidth={1.6}
            strokeDasharray={trendline.type === "movingAverage" ? undefined : "6 4"}
            className="sh-chart-trendline"
          >
            <title>{`${chartTrendlineLabel(trendline) ?? "趋势线"}：${series[seriesIndex]?.name ?? ""}`}</title>
          </polyline>,
        );
      });
    }
    return (
      <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "条形图"}>
        <defs>
          <clipPath id={`clip-${clipId}`}>
            <rect x={padding.left} y={padding.top} width={plotWidth} height={plotHeight} />
          </clipPath>
        </defs>
        {title}
        {trendlineNote}
        {legend}
        {gridLines}
        <g clipPath={`url(#clip-${clipId})`}>
          {marks}
          {barTrendlines}
          {showDataLabels &&
            series.slice(0, 8).map((entry, seriesIndex) =>
              entry.values.map((value, index) => (
                <text
                  key={`hbar-label-${seriesIndex}-${index}`}
                  x={xOfValue(stackBase(index, seriesIndex) + Math.max(0, value)) + 4}
                  y={yOfCategory(index) - barArea / 2 + barHeight * seriesIndex + barHeight / 2 + 3}
                  className="sh-chart-datalabel"
                >
                  {chartLabelText(value)}
                </text>
              )),
            )}
        </g>
        <line x1={xOfValue(0)} x2={xOfValue(0)} y1={padding.top} y2={padding.top + plotHeight} className="sh-chart-axis-line" />
        {labels.map((label, index) =>
          index % labelEvery === 0 ? (
            <text key={`hbar-label-${index}`} x={padding.left - 8} y={yOfCategory(index) + 3} textAnchor="end" className="sh-chart-axis">
              {truncate(label, 8)}
            </text>
          ) : null,
        )}
        {xAxisTitle}
        {yAxisTitle}
      </svg>
    );
  }

  const yOf = (value: number): number => padding.top + plotHeight - ((value - scale.min) / range) * plotHeight;
  const xCenterOf = (index: number): number => padding.left + groupWidth * (index + 0.5);
  const gridLines = ticks.map((value, index) => (
    <g key={`tick-${index}`}>
      <line x1={padding.left} x2={padding.left + plotWidth} y1={yOf(value)} y2={yOf(value)} className="sh-chart-grid" />
      <text x={padding.left - 8} y={yOf(value) + 3.5} textAnchor="end" className="sh-chart-axis">
        {formatTick(value)}
      </text>
    </g>
  ));
  const xLabels = labels.map((label, index) =>
    index % labelEvery === 0 ? (
      <text key={`label-${index}`} x={xCenterOf(index)} y={padding.top + plotHeight + 16} textAnchor="middle" className="sh-chart-axis">
        {truncate(label, 8)}
      </text>
    ) : null,
  );

  let marks: ReactElement[] = [];
  const roles = chart.type === "combo" ? comboSeriesRoles(series.length) : undefined;
  if (chart.type === "column" || chart.type === "combo") {
    const barSeries = roles ? series.filter((_entry, index) => roles[index] === "bar") : series;
    const barWidth = Math.max(2, (groupWidth * 0.72) / Math.max(1, barSeries.length));
    marks.push(
      ...barSeries.flatMap((entry, barIndex) => {
        const realIndex = series.indexOf(entry);
        return entry.values.map((value, index) => {
          if (chart.type === "combo" && roles && roles[realIndex] === "line") return null as never;
          const base = stackBase(index, realIndex);
          const yTop = yOf(base + Math.max(0, value));
          const yBottom = yOf(base);
          const x = xCenterOf(index) - (groupWidth * 0.72) / 2 + barWidth * barIndex;
          return (
            <rect
              key={`bar-${realIndex}-${index}`}
              x={x}
              y={Math.min(yTop, yBottom)}
              width={Math.max(1, barWidth - 1)}
              height={Math.max(1, Math.abs(yBottom - yTop))}
              fill={chartPalette(chart, realIndex)}
              rx={2}
            >
              <title>{`${labels[index]} / ${entry.name}: ${value}`}</title>
            </rect>
          );
        });
      }).filter(Boolean),
    );
  }
  if (chart.type === "line" || chart.type === "area" || chart.type === "combo") {
    const lineSeries = roles ? series.filter((_entry, index) => roles[index] === "line") : series;
    marks.push(
      ...lineSeries.flatMap((entry) => {
        const seriesIndex = series.indexOf(entry);
        const points = entry.values.map((value, index) => `${xCenterOf(index)},${yOf(value)}`).join(" ");
        const nodes: ReactElement[] = [
          <polyline
            key={`line-${seriesIndex}`}
            points={points}
            fill="none"
            stroke={chartPalette(chart, seriesIndex)}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />,
        ];
        if (chart.type === "area") {
          const baseline = yOf(scale.min < 0 ? 0 : scale.min);
          const area = `${padding.left + groupWidth * 0.5},${baseline} ${points} ${padding.left + groupWidth * (entry.values.length - 0.5)},${baseline}`;
          nodes.unshift(
            <polygon key={`area-${seriesIndex}`} points={area} fill={chartPalette(chart, seriesIndex)} opacity={0.18} />,
          );
        }
        nodes.push(
          ...entry.values.map((value, index) => (
            <circle
              key={`dot-${seriesIndex}-${index}`}
              cx={xCenterOf(index)}
              cy={yOf(value)}
              r={2.4}
              fill={chartPalette(chart, seriesIndex)}
            >
              <title>{`${labels[index]} / ${entry.name}: ${value}`}</title>
            </circle>
          )),
        );
        return nodes;
      }),
    );
  }

  // Batch 7/14：直角坐标系图表的趋势线（每个系列独立；移动平均折线，回归曲线虚线）。
  const trendlineMarks: ReactElement[] = [];
  if (supportsTrendline && trendline) {
    categoricalTrendlineFits.forEach((fit, seriesIndex) => {
      if (fit.points.length < 2) return;
      const color = trendline.color || chartPalette(chart, seriesIndex);
      trendlineMarks.push(
        <polyline
          key={`trend-${seriesIndex}`}
          points={fit.points.map((point) => `${xCenterOf(point.x)},${yOf(point.y)}`).join(" ")}
          fill="none"
          stroke={color}
          strokeWidth={1.6}
          strokeDasharray={trendline.type === "movingAverage" ? undefined : "6 4"}
          strokeLinejoin="round"
          className="sh-chart-trendline"
        >
          <title>{`${chartTrendlineLabel(trendline) ?? "趋势线"}：${series[seriesIndex]?.name ?? ""}`}</title>
        </polyline>,
      );
    });
  }

  return (
    <svg width={width} height={height} className="sh-chart-svg" role="img" aria-label={chart.title ?? "图表"}>
      <defs>
        <clipPath id={`clip-${clipId}`}>
          <rect x={padding.left} y={padding.top} width={plotWidth} height={plotHeight} />
        </clipPath>
      </defs>
      {title}
      {trendlineNote}
      {legend}
      {gridLines}
      <g clipPath={`url(#clip-${clipId})`}>
        {marks}
        {trendlineMarks}
        {showDataLabels &&
          series.slice(0, 8).map((entry) =>
            entry.values.map((value, index) => (
              <text
                key={`data-label-${entry.name}-${index}`}
                x={xCenterOf(index)}
                y={yOf(stackBase(index, series.indexOf(entry)) + Math.max(0, value)) - 5}
                textAnchor="middle"
                className="sh-chart-datalabel"
              >
                {chartLabelText(value)}
              </text>
            )),
          )}
      </g>
      <line x1={padding.left} x2={padding.left + plotWidth} y1={yOf(0)} y2={yOf(0)} className="sh-chart-axis-line" />
      {xLabels}
      {xAxisTitle}
      {yAxisTitle}
      {tableElement}
    </svg>
  );
}

/** 导出默认调色板，供编辑器色板选择使用。 */
export const CHART_SVG_PALETTE = CHART_PALETTE;
