/**
 * 在线演示——PPTX 导入（Round 3 基础导入 + Batch 7 切换 / 动画 / 分节还原）。
 *
 * 设计目标：**不新增任何依赖**地从 `.pptx` 里还原一份可继续编辑的在线演示。
 * 浏览器 / Office / WPS 的 pptx 本质是 ZIP + OOXML，因此这里手写一个最小
 * ZIP 读取器（解析中央目录，支持 stored(0) 与 deflate(8)，压缩数据交给
 * `node:zlib.inflateRawSync`），再用轻量的正则提取 XML 节点：
 *
 *   - `ppt/presentation.xml` → 画布尺寸（`p:sldSz` cx/cy，EMU ÷ 9525 = 96dpi 像素），
 *     并映射到本应用允许的尺寸范围（480–1920 × 360–1200、比例 0.8–2.4）；
 *   - `ppt/_rels/presentation.xml.rels` + `p:sldIdLst` → 幻灯片顺序；
 *   - `ppt/slides/slideN.xml` → 文本框（段落 + run 的 sz/b/i/u/颜色）、形状
 *     （`a:prstGeom` → 32 种形状，支持 `star5`/`diamond`/`heart`/`flowChartProcess` 等）、
 *     表格（`p:graphicFrame/a:tbl` 行列 / 表头 / 列宽 / **合并单元格**）、
 *     **图表**（`ppt/charts/chartN.xml`：series/categories/values/title/chartType）、
 *     图片（经 rels 找到 `ppt/media/*`，转 data URL）、背景色（页面缺失时从
 *     slideLayout / slideMaster 继承）与演讲者备注；
 *   - `ppt/slides/_rels/slideN.xml.rels` → 图片、图表与演讲者备注（notesSlide）；
 *   - **Batch 7（v0.22.0）**：`<p:transition>`（六种切换预设 + spd/advClick/advTm）→
 *     `slide.transition`；`<p:timing>` 时间树（`p:cTn presetID/presetClass/presetSubtype` +
 *     `p:spTgt spid` + delay/dur）→ 元素 `animation`（11 种动画的反向映射与时间轴重建）；
 *     `p14:sectionLst`（presentation.xml 的 extLst）→ `deck.sections`（按 `p:sldId` 编号
 *     映射到导入页序）。纯函数 `parseTransitionXml` / `parseTimingXml` / `parseSectionsXml`
 *     只做 XML → 结构化数据，可单测。
 *
 * 只做「基础导入」：SmartArt / OLE 对象 / 渐变填充（降级为纯色）等复杂能力不完整还原，
 * 统一写进 `warnings`，由 HTTP 层与工具原样返回给用户 / Agent；无法解析的图表会降级为
 * 占位矩形并写中文警告。切换 / 动画 / 分节按「能识别就还原、不能识别就忽略并 warning」
 * 处理（best-effort：slideIn/flyIn 在 PPTX 里都写成 Fly In，导入按方向近似区分；
 * 一个元素多个动画按「进入 > 强调 > 退出」只保留一个）。所有上限（15MB、60 页、
 * 每页 100 元素、单图 1.5MB、图片总量 8MB）都在本模块内强制执行，超限是中文报错或警告。
 *
 * 本模块不依赖数据库与 Express，便于单元测试。
 */
import { inflateRawSync } from "node:zlib";
import { uid } from "../../clock.js";
import { rawText } from "../util.js";
import {
  DEFAULT_ANIMATION_DURATION,
  DEFAULT_SIZE,
  DEFAULT_THEME,
  MAX_CANVAS_ASPECT,
  MAX_CANVAS_HEIGHT,
  MAX_CANVAS_WIDTH,
  MAX_LINK_URL,
  MAX_NOTES,
  MAX_PARAGRAPHS,
  MAX_RUN_TEXT,
  MAX_SECTIONS,
  MAX_SECTION_NAME,
  MAX_TABLE_COLS,
  MAX_TABLE_MERGES,
  MAX_TABLE_ROWS,
  MIN_CANVAS_ASPECT,
  SHAPE_ALIASES,
  SHAPE_KINDS,
  animationGroupOf,
  defaultElementBox,
  deckTitleFromContent,
  enforceDeckLinkLimits,
  normalizeDeck,
  normalizeRotation,
  normalizeSections,
  normalizeShapeKind,
  normalizeTableMerges,
  validateSize,
  type AnimationDirection,
  type AnimationGroup,
  type AnimationType,
  type DeckContent,
  type DeckSize,
  type DeckSection,
  type DeckTheme,
  type ElementLink,
  type PlaceholderRole,
  type ShapeKind,
  type SlideLayout,
  type SlideTransition,
  type TableMerge,
} from "./model.js";
import { PPTX_DEFAULT_SECTION_NAME, readSlideShapeRefs } from "./pptx-post.js";

// ------------------------------------------------------------------ 对外上限

/** 单个 PPTX 文件上限：15MB（base64 解码后的二进制大小）。 */
export const PPTX_MAX_FILE_BYTES = 15 * 1024 * 1024;
/** 最多导入 60 页。 */
export const PPTX_MAX_SLIDES = 60;
/** 每页最多导入 100 个元素。 */
export const PPTX_MAX_ELEMENTS_PER_SLIDE = 100;
/** 单张图片上限 1.5MB（PPTX 内压缩后的字节数）。 */
export const PPTX_MAX_IMAGE_BYTES = 1_572_864;
/** 整份演示图片总量上限 8MB。 */
export const PPTX_MAX_IMAGES_TOTAL_BYTES = 8 * 1024 * 1024;
/** OOXML 里 1 像素 = 9525 EMU（96 dpi）。 */
export const EMU_PER_PIXEL = 9_525;
/** 1pt = 4/3 px（画布按 96dpi 映射，字号从 pt 转成画布 px）。 */
export const PT_TO_PX = 4 / 3;

const ZIP_MAX_UNCOMPRESSED_ENTRY = 64 * 1024 * 1024;
const ZIP_MAX_UNCOMPRESSED_TOTAL = 160 * 1024 * 1024;
const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;

/** 可预期的导入错误：`code` 供 HTTP / Agent 与前端区分（全部中文信息）。 */
export class PptxImportError extends Error {
  readonly code: string;

  constructor(message: string, code = "bad_pptx") {
    super(message);
    this.name = "PptxImportError";
    this.code = code;
  }
}

// ------------------------------------------------------------------ ZIP 读取

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Buffer;
}

export interface ZipFile {
  /** 全部普通文件条目名（小写，与 OOXML part 命名一致）。 */
  readonly names: string[];
  get(name: string): ZipEntry | undefined;
  text(name: string): string | undefined;
}

function findEocd(buffer: Buffer): number {
  const limit = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= limit; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIG) return offset;
  }
  throw new PptxImportError("PPTX 压缩包损坏：找不到 ZIP 目录结束标识", "bad_zip");
}

function resolveZipEntryData(buffer: Buffer, entry: ZipEntry, localOffset: number): Buffer {
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_SIG) {
    throw new PptxImportError(`PPTX 压缩包损坏：${entry.name} 缺少本地文件头`, "bad_zip");
  }
  const localNameLength = buffer.readUInt16LE(localOffset + 26);
  const localExtraLength = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + localNameLength + localExtraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new PptxImportError(`PPTX 压缩包损坏：${entry.name} 数据不完整`, "bad_zip");
  }
  if (entry.method === 0) {
    const data = Buffer.from(buffer.subarray(dataStart, dataEnd));
    if (entry.uncompressedSize && data.length !== entry.uncompressedSize) {
      throw new PptxImportError(`PPTX 压缩包损坏：${entry.name} 大小不一致`, "bad_zip");
    }
    return data;
  }
  if (entry.method === 8) {
    try {
      return inflateRawSync(buffer.subarray(dataStart, dataEnd), {
        maxOutputLength: Math.min(entry.uncompressedSize || ZIP_MAX_UNCOMPRESSED_ENTRY, ZIP_MAX_UNCOMPRESSED_ENTRY),
      });
    } catch {
      throw new PptxImportError(`PPTX 压缩包损坏：${entry.name} 无法解压`, "bad_zip");
    }
  }
  throw new PptxImportError(`不支持的 ZIP 压缩方式（${entry.method}），无法导入该 PPTX`, "bad_zip");
}

/**
 * 打开一个 ZIP/PPTX 包。只读取中央目录指向的普通文件条目（跳过目录），
 * 支持 stored 与 deflate；ZIP64、加密条目直接给出中文错误。
 */
export function openZip(buffer: Buffer): ZipFile {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new PptxImportError("PPTX 文件过小或为空，无法解析", "bad_zip");
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new PptxImportError("文件不是有效的 PPTX（缺少 ZIP 文件头）", "bad_zip");
  }
  const eocd = findEocd(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new PptxImportError("暂不支持 ZIP64 格式的 PPTX（文件过大），请另存为普通 PPTX 后再导入", "zip64");
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new PptxImportError("PPTX 压缩包损坏：中央目录越界", "bad_zip");
  }

  const entries = new Map<string, ZipEntry>();
  const names: string[] = [];
  let cursor = directoryOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_SIG) {
      throw new PptxImportError("PPTX 压缩包损坏：中央目录条目标记错误", "bad_zip");
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    if (nameEnd > buffer.length) {
      throw new PptxImportError("PPTX 压缩包损坏：条目名越界", "bad_zip");
    }
    const name = buffer.toString("utf8", cursor + 46, nameEnd).replace(/\\/g, "/");
    cursor = nameEnd + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 0x1) {
      throw new PptxImportError("暂不支持加密的 PPTX，请先取消文档加密", "encrypted");
    }
    const entry: ZipEntry = {
      name: name.toLowerCase(),
      method,
      compressedSize,
      uncompressedSize,
      data: Buffer.alloc(0),
    };
    entry.data = resolveZipEntryData(buffer, entry, localOffset);
    totalUncompressed += entry.data.length;
    if (totalUncompressed > ZIP_MAX_UNCOMPRESSED_TOTAL) {
      throw new PptxImportError("PPTX 解压后体积过大（可能是压缩炸弹），已拒绝导入", "too_large");
    }
    entries.set(entry.name, entry);
    names.push(entry.name);
  }

  return {
    names,
    get(name: string): ZipEntry | undefined {
      return entries.get(name.toLowerCase());
    },
    text(name: string): string | undefined {
      return entries.get(name.toLowerCase())?.data.toString("utf8");
    },
  };
}

// ------------------------------------------------------------------ base64

/** 解出一个 PPTX 二进制；兼容 `data:...;base64,` 前缀、忽略换行，错误全中文。 */
export function decodePptxBase64(value: unknown): Buffer {
  if (typeof value !== "string" || !value.trim()) {
    throw new PptxImportError("缺少 pptxBase64（PPTX 文件的 base64 内容）", "bad_base64");
  }
  let payload = value.trim();
  if (/^data:/i.test(payload)) {
    const comma = payload.indexOf(",");
    if (comma < 0) throw new PptxImportError("pptxBase64 的 data URL 缺少逗号", "bad_base64");
    payload = payload.slice(comma + 1);
  }
  const compact = payload.replace(/\s+/g, "");
  if (!compact) throw new PptxImportError("缺少 pptxBase64（PPTX 文件的 base64 内容）", "bad_base64");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new PptxImportError("pptxBase64 不是合法的 base64 编码", "bad_base64");
  }
  // 先按字符数拦截，避免为超大文件分配几十 MB 的字符串/二进制。
  if (compact.length > Math.ceil((PPTX_MAX_FILE_BYTES * 4) / 3) + 4) {
    throw new PptxImportError("PPTX 文件不能超过 15MB", "too_large");
  }
  const buffer = Buffer.from(compact, "base64");
  if (!buffer.length) throw new PptxImportError("PPTX 文件为空", "bad_pptx");
  if (buffer.length > PPTX_MAX_FILE_BYTES) {
    throw new PptxImportError(`PPTX 文件不能超过 15MB（当前约 ${formatMb(buffer.length)}）`, "too_large");
  }
  return buffer;
}

function formatMb(bytes: number): string {
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10}MB`;
}

// ------------------------------------------------------------------ XML 辅助

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#xA;": "\n",
};

/** OOXML 文本里的实体还原（同时支持 `&#123;` / `&#x1F;`）。 */
export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&(?:amp|lt|gt|quot|apos|#xA);/g, (entity) => XML_ENTITIES[entity] ?? entity)
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_all, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 读取一个开始标签里的全部属性（双引号形式，OOXML 标准写法）。 */
export function readXmlAttrs(value: string | undefined): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!value) return attrs;
  const pattern = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) attrs[match[1]] = decodeXmlEntities(match[2]);
  return attrs;
}

/** 取某个标签开始标签的属性（找不到返回 undefined）。 */
function tagAttrs(xml: string | undefined, tag: string): Record<string, string> | undefined {
  if (!xml) return undefined;
  const match = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*)>`).exec(xml);
  return match ? readXmlAttrs(match[1]) : undefined;
}

/** 取第一个 `<tag ...>...</tag>` 的内部 XML；自闭合或找不到返回 undefined / ""。 */
function tagBlock(xml: string | undefined, tag: string): string | undefined {
  if (!xml) return undefined;
  const open = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?)(/?)>`).exec(xml);
  if (!open) return undefined;
  if (open[2] === "/") return "";
  const start = open.index + open[0].length;
  const close = new RegExp(`</${escapeRegExp(tag)}\\s*>`).exec(xml.slice(start));
  return xml.slice(start, close ? start + close.index : xml.length);
}

/** 去掉指定标签块（例如取形状填充时先移除 `<a:ln>`，避免把描边色当填充色）。 */
function stripTagBlocks(xml: string, tags: string[]): string {
  let result = xml;
  for (const tag of tags) {
    const pattern = new RegExp(
      `<${escapeRegExp(tag)}\\b[^>]*\\/>|<${escapeRegExp(tag)}\\b[^>]*>[\\s\\S]*?<\\/${escapeRegExp(tag)}\\s*>`,
      "g",
    );
    result = result.replace(pattern, "");
  }
  return result;
}

