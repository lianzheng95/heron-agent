/**
 * Word（.docx）导入（Batch 3）。
 *
 * 不新增依赖：用 `node:zlib.inflateRawSync` + 自写 ZIP 中央目录读取器解包 OOXML，
 * 再用轻量 XML 扫描解析 `word/document.xml`，把正文映射为在线文档块：
 *   - 段落 → paragraph；`pStyle Heading1-6` / `outlineLvl` → heading（H5/H6 收敛到 H4）；
 *   - 加粗 / 斜体 / 下划线 / 删除线 / 行内代码样式（rStyle 含 code 或等宽字体）→ InlineSpan marks；
 *   - 超链接（`w:hyperlink r:id` → document.xml.rels）→ `span.link`；
 *   - 无序 / 有序列表（`w:numPr` + numbering.xml 的 numFmt）→ bulleted_list / numbered_list，ilvl → indent；
 *   - 表格 `w:tbl` → table 块（首行作为表头；合并单元格展开为普通单元格并 warning）；
 *   - `<w:br/>` 换行拆成多个块；带下边框的空段落 → divider；
 *   - 图片（`w:drawing` / `w:pict`）与页眉页脚**忽略**并返回中文 warnings。
 *
 * 安全：只接受 ZIP（PK 头）、拒绝 ZIP64 / 加密条目 / 压缩炸弹（解压总大小上限）、
 * base64 解码后 ≤12MB；文件路径模式只允许用户 `files/` 工作区内的 `.docx`，
 * 拒绝 `..` / URL / 越界绝对路径，realpath 二次校验防符号链接逃逸。
 */
import fs from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { uid } from "../../clock.js";
import type { Store } from "../../store.js";
import { rawText } from "../util.js";
import type { Align, DocBlock, DocContent, InlineSpan } from "./model.js";
import { MAX_BLOCKS, MAX_TABLE_COLS, MAX_TABLE_ROWS } from "./model.js";

/** 导入时标题上限（与 service.MAX_TITLE 一致，避免反向依赖 service）。 */
const MAX_IMPORT_TITLE = 200;

// -------------------------------------------------------------------- 对外上限

/** 单个 .docx 文件上限：12MB（base64 解码后的二进制大小）。 */
export const DOCX_MAX_FILE_BYTES = 12 * 1024 * 1024;
/** 解压后单个 part 上限（防压缩炸弹）。 */
export const DOCX_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
/** 解压后所有 part 总大小上限。 */
export const DOCX_MAX_TOTAL_BYTES = 96 * 1024 * 1024;
/** `word/document.xml` 的字符数上限。 */
export const DOCX_MAX_DOCUMENT_XML = 12 * 1024 * 1024;

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;

/** 可预期的导入错误：`code` 供 HTTP / Agent 与前端区分（全部中文信息）。 */
export class DocxImportError extends Error {
  readonly code: string;

  constructor(message: string, code = "bad_docx") {
    super(message);
    this.name = "DocxImportError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------- ZIP

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
}

export interface DocxZip {
  names: string[];
  read(name: string): Buffer | undefined;
  text(name: string): string | undefined;
}

function findEocd(buffer: Buffer): number {
  const limit = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= limit; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIG) return offset;
  }
  throw new DocxImportError("Word 压缩包损坏：找不到 ZIP 目录结束标识", "bad_zip");
}

/**
 * 打开 .docx（ZIP）包：只解析中央目录里的普通文件条目，支持 stored / deflate，
 * 拒绝 ZIP64、加密条目与压缩炸弹；全部错误为中文 `DocxImportError`。
 */
