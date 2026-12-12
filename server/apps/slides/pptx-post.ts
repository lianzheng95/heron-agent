/**
 * 在线演示——PPTX 后处理（Batch 5 / v0.20.0）。
 *
 * pptxgenjs 能生成完全可编辑的 PPTX，但**不写**页面切换（`<p:transition>`）
 * 与元素动画（`<p:timing>`）——它只有在显式调用 `addSection()` 时才写分节。
 * 本模块在 pptxgenjs 产出 buffer 之后做一次 **OOXML 后处理**，把这些数据
 * 真正写进 .pptx：
 *
 *   - `p:transition`：按 slide.transition 映射 OOXML 标准切换
 *     （fade / slide→cover / zoom / push / wipe / cover），带 `spd="med"` 与
 *     `advClick="1"`；
 *   - `p:timing`：按元素 `animation` 写一条 PowerPoint 标准时间树。一个 slide
 *     只写一条树：`tmRoot → mainSeq → 自动触发的 click 组 → 每个动画一个
 *     delay 包裹 + 动画行`。动画按「进入 → 强调 → 退出」+ order 串联，
 *     **Batch 14 起支持「之后 / 同时」**：写入的 `delay` 是模型时间轴算出的
 *     **绝对开始时间**，因此「同时」的多个动画得到相同 delay（PowerPoint 中并行开始），
 *     `durationMs` 映射到行为 dur。为了兼容
 *     PowerPoint 的动画窗格，使用 PowerPoint 原生的 presetID / presetClass
 *     （Fade 10、Fly In 2、Zoom 23、Grow/Shrink 6、Spin 8、Change Fill Color 1 /
 *     Change Font Color 3），进入/退出通过 `presetClass="entr|exit"` 区分；
 *   - `p14:sectionLst`：按 `DeckContent.sections` 写 PowerPoint 分节
 *     （`p:extLst/p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"`），
 *     `p14:sldId` 使用 presentation.xml 里 `p:sldId/@id` 的编号；
 *     不属于任何节的页写入末尾的「未分节」节，保证所有页都有归属。
 *
 * **零依赖 ZIP 读写**：PPTX 本质是 ZIP + XML，这里手写最小 ZIP 解析器
 * （支持 stored(0) / deflate(8)，`node:zlib.inflateRawSync`）与 **中央目录重写**
 * （`deflateRawSync` 只在需要重新压缩二进制条目时使用）。重写 ZIP 时：
 *   - XML / rels 文本条目一律 **stored(0)** 写入——与 pptxgenjs 的默认输出一致，
 *     导出文件仍然可以直接用文本工具 / 测试检查 XML，也避免无谓的压缩开销；
 *   - 未修改的二进制条目（图片/媒体）保留原始压缩数据与 CRC，逐字节复制；
 *   - 新增/修改条目重新计算 CRC32。
 *
 * **失败兜底**：任何异常（不是 ZIP、缺 presentation.xml、XML 结构不符合预期…）
 * 都不会破坏导出——`postProcessPptx()` 返回原始 buffer 并给出一条中文 warning，
 * HTTP / Agent 会把它放进 `x-office-warnings` / 返回文本里。
 *
 * 本模块不依赖数据库、Express 或 pptxgenjs，便于单元测试。
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  animationPlaybackPlan,
  type AnimationDirection,
  type AnimationGroup,
  type DeckContent,
  type ElementAnimation,
  type Slide,
  type SlideElement,
  type SlideTransition,
} from "./model.js";

// ---------------------------------------------------------------- ZIP 常量

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_VERSION = 20;
const ZIP_MAX_ENTRY_UNCOMPRESSED = 64 * 1024 * 1024;
const ZIP_MAX_TOTAL_UNCOMPRESSED = 256 * 1024 * 1024;
/** ZIP 的 DOS 最小日期（1980-01-01 00:00:00），避免部分工具对 0 日期报警。 */
const ZIP_DOS_DATE = 0x21;
const ZIP_DOS_TIME = 0;

/** 可预期的后处理错误（`code` 供 HTTP / 测试区分，信息为中文）。 */
export class PptxPostError extends Error {
  readonly code: string;

  constructor(message: string, code = "bad_pptx") {
    super(message);
    this.name = "PptxPostError";
    this.code = code;
  }
}

// ---------------------------------------------------------------- CRC32

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

/** 标准 CRC32（ZIP 条目校验和）。 */
export function crc32Of(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- ZIP 读取

export interface PptxZipEntry {
  /** 条目名（保留原始大小写；OOXML part 名建议按小写比较）。 */
  name: string;
  /** 0 = stored，8 = deflate。 */
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  /** 解压后的内容（Buffer，可直接做 XML 文本处理）。 */
  data: Buffer;
  /** 原始压缩数据（重写 ZIP 时未修改条目可逐字节复制）。 */
  raw: Buffer;
}

export interface PptxZip {
  /** 全部普通文件条目名（原始顺序）。 */
  readonly names: string[];
  get(name: string): PptxZipEntry | undefined;
  text(name: string): string | undefined;
}

function findZipEocd(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIG) return offset;
  }
  throw new PptxPostError("PPTX 压缩包损坏：找不到 ZIP 目录结束标识", "bad_zip");
}

function readZipEntryData(buffer: Buffer, entry: PptxZipEntry, localOffset: number): Buffer {
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_SIG) {
    throw new PptxPostError(`PPTX 压缩包损坏：${entry.name} 缺少本地文件头`, "bad_zip");
  }
  const localNameLength = buffer.readUInt16LE(localOffset + 26);
  const localExtraLength = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + localNameLength + localExtraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new PptxPostError(`PPTX 压缩包损坏：${entry.name} 数据不完整`, "bad_zip");
  }
  entry.raw = Buffer.from(buffer.subarray(dataStart, dataEnd));
  if (entry.method === 0) {
    return Buffer.from(entry.raw);
  }
  if (entry.method === 8) {
    try {
      return inflateRawSync(entry.raw, {
        maxOutputLength: Math.min(entry.uncompressedSize || ZIP_MAX_ENTRY_UNCOMPRESSED, ZIP_MAX_ENTRY_UNCOMPRESSED),
      });
    } catch {
      throw new PptxPostError(`PPTX 压缩包损坏：${entry.name} 无法解压`, "bad_zip");
    }
  }
  throw new PptxPostError(`不支持的 ZIP 压缩方式（${entry.method}），无法后处理该 PPTX`, "bad_zip");
}