interface TopLevelTag {
  tag: string;
  /** 开始标签之后的内部 XML（不含自身）。 */
  inner: string;
}

/**
 * 扫描 `<p:spTree>` 的顶层子元素。`p:grpSp` 可以嵌套，因此对同名标签做深度配对，
 * 其余元素（sp/pic/cxnSp/graphicFrame）不会自嵌套，直接取到闭合标签即可。
 */
function readTopLevel(xml: string): TopLevelTag[] {
  const items: TopLevelTag[] = [];
  const open = /<(p:sp|p:pic|p:graphicFrame|p:grpSp|p:cxnSp|p:contentPart)\b([^>]*)>/g;
  let cursor = 0;
  while (cursor < xml.length) {
    open.lastIndex = cursor;
    const match = open.exec(xml);
    if (!match) break;
    const tag = match[1];
    if ((match[2] ?? "").trim().endsWith("/")) {
      cursor = open.lastIndex;
      continue;
    }
    const start = open.lastIndex;
    const close = new RegExp(`<(/?)${escapeRegExp(tag)}\\b[^>]*?(/?)>`, "g");
    close.lastIndex = start;
    let depth = 1;
    let innerEnd = xml.length;
    let after = xml.length;
    let found: RegExpExecArray | null;
    while ((found = close.exec(xml))) {
      if (found[0].endsWith("/>")) continue;
      if (found[1] === "/") {
        depth -= 1;
        if (depth === 0) {
          innerEnd = found.index;
          after = close.lastIndex;
          break;
        }
      } else {
        depth += 1;
      }
    }
    items.push({ tag, inner: xml.slice(start, innerEnd) });
    cursor = Math.max(after, start);
  }
  return items;
}

// ------------------------------------------------------------------ 几何

interface Xfrm {
  off: { x: number; y: number };
  ext: { cx: number; cy: number };
  chOff?: { x: number; y: number };
  chExt?: { cx: number; cy: number };
  /** 旋转，单位度（OOXML 是 1/60000 度）。 */
  rotation: number;
  /** 水平/垂直翻转：本应用元素模型不支持，导入时降级为不翻转并告警。 */
  flipped: boolean;
}

function emuNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** EMU → 画布像素（1px = 9525 EMU，96dpi）。 */
export function emuToPx(emu: number): number {
  return Math.round(emu / EMU_PER_PIXEL);
}

function parseXfrm(container: string | undefined, tag = "a:xfrm"): Xfrm | undefined {
  const attrs = tagAttrs(container, tag);
  if (!attrs) return undefined;
  const inner = tagBlock(container, tag) ?? "";
  const off = tagAttrs(inner, "a:off") ?? {};
  const ext = tagAttrs(inner, "a:ext") ?? {};
  const xfrm: Xfrm = {
    off: { x: emuNumber(off.x), y: emuNumber(off.y) },
    ext: { cx: emuNumber(ext.cx), cy: emuNumber(ext.cy) },
    rotation: emuNumber(attrs.rot) / 60_000,
    flipped: attrs.flipH === "1" || attrs.flipV === "1",
  };
  const chOff = tagAttrs(inner, "a:chOff");
  const chExt = tagAttrs(inner, "a:chExt");
  if (chOff) xfrm.chOff = { x: emuNumber(chOff.x), y: emuNumber(chOff.y) };
  if (chExt) xfrm.chExt = { cx: emuNumber(chExt.cx), cy: emuNumber(chExt.cy) };
  return xfrm;
}

