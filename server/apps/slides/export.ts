/**
 * 在线演示——PPTX / HTML 导出。
 *
 * PPTX 使用 pptxgenjs 做「真实布局」：画布 960×540 像素恰好等于 LAYOUT_WIDE
 * 的 960×540 磅，因此元素坐标与字号可以 1:1 映射（px ÷ 72 = inch，字号直接用
 * 磅值）。文本 runs、形状、图片、表格、图表、备注、主题色与背景全部落到
 * PowerPoint 原生对象上，导出的文件在 Office / WPS / Keynote 里都还能继续编辑。
 *
 * HTML 导出生成一份自包含的静态网页（无脚本），便于分享预览。
 */
import pptxgenModule from "pptxgenjs";
import { safeFileName } from "../util.js";
import { postProcessPptx } from "./pptx-post.js";
import { LAYOUT_LABELS } from "./layouts.js";
import { printThemeClass, PRINT_THEME_LABELS, type PrintTheme } from "./print.js";
import {
  CANVAS,
  CHART_TYPE_LABELS,
  IMAGE_MASKS,
  PAGE_NUMBER_TOKEN,
  SHAPE_LABELS,
  SLIDE_LAYOUTS,
  animationPlaybackPlan,
  deckShowSlideNumbers,
  deckSlideNumberStart,
  effectiveLayoutPlaceholders,
  layoutBaseOf,
  normalizeRotation,
  normalizeSize,
  replacePageToken,
  resolveSlideBackground,
  scalePlaceholderBox,
  sizeRatioLabel,
  slidePageNumber,
  slideWithPageTokens,
  type AnimationDirection,
  type AnimationGroup,
  type AnimationStartMode,
  type AnimationType,
  type ChartElement,
  type ChartType,
  type DeckContent,
  type DeckSize,
  type DeckTheme,
  type ElementLink,
  type ImageCrop,
  type ImageElement,
  type ImageMask,
  type LayoutBodyStyle,
  type LayoutTitleStyle,
  type LeafSlideElement,
  type ShapeElement,
  type ShapeKind,
  type Slide,
  type SlideBackground,
  type SlideElement,
  type SlideLayout,
  type SlideLayoutPlaceholders,
  type TableElement,
  type TableMerge,
  type TextElement,
  type TextParagraph,
} from "./model.js";

const PX_PER_INCH = 72;

/** 画布像素 → 英寸（960/72 = 13.333，正好等于 LAYOUT_WIDE 的宽度）。 */
function inch(px: number): number {
  return Math.round((px / PX_PER_INCH) * 10_000) / 10_000;
}

/** CSS 颜色 → pptxgenjs 需要的 6 位十六进制（渐变取第一个颜色；命名色做常见映射）。 */
export function pptxColor(value: string | undefined, fallback = "0F172A"): string {
  const text = (value ?? "").trim();
  if (!text) return fallback;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text);
  if (hex) {
    let body = hex[1];
    if (body.length === 3) body = body.split("").map((char) => char + char).join("");
    return body.slice(0, 6).toUpperCase();
  }
  const rgb = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i.exec(text);
  if (rgb) {
    return [rgb[1], rgb[2], rgb[3]]
      .map((part) => Math.max(0, Math.min(255, Number(part))).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  }
  const named: Record<string, string> = {
    white: "FFFFFF",
    black: "000000",
    red: "DC2626",
    green: "16A34A",
    blue: "2563EB",
    gray: "6B7280",
    grey: "6B7280",
    transparent: "",
  };
  const lowered = text.toLowerCase();
  if (named[lowered] !== undefined) return named[lowered];
  const firstGradient = /#[0-9a-f]{3,8}|rgba?\([^)]*\)/i.exec(text)?.[0];
  if (firstGradient) return pptxColor(firstGradient, fallback);
  return fallback;
}