/**
 * 打开 PPTX（ZIP）并读出全部普通文件条目。支持 stored / deflate；
 * ZIP64、加密条目直接中文报错（后处理场景下与导入器保持一致的取舍）。
 */
export function openPptxZip(buffer: Buffer): PptxZip {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new PptxPostError("PPTX 文件过小或为空，无法后处理", "bad_zip");
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new PptxPostError("文件不是有效的 PPTX（缺少 ZIP 文件头）", "bad_zip");
  }
  const eocd = findZipEocd(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new PptxPostError("暂不支持 ZIP64 格式的 PPTX 后处理", "zip64");
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new PptxPostError("PPTX 压缩包损坏：中央目录越界", "bad_zip");
  }

  const entries = new Map<string, PptxZipEntry>();
  const names: string[] = [];
  let cursor = directoryOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_SIG) {
      throw new PptxPostError("PPTX 压缩包损坏：中央目录条目标记错误", "bad_zip");
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    if (nameEnd > buffer.length) {
      throw new PptxPostError("PPTX 压缩包损坏：条目名越界", "bad_zip");
    }
    const name = buffer.toString("utf8", cursor + 46, nameEnd).replace(/\\/g, "/");
    cursor = nameEnd + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 0x1) {
      throw new PptxPostError("暂不支持加密的 PPTX 后处理", "encrypted");
    }
    const entry: PptxZipEntry = {
      name,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      data: Buffer.alloc(0),
      raw: Buffer.alloc(0),
    };
    entry.data = readZipEntryData(buffer, entry, localOffset);
    totalUncompressed += entry.data.length;
    if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED) {
      throw new PptxPostError("PPTX 解压后体积过大，已拒绝后处理", "too_large");
    }
    entries.set(name.toLowerCase(), entry);
    names.push(name);
  }

  return {
    names,
    get(name: string): PptxZipEntry | undefined {
      return entries.get(name.toLowerCase());
    },
    text(name: string): string | undefined {
      return entries.get(name.toLowerCase())?.data.toString("utf8");
    },
  };
}

// ---------------------------------------------------------------- ZIP 写入

/** 重写 ZIP 时的一个条目：要么给原始压缩数据（未修改条目），要么给未压缩数据。 */
export interface PptxZipOutputEntry {
  name: string;
  /** 未压缩内容；与 rawPayload 二选一。 */
  data?: Buffer;
  /** 0 = stored（默认），8 = deflate。给 data 且 method=8 时用 `deflateRawSync` 压缩。 */
  method?: 0 | 8;
  /** 未修改条目的原始压缩数据（逐字节保留，method 必须与之一致）。 */
  rawPayload?: Buffer;
  /** 未修改条目的原始 CRC。 */
  rawCrc?: number;
  /** 未修改条目的原始未压缩大小。 */
  rawUncompressedSize?: number;
}

function writeZipLocalHeader(entry: PptxZipOutputEntry, crc: number, payload: Buffer, uncompressedSize: number): Buffer {
  const name = Buffer.from(entry.name, "utf8");
  const header = Buffer.alloc(30);
  header.writeUInt32LE(ZIP_LOCAL_SIG, 0);
  header.writeUInt16LE(ZIP_VERSION, 4);
  header.writeUInt16LE(ZIP_FLAG_UTF8, 6);
  header.writeUInt16LE(entry.method ?? 0, 8);
  header.writeUInt16LE(ZIP_DOS_TIME, 10);
  header.writeUInt16LE(ZIP_DOS_DATE, 12);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(payload.length, 18);
  header.writeUInt32LE(uncompressedSize, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, name, payload]);
}

