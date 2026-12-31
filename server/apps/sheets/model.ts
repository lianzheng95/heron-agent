/**
 * 在线表格 — 工作簿数据模型与区域语法。
 *
 * 这是整个表格应用的「词汇表」：所有服务、公式引擎、导出和 Agent 工具都用
 * 这里的类型与解析函数，避免每个模块各自发明 A1 记法和越界规则。
 *
 * 设计要点：
 *   - 单元格稀疏存储：`cells: { "A1": { input, style } }`，空格子不入库，
 *     一本 5 万行 × 200 列的空表也只有几百字节。
 *   - `input` 是用户原始输入（公式以 "=" 开头），计算值由 formula.ts 现算，
 *     不做持久化缓存 —— 写操作后重新计算天然不会出现「依赖失效」问题。
 *   - 行列上限在这里集中定义，写入时统一走 `clampRowsForWrite` /
 *     `clampColsForWrite`，越界时自动扩容而不是静默截断。
 *   - 所有从客户端来的 JSON 都先过 `normalizeWorkbook`：非法 id/名称/样式/合并
 *     区域会被修复或丢弃，保证任何一次读取都能安全渲染。
 */
import { uid } from "../../clock.js";

export const SHEET_SCHEMA_VERSION = 1 as const;

/** 新建工作表的默认尺寸（飞书表格的默认网格也是这个量级）。 */
export const DEFAULT_ROW_COUNT = 200;
export const DEFAULT_COL_COUNT = 26;

/** 硬上限：防止一个畸形请求把 JSON 撑爆或把渲染/导出拖死。 */
export const MAX_ROW_COUNT = 50_000;
export const MAX_COL_COUNT = 200;
/** 单元格原始输入长度上限（Excel 单元格上限 32767）。 */
export const MAX_CELL_TEXT = 32_000;
/** 单元格备注长度上限（飞书/Excel 批注都在千字量级，2000 足够且不会撑大 JSON）。 */
export const MAX_CELL_NOTE = 2_000;
export const MAX_SHEET_NAME = 60;
export const MAX_MERGE_AREAS = 10_000;
export const MAX_CHARTS_PER_SHEET = 100;
export const MAX_DEFINED_NAMES = 100;
/** 冻结行列上限（UI 可操作性限制，不是数据限制）。 */
export const MAX_FROZEN = 50;
/** 条件格式：每表最多 100 组、每组最多 20 条规则。 */
export const MAX_CONDITIONAL_FORMATS = 100;
export const MAX_CONDITIONAL_RULES = 20;
/** 条件格式自定义公式长度上限。 */
export const MAX_CONDITIONAL_FORMULA = 200;
/** 迷你图：每表最多 100 条；数据点 2–200 个。 */
export const MAX_SPARKLINES_PER_SHEET = 100;
export const SPARKLINE_MIN_POINTS = 2;
export const SPARKLINE_MAX_POINTS = 200;

/** Batch 3：每张工作表最多 20 个套用表格格式的区域（Excel 同名限制为 20 个表格区域量级）。 */
export const MAX_TABLE_RANGES_PER_SHEET = 20;
export const TABLE_STYLE_IDS: readonly SheetTableStyleId[] = ["blue", "green", "orange", "gray", "dark"];
/** 筛选视图：每表最多 30 个，名称 ≤ 60 字。 */
export const MAX_FILTER_VIEWS = 30;
export const MAX_FILTER_VIEW_NAME = 60;
/** 分组：每表最多 100 组；隐藏行列最多各 500 个（仅登记视图状态）。 */
export const MAX_GROUPS_PER_SHEET = 100;
/** Batch 15：隐藏行/列上限（与飞书一致，单张表最多各 500 个索引；仍不允许隐藏整张表）。 */
export const MAX_HIDDEN_INDICES = 500;
/** Batch 15：分组层级 1–7（对齐 Excel / 飞书的分级显示上限）。 */
export const MAX_GROUP_LEVEL = 7;
/** 隐藏行/列与分组折叠上限之外的保护：不允许隐藏整张表。 */
export const MIN_VISIBLE_ROWS = 1;
export const MIN_VISIBLE_COLS = 1;
/** 数据验证：每表最多 200 条规则、列表选项最多 200 个。 */
export const MAX_VALIDATIONS = 200;
export const MAX_VALIDATION_OPTIONS = 200;
/** 筛选：一次最多记住 200 个候选值；Batch 12：一份筛选最多 10 个列条件（AND/OR 叠加）。 */
export const MAX_FILTER_VALUES = 200;
export const MAX_FILTER_CONDITIONS = 10;
/** Batch 12：服务端筛选引擎一次最多检查的行数（避免超大表把读取拖慢）。 */
export const MAX_FILTER_EVAL_ROWS = 5_000;
/** Batch 12：条件格式建议一次最多应用 10 条。 */
export const MAX_CONDITIONAL_FORMAT_SUGGESTIONS = 10;
/** Batch 12：条件格式建议原因文本长度上限。 */
export const MAX_FORMAT_SUGGESTION_REASON = 200;
/** 数据透视表：每表最多 20 个；行字段 1-3、列字段 0-2、值字段 1-6、过滤字段 0-5。 */
export const MAX_PIVOT_TABLES_PER_SHEET = 20;
export const MAX_PIVOT_ROW_FIELDS = 3;
export const MAX_PIVOT_COLUMN_FIELDS = 2;
export const MAX_PIVOT_VALUE_FIELDS = 6;
export const MAX_PIVOT_FILTER_FIELDS = 5;
export const MAX_PIVOT_FILTER_VALUES = 200;
export const MAX_PIVOT_NAME = 60;
export const MAX_PIVOT_FIELD_NAME = 80;
export const MAX_PIVOT_VALUE_LABEL = 60;
export const MAX_PIVOT_CALCULATED_FIELDS = 10;
export const MAX_PIVOT_CALCULATED_FORMULA = 200;
/** Batch 13：透视字段高级设置 —— 每表最多 20 个字段选项、单字段值筛选 ≤100 个、Top N 1–100。 */
export const MAX_PIVOT_FIELD_OPTIONS = 20;
export const MAX_PIVOT_FIELD_FILTER_VALUES = 100;
export const MIN_PIVOT_TOP_N = 1;
export const MAX_PIVOT_TOP_N = 100;
/** Batch 14：透视行层级展开路径 —— 最多 200 个路径、单个路径 ≤600 字（JSON 数组文本）。 */
export const MAX_PIVOT_EXPANDED_PATHS = 200;
export const MAX_PIVOT_EXPANDED_PATH_LENGTH = 600;
/** Batch 13：评论图片附件 —— 单条评论 ≤4 张、单张 ≤5MB，png/jpeg/webp/gif。 */
export const MAX_COMMENT_ATTACHMENTS = 4;
export const MAX_COMMENT_ATTACHMENT_SIZE = 5 * 1024 * 1024;
export const MAX_COMMENT_ATTACHMENT_NAME = 200;
export const COMMENT_ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type CommentAttachmentMime = (typeof COMMENT_ATTACHMENT_MIMES)[number];
/** Batch 2：单元格图片每表 ≤200、浮动图片每表 ≤50（与飞书/Excel 的体量同量级）。 */
export const MAX_CELL_IMAGES_PER_SHEET = 200;
export const MAX_FLOATING_IMAGES_PER_SHEET = 50;
/** 图片 URL 长度上限：data URL 约 750KB；上传得到的 /api/office/files/ URL 很短。 */
export const MAX_IMAGE_URL_LENGTH = 1_000_000;
/** 图片尺寸上限（像素）。 */
export const MAX_IMAGE_SIZE = 4_000;
export const MIN_IMAGE_SIZE = 8;
/** 默认行列像素尺寸（与 web Grid 一致；浮动图片锚点随行列增删平移时用）。 */
export const DEFAULT_ROW_HEIGHT = 26;
export const DEFAULT_COL_WIDTH = 100;
/** 工作表保护：range 模式最多 30 个可编辑区域；提示文案 ≤200 字。 */
export const MAX_PROTECTION_RANGES = 30;
export const MAX_PROTECTION_MESSAGE = 200;
/** Batch 5：保护密码（4–64 个字符）与 scrypt 哈希串（salt:hash，hex）。 */
export const MIN_PROTECTION_PASSWORD = 4;
export const MAX_PROTECTION_PASSWORD = 64;
export const MAX_PASSWORD_HASH_LENGTH = 200;
/**
 * Batch 16：打印设置上限 —— 顶端标题行 / 左端标题列分别最多 20 / 10（重复表头不必太大），
 * 缩放 50%–200%（"fit" 表示按页宽缩放），页边距 / 纸张 / 方向 / 主题走白名单。
 */
export const MAX_PRINT_TITLE_ROWS = 20;
export const MAX_PRINT_TITLE_COLS = 10;
export const PRINT_MIN_SCALE = 50;
export const PRINT_MAX_SCALE = 200;
export const PRINT_DEFAULT_SCALE = 100;
/** 打印区域一次最多考虑 2000 行 × 200 列（与打印渲染的硬上限一致，避免分页结果爆炸）。 */
export const PRINT_MAX_AREA_ROWS = 2_000;
export const PRINT_MAX_AREA_COLS = 200;
/** 打印预览一次最多返回 200 页（超出截断并在 warnings 说明）。 */
export const MAX_PRINT_PAGES = 200;

export const MIN_ROW_COUNT = 20;
export const MIN_COL_COUNT = 5;

export type CellInput = string | number | boolean | null;

export type CellAlign = "left" | "center" | "right";
export type CellVAlign = "top" | "middle" | "bottom";

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  bg?: string;
  fontFamily?: string;
  fontSize?: number;
  align?: CellAlign;
  valign?: CellVAlign;
  wrap?: boolean;
  /** "general" | "number" | "percent" | "currency" | "date" | "text" | "0.00" 等。 */
  numberFormat?: string;
  borderTop?: string;
  borderRight?: string;
  borderBottom?: string;
  borderLeft?: string;
}

export interface Cell {
  /** 用户原始输入；公式以 "=" 开头。 */
  input?: CellInput;
  style?: CellStyle;
  /** 单元格备注（批注）：纯展示文本，不参与公式计算，随单元格一起平移。 */
  note?: string;
}

/**
 * 图表类型（Batch 2 扩展）：
 *   bar     —— 横向条形图（飞书/Excel 的「条形图」）；
 *   column  —— 纵向柱状图（Batch 1 的 bar 语义，保留以兼容旧工作簿的编辑入口）；
 *   line / area / pie / scatter —— 折线 / 面积 / 饼 / 散点；
 *   radar   —— 雷达图；combo —— 柱+线组合图（首个系列为柱、其余为线）；
 *   funnel  —— 漏斗图（按值递减宽度）；gauge —— 仪表盘（半圆刻度 + 指针）；
 *   treemap —— 树状图（按值大小切分矩形面积）。
 * Batch 9 再扩展 4 类：
 *   bubble    —— 气泡图（数据区域 3 列：X / Y / 大小，气泡半径按大小列开方缩放）；
 *   waterfall —— 瀑布图（首值为起点，后续按正负增减累加，末尾自动追加「合计」列）；
 *   bullet    —— 子弹图（目标 vs 实际：实际值横向条 + 目标值竖线标记）；
 *   heatmap   —— 热力图（二维矩阵按值着色，色阶可用 `colorScale` 配置）。
 */
export type ChartType =
  | "bar"
  | "column"
  | "line"
  | "pie"
  | "area"
  | "scatter"
  | "radar"
  | "combo"
  | "funnel"
  | "gauge"
  | "treemap"
  | "bubble"
  | "waterfall"
  | "bullet"
  | "heatmap";

/**
 * Batch 7：图表趋势线类型。
 *   linear        —— 最小二乘线性回归直线（虚线）；
 *   movingAverage —— 按周期（2–20）的移动平均折线；
 *   none          —— 明确表示无趋势线（写入时用于清除已有趋势线）。
 * Batch 14 再扩展 3 种回归曲线（前端 SVG 绘制，XLSX 仍给 warning）：
 *   polynomial    —— 多项式回归 y = c0 + c1·x + …（2–3 阶，order 参数）；
 *   exponential   —— 指数回归 y = a·e^(b·x)（忽略 y≤0 的点，退化时回退线性）；
 *   logarithmic   —— 对数回归 y = a + b·ln(x)（忽略 x≤0 的点，退化时回退线性）。
 */
export type ChartTrendlineType =
  | "linear"
  | "movingAverage"
  | "polynomial"
  | "exponential"
  | "logarithmic"
  | "none";

/** Batch 7/14：图表趋势线配置（缺省无趋势线；color 缺省沿用系列配色）。 */
export interface ChartTrendline {
  type: ChartTrendlineType;
  /** movingAverage 的周期（2–20，缺省 3）。 */
  period?: number;
  /** Batch 14：polynomial 的阶数（2–3，缺省 2）。 */
  order?: number;
  /** 趋势线颜色（#hex / rgb() / 颜色名）。 */
  color?: string;
}

export interface ChartDef {
  id: string;
  type: ChartType;
  /** 数据区域，可带工作表前缀，如 "Sheet1!A1:C10"。 */
  range: string;
  title?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Batch 2：是否显示图例（缺省 true）。 */
  legend?: boolean;
  /** Batch 2：是否显示数据标签（缺省 false）。 */
  dataLabels?: boolean;
  /** Batch 2：自定义系列颜色（≤10 个，覆盖默认调色板）。 */
  colors?: string[];
  /** Batch 2：坐标轴标题。 */
  xAxisTitle?: string;
  yAxisTitle?: string;
  /** Batch 2：堆叠柱/面积（combo 的首个柱系列同样参与堆叠）。 */
  stacked?: boolean;
  /** Batch 7：在图表下方渲染数据表（分类 + 各系列值，纯前端视图，不写工作簿数据）。 */
  showDataTable?: boolean;
  /** Batch 7：趋势线配置（linear / movingAverage；缺省无趋势线）。 */
  trendline?: ChartTrendline;
  /** Batch 9：热力图色阶（2 或 3 个颜色，从最小值 → 最大值；缺省红-黄-绿）。 */
  colorScale?: string[];
}

/** 单元格图片：显示在单元格内的小图（嵌入单元格，不改变单元格值）。 */
export type SheetImageMode = "cover" | "contain";

export interface CellImage {
  id: string;
  /** 宿主单元格（单格 A1 记法）。 */
  ref: string;
  /** data URL 或 /api/office/files/ 上传地址。 */
  url: string;
  /** 显示宽高（缺省铺满单元格）；`mode` 控制等比裁剪方式。 */
  width?: number;
  height?: number;
  mode: SheetImageMode;
}