export function openDocxZip(buffer: Buffer): DocxZip {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new DocxImportError("Word 文件过小或为空，无法解析", "bad_zip");
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new DocxImportError("文件不是有效的 Word 文档（缺少 ZIP 文件头）", "bad_zip");
  }
  const eocd = findEocd(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new DocxImportError("暂不支持 ZIP64 格式的 Word 文档（文件过大），请另存为普通 .docx 后再导入", "zip64");
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new DocxImportError("Word 压缩包损坏：中央目录越界", "bad_zip");
  }
  const entries = new Map<string, ZipEntry>();
  const names: string[] = [];
  let cursor = directoryOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_SIG) {
      throw new DocxImportError("Word 压缩包损坏：中央目录条目标记错误", "bad_zip");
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
    if (nameEnd > buffer.length) throw new DocxImportError("Word 压缩包损坏：条目名越界", "bad_zip");
    const name = buffer.toString("utf8", cursor + 46, nameEnd).replace(/\\/g, "/").toLowerCase();
    cursor = nameEnd + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 0x1) throw new DocxImportError("暂不支持加密的 Word 文档，请先取消文档加密", "encrypted");
    if (uncompressedSize > DOCX_MAX_ENTRY_BYTES) {
      throw new DocxImportError("Word 文档解压后单个文件过大（可能是压缩炸弹），已拒绝导入", "too_large");
    }
    entries.set(name, { name, method, compressedSize, uncompressedSize, offset: localOffset });
    names.push(name);
  }
  const read = (name: string): Buffer | undefined => {
    const entry = entries.get(name.toLowerCase());
    if (!entry) return undefined;
    const localOffset = entry.offset;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_SIG) {
      throw new DocxImportError(`Word 压缩包损坏：${entry.name} 缺少本地文件头`, "bad_zip");
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buffer.length) throw new DocxImportError(`Word 压缩包损坏：${entry.name} 数据不完整`, "bad_zip");
    if (entry.method === 0) return Buffer.from(buffer.subarray(dataStart, dataEnd));
    if (entry.method === 8) {
      try {
        return inflateRawSync(buffer.subarray(dataStart, dataEnd), {
          maxOutputLength: Math.min(entry.uncompressedSize || DOCX_MAX_ENTRY_BYTES, DOCX_MAX_ENTRY_BYTES),
        });
      } catch {
        throw new DocxImportError(`Word 压缩包损坏：${entry.name} 无法解压`, "bad_zip");
      }
    }
    throw new DocxImportError(`不支持的 ZIP 压缩方式（${entry.method}），无法导入该 Word 文档`, "bad_zip");
  };
  return {
    names,
    read,
    text(name: string): string | undefined {
      const data = read(name);
      if (!data) return undefined;
      totalUncompressed += data.length;
      if (totalUncompressed > DOCX_MAX_TOTAL_BYTES) {
        throw new DocxImportError("Word 文档解压后体积过大（可能是压缩炸弹），已拒绝导入", "too_large");
      }
      return data.toString("utf8");
    },
  };
}

// ------------------------------------------------------------------- base64

