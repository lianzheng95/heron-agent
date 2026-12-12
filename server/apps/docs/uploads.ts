/**
 * 在线文档的图片本地上传与鉴权读取。
 *
 * 为什么走 JSON data URL：现有 HTTP 层统一使用 `express.json`，没有 multipart
 * 解析依赖也不允许新增依赖；前端用 `FileReader.readAsDataURL` 把图片编码后
 * POST，服务端解码落盘，对用户是「选文件即上传」的体验。
 *
 * 存储：`<user>/files/office-uploads/<id>.<ext>`，只在该目录内读写（绝不把绝对
 * 路径回给客户端）。读取端点 `/api/office/files/:name` 挂在每用户 router 上，
 * 天然继承 `x-user` 隔离；文件名做白名单 + 目录逃逸双校验，并返回长缓存头
 * （内容按 id 命名，天然不可变）。
 *
 * 大小/类型：仅 png/jpeg/webp/gif，解码后 ≤ 8MB，且内容 magic 必须与声明类型
 * 一致（防止把任意文件伪装成图片存进用户目录）。
 */
import fs from "node:fs";
import path from "node:path";
import { uid } from "../../clock.js";
import type { Store } from "../../store.js";

/** 用户 files 目录下的上传子目录。 */
export const UPLOADS_DIR = "office-uploads";
/** 单张图片解码后的大小上限（8MB）。 */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** 本地图片 URL 前缀（与 GET /api/office/files/:name 对应）。 */
export const UPLOAD_URL_PREFIX = "/api/office/files/";

const NAME_RE = /^[A-Za-z0-9_-]{1,80}\.(png|jpe?g|webp|gif)$/i;
const DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

export type ImageKind = "png" | "jpeg" | "webp" | "gif";

const KIND_MIME: Record<ImageKind, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const EXT_KIND: Record<string, ImageKind> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  webp: "webp",
  gif: "gif",
};

export interface UploadFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
}

export interface UploadedImage {
  /** 落盘文件名，如 `upl_ab12.png`。 */
  name: string;
  /** 前端可直接用作 image block src 的本地 URL。 */
  url: string;
  mime: string;
  size: number;
  kind: ImageKind;
}

function fail(status: number, code: string, error: string): UploadFailure {
  return { ok: false, status, code, error };
}

/** 用文件头 magic 识别真实图片类型（与扩展名/声明类型比对）。 */
export function sniffImageKind(buffer: Buffer): ImageKind | undefined {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString("ascii");
    if (header === "GIF87a" || header === "GIF89a") return "gif";
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return "webp";
  }
  return undefined;
}

export interface SaveUploadInput {
  /** 原始文件名（可选，仅保留扩展名推断；不参与落盘路径）。 */
  name?: unknown;
  /** `data:image/png;base64,...` */
  dataUrl?: unknown;
}

/**
 * 保存一张上传图片。返回可用于 image block 的本地 URL；任何非法输入都返回
 * 中文可操作的 `{ ok:false, status, code, error }`（HTTP 层直接映射）。
 */
