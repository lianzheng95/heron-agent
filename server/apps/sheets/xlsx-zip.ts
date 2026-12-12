/**
 * 在线表格 — XLSX（ZIP + OOXML）后处理共享工具（Batch 11 / v0.26.0）。
 *
 * `xlsx-charts.ts`（Batch 8 原生图表）与 `xlsx-pivots.ts`（Batch 11 原生透视表）都需要
 * 在 exceljs 产出的 xlsx buffer 上做一次 **零依赖 ZIP + OOXML 重写**，因此把 ZIP 读写与
 * 常见的关系（.rels）/Content-Types/worksheet 定位工具抽到本模块，避免两份实现漂移。
 *
 * 能力：
 *   - `openXlsxZip`：手写最小 ZIP 解析（stored(0) / deflate(8)，`node:zlib.inflateRawSync`），
 *     读出中央目录里全部条目（含原始压缩数据，供未修改条目逐字节保留）；
 *   - `writeXlsxZip`：中央目录重写（未修改条目保留原始压缩数据与 CRC；修改/新增 XML 用
 *     `deflateRawSync` 压缩），产物可被 Excel/ExcelJS 正常读取；
 *   - XML 小工具：转义/属性解析/闭合标签前插入；
 *   - OPC 关系工具：解析 `.rels`、生成关系 Id、相对 Target → ZIP 内绝对 part 名、
 *     `xl/workbook.xml` + `xl/_rels/workbook.xml.rels` → 工作表名/part 顺序表；
 *   - Content-Types 工具：补 `<Override>` 与 `rels` Default。
 *
 * 失败一律抛 `XlsxZipError`（`code` 供测试/日志区分，message 为中文）；调用方
 * （图表/透视表后处理）负责回退为原始 buffer，导出本身绝不被后处理破坏。
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

// ---------------------------------------------------------------- 常量

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_VERSION = 20;
const ZIP_MAX_ENTRY_UNCOMPRESSED = 64 * 1024 * 1024;
const ZIP_MAX_TOTAL_UNCOMPRESSED = 256 * 1024 * 1024;
const ZIP_DOS_DATE = 0x21;
const ZIP_DOS_TIME = 0;

/** XML 声明（各部件统一使用，Excel 兼容性最好）。 */
export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** OPC 关系命名空间。 */
export const RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

/** OfficeDocument relationships 命名空间。 */
export const OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** `.rels` 的 Content-Type。 */
export const CONTENT_TYPE_RELS = "application/vnd.openxmlformats-package.relationships+xml";

/** 可预期的 ZIP / OOXML 错误（`code` 供测试/日志区分，信息为中文）。 */
export class XlsxZipError extends Error {
  readonly code: string;

  constructor(message: string, code = "bad_xlsx") {
    super(message);
    this.name = "XlsxZipError";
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

export interface XlsxZipEntry {
  /** 条目名（保留原始大小写；目录条目以 `/` 结尾）。 */
  name: string;
  /** 0 = stored，8 = deflate。 */
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  /** 解压后的内容（目录条目为空 Buffer）。 */
  data: Buffer;
  /** 原始压缩数据（未修改条目重写 ZIP 时逐字节保留）。 */
  raw: Buffer;
  directory: boolean;
}

export interface XlsxZip {
  /** 全部条目名（原始顺序，含目录条目）。 */
  readonly names: string[];
  get(name: string): XlsxZipEntry | undefined;
  text(name: string): string | undefined;
}

function findZipEocd(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIG) return offset;
  }
  throw new XlsxZipError("XLSX 压缩包损坏：找不到 ZIP 目录结束标识", "bad_zip");
}

function readZipEntryData(buffer: Buffer, entry: XlsxZipEntry, localOffset: number): Buffer {
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_SIG) {
    throw new XlsxZipError(`XLSX 压缩包损坏：${entry.name} 缺少本地文件头`, "bad_zip");
  }
  const localNameLength = buffer.readUInt16LE(localOffset + 26);
  const localExtraLength = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + localNameLength + localExtraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new XlsxZipError(`XLSX 压缩包损坏：${entry.name} 数据不完整`, "bad_zip");
  }
  entry.raw = Buffer.from(buffer.subarray(dataStart, dataEnd));
  if (entry.directory) return Buffer.alloc(0);
  if (entry.method === 0) return Buffer.from(entry.raw);
  if (entry.method === 8) {
    try {
      return inflateRawSync(entry.raw, {
        maxOutputLength: Math.min(entry.uncompressedSize || ZIP_MAX_ENTRY_UNCOMPRESSED, ZIP_MAX_ENTRY_UNCOMPRESSED),
      });
    } catch {
      throw new XlsxZipError(`XLSX 压缩包损坏：${entry.name} 无法解压`, "bad_zip");
    }
  }
  throw new XlsxZipError(`不支持的 ZIP 压缩方式（${entry.method}），无法完成 OOXML 后处理`, "bad_zip");
}

