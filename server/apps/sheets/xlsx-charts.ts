/**
 * 在线表格 — 原生 XLSX 图表写入（Batch 8 / v0.23.0）。
 *
 * exceljs 能写出完全兼容的工作簿，但**不写图表**（ExcelJS 4.x 没有任何图表写入能力），
 * 此前导出只能给 warnings。本模块在 exceljs 产出 buffer 之后做一次 **OOXML 后处理**，
 * 把工作簿里的 `ChartDef` 真正写成 Excel 原生图表：
 *
 *   - `xl/charts/chartN.xml`：`c:chartSpace` → `c:chart` → `c:plotArea`，含
 *     `barChart` / `lineChart` / `areaChart` / `pieChart` / `scatterChart` / `radarChart`
 *     以及 combo（同一 plotArea 内 `barChart` + `lineChart`）的组合；
 *   - 系列写 `c:tx`（系列名，优先引用表头单元格）、`c:cat`（分类：`c:strRef` /
 *     `c:numRef`，无分类列时用 `c:numLit` 序号）、`c:val`（`c:numRef` + `c:numCache`
 *     快照数值），**数据引用全部使用单元格区域**（如 `'工作表1'!$A$2:$A$6`），
 *     因此 Excel 打开后可以「图表设计 → 选择数据」刷新/再编辑；
 *   - 标题（`c:title` rich text）、图例（`c:legend`）、数据标签（`c:dLbls`）、
 *     自定义系列色（`c:spPr`）、坐标轴标题（`c:catAx` / `c:valAx` 的 `c:title`）、
 *     堆叠（`c:grouping stacked`）按 ChartDef 映射；
 *   - `xl/drawings/drawingN.xml`：按图表像素位置 `x/y/w/h` 生成 `xdr:twoCellAnchor`
 *     （默认列宽 100px / 行高 26px，支持工作表自定义列宽行高），同一工作表多个图表
 *     共用一个 drawing 部件；若 exceljs 已因浮动图片写过 drawing 部件，则**合并**进去
 *     （追加 anchor 与 chart 关系，而不是写第二个 `<drawing>`，符合 OOXML 单 drawing 约束）；
 *   - 关联：`xl/worksheets/_rels/sheetN.xml.rels` 增加 drawing 关系（没有 drawing 时新建
 *     部件并在 sheet XML 里插入 `<drawing r:id="…"/>`）、`xl/drawings/_rels/drawingN.xml.rels`
 *     指向 chart 部件、`[Content_Types].xml` 增加 chart / drawing override；
 *   - 上限：一次导出最多写 **50 个图表**（多个工作表共享额度），超出裁剪并 warning；
 *   - 趋势线 / 数据表不写入（ExcelJS 无能力且本模块不实现，保留中文 warning）；
 *     饼图只有一个系列（多系列时只写第一个）；漏斗 / 仪表盘 / 树状图在 Excel 经典图表
 *     空间中没有对应类型，分别降级为条形图 / 饼图 / 柱状图并 warning；
 *   - **Batch 9**：气泡图精确映射为 `c:bubbleChart`（`c:xVal` / `c:yVal` / `c:bubbleSize`
 *     三个单元格区域引用）；瀑布图 / 子弹图 / 热力图在经典图表空间中没有对应类型，
 *     分别降级为柱状图 / 条形图 / 柱状图并给中文 warning（色阶等附加配置不写入）。
 *
 * **零依赖 ZIP 读写**：XLSX 本质是 ZIP + XML，这里手写最小 ZIP 解析器
 * （stored(0) / deflate(8)，`node:zlib.inflateRawSync`）与**中央目录重写**
 * （未修改条目逐字节保留原始压缩数据与 CRC；修改/新增的 XML 用 `deflateRawSync` 压缩）。
 *
 * **失败兜底**：没有图表时**完全不重写 ZIP**（原 buffer 原样返回）；任何异常（不是 ZIP、
 * 缺 workbook.xml、XML 结构不符合预期…）都回退为 exceljs 原始 buffer，并追加一条中文
 * warning —— 导出本身绝不被图表后处理破坏。
 *
 * 本模块不依赖数据库 / Express / exceljs，只依赖 model + formula，便于单元测试。
 */
import {
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  cellKey,
  colLabel,
  parseSheetRange,
  type ChartDef,
  type ChartType,
  type SheetTab,
  type WorkbookContent,
} from "./model.js";
import { createEvaluator } from "./formula.js";
import {
  XML_DECL,
  XlsxZipError,
  addContentTypeOverrides,
  escapeXml,
  insertBefore,
  maxPartNumber,
  nextRelationshipId,
  openXlsxZip,
  readRelationships,
  readWorkbookSheetParts,
  relationshipXml,
  relationshipsDocument,
  relationshipsPartOf,
  resolvePart,
  writeXlsxZip,
  type ContentTypeOverride,
  type WorkbookSheetPart,
  type XlsxZip,
  type XlsxZipEntry,
  type XlsxZipOutputEntry,
} from "./xlsx-zip.js";

// ---------------------------------------------------------------- 共享 ZIP / OOXML 工具（Batch 11 抽出）
// 既有调用方（tests / docs）仍可从本模块 import openXlsxZip / writeXlsxZip / crc32Of。
export {
  XlsxZipError,
  crc32Of,
  openXlsxZip,
  writeXlsxZip,
  type XlsxZip,
  type XlsxZipEntry,
  type XlsxZipOutputEntry,
} from "./xlsx-zip.js";

// ---------------------------------------------------------------- 常量

/** 一次 XLSX 导出最多写入的原生图表数量（多工作表共享）。 */
export const MAX_XLSX_CHARTS = 50;

/** 单个图表数据区域最多逐格求值的单元格数（防止超大区域拖慢导出）。 */
const MAX_CHART_RANGE_CELLS = 5_000;

/** 1 像素 = 9525 EMU（OOXML 绘图坐标）。 */
const EMU_PER_PIXEL = 9_525;

/** 锚点行列上限（Excel 工作表物理上限，避免异常像素坐标造成死循环）。 */
const MAX_ANCHOR_COL = 16_383;
const MAX_ANCHOR_ROW = 1_048_575;

const REL_TYPE_CHART = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart";
const REL_TYPE_DRAWING = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const REL_TYPE_WORKSHEET = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const CONTENT_TYPE_CHART = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
const CONTENT_TYPE_DRAWING = "application/vnd.openxmlformats-officedocument.drawing+xml";
const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const DRAWINGML_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** 可预期的后处理错误（`code` 供测试/日志区分，信息为中文）。 */
export class XlsxChartError extends Error {
  readonly code: string;

  constructor(message: string, code = "bad_xlsx") {
    super(message);
    this.name = "XlsxChartError";
    this.code = code;
  }
}

// ---------------------------------------------------------------- 图表规划

type CanonicalChart = "bar" | "line" | "area" | "pie" | "scatter" | "radar" | "combo" | "bubble";

const CHART_TYPE_LABELS: Readonly<Record<ChartType, string>> = {
  bar: "条形图",
  column: "柱状图",
  line: "折线图",
  area: "面积图",
  pie: "饼图",
  scatter: "散点图",
  radar: "雷达图",
  combo: "组合图",
  funnel: "漏斗图",
  gauge: "仪表盘",
  treemap: "树状图",
  bubble: "气泡图",
  waterfall: "瀑布图",
  bullet: "子弹图",
  heatmap: "热力图",
};

interface ChartSeriesPlan {
  name: string;
  /** 系列名引用（表头单元格），没有表头时为 undefined，用字面量写 `c:tx/c:v`。 */
  nameRef?: string;
  /** 数值区域引用（绝对引用 + 工作表名）。 */
  valuesRef: string;
  /** 与分类一一对应的数值（null = 空白/非数值，numCache 跳过）。 */
  values: Array<number | null>;
  /** 自定义系列色（#RRGGBB）。 */
  color?: string;
  /** 散点图 X 值（只在散点图里使用）。 */
  xRef?: string;
  xValues?: Array<number | null>;
}