export function saveImageUpload(store: Pick<Store, "defaultFilesDir">, input: SaveUploadInput): { ok: true } & UploadedImage | UploadFailure {
  const dataUrl = typeof input.dataUrl === "string" ? input.dataUrl.trim() : "";
  if (!dataUrl) return fail(400, "bad_upload", "缺少 dataUrl（data:image/<类型>;base64,...）");
  const match = DATA_URL_RE.exec(dataUrl);
  if (!match) {
    if (/^data:/i.test(dataUrl)) {
      return fail(400, "bad_upload_type", "只支持 png / jpeg / webp / gif 图片（不支持该 data URL 类型）");
    }
    return fail(400, "bad_upload", "dataUrl 必须是 data:image/<png|jpeg|webp|gif>;base64,... 格式");
  }
  const declaredExt = match[1].toLowerCase() === "jpg" ? "jpeg" : match[1].toLowerCase();
  const kind = EXT_KIND[declaredExt];
  if (!kind) return fail(400, "bad_upload_type", "只支持 png / jpeg / webp / gif 图片");
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64) return fail(400, "bad_upload", "图片内容为空");
  // 先按 base64 理论长度做上限检查，避免为超大 payload 分配内存。
  const estimatedBytes = Math.floor((base64.length * 3) / 4);
  if (estimatedBytes > MAX_UPLOAD_BYTES + 3) {
    return fail(413, "upload_too_large", `图片超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) return fail(400, "bad_upload", "图片内容无法解码");
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return fail(413, "upload_too_large", `图片超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  const actualKind = sniffImageKind(buffer);
  if (!actualKind) return fail(400, "bad_upload_type", "图片内容无法识别（只支持 png / jpeg / webp / gif）");
  if (actualKind !== kind) {
    return fail(400, "bad_upload_type", `图片内容与声明的类型不一致（声明 ${kind}，实际 ${actualKind}）`);
  }
  return writeImageUpload(store, buffer, kind);
}

/**
 * 校验并解析用户工作区内的图片路径。
 *
 * `path` 参数来自 Agent 工具（docs_upload_image），必须限制在用户
 * `files/`（`store.defaultFilesDir()`）目录内：
 *   - 相对路径按 `files/` 解析；
 *   - 绝对路径只允许指向 `files/` 内部（越界拒绝）；
 *   - 任何 `..` 路径段、URL、NUL 直接拒绝；
 *   - 解析后再用 realpath 校验一次，防止符号链接逃逸。
 */
export function resolveWorkspaceImagePath(
  store: Pick<Store, "defaultFilesDir">,
  rawPath: unknown,
): { ok: true; absolute: string; relative: string; name: string } | UploadFailure {
  const input = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!input) return fail(400, "bad_path", "缺少 path（用户 files 工作区内的图片文件路径）");
  if (input.length > 500) return fail(400, "bad_path", "path 过长（最多 500 字符）");
  if (input.includes("\u0000")) return fail(400, "bad_path", "path 包含非法字符");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return fail(400, "bad_path", "path 必须是工作区文件路径，不能是 URL");
  const root = path.resolve(store.defaultFilesDir());
  const portable = input.replace(/\\/g, "/");
  if (portable.split("/").some((part) => part === "..")) {
    return fail(400, "bad_path", "path 不允许包含 ..（防止路径穿越）");
  }
  const absolute = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, portable);
  const inside = (candidate: string) => candidate === root || candidate.startsWith(`${root}${path.sep}`);
  if (!inside(absolute)) return fail(400, "bad_path", "图片必须位于用户 files 工作区内（绝对路径越界已拒绝）");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return fail(404, "file_not_found", `图片文件不存在：${portable}`);
  }
  if (!stat.isFile()) return fail(400, "bad_path", "path 必须指向一个文件，而不是目录");
  // realpath 二次校验：符号链接不能把读取范围带到工作区之外。
  try {
    const realRoot = fs.realpathSync(root);
    const realFile = fs.realpathSync(absolute);
    const realInside = (candidate: string) => candidate === realRoot || candidate.startsWith(`${realRoot}${path.sep}`);
    if (!realInside(realFile)) return fail(400, "bad_path", "图片解析后不在用户 files 工作区内，已拒绝");
  } catch {
    return fail(404, "file_not_found", `图片文件不存在：${portable}`);
  }
  return {
    ok: true,
    absolute,
    relative: path.relative(root, absolute).replace(/\\/g, "/"),
    name: path.basename(absolute),
  };
}

/** 把校验通过的图片字节写入 `files/office-uploads/`（dataUrl / path 两种来源共用）。 */
function writeImageUpload(store: Pick<Store, "defaultFilesDir">, buffer: Buffer, kind: ImageKind): { ok: true } & UploadedImage {
  const ext = kind === "jpeg" ? "jpg" : kind;
  const name = `${uid("upl")}.${ext}`;
  const dir = path.join(store.defaultFilesDir(), UPLOADS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buffer);
  return {
    ok: true,
    name,
    url: `${UPLOAD_URL_PREFIX}${name}`,
    mime: KIND_MIME[kind],
    size: buffer.length,
    kind,
  };
}