interface PxBox {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

/** 2D 仿射矩阵：x' = a·x + c·y + e，y' = b·x + d·y + f。 */
interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** 组合矩阵：先应用 inner，再应用 outer。 */
function multiplyMatrix(outer: Matrix, inner: Matrix): Matrix {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 把子坐标系里的元素框映射到画布坐标：中心点走矩阵，宽高按矩阵的轴缩放，
 * 旋转叠加矩阵的旋转分量（组合整体旋转在导入时同样保真）。
 */
function placeBox(box: PxBox, matrix: Matrix): PxBox {
  const center = {
    x: matrix.a * (box.x + box.w / 2) + matrix.c * (box.y + box.h / 2) + matrix.e,
    y: matrix.b * (box.x + box.w / 2) + matrix.d * (box.y + box.h / 2) + matrix.f,
  };
  const scaleX = Math.hypot(matrix.a, matrix.b);
  const scaleY = Math.hypot(matrix.c, matrix.d);
  const angle = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
  const w = Math.max(0.01, box.w * scaleX);
  const h = Math.max(0.01, box.h * scaleY);
  return {
    x: round2(center.x - w / 2),
    y: round2(center.y - h / 2),
    w: round2(w),
    h: round2(h),
    rotation: normalizeRotation(box.rotation + angle),
  };
}

/** 组合自身的坐标变换（stored 子坐标 → 父坐标），可继续叠加外层矩阵。 */
function groupMatrix(xfrm: Xfrm, parent: Matrix): Matrix {
  const offX = emuToPx(xfrm.off.x);
  const offY = emuToPx(xfrm.off.y);
  const extX = emuToPx(xfrm.ext.cx);
  const extY = emuToPx(xfrm.ext.cy);
  const chOffX = emuToPx(xfrm.chOff?.x ?? 0);
  const chOffY = emuToPx(xfrm.chOff?.y ?? 0);
  const chExtX = emuToPx(xfrm.chExt?.cx ?? 0);
  const chExtY = emuToPx(xfrm.chExt?.cy ?? 0);
  const sx = chExtX > 0 && extX > 0 ? extX / chExtX : 1;
  const sy = chExtY > 0 && extY > 0 ? extY / chExtY : 1;
  const theta = (xfrm.rotation * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const centerX = offX + extX / 2;
  const centerY = offY + extY / 2;
  // 先映射到组合自身坐标系：q = off + (p - chOff) * s（q 的常量项）。
  const qx = offX - sx * chOffX;
  const qy = offY - sy * chOffY;
  const local: Matrix = {
    a: cos * sx,
    b: sin * sx,
    c: -sin * sy,
    d: cos * sy,
    e: centerX + cos * (qx - centerX) - sin * (qy - centerY),
    f: centerY + sin * (qx - centerX) + cos * (qy - centerY),
  };
  return multiplyMatrix(parent, local);
}

// ------------------------------------------------------------------ 颜色

const PALETTE_FALLBACK = ["#8B5CF6", "#F59E0B", "#10B981", "#EF4444", "#0EA5E9", "#EC4899"];

/** OOXML schemeClr → CSS 颜色（导入的演示统一使用默认主题）。 */
function schemeColor(value: string, theme: DeckTheme): string | undefined {
  const map: Record<string, string> = {
    bg1: "#FFFFFF",
    lt1: "#FFFFFF",
    bg2: theme.background,
    lt2: theme.background,
    tx1: theme.textColor,
    dk1: theme.textColor,
    tx2: theme.textColor,
    dk2: theme.textColor,
    accent1: theme.accent,
    accent2: theme.accent2,
    accent3: PALETTE_FALLBACK[0],
    accent4: PALETTE_FALLBACK[1],
    accent5: PALETTE_FALLBACK[2],
    accent6: PALETTE_FALLBACK[3],
    hlink: theme.accent,
    folHlink: PALETTE_FALLBACK[0],
  };
  return map[value.toLowerCase()];
}

/** 从一个填充节点（solidFill / gradFill）里取第一个颜色。 */
function firstFillColor(fillXml: string | undefined, theme: DeckTheme): string | undefined {
  if (!fillXml) return undefined;
  const srgb = /<a:srgbClr\b[^>]*\bval="([0-9a-fA-F]{6})"/.exec(fillXml);
  if (srgb) return `#${srgb[1].toUpperCase()}`;
  const scheme = /<a:schemeClr\b[^>]*\bval="([A-Za-z0-9]+)"/.exec(fillXml);
  if (scheme) return schemeColor(scheme[1], theme);
  return undefined;
}

interface FillResult {
  color?: string;
  gradient: boolean;
}

/** 读取容器里的填充色；渐变填充降级为第一个颜色并标记 `gradient`。 */
function extractFill(container: string | undefined, theme: DeckTheme): FillResult {
  if (!container) return { gradient: false };
  const withoutLine = stripTagBlocks(container, ["a:ln"]);
  if (/<a:noFill\b/.test(withoutLine)) return { gradient: false };
  const gradient = tagBlock(withoutLine, "a:gradFill");
  if (gradient !== undefined) {
    return { color: firstFillColor(gradient, theme), gradient: true };
  }
  const solid = tagBlock(withoutLine, "a:solidFill");
  if (solid !== undefined) return { color: firstFillColor(solid, theme), gradient: false };
  return { gradient: false };
}

interface LineStyle {
  color?: string;
  widthPx: number;
}

/** 读取 `<a:ln>` 的描边颜色与宽度。 */
function extractLine(spPr: string | undefined, theme: DeckTheme): LineStyle {
  const attrs = tagAttrs(spPr, "a:ln");
  if (!attrs) return { widthPx: 0 };
  const inner = tagBlock(spPr, "a:ln") ?? "";
  const color = extractFill(inner, theme).color;
  const widthEmu = emuNumber(attrs.w);
  const widthPx = widthEmu > 0 ? Math.max(1, Math.round(widthEmu / EMU_PER_PIXEL)) : 0;
  return { color, widthPx };
}

// ------------------------------------------------------------------ 关系与 part

interface Relationship {
  target: string;
  external: boolean;
  type: string;
}

/** OOXML 内部 part 路径归一化（相对 base part 解析 `../` 与根路径）。 */
export function resolvePartPath(basePart: string, target: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return target;
  if (target.startsWith("/")) return target.slice(1).toLowerCase();
  const baseDir = basePart.includes("/") ? basePart.slice(0, basePart.lastIndexOf("/")) : "";
  const stack: string[] = [];
  for (const segment of `${baseDir}/${target}`.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") stack.pop();
    else stack.push(segment);
  }
  return stack.join("/").toLowerCase();
}

function parseRelationships(xml: string | undefined, basePart: string): Map<string, Relationship> {
  const map = new Map<string, Relationship>();
  if (!xml) return map;
  for (const match of xml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = readXmlAttrs(match[1]);
    const id = attrs.Id ?? attrs.id;
    const target = attrs.Target ?? attrs.target;
    if (!id || !target) continue;
    const external = (attrs.TargetMode ?? "").toLowerCase() === "external";
    map.set(id, {
      target: external ? target : resolvePartPath(basePart, target),
      external,
      type: attrs.Type ?? "",
    });
  }
  return map;
}

function relsPartOf(part: string): string {
  const slash = part.lastIndexOf("/");
  const dir = slash < 0 ? "" : part.slice(0, slash + 1);
  const name = slash < 0 ? part : part.slice(slash + 1);
  return `${dir}_rels/${name}.rels`;
}

function slideNumber(part: string): number {
  const match = /slide(\d+)\.xml$/i.exec(part);
  return match ? Number(match[1]) : 0;
}

/** 按 presentation.xml 的 `sldIdLst` + rels 得到幻灯片 part 顺序；失败时按文件名排序。 */
export function listSlideParts(zip: ZipFile): string[] {
  const presentation = zip.text("ppt/presentation.xml");
  if (presentation === undefined) {
    throw new PptxImportError("这不是有效的 PPTX：缺少 ppt/presentation.xml", "bad_pptx");
  }
  const rels = parseRelationships(zip.text("ppt/_rels/presentation.xml.rels"), "ppt/presentation.xml");
  const ordered: string[] = [];
  const idList = tagBlock(presentation, "p:sldIdLst") ?? "";
  for (const match of idList.matchAll(/<p:sldId\b([^>]*?)\/?>/g)) {
    const attrs = readXmlAttrs(match[1]);
    const relId = attrs["r:id"] ?? attrs.id ?? "";
    const rel = rels.get(relId);
    if (!rel || rel.external || !zip.get(rel.target)) continue;
    ordered.push(rel.target);
  }
  if (ordered.length) return [...new Set(ordered)];
  return zip.names
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((left, right) => slideNumber(left) - slideNumber(right));
}

/** `p:sldSz` 的 EMU 尺寸 → 本应用支持的画布 px（不合法/超出范围时缩放或回退默认）。 */
export function mapImportedSize(widthEmu: number, heightEmu: number, warnings: string[]): DeckSize {
  const rawWidth = Math.round(emuNumber(widthEmu) / EMU_PER_PIXEL);
  const rawHeight = Math.round(emuNumber(heightEmu) / EMU_PER_PIXEL);
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight) || rawWidth <= 0 || rawHeight <= 0) {
    warnings.push("无法读取 PPTX 画布尺寸，已使用默认 960×540");
    return { ...DEFAULT_SIZE };
  }
  const aspect = rawWidth / rawHeight;
  if (!Number.isFinite(aspect) || aspect < MIN_CANVAS_ASPECT || aspect > MAX_CANVAS_ASPECT) {
    warnings.push(`PPTX 画布 ${rawWidth}×${rawHeight} 的宽高比超出支持范围（0.8–2.4），已改用默认 960×540`);
    return { ...DEFAULT_SIZE };
  }
  let scale = Math.min(1, MAX_CANVAS_WIDTH / rawWidth, MAX_CANVAS_HEIGHT / rawHeight);
  scale = Math.max(scale, 480 / rawWidth, 360 / rawHeight);
  const width = Math.round(rawWidth * scale);
  const height = Math.round(rawHeight * scale);
  const valid = validateSize({ width, height });
  if (!valid) {
    warnings.push(`PPTX 画布 ${rawWidth}×${rawHeight} 无法映射到支持尺寸，已改用默认 960×540`);
    return { ...DEFAULT_SIZE };
  }
  if (valid.width !== rawWidth || valid.height !== rawHeight) {
    warnings.push(`PPTX 画布 ${rawWidth}×${rawHeight} 已映射为 ${valid.width}×${valid.height}`);
  }
  return valid;
}

function readSlideSize(presentation: string, warnings: string[]): DeckSize {
  const attrs = tagAttrs(presentation, "p:sldSz");
  if (!attrs) {
    warnings.push("PPTX 缺少画布尺寸定义，已使用默认 960×540");
    return { ...DEFAULT_SIZE };
  }
  return mapImportedSize(emuNumber(attrs.cx), emuNumber(attrs.cy), warnings);
}

function readCoreTitle(zip: ZipFile): string {
  const core = zip.text("docProps/core.xml");
  if (!core) return "";
  const title = /<dc:title>([\s\S]*?)<\/dc:title>/.exec(core)?.[1] ?? "";
  const text = decodeXmlEntities(title).trim();
  // 常见生成器会把「PowerPoint Presentation / PptxGenJS Presentation」之类的占位标题
  // 写进 core.xml，不算真标题，回退到首页文本。
  if (!text || /^(?:powerpoint|pptxgenjs) presentation$/i.test(text)) return "";
  return rawText(text, 200);
}

// ------------------------------------------------- 动画 / 切换 / 分节导入（Batch 7）

/** 单页最多解析的动画条数（超出部分忽略并 warning，避免恶意文件拖慢导入）。 */
export const PPTX_MAX_TIMING_ANIMATIONS = 500;

/** PPTX 切换预设（`p:transition` 的子元素）→ deck 的六种切换；无法识别返回 undefined。 */
function mapTransitionPreset(preset: string, direction: string): { transition: SlideTransition; warning?: string } | undefined {
  if (preset === "fade") return { transition: "fade" };
  if (preset === "zoom") {
    // deck 的 zoom 语义是「放大进入」，PowerPoint 的 zoom out 是退出方向，模型没有对应项。
    if (!direction || direction === "in") return { transition: "zoom" };
    return { transition: "none", warning: "切换效果「zoom out（缩小退出）」暂不支持导入，已忽略" };
  }
  if (preset === "push") return { transition: "push" };
  if (preset === "wipe") return { transition: "wipe" };
  if (preset === "cover") {
    // 导出映射：slide → cover dir="l"，cover → cover dir="d"；其余方向按近似语义归类。
    if (direction === "l" || direction === "r") return { transition: "slide" };
    if (direction === "d" || direction === "u") return { transition: "cover" };
    return { transition: "slide" };
  }
  return undefined;
}

export interface ParsedPptxTransition {
  /** 映射后的 deck 切换；无法识别时为 "none"（同时给 `warning`）。 */
  transition: SlideTransition;
  /** OOXML 预设子元素名（fade / cover / zoom / push / wipe…），便于调试与测试。 */
  preset?: string;
  /** 预设方向（cover/push 的 l/r/u/d，zoom 的 in/out）。 */
  direction?: string;
  /** 切换速度（slow / med / fast）；本应用模型不保存速度，仅解析返回。 */
  spd?: string;
  /** 点击是否翻页（OOXML `advClick`，缺省 true）。 */
  advClick: boolean;
  /** 自动换片时间（毫秒，`advTm`）。 */
  advTm?: number;
  warning?: string;
}

/**
 * 解析一页 slide XML 里的 `<p:transition>`（pptx-post 导出的结构：
 * `<p:transition spd="med" advClick="1"><p:fade/></p:transition>`）。
 *
 * - 找不到 `<p:transition>` → 返回 undefined（不是错误，等价 `transition:"none"`）；
 * - 能识别的六种切换 → 映射到 `SlideTransition`；
 * - 无法识别的预设（split / circle / zoom out…）→ `transition:"none"` + 中文 `warning`，
 *   调用方按页聚合进导入 warnings。
 */
export function parseTransitionXml(xml: string): ParsedPptxTransition | undefined {
  if (!xml || !/<p:transition\b/.test(xml)) return undefined;
  const attrs = tagAttrs(xml, "p:transition") ?? {};
  const block = tagBlock(xml, "p:transition") ?? "";
  const parsed: ParsedPptxTransition = {
    transition: "none",
    ...(attrs.spd ? { spd: attrs.spd } : {}),
    advClick: attrs.advClick !== "0" && attrs.advClick !== "false",
  };
  const advTm = Number(attrs.advTm);
  if (Number.isFinite(advTm) && advTm > 0) parsed.advTm = Math.round(advTm);
  // 第一个非扩展子元素即切换预设（`p:extLst` 是命名空间扩展，不参与切换语义）。
  let preset = "";
  let direction = "";
  for (const match of block.matchAll(/<p:([A-Za-z][A-Za-z0-9]*)\b([^>]*?)\/?>/g)) {
    const name = match[1];
    if (name === "extLst" || name === "cond") continue;
    preset = name;
    direction = readXmlAttrs(match[2]).dir ?? "";
    break;
  }
  if (!preset) {
    parsed.warning = "幻灯片切换缺少效果定义，已按「无切换」导入";
    return parsed;
  }
  parsed.preset = preset;
  if (direction) parsed.direction = direction;
  const mapped = mapTransitionPreset(preset, direction);
  if (!mapped) {
    parsed.warning = `切换效果「${preset}」暂不支持导入，已忽略`;
    return parsed;
  }
  parsed.transition = mapped.transition;
  if (mapped.warning) parsed.warning = mapped.warning;
  return parsed;
}

/** `p:cTn presetID/presetSubtype` 的方向编码（1 上 / 2 右 / 4 下 / 8 左）。 */
const TIMING_SUBTYPE_DIRECTIONS: Readonly<Record<number, AnimationDirection>> = {
  1: "up",
  2: "right",
  4: "down",
  8: "left",
};

/**
 * 读取动画行为里的方向：优先用 Fly In / Fly Out 的坐标值（`#ppt_x` 0-/1+ 偏移），
 * 取不到时回退 presetSubtype。pptx-post 对 slideIn / flyIn 使用同一套坐标。
 */
function timingDirection(inner: string, subtype: number): AnimationDirection | undefined {
  const values = [...inner.matchAll(/<p:strVal\b[^>]*\bval="([^"]*)"/g)].map((match) => match[1] ?? "");
  const text = values.join(" ");
  if (/1\+(?:#)?ppt_w/.test(text)) return "right";
  if (/0-(?:#)?ppt_w/.test(text)) return "left";
  if (/1\+(?:#)?ppt_h/.test(text)) return "down";
  if (/0-(?:#)?ppt_h/.test(text)) return "up";
  return TIMING_SUBTYPE_DIRECTIONS[subtype];
}

interface TimingPresetMapping {
  type: AnimationType;
  direction?: AnimationDirection;
}

/**
 * PowerPoint 原生预设（presetID / presetClass）→ deck 的 11 种动画（pptx-post 反向映射）。
 *
 * - 进入：Fade 10 → fade、Fly In 2 → slideIn/flyIn（PPTX 里两者同为一个预设，按方向近似
 *   区分：左右方向视为 slideIn、上下方向视为 flyIn）、Zoom 23 → zoomIn；
 * - 强调：Grow/Shrink 6（带 autoRev 自动反转 = pulse，否则 grow）、Spin 8 → turn、
 *   Change Fill/Font Color 1/3 → color；
 * - 退出：Fade 10 → exitFade、Fly Out 2 → exitSlide、Zoom 23 → exitZoom；
 * - 其它预设返回 undefined（调用方忽略并 warning）。
 */
function mapTimingPreset(
  presetClass: string,
  presetId: number,
  subtype: number,
  autoReverse: boolean,
  inner: string,
): TimingPresetMapping | undefined {
  const klass = presetClass.trim().toLowerCase();
  if (klass === "entr" || klass === "entrance") {
    if (presetId === 10) return { type: "fade" };
    if (presetId === 2) {
      const direction = timingDirection(inner, subtype) ?? "left";
      // PPTX 的 Fly In 同时承载本应用的滑入 / 飞入；水平方向更接近 slideIn。
      return direction === "left" || direction === "right"
        ? { type: "slideIn", direction }
        : { type: "flyIn", direction };
    }
    if (presetId === 23) return { type: "zoomIn" };
    return undefined;
  }
  if (klass === "emph" || klass === "emphasis") {
    if (presetId === 6) return { type: autoReverse ? "pulse" : "grow" };
    if (presetId === 8) return { type: "turn" };
    if (presetId === 1 || presetId === 3) return { type: "color" };
    return undefined;
  }
  if (klass === "exit") {
    if (presetId === 10) return { type: "exitFade" };
    if (presetId === 2) return { type: "exitSlide", direction: timingDirection(inner, subtype) ?? "right" };
    if (presetId === 23) return { type: "exitZoom" };
    return undefined;
  }
  return undefined;
}

export interface ParsedTimingAnimation {
  /** 目标形状 id（`p:spTgt@spid`）；时间树里找不到目标时为 null。 */
  shapeId: number | null;
  presetId: number;
  presetClass: string;
  presetSubtype: number;
  /** 相对页面开始放映的绝对开始时间（毫秒，来自包裹 cTn 的 delay 累加）。 */
  startMs: number;
  /** 时长（毫秒；`autoRev` 动画已按两段折算回总时长，与 deck 的 durationMs 同语义）。 */
  durationMs: number;
  /** 动画行内行为 cTn 的原始 dur（autoRev 动画为总时长的一半）。 */
  behaviorDurationMs: number;
  autoReverse: boolean;
  /** 映射到的 deck 动画类型；无法识别时为 undefined。 */
  type?: AnimationType;
  direction?: AnimationDirection;
  /** 无法识别 / 缺少目标时的中文原因（调用方聚合进 warnings）。 */
  warning?: string;
}

export interface ParsedTiming {
  animations: ParsedTimingAnimation[];
  /** 去重后的中文警告（不含页码，调用方补「第 N 页」）。 */
  warnings: string[];
}

interface TimingRowFrame {
  attrs: Record<string, string>;
  innerStart: number;
  /** 所有外层 cTn 自身 stCondLst 的 delay 累加（毫秒）。 */
  ancestorDelayMs: number;
}

/** 读取一段 XML 开头（经过前导空白后）的 `<p:stCondLst>` 里第一个数值 delay。 */
function leadingConditionDelay(xml: string): number | undefined {
  const block = /^\s*<p:stCondLst\b[^>]*>([\s\S]*?)<\/p:stCondLst>/.exec(xml);
  if (!block) return undefined;
  const cond = /<p:cond\b[^>]*\bdelay="(\d+)"/.exec(block[1]);
  if (!cond) return undefined;
  const value = Number(cond[1]);
  return Number.isFinite(value) ? value : undefined;
}

/** 动画行内行为 cTn 的最大 dur（毫秒）；只有 `p:set` 的占位行为时返回 0。 */
function timingBehaviorDuration(inner: string): number {
  let duration = 0;
  for (const match of inner.matchAll(/<p:cTn\b[^>]*\bdur="(\d+)"/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > duration) duration = value;
  }
  return duration;
}

interface TimingRowRecord {
  attrs: Record<string, string>;
  inner: string;
  startMs: number;
}

/** 扫描 slide XML 中所有带 presetID 的 `p:cTn` 动画行（深度配对，忽略自闭合行为 cTn）。 */
function readTimingRows(xml: string): TimingRowRecord[] {
  const rows: TimingRowRecord[] = [];
  const stack: TimingRowFrame[] = [];
  const token = /<p:cTn\b([^>]*?)(\/?)>|<\/p:cTn\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = token.exec(xml))) {
    if (match[0].startsWith("</")) {
      const frame = stack.pop();
      if (!frame) continue;
      if (frame.attrs.presetID === undefined) continue;
      const inner = xml.slice(frame.innerStart, match.index);
      rows.push({
        attrs: frame.attrs,
        inner,
        startMs: frame.ancestorDelayMs + (leadingConditionDelay(inner) ?? 0),
      });
      continue;
    }
    const attrs = readXmlAttrs(match[1]);
    const selfClosing = match[0].endsWith("/>");
    if (selfClosing) {
      // 极少见：整条动画行自闭合（只有预设、没有行为）。仍作为一条动画返回。
      if (attrs.presetID !== undefined) rows.push({ attrs, inner: "", startMs: 0 });
      continue;
    }
    // 动画行相对开始时间 = 所有外层 cTn 的 delay 之和（pptx-post 写在包裹 cTn 上）。
    let ancestorDelayMs = 0;
    for (const frame of stack) {
      const segment = xml.slice(frame.innerStart, match.index);
      ancestorDelayMs += leadingConditionDelay(segment) ?? 0;
    }
    stack.push({ attrs, innerStart: token.lastIndex, ancestorDelayMs });
  }
  return rows;
}

/**
 * 解析一页 slide XML 的 `<p:timing>` 时间树（pptx-post 写入的 PowerPoint 标准结构）：
 *
 * ```
 * p:timing > p:tnLst > p:par > p:cTn(tmRoot) > p:seq > p:cTn(mainSeq)
 *   > p:par > p:cTn(自动触发) > 每个动画: p:par > p:cTn(delay=startMs) > p:par
 *     > p:cTn(presetID/presetClass/presetSubtype …) > p:childTnLst > 行为
 * ```
 *
 * 对每个 `p:cTn[presetID]` 读取目标（`p:spTgt@spid`）、起止时间（外层 delay 累加 / 内层
 * 行为 dur）、`autoRev` 与方向，并反向映射成 11 种 deck 动画。找不到 `<p:timing>` 返回
 * undefined；时间树为空返回空结果；无法识别的预设进 `warnings`（其余行仍保留）。
 */
export function parseTimingXml(xml: string): ParsedTiming | undefined {
  if (!xml || !/<p:timing\b/.test(xml)) return undefined;
  const warnings = new Set<string>();
  const rows = readTimingRows(xml);
  if (rows.length > PPTX_MAX_TIMING_ANIMATIONS) {
    warnings.add(`动画过多，仅解析前 ${PPTX_MAX_TIMING_ANIMATIONS} 个`);
  }
  const animations: ParsedTimingAnimation[] = [];
  for (const row of rows.slice(0, PPTX_MAX_TIMING_ANIMATIONS)) {
    const presetId = Number(row.attrs.presetID);
    const presetClass = row.attrs.presetClass ?? "";
    const presetSubtype = Number(row.attrs.presetSubtype ?? 0);
    const autoReverse = row.attrs.autoRev === "1" || row.attrs.autoRev === "true";
    const shapeMatch = /<p:spTgt\b[^>]*\bspid="(\d+)"/.exec(row.inner);
    const behaviorDurationMs = timingBehaviorDuration(row.inner);
    const durationMs = autoReverse ? Math.max(1, behaviorDurationMs * 2) : behaviorDurationMs || DEFAULT_ANIMATION_DURATION;
    const mapped = Number.isFinite(presetId)
      ? mapTimingPreset(presetClass, presetId, Number.isFinite(presetSubtype) ? presetSubtype : 0, autoReverse, row.inner)
      : undefined;
    const animation: ParsedTimingAnimation = {
      shapeId: shapeMatch ? Number(shapeMatch[1]) : null,
      presetId: Number.isFinite(presetId) ? presetId : 0,
      presetClass,
      presetSubtype: Number.isFinite(presetSubtype) ? presetSubtype : 0,
      startMs: Math.max(0, Math.round(row.startMs)),
      durationMs: Math.max(1, Math.round(durationMs)),
      behaviorDurationMs: Math.max(0, Math.round(behaviorDurationMs)),
      autoReverse,
      ...(mapped ? { type: mapped.type } : {}),
      ...(mapped?.direction ? { direction: mapped.direction } : {}),
    };
    if (!mapped) {
      const detail = `无法识别的动画预设（presetID ${animation.presetId} / presetClass ${presetClass || "未知"}），已忽略`;
      animation.warning = detail;
      warnings.add(detail);
    }
    if (!shapeMatch) animation.warning = "动画缺少目标形状（p:spTgt spid），已忽略";
    animations.push(animation);
  }
  return { animations, warnings: [...warnings] };
}

// ------------------------------------------------------------------ 分节解析

export interface ParsedPptxSection {
  name: string;
  /** presentation.xml 里 `p:sldId/@id` 的编号（字符串，保持 OOXML 原样）。 */
  sldIds: string[];
}

/**
 * 解析 `ppt/presentation.xml` 的 PowerPoint 2010 分节（`p14:sectionLst`，
 * 由 pptx-post 的 `sectionExtensionXml()` 写入 extLst）：
 *
 * - 没有分节扩展 → undefined（旧 PPTX 完全兼容）；
 * - 有扩展但解析不出任何节 → 空数组（调用方给一次中文 warning）；
 * - 节名做 XML 实体还原；节内页按 `p14:sldId@id` 原样返回，页序号映射由调用方完成。
 */
export function parseSectionsXml(presentationXml: string): ParsedPptxSection[] | undefined {
  if (!presentationXml || !/<(?:p14:)?sectionLst\b/.test(presentationXml)) return undefined;
  const listBlock =
    /<p14:sectionLst\b[^>]*>([\s\S]*?)<\/p14:sectionLst>/.exec(presentationXml) ??
    /<sectionLst\b[^>]*>([\s\S]*?)<\/sectionLst>/.exec(presentationXml);
  // 扩展存在但 sectionLst 不完整（损坏/被截断）：返回空数组由调用方 warning。
  if (!listBlock) return [];
  const sections: ParsedPptxSection[] = [];
  for (const match of listBlock[1].matchAll(/<p14:section\b([^>]*?)(?:\/>|>([\s\S]*?)<\/p14:section>)/g)) {
    const attrs = readXmlAttrs(match[1]);
    const name = (attrs.name ?? "").trim();
    const inner = match[2] ?? "";
    const sldIds = [...inner.matchAll(/<p14:sldId\b([^>]*?)\/?>/g)]
      .map((entry) => readXmlAttrs(entry[1]).id ?? "")
      .filter(Boolean);
    sections.push({ name, sldIds });
  }
  return sections;
}

/** 一页里的动画导入容量 / 冲突统计（用于按页聚合中文 warnings）。 */
interface TimingImportTally {
  missingTargets: number;
  conflicting: number;
}

/**
 * 把解析出的时间树动画挂到导入元素上：spid 顺序 ↔ 元素顺序映射、同元素多动画按
 * 「进入 > 强调 > 退出」保留一个、按时间树顺序重建串行 `delayMs` / `durationMs` / `order`。
 */
function applyTimingToSlide(slideXml: string, elements: Array<Record<string, unknown>>, pageIndex: number, warnings: string[]): void {
  const timing = parseTimingXml(slideXml);
  if (!timing) return;
  const pageLabel = `第 ${pageIndex + 1} 页`;
  for (const warning of timing.warnings) warnings.push(`${pageLabel}：${warning}`);
  if (!timing.animations.length || !elements.length) return;
  const tally: TimingImportTally = { missingTargets: 0, conflicting: 0 };
  // spid → 元素下标：导出时顶层形状按元素顺序写入，导入元素按同一文档顺序生成。
  const refs = readSlideShapeRefs(slideXml);
  const spidToIndex = new Map<number, number>();
  if (refs.length && refs.length === elements.length) {
    refs.forEach((ref, index) => spidToIndex.set(ref.id, index));
  } else if (refs.length) {
    const count = Math.min(refs.length, elements.length);
    refs.slice(0, count).forEach((ref, index) => spidToIndex.set(ref.id, index));
    warnings.push(
      `${pageLabel}：动画目标形状 ${refs.length} 个与导入元素 ${elements.length} 个数量不一致，已按顺序尽力匹配前 ${count} 个元素`,
    );
  } else {
    const shapeIds = [...new Set(timing.animations.map((animation) => animation.shapeId).filter((id): id is number => id !== null))].sort(
      (left, right) => left - right,
    );
    const count = Math.min(shapeIds.length, elements.length);
    shapeIds.slice(0, count).forEach((id, index) => spidToIndex.set(id, index));
    warnings.push(`${pageLabel}：无法读取幻灯片形状编号，动画已按出现顺序尽力匹配到前 ${count} 个元素`);
  }
  const PRIORITY: Record<AnimationGroup, number> = { enter: 0, emphasis: 1, exit: 2 };
  interface Candidate {
    index: number;
    type: AnimationType;
    direction?: AnimationDirection;
    startMs: number;
    durationMs: number;
    treeOrder: number;
  }
  const byElement = new Map<number, Candidate[]>();
  let treeOrder = 0;
  for (const animation of timing.animations) {
    const current = treeOrder;
    treeOrder += 1;
    if (!animation.type) continue;
    if (animation.shapeId === null) {
      tally.missingTargets += 1;
      continue;
    }
    const index = spidToIndex.get(animation.shapeId);
    if (index === undefined) {
      tally.missingTargets += 1;
      continue;
    }
    const candidate: Candidate = {
      index,
      type: animation.type,
      ...(animation.direction ? { direction: animation.direction } : {}),
      startMs: animation.startMs,
      durationMs: animation.durationMs,
      treeOrder: current,
    };
    const list = byElement.get(index);
    if (list) list.push(candidate);
    else byElement.set(index, [candidate]);
  }
  const selected: Candidate[] = [];
  for (const list of byElement.values()) {
    // 同一元素多阶段（进入 + 强调 / 退出）：模型每元素只存一段动画，按优先级保留一个。
    const winner = [...list].sort((left, right) => {
      const rank = PRIORITY[animationGroupOf(left.type)] - PRIORITY[animationGroupOf(right.type)];
      return rank || left.treeOrder - right.treeOrder;
    })[0];
    if (list.length > 1) tally.conflicting += list.length - 1;
    if (winner) selected.push(winner);
  }
  selected.sort((left, right) => left.treeOrder - right.treeOrder);
  // Batch 14：按时间树的绝对开始时间重建「之后 / 同时」。
  // - 同组内 `start < 紧邻上一项结束`（至少早 1ms）→「同时」，
  //   `delayMs = start - 上一项开始`（可能为 0）；否则「之后」= start - 上一项结束（≥0）；
  // - 分组切换（进入 → 强调 → 退出）时，上一项结束按**上一组最晚结束时间**（分组屏障）计算，
  //   这样重新规范化后组起点与导入的绝对时间一致。
  let previousStart: number | null = null;
  let previousEnd = 0;
  let currentGroup: AnimationGroup | null = null;
  let groupMaxEnd = 0;
  selected.forEach((candidate, order) => {
    const start = Math.max(0, candidate.startMs);
    const group = animationGroupOf(candidate.type);
    if (group !== currentGroup) {
      currentGroup = group;
      previousStart = null;
      previousEnd = groupMaxEnd;
    }
    const withPrevious = previousStart !== null && start < previousEnd - 1;
    const delayMs = withPrevious ? Math.max(0, start - (previousStart as number)) : Math.max(0, start - previousEnd);
    const animation: Record<string, unknown> = {
      type: candidate.type,
      durationMs: candidate.durationMs,
      delayMs,
      order,
    };
    if (candidate.direction) animation.direction = candidate.direction;
    if (withPrevious) animation.startMode = "with";
    elements[candidate.index].animation = animation;
    previousStart = start;
    previousEnd = start + candidate.durationMs;
    groupMaxEnd = Math.max(groupMaxEnd, previousEnd);
  });
  if (tally.missingTargets) warnings.push(`${pageLabel}：有 ${tally.missingTargets} 个动画找不到对应元素，已忽略`);
  if (tally.conflicting) {
    warnings.push(`${pageLabel}：同一元素有多个动画，按「进入 > 强调 > 退出」只保留 1 个（共忽略 ${tally.conflicting} 个）`);
  }
}

// ------------------------------------------------------------------ 幻灯片解析

interface SlideSink {
  elements: Array<Record<string, unknown>>;
  skipped: Record<string, number>;
  degraded: Record<string, number>;
  hasTitle: boolean;
  hasBody: boolean;
  /** Batch 10：需要把 rId→幻灯片的跳转链接在整稿规范化后翻译成 slideId。 */
  pendingLinks: Array<{ tempId: string; slideIndex: number }>;
}

/**
 * Batch 10：PPTX 超链接解析结果。
 * - `url`：外部网址（`Relationship Type=.../hyperlink` + TargetMode External）；
 * - `slideIndex`：页内跳转（`ppaction://hlinksldjump`，rId → 目标 slide part → 导入页序）。
 */
interface ImportedLinkTarget {
  url?: string;
  slideIndex?: number;
}

interface ImageBudget {
  totalBytes: number;
  warnedTotal: boolean;
}

interface SlideContext {
  zip: ZipFile;
  theme: DeckTheme;
  size: DeckSize;
  pageIndex: number;
  warnings: string[];
  images: ImageBudget;
  imageCache: Map<string, string | undefined>;
  /** Batch 10：当前幻灯片 part 与 slide part → 导入页序映射（跳页链接反解用）。 */
  slidePart: string;
  slideIndexByPart: Map<string, number>;
  /** 当前页 rels 的 rId → 链接目标解析器（由 parseSlide 注入，parseSp/parseRun 使用）。 */
  resolveLink: (rId: string) => ImportedLinkTarget | undefined;
  /** 跳页链接的临时元素 id 计数器（整份导入共享）。 */
  linkIdCounter: { next: number };
}

function emptyLinkResolver(): ImportedLinkTarget | undefined {
  return undefined;
}

function readHlinkClick(xml: string): { rId: string; action: string } | undefined {
  const match = /<a:hlinkClick\b([^>]*?)\/?>/.exec(xml);
  if (!match) return undefined;
  const attrs = readXmlAttrs(match[1]);
  const rId = attrs["r:id"] ?? attrs["relationship:id"] ?? "";
  return { rId, action: attrs.action ?? "" };
}

/** 读取 OOXML 元素的链接（`p:cNvPr/a:hlinkClick`），经 rels 解析成可导入的链接目标。 */
function readElementLink(xml: string, context: SlideContext): ImportedLinkTarget | undefined {
  const click = readHlinkClick(xml);
  if (!click || !click.rId) return undefined;
  return context.resolveLink(click.rId);
}

/**
 * Batch 10：从文本 runs 的 `a:hlinkClick` 反推行级链接。
 * 我们的导出让同一个元素的所有 runs 共用同一个链接，因此「所有 run 链接一致」时升级为
 * 元素级 `link`（并清掉 runs 上的重复链接）；混合链接保留 run 级 `TextRun.link`。
 */
function extractUniformRunLink(paragraphs: Array<Record<string, unknown>>): ImportedLinkTarget | undefined {
  let url: string | undefined;
  let slideIndex: number | undefined;
  let found = false;
  let mixed = false;
  const visit = (callback: (run: Record<string, unknown>) => void): void => {
    for (const paragraph of paragraphs) {
      const runs = Array.isArray(paragraph.runs) ? (paragraph.runs as Array<Record<string, unknown>>) : [];
      for (const run of runs) callback(run);
    }
  };
  visit((run) => {
    const runUrl = typeof run.link === "string" ? run.link : undefined;
    const runSlide = typeof run.__slideLinkIndex === "number" ? (run.__slideLinkIndex as number) : undefined;
    delete run.__slideLinkIndex;
    if (!runUrl && runSlide === undefined) return;
    if (found && (runUrl !== url || runSlide !== slideIndex)) mixed = true;
    found = true;
    url = runUrl;
    slideIndex = runSlide;
  });
  if (!found || mixed) return undefined;
  // 元素级链接已能表达该超链接时，清掉 runs 上的重复链接（导出时会重新写到 runs）。
  visit((run) => {
    delete run.link;
  });
  if (url) return { url };
  return slideIndex !== undefined ? { slideIndex } : undefined;
}

function formatLinkWarning(context: SlideContext, reason: string): void {
  context.warnings.push(`第 ${context.pageIndex + 1} 页：${reason}`);
}

/** 把 PPTX 链接目标写到导入元素上：网址直接写入；跳页用临时 id，整稿规范化后再翻译。 */
function applyImportedLink(
  element: Record<string, unknown>,
  target: ImportedLinkTarget | undefined,
  context: SlideContext,
  sink: SlideSink,
): void {
  if (!target) return;
  if (target.url) {
    element.link = { kind: "url", url: target.url } satisfies ElementLink;
    return;
  }
  if (target.slideIndex !== undefined) {
    const serial = context.linkIdCounter.next;
    context.linkIdCounter.next += 1;
    const tempId = `el_link${serial}_${context.pageIndex}`;
    element.id = tempId;
    sink.pendingLinks.push({ tempId, slideIndex: target.slideIndex });
  }
}

/** 占位符角色映射（Batch 10 / Batch 11）：title/ctrTitle → title、body/subTitle → body、ftr → footer；其它忽略。 */
function placeholderRoleOf(type: string): PlaceholderRole | undefined {
  if (type === "title" || type === "ctrTitle") return "title";
  if (type === "body" || type === "subTitle") return "body";
  // Batch 11：母版页脚占位符（`<p:ph type="ftr"/>` 或 PowerPoint 的 footer 写法）。
  if (type === "ftr" || type === "footer") return "footer";
  return undefined;
}

function bump(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}

/**
 * OOXML `a:prstGeom prst` → 本应用形状（Batch 2：32 种形状都有映射）。
 * 直接使用别名表：`rightArrow → arrow`、`rtTriangle → rightTriangle`、
 * `flowChartProcess → flowProcess`、`leftRightArrow → doubleArrow` 等。
 */
function mapPresetShape(preset: string, sink: SlideSink): ShapeKind {
  if (!preset) return "rect";
  if ((SHAPE_KINDS as readonly string[]).includes(preset) || SHAPE_ALIASES[preset] !== undefined) {
    return normalizeShapeKind(preset);
  }
  bump(sink.degraded, "不支持的形状（已降级为矩形）");
  return "rect";
}

/** 文本段落默认字号（画布 px）：标题 40 / 副标题 26 / 正文 20 / 页脚 14。 */
function defaultFontSize(type: string): number {
  if (type === "title" || type === "ctrTitle") return 40;
  if (type === "subTitle") return 26;
  // Batch 11：页脚占位符在 PowerPoint 里通常是 12–14pt，映射到画布后保持小字号。
  if (type === "ftr" || type === "footer") return 14;
  return 20;
}

interface ParsedParagraph {
  paragraph: Record<string, unknown>;
  text: string;
}

function paragraphPlainText(paragraph: Record<string, unknown>): string {
  const runs = Array.isArray(paragraph.runs) ? (paragraph.runs as Array<Record<string, unknown>>) : [];
  return runs.map((run) => (typeof run.text === "string" ? run.text : "")).join("");
}

function parseRun(
  runInner: string,
  defaultSize: number,
  theme: DeckTheme,
  resolveLink: (rId: string) => ImportedLinkTarget | undefined = emptyLinkResolver,
): Record<string, unknown> | undefined {
  const texts: string[] = [];
  for (const match of runInner.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
    texts.push(decodeXmlEntities(match[1]));
  }
  const text = rawText(texts.join(""), MAX_RUN_TEXT);
  if (!text) return undefined;
  const rPr = tagAttrs(runInner, "a:rPr") ?? {};
  const run: Record<string, unknown> = { text };
  if (rPr.b === "1" || rPr.b === "true") run.bold = true;
  if (rPr.i === "1" || rPr.i === "true") run.italic = true;
  if (rPr.u && rPr.u !== "none") run.underline = true;
  if (rPr.strike && rPr.strike !== "noStrike") run.strike = true;
  const sz = Number(rPr.sz);
  run.size = Number.isFinite(sz) && sz > 0 ? Math.max(6, Math.min(200, Math.round((sz / 100) * PT_TO_PX))) : defaultSize;
  const color = extractFill(runInner, theme).color;
  if (color) run.color = color;
  const latin = tagAttrs(runInner, "a:latin")?.typeface;
  if (latin && !latin.startsWith("+")) run.font = rawText(latin, 160);
  // Batch 10：行内超链接（`a:rPr/a:hlinkClick`）：外部网址映射为 TextRun.link；
  // 页内跳转先记在临时字段，parseSp 汇总为元素级 link（runs 模型只存字符串链接）。
  const click = readHlinkClick(runInner);
  if (click?.rId) {
    const target = resolveLink(click.rId);
    if (target?.url) run.link = target.url;
    else if (target?.slideIndex !== undefined) run.__slideLinkIndex = target.slideIndex;
  }
  return run;
}

function parseParagraphParagraphs(
  inner: string,
  defaultSize: number,
  theme: DeckTheme,
  resolveLink: (rId: string) => ImportedLinkTarget | undefined = emptyLinkResolver,
): ParsedParagraph[] {
  const pPr = tagBlock(inner, "a:pPr") ?? "";
  const pAttrs = tagAttrs(inner, "a:pPr") ?? {};
  const base: Record<string, unknown> = {};
  const align = pAttrs.algn;
  if (align === "ctr") base.align = "center";
  else if (align === "r") base.align = "right";
  else if (align === "l" || align === "just") base.align = "left";
  const level = Number(pAttrs.lvl);
  if (Number.isFinite(level) && level > 0) base.level = Math.min(8, Math.trunc(level));
  if (/<a:bu(?:Char|AutoNum)\b/.test(pPr) && !/<a:buNone\b/.test(pPr)) base.bullet = true;
  const spcBef = tagBlock(pPr, "a:spcBef") ?? "";
  const spcPts = /<a:spcPts\b[^>]*\bval="(\d+)"/.exec(spcBef) ?? /<a:spcPts\b[^>]*\bval="(\d+)"/.exec(pPr);
  if (spcPts) base.spaceBefore = Math.round((Number(spcPts[1]) / 100) * PT_TO_PX);
  const spcAft = tagBlock(pPr, "a:spcAft") ?? "";
  const spcAftPts = /<a:spcPts\b[^>]*\bval="(\d+)"/.exec(spcAft);
  if (spcAftPts) base.spaceAfter = Math.round((Number(spcAftPts[1]) / 100) * PT_TO_PX);
  const lnSpc = tagBlock(pPr, "a:lnSpc") ?? "";
  const pct = /<a:spcPct\b[^>]*\bval="(\d+)"/.exec(lnSpc);
  if (pct) base.lineHeight = Math.round((Number(pct[1]) / 100_000) * 1000) / 1000;

  const paragraphs: ParsedParagraph[] = [];
  let runs: Array<Record<string, unknown>> = [];
  let collected = false;
  const flush = (): void => {
    if (!runs.length && !collected) return;
    const paragraph: Record<string, unknown> = { ...base, runs };
    paragraphs.push({ paragraph, text: paragraphPlainText(paragraph) });
    runs = [];
    collected = false;
  };
  const token = /<a:(r|fld)\b[^>]*>([\s\S]*?)<\/a:\1>|<a:br\b[^>]*?\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = token.exec(inner))) {
    collected = true;
    if (!match[1]) {
      flush();
      continue;
    }
    const run = parseRun(match[2], defaultSize, theme, resolveLink);
    if (run) runs.push(run);
  }
  flush();
  if (!paragraphs.length) paragraphs.push({ paragraph: { ...base, runs: [] }, text: "" });
  return paragraphs;
}

interface TextBodyResult {
  paragraphs: Array<Record<string, unknown>>;
  anchor: "top" | "middle" | "bottom";
}

function parseTextBody(
  txBody: string | undefined,
  placeholderType: string,
  theme: DeckTheme,
  resolveLink: (rId: string) => ImportedLinkTarget | undefined = emptyLinkResolver,
): TextBodyResult {
  if (txBody === undefined) return { paragraphs: [], anchor: "top" };
  const anchorRaw = tagAttrs(txBody, "a:bodyPr")?.anchor;
  const anchor = anchorRaw === "ctr" ? "middle" : anchorRaw === "b" ? "bottom" : "top";
  const defaultSize = defaultFontSize(placeholderType);
  const paragraphs: Array<Record<string, unknown>> = [];
  const pattern = /<a:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/a:p>)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(txBody)) && paragraphs.length < MAX_PARAGRAPHS) {
    const inner = match[1] ?? "";
    for (const parsed of parseParagraphParagraphs(inner, defaultSize, theme, resolveLink)) {
      if (paragraphs.length >= MAX_PARAGRAPHS) break;
      paragraphs.push(parsed.paragraph);
    }
  }
  return { paragraphs, anchor };
}

function fallbackBox(context: SlideContext, sink: SlideSink): PxBox {
  const box = defaultElementBox(sink.elements.length, context.size);
  return { ...box, rotation: 0 };
}

function readXfrmBox(xfrm: Xfrm): PxBox {
  return {
    x: emuToPx(xfrm.off.x),
    y: emuToPx(xfrm.off.y),
    w: emuToPx(xfrm.ext.cx),
    h: emuToPx(xfrm.ext.cy),
    rotation: xfrm.rotation,
  };
}

function placeWith(xfrm: Xfrm | undefined, context: SlideContext, sink: SlideSink, matrix: Matrix): PxBox {
  return placeBox(xfrm ? readXfrmBox(xfrm) : fallbackBox(context, sink), matrix);
}

function parseSp(inner: string, matrix: Matrix, context: SlideContext, sink: SlideSink): void {
  const spPr = tagBlock(inner, "p:spPr") ?? "";
  const nvSpPr = tagBlock(inner, "p:nvSpPr") ?? "";
  const placeholder = tagAttrs(nvSpPr, "p:ph");
  const placeholderType = placeholder?.type ?? "";
  // Batch 12：幻灯片编号占位符（`<p:ph type="sldNum"/>`，通常是页码域）无法映射到在线
  // 演示的页码设置（页码显示由 deck.showSlideNumbers 统一控制），跳过并聚合中文 warning。
  if (placeholderType === "sldNum") {
    bump(sink.skipped, "幻灯片编号占位符（已忽略）");
    return;
  }
  if (placeholderType === "title" || placeholderType === "ctrTitle") sink.hasTitle = true;
  if (placeholderType === "body" || placeholderType === "subTitle") sink.hasBody = true;
  const xfrm = parseXfrm(spPr);
  if (xfrm?.flipped) bump(sink.degraded, "翻转效果（已忽略）");
  const placed = placeWith(xfrm, context, sink, matrix);
  const textBody = parseTextBody(tagBlock(inner, "p:txBody"), placeholderType, context.theme, context.resolveLink);
  const hasText = textBody.paragraphs.some((paragraph) => paragraphPlainText(paragraph).trim().length > 0);
  const fill = extractFill(spPr, context.theme);
  if (fill.gradient) bump(sink.degraded, "渐变填充（已降级为纯色）");
  // Batch 10：元素级超链接：优先形状 cNvPr 上的 a:hlinkClick；没有时尝试从
  // 文本 runs 上一致的 a:hlinkClick 反推（我们自己导出的文本链接就写在 runs 上）。
  const importedLink = readElementLink(nvSpPr, context) ?? extractUniformRunLink(textBody.paragraphs);
  const role = placeholderRoleOf(placeholderType);
  if (hasText) {
    const element: Record<string, unknown> = {
      type: "text",
      x: placed.x,
      y: placed.y,
      w: placed.w,
      h: placed.h,
      rotation: placed.rotation,
      paragraphs: textBody.paragraphs,
    };
    const style: Record<string, unknown> = {};
    if (fill.color) style.fill = fill.color;
    if (textBody.anchor !== "top") style.valign = textBody.anchor;
    if (Object.keys(style).length) element.style = style;
    // Batch 10：p:ph → 占位符标记，导入后可继续继承母版样式并参与 PPTX 占位符往返。
    if (role) element.placeholder = role;
    applyImportedLink(element, importedLink, context, sink);
    sink.elements.push(element);
    return;
  }
  const preset = /<a:prstGeom\b[^>]*\bprst="([^"]+)"/.exec(spPr)?.[1] ?? "";
  const line = extractLine(spPr, context.theme);
  const shape: Record<string, unknown> = {
    type: "shape",
    shape: mapPresetShape(preset, sink),
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
    rotation: placed.rotation,
    fill: fill.color ?? "transparent",
    ...(line.color ? { stroke: line.color } : {}),
    strokeWidth: line.widthPx,
    radius: 12,
  };
  applyImportedLink(shape, importedLink, context, sink);
  sink.elements.push(shape);
}