interface ChartCategoriesPlan {
  labels: string[];
  numbers: Array<number | null>;
  /** 分类列区域引用；没有分类列时为 undefined（写 numLit 序号）。 */
  ref?: string;
  /** 全为数值时用 numRef/numCache，否则用 strRef/strCache。 */
  numeric: boolean;
}

interface ChartRenderPlan {
  requested: ChartType;
  kind: CanonicalChart;
  barDir: "col" | "bar";
  title?: string;
  legend: boolean;
  dataLabels: boolean;
  stacked: boolean;
  xAxisTitle?: string;
  yAxisTitle?: string;
  colors: string[];
  series: ChartSeriesPlan[];
  categories: ChartCategoriesPlan;
  /** 散点图 X：区域引用（数值列）或 1..N 序号字面量。 */
  scatterX?: { ref?: string; values: Array<number | null>; literal?: number[] };
  /** Batch 9：气泡图的 X / 大小列（Y 用 series.valuesRef）。 */
  bubble?: {
    xRef: string;
    xValues: Array<number | null>;
    sizeRef: string;
    sizeValues: Array<number | null>;
  };
}

interface ChartPlanOutcome {
  plan?: ChartRenderPlan;
  warnings: string[];
}

interface ChartDataGrid {
  numbers: Array<Array<number | null>>;
  texts: string[][];
}