/**
 * 打开 XLSX（ZIP）并读出全部条目。支持 stored / deflate；ZIP64 与加密条目直接中文报错
 * （正常 exceljs 输出不会出现）。
 */
export function openXlsxZip(buffer: Buffer): XlsxZip {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new XlsxZipError("XLSX 文件过小或为空，无法完成 OOXML 后处理", "bad_zip");
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new XlsxZipError("文件不是有效的 XLSX（缺少 ZIP 文件头）", "bad_zip");
  }
  const eocd = findZipEocd(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new XlsxZipError("暂不支持 ZIP64 格式的 XLSX 后处理", "zip64");
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new XlsxZipError("XLSX 压缩包损坏：中央目录越界", "bad_zip");
  }

  const entries = new Map<string, XlsxZipEntry>();
  const names: string[] = [];
  let cursor = directoryOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_SIG) {
      throw new XlsxZipError("XLSX 压缩包损坏：中央目录条目标记错误", "bad_zip");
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
      throw new XlsxZipError("XLSX 压缩包损坏：条目名越界", "bad_zip");
    }
    const name = buffer.toString("utf8", cursor + 46, nameEnd).replace(/\\/g, "/");
    cursor = nameEnd + extraLength + commentLength;
    if (flags & 0x1) throw new XlsxZipError("暂不支持加密的 XLSX 后处理", "encrypted");
    const entry: XlsxZipEntry = {
      name,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      data: Buffer.alloc(0),
      raw: Buffer.alloc(0),
      directory: name.endsWith("/"),
    };
    entry.data = readZipEntryData(buffer, entry, localOffset);
    totalUncompressed += entry.data.length;
    if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED) {
      throw new XlsxZipError("XLSX 解压后体积过大，已拒绝 OOXML 后处理", "too_large");
    }
    entries.set(name.toLowerCase(), entry);
    names.push(name);
  }

  return {
    names,
    get(name: string): XlsxZipEntry | undefined {
      return entries.get(name.toLowerCase());
    },
    text(name: string): string | undefined {
      return entries.get(name.toLowerCase())?.data.toString("utf8");
    },
  };
}

// ---------------------------------------------------------------- ZIP 写入

export interface XlsxZipOutputEntry {
  name: string;
  /** 未压缩内容；与 rawPayload 二选一。 */
  data?: Buffer;
  /** 0 = stored，8 = deflate（新增/修改的 XML 默认 deflate）。 */
  method?: 0 | 8;
  /** 未修改条目的原始压缩数据（逐字节保留，method 必须一致）。 */
  rawPayload?: Buffer;
  rawCrc?: number;
  rawUncompressedSize?: number;
}

function writeZipLocalHeader(entry: XlsxZipOutputEntry, crc: number, payload: Buffer, uncompressedSize: number): Buffer {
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
  entry: XlsxZipOutputEntry,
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

/** 自写 ZIP 中央目录重写：未修改条目逐字节保留，新增/修改条目按 method 压缩写出。 */
export function writeXlsxZip(entries: readonly XlsxZipOutputEntry[]): Buffer {
  if (!entries.length) throw new XlsxZipError("无法写出空 XLSX 压缩包", "bad_zip");
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    let payload: Buffer;
    let crc: number;
    let uncompressedSize: number;
    if (entry.rawPayload !== undefined) {
      payload = entry.rawPayload;
      crc = entry.rawCrc ?? crc32Of(payload);
      uncompressedSize = entry.rawUncompressedSize ?? payload.length;
    } else {
      if (!entry.data) throw new XlsxZipError(`ZIP 条目 ${entry.name} 缺少内容`, "bad_zip");
      uncompressedSize = entry.data.length;
      crc = crc32Of(entry.data);
      payload = entry.method === 8 ? deflateRawSync(entry.data) : entry.data;
    }
    if (offset > 0xffffffff) throw new XlsxZipError("导出文件超过 4GB，无法写出标准 ZIP", "too_large");
    const local = writeZipLocalHeader(entry, crc, payload, uncompressedSize);
    centralParts.push(writeZipCentralDirectory(entry, crc, payload.length, uncompressedSize, offset));
    localParts.push(local);
    offset += local.length;
  }
  const centralOffset = offset;
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  if (entries.length > 0xfffe || centralOffset > 0xffffffff) {
    throw new XlsxZipError("导出文件过大，无法写出标准 ZIP 中央目录", "too_large");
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

// ---------------------------------------------------------------- XML / 关系

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function readAttrs(value: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) attrs[match[1]] = decodeXmlText(match[2]);
  return attrs;
}

export interface Relationship {
  id: string;
  type: string;
  target: string;
}

export function readRelationships(xml: string | undefined): Relationship[] {
  const relationships: Relationship[] = [];
  if (!xml) return relationships;
  const pattern = /<Relationship\b([^>]*)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) {
    const attrs = readAttrs(match[1]);
    if (!attrs.Id || !attrs.Target) continue;
    relationships.push({ id: attrs.Id, type: attrs.Type ?? "", target: attrs.Target });
  }
  return relationships;
}