function trimLeadingSlashes(value: string): string {
  return value.replace(/^\/+/, "");
}

function mimeOfPart(part: string): string | undefined {
  const extension = part.slice(part.lastIndexOf(".") + 1).toLowerCase();
  const map: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
  };
  return map[extension];
}

function loadImage(context: SlideContext, part: string, sink: SlideSink): string | undefined {
  if (context.imageCache.has(part)) return context.imageCache.get(part);
  const mime = mimeOfPart(part);
  if (!mime) {
    bump(sink.skipped, "不支持格式的图片（EMF/SVG 等）");
    context.imageCache.set(part, undefined);
    return undefined;
  }
  const entry = context.zip.get(part);
  if (!entry) {
    bump(sink.skipped, "图片缺失");
    context.imageCache.set(part, undefined);
    return undefined;
  }
  if (entry.data.length > PPTX_MAX_IMAGE_BYTES) {
    bump(sink.skipped, "超过 1.5MB 的图片");
    context.imageCache.set(part, undefined);
    return undefined;
  }
  if (context.images.totalBytes + entry.data.length > PPTX_MAX_IMAGES_TOTAL_BYTES) {
    bump(sink.skipped, "图片总量超过 8MB 后的图片");
    if (!context.images.warnedTotal) {
      context.images.warnedTotal = true;
      context.warnings.push("图片总量超过 8MB，超出部分已跳过（可另存为压缩图片后再导入）");
    }
    context.imageCache.set(part, undefined);
    return undefined;
  }
  context.images.totalBytes += entry.data.length;
  const dataUrl = `data:${mime};base64,${entry.data.toString("base64")}`;
  context.imageCache.set(part, dataUrl);
  return dataUrl;
}