/** 浮动图片：悬浮在网格之上的图片，坐标/尺寸为像素。 */
export interface FloatingImage {
  id: string;
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 工作表保护模式：structure=禁止行列/表结构变更；range=仅允许编辑指定区域。 */
export type SheetProtectionMode = "structure" | "range";

export interface SheetProtection {
  mode: SheetProtectionMode;
  /**
   * Batch 5：保护密码的 scrypt 加盐哈希（`salt:hash`，均为 hex）。
   * 设置了密码的工作表在解锁前拒绝所有写操作；明文密码永远不会落库。
   */
  passwordHash?: string;
  /** range 模式的可编辑区域（本表 A1 记法，≤30 个）；为空表示整表只读。 */
  ranges?: string[];
  /** false 表示已保存但暂不生效（缺省 true）。 */
  locked?: boolean;
  /** 用户自定义提示文案（命中保护时展示）。 */
  message?: string;
}

// ------------------------------------------------- conditional formats

/**
 * 条件格式规则类型（Batch 1 扩展到 8 种）：
 *   cellIs / textContains / duplicate —— 值比较 / 文本 / 重复值；
 *   dataBar / colorScale / iconSet —— 数据条 / 色阶 / 图标集（Excel 原生的视觉规则）；
 *   rank —— 前/后 N 项；custom —— 自定义公式（如 `=A1>100`，逐格求值为布尔）。
 */
export type ConditionalRuleType =
  | "cellIs"
  | "textContains"
  | "duplicate"
  | "dataBar"
  | "colorScale"
  | "iconSet"
  | "rank"
  | "custom";

/** 数值/长度比较运算符（与 Excel 的条件格式原文一致）。 */
export type ComparisonOperator = "greaterThan" | "lessThan" | "equal" | "between" | "notBetween";
export type ConditionalOperator = ComparisonOperator | "notEqual" | "lessThanOrEqual" | "greaterThanOrEqual";

/** 数据条/色阶/图标集的阈值类型：自动、最小、最大、固定数值、百分比（0-100）、百分位。 */
export type CFThresholdType = "auto" | "min" | "max" | "number" | "percent" | "percentile";

/** 阈值：`type` 决定 `value` 是否参与（auto/min/max 不需要 value）。 */
export interface CFThreshold {
  type: CFThresholdType;
  value?: number;
}

/**
 * 内置图标集（与飞书/Excel 对齐）：
 *   arrows3 / traffic3 / arrows4 —— Batch 1；
 *   arrows5（5 箭头）/ ratings5（5 星）/ flags3（3 旗标）/ traffic4（4 交通灯）—— Batch 9。
 */
export type CFIconSetId =
  | "arrows3"
  | "traffic3"
  | "arrows4"
  | "arrows5"
  | "ratings5"
  | "flags3"
  | "traffic4";

/** 数据条方向（Batch 9；ltr 缺省，rtl 从右向左生长）。 */
export type CFDataBarDirection = "ltr" | "rtl";

/** 数据条填充样式（Batch 9；gradient 渐变缺省，solid 纯色实心）。 */
export type CFDataBarStyle = "gradient" | "solid";

/**
 * 条件格式规则。`style` 是命中的单元格要叠加的视觉样式（只允许字体/颜色/边框白名单）；
 * dataBar / colorScale / iconSet 的视觉由图形本身表达，style 可省略。
 */
export interface ConditionalFormatRule {
  type: ConditionalRuleType;
  operator?: ConditionalOperator;
  value1?: number | string;
  value2?: number | string;
  text?: string;
  style?: CellStyle;
  /** dataBar：最小/最大阈值（缺省 auto），正/负值与负值色。 */
  min?: CFThreshold;
  max?: CFThreshold;
  positiveColor?: string;
  negativeColor?: string;
  /** Batch 9：数据条方向（ltr/rtl，缺省 ltr）、样式（gradient/solid，缺省渐变）、边框。 */
  direction?: CFDataBarDirection;
  barStyle?: CFDataBarStyle;
  border?: boolean;
  /** colorScale：2 或 3 个颜色（从 min → max）；mid 阈值缺省 50%。 */
  colors?: string[];
  mid?: CFThreshold;
  /** iconSet：图标集 id + 阈值列表（长度 = 图标数 - 1，升序）+ 阈值口径。 */
  iconSet?: CFIconSetId;
  thresholds?: number[];
  thresholdType?: "percent" | "number";
  /** rank：前/后 N 项（N 1-100；Batch 9：percent 表示前/后 N%，此时 N 取 1-100 的百分比）。 */
  rank?: number;
  rankDirection?: "top" | "bottom";
  percent?: boolean;
  /** custom：自定义公式（必须以 = 开头；相对应用区域左上角逐格平移求值）。 */
  formula?: string;
}

/** 迷你图：单元格内的折线 / 柱形 / 胜负图（Batch 1）。 */
export type SparklineType = "line" | "column" | "winloss";

export interface SparklineDef {
  id: string;
  /** 宿主单元格（单格 A1 记法）。 */
  ref: string;
  /** 数据源区域（本工作表内，单行或单列，2–200 个点）。 */
  sourceRange: string;
  type: SparklineType;
  color?: string;
  showMarkers?: boolean;
}

/** 命名筛选视图：把一份筛选条件存成可切换的视图（不修改 sheet.filter）。 */
export interface FilterView {
  id: string;
  name: string;
  filter: SheetFilter;
}

/** Batch 3：套用表格格式的预设（Excel 的「表格样式」）。 */
export type SheetTableStyleId = "blue" | "green" | "orange" | "gray" | "dark";

/**
 * 表格区域（套用表格格式）。与真正的 Excel ListObject 不同，这里只保存区域与
 * 视觉预设：表头行/列、隔行/隔列底色、边框都在渲染与 XLSX 导出时派生，不落库到单元格样式。
 */
export interface SheetTableRange {
  id: string;
  /** 区域（本工作表内，A1 记法）。 */
  range: string;
  style: SheetTableStyleId;
  /** 首行是否作为表头（默认 true）。 */
  headerRow?: boolean;
  /** 首列是否作为表头（默认 false）。 */
  headerColumn?: boolean;
  /** 是否隔行底色（默认 true）。 */
  bandedRows?: boolean;
  /** 是否隔列底色（默认 false）。 */
  bandedColumns?: boolean;
}

/** 行/列分组（可折叠）：start/end 为 0-based 闭区间。 */
export type GroupOrientation = "row" | "col";

export interface SheetGroup {
  id: string;
  orientation: GroupOrientation;
  start: number;
  end: number;
  collapsed: boolean;
  /**
   * Batch 15：分组层级（1–7，缺省 1）。层级只影响表头缩进/导出大纲级别，
   * 不影响折叠语义（折叠仍隐藏 start+1..end 的成员）。
   */
  level?: number;
}

export interface ConditionalFormat {
  id: string;
  /** 规则生效区域（本工作表内，A1 记法）。 */
  range: string;
  rules: ConditionalFormatRule[];
}

// ----------------------------------------------------- data validation

export type ValidationType = "list" | "number" | "textLength";

/** 单元格数据验证（编辑提交时校验；空白输入始终允许，与 Excel 一致）。 */
export interface DataValidation {
  id: string;
  range: string;
  type: ValidationType;
  /** 下拉列表选项（type=list 时必填）。 */
  values?: string[];
  /** number / textLength 的比较方式。 */
  operator?: ComparisonOperator;
  value1?: number;
  value2?: number;
  /** 非法输入时展示的提示，缺省时按类型生成。 */
  message?: string;
}

/** Batch 10：表头筛选的文本条件（包含 / 不包含 / 开头 / 结尾）。 */
export const FILTER_TEXT_OPERATORS = ["contains", "notContains", "beginsWith", "endsWith"] as const;
export type SheetFilterTextOperator = (typeof FILTER_TEXT_OPERATORS)[number];
export const FILTER_TEXT_OPERATOR_LABELS: Record<SheetFilterTextOperator, string> = {
  contains: "包含",
  notContains: "不包含",
  beginsWith: "开头是",
  endsWith: "结尾是",
};

export interface SheetFilterText {
  operator: SheetFilterTextOperator;
  value: string;
}

/** Batch 12：多列筛选的条件逻辑（同一份筛选内的条件之间）。 */
export const FILTER_LOGICS = ["and", "or"] as const;
export type SheetFilterLogic = (typeof FILTER_LOGICS)[number];

/**
 * Batch 12：单个列筛选条件。`column` 为 0-based 相对整张工作表；
 * `values`（按显示值多选）、`text`（文本条件）与 `hideEmpty` 同时满足才显示该行。
 */
export interface SheetFilterCondition {
  column: number;
  values?: string[];
  hideEmpty?: boolean;
  text?: SheetFilterText;
}

/**
 * 持久化的筛选（视图状态，不改变底层数据）。
 *
 * Batch 12 起支持多列条件叠加：
 *   - 新写法：`conditions: [{column, values?, text?, hideEmpty?}, …]` + `logic: "and" | "or"`；
 *   - 旧写法（单列）：顶层 `column / values / hideEmpty / text` 完全保留，读取时由
 *     `sheetFilterConditions()` 归一化成 conditions（单条件写入仍落旧写法以兼容旧客户端）；
 *   - 同一列允许出现多个条件：AND 时逐条同时满足（等价于条件合并），OR 时任一满足即可。
 */
export interface SheetFilter {
  /** 生效区域，用于推导候选值与列位置。 */
  range: string;
  /** 筛选列，0-based（相对整张工作表）；多条件时为首条件列的兼容镜像。 */
  column: number;
  /** 允许显示的显示值；缺省表示不按值过滤。 */
  values?: string[];
  /** 是否隐藏空单元格所在行。 */
  hideEmpty?: boolean;
  /** Batch 10：文本条件（与 values/hideEmpty 同时满足才显示，AND 语义）。 */
  text?: SheetFilterText;
  /** Batch 12：多列条件（≤10 个；首条件之后的条件都放在这里）。 */
  conditions?: SheetFilterCondition[];
  /** Batch 12：条件逻辑，缺省 "and"。 */
  logic?: SheetFilterLogic;
}

// ----------------------------------------------------------- pivot tables

/** 数据透视表聚合方式。count 计非空值；average/min/max 忽略非数值；sum 把非数值按 0 处理。 */
export type PivotAggregate = "sum" | "count" | "average" | "min" | "max";

/** 透视表数据源：某个工作表中「首行是表头」的矩形区域。 */
export interface PivotTableSource {
  /** 数据源工作表 id（也接受名称，归一化时解析为 id）。 */
  sheetId: string;
  /** 含表头的数据源区域，如 A1:D100 或 数据!A1:D100。 */
  range: string;
}

/** 值字段：对某个表头字段做聚合。label 缺省时用「字段（聚合名）」。 */
export interface PivotValueField {
  field: string;
  aggregate: PivotAggregate;
  label?: string;
}

/** 过滤条件：只保留该字段显示值命中 values 的明细行。 */
export interface PivotFilterField {
  field: string;
  values: string[];
}

/**
 * 数据透视计算字段（Batch 4）：在行/列聚合值的基础上再做一次四则运算，
 * 作为额外的值列输出（例如「=预算-已用」「=SUM(已用)/SUM(预算)」）。
 * 公式引用数据源表头字段名，支持 + - * / ( )、数字与 SUM(...) 包装。
 */
export interface PivotCalculatedField {
  id: string;
  /** 列标题（≤60 字），同时作为公式里可引用的别名。 */
  label: string;
  /** 公式原文（可带或不带开头的 =，≤200 字）。 */
  formula: string;
}

/**
 * Batch 13：透视字段高级设置（键为行/列字段的数据源表头名）。
 *   - sort：按显示值 / 聚合值排序（中文自然排序兜底；none 不落库）；
 *   - filter：只保留该字段显示值命中的明细行（≤100 个值，空白用 «(空白)»/空串）；
 *   - topN：按第一个值字段的聚合值取前 N 名（1–100，仅对行/列字段生效）。
 */
export type PivotFieldSort = "asc" | "desc" | "none";

export interface PivotFieldOption {
  sort?: PivotFieldSort;
  filter?: string[];
  topN?: number;
}

/**
 * 数据透视表定义（Round 4）。持久化在工作表模型里，由 pivot.ts 现算预览，
 * 不把计算结果写回单元格，因此改数据源后刷新即得到新结果。
 */
export interface PivotTableDef {
  id: string;
  name: string;
  source: PivotTableSource;
  /** 行字段（表头名），1-3 个。 */
  rows: string[];
  /** 列字段（表头名），0-2 个。 */
  columns?: string[];
  /** 值字段与聚合方式，1-6 个。 */
  values: PivotValueField[];
  /** 过滤条件。 */
  filters?: PivotFilterField[];
  /** Batch 4：计算字段（≤10 个），按聚合值计算后作为额外值列输出。 */
  calculated?: PivotCalculatedField[];
  /** Batch 13：行/列字段高级设置（排序 / 值筛选 / Top N；≤20 个字段）。 */
  fieldOptions?: Record<string, PivotFieldOption>;
  /**
   * Batch 14：行层级已展开的父级路径（JSON 数组文本，如 `["2024","华东"]`）。
   * 缺省（undefined）= 全部展开；空数组 = 全部折叠；≤200 个路径、单个 ≤600 字。
   * 行字段只有 1 个时没有层级，归一化时丢弃；展开状态只影响预览/CSV/前端展示，
   * 不改变聚合结果（行列合计仍按全部明细行计算）。
   */
  expanded?: string[];
}

export type PrintMargins = "normal" | "narrow" | "wide";
export type PrintPaper = "a4" | "letter" | "a3";
export type PrintOrientation = "portrait" | "landscape";
export type PrintTheme = "color" | "gray" | "dark";
export type PrintScale = "fit" | number;

/** 打印标题：顶端重复行数 / 左端重复列数（都是 0-based 起始的「前 N 行/列」，0 表示不重复）。 */
export interface PrintTitles {
  rows?: number;
  cols?: number;
}

/**
 * Batch 16：打印设置（对标飞书表格 / Excel 的页面设置 + 打印预览）。
 * 全部字段可选、稀疏存储：旧工作簿没有 printSetup 完全兼容（按默认打印整张已用区域）。
 *   - area：打印区域（本表内矩形区域，如 A1:D20；缺省 = 已用区域）；
 *   - titles：顶端标题行 / 左端标题列（每一页重复），上限 20 行 / 10 列；
 *   - margins：页边距预设 normal（常规）/ narrow（窄）/ wide（宽）；
 *   - paper：纸张 a4 / letter / a3；orientation：portrait 纵向 / landscape 横向；
 *   - scale："fit"（按页宽缩放）或 50–200 的整数百分比；
 *   - theme：color 彩色 / gray 灰阶 / dark 深色（打印时保证白底深字可读）；
 *   - gridlines / headers / pageNumbers：网格线 / 行列标题 / 页码开关（缺省都开）。
 */
export interface PrintSetup {
  area?: string;
  titles?: PrintTitles;
  margins?: PrintMargins;
  paper?: PrintPaper;
  orientation?: PrintOrientation;
  scale?: PrintScale;
  theme?: PrintTheme;
  gridlines?: boolean;
  headers?: boolean;
  pageNumbers?: boolean;
}

export interface SheetTab {
  id: string;
  name: string;
  rowCount: number;
  colCount: number;
  frozenRows?: number;
  frozenCols?: number;
  /** "0".."n" → 像素宽度。 */
  colWidths?: Record<string, number>;
  /** "0".."n" → 像素高度。 */
  rowHeights?: Record<string, number>;
  /** "A1" → Cell 稀疏存储。 */
  cells: Record<string, Cell>;
  /** ["A1:B2", …] */
  merges?: string[];
  charts?: ChartDef[];
  /** 条件格式（按数组顺序从高到低叠加）。 */
  conditionalFormats?: ConditionalFormat[];
  /** 数据验证规则。 */
  validations?: DataValidation[];
  /** 持久化筛选状态。 */
  filter?: SheetFilter;
  /** Batch 10：表头筛选区域（存在时表头显示筛选按钮；与筛选条件分离，清空条件不关闭按钮）。 */
  autoFilter?: string;
  /** 命名筛选视图（应用视图时不改动 filter 字段）。 */
  filterViews?: FilterView[];
  /** 当前应用的筛选视图 id（退出视图时清除，恢复 sheet.filter 语义）。 */
  activeFilterViewId?: string;
  /** 迷你图（单元格内嵌图表）。 */
  sparklines?: SparklineDef[];
  /** Batch 3：套用表格格式的区域（≤20/表，区域不重叠）。 */
  tableRanges?: SheetTableRange[];
  /** 隐藏的行/列（0-based）。 */
  hiddenRows?: number[];
  hiddenCols?: number[];
  /** 行/列分组与折叠状态。 */
  groups?: SheetGroup[];
  /** 数据透视表定义（首个数据行为表头，计算结果不落库）。 */
  pivotTables?: PivotTableDef[];
  /** Batch 2：单元格内图片（≤200/表，每个宿主单元格最多一张）。 */
  cellImages?: CellImage[];
  /** Batch 2：浮动图片（≤50/表，像素坐标）。 */
  floatingImages?: FloatingImage[];
  /** Batch 2：工作表保护（structure / range，可带密码哈希）。 */
  protection?: SheetProtection;
  /** Batch 5：隐藏工作表（不出现在底部标签栏，但仍参与公式/导出/搜索）。 */
  hidden?: boolean;
  /** Batch 16：打印设置（区域 / 重复标题 / 纸张方向 / 缩放 / 主题 / 网格线等）。 */
  printSetup?: PrintSetup;
  /** v1.0.5：工作表底部标签颜色（#hex / rgb() / CSS 颜色名）。 */
  tabColor?: string;
}

export interface WorkbookContent {
  schema: 1;
  /** 顺序即底部 tab 顺序。 */
  sheets: SheetTab[];
  /** 命名区域 name → "Sheet1!A1:B2"。 */
  definedNames?: Record<string, string>;
}

/** 解析后的矩形区域，行列均为 0-based 闭区间。 */
export interface CellRange {
  /** 工作表名（原始大小写，用于错误信息）；未指定则为 undefined。 */
  sheet?: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export type RangeParseResult = { ok: true; range: CellRange } | { ok: false; error: string };

export type StyleKey = keyof CellStyle;
export type CellStylePatch = Partial<Record<StyleKey, CellStyle[StyleKey] | null>>;

const STYLE_BOOL_KEYS = ["bold", "italic", "underline", "strike", "wrap"] as const;
const STYLE_COLOR_KEYS = [
  "color",
  "bg",
  "borderTop",
  "borderRight",
  "borderBottom",
  "borderLeft",
] as const;
const STYLE_ALIGN: readonly CellAlign[] = ["left", "center", "right"];
const STYLE_VALIGN: readonly CellVAlign[] = ["top", "middle", "bottom"];
const CHART_TYPES: readonly ChartType[] = [
  "bar",
  "column",
  "line",
  "pie",
  "area",
  "scatter",
  "radar",
  "combo",
  "funnel",
  "gauge",
  "treemap",
  "bubble",
  "waterfall",
  "bullet",
  "heatmap",
];

const COLOR_PATTERN =
  /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(?:,\s*[\d.]+\s*)?\)|[a-zA-Z]{3,20})$/;

/** 清洗工作表标签颜色（非法或空返回 undefined）。 */
export function sanitizeTabColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed && COLOR_PATTERN.test(trimmed) ? trimmed : undefined;
}

const SHEET_NAME_BAD = /[\\/?*[\]:]/;

// ---------------------------------------------------------------- addressing

export function colIndex(label: string): number {
  let value = 0;
  for (const char of label.toUpperCase()) {
    const code = char.charCodeAt(0);
    if (code < 65 || code > 90) return -1;
    value = value * 26 + (code - 64);
  }
  return value - 1;
}

export function colLabel(index: number): string {
  let remaining = Math.trunc(index);
  if (!Number.isFinite(remaining) || remaining < 0) return "";
  let label = "";
  while (remaining >= 0) {
    label = String.fromCharCode(65 + (remaining % 26)) + label;
    remaining = Math.floor(remaining / 26) - 1;
  }
  return label;
}

/** 统一大写、隐藏列号 → 用于 cells 的 key。 */
export function cellKey(row: number, col: number): string {
  return `${colLabel(col)}${row + 1}`;
}

export interface CellRef {
  row: number;
  col: number;
  rowAbsolute: boolean;
  colAbsolute: boolean;
}