function formatMb(bytes: number): string {
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10}MB`;
}

/** 解出 .docx 二进制；兼容 `data:...;base64,` 前缀与换行，错误全中文。 */
export function decodeDocxBase64(value: unknown): Buffer {
  if (typeof value !== "string" || !value.trim()) {
    throw new DocxImportError("缺少 dataBase64（.docx 文件的 base64 内容）", "bad_base64");
  }
  let payload = value.trim();
  if (/^data:/i.test(payload)) {
    const comma = payload.indexOf(",");
    if (comma < 0) throw new DocxImportError("dataBase64 的 data URL 缺少逗号", "bad_base64");
    payload = payload.slice(comma + 1);
  }
  const compact = payload.replace(/\s+/g, "");
  if (!compact) throw new DocxImportError("缺少 dataBase64（.docx 文件的 base64 内容）", "bad_base64");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new DocxImportError("dataBase64 不是合法的 base64 编码", "bad_base64");
  }
  // 先按字符数拦截，避免为超大文件分配几十 MB 的字符串/二进制。
  if (compact.length > Math.ceil((DOCX_MAX_FILE_BYTES * 4) / 3) + 4) {
    throw new DocxImportError("Word 文件不能超过 12MB", "too_large");
  }
  const buffer = Buffer.from(compact, "base64");
  if (!buffer.length) throw new DocxImportError("Word 文件为空", "bad_docx");
  if (buffer.length > DOCX_MAX_FILE_BYTES) {
    throw new DocxImportError(`Word 文件不能超过 12MB（当前约 ${formatMb(buffer.length)}）`, "too_large");
  }
  return buffer;
}

// --------------------------------------------------------------- 工作区路径

export interface DocxInputFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
}

export interface DocxInputSuccess {
  ok: true;
  buffer: Buffer;
  /** path 模式下的文件名（去扩展名），作为标题回退。 */
  fallbackTitle?: string;
}

function inputFail(status: number, code: string, error: string): DocxInputFailure {
  return { ok: false, status, code, error };
}

/**
 * 解析用户工作区内的 .docx 路径：
 *   - 相对路径按 `<user>/files/`（`store.defaultFilesDir()`）解析；
 *   - 绝对路径必须位于该目录内；任何 `..` 路径段 / URL / NUL 直接拒绝；
 *   - 解析后再 realpath 校验，防止符号链接逃逸；只接受 `.docx` 扩展名。
 */
export function resolveDocxWorkspacePath(
  store: Pick<Store, "defaultFilesDir">,
  rawPath: unknown,
): { ok: true; absolute: string; relative: string; name: string } | DocxInputFailure {
  const input = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!input) return inputFail(400, "bad_path", "缺少 path（用户 files 工作区内的 .docx 文件路径）");
  if (input.length > 500) return inputFail(400, "bad_path", "path 过长（最多 500 字符）");
  if (input.includes("\u0000")) return inputFail(400, "bad_path", "path 包含非法字符");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    return inputFail(400, "bad_path", "path 必须是工作区文件路径，不能是 URL");
  }
  const portable = input.replace(/\\/g, "/");
  if (portable.split("/").some((part) => part === "..")) {
    return inputFail(400, "bad_path", "path 不允许包含 ..（防止路径穿越）");
  }
  if (!/\.docx$/i.test(portable)) {
    return inputFail(400, "bad_path", "只支持 .docx 文件（Word 2007+ 格式）");
  }
  const root = path.resolve(store.defaultFilesDir());
  const absolute = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, portable);
  const inside = (candidate: string) => candidate === root || candidate.startsWith(`${root}${path.sep}`);
  if (!inside(absolute)) return inputFail(400, "bad_path", "Word 文件必须位于用户 files 工作区内（绝对路径越界已拒绝）");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return inputFail(404, "file_not_found", `Word 文件不存在：${portable}`);
  }
  if (!stat.isFile()) return inputFail(400, "bad_path", "path 必须指向一个文件，而不是目录");
  try {
    const realRoot = fs.realpathSync(root);
    const realFile = fs.realpathSync(absolute);
    const realInside = (candidate: string) => candidate === realRoot || candidate.startsWith(`${realRoot}${path.sep}`);
    if (!realInside(realFile)) {
      return inputFail(400, "bad_path", "Word 文件解析后不在用户 files 工作区内，已拒绝");
    }
  } catch {
    return inputFail(404, "file_not_found", `Word 文件不存在：${portable}`);
  }
  if (stat.size > DOCX_MAX_FILE_BYTES) {
    return inputFail(413, "too_large", "Word 文件不能超过 12MB");
  }
  if (stat.size === 0) return inputFail(400, "bad_docx", "Word 文件内容为空");
  return {
    ok: true,
    absolute,
    relative: path.relative(root, absolute).replace(/\\/g, "/"),
    name: path.basename(absolute),
  };
}

/**
 * 从工具参数取 .docx 字节：`dataBase64` 与 `path` 二选一；
 * 返回 buffer 与标题回退（path 模式用文件名去扩展名）。
 */
export function readDocxInput(
  store: Pick<Store, "defaultFilesDir">,
  input: { dataBase64?: unknown; path?: unknown },
): DocxInputSuccess | DocxInputFailure {
  const hasBase64 = typeof input.dataBase64 === "string" && input.dataBase64.trim().length > 0;
  const hasPath = typeof input.path === "string" && input.path.trim().length > 0;
  if (hasBase64 && hasPath) return inputFail(400, "bad_input", "dataBase64 与 path 只能提供一个");
  if (!hasBase64 && !hasPath) {
    return inputFail(400, "bad_input", "需要 dataBase64 或 path（用户 files 工作区内的 .docx 文件）");
  }
  if (hasBase64) {
    try {
      return { ok: true, buffer: decodeDocxBase64(input.dataBase64) };
    } catch (error) {
      if (error instanceof DocxImportError) {
        return inputFail(error.code === "too_large" ? 413 : 400, error.code, error.message);
      }
      throw error;
    }
  }
  const resolved = resolveDocxWorkspacePath(store, input.path);
  if (!resolved.ok) return resolved;
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(resolved.absolute);
  } catch {
    return inputFail(404, "file_not_found", `Word 文件不存在：${resolved.relative}`);
  }
  if (!buffer.length) return inputFail(400, "bad_docx", "Word 文件内容为空");
  if (buffer.length > DOCX_MAX_FILE_BYTES) return inputFail(413, "too_large", "Word 文件不能超过 12MB");
  return {
    ok: true,
    buffer,
    fallbackTitle: resolved.name.replace(/\.docx$/i, "").slice(0, MAX_IMPORT_TITLE),
  };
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

/** OOXML 文本实体还原（支持 `&#123;` / `&#x1F;` / 常见命名实体）。 */
export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&(?:amp|lt|gt|quot|apos|#xA);/g, (entity) => XML_ENTITIES[entity] ?? entity)
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_all, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 读取开始标签里的全部属性（双引号形式，OOXML 标准写法）。 */
export function readXmlAttrs(value: string | undefined): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!value) return attrs;
  const pattern = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) attrs[match[1]] = decodeXmlEntities(match[2]);
  return attrs;
}

/** 取第一个 `<tag ...>...</tag>` 的内部 XML；自闭合 / 找不到返回 undefined。 */
export function tagInner(xml: string | undefined, tag: string): string | undefined {
  if (!xml) return undefined;
  const open = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?)(/?)>`).exec(xml);
  if (!open) return undefined;
  if (open[2] === "/") return "";
  const start = open.index + open[0].length;
  const close = new RegExp(`</${escapeRegExp(tag)}\\s*>`).exec(xml.slice(start));
  return xml.slice(start, close ? start + close.index : xml.length);
}

/** 取第一个 `<tag .../>` 或 `<tag ...>...</tag>` 的开始标签属性。 */
function tagAttrs(xml: string | undefined, tag: string): Record<string, string> | undefined {
  if (!xml) return undefined;
  const match = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?)(/?)>`).exec(xml);
  return match ? readXmlAttrs(match[1]) : undefined;
}