function findRelationship(rels: Map<string, Relationship>, typeSuffix: string): Relationship | undefined {
  for (const rel of rels.values()) {
    if (rel.type.endsWith(typeSuffix)) return rel;
  }
  return undefined;
}

function parsePic(inner: string, matrix: Matrix, context: SlideContext, rels: Map<string, Relationship>, sink: SlideSink): void {
  const spPr = tagBlock(inner, "p:spPr") ?? "";
  const xfrm = parseXfrm(spPr);
  if (xfrm?.flipped) bump(sink.degraded, "翻转效果（已忽略）");
  const placed = placeWith(xfrm, context, sink, matrix);
  const blip = tagAttrs(inner, "a:blip");
  const embed = blip?.["r:embed"] ?? "";
  if (!embed) {
    bump(sink.skipped, "无嵌入数据的图片");
    return;
  }
  const rel = rels.get(embed);
  if (!rel) {
    bump(sink.skipped, "图片关系缺失");
    return;
  }
  if (rel.external) {
    bump(sink.skipped, "外链图片");
    return;
  }
  const src = loadImage(context, trimLeadingSlashes(rel.target), sink);
  if (!src) return;
  const image: Record<string, unknown> = {
    type: "image",
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
    rotation: placed.rotation,
    src,
    fit: "contain",
    radius: 0,
    opacity: 1,
  };
  // Batch 10：图片元素的超链接（p:nvPicPr/p:cNvPr/a:hlinkClick）。
  applyImportedLink(image, readElementLink(tagBlock(inner, "p:nvPicPr") ?? "", context), context, sink);
  sink.elements.push(image);
}

