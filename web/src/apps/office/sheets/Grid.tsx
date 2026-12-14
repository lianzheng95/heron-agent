/**
 * 在线表格 - 虚拟滚动网格。
 *
 * 结构（四象限 + 冻结层）：
 *   顶部：左上角 + 列头；左侧：行号；中间：可滚动主画布。
 * 冻结行/列是覆盖层：冻结行只随横向滚动、冻结列只随纵向滚动、左上角固定。
 * 每个单元格在 DOM 中恰好渲染一次（主画布不渲染冻结区），因此
 * `[data-ref="A1"]` 唯一，端到端测试可以直接定位。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { ChartSvg } from "./ChartSvg";
import {
  analyzeFormulaAtCaret,
  applyFormulaSuggestion,
  cycleReferenceAbsoluteAtCaret,
  extractFormulaReferences,
  insertPointedReference,
  isFormulaPointingReady,
} from "./formula-catalog";
import {
  buildConditionalFormatContext,
  cellDisplayText,
  cellImageAt,
  cellKey,
  cellReadonlyByProtection,
  cellTextAlign,
  chartDataFor,
  clamp,
  colLabel,
  floatingImageStyle,
  formatRangeRange,
  groupToggles,
  isSpilledCell,
  jumpToDataEdge,
  measureTextDisplayWidth,
  parseCellRef,
  parseRangeInput,
  selectionRect,
  spillCellTitle,
  sparklineShape,
  sparklineValues,
  stepVisibleIndex,
  tableRangeAt,
  tableRangeCellStyle,
  validationForCell,
  validationOptionPillTone,
  type ClientRange,
  type FilterHeaderRegion,
} from "./utils";
import type {
  Cell,
  CellStyle,
  ChartDef,
  ComputedCellValue,
  ConditionalMatch,
  EditingCell,
  FloatingImage,
  MoveAfterCommit,
  Selection,
  SheetGroup,
  SheetTab,
  SparklineDef,
} from "./types";

const ROW_HEADER_W = 46;
const COL_HEADER_H = 28;
const DEFAULT_ROW_H = 26;
const DEFAULT_COL_W = 100;
const OVERSCAN = 4;

export interface GridProps {
  sheet: SheetTab;
  sheetNames: string[];
  computed: Record<string, ComputedCellValue>;
  allComputed: Record<string, Record<string, ComputedCellValue>>;
  selection: Selection;
  editing: EditingCell | null;
  /** 筛选后隐藏的行（高度按 0 处理）。 */
  filteredRows: Set<number> | null;
  /** 隐藏列（宽度按 0 处理）；行隐藏复用 filteredRows（由编辑器合并筛选/手动/分组）。 */
  hiddenCols?: Set<number> | null;
  /** Batch 5：当前工作表是否已在本次会话解锁（密码保护时不再显示只读斜纹）。 */
  unlocked?: boolean;
  /** 自定义公式条件格式的服务端命中结果。 */
  conditionalMatches?: ConditionalMatch[];
  onSelectionChange: (selection: Selection) => void;
  onStartEdit: (row: number, col: number, source: "typing" | "edit" | "formula", initial?: string) => void;
  onEditDraftChange: (draft: string) => void;
  onCommitEdit: (move: MoveAfterCommit) => void;
  onCancelEdit: () => void;
  /** v1.0.5：公式栏光标位置（用于编辑公式时在网格点选/拖拽插入引用）。 */
  formulaCaret?: number;
  onFormulaCaretChange?: (caret: number) => void;
  /** v1.0.5：行列头与单元格右键菜单快捷操作。 */
  onInsertRow?: (where: "above" | "below") => void;
  onDeleteRows?: () => void;
  onInsertCol?: (where: "left" | "right") => void;
  onDeleteCols?: () => void;
  onSortColumn?: (col: number, ascending: boolean) => void;
  onFreeze?: (rows: number, cols: number) => void;
  onDeleteSelection: () => void;
  buildCopyText: () => string;
  onPasteText: (text: string) => void;
  /** Ctrl+C/X 写入剪贴板后通知编辑器记录「内部复制」的来源区域（用于公式引用重写）。 */
  onCopySelection: () => void;
  /** 右键菜单「粘贴」：编辑器优先使用内部剪贴板，其次读系统剪贴板。 */
  onPasteFromMenu: () => void;
  /** 内部剪贴板是否可用（决定右键粘贴是否置灰）。 */
  hasInternalClipboard: boolean;
  /** 填充柄拖拽完成：source 是原选区，target 是拖到的区域（0-based 闭区间）。 */
  onFillRange: (source: ClientRange, target: ClientRange) => void;
  /** 打开单元格备注对话框。 */
  onOpenNote: (row: number, col: number) => void;
  /** 清除单元格备注。 */
  onClearNote: (row: number, col: number) => void;
  onColumnResize: (col: number, width: number) => void;
  onRowResize: (row: number, height: number) => void;
  onChartDoubleClick: (sheetId: string, chart: ChartDef) => void;
  /** 点击数据验证（list）下拉箭头选中候选值时写入单元格。 */
  onSetCellValue: (row: number, col: number, value: string) => void;
  /** 迷你图：右键/工具栏插入与删除（Batch 1）。 */
  onInsertSparkline: (row: number, col: number) => void;
  onDeleteSparkline: (sparklineId: string) => void;
  /** 隐藏选中行列 / 取消隐藏（0-based 行/列索引集合）。 */
  onHideRows: (rows: number[]) => void;
  onHideCols: (cols: number[]) => void;
  onUnhideAll: () => void;
  /** 分组：把当前选区按行/列组合，取消所有分组，切换某组折叠。 */
  onGroupSelection: (orientation: "row" | "col") => void;
  onUngroupAll: () => void;
  onToggleGroup: (group: SheetGroup) => void;
  /** Batch 2：点击图表（打开图表编辑面板）。 */
  onSelectChart?: (sheetId: string, chart: ChartDef) => void;
  /** Batch 2：单元格图片/浮动图片预览。 */
  onPreviewImage?: (url: string) => void;
  /** Batch 2：浮动图片拖动/缩放/删除。 */
  onMoveFloatingImage?: (imageId: string, x: number, y: number) => void;
  onResizeFloatingImage?: (imageId: string, w: number, h: number) => void;
  onDeleteFloatingImage?: (imageId: string) => void;
  /** Batch 2：右键「选择性粘贴」。 */
  onPasteSpecial?: (kind: "values" | "formats" | "formulas" | "transpose") => void;
  /** Batch 6：评论指示器（指示器单元格 ref → 线程数/未解决数）。 */
  commentMarks?: Record<string, { count: number; unresolved: number }>;
  /** Batch 6：点击评论线程后需要闪烁高亮的区域（0-based，含界）。 */
  commentHighlight?: { startRow: number; endRow: number; startCol: number; endCol: number } | null;
  /** Batch 6：点击评论指示器打开评论面板。 */
  onOpenComments?: () => void;
  /** Batch 6：右键「评论…」在指定单元格打开评论输入弹层。 */
  onCommentAt?: (row: number, col: number) => void;
  /** Batch 10：表头筛选区域（存在时在区域首行各列显示筛选按钮）。 */
  filterHeader?: FilterHeaderRegion | null;
  /** Batch 10：点击表头筛选按钮（col 为绝对列号，anchor 为按钮视口坐标）。 */
  onFilterButton?: (col: number, anchor: { left: number; top: number; width: number; height: number }) => void;
}

interface LayerRect {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

interface Layout {
  rowOffsets: number[];
  colOffsets: number[];
  totalWidth: number;
  totalHeight: number;
  frozenRows: number;
  frozenCols: number;
  frozenHeight: number;
  frozenWidth: number;
}

interface RenderCell {
  ref: string;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  cell: Cell | undefined;
  computed: ComputedCellValue | undefined;
}

function buildOffsets(count: number, sizeOf: (index: number) => number): number[] {
  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  for (let index = 0; index < count; index += 1) offsets[index + 1] = offsets[index] + sizeOf(index);
  return offsets;
}

/** 最大的 i 使 offsets[i] <= value。 */
function indexAtOffset(offsets: number[], value: number, count: number): number {
  if (count <= 0) return 0;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (offsets[mid] <= value) low = mid;
    else high = mid - 1;
  }
  return low;
}

function visibleWindow(offsets: number[], count: number, start: number, size: number): [number, number] {
  if (count <= 0) return [0, -1];
  let first = indexAtOffset(offsets, Math.max(0, start), count);
  while (first < count && offsets[first + 1] - offsets[first] === 0) first += 1;
  if (first >= count) return [0, -1];
  let last = first;
  const max = Math.max(0, start) + Math.max(size, 0);
  while (last + 1 < count && offsets[last + 1] < max) last += 1;
  while (last >= 0 && offsets[last + 1] - offsets[last] === 0) last -= 1;
  const from = Math.max(0, first - OVERSCAN);
  const to = Math.min(count - 1, Math.max(last + OVERSCAN, from));
  return [from, to];
}

function styleCss(style: CellStyle | undefined): CSSProperties {
  if (!style) return {};
  const css: CSSProperties = {};
  if (style.bold) css.fontWeight = 650;
  if (style.italic) css.fontStyle = "italic";
  const decorations: string[] = [];
  if (style.underline) decorations.push("underline");
  if (style.strike) decorations.push("line-through");
  if (decorations.length) css.textDecoration = decorations.join(" ");
  if (style.color) css.color = style.color;
  if (style.bg) css.background = style.bg;
  if (style.fontSize) css.fontSize = `${style.fontSize}px`;
  if (style.fontFamily) css.fontFamily = style.fontFamily;
  if (style.wrap) {
    css.whiteSpace = "pre-wrap";
    css.wordBreak = "break-word";
  }
  if (style.borderTop) css.borderTop = `1px solid ${style.borderTop}`;
  if (style.borderRight) css.borderRight = `1px solid ${style.borderRight}`;
  if (style.borderBottom) css.borderBottom = `1px solid ${style.borderBottom}`;
  if (style.borderLeft) css.borderLeft = `1px solid ${style.borderLeft}`;
  return css;
}

/** 条件格式图标集字形（3/4/5 箭头、3 交通灯、5 星、3 旗标、4 交通灯）。 */
const ICON_GLYPHS: Record<string, string[]> = {
  arrows3: ["▼", "▶", "▲"],
  traffic3: ["🔴", "🟡", "🟢"],
  arrows4: ["▼", "◀", "▶", "▲"],
  arrows5: ["⬇", "↘", "➡", "↗", "⬆"],
  ratings5: ["★", "★★", "★★★", "★★★★", "★★★★★"],
  flags3: ["⚐", "⚑", "🏁"],
  traffic4: ["⚫", "🔴", "🟡", "🟢"],
};

/** 单元格内迷你图：折线 / 柱形 / 胜负（SVG，随单元格尺寸缩放）。 */
function SparklineCell({
  sparkline,
  values,
  width,
  height,
}: {
  sparkline: SparklineDef;
  values: number[];
  width: number;
  height: number;
}): ReactElement {
  const shape = sparklineShape(values, sparkline.type, Math.max(24, width - 6), Math.max(10, height - 6));
  const color = sparkline.color ?? "#2f6fdd";
  return (
    <svg
      className="sh-sparkline"
      data-testid="sheet-sparkline"
      data-type={sparkline.type}
      data-source={sparkline.sourceRange}
      width={shape.width}
      height={shape.height}
      viewBox={`0 0 ${shape.width} ${shape.height}`}
      role="img"
      aria-label={`迷你图 ${sparkline.sourceRange}`}
      style={{ flex: "0 0 auto" }}
    >
      {shape.type === "line" ? (
        <path d={shape.linePath} fill="none" stroke={color} strokeWidth={1.4} strokeLinejoin="round" />
      ) : (
        shape.bars.map((bar, index) => (
          <rect
            key={index}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={bar.height}
            fill={bar.negative ? "#e06666" : color}
            opacity={0.9}
          />
        ))
      )}
      {sparkline.showMarkers &&
        shape.points.map((point, index) => (
          <circle key={index} cx={point.x} cy={point.y} r={1.6} fill={color} />
        ))}
    </svg>
  );
}