/**
 * 从用户 files 工作区读取一张图片并落盘为上传图片（Agent 工具
 * `docs_upload_image` 的 path 模式）。
 */
export function saveImageUploadFromPath(
  store: Pick<Store, "defaultFilesDir">,
  input: { path?: unknown; name?: unknown },
): { ok: true } & UploadedImage | UploadFailure {
  const resolved = resolveWorkspaceImagePath(store, input.path);
  if (!resolved.ok) return resolved;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved.absolute);
  } catch {
    return fail(404, "file_not_found", `图片文件不存在：${resolved.relative}`);
  }
  if (stat.size > MAX_UPLOAD_BYTES) {
    return fail(413, "upload_too_large", `图片超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  if (stat.size === 0) return fail(400, "bad_upload", "图片内容为空");
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(resolved.absolute);
  } catch {
    return fail(404, "file_not_found", `图片文件不存在：${resolved.relative}`);
  }
  if (!buffer.length) return fail(400, "bad_upload", "图片内容为空");
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return fail(413, "upload_too_large", `图片超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  const kind = sniffImageKind(buffer);
  if (!kind) return fail(400, "bad_upload_type", "图片内容无法识别（只支持 png / jpeg / webp / gif）");
  return writeImageUpload(store, buffer, kind);
}

export type ReadUploadResult = ({ ok: true; name: string; mime: string; buffer: Buffer; size: number } & { kind: ImageKind }) | UploadFailure;

/** 校验上传文件名（白名单 + 目录逃逸检查）；不合法返回 undefined。 */
function safeUploadPath(store: Pick<Store, "defaultFilesDir">, rawName: unknown): { name: string; absolute: string } | undefined {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name || name.length > 120) return undefined;
  if (name.includes("/") || name.includes("\\") || name.includes("..") || name.includes("\u0000")) return undefined;
  if (!NAME_RE.test(name)) return undefined;
  const dir = path.join(store.defaultFilesDir(), UPLOADS_DIR);
  const absolute = path.resolve(dir, name);
  if (!absolute.startsWith(`${path.resolve(dir)}${path.sep}`)) return undefined;
  return { name, absolute };
}

/** 读取一个已上传图片（鉴权端点与导出内联共用）。 */
export function readImageUpload(store: Pick<Store, "defaultFilesDir">, rawName: unknown): ReadUploadResult {
  const safe = safeUploadPath(store, rawName);
  if (!safe) return fail(400, "bad_file_name", "文件名无效");
  if (!fs.existsSync(safe.absolute)) return fail(404, "file_not_found", "文件不存在");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(safe.absolute);
  } catch {
    return fail(404, "file_not_found", "文件不存在");
  }
  if (!stat.isFile()) return fail(404, "file_not_found", "文件不存在");
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(safe.absolute);
  } catch {
    return fail(404, "file_not_found", "文件不存在");
  }
  const kind = EXT_KIND[safe.name.split(".").pop()!.toLowerCase()] ?? sniffImageKind(buffer) ?? "png";
  return { ok: true, name: safe.name, mime: KIND_MIME[kind], buffer, size: buffer.length, kind };
}

