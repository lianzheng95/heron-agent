/**
 * 在线文档「导出长图（PNG）」（Batch 7）。
 *
 * 流程：把当前文档的**只读渲染节点**（`StaticBlocks`，无编辑控件）序列化成
 * SVG `<foreignObject>` → 通过 `<img>` 载入 → 画到白色背景的 `<canvas>` →
 * `canvas.toBlob("image/png")` 下载。长文档按 {@link LONG_IMAGE_SEGMENT_HEIGHT}
 * （4000 CSS px）**分页**，每页单独下载一张 `<标题>-长图.png`；多页时文件名带
 * `-1` / `-2` 序号（浏览器/Electron 会连续触发多次下载）。
 *
 * 纯函数（文件名 / 分段计划 / SVG 组装 / data URL 转义）全部可被 Node 单测覆盖；
 * 真实 canvas 光栅化只在浏览器/Electron 里执行（jsdom 没有 canvas，测试不烤图）。
 *
 * 已知限制（详见 docs/office-suite/docs.md「导出长图规则」）：
 * - 图片必须可被 `fetch` 读取并转成 data URL；跨域且未放行 CORS 的图片会退化为
 *   占位文字并在完成提示里说明（不中断整张长图导出）。
 * - 内嵌网页 / 视频（iframe）不会被渲染，统一显示为占位条。
 * - SVG `<foreignObject>` 光栅化依赖 Chromium 内核（Chrome / Edge / Electron）；
 *   Firefox / Safari 的 foreignObject 画布行为不稳定，不作为支持目标。
 * - 单张画布受浏览器尺寸限制（{@link LONG_IMAGE_MAX_CANVAS_SIDE}）；超长文档
 *   按 4000px 分页，单张像素尺寸通过缩放收敛。
 */
import { CODE_TOKEN_FALLBACK } from "./highlight";

/** 长图分页高度（CSS px）：超过该高度就拆成多张 PNG 分别下载。 */
export const LONG_IMAGE_SEGMENT_HEIGHT = 4_000;
/** 导出长图的默认缩放（devicePixelRatio 上限；2 倍屏观感最清晰）。 */
export const LONG_IMAGE_DEFAULT_SCALE = 2;
/** 长图内容宽度范围（CSS px）：与编辑器画布宽度同一量级。 */
export const LONG_IMAGE_MIN_WIDTH = 360;
export const LONG_IMAGE_MAX_WIDTH = 1_600;
/** 单张长图总高度上限（CSS px，10 段 × 4000），超出部分截断并给 warning。 */
export const LONG_IMAGE_MAX_HEIGHT = 40_000;
/** 单张画布边长上限（Chromium 一般在 16384 左右，取保守值）。 */
export const LONG_IMAGE_MAX_CANVAS_SIDE = 16_384;
/** 单张画布像素总量上限（约 4800 万像素，避免栅格化内存过大）。 */
export const LONG_IMAGE_MAX_CANVAS_PIXELS = 48_000_000;
/** 文件名里标题的最大长度（超出截断，避免 Windows 路径过长）。 */
export const LONG_IMAGE_TITLE_MAX = 80;
/** PNG 背景色（白色；长图不像编辑器那样跟随深浅主题）。 */
export const LONG_IMAGE_BACKGROUND = "#ffffff";
/** 导出 MIME（目前只导出 PNG）。 */
export const LONG_IMAGE_MIME = "image/png";
/** 长图文件名后缀。 */
export const LONG_IMAGE_FILENAME_SUFFIX = "-长图.png";
const LONG_IMAGE_DEFAULT_TITLE = "未命名文档";

export interface LongImageSegment {
  /** 1 基分页序号。 */
  index: number;
  /** 在完整长图中的纵向偏移（CSS px）。 */
  y: number;
  /** 本页高度（CSS px）。 */
  height: number;
  /** 画布像素宽。 */
  pixelWidth: number;
  /** 画布像素高。 */
  pixelHeight: number;
  /** 下载文件名（`<标题>-长图.png` / 多页时 `<标题>-长图-1.png`）。 */
  filename: string;
}