function writeZipCentralDirectory(
  entry: PptxZipOutputEntry,
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
  localOffset: number,
): Buffer {
  const name = Buffer.from(entry.name, "utf8");
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(ZIP_CENTRAL_SIG, 0);
  central.writeUInt16LE(ZIP_VERSION, 4);
  central.writeUInt16LE(ZIP_VERSION, 6);
  central.writeUInt16LE(ZIP_FLAG_UTF8, 8);
  central.writeUInt16LE(entry.method ?? 0, 10);
  central.writeUInt16LE(ZIP_DOS_TIME, 12);
  central.writeUInt16LE(ZIP_DOS_DATE, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressedSize, 20);
  central.writeUInt32LE(uncompressedSize, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(localOffset, 42);
  name.copy(central, 46);
  return central;
}

/**
 * 自写 ZIP 中央目录重写：按给定顺序生成 local header + payload + 中央目录 + EOCD。
 * 未修改的二进制条目可以传 `rawPayload/rawCrc/rawUncompressedSize` 原样保留；
 * 文本条目默认 stored(0)，保证导出文件里的 XML 可直接被文本工具检查。
 */
export function writePptxZip(entries: readonly PptxZipOutputEntry[]): Buffer {
  if (!entries.length) throw new PptxPostError("无法写出空 PPTX 压缩包", "bad_zip");
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    let payload: Buffer;
    let crc: number;
    let uncompressedSize: number;
    if (entry.rawPayload) {
      payload = entry.rawPayload;
      crc = entry.rawCrc ?? crc32Of(payload);
      uncompressedSize = entry.rawUncompressedSize ?? payload.length;
    } else {
      if (!entry.data) throw new PptxPostError(`ZIP 条目 ${entry.name} 缺少内容`, "bad_zip");
      uncompressedSize = entry.data.length;
      crc = crc32Of(entry.data);
      payload = entry.method === 8 ? deflateRawSync(entry.data) : entry.data;
    }
    if (offset > 0xffffffff) {
      throw new PptxPostError("导出文件超过 4GB，无法写出标准 ZIP", "too_large");
    }
    const local = writeZipLocalHeader(entry, crc, payload, uncompressedSize);
    centralParts.push(writeZipCentralDirectory(entry, crc, payload.length, uncompressedSize, offset));
    localParts.push(local);
    offset += local.length;
  }
  const centralOffset = offset;
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  if (entries.length > 0xfffe || centralOffset > 0xffffffff) {
    throw new PptxPostError("导出文件过大，无法写出标准 ZIP 中央目录", "too_large");
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(ZIP_EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

// ---------------------------------------------------------------- XML 辅助

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readAttrs(value: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) {
    attrs[match[1]] = match[2].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  }
  return attrs;
}

// ---------------------------------------------------------------- 页面切换

export interface PptxTransitionPreset {
  /** OOXML 切换子元素（不含 p:transition 包装）。 */
  element: string;
  /** 中文名（文档 / 测试可读）。 */
  label: string;
}

/**
 * deck 的 6 种切换 → OOXML 原生切换：
 * - slide：新页从右侧滑入覆盖旧页 → `<p:cover dir="l"/>`（PowerPoint「覆盖/从右侧」）；
 * - push：新页从右侧推入 → `<p:push dir="l"/>`；
 * - wipe：从左向右擦除显示 → `<p:wipe dir="r"/>`；
 * - cover：从上方滑入覆盖 → `<p:cover dir="d"/>`；
 * - zoom：放大进入 → `<p:zoom dir="in"/>`；
 * - fade：交叉淡入淡出 → `<p:fade/>`。
 */
export const PPTX_TRANSITION_MAP: Readonly<Record<Exclude<SlideTransition, "none">, PptxTransitionPreset>> = {
  fade: { element: "<p:fade/>", label: "淡入淡出" },
  slide: { element: '<p:cover dir="l"/>', label: "滑动（覆盖）" },
  zoom: { element: '<p:zoom dir="in"/>', label: "缩放" },
  push: { element: '<p:push dir="l"/>', label: "推入" },
  wipe: { element: '<p:wipe dir="r"/>', label: "擦除" },
  cover: { element: '<p:cover dir="d"/>', label: "覆盖（从上方）" },
};

/** 生成 `<p:transition>`（none / 未知 → 空串，不注入）。 */
export function transitionXml(transition: SlideTransition | undefined): string {
  if (!transition || transition === "none") return "";
  const preset = PPTX_TRANSITION_MAP[transition];
  if (!preset) return "";
  return `<p:transition spd="med" advClick="1">${preset.element}</p:transition>`;
}

// ---------------------------------------------------------------- 元素动画

/**
 * 动画时间轴步骤（与 HTML 导出/编辑器放映同一语义：进入 → 强调 → 退出，组内按 order，
 * Batch 14 起支持「之后 / 同时」混排）。`startMs` 已经是**绝对开始时间**：
 * PPTX 时间树里每个动画的 `p:cond delay` 直接写这个值，因此「同时」的多个动画会得到
 * 相同的 delay（PowerPoint 中并行开始），不需要再做「上一项结束 + delay」的换算。
 */
export interface PptxAnimationStep {
  element: SlideElement;
  animation: ElementAnimation;
  /** 相对「该页开始播放」的绝对起始毫秒（已按 startMode 换算）。 */
  startMs: number;
  group: AnimationGroup;
}

/** 计算一页的 PPTX 动画时间轴（组合元素也会占位，但渲染时跳过并给警告）。 */
export function pptxAnimationPlan(slide: Slide): PptxAnimationStep[] {
  const steps: PptxAnimationStep[] = [];
  const byId = new Map(slide.elements.map((element) => [element.id, element]));
  for (const step of animationPlaybackPlan(slide.elements).steps) {
    const element = byId.get(step.elementId);
    if (!element || !element.animation) continue;
    steps.push({ element, animation: element.animation, startMs: step.startMs, group: step.group });
  }
  return steps;
}

/** Fly In / Fly Out 的方向 → PowerPoint presetSubtype（1 上 / 2 右 / 4 下 / 8 左）。 */
export const PPTX_FLY_SUBTYPES: Readonly<Record<AnimationDirection, number>> = {
  up: 1,
  right: 2,
  down: 4,
  left: 8,
};

export interface PptxAnimationPreset {
  presetId: number;
  presetClass: "entr" | "emph" | "exit";
  presetSubtype: number;
  /** 中文说明（文档 / 测试可读）。 */
  label: string;
}

/**
 * deck 的 11 种动画 → PowerPoint 标准动画预设（简化映射，全部是 PowerPoint 原生效果）：
 *
 * | deck 动画 | PowerPoint 预设 | 说明 |
 * |---|---|---|
 * | fade / zoomIn | 淡入 / 缩放 | 原生 Fade / Zoom |
 * | slideIn / flyIn | 飞入 | 原生 Fly In，按 direction 选 presetSubtype |
 * | pulse | 放大/缩小 + 自动翻转 | 近似「脉冲」（先放大再回弹） |
 * | grow | 放大/缩小 | 原生 Grow/Shrink |
 * | turn | 旋转 | 原生 Spin（360°） |
 * | color | 更改填充/字体颜色 | 文字元素用「更改字体颜色」，其它用「更改填充颜色」（主题 accent2） |
 * | exitFade | 淡出 | 原生 Fade（退出） |
 * | exitSlide / exitZoom | 飞出 / 缩放（退出） | 原生 Fly Out / Zoom（退出） |
 */
export function pptxAnimationPreset(animation: ElementAnimation, elementType?: SlideElement["type"]): PptxAnimationPreset {
  switch (animation.type) {
    case "fade":
      return { presetId: 10, presetClass: "entr", presetSubtype: 0, label: "淡入" };
    case "slideIn":
      return { presetId: 2, presetClass: "entr", presetSubtype: PPTX_FLY_SUBTYPES[animation.direction ?? "left"], label: "飞入" };
    case "flyIn":
      return { presetId: 2, presetClass: "entr", presetSubtype: PPTX_FLY_SUBTYPES[animation.direction ?? "up"], label: "飞入" };
    case "zoomIn":
      return { presetId: 23, presetClass: "entr", presetSubtype: 16, label: "缩放进入" };
    case "pulse":
      return { presetId: 6, presetClass: "emph", presetSubtype: 0, label: "脉冲（放大回弹）" };
    case "grow":
      return { presetId: 6, presetClass: "emph", presetSubtype: 0, label: "放大" };
    case "turn":
      return { presetId: 8, presetClass: "emph", presetSubtype: 0, label: "旋转" };
    case "color":
      return elementType === "text"
        ? { presetId: 3, presetClass: "emph", presetSubtype: 2, label: "更改字体颜色" }
        : { presetId: 1, presetClass: "emph", presetSubtype: 2, label: "更改填充颜色" };
    case "exitFade":
      return { presetId: 10, presetClass: "exit", presetSubtype: 0, label: "淡出" };
    case "exitSlide":
      return { presetId: 2, presetClass: "exit", presetSubtype: PPTX_FLY_SUBTYPES[animation.direction ?? "right"], label: "飞出" };
    case "exitZoom":
      return { presetId: 23, presetClass: "exit", presetSubtype: 16, label: "缩放退出" };
    default:
      return { presetId: 10, presetClass: "entr", presetSubtype: 0, label: "淡入" };
  }
}

interface FltPoint {
  attr: "ppt_x" | "ppt_y";
  from: string;
  to: string;
}

/** 进入 Fly In：元素从画布外移动到最终位置（值与 PowerPoint 自带 Fly In 一致）。 */
export function flyInPoints(direction: AnimationDirection): FltPoint[] {
  if (direction === "up") {
    return [
      { attr: "ppt_x", from: "#ppt_x", to: "#ppt_x" },
      { attr: "ppt_y", from: "0-#ppt_h/2", to: "#ppt_y" },
    ];
  }
  if (direction === "down") {
    return [
      { attr: "ppt_x", from: "#ppt_x", to: "#ppt_x" },
      { attr: "ppt_y", from: "1+#ppt_h/2", to: "#ppt_y" },
    ];
  }
  if (direction === "right") {
    return [
      { attr: "ppt_x", from: "1+#ppt_w/2", to: "#ppt_x" },
      { attr: "ppt_y", from: "#ppt_y", to: "#ppt_y" },
    ];
  }
  return [
    { attr: "ppt_x", from: "0-#ppt_w/2", to: "#ppt_x" },
    { attr: "ppt_y", from: "#ppt_y", to: "#ppt_y" },
  ];
}

/** 退出 Fly Out：元素从当前位置移动到画布外（值与 PowerPoint 自带 Fly Out 一致）。 */
export function flyOutPoints(direction: AnimationDirection): FltPoint[] {
  if (direction === "up") {
    return [
      { attr: "ppt_x", from: "ppt_x", to: "ppt_x" },
      { attr: "ppt_y", from: "ppt_y", to: "0-ppt_h/2" },
    ];
  }
  if (direction === "down") {
    return [
      { attr: "ppt_x", from: "ppt_x", to: "ppt_x" },
      { attr: "ppt_y", from: "ppt_y", to: "1+ppt_h/2" },
    ];
  }
  if (direction === "right") {
    return [
      { attr: "ppt_x", from: "ppt_x", to: "1+ppt_w/2" },
      { attr: "ppt_y", from: "ppt_y", to: "ppt_y" },
    ];
  }
  return [
    { attr: "ppt_x", from: "ppt_x", to: "0-ppt_w/2" },
    { attr: "ppt_y", from: "ppt_y", to: "ppt_y" },
  ];
}

interface BehaviorContext {
  shapeId: number;
  durationMs: number;
  nextId: number;
}

function cTn(id: number, duration: number | "indefinite", fill = true): string {
  const dur = duration === "indefinite" ? ' dur="indefinite"' : ` dur="${duration}"`;
  return `<p:cTn id="${id}"${dur}${fill ? ' fill="hold"' : ""}/>`;
}

function setVisibilityBehavior(context: BehaviorContext, visible: boolean, delayMs = 0): { xml: string; nextId: number } {
  const id = context.nextId;
  return {
    xml: `<p:set><p:cBhvr><p:cTn id="${id}" dur="1" fill="hold"><p:stCondLst><p:cond delay="${delayMs}"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${visible ? "visible" : "hidden"}"/></p:to></p:set>`,
    nextId: id + 1,
  };
}

function animEffectBehavior(context: BehaviorContext, transition: "in" | "out", filter: string): { xml: string; nextId: number } {
  const id = context.nextId;
  return {
    xml: `<p:animEffect transition="${transition}" filter="${filter}"><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl></p:cBhvr></p:animEffect>`,
    nextId: id + 1,
  };
}

function animPointBehavior(context: BehaviorContext, point: FltPoint, additive: boolean): { xml: string; nextId: number } {
  const id = context.nextId;
  const additiveAttr = additive ? ' additive="base"' : "";
  return {
    xml: `<p:anim calcmode="lin" valueType="num"><p:cBhvr${additiveAttr}>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>${point.attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${point.from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${point.to}"/></p:val></p:tav></p:tavLst></p:anim>`,
    nextId: id + 1,
  };
}

function animSizeBehavior(context: BehaviorContext, attr: "ppt_w" | "ppt_h", from: string, to: string): { xml: string; nextId: number } {
  const id = context.nextId;
  return {
    xml: `<p:anim calcmode="lin" valueType="num"><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${to}"/></p:val></p:tav></p:tavLst></p:anim>`,
    nextId: id + 1,
  };
}

/** `p:by` 使用「目标缩放比例 × 1000」（PowerPoint 的 Grow/Shrink 预设写法，如 150000 = 150%）。 */
function animScaleBehavior(context: BehaviorContext, targetPercent: number): { xml: string; nextId: number } {
  const id = context.nextId;
  return {
    xml: `<p:animScale><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl></p:cBhvr><p:by x="${targetPercent * 1000}" y="${targetPercent * 1000}"/></p:animScale>`,
    nextId: id + 1,
  };
}

function animRotateBehavior(context: BehaviorContext): { xml: string; nextId: number } {
  const id = context.nextId;
  return {
    xml: `<p:animRot by="21600000"><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>`,
    nextId: id + 1,
  };
}

function animColorBehavior(context: BehaviorContext, elementType: SlideElement["type"]): { xml: string; nextId: number } {
  let id = context.nextId;
  const attr = elementType === "text" ? "style.color" : "fillcolor";
  const parts: string[] = [
    `<p:animClr clrSpc="rgb" dir="cw"><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:to><a:schemeClr val="accent2"/></p:to></p:animClr>`,
  ];
  id += 1;
  if (elementType !== "text") {
    parts.push(
      `<p:set><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>fill.type</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="solid"/></p:to></p:set>`,
    );
    id += 1;
    parts.push(
      `<p:set><p:cBhvr>${cTn(id, context.durationMs)}<p:tgtEl><p:spTgt spid="${context.shapeId}"/></p:tgtEl><p:attrNameLst><p:attrName>fill.on</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="true"/></p:to></p:set>`,
    );
    id += 1;
  }
  return { xml: parts.join(""), nextId: id };
}

/** 生成一个动画行（p:cTn + 行为列表）；ids 由调用方统一分配保证一页内唯一。 */
function animationRowXml(
  shapeId: number,
  animation: ElementAnimation,
  elementType: SlideElement["type"],
  rowId: number,
  groupId: number,
  firstBehaviorId: number,
): { xml: string; nextId: number } {
  const preset = pptxAnimationPreset(animation, elementType);
  const context: BehaviorContext = { shapeId, durationMs: animation.durationMs, nextId: firstBehaviorId };
  const behaviors: string[] = [];
  let autoReverse = false;
  const push = (result: { xml: string; nextId: number }): void => {
    behaviors.push(result.xml);
    context.nextId = result.nextId;
  };

  if (animation.type === "fade" || animation.type === "zoomIn") {
    push(setVisibilityBehavior(context, true));
    if (animation.type === "fade") push(animEffectBehavior(context, "in", "fade"));
    else {
      push(animSizeBehavior(context, "ppt_w", "0", "#ppt_w"));
      push(animSizeBehavior(context, "ppt_h", "0", "#ppt_h"));
    }
  } else if (animation.type === "slideIn" || animation.type === "flyIn") {
    push(setVisibilityBehavior(context, true));
    for (const point of flyInPoints(animation.direction ?? (animation.type === "slideIn" ? "left" : "up"))) {
      push(animPointBehavior(context, point, true));
    }
  } else if (animation.type === "pulse") {
    // 脉冲 = Grow/Shrink + 自动翻转（先放大 14% 再回弹），总时长按两个半程折算。
    autoReverse = true;
    const half = Math.max(50, Math.round(animation.durationMs / 2));
    context.durationMs = half;
    push(animScaleBehavior(context, 114));
  } else if (animation.type === "grow") {
    push(animScaleBehavior(context, 118));
  } else if (animation.type === "turn") {
    push(animRotateBehavior(context));
  } else if (animation.type === "color") {
    autoReverse = true;
    const half = Math.max(50, Math.round(animation.durationMs / 2));
    context.durationMs = half;
    push(animColorBehavior(context, elementType));
  } else if (animation.type === "exitFade") {
    push(animEffectBehavior(context, "out", "fade"));
    push(setVisibilityBehavior(context, false, Math.max(0, animation.durationMs - 1)));
  } else if (animation.type === "exitSlide") {
    for (const point of flyOutPoints(animation.direction ?? "right")) {
      push(animPointBehavior(context, point, true));
    }
    push(setVisibilityBehavior(context, false, Math.max(0, animation.durationMs - 1)));
  } else if (animation.type === "exitZoom") {
    push(animSizeBehavior(context, "ppt_w", "ppt_w", "4*ppt_w"));
    push(animSizeBehavior(context, "ppt_h", "ppt_h", "4*ppt_h"));
    push(setVisibilityBehavior(context, false, Math.max(0, animation.durationMs - 1)));
  } else {
    push(animEffectBehavior(context, "in", "fade"));
  }

  const autoReverseAttr = autoReverse ? ' autoRev="1"' : "";
  const xml =
    `<p:cTn id="${rowId}" presetID="${preset.presetId}" presetClass="${preset.presetClass}" presetSubtype="${preset.presetSubtype}" fill="hold" grpId="${groupId}" nodeType="afterEffect"${autoReverseAttr}>` +
    '<p:stCondLst><p:cond delay="0"/></p:stCondLst>' +
    `<p:childTnLst>${behaviors.join("")}</p:childTnLst>` +
    "</p:cTn>";
  return { xml, nextId: context.nextId };
}

/**
 * 生成一页的 `<p:timing>` 时间树（没有动画时返回空串）。
 *
 * 结构（与 PowerPoint 为「上一动画之后」生成的树同构）：
 * ```
 * p:timing > p:tnLst > p:par > p:cTn(tmRoot)
 *   > p:seq > p:cTn(mainSeq)
 *     > p:par > p:cTn(自动触发：delay=indefinite + onBegin/主序列)
 *       > 每个动画：p:par > p:cTn(delay=startMs) > p:par > 动画行
 * ```
 * 所有动画行都在幻灯片开始放映时自动按时间轴播放，无需点击。
 */
export function animationTimingXml(rows: readonly { shapeId: number; animation: ElementAnimation; elementType: SlideElement["type"]; startMs: number; groupId?: number }[]): string {
  if (!rows.length) return "";
  // id 1 = tmRoot，2 = mainSeq，3 = 自动触发的 click 组，动画节点从 4 开始。
  let nextId = 4;
  const beats: string[] = [];
  rows.forEach((row, index) => {
    const wrapperId = nextId;
    nextId += 1;
    const rowId = nextId;
    const built = animationRowXml(row.shapeId, row.animation, row.elementType, rowId, row.groupId ?? index, nextId + 1);
    nextId = built.nextId;
    beats.push(
      `<p:par><p:cTn id="${wrapperId}" fill="hold"><p:stCondLst><p:cond delay="${Math.max(0, Math.round(row.startMs))}"/></p:stCondLst><p:childTnLst><p:par>${built.xml}</p:par></p:childTnLst></p:cTn></p:par>`,
    );
  });
  return (
    "<p:timing><p:tnLst><p:par>" +
    '<p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>' +
    '<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>' +
    `<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst>${beats.join("")}</p:childTnLst></p:cTn></p:par>` +
    "</p:childTnLst></p:cTn>" +
    '<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>' +
    '<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst>' +
    "</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>"
  );
}

// ---------------------------------------------------------------- slide XML 形状

export interface SlideShapeRef {
  id: number;
  name: string;
}

/** 读取 slide XML 里顶层形状的 `p:cNvPr`（id / name），顺序与写入顺序一致。 */
export function readSlideShapeRefs(slideXml: string): SlideShapeRef[] {
  const refs: SlideShapeRef[] = [];
  const shapePattern = /<p:(sp|pic|graphicFrame|grpSp|cxnSp)\b[^>]*>[\s\S]*?<\/p:\1>/g;
  let match: RegExpExecArray | null;
  while ((match = shapePattern.exec(slideXml))) {
    const block = match[0];
    const idMatch = /\bid="(\d+)"/.exec(block);
    if (!idMatch) continue;
    const nameMatch = /\bname="([^"]*)"/.exec(block);
    refs.push({ id: Number(idMatch[1]), name: nameMatch ? nameMatch[1] : "" });
  }
  return refs;
}