export function Grid(props: GridProps) {
  const {
    sheet,
    computed,
    selection,
    editing,
    filteredRows,
    hiddenCols,
    conditionalMatches,
    onSelectionChange,
    onStartEdit,
    onEditDraftChange,
    onCommitEdit,
    onCancelEdit,
    onDeleteSelection,
    buildCopyText,
    onPasteText,
    onCopySelection,
    onPasteFromMenu,
    hasInternalClipboard,
    onFillRange,
    onOpenNote,
    onClearNote,
    onColumnResize,
    onRowResize,
    onChartDoubleClick,
    onSetCellValue,
    onInsertSparkline,
    onDeleteSparkline,
    onHideRows,
    onHideCols,
    onUnhideAll,
    onGroupSelection,
    onUngroupAll,
    onToggleGroup,
    onSelectChart,
    onPreviewImage,
    onMoveFloatingImage,
    onResizeFloatingImage,
    onDeleteFloatingImage,
    onPasteSpecial,
  } = props;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const pendingScroll = useRef({ top: 0, left: 0 });
  const rafRef = useRef<number | null>(null);
  const [viewport, setViewport] = useState({ width: 900, height: 520 });
  const draggingRef = useRef(false);
  const dragAnchor = useRef<{ row: number; col: number } | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement | null>(null);
  /** Batch 2：浮动图片拖拽/缩放（本地预览，松手后一次性提交）。 */
  const [floatingDrag, setFloatingDrag] = useState<{
    mode: "move" | "resize";
    image: FloatingImage;
    startX: number;
    startY: number;
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [validationPicker, setValidationPicker] = useState<{
    row: number;
    col: number;
    options: string[];
    left: number;
    top: number;
  } | null>(null);
  const [resizing, setResizing] = useState<
    | null
    | { axis: "col" | "row"; index: number; startPos: number; startSize: number; size: number }
  >(null);
  /** 右键菜单（单元格 / 行头 / 列头）。 */
  const [contextMenu, setContextMenu] = useState<{
    kind: "cell" | "row" | "col";
    row: number;
    col: number;
    x: number;
    y: number;
  } | null>(null);
  /** 单元格内编辑的公式光标与函数补全高亮索引。 */
  const [inlineCaret, setInlineCaret] = useState(0);
  const [inlineSuggestIndex, setInlineSuggestIndex] = useState(0);
  /** 公式点选/拖拽引用区间（允许连续拖拽 B2 -> B2:D5 或换选单元格时原地更新引用）。 */
  const pointSpanRef = useRef<[number, number] | null>(null);
  const pointDragAnchorRef = useRef<{ row: number; col: number } | null>(null);
  /** 填充柄拖拽中的选区与目标区域。 */
  const [fillDrag, setFillDrag] = useState<{ source: ClientRange; target: ClientRange } | null>(null);
  const fillDragRef = useRef<{ source: ClientRange; target: ClientRange } | null>(null);

  const rowHeightOf = useCallback(
    (row: number): number => (filteredRows?.has(row) ? 0 : sheet.rowHeights?.[String(row)] ?? DEFAULT_ROW_H),
    [sheet.rowHeights, filteredRows],
  );
  const colWidthOf = useCallback(
    (col: number): number => (hiddenCols?.has(col) ? 0 : sheet.colWidths?.[String(col)] ?? DEFAULT_COL_W),
    [sheet.colWidths, hiddenCols],
  );

  const layout = useMemo<Layout>(() => {
    const rowCount = sheet.rowCount;
    const colCount = sheet.colCount;
    const rowOffsets = buildOffsets(rowCount, (row) =>
      filteredRows?.has(row) ? 0 : sheet.rowHeights?.[String(row)] ?? DEFAULT_ROW_H,
    );
    const colOffsets = buildOffsets(colCount, (col) =>
      hiddenCols?.has(col) ? 0 : sheet.colWidths?.[String(col)] ?? DEFAULT_COL_W,
    );
    const frozenRows = clamp(sheet.frozenRows ?? 0, 0, rowCount);
    const frozenCols = clamp(sheet.frozenCols ?? 0, 0, colCount);
    return {
      rowOffsets,
      colOffsets,
      totalWidth: colOffsets[colCount],
      totalHeight: rowOffsets[rowCount],
      frozenRows,
      frozenCols,
      frozenHeight: rowOffsets[frozenRows],
      frozenWidth: colOffsets[frozenCols],
    };
  }, [sheet.rowCount, sheet.colCount, sheet.rowHeights, sheet.colWidths, sheet.frozenRows, sheet.frozenCols, filteredRows, hiddenCols]);

  const mergeInfo = useMemo(() => {
    const spans = new Map<string, { rowSpan: number; colSpan: number }>();
    const covered = new Set<string>();
    for (const merge of sheet.merges ?? []) {
      const parsed = parseRangeInput(merge);
      if (!parsed) continue;
      const rowSpan = parsed.endRow - parsed.startRow + 1;
      const colSpan = parsed.endCol - parsed.startCol + 1;
      if (rowSpan < 2 && colSpan < 2) continue;
      spans.set(cellKey(parsed.startRow, parsed.startCol), { rowSpan, colSpan });
      for (let row = parsed.startRow; row <= parsed.endRow; row += 1) {
        for (let col = parsed.startCol; col <= parsed.endCol; col += 1) {
          if (row === parsed.startRow && col === parsed.startCol) continue;
          covered.add(cellKey(row, col));
        }
      }
    }
    return { spans, covered };
  }, [sheet.merges]);

  // 条件格式：预解析区域/重复值统计/区域数值统计，逐格渲染时只做 O(规则数) 的匹配。
  // 自定义公式规则由服务端公式引擎逐格求值，命中结果（conditionalMatches）在这里消费。
  const conditionalFormat = useMemo(
    () => buildConditionalFormatContext(sheet, computed, conditionalMatches),
    [sheet, computed, conditionalMatches],
  );
  /** 宿主单元格 → 迷你图。 */
  const sparklineByRef = useMemo(() => {
    const map = new Map<string, SparklineDef>();
    for (const sparkline of sheet.sparklines ?? []) map.set(sparkline.ref, sparkline);
    return map;
  }, [sheet.sparklines]);
  /** 迷你图 id → 数值序列（数据源随工作簿计算值变化）。 */
  const sparklinePointsByRef = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const sparkline of sheet.sparklines ?? []) {
      map.set(sparkline.id, sparklineValues(sheet, computed, sparkline));
    }
    return map;
  }, [sheet, computed]);
  /** 行/列分组的折叠按钮（显示在分组起始行/列表头上）。 */
  const rowGroupToggles = useMemo(() => groupToggles(sheet, "row"), [sheet]);
  const colGroupToggles = useMemo(() => groupToggles(sheet, "col"), [sheet]);

  // 滚动/切换选区时关闭数据验证下拉，避免浮层与单元格错位。
  useEffect(() => {
    setValidationPicker(null);
  }, [scroll.top, scroll.left, selection.anchor.row, selection.anchor.col, selection.focus.row, selection.focus.col]);

  // --------------------------------------------------------------- 滚动
  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    pendingScroll.current = { top: element.scrollTop, left: element.scrollLeft };
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      setScroll(pendingScroll.current);
    });
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setViewport({ width: element.clientWidth, height: element.clientHeight });
    });
    observer.observe(element);
    setViewport({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, []);

  // 鼠标滚轮停在冻结层 / 列头 / 行号上时，仍然滚动主画布（浏览器默认只会滚动
  // 最近的滚动容器，而这些覆盖层本身不滚动）。
  useEffect(() => {
    const root = rootRef.current;
    const viewportElement = scrollRef.current;
    if (!root || !viewportElement) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".sh-frozen-layer, .sh-grid-head, .sh-side")) return;
      event.preventDefault();
      viewportElement.scrollTop += event.deltaY;
      viewportElement.scrollLeft += event.deltaX;
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, []);

  // 选中单元格自动滚入视野
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const { row, col } = selection.focus;
    if (row < 0 || col < 0) return;
    const left = layout.colOffsets[col] ?? 0;
    const right = layout.colOffsets[col + 1] ?? left;
    const top = layout.rowOffsets[row] ?? 0;
    const bottom = layout.rowOffsets[row + 1] ?? top;
    const viewLeft = element.scrollLeft;
    const viewTop = element.scrollTop;
    if (col >= layout.frozenCols) {
      const minLeft = viewLeft + layout.frozenWidth;
      if (left < minLeft) element.scrollLeft = Math.max(0, left - layout.frozenWidth);
      else if (right > viewLeft + element.clientWidth) element.scrollLeft = right - element.clientWidth;
    }
    if (row >= layout.frozenRows) {
      const minTop = viewTop + layout.frozenHeight;
      if (top < minTop) element.scrollTop = Math.max(0, top - layout.frozenHeight);
      else if (bottom > viewTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight;
    }
  }, [selection.focus.row, selection.focus.col, editing?.row, editing?.col, layout]);

  const [mainRowStart, mainRowEnd] = visibleWindow(layout.rowOffsets, sheet.rowCount, scroll.top, viewport.height);
  const [mainColStart, mainColEnd] = visibleWindow(layout.colOffsets, sheet.colCount, scroll.left, viewport.width);
  const [frozenColStart, frozenColEnd] = visibleWindow(layout.colOffsets, sheet.colCount, scroll.left, viewport.width);
  const [frozenRowStart, frozenRowEnd] = visibleWindow(layout.rowOffsets, sheet.rowCount, scroll.top, viewport.height);

  const lockedRows = layout.frozenRows;
  const lockedCols = layout.frozenCols;

  // ------------------------------------------------------------- 单元格列表
  const collectCells = useCallback(
    (layer: LayerRect, kind: "main" | "frozenRows" | "frozenCols" | "corner"): RenderCell[] => {
      const cells: RenderCell[] = [];
      const rendered = new Set<string>();
      for (const [ref, span] of mergeInfo.spans) {
        const parsed = parseCellRef(ref);
        if (!parsed) continue;
        const { row, col } = parsed;
        const endRow = row + span.rowSpan - 1;
        const endCol = col + span.colSpan - 1;
        if (endRow < layer.rowStart || endCol < layer.colStart || row > layer.rowEnd || col > layer.colEnd) continue;
        const wanted: typeof kind =
          row < lockedRows && col < lockedCols
            ? "corner"
            : row < lockedRows
              ? "frozenRows"
              : col < lockedCols
                ? "frozenCols"
                : "main";
        if (wanted !== kind) continue;
        rendered.add(ref);
        cells.push({ ref, row, col, rowSpan: span.rowSpan, colSpan: span.colSpan, cell: sheet.cells[ref], computed: computed[ref] });
      }
      for (let row = layer.rowStart; row <= layer.rowEnd; row += 1) {
        if (row < 0 || row >= sheet.rowCount) continue;
        if (filteredRows?.has(row)) continue;
        for (let col = layer.colStart; col <= layer.colEnd; col += 1) {
          if (col < 0 || col >= sheet.colCount) continue;
          const ref = cellKey(row, col);
          if (mergeInfo.covered.has(ref) || rendered.has(ref)) continue;
          cells.push({ ref, row, col, rowSpan: 1, colSpan: 1, cell: sheet.cells[ref], computed: computed[ref] });
        }
      }
      return cells;
    },
    [mergeInfo, sheet.cells, sheet.rowCount, sheet.colCount, computed, lockedRows, lockedCols, filteredRows],
  );

  const mainCells = useMemo(
    () =>
      mainRowEnd < mainRowStart || mainColEnd < mainColStart
        ? []
        : collectCells(
            {
              rowStart: Math.max(lockedRows, mainRowStart),
              rowEnd: mainRowEnd,
              colStart: Math.max(lockedCols, mainColStart),
              colEnd: mainColEnd,
            },
            "main",
          ),
    [collectCells, lockedRows, lockedCols, mainRowStart, mainRowEnd, mainColStart, mainColEnd],
  );
  const frozenRowCells = useMemo(
    () =>
      lockedRows > 0
        ? collectCells(
            { rowStart: 0, rowEnd: lockedRows - 1, colStart: Math.max(lockedCols, frozenColStart), colEnd: frozenColEnd },
            "frozenRows",
          )
        : [],
    [collectCells, lockedRows, lockedCols, frozenColStart, frozenColEnd],
  );
  const frozenColCells = useMemo(
    () =>
      lockedCols > 0
        ? collectCells(
            { rowStart: Math.max(lockedRows, frozenRowStart), rowEnd: frozenRowEnd, colStart: 0, colEnd: lockedCols - 1 },
            "frozenCols",
          )
        : [],
    [collectCells, lockedRows, lockedCols, frozenRowStart, frozenRowEnd],
  );
  const cornerCells = useMemo(
    () =>
      lockedRows > 0 && lockedCols > 0
        ? collectCells({ rowStart: 0, rowEnd: lockedRows - 1, colStart: 0, colEnd: lockedCols - 1 }, "corner")
        : [],
    [collectCells, lockedRows, lockedCols],
  );
  const maxRowEnd = Math.max(mainRowEnd, lockedRows);

  // --------------------------------------------------------------- 交互
  const cellFromEvent = (event: { target: EventTarget | null }): { row: number; col: number } | null => {
    const element = (event.target as HTMLElement | null)?.closest?.("[data-row][data-col]") as HTMLElement | null;
    if (!element) return null;
    const row = Number(element.dataset.row);
    const col = Number(element.dataset.col);
    if (!Number.isFinite(row) || !Number.isFinite(col)) return null;
    return { row, col };
  };

  const mergeRangeAt = (row: number, col: number): ClientRange | null => {
    for (const [ref, span] of mergeInfo.spans) {
      const parsed = parseCellRef(ref);
      if (!parsed) continue;
      if (row >= parsed.row && row < parsed.row + span.rowSpan && col >= parsed.col && col < parsed.col + span.colSpan) {
        return {
          startRow: parsed.row,
          endRow: parsed.row + span.rowSpan - 1,
          startCol: parsed.col,
          endCol: parsed.col + span.colSpan - 1,
        };
      }
    }
    return null;
  };

  const handleMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (resizing) return;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        "textarea, input, .sh-cell-drop, .sh-validation-pop, .sh-fill-handle, .sh-floating-image, .sh-floating-resize, .sh-chart-box, .sh-formula-suggest, .sh-formula-hint",
      )
    ) {
      return;
    }
    const hit = cellFromEvent(event);
    if (!hit) return;
    // v1.0.5：正在编辑 `=` 公式且光标位于运算符/左括号/逗号之后时，点选或拖拽单元格直接写入 A1 / B2:D5 引用！
    const activeCaret =
      editing?.source === "formula"
        ? (props.formulaCaret ?? editing.draft.length)
        : (editInputRef.current?.selectionStart ?? inlineCaret ?? editing?.draft.length ?? 0);
    if (editing && !(editing.row === hit.row && editing.col === hit.col) && isFormulaPointingReady(editing.draft, activeCaret, pointSpanRef.current)) {
      event.preventDefault();
      event.stopPropagation();
      setContextMenu(null);
      const merge = mergeRangeAt(hit.row, hit.col);
      const refText = merge ? formatRangeRange(merge) : cellKey(hit.row, hit.col);
      const inserted = insertPointedReference(editing.draft, activeCaret, refText, pointSpanRef.current);
      pointSpanRef.current = inserted.span;
      pointDragAnchorRef.current = merge ? { row: merge.startRow, col: merge.startCol } : hit;
      onEditDraftChange(inserted.text);
      setInlineCaret(inserted.caret);
      props.onFormulaCaretChange?.(inserted.caret);
      window.requestAnimationFrame(() => {
        if (editing.source !== "formula" && editInputRef.current) {
          editInputRef.current.focus({ preventScroll: true });
          try {
            editInputRef.current.setSelectionRange(inserted.caret, inserted.caret);
          } catch {
            // ignore
          }
        }
      });
      return;
    }
    event.preventDefault();
    setContextMenu(null);
    pointSpanRef.current = null;
    pointDragAnchorRef.current = null;
    rootRef.current?.focus({ preventScroll: true });
    const merge = mergeRangeAt(hit.row, hit.col);
    if (event.shiftKey) {
      onSelectionChange({ anchor: selection.anchor, focus: hit });
      draggingRef.current = true;
      dragAnchor.current = selection.anchor;
      return;
    }
    const anchor = merge ? { row: merge.startRow, col: merge.startCol } : hit;
    const focus = merge ? { row: merge.endRow, col: merge.endCol } : hit;
    onSelectionChange({ anchor, focus });
    draggingRef.current = true;
    dragAnchor.current = anchor;
  };

  const handleMouseOver = (event: React.MouseEvent<HTMLDivElement>) => {
    if (pointDragAnchorRef.current && editing && pointSpanRef.current) {
      const hit = cellFromEvent(event);
      if (!hit) return;
      const anchor = pointDragAnchorRef.current;
      const rangeRect: ClientRange = {
        startRow: Math.min(anchor.row, hit.row),
        endRow: Math.max(anchor.row, hit.row),
        startCol: Math.min(anchor.col, hit.col),
        endCol: Math.max(anchor.col, hit.col),
      };
      const refText = formatRangeRange(rangeRect);
      const inserted = insertPointedReference(editing.draft, pointSpanRef.current[1], refText, pointSpanRef.current);
      pointSpanRef.current = inserted.span;
      onEditDraftChange(inserted.text);
      setInlineCaret(inserted.caret);
      props.onFormulaCaretChange?.(inserted.caret);
      return;
    }
    if (!draggingRef.current || !dragAnchor.current) return;
    const hit = cellFromEvent(event);
    if (!hit) return;
    onSelectionChange({ anchor: dragAnchor.current, focus: hit });
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const chartElement = (event.target as HTMLElement | null)?.closest?.("[data-chart-id]") as HTMLElement | null;
    if (chartElement) {
      const chart = (sheet.charts ?? []).find((entry) => entry.id === chartElement.dataset.chartId);
      if (chart) onChartDoubleClick(sheet.id, chart);
      return;
    }
    const hit = cellFromEvent(event);
    if (hit) onStartEdit(hit.row, hit.col, "edit");
  };

  // ------------------------------------------------------- 右键菜单 / 填充柄
  const clampContextPos = (x: number, y: number): { x: number; y: number } => ({
    x: Math.max(8, Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 220)),
    y: Math.max(8, Math.min(y, (typeof window !== "undefined" ? window.innerHeight : 800) - 340)),
  });

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (editing) return;
    const target = event.target as HTMLElement | null;
    const colHead = target?.closest?.("[data-col-head]") as HTMLElement | null;
    if (colHead) {
      const col = Number(colHead.dataset.colHead);
      if (Number.isFinite(col)) {
        rootRef.current?.focus({ preventScroll: true });
        const curRect = selectionRect(selection);
        const fullColSelected =
          curRect.startRow === 0 &&
          curRect.endRow === sheet.rowCount - 1 &&
          col >= curRect.startCol &&
          col <= curRect.endCol;
        if (!fullColSelected) selectColumn(col, false);
        const pos = clampContextPos(event.clientX, event.clientY);
        setContextMenu({ kind: "col", row: 0, col, ...pos });
      }
      return;
    }
    const rowHead = target?.closest?.("[data-row-head]") as HTMLElement | null;
    if (rowHead) {
      const row = Number(rowHead.dataset.rowHead);
      if (Number.isFinite(row)) {
        rootRef.current?.focus({ preventScroll: true });
        const curRect = selectionRect(selection);
        const fullRowSelected =
          curRect.startCol === 0 &&
          curRect.endCol === sheet.colCount - 1 &&
          row >= curRect.startRow &&
          row <= curRect.endRow;
        if (!fullRowSelected) selectRow(row, false);
        const pos = clampContextPos(event.clientX, event.clientY);
        setContextMenu({ kind: "row", row, col: 0, ...pos });
      }
      return;
    }
    const hit = cellFromEvent(event);
    if (!hit) {
      setContextMenu(null);
      return;
    }
    rootRef.current?.focus({ preventScroll: true });
    // v1.0.5：若在已有选区内部右键，保留多格选区（不在选区内时才切换为单格）
    const curRect = selectionRect(selection);
    const insideSelection =
      hit.row >= curRect.startRow &&
      hit.row <= curRect.endRow &&
      hit.col >= curRect.startCol &&
      hit.col <= curRect.endCol;
    if (!insideSelection) {
      const merge = mergeRangeAt(hit.row, hit.col);
      onSelectionChange({
        anchor: merge ? { row: merge.startRow, col: merge.startCol } : { row: hit.row, col: hit.col },
        focus: merge ? { row: merge.endRow, col: merge.endCol } : { row: hit.row, col: hit.col },
      });
    }
    const pos = clampContextPos(event.clientX, event.clientY);
    setContextMenu({ kind: "cell", row: hit.row, col: hit.col, ...pos });
  };

  const menuCut = () => {
    setContextMenu(null);
    onCopySelection();
    void navigator.clipboard?.writeText(buildCopyText()).catch(() => undefined);
    onDeleteSelection();
    rootRef.current?.focus({ preventScroll: true });
  };

  const menuCopy = () => {
    setContextMenu(null);
    onCopySelection();
    void navigator.clipboard?.writeText(buildCopyText()).catch(() => undefined);
    rootRef.current?.focus({ preventScroll: true });
  };

  const menuPaste = () => {
    setContextMenu(null);
    onPasteFromMenu();
    rootRef.current?.focus({ preventScroll: true });
  };

  const beginFill = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    rootRef.current?.focus({ preventScroll: true });
    const source = selectionRect(selection);
    const drag = { source, target: { ...source } };
    fillDragRef.current = drag;
    setFillDrag(drag);
  };

  useEffect(() => {
    if (!fillDrag) return;
    const onMove = (event: MouseEvent) => {
      const drag = fillDragRef.current;
      if (!drag) return;
      const element = (document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null)?.closest?.(
        "[data-row][data-col]",
      ) as HTMLElement | null;
      if (!element) return;
      const row = Number(element.dataset.row);
      const col = Number(element.dataset.col);
      if (!Number.isFinite(row) || !Number.isFinite(col)) return;
      const source = drag.source;
      const below = row > source.endRow ? row - source.endRow : 0;
      const above = row < source.startRow ? source.startRow - row : 0;
      const right = col > source.endCol ? col - source.endCol : 0;
      const left = col < source.startCol ? source.startCol - col : 0;
      const vertical = Math.max(below, above);
      const horizontal = Math.max(right, left);
      let target: ClientRange;
      if (!vertical && !horizontal) {
        target = { ...source };
      } else if (vertical >= horizontal) {
        target = { ...source, startRow: Math.min(source.startRow, row), endRow: Math.max(source.endRow, row) };
      } else {
        target = { ...source, startCol: Math.min(source.startCol, col), endCol: Math.max(source.endCol, col) };
      }
      const next = { source, target };
      fillDragRef.current = next;
      setFillDrag(next);
    };
    const onUp = () => {
      const drag = fillDragRef.current;
      fillDragRef.current = null;
      setFillDrag(null);
      if (!drag) return;
      const { source, target } = drag;
      const unchanged =
        source.startRow === target.startRow &&
        source.endRow === target.endRow &&
        source.startCol === target.startCol &&
        source.endCol === target.endCol;
      if (!unchanged) onFillRange(source, target);
      rootRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [fillDrag, onFillRange]);

  // ---------------------------------------- 浮动图片拖拽 / 缩放（Batch 2）
  const floatingDragRef = useRef<{
    mode: "move" | "resize";
    image: FloatingImage;
    startX: number;
    startY: number;
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const beginFloatingDrag = (event: React.MouseEvent, image: FloatingImage, mode: "move" | "resize") => {
    event.preventDefault();
    event.stopPropagation();
    const next = {
      mode,
      image,
      startX: event.clientX,
      startY: event.clientY,
      x: image.x,
      y: image.y,
      w: image.w,
      h: image.h,
    };
    floatingDragRef.current = next;
    setFloatingDrag(next);
  };
  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      const drag = floatingDragRef.current;
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const next =
        drag.mode === "move"
          ? { ...drag, x: Math.max(0, Math.round(drag.x + dx)), y: Math.max(0, Math.round(drag.y + dy)) }
          : { ...drag, w: Math.max(24, Math.round(drag.w + dx)), h: Math.max(24, Math.round(drag.h + dy)) };
      floatingDragRef.current = next;
      setFloatingDrag(next);
    };
    const onUp = () => {
      const drag = floatingDragRef.current;
      if (!drag) return;
      floatingDragRef.current = null;
      setFloatingDrag(null);
      if (drag.mode === "move") onMoveFloatingImage?.(drag.image.id, drag.x, drag.y);
      else onResizeFloatingImage?.(drag.image.id, drag.w, drag.h);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [onMoveFloatingImage, onResizeFloatingImage]);

  // 点击其它位置 / Esc 关闭右键菜单
  useEffect(() => {
    if (!contextMenu) return;
    const onDown = (event: MouseEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.(".sh-cell-menu")) return;
      setContextMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    const stopDragging = () => {
      draggingRef.current = false;
      dragAnchor.current = null;
      pointDragAnchorRef.current = null;
    };
    window.addEventListener("mouseup", stopDragging);
    return () => window.removeEventListener("mouseup", stopDragging);
  }, []);

  useEffect(() => {
    if (!editing) {
      pointSpanRef.current = null;
      pointDragAnchorRef.current = null;
    }
  }, [editing]);

  // 进入单元格编辑时，把光标放到内容末尾：受控 textarea 挂载时默认光标在开头，
  // 否则「选中单元格后连续键入」会把后续字符插到首字符前面（"10" -> "01"）。
  useEffect(() => {
    if (!editing || editing.source === "formula") return;
    const element = editInputRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const end = element.value.length;
    setInlineCaret(end);
    setInlineSuggestIndex(0);
    try {
      element.setSelectionRange(end, end);
    } catch {
      // 某些浏览器在不可见元素上会抛错，忽略即可
    }
    // 只在「进入编辑」时执行，不随每次按键重跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.row, editing?.col, editing?.source]);

  const inlineFormulaAnalysis = useMemo(
    () =>
      editing && editing.source !== "formula"
        ? analyzeFormulaAtCaret(editing.draft, inlineCaret)
        : { isFormula: false, suggest: null, callHint: null },
    [editing, inlineCaret],
  );

  useEffect(() => {
    setInlineSuggestIndex(0);
  }, [inlineFormulaAnalysis.suggest?.prefix, inlineFormulaAnalysis.suggest?.tokenStart]);

  const formulaRefHighlights = useMemo(
    () =>
      editing && editing.draft.trimStart().startsWith("=")
        ? extractFormulaReferences(editing.draft, sheet.name, sheet.rowCount, sheet.colCount)
        : [],
    [editing, sheet.name, sheet.rowCount, sheet.colCount],
  );

  // ------------------------------------------------------------ 列宽行高拖拽
  useEffect(() => {
    if (!resizing) return;
    const onMove = (event: MouseEvent) => {
      const delta = resizing.axis === "col" ? event.clientX - resizing.startPos : event.clientY - resizing.startPos;
      const size = clamp(resizing.startSize + delta, resizing.axis === "col" ? 40 : 18, resizing.axis === "col" ? 800 : 400);
      setResizing((current) => (current ? { ...current, size } : current));
    };
    const onUp = () => {
      setResizing((current) => {
        if (!current) return current;
        if (current.axis === "col") onColumnResize(current.index, Math.round(current.size));
        else onRowResize(current.index, Math.round(current.size));
        return null;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizing, onColumnResize, onRowResize]);

  const beginResize = (event: React.MouseEvent, axis: "col" | "row", index: number) => {
    event.preventDefault();
    event.stopPropagation();
    setResizing({
      axis,
      index,
      startPos: axis === "col" ? event.clientX : event.clientY,
      startSize: axis === "col" ? colWidthOf(index) : rowHeightOf(index),
      size: axis === "col" ? colWidthOf(index) : rowHeightOf(index),
    });
  };

  const autoFitColumn = (col: number) => {
    const headerWidth = measureTextDisplayWidth(colLabel(col), 12, true) + 28;
    let widest = Math.max(48, headerWidth);
    const maxRow = Math.min(sheet.rowCount, 600);
    for (let row = 0; row < maxRow; row += 1) {
      if (filteredRows?.has(row)) continue;
      const ref = cellKey(row, col);
      const cell = sheet.cells[ref];
      const text = cellDisplayText(cell, computed[ref]);
      if (!text) continue;
      const fontSize = cell?.style?.fontSize ?? 12.5;
      const bold = Boolean(cell?.style?.bold);
      const lines = text.split(/\r?\n/);
      const maxLinePx = Math.max(...lines.map((line) => measureTextDisplayWidth(line, fontSize, bold)));
      const hasDrop = Boolean(validationForCell(sheet, row, col)?.type === "list");
      const hasFilter = Boolean(
        props.filterHeader &&
          row === props.filterHeader.headerRow &&
          col >= props.filterHeader.startCol &&
          col <= props.filterHeader.endCol,
      );
      const extra = 18 + (hasDrop ? 20 : 0) + (hasFilter ? 20 : 0);
      widest = Math.max(widest, Math.min(480, Math.ceil(maxLinePx + extra)));
    }
    onColumnResize(col, Math.round(widest));
  };

  const autoFitRow = (row: number) => {
    let tallest = DEFAULT_ROW_H;
    const maxCol = Math.min(sheet.colCount, 120);
    for (let col = 0; col < maxCol; col += 1) {
      if (hiddenCols?.has(col)) continue;
      const ref = cellKey(row, col);
      const cell = sheet.cells[ref];
      const text = cellDisplayText(cell, computed[ref]);
      if (!text) continue;
      const fontSize = cell?.style?.fontSize ?? 12.5;
      const lineHeight = Math.ceil(fontSize * 1.45);
      const explicitLines = text.split(/\r?\n/);
      let lineCount = explicitLines.length;
      if (cell?.style?.wrap) {
        const colW = Math.max(32, colWidthOf(col) - 14);
        lineCount = explicitLines.reduce(
          (sum, line) => sum + Math.max(1, Math.ceil(measureTextDisplayWidth(line, fontSize, Boolean(cell.style?.bold)) / colW)),
          0,
        );
      }
      tallest = Math.max(tallest, Math.min(320, lineCount * lineHeight + 8));
    }
    onRowResize(row, Math.round(tallest));
  };

  const selectColumn = (col: number, extend: boolean) => {
    if (extend) onSelectionChange({ anchor: selection.anchor, focus: { row: sheet.rowCount - 1, col } });
    else onSelectionChange({ anchor: { row: 0, col }, focus: { row: sheet.rowCount - 1, col } });
  };
  const selectRow = (row: number, extend: boolean) => {
    if (extend) onSelectionChange({ anchor: selection.anchor, focus: { row, col: sheet.colCount - 1 } });
    else onSelectionChange({ anchor: { row, col: 0 }, focus: { row, col: sheet.colCount - 1 } });
  };

  // --------------------------------------------------------------- 键盘
  const moveFocus = (row: number, col: number, extend: boolean) => {
    const nextRow = clamp(row, 0, sheet.rowCount - 1);
    const nextCol = clamp(col, 0, sheet.colCount - 1);
    onSelectionChange({
      anchor: extend ? selection.anchor : { row: nextRow, col: nextCol },
      focus: { row: nextRow, col: nextCol },
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    if (event.nativeEvent.isComposing || event.key === "Process" || event.keyCode === 229) return;
    const meta = event.ctrlKey || event.metaKey;
    const focus = selection.focus;
    switch (event.key) {
      case "ArrowUp": {
        event.preventDefault();
        if (meta) {
          const edge = jumpToDataEdge(sheet, computed, focus.row, focus.col, -1, 0, filteredRows, hiddenCols);
          moveFocus(edge.row, edge.col, event.shiftKey);
        } else {
          moveFocus(stepVisibleIndex(focus.row, -1, sheet.rowCount, filteredRows), focus.col, event.shiftKey);
        }
        return;
      }
      case "ArrowDown": {
        event.preventDefault();
        if (meta) {
          const edge = jumpToDataEdge(sheet, computed, focus.row, focus.col, 1, 0, filteredRows, hiddenCols);
          moveFocus(edge.row, edge.col, event.shiftKey);
        } else {
          moveFocus(stepVisibleIndex(focus.row, 1, sheet.rowCount, filteredRows), focus.col, event.shiftKey);
        }
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        if (meta) {
          const edge = jumpToDataEdge(sheet, computed, focus.row, focus.col, 0, -1, filteredRows, hiddenCols);
          moveFocus(edge.row, edge.col, event.shiftKey);
        } else {
          moveFocus(focus.row, stepVisibleIndex(focus.col, -1, sheet.colCount, hiddenCols), event.shiftKey);
        }
        return;
      }
      case "ArrowRight": {
        event.preventDefault();
        if (meta) {
          const edge = jumpToDataEdge(sheet, computed, focus.row, focus.col, 0, 1, filteredRows, hiddenCols);
          moveFocus(edge.row, edge.col, event.shiftKey);
        } else {
          moveFocus(focus.row, stepVisibleIndex(focus.col, 1, sheet.colCount, hiddenCols), event.shiftKey);
        }
        return;
      }
      case "Tab":
        event.preventDefault();
        moveFocus(
          focus.row,
          stepVisibleIndex(focus.col, event.shiftKey ? -1 : 1, sheet.colCount, hiddenCols),
          false,
        );
        return;
      case "Enter":
        event.preventDefault();
        moveFocus(
          stepVisibleIndex(focus.row, event.shiftKey ? -1 : 1, sheet.rowCount, filteredRows),
          focus.col,
          false,
        );
        return;
      case "Delete":
      case "Backspace":
        event.preventDefault();
        onDeleteSelection();
        return;
      case "F2":
        event.preventDefault();
        onStartEdit(focus.row, focus.col, "edit");
        return;
      case "Home":
        event.preventDefault();
        if (meta) moveFocus(0, 0, false);
        else moveFocus(focus.row, 0, event.shiftKey);
        return;
      case "End":
        event.preventDefault();
        moveFocus(focus.row, sheet.colCount - 1, event.shiftKey);
        return;
      case "PageDown":
        event.preventDefault();
        moveFocus(focus.row + Math.max(5, Math.floor(viewport.height / DEFAULT_ROW_H) - 1), focus.col, event.shiftKey);
        return;
      case "PageUp":
        event.preventDefault();
        moveFocus(focus.row - Math.max(5, Math.floor(viewport.height / DEFAULT_ROW_H) - 1), focus.col, event.shiftKey);
        return;
      case "a":
      case "A":
        if (meta) {
          event.preventDefault();
          onSelectionChange({ anchor: { row: 0, col: 0 }, focus: { row: sheet.rowCount - 1, col: sheet.colCount - 1 } });
        }
        return;
      default:
        break;
    }
    if (meta || event.altKey) return;
    if (event.key.length === 1) {
      event.preventDefault();
      onStartEdit(focus.row, focus.col, "typing", event.key);
    }
  };

  const handleCopy = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (editing) return;
    event.preventDefault();
    const text = buildCopyText();
    event.clipboardData.setData("text/plain", text);
    onCopySelection();
  };
  const handleCut = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (editing) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", buildCopyText());
    onCopySelection();
    onDeleteSelection();
  };
  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    onPasteText(text);
  };

  // --------------------------------------------------------------- 渲染
  const cellElements = (cells: RenderCell[], translate: { x: number; y: number }): ReactElement[] =>
    cells.map(({ ref, row, col, rowSpan, colSpan, cell, computed: computedCell }) => {
      const baseStyle = cell?.style;
      const left = layout.colOffsets[col] + translate.x;
      const top = layout.rowOffsets[row] + translate.y;
      const width = layout.colOffsets[col + colSpan] - layout.colOffsets[col];
      const height = layout.rowOffsets[row + rowSpan] - layout.rowOffsets[row];
      if (width <= 0 || height <= 0) return <span key={ref} style={{ display: "none" }} />;
      const text = cellDisplayText(cell, computedCell);
      const align = cellTextAlign(cell, computedCell);
      const displayed = {
        value: computedCell?.value ?? cell?.input ?? null,
        display: text,
      };
      const visual = conditionalFormat?.visualFor(row, col, displayed);
      // Batch 3：套用表格格式的视觉（表头底色/加粗、隔行底色、边框）作为基础层，
      // 条件格式最后叠加（与 Excel 的优先级一致）。
      const tableHit = tableRangeAt(sheet, row, col);
      const tableStyle = tableHit
        ? tableRangeCellStyle(tableHit.table, tableHit.rowOffset, tableHit.colOffset)
        : undefined;
      const style = {
        ...(baseStyle ?? {}),
        ...(tableStyle ?? {}),
        ...(visual?.style ?? {}),
        ...(visual?.colorScale ? { bg: visual.colorScale } : {}),
      };
      const sparkline = sparklineByRef.get(ref);
      const sparklineData = sparkline ? sparklinePointsByRef.get(sparkline.id) ?? [] : [];
      const cellImage = cellImageAt(sheet, row, col);
      const spilled = isSpilledCell(computedCell);
      const readonly = spilled || (!props.unlocked && cellReadonlyByProtection(sheet, row, col));
      const validation = validationForCell(sheet, row, col);
      const listOptions = validation?.type === "list" ? validation.values ?? [] : [];
      const editingThis = editing?.row === row && editing?.col === col;
      // Batch 10：表头筛选按钮（筛选区域首行、区域内各列；编辑该单元格时隐藏）。
      // Batch 12：多列筛选时所有带条件的列同时高亮。
      const filterHeader = props.filterHeader;
      const filterActive = Boolean(filterHeader && (filterHeader.activeColumns ?? []).includes(col));
      const showFilterButton = Boolean(
        filterHeader &&
          row === filterHeader.headerRow &&
          col >= filterHeader.startCol &&
          col <= filterHeader.endCol &&
          !editingThis,
      );
      // Batch 6：评论指示器（区域评论显示在右上角单元格）与定位高亮。
      const commentMark = props.commentMarks?.[ref];
      const commentHighlighted = Boolean(
        props.commentHighlight &&
          row >= props.commentHighlight.startRow &&
          row <= props.commentHighlight.endRow &&
          col >= props.commentHighlight.startCol &&
          col <= props.commentHighlight.endCol,
      );
      const iconGlyph = visual?.iconSet
        ? ICON_GLYPHS[visual.iconSet.iconSet]?.[visual.iconSet.level] ?? "●"
        : undefined;
      // Batch 9：数据条方向（rtl 镜像到右侧）、实心/边框标记。
      const dataBar = visual?.dataBar;
      const dataBarStart = dataBar ? Math.min(dataBar.ratio, dataBar.zeroRatio) : 0;
      const dataBarSpan = dataBar ? Math.abs(dataBar.ratio - dataBar.zeroRatio) : 0;
      const dataBarLeft = dataBar && dataBar.direction === "rtl" ? 1 - (dataBarStart + dataBarSpan) : dataBarStart;
      return (
        <div
          key={ref}
          data-testid="sheet-cell"
          data-ref={ref}
          data-row={row}
          data-col={col}
          data-cf={visual ? "1" : undefined}
          data-cf-type={visual?.matched}
          data-table={tableHit ? "1" : undefined}
          data-table-style={tableHit?.table.style}
          data-sparkline={sparkline ? "1" : undefined}
          data-cell-image={cellImage ? "1" : undefined}
          data-readonly={readonly ? "1" : undefined}
          data-spilled={spilled ? "1" : undefined}
          data-spill-host={computedCell?.spillHost}
          data-comment={commentMark ? "1" : undefined}
          data-comment-highlight={commentHighlighted ? "1" : undefined}
          className={`sh-cell ${readonly ? "readonly" : ""} ${spilled ? "spilled" : ""} ${cellImage && text ? "has-image" : ""} ${commentHighlighted ? "comment-flash" : ""}`}
          style={{
            left,
            top,
            width,
            height,
            ...styleCss(style),
            justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start",
            alignItems: style?.valign === "top" ? "flex-start" : style?.valign === "bottom" ? "flex-end" : "center",
          }}
          title={
            cellImage
              ? `${cellImage.ref} 单元格图片${text ? `\n${text}` : ""}${cell?.note ? `\n备注：${cell.note}` : ""}`
              : spilled
                ? `${spillCellTitle(computedCell)}${text ? `\n${text}` : ""}`
                : sparkline
                  ? `迷你图：${sparkline.sourceRange}${cell?.note ? `\n备注：${cell.note}` : ""}`
                  : cell?.note
                    ? `${text}\n备注：${cell.note}`
                    : text
          }
        >
          {dataBar && (
            <span
              className={`sh-databar ${dataBar.negative ? "negative" : ""} ${dataBar.solid ? "solid" : ""} ${
                dataBar.border ? "bordered" : ""
              }`}
              data-testid="sheet-databar"
              data-ratio={dataBar.ratio.toFixed(3)}
              data-direction={dataBar.direction}
              data-solid={dataBar.solid ? "1" : undefined}
              data-border={dataBar.border ? "1" : undefined}
              style={{
                left: `${dataBarLeft * 100}%`,
                width: `${dataBarSpan * 100}%`,
                backgroundColor: dataBar.negative ? dataBar.negativeColor : dataBar.positiveColor,
              }}
            />
          )}
          {visual?.colorScale && (
            <span className="sh-colorscale" data-testid="sheet-colorscale" style={{ background: visual.colorScale }} />
          )}
          {iconGlyph && visual?.iconSet && (
            <span
              className={`sh-cf-icon level-${visual.iconSet.level}`}
              data-testid="sheet-icon-set"
              data-icon-set={visual.iconSet.iconSet}
              data-level={visual.iconSet.level}
              data-levels={visual.iconSet.levels}
              aria-label={`图标等级 ${visual.iconSet.level + 1}/${visual.iconSet.levels}`}
            >
              {iconGlyph}
            </span>
          )}
          {cellImage && (
            <img
              className={`sh-cell-image ${text ? "corner" : ""}`}
              data-testid="sheet-cell-image"
              data-image-id={cellImage.id}
              src={cellImage.url}
              alt={`单元格图片 ${cellImage.ref}`}
              draggable={false}
              style={{
                objectFit: cellImage.mode === "cover" ? "cover" : "contain",
                ...(cellImage.width ? { width: cellImage.width } : {}),
                ...(cellImage.height ? { height: cellImage.height } : {}),
              }}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onPreviewImage?.(cellImage.url);
              }}
            />
          )}
          {sparkline ? (
            <SparklineCell sparkline={sparkline} values={sparklineData} width={width} height={height} />
          ) : listOptions.length > 0 && text && listOptions.includes(text) ? (
            <span className="sh-cell-text sh-cell-text-pill">
              <span
                className="sh-cell-pill"
                data-testid="sheet-validation-pill"
                style={{
                  background: validationOptionPillTone(text, listOptions).bg,
                  color: validationOptionPillTone(text, listOptions).color,
                  borderColor: validationOptionPillTone(text, listOptions).border,
                }}
              >
                {text}
              </span>
            </span>
          ) : (
            <span className="sh-cell-text">{text}</span>
          )}
          {cell?.note && (
            <button
              type="button"
              className="sh-note-indicator"
              data-testid="sheet-note-indicator"
              title={cell.note}
              aria-label={`单元格备注：${cell.note}`}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onOpenNote(row, col);
              }}
            />
          )}
          {commentMark && (
            <button
              type="button"
              className={`sh-comment-indicator ${commentMark.unresolved ? "" : "settled"}`}
              data-testid="sheet-comment-indicator"
              data-count={commentMark.count}
              data-unresolved={commentMark.unresolved}
              title={`${commentMark.count} 条评论${commentMark.unresolved ? `，${commentMark.unresolved} 个未解决` : "（已全部解决）"}；点击打开评论面板`}
              aria-label={`${ref} 有 ${commentMark.count} 条评论，${commentMark.unresolved} 个未解决`}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                props.onOpenComments?.();
              }}
            >
              {commentMark.unresolved > 0 && <span className="sh-comment-badge">{commentMark.unresolved}</span>}
            </button>
          )}
          {showFilterButton && (
            <button
              type="button"
              className={`sh-filter-btn ${filterActive ? "active" : ""}`}
              data-testid="sheet-filter-button"
              data-filtered={filterActive ? "1" : undefined}
              aria-label={`${colLabel(col)} 列筛选${filterActive ? "（已筛选）" : ""}`}
              title={filterActive ? `${colLabel(col)} 列已筛选：点击修改/清除` : `${colLabel(col)} 列筛选`}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                props.onFilterButton?.(col, {
                  left: rect.left,
                  top: rect.top,
                  width: rect.width,
                  height: rect.height,
                });
              }}
            >
              ▾
            </button>
          )}
          {listOptions.length > 0 && !editingThis && (
            <button
              type="button"
              className="sh-cell-drop"
              data-testid="sheet-validation-arrow"
              aria-label="选择数据验证选项"
              title="从列表中选择"
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setValidationPicker({
                  row,
                  col,
                  options: listOptions,
                  left: ROW_HEADER_W + layout.colOffsets[col] - (col < lockedCols ? 0 : scroll.left),
                  top: COL_HEADER_H + layout.rowOffsets[row + 1] - (row < lockedRows ? 0 : scroll.top),
                });
              }}
            >
              ▾
            </button>
          )}
        </div>
      );
    });

  const formulaReferenceFrames = (layer: LayerRect, translate: { x: number; y: number }): ReactElement[] => {
    if (!formulaRefHighlights.length) return [];
    const elements: ReactElement[] = [];
    formulaRefHighlights.forEach((highlight, idx) => {
      const intersect: LayerRect = {
        rowStart: Math.max(highlight.startRow, layer.rowStart),
        rowEnd: Math.min(highlight.endRow, layer.rowEnd),
        colStart: Math.max(highlight.startCol, layer.colStart),
        colEnd: Math.min(highlight.endCol, layer.colEnd),
      };
      if (intersect.rowEnd < intersect.rowStart || intersect.colEnd < intersect.colStart) return;
      const width = Math.max(0, layout.colOffsets[intersect.colEnd + 1] - layout.colOffsets[intersect.colStart]);
      const height = Math.max(0, layout.rowOffsets[intersect.rowEnd + 1] - layout.rowOffsets[intersect.rowStart]);
      if (width <= 0 || height <= 0) return;
      elements.push(
        <div
          key={`fref-${idx}-${highlight.raw}`}
          className="sh-formula-ref-box"
          data-testid="sheet-formula-ref-highlight"
          data-ref-range={highlight.raw}
          style={{
            left: layout.colOffsets[intersect.colStart] + translate.x,
            top: layout.rowOffsets[intersect.rowStart] + translate.y,
            width,
            height,
            borderColor: highlight.color,
            background: `color-mix(in srgb, ${highlight.color} 10%, transparent)`,
          }}
        />,
      );
    });
    return elements;
  };

  const selectionFrame = (layer: LayerRect, translate: { x: number; y: number }): ReactElement | null => {
    const rect = selectionRect(selection);
    const intersect: LayerRect = {
      rowStart: Math.max(rect.startRow, layer.rowStart),
      rowEnd: Math.min(rect.endRow, layer.rowEnd),
      colStart: Math.max(rect.startCol, layer.colStart),
      colEnd: Math.min(rect.endCol, layer.colEnd),
    };
    if (intersect.rowEnd < intersect.rowStart || intersect.colEnd < intersect.colStart) return null;
    const single = rect.startRow === rect.endRow && rect.startCol === rect.endCol;
    return (
      <div
        className={`sh-selection ${single ? "single" : ""}`}
        style={{
          left: layout.colOffsets[intersect.colStart] + translate.x,
          top: layout.rowOffsets[intersect.rowStart] + translate.y,
          width: Math.max(0, layout.colOffsets[intersect.colEnd + 1] - layout.colOffsets[intersect.colStart]),
          height: Math.max(0, layout.rowOffsets[intersect.rowEnd + 1] - layout.rowOffsets[intersect.rowStart]),
        }}
      />
    );
  };

  /** 选区右下角的填充柄；渲染在四个层里各自的位置（冻结区域也能拖）。 */
  const fillHandle = (layer: LayerRect, translate: { x: number; y: number }): ReactElement | null => {
    const rect = selectionRect(selection);
    if (rect.endRow < layer.rowStart || rect.endRow > layer.rowEnd) return null;
    if (rect.endCol < layer.colStart || rect.endCol > layer.colEnd) return null;
    return (
      <div
        className="sh-fill-handle"
        data-testid="sheet-fill-handle"
        title="拖拽填充（公式按相对引用重写）"
        style={{
          left: layout.colOffsets[rect.endCol + 1] + translate.x - 4,
          top: layout.rowOffsets[rect.endRow + 1] + translate.y - 4,
        }}
        onMouseDown={beginFill}
      />
    );
  };

  /** 填充预览：只画目标区域的虚线框。 */
  const fillPreview = (() => {
    if (!fillDrag) return null;
    const { target } = fillDrag;
    const left = layout.colOffsets[target.startCol] ?? 0;
    const top = layout.rowOffsets[target.startRow] ?? 0;
    const width = (layout.colOffsets[target.endCol + 1] ?? 0) - left;
    const height = (layout.rowOffsets[target.endRow + 1] ?? 0) - top;
    if (width <= 0 || height <= 0) return null;
    return (
      <div
        className="sh-fill-preview"
        data-testid="sheet-fill-preview"
        style={{ left, top, width, height }}
      />
    );
  })();

  /** 右键单元格上的迷你图（菜单里可删除）。 */
  const sheetSparklineAtMenu = contextMenu
    ? (sheet.sparklines ?? []).find((sparkline) => sparkline.ref === cellKey(contextMenu.row, contextMenu.col))
    : undefined;

  /** 分组折叠按钮：渲染在分组起始行/列表头上（折叠时保留起始行/列作为「+」落点）。 */
  const groupToggle = (orientation: "row" | "col", index: number): ReactElement | null => {
    const toggles = orientation === "row" ? rowGroupToggles : colGroupToggles;
    const toggle = toggles.find((entry) => entry.index === index);
    if (!toggle) return null;
    const unit = orientation === "row" ? "行" : "列";
    // Batch 15：分组层级 1–7 → 表头层级指示条（data-level 便于测试与样式）。
    const level = Math.min(7, Math.max(1, Math.trunc(toggle.group.level ?? 1)));
    return (
      <button
        type="button"
        className={`sh-group-toggle ${toggle.group.collapsed ? "collapsed" : "expanded"}`}
        data-testid={orientation === "row" ? "sheet-group-toggle-row" : "sheet-group-toggle-col"}
        data-group-id={toggle.group.id}
        data-collapsed={toggle.group.collapsed ? "1" : "0"}
        data-level={level}
        title={`${toggle.group.collapsed ? "展开" : "折叠"} ${level} 级分组（第 ${toggle.group.start + 1}-${toggle.group.end + 1} ${unit}，隐藏 ${toggle.memberCount} ${unit}）`}
        aria-label={toggle.group.collapsed ? "展开分组" : "折叠分组"}
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggleGroup(toggle.group);
        }}
      >
        <span
          className="sh-group-level"
          data-testid={orientation === "row" ? "sheet-group-level-row" : "sheet-group-level-col"}
          data-level={level}
          title={`分组层级 ${level}`}
          aria-label={`${level} 级分组`}
        >
          {Array.from({ length: level }, (_value, levelIndex) => (
            <span key={levelIndex} className="sh-group-level-bar" />
          ))}
        </span>
        {toggle.group.collapsed ? "+" : "−"}
      </button>
    );
  };

  const activeCell = (layer: LayerRect, translate: { x: number; y: number }): ReactElement | null => {
    const { row, col } = selection.focus;
    if (row < layer.rowStart || row > layer.rowEnd || col < layer.colStart || col > layer.colEnd) return null;
    const width = layout.colOffsets[col + 1] - layout.colOffsets[col];
    const height = layout.rowOffsets[row + 1] - layout.rowOffsets[row];
    if (width <= 0 || height <= 0) return null;
    return (
      <div
        className="sh-active-cell"
        style={{
          left: layout.colOffsets[col] + translate.x,
          top: layout.rowOffsets[row] + translate.y,
          width,
          height,
        }}
      />
    );
  };

  const editingPosition = editing
    ? {
        left:
          ROW_HEADER_W +
          layout.colOffsets[editing.col] -
          (editing.col < lockedCols ? 0 : scroll.left),
        top:
          COL_HEADER_H +
          layout.rowOffsets[editing.row] -
          (editing.row < lockedRows ? 0 : scroll.top),
        width: Math.max(60, layout.colOffsets[editing.col + 1] - layout.colOffsets[editing.col]),
        height: Math.max(24, layout.rowOffsets[editing.row + 1] - layout.rowOffsets[editing.row]),
      }
    : null;

  const mainLayer: LayerRect = {
    rowStart: Math.max(lockedRows, mainRowStart),
    rowEnd: Math.max(lockedRows, mainRowEnd),
    colStart: Math.max(lockedCols, mainColStart),
    colEnd: Math.max(lockedCols, mainColEnd),
  };
  const rect = selectionRect(selection);

  const resizeGuide =
    resizing && resizing.axis === "col" ? (
      <div
        className="sh-resize-guide vertical"
        style={{
          left: ROW_HEADER_W + layout.colOffsets[resizing.index + 1] - (resizing.index >= lockedCols ? scroll.left : 0),
        }}
      />
    ) : resizing ? (
      <div
        className="sh-resize-guide horizontal"
        style={{
          top: COL_HEADER_H + layout.rowOffsets[resizing.index + 1] - (resizing.index >= lockedRows ? scroll.top : 0),
        }}
      />
    ) : null;

  return (
    <div
      className="sh-grid"
      ref={rootRef}
      tabIndex={0}
      role="grid"
      aria-label="表格网格"
      data-testid="sheets-grid"
      aria-rowcount={sheet.rowCount}
      aria-colcount={sheet.colCount}
      onKeyDown={handleKeyDown}
      onCompositionStart={() => {
        if (!editing) {
          onStartEdit(selection.focus.row, selection.focus.col, "typing", "");
        }
      }}
      onMouseDown={handleMouseDown}
      onMouseOver={handleMouseOver}
      onDoubleClick={handleDoubleClick}
      onCopy={handleCopy}
      onCut={handleCut}
      onPaste={handlePaste}
      onContextMenu={handleContextMenu}
    >
      <div className="sh-grid-head">
        <div className="sh-corner" aria-hidden>
          <span />
        </div>
        <div className="sh-head-viewport">
          <div className="sh-head-track" style={{ transform: `translateX(${-scroll.left}px)` }}>
            {Array.from(
              { length: Math.max(0, mainColEnd - Math.max(lockedCols, mainColStart) + 1) },
              (_value, index) => {
                const col = Math.max(lockedCols, mainColStart) + index;
                if (col < 0 || col >= sheet.colCount) return null;
                if (colWidthOf(col) <= 0) return null;
                const selected = col >= rect.startCol && col <= rect.endCol;
                return (
                  <div
                    key={col}
                    className={`sh-colhead ${selected ? "selected" : ""}`}
                    data-col-head={col}
                    style={{ left: layout.colOffsets[col], width: colWidthOf(col) }}
                    onMouseDown={(event) => {
                      if (event.button !== 0) return;
                      event.preventDefault();
                      event.stopPropagation();
                      rootRef.current?.focus({ preventScroll: true });
                      selectColumn(col, event.shiftKey);
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      autoFitColumn(col);
                    }}
                    title={`${colLabel(col)} 列（拖拽边缘调整宽度，双击自适应，右键菜单）`}
                  >
                    <span>{colLabel(col)}</span>
                    {groupToggle("col", col)}
                    <span className="sh-col-resize" onMouseDown={(event) => beginResize(event, "col", col)} />
                  </div>
                );
              },
            )}
          </div>
          {lockedCols > 0 && (
            <div className="sh-head-frozen" style={{ width: layout.frozenWidth }}>
              {Array.from({ length: lockedCols }, (_value, col) => {
                const selected = col >= rect.startCol && col <= rect.endCol;
                if (colWidthOf(col) <= 0) return null;
                return (
                  <div
                    key={col}
                    className={`sh-colhead ${selected ? "selected" : ""}`}
                    data-col-head={col}
                    style={{ left: layout.colOffsets[col], width: colWidthOf(col) }}
                    onMouseDown={(event) => {
                      if (event.button !== 0) return;
                      event.preventDefault();
                      event.stopPropagation();
                      rootRef.current?.focus({ preventScroll: true });
                      selectColumn(col, event.shiftKey);
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      autoFitColumn(col);
                    }}
                    title={`${colLabel(col)} 列（冻结，双击自适应，右键菜单）`}
                  >
                    <span>{colLabel(col)}</span>
                    {groupToggle("col", col)}
                    <span className="sh-col-resize" onMouseDown={(event) => beginResize(event, "col", col)} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="sh-grid-body">
        <div className="sh-side">
          <div className="sh-side-track" style={{ transform: `translateY(${-scroll.top}px)` }}>
            {Array.from(
              { length: Math.max(0, maxRowEnd - Math.max(lockedRows, frozenRowStart) + 1) },
              (_value, index) => {
                const row = Math.max(lockedRows, frozenRowStart) + index;
                if (row < 0 || row >= sheet.rowCount || filteredRows?.has(row)) return null;
                const selected = row >= rect.startRow && row <= rect.endRow;
                return (
                  <div
                    key={row}
                    className={`sh-rowhead ${selected ? "selected" : ""}`}
                    data-row-head={row}
                    style={{ top: layout.rowOffsets[row], height: rowHeightOf(row) }}
                    onMouseDown={(event) => {
                      if (event.button !== 0) return;
                      event.preventDefault();
                      event.stopPropagation();
                      rootRef.current?.focus({ preventScroll: true });
                      selectRow(row, event.shiftKey);
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      autoFitRow(row);
                    }}
                    title={`第 ${row + 1} 行（拖拽边缘调整高度，双击自适应，右键菜单）`}
                  >
                    <span>{row + 1}</span>
                    {groupToggle("row", row)}
                    <span className="sh-row-resize" onMouseDown={(event) => beginResize(event, "row", row)} />
                  </div>
                );
              },
            )}
          </div>
          {lockedRows > 0 && (
            <div className="sh-side-frozen" style={{ height: layout.frozenHeight }}>
              {Array.from({ length: lockedRows }, (_value, row) => {
                const selected = row >= rect.startRow && row <= rect.endRow;
                return (
                  <div
                    key={row}
                    className={`sh-rowhead ${selected ? "selected" : ""}`}
                    data-row-head={row}
                    style={{ top: layout.rowOffsets[row], height: rowHeightOf(row) }}
                    onMouseDown={(event) => {
                      if (event.button !== 0) return;
                      event.preventDefault();
                      event.stopPropagation();
                      rootRef.current?.focus({ preventScroll: true });
                      selectRow(row, event.shiftKey);
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      autoFitRow(row);
                    }}
                    title={`第 ${row + 1} 行（冻结，双击自适应，右键菜单）`}
                  >
                    <span>{row + 1}</span>
                    {groupToggle("row", row)}
                    <span className="sh-row-resize" onMouseDown={(event) => beginResize(event, "row", row)} />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="sh-viewport" ref={scrollRef} onScroll={handleScroll}>
          <div className="sh-canvas" style={{ width: layout.totalWidth, height: layout.totalHeight }}>
            {cellElements(mainCells, { x: 0, y: 0 })}
            {/* Batch 2：浮动图片（悬浮于网格上，可拖动/缩放/删除）。 */}
            {(sheet.floatingImages ?? []).map((image) => {
              const drag = floatingDrag?.mode === "move" && floatingDrag.image.id === image.id ? floatingDrag : null;
              const resize = floatingDrag?.mode === "resize" && floatingDrag.image.id === image.id ? floatingDrag : null;
              const preview = drag ?? resize;
              const style = preview
                ? { left: preview.x, top: preview.y, width: preview.w, height: preview.h }
                : floatingImageStyle(image);
              return (
                <div
                  key={image.id}
                  className={`sh-floating-image ${floatingDrag?.image.id === image.id ? "dragging" : ""}`}
                  data-testid="sheet-floating-image"
                  data-image-id={image.id}
                  style={style}
                  title="拖动移动，右下角缩放，点 ✕ 删除"
                  onMouseDown={(event) => beginFloatingDrag(event, image, "move")}
                  onClick={(event) => event.stopPropagation()}
                >
                  <img src={image.url} alt="浮动图片" draggable={false} />
                  <button
                    type="button"
                    className="sh-floating-delete"
                    data-testid="sheet-delete-floating-image"
                    aria-label="删除浮动图片"
                    title="删除浮动图片"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onDeleteFloatingImage?.(image.id);
                    }}
                  >
                    ✕
                  </button>
                  <span
                    className="sh-floating-resize"
                    data-testid="sheet-resize-floating-image"
                    title="拖拽缩放"
                    onMouseDown={(event) => beginFloatingDrag(event, image, "resize")}
                  />
                </div>
              );
            })}
            {(sheet.charts ?? []).map((chart) => (
              <div
                key={chart.id}
                className="sh-chart-box"
                data-chart-id={chart.id}
                style={{ left: chart.x, top: chart.y, width: chart.w, height: chart.h }}
                title={`${chart.title ?? "图表"}（双击编辑）`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectChart?.(sheet.id, chart);
                }}
              >
                <ChartSvg chart={chart} data={chartDataFor(sheet, props.allComputed, chart, props.sheetNames)} />
              </div>
            ))}
            {formulaReferenceFrames(mainLayer, { x: 0, y: 0 })}
            {selectionFrame(mainLayer, { x: 0, y: 0 })}
            {activeCell(mainLayer, { x: 0, y: 0 })}
            {fillPreview}
            {fillHandle(mainLayer, { x: 0, y: 0 })}
          </div>
        </div>

        {lockedRows > 0 && (
          <div className="sh-frozen-layer sh-frozen-top" style={{ left: ROW_HEADER_W, height: layout.frozenHeight }}>
            <div style={{ position: "relative", width: "100%", height: "100%", transform: `translateX(${-scroll.left}px)` }}>
              {cellElements(frozenRowCells, { x: 0, y: 0 })}
              {formulaReferenceFrames(
                { rowStart: 0, rowEnd: lockedRows - 1, colStart: Math.max(lockedCols, mainColStart), colEnd: mainColEnd },
                { x: 0, y: 0 },
              )}
              {selectionFrame(
                { rowStart: 0, rowEnd: lockedRows - 1, colStart: Math.max(lockedCols, mainColStart), colEnd: mainColEnd },
                { x: 0, y: 0 },
              )}
              {activeCell({ rowStart: 0, rowEnd: lockedRows - 1, colStart: lockedCols, colEnd: sheet.colCount - 1 }, { x: 0, y: 0 })}
              {fillHandle(
                { rowStart: 0, rowEnd: lockedRows - 1, colStart: Math.max(lockedCols, mainColStart), colEnd: mainColEnd },
                { x: 0, y: 0 },
              )}
            </div>
          </div>
        )}

        {lockedCols > 0 && (
          <div className="sh-frozen-layer sh-frozen-left" style={{ left: ROW_HEADER_W, width: layout.frozenWidth }}>
            <div style={{ position: "relative", width: "100%", height: "100%", transform: `translateY(${-scroll.top}px)` }}>
              {cellElements(frozenColCells, { x: 0, y: 0 })}
              {formulaReferenceFrames(
                { rowStart: Math.max(lockedRows, mainRowStart), rowEnd: mainRowEnd, colStart: 0, colEnd: lockedCols - 1 },
                { x: 0, y: 0 },
              )}
              {selectionFrame(
                { rowStart: Math.max(lockedRows, mainRowStart), rowEnd: mainRowEnd, colStart: 0, colEnd: lockedCols - 1 },
                { x: 0, y: 0 },
              )}
              {activeCell({ rowStart: lockedRows, rowEnd: sheet.rowCount - 1, colStart: 0, colEnd: lockedCols - 1 }, { x: 0, y: 0 })}
              {fillHandle(
                { rowStart: Math.max(lockedRows, mainRowStart), rowEnd: mainRowEnd, colStart: 0, colEnd: lockedCols - 1 },
                { x: 0, y: 0 },
              )}
            </div>
          </div>
        )}

        {lockedRows > 0 && lockedCols > 0 && (
          <div
            className="sh-frozen-layer sh-frozen-corner"
            style={{ left: ROW_HEADER_W, width: layout.frozenWidth, height: layout.frozenHeight }}
          >
            <div style={{ position: "relative", width: "100%", height: "100%" }}>
              {cellElements(cornerCells, { x: 0, y: 0 })}
              {formulaReferenceFrames({ rowStart: 0, rowEnd: lockedRows - 1, colStart: 0, colEnd: lockedCols - 1 }, { x: 0, y: 0 })}
              {selectionFrame({ rowStart: 0, rowEnd: lockedRows - 1, colStart: 0, colEnd: lockedCols - 1 }, { x: 0, y: 0 })}
              {activeCell({ rowStart: 0, rowEnd: lockedRows - 1, colStart: 0, colEnd: lockedCols - 1 }, { x: 0, y: 0 })}
              {fillHandle({ rowStart: 0, rowEnd: lockedRows - 1, colStart: 0, colEnd: lockedCols - 1 }, { x: 0, y: 0 })}
            </div>
          </div>
        )}
      </div>

      {editing && editing.source !== "formula" && editingPosition && (
        <>
          <textarea
            className="sh-edit-input"
            data-testid="sheet-cell-editor"
            ref={editInputRef}
            autoFocus
            value={editing.draft}
            style={{
              left: editingPosition.left,
              top: editingPosition.top,
              width: Math.max(editingPosition.width, editing.draft.startsWith("=") ? 220 : editingPosition.width),
              height: Math.max(editingPosition.height, 24),
              ...styleCss(sheet.cells[cellKey(editing.row, editing.col)]?.style),
            }}
            onClick={(event) => {
              pointSpanRef.current = null;
              const pos = event.currentTarget.selectionStart ?? event.currentTarget.value.length;
              setInlineCaret(pos);
              props.onFormulaCaretChange?.(pos);
            }}
            onKeyUp={(event) => {
              const pos = event.currentTarget.selectionStart ?? event.currentTarget.value.length;
              setInlineCaret(pos);
              props.onFormulaCaretChange?.(pos);
            }}
            onChange={(event) => {
              pointSpanRef.current = null;
              const pos = event.target.selectionStart ?? event.target.value.length;
              setInlineCaret(pos);
              props.onFormulaCaretChange?.(pos);
              onEditDraftChange(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.key === "Process" || event.keyCode === 229) return;
              if (inlineFormulaAnalysis.suggest && inlineFormulaAnalysis.suggest.matches.length > 0) {
                const list = inlineFormulaAnalysis.suggest.matches;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setInlineSuggestIndex((idx) => (idx + 1) % list.length);
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setInlineSuggestIndex((idx) => (idx - 1 + list.length) % list.length);
                  return;
                }
                if (event.key === "Tab" && !event.shiftKey) {
                  event.preventDefault();
                  const picked = list[Math.min(inlineSuggestIndex, list.length - 1)];
                  if (picked) {
                    const next = applyFormulaSuggestion(editing.draft, inlineFormulaAnalysis.suggest, picked.name);
                    pointSpanRef.current = null;
                    onEditDraftChange(next.text);
                    setInlineCaret(next.caret);
                    props.onFormulaCaretChange?.(next.caret);
                    window.requestAnimationFrame(() => {
                      const el = editInputRef.current;
                      if (el) {
                        el.focus({ preventScroll: true });
                        try {
                          el.setSelectionRange(next.caret, next.caret);
                        } catch {
                          // ignore
                        }
                      }
                    });
                  }
                  return;
                }
              }
              if (event.key === "F4") {
                const pos = event.currentTarget.selectionStart ?? editing.draft.length;
                const cycled = cycleReferenceAbsoluteAtCaret(editing.draft, pos);
                if (cycled) {
                  event.preventDefault();
                  pointSpanRef.current = null;
                  onEditDraftChange(cycled.text);
                  setInlineCaret(cycled.caret);
                  props.onFormulaCaretChange?.(cycled.caret);
                  const el = event.currentTarget;
                  window.requestAnimationFrame(() => {
                    try {
                      el.setSelectionRange(cycled.tokenStart, cycled.tokenEnd);
                    } catch {
                      // ignore
                    }
                  });
                  return;
                }
              }
              if (event.key === "Enter" && !event.altKey) {
                event.preventDefault();
                onCommitEdit(event.shiftKey ? "up" : "down");
                // textarea 随后会卸载，把焦点交还网格，键盘导航才能继续。
                rootRef.current?.focus({ preventScroll: true });
              } else if (event.key === "Tab") {
                event.preventDefault();
                onCommitEdit(event.shiftKey ? "left" : "right");
                rootRef.current?.focus({ preventScroll: true });
              } else if (event.key === "Escape") {
                event.preventDefault();
                onCancelEdit();
                rootRef.current?.focus({ preventScroll: true });
              }
            }}
            onBlur={() => onCommitEdit("none")}
            aria-label="编辑单元格"
          />
          {inlineFormulaAnalysis.suggest && inlineFormulaAnalysis.suggest.matches.length > 0 && (
            <div
              className="sh-formula-suggest sh-inline-formula-suggest"
              data-testid="sheet-formula-suggest"
              role="listbox"
              aria-label="公式函数补全"
              style={{
                left: editingPosition.left,
                top: editingPosition.top + Math.max(editingPosition.height, 24) + 3,
              }}
            >
              {inlineFormulaAnalysis.suggest.matches.map((entry, idx) => (
                <button
                  key={entry.name}
                  type="button"
                  role="option"
                  aria-selected={idx === inlineSuggestIndex}
                  className={`sh-formula-suggest-item ${idx === inlineSuggestIndex ? "active" : ""}`}
                  onMouseEnter={() => setInlineSuggestIndex(idx)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const next = applyFormulaSuggestion(editing.draft, inlineFormulaAnalysis.suggest!, entry.name);
                    pointSpanRef.current = null;
                    onEditDraftChange(next.text);
                    setInlineCaret(next.caret);
                    props.onFormulaCaretChange?.(next.caret);
                    window.requestAnimationFrame(() => {
                      const el = editInputRef.current;
                      if (el) {
                        el.focus({ preventScroll: true });
                        try {
                          el.setSelectionRange(next.caret, next.caret);
                        } catch {
                          // ignore
                        }
                      }
                    });
                  }}
                >
                  <span className="sh-formula-fn-name">{entry.name}</span>
                  <span className="sh-formula-fn-cat">{entry.category}</span>
                  <span className="sh-formula-fn-desc">{entry.summary}</span>
                </button>
              ))}
            </div>
          )}
          {!inlineFormulaAnalysis.suggest && inlineFormulaAnalysis.callHint && (
            <div
              className="sh-formula-hint sh-inline-formula-hint"
              data-testid="sheet-formula-hint"
              role="status"
              style={{
                left: editingPosition.left,
                top: editingPosition.top + Math.max(editingPosition.height, 24) + 3,
              }}
            >
              <div className="sh-formula-hint-sig">
                <strong>{inlineFormulaAnalysis.callHint.entry.name}</strong>
                <span>(</span>
                {inlineFormulaAnalysis.callHint.entry.params.map((param, idx) => (
                  <span key={`${param}-${idx}`}>
                    {idx > 0 && <span className="sh-formula-hint-comma">, </span>}
                    <span
                      className={
                        idx === inlineFormulaAnalysis.callHint!.activeParamIndex
                          ? "sh-formula-param-active"
                          : "sh-formula-param"
                      }
                    >
                      {param}
                    </span>
                  </span>
                ))}
                <span>)</span>
              </div>
              <div className="sh-formula-hint-desc">{inlineFormulaAnalysis.callHint.entry.summary}</div>
            </div>
          )}
        </>
      )}

      {validationPicker && (
        <div
          className="sh-validation-pop"
          data-testid="sheet-validation-picker"
          role="listbox"
          aria-label="数据验证选项"
          style={{ left: validationPicker.left, top: validationPicker.top }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="sh-validation-pop-head">选择值</div>
          {validationPicker.options.map((option) => (
            <button
              key={option}
              type="button"
              className="sh-validation-option"
              role="option"
              aria-selected={false}
              onClick={() => {
                onSetCellValue(validationPicker.row, validationPicker.col, option);
                setValidationPicker(null);
                rootRef.current?.focus({ preventScroll: true });
              }}
            >
              {option}
            </button>
          ))}
        </div>
      )}

      {contextMenu && (
        <div
          className="office-menu sh-cell-menu"
          data-testid="sheets-cell-menu"
          role="menu"
          style={{ position: "fixed", left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {contextMenu.kind === "row" ? (
            <>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  props.onInsertRow?.("above");
                }}
              >
                在上方插入 {rect.endRow - rect.startRow + 1} 行
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  props.onInsertRow?.("below");
                }}
              >
                在下方插入 {rect.endRow - rect.startRow + 1} 行
              </button>
              <button
                type="button"
                className="office-menu-item danger"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  props.onDeleteRows?.();
                }}
              >
                删除选中 {rect.endRow - rect.startRow + 1} 行
              </button>
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const targetRow = contextMenu.row;
                  setContextMenu(null);
                  autoFitRow(targetRow);
                }}
              >
                自适应行高
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const targetRow = contextMenu.row;
                  setContextMenu(null);
                  props.onFreeze?.(targetRow + 1, sheet.frozenCols ?? 0);
                }}
              >
                冻结至第 {contextMenu.row + 1} 行
              </button>
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const rows = Array.from({ length: rect.endRow - rect.startRow + 1 }, (_v, i) => rect.startRow + i);
                  setContextMenu(null);
                  onHideRows(rows);
                }}
              >
                隐藏选中行
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onUnhideAll();
                }}
              >
                取消隐藏全部行/列
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onGroupSelection("row");
                }}
              >
                组合选中行
              </button>
            </>
          ) : contextMenu.kind === "col" ? (
            <>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  props.onInsertCol?.("left");
                }}
              >
                在左侧插入 {rect.endCol - rect.startCol + 1} 列
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  props.onInsertCol?.("right");
                }}
              >
                在右侧插入 {rect.endCol - rect.startCol + 1} 列
              </button>
              <button
                type="button"
                className="office-menu-item danger"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  props.onDeleteCols?.();
                }}
              >
                删除选中 {rect.endCol - rect.startCol + 1} 列
              </button>
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const targetCol = contextMenu.col;
                  setContextMenu(null);
                  autoFitColumn(targetCol);
                }}
              >
                自适应列宽
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const targetCol = contextMenu.col;
                  setContextMenu(null);
                  props.onSortColumn?.(targetCol, true);
                }}
              >
                按 {colLabel(contextMenu.col)} 列升序排序
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const targetCol = contextMenu.col;
                  setContextMenu(null);
                  props.onSortColumn?.(targetCol, false);
                }}
              >
                按 {colLabel(contextMenu.col)} 列降序排序
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const targetCol = contextMenu.col;
                  setContextMenu(null);
                  props.onFreeze?.(sheet.frozenRows ?? 0, targetCol + 1);
                }}
              >
                冻结至 {colLabel(contextMenu.col)} 列
              </button>
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const cols = Array.from({ length: rect.endCol - rect.startCol + 1 }, (_v, i) => rect.startCol + i);
                  setContextMenu(null);
                  onHideCols(cols);
                }}
              >
                隐藏选中列
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onUnhideAll();
                }}
              >
                取消隐藏全部行/列
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onGroupSelection("col");
                }}
              >
                组合选中列
              </button>
            </>
          ) : (
            <>
              <button type="button" className="office-menu-item" role="menuitem" onClick={menuCut}>
                剪切
                <span className="sh-menu-hint">Ctrl+X</span>
              </button>
              <button type="button" className="office-menu-item" role="menuitem" onClick={menuCopy}>
                复制
                <span className="sh-menu-hint">Ctrl+C</span>
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={menuPaste}
                disabled={!hasInternalClipboard && !(typeof navigator !== "undefined" && navigator.clipboard?.readText)}
              >
                粘贴
                <span className="sh-menu-hint">Ctrl+V</span>
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onDeleteSelection();
                  rootRef.current?.focus({ preventScroll: true });
                }}
              >
                清除内容
                <span className="sh-menu-hint">Del</span>
              </button>
              {onPasteSpecial && (
                <>
                  <button
                    type="button"
                    className="office-menu-item"
                    role="menuitem"
                    data-testid="sheet-menu-paste-special-values"
                    onClick={() => {
                      setContextMenu(null);
                      onPasteSpecial("values");
                    }}
                  >
                    选择性粘贴：仅值
                  </button>
                  <button
                    type="button"
                    className="office-menu-item"
                    role="menuitem"
                    data-testid="sheet-menu-paste-special-formats"
                    onClick={() => {
                      setContextMenu(null);
                      onPasteSpecial("formats");
                    }}
                  >
                    选择性粘贴：仅格式
                  </button>
                  <button
                    type="button"
                    className="office-menu-item"
                    role="menuitem"
                    data-testid="sheet-menu-paste-special-formulas"
                    onClick={() => {
                      setContextMenu(null);
                      onPasteSpecial("formulas");
                    }}
                  >
                    选择性粘贴：仅公式
                  </button>
                  <button
                    type="button"
                    className="office-menu-item"
                    role="menuitem"
                    data-testid="sheet-menu-paste-special-transpose"
                    onClick={() => {
                      setContextMenu(null);
                      onPasteSpecial("transpose");
                    }}
                  >
                    选择性粘贴：转置
                  </button>
                </>
              )}
              {props.onInsertRow && props.onInsertCol && (
                <>
                  <div className="office-menu-sep" />
                  <button
                    type="button"
                    className="office-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      props.onInsertRow?.("below");
                    }}
                  >
                    在下方插入行
                  </button>
                  <button
                    type="button"
                    className="office-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      props.onInsertCol?.("right");
                    }}
                  >
                    在右侧插入列
                  </button>
                </>
              )}
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-comment"
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  if (props.onCommentAt) props.onCommentAt(target.row, target.col);
                  else props.onOpenComments?.();
                }}
              >
                评论…
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  onOpenNote(target.row, target.col);
                }}
              >
                备注…
              </button>
              {sheet.cells[cellKey(contextMenu.row, contextMenu.col)]?.note && (
                <button
                  type="button"
                  className="office-menu-item danger"
                  role="menuitem"
                  onClick={() => {
                    const target = contextMenu;
                    setContextMenu(null);
                    onClearNote(target.row, target.col);
                  }}
                >
                  清除备注
                </button>
              )}
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-insert-sparkline"
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  onInsertSparkline(target.row, target.col);
                }}
              >
                插入迷你图…
              </button>
              {sheetSparklineAtMenu && (
                <button
                  type="button"
                  className="office-menu-item danger"
                  role="menuitem"
                  data-testid="sheet-menu-delete-sparkline"
                  onClick={() => {
                    const target = sheetSparklineAtMenu;
                    setContextMenu(null);
                    onDeleteSparkline(target.id);
                  }}
                >
                  删除迷你图
                </button>
              )}
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-hide-row"
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  const curRect = selectionRect(selection);
                  const rows =
                    target.row >= curRect.startRow && target.row <= curRect.endRow
                      ? Array.from({ length: curRect.endRow - curRect.startRow + 1 }, (_value, index) => curRect.startRow + index)
                      : [target.row];
                  onHideRows(rows);
                }}
              >
                隐藏本行
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-hide-col"
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  const curRect = selectionRect(selection);
                  const cols =
                    target.col >= curRect.startCol && target.col <= curRect.endCol
                      ? Array.from({ length: curRect.endCol - curRect.startCol + 1 }, (_value, index) => curRect.startCol + index)
                      : [target.col];
                  onHideCols(cols);
                }}
              >
                隐藏本列
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-unhide"
                onClick={() => {
                  setContextMenu(null);
                  onUnhideAll();
                }}
              >
                取消隐藏行/列
              </button>
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-group-rows"
                onClick={() => {
                  setContextMenu(null);
                  onGroupSelection("row");
                }}
              >
                组合选中行
              </button>
              <button
                type="button"
                className="office-menu-item"
                role="menuitem"
                data-testid="sheet-menu-group-cols"
                onClick={() => {
                  setContextMenu(null);
                  onGroupSelection("col");
                }}
              >
                组合选中列
              </button>
              {(sheet.groups ?? []).length > 0 && (
                <button
                  type="button"
                  className="office-menu-item danger"
                  role="menuitem"
                  data-testid="sheet-menu-ungroup"
                  onClick={() => {
                    setContextMenu(null);
                    onUngroupAll();
                  }}
                >
                  取消全部分组
                </button>
              )}
            </>
          )}
        </div>
      )}

      {resizeGuide}
    </div>
  );
}