function parseConnector(inner: string, matrix: Matrix, context: SlideContext, sink: SlideSink): void {
  const spPr = tagBlock(inner, "p:spPr") ?? "";
  const xfrm = parseXfrm(spPr);
  if (xfrm?.flipped) bump(sink.degraded, "翻转效果（已忽略）");
  const placed = placeWith(xfrm, context, sink, matrix);
  const line = extractLine(spPr, context.theme);
  sink.elements.push({
    type: "shape",
    shape: "line",
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
    rotation: placed.rotation,
    stroke: line.color ?? context.theme.textColor,
    strokeWidth: line.widthPx || 2,
  });
}

/** 解析 OOXML 表格（`p:graphicFrame` 内的 `a:tbl`）。返回 undefined 表示不是可导入的表格。 */
function parseTable(inner: string, matrix: Matrix, context: SlideContext, sink: SlideSink): boolean {
  const tbl = tagBlock(inner, "a:tbl");
  if (tbl === undefined) return false;
  const xfrm = parseXfrm(inner, "p:xfrm");
  if (xfrm?.flipped) bump(sink.degraded, "翻转效果（已忽略）");
  const placed = placeWith(xfrm, context, sink, matrix);
  const grid = tagBlock(tbl, "a:tblGrid") ?? "";
  const colWidths = [...grid.matchAll(/<a:gridCol\b([^>]*?)\/?>/g)]
    .map((match) => emuToPx(emuNumber(readXmlAttrs(match[1]).w)))
    .filter((width) => width > 0)
    .slice(0, MAX_TABLE_COLS);
  interface RawCell {
    attrs: Record<string, string>;
    text: string;
    bold: boolean;
  }
  const rawRows: RawCell[][] = [];
  let header = false;
  for (const rowMatch of tbl.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
    if (rawRows.length >= MAX_TABLE_ROWS) {
      bump(sink.skipped, `超过 ${MAX_TABLE_ROWS} 行的表格内容`);
      break;
    }
    const cells: RawCell[] = [];
    for (const cellMatch of rowMatch[1].matchAll(/<a:tc\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:tc>)/g)) {
      if (cells.length >= MAX_TABLE_COLS) break;
      const attrs = readXmlAttrs(cellMatch[1]);
      const cellInner = cellMatch[2] ?? "";
      const body = tagBlock(cellInner, "a:txBody") ?? "";
      const bodyResult = parseTextBody(body, "body", context.theme);
      const text = bodyResult.paragraphs.map(paragraphPlainText).join("\n");
      const bold = /<a:rPr\b[^>]*\bb="1"/.test(cellInner);
      if (rawRows.length === 0 && bold) header = true;
      cells.push({ attrs, text: rawText(text, 800), bold });
    }
    rawRows.push(cells);
  }
  if (!rawRows.length) return false;
  const slotWidth = (cell: RawCell): number => {
    // hMerge 是「已被左侧锚点覆盖」的占位格，PPTX 里它自身不再占网格列（pptxgenjs 会生成）。
    if (isMergeFlag(cell.attrs.hMerge)) return 0;
    return Math.max(1, Math.min(MAX_TABLE_COLS, Math.trunc(emuNumber(cell.attrs.gridSpan)) || 1));
  };
  const columns = Math.min(
    MAX_TABLE_COLS,
    Math.max(1, ...rawRows.map((row) => row.reduce((sum, cell) => sum + slotWidth(cell), 0))),
  );
  const rows: string[][] = rawRows.map(() => Array.from({ length: columns }, () => ""));
  const rawMerges: TableMerge[] = [];
  rawRows.forEach((cells, rowIndex) => {
    let column = 0;
    for (const cell of cells) {
      if (column >= columns) break;
      const hMerge = isMergeFlag(cell.attrs.hMerge);
      const vMerge = isMergeFlag(cell.attrs.vMerge);
      if (hMerge) {
        // 水平合并的续格：锚点的 gridSpan 已经覆盖这一列；若锚点缺失 gridSpan 则补宽。
        const anchor = findMergeAt(rawMerges, rowIndex, column);
        if (!anchor) {
          const previous = [...rawMerges].reverse().find((merge) => merge.r === rowIndex && merge.c + merge.colspan === column);
          if (previous) previous.colspan = Math.min(columns - previous.c, previous.colspan + 1);
        }
        continue;
      }
      if (vMerge) {
        const anchor = [...rawMerges].reverse().find((merge) => merge.r < rowIndex && merge.c <= column && merge.c + merge.colspan > column);
        if (anchor && anchor.r + anchor.rowspan <= rowIndex) anchor.rowspan = rowIndex - anchor.r + 1;
        column += slotWidth(cell);
        continue;
      }
      rows[rowIndex][column] = cell.text;
      const colspan = Math.max(1, Math.min(columns - column, Math.trunc(emuNumber(cell.attrs.gridSpan)) || 1));
      const rowspan = Math.max(1, Math.min(rawRows.length - rowIndex, Math.trunc(emuNumber(cell.attrs.rowSpan)) || 1));
      if (colspan > 1 || rowspan > 1) rawMerges.push({ r: rowIndex, c: column, rowspan, colspan });
      column += colspan;
    }
  });
  const merges = normalizeTableMerges(rawMerges.slice(0, MAX_TABLE_MERGES), rows.length, columns);
  if (rawMerges.length && (merges?.length ?? 0) < rawMerges.length) {
    bump(sink.degraded, "无法识别的合并单元格（已忽略）");
  }
  sink.elements.push({
    type: "table",
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
    rotation: placed.rotation,
    rows,
    header,
    ...(colWidths.length ? { colWidths } : {}),
    ...(merges?.length ? { merges } : {}),
  });
  return true;
}

function isMergeFlag(value: string | undefined): boolean {
  return value === "1" || value === "true";
}

/** 找到覆盖指定单元格的合并区域（锚点或覆盖区）。 */
function findMergeAt(merges: TableMerge[], row: number, column: number): TableMerge | undefined {
  return [...merges].reverse().find(
    (merge) => merge.r <= row && row < merge.r + merge.rowspan && merge.c <= column && column < merge.c + merge.colspan,
  );
}

// ------------------------------------------------------------------ 图表解析（Batch 4）