function maxShapeId(slideXml: string): number {
  let max = 0;
  const pattern = /<p:cNvPr\b[^>]*\bid="(\d+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(slideXml))) max = Math.max(max, Number(match[1]));
  return max;
}

function renameShapeId(slideXml: string, name: string, nextId: number): string {
  const pattern = new RegExp(`(<p:cNvPr\\b[^>]*\\bid=")(\\d+)("[^>]*\\bname="${escapeRegExp(escapeXml(name))}")`);
  return slideXml.replace(pattern, (_all, prefix: string, _old: string, suffix: string) => `${prefix}${nextId}${suffix}`);
}

interface SlideTimingResult {
  slideXml: string;
  timingXml: string;
  rows: number;
  warnings: string[];
}

function buildSlideTiming(slide: Slide, slideXml: string, pageNumber: number): SlideTimingResult {
  const plan = pptxAnimationPlan(slide);
  if (!plan.length) return { slideXml, timingXml: "", rows: 0, warnings: [] };
  const refs = readSlideShapeRefs(slideXml);
  const byName = new Map(refs.map((ref) => [ref.name, ref]));
  const idCounts = new Map<number, number>();
  for (const ref of refs) idCounts.set(ref.id, (idCounts.get(ref.id) ?? 0) + 1);
  let nextFreeId = maxShapeId(slideXml) + 1;
  let xml = slideXml;
  // pptxgenjs 生成的表格 cNvPr id 可能与其它的形状重复（如表格 id=2 与文本 id=2），
  // 而动画通过 spid 引用形状——这里把被引用的重复 id 改成唯一值，避免动画指向错误形状。
  const resolveShapeId = (name: string): number | undefined => {
    const ref = byName.get(name);
    if (!ref) return undefined;
    if ((idCounts.get(ref.id) ?? 0) > 1) {
      const replacement = nextFreeId;
      nextFreeId += 1;
      const renamed = renameShapeId(xml, name, replacement);
      if (renamed === xml) return undefined;
      xml = renamed;
      idCounts.set(ref.id, (idCounts.get(ref.id) ?? 1) - 1);
      idCounts.set(replacement, 1);
      ref.id = replacement;
    }
    return ref.id;
  };

  const rows: Array<{ shapeId: number; animation: ElementAnimation; elementType: SlideElement["type"]; startMs: number; groupId: number }> = [];
  let skippedGroups = 0;
  let missingShapes = 0;
  for (const step of plan) {
    if (step.element.type === "group") {
      // 组合在导出时被展开成独立元素，没有单一形状可以承载组合动画。
      skippedGroups += 1;
      continue;
    }
    const shapeId = resolveShapeId(step.element.id);
    if (shapeId === undefined) {
      missingShapes += 1;
      continue;
    }
    rows.push({
      shapeId,
      animation: step.animation,
      elementType: step.element.type,
      startMs: step.startMs,
      groupId: rows.length,
    });
  }
  const warnings: string[] = [];
  if (skippedGroups) warnings.push(`第 ${pageNumber} 页的 ${skippedGroups} 个组合动画未写入 PPTX（组合导出时展开为独立元素，请取消组合后为子元素单独设置动画）`);
  if (missingShapes) warnings.push(`第 ${pageNumber} 页有 ${missingShapes} 个动画元素在 PPTX 中找不到对应形状，已跳过`);
  if (!rows.length) return { slideXml: xml, timingXml: "", rows: 0, warnings };
  return { slideXml: xml, timingXml: animationTimingXml(rows), rows: rows.length, warnings };
}

