import fs from "node:fs";
import path from "node:path";
import { extractDocumentTextFromBuffer } from "./resume.js";
import type { Store } from "./store.js";
import { defaultWorkspaceRoot, validateWorkspaceDir } from "./workspace.js";

/**
 * Local file access for the agent.
 *
 * A personal agent that cannot read and write inside the user's chosen
 * workspace is a web scraper with extra steps. Every session or automation can
 * bind a local workspace directory (defaulting to `<heron-root>/workspace`),
 * every access resolves through `realpath`, and the result must stay inside
 * that root — traversal, absolute paths and symlinks that point outside are
 * rejected before any read or write happens.
 */
export const FILE_MAX_BYTES = 256 * 1024;
export const DOC_EXTRACT_MAX_BYTES = 10 * 1024 * 1024;
export const WRITE_MAX_BYTES = 512 * 1024;
const RICH_DOC_EXTENSIONS = new Set([".docx", ".pdf"]);
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".jsonl",
  ".csv",
  ".tsv",
  ".log",
  ".yml",
  ".yaml",
  ".toml",
  ".ini",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".less",
  ".svg",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".sh",
  ".sql",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".tex",
  ".bib",
]);

const FORBIDDEN_SEGMENTS = new Set([".git", "node_modules"]);
/**
 * Credential-shaped files are never exposed to the model, even when they sit
 * inside the workspace: a prompt-injected web page could otherwise ask the agent
 * to read `.env`/SSH keys and mail them out. Users can still open them directly
 * in their own editor.
 */
const SENSITIVE_READ_NAMES = new Set([
  ".env",
  ".git-credentials",
  ".netrc",
  "_netrc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials.json",
  "secrets.json",
  "alwayson.db",
  "alwayson.db-shm",
  "alwayson.db-wal",
]);
const SENSITIVE_READ_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]);
const SENSITIVE_READ_SEGMENTS = new Set([".ssh", ".gnupg"]);

export function isSensitiveReadPath(relative: string): boolean {
  const segments = relative.replace(/\\/g, "/").split("/").filter(Boolean);
  return segments.some((segment) => {
    const lower = segment.toLowerCase();
    return (
      SENSITIVE_READ_NAMES.has(lower) ||
      lower.startsWith(".env.") ||
      SENSITIVE_READ_SEGMENTS.has(lower) ||
      SENSITIVE_READ_EXTENSIONS.has(path.extname(lower))
    );
  });
}

const FORBIDDEN_WRITE_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bat",
  ".cmd",
  ".ps1",
  ".vbs",
  ".msi",
  ".com",
  ".scr",
]);

export class FileAccessError extends Error {}

// The gateway may reference a previous archive result after all normal file
// guards have run. Never put a host path in the message or serialized error.
export class UnsupportedMailFile extends FileAccessError {
  #target:string;
  constructor(message:string,target:string){super(message);this.#target=target;}
  get target(){return this.#target;}
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EPERM") {
      const lstat = fs.lstatSync(targetPath);
      if (!lstat.isSymbolicLink()) return path.resolve(targetPath);
    }
    throw err;
  }
}

export function filesRoot(store: Store): string {
  const configured = process.env.FILES_ROOT?.trim();
  const root = configured ? path.resolve(configured) : path.join(store.dir, "files");
  fs.mkdirSync(root, { recursive: true });
  return safeRealpath(root);
}

/**
 * Resolve the active workspace root for a session/task, falling back to the
 * user's configured default workspace or `<heron-root>/workspace`.
 */
export function resolveWorkspaceRoot(store: Store, explicitWorkspaceDir?: string): string {
  if (explicitWorkspaceDir?.trim()) {
    const check = validateWorkspaceDir(explicitWorkspaceDir);
    if (check.ok) return check.path;
  }
  const configuredDefault = store.getSettings().defaultWorkspaceDir;
  if (configuredDefault?.trim()) {
    const check = validateWorkspaceDir(configuredDefault);
    if (check.ok) return check.path;
  }
  const envFilesRoot = process.env.FILES_ROOT?.trim();
  if (envFilesRoot) {
    return filesRoot(store);
  }
  return safeRealpath(store.defaultFilesDir());
}

function isInsideRealRoot(realRoot: string, realTarget: string): boolean {
  if (process.platform === "win32") {
    const rootNorm = realRoot.toLowerCase();
    const targetNorm = realTarget.toLowerCase();
    const rootWithSep = rootNorm.endsWith(path.sep) ? rootNorm : `${rootNorm}${path.sep}`;
    return targetNorm === rootNorm || targetNorm.startsWith(rootWithSep);
  }
  const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  return realTarget === realRoot || realTarget.startsWith(rootWithSep);
}

export function stripRedundantRootPrefix(realRoot: string, rawRelative: string): string {
  const rootBase = path.basename(realRoot);
  if (!rootBase || rawRelative === "." || rawRelative === "./") return rawRelative;
  const norm = rawRelative.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  const parts = norm.split("/").filter(Boolean);
  if (!parts.length) return ".";
  const firstMatches =
    process.platform === "win32"
      ? parts[0]!.toLowerCase() === rootBase.toLowerCase()
      : parts[0] === rootBase;
  if (firstMatches && !fs.existsSync(path.join(realRoot, parts[0]!))) {
    const rest = parts.slice(1);
    return rest.length ? rest.join("/") : ".";
  }
  return rawRelative;
}