/** 去掉指定标签块（例如解析行内内容前移除 `<w:rPr>` 属性块）。 */
function stripTagBlocks(xml: string, tags: readonly string[]): string {
  let result = xml;
  for (const tag of tags) {
    const pattern = new RegExp(
      `<${escapeRegExp(tag)}\\b[^>]*/>|<${escapeRegExp(tag)}\\b[^>]*>[\\s\\S]*?</${escapeRegExp(tag)}\\s*>`,
      "g",
    );
    result = result.replace(pattern, "");
  }
  return result;
}

interface TagSlice {
  /** 标签之后的内部 XML。 */
  inner: string;
  /** 闭合标签之后的下标。 */
  end: number;
}

/** 从 `from` 开始找同名标签的配对闭合（同名标签可嵌套，如 `w:tbl`）。 */
function matchingClose(xml: string, tag: string, from: number): TagSlice {
  const openRe = new RegExp(`<${escapeRegExp(tag)}\\b[^>]*?(/?)>`, "g");
  const closeRe = new RegExp(`</${escapeRegExp(tag)}\\s*>`, "g");
  openRe.lastIndex = from;
  closeRe.lastIndex = from;
  let depth = 1;
  let cursor = from;
  while (cursor < xml.length) {
    const open = openRe.exec(xml);
    const close = closeRe.exec(xml);
    if (!close) return { inner: xml.slice(from), end: xml.length };
    if (open && open.index < close.index) {
      if (open[1] !== "/") depth += 1;
      cursor = open.index + open[0].length;
      openRe.lastIndex = cursor;
      closeRe.lastIndex = cursor;
      continue;
    }
    depth -= 1;
    if (depth === 0) {
      return { inner: xml.slice(from, close.index), end: close.index + close[0].length };
    }
    cursor = close.index + close[0].length;
    openRe.lastIndex = cursor;
    closeRe.lastIndex = cursor;
  }
  return { inner: xml.slice(from), end: xml.length };
}

// --------------------------------------------------------------- numbering

interface NumberingInfo {
  /** numId → 每个 ilvl 的 numFmt（"bullet" / "decimal" / …）。 */
  formats: Map<string, Map<number, string>>;
}

function parseNumbering(xml: string | undefined): NumberingInfo {
  const formats = new Map<string, Map<number, string>>();
  if (!xml) return { formats };
  const abstractToLevels = new Map<string, Map<number, string>>();
  const abstractRe = /<w:abstractNum\b([^>]*)>([\s\S]*?)<\/w:abstractNum>/g;
  let match: RegExpExecArray | null;
  while ((match = abstractRe.exec(xml))) {
    const id = readXmlAttrs(match[1])["w:abstractNumId"] ?? readXmlAttrs(match[1]).abstractNumId;
    if (!id) continue;
    const levels = new Map<number, string>();
    const levelRe = /<w:lvl\b([^>]*)>([\s\S]*?)<\/w:lvl>/g;
    let level: RegExpExecArray | null;
    while ((level = levelRe.exec(match[2]))) {
      const attrs = readXmlAttrs(level[1]);
      const ilvl = Number(attrs["w:ilvl"] ?? attrs.ilvl ?? 0);
      const fmtMatch = /<w:numFmt\b([^>]*?)\/?>/.exec(level[2]);
      const fmt = fmtMatch ? readXmlAttrs(fmtMatch[1])["w:val"] ?? readXmlAttrs(fmtMatch[1]).val : undefined;
      if (Number.isFinite(ilvl) && fmt) levels.set(ilvl, fmt);
    }
    abstractToLevels.set(id, levels);
  }
  const numRe = /<w:num\b([^>]*)>([\s\S]*?)<\/w:num>/g;
  while ((match = numRe.exec(xml))) {
    const attrs = readXmlAttrs(match[1]);
    const numId = attrs["w:numId"] ?? attrs.numId;
    const abstractMatch = /<w:abstractNumId\b([^>]*?)\/?>/.exec(match[2]);
    const abstractId = abstractMatch
      ? readXmlAttrs(abstractMatch[1])["w:val"] ?? readXmlAttrs(abstractMatch[1]).val
      : undefined;
    if (!numId || !abstractId) continue;
    const levels = abstractToLevels.get(abstractId);
    if (levels) formats.set(numId, levels);
  }
  return { formats };
}

function listFormatOf(numbering: NumberingInfo, numId: string | undefined, ilvl: number): string | undefined {
  if (!numId) return undefined;
  const levels = numbering.formats.get(numId);
  if (!levels) return undefined;
  return levels.get(ilvl) ?? levels.get(0);
}

// --------------------------------------------------------------- hyperlinks