/** 保留非负整数（像素坐标/尺寸）。 */
function nonNegative(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function quoteSheetName(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

function absoluteCell(sheetName: string, row: number, col: number): string {
  return `${quoteSheetName(sheetName)}!$${colLabel(col)}$${row + 1}`;
}

function absoluteRange(
  sheetName: string,
  startRow: number,
  startCol: number,
  endRow: number,
  endCol: number,
): string {
  const start = `$${colLabel(startCol)}$${startRow + 1}`;
  const end = `$${colLabel(endCol)}$${endRow + 1}`;
  return `${quoteSheetName(sheetName)}!${start === end ? start : `${start}:${end}`}`;
}

function readChartGrid(
  evaluator: ReturnType<typeof createEvaluator>,
  sheet: SheetTab,
  startRow: number,
  startCol: number,
  rows: number,
  cols: number,
): ChartDataGrid {
  const numbers: Array<Array<number | null>> = [];
  const texts: string[][] = [];
  for (let rowOffset = 0; rowOffset < rows; rowOffset += 1) {
    const numberLine: Array<number | null> = [];
    const textLine: string[] = [];
    for (let colOffset = 0; colOffset < cols; colOffset += 1) {
      const computed = evaluator.describeCell(sheet, cellKey(startRow + rowOffset, startCol + colOffset));
      const value = computed.value;
      numberLine.push(typeof value === "number" && Number.isFinite(value) ? value : null);
      textLine.push(computed.display);
    }
    numbers.push(numberLine);
    texts.push(textLine);
  }
  return { numbers, texts };
}

/**
 * 与前端 `chartDataFor()` 相同的首行/首列判定：
 * 首行全是非数值（或除首列外含非数字文本）→ 表头行；首列同理 → 分类列。
 */
function chartLayoutFlags(grid: ChartDataGrid): { hasHeaderRow: boolean; hasHeaderCol: boolean } {
  const firstRowNumeric = grid.numbers[0].every((value) => value === null);
  const firstColNumeric = grid.numbers.every((line) => line[0] === null);
  const hasHeaderRow =
    !firstRowNumeric || grid.texts[0].some((text, index) => index > 0 && /[^\d.\-%]/.test(text));
  const hasHeaderCol =
    !firstColNumeric ||
    grid.texts.some((line, index) => index > 0 && line[0] !== "" && /[^\d.\-%]/.test(line[0]));
  return { hasHeaderRow, hasHeaderCol };
}

function planChart(
  workbook: WorkbookContent,
  evaluator: ReturnType<typeof createEvaluator>,
  xlsxNameBySheetId: ReadonlyMap<string, string>,
  hostSheet: SheetTab,
  chart: ChartDef,
): ChartPlanOutcome {
  const warnings: string[] = [];
  const parsed = parseSheetRange(chart.range, {
    sheetNames: workbook.sheets.map((sheet) => sheet.name),
    allowWholeColumn: false,
    allowWholeRow: false,
  });
  if (!parsed.ok) {
    return { warnings: [`工作表「${hostSheet.name}」的${CHART_TYPE_LABELS[chart.type]}数据区域无效（${chart.range}），未写入 XLSX`] };
  }
  const range = parsed.range;
  const dataSheet = range.sheet
    ? workbook.sheets.find((sheet) => sheet.name.toLowerCase() === range.sheet!.toLowerCase())
    : hostSheet;
  if (!dataSheet) {
    return { warnings: [`工作表「${hostSheet.name}」的图表引用了不存在的数据工作表（${range.sheet ?? ""}），未写入 XLSX`] };
  }
  const dataSheetXlsx = xlsxNameBySheetId.get(dataSheet.id);
  if (!dataSheetXlsx) {
    return { warnings: [`工作表「${hostSheet.name}」的图表数据源不在导出的工作簿中，未写入 XLSX`] };
  }
  const rows = range.endRow - range.startRow + 1;
  const cols = range.endCol - range.startCol + 1;
  if (rows * cols > MAX_CHART_RANGE_CELLS) {
    return {
      warnings: [
        `工作表「${hostSheet.name}」的${CHART_TYPE_LABELS[chart.type]}数据区域过大（${chart.range}，超过 ${MAX_CHART_RANGE_CELLS} 个单元格），未写入 XLSX`,
      ],
    };
  }

  const grid = readChartGrid(evaluator, dataSheet, range.startRow, range.startCol, rows, cols);
  const flags = chartLayoutFlags(grid);
  let { hasHeaderRow, hasHeaderCol } = flags;
  // 散点图的语义与分类图不同：首列数值列应作为 X 轴（而不是分类），因此单独判定表头。
  //   - 首行有数值 → 没有表头行（避免把第一个数据点当系列名）；
  //   - 首行全是文本 → 表头行；首列数据全为数值 → 数值 X 列，否则按 1..N 序号。
  if (chart.type === "scatter") {
    if (grid.numbers[0].some((value) => value !== null)) hasHeaderRow = false;
    else hasHeaderRow = grid.texts[0].some((text) => text !== "");
    const firstColValues = grid.numbers.slice(hasHeaderRow ? 1 : 0).map((line) => line[0]);
    hasHeaderCol = !(firstColValues.length > 0 && firstColValues.every((value) => value !== null));
  }
  const dataStartRow = hasHeaderRow ? 1 : 0;
  const dataStartCol = hasHeaderCol ? 1 : 0;
  const dataRowCount = rows - dataStartRow;
  if (dataRowCount <= 0 || dataStartCol >= cols) {
    return { warnings: [`工作表「${hostSheet.name}」的${CHART_TYPE_LABELS[chart.type]}没有可绘制的数值系列，未写入 XLSX`] };
  }

  // Batch 9：气泡图语义与分类图不同 —— 3 列分别是 X / Y / 大小（首行为文本时作表头）。
  if (chart.type === "bubble") {
    if (cols < 3) {
      return {
        warnings: [
          `工作表「${hostSheet.name}」的气泡图需要 3 列数据（X / Y / 大小，当前 ${cols} 列），未写入 XLSX`,
        ],
      };
    }
    const bubbleHasHeaderRow = grid.numbers[0].some((value) => value !== null)
      ? false
      : grid.texts[0].some((text) => text !== "");
    const startRowOffset = bubbleHasHeaderRow ? 1 : 0;
    const pointCount = rows - startRowOffset;
    const xValues: Array<number | null> = [];
    const yValues: Array<number | null> = [];
    const sizeValues: Array<number | null> = [];
    for (let rowOffset = startRowOffset; rowOffset < rows; rowOffset += 1) {
      xValues.push(grid.numbers[rowOffset][0]);
      yValues.push(grid.numbers[rowOffset][1]);
      sizeValues.push(grid.numbers[rowOffset][2]);
    }
    if (pointCount <= 0 || !yValues.some((value) => value !== null)) {
      return { warnings: [`工作表「${hostSheet.name}」的气泡图没有可绘制的数值系列，未写入 XLSX`] };
    }
    const bubbleColors = chart.colors ?? [];
    const headerText = bubbleHasHeaderRow ? grid.texts[0][1] ?? "" : "";
    const plan: ChartRenderPlan = {
      requested: chart.type,
      kind: "bubble",
      barDir: "col",
      ...(chart.title ? { title: chart.title } : {}),
      legend: chart.legend !== false,
      dataLabels: chart.dataLabels === true,
      stacked: false,
      ...(chart.xAxisTitle ? { xAxisTitle: chart.xAxisTitle } : {}),
      ...(chart.yAxisTitle ? { yAxisTitle: chart.yAxisTitle } : {}),
      colors: bubbleColors,
      series: [
        {
          name: headerText || "气泡",
          ...(bubbleHasHeaderRow && headerText
            ? { nameRef: absoluteCell(dataSheetXlsx, range.startRow, range.startCol + 1) }
            : {}),
          valuesRef: absoluteRange(
            dataSheetXlsx,
            range.startRow + startRowOffset,
            range.startCol + 1,
            range.endRow,
            range.startCol + 1,
          ),
          values: yValues,
          ...(bubbleColors.length ? { color: bubbleColors[0] } : {}),
        },
      ],
      categories: { labels: [], numbers: [], numeric: false },
      bubble: {
        xRef: absoluteRange(
          dataSheetXlsx,
          range.startRow + startRowOffset,
          range.startCol,
          range.endRow,
          range.startCol,
        ),
        xValues,
        sizeRef: absoluteRange(
          dataSheetXlsx,
          range.startRow + startRowOffset,
          range.startCol + 2,
          range.endRow,
          range.startCol + 2,
        ),
        sizeValues,
      },
    };
    if (chart.stacked === true) {
      warnings.push(
        `工作表「${hostSheet.name}」的气泡图不支持堆叠，XLSX 中按普通气泡图写入。`,
      );
    }
    return { plan, warnings };
  }

  const colors = chart.colors ?? [];
  const series: ChartSeriesPlan[] = [];
  for (let colOffset = dataStartCol; colOffset < cols; colOffset += 1) {
    const values: Array<number | null> = [];
    let numeric = false;
    for (let rowOffset = dataStartRow; rowOffset < rows; rowOffset += 1) {
      const value = grid.numbers[rowOffset][colOffset];
      values.push(value);
      if (value !== null) numeric = true;
    }
    if (!numeric) continue;
    const headerText = hasHeaderRow ? grid.texts[0][colOffset] ?? "" : "";
    series.push({
      name: headerText || `系列${colOffset + 1}`,
      ...(hasHeaderRow && headerText
        ? { nameRef: absoluteCell(dataSheetXlsx, range.startRow, range.startCol + colOffset) }
        : {}),
      valuesRef: absoluteRange(
        dataSheetXlsx,
        range.startRow + dataStartRow,
        range.startCol + colOffset,
        range.endRow,
        range.startCol + colOffset,
      ),
      values,
      ...(colors.length ? { color: colors[(colOffset - dataStartCol) % colors.length] } : {}),
    });
  }
  if (!series.length) {
    return { warnings: [`工作表「${hostSheet.name}」的${CHART_TYPE_LABELS[chart.type]}没有可绘制的数值系列，未写入 XLSX`] };
  }

  // 类型映射：Excel 经典图表空间精确支持 8 类（Batch 9 新增 bubble）；
  // 漏斗/仪表盘/树状/瀑布/子弹/热力图没有对应类型，降级并 warning。
  let kind: CanonicalChart;
  let barDir: "col" | "bar" = "col";
  switch (chart.type) {
    case "column":
      kind = "bar";
      barDir = "col";
      break;
    case "bar":
      kind = "bar";
      barDir = "bar";
      break;
    case "line":
      kind = "line";
      break;
    case "area":
      kind = "area";
      break;
    case "pie":
      kind = "pie";
      break;
    case "scatter":
      kind = "scatter";
      break;
    case "radar":
      kind = "radar";
      break;
    case "combo":
      kind = "combo";
      break;
    case "funnel":
      kind = "bar";
      barDir = "bar";
      warnings.push(
        `工作表「${hostSheet.name}」的漏斗图在 XLSX 中降级为条形图（Excel 经典图表空间没有漏斗图类型）。`,
      );
      break;
    case "gauge":
      kind = "pie";
      warnings.push(
        `工作表「${hostSheet.name}」的仪表盘在 XLSX 中降级为饼图（Excel 经典图表空间没有仪表盘类型）。`,
      );
      break;
    case "treemap":
      kind = "bar";
      barDir = "col";
      warnings.push(
        `工作表「${hostSheet.name}」的树状图在 XLSX 中降级为柱状图（Excel 经典图表空间没有树状图类型）。`,
      );
      break;
    // Batch 9：瀑布/子弹/热力图没有经典图表类型，降级为柱状/条形并 warning。
    case "waterfall":
      kind = "bar";
      barDir = "col";
      warnings.push(
        `工作表「${hostSheet.name}」的瀑布图在 XLSX 中降级为柱状图（Excel 经典图表空间没有瀑布图类型），首值起点与增减累加不写入。`,
      );
      break;
    case "bullet":
      kind = "bar";
      barDir = "bar";
      warnings.push(
        `工作表「${hostSheet.name}」的子弹图在 XLSX 中降级为条形图（Excel 经典图表空间没有子弹图类型），目标标记不写入。`,
      );
      break;
    case "heatmap":
      kind = "bar";
      barDir = "col";
      warnings.push(
        `工作表「${hostSheet.name}」的热力图在 XLSX 中降级为柱状图（Excel 经典图表空间没有热力图类型），二维矩阵色阶未写入。`,
      );
      break;
    // 气泡图在函数前部单独处理（3 列 X/Y/大小语义），不会走到这里。
    default:
      kind = "bar";
      break;
  }

  let renderedSeries = series;
  let scatterX: ChartRenderPlan["scatterX"];
  if (kind === "scatter") {
    if (!hasHeaderCol && renderedSeries.length >= 2) {
      const xSeries = renderedSeries[0];
      renderedSeries = renderedSeries.slice(1);
      scatterX = { ref: xSeries.valuesRef, values: xSeries.values };
    } else {
      scatterX = {
        literal: Array.from({ length: dataRowCount }, (_unused, index) => index + 1),
        values: Array.from({ length: dataRowCount }, (_unused, index) => index + 1),
      };
      if (hasHeaderCol) {
        warnings.push(
          `工作表「${hostSheet.name}」的散点图没有数值 X 列，X 轴使用 1..${dataRowCount} 序号写入 XLSX。`,
        );
      }
    }
    if (!renderedSeries.length) {
      return { warnings: [`工作表「${hostSheet.name}」的散点图没有可绘制的 Y 数值系列，未写入 XLSX`] };
    }
  }
  if (kind === "pie" && renderedSeries.length > 1) {
    warnings.push(
      `工作表「${hostSheet.name}」的饼图只写入第一个系列（共 ${renderedSeries.length} 个数值系列），其余系列未写入 XLSX。`,
    );
    renderedSeries = [renderedSeries[0]];
  }
  if (kind === "combo") {
    renderedSeries.forEach((seriesPlan, index) => {
      seriesPlan.color = seriesPlan.color ?? colors[index % Math.max(1, colors.length)];
    });
    if (renderedSeries.length === 1) {
      warnings.push(
        `工作表「${hostSheet.name}」的组合图只有 1 个数值系列，XLSX 中按柱状图写入（与在线预览一致，没有折线系列）。`,
      );
    } else {
      warnings.push(
        `工作表「${hostSheet.name}」的组合图按「首个系列柱状 + 其余系列折线」写入 XLSX（与在线预览一致）。`,
      );
    }
  }
  if (chart.stacked === true && (kind === "line" || kind === "radar" || kind === "scatter" || kind === "pie")) {
    warnings.push(
      `工作表「${hostSheet.name}」的${CHART_TYPE_LABELS[chart.type]}堆叠设置不适用于该图表类型，XLSX 中按普通图写入。`,
    );
  }

  // 分类：有分类列时引用该列单元格（数值用 numRef，文本用 strRef）；否则用 1..N 序号。
  const categoryLabels: string[] = [];
  const categoryNumbers: Array<number | null> = [];
  let categoriesRef: string | undefined;
  if (hasHeaderCol) {
    for (let rowOffset = dataStartRow; rowOffset < rows; rowOffset += 1) {
      categoryLabels.push(grid.texts[rowOffset][0] || `第 ${range.startRow + rowOffset + 1} 行`);
      categoryNumbers.push(grid.numbers[rowOffset][0]);
    }
    categoriesRef = absoluteRange(
      dataSheetXlsx,
      range.startRow + dataStartRow,
      range.startCol,
      range.endRow,
      range.startCol,
    );
  } else {
    for (let rowOffset = dataStartRow; rowOffset < rows; rowOffset += 1) {
      categoryLabels.push(`第 ${range.startRow + rowOffset + 1} 行`);
      categoryNumbers.push(null);
    }
  }
  const numericCategories =
    hasHeaderCol && categoryNumbers.length > 0 && categoryNumbers.every((value) => value !== null);

  const plan: ChartRenderPlan = {
    requested: chart.type,
    kind,
    barDir,
    ...(chart.title ? { title: chart.title } : {}),
    legend: chart.legend !== false,
    dataLabels: chart.dataLabels === true,
    stacked: chart.stacked === true,
    ...(chart.xAxisTitle ? { xAxisTitle: chart.xAxisTitle } : {}),
    ...(chart.yAxisTitle ? { yAxisTitle: chart.yAxisTitle } : {}),
    colors,
    series: renderedSeries,
    categories: {
      labels: categoryLabels,
      numbers: categoryNumbers,
      ...(categoriesRef ? { ref: categoriesRef } : {}),
      numeric: numericCategories,
    },
    ...(scatterX ? { scatterX } : {}),
  };
  return { plan, warnings };
}

// ---------------------------------------------------------------- 图表 XML

function richTextParagraph(text: string, fontSize: number): string {
  return `<a:p><a:r><a:rPr lang="zh-CN" sz="${fontSize}" b="0"/><a:t>${escapeXml(text)}</a:t></a:r></a:p>`;
}

function chartTitleXml(text: string): string {
  return `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/>${richTextParagraph(text, 1300)}</c:rich></c:tx><c:overlay val="0"/></c:title>`;
}

function axisTitleXml(text: string): string {
  return `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/>${richTextParagraph(text, 1000)}</c:rich></c:tx><c:overlay val="0"/></c:title>`;
}

function strRefXml(ref: string, labels: readonly string[]): string {
  const points = labels
    .map((label, index) => (label === "" ? "" : `<c:pt idx="${index}"><c:v>${escapeXml(label)}</c:v></c:pt>`))
    .join("");
  return `<c:strRef><c:f>${escapeXml(ref)}</c:f><c:strCache><c:ptCount val="${labels.length}"/>${points}</c:strCache></c:strRef>`;
}

function numRefXml(ref: string, values: ReadonlyArray<number | null>): string {
  const points = values
    .map((value, index) =>
      value === null || !Number.isFinite(value) ? "" : `<c:pt idx="${index}"><c:v>${numberText(value)}</c:v></c:pt>`,
    )
    .join("");
  return `<c:numRef><c:f>${escapeXml(ref)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${points}</c:numCache></c:numRef>`;
}

function numLitXml(values: ReadonlyArray<number | null>): string {
  const points = values
    .map((value, index) =>
      value === null || !Number.isFinite(value) ? "" : `<c:pt idx="${index}"><c:v>${numberText(value)}</c:v></c:pt>`,
    )
    .join("");
  return `<c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${points}</c:numLit>`;
}

function numberText(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 1e10) / 1e10);
}