/**
 * Resolve a user/model supplied relative path inside the root.
 * `mustExist` distinguishes reads (must already exist) from writes.
 */
export function resolveInsideRoot(root: string, relative: string, mustExist = true): string {
  const raw = String(relative ?? "").trim();
  if (!raw) throw new FileAccessError("缺少路径");
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) throw new FileAccessError("只接受相对路径");
  if (raw.includes("\0")) throw new FileAccessError("路径非法");

  let realRoot: string;
  try {
    realRoot = safeRealpath(root);
  } catch {
    throw new FileAccessError("根目录不存在");
  }

  const effectiveRel = stripRedundantRootPrefix(realRoot, raw);
  const candidate = path.resolve(realRoot, effectiveRel);
  let real: string;
  try {
    if (mustExist) {
      real = safeRealpath(candidate);
    } else {
      const parentReal = safeRealpath(path.dirname(candidate));
      const leafPath = path.join(parentReal, path.basename(candidate));
      // Even when writing (`mustExist = false`), if the target already exists
      // (especially as a symlink), resolve it so writes cannot escape via a symlink.
      let exists = false;
      try {
        fs.lstatSync(leafPath);
        exists = true;
      } catch {
        exists = false;
      }
      real = exists ? safeRealpath(leafPath) : leafPath;
    }
  } catch {
    throw new FileAccessError(`路径不存在或符号链接无效：${raw}`);
  }

  if (!isInsideRealRoot(realRoot, real)) {
    throw new FileAccessError("路径超出了允许访问的目录");
  }
  return real;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  bytes: number;
}

export function listFiles(root: string, relative = ".", limit = 60): { dir: string; entries: FileEntry[]; truncated: boolean } {
  const target = resolveInsideRoot(root, relative);
  const realRoot = safeRealpath(root);
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) throw new FileAccessError("不是目录");
  const all = fs
    .readdirSync(target, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .filter((entry) => {
      // Never expose metadata (existence / size) of symlinks escaping root.
      try {
        const real = safeRealpath(path.join(target, entry.name));
        return isInsideRealRoot(realRoot, real);
      } catch {
        return false;
      }
    })
    .sort((left, right) => Number(right.isDirectory()) - Number(left.isDirectory()) || left.name.localeCompare(right.name));
  const entries = all.slice(0, limit).map((entry) => {
    const full = path.join(target, entry.name);
    let isDir = entry.isDirectory();
    let bytes = 0;
    try {
      const entryStat = fs.statSync(full);
      isDir = entryStat.isDirectory();
      bytes = isDir ? 0 : entryStat.size;
    } catch {
      // a racing delete should not fail the listing
    }
    return {
      name: entry.name,
      path: path.relative(realRoot, full).split(path.sep).join("/"),
      isDir,
      bytes,
    };
  });
  return { dir: path.relative(realRoot, target).split(path.sep).join("/") || ".", entries, truncated: all.length > entries.length };
}