export interface LongImagePlan {
  /** 规范化后的内容宽度（CSS px）。 */
  width: number;
  /** 规范化后的完整内容高度（CSS px）。 */
  height: number;
  /** 实际缩放（1–2，按画布尺寸/像素上限收敛）。 */
  scale: number;
  /** 分页高度（CSS px）。 */
  segmentHeight: number;
  /** 分页列表（至少 1 页）。 */
  segments: LongImageSegment[];
  totalSegments: number;
  /** 单页画布像素宽（CSS 宽 × scale）。 */
  pixelWidth: number;
  /** 全部页面像素总量。 */
  totalPixels: number;
  /** 背景色（固定白色）。 */
  background: string;
  /** 收敛 / 截断提示（中文，可直接展示）。 */
  warnings: string[];
}

/** 把任意输入收敛成合法的长图内容宽度（360–1600 的整数 px）。 */
export function normalizeLongImageWidth(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return LONG_IMAGE_MAX_WIDTH;
  return Math.max(LONG_IMAGE_MIN_WIDTH, Math.min(LONG_IMAGE_MAX_WIDTH, Math.round(value)));
}

/**
 * 生成导出长图的文件名（纯函数）：
 * - 单页：`<标题>-长图.png`；
 * - 多页（`total > 1`）：`<标题>-长图-<index>.png`；
 * - 标题里的文件名非法字符（`\ / : * ? " < > |`）、控制字符与首尾点/空格被清洗，
 *   空白折叠、长度截断到 80；空标题回退「未命名文档」。
 */
export function buildLongImageFilename(title: unknown, options: { index?: number; total?: number } = {}): string {
  const raw = typeof title === "string" ? title : "";
  let safe = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, LONG_IMAGE_TITLE_MAX)
    .replace(/^[\s.-]+/g, "")
    .replace(/[\s.-]+$/g, "");
  if (!safe) safe = LONG_IMAGE_DEFAULT_TITLE;
  const total = Number.isFinite(options.total) ? Math.max(1, Math.trunc(options.total as number)) : 1;
  const index = Number.isFinite(options.index) ? Math.max(1, Math.trunc(options.index as number)) : 1;
  if (total > 1) return `${safe}${LONG_IMAGE_FILENAME_SUFFIX.replace(/\.png$/, `-${index}.png`)}`;
  return `${safe}${LONG_IMAGE_FILENAME_SUFFIX}`;
}

function scaleFloor(value: number): number {
  return Math.max(0.01, Math.round(value * 100) / 100);
}

/**
 * 计算导出长图的分页 / 缩放计划（纯函数）：
 * - 宽度收敛到 360–1600，高度收敛到 1–40000（超长给 warning）；
 * - 每页高度默认 4000（可注入，收敛到 400–8000，测试用）；
 * - 缩放请求值收敛到 1–2，再按画布边长与像素上限收敛（向下取两位小数）；
 * - 分段纵向偏移从 0 开始，末段高度为剩余高度；
 * - 文件名由 {@link buildLongImageFilename} 生成（多页带序号）。
 */
