/**
 * 幻灯片渲染原语：画布、缩略图与放映模式共用同一套元素渲染。
 *
 * 画布按 deck.size 输出实际尺寸；缩略图与放映通过 CSS `transform: scale()`
 * 复用同一份 DOM，因此编辑器里看到的排版与放映/缩略图完全一致。
 */
import type { CSSProperties, ReactNode } from "react";
import { animationCssClass, animationGroupOf } from "./animation";
import { chartAreaPath, chartRenderPlan, chartTypeLabel } from "./chart";
import { withPageTokens } from "./numbering";
import { shapeRenderSpec } from "./shapes";
import { tableDataOf, tableRenderGrid } from "./table-editor";
import type {
  ChartElement,
  DeckTheme,
  ImageCrop,
  ImageElement,
  ImageMask,
  ShapeElement,
  Slide,
  SlideElement,
  TableElement,
  TextElement,
  TextParagraph,
  TextRun,
} from "./types";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface TransformBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 组合子元素跟随组合移动/缩放：以组合旧框为锚点做线性变换（子元素保持绝对坐标），
 * 并同步缩放字号 / 描边 / 表格字号。画布拖拽与属性面板共用。
 */
export function transformGroupChildren(children: SlideElement[], origin: TransformBox, target: TransformBox): SlideElement[] {
  const sx = target.w / Math.max(16, origin.w);
  const sy = target.h / Math.max(16, origin.h);
  const scale = Math.min(sx, sy);
  const mapElement = (element: SlideElement): SlideElement => {
    const next = cloneJson(element);
    next.x = round(target.x + (next.x - origin.x) * sx);
    next.y = round(target.y + (next.y - origin.y) * sy);
    next.w = Math.max(16, round(next.w * sx));
    next.h = Math.max(16, round(next.h * sy));
    if (next.type === "text") {
      for (const paragraph of next.paragraphs) {
        for (const run of paragraph.runs) {
          if (run.size !== undefined) run.size = Math.max(6, Math.min(200, round(run.size * scale)));
        }
      }
      if (next.style?.padding !== undefined) next.style.padding = round(next.style.padding * scale);
    } else if (next.type === "shape") {
      next.strokeWidth = round(next.strokeWidth * scale);
      next.radius = round(next.radius * scale);
      if (next.fontSize !== undefined) next.fontSize = Math.max(8, Math.min(120, round(next.fontSize * scale)));
    } else if (next.type === "table" && next.style?.fontSize !== undefined) {
      next.style.fontSize = Math.max(6, Math.min(72, round(next.style.fontSize * scale)));
    } else if (next.type === "group") {
      next.children = next.children.map(mapElement);
    }
    return next;
  };
  return children.map(mapElement);
}

export function backgroundStyle(slide: Slide, theme: DeckTheme): CSSProperties {
  const background = slide.background;
  if (background?.type === "color" || background?.type === "gradient") return { background: background.value };
  if (background?.type === "image") return { background: `#111 center / cover no-repeat url(${JSON.stringify(background.value)})` };
  return { background: theme.background };
}

function runStyle(run: TextRun, theme: DeckTheme): CSSProperties {
  const style: CSSProperties = {
    color: run.color ?? theme.textColor,
    fontSize: run.size ?? 20,
    fontFamily: run.font ?? theme.fontFamily,
  };
  if (run.bold) style.fontWeight = 700;
  if (run.italic) style.fontStyle = "italic";
  const decorations: string[] = [];
  if (run.underline) decorations.push("underline");
  if (run.strike) decorations.push("line-through");
  if (decorations.length) style.textDecoration = decorations.join(" ");
  return style;
}

export function ParagraphsView({ paragraphs, theme }: { paragraphs: TextParagraph[]; theme: DeckTheme }): ReactNode {
  return (
    <>
      {paragraphs.map((paragraph, index) => {
        const style: CSSProperties = {
          margin: 0,
          minHeight: "1em",
          textAlign: paragraph.align ?? "left",
          lineHeight: paragraph.lineHeight ?? 1.35,
          paddingLeft: (paragraph.level ?? 0) * 24,
          marginTop: paragraph.spaceBefore ?? 0,
          marginBottom: paragraph.spaceAfter ?? 6,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        };
        return (
          <p key={index} style={style}>
            {paragraph.bullet && <span style={{ marginRight: 8, color: theme.accent }}>•</span>}
            {paragraph.runs.map((run, runIndex) => (
              <span key={runIndex} style={runStyle(run, theme)}>
                {run.text}
              </span>
            ))}
            {paragraph.runs.length === 0 && <span style={{ opacity: 0.001 }}>​</span>}
          </p>
        );
      })}
    </>
  );
}