function fontName(fontFamily: string): string {
  const first = fontFamily.split(",")[0]?.replace(/["']/g, "").trim();
  return first || "Microsoft YaHei";
}

function hexOrUndefined(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return pptxColor(value);
}

// ------------------------------------------------------------ pptxgenjs 桥接
// pptxgenjs 4 的 .d.ts 在 NodeNext 下把 default export 声明成命名空间；和
// workbench/artifacts.ts 一样，用局部结构化类型做桥接，避免整文件 @ts-ignore。

interface PptxSlideLike {
  background: unknown;
  addText(text: unknown, options?: Record<string, unknown>): unknown;
  addShape(shape: unknown, options?: Record<string, unknown>): unknown;
  addImage(options: Record<string, unknown>): unknown;
  addTable(rows: unknown[], options?: Record<string, unknown>): unknown;
  addChart(type: unknown, data: unknown[], options?: Record<string, unknown>): unknown;
  addNotes(notes: string): unknown;
}

interface PptxDeckLike {
  layout: string;
  author: string;
  company: string;
  subject: string;
  title: string;
  theme: Record<string, unknown>;
  ShapeType: Record<string, string>;
  ChartType: Record<string, string>;
  defineLayout(layout: { name: string; width: number; height: number }): void;
  /** Batch 2：定义母版（背景 + 标题/正文占位符样式 + 强调色）。 */
  defineSlideMaster(props: Record<string, unknown>): void;
  addSlide(options?: { masterName?: string }): PptxSlideLike;
  write(options: { outputType: "nodebuffer" }): Promise<unknown>;
}

const PptxGenJS = pptxgenModule as unknown as new () => PptxDeckLike;

/**
 * 形状 → pptxgenjs ShapeType（Batch 2：32 种形状全部有 PowerPoint 原生对应物，
 * 因此 PPTX 导出/回读不会丢形状）。旧 6 种形状的映射保持不变，导出的 .pptx
 * 与旧版本逐对象一致。
 */
export const SHAPE_MAP: Record<ShapeKind, string> = {
  rect: "rect",
  roundRect: "roundRect",
  ellipse: "ellipse",
  triangle: "triangle",
  rightTriangle: "rtTriangle",
  diamond: "diamond",
  parallelogram: "parallelogram",
  trapezoid: "trapezoid",
  pentagon: "pentagon",
  hexagon: "hexagon",
  octagon: "octagon",
  star5: "star5",
  star6: "star6",
  star8: "star8",
  heart: "heart",
  cloud: "cloud",
  plus: "plus",
  minus: "mathMinus",
  donut: "donut",
  line: "line",
  arrow: "rightArrow",
  leftArrow: "leftArrow",
  upArrow: "upArrow",
  downArrow: "downArrow",
  doubleArrow: "leftRightArrow",
  chevron: "chevron",
  flowProcess: "flowChartProcess",
  flowDecision: "flowChartDecision",
  flowData: "flowChartInputOutput",
  flowTerminator: "flowChartTerminator",
  flowDocument: "flowChartDocument",
  flowPredefined: "flowChartPredefinedProcess",
};

/** 形状中文名（导出警告 / 文档 / 工具输出用）。 */
export function shapeLabel(kind: ShapeKind): string {
  return SHAPE_LABELS[kind] ?? kind;
}

/** 图片预处理：data URL 直接内联；http(s) 先抓成 base64，失败则跳过（不让导出整体失败）。 */
async function resolveImageData(src: string): Promise<string | undefined> {
  if (!src) return undefined;
  if (src.startsWith("data:")) {
    // pptxgenjs 的 `data` 需要完整的 `image/png;base64,xxx` 头；返回原 data URL。
    const comma = src.indexOf(",");
    return comma > 0 && src.slice(0, comma).includes("base64") ? src : undefined;
  }
  if (!/^https?:\/\//i.test(src)) return undefined;
  try {
    const response = await fetch(src, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return undefined;
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
    if (!/^image\//i.test(mime)) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 6 * 1024 * 1024) return undefined;
    return `${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  }
}

/**
 * 元素链接 → pptxgenjs `hyperlink` 选项（Batch 10）：
 * - url 链接：`{url}`（pptxgenjs 写成外部 hyperlink 关系）；
 * - 跳页链接：`{slide: n}`（n 为 1-based 页号，pptxgenjs 写成 `ppaction://hlinksldjump`）；
 * - 目标页不存在 / 非 http(s) 返回 undefined（导出不因此失败）。
 */
export function pptxHyperlink(
  link: ElementLink | undefined,
  slideIds: readonly string[],
): { url: string } | { slide: number } | undefined {
  if (!link) return undefined;
  if (link.kind === "url") return /^https?:\/\//i.test(link.url) ? { url: link.url } : undefined;
  const index = slideIds.indexOf(link.slideId);
  return index >= 0 ? { slide: index + 1 } : undefined;
}

function runOptions(
  paragraph: TextParagraph,
  run: TextParagraph["runs"][number],
  theme: DeckContent["theme"],
  isLastOfParagraph: boolean,
  hyperlink?: { url: string } | { slide: number },
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    color: pptxColor(run.color, pptxColor(theme.textColor)),
    fontSize: run.size ?? 20,
    fontFace: fontName(run.font ?? theme.fontFamily),
    breakLine: isLastOfParagraph,
  };
  if (run.bold) options.bold = true;
  if (run.italic) options.italic = true;
  if (run.underline) options.underline = { style: "sng" };
  if (run.strike) options.strike = "sngStrike";
  if (paragraph.align) options.align = paragraph.align;
  if (paragraph.bullet) options.bullet = { code: "2022" };
  if (paragraph.level) options.indentLevel = paragraph.level;
  if (paragraph.spaceAfter !== undefined) options.paraSpaceAfter = paragraph.spaceAfter;
  if (paragraph.lineHeight !== undefined) options.lineSpacingMultiple = paragraph.lineHeight;
  if (run.link) options.hyperlink = { url: run.link };
  else if (hyperlink) options.hyperlink = hyperlink;
  return options;
}

function textRuns(
  element: TextElement,
  theme: DeckContent["theme"],
  hyperlink?: { url: string } | { slide: number },
  pageNumber?: number,
): Array<{ text: string; options: Record<string, unknown> }> {
  const runs: Array<{ text: string; options: Record<string, unknown> }> = [];
  // Batch 12：footer 占位符里的 {page} 在导出时替换成当前页码（PPTX 为普通文本）。
  const pageText = (text: string): string =>
    pageNumber !== undefined && element.placeholder === "footer" ? replacePageToken(text, pageNumber) : text;
  for (const paragraph of element.paragraphs) {
    if (!paragraph.runs.length) {
      runs.push({ text: " ", options: { fontSize: 16, breakLine: true, ...(hyperlink ? { hyperlink } : {}) } });
      continue;
    }
    paragraph.runs.forEach((run, index) => {
      runs.push({
        text: pageText(run.text) || " ",
        options: runOptions(paragraph, run, theme, index === paragraph.runs.length - 1, hyperlink),
      });
    });
  }
  return runs.length ? runs : [{ text: " ", options: { fontSize: 16 } }];
}

function elementBox(element: SlideElement): { x: number; y: number; w: number; h: number } {
  return { x: inch(element.x), y: inch(element.y), w: inch(element.w), h: inch(element.h) };
}

interface RotationOp {
  angle: number;
  cx: number;
  cy: number;
}

function rotatePoint(x: number, y: number, op: RotationOp): { x: number; y: number } {
  const radians = (op.angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    x: op.cx + (x - op.cx) * cos - (y - op.cy) * sin,
    y: op.cy + (x - op.cx) * sin + (y - op.cy) * cos,
  };
}

/**
 * 把元素树按 z 顺序展开成叶子元素，并**保留组合整体旋转**：
 *
 * 组合在画布上是「以组合中心为旋转中心」的容器（CSS `rotate(θ)`），子元素仍是
 * 绝对坐标；PPTX 没有组合对象，因此展开时把每个子元素中心依次绕「从内到外」的
 * 组合中心旋转 θ，并把 θ 累加进子元素自身的 `rotation`。这样导出后的几何与画布
 * 上看到的完全一致（90° 组合旋转会正确把子元素搬到旋转后的位置）。
 *
 * 没有旋转的组合仍按原样展开，与旧行为逐字节兼容。
 */
export function flattenElementsForExport(elements: SlideElement[]): LeafSlideElement[] {
  const flat: LeafSlideElement[] = [];
  const visit = (element: SlideElement, ops: RotationOp[]): void => {
    if (element.type === "group") {
      const nextOps =
        element.rotation === 0
          ? ops
          : [...ops, { angle: element.rotation, cx: element.x + element.w / 2, cy: element.y + element.h / 2 }];
      for (const child of [...element.children].sort((a, b) => a.z - b.z)) visit(child, nextOps);
      return;
    }
    if (!ops.length) {
      flat.push(element);
      return;
    }
    let cx = element.x + element.w / 2;
    let cy = element.y + element.h / 2;
    let angle = element.rotation;
    // ops 是「从外到内」，实际渲染是先内后外，因此倒序应用。
    for (let index = ops.length - 1; index >= 0; index -= 1) {
      const op = ops[index];
      const point = rotatePoint(cx, cy, op);
      cx = point.x;
      cy = point.y;
      angle += op.angle;
    }
    flat.push({
      ...element,
      x: Math.round((cx - element.w / 2) * 100) / 100,
      y: Math.round((cy - element.h / 2) * 100) / 100,
      rotation: normalizeRotation(angle),
    } as LeafSlideElement);
  };
  for (const element of [...elements].sort((a, b) => a.z - b.z)) visit(element, []);
  return flat;
}

function addTextElement(
  page: PptxSlideLike,
  element: TextElement,
  theme: DeckContent["theme"],
  hyperlink?: { url: string } | { slide: number },
  pageNumber?: number,
): void {
  const box = elementBox(element);
  const options: Record<string, unknown> = {
    ...box,
    // Batch 5：形状名 = 元素 id，OOXML 后处理据此把 <p:timing> 的 spid 指向正确形状。
    objectName: element.id,
    valign: element.style?.valign ?? "top",
    margin: element.style?.padding ? inch(element.style.padding) : 0,
    fit: "none",
  };
  // Batch 10：占位符元素映射到母版的 title/body 占位符形状（pptxgenjs 会写 <p:ph>，
  // 并让文本继承母版占位符的位置/样式）。
  if (element.placeholder === "title") options.placeholder = PPTX_MASTER_TITLE_PLACEHOLDER;
  else if (element.placeholder === "body") options.placeholder = PPTX_MASTER_BODY_PLACEHOLDER;
  // Batch 11：pptxgenjs 没有通用 footer 占位符（PLACEHOLDER_TYPES 只有 title/body/pic/
  // chart/tbl/media），页脚占位符按普通文本框导出，并在 collectPptxWarnings 里给中文说明。
  if (element.style?.fill) options.fill = { color: pptxColor(element.style.fill) };
  if (element.rotation) options.rotate = Math.round(element.rotation);
  page.addText(textRuns(element, theme, hyperlink, pageNumber), options);
}

/**
 * Batch 12：PPTX 不支持写入 PowerPoint 自动页码域（pptxgenjs 没有 slide number field），
 * 用普通文本框把**当前页码**写到右下角（best-effort）；警告由 `collectPptxWarnings` 给出。
 */
function addPageNumberText(page: PptxSlideLike, pageNumber: number, deck: DeckContent): void {
  const width = deck.size.width;
  const height = deck.size.height;
  const box = { x: inch(Math.max(0, width - 96)), y: inch(Math.max(0, height - 30)), w: inch(84), h: inch(22) };
  page.addText(String(pageNumber), {
    ...box,
    objectName: "heron-slide-number",
    align: "right",
    valign: "middle",
    fontSize: 12,
    color: pptxColor(deck.theme.textColor),
    fit: "none",
    margin: 0,
  });
}

function addShapeElement(
  page: PptxSlideLike,
  element: ShapeElement,
  theme: DeckContent["theme"],
  hyperlink?: { url: string } | { slide: number },
): void {
  const box = elementBox(element);
  const options: Record<string, unknown> = { ...box, objectName: element.id };
  if (hyperlink) options.hyperlink = hyperlink;
  if (element.rotation) options.rotate = Math.round(element.rotation);
  const fill = hexOrUndefined(element.fill);
  if (element.shape === "line") {
    options.line = {
      color: pptxColor(element.stroke, pptxColor(theme.textColor)),
      width: Math.max(1, element.strokeWidth || 2),
    };
  } else {
    options.fill = fill ? { color: fill } : { color: pptxColor(theme.surface), transparency: 100 };
    options.line = element.stroke
      ? { color: pptxColor(element.stroke), width: Math.max(0.5, element.strokeWidth || 1) }
      : { color: pptxColor(element.stroke, "FFFFFF"), transparency: 100 };
  }
  if (element.text && element.shape !== "line") {
    page.addText(element.text, {
      ...options,
      shape: pageShape(element),
      color: pptxColor(element.textColor, fill ? "FFFFFF" : pptxColor(theme.textColor)),
      fontSize: element.fontSize ?? 18,
      fontFace: fontName(theme.fontFamily),
      align: element.align ?? "center",
      valign: "middle",
      ...(element.bold ? { bold: true } : {}),
      ...(element.italic ? { italic: true } : {}),
    });
    return;
  }
  page.addShape(pageShape(element), options);
}

function pageShape(element: ShapeElement): string {
  return SHAPE_MAP[element.shape] ?? "rect";
}

/**
 * 图片裁剪 → HTML 内层图片的百分比框（Round 6）。
 *
 * 元素框显示的是「裁剪后」的区域：可见比例 fx = (100-left-right)/100、
 * fy = (100-top-bottom)/100，因此内层图片按 1/fx、1/fy 放大，并向左上偏移
 * -left/fx、-top/fy，外层 overflow:hidden 裁掉多余部分。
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
    widthPct: roundPx(100 / fx),
    heightPct: roundPx(100 / fy),
    leftPct: roundPx(-crop.left / fx),
    topPct: roundPx(-crop.top / fy),
  };
}

/** 图片蒙版 → CSS（rect 用圆角，rounded 用更大圆角，circle 用 clip-path 圆形）。 */
export function imageMaskStyle(mask: ImageMask | undefined, radius: number): { clipPath?: string; borderRadius?: string } {
  if (mask === "circle") return { clipPath: "circle(50% at 50% 50%)", borderRadius: "50%" };
  if (mask === "rounded") return { borderRadius: `${Math.max(12, radius || 18)}px` };
  return radius ? { borderRadius: `${radius}px` } : {};
}

/**
 * 图片裁剪 → pptxgenjs 的 crop sizing（英寸）。
 *
 * pptxgenjs 的 `sizing:{type:"crop"}` 语义是：`x/y/w/h` 为「原图框架内」的
 * 裁剪矩形（英寸），最终图片块尺寸等于 `w/h`。为了让导出后的图片块仍等于
 * 元素框大小，这里把原图框架放大到 `元素尺寸 / 可见比例`，反推出裁剪矩形，
 * 从而得到与 `crop` 四边百分比完全一致的 `<a:srcRect>`。
 */
export function pptxCropSizing(
  box: { w: number; h: number },
  crop: ImageCrop | undefined,
): { sizing: Record<string, unknown>; w: number; h: number } | undefined {
  if (!crop) return undefined;
  const fx = Math.max(0.1, (100 - crop.left - crop.right) / 100);
  const fy = Math.max(0.1, (100 - crop.top - crop.bottom) / 100);
  const frameW = box.w / fx;
  const frameH = box.h / fy;
  // 不做十进制取整：pptxgenjs 内部按 EMU 取整，保留完整精度才能得到精确的 srcRect 百分比。
  return {
    sizing: {
      type: "crop",
      x: frameW * (crop.left / 100),
      y: frameH * (crop.top / 100),
      w: box.w,
      h: box.h,
    },
    w: frameW,
    h: frameH,
  };
}

function addImageElement(
  page: PptxSlideLike,
  element: ImageElement,
  imageData: string | undefined,
  hyperlink?: { url: string } | { slide: number },
): void {
  const box = elementBox(element);
  if (!imageData) {
    // 地址不可用（网络失败或非白名单协议）时保留占位，避免整份导出失败。
    page.addShape("roundRect", {
      ...box,
      objectName: element.id,
      fill: { color: "E8EEF7" },
      line: { color: "C9D6EA", width: 1 },
      ...(hyperlink ? { hyperlink } : {}),
    });
    return;
  }
  const rounded = element.mask === "circle";
  const cropped = pptxCropSizing(box, element.crop);
  const common = {
    data: imageData,
    x: box.x,
    y: box.y,
    objectName: element.id,
    ...(hyperlink ? { hyperlink } : {}),
    ...(element.opacity < 1 ? { transparency: Math.round((1 - element.opacity) * 100) } : {}),
    ...(rounded ? { rounding: true } : {}),
  };
  if (cropped) {
    // crop sizing：pptgenjs 输出 <a:srcRect>，图片块尺寸仍等于元素框。
    page.addImage({
      ...common,
      w: cropped.w,
      h: cropped.h,
      sizing: cropped.sizing,
    });
    return;
  }
  page.addImage({
    ...common,
    w: box.w,
    h: box.h,
    // rounded / circle 蒙版在 PPTX 里用椭圆 prstGeom 近似（pptxgenjs 的 rounding），
    // 圆角矩形蒙版没有原生对象，导出为直角矩形（见 slides.md 已知限制）。
    sizing: { type: element.fit === "contain" ? "contain" : "cover", w: box.w, h: box.h },
  });
}

function addTableElement(page: PptxSlideLike, element: TableElement, theme: DeckContent["theme"]): void {
  const box = elementBox(element);
  const fontSize = element.style?.fontSize ?? 14;
  const borderColor = pptxColor(element.style?.borderColor, pptxColor(theme.accent2));
  const headerBg = pptxColor(element.style?.headerBg, pptxColor(theme.accent));
  const cellBg = hexOrUndefined(element.style?.cellBg);
  const align = element.style?.align;
  // Batch 4：合并单元格。pptxgenjs 用 cell.options.rowspan/colspan 表达合并，
  // 被覆盖的格子从行数组里省略（它会自动插入 vMerge/hMerge 占位格）。
  const plan = tableExportPlan(element.rows, element.merges);
  const rows = plan.grid.map((row) =>
    row
      .filter((cell): cell is TableExportCell => cell !== null)
      .map((cell) => ({
        text: cell.text,
        options: {
          fontSize,
          color: cell.row === 0 && element.header ? "FFFFFF" : pptxColor(theme.textColor),
          fill: cell.row === 0 && element.header ? { color: headerBg } : cellBg ? { color: cellBg } : undefined,
          bold: cell.row === 0 && element.header,
          align: align ?? "left",
          valign: "middle",
          border: { type: "solid", pt: 1, color: borderColor },
          ...(cell.colspan > 1 ? { colspan: cell.colspan } : {}),
          ...(cell.rowspan > 1 ? { rowspan: cell.rowspan } : {}),
        },
      })),
  );
  if (!rows.length) return;
  const columns = Math.max(1, plan.columns);
  const colW = Array.from({ length: columns }, () => Math.round((box.w / columns) * 10_000) / 10_000);
  if (element.colWidths?.length) {
    const total = element.colWidths.slice(0, columns).reduce((sum, value) => sum + value, 0) || 1;
    for (let index = 0; index < columns; index += 1) {
      const weight = element.colWidths[index] ?? total / columns;
      colW[index] = Math.round((box.w * (weight / total)) * 10_000) / 10_000;
    }
  }
  page.addTable(rows, {
    ...box,
    objectName: element.id,
    colW,
    border: { type: "solid", pt: 1, color: borderColor },
    autoPage: false,
    valign: "middle",
  });
}

/** 导出用的表格单元格（null = 被合并区域覆盖，不渲染）。 */
export interface TableExportCell {
  row: number;
  column: number;
  text: string;
  rowspan: number;
  colspan: number;
}

export interface TableExportPlan {
  columns: number;
  rows: number;
  grid: Array<Array<TableExportCell | null>>;
}

/**
 * 把 `rows + merges` 展开成「锚点 + null 占位」的导出网格（PPTX / HTML 共用语义）：
 * 锚点格带 rowspan/colspan，被覆盖的格子为 null；无 merges 时与旧行为完全一致。
 */
export function tableExportPlan(rows: string[][], merges: TableMerge[] | undefined): TableExportPlan {
  const rowCount = rows.length;
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const covered = new Set<string>();
  const anchors = new Map<string, TableMerge>();
  for (const merge of merges ?? []) {
    for (let row = merge.r; row < merge.r + merge.rowspan; row += 1) {
      for (let column = merge.c; column < merge.c + merge.colspan; column += 1) {
        if (row === merge.r && column === merge.c) anchors.set(`${row}:${column}`, merge);
        else covered.add(`${row}:${column}`);
      }
    }
  }
  const grid: Array<Array<TableExportCell | null>> = [];
  for (let row = 0; row < rowCount; row += 1) {
    const line: Array<TableExportCell | null> = [];
    for (let column = 0; column < columns; column += 1) {
      const key = `${row}:${column}`;
      if (covered.has(key)) {
        line.push(null);
        continue;
      }
      const merge = anchors.get(key);
      line.push({
        row,
        column,
        text: rows[row]?.[column] ?? "",
        rowspan: merge?.rowspan ?? 1,
        colspan: merge?.colspan ?? 1,
      });
    }
    grid.push(line);
  }
  return { columns, rows: rowCount, grid };
}

/**
 * 图表类型 → pptxgenjs ChartType（Batch 2）。
 *
 * pptxgenjs 4 原生支持 scatter / radar；**没有组合图（柱+线）原生对象**，
 * 因此 `combo` 导出为柱状图并返回中文警告（HTTP 导出响应头与文档中说明）。
 */
export const PPTX_CHART_MAP: Readonly<Record<Exclude<ChartType, "combo">, string>> = {
  bar: "bar",
  line: "line",
  pie: "pie",
  area: "area",
  scatter: "scatter",
  radar: "radar",
};

export function pptxChartMapping(chartType: ChartType): { type: string; warning?: string } {
  if (chartType === "combo") {
    return {
      type: "bar",
      warning: `组合图（柱+线）没有 PowerPoint 原生对象，已降级为柱状图；折线系列请改用「折线图」或拆分为两个图表`,
    };
  }
  return { type: PPTX_CHART_MAP[chartType] ?? "bar" };
}

function pageChartType(chartTypes: Record<string, string>, chartType: ChartType): string {
  const mapped = chartTypes[chartType] ?? "";
  return mapped || pptxChartMapping(chartType).type;
}

/**
 * 导出时会被降级、需要提示用户的项（去重、含中文说明；HTTP 用 `x-office-warnings` 返回）。
 *
 * Batch 5 起切换 / 元素动画 / 分节都会真实写入 PPTX（见 `pptx-post.ts`），这里只保留
 * **无法写入**的项：组合图降级、组合级动画（导出时组合会展开为独立元素）。
 */
export function collectPptxWarnings(deck: DeckContent): string[] {
  const warnings = new Set<string>();
  let groupAnimations = 0;
  let unsupportedLinks = 0;
  let footerPlaceholders = 0;
  // Batch 12：页脚 {page} 变量与页码显示（PPTX 只能写普通文本，不是自动域）。
  let footerPageTokens = 0;
  const showSlideNumbers = deckShowSlideNumbers(deck);
  for (const slide of deck.slides) {
    for (const element of slide.elements) {
      if (element.type === "group" && element.animation) groupAnimations += 1;
      // Batch 10：PPTX 只支持文本/形状/图片的元素级超链接；表格/图表/组合降级为 warning。
      if (element.link && (element.type === "table" || element.type === "chart" || element.type === "group")) {
        unsupportedLinks += 1;
      }
      // Batch 11：页脚占位符无法映射到 PowerPoint 母版页脚占位符。
      if (element.type === "text" && element.placeholder === "footer") {
        footerPlaceholders += 1;
        if (element.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.text.includes(PAGE_NUMBER_TOKEN)))) {
          footerPageTokens += 1;
        }
      }
    }
    for (const element of flattenElementsForExport(slide.elements)) {
      if (element.type === "chart") {
        const mapping = pptxChartMapping(element.chartType);
        if (mapping.warning) warnings.add(mapping.warning);
      }
    }
  }
  if (groupAnimations) {
    warnings.add(
      `组合元素的动画不会写入 PPTX（组合导出时会展开为独立元素，共 ${groupAnimations} 处）；如需动画请取消组合后为子元素单独设置`,
    );
  }
  if (unsupportedLinks) {
    warnings.add(
      `表格 / 图表 / 组合元素的超链接不会写入 PPTX（PowerPoint 不支持这些对象的元素级链接，共 ${unsupportedLinks} 处；链接仍保留在在线演示中）`,
    );
  }
  if (footerPlaceholders) {
    warnings.add(
      `布局页脚占位符无法写入 PowerPoint 母版页脚占位符（pptxgenjs 不支持 ftr 占位符），已按普通文本框导出（共 ${footerPlaceholders} 处；如需母版页脚请在 PowerPoint 中手动设置）`,
    );
  }
  if (footerPageTokens) {
    warnings.add(
      `页脚中的 {page} 已替换为导出时的当前页码（共 ${footerPageTokens} 处，普通文本；增删页后需重新导出）`,
    );
  }
  if (showSlideNumbers) {
    warnings.add(
      `PowerPoint 不支持通过导出写入自动页码域，已按普通文本把当前页码写进每页右下角（共 ${deck.slides.length} 页；增删页后需重新导出，如需自动页码请在 PowerPoint 中手动插入）`,
    );
  }
  // Batch 15：自定义版式在 PPTX 里映射到 base 版式的母版（PowerPoint 母版 / 版式不保留自定义版式）。
  if (deck.customLayouts && Object.keys(deck.customLayouts).length) {
    const usage = new Map<string, number>();
    for (const slide of deck.slides) {
      if (slide.layout.startsWith("custom:")) usage.set(slide.layout, (usage.get(slide.layout) ?? 0) + 1);
    }
    if (usage.size) {
      const detail = [...usage.entries()]
        .map(([key, count]) => {
          const custom = deck.customLayouts?.[key];
          if (!custom) return "";
          return `「${custom.name}」→「${LAYOUT_LABELS[custom.base] ?? custom.base}」${count} 页`;
        })
        .filter(Boolean)
        .join("；");
      warnings.add(
        `自定义版式在 PPTX 中会映射为基础版式导出（PowerPoint 母版不保留自定义版式：${detail}）；如需在 PowerPoint 中保留版式差异，请把样式物化到页面元素或导出 HTML`,
      );
    }
  }
  return [...warnings];
}

function addChartElement(page: PptxSlideLike, element: ChartElement, theme: DeckContent["theme"], pptxChartType: string): void {
  const box = elementBox(element);
  const series = element.data.series.length
    ? element.data.series.map((entry) => ({
        name: entry.name,
        labels: element.data.labels,
        values: entry.values,
      }))
    : [{ name: "系列 1", labels: element.data.labels, values: element.data.labels.map(() => 0) }];
  // Batch 4：pptxgenjs 的散点图要求 data[0] 是 X 轴数值、后续才是 Y 系列；
  // 之前按折线数据传入会被静默忽略（导出的 PPTX 里没有 c:ser）。这里做格式转换。
  const data =
    element.chartType === "scatter"
      ? [
          {
            name: "X 轴",
            values: element.data.labels.map((label, index) => {
              const parsed = Number(label);
              return Number.isFinite(parsed) ? parsed : index + 1;
            }),
          },
          ...element.data.series.map((entry) => ({ name: entry.name, values: entry.values })),
        ]
      : series;
  const fallbackColors = [theme.accent, theme.accent2, "#8B5CF6", "#F59E0B", "#10B981", "#EF4444"];
  const chartColors = (element.colors?.length ? element.colors : element.data.series.map((series) => series.color ?? "")).map(
    (color, index) => pptxColor(color || fallbackColors[index % fallbackColors.length], pptxColor(fallbackColors[index % fallbackColors.length])),
  );
  const showLegend = element.legend ?? element.data.series.length > 1;
  page.addChart(
    pptxChartType,
    data,
    {
      ...box,
      objectName: element.id,
      chartColors,
      showLegend,
      legendPos: "b",
      legendColor: pptxColor(theme.textColor),
      showTitle: Boolean(element.title),
      title: element.title ?? "",
      titleColor: pptxColor(theme.textColor),
      titleFontSize: 16,
      showValue: element.dataLabels === true,
      dataLabelColor: pptxColor(theme.textColor),
      ...(element.xAxisTitle ? { showCatAxisTitle: true, catAxisTitle: element.xAxisTitle, catAxisTitleColor: pptxColor(theme.textColor) } : {}),
      ...(element.yAxisTitle ? { showValAxisTitle: true, valAxisTitle: element.yAxisTitle, valAxisTitleColor: pptxColor(theme.textColor) } : {}),
      catAxisLabelColor: pptxColor(theme.textColor),
      valAxisLabelColor: pptxColor(theme.textColor),
      valGridLine: { color: "D9E1EC", style: "dash" },
      border: { color: "D9E1EC", pt: 1 },
    },
  );
}

/**
 * 页面背景：页面自己的背景优先，其次是布局（母版）背景，最后回退主题背景。
 * Round 6 起母版背景会真正写入每一页（PPTX `<p:bg>` / HTML `.canvas`）。
 */
function applyBackground(
  page: PptxSlideLike,
  background: SlideBackground | undefined,
  theme: DeckContent["theme"],
  imageData?: string,
): void {
  if (background?.type === "image" && imageData) {
    page.background = { data: imageData };
    return;
  }
  if (background?.type === "gradient") {
    // PowerPoint 背景渐变需要 XML 才能精确表达；这里取第一个颜色作为纯色底，
    // 保证导出一定能打开。前端的渐变预览仍是完整的。
    page.background = { color: pptxColor(background.value, pptxColor(theme.background)) };
    return;
  }
  if (background?.type === "color") {
    page.background = { color: pptxColor(background.value, pptxColor(theme.background)) };
    return;
  }
  page.background = { color: pptxColor(theme.background, "FFFFFF") };
}

/**
 * 画布像素 → pptxgenjs 自定义版式（英寸）。这里不做「保留 4 位小数」的取整，
 * 960px 正好 13.333…in = 12192000 EMU，与 PowerPoint LAYOUT_WIDE 完全一致。
 */
export function pptxLayoutOf(size: DeckSize): { name: string; width: number; height: number } {
  const normalized = normalizeSize(size);
  return {
    name: `HERON_${normalized.width}x${normalized.height}`,
    width: normalized.width / PX_PER_INCH,
    height: normalized.height / PX_PER_INCH,
  };
}

// ------------------------------------------------- PPTX 母版（Batch 2 / Round 7）

/** PPTX 母版占位符的 shape name（幻灯片里 `placeholder` 选项按 name 匹配并继承位置）。 */
export const PPTX_MASTER_TITLE_PLACEHOLDER = "HERON_TITLE";
export const PPTX_MASTER_BODY_PLACEHOLDER = "HERON_BODY";

/** 一个被使用的版式在 PPTX 中的母版定义（由 `pptxMasterPlan` 计算）。 */
export interface PptxMasterPlan {
  layout: SlideLayout;
  /** pptxgenjs `defineSlideMaster` 的唯一 name，也是 slide 的 `masterName`。 */
  name: string;
  background?: SlideBackground;
  titleStyle?: LayoutTitleStyle;
  bodyStyle?: LayoutBodyStyle;
  /** 布局强调色：用于标题占位符文字颜色（未显式设置标题颜色时）。 */
  accentColor?: string;
  /** Batch 10：版式自定义占位符位置尺寸（设计画布 px）；缺省用内置默认占位符。 */
  placeholders?: SlideLayoutPlaceholders;
}

/**
 * 计算需要导出为母版的版式：只要 deck 配置了任意布局样式，或存在带占位符标记的元素
 * （Batch 10：让占位符内容映射到 PowerPoint 的 title/body 占位符形状），就为**每个被使用的
 * 版式**生成母版（未单独配置的版式使用主题默认的占位符样式）；两者都没有时返回空数组，
 * buildPptx 退回旧的逐页背景写法（完全兼容）。
 */
export function pptxMasterPlan(deck: DeckContent): PptxMasterPlan[] {
  const hasLayoutStyles = Boolean(deck.layouts && Object.keys(deck.layouts).length);
  const hasPlaceholders = deck.slides.some((slide) =>
    slide.elements.some((element) => element.type === "text" && Boolean(element.placeholder)),
  );
  // Batch 15：自定义版式会映射到 base 版式的母版（PowerPoint 母版不保留自定义版式）。
  const hasCustomLayouts = Object.keys(deck.customLayouts ?? {}).length > 0;
  if (!hasLayoutStyles && !hasPlaceholders && !hasCustomLayouts) return [];
  const used = new Set<SlideLayout>(
    deck.slides.map((slide) => layoutBaseOf(deck.customLayouts, slide.layout)),
  );
  const plans: PptxMasterPlan[] = [];
  for (const layout of SLIDE_LAYOUTS) {
    if (!used.has(layout)) continue;
    const style = deck.layouts?.[layout] ?? {};
    plans.push({
      layout,
      name: `HERON_MASTER_${layout}`,
      ...(style.background ? { background: style.background } : {}),
      ...(style.titleStyle ? { titleStyle: style.titleStyle } : {}),
      ...(style.bodyStyle ? { bodyStyle: style.bodyStyle } : {}),
      ...(style.accentColor ? { accentColor: style.accentColor } : {}),
      ...(style.placeholders ? { placeholders: style.placeholders } : {}),
    });
  }
  return plans;
}

/** 母版形状尺寸（按画布等比，单位 px；调用方再换算成英寸）。 */
export function masterPlaceholderBoxes(size: DeckSize): {
  title: { x: number; y: number; w: number; h: number };
  body: { x: number; y: number; w: number; h: number };
} {
  const normalized = normalizeSize(size);
  return {
    title: {
      x: Math.round(normalized.width * 0.075),
      y: Math.round(normalized.height * 0.06),
      w: Math.round(normalized.width * 0.85),
      h: Math.round(normalized.height * 0.16),
    },
    body: {
      x: Math.round(normalized.width * 0.075),
      y: Math.round(normalized.height * 0.28),
      w: Math.round(normalized.width * 0.85),
      h: Math.round(normalized.height * 0.6),
    },
  };
}

/** 把一个母版 plan 转成 `defineSlideMaster` 的 props（纯函数，便于测试）。 */
export function pptxMasterDefinition(
  master: PptxMasterPlan,
  deck: Pick<DeckContent, "size" | "theme">,
): Record<string, unknown> {
  // Batch 10：母版占位符几何优先用该版式的自定义占位符（未配置时为版式内置默认框），
  // 与页面上的占位符元素几何一致，PowerPoint 里文本占位符能正确继承位置。
  const plan = effectiveLayoutPlaceholders(master.layout, master.placeholders);
  const boxes = {
    title: scalePlaceholderBox(plan.title, normalizeSize(deck.size)),
    body: scalePlaceholderBox(plan.body, normalizeSize(deck.size)),
  };
  const title = master.titleStyle ?? {};
  const body = master.bodyStyle ?? {};
  const titleColor = title.color ?? master.accentColor ?? deck.theme.textColor;
  const bodyColor = body.color ?? deck.theme.textColor;
  const background: Record<string, unknown> | undefined =
    master.background?.type === "color" || master.background?.type === "gradient"
      ? { color: pptxColor(master.background.value, pptxColor(deck.theme.background)) }
      : undefined;
  return {
    title: master.name,
    ...(background ? { background } : {}),
    objects: [
      {
        placeholder: {
          options: {
            name: PPTX_MASTER_TITLE_PLACEHOLDER,
            type: "title",
            x: inch(boxes.title.x),
            y: inch(boxes.title.y),
            w: inch(boxes.title.w),
            h: inch(boxes.title.h),
            fontSize: title.fontSize ?? 40,
            bold: title.bold ?? true,
            align: title.align ?? "left",
            color: pptxColor(titleColor),
            valign: "middle",
          },
          text: "",
        },
      },
      {
        placeholder: {
          options: {
            name: PPTX_MASTER_BODY_PLACEHOLDER,
            type: "body",
            x: inch(boxes.body.x),
            y: inch(boxes.body.y),
            w: inch(boxes.body.w),
            h: inch(boxes.body.h),
            fontSize: body.fontSize ?? 20,
            align: body.align ?? "left",
            color: pptxColor(bodyColor),
            valign: "top",
          },
          text: "",
        },
      },
    ],
  };
}

/** buildPptx 的可选参数（向后兼容：旧调用不传也能工作）。 */
export interface PptxBuildOptions {
  /**
   * 收集导出过程中的警告（组合图降级、组合动画跳过、后处理回退…）。
   * 传入后会被原地 push，供 HTTP `x-office-warnings` / Agent 返回使用。
   */
  warnings?: string[];
  /** 是否写入 PPTX 切换 + 元素动画（Batch 5，默认 true）。 */
  includeAnimations?: boolean;
  /** 是否写入 PowerPoint 分节（Batch 5，默认 true）。 */
  includeSections?: boolean;
}

/**
 * 生成 PPTX。`title` 同时写进文件元数据；返回 Node Buffer（zip 以 PK 开头）。
 *
 * **Batch 5（v0.20.0）**：pptxgenjs 写完后调用 `pptx-post.ts` 做 OOXML 后处理——
 * 页面切换写成 `<p:transition>`、元素动画写成 `<p:timing>` 标准时间树、分节写成
 * `p14:sectionLst`。后处理失败时自动回退原始 buffer 并写入 warning（导出不受影响）；
 * 没有动画/切换/分节的旧 deck 完全跳过重写，输出与旧版本一致。
 * HTML 导出仍会真实播放同样的动画（见 `buildHtml`）。
 * 组合元素在导出时按 z 顺序展开成独立元素，视觉与画布一致（组合旋转不参与展开）。
 */
export async function buildPptx(deck: DeckContent, title: string, options: PptxBuildOptions = {}): Promise<Buffer> {
  const pptx = new PptxGenJS();
  const layout = pptxLayoutOf(deck.size);
  pptx.defineLayout(layout);
  pptx.layout = layout.name;
  pptx.author = "Heron";
  pptx.company = "Heron";
  pptx.subject = title;
  pptx.title = title;
  pptx.theme = {
    headFontFace: fontName(deck.theme.fontFamily),
    bodyFontFace: fontName(deck.theme.fontFamily),
    lang: "zh-CN",
  };

  // Batch 2：为「被使用且配置了布局样式」的版式定义 PowerPoint 母版（背景 +
  // 标题/正文占位符样式 + 强调色），幻灯片通过 masterName 引用；没有布局自定义
  // 时 masterPlans 为空，逐页背景写法与旧版本完全一致（兼容性兜底）。
  const masterPlans = pptxMasterPlan(deck);
  const masterNames = new Map<SlideLayout, string>();
  for (const master of masterPlans) {
    const definition = pptxMasterDefinition(master, deck);
    // 母版背景是图片时先取到 data URL，失败则退化为主题纯色（不让导出整体失败）。
    if (master.background?.type === "image") {
      const imageData = await resolveImageData(master.background.value);
      definition.background = imageData ? { data: imageData } : { color: pptxColor(deck.theme.background) };
    }
    pptx.defineSlideMaster(definition);
    masterNames.set(master.layout, master.name);
  }

  const slideIds = deck.slides.map((slide) => slide.id);
  const showSlideNumbers = deckShowSlideNumbers(deck);
  for (const [pageIndex, slide] of deck.slides.entries()) {
    // Batch 15：自定义版式映射到 base 版式的母版（导出后 PowerPoint 里是基础版式）。
    const baseLayout = layoutBaseOf(deck.customLayouts, slide.layout);
    const masterName = masterNames.get(baseLayout);
    const page = masterName ? pptx.addSlide({ masterName }) : pptx.addSlide();
    // Round 6 / Batch 2：页面背景 → 布局（母版）背景 → 主题背景。
    // 母版已提供布局背景时仍写一份页面背景：PowerPoint 页面背景优先，保证旧版
    // 本回读与第三方工具渲染结果一致（见 docs/office-suite/slides.md 已知限制）。
    const background = resolveSlideBackground(deck, slide);
    let backgroundImage: string | undefined;
    if (background?.type === "image") backgroundImage = await resolveImageData(background.value);
    applyBackground(page, background, deck.theme, backgroundImage);

    // Batch 12：页码按 deck 页序（PPTX 始终包含隐藏页，PowerPoint 隐藏页不占显示页码）。
    const pageNumber = slidePageNumber(deck, pageIndex);
    for (const element of flattenElementsForExport(slide.elements)) {
      // Batch 10：url / 跳页链接 → pptxgenjs hyperlink（文本/形状/图片原生写入）。
      const hyperlink = pptxHyperlink(element.link, slideIds);
      switch (element.type) {
        case "text":
          addTextElement(page, element, deck.theme, hyperlink, pageNumber);
          break;
        case "shape":
          addShapeElement(page, element, deck.theme, hyperlink);
          break;
        case "image":
          addImageElement(page, element, await resolveImageData(element.src), hyperlink);
          break;
        case "table":
          addTableElement(page, element, deck.theme);
          break;
        case "chart":
          addChartElement(page, element, deck.theme, pageChartType(pptx.ChartType, element.chartType));
          break;
        default:
          break;
      }
    }
    if (showSlideNumbers) addPageNumberText(page, pageNumber, deck);
    if (slide.notes.trim()) page.addNotes(slide.notes.trim());
  }

  const output = await pptx.write({ outputType: "nodebuffer" });
  const buffer =
    typeof output === "string" ? Buffer.from(output, "binary") : output instanceof Uint8Array ? Buffer.from(output) : Buffer.from(output as ArrayBuffer);
  // Batch 5：OOXML 后处理（切换 / 元素动画 / 分节）。没有任何可写数据时原样返回。
  const post = postProcessPptx(buffer, deck, {
    transitions: options.includeAnimations !== false,
    animations: options.includeAnimations !== false,
    sections: options.includeSections !== false,
  });
  if (post.warnings.length) options.warnings?.push(...post.warnings);
  return post.buffer;
}

// ---------------------------------------------------------------- HTML 导出

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function styleValue(value: string): string {
  // 颜色/渐变来自白名单校验，这里再做一层属性上下文转义。
  return escapeAttr(value);
}

// ------------------------------------------------- HTML 导出：元素动画

/** 一个顶层元素在 HTML 导出时间轴上的位置。 */
export interface HtmlAnimationTiming {
  type: AnimationType;
  direction?: AnimationDirection;
  /** 语义分组：进入 → 强调 → 退出（同组内按 order）。 */
  group: AnimationGroup;
  order: number;
  /** Batch 14：`after` 上一动画结束后开始 / `with` 与上一动画同时开始。 */
  startMode: AnimationStartMode;
  durationMs: number;
  /** 相对「该页进入视口」的起始毫秒数（已按 startMode 换算成**最终绝对时间**）。 */
  startMs: number;
}

/** 分组播放顺序：进入（0）→ 强调（1）→ 退出（2）。 */
export const ANIMATION_GROUP_RANK: Record<AnimationGroup, number> = { enter: 0, emphasis: 1, exit: 2 };

/**
 * 计算一页的动画时间轴（与前端 `animation.ts` 的 `playbackPlan` / 服务端
 * `animationPlaybackPlan` 同一语义）：
 * - 先按语义分组（进入 → 强调 → 退出），组内按 `order` 升序；
 * - `startMode:"after"`（默认）→ `start = 上一项结束 + delayMs`；
 * - `startMode:"with"` → `start = 上一项开始 + delayMs`（与上一动画同时，可重叠）；
 * - HTML 的 CSS `animation-delay` 使用这里换算出的**绝对开始时间**，因此混合
 *   「同时 / 之后」仍按最终时间轴播放。
 * 组合只对整个组合生效：children 上的 animation 不参与时间轴。
 */
export function htmlAnimationTimeline(elements: SlideElement[]): Map<string, HtmlAnimationTiming> {
  const plan = animationPlaybackPlan(elements);
  const timeline = new Map<string, HtmlAnimationTiming>();
  for (const step of plan.steps) {
    timeline.set(step.elementId, {
      type: step.type,
      ...(step.direction ? { direction: step.direction } : {}),
      group: step.group,
      order: step.order,
      startMode: step.startMode,
      durationMs: step.durationMs,
      startMs: step.startMs,
    });
  }
  return timeline;
}

/** 元素的动画 class（纯 CSS keyframes 触发，方向通过 class 设置 CSS 变量）。 */
export function htmlAnimationClass(timing: HtmlAnimationTiming): string {
  const type = timing.type;
  if (type === "fade") return "anim anim-fade";
  if (type === "zoomIn") return "anim anim-zoom";
  if (type === "pulse" || type === "grow" || type === "turn" || type === "color") return `anim anim-emphasis-${type}`;
  if (type === "exitFade" || type === "exitZoom") return `anim anim-${type === "exitFade" ? "exit-fade" : "exit-zoom"}`;
  if (type === "exitSlide") {
    const direction = timing.direction ?? "right";
    return `anim anim-exit-slide from-${direction}`;
  }
  const direction = timing.direction ?? (type === "slideIn" ? "left" : "up");
  return `anim anim-${type === "slideIn" ? "slide-in" : "fly-in"} from-${direction}`;
}

/** 动画元素的 `data-*` 标记（测试/调试可读；不影响渲染）。 */
function htmlAnimationAttrs(timing: HtmlAnimationTiming | undefined): string {
  if (!timing) return "";
  return ` data-animation="${timing.type}" data-animation-group="${timing.group}" data-animation-order="${timing.order}" data-animation-start-mode="${timing.startMode}" data-animation-duration="${timing.durationMs}" data-animation-delay="${timing.startMs}"`;
}

function htmlRuns(paragraph: TextParagraph): string {
  const content = paragraph.runs
    .map((run) => {
      const styles: string[] = [];
      if (run.bold) styles.push("font-weight:700");
      if (run.italic) styles.push("font-style:italic");
      if (run.underline) styles.push("text-decoration:underline");
      if (run.strike) styles.push("text-decoration:line-through");
      if (run.color) styles.push(`color:${styleValue(run.color)}`);
      if (run.size) styles.push(`font-size:${run.size}px`);
      if (run.font) styles.push(`font-family:${styleValue(run.font)}`);
      const inner = escapeHtml(run.text).replace(/\n/g, "<br/>");
      const body = run.link
        ? `<a href="${escapeAttr(run.link)}" style="color:inherit" rel="noreferrer noopener">${inner}</a>`
        : inner;
      return styles.length ? `<span style="${styles.join(";")}">${body}</span>` : body;
    })
    .join("");
  const pStyles: string[] = [];
  if (paragraph.align) pStyles.push(`text-align:${paragraph.align}`);
  if (paragraph.level) pStyles.push(`padding-left:${paragraph.level * 24}px`);
  if (paragraph.spaceAfter !== undefined) pStyles.push(`margin-bottom:${paragraph.spaceAfter}px`);
  if (paragraph.lineHeight !== undefined) pStyles.push(`line-height:${paragraph.lineHeight}`);
  const bullet = paragraph.bullet ? '<span style="margin-right:8px">•</span>' : "";
  return `<p style="${pStyles.join(";")}">${bullet}${content || "&nbsp;"}</p>`;
}

/** 多边形形状的 clip-path（100×100 百分比坐标，与前端 `shapes.ts` 同一套几何）。 */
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
function starClipPath(points: number, innerRatio: number): string {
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

/** 曲线/复合形状 → SVG path（100×100 viewBox，`preserveAspectRatio="none"` 拉伸）。 */
export const SHAPE_SVG_PATHS: Partial<Record<ShapeKind, Array<{ d: string; fillRule?: "evenodd" }>>> = {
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

/** 形状的圆角（CSS）：圆角矩形 / 结束符 / 椭圆。 */
export function shapeBorderRadius(kind: ShapeKind, radius: number): string | undefined {
  if (kind === "ellipse") return "50%";
  if (kind === "roundRect") return `${radius || 12}px`;
  if (kind === "flowTerminator") return "999px";
  return undefined;
}

function htmlShapeTextMarkup(element: ShapeElement, theme: DeckContent["theme"]): string {
  if (!element.text || element.shape === "line") return "";
  const defaultColor = element.fill ? "#ffffff" : theme.textColor;
  const color = styleValue(element.textColor ?? defaultColor);
  const size = element.fontSize ?? 18;
  const align = element.align ?? "center";
  const weight = element.bold ? "font-weight:700;" : "";
  const italic = element.italic ? "font-style:italic;" : "";
  const inner = escapeHtml(element.text).replace(/\r?\n/g, "<br/>");
  return `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:${align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center"};padding:8px 12px;box-sizing:border-box;text-align:${align};color:${color};font-size:${size}px;font-family:${styleValue(theme.fontFamily)};${weight}${italic}line-height:1.35;white-space:pre-wrap;overflow-wrap:anywhere;pointer-events:none">${inner}</div>`;
}

function htmlShapeMarkup(element: ShapeElement, base: string, classAttr: string, dataAttrs: string, theme: DeckContent["theme"]): string {
  const fill = element.shape === "line" ? element.stroke ?? theme.textColor : element.fill ?? theme.surface;
  const border =
    element.stroke && element.shape !== "line"
      ? `border:${Math.max(1, element.strokeWidth)}px solid ${styleValue(element.stroke)};`
      : "";
  const textOverlay = htmlShapeTextMarkup(element, theme);
  const svgPaths = SHAPE_SVG_PATHS[element.shape];
  if (svgPaths) {
    const paths = svgPaths
      .map((path) => `<path d="${path.d}"${path.fillRule ? ` fill-rule="${path.fillRule}"` : ""} fill="${styleValue(fill)}"${element.stroke ? ` stroke="${styleValue(element.stroke)}" stroke-width="${Math.max(1, element.strokeWidth)}" vector-effect="non-scaling-stroke"` : ""}/>`)
      .join("");
    return `<div${classAttr}${dataAttrs} style="${base}overflow:hidden"><svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;display:block">${paths}</svg>${textOverlay}</div>`;
  }
  const clip = SHAPE_CLIP_PATHS[element.shape];
  const radius = shapeBorderRadius(element.shape, element.radius);
  if (textOverlay && clip) {
    return `<div${classAttr}${dataAttrs} style="${base}overflow:hidden"><div style="position:absolute;inset:0;background:${styleValue(fill)};clip-path:${clip};${border}"></div>${textOverlay}</div>`;
  }
  return `<div${classAttr}${dataAttrs} style="${base}background:${styleValue(fill)};${clip ? `clip-path:${clip};` : ""}${radius ? `border-radius:${radius};` : ""}${border}${textOverlay ? "overflow:hidden;" : ""}">${textOverlay}</div>`;
}

function htmlElement(
  element: SlideElement,
  theme: DeckContent["theme"],
  offsetX = 0,
  offsetY = 0,
  animation?: HtmlAnimationTiming,
): string {
  const animationClass = animation ? htmlAnimationClass(animation) : "";
  const classAttr = animationClass ? ` class="${animationClass}"` : "";
  const animationStyle = animation
    ? `--anim-rot:${element.rotation}deg;animation-duration:${animation.durationMs}ms;animation-delay:${animation.startMs}ms;`
    : "";
  const dataAttrs = htmlAnimationAttrs(animation);
  const base = `position:absolute;left:${roundPx(element.x - offsetX)}px;top:${roundPx(element.y - offsetY)}px;width:${roundPx(element.w)}px;height:${roundPx(element.h)}px;transform:rotate(${element.rotation}deg);z-index:${element.z + 1};box-sizing:border-box;${animationStyle}`;
  switch (element.type) {
    case "group": {
      const children = [...element.children]
        .sort((a, b) => a.z - b.z)
        .map((child) => htmlElement(child, theme, element.x, element.y))
        .join("");
      return `<div class="el-group${animationClass ? ` ${animationClass}` : ""}"${dataAttrs} style="${base}overflow:visible">${children}</div>`;
    }
    case "text": {
      const fill = element.style?.fill ? `background:${styleValue(element.style.fill)};` : "";
      const padding = `padding:${element.style?.padding ?? 0}px;`;
      const align = element.style?.valign
        ? `display:flex;flex-direction:column;justify-content:${element.style.valign === "middle" ? "center" : element.style.valign === "bottom" ? "flex-end" : "flex-start"};`
        : "";
      return `<div${classAttr}${dataAttrs} style="${base}${fill}${padding}${align}font-family:${styleValue(theme.fontFamily)};color:${styleValue(theme.textColor)};overflow:hidden">${element.paragraphs.map(htmlRuns).join("")}</div>`;
    }
    case "shape": {
      return htmlShapeMarkup(element, base, classAttr, dataAttrs, theme);
    }
    case "image": {
      const mask = imageMaskStyle(element.mask, element.radius);
      const maskCss = `${mask.borderRadius ? `border-radius:${mask.borderRadius};` : ""}${mask.clipPath ? `clip-path:${mask.clipPath};` : ""}`;
      if (!element.src) {
        return `<div${classAttr}${dataAttrs} style="${base}${maskCss}background:${styleValue(theme.surface)};border:1px dashed ${styleValue(theme.accent2)};display:flex;align-items:center;justify-content:center;color:${styleValue(theme.accent)};font-size:14px">图片占位</div>`;
      }
      const frame = imageCropFrame(element.crop);
      if (!element.crop) {
        return `<img src="${escapeAttr(element.src)}" alt=""${classAttr}${dataAttrs} style="${base}${maskCss}object-fit:${element.fit === "contain" ? "contain" : "cover"};opacity:${element.opacity}" />`;
      }
      // 有裁剪：外层负责定位/蒙版/裁剪溢出，内层图片按百分比放大并偏移。
      const inner = `position:absolute;left:${frame.leftPct}%;top:${frame.topPct}%;width:${frame.widthPct}%;height:${frame.heightPct}%;object-fit:${element.fit === "contain" ? "contain" : "cover"};opacity:${element.opacity};max-width:none;display:block`;
      return `<div${classAttr}${dataAttrs} style="${base}${maskCss}overflow:hidden"><img src="${escapeAttr(element.src)}" alt="" style="${inner}" /></div>`;
    }
    case "table": {
      const fontSize = element.style?.fontSize ?? 14;
      const borderColor = element.style?.borderColor ?? theme.accent2;
      const headBg = element.style?.headerBg ?? theme.accent;
      const cellBg = element.style?.cellBg;
      const align = element.style?.align;
      // Batch 4：合并单元格输出原生 colspan/rowspan（被覆盖的单元格不渲染）。
      const plan = tableExportPlan(element.rows, element.merges);
      const rows = plan.grid
        .map((row) => {
          const cells = row
            .map((cell) => {
              if (!cell) return "";
              const isHeader = element.header && cell.row === 0;
              const span = `${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ""}${cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ""}`;
              return `<td${span} style="border:1px solid ${styleValue(borderColor)};padding:8px 10px;font-size:${fontSize}px;${align ? `text-align:${align};` : ""}${isHeader ? `font-weight:600;background:${styleValue(headBg)};color:#fff;` : cellBg ? `background:${styleValue(cellBg)};` : ""}">${escapeHtml(cell.text)}</td>`;
            })
            .join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      return `<table${classAttr}${dataAttrs} data-merges="${(element.merges ?? []).length}" style="${base}border-collapse:collapse;table-layout:fixed;background:${styleValue(theme.surface)}">${rows}</table>`;
    }
    case "chart": {
      const fallback = [theme.accent, theme.accent2, "#8B5CF6", "#F59E0B", "#10B981", "#EF4444"];
      const series = element.data.series;
      const showLegend = element.legend ?? series.length > 1;
      const legend = showLegend && series.length
        ? `<div style="display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:${styleValue(theme.textColor)};margin-top:2px">${series
            .map(
              (entry, index) =>
                `<span style="display:inline-flex;align-items:center;gap:4px"><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${styleValue(element.colors?.[index] ?? entry.color ?? fallback[index % fallback.length])}"></i>${escapeHtml(entry.name)}</span>`,
            )
            .join("")}</div>`
        : "";
      const axisTitles = [
        element.xAxisTitle ? `<span style="font-size:11px;color:${styleValue(theme.textColor)};opacity:.75">X 轴：${escapeHtml(element.xAxisTitle)}</span>` : "",
        element.yAxisTitle ? `<span style="font-size:11px;color:${styleValue(theme.textColor)};opacity:.75">Y 轴：${escapeHtml(element.yAxisTitle)}</span>` : "",
      ]
        .filter(Boolean)
        .join("");
      const axisMarkup = axisTitles ? `<div style="display:flex;justify-content:space-between;font-size:11px">${axisTitles}</div>` : "";
      const chartLabel = CHART_TYPE_LABELS[element.chartType] ?? "图表";
      return `<div${classAttr}${dataAttrs} data-chart-type="${element.chartType}" style="${base}background:${styleValue(theme.surface)};border:1px solid ${styleValue(theme.accent2)};border-radius:10px;padding:10px 12px;overflow:hidden">${element.title ? `<div style="font-size:14px;font-weight:600;margin-bottom:6px">${escapeHtml(element.title)}</div>` : ""}${htmlChartSvg(element, theme)}${axisMarkup}${legend}<span style="display:none">${escapeHtml(chartLabel)}</span></div>`;
    }
    default:
      return "";
  }
}

/** 轻量 SVG 图表（柱/折线/面积/饼/散点/雷达/组合），HTML 导出与前端渲染规则一致。 */
export function chartSvgMarkup(element: ChartElement, theme: DeckContent["theme"], width = 760, height = 240): string {
  const labels = element.data.labels;
  const series = element.data.series;
  const values = series.flatMap((item) => item.values);
  const max = Math.max(1, ...values.map((value) => Math.abs(value)));
  const fallback = [theme.accent, theme.accent2, "#8B5CF6", "#F59E0B", "#10B981", "#EF4444"];
  const colorOf = (seriesIndex: number): string =>
    element.colors?.[seriesIndex] ?? series[seriesIndex]?.color ?? fallback[seriesIndex % fallback.length];
  if (!labels.length || !series.length) {
    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="空图表"></svg>`;
  }
  const plotW = width - 48;
  const plotH = height - 40;
  const originY = plotH;
  const paths: string[] = [];
  const labelMarkup = (y = height - 8): string =>
    labels
      .map((label, index) => {
        const step = plotW / Math.max(1, labels.length - 1);
        const x = 24 + index * step;
        return `<text x="${x.toFixed(1)}" y="${y}" font-size="11" fill="${styleValue(theme.textColor)}" text-anchor="middle">${escapeHtml(label.slice(0, 12))}</text>`;
      })
      .join("");

  if (element.chartType === "pie") {
    const first = series[0]?.values ?? [];
    const total = first.reduce((sum, value) => sum + Math.max(0, value), 0) || 1;
    let angle = -Math.PI / 2;
    const radius = Math.min(plotW, plotH) / 2 - 8;
    const cx = width / 2;
    const cy = height / 2;
    first.forEach((value, index) => {
      const portion = (Math.max(0, value) / total) * Math.PI * 2;
      const end = angle + portion;
      const large = portion > Math.PI ? 1 : 0;
      const x1 = cx + radius * Math.cos(angle);
      const y1 = cy + radius * Math.sin(angle);
      const x2 = cx + radius * Math.cos(end);
      const y2 = cy + radius * Math.sin(end);
      paths.push(
        `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius} ${radius} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${styleValue(colorOf(index))}" />`,
      );
      if (element.dataLabels) {
        const mid = angle + portion / 2;
        const tx = cx + (radius * 0.62) * Math.cos(mid);
        const ty = cy + (radius * 0.62) * Math.sin(mid);
        paths.push(`<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" font-size="10" fill="#ffffff" text-anchor="middle">${escapeHtml(String(value))}</text>`);
      }
      angle = end;
    });
    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(element.title ?? "饼图")}">${paths.join("")}</svg>`;
  }

  if (element.chartType === "radar") {
    const cx = width / 2;
    const cy = height / 2 + 4;
    const radius = Math.min(plotW, plotH) / 2 - 18;
    const count = labels.length;
    const point = (index: number, ratio: number): [number, number] => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, count);
      return [cx + radius * ratio * Math.cos(angle), cy + radius * ratio * Math.sin(angle)];
    };
    for (const ratio of [0.33, 0.66, 1]) {
      const ring = labels.map((_, index) => point(index, ratio)).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      paths.push(`<polygon points="${ring}" fill="none" stroke="${styleValue(theme.textColor)}" stroke-opacity="0.14" />`);
    }
    labels.forEach((label, index) => {
      const [x, y] = point(index, 1.12);
      paths.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="10" fill="${styleValue(theme.textColor)}" text-anchor="middle">${escapeHtml(label.slice(0, 8))}</text>`);
    });
    series.forEach((item, seriesIndex) => {
      const points = labels.map((_, index) => point(index, Math.abs(item.values[index] ?? 0) / max));
      const polygon = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      paths.push(
        `<polygon points="${polygon}" fill="${styleValue(colorOf(seriesIndex))}" fill-opacity="0.22" stroke="${styleValue(colorOf(seriesIndex))}" stroke-width="2" />`,
      );
      if (element.dataLabels) {
        points.forEach(([x, y], index) => {
          paths.push(`<text x="${x.toFixed(1)}" y="${(y - 4).toFixed(1)}" font-size="9" fill="${styleValue(colorOf(seriesIndex))}" text-anchor="middle">${escapeHtml(String(item.values[index] ?? ""))}</text>`);
        });
      }
    });
    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(element.title ?? "雷达图")}">${paths.join("")}</svg>`;
  }

  if (element.chartType === "scatter") {
    const step = plotW / Math.max(1, labels.length - 1);
    for (const ratio of [0, 0.5, 1]) {
      paths.push(
        `<line x1="24" x2="${(24 + plotW).toFixed(1)}" y1="${(originY - plotH * ratio).toFixed(1)}" y2="${(originY - plotH * ratio).toFixed(1)}" stroke="${styleValue(theme.textColor)}" stroke-opacity="0.12" stroke-dasharray="4 4" />`,
      );
    }
    series.forEach((item, seriesIndex) => {
      item.values.forEach((value, index) => {
        const x = 24 + index * step;
        const y = originY - (Math.abs(value) / max) * (plotH - 16);
        paths.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${styleValue(colorOf(seriesIndex))}" />`);
        if (element.dataLabels) {
          paths.push(`<text x="${x.toFixed(1)}" y="${(y - 9).toFixed(1)}" font-size="9" fill="${styleValue(theme.textColor)}" text-anchor="middle">${escapeHtml(String(value))}</text>`);
        }
      });
    });
    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(element.title ?? "散点图")}">${paths.join("")}${labelMarkup()}</svg>`;
  }

  if (element.chartType === "combo") {
    const step = plotW / Math.max(1, labels.length - 1);
    series.forEach((item, seriesIndex) => {
      if (seriesIndex === 0) {
        const barWidth = Math.max(6, (plotW / labels.length) * 0.45);
        item.values.forEach((value, index) => {
          const x = 24 + (plotW / labels.length) * (index + 0.28);
          const h = (Math.abs(value) / max) * (plotH - 16);
          paths.push(`<rect x="${x.toFixed(1)}" y="${(originY - h).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${styleValue(colorOf(seriesIndex))}"/>`);
        });
        return;
      }
      const points = item.values.map((value, index) => [24 + index * step, originY - (Math.abs(value) / max) * (plotH - 16)] as const);
      const d = points.map(([x, y], index) => `${index === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
      paths.push(`<path d="${d}" fill="none" stroke="${styleValue(colorOf(seriesIndex))}" stroke-width="2.5" stroke-linejoin="round"/>`);
      points.forEach(([x, y]) => paths.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="${styleValue(colorOf(seriesIndex))}" />`));
    });
    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(element.title ?? "组合图")}">${paths.join("")}${labelMarkup()}</svg>`;
  }

  const step = plotW / Math.max(1, labels.length - 1);
  series.forEach((item, seriesIndex) => {
    const color = colorOf(seriesIndex);
    const points = item.values.map((value, index) => {
      const x = 24 + index * step;
      const y = originY - (Math.abs(value) / max) * (plotH - 16);
      return [x, y] as const;
    });
    if (element.chartType === "bar") {
      const barWidth = Math.max(6, (plotW / labels.length) * 0.55);
      item.values.forEach((value, index) => {
        const x = 24 + (plotW / labels.length) * (index + 0.22);
        const h = (Math.abs(value) / max) * (plotH - 16);
        paths.push(`<rect x="${x.toFixed(1)}" y="${(originY - h).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${styleValue(color)}"/>`);
        if (element.dataLabels) {
          paths.push(`<text x="${(x + barWidth / 2).toFixed(1)}" y="${(originY - h - 5).toFixed(1)}" font-size="9" fill="${styleValue(theme.textColor)}" text-anchor="middle">${escapeHtml(String(value))}</text>`);
        }
      });
      return;
    }
    const d = points.map(([x, y], index) => `${index === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
    if (element.chartType === "area") {
      const area = `${d} L ${(24 + (points.length - 1) * step).toFixed(1)} ${originY} L 24 ${originY} Z`;
      paths.push(`<path d="${area}" fill="${styleValue(color)}" opacity="0.22"/>`);
    }
    paths.push(`<path d="${d}" fill="none" stroke="${styleValue(color)}" stroke-width="2.5" stroke-linejoin="round"/>`);
    if (element.dataLabels) {
      points.forEach(([x, y], index) => {
        paths.push(`<text x="${x.toFixed(1)}" y="${(y - 6).toFixed(1)}" font-size="9" fill="${styleValue(theme.textColor)}" text-anchor="middle">${escapeHtml(String(item.values[index] ?? ""))}</text>`);
      });
    }
  });
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(element.title ?? "图表")}" style="width:100%;height:calc(100% - 24px)">${paths.join("")}${labelMarkup()}</svg>`;
}

function htmlChartSvg(element: ChartElement, theme: DeckContent["theme"]): string {
  return chartSvgMarkup(element, theme);
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 生成自包含 HTML：按实际画布尺寸渲染，支持切换动画、备注视图与打印。 */
/** HTML 导出的一组节（默认节 `id: "default"` 承载不属于任何节的页）。 */
export interface HtmlSectionBlock {
  id: string;
  name: string;
  slideIndexes: number[];
}

/**
 * 按分节把页面下标分组（Batch 4）：节顺序 = `deck.sections` 顺序，节内按 deck 页序；
 * 不属于任何节的页归入最后的「未分节」默认组。没有分节时返回空数组（HTML 输出保持旧结构）。
 */
export function htmlSectionBlocks(deck: DeckContent): HtmlSectionBlock[] {
  if (!deck.sections?.length) return [];
  const indexById = new Map(deck.slides.map((slide, index) => [slide.id, index]));
  const assigned = new Set<number>();
  const blocks: HtmlSectionBlock[] = [];
  for (const section of deck.sections) {
    const indexes: number[] = [];
    for (const slideId of section.slideIds) {
      const index = indexById.get(slideId);
      if (index === undefined || assigned.has(index)) continue;
      assigned.add(index);
      indexes.push(index);
    }
    indexes.sort((left, right) => left - right);
    if (indexes.length) blocks.push({ id: section.id, name: section.name, slideIndexes: indexes });
  }
  const rest = deck.slides.map((_, index) => index).filter((index) => !assigned.has(index));
  if (rest.length) blocks.push({ id: "default", name: "未分节", slideIndexes: rest });
  return blocks;
}

/**
 * 元素链接 → HTML `<a>` 的 href（Batch 10）：
 * 跳页链接映射到页面锚点 `#slide-N`（N 从 1 开始），url 链接原样输出；
 * 目标页不存在 / 非 http(s) 返回 undefined。
 */
export function resolveHtmlLinkHref(link: ElementLink | undefined, slideIds: readonly string[]): string | undefined {
  if (!link) return undefined;
  if (link.kind === "url") return /^https?:\/\//i.test(link.url) ? link.url : undefined;
  const index = slideIds.indexOf(link.slideId);
  return index >= 0 ? `#slide-${index + 1}` : undefined;
}

/** buildHtml 的可选参数（Batch 11：HTML 默认跳过隐藏页；Batch 16：打印主题）。 */
export interface HtmlBuildOptions {
  /**
   * 是否包含隐藏页（默认 false，与放映 / 打印一致）。
   * true 时隐藏页会被输出并标记 `data-hidden="1"` + 「隐藏页」徽标，方便检查被隐藏的内容。
   */
  includeHidden?: boolean;
  /**
   * Batch 16：HTML 的「打印」主题（color / gray / dark，默认 color）。
   * 只影响 `@media print` 视觉（灰度 / 深色纸面 + 高对比文字）；非法值回退 color。
   * 前端通过 `?format=html&printTheme=…` 传入，服务端用 `validatePrintOptions` 校验。
   */
  printTheme?: PrintTheme;
}

/**
 * Batch 11：HTML 导出实际包含的页。
 * 默认过滤 `hidden === true` 的页；`includeHidden` 时按原顺序全部包含。
 */
export function htmlDeckSlides(deck: DeckContent, includeHidden = false): Slide[] {
  return includeHidden ? deck.slides : deck.slides.filter((slide) => slide.hidden !== true);
}

export function buildHtml(deck: DeckContent, title: string, options: HtmlBuildOptions = {}): string {
  const includeHidden = options.includeHidden === true;
  // Batch 16：打印主题（非法 / 缺省回退 color，与前端和服务端校验同一套规则）。
  const htmlPrintTheme = options.printTheme ?? "color";
  const bodyThemeClass = printThemeClass(htmlPrintTheme);
  const size = normalizeSize(deck.size);
  const width = size.width;
  const height = size.height;
  // Batch 11：默认跳过隐藏页（页码 / 进度 / 分节分组都按实际输出的页计算）。
  const includedSlides = htmlDeckSlides(deck, includeHidden);
  const hiddenCount = deck.slides.filter((slide) => slide.hidden === true).length;
  const groupDeck: DeckContent = { ...deck, slides: includedSlides };
  const slideIds = includedSlides.map((slide) => slide.id);
  const showSlideNumbers = deckShowSlideNumbers(deck);
  const pageHtml = includedSlides.map((slide, index) => {
    // Batch 12：页码按「实际输出页」连续（隐藏页默认跳过），起始编号可自定义。
    const pageNumber = deckSlideNumberStart(deck) + index;
    // Batch 12：footer 占位符里的 {page} 替换成当前页码（正文里的字面量不替换）。
    const renderSlide = slideWithPageTokens(slide, pageNumber);
    // Round 6：页面背景 → 布局（母版）背景 → 主题背景（布局背景同样写入 HTML）。
    const slideBackground = resolveSlideBackground(deck, slide);
    const background =
      slideBackground?.type === "color" || slideBackground?.type === "gradient"
        ? `background:${styleValue(slideBackground.value)};`
        : slideBackground?.type === "image"
          ? `background:#111 center/cover no-repeat url('${escapeAttr(slideBackground.value)}');`
          : `background:${styleValue(deck.theme.background)};`;
    const timeline = htmlAnimationTimeline(renderSlide.elements);
    const elements = [...renderSlide.elements]
      .sort((a, b) => a.z - b.z)
      .map((element) => {
        const markup = htmlElement(element, deck.theme, 0, 0, timeline.get(element.id));
        // Batch 10：带链接的顶层元素包一层 <a>（跳页锚点 / 外部 URL）。
        const href = resolveHtmlLinkHref(element.link, slideIds);
        if (!href) return markup;
        const kind = href.startsWith("#") ? "slide" : "url";
        return `<a class="slide-link" data-link-kind="${kind}" href="${escapeAttr(href)}"${
          kind === "url" ? ' target="_blank" rel="noopener noreferrer"' : ""
        }>${markup}</a>`;
      })
      .join("");
    const transition = slide.transition === "none" ? "none" : slide.transition;
    const notes = slide.notes.trim();
    // Batch 11：includeHidden 时被隐藏的页照常输出，但带 data-hidden 标记与「隐藏页」徽标。
    const hiddenMark = slide.hidden === true ? ' data-hidden="1"' : "";
    const hiddenBadge = slide.hidden === true ? '<span class="deck-hidden-badge">隐藏页</span>' : "";
    // Batch 12：只有 deck 显式开启页码显示时才输出页码（旧 HTML 行为按需开启，默认关闭）。
    const pageNumberMarkup = showSlideNumbers
      ? `<span class="page-no" data-testid="slide-number" data-page-number="${pageNumber}">${pageNumber}</span>`
      : "";
    return `<section id="slide-${index + 1}" class="slide transition-${transition}" data-transition="${transition}" data-slide-index="${index + 1}"${hiddenMark} aria-label="第 ${index + 1} 页">
  <div class="canvas-fit">
    <div class="canvas" style="width:${width}px;height:${height}px;${background}font-family:${styleValue(deck.theme.fontFamily)};color:${styleValue(deck.theme.textColor)}">${elements}${pageNumberMarkup}</div>
  </div>${hiddenBadge}
  <div class="notes" data-notes="1"><span class="notes-label">演讲者备注</span><p>${notes ? escapeHtml(notes) : "（本页无备注）"}</p></div>
</section>`;
  });
  // Batch 4：HTML 导出按分节分组（没有分节时保持旧的平铺结构，完全向后兼容）。
  // Batch 11：分节按「实际输出的页」重新分组，只有隐藏页的节不会输出空标题。
  const sectionBlocks = htmlSectionBlocks(groupDeck);
  const pages = sectionBlocks.length
    ? sectionBlocks
        .map(
          (block) =>
            `<section class="deck-section" data-section-id="${escapeAttr(block.id)}" data-section-name="${escapeAttr(block.name)}">
<h2 class="deck-section-title">${escapeHtml(block.name)}<span class="deck-section-count">${block.slideIndexes.length} 页</span></h2>
${block.slideIndexes.map((index) => pageHtml[index]).join("\n")}
</section>`,
        )
        .join("\n")
    : pageHtml.join("\n");
  const deckBody = pageHtml.length
    ? pages
    : `<p class="deck-empty-hint">这份演示没有可展示的幻灯片（全部 ${hiddenCount} 页都已隐藏）；用 includeHidden=1 可导出包含隐藏页的版本。</p>`;
  const hiddenHint = includeHidden
    ? hiddenCount
      ? `<span class="deck-hint" data-hidden-included="${hiddenCount}">含 ${hiddenCount} 页隐藏幻灯片</span>`
      : ""
    : hiddenCount
      ? `<span class="deck-hint" data-hidden-skipped="${hiddenCount}">已跳过 ${hiddenCount} 页隐藏幻灯片</span>`
      : "";
  const ratio = sizeRatioLabel(size);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; --deck-w: ${width}px; --deck-h: ${height}px; }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body { padding: 0 0 56px; background: #0b0d10; color: #eceff2; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif; }
  .deck-bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 14px; padding: 12px 22px; border-bottom: 1px solid rgba(255, 255, 255, 0.1); background: rgba(11, 13, 16, 0.94); backdrop-filter: blur(8px); }
  .deck-bar h1 { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 18px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .deck-tools { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
  .deck-hint { color: #98a2ad; font-size: 12px; font-variant-numeric: tabular-nums; }
  .deck-btn { height: 32px; padding: 0 14px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.18); background: rgba(255, 255, 255, 0.06); color: #eef2f6; font: inherit; font-size: 12.5px; cursor: pointer; }
  .deck-btn:hover { background: rgba(255, 255, 255, 0.14); }
  .deck { display: flex; flex-direction: column; align-items: center; gap: 34px; padding: 26px 20px 8px; }
  .deck-section { display: flex; flex-direction: column; align-items: center; gap: 34px; width: 100%; }
  .deck-section-title { display: flex; align-items: center; gap: 10px; width: min(var(--deck-w), calc(100vw - 40px)); margin: 10px 0 -12px; color: #cfd8e3; font-size: 14px; font-weight: 600; letter-spacing: 0.02em; }
  .deck-section-title::before { content: ""; width: 4px; height: 16px; border-radius: 2px; background: #4f8cff; }
  .deck-section-count { color: #7f8b97; font-size: 11.5px; font-weight: 400; }
  /* Batch 11：includeHidden 导出的隐藏页保留内容但降低存在感 + 「隐藏页」徽标。 */
  .slide[data-hidden="1"] .canvas-fit { opacity: 0.55; outline: 2px dashed rgba(245, 165, 36, 0.75); outline-offset: 3px; }
  .deck-hidden-badge { display: inline-block; margin-top: 8px; padding: 1px 8px; border-radius: 999px; background: rgba(245, 165, 36, 0.18); color: #f5a524; font-size: 11px; }
  .deck-empty-hint { max-width: 560px; margin: 60px auto; color: #aab4bf; font-size: 14px; line-height: 1.7; text-align: center; }
  .slide { width: min(var(--deck-w), calc(100vw - 40px)); display: flex; flex-direction: column; align-items: center; }
  .canvas-fit { position: relative; width: var(--deck-w); height: var(--deck-h); overflow: hidden; border-radius: 12px; box-shadow: 0 20px 60px -24px rgba(0, 0, 0, 0.8), 0 0 0 1px rgba(255, 255, 255, 0.08); }
  .canvas { position: relative; overflow: hidden; border-radius: 12px; transform-origin: top left; }
  .page-no { position: absolute; right: 14px; bottom: 8px; font-size: 12px; opacity: 0.45; }
  /* Batch 10：元素超链接包装层不改变排版；跳页锚点与外部网址共用同一视觉。 */
  .slide-link { color: inherit; text-decoration: none; -webkit-tap-highlight-color: transparent; }
  .slide-link:hover > *, .slide-link:focus-visible > * { outline: 2px solid rgba(79, 140, 255, 0.55); outline-offset: 2px; }
  .notes { display: none; width: min(var(--deck-w), calc(100vw - 40px)); margin-top: 10px; padding: 10px 14px; border: 1px dashed rgba(255, 255, 255, 0.18); border-radius: 10px; color: #aab4bf; font-size: 13px; line-height: 1.6; }
  .notes-label { display: block; margin-bottom: 4px; font-size: 10.5px; font-weight: 600; letter-spacing: 0.08em; color: #7f8b97; text-transform: uppercase; }
  .notes p { margin: 0; white-space: pre-wrap; }
  body.show-notes .notes { display: block; }
  .slide.transition-fade.in-view .canvas-fit { animation: deck-fade 0.55s ease both; }
  .slide.transition-slide.in-view .canvas-fit { animation: deck-slide 0.55s cubic-bezier(0.22, 0.7, 0.3, 1) both; }
  .slide.transition-zoom.in-view .canvas-fit { animation: deck-zoom 0.5s ease both; }
  .slide.transition-push.in-view .canvas-fit { animation: deck-push 0.55s cubic-bezier(0.22, 0.7, 0.3, 1) both; }
  .slide.transition-wipe.in-view .canvas-fit { animation: deck-wipe 0.55s ease both; }
  .slide.transition-cover.in-view .canvas-fit { animation: deck-cover 0.55s cubic-bezier(0.22, 0.7, 0.3, 1) both; }
  @keyframes deck-fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes deck-slide { from { opacity: 0; transform: translateX(70px); } to { opacity: 1; transform: none; } }
  @keyframes deck-zoom { from { opacity: 0; transform: scale(0.9); } to { opacity: 1; transform: none; } }
  @keyframes deck-push { from { transform: translateX(100%); } to { transform: translateX(0); } }
  @keyframes deck-wipe { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
  @keyframes deck-cover { from { transform: translateY(-100%); } to { transform: translateY(0); } }
  /* 元素入场动画（Round 4）：进入视口后按 data-animation-delay 依次播放，打印时关闭。 */
  .anim { animation-timing-function: cubic-bezier(0.22, 0.7, 0.3, 1); animation-fill-mode: both; }
  @keyframes deck-el-fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes deck-el-zoom { from { opacity: 0; transform: rotate(var(--anim-rot, 0deg)) scale(0.82); } to { opacity: 1; transform: rotate(var(--anim-rot, 0deg)) scale(1); } }
  @keyframes deck-el-slide-x { from { opacity: 0; transform: translateX(var(--anim-x, 0px)) rotate(var(--anim-rot, 0deg)); } to { opacity: 1; transform: translateX(0px) rotate(var(--anim-rot, 0deg)); } }
  @keyframes deck-el-slide-y { from { opacity: 0; transform: translateY(var(--anim-y, 0px)) rotate(var(--anim-rot, 0deg)); } to { opacity: 1; transform: translateY(0px) rotate(var(--anim-rot, 0deg)); } }
  @keyframes deck-el-fly-x { from { opacity: 0; transform: translateX(var(--anim-x, 0px)) rotate(var(--anim-rot, 0deg)) scale(0.96); } to { opacity: 1; transform: translateX(0px) rotate(var(--anim-rot, 0deg)) scale(1); } }
  @keyframes deck-el-fly-y { from { opacity: 0; transform: translateY(var(--anim-y, 0px)) rotate(var(--anim-rot, 0deg)) scale(0.96); } to { opacity: 1; transform: translateY(0px) rotate(var(--anim-rot, 0deg)) scale(1); } }
  .anim-slide-in.from-left { --anim-x: -72px; }
  .anim-slide-in.from-right { --anim-x: 72px; }
  .anim-slide-in.from-up { --anim-y: -72px; }
  .anim-slide-in.from-down { --anim-y: 72px; }
  .anim-fly-in.from-left { --anim-x: -320px; }
  .anim-fly-in.from-right { --anim-x: 320px; }
  .anim-fly-in.from-up { --anim-y: -260px; }
  .anim-fly-in.from-down { --anim-y: 260px; }
  .slide.in-view .anim-fade { animation-name: deck-el-fade; }
  .slide.in-view .anim-zoom { animation-name: deck-el-zoom; }
  .slide.in-view .anim-slide-in.from-left,
  .slide.in-view .anim-slide-in.from-right { animation-name: deck-el-slide-x; }
  .slide.in-view .anim-slide-in.from-up,
  .slide.in-view .anim-slide-in.from-down { animation-name: deck-el-slide-y; }
  .slide.in-view .anim-fly-in.from-left,
  .slide.in-view .anim-fly-in.from-right { animation-name: deck-el-fly-x; }
  .slide.in-view .anim-fly-in.from-up,
  .slide.in-view .anim-fly-in.from-down { animation-name: deck-el-fly-y; }
  /* 强调动画（Round 6）：元素始终可见，播放时做脉冲/放大/旋转/变色，结束后恢复/保持。 */
  @keyframes deck-el-pulse { 0% { transform: rotate(var(--anim-rot, 0deg)) scale(1); } 50% { transform: rotate(var(--anim-rot, 0deg)) scale(1.14); } 100% { transform: rotate(var(--anim-rot, 0deg)) scale(1); } }
  @keyframes deck-el-grow { from { transform: rotate(var(--anim-rot, 0deg)) scale(1); } to { transform: rotate(var(--anim-rot, 0deg)) scale(1.18); } }
  @keyframes deck-el-turn { from { transform: rotate(var(--anim-rot, 0deg)); } to { transform: rotate(calc(var(--anim-rot, 0deg) + 360deg)); } }
  @keyframes deck-el-color { 0% { filter: none; } 50% { filter: hue-rotate(150deg) saturate(1.6); } 100% { filter: none; } }
  .slide.in-view .anim-emphasis-pulse { animation-name: deck-el-pulse; }
  .slide.in-view .anim-emphasis-grow { animation-name: deck-el-grow; }
  .slide.in-view .anim-emphasis-turn { animation-name: deck-el-turn; }
  .slide.in-view .anim-emphasis-color { animation-name: deck-el-color; }
  /* 退出动画（Round 6）：元素先保持可见，播放后保持最终隐藏状态（fill-mode: both）。 */
  @keyframes deck-el-exit-fade { from { opacity: 1; } to { opacity: 0; visibility: hidden; } }
  @keyframes deck-el-exit-zoom { from { opacity: 1; transform: rotate(var(--anim-rot, 0deg)) scale(1); } to { opacity: 0; transform: rotate(var(--anim-rot, 0deg)) scale(1.55); visibility: hidden; } }
  @keyframes deck-el-exit-slide-x { from { opacity: 1; transform: translateX(0) rotate(var(--anim-rot, 0deg)); } to { opacity: 0; transform: translateX(var(--anim-x, 320px)) rotate(var(--anim-rot, 0deg)); visibility: hidden; } }
  @keyframes deck-el-exit-slide-y { from { opacity: 1; transform: translateY(0) rotate(var(--anim-rot, 0deg)); } to { opacity: 0; transform: translateY(var(--anim-y, 320px)) rotate(var(--anim-rot, 0deg)); visibility: hidden; } }
  .slide.in-view .anim-exit-fade { animation-name: deck-el-exit-fade; animation-fill-mode: both; }
  .slide.in-view .anim-exit-zoom { animation-name: deck-el-exit-zoom; animation-fill-mode: both; }
  .slide.in-view .anim-exit-slide.from-left { --anim-x: -320px; animation-name: deck-el-exit-slide-x; animation-fill-mode: both; }
  .slide.in-view .anim-exit-slide.from-right { --anim-x: 320px; animation-name: deck-el-exit-slide-x; animation-fill-mode: both; }
  .slide.in-view .anim-exit-slide.from-up { --anim-y: -320px; animation-name: deck-el-exit-slide-y; animation-fill-mode: both; }
  .slide.in-view .anim-exit-slide.from-down { --anim-y: 320px; animation-name: deck-el-exit-slide-y; animation-fill-mode: both; }
  @media print {
    @page { size: ${width}px ${height}px; margin: 0; }
    html, body { background: #ffffff; color: #111111; padding: 0; }
    .deck-bar { display: none !important; }
    .deck { gap: 0; padding: 0; }
    .deck-section { display: block; width: auto; gap: 0; }
    .deck-section-title { display: none !important; }
    .slide { width: ${width}px; break-after: page; page-break-after: always; }
    .canvas-fit { width: ${width}px !important; height: ${height}px !important; border-radius: 0; box-shadow: none; }
    .canvas { transform: none !important; border-radius: 0; }
    .notes { display: block !important; width: ${width}px; margin: 0; padding: 10px 16px; border: none; border-top: 1px solid #d9dee5; border-radius: 0; color: #222222; background: #ffffff; }
    .notes-label { color: #666666; }
    .slide.transition-fade.in-view .canvas-fit,
    .slide.transition-slide.in-view .canvas-fit,
    .slide.transition-zoom.in-view .canvas-fit,
    .slide.transition-push.in-view .canvas-fit,
    .slide.transition-wipe.in-view .canvas-fit,
    .slide.transition-cover.in-view .canvas-fit { animation: none !important; }
    /* 打印时关闭元素动画：进入/强调停在各自动画的最终可见状态；退出动画保持「已退出」的隐藏语义。 */
    .anim,
    .slide.in-view .anim,
    .slide.in-view .anim-fade,
    .slide.in-view .anim-zoom,
    .slide.in-view .anim-slide-in,
    .slide.in-view .anim-fly-in,
    .slide.in-view .anim-emphasis-pulse,
    .slide.in-view .anim-emphasis-grow,
    .slide.in-view .anim-emphasis-turn,
    .slide.in-view .anim-emphasis-color { animation: none !important; opacity: 1 !important; transform: rotate(var(--anim-rot, 0deg)) !important; filter: none !important; clip-path: none !important; }
    .slide.in-view .anim-exit-fade,
    .slide.in-view .anim-exit-zoom,
    .slide.in-view .anim-exit-slide { animation: none !important; opacity: 0 !important; visibility: hidden !important; }
    /* Batch 16：打印主题。gray 去色 + 白底、去掉背景色强调；dark 使用深色纸面 + 高对比文字，
       但**不给 .canvas 加滤镜/反相**，幻灯片里的元素颜色仍保持原样可读。 */
    body.print-theme-gray .canvas { filter: grayscale(1) contrast(1.06); }
    body.print-theme-gray .notes { color: #111827; background: #ffffff; border-top-color: #d1d5db; }
    body.print-theme-gray .notes-label { color: #4b5563; }
    body.print-theme-dark { background: #0f141a !important; color: #e5e7eb !important; }
    body.print-theme-dark .notes { color: #e5e7eb; background: #0f141a; border-top-color: #374151; }
    body.print-theme-dark .notes-label { color: #9ca3af; }
    body.print-theme-dark .page-no { opacity: 0.65; }
  }
</style>
</head>
<body class="${bodyThemeClass}" data-print-theme="${htmlPrintTheme}">
<header class="deck-bar">
  <h1>${escapeHtml(title)}</h1>
  <div class="deck-tools">
    <span class="deck-hint">${ratio} · ${width}×${height} · ${includedSlides.length} 页</span>
    ${htmlPrintTheme === "color" ? "" : `<span class="deck-hint" data-print-theme-label="1">打印主题：${escapeHtml(PRINT_THEME_LABELS[htmlPrintTheme])}</span>`}
    ${hiddenHint}
    <button type="button" class="deck-btn" data-action="prev-slide" aria-label="上一页">‹ 上一页</button>
    <span class="deck-hint" data-page-label>1 / ${includedSlides.length}</span>
    <button type="button" class="deck-btn" data-action="next-slide" aria-label="下一页">下一页 ›</button>
    <button type="button" class="deck-btn" data-action="replay-anim" aria-label="重播动画">重播动画</button>
    <button type="button" class="deck-btn" data-action="toggle-notes" aria-pressed="false">备注视图</button>
    <button type="button" class="deck-btn" data-action="print">打印</button>
  </div>
</header>
<main class="deck">
${deckBody}
</main>
<script>
(function () {
  var W = ${width};
  var H = ${height};
  var sections = Array.prototype.slice.call(document.querySelectorAll(".slide"));
  var notesButton = document.querySelector('[data-action="toggle-notes"]');
  var printButton = document.querySelector('[data-action="print"]');
  var prevButton = document.querySelector('[data-action="prev-slide"]');
  var nextButton = document.querySelector('[data-action="next-slide"]');
  var replayButton = document.querySelector('[data-action="replay-anim"]');
  var pageLabel = document.querySelector("[data-page-label]");
  var current = 0;
  function goTo(index) {
    current = Math.max(0, Math.min(sections.length - 1, index));
    sections[current].scrollIntoView({ behavior: "smooth", block: "center" });
    if (pageLabel) pageLabel.textContent = (current + 1) + " / " + sections.length;
  }
  // 重播当前所有页的元素入场动画：移除 in-view 后强制回流，再加回触发 CSS 动画。
  function replayAnimations() {
    sections.forEach(function (section) { section.classList.remove("in-view"); });
    void document.body.offsetWidth;
    sections.forEach(function (section) { section.classList.add("in-view"); });
    goTo(current);
  }
  if (prevButton) prevButton.addEventListener("click", function () { goTo(current - 1); });
  if (nextButton) nextButton.addEventListener("click", function () { goTo(current + 1); });
  if (replayButton) replayButton.addEventListener("click", replayAnimations);
  window.addEventListener("keydown", function (event) {
    if (event.key === "ArrowRight" || event.key === " " || event.key === "PageDown") {
      event.preventDefault();
      goTo(current + 1);
    } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
      event.preventDefault();
      goTo(current - 1);
    }
  });
  function fit() {
    sections.forEach(function (section) {
      var fitBox = section.querySelector(".canvas-fit");
      var canvas = section.querySelector(".canvas");
      if (!fitBox || !canvas) return;
      var available = section.clientWidth;
      var scale = Math.min(1, available > 0 ? available / W : 1);
      fitBox.style.width = Math.round(W * scale) + "px";
      fitBox.style.height = Math.round(H * scale) + "px";
      canvas.style.transform = "scale(" + scale + ")";
    });
  }
  window.addEventListener("resize", fit);
  fit();
  if ("IntersectionObserver" in window) {
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) entry.target.classList.add("in-view");
      });
    }, { threshold: 0.3 });
    sections.forEach(function (section) { observer.observe(section); });
  } else {
    sections.forEach(function (section) { section.classList.add("in-view"); });
  }
  if (notesButton) {
    notesButton.addEventListener("click", function () {
      var active = document.body.classList.toggle("show-notes");
      notesButton.setAttribute("aria-pressed", active ? "true" : "false");
      notesButton.textContent = active ? "隐藏备注" : "备注视图";
    });
  }
  if (printButton) {
    printButton.addEventListener("click", function () { window.print(); });
  }
  window.addEventListener("beforeprint", function () { document.body.classList.add("show-notes"); });
})();
</script>
</body>
</html>`;
}

/** 导出文件名（RFC5987 头用）。 */
export function exportFileName(title: string, ext: "pptx" | "html"): string {
  const base = safeFileName(title, "演示文稿").slice(0, 80) || "演示文稿";
  return `${base}.${ext}`;
}

export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const HTML_MIME = "text/html; charset=utf-8";

export { CANVAS };