function parseRelationships(xml: string | undefined): Map<string, string> {
  const rels = new Map<string, string>();
  if (!xml) return rels;
  const pattern = /<Relationship\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) {
    const attrs = readXmlAttrs(match[1]);
    const id = attrs.Id ?? attrs.id;
    const target = attrs.Target ?? attrs.target;
    if (!id || !target) continue;
    if (attrs.TargetMode === "Internal" || attrs.targetMode === "Internal") continue;
    if (/^https?:\/\/[^\s<>"']+$/i.test(target) || /^mailto:[^\s<>"']+$/i.test(target)) rels.set(id, target);
  }
  return rels;
}

// ------------------------------------------------------------------- runs

interface RunMarks {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
}

const MONO_FONT_RE = /(consolas|courier|mono|cascadia|menlo|monaco)/i;

function runMarksOf(rPr: string | undefined): RunMarks {
  const marks: RunMarks = {};
  if (!rPr) return marks;
  if (/<w:b\b(?![^>]*w:val="(?:0|false)")[^>]*\/?>/i.test(rPr)) marks.bold = true;
  if (/<w:i\b(?![^>]*w:val="(?:0|false)")[^>]*\/?>/i.test(rPr)) marks.italic = true;
  const underline = /<w:u\b([^>]*?)\/?>/.exec(rPr);
  if (underline) {
    const val = readXmlAttrs(underline[1])["w:val"] ?? readXmlAttrs(underline[1]).val ?? "single";
    if (val !== "none") marks.underline = true;
  }
  if (/<w:strike\b(?![^>]*w:val="(?:0|false)")[^>]*\/?>/i.test(rPr)) marks.strike = true;
  const style = /<w:rStyle\b([^>]*?)\/?>/.exec(rPr);
  const styleId = style ? (readXmlAttrs(style[1])["w:val"] ?? readXmlAttrs(style[1]).val ?? "") : "";
  if (/code/i.test(styleId)) marks.code = true;
  const fonts = /<w:rFonts\b([^>]*?)\/?>/.exec(rPr);
  if (fonts && !marks.code) {
    const attrs = readXmlAttrs(fonts[1]);
    const font = attrs["w:ascii"] ?? attrs["w:hAnsi"] ?? attrs.ascii ?? attrs.hAnsi ?? "";
    if (MONO_FONT_RE.test(font)) marks.code = true;
  }
  return marks;
}

function markSignature(span: InlineSpan): string {
  return JSON.stringify({
    bold: span.bold === true,
    italic: span.italic === true,
    underline: span.underline === true,
    strike: span.strike === true,
    code: span.code === true,
    link: span.link ?? "",
  });
}

function pushSpan(spans: InlineSpan[], span: InlineSpan): void {
  if (!span.text) return;
  const last = spans[spans.length - 1];
  if (last && markSignature(last) === markSignature(span)) last.text += span.text;
  else spans.push(span);
}

const INLINE_TOKEN_RE =
  /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>|<w:tab\b[^>]*\/>|<w:noBreakHyphen\b[^>]*\/>|<w:drawing\b|<w:pict\b|<w:object\b/g;

interface InlineScanResult {
  spans: InlineSpan[];
  images: number;
}

/** 解析一段 XML 里的 run / hyperlink / 域代码，输出 text spans（图片只计数）。 */
function scanInlineRuns(xml: string, rels: Map<string, string>): InlineScanResult {
  const spans: InlineSpan[] = [];
  let images = 0;
  const visitRuns = (container: string, link?: string): void => {
    let cursor = 0;
    while (cursor < container.length) {
      const open = container.indexOf("<", cursor);
      if (open < 0) break;
      const head = /^<([A-Za-z0-9:]+)\b([^>]*?)(\/?)>/.exec(container.slice(open));
      if (!head) {
        cursor = open + 1;
        continue;
      }
      const [full, tag, attrs, selfClose] = head;
      const start = open + full.length;
      if (selfClose === "/") {
        if (tag === "w:br" || tag === "w:cr") pushSpan(spans, { ...(link ? { link } : {}), text: "\n" });
        else if (tag === "w:tab") pushSpan(spans, { ...(link ? { link } : {}), text: " " });
        cursor = start;
        continue;
      }
      if (tag === "w:r") {
        const slice = matchingClose(container, tag, start);
        const rPr = tagInner(slice.inner, "w:rPr");
        const marks = runMarksOf(rPr);
        const content = stripTagBlocks(slice.inner, ["w:rPr"]);
        let buffer = "";
        let lastIndex = 0;
        INLINE_TOKEN_RE.lastIndex = 0;
        let token: RegExpExecArray | null;
        while ((token = INLINE_TOKEN_RE.exec(content))) {
          const before = content.slice(lastIndex, token.index);
          if (before.includes("<w:delText")) break;
          if (token[1] !== undefined) {
            buffer += decodeXmlEntities(token[1]).replace(/\u0000/g, "");
          } else if (token[0].startsWith("<w:br") || token[0].startsWith("<w:cr")) {
            buffer += "\n";
          } else if (token[0].startsWith("<w:tab")) {
            buffer += " ";
          } else if (token[0].startsWith("<w:noBreakHyphen")) {
            buffer += "-";
          } else {
            images += 1;
          }
          lastIndex = token.index + token[0].length;
        }
        pushSpan(spans, {
          text: buffer,
          ...marks,
          ...(link ? { link } : {}),
        });
        cursor = slice.end;
        continue;
      }
      if (tag === "w:hyperlink") {
        const slice = matchingClose(container, tag, start);
        const attrsMap = readXmlAttrs(attrs);
        const rid = attrsMap["r:id"] ?? attrsMap.id;
        const target = rid ? rels.get(rid) : undefined;
        visitRuns(slice.inner, target ?? link);
        cursor = slice.end;
        continue;
      }
      if (tag === "w:ins" || tag === "w:smartTag" || tag === "w:fldSimple") {
        const slice = matchingClose(container, tag, start);
        visitRuns(slice.inner, link);
        cursor = slice.end;
        continue;
      }
      if (tag === "w:sdt") {
        const slice = matchingClose(container, tag, start);
        const content = tagInner(slice.inner, "w:sdtContent") ?? slice.inner;
        visitRuns(content, link);
        cursor = slice.end;
        continue;
      }
      cursor = start;
    }
  };
  visitRuns(xml);
  // 合并后可能出现空 text（例如只含图片的 run），统一过滤。
  return { spans: spans.filter((span) => span.text.length > 0), images };
}

// ------------------------------------------------------------------ 段落

interface ParagraphProps {
  headingLevel?: number;
  ordered?: boolean;
  list?: boolean;
  indent?: number;
  align?: Align;
  horizontalRule?: boolean;
}

const ALIGN_MAP: Record<string, Align> = {
  left: "left",
  center: "center",
  right: "right",
  both: "justify",
  distribute: "justify",
};

function headingLevelOf(styleId: string): number | undefined {
  if (!styleId) return undefined;
  const heading = /^(?:heading|标题)\s*([1-9])$/i.exec(styleId) ?? /^([1-6])$/.exec(styleId);
  if (heading) return Number(heading[1]);
  if (/^title$/i.test(styleId) || styleId === "标题") return 1;
  if (/^subtitle$/i.test(styleId) || styleId === "副标题") return 2;
  return undefined;
}

function parseParagraphProps(pPr: string | undefined, numbering: NumberingInfo): ParagraphProps {
  if (!pPr) return {};
  const props: ParagraphProps = {};
  const styleMatch = /<w:pStyle\b([^>]*?)\/?>/.exec(pPr);
  const styleId = styleMatch ? (readXmlAttrs(styleMatch[1])["w:val"] ?? readXmlAttrs(styleMatch[1]).val ?? "") : "";
  const styleLevel = headingLevelOf(styleId);
  if (styleLevel) props.headingLevel = styleLevel;
  if (!props.headingLevel) {
    const outlineMatch = /<w:outlineLvl\b([^>]*?)\/?>/.exec(pPr);
    if (outlineMatch) {
      const attrs = readXmlAttrs(outlineMatch[1]);
      const value = Number(attrs["w:val"] ?? attrs.val);
      if (Number.isFinite(value) && value >= 0 && value <= 8) props.headingLevel = value + 1;
    }
  }
  const numPr = tagInner(pPr, "w:numPr");
  if (numPr) {
    const ilvlMatch = /<w:ilvl\b([^>]*?)\/?>/.exec(numPr);
    const numIdMatch = /<w:numId\b([^>]*?)\/?>/.exec(numPr);
    const ilvl = ilvlMatch ? Number(readXmlAttrs(ilvlMatch[1])["w:val"] ?? readXmlAttrs(ilvlMatch[1]).val ?? 0) : 0;
    const numId = numIdMatch ? (readXmlAttrs(numIdMatch[1])["w:val"] ?? readXmlAttrs(numIdMatch[1]).val) : undefined;
    const fmt = listFormatOf(numbering, numId, Number.isFinite(ilvl) ? ilvl : 0);
    if (fmt !== "none") {
      props.list = true;
      props.ordered = fmt !== undefined && fmt !== "bullet";
      props.indent = Math.max(0, Math.min(8, Number.isFinite(ilvl) ? ilvl : 0));
    }
  }
  const jcMatch = /<w:jc\b([^>]*?)\/?>/.exec(pPr);
  if (jcMatch) {
    const value = readXmlAttrs(jcMatch[1])["w:val"] ?? readXmlAttrs(jcMatch[1]).val;
    if (value && ALIGN_MAP[value]) props.align = ALIGN_MAP[value];
  }
  const borders = tagInner(pPr, "w:pBdr");
  if (borders) {
    const bottom = /<w:bottom\b([^>]*?)\/?>/.exec(borders);
    if (bottom) {
      const value = readXmlAttrs(bottom[1])["w:val"] ?? readXmlAttrs(bottom[1]).val;
      if (value && value !== "none" && value !== "nil") props.horizontalRule = true;
    }
  }
  return props;
}

/** 把 spans 按 `\n`（Word 的软换行）切成多段，每段一组 spans。 */
function splitSpansByLine(spans: InlineSpan[]): InlineSpan[][] {
  const lines: InlineSpan[][] = [[]];
  for (const span of spans) {
    if (span.equation || span.mention) {
      lines[lines.length - 1].push(span);
      continue;
    }
    const parts = span.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ ...span, text: part });
    });
  }
  return lines.filter((line) => line.some((span) => span.text.length > 0 || span.equation || span.mention));
}