function TextElementView({ element, theme }: { element: TextElement; theme: DeckTheme }): ReactNode {
  const style: CSSProperties = {
    width: "100%",
    height: "100%",
    padding: element.style?.padding ?? 0,
    boxSizing: "border-box",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    justifyContent:
      element.style?.valign === "middle" ? "center" : element.style?.valign === "bottom" ? "flex-end" : "flex-start",
    background: element.style?.fill,
  };
  return (
    <div style={style}>
      <ParagraphsView paragraphs={element.paragraphs} theme={theme} />
    </div>
  );
}

function ShapeElementView({ element, theme }: { element: ShapeElement; theme: DeckTheme }): ReactNode {
  const spec = shapeRenderSpec(element.shape, element.radius);
  const style: CSSProperties = { width: "100%", height: "100%", boxSizing: "border-box" };
  if (spec.line || element.shape === "line") {
    style.background = element.stroke ?? theme.textColor;
    style.borderRadius = 2;
    return <div style={style} />;
  }
  const fill = element.fill ?? theme.surface;
  const align = element.align ?? "center";
  const textOverlay = element.text ? (
    <div
      className="slide-shape-text"
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center",
        padding: "8px 12px",
        boxSizing: "border-box",
        textAlign: align,
        color: element.textColor ?? (element.fill ? "#ffffff" : theme.textColor),
        fontSize: element.fontSize ?? 18,
        fontWeight: element.bold ? 700 : 400,
        fontStyle: element.italic ? "italic" : "normal",
        lineHeight: 1.35,
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        pointerEvents: "none",
      }}
    >
      {element.text}
    </div>
  ) : null;
  if (spec.paths) {
    // 曲线 / 复合形状：内联 SVG path（100×100 拉伸到元素框），描边用非缩放描边。
    return (
      <div style={{ width: "100%", height: "100%", position: "relative", overflow: "hidden" }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }}>
          {spec.paths.map((path, index) => (
            <path
              key={index}
              d={path.d}
              fillRule={path.fillRule}
              fill={fill}
              stroke={element.stroke}
              strokeWidth={element.stroke ? Math.max(1, element.strokeWidth) : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {textOverlay}
      </div>
    );
  }
  if (textOverlay && spec.clipPath) {
    return (
      <div style={{ width: "100%", height: "100%", position: "relative", overflow: "hidden" }}>
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: fill,
            clipPath: spec.clipPath,
            ...(element.stroke ? { border: `${Math.max(0, element.strokeWidth)}px solid ${element.stroke}` } : {}),
          }}
        />
        {textOverlay}
      </div>
    );
  }
  style.background = fill;
  style.position = "relative";
  if (textOverlay) style.overflow = "hidden";
  if (spec.clipPath) style.clipPath = spec.clipPath;
  if (spec.borderRadius) style.borderRadius = spec.borderRadius;
  if (element.stroke) style.border = `${Math.max(0, element.strokeWidth)}px solid ${element.stroke}`;
  return <div style={style}>{textOverlay}</div>;
}

/**
 * 图片裁剪 → 内层图片百分比框（与 HTML 导出 `imageCropFrame` 一致）。
 * fx = 可见宽度比例，内层图片放大 1/fx 并左移 -left/fx。
 */
export function imageCropFrame(crop: ImageCrop | undefined): {
  widthPct: number;
  heightPct: number;
  leftPct: number;
  topPct: number;
} {
  if (!crop) return { widthPct: 100, heightPct: 100, leftPct: 0, topPct: 0 };
  const fx = Math.max(0.1, (100 - crop.left - crop.right) / 100);
  const fy = Math.max(0.1, (100 - crop.top - crop.bottom) / 100);
  return {
    widthPct: round(100 / fx),
    heightPct: round(100 / fy),
    leftPct: round(-crop.left / fx),
    topPct: round(-crop.top / fy),
  };
}