/** 颜色归一化成 `#RRGGBB` 之外的 `RRGGBB`（OOXML srgbClr 不带 #）。 */
function srgbClr(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const text = color.trim();
  const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(text);
  if (hex) {
    let value = hex[1];
    if (value.length === 3) value = value.split("").map((char) => char + char).join("");
    return value.slice(0, 6).toUpperCase();
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text);
  if (rgb) {
    return [rgb[1], rgb[2], rgb[3]]
      .map((part) => Math.min(255, Math.max(0, Number(part))).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  }
  const named: Record<string, string> = {
    black: "000000",
    white: "FFFFFF",
    red: "FF0000",
    green: "008000",
    blue: "0000FF",
    yellow: "FFFF00",
    orange: "FFA500",
    purple: "800080",
    gray: "808080",
    grey: "808080",
    cyan: "00FFFF",
    magenta: "FF00FF",
    teal: "008080",
    navy: "000080",
    maroon: "800000",
  };
  return named[text.toLowerCase()];
}

function seriesShapeXml(series: ChartSeriesPlan, kind: CanonicalChart): string {
  const color = srgbClr(series.color);
  if (!color) return "";
  if (kind === "line" || kind === "scatter" || kind === "radar") {
    return `<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr>`;
  }
  return `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
}

function seriesTxXml(series: ChartSeriesPlan): string {
  if (series.nameRef) return `<c:tx>${strRefXml(series.nameRef, [series.name])}</c:tx>`;
  return `<c:tx><c:v>${escapeXml(series.name)}</c:v></c:tx>`;
}

function dataLabelsXml(plan: ChartRenderPlan): string {
  if (!plan.dataLabels) return "";
  if (plan.kind === "pie") {
    return `<c:dLbls><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/></c:dLbls>`;
  }
  if (plan.kind === "bubble") {
    return `<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="1"/></c:dLbls>`;
  }
  const position = plan.kind === "bar" ? '<c:dLblPos val="outEnd"/>' : "";
  return `<c:dLbls>${position}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`;
}

function categoryXml(plan: ChartRenderPlan): string {
  const categories = plan.categories;
  if (categories.ref) {
    return `<c:cat>${
      categories.numeric ? numRefXml(categories.ref, categories.numbers) : strRefXml(categories.ref, categories.labels)
    }</c:cat>`;
  }
  const literal = categories.labels.map((_unused, index) => index + 1);
  return `<c:cat>${numLitXml(literal)}</c:cat>`;
}

function valueXml(series: ChartSeriesPlan): string {
  return `<c:val>${numRefXml(series.valuesRef, series.values)}</c:val>`;
}

/** 分类类图表（柱/条/折线/面积/雷达）的单系列 XML。 */
function categorySeriesXml(plan: ChartRenderPlan, series: ChartSeriesPlan, index: number): string {
  const shape = seriesShapeXml(series, plan.kind);
  const invert = plan.kind === "bar" ? '<c:invertIfNegative val="0"/>' : "";
  return [
    `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>`,
    seriesTxXml(series),
    shape,
    invert,
    dataLabelsXml(plan),
    categoryXml(plan),
    valueXml(series),
    "</c:ser>",
  ].join("");
}

/** 饼图系列：支持按数据点自定义颜色（`c:dPt`）。 */
function pieSeriesXml(plan: ChartRenderPlan): string {
  const series = plan.series[0];
  const points = series.values
    .map((_value, index) => {
      const color = srgbClr(plan.colors[index]);
      if (!color) return "";
      return `<c:dPt><c:idx val="${index}"/><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr></c:dPt>`;
    })
    .join("");
  return [
    '<c:ser><c:idx val="0"/><c:order val="0"/>',
    seriesTxXml(series),
    points,
    dataLabelsXml(plan),
    categoryXml(plan),
    valueXml(series),
    "</c:ser>",
  ].join("");
}

function scatterSeriesXml(plan: ChartRenderPlan, series: ChartSeriesPlan, index: number): string {
  const scatterX = plan.scatterX;
  const xVal = scatterX?.ref
    ? `<c:xVal>${numRefXml(scatterX.ref, scatterX.values)}</c:xVal>`
    : `<c:xVal>${numLitXml(scatterX?.literal ?? [])}</c:xVal>`;
  return [
    `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>`,
    seriesTxXml(series),
    seriesShapeXml(series, "scatter"),
    dataLabelsXml(plan),
    xVal,
    `<c:yVal>${numRefXml(series.valuesRef, series.values)}</c:yVal>`,
    "</c:ser>",
  ].join("");
}

/**
 * Batch 9：气泡图系列 —— `c:xVal` / `c:yVal` / `c:bubbleSize` 三个单元格区域引用，
 * Excel 打开后可「选择数据」刷新 X / Y / 大小来源。
 */
function bubbleSeriesXml(plan: ChartRenderPlan, series: ChartSeriesPlan, index: number): string {
  const bubble = plan.bubble;
  const xVal = bubble?.xRef
    ? `<c:xVal>${numRefXml(bubble.xRef, bubble.xValues)}</c:xVal>`
    : `<c:xVal>${numLitXml(bubble?.xValues ?? [])}</c:xVal>`;
  const sizeVal = bubble?.sizeRef
    ? `<c:bubbleSize>${numRefXml(bubble.sizeRef, bubble.sizeValues)}</c:bubbleSize>`
    : `<c:bubbleSize>${numLitXml(bubble?.sizeValues ?? [])}</c:bubbleSize>`;
  return [
    `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>`,
    seriesTxXml(series),
    seriesShapeXml(series, "bubble"),
    dataLabelsXml(plan),
    xVal,
    `<c:yVal>${numRefXml(series.valuesRef, series.values)}</c:yVal>`,
    sizeVal,
    '<c:bubble3D val="0"/>',
    "</c:ser>",
  ].join("");
}

/** Batch 9：气泡图图表组（两个数值坐标轴，与散点图一致）。 */
function bubbleChartXml(
  plan: ChartRenderPlan,
  xAxisId: number,
  yAxisId: number,
): string {
  const rendered = plan.series.map((entry, index) => bubbleSeriesXml(plan, entry, index)).join("");
  return `<c:bubbleChart><c:varyColors val="0"/>${rendered}<c:bubble3D val="0"/><c:axId val="${xAxisId}"/><c:axId val="${yAxisId}"/></c:bubbleChart>`;
}

function barChartXml(
  plan: ChartRenderPlan,
  series: readonly ChartSeriesPlan[],
  barDir: "col" | "bar",
  grouping: "clustered" | "stacked",
  catAxisId: number,
  valAxisId: number,
  indexOffset: number,
): string {
  const rendered = series.map((entry, index) => categorySeriesXml(plan, entry, indexOffset + index)).join("");
  const overlap = grouping === "stacked" ? '<c:overlap val="100"/>' : "";
  return `<c:barChart><c:barDir val="${barDir}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${rendered}<c:gapWidth val="80"/>${overlap}<c:axId val="${catAxisId}"/><c:axId val="${valAxisId}"/></c:barChart>`;
}

function lineChartXml(
  plan: ChartRenderPlan,
  series: readonly ChartSeriesPlan[],
  catAxisId: number,
  valAxisId: number,
  indexOffset: number,
): string {
  const rendered = series.map((entry, index) => categorySeriesXml(plan, entry, indexOffset + index)).join("");
  return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${rendered}<c:marker val="0"/><c:axId val="${catAxisId}"/><c:axId val="${valAxisId}"/></c:lineChart>`;
}

function areaChartXml(
  plan: ChartRenderPlan,
  series: readonly ChartSeriesPlan[],
  catAxisId: number,
  valAxisId: number,
): string {
  const rendered = series.map((entry, index) => categorySeriesXml(plan, entry, index)).join("");
  const grouping = plan.stacked ? "stacked" : "standard";
  return `<c:areaChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${rendered}<c:axId val="${catAxisId}"/><c:axId val="${valAxisId}"/></c:areaChart>`;
}

function radarChartXml(
  plan: ChartRenderPlan,
  series: readonly ChartSeriesPlan[],
  catAxisId: number,
  valAxisId: number,
): string {
  const rendered = series.map((entry, index) => categorySeriesXml(plan, entry, index)).join("");
  return `<c:radarChart><c:radarStyle val="marker"/><c:varyColors val="0"/>${rendered}<c:axId val="${catAxisId}"/><c:axId val="${valAxisId}"/></c:radarChart>`;
}

function scatterChartXml(
  plan: ChartRenderPlan,
  series: readonly ChartSeriesPlan[],
  xAxisId: number,
  yAxisId: number,
): string {
  const rendered = series.map((entry, index) => scatterSeriesXml(plan, entry, index)).join("");
  return `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${rendered}<c:axId val="${xAxisId}"/><c:axId val="${yAxisId}"/></c:scatterChart>`;
}

function categoryAxisXml(plan: ChartRenderPlan, catAxisId: number, valAxisId: number): string {
  const horizontalBar = plan.kind === "bar" && plan.barDir === "bar";
  const position = horizontalBar ? "l" : "b";
  const title = horizontalBar ? plan.yAxisTitle : plan.xAxisTitle;
  return `<c:catAx><c:axId val="${catAxisId}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${position}"/>${
    title ? axisTitleXml(title) : ""
  }<c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${valAxisId}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
}

function valueAxisXml(plan: ChartRenderPlan, catAxisId: number, valAxisId: number): string {
  const horizontalBar = plan.kind === "bar" && plan.barDir === "bar";
  const position = horizontalBar ? "b" : "l";
  const title = horizontalBar ? plan.xAxisTitle : plan.yAxisTitle;
  return `<c:valAx><c:axId val="${valAxisId}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${position}"/><c:majorGridlines/>${
    title ? axisTitleXml(title) : ""
  }<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${catAxisId}"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
}

function scatterAxesXml(plan: ChartRenderPlan, xAxisId: number, yAxisId: number): string {
  const xTitle = plan.xAxisTitle ? axisTitleXml(plan.xAxisTitle) : "";
  const yTitle = plan.yAxisTitle ? axisTitleXml(plan.yAxisTitle) : "";
  const xAxis = `<c:valAx><c:axId val="${xAxisId}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${xTitle}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${yAxisId}"/><c:crosses val="autoZero"/></c:valAx>`;
  const yAxis = `<c:valAx><c:axId val="${yAxisId}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/>${yTitle}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${xAxisId}"/><c:crosses val="autoZero"/></c:valAx>`;
  return xAxis + yAxis;
}

/** 生成 plotArea 内容（图表组 + 坐标轴；饼图无坐标轴）。 */
function plotAreaContent(plan: ChartRenderPlan, chartNumber: number): string {
  const axisBase = 100_000_000 + chartNumber * 2;
  const catAxisId = axisBase;
  const valAxisId = axisBase + 1;
  switch (plan.kind) {
    case "bar": {
      const grouping = plan.stacked ? "stacked" : "clustered";
      return (
        barChartXml(plan, plan.series, plan.barDir, grouping, catAxisId, valAxisId, 0) +
        categoryAxisXml(plan, catAxisId, valAxisId) +
        valueAxisXml(plan, catAxisId, valAxisId)
      );
    }
    case "line":
      return (
        lineChartXml(plan, plan.series, catAxisId, valAxisId, 0) +
        categoryAxisXml(plan, catAxisId, valAxisId) +
        valueAxisXml(plan, catAxisId, valAxisId)
      );
    case "area":
      return (
        areaChartXml(plan, plan.series, catAxisId, valAxisId) +
        categoryAxisXml(plan, catAxisId, valAxisId) +
        valueAxisXml(plan, catAxisId, valAxisId)
      );
    case "radar":
      return (
        radarChartXml(plan, plan.series, catAxisId, valAxisId) +
        categoryAxisXml(plan, catAxisId, valAxisId) +
        valueAxisXml(plan, catAxisId, valAxisId)
      );
    case "pie":
      return `<c:pieChart><c:varyColors val="1"/>${pieSeriesXml(plan)}<c:firstSliceAng val="0"/></c:pieChart>`;
    case "scatter":
      return (
        scatterChartXml(plan, plan.series, catAxisId, valAxisId) + scatterAxesXml(plan, catAxisId, valAxisId)
      );
    case "bubble":
      return bubbleChartXml(plan, catAxisId, valAxisId) + scatterAxesXml(plan, catAxisId, valAxisId);
    case "combo":
    default: {
      const first = plan.series[0];
      const rest = plan.series.slice(1);
      const grouping = plan.stacked ? "stacked" : "clustered";
      const bar = barChartXml(plan, [first], "col", grouping, catAxisId, valAxisId, 0);
      const line = rest.length
        ? lineChartXml(plan, rest, catAxisId, valAxisId, 1)
        : "";
      return bar + line + categoryAxisXml(plan, catAxisId, valAxisId) + valueAxisXml(plan, catAxisId, valAxisId);
    }
  }
}

/** 生成一个 chartN.xml（导出仅供测试与 postProcess 使用）。 */
export function renderChartXml(plan: ChartRenderPlan, chartNumber: number): string {
  const title = plan.title ? chartTitleXml(plan.title) : '<c:autoTitleDeleted val="1"/>';
  const legend = plan.legend
    ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>'
    : "";
  return (
    `${XML_DECL}<c:chartSpace xmlns:c="${CHART_NS}" xmlns:a="${DRAWINGML_NS}" xmlns:r="${OFFICE_REL_NS}">` +
    '<c:date1904 val="0"/><c:lang val="zh-CN"/><c:roundedCorners val="0"/>' +
    `<c:chart>${title}<c:plotArea><c:layout/>${plotAreaContent(plan, chartNumber)}</c:plotArea>${legend}` +
    '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>'
  );
}

// ---------------------------------------------------------------- 绘图锚点

interface AnchorCell {
  index: number;
  offset: number;
}

/** 像素坐标 → 行列 + 单元格内 EMU 偏移（默认列宽 100px / 行高 26px，支持自定义宽高）。 */
function pixelToAnchor(sheet: SheetTab, pixels: number, axis: "col" | "row"): AnchorCell {
  const maxIndex = axis === "col" ? MAX_ANCHOR_COL : MAX_ANCHOR_ROW;
  let index = 0;
  let remaining = Math.max(0, Math.round(pixels));
  while (index < maxIndex) {
    const size =
      axis === "col"
        ? sheet.colWidths?.[String(index)] ?? DEFAULT_COL_WIDTH
        : sheet.rowHeights?.[String(index)] ?? DEFAULT_ROW_HEIGHT;
    const unit = Math.max(1, size);
    if (remaining < unit) break;
    remaining -= unit;
    index += 1;
  }
  return { index, offset: Math.round(remaining * EMU_PER_PIXEL) };
}

/** `xdr:twoCellAnchor`：图表按像素位置锚定在行列之间。 */
export function chartAnchorXml(sheet: SheetTab, chart: ChartDef, shapeId: number, relationshipId: string): string {
  const fromCol = pixelToAnchor(sheet, nonNegative(chart.x), "col");
  const fromRow = pixelToAnchor(sheet, nonNegative(chart.y), "row");
  const toCol = pixelToAnchor(sheet, nonNegative(chart.x) + Math.max(120, nonNegative(chart.w)), "col");
  const toRow = pixelToAnchor(sheet, nonNegative(chart.y) + Math.max(100, nonNegative(chart.h)), "row");
  return (
    '<xdr:twoCellAnchor editAs="oneCell">' +
    `<xdr:from><xdr:col>${fromCol.index}</xdr:col><xdr:colOff>${fromCol.offset}</xdr:colOff><xdr:row>${fromRow.index}</xdr:row><xdr:rowOff>${fromRow.offset}</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>${toCol.index}</xdr:col><xdr:colOff>${toCol.offset}</xdr:colOff><xdr:row>${toRow.index}</xdr:row><xdr:rowOff>${toRow.offset}</xdr:rowOff></xdr:to>` +
    '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr>' +
    `<xdr:cNvPr id="${shapeId}" name="Chart ${shapeId}"/><xdr:cNvGraphicFramePr/>` +
    '</xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
    `<c:chart xmlns:c="${CHART_NS}" xmlns:r="${OFFICE_REL_NS}" r:id="${relationshipId}"/>` +
    "</a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>"
  );
}

/** 已有 drawing 中最大的图形 Id（cNvPr/@id），合并图表 anchor 时递增。 */
function maxDrawingShapeId(xml: string): number {
  let max = 0;
  const pattern = /<xdr:cNvPr\b[^>]*\bid="(\d+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) max = Math.max(max, Number(match[1]));
  return max;
}

function drawingDocument(anchors: readonly string[]): string {
  return `${XML_DECL}<xdr:wsDr xmlns:xdr="${DRAWING_NS}" xmlns:a="${DRAWINGML_NS}">${anchors.join("")}</xdr:wsDr>`;
}

/** 把 `<drawing r:id="…"/>` 插到 worksheet XML 的正确位置（drawing 在 legacyDrawing/tableParts 之前）。 */
function insertWorksheetDrawing(sheetXml: string, drawingTag: string): string {
  if (!sheetXml.includes("</worksheet>")) {
    throw new XlsxChartError("worksheet XML 缺少 </worksheet> 结束标签", "bad_xlsx");
  }
  let insertAt = sheetXml.length;
  for (const marker of [
    "<legacyDrawing",
    "<legacyDrawingHF",
    "<picture",
    "<oleObjects",
    "<controls",
    "<webPublishItems",
    "<tableParts",
    "<extLst",
  ]) {
    const index = sheetXml.indexOf(marker);
    if (index >= 0 && index < insertAt) insertAt = index;
  }
  if (insertAt < sheetXml.length) return `${sheetXml.slice(0, insertAt)}${drawingTag}${sheetXml.slice(insertAt)}`;
  return sheetXml.replace("</worksheet>", `${drawingTag}</worksheet>`);
}

// ---------------------------------------------------------------- 后处理入口

export interface XlsxChartPostStats {
  /** 实际写入的原生图表数量。 */
  charts: number;
  /** 写过 chart 锚点的 drawing 部件数量（新建 + 合并已有 drawing）。 */
  drawings: number;
  /** 降级的图表数量（漏斗/仪表盘/树状/瀑布/子弹/热力）。 */
  degraded: number;
  /** 因区域无效/无数据/异常而跳过的图表数量。 */
  skipped: number;
  /** 超过 50 个上限被截断的图表数量。 */
  truncated: number;
}

export interface XlsxChartPostResult {
  /** 后处理后的 buffer；失败或没有图表时是原始 buffer。 */
  buffer: Buffer;
  /** 中文警告（降级/截断/趋势线/回退说明），HTTP 与 Agent 会返回给用户。 */
  warnings: string[];
  /** 是否真的改写了 XLSX（false = 没有图表、全部跳过或失败回退）。 */
  changed: boolean;
  stats: XlsxChartPostStats;
}

const EMPTY_STATS: XlsxChartPostStats = { charts: 0, drawings: 0, degraded: 0, skipped: 0, truncated: 0 };

interface ChartTask {
  hostSheet: SheetTab;
  chart: ChartDef;
  sheetPart: string;
}

/**
 * 对 exceljs 生成的 XLSX buffer 做 OOXML 后处理：把工作簿里的图表写成 Excel 原生图表。
 *
 * - 没有图表时 **完全不重写 ZIP**，原 buffer 原样返回（字节级一致）；
 * - 任何异常都回退为原始 buffer + 一条中文 warning（导出不受影响）；
 * - 写入完成后用本模块的 ZIP 读取器重新打开产物做一次自检（chart 部件必须存在）。
 */
export function postProcessXlsxCharts(buffer: Buffer, workbook: WorkbookContent): XlsxChartPostResult {
  const totalCharts = workbook.sheets.reduce((sum, sheet) => sum + (sheet.charts?.length ?? 0), 0);
  if (!totalCharts) return { buffer, warnings: [], changed: false, stats: EMPTY_STATS };

  const warnings: string[] = [];
  const stats: XlsxChartPostStats = { ...EMPTY_STATS };
  try {
    const zip = openXlsxZip(buffer);
    const evaluator = createEvaluator(workbook);
    const sheetParts = readWorkbookSheetParts(zip);
    const partByIndex = new Map<number, WorkbookSheetPart>();
    sheetParts.forEach((part, index) => partByIndex.set(index, part));
    // 图表公式里的工作表名必须用 XLSX 内的实际名字（exceljs 会做去重/清洗）。
    const xlsxNameBySheetId = new Map<string, string>();
    const sheetPartBySheetId = new Map<string, string>();
    workbook.sheets.forEach((sheet, index) => {
      const part = partByIndex.get(index);
      if (!part) return;
      xlsxNameBySheetId.set(sheet.id, part.name);
      sheetPartBySheetId.set(sheet.id, part.part);
    });

    // 收集任务（≤50 个图表，超出截断并 warning）。
    const tasks: ChartTask[] = [];
    for (const sheet of workbook.sheets) {
      const sheetPart = sheetPartBySheetId.get(sheet.id);
      for (const chart of sheet.charts ?? []) {
        if (tasks.length >= MAX_XLSX_CHARTS) {
          stats.truncated += 1;
          continue;
        }
        if (!sheetPart) {
          stats.skipped += 1;
          warnings.push(`工作表「${sheet.name}」不在导出的 XLSX 中，其图表未写入`);
          continue;
        }
        tasks.push({ hostSheet: sheet, chart, sheetPart });
      }
    }
    if (stats.truncated) {
      warnings.push(
        `图表数量超过 XLSX 原生图表写入上限（${MAX_XLSX_CHARTS} 个），已写入前 ${MAX_XLSX_CHARTS} 个，其余 ${stats.truncated} 个未写入。`,
      );
    }

    // 趋势线 / 数据表不写入（ExcelJS 与本模块都不生成），按工作表汇总 warning。
    // Batch 14：趋势线类型扩展到多项式/指数/对数，仍然是「在线渲染 + XLSX warning」的口径。
    const trendlineKindLabel = (trendline: NonNullable<ChartDef["trendline"]>): string => {
      if (trendline.type === "movingAverage") return "移动平均";
      if (trendline.type === "polynomial") return "多项式";
      if (trendline.type === "exponential") return "指数";
      if (trendline.type === "logarithmic") return "对数";
      return "线性";
    };
    for (const sheet of workbook.sheets) {
      const sheetTasks = tasks.filter((task) => task.hostSheet.id === sheet.id);
      const trendlineCharts = sheetTasks.filter(
        (task) => task.chart.trendline && task.chart.trendline.type !== "none",
      );
      if (trendlineCharts.length) {
        const kinds = [...new Set(trendlineCharts.map((task) => trendlineKindLabel(task.chart.trendline!)))];
        warnings.push(
          `工作表「${sheet.name}」的 ${trendlineCharts.length} 个图表设置了趋势线（${kinds.join("/")}）：趋势线不会写入 XLSX（图表本身已写入，数据仍在单元格中，可在 Excel 中右键添加原生趋势线）。`,
        );
      }
      const dataTableCharts = sheetTasks.filter((task) => task.chart.showDataTable === true);
      if (dataTableCharts.length) {
        warnings.push(
          `工作表「${sheet.name}」的 ${dataTableCharts.length} 个图表设置了数据表：数据表是 Heron 内的可视化辅助，不写入 XLSX（图表与单元格数据均已写入）。`,
        );
      }
    }

    // 逐个图表生成 XML（单图异常只跳过该图，不影响整次导出）。
    const groups = new Map<string, ChartTask[]>();
    const planByTask = new Map<ChartTask, ChartRenderPlan>();
    for (const task of tasks) {
      try {
        const outcome = planChart(workbook, evaluator, xlsxNameBySheetId, task.hostSheet, task.chart);
        warnings.push(...outcome.warnings);
        if (!outcome.plan) {
          stats.skipped += 1;
          continue;
        }
        if (
          outcome.plan.kind === "bar" &&
          (task.chart.type === "funnel" ||
            task.chart.type === "treemap" ||
            task.chart.type === "waterfall" ||
            task.chart.type === "bullet" ||
            task.chart.type === "heatmap")
        ) {
          stats.degraded += 1;
        }
        if (outcome.plan.kind === "pie" && task.chart.type === "gauge") stats.degraded += 1;
        planByTask.set(task, outcome.plan);
        const group = groups.get(task.sheetPart) ?? [];
        group.push(task);
        groups.set(task.sheetPart, group);
      } catch (error) {
        stats.skipped += 1;
        warnings.push(
          `工作表「${task.hostSheet.name}」的${CHART_TYPE_LABELS[task.chart.type]}图表写入 XLSX 失败，已跳过：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (!planByTask.size) {
      return { buffer, warnings, changed: false, stats };
    }

    const modified = new Map<string, Buffer>();
    const added = new Map<string, Buffer>();
    const addedNames = new Map<string, string>();
    const chartParts: string[] = [];
    const drawingParts: string[] = [];
    let nextChartNumber = maxPartNumber(zip.names, /^xl\/charts\/chart(\d+)\.xml$/i) + 1;
    let nextDrawingNumber = maxPartNumber(zip.names, /^xl\/drawings\/drawing(\d+)\.xml$/i) + 1;

    for (const [sheetPart, group] of groups) {
      const drawings = group
        .map((task) => ({ task, plan: planByTask.get(task) }))
        .filter((entry): entry is { task: ChartTask; plan: ChartRenderPlan } => Boolean(entry.plan));
      if (!drawings.length) continue;
      let sheetXml = modified.get(sheetPart.toLowerCase())?.toString("utf8") ?? zip.text(sheetPart);
      if (!sheetXml) {
        stats.skipped += drawings.length;
        warnings.push(`工作表 part ${sheetPart} 读取失败，其图表未写入 XLSX`);
        continue;
      }

      // 定位已有 drawing（exceljs 浮动图片会写一个 drawing 部件；OOXML 每张表只能有一个 drawing）。
      const drawingTagMatch = /<drawing\b[^>]*\br:id="([^"]+)"[^>]*\/>/.exec(sheetXml);
      let existingDrawingPart: string | undefined;
      let existingDrawingRelationshipId = "";
      if (drawingTagMatch) {
        existingDrawingRelationshipId = drawingTagMatch[1];
        const sheetRelsXml = zip.text(relationshipsPartOf(sheetPart));
        const relationship = readRelationships(sheetRelsXml).find(
          (candidate) => candidate.id === existingDrawingRelationshipId && candidate.type.endsWith("/drawing"),
        );
        if (relationship) existingDrawingPart = resolvePart(sheetPart, relationship.target);
      }

      const anchorXmls: string[] = [];
      const chartRelationships: string[] = [];
      if (existingDrawingPart) {
        // 合并进已有 drawing：追加 anchor + chart 关系（保留图片关系与原 XML 其余部分）。
        const drawingXml = modified.get(existingDrawingPart.toLowerCase())?.toString("utf8") ?? zip.text(existingDrawingPart);
        if (!drawingXml) {
          stats.skipped += drawings.length;
          warnings.push(`工作表「${drawings[0].task.hostSheet.name}」的 drawing 读取失败，其图表未写入 XLSX`);
          continue;
        }
        const drawingRelsPart = relationshipsPartOf(existingDrawingPart);
        let drawingRelsXml = zip.text(drawingRelsPart);
        let nextShapeId = maxDrawingShapeId(drawingXml);
        let relationshipId = nextRelationshipId(drawingRelsXml);
        for (const { task } of drawings) {
          const chartPart = `xl/charts/chart${nextChartNumber}.xml`;
          addedNames.set(chartPart.toLowerCase(), chartPart);
          added.set(chartPart.toLowerCase(), Buffer.from(renderChartXml(planByTask.get(task)!, nextChartNumber), "utf8"));
          chartParts.push(chartPart);
          nextShapeId += 1;
          anchorXmls.push(chartAnchorXml(task.hostSheet, task.chart, nextShapeId, relationshipId));
          chartRelationships.push(relationshipXml(relationshipId, REL_TYPE_CHART, `../charts/chart${nextChartNumber}.xml`));
          relationshipId = `rId${Number(relationshipId.slice(3)) + 1}`;
          nextChartNumber += 1;
          stats.charts += 1;
        }
        const mergedDrawingXml = insertBefore(drawingXml, "</xdr:wsDr>", anchorXmls.join(""));
        modified.set(existingDrawingPart.toLowerCase(), Buffer.from(mergedDrawingXml, "utf8"));
        const nextDrawingRels = drawingRelsXml
          ? insertBefore(drawingRelsXml, "</Relationships>", chartRelationships.join(""))
          : relationshipsDocument(chartRelationships);
        if (drawingRelsXml !== undefined) {
          modified.set(drawingRelsPart.toLowerCase(), Buffer.from(nextDrawingRels, "utf8"));
        } else {
          addedNames.set(drawingRelsPart.toLowerCase(), drawingRelsPart);
          added.set(drawingRelsPart.toLowerCase(), Buffer.from(nextDrawingRels, "utf8"));
        }
        drawingParts.push(existingDrawingPart);
        stats.drawings += 1;
      } else {
        // 新建 drawing 部件 + sheet 关系 + worksheet 里的 <drawing r:id="…"/>。
        const drawingPart = `xl/drawings/drawing${nextDrawingNumber}.xml`;
        const drawingRelsPart = relationshipsPartOf(drawingPart);
        let nextShapeId = 0;
        for (const { task } of drawings) {
          const chartPart = `xl/charts/chart${nextChartNumber}.xml`;
          addedNames.set(chartPart.toLowerCase(), chartPart);
          added.set(chartPart.toLowerCase(), Buffer.from(renderChartXml(planByTask.get(task)!, nextChartNumber), "utf8"));
          chartParts.push(chartPart);
          nextShapeId += 1;
          const relationshipId = `rId${nextShapeId}`;
          anchorXmls.push(chartAnchorXml(task.hostSheet, task.chart, nextShapeId, relationshipId));
          chartRelationships.push(relationshipXml(relationshipId, REL_TYPE_CHART, `../charts/chart${nextChartNumber}.xml`));
          nextChartNumber += 1;
          stats.charts += 1;
        }
        addedNames.set(drawingPart.toLowerCase(), drawingPart);
        added.set(drawingPart.toLowerCase(), Buffer.from(drawingDocument(anchorXmls), "utf8"));
        addedNames.set(drawingRelsPart.toLowerCase(), drawingRelsPart);
        added.set(drawingRelsPart.toLowerCase(), Buffer.from(relationshipsDocument(chartRelationships), "utf8"));
        const sheetRelsPart = relationshipsPartOf(sheetPart);
        const sheetRelsXml = zip.text(sheetRelsPart);
        const drawingRelationshipId = nextRelationshipId(sheetRelsXml);
        const nextSheetRels = insertBefore(
          sheetRelsXml ?? relationshipsDocument([]),
          "</Relationships>",
          relationshipXml(drawingRelationshipId, REL_TYPE_DRAWING, `../drawings/drawing${nextDrawingNumber}.xml`),
        );
        if (sheetRelsXml !== undefined) {
          modified.set(sheetRelsPart.toLowerCase(), Buffer.from(nextSheetRels, "utf8"));
        } else {
          addedNames.set(sheetRelsPart.toLowerCase(), sheetRelsPart);
          added.set(sheetRelsPart.toLowerCase(), Buffer.from(nextSheetRels, "utf8"));
        }
        sheetXml = insertWorksheetDrawing(sheetXml, `<drawing r:id="${drawingRelationshipId}"/>`);
        modified.set(sheetPart.toLowerCase(), Buffer.from(sheetXml, "utf8"));
        drawingParts.push(drawingPart);
        nextDrawingNumber += 1;
        stats.drawings += 1;
      }
    }

    if (!stats.charts) {
      return { buffer, warnings, changed: false, stats };
    }

    // [Content_Types].xml：chart / drawing override 与 rels 默认类型。
    const contentTypesXml = zip.text("[Content_Types].xml");
    if (!contentTypesXml) throw new XlsxChartError("XLSX 缺少 [Content_Types].xml", "bad_xlsx");
    const overrides: ContentTypeOverride[] = [
      ...chartParts.map((part) => ({ part, type: CONTENT_TYPE_CHART })),
      ...drawingParts.map((part) => ({ part, type: CONTENT_TYPE_DRAWING })),
    ];
    const nextContentTypes = addContentTypeOverrides(contentTypesXml, overrides);
    if (nextContentTypes !== contentTypesXml) {
      modified.set("[content_types].xml", Buffer.from(nextContentTypes, "utf8"));
    }

    // 中央目录重写：未修改条目逐字节保留原始压缩数据与 CRC。
    const outputEntries: XlsxZipOutputEntry[] = [];
    for (const name of zip.names) {
      const entry = zip.get(name);
      if (!entry) throw new XlsxChartError(`XLSX 条目 ${name} 读取失败`, "bad_zip");
      const replacement = modified.get(entry.name.toLowerCase());
      if (replacement) {
        outputEntries.push({ name: entry.name, data: replacement, method: 8 });
      } else {
        outputEntries.push({
          name: entry.name,
          method: entry.method === 8 ? 8 : 0,
          rawPayload: entry.raw,
          rawCrc: entry.crc,
          rawUncompressedSize: entry.uncompressedSize,
        });
      }
    }
    for (const [lowerName, data] of added) {
      outputEntries.push({ name: addedNames.get(lowerName) ?? lowerName, data, method: 8 });
    }
    const output = writeXlsxZip(outputEntries);

    // 自检：重写后的 ZIP 必须能重新打开，且每个 chart 部件存在。
    const reopened = openXlsxZip(output);
    for (const part of chartParts) {
      if (!reopened.text(part)) throw new XlsxChartError(`后处理产物缺少图表部件 ${part}`, "bad_zip");
    }
    if (!reopened.text("[Content_Types].xml")?.includes(chartParts[0])) {
      throw new XlsxChartError("后处理产物缺少图表 Content-Type 声明", "bad_zip");
    }
    return { buffer: output, warnings, changed: true, stats };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      buffer,
      warnings: [
        ...warnings,
        `XLSX 原生图表后处理失败，已回退为 ExcelJS 原始文件（导出仍可用，图表数据保留在单元格中）：${detail}`,
      ],
      changed: false,
      stats: EMPTY_STATS,
    };
  }
}