const PARAGRAPH_LEVEL_TAGS = new Set(["w:p", "w:tbl", "w:sectPr", "w:bookmarkStart", "w:bookmarkEnd"]);

/** 扫描 body 的顶层块级元素（段落 / 表格），跳过 sectPr 等非内容节点。 */
function topLevelBlocks(xml: string): Array<{ tag: "w:p" | "w:tbl"; inner: string }> {
  const blocks: Array<{ tag: "w:p" | "w:tbl"; inner: string }> = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const open = xml.indexOf("<", cursor);
    if (open < 0) break;
    const head = /^<([A-Za-z0-9:]+)\b([^>]*?)(\/?)>/.exec(xml.slice(open));
    if (!head) {
      cursor = open + 1;
      continue;
    }
    const [full, tag, _attrs, selfClose] = head;
    const start = open + full.length;
    if (selfClose === "/") {
      if (tag === "w:p") blocks.push({ tag: "w:p", inner: "" });
      cursor = start;
      continue;
    }
    if (tag === "w:p" || tag === "w:tbl") {
      const slice = matchingClose(xml, tag, start);
      blocks.push({ tag: tag as "w:p" | "w:tbl", inner: slice.inner });
      cursor = slice.end;
      continue;
    }
    if (PARAGRAPH_LEVEL_TAGS.has(tag)) {
      // sectPr 等可能带子节点；直接跳过整个块。
      const slice = matchingClose(xml, tag, start);
      cursor = slice.end;
      continue;
    }
    cursor = start;
  }
  return blocks;
}