/** 图片蒙版 → CSS（rect 圆角 / rounded 大圆角 / circle 圆形 clip-path）。 */
export function imageMaskStyle(mask: ImageMask | undefined, radius: number): CSSProperties {
  if (mask === "circle") return { clipPath: "circle(50% at 50% 50%)", borderRadius: "50%" };
  if (mask === "rounded") return { borderRadius: Math.max(12, radius || 18) };
  return radius ? { borderRadius: radius } : {};
}

function ImageElementView({ element, theme }: { element: ImageElement; theme: DeckTheme }): ReactNode {
  const mask = imageMaskStyle(element.mask, element.radius);
  if (!element.src) {
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          border: `1px dashed ${theme.accent2}`,
          borderRadius: element.radius,
          background: theme.surface,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: theme.accent,
          fontSize: 16,
          gap: 6,
          ...mask,
        }}
      >
        <span aria-hidden>🖼️</span> 图片占位
      </div>
    );
  }
  if (!element.crop) {
    return (
      <img
        src={element.src}
        alt=""
        draggable={false}
        style={{
          width: "100%",
          height: "100%",
          objectFit: element.fit === "contain" ? "contain" : "cover",
          borderRadius: element.radius,
          opacity: element.opacity,
          display: "block",
          ...mask,
        }}
      />
    );
  }
  const frame = imageCropFrame(element.crop);
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        opacity: element.opacity,
        ...mask,
      }}
    >
      <img
        src={element.src}
        alt=""
        draggable={false}
        style={{
          position: "absolute",
          left: `${frame.leftPct}%`,
          top: `${frame.topPct}%`,
          width: `${frame.widthPct}%`,
          height: `${frame.heightPct}%`,
          maxWidth: "none",
          objectFit: element.fit === "contain" ? "contain" : "cover",
          display: "block",
        }}
      />
    </div>
  );
}