function injectSlideAnimationXml(slideXml: string, transition: string, timing: string): string {
  let xml = slideXml
    .replace(/<p:timing\b[\s\S]*?<\/p:timing>/g, "")
    .replace(/<p:transition\b[^>]*\/>/g, "")
    .replace(/<p:transition\b[\s\S]*?<\/p:transition>/g, "");
  const injected = `${transition}${timing}`;
  if (!injected) return xml;
  if (xml.includes("<p:extLst")) {
    return xml.replace("<p:extLst", `${injected}<p:extLst`);
  }
  if (!xml.includes("</p:sld>")) throw new PptxPostError("slide XML 缺少 </p:sld> 结束标签", "bad_pptx");
  return xml.replace("</p:sld>", `${injected}</p:sld>`);
}

// ------------------------------------------------- 隐藏幻灯片（Batch 11）

/**
 * Batch 11：把「隐藏页」写进幻灯片根元素 `<p:sld show="0">`。
 *
 * pptxgenjs 没有隐藏页 API（也没有通用 footer 占位符），所以由后处理在
 * `ppt/slides/slideN.xml` 的根标签上补 `show="0"`——这正是 PowerPoint 表示
 * 「隐藏幻灯片」的标准属性，放映时跳过、缩略图变灰，再次导入也能还原。
 * 已带 `show` 的属性会被规范化成 `show="0"`，其它属性原样保留。
 */