export function imageExportPlan(input: {
  width: unknown;
  height: unknown;
  title?: unknown;
  scale?: unknown;
  segmentHeight?: unknown;
}): LongImagePlan {
  const warnings: string[] = [];
  const width = normalizeLongImageWidth(input.width);
  const rawHeight = Number(input.height);
  const wantedHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.round(rawHeight) : 1;
  let height = Math.max(1, Math.min(LONG_IMAGE_MAX_HEIGHT, wantedHeight));
  if (wantedHeight > LONG_IMAGE_MAX_HEIGHT) {
    warnings.push(`正文高度超过 ${LONG_IMAGE_MAX_HEIGHT}px，长图只导出前 ${LONG_IMAGE_MAX_HEIGHT}px`);
  }
  const rawSegment = Number(input.segmentHeight);
  const segmentHeight = Number.isFinite(rawSegment)
    ? Math.max(400, Math.min(8_000, Math.round(rawSegment)))
    : LONG_IMAGE_SEGMENT_HEIGHT;
  if (segmentHeight !== LONG_IMAGE_SEGMENT_HEIGHT) {
    warnings.push(`长图分页高度使用 ${segmentHeight}px（默认 ${LONG_IMAGE_SEGMENT_HEIGHT}px）`);
  }
  const rawScale = Number(input.scale);
  const requestedScale = Number.isFinite(rawScale) ? Math.max(1, Math.min(LONG_IMAGE_DEFAULT_SCALE, rawScale)) : LONG_IMAGE_DEFAULT_SCALE;
  const sideLimit = Math.min(LONG_IMAGE_MAX_CANVAS_SIDE / width, LONG_IMAGE_MAX_CANVAS_SIDE / segmentHeight);
  const pixelsLimit = Math.sqrt(LONG_IMAGE_MAX_CANVAS_PIXELS / (width * segmentHeight));
  const scale = scaleFloor(Math.max(0.01, Math.min(requestedScale, sideLimit, pixelsLimit)));
  if (scale < requestedScale) {
    warnings.push(`画布过大，长图缩放从 ${scaleFloor(requestedScale)}x 收敛到 ${scale}x`);
  }

  const segments: LongImageSegment[] = [];
  let y = 0;
  let index = 1;
  while (y < height) {
    const sliceHeight = Math.min(segmentHeight, height - y);
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(sliceHeight * scale));
    segments.push({
      index,
      y,
      height: sliceHeight,
      pixelWidth,
      pixelHeight,
      filename: buildLongImageFilename(input.title, { index, total: Math.ceil(height / segmentHeight) }),
    });
    y += sliceHeight;
    index += 1;
  }
  if (!segments.length) {
    // 理论上不会发生（height ≥ 1），兜底保证调用方永远拿到至少一页。
    height = 1;
    segments.push({
      index: 1,
      y: 0,
      height: 1,
      pixelWidth: Math.max(1, Math.round(width * scale)),
      pixelHeight: Math.max(1, Math.round(scale)),
      filename: buildLongImageFilename(input.title, { index: 1, total: 1 }),
    });
  }
  return {
    width,
    height,
    scale,
    segmentHeight,
    segments,
    totalSegments: segments.length,
    pixelWidth: segments[0]!.pixelWidth,
    totalPixels: segments.reduce((sum, segment) => sum + segment.pixelWidth * segment.pixelHeight, 0),
    background: LONG_IMAGE_BACKGROUND,
    warnings,
  };
}

/** XML 文本 / 属性值转义（`& < > " '` 全部换成实体）。 */
export function escapeXmlText(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const VOID_HTML_TAGS = "area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr";

/**
 * 把浏览器 `innerHTML` 序列化结果转成 XML 兼容片段（纯函数，`XMLSerializer`
 * 不可用时的兜底）：
 * - 去掉 `<script>` 与内联事件属性（长图是静态图，不需要任何脚本）；
 * - `&nbsp;` → `&#160;`，并把未转义的 `&` 转义（XML 只认 XML 预定义实体）；
 * - HTML 空元素（`<img>` / `<br>` …）自闭合，否则 foreignObject 的 XML 解析会失败。
 */
export function toXhtml(html: unknown): string {
  if (typeof html !== "string" || !html) return "";
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
    .replace(/&nbsp;/gi, "&#160;")
    .replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/g, "&amp;")
    .replace(new RegExp(`<(${VOID_HTML_TAGS})((?:[^>"']|"[^"]*"|'[^']*')*?)\\s*/?>`, "gi"), (_match, tag: string, attrs: string) => {
      const clean = attrs.trim();
      return clean ? `<${tag} ${clean} />` : `<${tag} />`;
    });
}