/** 关系 Id → 下一个可用编号（exceljs 均使用 rIdN）。 */
export function nextRelationshipId(xml: string | undefined): string {
  let max = 0;
  const pattern = /\bId="rId(\d+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml ?? ""))) max = Math.max(max, Number(match[1]));
  return `rId${max + 1}`;
}

/** 把 OPC 相对 Target 解析成 ZIP 内绝对 part 名（如 `xl/worksheets/sheet1.xml`）。 */
export function resolvePart(basePart: string, target: string): string {
  const normalized = target.replace(/\\/g, "/");
  if (normalized.startsWith("/")) return normalized.slice(1);
  const baseDir = basePart.includes("/") ? basePart.slice(0, basePart.lastIndexOf("/") + 1) : "";
  const stack: string[] = [];
  for (const part of `${baseDir}${normalized}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join("/");
}

/** `xl/worksheets/sheet1.xml` → `xl/worksheets/_rels/sheet1.xml.rels`。 */
export function relationshipsPartOf(part: string): string {
  const slash = part.lastIndexOf("/");
  const dir = slash >= 0 ? part.slice(0, slash + 1) : "";
  const base = slash >= 0 ? part.slice(slash + 1) : part;
  return `${dir}_rels/${base}.rels`;
}

export interface WorkbookSheetPart {
  name: string;
  part: string;
  /** workbook.xml 里的 sheetId（数值，Excel 内部标识）。 */
  sheetId: number;
  /** 工作表状态：visible / hidden / veryHidden（exceljs 隐藏表会写 hidden）。 */
  state: "visible" | "hidden" | "veryHidden";
}

/** 从 workbook.xml + workbook.xml.rels 读出「工作表名 → 工作表 part」顺序表。 */
export function readWorkbookSheetParts(zip: XlsxZip): WorkbookSheetPart[] {
  const workbookXml = zip.text("xl/workbook.xml");
  if (!workbookXml) throw new XlsxZipError("XLSX 缺少 xl/workbook.xml", "bad_xlsx");
  const rels = readRelationships(zip.text("xl/_rels/workbook.xml.rels"));
  const relById = new Map(rels.map((relationship) => [relationship.id, relationship]));
  const parts: WorkbookSheetPart[] = [];
  const pattern = /<sheet\b([^>]*)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(workbookXml))) {
    const attrs = readAttrs(match[1]);
    const name = attrs.name ?? "";
    const relationship = relById.get(attrs["r:id"] ?? "");
    if (!name || !relationship || !relationship.type.endsWith("/worksheet")) continue;
    const state =
      attrs.state === "hidden" ? "hidden" : attrs.state === "veryHidden" ? "veryHidden" : "visible";
    parts.push({
      name,
      part: resolvePart("xl/workbook.xml", relationship.target),
      sheetId: Number(attrs.sheetId ?? "0") || 0,
      state,
    });
  }
  return parts;
}

/** 在闭合标签前插入内容（找不到闭合标签时抛中文错误，由入口回退）。 */
export function insertBefore(xml: string, closing: string, content: string): string {
  if (!xml.includes(closing)) throw new XlsxZipError(`XLSX XML 结构异常：缺少 ${closing}`, "bad_xlsx");
  return xml.replace(closing, `${content}${closing}`);
}

export function relationshipXml(id: string, type: string, target: string): string {
  return `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"/>`;
}

export function relationshipsDocument(relationships: readonly string[]): string {
  return `${XML_DECL}<Relationships xmlns="${RELATIONSHIPS_NS}">${relationships.join("")}</Relationships>`;
}

/** 找出已存在部件编号的最大值（如 `xl/charts/chart3.xml` → 3）。 */
export function maxPartNumber(names: readonly string[], pattern: RegExp): number {
  let max = 0;
  for (const name of names) {
    const match = pattern.exec(name);
    if (match) max = Math.max(max, Number(match[1]));
    pattern.lastIndex = 0;
  }
  return max;
}

// ---------------------------------------------------------------- Content Types

export interface ContentTypeOverride {
  part: string;
  type: string;
}

/** 补 Content-Types `<Override>`（已存在的 PartName 不重复写）与 rels Default。 */
export function addContentTypeOverrides(xml: string, overrides: readonly ContentTypeOverride[]): string {
  let updated = xml;
  const missing = overrides.filter((override) => !updated.includes(`PartName="/${override.part}"`));
  if (missing.length) {
    updated = insertBefore(
      updated,
      "</Types>",
      missing.map((override) => `<Override PartName="/${override.part}" ContentType="${override.type}"/>`).join(""),
    );
  }
  if (!/Extension="rels"/.test(updated)) {
    updated = insertBefore(updated, "</Types>", `<Default Extension="rels" ContentType="${CONTENT_TYPE_RELS}"/>`);
  }
  return updated;
}