export function hiddenSlideXml(slideXml: string, hidden = true): string {
  if (!slideXml) return slideXml;
  const match = /<p:sld\b([^>]*)>/.exec(slideXml);
  if (!match) throw new PptxPostError("slide XML 缺少 <p:sld> 根标签", "bad_pptx");
  const attrs = match[1].replace(/\s+show\s*=\s*"[^"]*"/g, "");
  const nextTag = `<p:sld${attrs}${hidden ? ' show="0"' : ""}>`;
  return slideXml.slice(0, match.index) + nextTag + slideXml.slice(match.index + match[0].length);
}

// ---------------------------------------------------------------- 分节

/** PowerPoint 2010 分节的 ext uri（见 [MS-PPTX] 3.3）。 */
export const PPTX_SECTION_EXT_URI = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";
/** PowerPoint 2010 扩展命名空间。 */
export const PPTX_P14_NS = "http://schemas.microsoft.com/office/powerpoint/2010/main";
/** 不属于任何节的页在 PPTX 里归入的节名。 */
export const PPTX_DEFAULT_SECTION_NAME = "未分节";

export interface PptxSectionPlan {
  name: string;
  /** deck.slides 的下标（0 起），已按 deck 页序排序。 */
  slideIndexes: number[];
  /** "deck" = 来自 DeckContent.sections；"unassigned" = 自动补齐的默认节。 */
  kind: "deck" | "unassigned";
}