/** 提取一段 XML 里全部 `<a:t>` 文本（图表标题 / 系列名常用富文本）。 */
function chartText(xml: string | undefined): string {
  if (!xml) return "";
  return [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((match) => decodeXmlEntities(match[1])).join("");
}

/** 读取 `c:cat` / `c:val` / `c:xVal` / `c:yVal` 缓存里的数值点（保持顺序）。 */
function chartCacheValues(block: string | undefined): string[] {
  if (!block) return [];
  return [...block.matchAll(/<c:pt\b[^>]*>([\s\S]*?)<\/c:pt>/g)]
    .map((match) => tagBlock(match[1], "c:v") ?? "")
    .map((value) => decodeXmlEntities(value.replace(/<[^>]+>/g, "")).trim())
    .filter((value) => value.length > 0);
}

function chartSeriesName(seriesXml: string): string {
  const tx = tagBlock(seriesXml, "c:tx");
  if (!tx) return "";
  const direct = tagBlock(tx, "c:v");
  if (direct !== undefined) return rawText(decodeXmlEntities(direct.replace(/<[^>]+>/g, "")).trim(), 60);
  return rawText(chartText(tagBlock(tx, "c:strRef") ?? tx).trim(), 60);
}

function numericSeriesValues(values: string[]): number[] {
  return values.map((value) => {
    const parsed = Number(value.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  });
}

interface ParsedChart {
  chartType: "bar" | "line" | "pie" | "area" | "scatter" | "radar" | "combo";
  data: { labels: string[]; series: Array<{ name: string; values: number[]; color?: string }> };
  title?: string;
  legend?: boolean;
  dataLabels?: boolean;
  warning?: string;
}

const CHART_TAG_TYPES: ReadonlyArray<{ pattern: RegExp; type: ParsedChart["chartType"]; label: string }> = [
  { pattern: /<c:barChart\b|<c:bar3DChart\b/, type: "bar", label: "柱状图" },
  { pattern: /<c:lineChart\b|<c:line3DChart\b/, type: "line", label: "折线图" },
  { pattern: /<c:pieChart\b|<c:pie3DChart\b|<c:doughnutChart\b/, type: "pie", label: "饼图" },
  { pattern: /<c:areaChart\b|<c:area3DChart\b/, type: "area", label: "面积图" },
  { pattern: /<c:scatterChart\b|<c:bubbleChart\b/, type: "scatter", label: "散点图" },
  { pattern: /<c:radarChart\b/, type: "radar", label: "雷达图" },
];

/**
 * 解析 `ppt/charts/chartN.xml`（`c:chartSpace/c:chart/c:plotArea`）：
 * series / categories / values / title / chartType；bar+line 混合图识别为 combo。
 * 无法识别时返回 undefined（调用方降级为占位矩形并写警告）。
 */
export function parseChartXml(xml: string, theme: DeckTheme): ParsedChart | undefined {
  const chart = tagBlock(xml, "c:chart") ?? xml;
  const plotArea = tagBlock(chart, "c:plotArea");
  if (!plotArea) return undefined;
  const present = CHART_TAG_TYPES.filter((entry) => entry.pattern.test(plotArea));
  if (!present.length) return undefined;
  const hasBar = present.some((entry) => entry.type === "bar");
  const hasLine = present.some((entry) => entry.type === "line");
  let chartType: ParsedChart["chartType"];
  let warning: string | undefined;
  if (hasBar && hasLine && present.length === 2) {
    chartType = "combo";
  } else {
    chartType = present[0].type;
    if (present.length > 1) {
      warning = `混合图表包含 ${present.map((entry) => entry.label).join(" / ")}，已按「${present[0].label}」导入`;
    }
  }
  if (/<c:pie3DChart\b|<c:bar3DChart\b|<c:line3DChart\b|<c:area3DChart\b/.test(plotArea)) {
    warning = warning ? `${warning}；3D 图表已降级为平面图表` : "3D 图表已降级为平面图表";
  }
  const labels: string[] = [];
  const series: ParsedChart["data"]["series"] = [];
  // combo：先柱后线，保证「第一系列柱 + 其余折线」的语义。
  const typeBlocks: Array<{ type: ParsedChart["chartType"]; xml: string }> = [];
  for (const entry of present) {
    const tag = entry.pattern.source.match(/c:([a-zA-Z0-9]+)/)?.[1] ?? "";
    for (const match of plotArea.matchAll(/<c:([a-zA-Z0-9]+Chart)\b[^>]*>([\s\S]*?)<\/c:\1>/g)) {
      if (match[1] === tag || (entry.type === "bar" && /^bar/.test(match[1])) || (entry.type === "line" && /^line/.test(match[1]))) {
        typeBlocks.push({ type: entry.type, xml: match[2] });
      }
    }
  }
  // 去重（同一段 chart 块只解析一次），保持「柱 → 线」顺序。
  const seenBlocks = new Set<string>();
  const orderedBlocks: Array<{ type: ParsedChart["chartType"]; xml: string }> = [];
  for (const type of ["bar", "line", "pie", "area", "scatter", "radar"] as const) {
    for (const block of typeBlocks) {
      if (block.type !== type || seenBlocks.has(block.xml)) continue;
      seenBlocks.add(block.xml);
      orderedBlocks.push(block);
    }
  }
  for (const block of orderedBlocks) {
    for (const match of block.xml.matchAll(/<c:ser\b[^>]*>([\s\S]*?)<\/c:ser>/g)) {
      const seriesXml = match[1];
      const isScatter = block.type === "scatter";
      const categoryValues = isScatter
        ? chartCacheValues(tagBlock(seriesXml, "c:xVal"))
        : chartCacheValues(tagBlock(seriesXml, "c:cat"));
      const valueList = numericSeriesValues(chartCacheValues(tagBlock(seriesXml, isScatter ? "c:yVal" : "c:val")));
      for (let index = 0; index < categoryValues.length && labels.length < 80; index += 1) {
        if (!labels[index]) labels[index] = rawText(categoryValues[index], 80);
      }
      const name = chartSeriesName(seriesXml) || `系列 ${series.length + 1}`;
      const spPr = tagBlock(seriesXml, "c:spPr");
      const color = spPr ? extractFill(spPr, theme).color : undefined;
      const item: { name: string; values: number[]; color?: string } = { name, values: valueList };
      if (color) item.color = color;
      series.push(item);
      if (series.length >= 12) break;
    }
    if (series.length >= 12) break;
  }
  if (!series.length) return undefined;
  const maxValues = Math.max(0, ...series.map((item) => item.values.length));
  while (labels.length < maxValues) labels.push(`分类 ${labels.length + 1}`);
  const parsed: ParsedChart = { chartType, data: { labels: labels.slice(0, 80), series } };
  const title = chartText(tagBlock(chart, "c:title")).trim();
  if (title) parsed.title = rawText(title, 120);
  if (/<c:legend\b/.test(chart)) parsed.legend = true;
  // dLbls 常被生成器默认写入（showVal=0），只有显式开启数值标签才算 dataLabels。
  const dLbls = tagBlock(plotArea, "c:dLbls");
  if (dLbls !== undefined) {
    if (/<c:showVal\b/.test(dLbls)) {
      if (/<c:showVal\b[^>]*\bval="(?:1|true)"/.test(dLbls)) parsed.dataLabels = true;
    } else {
      parsed.dataLabels = true;
    }
  }
  if (warning) parsed.warning = warning;
  return parsed;
}

/** 图表无法解析时的占位矩形（保留位置尺寸，内容可继续编辑）。 */
function pushChartPlaceholder(placed: PxBox, context: SlideContext, sink: SlideSink, reason: string): void {
  bump(sink.degraded, reason);
  sink.elements.push({
    type: "shape",
    shape: "rect",
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
    rotation: placed.rotation,
    fill: context.theme.surface,
    stroke: context.theme.accent2,
    strokeWidth: 1,
    radius: 8,
  });
}

/** 解析 `p:graphicFrame` 内的 `c:chart` 引用（经 slide rels 找 `ppt/charts/chart*.xml`）。 */
function parseChart(inner: string, matrix: Matrix, context: SlideContext, rels: Map<string, Relationship>, sink: SlideSink): boolean {
  const xfrm = parseXfrm(inner, "p:xfrm");
  if (xfrm?.flipped) bump(sink.degraded, "翻转效果（已忽略）");
  const placed = placeWith(xfrm, context, sink, matrix);
  const chartAttrs = tagAttrs(inner, "c:chart") ?? {};
  const relId = chartAttrs["r:id"] ?? chartAttrs.id ?? "";
  if (!relId) {
    pushChartPlaceholder(placed, context, sink, "图表引用缺失（已降级为占位矩形）");
    return true;
  }
  const rel = rels.get(relId);
  if (!rel) {
    pushChartPlaceholder(placed, context, sink, "图表关系缺失（已降级为占位矩形）");
    return true;
  }
  if (rel.external) {
    pushChartPlaceholder(placed, context, sink, "外链图表（已降级为占位矩形）");
    return true;
  }
  const xml = context.zip.text(trimLeadingSlashes(rel.target));
  if (!xml) {
    pushChartPlaceholder(placed, context, sink, "图表数据缺失（已降级为占位矩形）");
    return true;
  }
  let parsed: ParsedChart | undefined;
  try {
    parsed = parseChartXml(xml, context.theme);
  } catch {
    parsed = undefined;
  }
  if (!parsed) {
    pushChartPlaceholder(placed, context, sink, "无法识别的图表（已降级为占位矩形）");
    return true;
  }
  if (parsed.warning) bump(sink.degraded, parsed.warning);
  const element: Record<string, unknown> = {
    type: "chart",
    chartType: parsed.chartType,
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
    rotation: placed.rotation,
    data: parsed.data,
  };
  if (parsed.title) element.title = parsed.title;
  if (parsed.legend) element.legend = true;
  if (parsed.dataLabels) element.dataLabels = true;
  sink.elements.push(element);
  return true;
}

function parseGraphicFrame(inner: string, matrix: Matrix, context: SlideContext, rels: Map<string, Relationship>, sink: SlideSink): void {
  const dataAttrs = tagAttrs(inner, "a:graphicData") ?? {};
  const uri = dataAttrs.uri ?? "";
  if (uri.includes("/table")) {
    if (parseTable(inner, matrix, context, sink)) return;
    bump(sink.skipped, "表格");
  } else if (uri.includes("/chart")) parseChart(inner, matrix, context, rels, sink);
  else if (uri.includes("/diagram")) bump(sink.skipped, "SmartArt");
  else if (uri.includes("/oleObject")) bump(sink.skipped, "OLE 对象");
  else bump(sink.skipped, "嵌入对象");
}

const MAX_IMPORT_GROUP_DEPTH = 4;

function parseGroup(inner: string, matrix: Matrix, context: SlideContext, rels: Map<string, Relationship>, sink: SlideSink, depth: number): void {
  if (depth >= MAX_IMPORT_GROUP_DEPTH) {
    bump(sink.skipped, "超过 4 层的嵌套组合");
    return;
  }
  const grpSpPr = tagBlock(inner, "p:grpSpPr") ?? "";
  const xfrm = parseXfrm(grpSpPr);
  // 组合整体旋转/缩放都通过 childMatrix 叠加到子元素，内容不丢、视觉位置正确。
  const childMatrix = xfrm ? groupMatrix(xfrm, matrix) : matrix;
  for (const child of readTopLevel(inner)) {
    parseTopLevelElement(child, childMatrix, context, rels, sink, depth + 1);
  }
}

function parseTopLevelElement(
  item: TopLevelTag,
  matrix: Matrix,
  context: SlideContext,
  rels: Map<string, Relationship>,
  sink: SlideSink,
  depth: number,
): void {
  switch (item.tag) {
    case "p:sp":
      parseSp(item.inner, matrix, context, sink);
      break;
    case "p:pic":
      parsePic(item.inner, matrix, context, rels, sink);
      break;
    case "p:cxnSp":
      parseConnector(item.inner, matrix, context, sink);
      break;
    case "p:grpSp":
      parseGroup(item.inner, matrix, context, rels, sink, depth);
      break;
    case "p:graphicFrame":
      parseGraphicFrame(item.inner, matrix, context, rels, sink);
      break;
    case "p:contentPart":
      bump(sink.skipped, "嵌入内容");
      break;
    default:
      break;
  }
}

function parseBackground(xml: string, context: SlideContext, sink: SlideSink): Record<string, unknown> | undefined {
  const background = tagBlock(xml, "p:bg");
  if (background === undefined) return undefined;
  const bgPr = tagBlock(background, "p:bgPr") ?? "";
  const fill = extractFill(bgPr, context.theme);
  if (fill.gradient) bump(sink.degraded, "渐变背景（已降级为纯色）");
  if (!fill.color) return undefined;
  return { type: "color", value: fill.color };
}

/** 读取一个 part（slideLayout / slideMaster）里的 `<p:bg>` 纯色背景。 */
function readPartBackground(zip: ZipFile, part: string, theme: DeckTheme): Record<string, unknown> | undefined {
  const xml = zip.text(part);
  if (!xml) return undefined;
  const background = tagBlock(xml, "p:bg");
  if (background === undefined) return undefined;
  const bgPr = tagBlock(background, "p:bgPr") ?? "";
  const fill = extractFill(bgPr, theme);
  return fill.color ? { type: "color", value: fill.color } : undefined;
}

/**
 * 继承背景（Batch 2）：页面自身没有 `<p:bg>` 时，依次读取 slideLayout →
 * slideMaster 的背景。这样「PPTX 母版导出」的布局背景可以被导入器还原，
 * 也能正确读取 PowerPoint 里把背景设在版式/母版上的真实文件。
 */
function resolveInheritedBackground(
  zip: ZipFile,
  slidePart: string,
  rels: Map<string, Relationship>,
  theme: DeckTheme,
): Record<string, unknown> | undefined {
  const layoutRel = findRelationship(rels, "/slideLayout");
  if (!layoutRel || layoutRel.external) return undefined;
  const layoutPart = layoutRel.target;
  const layoutBackground = readPartBackground(zip, layoutPart, theme);
  if (layoutBackground) return layoutBackground;
  const layoutRels = parseRelationships(zip.text(relsPartOf(layoutPart)), layoutPart);
  const masterRel = findRelationship(layoutRels, "/slideMaster");
  if (!masterRel || masterRel.external) return undefined;
  return readPartBackground(zip, masterRel.target, theme);
}

function parseNotes(zip: ZipFile, slidePart: string, rels: Map<string, Relationship>, theme: DeckTheme): string {
  const notesRel = findRelationship(rels, "/notesSlide");
  if (!notesRel || notesRel.external) return "";
  const notesXml = zip.text(notesRel.target);
  if (!notesXml) return "";
  const spTree = tagBlock(notesXml, "p:spTree") ?? "";
  const lines: string[] = [];
  for (const item of readTopLevel(spTree)) {
    if (item.tag !== "p:sp") continue;
    const nv = tagBlock(item.inner, "p:nvSpPr") ?? "";
    const placeholder = tagAttrs(nv, "p:ph");
    const type = placeholder?.type ?? "";
    if (type === "sldNum" || type === "hdr" || type === "ftr" || type === "dt" || type === "sldImg") continue;
    const body = parseTextBody(tagBlock(item.inner, "p:txBody"), "body", theme);
    for (const paragraph of body.paragraphs) {
      const text = paragraphPlainText(paragraph).trim();
      if (text) lines.push(text);
      if (lines.join("\n").length > MAX_NOTES) break;
    }
  }
  return rawText(lines.join("\n"), MAX_NOTES).trim();
}

function inferLayout(sink: SlideSink): SlideLayout {
  if (!sink.elements.length) return "blank";
  if (sink.hasTitle) return sink.hasBody || sink.elements.length > 2 ? "title_content" : "title";
  // 没有占位符信息时无法可靠判断版式，按契约回退 blank（元素仍是绝对坐标，不影响版式）。
  return "blank";
}

function pushCounterWarning(warnings: string[], pageIndex: number, verb: string, counter: Record<string, number>): void {
  const entries = Object.entries(counter).filter(([, count]) => count > 0);
  if (!entries.length) return;
  warnings.push(`第 ${pageIndex + 1} 页：${entries.map(([key, count]) => `${key} ${count} 处`).join("、")}${verb}`);
}

interface ParsedSlide {
  slide: Record<string, unknown>;
  pendingLinks: Array<{ tempId: string; slideIndex: number }>;
}

/**
 * Batch 10：把 PPTX slide rels 解析成链接目标解析器。
 * - 外部网址关系（`.../hyperlink` + TargetMode External）→ `{url}`；
 * - 页内跳转关系（`.../slide`，Target 形如 `slide3.xml`）→ 目标 part 的导入页序。
 */
function linkResolverOf(
  rels: Map<string, Relationship>,
  slideIndexByPart: Map<string, number>,
): (rId: string) => ImportedLinkTarget | undefined {
  return (rId: string): ImportedLinkTarget | undefined => {
    const rel = rels.get(rId);
    if (!rel) return undefined;
    if (rel.external || /\/hyperlink$/i.test(rel.type)) {
      const url = rawText(decodeXmlEntities(rel.target), MAX_LINK_URL).trim();
      return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? { url } : undefined;
    }
    if (/\/slide$/i.test(rel.type)) {
      // parseRelationships 已经把 Target 解析成包内绝对 part 路径（相对本页 rels）。
      const index = slideIndexByPart.get(rel.target);
      return index === undefined ? undefined : { slideIndex: index };
    }
    return undefined;
  };
}

/**
 * Batch 11：解析幻灯片根元素 `<p:sld ... show="0">` → 隐藏页。
 *
 * PowerPoint 用 `show="0"` 表示「隐藏幻灯片」（放映时跳过）。只读根标签的属性，
 * 忽略内部嵌套标签；`show` 缺省 / `1` / `true` 都视为显示。
 */
export function parseSlideHiddenXml(xml: string): boolean {
  if (!xml) return false;
  const match = /<p:sld\b([^>]*)>/.exec(xml);
  if (!match) return false;
  const attrs = readXmlAttrs(match[1]);
  const show = String(attrs.show ?? "").trim().toLowerCase();
  return show === "0" || show === "false";
}

function parseSlide(context: SlideContext, slidePart: string): ParsedSlide {
  const xml = context.zip.text(slidePart) ?? "";
  const rels = parseRelationships(context.zip.text(relsPartOf(slidePart)), slidePart);
  const sink: SlideSink = {
    elements: [],
    skipped: {},
    degraded: {},
    hasTitle: false,
    hasBody: false,
    pendingLinks: [],
  };
  context.slidePart = slidePart;
  context.resolveLink = linkResolverOf(rels, context.slideIndexByPart);
  // Batch 7：页面切换按 OOXML 预设反向映射（无法识别的预设给中文 warning 后忽略）。
  const transition = parseTransitionXml(xml);
  if (transition?.warning) context.warnings.push(`第 ${context.pageIndex + 1} 页：${transition.warning}`);
  // 页面自身背景优先；没有时从 slideLayout / slideMaster 继承（PPTX 母版导出可回读）。
  const background = parseBackground(xml, context, sink) ?? resolveInheritedBackground(context.zip, slidePart, rels, context.theme);
  const spTree = tagBlock(xml, "p:spTree") ?? "";
  for (const item of readTopLevel(spTree)) {
    parseTopLevelElement(item, IDENTITY, context, rels, sink, 0);
  }
  if (sink.elements.length > PPTX_MAX_ELEMENTS_PER_SLIDE) {
    sink.elements = sink.elements.slice(0, PPTX_MAX_ELEMENTS_PER_SLIDE);
    context.warnings.push(`第 ${context.pageIndex + 1} 页元素超过 ${PPTX_MAX_ELEMENTS_PER_SLIDE} 个，只导入前 ${PPTX_MAX_ELEMENTS_PER_SLIDE} 个`);
  }
  // Batch 7：元素动画（时间树）→ 元素 animation；映射 / 冲突 / 无法识别的行按页 warning。
  applyTimingToSlide(xml, sink.elements, context.pageIndex, context.warnings);
  pushCounterWarning(context.warnings, context.pageIndex, "（暂不支持）", sink.skipped);
  pushCounterWarning(context.warnings, context.pageIndex, "", sink.degraded);
  const slide: Record<string, unknown> = {
    layout: inferLayout(sink),
    transition: transition?.transition ?? "none",
    notes: parseNotes(context.zip, slidePart, rels, context.theme),
    elements: sink.elements,
  };
  // Batch 11：`<p:sld show="0">` → slide.hidden（与导出器的后处理形成往返）。
  if (parseSlideHiddenXml(xml)) slide.hidden = true;
  if (background) slide.background = background;
  return { slide, pendingLinks: sink.pendingLinks };
}

// ---------------------------------------------- 导入跳页链接翻译（Batch 10）

/** 在**顶层**元素里按临时 id 找元素（跳页链接在整稿规范化后才能拿到真实 slideId）。 */
function findTopLevelElementByTempId(
  elements: Array<Record<string, unknown>>,
  tempId: string,
): Record<string, unknown> | undefined {
  return elements.find((element) => element.id === tempId);
}

/**
 * 把导入时暂存的跳页链接翻译成真实 slideId：规范化后页 id 才确定，因此链接目标
 * 用「导入页序」暂存，最后一步回填；临时 id 换成普通元素 id，避免泄漏实现细节。
 * 只有顶层元素支持元素级链接（组合子元素上的链接会被规范化剥离，这里一并清理）。
 */
function applyImportedSlideLinks(
  deck: DeckContent,
  pending: Array<{ pageIndex: number; tempId: string; slideIndex: number }>,
): void {
  if (!pending.length) return;
  const usedIds = new Set<string>();
  const collect = (elements: Array<Record<string, unknown>>): void => {
    for (const element of elements) {
      if (typeof element.id === "string") usedIds.add(element.id);
      if (Array.isArray(element.children)) collect(element.children as Array<Record<string, unknown>>);
    }
  };
  collect(deck.slides.flatMap((slide) => slide.elements as unknown as Array<Record<string, unknown>>));
  const freshId = (): string => {
    let next = uid("el");
    while (usedIds.has(next)) next = uid("el");
    usedIds.add(next);
    return next;
  };
  const slideIds = deck.slides.map((slide) => slide.id);
  for (const entry of pending) {
    const targetId = slideIds[entry.slideIndex];
    const slide = deck.slides[entry.pageIndex];
    if (!targetId || !slide) continue;
    const element = findTopLevelElementByTempId(slide.elements as unknown as Array<Record<string, unknown>>, entry.tempId);
    if (!element) continue;
    element.link = { kind: "slide", slideId: targetId } satisfies ElementLink;
    element.id = freshId();
  }
  // 兜底：组合子元素（链接已被规范化剥离）上残留的临时 id 也换成普通 id。
  const cleanup = (elements: Array<Record<string, unknown>>): void => {
    for (const element of elements) {
      if (typeof element.id === "string" && element.id.startsWith("el_link")) element.id = freshId();
      if (Array.isArray(element.children)) cleanup(element.children as Array<Record<string, unknown>>);
    }
  };
  for (const slide of deck.slides) cleanup(slide.elements as unknown as Array<Record<string, unknown>>);
  // 回填后统一做一次链接上限 / 失效目标收紧（防御异常外部 PPTX）。
  enforceDeckLinkLimits(deck);
}

// ------------------------------------------------------------------ 分节导入

interface ImportedSectionDraft {
  name: string;
  /** 导入页序（0 起，已按 deck 页序排序）。 */
  slideIndexes: number[];
}

/** 读取 presentation.xml 的 `p:sldIdLst`（id / r:id），属性顺序与写法无关。 */
function readPresentationSldIds(presentationXml: string): Array<{ id: string; rId: string }> {
  const block = tagBlock(presentationXml, "p:sldIdLst") ?? "";
  const refs: Array<{ id: string; rId: string }> = [];
  for (const match of block.matchAll(/<p:sldId\b([^>]*?)\/?>/g)) {
    const attrs = readXmlAttrs(match[1]);
    if (!attrs.id) continue;
    refs.push({ id: attrs.id, rId: attrs["r:id"] ?? attrs["relationship:id"] ?? "" });
  }
  return refs;
}

/**
 * 把 presentation.xml 的 `p14:sectionLst` 映射成「节名 + 导入页序」：
 *
 * - `p14:sldId@id` 先经 `p:sldIdLst` + presentation rels 找到幻灯片 part，再换算成导入页序
 *   （不假设 slideN.xml 的文件序号 = 页序；超出 60 页上限的页会从分节中跳过）；
 * - 未知页编号 / 跨节重复页 / 空节 / 缺名节 / 超过 50 节都会聚合为中文 warning；
 * - 导出器补在末尾的「未分节」节会还原为「页不属于任何节」（保证导出→导入 round-trip）；
 * - 没有分节扩展时返回空数组（不产生 warning，旧 PPTX 完全兼容）。
 */
function importSections(
  presentation: string,
  zip: ZipFile,
  parts: readonly string[],
  selectedCount: number,
  warnings: string[],
): ImportedSectionDraft[] {
  const sections = parseSectionsXml(presentation);
  if (sections === undefined) return [];
  if (!sections.length) {
    warnings.push("PPTX 包含分节扩展但无法解析分节结构，已按页序导入（无分节）");
    return [];
  }
  const rels = parseRelationships(zip.text("ppt/_rels/presentation.xml.rels"), "ppt/presentation.xml");
  const partIndex = new Map(parts.map((part, index) => [part, index]));
  const indexBySldId = new Map<string, number>();
  for (const ref of readPresentationSldIds(presentation)) {
    const rel = rels.get(ref.rId);
    if (!rel || rel.external) continue;
    const index = partIndex.get(rel.target);
    if (index !== undefined && index < selectedCount) indexBySldId.set(ref.id, index);
  }
  if (!indexBySldId.size) {
    warnings.push("PPTX 分节无法定位幻灯片编号（缺少 p:sldIdLst / rels），已忽略分节");
    return [];
  }
  const drafts: ImportedSectionDraft[] = [];
  const assigned = new Set<number>();
  let unknownIds = 0;
  let duplicates = 0;
  let emptySections = 0;
  let unnamedSections = 0;
  let overCap = 0;
  for (const section of sections) {
    if (drafts.length >= MAX_SECTIONS) {
      overCap += 1;
      continue;
    }
    const name = rawText(section.name, MAX_SECTION_NAME).trim();
    const indexes: number[] = [];
    for (const sldId of section.sldIds) {
      const index = indexBySldId.get(sldId);
      if (index === undefined) {
        unknownIds += 1;
        continue;
      }
      if (assigned.has(index)) {
        duplicates += 1;
        continue;
      }
      assigned.add(index);
      indexes.push(index);
    }
    indexes.sort((left, right) => left - right);
    if (!indexes.length) {
      emptySections += 1;
      continue;
    }
    if (!name) {
      unnamedSections += 1;
      continue;
    }
    drafts.push({ name, slideIndexes: indexes });
  }
  if (unknownIds) warnings.push(`PPTX 分节里有 ${unknownIds} 页无法定位到导入的幻灯片，已从分节中跳过`);
  if (duplicates) warnings.push(`有 ${duplicates} 页被多个分节重复引用，已只保留第一次归属`);
  if (emptySections) warnings.push(`有 ${emptySections} 个分节没有可导入的页，已忽略`);
  if (unnamedSections) warnings.push(`有 ${unnamedSections} 个分节缺少名称，已忽略`);
  if (overCap) warnings.push(`PPTX 分节超过 ${MAX_SECTIONS} 个上限，只导入前 ${MAX_SECTIONS} 个`);
  // 导出器会把不属于任何节的页补到末尾的「未分节」节；导入时把它还原为「不属于任何节」，
  // 这样导出→导入的 deck.sections 才能完全一致（末尾合成节不是用户数据）。
  const last = drafts[drafts.length - 1];
  if (last && last.name === PPTX_DEFAULT_SECTION_NAME) drafts.pop();
  return drafts;
}

// ------------------------------------------------------------------ 入口

export interface PptxImportStats {
  /** 导入的页数（受 60 页上限约束）。 */
  slides: number;
  /** 有页面切换的页数（transition !== "none"）。 */
  transitions: number;
  /** 成功还原到元素上的动画数量。 */
  animations: number;
  /** 还原的分节数量。 */
  sections: number;
}

export interface ParsedPptx {
  deck: DeckContent;
  warnings: string[];
  /** 从 core.xml / 首页文本推断的标题（可能为空串）。 */
  title: string;
  /** 原始 PPTX 二进制大小（字节）。 */
  bytes: number;
  /** Batch 7：导入统计（HTTP `stats` / Agent 工具文本使用）。 */
  stats: PptxImportStats;
}

/**
 * 解析 PPTX 二进制为规范化后的 `DeckContent`。
 * 失败抛 `PptxImportError`（中文）；成功至少包含 1 页。
 */
export function parsePptx(buffer: Buffer): ParsedPptx {
  if (!buffer.length) throw new PptxImportError("PPTX 文件为空", "bad_pptx");
  if (buffer.length > PPTX_MAX_FILE_BYTES) {
    throw new PptxImportError(`PPTX 文件不能超过 15MB（当前约 ${formatMb(buffer.length)}）`, "too_large");
  }
  const zip = openZip(buffer);
  const presentation = zip.text("ppt/presentation.xml");
  if (presentation === undefined) {
    throw new PptxImportError("这不是有效的 PPTX：缺少 ppt/presentation.xml", "bad_pptx");
  }
  const warnings: string[] = [];
  const size = readSlideSize(presentation, warnings);
  const theme: DeckTheme = { ...DEFAULT_THEME };
  const parts = listSlideParts(zip);
  if (!parts.length) throw new PptxImportError("PPTX 里没有可导入的幻灯片", "empty_pptx");
  const total = parts.length;
  const selected = parts.slice(0, Math.min(total, PPTX_MAX_SLIDES));
  if (total > PPTX_MAX_SLIDES) {
    warnings.push(`PPTX 共 ${total} 页，单次最多导入 ${PPTX_MAX_SLIDES} 页，其余页面已跳过`);
  }
  // Batch 7：分节先映射成「节名 + 导入页序」，等 deck 规范化拿到真实 slide id 后再挂载。
  const sectionDrafts = importSections(presentation, zip, parts, selected.length, warnings);
  const images: ImageBudget = { totalBytes: 0, warnedTotal: false };
  const imageCache = new Map<string, string | undefined>();
  // Batch 10：slide part → 导入页序（把 a:hlinkClick 的页内跳转关系反解成页序号）。
  const slideIndexByPart = new Map(selected.map((part, index) => [part, index]));
  const linkIdCounter = { next: 0 };
  const rawSlides: Array<Record<string, unknown>> = [];
  const pendingLinks: Array<{ pageIndex: number; tempId: string; slideIndex: number }> = [];
  for (let index = 0; index < selected.length; index += 1) {
    const context: SlideContext = {
      zip,
      theme,
      size,
      pageIndex: index,
      warnings,
      images,
      imageCache,
      slidePart: selected[index],
      slideIndexByPart,
      resolveLink: emptyLinkResolver,
      linkIdCounter,
    };
    const parsed = parseSlide(context, selected[index]);
    rawSlides.push(parsed.slide);
    for (const pending of parsed.pendingLinks) pendingLinks.push({ pageIndex: index, ...pending });
  }
  const deck = normalizeDeck({ size, theme, slides: rawSlides });
  if (!deck.slides.length) throw new PptxImportError("PPTX 里没有可导入的幻灯片", "empty_pptx");
  // Batch 10：跳页链接需要真实 slideId，在整稿规范化之后回填（网址链接已在解析时写入）。
  applyImportedSlideLinks(deck, pendingLinks);
  if (sectionDrafts.length) {
    const sections = normalizeSections(
      sectionDrafts.map((section) => ({
        name: section.name,
        slideIds: section.slideIndexes
          .map((index) => deck.slides[index]?.id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      })),
      deck.slides,
    );
    if (sections.length) deck.sections = sections;
    if (sections.length < sectionDrafts.length) {
      warnings.push(`有 ${sectionDrafts.length - sections.length} 个分节缺少有效的页归属，未导入`);
    }
  }
  const title = readCoreTitle(zip) || deckTitleFromContent(deck).slice(0, 200);
  const stats: PptxImportStats = {
    slides: deck.slides.length,
    transitions: deck.slides.reduce((sum, slide) => sum + (slide.transition !== "none" ? 1 : 0), 0),
    animations: deck.slides.reduce(
      (sum, slide) => sum + slide.elements.filter((element) => Boolean(element.animation)).length,
      0,
    ),
    sections: deck.sections?.length ?? 0,
  };
  return { deck, warnings, title, bytes: buffer.length, stats };
}