/** 解析单个 A1 / $A$1 引用；非法返回 undefined。 */
export function parseCellRef(text: string): CellRef | undefined {
  if (typeof text !== "string") return undefined;
  const match = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/.exec(text.trim());
  if (!match) return undefined;
  const col = colIndex(match[2]);
  const row = Number(match[4]) - 1;
  if (col < 0 || row < 0) return undefined;
  return { row, col, colAbsolute: match[1] === "$", rowAbsolute: match[3] === "$" };
}

/** 区域转 A1 文本；includeSheet 时带上工作表名。 */
export function formatRange(range: CellRange, includeSheet = false): string {
  const start = cellKey(range.startRow, range.startCol);
  const end = cellKey(range.endRow, range.endCol);
  const body = start === end ? start : `${start}:${end}`;
  return includeSheet && range.sheet ? `${range.sheet}!${body}` : body;
}

/** 区域包含的单元格数量。 */
export function rangeArea(range: CellRange): number {
  return (range.endRow - range.startRow + 1) * (range.endCol - range.startCol + 1);
}

export function rangeContains(range: CellRange, row: number, col: number): boolean {
  return row >= range.startRow && row <= range.endRow && col >= range.startCol && col <= range.endCol;
}

export function rangesOverlap(a: CellRange, b: CellRange): boolean {
  return !(a.endRow < b.startRow || b.endRow < a.startRow || a.endCol < b.startCol || b.endCol < a.startCol);
}

function normalizeRangeOrder(range: CellRange): CellRange {
  const startRow = Math.min(range.startRow, range.endRow);
  const endRow = Math.max(range.startRow, range.endRow);
  const startCol = Math.min(range.startCol, range.endCol);
  const endCol = Math.max(range.startCol, range.endCol);
  return { ...range, startRow, endRow, startCol, endCol };
}

export interface RangeParseOptions {
  /** 当前工作表行数：整列引用 A:A 会被截断到这里。 */
  rowCount?: number;
  colCount?: number;
  /** 已知工作表名；提供时会做大小写不敏感校验并归一化。 */
  sheetNames?: readonly string[];
  /** 未写 Sheet! 前缀时使用的默认工作表名（只用于回填，不参与校验）。 */
  defaultSheet?: string;
  maxRows?: number;
  maxCols?: number;
  /** 是否允许整列 / 整行引用，默认允许。 */
  allowWholeColumn?: boolean;
  allowWholeRow?: boolean;
}

const RANGE_EXAMPLE = "A1、A1:D20、$A$1、A:A、1:5、Sheet1!A1:B2";

/** 解析区域引用（大小写不敏感、支持绝对引用、整行整列与跨表前缀）。 */
export function parseSheetRange(input: unknown, options: RangeParseOptions = {}): RangeParseResult {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, error: `区域不能为空（示例：${RANGE_EXAMPLE}）` };
  }
  const text = input.trim();
  const maxRows = options.maxRows ?? MAX_ROW_COUNT;
  const maxCols = options.maxCols ?? MAX_COL_COUNT;

  let rest = text;
  let sheet: string | undefined;
  const bang = text.lastIndexOf("!");
  if (bang >= 0) {
    let sheetPart = text.slice(0, bang).trim();
    if (sheetPart.startsWith("'") && sheetPart.endsWith("'") && sheetPart.length >= 2) {
      sheetPart = sheetPart.slice(1, -1).replace(/''/g, "'");
    }
    if (!sheetPart) return { ok: false, error: `区域格式无效：${text}（缺少工作表名）` };
    const names = options.sheetNames;
    if (names && names.length) {
      const matched = names.find((name) => name.toLowerCase() === sheetPart.toLowerCase());
      if (!matched) return { ok: false, error: `工作表不存在：${sheetPart}` };
      sheet = matched;
    } else {
      sheet = sheetPart;
    }
    rest = text.slice(bang + 1).trim();
    if (!rest) return { ok: false, error: `区域格式无效：${text}（示例：${RANGE_EXAMPLE}）` };
  } else if (options.defaultSheet) {
    sheet = options.defaultSheet;
  }

  const rowCount = Math.min(options.rowCount ?? DEFAULT_ROW_COUNT, maxRows);
  const colCount = Math.min(options.colCount ?? DEFAULT_COL_COUNT, maxCols);

  const wholeColumn = /^(\$?[A-Za-z]{1,3}):(\$?[A-Za-z]{1,3})$/.exec(rest);
  if (wholeColumn) {
    if (options.allowWholeColumn === false) {
      return { ok: false, error: `区域格式无效：${text}（此处不支持整列引用）` };
    }
    const startCol = colIndex(wholeColumn[1].replace("$", ""));
    const endCol = colIndex(wholeColumn[2].replace("$", ""));
    if (startCol < 0 || endCol < 0) return { ok: false, error: `区域格式无效：${text}` };
    if (startCol >= maxCols || endCol >= maxCols) {
      return { ok: false, error: `区域超出最大列数 ${maxCols}` };
    }
    return {
      ok: true,
      range: normalizeRangeOrder({
        ...(sheet ? { sheet } : {}),
        startRow: 0,
        endRow: Math.max(0, Math.min(rowCount, maxRows) - 1),
        startCol,
        endCol,
      }),
    };
  }

  const wholeRow = /^(\$?\d{1,7}):(\$?\d{1,7})$/.exec(rest);
  if (wholeRow) {
    if (options.allowWholeRow === false) {
      return { ok: false, error: `区域格式无效：${text}（此处不支持整行引用）` };
    }
    const startRow = Number(wholeRow[1].replace("$", "")) - 1;
    const endRow = Number(wholeRow[2].replace("$", "")) - 1;
    if (startRow < 0 || endRow < 0) return { ok: false, error: `区域格式无效：${text}` };
    if (startRow >= maxRows || endRow >= maxRows) {
      return { ok: false, error: `区域超出最大行数 ${maxRows}` };
    }
    return {
      ok: true,
      range: normalizeRangeOrder({
        ...(sheet ? { sheet } : {}),
        startRow,
        endRow,
        startCol: 0,
        endCol: Math.max(0, Math.min(colCount, maxCols) - 1),
      }),
    };
  }

  const single = parseCellRef(rest);
  if (single) {
    if (single.row >= maxRows) return { ok: false, error: `区域超出最大行数 ${maxRows}` };
    if (single.col >= maxCols) return { ok: false, error: `区域超出最大列数 ${maxCols}` };
    return {
      ok: true,
      range: normalizeRangeOrder({
        ...(sheet ? { sheet } : {}),
        startRow: single.row,
        endRow: single.row,
        startCol: single.col,
        endCol: single.col,
      }),
    };
  }

  const area = /^([^:]+):([^:]+)$/.exec(rest);
  if (area) {
    const start = parseCellRef(area[1].trim());
    const end = parseCellRef(area[2].trim());
    if (start && end) {
      if (start.row >= maxRows || end.row >= maxRows) {
        return { ok: false, error: `区域超出最大行数 ${maxRows}` };
      }
      if (start.col >= maxCols || end.col >= maxCols) {
        return { ok: false, error: `区域超出最大列数 ${maxCols}` };
      }
      return {
        ok: true,
        range: normalizeRangeOrder({
          ...(sheet ? { sheet } : {}),
          startRow: start.row,
          endRow: end.row,
          startCol: start.col,
          endCol: end.col,
        }),
      };
    }
  }

  return { ok: false, error: `区域格式无效：${text}（示例：${RANGE_EXAMPLE}）` };
}

// --------------------------------------------------------------- validation

export function isChartType(value: unknown): value is ChartType {
  return typeof value === "string" && (CHART_TYPES as readonly string[]).includes(value);
}

/** Batch 7/14：趋势线类型白名单（none 表示无趋势线）。 */
const CHART_TRENDLINE_TYPES: readonly ChartTrendlineType[] = [
  "linear",
  "movingAverage",
  "polynomial",
  "exponential",
  "logarithmic",
  "none",
];
export const MIN_TRENDLINE_PERIOD = 2;
export const MAX_TRENDLINE_PERIOD = 20;
export const DEFAULT_TRENDLINE_PERIOD = 3;
/** Batch 14：多项式趋势线的阶数范围（2–3 阶，缺省 2 阶）。 */
export const MIN_TRENDLINE_ORDER = 2;
export const MAX_TRENDLINE_ORDER = 3;
export const DEFAULT_TRENDLINE_ORDER = 2;

export function isChartTrendlineType(value: unknown): value is ChartTrendlineType {
  return typeof value === "string" && (CHART_TRENDLINE_TYPES as readonly string[]).includes(value);
}

/**
 * Batch 7/14：归一化趋势线配置。
 * - `none` / 非法 / 缺失都返回 undefined（= 无趋势线，用于清除）；
 * - linear 忽略 period/order；movingAverage 的 period 收敛到 2–20（缺省 3）；
 * - polynomial 的 order 收敛到 2–3（缺省 2）；exponential / logarithmic 不带参数
 *   （非正 y / 非正 x 的点由前端拟合函数忽略，退化时回退线性）；
 * - color 走与单元格样式相同的颜色白名单。
 */
export function normalizeChartTrendline(raw: unknown): ChartTrendline | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const type = record.type;
  if (!isChartTrendlineType(type) || type === "none") return undefined;
  const color = cleanColor(record.color);
  if (type === "linear") {
    return { type, ...(color ? { color } : {}) };
  }
  if (type === "movingAverage") {
    return {
      type,
      period: clampInt(record.period, DEFAULT_TRENDLINE_PERIOD, MIN_TRENDLINE_PERIOD, MAX_TRENDLINE_PERIOD),
      ...(color ? { color } : {}),
    };
  }
  if (type === "polynomial") {
    return {
      type,
      order: clampInt(record.order, DEFAULT_TRENDLINE_ORDER, MIN_TRENDLINE_ORDER, MAX_TRENDLINE_ORDER),
      ...(color ? { color } : {}),
    };
  }
  return { type, ...(color ? { color } : {}) };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function cleanColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > 40) return undefined;
  return COLOR_PATTERN.test(text) ? text : undefined;
}

function cleanFontFamily(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f]/g, "").trim();
  if (!text) return undefined;
  return text.slice(0, 80);
}

export const MAX_NUMBER_FORMAT = 120;

/**
 * 校验并裁剪任意来源的数字格式；空串表示清除。
 * 支持预设名（general/number/percent/currency/date/text/integer/…）、
 * 常用格式串（#,##0.00、0.00%、¥#,##0、yyyy-mm-dd、m/d/yyyy、0.0"万" 等）
 * 以及 Excel 原生格式串（[Red]、[$¥-804]、多段「正;负;零」）。最多 120 字。
 */