/**
 * 把 `DeckContent.sections` 转成 PPTX 分节计划：
 * - 只保留至少包含一页的节（PowerPoint 分节不能为空）；
 * - 不属于任何节的页补写到末尾的「未分节」节，保证 presentation 中所有页都有归属；
 * - 没有 sections / 全部为空且没有未分页 → 返回空数组（不写 sectionLst）。
 */
export function sectionPlan(deck: DeckContent): PptxSectionPlan[] {
  if (!deck.sections?.length) return [];
  const indexById = new Map(deck.slides.map((slide, index) => [slide.id, index]));
  const assigned = new Set<number>();
  const plan: PptxSectionPlan[] = [];
  for (const section of deck.sections ?? []) {
    const indexes: number[] = [];
    for (const slideId of section.slideIds) {
      const index = indexById.get(slideId);
      if (index === undefined || assigned.has(index)) continue;
      assigned.add(index);
      indexes.push(index);
    }
    indexes.sort((a, b) => a - b);
    if (indexes.length) plan.push({ name: section.name.trim() || "未命名节", slideIndexes: indexes, kind: "deck" });
  }
  const unassigned: number[] = [];
  deck.slides.forEach((_slide, index) => {
    if (!assigned.has(index)) unassigned.push(index);
  });
  if (unassigned.length) plan.push({ name: PPTX_DEFAULT_SECTION_NAME, slideIndexes: unassigned, kind: "unassigned" });
  return plan;
}

/** 由节名 + 序号生成确定性的 GUID（仅需满足 PowerPoint 的 GUID 语法与文件内唯一）。 */
export function sectionGuid(seed: string, index: number): string {
  let hash = 0x811c9dc5 ^ index;
  const text = `${seed}#${index}`;
  const words: string[] = [];
  for (let round = 0; round < 4; round += 1) {
    for (const char of text) {
      hash ^= char.codePointAt(0) ?? 0;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    words.push((hash >>> 0).toString(16).padStart(8, "0"));
  }
  const joined = words.join("");
  const variant = ((Number.parseInt(joined[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  const version = "4";
  return `{${joined.slice(0, 8)}-${joined.slice(8, 12)}-${version}${joined.slice(13, 16)}-${variant}${joined.slice(17, 20)}-${joined.slice(20, 32)}}`;
}

/** 生成 `<p:ext>`（sectionLst 载体）；空计划返回空串。 */
export function sectionExtensionXml(plan: readonly PptxSectionPlan[], sldIds: readonly string[]): string {
  if (!plan.length) return "";
  const sections = plan
    .map((section, index) => {
      const ids = section.slideIndexes
        .map((slideIndex) => sldIds[slideIndex])
        .filter((id): id is string => typeof id === "string" && id.length > 0)
        .map((id) => `<p14:sldId id="${escapeXml(id)}"/>`)
        .join("");
      if (!ids) return "";
      return `<p14:section name="${escapeXml(section.name)}" id="${sectionGuid(section.name, index)}"><p14:sldIdLst>${ids}</p14:sldIdLst></p14:section>`;
    })
    .filter(Boolean)
    .join("");
  if (!sections) return "";
  return `<p:ext uri="${PPTX_SECTION_EXT_URI}"><p14:sectionLst xmlns:p14="${PPTX_P14_NS}">${sections}</p14:sectionLst></p:ext>`;
}

/** 把 sectionLst 的 `<p:ext>` 注入 presentation.xml（已有 p:extLst 时追加进去）。 */
export function injectSectionExtension(presentationXml: string, extensionXml: string): string {
  if (!extensionXml) return presentationXml;
  if (presentationXml.includes(PPTX_SECTION_EXT_URI)) {
    throw new PptxPostError("presentation.xml 已包含分节（sectionLst），拒绝重复写入", "bad_pptx");
  }
  if (presentationXml.includes("</p:extLst>")) {
    return presentationXml.replace("</p:extLst>", `${extensionXml}</p:extLst>`);
  }
  if (!presentationXml.includes("</p:presentation>")) {
    throw new PptxPostError("presentation.xml 缺少 </p:presentation> 结束标签", "bad_pptx");
  }
  return presentationXml.replace("</p:presentation>", `<p:extLst>${extensionXml}</p:extLst></p:presentation>`);
}

export interface SldIdRef {
  /** presentation.xml 中 `p:sldId/@id`（PowerPoint 内的幻灯片编号，≥256）。 */
  id: string;
  /** `r:id` 关系 id。 */
  rId: string;
}

/** 读取 presentation.xml 的 `p:sldIdLst`（顺序即放映顺序）。 */
export function readSldIds(presentationXml: string): SldIdRef[] {
  const block = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(presentationXml);
  if (!block) return [];
  const refs: SldIdRef[] = [];
  const pattern = /<p:sldId\b([^>]*)\/>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block[1]))) {
    const attrs = readAttrs(match[1]);
    if (attrs.id) refs.push({ id: attrs.id, rId: attrs["r:id"] ?? "" });
  }
  return refs;
}

/** 解析 presentation.xml.rels，得到 rId → slide part（如 `ppt/slides/slide1.xml`）。 */
export function readPresentationSlideParts(relsXml: string | undefined): Map<string, string> {
  const parts = new Map<string, string>();
  if (!relsXml) return parts;
  const pattern = /<Relationship\b([^>]*)\/>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(relsXml))) {
    const attrs = readAttrs(match[1]);
    const type = attrs.Type ?? "";
    if (!type.endsWith("/slide")) continue;
    const target = (attrs.Target ?? "").replace(/\\/g, "/");
    if (!attrs.Id || !target) continue;
    const part = target.startsWith("/") ? target.slice(1) : `ppt/${target}`;
    parts.set(attrs.Id, part);
  }
  return parts;
}

// ---------------------------------------------------------------- 后处理入口

export interface PptxPostOptions {
  /** 写入页面切换（默认 true）。 */
  transitions?: boolean;
  /** 写入元素动画（默认 true）。 */
  animations?: boolean;
  /** 写入 PowerPoint 分节（默认 true）。 */
  sections?: boolean;
  /** Batch 11：隐藏页写 `<p:sld show="0">`（默认 true）。 */
  hidden?: boolean;
}