// -------------------------------------------------------------------- 表格

interface TableCellScan {
  text: string;
  gridSpan: number;
  vMergeContinue: boolean;
}

function parseCell(cellInner: string, rels: Map<string, string>): TableCellScan {
  const gridMatch = /<w:gridSpan\b([^>]*?)\/?>/.exec(cellInner);
  const gridSpan = gridMatch
    ? Math.max(1, Math.min(MAX_TABLE_COLS, Number(readXmlAttrs(gridMatch[1])["w:val"] ?? 0) || 1))
    : 1;
  const vMergeMatch = /<w:vMerge\b([^>]*?)\/?>/.exec(cellInner);
  const vMergeContinue = Boolean(vMergeMatch) && (() => {
    const value = readXmlAttrs(vMergeMatch![1])["w:val"] ?? readXmlAttrs(vMergeMatch![1]).val ?? "continue";
    return value !== "restart";
  })();
  const texts: string[] = [];
  const paragraphRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let match: RegExpExecArray | null;
  while ((match = paragraphRe.exec(cellInner))) {
    const pPr = tagInner(match[1], "w:pPr");
    const content = stripTagBlocks(match[1], ["w:pPr"]);
    const scan = scanInlineRuns(content, rels);
    const text = scan.spans.map((span) => span.text).join("").replace(/\s+/g, " ").trim();
    if (text) texts.push(text);
    void pPr;
  }
  return { text: texts.join(" ").trim(), gridSpan, vMergeContinue };
}

function parseTable(
  tableInner: string,
  rels: Map<string, string>,
  warnings: string[],
): DocBlock | undefined {
  const rows: string[][] = [];
  let truncated = false;
  let merged = false;
  const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(tableInner))) {
    if (rows.length >= MAX_TABLE_ROWS) {
      truncated = true;
      break;
    }
    const row: string[] = [];
    const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowMatch[1]))) {
      if (row.length >= MAX_TABLE_COLS) {
        truncated = true;
        break;
      }
      const cell = parseCell(cellMatch[1], rels);
      if (cell.gridSpan > 1 || cell.vMergeContinue) merged = true;
      row.push(cell.vMergeContinue ? "" : cell.text);
      for (let extra = 1; extra < cell.gridSpan && row.length < MAX_TABLE_COLS; extra += 1) {
        row.push("");
      }
    }
    if (row.length) rows.push(row);
  }
  if (!rows.length) {
    warnings.push("表格没有可导入的单元格，已忽略");
    return undefined;
  }
  if (truncated) warnings.push(`表格行列超过上限（${MAX_TABLE_ROWS} 行 × ${MAX_TABLE_COLS} 列），超出部分已截断`);
  if (merged) warnings.push("表格中的合并单元格已展开为普通单元格（Word 导入不保留合并关系）");
  return {
    id: uid("blk"),
    type: "table",
    header: true,
    rows,
  };
}

// -------------------------------------------------------------------- 主解析

export interface ParsedDocx {
  content: DocContent;
  warnings: string[];
  /** `docProps/core.xml` 里的标题（可能为空）。 */
  title?: string;
}

function readCoreTitle(zip: DocxZip): string | undefined {
  const xml = zip.text("docProps/core.xml");
  if (!xml) return undefined;
  const match = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(xml);
  const title = match ? decodeXmlEntities(match[1]).replace(/\s+/g, " ").trim() : "";
  return title ? rawText(title, MAX_IMPORT_TITLE).slice(0, MAX_IMPORT_TITLE) : undefined;
}