/**
 * 长图排版样式（纯函数，按根选择器生成作用域 CSS；默认 `.doc-long-image-root`）。
 * 不依赖应用主题 CSS 变量：PNG 里固定白底 + 深色文字，观感与导出环境无关。
 */
export function longImageCss(root = ".doc-long-image-root"): string {
  const hl = (name: keyof typeof CODE_TOKEN_FALLBACK): string => `${root} .doc-hl-${name} { color: ${CODE_TOKEN_FALLBACK[name]}; }`;
  return [
    `${root} { box-sizing: border-box; width: 100%; background: #ffffff; color: #1f2329; font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", -apple-system, sans-serif; font-size: 15px; line-height: 1.75; word-break: break-word; }`,
    `${root} *, ${root} *::before, ${root} *::after { box-sizing: border-box; }`,
    `${root} p, ${root} ul, ${root} ol, ${root} pre, ${root} blockquote { margin: 0; }`,
    `${root} .doc-long-image-title { display: flex; align-items: center; gap: 14px; margin: 0 0 22px; padding-bottom: 16px; border-bottom: 1px solid #e5e6eb; font-size: 32px; font-weight: 700; line-height: 1.3; color: #0e1116; }`,
    `${root} .doc-long-image-icon { flex: 0 0 auto; font-size: 34px; line-height: 1; }`,
    `${root} .doc-long-image-title-text { flex: 1 1 auto; min-width: 0; }`,
    `${root} .doc-static { display: flex; flex-direction: column; gap: 2px; }`,
    `${root} .doc-static-block { min-width: 0; }`,
    `${root} .doc-static-h { margin: 22px 0 8px; font-weight: 700; line-height: 1.45; color: #0e1116; }`,
    `${root} .doc-h1 { font-size: 30px; }`,
    `${root} .doc-h2 { font-size: 25px; }`,
    `${root} .doc-h3 { font-size: 21px; }`,
    `${root} .doc-h4 { font-size: 18px; }`,
    `${root} .doc-h5 { font-size: 16px; }`,
    `${root} .doc-h6 { font-size: 15px; }`,
    `${root} .doc-static-p { margin: 4px 0; }`,
    `${root} .doc-list-row { display: flex; gap: 8px; align-items: baseline; padding-left: 6px; }`,
    `${root} .doc-list-marker { flex: 0 0 auto; color: #646a73; }`,
    `${root} .doc-todo-row .doc-checkbox { flex: 0 0 auto; width: 16px; height: 16px; border: 1px solid #c9cdd4; border-radius: 4px; margin-top: 4px; font-size: 11px; line-height: 14px; text-align: center; color: #3370ff; }`,
    `${root} .doc-todo-row.checked { color: #8f959e; text-decoration: line-through; }`,
    `${root} .doc-quote { margin: 8px 0; padding: 6px 14px; border-left: 3px solid #d0d3d9; background: #f7f8fa; color: #646a73; }`,
    `${root} .doc-callout { display: flex; gap: 10px; margin: 8px 0; padding: 12px 14px; border-radius: 8px; background: #f0f4ff; }`,
    `${root} .doc-callout-green { background: #e8f7ee; }`,
    `${root} .doc-callout-yellow { background: #fff8e6; }`,
    `${root} .doc-callout-red { background: #fdeceb; }`,
    `${root} .doc-callout-purple { background: #f3edff; }`,
    `${root} .doc-callout-gray { background: #f2f3f5; }`,
    `${root} .doc-callout-emoji { flex: 0 0 auto; }`,
    `${root} .doc-callout-body { flex: 1 1 auto; min-width: 0; }`,
    `${root} .doc-static-code { margin: 10px 0; padding: 12px 14px; border: 1px solid #e5e6eb; border-radius: 8px; background: #f7f8fa; font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-size: 13px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }`,
    `${root} .doc-static-code code { font-family: inherit; background: none; }`,
    hl("keyword"),
    hl("string"),
    hl("comment"),
    hl("number"),
    hl("function"),
    hl("symbol"),
    `${root} .doc-equation { margin: 12px 0; padding: 8px 4px; text-align: center; overflow-x: auto; }`,
    `${root} .doc-inline-equation { display: inline-block; padding: 0 2px; vertical-align: middle; }`,
    `${root} .doc-divider { margin: 18px 0; border: none; border-top: 1px solid #e5e6eb; }`,
    `${root} .doc-image { display: block; margin: 12px 0; }`,
    `${root} .doc-image-left { text-align: left; }`,
    `${root} .doc-image-center { text-align: center; }`,
    `${root} .doc-image-right { text-align: right; }`,
    `${root} .doc-image-static-holder { position: relative; display: inline-block; max-width: 100%; }`,
    `${root} .doc-image-static-holder img { display: block; max-width: 100%; height: auto; }`,
    `${root} .doc-image-crop { position: relative; display: inline-block; overflow: hidden; max-width: 100%; }`,
    `${root} .doc-image-crop-inner { display: block; }`,
    `${root} .doc-image-crop-inner img { display: block; width: 100%; }`,
    `${root} figcaption { margin-top: 6px; color: #8f959e; font-size: 13px; text-align: center; }`,
    `${root} .doc-table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 14px; table-layout: auto; }`,
    `${root} .doc-table th, ${root} .doc-table td { border: 1px solid #d0d3d9; padding: 8px 10px; text-align: left; vertical-align: top; word-break: break-word; }`,
    `${root} .doc-table th { background: #f2f3f5; font-weight: 600; }`,
    `${root} .doc-toggle { margin: 8px 0; }`,
    `${root} .doc-toggle-head { display: flex; gap: 8px; align-items: baseline; }`,
    `${root} .doc-toggle-caret { flex: 0 0 auto; color: #8f959e; font-size: 11px; }`,
    `${root} .doc-toggle-children { margin: 6px 0 6px 20px; padding-left: 12px; border-left: 2px solid #e5e6eb; }`,
    `${root} .doc-bookmark { display: flex; gap: 10px; margin: 10px 0; padding: 12px 14px; border: 1px solid #e5e6eb; border-radius: 8px; background: #f7f8fa; }`,
    `${root} .doc-bookmark-icon { flex: 0 0 auto; }`,
    `${root} .doc-bookmark-body { flex: 1 1 auto; min-width: 0; }`,
    `${root} .doc-bookmark-title { font-weight: 600; }`,
    `${root} .doc-bookmark-url { color: #8f959e; font-size: 12px; word-break: break-all; }`,
    `${root} .doc-bookmark-desc { color: #646a73; font-size: 13px; }`,
    `${root} .doc-toc { margin: 12px 0; padding: 12px 16px; border: 1px solid #e5e6eb; border-radius: 8px; background: #f7f8fa; }`,
    `${root} .doc-toc-head { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; font-weight: 600; }`,
    `${root} .doc-toc-list { margin: 0; padding-left: 20px; }`,
    `${root} .doc-toc-item { margin: 2px 0; }`,
    `${root} .doc-columns { margin: 12px 0; }`,
    `${root} .doc-columns-grid { display: flex; gap: 20px; align-items: flex-start; }`,
    `${root} .doc-column { flex: 1 1 0; min-width: 0; }`,
    `${root} .doc-file { display: flex; align-items: center; gap: 8px; margin: 10px 0; padding: 10px 12px; border: 1px solid #e5e6eb; border-radius: 8px; }`,
    `${root} .doc-file-meta { color: #8f959e; font-size: 12px; }`,
    `${root} .doc-static-subpages, ${root} .doc-long-image-embed-placeholder { margin: 10px 0; padding: 10px 12px; border: 1px dashed #d0d3d9; border-radius: 8px; color: #8f959e; font-size: 13px; }`,
    `${root} .doc-long-image-image-placeholder { display: block; padding: 18px 12px; border: 1px dashed #d0d3d9; border-radius: 6px; color: #8f959e; font-size: 13px; text-align: center; }`,
    `${root} .doc-static-empty { color: #8f959e; }`,
    `${root} .doc-footnote-ref { color: #3370ff; font-size: 0.75em; vertical-align: super; }`,
    `${root} .doc-reminder { display: inline-block; padding: 0 8px; border-radius: 999px; background: #f0f4ff; color: #2b5bd7; font-size: 0.92em; }`,
    `${root} .doc-reminder.overdue { color: #d93026; background: #fdeceb; }`,
    `${root} .doc-reminder.done { color: #8f959e; background: #f2f3f5; text-decoration: line-through; }`,
    `${root} .doc-mention { display: inline-block; padding: 0 6px; border-radius: 999px; background: #e8f0ff; color: #3370ff; font-size: 0.95em; }`,
    `${root} .doc-mention-user { background: #f2f3f5; color: #646a73; }`,
    `${root} .doc-long-image-footnotes { margin-top: 28px; padding-top: 16px; border-top: 1px solid #e5e6eb; }`,
    `${root} .doc-long-image-footnotes-title { margin-bottom: 8px; font-size: 18px; font-weight: 700; }`,
    `${root} .doc-long-image-footnotes ol { margin: 0; padding-left: 22px; }`,
    `${root} .doc-long-image-footnotes li { margin: 4px 0; color: #646a73; font-size: 13px; }`,
    `${root} .doc-long-image-footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e5e6eb; color: #b0b4bb; font-size: 12px; text-align: right; }`,
  ].join("\n");
}