export interface PptxPostStats {
  transitions: number;
  animatedSlides: number;
  animations: number;
  sections: number;
  /** Batch 11：写成隐藏页（show="0"）的页数。 */
  hiddenSlides: number;
}

export interface PptxPostResult {
  /** 后处理后的 buffer；失败时是原始 buffer（导出不受影响）。 */
  buffer: Buffer;
  /** 中文警告（后处理失败 / 部分动画跳过）；HTTP 与 Agent 会返回给用户。 */
  warnings: string[];
  /** 是否真的改写了 PPTX（false = 没有需要写入的动画/切换/分节，或失败回退）。 */
  changed: boolean;
  stats: PptxPostStats;
}

const EMPTY_STATS: PptxPostStats = { transitions: 0, animatedSlides: 0, animations: 0, sections: 0, hiddenSlides: 0 };

/**
 * 对 pptxgenjs 生成的 buffer 做 OOXML 后处理：写切换 / 元素动画 / 分节 / 隐藏页。
 *
 * - 没有任何需要写入的数据（或对应选项关闭）时 **原样返回**，不会重写 ZIP；
 * - 任何异常都回退为原始 buffer，并返回一条中文 warning（不破坏导出）；
 * - 动画写入后会用自写 ZIP 读取器重新打开产物做一次自检。
 */
export function postProcessPptx(buffer: Buffer, deck: DeckContent, options: PptxPostOptions = {}): PptxPostResult {
  const wantTransitions = options.transitions !== false;
  const wantAnimations = options.animations !== false;
  const wantSections = options.sections !== false;
  const wantHidden = options.hidden !== false;
  const hasTransitions = wantTransitions && deck.slides.some((slide) => slide.transition !== "none");
  const hasAnimations = wantAnimations && deck.slides.some((slide) => slide.elements.some((element) => Boolean(element.animation)));
  const hasSections = wantSections && (deck.sections?.length ?? 0) > 0;
  const hasHidden = wantHidden && deck.slides.some((slide) => slide.hidden === true);
  if (!hasTransitions && !hasAnimations && !hasSections && !hasHidden) {
    return { buffer, warnings: [], changed: false, stats: EMPTY_STATS };
  }

  try {
    const zip = openPptxZip(buffer);
    const replacements = new Map<string, Buffer>();
    const warnings: string[] = [];
    const stats: PptxPostStats = { ...EMPTY_STATS };
    const presentationXml = zip.text("ppt/presentation.xml");
    if (!presentationXml) throw new PptxPostError("PPTX 缺少 ppt/presentation.xml，无法写入动画/分节", "bad_pptx");
    const slideParts = readPresentationSlideParts(zip.text("ppt/_rels/presentation.xml.rels"));
    const sldIds = readSldIds(presentationXml);

    for (let index = 0; index < deck.slides.length; index += 1) {
      const slide = deck.slides[index];
      const sldId = sldIds[index];
      const part = (sldId && slideParts.get(sldId.rId)) || `ppt/slides/slide${index + 1}.xml`;
      const slideXml = zip.text(part);
      if (!slideXml) continue;
      let xml = slideXml;
      // Batch 11：隐藏页 → 根标签 show="0"（即使没有动画/切换也要单独重写这一页）。
      const hidden = wantHidden && slide.hidden === true;
      if (hidden) {
        xml = hiddenSlideXml(xml, true);
        stats.hiddenSlides += 1;
      }
      const transition = wantTransitions ? transitionXml(slide.transition) : "";
      let timing = "";
      if (wantAnimations) {
        const timingResult = buildSlideTiming(slide, xml, index + 1);
        xml = timingResult.slideXml;
        timing = timingResult.timingXml;
        warnings.push(...timingResult.warnings);
        stats.animations += timingResult.rows;
        if (timingResult.rows) stats.animatedSlides += 1;
      }
      if (!transition && !timing && !hidden) continue;
      if (transition || timing) xml = injectSlideAnimationXml(xml, transition, timing);
      replacements.set(part, Buffer.from(xml, "utf8"));
      if (transition) stats.transitions += 1;
    }

    if (wantSections && deck.sections?.length) {
      const plan = sectionPlan(deck);
      const deckSectionCount = deck.sections.length;
      const writtenDeckSections = plan.filter((section) => section.kind === "deck").length;
      const extension = sectionExtensionXml(plan, sldIds.map((entry) => entry.id));
      if (extension) {
        const updated = injectSectionExtension(presentationXml, extension);
        replacements.set("ppt/presentation.xml", Buffer.from(updated, "utf8"));
        stats.sections = plan.length;
      } else {
        warnings.push("分节未能写入 PPTX（presentation.xml 中缺少幻灯片编号 p:sldId）");
      }
      if (deckSectionCount > writtenDeckSections) {
        warnings.push(
          `${deckSectionCount - writtenDeckSections} 个空分节没有写入 PPTX（PowerPoint 分节至少需要一页，节内页归属以本应用数据为准）`,
        );
      }
    }

    if (!replacements.size) {
      return { buffer, warnings, changed: false, stats };
    }

    // 未修改条目保留原始压缩数据，修改过的 XML 以 stored(0) 写出（可直接做文本检查）。
    const outputEntries: PptxZipOutputEntry[] = zip.names.map((name) => {
      const entry = zip.get(name);
      if (!entry) throw new PptxPostError(`PPTX 条目 ${name} 读取失败`, "bad_zip");
      const replacement = replacements.get(entry.name) ?? replacements.get(entry.name.toLowerCase());
      if (replacement) return { name: entry.name, data: replacement, method: 0 };
      return {
        name: entry.name,
        method: entry.method === 8 ? 8 : 0,
        rawPayload: entry.raw,
        rawCrc: entry.crc,
        rawUncompressedSize: entry.uncompressedSize,
      };
    });
    const output = writePptxZip(outputEntries);
    // 自检：重写后的 ZIP 必须仍能被本模块打开，且 presentation.xml 仍是合法文本。
    const reopened = openPptxZip(output);
    if (!reopened.text("ppt/presentation.xml")) throw new PptxPostError("后处理产物缺少 presentation.xml", "bad_zip");
    return { buffer: output, warnings, changed: true, stats };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      buffer,
      warnings: [`PPTX 动画/分节后处理失败，已回退为原始文件（导出仍可用）：${detail}`],
      changed: false,
      stats: EMPTY_STATS,
    };
  }
}