/**
 * 解析 .docx → `DocContent` + 中文 warnings。永不抛非预期异常；
 * 可预期的坏文件抛 `DocxImportError`（HTTP 400 / 413 可读错误）。
 */
export function parseDocx(buffer: Buffer): ParsedDocx {
  const zip = openDocxZip(buffer);
  const documentXml = zip.text("word/document.xml");
  if (!documentXml) {
    throw new DocxImportError("不是有效的 Word 文档：缺少 word/document.xml", "bad_docx");
  }
  if (documentXml.length > DOCX_MAX_DOCUMENT_XML) {
    throw new DocxImportError("Word 正文过大，无法导入（超过 12MB）", "too_large");
  }
  const numbering = parseNumbering(zip.text("word/numbering.xml"));
  const rels = parseRelationships(zip.text("word/_rels/document.xml.rels"));
  const body = tagInner(documentXml, "w:body");
  if (body === undefined) throw new DocxImportError("Word 文档缺少正文（w:body）", "bad_docx");

  const warnings: string[] = [];
  const imageCount = (body.match(/<w:drawing\b|<w:pict\b|<w:object\b/g) ?? []).length;
  if (imageCount > 0) warnings.push(`已忽略 ${imageCount} 张图片（Word 导入只保留文字、列表与表格）`);
  const hasHeaderFooter = zip.names.some((name) => /^word\/(header|footer)[^/]*\.xml$/.test(name));
  if (hasHeaderFooter) warnings.push("已忽略页眉 / 页脚内容（Word 导入只保留正文）");
  const hasFootnote = zip.names.some((name) => /^word\/(footnotes|endnotes)\.xml$/.test(name));
  if (hasFootnote) warnings.push("已忽略脚注 / 尾注内容");

  const blocks: DocBlock[] = [];
  let headingTrimmed = false;
  let truncatedBlocks = false;
  const pushBlock = (block: DocBlock | undefined): void => {
    if (!block) return;
    if (blocks.length >= MAX_BLOCKS) {
      truncatedBlocks = true;
      return;
    }
    blocks.push(block);
  };

  for (const levelBlock of topLevelBlocks(body)) {
    if (levelBlock.tag === "w:tbl") {
      pushBlock(parseTable(levelBlock.inner, rels, warnings));
      continue;
    }
    const paragraphXml = levelBlock.inner;
    const pPr = tagInner(paragraphXml, "w:pPr");
    const props = parseParagraphProps(pPr, numbering);
    const contentXml = stripTagBlocks(paragraphXml, ["w:pPr"]);
    const scan = scanInlineRuns(contentXml, rels);
    const text = scan.spans.map((span) => span.text).join("").replace(/\s+/g, "").trim();
    if (props.horizontalRule && !text) {
      pushBlock({ id: uid("blk"), type: "divider" });
      continue;
    }
    if (!text) continue;
    let type: DocBlock["type"] = "paragraph";
    let level: number | undefined;
    if (props.headingLevel) {
      // Batch 15：在线文档标题已支持 H1–H6，Word 的 Heading1–6 原样保留（超出收敛到 6）。
      if (props.headingLevel > 6 && !headingTrimmed) {
        headingTrimmed = true;
        warnings.push("Word 标题层级超过 6 级，已映射为 H6（在线文档标题最多 6 级）");
      }
      level = Math.min(6, props.headingLevel);
      type = "heading";
    } else if (props.list) {
      type = props.ordered ? "numbered_list" : "bulleted_list";
    }
    const lines = splitSpansByLine(scan.spans);
    lines.forEach((spans, lineIndex) => {
      if (!spans.length) return;
      if (lineIndex === 0) {
        const block: DocBlock = { id: uid("blk"), type, spans };
        if (type === "heading") block.level = level ?? 1;
        if (props.list && type !== "heading") block.indent = props.indent ?? 0;
        if (props.align) block.align = props.align;
        pushBlock(block);
        return;
      }
      // Word 软换行：第一行保留原块类型，后续行降级为普通段落（列表则保持列表项）。
      const continuationType: DocBlock["type"] =
        type === "bulleted_list" || type === "numbered_list" ? type : "paragraph";
      const block: DocBlock = { id: uid("blk"), type: continuationType, spans };
      if (props.list && continuationType !== "paragraph") block.indent = props.indent ?? 0;
      if (props.align && continuationType === "paragraph") block.align = props.align;
      pushBlock(block);
    });
  }

  if (truncatedBlocks) warnings.push(`文档块数超过上限 ${MAX_BLOCKS}，多余内容已忽略`);
  const content: DocContent = { schema: 1, blocks };
  if (!blocks.length) warnings.push("Word 文档没有可导入的正文内容");
  const title = readCoreTitle(zip);
  return { content, warnings: [...new Set(warnings)], ...(title ? { title } : {}) };
}