/** 本地 URL → 上传文件名；不是本地上传 URL 时返回 undefined。 */
export function uploadNameFromUrl(src: string): string | undefined {
  if (!src.startsWith(UPLOAD_URL_PREFIX)) return undefined;
  const remainder = src.slice(UPLOAD_URL_PREFIX.length).split(/[?#]/)[0];
  if (!remainder) return undefined;
  try {
    return decodeURIComponent(remainder);
  } catch {
    return undefined;
  }
}

/**
 * 导出用：把 `/api/office/files/<name>` 读成 data URL，便于 HTML 导出内联成
 * 单文件；文件不存在/不是本地上传 URL 时返回 undefined（导出层降级为链接）。
 */
export function readUploadedImageDataUrl(
  store: Pick<Store, "defaultFilesDir">,
  src: string,
): { dataUrl: string; mime: string; size: number } | undefined {
  const name = uploadNameFromUrl(src);
  if (!name) return undefined;
  const read = readImageUpload(store, name);
  if (!read.ok) return undefined;
  return {
    dataUrl: `data:${read.mime};base64,${read.buffer.toString("base64")}`,
    mime: read.mime,
    size: read.size,
  };
}

/** 本地图片响应的缓存头：文件名含随机 id，内容不可变，可长缓存。 */
export function uploadHeaders(name: string, mime: string, size: number): Record<string, string> {
  return {
    "Content-Type": mime,
    "Content-Length": String(size),
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Disposition": `inline; filename="${name.replace(/"/g, "")}"`,
  };
}

// =============================================================== 通用文件上传
//
// Batch 1：文件 / 附件块（pdf/docx/xlsx/pptx/zip/txt/csv/md/png/jpg）。与图片上传
// 共用 `files/office-uploads/` 目录与 `/api/office/files/:name` 鉴权读取端点，但：
//   - 声明上限 20MB（服务层；HTTP 入口仍受全局 express.json 6MB 限制，见 docs.md）；
//   - 落盘文件名仍是随机 id + 白名单扩展名，原始文件名只作为块字段（展示用）；
//   - magic 宽松：图片/PDF/ZIP 系（docx/xlsx/pptx/zip）校验文件头，文本类校验
//     「不是 HTML / 可执行脚本」；扩展名/声明 MIME 之外一律拒绝。

/** 单文件解码后的大小上限（20MB）。 */
export const MAX_FILE_UPLOAD_BYTES = 20 * 1024 * 1024;

/** 允许上传的扩展名（白名单）。 */
export const FILE_UPLOAD_EXTS = ["pdf", "docx", "xlsx", "pptx", "zip", "txt", "csv", "md", "png", "jpg", "jpeg", "gif", "webp"] as const;
export type FileUploadExt = (typeof FILE_UPLOAD_EXTS)[number];

/** 扩展名 → MIME（下载响应用；展示/校验不依赖它）。 */
export const FILE_EXT_MIME: Record<FileUploadExt, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const FILE_NAME_RE = new RegExp(`^[A-Za-z0-9_-]{1,80}\\.(${FILE_UPLOAD_EXTS.join("|")})$`, "i");
const GENERIC_DATA_URL_RE = /^data:([A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i;
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

export interface UploadedFile {
  /** 落盘文件名（随机 id + 扩展名），用于 `/api/office/files/<name>`。 */
  name: string;
  /** 原始显示名（已去掉路径分隔符/控制字符，不含扩展名前后的危险字符）。 */
  displayName: string;
  url: string;
  mime: string;
  size: number;
  ext: FileUploadExt;
}

function fileFail(status: number, code: string, error: string): UploadFailure {
  return { ok: false, status, code, error };
}

/** 从原始文件名取扩展名（小写、去路径、去查询串）；不在白名单返回 undefined。 */
export function fileExtOf(rawName: unknown): FileUploadExt | undefined {
  if (typeof rawName !== "string") return undefined;
  const base = rawName.replace(/\\/g, "/").split("/").pop() ?? "";
  const ext = base.split(".").pop()?.toLowerCase() ?? "";
  return (FILE_UPLOAD_EXTS as readonly string[]).includes(ext) ? (ext as FileUploadExt) : undefined;
}

/** 安全显示名：去路径分隔符/控制字符、限长；空名用「附件」。 */
export function sanitizeDisplayFileName(rawName: unknown, ext?: string): string {
  const base = (typeof rawName === "string" ? rawName : "").replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  if (!cleaned) return ext ? `附件.${ext}` : "附件";
  return cleaned;
}

/** HTML / 可执行内容拒绝（避免把网页或脚本伪装成附件存进用户目录）。 */
export function looksLikeUnsafeFile(buffer: Buffer): string | undefined {
  if (!buffer.length) return "文件内容为空";
  const head = buffer.subarray(0, 512).toString("latin1").trimStart().toLowerCase();
  if (head.startsWith("mz")) return "不接受可执行文件（PE/EXE）";
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return "不接受可执行文件（ELF）";
  if (buffer.length >= 4) {
    const magic = buffer.subarray(0, 4).toString("hex");
    if (magic === "feedface" || magic === "feedfacf" || magic === "cefaedfe" || magic === "cffaedfe") return "不接受可执行文件（Mach-O）";
    if (magic === "cafebabe") return "不接受可执行文件（Java class）";
  }
  if (head.startsWith("#!")) return "不接受可执行脚本（shebang）";
  if (/^(?:<!doctype\s+html|<html|<head|<body|<script)/.test(head)) return "不接受 HTML 网页文件";
  return undefined;
}

/** 按扩展名校验文件头（宽松：只拒绝明确伪装成另一种二进制的情况）。 */
function checkFileMagic(ext: FileUploadExt, buffer: Buffer): string | undefined {
  if (IMAGE_EXTS.has(ext)) {
    const kind = sniffImageKind(buffer);
    if (!kind) return `文件内容不是有效图片（期望 ${ext}）`;
    const expected = ext === "jpg" ? "jpeg" : ext;
    if (kind !== expected) return `图片内容与扩展名不一致（声明 ${ext}，实际 ${kind}）`;
    return undefined;
  }
  if (ext === "pdf") {
    return buffer.subarray(0, 5).toString("latin1") === "%PDF-" ? undefined : "文件内容不是有效 PDF";
  }
  if (ext === "zip" || ext === "docx" || ext === "xlsx" || ext === "pptx") {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) return "文件内容不是有效 ZIP 容器（docx/xlsx/pptx 为 ZIP 格式）";
    return undefined;
  }
  // 文本类：拒绝 NUL 字节 / 非常见 UTF-8 控制字符即可（不做严格编码校验）。
  const sample = buffer.subarray(0, 4_096);
  if (sample.includes(0)) return "文本文件包含 NUL 字节，拒绝保存";
  return undefined;
}

export interface SaveFileUploadInput {
  /** 原始文件名（决定扩展名与显示名）。 */
  name?: unknown;
  /** 浏览器 File.type（可缺省；缺省时按扩展名推断）。 */
  mime?: unknown;
  /** `data:<mime>;base64,...` */
  dataUrl?: unknown;
}

/**
 * 保存一个通用文件。返回可直接用于 file block 的本地 URL；非法输入返回
 * 中文可操作 `{ ok:false, status, code, error }`（HTTP 层直接映射）。
 */
export function saveFileUpload(
  store: Pick<Store, "defaultFilesDir">,
  input: SaveFileUploadInput,
): ({ ok: true } & UploadedFile) | UploadFailure {
  const displayName = sanitizeDisplayFileName(input.name);
  const ext = fileExtOf(input.name);
  if (!ext) {
    return fileFail(400, "bad_upload_type", `只支持 ${FILE_UPLOAD_EXTS.join(" / ")} 文件`);
  }
  const dataUrl = typeof input.dataUrl === "string" ? input.dataUrl.trim() : "";
  if (!dataUrl) return fileFail(400, "bad_upload", "缺少 dataUrl（data:<mime>;base64,...）");
  const match = GENERIC_DATA_URL_RE.exec(dataUrl);
  if (!match) {
    if (/^data:/i.test(dataUrl)) return fileFail(400, "bad_upload_type", "dataUrl 必须使用 base64 编码");
    return fileFail(400, "bad_upload", "dataUrl 必须是 data:<mime>;base64,... 格式");
  }
  const declaredMime = match[1].toLowerCase();
  const expectedMime = FILE_EXT_MIME[ext].split(";")[0].toLowerCase();
  const inputMime = typeof input.mime === "string" ? input.mime.trim().toLowerCase().split(";")[0] : "";
  const mimeCandidates = [declaredMime, inputMime].filter(Boolean);
  const textExt = ["txt", "csv", "md"].includes(ext);
  // 浏览器/操作系统对文本文件的 MIME 标注不统一：文本类允许任意 text/* 或 octet-stream；
  // 其它类型必须是期望 MIME 或 application/octet-stream（真正的内容校验交给 magic）。
  const mimeAccepted = (mime: string): boolean =>
    mime === expectedMime || mime === "application/octet-stream" || (textExt && mime.startsWith("text/"));
  if (!mimeCandidates.every(mimeAccepted)) {
    return fileFail(400, "bad_upload_type", `文件类型与扩展名不一致（.${ext} 期望 ${expectedMime}）`);
  }
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64) return fileFail(400, "bad_upload", "文件内容为空");
  const estimatedBytes = Math.floor((base64.length * 3) / 4);
  if (estimatedBytes > MAX_FILE_UPLOAD_BYTES + 3) {
    return fileFail(413, "upload_too_large", `文件超过 ${Math.round(MAX_FILE_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) return fileFail(400, "bad_upload", "文件内容无法解码");
  if (buffer.length > MAX_FILE_UPLOAD_BYTES) {
    return fileFail(413, "upload_too_large", `文件超过 ${Math.round(MAX_FILE_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  const unsafe = looksLikeUnsafeFile(buffer);
  if (unsafe) return fileFail(400, "bad_upload_type", unsafe);
  const magicError = checkFileMagic(ext, buffer);
  if (magicError) return fileFail(400, "bad_upload_type", magicError);
  const storedName = `${uid("docfile")}.${ext}`;
  const dir = path.join(store.defaultFilesDir(), UPLOADS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, storedName), buffer);
  return {
    ok: true,
    name: storedName,
    displayName: displayName || `附件.${ext}`,
    url: `${UPLOAD_URL_PREFIX}${storedName}`,
    mime: FILE_EXT_MIME[ext],
    size: buffer.length,
    ext,
  };
}

/** 校验通用上传文件名（白名单扩展名 + 目录逃逸检查）。 */
function safeFileUploadPath(store: Pick<Store, "defaultFilesDir">, rawName: unknown): { name: string; absolute: string; ext: FileUploadExt } | undefined {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name || name.length > 120) return undefined;
  if (name.includes("/") || name.includes("\\") || name.includes("..") || name.includes("\u0000")) return undefined;
  if (!FILE_NAME_RE.test(name)) return undefined;
  const ext = name.split(".").pop()!.toLowerCase() as FileUploadExt;
  const dir = path.join(store.defaultFilesDir(), UPLOADS_DIR);
  const absolute = path.resolve(dir, name);
  if (!absolute.startsWith(`${path.resolve(dir)}${path.sep}`)) return undefined;
  return { name, absolute, ext };
}

export type ReadFileUploadResult = { ok: true; name: string; mime: string; buffer: Buffer; size: number; ext: FileUploadExt } | UploadFailure;

/** 读取一个已上传的通用文件（鉴权端点用）。 */
export function readFileUpload(store: Pick<Store, "defaultFilesDir">, rawName: unknown): ReadFileUploadResult {
  const safe = safeFileUploadPath(store, rawName);
  if (!safe) return fileFail(400, "bad_file_name", "文件名无效");
  if (!fs.existsSync(safe.absolute)) return fileFail(404, "file_not_found", "文件不存在");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(safe.absolute);
  } catch {
    return fileFail(404, "file_not_found", "文件不存在");
  }
  if (!stat.isFile()) return fileFail(404, "file_not_found", "文件不存在");
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(safe.absolute);
  } catch {
    return fileFail(404, "file_not_found", "文件不存在");
  }
  return { ok: true, name: safe.name, mime: FILE_EXT_MIME[safe.ext], buffer, size: buffer.length, ext: safe.ext };
}

/** 通用文件下载响应头：图片/PDF/文本内联，其余强制下载（文件名用随机名，显示名由前端 download 属性决定）。 */
export function fileHeaders(name: string, mime: string, size: number): Record<string, string> {
  const baseMime = mime.split(";")[0].toLowerCase();
  const inline = baseMime.startsWith("image/") || baseMime === "application/pdf" || baseMime.startsWith("text/");
  return {
    "Content-Type": mime,
    "Content-Length": String(size),
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/"/g, "")}"`,
    // 用户上传内容一律不在应用域名下执行脚本（下载/预览安全）。
    "X-Content-Type-Options": "nosniff",
  };
}