export interface LongImageSvgInput {
  /** 完整长图宽度（CSS px）。 */
  width: number;
  /** 完整长图高度（CSS px；用于背景矩形与 foreignObject 高度）。 */
  height: number;
  /** 已序列化的 XHTML 片段（`StaticBlocks` + 标题 / 脚注）。 */
  html: string;
  /** 额外 CSS（长图排版 + KaTeX 样式）。 */
  css?: string;
  background?: string;
  /** 只渲染纵向区间 [y, y+height)（分页导出用）；缺省渲染整张。 */
  viewport?: { y: number; height: number };
}

/**
 * 组装长图 SVG（纯函数）：白色背景 + `<foreignObject>` 内嵌 XHTML。
 * 分页导出时通过 `viewBox="0 y W H"` 只显示对应纵向区间的同一份 HTML。
 */
export function buildLongImageSvg(input: LongImageSvgInput): string {
  const width = Math.max(1, Math.round(input.width));
  const height = Math.max(1, Math.round(input.height));
  const background = input.background || LONG_IMAGE_BACKGROUND;
  const rawViewport = input.viewport;
  const viewport =
    rawViewport && Number.isFinite(rawViewport.height) && rawViewport.height > 0
      ? {
          y: Math.max(0, Math.min(height - 1, Math.round(Number.isFinite(rawViewport.y) ? rawViewport.y : 0))),
          height: Math.max(1, Math.min(height, Math.round(rawViewport.height))),
        }
      : { y: 0, height };
  const css = typeof input.css === "string" && input.css ? input.css : longImageCss();
  const html = toXhtml(input.html);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${viewport.height}" viewBox="0 ${viewport.y} ${width} ${viewport.height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${escapeXmlText(background)}" />`,
    `<foreignObject x="0" y="0" width="${width}" height="${height}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml" class="doc-long-image-root" style="width:${width}px;min-height:${height}px;background:${escapeXmlText(background)};color:#1f2329;">`,
    `<style>${escapeXmlText(css)}</style>`,
    html,
    "</div>",
    "</foreignObject>",
    "</svg>",
  ].join("");
}