export function readTextFile(root: string, relative: string): { path: string; text: string; bytes: number; truncated: boolean } {
  const target = resolveInsideRoot(root, relative);
  const realRoot = safeRealpath(root);
  const relativeResolved = path.relative(realRoot, target).split(path.sep).join("/");
  if (isSensitiveReadPath(relativeResolved)) {
    throw new FileAccessError("安全限制：禁止读取 .env、SSH 私钥、证书、凭据或数据库等敏感文件");
  }
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new FileAccessError("不是文件");
  const extension = path.extname(target).toLowerCase();
  if (RICH_DOC_EXTENSIONS.has(extension)) {
    if (stat.size > DOC_EXTRACT_MAX_BYTES) {
      throw new FileAccessError(`文档超过 10MB 上限（当前 ${stat.size} 字节）`);
    }
    try {
      const buf = fs.readFileSync(target);
      const extracted = extractDocumentTextFromBuffer(buf, extension);
      const clipped = extracted.length > FILE_MAX_BYTES ? extracted.slice(0, FILE_MAX_BYTES) : extracted;
      return {
        path: relativeResolved,
        text: clipped,
        bytes: stat.size,
        truncated: extracted.length > clipped.length,
      };
    } catch (error) {
      throw new FileAccessError(error instanceof Error ? error.message : String(error));
    }
  }
  if (!TEXT_EXTENSIONS.has(extension)) {
    const message=`只支持文本文件与文档（${[...TEXT_EXTENSIONS, ...RICH_DOC_EXTENSIONS].join(", ")}）`;
    if(extension===".eml")throw new UnsupportedMailFile(message,target);
    throw new FileAccessError(message);
  }
  const handle = fs.openSync(target, "r");
  try {
    const length = Math.min(stat.size, FILE_MAX_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(handle, buffer, 0, length, 0);
    const text = buffer.toString("utf8");
    // A NUL byte in the first 4kB is the usual "this is binary" signal.
    if (text.slice(0, 4_096).includes("\0")) throw new FileAccessError("看起来是二进制文件，不读取");
    return {
      path: path.relative(realRoot, target).split(path.sep).join("/"),
      text,
      bytes: stat.size,
      truncated: stat.size > length,
    };
  } finally {
    fs.closeSync(handle);
  }
}

// Shared validation only. Callers must also check the real path at write time.
export function planTextWrite(root: string, relative: string, content: string) {
  const raw = String(relative ?? "").trim();
  if (!raw) throw new FileAccessError("缺少文件路径");
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) throw new FileAccessError("只接受工作区内的相对路径");
  if (raw.includes("\0")) throw new FileAccessError("路径非法");

  const normalizedRel = raw.replace(/\\/g, "/");
  const segments = normalizedRel.split("/").filter(Boolean);
  if (!segments.length || segments.some((seg) => seg === "." || seg === "..")) {
    throw new FileAccessError("相对路径不能包含 .. 或空文件名");
  }
  for (const seg of segments) {
    if (FORBIDDEN_SEGMENTS.has(seg.toLowerCase())) {
      throw new FileAccessError(`安全限制：禁止写入 ${seg} 目录`);
    }
  }
  const fileName = segments[segments.length - 1]!;
  if (fileName.toLowerCase() === ".env" || fileName.toLowerCase().startsWith(".env.")) {
    throw new FileAccessError("安全限制：禁止写入 .env 敏感配置文件");
  }
  const ext = path.extname(fileName).toLowerCase();
  if (FORBIDDEN_WRITE_EXTENSIONS.has(ext)) {
    throw new FileAccessError(`安全限制：禁止生成可执行文件（${ext}）`);
  }
  if (ext && !TEXT_EXTENSIONS.has(ext)) {
    throw new FileAccessError(`只支持写入常见文本/代码/数据文件（不支持 ${ext}）`);
  }

  const text = String(content ?? "");
  const byteLength = Buffer.byteLength(text, "utf8");
  if (byteLength > WRITE_MAX_BYTES) {
    throw new FileAccessError(`单次写入不能超过 ${Math.round(WRITE_MAX_BYTES / 1024)} KB`);
  }

  let realRoot: string;
  try {
    realRoot = safeRealpath(root);
  } catch {
    throw new FileAccessError("工作区根目录不存在");
  }

  // Strip redundant `<workspaceBasename>/` prefix if the model repeated the active workspace name.
  if (segments.length > 1) {
    const rootBase = path.basename(realRoot);
    const firstMatches =
      process.platform === "win32"
        ? segments[0]!.toLowerCase() === rootBase.toLowerCase()
        : segments[0] === rootBase;
    if (firstMatches && !fs.existsSync(path.join(realRoot, segments[0]!))) {
      segments.shift();
    }
  }

  return { realRoot, segments, text, byteLength };
}

/** Controlled workspace file writer. Strictly confined to the real root. */
export function writeTextFile(
  root: string,
  relative: string,
  content: string,
  mode: "overwrite" | "append" = "overwrite",
  firstDraft?:string,
): { path: string; bytes: number; mode: "overwrite" | "append"; created:boolean } {
  const {realRoot, segments, text, byteLength} = planTextWrite(root, relative, content);
  // Walk and create parent directories step-by-step while verifying no symlink escapes realRoot.
  let cursor = realRoot;
  for (const dirSeg of segments.slice(0, -1)) {
    const nextDir = path.join(cursor, dirSeg);
    if (fs.existsSync(nextDir)) {
      const nextReal = safeRealpath(nextDir);
      if (!isInsideRealRoot(realRoot, nextReal)) {
        throw new FileAccessError("目标父目录超出了当前工作区");
      }
      cursor = nextReal;
    } else {
      fs.mkdirSync(nextDir);
      cursor = safeRealpath(nextDir);
    }
  }

  const target = resolveInsideRoot(realRoot, segments.join("/"), false);
  // An exclusive first write proves creation without reading the old contents.
  // If another writer wins the race, do not replace their file.
  const created=!fs.existsSync(target);
  if (created) {
    const initial=mode==="overwrite"&&firstDraft!==undefined?planTextWrite(root,relative,firstDraft).text:text;
    fs.writeFileSync(target,initial,{encoding:"utf8",flag:"wx"});
  } else if (mode === "append") {
    const currentSize = fs.statSync(target).size;
    if (currentSize + byteLength > WRITE_MAX_BYTES) {
      throw new FileAccessError(`追加后文件将超过 ${Math.round(WRITE_MAX_BYTES / 1024)} KB 上限`);
    }
    fs.appendFileSync(target, text, "utf8");
  } else {
    fs.writeFileSync(target, text, "utf8");
  }

  const finalStat = fs.statSync(target);
  return {
    path: path.relative(realRoot, target).split(path.sep).join("/"),
    bytes: finalStat.size,
    mode,
    created,
  };
}