function TableElementView({ element, theme }: { element: TableElement; theme: DeckTheme }): ReactNode {
  const fontSize = element.style?.fontSize ?? 18;
  const borderColor = element.style?.borderColor ?? theme.accent2;
  const headerBg = element.style?.headerBg ?? theme.accent;
  const cellBg = element.style?.cellBg;
  const align = element.style?.align;
  // Batch 4：合并单元格 → 锚点格输出 rowSpan/colSpan，被覆盖的格不渲染。
  const grid = tableRenderGrid(tableDataOf(element));
  return (
    <div style={{ width: "100%", height: "100%", overflow: "hidden", background: theme.surface }}>
      <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", fontSize }}>
        <tbody>
          {grid.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => {
                if (!cell) return null;
                return (
                  <td
                    key={cellIndex}
                    rowSpan={cell.rowspan > 1 ? cell.rowspan : undefined}
                    colSpan={cell.colspan > 1 ? cell.colspan : undefined}
                    style={{
                      border: `1px solid ${borderColor}`,
                      padding: "6px 8px",
                      color: cell.header ? "#ffffff" : theme.textColor,
                      background: cell.header ? headerBg : cellBg,
                      fontWeight: cell.header ? 600 : 400,
                      textAlign: align,
                      whiteSpace: "pre-wrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {cell.text}
                  </td>
                );
              })}
            </tr>
          ))}
          {grid.length === 0 && (
            <tr>
              <td style={{ border: `1px solid ${borderColor}`, padding: 8, color: theme.textColor }}>空表格</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** 图表 SVG：把 `chart.ts` 的绘制计划映射成 JSX（7 种图表共用一套坐标）。 */
export function ChartSvg({ element, theme }: { element: ChartElement; theme: DeckTheme }): ReactNode {
  const width = 640;
  const height = 300;
  const plan = chartRenderPlan(element, theme, width, height);
  if (plan.empty) {
    return (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: theme.textColor, opacity: 0.6 }}>
        暂无图表数据
      </div>
    );
  }
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height="100%" role="img" aria-label={element.title ?? plan.chartType}>
      {plan.gridLines.map((line, index) => (
        <line
          key={`grid-${index}`}
          x1={line.x1}
          x2={line.x2}
          y1={line.y1}
          y2={line.y2}
          stroke={theme.textColor}
          strokeOpacity={0.14}
          strokeDasharray="4 4"
        />
      ))}
      {plan.pieSlices.map((slice, index) => (
        <g key={`pie-${index}`}>
          <path d={slice.d} fill={slice.color} />
          {plan.showDataLabels && (
            <text x={slice.labelX} y={slice.labelY} fontSize={10} fill="#ffffff" textAnchor="middle">
              {slice.value}
            </text>
          )}
        </g>
      ))}
      {plan.radar && (
        <g>
          {plan.radar.rings.map((ring, index) => (
            <polygon key={`ring-${index}`} points={ring} fill="none" stroke={theme.textColor} strokeOpacity={0.14} />
          ))}
          {plan.radar.spokes.map((spoke, index) => (
            <line key={`spoke-${index}`} x1={plan.radar!.cx} y1={plan.radar!.cy} x2={spoke.x} y2={spoke.y} stroke={theme.textColor} strokeOpacity={0.1} />
          ))}
          {plan.radar.polygons.map((polygon, index) => (
            <polygon key={`radar-${index}`} points={polygon.points} fill={polygon.color} fillOpacity={0.22} stroke={polygon.color} strokeWidth={2} />
          ))}
          {plan.radar.axisLabels.map((label, index) => (
            <text key={`radar-label-${index}`} x={label.x} y={label.y} fontSize={10} fill={label.color} textAnchor="middle">
              {label.text}
            </text>
          ))}
        </g>
      )}
      {plan.bars.map((bar, index) => (
        <rect key={`bar-${index}`} x={bar.x} y={bar.y} width={bar.w} height={bar.h} rx={3} fill={bar.color} />
      ))}
      {plan.dots.map((dot, index) => (
        <circle key={`dot-${index}`} cx={dot.cx} cy={dot.cy} r={dot.r} fill={dot.color} />
      ))}
      {plan.lineSeries.map((series, index) => {
        const area = chartAreaPath(series, plan);
        return (
          <g key={`line-${index}`}>
            {area && <path d={area} fill={series.color} opacity={0.22} />}
            <path d={series.path} fill="none" stroke={series.color} strokeWidth={2.5} strokeLinejoin="round" />
            {plan.chartType === "combo" &&
              series.points.map((point, pointIndex) => <circle key={`combo-${pointIndex}`} cx={point.x} cy={point.y} r={3.5} fill={series.color} />)}
          </g>
        );
      })}
      {plan.axisLabels.map((label, index) => (
        <text key={`axis-${index}`} x={label.x} y={label.y} fontSize={11} fill={label.color} textAnchor="middle">
          {label.text}
        </text>
      ))}
      {plan.valueLabels.map((label, index) => (
        <text key={`value-${index}`} x={label.x} y={label.y} fontSize={9} fill={label.color} textAnchor="middle">
          {label.text}
        </text>
      ))}
    </svg>
  );
}