/** SVG 字符串 → `data:image/svg+xml` URL（UTF-8 百分号编码；不依赖 btoa / Blob）。 */
export function svgDataUrl(svg: unknown): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(String(svg ?? ""))}`;
}

// ------------------------------------------------------ 浏览器侧光栅化 / 下载

export interface LongImageExportInput {
  /** 只读渲染节点（隐藏的 `StaticBlocks` 容器）。 */
  node: HTMLElement;
  title?: string;
  /** 内容宽度（CSS px）；缺省用节点实际宽度。 */
  width?: number;
  scale?: number;
  /** 额外 CSS（KaTeX 官方样式表，由 Editor 以 `?raw` 引入后传入）。 */
  extraCss?: string;
  /** 读取图片时的请求头（调用方传 `x-user`，与共享请求层保持同一本地身份）。 */
  requestHeaders?: Record<string, string>;
}

export interface LongImageExportResult {
  plan: LongImagePlan;
  /** 实际下载的分页数。 */
  files: number;
  /** 未能内联、退化为占位符的图片数。 */
  skippedImages: number;
  /** 未渲染（置换为占位条）的内嵌网页 / 视频数。 */
  skippedEmbeds: number;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

/**
 * 把节点里的图片强制加载并转成 data URL（同一张图只读取一次）。
 * 跨域 / 404 / 非图片响应 → 用占位文字替换 `<img>` 并计入 `skipped`（不中断导出）。
 */
async function inlineLongImageImages(
  node: HTMLElement,
  requestHeaders?: Record<string, string>,
): Promise<{ skipped: number; failed: string[] }> {
  const images = Array.from(node.querySelectorAll<HTMLImageElement>("img"));
  const cache = new Map<string, string>();
  let skipped = 0;
  const failed: string[] = [];
  for (const image of images) {
    const src = (image.getAttribute("src") ?? "").trim();
    if (!src) continue;
    if (/^data:/i.test(src)) continue;
    let dataUrl = cache.get(src);
    if (!dataUrl) {
      try {
        // 与共享请求层一致：本地用户身份走 x-user 头；同源 cookie 凭据也带上。
        const response = await fetch(src, {
          credentials: "same-origin",
          ...(requestHeaders ? { headers: requestHeaders } : {}),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (!/^image\//i.test(blob.type)) throw new Error("响应不是图片");
        dataUrl = await blobToDataUrl(blob);
        cache.set(src, dataUrl);
      } catch {
        const alt = (image.getAttribute("alt") ?? "").trim();
        const placeholder = document.createElement("span");
        placeholder.className = "doc-long-image-image-placeholder";
        placeholder.textContent = alt ? `[图片未能内联：${alt}]` : "[图片未能内联]";
        image.replaceWith(placeholder);
        skipped += 1;
        failed.push(src);
        continue;
      }
    }
    image.setAttribute("src", dataUrl);
  }
  return { skipped, failed };
}

/** iframe（内嵌网页 / 视频）无法进入静态长图：替换为占位条。 */
function replaceLongImageEmbeds(node: HTMLElement): number {
  let skipped = 0;
  for (const frame of Array.from(node.querySelectorAll("iframe"))) {
    const placeholder = document.createElement("div");
    placeholder.className = "doc-long-image-embed-placeholder";
    placeholder.textContent = "▶ 内嵌网页 / 视频（长图不渲染，可在在线文档中查看）";
    frame.replaceWith(placeholder);
    skipped += 1;
  }
  return skipped;
}

/** 等待节点里的图片加载完成（最长 `timeoutMs`；失败不阻塞导出）。 */
async function waitForLongImageImages(node: HTMLElement, timeoutMs = 4_000): Promise<void> {
  const images = Array.from(node.querySelectorAll<HTMLImageElement>("img"));
  await Promise.all(
    images.map(
      (image) =>
        new Promise<void>((resolve) => {
          // StaticBlocks 统一用 loading="lazy"；离屏节点在 Chromium 里可能永远不加载，
          // 导出前切到 eager（并重新赋一次 src 触发加载），避免高度测量把图片算成 0 高。
          image.loading = "eager";
          if (image.complete && image.naturalWidth > 0) {
            resolve();
            return;
          }
          const source = image.getAttribute("src");
          if (source && !/^data:/i.test(source)) image.src = source;
          const timer = window.setTimeout(() => resolve(), timeoutMs);
          const done = (): void => {
            window.clearTimeout(timer);
            resolve();
          };
          image.addEventListener("load", done, { once: true });
          image.addEventListener("error", done, { once: true });
        }),
    ),
  );
}

/** 把准备好的节点（已去掉内联 `<style>`、图片已内联、iframe 已替换）序列化为 XHTML 片段。 */
function serializeLongImageNode(node: HTMLElement): string {
  if (typeof XMLSerializer !== "undefined") {
    try {
      const serializer = new XMLSerializer();
      return Array.from(node.childNodes)
        .map((child) => serializer.serializeToString(child))
        .join("");
    } catch {
      /* 退回正则兜底 */
    }
  }
  return toXhtml(node.innerHTML);
}

function loadLongImageSvg(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("SVG 渲染失败（可能是图片或字体资源不可用）"));
    image.src = dataUrl;
  });
}

/** 把一段 SVG 光栅化成 PNG（白底；失败抛中文错误）。 */
async function rasterizeLongImage(
  svg: string,
  pixelWidth: number,
  pixelHeight: number,
  background: string,
): Promise<Blob> {
  const image = await loadLongImageSvg(svgDataUrl(svg));
  const canvas = document.createElement("canvas");
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前环境不支持 Canvas 2D，无法导出长图");
  context.fillStyle = background;
  context.fillRect(0, 0, pixelWidth, pixelHeight);
  context.drawImage(image, 0, 0, pixelWidth, pixelHeight);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, LONG_IMAGE_MIME));
  if (!blob) throw new Error("PNG 生成失败（画布可能过大）");
  return blob;
}

function downloadLongImageBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 给浏览器留出开始下载的时间再释放 blob URL。
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * 浏览器侧导出长图：序列化只读节点 → 分段 SVG → canvas → PNG 下载。
 * 返回分页计划与「跳过资源」计数，调用方负责中文通知 / loading 状态。
 */
export async function exportLongImage(input: LongImageExportInput): Promise<LongImageExportResult> {
  const { node } = input;
  if (!node) throw new Error("没有可导出的文档内容");
  await waitForLongImageImages(node);
  const width = normalizeLongImageWidth(input.width ?? node.getBoundingClientRect().width);
  const height = Math.max(1, Math.round(node.getBoundingClientRect().height));
  const plan = imageExportPlan({ width, height, title: input.title, scale: input.scale });
  const clone = node.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("style").forEach((element) => element.remove());
  const inline = await inlineLongImageImages(clone, input.requestHeaders);
  const skippedEmbeds = replaceLongImageEmbeds(clone);
  const html = serializeLongImageNode(clone);
  const css = [longImageCss(), typeof input.extraCss === "string" ? input.extraCss : ""]
    .filter((part) => part.trim())
    .join("\n");
  let files = 0;
  for (const segment of plan.segments) {
    const svg = buildLongImageSvg({
      width: plan.width,
      height: plan.height,
      html,
      css,
      background: plan.background,
      viewport: { y: segment.y, height: segment.height },
    });
    const blob = await rasterizeLongImage(svg, segment.pixelWidth, segment.pixelHeight, plan.background);
    downloadLongImageBlob(blob, segment.filename);
    files += 1;
    // 多张连续下载时给浏览器一点间隔，避免只保留最后一张。
    if (segment.index < plan.totalSegments) await delay(200);
  }
  return { plan, files, skippedImages: inline.skipped, skippedEmbeds };
}