export function cleanNumberFormat(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return undefined;
  // 引号必须成对（"万" / "¥"），否则格式化器无法解析。
  if ((text.match(/"/g) ?? []).length % 2 !== 0) return undefined;
  return text.slice(0, MAX_NUMBER_FORMAT);
}

/** 解析 CellStyle；非法字段被丢弃，无有效字段时返回 undefined。 */
export function normalizeStyle(raw: unknown): CellStyle | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  const style: CellStyle = {};
  for (const key of STYLE_BOOL_KEYS) {
    if (typeof input[key] === "boolean") style[key] = input[key] as boolean;
  }
  for (const key of STYLE_COLOR_KEYS) {
    const color = cleanColor(input[key]);
    if (color) style[key] = color;
  }
  const fontFamily = cleanFontFamily(input.fontFamily);
  if (fontFamily) style.fontFamily = fontFamily;
  if (input.fontSize !== undefined) {
    const size = Number(input.fontSize);
    if (Number.isFinite(size)) style.fontSize = Math.min(96, Math.max(6, Math.round(size * 2) / 2));
  }
  if (typeof input.align === "string" && (STYLE_ALIGN as readonly string[]).includes(input.align)) {
    style.align = input.align as CellAlign;
  }
  if (typeof input.valign === "string" && (STYLE_VALIGN as readonly string[]).includes(input.valign)) {
    style.valign = input.valign as CellVAlign;
  }
  const numberFormat = cleanNumberFormat(input.numberFormat);
  if (numberFormat) style.numberFormat = numberFormat;
  return Object.keys(style).length ? style : undefined;
}

/** 原始输入归一化：数字必须是有限值，字符串去 NUL 并截断。 */
export function normalizeInput(raw: unknown): CellInput | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return String(raw).slice(0, MAX_CELL_TEXT);
  return raw.replace(/\u0000/g, "").slice(0, MAX_CELL_TEXT);
}

/**
 * 备注归一化：去掉 NUL/非法控制字符、去首尾空白、截断到 2000 字；空备注返回
 * undefined（调用方据此删除 note 字段，等价于清除备注）。保留 \t \n \r，
 * 其余 C0 控制字符会让 XLSX 批注 XML 非法，因此一并清理。
 */
export function normalizeNote(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (!text) return undefined;
  return text.slice(0, MAX_CELL_NOTE);
}

/** 清理工作表名：去控制字符、Excel 非法字符，截断并去掉首尾空白。 */
export function cleanSheetName(raw: unknown, fallback = "工作表"): string {
  if (typeof raw !== "string") return fallback;
  const text = raw
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(SHEET_NAME_BAD, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SHEET_NAME);
  return text || fallback;
}

export function uniqueSheetName(workbook: Pick<WorkbookContent, "sheets">, base: string): string {
  const desired = cleanSheetName(base);
  const taken = new Set(workbook.sheets.map((sheet) => sheet.name.toLowerCase()));
  if (!taken.has(desired.toLowerCase())) return desired;
  for (let index = 2; index < 999; index += 1) {
    const suffix = ` (${index})`;
    const candidate = `${desired.slice(0, Math.max(1, MAX_SHEET_NAME - suffix.length))}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `工作表${workbook.sheets.length + 1}`;
}

export function findSheet(workbook: WorkbookContent, ref: string | undefined): SheetTab | undefined {
  if (!ref) return undefined;
  const byId = workbook.sheets.find((sheet) => sheet.id === ref);
  if (byId) return byId;
  const lowered = ref.toLowerCase();
  return workbook.sheets.find((sheet) => sheet.name.toLowerCase() === lowered);
}

// ----------------------------------------------------------------- workbook

export function createSheetTab(name: string): SheetTab {
  return {
    id: uid("sht"),
    name: cleanSheetName(name),
    rowCount: DEFAULT_ROW_COUNT,
    colCount: DEFAULT_COL_COUNT,
    cells: {},
    merges: [],
    charts: [],
  };
}

export function createWorkbook(sheetNames: readonly string[] = ["工作表1"]): WorkbookContent {
  const used = new Set<string>();
  const sheets: SheetTab[] = [];
  for (const [index, rawName] of (sheetNames.length ? sheetNames : ["工作表1"]).entries()) {
    const tab = createSheetTab(rawName || `工作表${index + 1}`);
    while (used.has(tab.name.toLowerCase())) tab.name = uniqueSheetName({ sheets }, tab.name);
    used.add(tab.name.toLowerCase());
    sheets.push(tab);
  }
  return { schema: SHEET_SCHEMA_VERSION, sheets };
}

function normalizeCells(raw: unknown, sheet: SheetTab): { cells: Record<string, Cell>; maxRow: number; maxCol: number } {
  const cells: Record<string, Cell> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { cells, maxRow: -1, maxCol: -1 };
  let maxRow = -1;
  let maxCol = -1;
  let kept = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    // O(1) guard: Object.keys(cells).length is O(n) per cell and made large
    // workbooks quadratic (10k rows took minutes to normalize).
    if (kept >= 200_000) break;
    const ref = parseCellRef(key);
    if (!ref) continue;
    if (ref.row >= MAX_ROW_COUNT || ref.col >= MAX_COL_COUNT) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const input = normalizeInput(record.input);
    const style = normalizeStyle(record.style);
    const note = normalizeNote(record.note);
    const cell: Cell = {};
    if (input !== undefined && input !== null && input !== "") cell.input = input;
    if (style) cell.style = style;
    if (note) cell.note = note;
    if (cell.input === undefined && !cell.style && !cell.note) continue;
    cells[cellKey(ref.row, ref.col)] = cell;
    kept += 1;
    maxRow = Math.max(maxRow, ref.row);
    maxCol = Math.max(maxCol, ref.col);
  }
  return { cells, maxRow, maxCol };
}

function normalizeMerges(raw: unknown, sheet: SheetTab): string[] {
  if (!Array.isArray(raw)) return [];
  const merges: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_MERGE_AREAS)) {
    const parsed = parseSheetRange(item, {
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      allowWholeColumn: false,
      allowWholeRow: false,
    });
    if (!parsed.ok) continue;
    const range = parsed.range;
    if (range.endRow - range.startRow + 1 < 2 && range.endCol - range.startCol + 1 < 2) continue;
    const text = formatRange(range);
    if (seen.has(text)) continue;
    seen.add(text);
    merges.push(text);
    sheet.rowCount = Math.max(sheet.rowCount, range.endRow + 1);
    sheet.colCount = Math.max(sheet.colCount, range.endCol + 1);
  }
  return merges;
}

function normalizeChartColors(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const colors: string[] = [];
  for (const item of raw.slice(0, 10)) {
    const color = cleanColor(item);
    if (!color) continue;
    if (colors.includes(color)) continue;
    colors.push(color);
  }
  return colors.length ? colors : undefined;
}

/** Batch 9：热力图色阶（2 或 3 个合法颜色；缺省由渲染端使用红-黄-绿）。 */
function normalizeChartColorScale(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const colors: string[] = [];
  for (const item of raw.slice(0, 3)) {
    const color = cleanColor(item);
    if (!color) return undefined;
    colors.push(color);
  }
  return colors.length === 2 || colors.length === 3 ? colors : undefined;
}

function normalizeCharts(raw: unknown): ChartDef[] {
  if (!Array.isArray(raw)) return [];
  const charts: ChartDef[] = [];
  for (const item of raw.slice(0, MAX_CHARTS_PER_SHEET)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (!isChartType(record.type)) continue;
    const range = typeof record.range === "string" ? record.range.trim().slice(0, 200) : "";
    if (!range) continue;
    const colors = normalizeChartColors(record.colors);
    const colorScale = normalizeChartColorScale(record.colorScale);
    const xAxisTitle = cleanShortText(record.xAxisTitle, 60);
    const yAxisTitle = cleanShortText(record.yAxisTitle, 60);
    const trendline = normalizeChartTrendline(record.trendline);
    charts.push({
      id: typeof record.id === "string" && record.id.trim() ? record.id.trim().slice(0, 80) : uid("chart"),
      type: record.type,
      range,
      ...(typeof record.title === "string" && record.title.trim() ? { title: record.title.trim().slice(0, 120) } : {}),
      x: clampInt(record.x, 0, 0, 20_000),
      y: clampInt(record.y, 0, 0, 100_000),
      w: clampInt(record.w, 480, 120, 4_000),
      h: clampInt(record.h, 280, 100, 2_000),
      ...(record.legend === false ? { legend: false } : {}),
      ...(record.dataLabels === true ? { dataLabels: true } : {}),
      ...(colors ? { colors } : {}),
      ...(colorScale ? { colorScale } : {}),
      ...(xAxisTitle ? { xAxisTitle } : {}),
      ...(yAxisTitle ? { yAxisTitle } : {}),
      ...(record.stacked === true ? { stacked: true } : {}),
      ...(record.showDataTable === true ? { showDataTable: true } : {}),
      ...(trendline ? { trendline } : {}),
    });
  }
  return charts;
}

function normalizeDimensionMap(raw: unknown, count: number, maxValue: number, minValue: number): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const numericKey = /^\d+$/.test(key) ? Number(key) : colIndex(key.replace(/\$/g, ""));
    if (!Number.isFinite(numericKey) || numericKey < 0 || numericKey >= count) continue;
    const size = Number(value);
    if (!Number.isFinite(size)) continue;
    result[String(numericKey)] = Math.min(maxValue, Math.max(minValue, Math.round(size)));
    if (Object.keys(result).length >= MAX_COL_COUNT) break;
  }
  return Object.keys(result).length ? result : undefined;
}

function normalizeSheet(raw: unknown, fallbackName: string, usedNames: Set<string>): SheetTab {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const base = cleanSheetName(record.name, fallbackName);
  let name = base;
  for (let index = 2; usedNames.has(name.toLowerCase()) && index < 999; index += 1) {
    const suffix = ` (${index})`;
    name = `${base.slice(0, Math.max(1, MAX_SHEET_NAME - suffix.length))}${suffix}`;
  }
  usedNames.add(name.toLowerCase());
  const sheet: SheetTab = {
    id: typeof record.id === "string" && record.id.trim() ? record.id.trim().slice(0, 80) : uid("sht"),
    name,
    rowCount: clampInt(record.rowCount, DEFAULT_ROW_COUNT, MIN_ROW_COUNT, MAX_ROW_COUNT),
    colCount: clampInt(record.colCount, DEFAULT_COL_COUNT, MIN_COL_COUNT, MAX_COL_COUNT),
    cells: {},
    merges: [],
    charts: [],
  };
  const { cells, maxRow, maxCol } = normalizeCells(record.cells, sheet);
  sheet.cells = cells;
  if (maxRow + 1 > sheet.rowCount) sheet.rowCount = Math.min(MAX_ROW_COUNT, maxRow + 1);
  if (maxCol + 1 > sheet.colCount) sheet.colCount = Math.min(MAX_COL_COUNT, maxCol + 1);
  sheet.merges = normalizeMerges(record.merges, sheet);
  if (maxRow + 1 > sheet.rowCount) sheet.rowCount = Math.min(MAX_ROW_COUNT, maxRow + 1);
  if (maxCol + 1 > sheet.colCount) sheet.colCount = Math.min(MAX_COL_COUNT, maxCol + 1);
  sheet.charts = normalizeCharts(record.charts);
  const conditionalFormats = normalizeConditionalFormats(record.conditionalFormats, sheet);
  if (conditionalFormats.length) sheet.conditionalFormats = conditionalFormats;
  const validations = normalizeDataValidations(record.validations, sheet);
  if (validations.length) sheet.validations = validations;
  const filter = normalizeSheetFilter(record.filter, sheet);
  if (filter) sheet.filter = filter;
  const autoFilter = normalizeAutoFilterRange(record.autoFilter, sheet);
  if (autoFilter) sheet.autoFilter = autoFilter;
  const filterViews = normalizeFilterViews(record.filterViews, sheet);
  if (filterViews.length) sheet.filterViews = filterViews;
  const activeFilterViewId = cleanShortText(record.activeFilterViewId, 80);
  if (activeFilterViewId && filterViews.some((view) => view.id === activeFilterViewId)) {
    sheet.activeFilterViewId = activeFilterViewId;
  }
  const sparklines = normalizeSparklines(record.sparklines, sheet);
  if (sparklines.length) sheet.sparklines = sparklines;
  const tableRanges = normalizeTableRanges(record.tableRanges, sheet);
  if (tableRanges.length) sheet.tableRanges = tableRanges;
  const hiddenRows = normalizeHiddenIndices(record.hiddenRows, sheet.rowCount);
  if (hiddenRows) sheet.hiddenRows = hiddenRows;
  const hiddenCols = normalizeHiddenIndices(record.hiddenCols, sheet.colCount);
  if (hiddenCols) sheet.hiddenCols = hiddenCols;
  const groups = normalizeGroups(record.groups, sheet);
  if (groups.length) sheet.groups = groups;
  const cellImages = normalizeCellImages(record.cellImages, sheet);
  if (cellImages.length) sheet.cellImages = cellImages;
  const floatingImages = normalizeFloatingImages(record.floatingImages);
  if (floatingImages.length) sheet.floatingImages = floatingImages;
  const protection = normalizeProtection(record.protection, sheet);
  if (protection) sheet.protection = protection;
  if (record.hidden === true) sheet.hidden = true;
  const tabColor = sanitizeTabColor(record.tabColor);
  if (tabColor) sheet.tabColor = tabColor;
  // Batch 16：打印设置（旧工作簿没有该字段时保持 undefined，读写完全向后兼容）。
  const printSetup = normalizePrintSetup(record.printSetup, sheet);
  if (printSetup) sheet.printSetup = printSetup;
  const frozenRows = clampInt(record.frozenRows, 0, 0, Math.min(MAX_FROZEN, sheet.rowCount));
  const frozenCols = clampInt(record.frozenCols, 0, 0, Math.min(MAX_FROZEN, sheet.colCount));
  if (frozenRows) sheet.frozenRows = frozenRows;
  if (frozenCols) sheet.frozenCols = frozenCols;
  const colWidths = normalizeDimensionMap(record.colWidths, sheet.colCount, 800, 16);
  const rowHeights = normalizeDimensionMap(record.rowHeights, sheet.rowCount, 400, 12);
  if (colWidths) sheet.colWidths = colWidths;
  if (rowHeights) sheet.rowHeights = rowHeights;
  return sheet;
}

/** 容错归一化任意 JSON 为合法工作簿；永远至少返回一个工作表。 */
export function normalizeWorkbook(raw: unknown): WorkbookContent {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawSheets = Array.isArray(record.sheets) ? record.sheets.slice(0, 100) : [];
  const usedNames = new Set<string>();
  const sheets: SheetTab[] = [];
  for (const [index, rawSheet] of rawSheets.entries()) {
    sheets.push(normalizeSheet(rawSheet, `工作表${index + 1}`, usedNames));
  }
  if (!sheets.length) sheets.push(normalizeSheet({ name: "工作表1" }, "工作表1", usedNames));
  const definedNames: Record<string, string> = {};
  if (record.definedNames && typeof record.definedNames === "object" && !Array.isArray(record.definedNames)) {
    for (const [key, value] of Object.entries(record.definedNames as Record<string, unknown>).slice(0, MAX_DEFINED_NAMES)) {
      const name = key.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60);
      if (!name || parseCellRef(name)) continue;
      if (typeof value !== "string" || !value.trim()) continue;
      definedNames[name] = value.trim().slice(0, 200);
    }
  }
  const workbook: WorkbookContent = {
    schema: SHEET_SCHEMA_VERSION,
    sheets,
    ...(Object.keys(definedNames).length ? { definedNames } : {}),
  };
  // 透视表允许引用其它工作表，因此必须等所有工作表都归一化完成后再统一处理
  // （解析 sheetId/名称、按数据源工作表裁剪区域、必要时更新表头边界）。
  for (const [index, sheet] of sheets.entries()) {
    const rawSheet = rawSheets[index];
    const rawPivots =
      rawSheet && typeof rawSheet === "object" && !Array.isArray(rawSheet)
        ? (rawSheet as Record<string, unknown>).pivotTables
        : undefined;
    if (!Array.isArray(rawPivots) && !sheet.pivotTables?.length) continue;
    const pivotTables = normalizePivotTables(rawPivots ?? sheet.pivotTables, sheet, workbook);
    if (pivotTables.length) sheet.pivotTables = pivotTables;
    else delete sheet.pivotTables;
  }
  return workbook;
}

/** 工作表的实际使用边界（0-based，含 end）。空表返回起点 0。 */
export function usedBounds(sheet: SheetTab): { maxRow: number; maxCol: number } {
  let maxRow = 0;
  let maxCol = 0;
  for (const key of Object.keys(sheet.cells)) {
    const ref = parseCellRef(key);
    if (!ref) continue;
    if (ref.row > maxRow) maxRow = ref.row;
    if (ref.col > maxCol) maxCol = ref.col;
  }
  for (const merge of sheet.merges ?? []) {
    const parsed = parseSheetRange(merge, { allowWholeRow: false, allowWholeColumn: false });
    if (!parsed.ok) continue;
    if (parsed.range.endRow > maxRow) maxRow = parsed.range.endRow;
    if (parsed.range.endCol > maxCol) maxCol = parsed.range.endCol;
  }
  return { maxRow, maxCol };
}

/** 所有文本与公式的可搜索摘要（写入 office_sheets.text_content）。 */
export function workbookTextContent(workbook: WorkbookContent, max = 60_000): string {
  const parts: string[] = [];
  let length = 0;
  for (const sheet of workbook.sheets) {
    if (length >= max) break;
    parts.push(sheet.name);
    length += sheet.name.length + 1;
    for (const cell of Object.values(sheet.cells)) {
      if (length >= max) break;
      const input = cell.input;
      if (typeof input === "string" && input) {
        parts.push(input);
        length += input.length + 1;
      } else if (typeof input === "number" || typeof input === "boolean") {
        const text = String(input);
        parts.push(text);
        length += text.length + 1;
      }
      // 备注也进入搜索摘要：用户常把关键说明写在批注里。
      if (cell.note) {
        const note = cell.note.slice(0, 200);
        parts.push(note);
        length += note.length + 1;
      }
    }
  }
  return parts.join(" ").slice(0, max);
}

// -------------------------------------------------------- style operations

const STYLE_KEYS: readonly StyleKey[] = [
  "bold",
  "italic",
  "underline",
  "strike",
  "color",
  "bg",
  "fontFamily",
  "fontSize",
  "align",
  "valign",
  "wrap",
  "numberFormat",
  "borderTop",
  "borderRight",
  "borderBottom",
  "borderLeft",
];

/** 解析 CellStylePatch：只保留已知 key，null 表示删除该字段。 */
export function normalizeStylePatch(raw: unknown): CellStylePatch | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  const patch: CellStylePatch = {};
  for (const key of STYLE_KEYS) {
    if (!(key in input)) continue;
    const value = input[key];
    if (value === null || value === undefined) {
      (patch as Record<string, unknown>)[key] = null;
      continue;
    }
    // 复用 normalizeStyle 的单字段规则：把一个字段塞进临时对象里校验。
    const single = normalizeStyle({ [key]: value });
    if (single && key in single) {
      (patch as Record<string, unknown>)[key] = (single as Record<string, unknown>)[key];
    }
  }
  return Object.keys(patch).length ? patch : undefined;
}

/** 把 patch 合并到已有样式；clear=true 时表示删除所列字段。 */
export function applyStylePatch(
  base: CellStyle | undefined,
  patch: CellStylePatch,
  clear = false,
): CellStyle | undefined {
  const next: Record<string, unknown> = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || clear) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  const normalized = normalizeStyle(next);
  return normalized && Object.keys(normalized).length ? normalized : undefined;
}

/** 两个样式是否等价（用于跳过无变化的写库）。 */
export function styleEquals(a: CellStyle | undefined, b: CellStyle | undefined): boolean {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}

// ------------------------------------------- conditional formats / validation

const COMPARISON_OPERATORS: readonly ComparisonOperator[] = [
  "greaterThan",
  "lessThan",
  "equal",
  "between",
  "notBetween",
];
const CONDITIONAL_RULE_TYPES: readonly ConditionalRuleType[] = [
  "cellIs",
  "textContains",
  "duplicate",
  "dataBar",
  "colorScale",
  "iconSet",
  "rank",
  "custom",
];
const ICON_SET_IDS: readonly CFIconSetId[] = [
  "arrows3",
  "traffic3",
  "arrows4",
  "arrows5",
  "ratings5",
  "flags3",
  "traffic4",
];
const ICON_SET_COUNTS: Record<CFIconSetId, number> = {
  arrows3: 3,
  traffic3: 3,
  arrows4: 4,
  arrows5: 5,
  ratings5: 5,
  flags3: 3,
  traffic4: 4,
};
/** 默认颜色：数据条（正/负）、色阶（2/3 色）、图标集不依赖颜色。 */
export const CF_DEFAULT_POSITIVE_COLOR = "#638ec6";
export const CF_DEFAULT_NEGATIVE_COLOR = "#e06666";
export const CF_DEFAULT_SCALE_2 = ["#f8696b", "#63be7b"];
export const CF_DEFAULT_SCALE_3 = ["#f8696b", "#ffeb84", "#63be7b"];
const VALIDATION_TYPES: readonly ValidationType[] = ["list", "number", "textLength"];
const CONDITIONAL_STYLE_KEYS: readonly StyleKey[] = [
  "bold",
  "italic",
  "underline",
  "strike",
  "color",
  "bg",
  "borderTop",
  "borderRight",
  "borderBottom",
  "borderLeft",
];

export function isComparisonOperator(value: unknown): value is ComparisonOperator {
  return typeof value === "string" && (COMPARISON_OPERATORS as readonly string[]).includes(value);
}

// Normalize only conditional formatting. Data validation has a separate
// input contract and must not acquire new operators implicitly.
function conditionalOperator(value: unknown): ConditionalOperator | undefined {
  if (isComparisonOperator(value)) return value;
  switch (value) {
    case "!=": case "<>": case "≠": case "notEqual": return "notEqual";
    case "<=": case "≤": case "lessThanOrEqual": return "lessThanOrEqual";
    case ">=": case "≥": case "greaterThanOrEqual": return "greaterThanOrEqual";
    default: return undefined;
  }
}

export function isConditionalRuleType(value: unknown): value is ConditionalRuleType {
  return typeof value === "string" && (CONDITIONAL_RULE_TYPES as readonly string[]).includes(value);
}

export function isIconSetId(value: unknown): value is CFIconSetId {
  return typeof value === "string" && (ICON_SET_IDS as readonly string[]).includes(value);
}

/** 图标集对应的图标个数（3 箭头/交通灯 3 个，4 箭头 4 个…Batch 9 的 5 图标集为 5 个）。 */
export function iconSetCount(id: CFIconSetId): number {
  return ICON_SET_COUNTS[id];
}

/** 图标集缺省阈值（百分比口径）：N 个图标 → 100/N、2·100/N、…（四舍五入取整）。 */
export function defaultIconSetThresholds(id: CFIconSetId): number[] {
  const count = ICON_SET_COUNTS[id];
  const thresholds: number[] = [];
  for (let index = 1; index < count; index += 1) {
    thresholds.push(Math.round((100 * index) / count));
  }
  return thresholds;
}

export function isValidationType(value: unknown): value is ValidationType {
  return typeof value === "string" && (VALIDATION_TYPES as readonly string[]).includes(value);
}

function cleanShortText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

/** 条件格式样式白名单：只保留视觉属性，去掉数字格式/对齐等会影响内容语义的字段。 */
export function normalizeConditionalStyle(raw: unknown): CellStyle | undefined {
  const style = normalizeStyle(raw);
  if (!style) return undefined;
  const allowed: Record<string, unknown> = {};
  for (const key of CONDITIONAL_STYLE_KEYS) {
    if (style[key] === undefined) continue;
    allowed[key] = style[key];
  }
  return Object.keys(allowed).length ? (allowed as CellStyle) : undefined;
}

function normalizeRuleValue(raw: unknown): number | string | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === "string") {
    const text = cleanShortText(raw, 100);
    return text || undefined;
  }
  return undefined;
}

/** 阈值归一化：number / "50%" / "auto" / {type,value} 都接受；非法返回 undefined。 */
export function normalizeCFThreshold(raw: unknown, allowAuto = true): CFThreshold | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return undefined;
    return { type: "number", value: Math.round(raw * 10_000) / 10_000 };
  }
  if (typeof raw === "string") {
    const text = raw.trim().toLowerCase();
    if (!text) return undefined;
    if (allowAuto && (text === "auto" || text === "min" || text === "max")) return { type: text };
    if (text.endsWith("%")) {
      const percent = Number(text.slice(0, -1));
      if (!Number.isFinite(percent)) return undefined;
      return { type: "percent", value: Math.min(100, Math.max(0, Math.round(percent * 100) / 100)) };
    }
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) return undefined;
    return { type: "number", value: Math.round(numeric * 10_000) / 10_000 };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const type = record.type;
  if (type === "auto" || type === "min" || type === "max") {
    return allowAuto ? { type } : undefined;
  }
  if (type === "percent" || type === "percentile") {
    const value = Number(record.value);
    if (!Number.isFinite(value)) return undefined;
    return { type, value: Math.min(100, Math.max(0, Math.round(value * 100) / 100)) };
  }
  if (type === "number") {
    const value = Number(record.value);
    if (!Number.isFinite(value)) return undefined;
    return { type: "number", value: Math.round(value * 10_000) / 10_000 };
  }
  return undefined;
}

function colorList(raw: unknown, allowedLengths: readonly number[]): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const colors: string[] = [];
  for (const item of raw.slice(0, 3)) {
    const color = cleanColor(item);
    if (!color) return undefined;
    colors.push(color);
  }
  if (colors.length && !allowedLengths.includes(colors.length)) return undefined;
  return colors;
}

function normalizeCustomFormula(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MAX_CONDITIONAL_FORMULA);
  if (!text) return undefined;
  return text.startsWith("=") ? text : `=${text}`;
}

/** 单条条件格式规则归一化；非法规则返回 undefined（被静默丢弃，不阻塞整本保存）。 */
export function normalizeConditionalRule(raw: unknown): ConditionalFormatRule | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const type = record.type;
  if (!isConditionalRuleType(type)) return undefined;
  const style = normalizeConditionalStyle(record.style);

  if (type === "cellIs") {
    if (!style) return undefined;
    const operator = conditionalOperator(record.operator);
    if (!operator) return undefined;
    const value1 = normalizeRuleValue(record.value1);
    if (value1 === undefined) return undefined;
    const needsSecond = operator === "between" || operator === "notBetween";
    const value2 = needsSecond ? normalizeRuleValue(record.value2) : undefined;
    if (needsSecond && value2 === undefined) return undefined;
    return {
      type,
      operator,
      value1,
      ...(value2 !== undefined ? { value2 } : {}),
      style,
    };
  }
  if (type === "textContains") {
    if (!style) return undefined;
    const text = cleanShortText(record.text, 200);
    if (!text) return undefined;
    return { type, text, style };
  }
  if (type === "duplicate") {
    if (!style) return undefined;
    return { type: "duplicate", style };
  }

  if (type === "dataBar") {
    const positiveColor = cleanColor(record.positiveColor) ?? cleanColor(record.color) ?? CF_DEFAULT_POSITIVE_COLOR;
    const negativeColor = cleanColor(record.negativeColor) ?? CF_DEFAULT_NEGATIVE_COLOR;
    const min = normalizeCFThreshold(record.min);
    const max = normalizeCFThreshold(record.max);
    // 显式数值阈值必须「min < max」；auto/min/max 交给渲染端按区域实际值推导。
    if (min?.type === "number" && max?.type === "number" && min.value! >= max.value!) return undefined;
    // Batch 9：方向 / 样式 / 边框。注意 `style` 已用于命中单元格的 CellStyle 叠加，
    // 因此数据条样式优先读 `barStyle`；同时兼容把 `style` 直接写成字符串 "gradient"/"solid"。
    const barStyle: CFDataBarStyle | undefined =
      record.barStyle === "gradient" || record.barStyle === "solid"
        ? record.barStyle
        : record.style === "gradient" || record.style === "solid"
          ? record.style
          : undefined;
    const direction: CFDataBarDirection | undefined =
      record.direction === "ltr" || record.direction === "rtl" ? record.direction : undefined;
    return {
      type,
      ...(min ? { min } : {}),
      ...(max ? { max } : {}),
      positiveColor,
      negativeColor,
      ...(direction ? { direction } : {}),
      ...(barStyle ? { barStyle } : {}),
      ...(record.border === true ? { border: true } : {}),
      ...(style ? { style } : {}),
    };
  }

  if (type === "colorScale") {
    // 显式传入 colors 时必须是 2/3 个合法颜色；缺省时用默认 3 色。
    if (record.colors !== undefined && !colorList(record.colors, [2, 3])) return undefined;
    const colors = colorList(record.colors, [2, 3]);
    const finalColors = colors?.length ? colors : CF_DEFAULT_SCALE_3;
    const min = normalizeCFThreshold(record.min);
    const mid = normalizeCFThreshold(record.mid);
    const max = normalizeCFThreshold(record.max);
    if (min?.type === "number" && max?.type === "number" && min.value! >= max.value!) return undefined;
    return {
      type,
      colors: finalColors,
      ...(min ? { min } : {}),
      ...(finalColors.length === 3 && mid ? { mid } : {}),
      ...(max ? { max } : {}),
    };
  }

  if (type === "iconSet") {
    if (!isIconSetId(record.iconSet)) return undefined;
    const count = ICON_SET_COUNTS[record.iconSet];
    const thresholdType = record.thresholdType === "number" ? "number" : "percent";
    const expected = count - 1;
    const thresholds: number[] = [];
    if (Array.isArray(record.thresholds)) {
      for (const item of record.thresholds.slice(0, expected)) {
        const numeric = Number(item);
        if (!Number.isFinite(numeric)) return undefined;
        thresholds.push(Math.round(numeric * 100) / 100);
      }
    }
    if (thresholds.length !== expected) {
      // 缺省阈值：3 图标 → 33/67；4 图标 → 25/50/75；5 图标 → 20/40/60/80（百分比口径）。
      thresholds.length = 0;
      thresholds.push(...defaultIconSetThresholds(record.iconSet));
    }
    for (let index = 0; index < thresholds.length; index += 1) {
      if (index > 0 && thresholds[index] <= thresholds[index - 1]) return undefined;
    }
    if (thresholdType === "percent" && thresholds.some((value) => value < 0 || value > 100)) return undefined;
    return { type, iconSet: record.iconSet, thresholds, thresholdType };
  }

  if (type === "rank") {
    if (!style) return undefined;
    const rank = Math.trunc(Number(record.rank));
    if (!Number.isFinite(rank) || rank < 1 || rank > 100) return undefined;
    const direction = record.rankDirection === "bottom" ? "bottom" : "top";
    // Batch 9：percent=true 时 rank 表示百分比（前/后 N%），范围 1-100。
    return { type, rank, rankDirection: direction, ...(record.percent === true ? { percent: true } : {}), style };
  }

  // custom
  if (!style) return undefined;
  const formula = normalizeCustomFormula(record.formula);
  if (!formula) return undefined;
  return { type: "custom", formula, style };
}

/** 把区域裁剪到工作表范围内；起点越界返回 undefined。 */
function clampRangeToSheet(range: CellRange, sheet: SheetTab): CellRange | undefined {
  if (range.startRow >= sheet.rowCount || range.startCol >= sheet.colCount) return undefined;
  return {
    ...range,
    startRow: Math.max(0, range.startRow),
    startCol: Math.max(0, range.startCol),
    endRow: Math.min(range.endRow, sheet.rowCount - 1),
    endCol: Math.min(range.endCol, sheet.colCount - 1),
  };
}

function uniqueRuleId(raw: unknown, prefix: string, used: Set<string>): string {
  let id = cleanShortText(raw, 80).replace(/[^\w.-]/g, "_") || uid(prefix);
  while (used.has(id)) id = uid(prefix);
  used.add(id);
  return id;
}

export function normalizeConditionalFormat(raw: unknown, sheet: SheetTab): ConditionalFormat | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const parsed = parseSheetRange(record.range, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return undefined;
  const range = clampRangeToSheet(parsed.range, sheet);
  if (!range) return undefined;
  const rawRules = Array.isArray(record.rules) ? record.rules : [];
  const rules: ConditionalFormatRule[] = [];
  for (const item of rawRules.slice(0, MAX_CONDITIONAL_RULES)) {
    const rule = normalizeConditionalRule(item);
    if (rule) rules.push(rule);
  }
  if (!rules.length) return undefined;
  return {
    id: cleanShortText(record.id, 80) || uid("cf"),
    range: formatRange(range),
    rules,
  };
}

/** 归一化整张表的条件格式数组（上限、去重 id）。 */
export function normalizeConditionalFormats(raw: unknown, sheet: SheetTab): ConditionalFormat[] {
  if (!Array.isArray(raw)) return [];
  const formats: ConditionalFormat[] = [];
  const used = new Set<string>();
  for (const item of raw.slice(0, MAX_CONDITIONAL_FORMATS)) {
    const format = normalizeConditionalFormat(item, sheet);
    if (!format) continue;
    format.id = uniqueRuleId(format.id, "cf", used);
    formats.push(format);
  }
  return formats;
}

/** 单条数据验证归一化；非法返回 undefined。 */
export function normalizeDataValidation(raw: unknown, sheet: SheetTab): DataValidation | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const parsed = parseSheetRange(record.range, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return undefined;
  const range = clampRangeToSheet(parsed.range, sheet);
  if (!range) return undefined;
  const type = record.type;
  if (!isValidationType(type)) return undefined;
  const id = cleanShortText(record.id, 80) || uid("val");
  const message = cleanShortText(record.message, 200) || undefined;
  if (type === "list") {
    const values: string[] = [];
    const rawValues = Array.isArray(record.values) ? record.values : [];
    for (const item of rawValues.slice(0, MAX_VALIDATION_OPTIONS)) {
      const text = cleanShortText(item, 100);
      if (text && !values.includes(text)) values.push(text);
    }
    if (!values.length) return undefined;
    return { id, range: formatRange(range), type, values, ...(message ? { message } : {}) };
  }
  if (!isComparisonOperator(record.operator)) return undefined;
  const value1 = Number(record.value1);
  if (!Number.isFinite(value1)) return undefined;
  const needsSecond = record.operator === "between" || record.operator === "notBetween";
  const value2 = needsSecond ? Number(record.value2) : undefined;
  if (needsSecond && !Number.isFinite(value2)) return undefined;
  return {
    id,
    range: formatRange(range),
    type,
    operator: record.operator,
    value1,
    ...(value2 !== undefined ? { value2 } : {}),
    ...(message ? { message } : {}),
  };
}

export function normalizeDataValidations(raw: unknown, sheet: SheetTab): DataValidation[] {
  if (!Array.isArray(raw)) return [];
  const validations: DataValidation[] = [];
  const used = new Set<string>();
  for (const item of raw.slice(0, MAX_VALIDATIONS)) {
    const validation = normalizeDataValidation(item, sheet);
    if (!validation) continue;
    validation.id = uniqueRuleId(validation.id, "val", used);
    validations.push(validation);
  }
  return validations;
}

/** 归一化文本筛选条件；非法操作符 / 空文本返回 undefined。 */
export function normalizeSheetFilterText(raw: unknown): SheetFilterText | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const operator = record.operator;
  if (typeof operator !== "string" || !(FILTER_TEXT_OPERATORS as readonly string[]).includes(operator)) {
    return undefined;
  }
  const value = cleanShortText(record.value, 200);
  if (!value) return undefined;
  return { operator: operator as SheetFilterTextOperator, value };
}

/** 归一化筛选项的值列表：去空白、去重、≤MAX_FILTER_VALUES 个。 */
function normalizeFilterValues(raw: unknown): string[] {
  const values: string[] = [];
  if (!Array.isArray(raw)) return values;
  for (const item of raw.slice(0, MAX_FILTER_VALUES * 2)) {
    const text = cleanShortText(item, 200);
    if (text && !values.includes(text)) values.push(text);
    if (values.length >= MAX_FILTER_VALUES) break;
  }
  return values;
}

/**
 * Batch 12：归一化单个列筛选条件；非法（没有 values/text/hideEmpty 或列越界）返回 undefined。
 * `column` 非法时回退到区域起始列（与旧版单列归一化一致）。
 */
export function normalizeSheetFilterCondition(
  raw: unknown,
  range: CellRange,
  sheet: SheetTab,
): SheetFilterCondition | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const column = clampInt(record.column, range.startCol, 0, sheet.colCount - 1);
  const values = normalizeFilterValues(record.values);
  const hideEmpty = record.hideEmpty === true;
  const text = normalizeSheetFilterText(record.text);
  if (!values.length && !hideEmpty && !text) return undefined;
  return {
    column,
    ...(values.length ? { values } : {}),
    ...(hideEmpty ? { hideEmpty: true } : {}),
    ...(text ? { text } : {}),
  };
}

/** 单条件 → 旧版单列形态（旧客户端/旧测试仍按顶层 column/values/text 读取）。 */
function legacyFilterFromCondition(
  range: CellRange,
  condition: SheetFilterCondition,
  logic?: SheetFilterLogic,
): SheetFilter {
  return {
    range: formatRange(range),
    column: condition.column,
    ...(condition.values?.length ? { values: [...condition.values] } : {}),
    ...(condition.hideEmpty ? { hideEmpty: true } : {}),
    ...(condition.text ? { text: { ...condition.text } } : {}),
    ...(logic === "or" ? { logic: "or" as SheetFilterLogic } : {}),
  };
}

/** 两个条件的去重指纹（完全相同的条件只保留一条）。 */
function filterConditionKey(condition: SheetFilterCondition): string {
  return `${condition.column}|${(condition.values ?? []).join("\u0001")}|${condition.hideEmpty ? 1 : 0}|${
    condition.text ? `${condition.text.operator}:${condition.text.value}` : ""
  }`;
}

/** 持久化筛选状态归一化；没有候选值、文本条件也没有 hideEmpty 时视为清除。 */
export function normalizeSheetFilter(raw: unknown, sheet: SheetTab): SheetFilter | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const parsed = parseSheetRange(record.range, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return undefined;
  const range = clampRangeToSheet(parsed.range, sheet);
  if (!range) return undefined;
  // Batch 12：多列条件优先；单条件仍输出旧版单列形态（完全向后兼容）。
  if (Array.isArray(record.conditions)) {
    const conditions: SheetFilterCondition[] = [];
    const used = new Set<string>();
    for (const item of record.conditions.slice(0, MAX_FILTER_CONDITIONS * 2)) {
      const condition = normalizeSheetFilterCondition(item, range, sheet);
      if (!condition) continue;
      const key = filterConditionKey(condition);
      if (used.has(key)) continue;
      used.add(key);
      conditions.push(condition);
      if (conditions.length >= MAX_FILTER_CONDITIONS) break;
    }
    if (conditions.length === 1) return legacyFilterFromCondition(range, conditions[0]);
    if (conditions.length > 1) {
      const logic: SheetFilterLogic = record.logic === "or" ? "or" : "and";
      // `column` 保留首条件列的兼容镜像（旧客户端按顶层 column 读取时至少能定位第一列）。
      return { range: formatRange(range), column: conditions[0].column, conditions, logic };
    }
  }
  const column = clampInt(record.column, range.startCol, 0, sheet.colCount - 1);
  const values = normalizeFilterValues(record.values);
  const hideEmpty = record.hideEmpty === true;
  const text = normalizeSheetFilterText(record.text);
  if (!values.length && !hideEmpty && !text) return undefined;
  return {
    range: formatRange(range),
    column,
    ...(values.length ? { values } : {}),
    ...(hideEmpty ? { hideEmpty: true } : {}),
    ...(text ? { text } : {}),
  };
}

/**
 * Batch 12：读取时把任意形态的筛选归一化成条件列表（旧版单列字段 → 单条件）。
 * 筛选引擎 / 前端 / 工具摘要都走这一个入口，保证语义一致。
 */
export function sheetFilterConditions(filter: SheetFilter | undefined): SheetFilterCondition[] {
  if (!filter) return [];
  if (filter.conditions?.length) {
    return filter.conditions.map((condition) => ({
      column: condition.column,
      ...(condition.values?.length ? { values: [...condition.values] } : {}),
      ...(condition.hideEmpty ? { hideEmpty: true } : {}),
      ...(condition.text ? { text: { ...condition.text } } : {}),
    }));
  }
  const legacy =
    (filter.values?.length ?? 0) > 0 || filter.hideEmpty === true || Boolean(filter.text);
  if (!legacy) return [];
  return [
    {
      column: filter.column,
      ...(filter.values?.length ? { values: [...filter.values] } : {}),
      ...(filter.hideEmpty ? { hideEmpty: true } : {}),
      ...(filter.text ? { text: { ...filter.text } } : {}),
    },
  ];
}

/** Batch 12：筛选条件数量（0 = 未设置有效条件）。 */
export function sheetFilterConditionCount(filter: SheetFilter | undefined): number {
  return sheetFilterConditions(filter).length;
}

/** Batch 12：筛选逻辑（显式多条件时读 logic，其余视为 and）。 */
export function sheetFilterLogic(filter: SheetFilter | undefined): SheetFilterLogic {
  return filter?.conditions?.length && filter.logic === "or" ? "or" : "and";
}

/** 文本条件是否命中显示值（大小写不敏感，与飞书/Excel 的文本筛选一致）。 */
export function filterTextMatchesDisplay(display: string, text: SheetFilterText): boolean {
  const haystack = display.toLowerCase();
  const needle = text.value.trim().toLowerCase();
  if (!needle) return true;
  switch (text.operator) {
    case "contains":
      return haystack.includes(needle);
    case "notContains":
      return !haystack.includes(needle);
    case "beginsWith":
      return haystack.startsWith(needle);
    case "endsWith":
      return haystack.endsWith(needle);
    default:
      return true;
  }
}

/** Batch 12：单个单元格显示值是否满足该列条件（values / text / hideEmpty 同时满足）。 */
export function filterConditionMatchesDisplay(display: string, condition: SheetFilterCondition): boolean {
  const empty = display.trim() === "";
  if (condition.hideEmpty === true && empty) return false;
  if (condition.values?.length && !condition.values.includes(display)) return false;
  if (condition.text && !filterTextMatchesDisplay(display, condition.text)) return false;
  return true;
}

/** 单条件中文摘要（筛选横幅 / 工具返回共用）。 */
export function filterConditionSummaryText(condition: SheetFilterCondition): string {
  const parts: string[] = [];
  if (condition.values?.length) parts.push(`显示 ${condition.values.length} 个值`);
  if (condition.text) {
    const label = FILTER_TEXT_OPERATOR_LABELS[condition.text.operator] ?? "包含";
    parts.push(`文本${label}「${condition.text.value}」`);
  }
  if (condition.hideEmpty) parts.push("隐藏空值");
  return parts.length ? parts.join("，") : "未设置条件";
}

/** Batch 12：整套筛选的中文摘要（含逻辑与每列条件；工具/横幅共用）。 */
export function describeSheetFilter(filter: SheetFilter | undefined): string {
  const conditions = sheetFilterConditions(filter);
  if (!conditions.length) return "未设置筛选条件";
  const parts = conditions.map(
    (condition) => `第 ${colLabel(condition.column)} 列 ${filterConditionSummaryText(condition)}`,
  );
  if (parts.length === 1) return parts[0];
  return `${sheetFilterLogic(filter) === "or" ? "OR" : "AND"}（${parts.join("；")}）`;
}

/**
 * Batch 12：服务端筛选引擎（纯函数）——按条件列表计算需要隐藏的数据行（0-based）。
 *
 * @param filter     归一化后的筛选（旧版单列字段会自动归一化成条件）
 * @param range      筛选区域（已解析）
 * @param rowCount   工作表行数
 * @param displayAt  取某行某列的显示值（含公式计算值 / 数字格式）
 * @param headerRow  表头行（存在 autoFilter 时为区域首行，不参与隐藏判断）
 * @param maxRows    最多检查的行数（默认 MAX_FILTER_EVAL_ROWS）
 */
export function sheetFilterHiddenRows(options: {
  filter: SheetFilter;
  range: CellRange;
  rowCount: number;
  displayAt: (row: number, col: number) => string;
  headerRow?: number;
  maxRows?: number;
}): number[] {
  const conditions = sheetFilterConditions(options.filter);
  if (!conditions.length) return [];
  const logic = sheetFilterLogic(options.filter);
  const { range, rowCount, displayAt } = options;
  const maxRows = Math.max(1, Math.trunc(options.maxRows ?? MAX_FILTER_EVAL_ROWS));
  const startRow = Math.max(0, range.startRow);
  const firstRow =
    options.headerRow !== undefined && range.startRow <= options.headerRow ? options.headerRow + 1 : startRow;
  const lastRow = Math.min(range.endRow, rowCount - 1, startRow + maxRows - 1);
  const hidden: number[] = [];
  for (let row = firstRow; row <= lastRow; row += 1) {
    const matches = conditions.map((condition) => filterConditionMatchesDisplay(displayAt(row, condition.column), condition));
    const visible = logic === "or" ? matches.some(Boolean) : matches.every(Boolean);
    if (!visible) hidden.push(row);
  }
  return hidden;
}

/**
 * Batch 12：条件格式建议（AI / 确定性规则 / 手工传入）归一化。
 * range 必须落在本表内（可写整行/整列，读取时裁剪），rule 走 `normalizeConditionalRule` 白名单校验；
 * reason 仅作展示（≤200 字）。非法建议返回 undefined（整批应用时跳过）。
 */
export interface ConditionalFormatSuggestion {
  range: string;
  rule: ConditionalFormatRule;
  reason?: string;
}

export function normalizeConditionalFormatSuggestion(
  raw: unknown,
  sheet: SheetTab,
): ConditionalFormatSuggestion | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const parsed = parseSheetRange(record.range, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return undefined;
  if (parsed.range.sheet && parsed.range.sheet.toLowerCase() !== sheet.name.toLowerCase()) return undefined;
  const range = clampRangeToSheet(parsed.range, sheet);
  if (!range) return undefined;
  const rule = normalizeConditionalRule(record.rule ?? record);
  if (!rule) return undefined;
  const reason = cleanShortText(record.reason, MAX_FORMAT_SUGGESTION_REASON);
  return { range: formatRange(range), rule, ...(reason ? { reason } : {}) };
}

/**
 * Batch 10：表头筛选区域归一化（`SheetTab.autoFilter`）。
 * 允许整行/整列写法，但必须落在本表内；返回标准 A1 区域文本。
 */
export function normalizeAutoFilterRange(raw: unknown, sheet: SheetTab): string | undefined {
  const text = cleanShortText(raw, 200);
  if (!text) return undefined;
  const parsed = parseSheetRange(text, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return undefined;
  if (parsed.range.sheet && parsed.range.sheet.toLowerCase() !== sheet.name.toLowerCase()) return undefined;
  const range = clampRangeToSheet(parsed.range, sheet);
  if (!range) return undefined;
  return formatRange(range);
}

// ------------------------------------------------- sparklines / filter views
//                                          / hidden rows & cols / groups

/** 迷你图归一化：宿主单元格、本表单行/单列数据源、2–200 个数据点。 */
export function normalizeSparkline(raw: unknown, sheet: SheetTab): SparklineDef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const host = parseCellRef(typeof record.ref === "string" ? record.ref : "");
  if (!host) return undefined;
  if (host.row >= sheet.rowCount || host.col >= sheet.colCount) return undefined;
  const parsed = parseSheetRange(record.sourceRange, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: true,
    allowWholeRow: true,
  });
  if (!parsed.ok) return undefined;
  if (parsed.range.sheet && parsed.range.sheet.toLowerCase() !== sheet.name.toLowerCase()) return undefined;
  let range = parsed.range;
  if (range.startRow >= sheet.rowCount || range.startCol >= sheet.colCount) return undefined;
  range = {
    ...range,
    endRow: Math.min(range.endRow, sheet.rowCount - 1),
    endCol: Math.min(range.endCol, sheet.colCount - 1),
  };
  const rows = range.endRow - range.startRow + 1;
  const cols = range.endCol - range.startCol + 1;
  if (rows > 1 && cols > 1) return undefined;
  const points = Math.max(rows, cols);
  if (points < SPARKLINE_MIN_POINTS || points > SPARKLINE_MAX_POINTS) return undefined;
  if (rangeContains(range, host.row, host.col)) return undefined;
  const type: SparklineType =
    record.type === "column" || record.type === "winloss" ? record.type : "line";
  const color = cleanColor(record.color);
  return {
    id: cleanShortText(record.id, 80).replace(/[^\w.-]/g, "_") || uid("spk"),
    ref: cellKey(host.row, host.col),
    sourceRange: formatRange(range),
    type,
    ...(color ? { color } : {}),
    ...(record.showMarkers === true ? { showMarkers: true } : {}),
  };
}

/** 归一化整张表的迷你图（上限 100、id 与宿主单元格去重）。 */
export function normalizeSparklines(raw: unknown, sheet: SheetTab): SparklineDef[] {
  if (!Array.isArray(raw)) return [];
  const sparklines: SparklineDef[] = [];
  const usedIds = new Set<string>();
  const usedRefs = new Set<string>();
  for (const item of raw.slice(0, MAX_SPARKLINES_PER_SHEET * 3)) {
    const sparkline = normalizeSparkline(item, sheet);
    if (!sparkline) continue;
    if (usedRefs.has(sparkline.ref)) continue;
    sparkline.id = uniqueRuleId(sparkline.id, "spk", usedIds);
    usedRefs.add(sparkline.ref);
    sparklines.push(sparkline);
    if (sparklines.length >= MAX_SPARKLINES_PER_SHEET) break;
  }
  return sparklines;
}

/** 筛选视图归一化：名称去重、筛选条件复用 normalizeSheetFilter。 */
export function normalizeFilterView(raw: unknown, sheet: SheetTab): FilterView | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const filter = normalizeSheetFilter(record.filter, sheet);
  if (!filter) return undefined;
  return {
    id: cleanShortText(record.id, 80).replace(/[^\w.-]/g, "_") || uid("fv"),
    name: cleanShortText(record.name, MAX_FILTER_VIEW_NAME) || "筛选视图",
    filter,
  };
}

/** 整表筛选视图归一化（上限 30，名称大小写不敏感去重）。 */
export function normalizeFilterViews(raw: unknown, sheet: SheetTab): FilterView[] {
  if (!Array.isArray(raw)) return [];
  const views: FilterView[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  for (const item of raw.slice(0, MAX_FILTER_VIEWS * 4)) {
    const view = normalizeFilterView(item, sheet);
    if (!view) continue;
    view.id = uniqueRuleId(view.id, "fv", usedIds);
    let name = view.name;
    for (let suffix = 2; usedNames.has(name.toLowerCase()) && suffix < 999; suffix += 1) {
      const tail = ` (${suffix})`;
      name = `${view.name.slice(0, Math.max(1, MAX_FILTER_VIEW_NAME - tail.length))}${tail}`;
    }
    view.name = name;
    usedNames.add(name.toLowerCase());
    views.push(view);
    if (views.length >= MAX_FILTER_VIEWS) break;
  }
  return views;
}

// ----------------------------------------------- table ranges (Batch 3)

/** Batch 3：表格风格 id 校验（blue/green/orange/gray/dark）。 */
export function isTableStyleId(value: unknown): value is SheetTableStyleId {
  return typeof value === "string" && (TABLE_STYLE_IDS as readonly string[]).includes(value);
}

/**
 * 单个表格区域归一化：区域必须是本表内合法的矩形（不允许整行/整列），
 * 表头/隔行等开关按 Excel 默认值收敛（headerRow/bandedRows 默认 true）。
 */
export function normalizeTableRange(raw: unknown, sheet: SheetTab): SheetTableRange | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (!isTableStyleId(record.style)) return undefined;
  const parsed = parseSheetRange(record.range, {
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    allowWholeColumn: false,
    allowWholeRow: false,
  });
  if (!parsed.ok) return undefined;
  const range = clampRangeToSheet(parsed.range, sheet);
  if (!range) return undefined;
  return {
    id: cleanShortText(record.id, 80).replace(/[^\w.-]/g, "_") || uid("tbl"),
    range: formatRange(range),
    style: record.style,
    ...(record.headerRow === false ? { headerRow: false } : {}),
    ...(record.headerColumn === true ? { headerColumn: true } : {}),
    ...(record.bandedRows === false ? { bandedRows: false } : {}),
    ...(record.bandedColumns === true ? { bandedColumns: true } : {}),
  };
}

/** 整表表格区域归一化：上限 20、id 唯一、区域两两不重叠（重叠的后一个被丢弃）。 */
export function normalizeTableRanges(raw: unknown, sheet: SheetTab): SheetTableRange[] {
  if (!Array.isArray(raw)) return [];
  const tables: SheetTableRange[] = [];
  const usedIds = new Set<string>();
  const usedRanges: CellRange[] = [];
  for (const item of raw.slice(0, MAX_TABLE_RANGES_PER_SHEET * 3)) {
    const table = normalizeTableRange(item, sheet);
    if (!table) continue;
    const parsed = parseSheetRange(table.range, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    if (usedRanges.some((existing) => rangesOverlap(existing, parsed.range))) continue;
    table.id = uniqueRuleId(table.id, "tbl", usedIds);
    usedRanges.push(parsed.range);
    tables.push(table);
    if (tables.length >= MAX_TABLE_RANGES_PER_SHEET) break;
  }
  return tables;
}

/** 命中某个表格区域的单元格（渲染 / XLSX 导出共用；返回相对行列偏移）。 */
export function tableRangeAt(
  sheet: SheetTab,
  row: number,
  col: number,
): { table: SheetTableRange; rowOffset: number; colOffset: number } | undefined {
  for (const table of sheet.tableRanges ?? []) {
    const parsed = parseSheetRange(table.range, { allowWholeColumn: false, allowWholeRow: false });
    if (!parsed.ok) continue;
    if (rangeContains(parsed.range, row, col)) {
      return { table, rowOffset: row - parsed.range.startRow, colOffset: col - parsed.range.startCol };
    }
  }
  return undefined;
}

/** 隐藏行/列索引：去重、排序、裁剪到表内，最多保留 count-1 个（不允许整表隐藏）。 */export function normalizeHiddenIndices(raw: unknown, count: number): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const limit = Math.min(MAX_HIDDEN_INDICES, Math.max(0, count - 1));
  const values = new Set<number>();
  for (const item of raw.slice(0, MAX_HIDDEN_INDICES * 2)) {
    const index = Math.trunc(Number(item));
    if (!Number.isFinite(index) || index < 0 || index >= count) continue;
    values.add(index);
    if (values.size >= limit) break;
  }
  if (!values.size) return undefined;
  return [...values].sort((left, right) => left - right);
}

/**
 * 分组归一化：范围 0-based、至少 2 行/列、落在表内、层级 1–7（缺省 1）。
 * 同方向同范围去重；同方向同层级的重叠区间在数组级合并（`normalizeGroups`）。
 */
export function normalizeGroup(raw: unknown, sheet: SheetTab): SheetGroup | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const orientation: GroupOrientation = record.orientation === "col" ? "col" : "row";
  const max = orientation === "row" ? sheet.rowCount : sheet.colCount;
  const start = Math.trunc(Number(record.start));
  const end = Math.trunc(Number(record.end));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  const low = Math.max(0, Math.min(start, end));
  const high = Math.min(max - 1, Math.max(start, end));
  if (low > high || high - low < 1) return undefined;
  const rawLevel = Math.trunc(Number(record.level));
  const level = Number.isFinite(rawLevel) ? Math.min(MAX_GROUP_LEVEL, Math.max(1, rawLevel)) : 1;
  return {
    id: cleanShortText(record.id, 80).replace(/[^\w.-]/g, "_") || uid("grp"),
    orientation,
    start: low,
    end: high,
    collapsed: record.collapsed === true,
    level,
  };
}

/**
 * Batch 15：同方向 + 同层级的重叠分组合并成一组（「合并同层」语义；仅重叠，不合并相邻，
 * 以保留每一行/列各自独立成组的场景）。折叠状态取并集：任一折叠即折叠；
 * id 取先出现者，start/end 取区间并集。
 */
function mergeSameLevelGroups(groups: SheetGroup[]): SheetGroup[] {
  const merged: SheetGroup[] = [];
  for (const group of groups) {
    merged.push({ ...group });
    // 新组可能同时桥接多个同层组：反复吸收，直到没有新的重叠组。
    let absorbed = true;
    while (absorbed) {
      absorbed = false;
      for (let index = 0; index < merged.length; index += 1) {
        const candidate = merged[index];
        if (candidate === merged[merged.length - 1]) continue;
        if (candidate.orientation !== group.orientation) continue;
        if ((candidate.level ?? 1) !== (group.level ?? 1)) continue;
        const tail = merged[merged.length - 1];
        if (tail.start <= candidate.end && candidate.start <= tail.end) {
          tail.start = Math.min(tail.start, candidate.start);
          tail.end = Math.max(tail.end, candidate.end);
          tail.collapsed = tail.collapsed || candidate.collapsed;
          merged.splice(index, 1);
          absorbed = true;
          break;
        }
      }
    }
  }
  return merged;
}

export function normalizeGroups(raw: unknown, sheet: SheetTab): SheetGroup[] {
  if (!Array.isArray(raw)) return [];
  const groups: SheetGroup[] = [];
  const usedIds = new Set<string>();
  const usedRanges = new Set<string>();
  for (const item of raw.slice(0, MAX_GROUPS_PER_SHEET * 3)) {
    const group = normalizeGroup(item, sheet);
    if (!group) continue;
    const key = `${group.orientation}:${group.level ?? 1}:${group.start}:${group.end}`;
    if (usedRanges.has(key)) continue;
    usedRanges.add(key);
    group.id = uniqueRuleId(group.id, "grp", usedIds);
    groups.push(group);
    if (groups.length >= MAX_GROUPS_PER_SHEET * 3) break;
  }
  const merged = mergeSameLevelGroups(groups);
  // 输出稳定顺序：行在前、层级从低到高、起点从左到右；超过 100 组截断。
  merged.sort(
    (left, right) =>
      (left.orientation === right.orientation ? 0 : left.orientation === "row" ? -1 : 1) ||
      (left.level ?? 1) - (right.level ?? 1) ||
      left.start - right.start ||
      left.end - right.end,
  );
  return merged.slice(0, MAX_GROUPS_PER_SHEET);
}

/**
 * Batch 15：`SheetTab.outline` 风格的输入归一化（`{rowGroups:[{start,end,level?}], colGroups:[...]}`）。
 * 与 `groups` 字段的区别只是写法：落库统一成 `SheetGroup[]`；`null`/非对象返回 undefined。
 */
export function normalizeOutline(raw: unknown, sheet: SheetTab): SheetGroup[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const rowGroups = Array.isArray(record.rowGroups) ? record.rowGroups : [];
  const colGroups = Array.isArray(record.colGroups) ? record.colGroups : [];
  const combined = [
    ...rowGroups.map((item) => ({ ...(item as Record<string, unknown>), orientation: "row" })),
    ...colGroups.map((item) => ({ ...(item as Record<string, unknown>), orientation: "col" })),
  ];
  return normalizeGroups(combined, sheet);
}

// ------------------------------------------------------- print settings (Batch 16)

const PRINT_MARGIN_PRESETS: readonly PrintMargins[] = ["normal", "narrow", "wide"];
const PRINT_PAPERS: readonly PrintPaper[] = ["a4", "letter", "a3"];
const PRINT_ORIENTATIONS: readonly PrintOrientation[] = ["portrait", "landscape"];
const PRINT_THEMES: readonly PrintTheme[] = ["color", "gray", "dark"];

function printEnum<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return typeof value === "string" && (options as readonly string[]).includes(value) ? (value as T) : undefined;
}

/**
 * 缩放值归一化：`"fit"`（按页宽缩放）或 50–200 的整数百分比（越界裁剪到边界，
 * 数字字符串也接受，方便 Agent 工具直接传 "120"）。其它值返回 undefined。
 */
export function normalizePrintScale(raw: unknown): PrintScale | undefined {
  if (raw === "fit") return "fit";
  const numeric =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim())
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(numeric)) return undefined;
  return clampInt(numeric, PRINT_DEFAULT_SCALE, PRINT_MIN_SCALE, PRINT_MAX_SCALE);
}

/**
 * Batch 16：打印设置容错归一化（工作簿加载 / PATCH 共用）。
 * 逐字段白名单 + 上限裁剪，非法字段丢弃；空对象返回 undefined（= 默认打印设置，完全兼容旧表）。
 * `area` 必须是本表内矩形区域（允许 Sheet! 前缀但必须指向本表）；`titles` 上限 20 行 / 10 列，
 * 都为 0 时视为没有重复标题。
 */
export function normalizePrintSetup(raw: unknown, sheet?: SheetTab): PrintSetup | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const setup: PrintSetup = {};
  if (record.area !== undefined && record.area !== null && record.area !== "") {
    const text = typeof record.area === "string" ? record.area.trim() : "";
    if (text) {
      const parsed = parseSheetRange(text, {
        rowCount: sheet?.rowCount,
        colCount: sheet?.colCount,
        ...(sheet ? { sheetNames: [sheet.name], defaultSheet: sheet.name } : {}),
        allowWholeColumn: false,
        allowWholeRow: false,
      });
      if (parsed.ok) {
        const range = parsed.range;
        if (!sheet || (range.endRow < sheet.rowCount && range.endCol < sheet.colCount)) {
          setup.area = formatRange(range);
        }
      }
    }
  }
  if (record.titles && typeof record.titles === "object" && !Array.isArray(record.titles)) {
    const titlesRecord = record.titles as Record<string, unknown>;
    const maxRows = Math.min(MAX_PRINT_TITLE_ROWS, sheet?.rowCount ?? MAX_PRINT_TITLE_ROWS);
    const maxCols = Math.min(MAX_PRINT_TITLE_COLS, sheet?.colCount ?? MAX_PRINT_TITLE_COLS);
    const rows = titlesRecord.rows === undefined ? 0 : clampInt(titlesRecord.rows, 0, 0, maxRows);
    const cols = titlesRecord.cols === undefined ? 0 : clampInt(titlesRecord.cols, 0, 0, maxCols);
    if (rows > 0 || cols > 0) setup.titles = { ...(rows > 0 ? { rows } : {}), ...(cols > 0 ? { cols } : {}) };
  }
  const margins = printEnum(record.margins, PRINT_MARGIN_PRESETS);
  if (margins) setup.margins = margins;
  const paper = printEnum(record.paper, PRINT_PAPERS);
  if (paper) setup.paper = paper;
  const orientation = printEnum(record.orientation, PRINT_ORIENTATIONS);
  if (orientation) setup.orientation = orientation;
  const theme = printEnum(record.theme, PRINT_THEMES);
  if (theme) setup.theme = theme;
  const scale = normalizePrintScale(record.scale);
  if (scale !== undefined) setup.scale = scale;
  for (const key of ["gridlines", "headers", "pageNumbers"] as const) {
    if (typeof record[key] === "boolean") setup[key] = record[key] as boolean;
  }
  return Object.keys(setup).length ? setup : undefined;
}


// ------------------------------------------- images / sheet protection (Batch 2)

const IMAGE_URL_UPLOAD_PREFIX = "/api/office/files/";

/** 图片 URL 归一化：data URL（png/jpeg/gif/webp）、http(s)、本地上传地址。 */
export function normalizeImageUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text || text.length > MAX_IMAGE_URL_LENGTH) return undefined;
  if (text.startsWith("data:")) {
    if (!/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(text)) return undefined;
    return text;
  }
  if (/^https?:\/\/[^\s]+$/i.test(text) && text.length <= 2_000) return text;
  if (text.startsWith(IMAGE_URL_UPLOAD_PREFIX) && text.length <= 200 && !text.includes("..")) return text;
  return undefined;
}

/** 单元格图片归一化：宿主单格必须落在表内；同一 ref/同一 id 由数组级去重。 */
export function normalizeCellImage(raw: unknown, sheet: SheetTab): CellImage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const host = parseCellRef(typeof record.ref === "string" ? record.ref : "");
  if (!host) return undefined;
  if (host.row >= sheet.rowCount || host.col >= sheet.colCount) return undefined;
  const url = normalizeImageUrl(record.url);
  if (!url) return undefined;
  const width = record.width === undefined ? undefined : clampInt(record.width, 0, MIN_IMAGE_SIZE, MAX_IMAGE_SIZE);
  const height = record.height === undefined ? undefined : clampInt(record.height, 0, MIN_IMAGE_SIZE, MAX_IMAGE_SIZE);
  return {
    id: cleanShortText(record.id, 80).replace(/[^\w.-]/g, "_") || uid("img"),
    ref: cellKey(host.row, host.col),
    url,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    mode: record.mode === "cover" ? "cover" : "contain",
  };
}

export function normalizeCellImages(raw: unknown, sheet: SheetTab): CellImage[] {
  if (!Array.isArray(raw)) return [];
  const images: CellImage[] = [];
  const usedIds = new Set<string>();
  const usedRefs = new Set<string>();
  for (const item of raw.slice(0, MAX_CELL_IMAGES_PER_SHEET * 3)) {
    const image = normalizeCellImage(item, sheet);
    if (!image) continue;
    if (usedRefs.has(image.ref)) continue;
    image.id = uniqueRuleId(image.id, "img", usedIds);
    usedRefs.add(image.ref);
    images.push(image);
    if (images.length >= MAX_CELL_IMAGES_PER_SHEET) break;
  }
  return images;
}

/** 浮动图片归一化：坐标/尺寸裁剪到合理范围（像素）。 */
export function normalizeFloatingImage(raw: unknown): FloatingImage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const url = normalizeImageUrl(record.url);
  if (!url) return undefined;
  return {
    id: cleanShortText(record.id, 80).replace(/[^\w.-]/g, "_") || uid("fimg"),
    url,
    x: clampInt(record.x, 0, 0, 100_000),
    y: clampInt(record.y, 0, 0, 200_000),
    w: clampInt(record.w, 240, 16, MAX_IMAGE_SIZE),
    h: clampInt(record.h, 160, 16, MAX_IMAGE_SIZE),
  };
}

export function normalizeFloatingImages(raw: unknown): FloatingImage[] {
  if (!Array.isArray(raw)) return [];
  const images: FloatingImage[] = [];
  const usedIds = new Set<string>();
  for (const item of raw.slice(0, MAX_FLOATING_IMAGES_PER_SHEET * 3)) {
    const image = normalizeFloatingImage(item);
    if (!image) continue;
    image.id = uniqueRuleId(image.id, "fimg", usedIds);
    images.push(image);
    if (images.length >= MAX_FLOATING_IMAGES_PER_SHEET) break;
  }
  return images;
}

/** 保护密码哈希格式：`salt:hash`，salt 16–64 hex，hash 32–128 hex（scrypt 输出）。 */
const PASSWORD_HASH_PATTERN = /^[0-9a-f]{16,64}:[0-9a-f]{32,128}$/i;

/** 清洗保护密码哈希（非法格式直接丢弃，不落库）。 */
export function cleanPasswordHash(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text || text.length > MAX_PASSWORD_HASH_LENGTH) return undefined;
  return PASSWORD_HASH_PATTERN.test(text) ? text.toLowerCase() : undefined;
}

/** 工作表是否设置了保护密码。 */
export function protectionHasPassword(sheet: Pick<SheetTab, "protection">): boolean {
  return Boolean(sheet.protection?.passwordHash);
}

/** 工作表保护归一化：structure 模式忽略 ranges；range 模式最多 30 个有效区域。 */
export function normalizeProtection(raw: unknown, sheet: SheetTab): SheetProtection | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const mode: SheetProtectionMode = record.mode === "structure" ? "structure" : "range";
  const message = cleanShortText(record.message, MAX_PROTECTION_MESSAGE) || undefined;
  const locked = record.locked === false ? false : true;
  const passwordHash = cleanPasswordHash(record.passwordHash);
  const passwordPart = passwordHash ? { passwordHash } : {};
  if (mode === "structure") {
    return { mode, ...passwordPart, ...(locked === false ? { locked: false } : {}), ...(message ? { message } : {}) };
  }
  const ranges: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(record.ranges)) {
    for (const item of record.ranges.slice(0, MAX_PROTECTION_RANGES * 3)) {
      const parsed = parseSheetRange(item, {
        rowCount: sheet.rowCount,
        colCount: sheet.colCount,
        allowWholeColumn: true,
        allowWholeRow: true,
      });
      if (!parsed.ok) continue;
      if (parsed.range.sheet && parsed.range.sheet.toLowerCase() !== sheet.name.toLowerCase()) continue;
      const range = clampRangeToSheet(parsed.range, sheet);
      if (!range) continue;
      const text = formatRange(range);
      if (seen.has(text)) continue;
      seen.add(text);
      ranges.push(text);
      if (ranges.length >= MAX_PROTECTION_RANGES) break;
    }
  }
  return {
    mode,
    ...passwordPart,
    ...(ranges.length ? { ranges } : {}),
    ...(locked === false ? { locked: false } : {}),
    ...(message ? { message } : {}),
  };
}

/** 当前生效的保护（locked !== false 才生效）。 */
export function activeProtection(sheet: SheetTab): SheetProtection | undefined {
  if (!sheet.protection || sheet.protection.locked === false) return undefined;
  return sheet.protection;
}

/** 单元格是否允许编辑（range 保护下落在任一可编辑区域才允许；structure 保护不限制单元格）。 */
export function protectionAllowsCell(sheet: SheetTab, row: number, col: number): boolean {
  const protection = activeProtection(sheet);
  if (!protection || protection.mode !== "range") return true;
  for (const text of protection.ranges ?? []) {
    const parsed = parseSheetRange(text, { allowWholeColumn: true, allowWholeRow: true });
    if (parsed.ok && rangeContains(parsed.range, row, col)) return true;
  }
  return false;
}

/** 区域是否整块允许编辑（range 保护下必须完全落在某个可编辑区域内）。 */
export function protectionAllowsRange(sheet: SheetTab, range: CellRange): boolean {
  const protection = activeProtection(sheet);
  if (!protection || protection.mode !== "range") return true;
  for (const text of protection.ranges ?? []) {
    const parsed = parseSheetRange(text, { allowWholeColumn: true, allowWholeRow: true });
    if (!parsed.ok) continue;
    const allowed = parsed.range;
    if (
      range.startRow >= allowed.startRow &&
      range.endRow <= allowed.endRow &&
      range.startCol >= allowed.startCol &&
      range.endCol <= allowed.endCol
    ) {
      return true;
    }
  }
  return false;
}

/** 保护提示文案（range 模式列出可编辑区域，便于 Agent/用户理解）。 */
export function protectionMessage(sheet: SheetTab): string {
  const protection = activeProtection(sheet);
  if (!protection) return "";
  if (protection.message) return protection.message;
  if (protection.mode === "structure") {
    return `工作表「${sheet.name}」已保护：不能插入/删除行列、合并单元格、重命名或删除工作表；请先解除保护。`;
  }
  const ranges = (protection.ranges ?? []).join("、");
  return ranges
    ? `工作表「${sheet.name}」已保护：只能编辑区域 ${ranges}，其它单元格为只读；请先解除保护或使用 unlockProtection。`
    : `工作表「${sheet.name}」已保护：整表只读；请先解除保护或使用 unlockProtection。`;
}

/** 当前生效的筛选：已应用筛选视图时取视图过滤，否则取工作表持久化筛选。 */
export function activeSheetFilter(sheet: SheetTab): SheetFilter | undefined {
  if (sheet.activeFilterViewId) {
    const view = (sheet.filterViews ?? []).find((candidate) => candidate.id === sheet.activeFilterViewId);
    if (view) return view.filter;
  }
  return sheet.filter;
}

/** 分组折叠产生的隐藏行/列（前端渲染与导出共用）。 */
export function collapsedGroupHiddenIndices(sheet: SheetTab): { rows: Set<number>; cols: Set<number> } {
  const rows = new Set<number>();
  const cols = new Set<number>();
  for (const group of sheet.groups ?? []) {
    if (!group.collapsed) continue;
    // 折叠时保留分组首行/首列作为「+」按钮的落点，隐藏其余成员。
    const target = group.orientation === "row" ? rows : cols;
    for (let index = group.start + 1; index <= group.end; index += 1) target.add(index);
  }
  return { rows, cols };
}

/**
 * Batch 15：可见性映射（readRange / CSV 导出 / 前端提示共用）。
 * 隐藏索引 = 手动隐藏 ∪ 折叠分组隐藏（去重），可见数 = 总行/列数 − 隐藏数。
 */
export interface SheetVisibilitySummary {
  hiddenRows: number[];
  hiddenCols: number[];
  /** 折叠分组隐藏的行/列（hiddenRows 的子集）。 */
  collapsedRows: number[];
  collapsedCols: number[];
  visibleRowCount: number;
  visibleColCount: number;
}

export function sheetVisibilitySummary(sheet: SheetTab): SheetVisibilitySummary {
  const collapsed = collapsedGroupHiddenIndices(sheet);
  const rows = new Set<number>(sheet.hiddenRows ?? []);
  for (const index of collapsed.rows) rows.add(index);
  const cols = new Set<number>(sheet.hiddenCols ?? []);
  for (const index of collapsed.cols) cols.add(index);
  const hiddenRows = [...rows].sort((left, right) => left - right);
  const hiddenCols = [...cols].sort((left, right) => left - right);
  return {
    hiddenRows,
    hiddenCols,
    collapsedRows: [...collapsed.rows].sort((left, right) => left - right),
    collapsedCols: [...collapsed.cols].sort((left, right) => left - right),
    visibleRowCount: Math.max(0, sheet.rowCount - hiddenRows.length),
    visibleColCount: Math.max(0, sheet.colCount - hiddenCols.length),
  };
}

/** 分组层级（缺省 1，已归一化到 1–`MAX_GROUP_LEVEL`）。 */
export function groupLevel(group: SheetGroup): number {
  return group.level ?? 1;
}

// ----------------------------------------------------------- pivot normalize

export const PIVOT_AGGREGATES: readonly PivotAggregate[] = ["sum", "count", "average", "min", "max"];

export function isPivotAggregate(value: unknown): value is PivotAggregate {
  return typeof value === "string" && (PIVOT_AGGREGATES as readonly string[]).includes(value);
}

/** 表头/字段名清理：去控制字符、去首尾空白、截断；不改变大小写（字段匹配时再走大小写不敏感回退）。 */
function cleanPivotFieldName(raw: unknown, max = MAX_PIVOT_FIELD_NAME): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

function pivotFieldList(raw: unknown, cap: number): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, cap * 4)) {
    const field = cleanPivotFieldName(item);
    if (!field) continue;
    const key = field.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(field);
    if (result.length >= cap) break;
  }
  return result;
}

/** 计算字段公式清理：去控制字符、可选的 = 前缀、截断到 200 字。 */
function cleanPivotCalculatedFormula(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f]/g, " ")
    .trim()
    .replace(/^=/, "")
    .trim()
    .slice(0, MAX_PIVOT_CALCULATED_FORMULA);
}

/**
 * 计算字段归一化：label + formula 必填、label 去重（大小写不敏感）、id 去重、≤10 个。
 * 公式语法与字段引用是否合法由 pivot.ts 在预览/保存时校验（返回中文 400）。
 */
function normalizePivotCalculated(raw: unknown): PivotCalculatedField[] {
  if (!Array.isArray(raw)) return [];
  const result: PivotCalculatedField[] = [];
  const usedIds = new Set<string>();
  const usedLabels = new Set<string>();
  for (const item of raw.slice(0, MAX_PIVOT_CALCULATED_FIELDS * 4)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const formula = cleanPivotCalculatedFormula(record.formula);
    const label = cleanPivotFieldName(record.label, MAX_PIVOT_VALUE_LABEL);
    if (!formula || !label) continue;
    const labelKey = label.toLowerCase();
    if (usedLabels.has(labelKey)) continue;
    usedLabels.add(labelKey);
    let id = cleanPivotFieldName(record.id, 80).replace(/[^\w.-]/g, "_");
    if (!id || usedIds.has(id)) id = uid("calc");
    usedIds.add(id);
    result.push({ id, label, formula });
    if (result.length >= MAX_PIVOT_CALCULATED_FIELDS) break;
  }
  return result;
}

/**
 * Batch 13：透视字段高级设置归一化。
 *   - 只接受行/列字段（键大小写不敏感匹配，输出用数据源表头的规范写法）；
 *   - sort 只允许 asc / desc / none（none 且没有其它选项时不落库）；
 *   - filter 去空、去重、去控制字符，≤100 个值；没有值时不落库；
 *   - topN 必须是 1–100 的整数，非法/越界丢弃；
 *   - 最多 20 个字段，字段顺序按「行字段 → 列字段」稳定输出（往返归一化稳定）。
 */
export function normalizePivotFieldOptions(
  raw: unknown,
  dimensionFields: readonly string[],
): Record<string, PivotFieldOption> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const byLower = new Map<string, unknown>();
  for (const [key, value] of Object.entries(record)) {
    const lower = cleanPivotFieldName(key).toLowerCase();
    if (!lower || byLower.has(lower)) continue;
    byLower.set(lower, value);
  }
  const result: Record<string, PivotFieldOption> = {};
  const used = new Set<string>();
  for (const field of dimensionFields) {
    const key = field.toLowerCase();
    if (used.has(key)) continue;
    const value = byLower.get(key);
    if (value === undefined) continue;
    used.add(key);
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const optionRecord = value as Record<string, unknown>;
    const sort: PivotFieldSort | undefined =
      optionRecord.sort === "asc" || optionRecord.sort === "desc" || optionRecord.sort === "none"
        ? optionRecord.sort
        : undefined;
    const filter: string[] = [];
    const seenValues = new Set<string>();
    if (Array.isArray(optionRecord.filter)) {
      for (const item of optionRecord.filter.slice(0, MAX_PIVOT_FIELD_FILTER_VALUES * 2)) {
        const text = cleanPivotFieldName(item, 200);
        if (!text || seenValues.has(text)) continue;
        seenValues.add(text);
        filter.push(text);
        if (filter.length >= MAX_PIVOT_FIELD_FILTER_VALUES) break;
      }
    }
    const topNValue = Number(optionRecord.topN);
    const topN =
      Number.isInteger(topNValue) && topNValue >= MIN_PIVOT_TOP_N && topNValue <= MAX_PIVOT_TOP_N
        ? topNValue
        : undefined;
    const option: PivotFieldOption = {
      ...(sort && sort !== "none" ? { sort } : {}),
      ...(filter.length ? { filter } : {}),
      ...(topN !== undefined ? { topN } : {}),
    };
    if (!option.sort && !option.filter && option.topN === undefined) continue;
    result[field] = option;
    if (Object.keys(result).length >= MAX_PIVOT_FIELD_OPTIONS) break;
  }
  return Object.keys(result).length ? result : undefined;
}

/**
 * Batch 14：透视行层级展开路径归一化。
 *   - undefined / null → undefined（缺省 = 全部展开）；
 *   - 空数组 → []（全部折叠）；
 *   - 非数组 / 全是非法项 → undefined（忽略这次输入）；
 *   - 字符串去控制字符/首尾空白、长度 1–600、去重、≤200 个（超出截断）；
 *   - 行字段只有 1 个（没有父级层级）时调用方应丢弃。
 */
export function normalizePivotExpanded(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return undefined;
  if (!raw.length) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_PIVOT_EXPANDED_PATHS * 2)) {
    if (typeof item !== "string") continue;
    const text = item.replace(/[\u0000-\u001f]/g, "").trim().slice(0, MAX_PIVOT_EXPANDED_PATH_LENGTH);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    paths.push(text);
    if (paths.length >= MAX_PIVOT_EXPANDED_PATHS) break;
  }
  return paths.length ? paths : undefined;
}

/**
 * 区域按表头裁剪：数据源首行最后一个非空表头之后的列没有字段可用，
 * 保留它们只会增加计算量，因此直接裁掉（「表头越大区域裁剪」）。
 * 首行完全没有内容时保留原区域，由计算引擎给出更明确的「缺少表头」错误。
 */
function cropPivotRangeToHeader(sheet: SheetTab, range: CellRange): CellRange {
  let headerEndCol = -1;
  for (let col = range.startCol; col <= range.endCol; col += 1) {
    const cell = sheet.cells[cellKey(range.startRow, col)];
    if (cell && cell.input !== undefined && cell.input !== null && cell.input !== "") headerEndCol = col;
  }
  if (headerEndCol < 0 || headerEndCol >= range.endCol) return range;
  return { ...range, endCol: headerEndCol };
}

/**
 * 单个数据透视表归一化。
 *   - 数据源区域必须能解析、且起点落在数据源工作表内；越界部分裁剪到工作表边界；
 *   - 行字段 1-3、列字段 0-2、值字段 1-6、过滤字段 0-5，重复字段去重；
 *   - 非法聚合方式 / 非法字段被丢弃；字段是否真的存在于表头由 pivot.ts 在预览时校验；
 *   - 传入 workbook 时按 id 或名称解析跨表数据源并把 sheetId 固化为工作表 id。
 */
export function normalizePivotTable(
  raw: unknown,
  hostSheet: SheetTab,
  workbook?: WorkbookContent,
): PivotTableDef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const sourceRecord =
    record.source && typeof record.source === "object" && !Array.isArray(record.source)
      ? (record.source as Record<string, unknown>)
      : undefined;
  const sourceSheetRef = cleanPivotFieldName(sourceRecord?.sheetId ?? record.sourceSheetId);
  const sourceRange =
    typeof (sourceRecord?.range ?? record.sourceRange) === "string"
      ? ((sourceRecord?.range ?? record.sourceRange) as string).trim()
      : "";
  if (!sourceRange) return undefined;
  const sheets = workbook?.sheets ?? [hostSheet];
  const sheetNames = sheets.map((sheet) => sheet.name);
  // 先用宿主表尺寸粗解析，目的是识别 "数据!A1:D20" 的工作表前缀；
  // 普通区域不受 rowCount/colCount 限制，因此这里只用于拿到前缀。
  const probe = parseSheetRange(sourceRange, {
    rowCount: hostSheet.rowCount,
    colCount: hostSheet.colCount,
    sheetNames,
    allowWholeColumn: false,
    allowWholeRow: false,
  });
  if (!probe.ok) return undefined;
  const prefix = probe.range.sheet;
  const target =
    (prefix ? sheets.find((sheet) => sheet.name.toLowerCase() === prefix.toLowerCase()) : undefined) ??
    (sourceSheetRef && workbook ? findSheet(workbook, sourceSheetRef) : undefined) ??
    (sourceSheetRef ? undefined : hostSheet);
  if (!target) return undefined;
  const parsed = parseSheetRange(sourceRange, {
    rowCount: target.rowCount,
    colCount: target.colCount,
    sheetNames,
    defaultSheet: target.name,
    allowWholeColumn: false,
    allowWholeRow: false,
  });
  if (!parsed.ok) return undefined;
  let range: CellRange = parsed.range;
  if (range.startRow >= target.rowCount || range.startCol >= target.colCount) return undefined;
  range = {
    ...range,
    endRow: Math.min(range.endRow, target.rowCount - 1),
    endCol: Math.min(range.endCol, target.colCount - 1),
  };
  range = cropPivotRangeToHeader(target, range);

  const rows = pivotFieldList(record.rows, MAX_PIVOT_ROW_FIELDS);
  if (!rows.length) return undefined;
  const columns = pivotFieldList(record.columns, MAX_PIVOT_COLUMN_FIELDS);

  const values: PivotValueField[] = [];
  const seenValues = new Set<string>();
  const rawValues = Array.isArray(record.values) ? record.values : [];
  for (const item of rawValues.slice(0, 100)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const valueRecord = item as Record<string, unknown>;
    const field = cleanPivotFieldName(valueRecord.field);
    if (!field || !isPivotAggregate(valueRecord.aggregate)) continue;
    const key = `${field.toLowerCase()}\u0000${valueRecord.aggregate}`;
    if (seenValues.has(key)) continue;
    seenValues.add(key);
    const label = cleanPivotFieldName(valueRecord.label, MAX_PIVOT_VALUE_LABEL);
    values.push({ field, aggregate: valueRecord.aggregate, ...(label ? { label } : {}) });
    if (values.length >= MAX_PIVOT_VALUE_FIELDS) break;
  }
  if (!values.length) return undefined;

  const filters: PivotFilterField[] = [];
  const seenFilters = new Set<string>();
  const rawFilters = Array.isArray(record.filters) ? record.filters : [];
  for (const item of rawFilters.slice(0, MAX_PIVOT_FILTER_FIELDS * 4)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const filterRecord = item as Record<string, unknown>;
    const field = cleanPivotFieldName(filterRecord.field);
    if (!field) continue;
    const filterValues: string[] = [];
    const seenValuesForFilter = new Set<string>();
    if (Array.isArray(filterRecord.values)) {
      for (const rawValue of filterRecord.values.slice(0, MAX_PIVOT_FILTER_VALUES * 2)) {
        const text = cleanPivotFieldName(rawValue, 200);
        if (!text || seenValuesForFilter.has(text)) continue;
        seenValuesForFilter.add(text);
        filterValues.push(text);
        if (filterValues.length >= MAX_PIVOT_FILTER_VALUES) break;
      }
    }
    if (!filterValues.length) continue;
    const key = field.toLowerCase();
    if (seenFilters.has(key)) continue;
    seenFilters.add(key);
    filters.push({ field, values: filterValues });
    if (filters.length >= MAX_PIVOT_FILTER_FIELDS) break;
  }

  const id = cleanPivotFieldName(record.id, 80).replace(/[^\w.-]/g, "_") || uid("pvt");
  const name = cleanPivotFieldName(record.name, MAX_PIVOT_NAME) || "透视表";
  // 计算字段：标签是公式可引用的别名，不能与任何值字段的来源/别名重名（否则引用有歧义）。
  const reservedLabels = new Set<string>();
  for (const value of values) {
    reservedLabels.add(value.field.toLowerCase());
    if (value.label) reservedLabels.add(value.label.toLowerCase());
  }
  const calculated = normalizePivotCalculated(record.calculated).filter(
    (entry) => !reservedLabels.has(entry.label.toLowerCase()),
  );
  // Batch 13：字段高级设置只允许引用行/列字段（未知字段静默丢弃，旧定义兼容）。
  const fieldOptions = normalizePivotFieldOptions(record.fieldOptions, [...rows, ...columns]);
  // Batch 14：行层级展开路径（行字段 ≥2 个才有层级；旧定义没有该字段完全兼容）。
  const expanded = rows.length > 1 ? normalizePivotExpanded(record.expanded) : undefined;
  return {
    id,
    name,
    source: { sheetId: target.id, range: formatRange(range) },
    rows,
    ...(columns.length ? { columns } : {}),
    values,
    ...(filters.length ? { filters } : {}),
    ...(calculated.length ? { calculated } : {}),
    ...(fieldOptions ? { fieldOptions } : {}),
    ...(expanded !== undefined ? { expanded } : {}),
  };
}

/** 归一化整张工作表的数据透视表数组（上限、id/名称去重）。 */
export function normalizePivotTables(
  raw: unknown,
  hostSheet: SheetTab,
  workbook?: WorkbookContent,
): PivotTableDef[] {
  if (!Array.isArray(raw)) return [];
  const pivotTables: PivotTableDef[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  for (const item of raw.slice(0, MAX_PIVOT_TABLES_PER_SHEET * 5)) {
    const pivot = normalizePivotTable(item, hostSheet, workbook);
    if (!pivot) continue;
    pivot.id = uniqueRuleId(pivot.id, "pvt", usedIds);
    let name = pivot.name;
    for (let suffix = 2; usedNames.has(name.toLowerCase()) && suffix < 999; suffix += 1) {
      const tail = ` (${suffix})`;
      name = `${pivot.name.slice(0, Math.max(1, MAX_PIVOT_NAME - tail.length))}${tail}`;
    }
    pivot.name = name;
    usedNames.add(name.toLowerCase());
    pivotTables.push(pivot);
    if (pivotTables.length >= MAX_PIVOT_TABLES_PER_SHEET) break;
  }
  return pivotTables;
}

// ------------------------------------------------ comment attachments (Batch 13)
//
// 评论图片附件的纯函数（url 白名单 / data URL 解析 / 规范化 / 旧 JSON 容错）。
// 模型层不做文件 I/O：data URL 的落盘由 service 复用 docs/uploads 完成，再把
// 落盘后的 `/api/office/files/<name>.<ext>` 地址交给这里规范化。

/** 评论图片附件（Batch 13）：≤4 张、单张 ≤5MB，URL 只允许本应用上传地址。 */
export interface CommentAttachment {
  url: string;
  mime: CommentAttachmentMime;
  /** 解码后的字节数（1–5MB）。 */
  size: number;
  /** 展示名（≤200，仅用于缩略图 alt/title，不参与 URL）。 */
  name: string;
}

const COMMENT_ATTACHMENT_URL_RE = /^\/api\/office\/files\/[A-Za-z0-9_-]{1,80}\.(png|jpe?g|webp|gif)$/i;
const COMMENT_ATTACHMENT_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const COMMENT_ATTACHMENT_MIME_BY_EXT: Record<string, CommentAttachmentMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** 按扩展名取评论附件 MIME（`jpg` 归一为 `image/jpeg`）；未知扩展名返回 undefined。 */
export function commentAttachmentMimeFromUrl(value: unknown): CommentAttachmentMime | undefined {
  if (typeof value !== "string") return undefined;
  const match = /\.([A-Za-z]{2,4})(?:[?#].*)?$/.exec(value.trim());
  return match ? COMMENT_ATTACHMENT_MIME_BY_EXT[match[1]!.toLowerCase()] : undefined;
}

/** 本地附件 URL 校验：只接受 `/api/office/files/<name>.<png|jpg|jpeg|webp|gif>`。 */
export function sanitizeCommentAttachmentUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const url = value.trim();
  return COMMENT_ATTACHMENT_URL_RE.test(url) ? url : undefined;
}

/**
 * 解析图片 data URL（纯函数，不做 I/O）：返回 `{dataUrl, mime, size}`，
 * `size` 按 base64 长度精确换算（去掉空白与 padding）。非图片 / 非法 / 空内容返回 undefined。
 */
export function parseCommentAttachmentDataUrl(
  value: unknown,
): { dataUrl: string; mime: CommentAttachmentMime; size: number } | undefined {
  if (typeof value !== "string") return undefined;
  const dataUrl = value.trim();
  const match = COMMENT_ATTACHMENT_DATA_URL_RE.exec(dataUrl);
  if (!match) return undefined;
  const base64 = match[2]!.replace(/\s+/g, "");
  if (!base64) return undefined;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const size = Math.floor((base64.length * 3) / 4) - padding;
  if (size <= 0) return undefined;
  return { dataUrl, mime: COMMENT_ATTACHMENT_MIME_BY_EXT[match[1]!.toLowerCase()]!, size };
}

/** 附件展示名清理（去控制字符/首尾空白），空名返回空串。 */
export function cleanCommentAttachmentName(raw: unknown, max = MAX_COMMENT_ATTACHMENT_NAME): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * 规范化一个已经落盘的图片附件（纯函数）：url 必须是本地上传地址；MIME 缺省按扩展名推断、
 * 显式声明时必须与扩展名一致；size 必须是 1–5MB 的整数；name 清洗后为空时用文件名兜底。
 * 任何非法返回 undefined（service 据此给带序号的 400 中文错误）。
 */
export function sanitizeCommentAttachment(raw: unknown): CommentAttachment | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const url = sanitizeCommentAttachmentUrl(value.url);
  if (!url) return undefined;
  const urlMime = commentAttachmentMimeFromUrl(url);
  if (!urlMime) return undefined;
  const declared = typeof value.mime === "string" ? value.mime.trim().toLowerCase() : "";
  if (declared && declared !== urlMime) return undefined;
  const rawSize = Number(value.size);
  if (!Number.isInteger(rawSize) || rawSize <= 0 || rawSize > MAX_COMMENT_ATTACHMENT_SIZE) return undefined;
  const name = cleanCommentAttachmentName(value.name) || url.slice(url.lastIndexOf("/") + 1);
  return { url, mime: urlMime, size: rawSize, name: name.slice(0, MAX_COMMENT_ATTACHMENT_NAME) };
}

/**
 * 解析数据库 `attachments_json`（旧评论 / 没有附件为 NULL → undefined；坏 JSON / 非法条目
 * 逐条容错，避免一条坏数据让整个评论列表打挂）。
 */
export function parseSheetCommentAttachments(raw: unknown): CommentAttachment[] | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(value)) return undefined;
  const attachments: CommentAttachment[] = [];
  for (const item of value.slice(0, MAX_COMMENT_ATTACHMENTS)) {
    const attachment = sanitizeCommentAttachment(item);
    if (attachment) attachments.push(attachment);
  }
  return attachments.length ? attachments : undefined;
}

/** 附件中文摘要（评论列表 / Agent 工具展示用）：`2 张图片（1.2MB）`。 */
export function commentAttachmentsLabel(attachments: readonly CommentAttachment[] | undefined): string {
  if (!attachments?.length) return "";
  const total = attachments.reduce((sum, item) => sum + item.size, 0);
  const size =
    total >= 1024 * 1024 ? `${(total / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(total / 1024))}KB`;
  return `${attachments.length} 张图片（${size}）`;
}

// ---------------------------------------------------------------- tab moves

/** 在 cells 中插入/删除行列，值随行列移动（不含合并与宽高，由 service 处理）。 */
export function shiftCells(
  cells: Record<string, Cell>,
  axis: "row" | "col",
  at: number,
  count: number,
  mode: "insert" | "delete",
): Record<string, Cell> {
  if (count <= 0) return cells;
  const next: Record<string, Cell> = {};
  for (const [key, cell] of Object.entries(cells)) {
    const ref = parseCellRef(key);
    if (!ref) continue;
    const index = axis === "row" ? ref.row : ref.col;
    let target = index;
    if (mode === "insert") {
      if (index >= at) target = index + count;
    } else if (index >= at + count) {
      target = index - count;
    } else if (index >= at) {
      continue; // 删除范围内的单元格直接丢弃
    }
    next[axis === "row" ? cellKey(target, ref.col) : cellKey(ref.row, target)] = cell;
  }
  return next;
}