function ChartElementView({ element, theme }: { element: ChartElement; theme: DeckTheme }): ReactNode {
  const plan = chartRenderPlan(element, theme, 640, 300);
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: theme.surface,
        border: `1px solid ${theme.accent2}`,
        borderRadius: 10,
        padding: "8px 10px",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {element.title && (
        <div style={{ fontSize: 14, fontWeight: 600, color: theme.textColor, marginBottom: 2 }}>
          {element.title}
          <span style={{ marginLeft: 10, fontSize: 10, fontWeight: 400, opacity: 0.7 }} data-chart-type={element.chartType}>
            {chartTypeLabel(element.chartType)}
          </span>
        </div>
      )}
      <div style={{ flex: "1 1 auto", minHeight: 0 }}>
        <ChartSvg element={element} theme={theme} />
      </div>
      {(plan.xAxisTitle || plan.yAxisTitle) && (
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: theme.textColor, opacity: 0.75 }}>
          {plan.xAxisTitle ? <span>X 轴：{plan.xAxisTitle}</span> : <span />}
          {plan.yAxisTitle ? <span>Y 轴：{plan.yAxisTitle}</span> : <span />}
        </div>
      )}
      {plan.showLegend && plan.legend.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 10, color: theme.textColor, marginTop: 2 }}>
          {plan.legend.map((entry, index) => (
            <span key={`legend-${index}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: entry.color }} />
              {entry.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 元素内容本体（不含定位包装）：画布交互层与只读渲染共用。 */
export function ElementBody({ element, theme }: { element: SlideElement; theme: DeckTheme }): ReactNode {
  if (element.type === "text") return <TextElementView element={element} theme={theme} />;
  if (element.type === "shape") return <ShapeElementView element={element} theme={theme} />;
  if (element.type === "image") return <ImageElementView element={element} theme={theme} />;
  if (element.type === "table") return <TableElementView element={element} theme={theme} />;
  if (element.type === "group") {
    // 组合的子元素使用绝对坐标：在组合容器内换算成相对坐标渲染。
    return (
      <>
        {[...element.children]
          .sort((a, b) => a.z - b.z)
          .map((child) => (
            <ElementView key={child.id} element={child} theme={theme} offsetX={element.x} offsetY={element.y} />
          ))}
      </>
    );
  }
  return <ChartElementView element={element} theme={theme} />;
}

/** 放映模式的动画状态：已开始的动画元素 id + 重播计数（变化即重启动画）。 */
export interface SlideAnimationState {
  started: ReadonlySet<string>;
  playKey: number;
}

/** 单个元素的渲染（带旋转与层级）；offset 用于组合内的相对坐标。 */
export function ElementView({
  element,
  theme,
  offsetX = 0,
  offsetY = 0,
  animation,
}: {
  element: SlideElement;
  theme: DeckTheme;
  offsetX?: number;
  offsetY?: number;
  animation?: SlideAnimationState;
}): ReactNode {
  const style: CSSProperties = {
    position: "absolute",
    left: element.x - offsetX,
    top: element.y - offsetY,
    width: element.w,
    height: element.h,
    transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
    zIndex: element.z + 1,
  };
  const anim = element.animation && animation ? element.animation : undefined;
  if (anim && animation) {
    if (animation.started.has(element.id)) {
      style.animationDuration = `${anim.durationMs}ms`;
    } else if (animationGroupOf(anim.type) === "enter") {
      // 进入动画元素在播放前隐藏；强调元素始终可见；退出元素在播放前保持可见。
      style.visibility = "hidden";
    }
  }
  return (
    <div
      style={style}
      className={anim && animation?.started.has(element.id) ? animationCssClass(anim) : undefined}
      data-slide-element-id={element.id}
      data-slide-element-type={element.type}
      data-animation={anim?.type}
      data-animation-order={anim?.order}
      data-animation-duration={anim?.durationMs}
      data-animation-delay={anim?.delayMs}
    >
      <ElementBody element={element} theme={theme} />
    </div>
  );
}

/** 一页幻灯片的完整渲染（缩略图 / 放映 / 打印复用），按画布尺寸输出。 */
export function SlideSurface({
  slide,
  theme,
  className,
  width = 960,
  height = 540,
  animation,
  pageNumber,
  showPageNumber = false,
}: {
  slide: Slide;
  theme: DeckTheme;
  className?: string;
  width?: number;
  height?: number;
  animation?: SlideAnimationState;
  /**
   * Batch 12：当前页码（从 1 起，已含 deck 的编号起始偏移）。
   * 传入后 footer 占位符里的 `{page}` 会替换成该页码；是否**显示**页码由 `showPageNumber` 决定。
   */
  pageNumber?: number;
  /** Batch 12：是否在右下角显示页码（deck.showSlideNumbers；`data-testid="slide-number"`）。 */
  showPageNumber?: boolean;
}): ReactNode {
  // Batch 12：页脚 {page} 变量替换（只在页脚占位符元素里替换，正文里的字面量保持原样）。
  const renderSlide = pageNumber === undefined ? slide : withPageTokens(slide, pageNumber);
  return (
    <div
      className={`slide-surface ${className ?? ""}`}
      style={{ ...backgroundStyle(slide, theme), width, height, fontFamily: theme.fontFamily, color: theme.textColor }}
    >
      {[...renderSlide.elements]
        .sort((a, b) => a.z - b.z)
        .map((element) => (
          <ElementView
            key={`${element.id}-${animation?.playKey ?? 0}`}
            element={element}
            theme={theme}
            animation={animation}
          />
        ))}
      {showPageNumber && pageNumber !== undefined && (
        <div className="slide-number" data-testid="slide-number" data-page-number={pageNumber} aria-label={`第 ${pageNumber} 页`}>
          {pageNumber}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------- 原位文本编辑辅助

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function runInlineStyle(run: TextRun, theme: DeckTheme): string {
  const styles: string[] = [`color:${run.color ?? theme.textColor}`, `font-size:${run.size ?? 20}px`];
  if (run.font) styles.push(`font-family:${run.font.replace(/["']/g, "")}`);
  if (run.bold) styles.push("font-weight:700");
  if (run.italic) styles.push("font-style:italic");
  const decorations: string[] = [];
  if (run.underline) decorations.push("underline");
  if (run.strike) decorations.push("line-through");
  if (decorations.length) styles.push(`text-decoration:${decorations.join(" ")}`);
  return styles.join(";");
}

/** 把富文本段落渲染成 contentEditable 的初始 HTML（编辑期间由浏览器持有 DOM）。 */
export function paragraphsToHtml(paragraphs: TextParagraph[], theme: DeckTheme): string {
  return paragraphs
    .map((paragraph) => {
      const styles: string[] = [
        "margin:0",
        "min-height:1em",
        "white-space:pre-wrap",
        "overflow-wrap:anywhere",
        `text-align:${paragraph.align ?? "left"}`,
        `line-height:${paragraph.lineHeight ?? 1.35}`,
        `padding-left:${(paragraph.level ?? 0) * 24}px`,
        `margin-bottom:${paragraph.spaceAfter ?? 6}px`,
      ];
      const bullet = paragraph.bullet ? `<span data-slide-bullet="1" contenteditable="false" style="margin-right:8px;color:${theme.accent}">•</span>` : "";
      const runs = paragraph.runs
        .map((run) => `<span style="${runInlineStyle(run, theme)}">${escapeHtml(run.text)}</span>`)
        .join("");
      return `<p data-slide-paragraph="1" style="${styles.join(";")}">${bullet}${runs || "<br/>"}</p>`;
    })
    .join("");
}

interface CharStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  size?: number;
  font?: string;
  link?: string;
}

function styleKey(style: CharStyle): string {
  return JSON.stringify(style);
}

/** 按字符复用旧 run 的样式，重新生成新文本的 runs（维持输入时的格式）。 */
export function remapRuns(oldRuns: TextRun[], text: string): TextRun[] {
  if (!text) return [];
  if (!oldRuns.length) return [{ text }];
  const styleAt: CharStyle[] = [];
  const links: Array<string | undefined> = [];
  for (const run of oldRuns) {
    const style: CharStyle = {};
    if (run.bold) style.bold = true;
    if (run.italic) style.italic = true;
    if (run.underline) style.underline = true;
    if (run.strike) style.strike = true;
    if (run.color) style.color = run.color;
    if (run.size) style.size = run.size;
    if (run.font) style.font = run.font;
    for (let index = 0; index < run.text.length; index += 1) {
      styleAt.push(style);
      links.push(run.link);
    }
  }
  const runs: TextRun[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const style = styleAt[Math.min(index, styleAt.length - 1)] ?? {};
    const link = links[Math.min(index, links.length - 1)];
    const previous = runs[runs.length - 1];
    if (previous && styleKey(previous) === styleKey(style) && previous.link === link) {
      previous.text += text[index];
    } else {
      const run: TextRun = { text: text[index], ...style };
      if (link) run.link = link;
      runs.push(run);
    }
  }
  return runs;
}

function readRunsFromDomNode(node: Node, inherited: CharStyle, out: TextRun[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent ?? "").replace(/\r?\n/g, " ");
    if (!text) return;
    const prev = out[out.length - 1];
    if (prev && styleKey(prev) === styleKey(inherited) && prev.link === inherited.link) {
      prev.text += text;
    } else {
      const run: TextRun = { text, ...inherited };
      out.push(run);
    }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as HTMLElement;
  if (el.dataset.slideBullet === "1") return;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return;
  const next: CharStyle = { ...inherited };
  if (tag === "b" || tag === "strong") next.bold = true;
  if (tag === "i" || tag === "em") next.italic = true;
  if (tag === "u") next.underline = true;
  if (tag === "s" || tag === "strike" || tag === "del") next.strike = true;
  if (tag === "a" && el.getAttribute("href")) next.link = el.getAttribute("href") ?? undefined;
  if (tag === "font" && el.getAttribute("color")) next.color = el.getAttribute("color") ?? undefined;
  const inline = el.style;
  if (inline) {
    if (inline.fontWeight === "bold" || Number(inline.fontWeight) >= 600) next.bold = true;
    else if (inline.fontWeight === "normal" || inline.fontWeight === "400") delete next.bold;
    if (inline.fontStyle === "italic") next.italic = true;
    else if (inline.fontStyle === "normal") delete next.italic;
    const deco = `${inline.textDecoration || ""} ${inline.textDecorationLine || ""}`;
    if (deco.includes("underline")) next.underline = true;
    if (deco.includes("line-through")) next.strike = true;
    if (inline.color) next.color = inline.color;
    if (inline.fontSize) {
      const parsed = parseFloat(inline.fontSize);
      if (Number.isFinite(parsed) && parsed >= 6 && parsed <= 200) next.size = Math.round(parsed);
    }
    if (inline.fontFamily) next.font = inline.fontFamily;
  }
  for (const child of Array.from(el.childNodes)) {
    readRunsFromDomNode(child, next, out);
  }
}

/** 从 contentEditable 的 DOM 读回段落（保留段落级排版与行内富文本样式）。 */
export function readEditedParagraphs(root: HTMLElement, oldParagraphs: TextParagraph[]): TextParagraph[] {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-slide-paragraph]"));
  if (blocks.length) {
    return blocks.map((block, index) => {
      const old = oldParagraphs[Math.min(index, oldParagraphs.length - 1)];
      const firstRun = old?.runs?.[0];
      const baseStyle: CharStyle = {};
      if (firstRun?.size) baseStyle.size = firstRun.size;
      if (firstRun?.color) baseStyle.color = firstRun.color;
      if (firstRun?.font) baseStyle.font = firstRun.font;
      const runs: TextRun[] = [];
      for (const child of Array.from(block.childNodes)) {
        readRunsFromDomNode(child, baseStyle, runs);
      }
      return {
        runs,
        ...(old?.align ? { align: old.align } : {}),
        ...(old?.bullet ? { bullet: true } : {}),
        ...(old?.level ? { level: old.level } : {}),
        ...(old?.spaceAfter !== undefined ? { spaceAfter: old.spaceAfter } : {}),
        ...(old?.lineHeight !== undefined ? { lineHeight: old.lineHeight } : {}),
      };
    });
  }
  const texts = root.innerText.split(/\r?\n/);
  return texts.map((text, index) => {
    const old = oldParagraphs[Math.min(index, oldParagraphs.length - 1)];
    const paragraph: TextParagraph = {
      runs: remapRuns(old?.runs ?? [], text),
      ...(old?.align ? { align: old.align } : {}),
      ...(old?.bullet ? { bullet: true } : {}),
      ...(old?.level ? { level: old.level } : {}),
      ...(old?.spaceAfter !== undefined ? { spaceAfter: old.spaceAfter } : {}),
      ...(old?.lineHeight !== undefined ? { lineHeight: old.lineHeight } : {}),
    };
    return paragraph;
  });
}

/** 元素的纯文本摘要（列表/属性面板用）。 */
export function elementPlainText(element: SlideElement): string {
  if (element.type === "text") {
    return element.paragraphs
      .map((paragraph) => paragraph.runs.map((run) => run.text).join(""))
      .join(" ")
      .trim();
  }
  if (element.type === "table") return element.rows.map((row) => row.join(" ")).join(" ");
  if (element.type === "chart") return element.title ?? "";
  if (element.type === "shape") return element.text?.trim() || element.shape;
  if (element.type === "group") {
    return element.children.map(elementPlainText).filter(Boolean).join(" ").trim();
  }
  return "";
}

/** 让元素保持在画布内（拖拽/缩放后的钳制）。 */
export function clampElementBox(
  x: number,
  y: number,
  w: number,
  h: number,
  width = 960,
  height = 540,
): { x: number; y: number; w: number; h: number } {
  return {
    x: clamp(Math.round(x), 0, width),
    y: clamp(Math.round(y), 0, height),
    w: clamp(Math.round(w), 16, width * 2),
    h: clamp(Math.round(h), 16, height * 2),
  };
}

export function normalizeRotation(value: number): number {
  const mod = value % 360;
  return Math.round((mod < 0 ? mod + 360 : mod) * 10) / 10;
}
